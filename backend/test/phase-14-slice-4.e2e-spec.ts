import sharp from 'sharp';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { addDays, periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  DarajaClient,
  type B2cAccepted,
  type B2cRequest,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  roleId,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const TODAY = todayInNairobi();
const PERIOD = periodOf(TODAY);
const PREV_PERIOD = periodOf(formatDateOnly(addDays(parseDateOnly(`${PERIOD}-01`), -1)));
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (major: number) => major * 100;

/** Noon EAT (`09:00Z`) on a given Nairobi `YYYY-MM-DD`, so `todayInNairobi(ts) === date`. */
const nairobiNoon = (date: string) => new Date(`${date}T09:00:00.000Z`);

class FakeDaraja extends DarajaClient {
  b2cCalls: B2cRequest[] = [];
  stkPushes: { checkoutRequestId: string }[] = [];

  stkPush() {
    const checkoutRequestId = `ws_CO_P14S4_${this.stkPushes.length + 1}`;
    this.stkPushes.push({ checkoutRequestId });
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'processing' });
  }
  registerC2b() {
    return Promise.resolve();
  }
  override b2c(_t: unknown, r: B2cRequest): Promise<B2cAccepted> {
    this.b2cCalls.push(r);
    const n = this.b2cCalls.length;
    return Promise.resolve({ conversationId: `AG_${n}`, originatorConversationId: `OC_${n}` });
  }
}

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Move-out follow-ups: phone security, notice period, landlord notice, final bill & portal archive (phase 14, slice 4, e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let admin: Session;
  let owner: Session;
  let ownerOrgId: string;
  let ownerUp: string;
  let other: Session;
  let seq = 0;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const put = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const patch = async (
    s: Session,
    path: string,
    body: object = {},
    status = 200,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const del = async (s: Session, path: string, status = 200) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  beforeAll(async () => {
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    fake = new FakeDaraja();
    t = await createTestApp([], (b) => b.overrideProvider(DarajaClient).useValue(fake));
  });

  afterAll(async () => {
    delete process.env.MPESA_CALLBACK_IPS;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fake.b2cCalls = [];
    fake.stkPushes = [];
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const onboarded = await onboardOrg(t, admin, {
      name: 'Slice Four Homes',
      ownerEmail: 's4-owner@example.invalid',
      ownerPhone: '+254700000401',
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
    ownerUp = await stepUp(t, owner, '+254700000401');
    ({ owner: other } = await onboardOrg(t, admin, {
      name: 'Other Homes',
      ownerEmail: 's4-other@example.invalid',
      ownerPhone: '+254700000402',
    }));
  });

  async function otpSignIn(phone: string) {
    await clearRateLimits(t.prisma);
    const e164 = phone.startsWith('+') ? phone : `+254${phone.replace(/^0/, '')}`;
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    const session: Session = {
      token: res.body.data.accessToken,
      refreshCookie: null,
      body: res.body.data,
    };
    return { session, data: res.body.data };
  }

  async function setUpB2c(s: Session = owner, step = ownerUp) {
    return (
      await put(
        s,
        '/payout-accounts/b2c',
        {
          name: 'Refund B2C',
          shortcode: '600944',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'b2c-consumer-key',
          consumerSecret: 'b2c-consumer-secret',
          securityCredential: 'c2VjdXJpdHktY3JlZGVudGlhbC1zYW1wbGU=',
        },
        200,
        { 'X-Step-Up': step },
      )
    ).data;
  }

  async function setUpStkChannel(s: Session = owner, step = ownerUp, propertyIds?: string[]) {
    const channel = (
      await post(
        s,
        '/payment-channels',
        {
          kind: 'MPESA_PAYBILL',
          name: 'Portal Paybill',
          shortcode: '600444',
          ...(propertyIds ? { propertyIds } : {}),
        },
        201,
        { 'X-Step-Up': step },
      )
    ).data;
    await put(
      s,
      `/payment-channels/${channel.id}/daraja`,
      {
        environment: 'SANDBOX',
        consumerKey: 'stk-consumer-key',
        consumerSecret: 'stk-consumer-secret',
        passkey: 'stk-passkey',
      },
      200,
      { 'X-Step-Up': step },
    );
    return channel;
  }

  // ── Part A: Refund number security & old-number SMS ─────────────────────────

  it('1. refuses TENANT_PHONE refund when phone changed after approval (even >7d ago), allows when changed before approval (>7d ago)', async () => {
    await setUpB2c();
    seq += 1;
    const phone = `071240${String(seq).padStart(4, '0')}`;
    const p = (await post(owner, '/properties', { name: 'Alpha Court', code: 'ALP' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'A1', rentAmount: KES(20000) }, 201)
    ).data;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Amina', lastName: 'K', phone },
          startDate: day(-60),
          depositHeld: KES(30000),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {});
    const { session: amina } = await otpSignIn(phone);

    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: TODAY });
    const staff = `/tenancies/${ty.id}/deposit-settlement`;
    await put(owner, staff, {
      deductions: [{ kind: 'DAMAGE', reason: 'Door lock', amount: KES(5000) }],
    });
    const sent = (await post(owner, `${staff}/send`, {})).data.settlement;
    await post(
      amina,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement/agree`,
      {
        sentAt: sent.sentAt,
      },
    );
    const pre = (await get(owner, staff)).data.settlement;
    const approved = (await post(owner, `${staff}/approve`, { updatedAt: pre.updatedAt })).data
      .settlement;

    const accountant = await addMember(t, owner, {
      email: 'acc-s4@example.invalid',
      phone: '+254700000409',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, accountant, '+254700000409');

    // Backdate approval to 10 days ago and phoneChangedAt to 9 days ago (> 7 days ago, STILL after approvedAt).
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000);
    const nineDaysAgo = new Date(Date.now() - 9 * 86_400_000);
    await t.prisma.depositSettlement.update({
      where: { id: approved.id },
      data: { approvedAt: tenDaysAgo },
    });
    await t.prisma.tenant.update({
      where: { id: ty.tenant.id },
      data: { phoneChangedAt: nineDaysAgo },
    });

    const viewBlocked = (await get(owner, staff)).data;
    const destBlocked = viewBlocked.refundDestinations.find(
      (d: { to: string }) => d.to === 'TENANT_PHONE',
    );
    expect(destBlocked).toMatchObject({
      to: 'TENANT_PHONE',
      allowed: false,
      reason:
        "The tenant's phone was changed after this refund was approved. Record the refund by hand after confirming the number with the tenant.",
    });

    const err = await post(accountant, `${staff}/payout`, { to: 'TENANT_PHONE' }, 409, {
      'X-Step-Up': accUp,
      'Idempotency-Key': 's4-phone-after-approval',
    });
    expect(err.error.code).toBe('TENANT_PHONE_CHANGED_AFTER_APPROVAL');
    expect(fake.b2cCalls).toHaveLength(0);

    // Move phoneChangedAt to 11 days ago (before approvedAt AND > 7 days ago) -> allowed.
    const elevenDaysAgo = new Date(Date.now() - 11 * 86_400_000);
    await t.prisma.tenant.update({
      where: { id: ty.tenant.id },
      data: { phoneChangedAt: elevenDaysAgo },
    });

    const viewAllowed = (await get(owner, staff)).data;
    expect(
      viewAllowed.refundDestinations.find((d: { to: string }) => d.to === 'TENANT_PHONE'),
    ).toMatchObject({
      to: 'TENANT_PHONE',
      allowed: true,
      reason: null,
    });

    const okRes = (
      await post(accountant, `${staff}/payout`, { to: 'TENANT_PHONE' }, 200, {
        'X-Step-Up': accUp,
        'Idempotency-Key': 's4-phone-before-approval',
      })
    ).data;
    expect(okRes.refundPayout.state).toBe('PENDING');
    expect(fake.b2cCalls).toHaveLength(1);
  });

  it('2. changing a tenant phone sends one org SMS to the old number with masked new number and an in-app notice; re-saving same phone sends none', async () => {
    // Ensure org has prepaid SMS units so org SMS routes cleanly.
    await t.prisma.smsAccount.upsert({
      where: { orgId: ownerOrgId },
      create: { orgId: ownerOrgId, balance: 50 },
      update: { balance: 50 },
    });

    const oldLocal = '0712440001';
    const oldE164 = '+254712440001';
    const newLocal = '0722888999';
    const newE164 = '+254722888999';

    const tenant = (
      await post(owner, '/tenants', { firstName: 'Brian', lastName: 'Mutua', phone: oldLocal }, 201)
    ).data;
    await post(owner, `/tenants/${tenant.id}/portal-access`, {});
    const linked = await t.prisma.tenant.findUniqueOrThrow({
      where: { id: tenant.id },
      select: { userId: true },
    });
    expect(linked.userId).toBeTruthy();

    outbox.length = 0;
    await patch(owner, `/tenants/${tenant.id}`, { phone: newLocal });

    const smsSent = outbox.filter((m) => m.channel === 'sms');
    expect(smsSent).toHaveLength(1);
    expect(smsSent[0]!.to).toBe(oldE164);
    expect(smsSent[0]!.to).not.toBe(newE164);
    expect(smsSent[0]!.text).toContain('Slice Four Homes');
    expect(smsSent[0]!.text).toContain('+2547•••••999');
    expect(smsSent[0]!.text).toContain('+254711000000');

    const logRow = await t.prisma.smsLog.findFirst({
      where: { orgId: ownerOrgId, type: 'tenant_phone_changed' },
    });
    expect(logRow).toBeTruthy();
    expect(logRow!.to).toBe(oldE164);

    const inApp = await t.prisma.userNotification.findMany({
      where: { userId: linked.userId!, kind: 'TENANT_PHONE_CHANGED' },
    });
    expect(inApp).toHaveLength(1);
    expect(inApp[0]!.body).toContain('+2547•••••999');

    // Re-saving the same phone number sends no SMS and no new notification.
    outbox.length = 0;
    await patch(owner, `/tenants/${tenant.id}`, { phone: newLocal, notes: 'Verified ID' });
    expect(outbox.filter((m) => m.channel === 'sms')).toHaveLength(0);
    const inAppAfter = await t.prisma.userNotification.count({
      where: { userId: linked.userId!, kind: 'TENANT_PHONE_CHANGED' },
    });
    expect(inAppAfter).toBe(1);
  });

  // ── Part B: A tenancy's own notice period ───────────────────────────────────

  it('3. setting and clearing noticeDays on a tenancy updates tenancy detail and notice preview', async () => {
    const p = (await post(owner, '/properties', { name: 'Notice Court', code: 'NTC' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'N1', rentAmount: KES(18000) }, 201)
    ).data;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Clara', lastName: 'N', phone: '0712440003' },
          startDate: day(-30),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {});
    const { session: clara } = await otpSignIn('0712440003');

    const initial = (await get(owner, `/tenancies/${ty.id}`)).data;
    expect(initial.noticeDays).toBeNull();
    expect(initial.orgNoticeDays).toBe(30);

    const previewDefault = (
      await get(
        clara,
        `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice?moveOutDate=${day(40)}`,
      )
    ).data;
    expect(previewDefault.noticeDays).toBe(30);
    expect(previewDefault.shortNotice).toBe(false);

    await patch(owner, `/tenancies/${ty.id}`, { noticeDays: 60 });
    const updated = (await get(owner, `/tenancies/${ty.id}`)).data;
    expect(updated.noticeDays).toBe(60);
    expect(updated.orgNoticeDays).toBe(30);

    const previewOwn = (
      await get(
        clara,
        `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice?moveOutDate=${day(40)}`,
      )
    ).data;
    expect(previewOwn.noticeDays).toBe(60);
    expect(previewOwn.shortNotice).toBe(true);

    await patch(owner, `/tenancies/${ty.id}`, { noticeDays: null });
    const cleared = (await get(owner, `/tenancies/${ty.id}`)).data;
    expect(cleared.noticeDays).toBeNull();
    const previewCleared = (
      await get(
        clara,
        `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice?moveOutDate=${day(40)}`,
      )
    ).data;
    expect(previewCleared.noticeDays).toBe(30);
  });

  // ── Part C: Landlord is told (agencies) ─────────────────────────────────────

  it('4. notifies agency landlord in-app and by email on notice given/withdrawn (never SMS); ignores landlord-orgs and landlords without portal/email', async () => {
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Crown Letting Agency',
      kind: 'AGENCY',
      ownerEmail: 'crown-agency@example.invalid',
      ownerPhone: '+254700000410',
    });

    const lucy = (
      await post(
        agency,
        '/landlords',
        {
          name: 'Lucy Landlord',
          kind: 'INDIVIDUAL',
          phone: '0700000411',
          email: 'lucy-ll@example.invalid',
        },
        201,
      )
    ).data;
    await post(agency, `/landlords/${lucy.id}/portal-access`, {});
    const lucyRow = await t.prisma.landlord.findUniqueOrThrow({
      where: { id: lucy.id },
      select: { userId: true },
    });

    const prop = (
      await post(
        agency,
        '/properties',
        { name: 'Lucy Towers', code: 'LCT', landlordId: lucy.id },
        201,
      )
    ).data;
    const unit = (
      await post(
        agency,
        '/units',
        { propertyId: prop.id, number: 'B4', rentAmount: KES(25000) },
        201,
      )
    ).data;
    const ty = (
      await post(
        agency,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'David', lastName: 'Otieno', phone: '0712440011' },
          startDate: day(-45),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(agency, `/tenants/${ty.tenant.id}/portal-access`, {});
    const { session: david } = await otpSignIn('0712440011');

    outbox.length = 0;
    const moveOut = day(35);
    await post(david, `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice`, {
      moveOutDate: moveOut,
    });

    const lucyNotices1 = await t.prisma.userNotification.findMany({
      where: { userId: lucyRow.userId! },
      orderBy: { createdAt: 'asc' },
    });
    expect(lucyNotices1).toHaveLength(1);
    expect(lucyNotices1[0]!).toMatchObject({
      title: 'Notice to vacate · B4, Lucy Towers',
      actionUrl: '/owner',
    });
    expect(lucyNotices1[0]!.body).toContain('David Otieno plans to move out on');

    const lucyEmails1 = outbox.filter(
      (m): m is Extract<(typeof outbox)[number], { channel: 'email' }> =>
        m.channel === 'email' && m.to === 'lucy-ll@example.invalid',
    );
    expect(lucyEmails1).toHaveLength(1);
    expect(lucyEmails1[0]!.subject).toBe('Notice to vacate · B4, Lucy Towers');
    expect(lucyEmails1[0]!.text).toContain('David Otieno plans to move out on');
    // Never SMS to the landlord.
    expect(outbox.filter((m) => m.channel === 'sms' && m.to === '+254700000411')).toHaveLength(0);

    // Staff withdraw -> "withdrew their notice."
    outbox.length = 0;
    await del(agency, `/tenancies/${ty.id}/notice`);
    const lucyNotices2 = await t.prisma.userNotification.findMany({
      where: { userId: lucyRow.userId! },
      orderBy: { createdAt: 'asc' },
    });
    expect(lucyNotices2).toHaveLength(2);
    expect(lucyNotices2[1]!.body).toBe('David Otieno withdrew their notice.');
    const lucyEmails2 = outbox.filter(
      (m) => m.channel === 'email' && m.to === 'lucy-ll@example.invalid',
    );
    expect(lucyEmails2).toHaveLength(1);
    expect(lucyEmails2[0]!.text).toContain('David Otieno withdrew their notice.');

    // Agency landlord WITHOUT portal account and WITHOUT email -> nothing sent, no error.
    const quietLl = (
      await post(
        agency,
        '/landlords',
        { name: 'Quiet Owner', kind: 'INDIVIDUAL', phone: '0700000412' },
        201,
      )
    ).data;
    const quietProp = (
      await post(
        agency,
        '/properties',
        { name: 'Quiet House', code: 'QTH', landlordId: quietLl.id },
        201,
      )
    ).data;
    const quietUnit = (
      await post(
        agency,
        '/units',
        { propertyId: quietProp.id, number: 'Q1', rentAmount: KES(15000) },
        201,
      )
    ).data;
    const quietTy = (
      await post(
        agency,
        '/tenancies',
        {
          unitId: quietUnit.id,
          tenant: { firstName: 'Eve', lastName: 'W', phone: '0712440012' },
          startDate: day(-20),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    outbox.length = 0;
    await post(agency, `/tenancies/${quietTy.id}/notice`, { endDate: day(30) });
    expect(outbox.filter((m) => m.channel === 'email')).toHaveLength(0);

    // LANDLORD-kind org -> nothing sent to landlords even if a Landlord record is attached.
    const selfLl = await t.prisma.landlord.create({
      data: {
        orgId: ownerOrgId,
        code: 'LL-SELF',
        kind: 'INDIVIDUAL',
        name: 'Self Landlord Record',
        phone: '+254700000499',
        email: 'self-ll@example.invalid',
        userId: lucyRow.userId!,
      },
    });
    const selfProp = (await post(owner, '/properties', { name: 'Self Court', code: 'SLF' }, 201))
      .data;
    await t.prisma.property.update({
      where: { id: selfProp.id },
      data: { landlordId: selfLl.id },
    });
    const selfUnit = (
      await post(
        owner,
        '/units',
        { propertyId: selfProp.id, number: 'S1', rentAmount: KES(16000) },
        201,
      )
    ).data;
    const selfTy = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: selfUnit.id,
          tenant: { firstName: 'Frank', lastName: 'M', phone: '0712440013' },
          startDate: day(-20),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    const beforeCount = await t.prisma.userNotification.count({
      where: { userId: lucyRow.userId! },
    });
    outbox.length = 0;
    await post(owner, `/tenancies/${selfTy.id}/notice`, { endDate: day(30) });
    const afterCount = await t.prisma.userNotification.count({
      where: { userId: lucyRow.userId! },
    });
    expect(afterCount).toBe(beforeCount);
    expect(outbox.filter((m) => m.to === 'self-ll@example.invalid')).toHaveLength(0);
  });

  // ── Part D: Final bill (move-out meter reading) ─────────────────────────────

  it('5. issues a final bill ADHOC invoice for unbilled move-out reading, locks the reading, stores finalBillInvoiceId, audits, and updates deposit settlement hint', async () => {
    const p = (await post(owner, '/properties', { name: 'Meter Court', code: 'MTR' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'M1', rentAmount: KES(20000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        { propertyId: p.id, name: 'Water', kind: 'METERED', unitRate: KES(150), unitLabel: 'm³' },
        201,
      )
    ).data;
    const meter = (
      await post(
        owner,
        '/meters',
        { unitId: u.id, chargeTypeId: water.id, serialNo: 'W-M1', initialReading: '90' },
        201,
      )
    ).data;

    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Grace', lastName: 'N', phone: '0712440021' },
          startDate: day(-60),
          depositHeld: KES(20000),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;

    // Prior billed reading of 100 on an earlier invoice.
    const priorInv = (
      await post(
        owner,
        '/invoices',
        {
          tenancyId: ty.id,
          dueDate: day(-30),
          lines: [{ description: 'Prior water', amount: KES(1500) }],
        },
        201,
      )
    ).data;
    await put(owner, '/meter-readings', {
      period: PREV_PERIOD,
      readings: [{ meterId: meter.id, current: '100' }],
    });
    const priorReading = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: meter.id, period: PREV_PERIOD } },
    });
    await t.prisma.meterReading.update({
      where: { id: priorReading.id },
      data: { readAt: nairobiNoon(day(-32)), invoiceId: priorInv.id },
    });

    // Move out 2 days ago and record unbilled move-out reading of 112 on endDate.
    const endDate = day(-2);
    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate });
    await put(owner, '/meter-readings', {
      period: PERIOD,
      readings: [{ meterId: meter.id, current: '112' }],
    });
    const readingRow = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: meter.id, period: PERIOD } },
    });
    await t.prisma.meterReading.update({
      where: { id: readingRow.id },
      data: { readAt: nairobiNoon(endDate) },
    });

    // Deposit settlement view hints that final bill should be issued first.
    const dsBefore = (await get(owner, `/tenancies/${ty.id}/deposit-settlement`)).data;
    expect(dsBefore.needsFinalBill).toBe(true);

    const preview = (await get(owner, `/tenancies/${ty.id}/final-bill/preview`)).data;
    expect(preview).toMatchObject({
      tenancyId: ty.id,
      status: 'ENDED',
      finalBillInvoiceId: null,
      finalBillSkippedReason: null,
      hasMeteredCharges: true,
      missingMeters: [],
      total: KES(1800),
    });
    expect(preview.lines).toHaveLength(1);
    expect(preview.lines[0]).toMatchObject({
      kind: 'CHARGE',
      quantity: '12.000',
      unitAmount: KES(150),
      amount: KES(1800),
      description: 'Final reading — Water (100.000 to 112.000 m³)',
    });

    const issued = (await post(owner, `/tenancies/${ty.id}/final-bill`, {})).data;
    expect(issued.finalBillSkippedReason).toBeNull();
    expect(issued.invoice).toMatchObject({
      kind: 'ADHOC',
      status: 'ISSUED',
      total: KES(1800),
    });
    expect(issued.invoice.lines).toHaveLength(1);
    expect(issued.invoice.lines[0]).toMatchObject({
      kind: 'CHARGE',
      description: 'Final reading — Water (100.000 to 112.000 m³)',
      amount: KES(1800),
    });

    const lockedReading = await t.prisma.meterReading.findUniqueOrThrow({
      where: { id: readingRow.id },
    });
    expect(lockedReading.invoiceId).toBe(issued.invoice.id);

    const tyAfter = (await get(owner, `/tenancies/${ty.id}`)).data;
    expect(tyAfter.finalBillInvoiceId).toBe(issued.invoice.id);
    expect(tyAfter.finalBillInvoiceNumber).toBe(issued.invoice.number);

    const dsAfter = (await get(owner, `/tenancies/${ty.id}/deposit-settlement`)).data;
    expect(dsAfter.needsFinalBill).toBe(false);
    expect(
      dsAfter.suggestions.unpaidInvoices.some((i: { id: string }) => i.id === issued.invoice.id),
    ).toBe(true);

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId: ownerOrgId, action: 'tenancy.final_bill', entityId: ty.id },
    });
    expect(audit).toBeTruthy();
  });

  it('6. enforces missing reading (409 FINAL_READING_MISSING), skip with reason, duplicate (409 FINAL_BILL_EXISTS), not ended (409 TENANCY_NOT_ENDED), no metered charges, and scope 404', async () => {
    const p = (await post(owner, '/properties', { name: 'Skip Court', code: 'SKP' }, 201)).data;
    const u1 = (
      await post(owner, '/units', { propertyId: p.id, number: 'K1', rentAmount: KES(15000) }, 201)
    ).data;
    const u2 = (
      await post(owner, '/units', { propertyId: p.id, number: 'K2', rentAmount: KES(15000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        {
          propertyId: p.id,
          name: 'Water',
          kind: 'METERED',
          unitRate: KES(120),
          unitLabel: 'm³',
          unitIds: [u1.id],
        },
        201,
      )
    ).data;
    const meter = (
      await post(
        owner,
        '/meters',
        { unitId: u1.id, chargeTypeId: water.id, serialNo: 'W-K1', initialReading: '50' },
        201,
      )
    ).data;

    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u1.id,
          tenant: { firstName: 'Hassan', lastName: 'A', phone: '0712440022' },
          startDate: day(-40),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;

    // Active tenancy -> 409 TENANCY_NOT_ENDED
    const notEnded = await post(owner, `/tenancies/${ty.id}/final-bill`, {}, 409);
    expect(notEnded.error.code).toBe('TENANCY_NOT_ENDED');

    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: day(-1) });

    // Cross-org -> 404
    await get(other, `/tenancies/${ty.id}/final-bill/preview`, 404);
    await post(other, `/tenancies/${ty.id}/final-bill`, {}, 404);

    // Property-scoped staff without access to p -> 404
    const pOther = (await post(owner, '/properties', { name: 'Other Prop', code: 'OTP' }, 201))
      .data;
    const accRole = await roleId(t, owner, 'ACCOUNTANT');
    await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Scoped',
        lastName: 'Acc',
        email: 'scoped-s4@example.invalid',
        roleId: accRole,
        propertyIds: [pOther.id],
      },
      201,
    );
    const scopedMgr = await acceptInvite(t, 'scoped-s4@example.invalid');
    await get(scopedMgr, `/tenancies/${ty.id}/final-bill/preview`, 404);

    // Missing reading -> 409 FINAL_READING_MISSING listing the meter
    const missing = await post(owner, `/tenancies/${ty.id}/final-bill`, {}, 409);
    expect(missing.error.code).toBe('FINAL_READING_MISSING');
    expect(missing.error.message).toContain('Water (W-K1)');
    expect(missing.error.details).toEqual([{ field: meter.id, message: 'Water (W-K1)' }]);

    // Skip with reason -> no invoice, reason stored, audited
    const skipped = (
      await post(owner, `/tenancies/${ty.id}/final-bill`, {
        skip: true,
        reason: 'Meter removed before move-out inspection',
      })
    ).data;
    expect(skipped).toMatchObject({
      invoice: null,
      finalBillSkippedReason: 'Meter removed before move-out inspection',
    });

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId: ownerOrgId, action: 'tenancy.final_bill', entityId: ty.id },
    });
    expect(audit).toBeTruthy();

    // Calling a second time -> 409 FINAL_BILL_EXISTS
    const dup = await post(owner, `/tenancies/${ty.id}/final-bill`, {}, 409);
    expect(dup.error.code).toBe('FINAL_BILL_EXISTS');

    // Unit with no metered charges -> 200 with 'No metered charges'
    const tyNoMeter = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u2.id,
          tenant: { firstName: 'Irene', lastName: 'B', phone: '0712440023' },
          startDate: day(-30),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${tyNoMeter.id}/move-out`, { endDate: day(-1) });
    const noMeterRes = (await post(owner, `/tenancies/${tyNoMeter.id}/final-bill`, {})).data;
    expect(noMeterRes).toMatchObject({
      invoice: null,
      finalBillSkippedReason: 'No metered charges',
    });
  });

  it('7. keeps old move-out readings off the next tenant monthly invoice both on next-day and same-day changeovers', async () => {
    const p = (await post(owner, '/properties', { name: 'Changeover Court', code: 'CHG' }, 201))
      .data;
    const uNextDay = (
      await post(owner, '/units', { propertyId: p.id, number: 'C1', rentAmount: KES(18000) }, 201)
    ).data;
    const uSameDay = (
      await post(owner, '/units', { propertyId: p.id, number: 'C2', rentAmount: KES(18000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        { propertyId: p.id, name: 'Water', kind: 'METERED', unitRate: KES(100), unitLabel: 'm³' },
        201,
      )
    ).data;
    const mNextDay = (
      await post(
        owner,
        '/meters',
        { unitId: uNextDay.id, chargeTypeId: water.id, serialNo: 'W-C1', initialReading: '200' },
        201,
      )
    ).data;
    const mSameDay = (
      await post(
        owner,
        '/meters',
        { unitId: uSameDay.id, chargeTypeId: water.id, serialNo: 'W-C2', initialReading: '300' },
        201,
      )
    ).data;

    // Use the 14th/15th of PREV_PERIOD (always in the past and <= 28th billingDay cap).
    const oldStart = `${PREV_PERIOD}-01`;
    const prevDay = `${PREV_PERIOD}-14`;
    const changeoverDay = `${PREV_PERIOD}-15`;
    const billingDay = 15;

    // ── Case A: New tenancy starts the day AFTER move-out ──
    const old1 = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: uNextDay.id,
          tenant: { firstName: 'OldOne', lastName: 'T', phone: '0712440031' },
          startDate: oldStart,
          billingDay: 1,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${old1.id}/move-out`, { endDate: prevDay });
    await put(owner, '/meter-readings', {
      period: PREV_PERIOD,
      readings: [{ meterId: mNextDay.id, current: '215' }],
    });
    const rNextDay = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: mNextDay.id, period: PREV_PERIOD } },
    });
    await t.prisma.meterReading.update({
      where: { id: rNextDay.id },
      data: { readAt: nairobiNoon(prevDay) },
    });

    const new1 = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: uNextDay.id,
          tenant: { firstName: 'NewOne', lastName: 'T', phone: '0712440032' },
          startDate: changeoverDay,
          billingDay,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;

    // ── Case B (Owner go-ahead #1): Move-out and move-in on the SAME day, one reading that day ──
    const old2 = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: uSameDay.id,
          tenant: { firstName: 'OldSame', lastName: 'T', phone: '0712440033' },
          startDate: oldStart,
          billingDay: 1,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${old2.id}/move-out`, { endDate: changeoverDay });
    await put(owner, '/meter-readings', {
      period: PREV_PERIOD,
      readings: [{ meterId: mSameDay.id, current: '310' }],
    });
    const rSameDay = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: mSameDay.id, period: PREV_PERIOD } },
    });
    await t.prisma.meterReading.update({
      where: { id: rSameDay.id },
      data: { readAt: nairobiNoon(changeoverDay) },
    });

    const new2 = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: uSameDay.id,
          tenant: { firstName: 'NewSame', lastName: 'T', phone: '0712440034' },
          startDate: changeoverDay,
          billingDay,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;

    // Preview & run monthly invoices for changeoverDay (before either old tenant's final bill is issued!)
    const runPreview = (await get(owner, `/invoices/run/preview?date=${changeoverDay}`)).data;
    const itemNew1 = runPreview.items.find((i: { tenancyId: string }) => i.tenancyId === new1.id);
    const itemNew2 = runPreview.items.find((i: { tenancyId: string }) => i.tenancyId === new2.id);
    expect(itemNew1).toBeTruthy();
    expect(itemNew2).toBeTruthy();
    expect(itemNew1.missingReadings).toEqual([]);
    expect(itemNew2.missingReadings).toEqual([]);
    expect(itemNew1.lines.filter((l: { kind: string }) => l.kind !== 'RENT')).toEqual([]);
    expect(itemNew2.lines.filter((l: { kind: string }) => l.kind !== 'RENT')).toEqual([]);

    const runRes = (await post(owner, '/invoices/run', { date: changeoverDay })).data;
    expect(runRes.created).toBe(2);

    const new1Invoices = (await get(owner, `/invoices?tenancyId=${new1.id}`)).data;
    const new2Invoices = (await get(owner, `/invoices?tenancyId=${new2.id}`)).data;
    expect(new1Invoices).toHaveLength(1);
    expect(new2Invoices).toHaveLength(1);
    const new1Full = (await get(owner, `/invoices/${new1Invoices[0].id}`)).data;
    const new2Full = (await get(owner, `/invoices/${new2Invoices[0].id}`)).data;
    expect(new1Full.lines.every((l: { kind: string }) => l.kind === 'RENT')).toBe(true);
    expect(new2Full.lines.every((l: { kind: string }) => l.kind === 'RENT')).toBe(true);

    // Now issue final bills on both old tenancies -> each old tenant gets their move-out reading!
    const fb1 = (await post(owner, `/tenancies/${old1.id}/final-bill`, {})).data;
    expect(fb1.invoice.total).toBe(KES(1500)); // (215 - 200) * 100
    const fb2 = (await post(owner, `/tenancies/${old2.id}/final-bill`, {})).data;
    expect(fb2.invoice.total).toBe(KES(1000)); // (310 - 300) * 100
  });

  it('a reading taken after the next tenant moved in (within the 7-day grace) is the new tenant’s, not the old final bill’s', async () => {
    const p = (await post(owner, '/properties', { name: 'Overlap Court', code: 'OVL' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'O1', rentAmount: KES(18000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        { propertyId: p.id, name: 'Water', kind: 'METERED', unitRate: KES(100), unitLabel: 'm³' },
        201,
      )
    ).data;
    const m = (
      await post(
        owner,
        '/meters',
        { unitId: u.id, chargeTypeId: water.id, serialNo: 'W-O1', initialReading: '400' },
        201,
      )
    ).data;

    // Old tenant out on the 15th, new tenant in on the 17th, reading on the 20th.
    const old = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Leaving', lastName: 'T', phone: '0712440041' },
          startDate: `${PREV_PERIOD}-01`,
          billingDay: 1,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${old.id}/move-out`, { endDate: `${PREV_PERIOD}-15` });
    const incoming = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Arriving', lastName: 'T', phone: '0712440042' },
          startDate: `${PREV_PERIOD}-17`,
          billingDay: 20,
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await put(owner, '/meter-readings', {
      period: PREV_PERIOD,
      readings: [{ meterId: m.id, current: '420' }],
    });
    const r = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: m.id, period: PREV_PERIOD } },
    });
    await t.prisma.meterReading.update({
      where: { id: r.id },
      data: { readAt: nairobiNoon(`${PREV_PERIOD}-20`) },
    });

    // The old tenant's final bill does not take it, even though the 20th is within 15th + 7.
    const missing = await post(owner, `/tenancies/${old.id}/final-bill`, {}, 409);
    expect(missing.error.code).toBe('FINAL_READING_MISSING');

    // The new tenant's monthly invoice bills it: (420 - 400) × 100.
    await post(owner, '/invoices/run', { date: `${PREV_PERIOD}-20` });
    const invoices = (await get(owner, `/invoices?tenancyId=${incoming.id}`)).data;
    const full = (await get(owner, `/invoices/${invoices[0].id}`)).data;
    const water20 = full.lines.find((l: { kind: string }) => l.kind === 'CHARGE');
    expect(water20.amount).toBe(KES(2000));
    expect((await t.prisma.meterReading.findUniqueOrThrow({ where: { id: r.id } })).invoiceId).toBe(
      invoices[0].id,
    );
  });

  it('8. includes a reading taken up to 7 days after endDate and excludes one taken 8 days after', async () => {
    const p = (await post(owner, '/properties', { name: 'Window Court', code: 'WND' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'W1', rentAmount: KES(15000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        { propertyId: p.id, name: 'Water', kind: 'METERED', unitRate: KES(100), unitLabel: 'm³' },
        201,
      )
    ).data;
    const meter = (
      await post(
        owner,
        '/meters',
        { unitId: u.id, chargeTypeId: water.id, serialNo: 'W-WND', initialReading: '10' },
        201,
      )
    ).data;

    const endDate = day(-10);
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Jane', lastName: 'K', phone: '0712440041' },
          startDate: day(-50),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate });

    await put(owner, '/meter-readings', {
      period: PERIOD,
      readings: [{ meterId: meter.id, current: '22' }],
    });
    const reading = await t.prisma.meterReading.findUniqueOrThrow({
      where: { meterId_period: { meterId: meter.id, period: PERIOD } },
    });

    // 8 days after endDate -> excluded -> FINAL_READING_MISSING
    await t.prisma.meterReading.update({
      where: { id: reading.id },
      data: { readAt: nairobiNoon(day(-2)) }, // -10 + 8 = -2
    });
    const prev8 = (await get(owner, `/tenancies/${ty.id}/final-bill/preview`)).data;
    expect(prev8.lines).toEqual([]);
    expect(prev8.missingMeters).toHaveLength(1);
    const err8 = await post(owner, `/tenancies/${ty.id}/final-bill`, {}, 409);
    expect(err8.error.code).toBe('FINAL_READING_MISSING');

    // 7 days after endDate -> included -> issues cleanly
    await t.prisma.meterReading.update({
      where: { id: reading.id },
      data: { readAt: nairobiNoon(day(-3)) }, // -10 + 7 = -3
    });
    const prev7 = (await get(owner, `/tenancies/${ty.id}/final-bill/preview`)).data;
    expect(prev7.missingMeters).toEqual([]);
    expect(prev7.total).toBe(KES(1200));

    const issued = (await post(owner, `/tenancies/${ty.id}/final-bill`, {})).data;
    expect(issued.invoice.total).toBe(KES(1200));
  });

  it('9. counts FINAL_BILLS_PENDING on dashboard, filters /tenancies?finalBill=pending, and clears when issued or skipped', async () => {
    const p = (await post(owner, '/properties', { name: 'Dash Court', code: 'DSH' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'D1', rentAmount: KES(14000) }, 201)
    ).data;
    const water = (
      await post(
        owner,
        '/charge-types',
        { propertyId: p.id, name: 'Water', kind: 'METERED', unitRate: KES(100), unitLabel: 'm³' },
        201,
      )
    ).data;
    await post(
      owner,
      '/meters',
      { unitId: u.id, chargeTypeId: water.id, serialNo: 'W-DSH', initialReading: '0' },
      201,
    );
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Kevin', lastName: 'O', phone: '0712440051' },
          startDate: day(-40),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: day(-3) });

    const dash1 = (await get(owner, '/reports/dashboard')).data;
    expect(dash1.actions).toEqual(
      expect.arrayContaining([{ kind: 'FINAL_BILLS_PENDING', count: 1 }]),
    );
    const pending1 = (await get(owner, '/tenancies?finalBill=pending')).data;
    expect(pending1.map((x: { id: string }) => x.id)).toEqual([ty.id]);

    await post(owner, `/tenancies/${ty.id}/final-bill`, {
      skip: true,
      reason: 'Included manually on deposit settlement',
    });

    const dash2 = (await get(owner, '/reports/dashboard')).data;
    expect(
      dash2.actions.find((a: { kind: string }) => a.kind === 'FINAL_BILLS_PENDING'),
    ).toBeUndefined();
    const pending2 = (await get(owner, '/tenancies?finalBill=pending')).data;
    expect(pending2).toEqual([]);
  });

  // ── Part E: Tenant portal after move-out & 12-month archive ─────────────────

  it('10. ended 3 months ago: tenant sees tenancy, invoices & deposit statement, can pay owed balance, while create endpoints are refused', async () => {
    const p = (await post(owner, '/properties', { name: 'Recent End', code: 'REC' }, 201)).data;
    // Property-scoped STK channel to verify ended tenancies still resolve their property channel!
    await setUpStkChannel(owner, ownerUp, [p.id]);
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'R1', rentAmount: KES(18000) }, 201)
    ).data;
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Lilian', lastName: 'M', phone: '0712440061' },
          startDate: day(-180),
          depositHeld: KES(18000),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    const inv = (
      await post(
        owner,
        '/invoices',
        {
          tenancyId: ty.id,
          dueDate: day(-95),
          lines: [{ description: 'Final month balance', amount: KES(4500) }],
        },
        201,
      )
    ).data;

    const endThreeMonthsAgo = day(-90);
    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: endThreeMonthsAgo });
    await put(owner, `/tenancies/${ty.id}/deposit-settlement`, {
      deductions: [{ kind: 'DAMAGE', reason: 'Broken window latch', amount: KES(1500) }],
    });
    const sent = (await post(owner, `/tenancies/${ty.id}/deposit-settlement/send`, {})).data
      .settlement;

    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {});
    const { session: lilian } = await otpSignIn('0712440061');

    const overview = (await get(lilian, '/tenant/accounts/overview')).data;
    expect(overview.homes).toBe(0); // dashboard "My homes" ignores ended homes
    expect(overview.tenancies).toHaveLength(1);
    expect(overview.tenancies[0]).toMatchObject({
      id: ty.id,
      status: 'ENDED',
      endDate: endThreeMonthsAgo,
    });

    const invoices = (await get(lilian, `/tenant/accounts/${ty.tenant.id}/invoices`)).data;
    expect(invoices.map((i: { id: string }) => i.id)).toEqual([inv.id]);

    const ds = (
      await get(lilian, `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`)
    ).data;
    expect(ds.status).toBe('SENT_TO_TENANT');
    await post(
      lilian,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement/agree`,
      { sentAt: sent.sentAt },
    );

    // Can initiate M-Pesa STK payment for owed amount
    const payRes = (
      await post(lilian, `/tenant/accounts/${ty.tenant.id}/pay`, { amount: KES(4500) }, 202, {
        'Idempotency-Key': 's4-ended-pay-1',
      })
    ).data;
    expect(payRes.id).toBeTruthy();
    expect(fake.stkPushes).toHaveLength(1);

    // Create endpoints are refused
    const reqErr = await post(
      lilian,
      `/tenant/accounts/${ty.tenant.id}/requests`,
      { category: 'PLUMBING', title: 'Leaking tap', description: 'Kitchen sink tap drips' },
      409,
    );
    expect(reqErr.error.code).toBe('NO_ACTIVE_TENANCY');

    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 80 } },
    })
      .png()
      .toBuffer();
    const upRes = await t
      .http()
      .post(`/api/v1/tenant/accounts/${ty.tenant.id}/uploads`)
      .set(auth(lilian))
      .attach('file', png, { filename: 'leak.png', contentType: 'image/png' });
    expect(upRes.status).toBe(409);
    expect(upRes.body.error.code).toBe('NO_ACTIVE_TENANCY');

    const noticeGetErr = await get(
      lilian,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice?moveOutDate=${day(30)}`,
      409,
    );
    expect(noticeGetErr.error.code).toBe('TENANCY_ENDED');
    const noticePostErr = await post(
      lilian,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/notice`,
      { moveOutDate: day(30) },
      409,
    );
    expect(noticePostErr.error.code).toBe('TENANCY_ENDED');
  });

  it('11. ended 13 months ago: archived at balance 0 (overview omits, GET -> 404 TENANCY_ARCHIVED, drops from mine(), sign-in succeeds with hasArchivedTenancies & preserves staff/landlord roles), and stays visible & payable when balance > 0', async () => {
    await setUpStkChannel();
    const p = (await post(owner, '/properties', { name: 'Archive Court', code: 'ARC' }, 201)).data;
    const u = (
      await post(owner, '/units', { propertyId: p.id, number: 'X1', rentAmount: KES(16000) }, 201)
    ).data;
    const oldPhone = '0712440071';
    const ty = (
      await post(
        owner,
        '/tenancies',
        {
          unitId: u.id,
          tenant: { firstName: 'Moses', lastName: 'W', phone: oldPhone },
          startDate: day(-500),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    // Issue a historic invoice and pay it off so balance === 0, while having an invoice id to test GET 404.
    const paidInv = (
      await post(
        owner,
        '/invoices',
        {
          tenancyId: ty.id,
          dueDate: day(-420),
          lines: [{ description: 'Old rent', amount: KES(16000) }],
        },
        201,
      )
    ).data;
    const cash = (await post(owner, '/payment-channels', { kind: 'CASH', name: 'Cash Desk' }, 201))
      .data;
    await post(
      owner,
      '/payments',
      {
        tenantId: ty.tenant.id,
        channelId: cash.id,
        amount: KES(16000),
        receivedAt: day(-419),
      },
      201,
    );

    const endThirteenMonthsAgo = day(-400);
    await post(owner, `/tenancies/${ty.id}/move-out`, { endDate: endThirteenMonthsAgo });
    await post(owner, `/tenants/${ty.tenant.id}/portal-access`, {});

    // Owner go-ahead #2: person whose tenant accounts are ALL archived can still sign in!
    const { session: moses, data: mosesLogin } = await otpSignIn(oldPhone);
    expect(mosesLogin.tenantOf).toEqual([]);
    expect(mosesLogin.hasArchivedTenancies).toBe(true);
    const me = (await get(moses, '/me')).data;
    expect(me.tenantOf).toEqual([]);
    expect(me.hasArchivedTenancies).toBe(true);

    // Drops out of mine() and overview
    expect((await get(moses, '/tenant/accounts')).data).toEqual([]);
    const cons = (await get(moses, '/tenant/accounts/overview')).data;
    expect(cons.tenancies).toEqual([]);
    expect(cons.accounts).toEqual([]);
    const singleOverview = (await get(moses, `/tenant/accounts/${ty.tenant.id}`)).data;
    expect(singleOverview.tenancies).toEqual([]);

    // GET endpoints for the archived tenancy & its invoices return 404 TENANCY_ARCHIVED
    for (const path of [
      `/tenant/accounts/${ty.tenant.id}/invoices`,
      `/tenant/accounts/${ty.tenant.id}/invoices?tenancyId=${ty.id}`,
      `/tenant/accounts/${ty.tenant.id}/invoices/${paidInv.id}`,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/inspections`,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/lease/pdf`,
      `/tenant/accounts/${ty.tenant.id}/tenancies/${ty.id}/deposit-settlement`,
    ]) {
      const err = await get(moses, path, 404);
      expect(err.error.code).toBe('TENANCY_ARCHIVED');
      expect(err.error.message).toBe(
        'This home was archived 12 months after you moved out. Contact Slice Four Homes for your records.',
      );
    }

    // Owner go-ahead #2: if the same person is ALSO staff or a landlord, those roles are unaffected!
    const { owner: agency } = await onboardOrg(t, admin, {
      name: 'Dual Role Agency',
      kind: 'AGENCY',
      ownerEmail: 'dual-agency@example.invalid',
      ownerPhone: '+254700000477',
    });
    const mosesLandlord = (
      await post(
        agency,
        '/landlords',
        { name: 'Moses Owner', kind: 'INDIVIDUAL', phone: oldPhone },
        201,
      )
    ).data;
    await post(agency, `/landlords/${mosesLandlord.id}/portal-access`, {});
    const staffRole = await roleId(t, agency, 'ACCOUNTANT');
    await t.prisma.membership.create({
      data: {
        orgId: agency.body.activeOrganization!.id,
        userId: moses.body.user.id,
        roleId: staffRole,
        status: 'ACTIVE',
      },
    });

    const { data: dualLogin } = await otpSignIn(oldPhone);
    expect(dualLogin.tenantOf).toEqual([]);
    expect(dualLogin.hasArchivedTenancies).toBe(true);
    expect(dualLogin.organizations.map((o: { id: string }) => o.id)).toContain(
      agency.body.activeOrganization!.id,
    );
    expect(dualLogin.ownerOf).toEqual([expect.objectContaining({ landlordId: mosesLandlord.id })]);

    // Now add an unpaid charge so balance > 0 -> no longer archived: visible and payable!
    const unpaid = (
      await post(
        owner,
        '/invoices',
        {
          tenancyId: ty.id,
          dueDate: day(-395),
          lines: [{ description: 'Unpaid repair', amount: KES(3200) }],
        },
        201,
      )
    ).data;

    const mineWithDebt = (await get(moses, '/tenant/accounts')).data;
    expect(mineWithDebt).toHaveLength(1);
    expect(mineWithDebt[0].tenantId).toBe(ty.tenant.id);

    const meWithDebt = (await get(moses, '/me')).data;
    expect(meWithDebt.tenantOf).toHaveLength(1);
    expect(Boolean(meWithDebt.hasArchivedTenancies)).toBe(false);

    const consWithDebt = (await get(moses, '/tenant/accounts/overview')).data;
    expect(consWithDebt.tenancies.map((x: { id: string }) => x.id)).toEqual([ty.id]);
    const invsWithDebt = (await get(moses, `/tenant/accounts/${ty.tenant.id}/invoices`)).data;
    expect(invsWithDebt.map((i: { id: string }) => i.id)).toContain(unpaid.id);

    const payWithDebt = (
      await post(moses, `/tenant/accounts/${ty.tenant.id}/pay`, { amount: KES(3200) }, 202, {
        'Idempotency-Key': 's4-archived-debt-pay',
      })
    ).data;
    expect(payWithDebt.id).toBeTruthy();
    expect(fake.stkPushes).toHaveLength(1);
  });
});

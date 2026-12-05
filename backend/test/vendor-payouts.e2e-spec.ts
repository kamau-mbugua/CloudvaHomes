import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { PayoutsService } from '../src/modules/agency/payouts.service.js';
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
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const TODAY = todayInNairobi();
const PERIOD = periodOf(TODAY);
const day = (offset: number) => formatDateOnly(addDays(parseDateOnly(TODAY), offset));
const KES = (major: number) => major * 100;

function nextMonthDate(yyyyMm: string): string {
  const [y, m] = yyyyMm.split('-').map(Number) as [number, number];
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-05`;
}

class FakeDaraja extends DarajaClient {
  b2cCalls: B2cRequest[] = [];
  b2cError: Error | null = null;
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'C' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: '' });
  }
  registerC2b() {
    return Promise.resolve();
  }
  override b2c(_t: unknown, r: B2cRequest): Promise<B2cAccepted> {
    if (this.b2cError) return Promise.reject(this.b2cError);
    this.b2cCalls.push(r);
    const n = this.b2cCalls.length;
    return Promise.resolve({ conversationId: `AG_${n}`, originatorConversationId: `OC_${n}` });
  }
}

type Res = { status: number; body: any; headers?: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Paying vendors by M-Pesa B2C & withholding tax (phase 18, slice 4, e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let admin: Session;
  let owner: Session;
  let ownerUp: string;
  let orgId: string;
  let seq = 0;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const put = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const patch = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);

  const pubPost = (token: string, sub: string, body: object = {}) =>
    t
      .http()
      .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}${sub}`)
      .send(body);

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
    outbox.length = 0;
    fake.b2cCalls = [];
    fake.b2cError = null;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const created = await onboardOrg(t, admin, {
      name: 'Vendor Payout Agency',
      kind: 'AGENCY',
      ownerEmail: 'vp-owner@example.invalid',
      ownerPhone: '+254700000091',
    });
    owner = created.owner;
    orgId = created.orgId;
    ownerUp = await stepUp(t, owner, '+254700000091');
  });

  async function setUpB2c(s: Session = owner, step = ownerUp) {
    return (
      await put(
        '/payout-accounts/b2c',
        {
          name: 'Vendor B2C',
          shortcode: '600922',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'b2c-consumer-key',
          consumerSecret: 'b2c-consumer-secret',
          securityCredential: 'c2VjdXJpdHktY3JlZGVudGlhbC1zYW1wbGU=',
        },
        200,
        s,
        { 'X-Step-Up': step },
      )
    ).data as { id: string; callbackUrls: { result: string; timeout: string } };
  }

  const postB2cResult = (
    url: string,
    opts: {
      n: number;
      code?: number;
      amountKes?: number;
      receipt?: string;
      desc?: string;
    },
  ) => {
    const code = opts.code ?? 0;
    const receipt = opts.receipt ?? `VBR${opts.n}XK2L9P`;
    return t
      .http()
      .post(new URL(url).pathname)
      .send({
        Result: {
          ResultType: 0,
          ResultCode: code,
          ResultDesc:
            opts.desc ??
            (code === 0
              ? 'The service request is processed successfully.'
              : 'The balance is insufficient for the transaction.'),
          OriginatorConversationID: `OC_${opts.n}`,
          ConversationID: `AG_${opts.n}`,
          TransactionID: code === 0 ? receipt : '',
          ...(code === 0
            ? {
                ResultParameters: {
                  ResultParameter: [
                    ...(opts.amountKes !== undefined
                      ? [{ Key: 'TransactionAmount', Value: opts.amountKes }]
                      : []),
                    { Key: 'TransactionReceipt', Value: receipt },
                  ],
                },
              }
            : {}),
        },
      });
  };

  async function seedLandlord(
    s: Session = owner,
    opts: { name?: string; mpesaPhone?: string; step?: string } = {},
  ) {
    seq += 1;
    const landlord = (
      await post(
        '/landlords',
        {
          kind: 'INDIVIDUAL',
          name: opts.name ?? `Landlord ${seq}`,
          phone: `+25471100${String(seq).padStart(4, '0')}`,
          email: `ll-${seq}@example.invalid`,
        },
        201,
        s,
      )
    ).data as { id: string; name: string };
    if (opts.mpesaPhone) {
      await put(
        `/landlords/${landlord.id}/payout`,
        { method: 'MPESA', phone: opts.mpesaPhone },
        200,
        s,
        { 'X-Step-Up': opts.step ?? ownerUp },
      );
    }
    return landlord;
  }

  async function seedPropertyAndUnit(
    s: Session = owner,
    opts: { code?: string; landlordId?: string } = {},
  ) {
    seq += 1;
    const code = opts.code ?? `VP${seq}`;
    const landlordId = opts.landlordId ?? (await seedLandlord(s)).id;
    const prop = (
      await post(
        '/properties',
        {
          name: `Property ${code}`,
          code,
          landlordId,
        },
        201,
        s,
      )
    ).data;
    const unit = (
      await post(
        '/units',
        { propertyId: prop.id, number: `U${seq}`, rentAmount: KES(25000) },
        201,
        s,
      )
    ).data;
    return { prop, unit, landlordId };
  }

  async function seedVendor(
    s: Session = owner,
    opts: {
      name?: string;
      phone?: string;
      kraPin?: string;
      mpesaPhone?: string;
      step?: string;
    } = {},
  ) {
    seq += 1;
    const vendor = (
      await post(
        '/vendors',
        {
          name: opts.name ?? `Vendor ${seq}`,
          phone: opts.phone ?? `072210${String(seq).padStart(4, '0')}`,
          trades: ['PLUMBING'],
          ...(opts.kraPin ? { kraPin: opts.kraPin } : {}),
        },
        201,
        s,
      )
    ).data as { id: string; name: string };
    if (opts.mpesaPhone) {
      await put(
        `/vendors/${vendor.id}/payout`,
        { method: 'MPESA', phone: opts.mpesaPhone },
        200,
        s,
        { 'X-Step-Up': opts.step ?? ownerUp },
      );
    }
    return vendor;
  }

  async function createVerifiedBill(opts: {
    s?: Session;
    unitId: string;
    vendorId: string;
    amount: number;
    withholdingExempt?: boolean;
    withholdingExemptReason?: string;
  }) {
    const s = opts.s ?? owner;
    const job = (
      await post(
        '/maintenance-requests',
        {
          unitId: opts.unitId,
          title: 'Pipe repair',
          description: 'Fix leaking pipe',
          category: 'PLUMBING',
          priority: 'HIGH',
        },
        201,
        s,
      )
    ).data;
    const wo = (
      await post(
        `/maintenance-requests/${job.id}/work-orders`,
        {
          vendorId: opts.vendorId,
          quoteRequired: false,
          agreedAmount: opts.amount,
          send: true,
          notify: false,
        },
        201,
        s,
      )
    ).data;
    const url: string = (await get(`/work-orders/${wo.id}/link`, 200, s)).data.url;
    const token = url.split('/w/')[1]!;
    check(await pubPost(token, '/done', { note: 'Fixed' }), 200);

    const verified = (
      await post(
        `/work-orders/${wo.id}/verify`,
        {
          payer: 'OWNER',
          billAmount: opts.amount,
          ...(opts.withholdingExempt !== undefined
            ? { withholdingExempt: opts.withholdingExempt }
            : {}),
          ...(opts.withholdingExemptReason !== undefined
            ? { withholdingExemptReason: opts.withholdingExemptReason }
            : {}),
        },
        200,
        s,
      )
    ).data;
    return { job, wo: verified, bill: verified.bill };
  }

  it('1. withholding off: verify creates bill with zero withholding, net === gross, exempt fields ignored', async () => {
    const { unit } = await seedPropertyAndUnit();
    const vendor = await seedVendor();

    const { bill } = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
      withholdingExempt: true,
      withholdingExemptReason: 'Ignored when off',
    });

    expect(bill.amount).toBe(KES(1000));
    expect(bill.netAmount).toBe(KES(1000));
    expect(bill.withholding).toBeNull();
    const row = await t.prisma.vendorBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(row.withholdingAmount).toBe(0n);
    expect(row.withholdingExemptReason).toBeNull();
  });

  it('2. withholding on: 3% math, gross on expense & landlord ledger, rounding half-up, exempt validation', async () => {
    await patch('/organization', { withholdingTax: { enabled: true, rateBps: 300 } }, 200, owner, {
      'X-Step-Up': ownerUp,
    });
    const landlord = await seedLandlord();
    const { unit } = await seedPropertyAndUnit(owner, { landlordId: landlord.id });
    const vendor = await seedVendor(owner, { kraPin: 'A001234567Z' });

    // 1000.00 @ 3% => 30.00 withheld, 970.00 net
    const r1 = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
    });
    expect(r1.bill.amount).toBe(100_000);
    expect(r1.bill.withholding).toEqual({ rateBps: 300, amount: 3_000, exemptReason: null });
    expect(r1.bill.netAmount).toBe(97_000);

    // Expense and landlord ledger carry GROSS (100,000).
    const expense = await t.prisma.expense.findUniqueOrThrow({
      where: { id: r1.bill.expenseId },
    });
    expect(expense.amount).toBe(100_000n);
    const ledger = await t.prisma.landlordLedgerEntry.findFirstOrThrow({
      where: { orgId, landlordId: landlord.id, expenseId: expense.id },
    });
    expect(ledger.amount).toBe(-100_000n);

    // Rounding: 333.33 (33333 cents) @ 3% = 999.99 cents => rounds half-up to 1000 cents (KES 10.00)
    const r2 = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: 33_333,
    });
    expect(r2.bill.withholding.amount).toBe(1_000);
    expect(r2.bill.netAmount).toBe(32_333);

    // Exempt without reason => 422
    const job3 = (
      await post(
        '/maintenance-requests',
        {
          unitId: unit.id,
          title: 'Materials',
          description: 'Parts',
          category: 'PLUMBING',
          priority: 'LOW',
        },
        201,
      )
    ).data;
    const wo3 = (
      await post(
        `/maintenance-requests/${job3.id}/work-orders`,
        {
          vendorId: vendor.id,
          quoteRequired: false,
          agreedAmount: KES(500),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    const url3: string = (await get(`/work-orders/${wo3.id}/link`)).data.url;
    check(await pubPost(url3.split('/w/')[1]!, '/done', { note: 'Done' }), 200);

    await post(
      `/work-orders/${wo3.id}/verify`,
      { payer: 'OWNER', billAmount: KES(500), withholdingExempt: true },
      422,
    );

    // Exempt with reason => 0 withheld, reason stored
    const r3 = (
      await post(
        `/work-orders/${wo3.id}/verify`,
        {
          payer: 'OWNER',
          billAmount: KES(500),
          withholdingExempt: true,
          withholdingExemptReason: 'Materials only',
        },
        200,
      )
    ).data;
    expect(r3.bill.withholding).toEqual({
      rateBps: null,
      amount: 0,
      exemptReason: 'Materials only',
    });
    expect(r3.bill.netAmount).toBe(KES(500));
  });

  it('3. setting: step-up required, audited, rate bounds validated, HOST refused', async () => {
    // Without step-up => 403 STEP_UP_REQUIRED
    const noStep = await patch(
      '/organization',
      { withholdingTax: { enabled: true, rateBps: 300 } },
      403,
    );
    expect(noStep.error.code).toBe('STEP_UP_REQUIRED');

    // Out-of-range rates => 422
    await patch('/organization', { withholdingTax: { enabled: true, rateBps: 0 } }, 422, owner, {
      'X-Step-Up': ownerUp,
    });
    await patch('/organization', { withholdingTax: { enabled: true, rateBps: 3001 } }, 422, owner, {
      'X-Step-Up': ownerUp,
    });

    // Valid update with step-up works and is audited
    const updated = (
      await patch(
        '/organization',
        { withholdingTax: { enabled: true, rateBps: 500 } },
        200,
        owner,
        {
          'X-Step-Up': ownerUp,
        },
      )
    ).data;
    expect(updated.withholdingTax).toEqual({ enabled: true, rateBps: 500 });
    expect((await get('/organization')).data.withholdingTax).toEqual({
      enabled: true,
      rateBps: 500,
    });
    const auditCount = await t.prisma.auditLog.count({
      where: { orgId, action: 'organization.update' },
    });
    expect(auditCount).toBeGreaterThanOrEqual(1);

    // HOST org => 403
    const host = await onboardOrg(t, admin, {
      name: 'Coastal Stays',
      kind: 'HOST',
      ownerEmail: 'host-wht@example.invalid',
      ownerPhone: '+254700000092',
    });
    const hostUp = await stepUp(t, host.owner, '+254700000092');
    await patch(
      '/organization',
      { withholdingTax: { enabled: true, rateBps: 300 } },
      403,
      host.owner,
      { 'X-Step-Up': hostUp },
    );
  });

  it('4. withholding tax report: filters by paid month, excludes exempt, respects property scope, exports CSV', async () => {
    await patch('/organization', { withholdingTax: { enabled: true, rateBps: 300 } }, 200, owner, {
      'X-Step-Up': ownerUp,
    });

    const p1 = await seedPropertyAndUnit(owner, { code: 'WHT1' });
    const p2 = await seedPropertyAndUnit(owner, { code: 'WHT2' });
    const v1 = await seedVendor(owner, { name: 'Alpha Plumbers', kraPin: 'P051111111A' });
    const v2 = await seedVendor(owner, { name: 'Beta Electric', kraPin: 'P052222222B' });

    const b1 = await createVerifiedBill({ unitId: p1.unit.id, vendorId: v1.id, amount: KES(1000) });
    const b2 = await createVerifiedBill({ unitId: p2.unit.id, vendorId: v2.id, amount: KES(2000) });
    const bExempt = await createVerifiedBill({
      unitId: p1.unit.id,
      vendorId: v1.id,
      amount: KES(1500),
      withholdingExempt: true,
      withholdingExemptReason: 'Supply only',
    });
    const bNext = await createVerifiedBill({
      unitId: p1.unit.id,
      vendorId: v1.id,
      amount: KES(3000),
    });

    // Pay b1, b2, bExempt in current month; pay bNext in next month (by updating paidOn directly since future paidOn is blocked by API)
    await post(`/vendor-bills/${b1.bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 200);
    await post(`/vendor-bills/${b2.bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 200);
    await post(`/vendor-bills/${bExempt.bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 200);
    await post(`/vendor-bills/${bNext.bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 200);
    await t.prisma.vendorBill.update({
      where: { id: bNext.bill.id },
      data: { paidOn: parseDateOnly(nextMonthDate(PERIOD)) },
    });

    const report = (await get(`/reports/withholding-tax?period=${PERIOD}`)).data;
    expect(report.period).toBe(PERIOD);
    expect(report.rows).toHaveLength(2);
    expect(report.totals).toEqual({
      gross: KES(3000),
      withheld: KES(90),
      net: KES(2910),
    });
    const pins = report.rows.map((r: { kraPin: string | null }) => r.kraPin).sort();
    expect(pins).toEqual(['P051111111A', 'P052222222B']);

    // Property-scoped staff only sees p1's bill
    const scopedRole = (
      await post('/roles', { name: 'WHT Viewer', permissions: ['reports:view'] }, 201)
    ).data;
    await post(
      '/users/invitations',
      {
        email: 'scoped-wht@example.invalid',
        firstName: 'Scoped',
        lastName: 'User',
        roleId: scopedRole.id,
        propertyIds: [p1.prop.id],
      },
      201,
    );
    const scoped = await acceptInvite(t, 'scoped-wht@example.invalid');
    const scopedReport = (await get(`/reports/withholding-tax?period=${PERIOD}`, 200, scoped)).data;
    expect(scopedReport.rows).toHaveLength(1);
    expect(scopedReport.rows[0].kraPin).toBe('P051111111A');
    expect(scopedReport.totals).toEqual({ gross: KES(1000), withheld: KES(30), net: KES(970) });

    // CSV download
    const csvRes = await t
      .http()
      .get(`/api/v1/reports/withholding-tax?period=${PERIOD}&format=csv`)
      .set(auth(owner));
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('P051111111A');
    expect(csvRes.text).toContain('P052222222B');
    expect(csvRes.text).not.toContain(bExempt.bill.number);
  });

  it('5. send succeeds: PENDING payout for net, success callback marks bill & work order PAID, no full phone in audit', async () => {
    const account = await setUpB2c();
    await patch('/organization', { withholdingTax: { enabled: true, rateBps: 300 } }, 200, owner, {
      'X-Step-Up': ownerUp,
    });
    const { unit } = await seedPropertyAndUnit();
    const vendor = await seedVendor(owner, { mpesaPhone: '0722888999' });
    const { wo, bill } = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
    });

    const sent = (
      await post(`/vendor-bills/${bill.id}/payout`, {}, 200, owner, {
        'X-Step-Up': ownerUp,
        'Idempotency-Key': randomUUID(),
      })
    ).data;
    expect(sent.status).toBe('UNPAID');
    expect(sent.payout.state).toBe('PENDING');
    expect(sent.payout.amount).toBe(KES(970));
    expect(fake.b2cCalls).toHaveLength(1);
    expect(fake.b2cCalls[0]!.amountKes).toBe(970);
    expect(fake.b2cCalls[0]!.phone).toBe('254722888999');

    // Success callback
    const cb = await postB2cResult(account.callbackUrls.result, {
      n: 1,
      amountKes: 970,
      receipt: 'RKT9VENDOR1',
    });
    expect(cb.status).toBe(200);

    const afterBill = (await get(`/vendor-bills/${bill.id}`)).data;
    expect(afterBill.status).toBe('PAID');
    expect(afterBill.paidMethod).toBe('MPESA');
    expect(afterBill.paidReference).toBe('RKT9VENDOR1');
    expect(afterBill.payout.state).toBe('SUCCESS');

    const afterWo = (await get(`/work-orders/${wo.id}`)).data;
    expect(afterWo.status).toBe('PAID');

    // Audit rows must never contain the full unmasked phone
    const audits = await t.prisma.auditLog.findMany({ where: { orgId } });
    for (const a of audits) {
      expect(JSON.stringify({ before: a.before, after: a.after })).not.toContain('722888999');
    }
  });

  it('6. send refusals & idempotency: step-up, permission, non-M-Pesa, non-whole-shilling, no B2C, state, open payout, idempotent replay', async () => {
    const { unit } = await seedPropertyAndUnit();
    const mpesaVendor = await seedVendor(owner, { mpesaPhone: '0722111222' });
    const bankVendor = await seedVendor(owner);
    await put(
      `/vendors/${bankVendor.id}/payout`,
      {
        method: 'BANK',
        bankName: 'Equity',
        accountName: 'Bank Vendor',
        accountNumber: '0123456789',
      },
      200,
      owner,
      { 'X-Step-Up': ownerUp },
    );

    const b1 = await createVerifiedBill({
      unitId: unit.id,
      vendorId: mpesaVendor.id,
      amount: KES(500),
    });

    // No step-up => 403 STEP_UP_REQUIRED
    const noStep = await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 403, owner, {
      'Idempotency-Key': randomUUID(),
    });
    expect(noStep.error.code).toBe('STEP_UP_REQUIRED');

    // Manager lacks vendor-bills:pay => 403
    const manager = await addMember(t, owner, {
      email: 'mgr-nopay@example.invalid',
      phone: '+254700000093',
      role: 'MANAGER',
    });
    const mgrUp = await stepUp(t, manager, '+254700000093');
    await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 403, manager, {
      'X-Step-Up': mgrUp,
      'Idempotency-Key': randomUUID(),
    });

    // No B2C account yet => 409 NO_PAYOUT_ACCOUNT
    const noB2c = await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(noB2c.error.code).toBe('NO_PAYOUT_ACCOUNT');

    await setUpB2c();

    // Non-M-Pesa vendor => 409 PAYOUT_NOT_MPESA
    const bBank = await createVerifiedBill({
      unitId: unit.id,
      vendorId: bankVendor.id,
      amount: KES(500),
    });
    const notMpesa = await post(`/vendor-bills/${bBank.bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(notMpesa.error.code).toBe('PAYOUT_NOT_MPESA');

    // Non-whole-shilling net => 422 WHOLE_SHILLINGS
    const bCents = await createVerifiedBill({
      unitId: unit.id,
      vendorId: mpesaVendor.id,
      amount: 50_050,
    });
    const centsErr = await post(`/vendor-bills/${bCents.bill.id}/payout`, {}, 422, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(centsErr.error.code).toBe('WHOLE_SHILLINGS');

    // Paid bill => 409 VENDOR_BILL_STATE
    const bPaid = await createVerifiedBill({
      unitId: unit.id,
      vendorId: mpesaVendor.id,
      amount: KES(400),
    });
    await post(`/vendor-bills/${bPaid.bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 200);
    const paidErr = await post(`/vendor-bills/${bPaid.bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(paidErr.error.code).toBe('VENDOR_BILL_STATE');

    // Voided bill => 409 VENDOR_BILL_STATE
    const bVoid = await createVerifiedBill({
      unitId: unit.id,
      vendorId: mpesaVendor.id,
      amount: KES(400),
    });
    await post(`/vendor-bills/${bVoid.bill.id}/void`, { reason: 'Duplicate' }, 200);
    const voidErr = await post(`/vendor-bills/${bVoid.bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(voidErr.error.code).toBe('VENDOR_BILL_STATE');

    // Send with Idempotency-Key, replay same key returns first result & no second payout; new key while open => 409 VENDOR_BILL_PAYOUT_OPEN
    const idem = randomUUID();
    const first = (
      await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 200, owner, {
        'X-Step-Up': ownerUp,
        'Idempotency-Key': idem,
      })
    ).data;
    const replay = (
      await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 200, owner, {
        'X-Step-Up': ownerUp,
        'Idempotency-Key': idem,
      })
    ).data;
    expect(replay.id).toBe(first.id);
    expect(fake.b2cCalls).toHaveLength(1);

    const openErr = await post(`/vendor-bills/${b1.bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(openErr.error.code).toBe('VENDOR_BILL_PAYOUT_OPEN');
  });

  it('7. second-person rule under WORK_ORDER approval rule: verifier and payout-details editor refused, third person succeeds; no rule allows verifier', async () => {
    await setUpB2c();
    const { unit } = await seedPropertyAndUnit();

    const acc1 = await addMember(t, owner, {
      email: 'acc1-vp@example.invalid',
      phone: '+254700000094',
      role: 'ACCOUNTANT',
    });
    const acc1Up = await stepUp(t, acc1, '+254700000094');

    const acc2 = await addMember(t, owner, {
      email: 'acc2-vp@example.invalid',
      phone: '+254700000095',
      role: 'ACCOUNTANT',
    });
    const acc2Up = await stepUp(t, acc2, '+254700000095');

    // Vendor payout details set by acc1
    const vendor = await seedVendor(owner);
    await put(`/vendors/${vendor.id}/payout`, { method: 'MPESA', phone: '0722333444' }, 200, acc1, {
      'X-Step-Up': acc1Up,
    });

    // Enable WORK_ORDER approval rule at KES 500
    await put('/approval-rules/WORK_ORDER', { minAmount: KES(500) }, 200, owner, {
      'X-Step-Up': ownerUp,
    });

    // Owner verifies bill (so createdById = owner, vendor.payoutUpdatedById = acc1)
    const { bill } = await createVerifiedBill({
      s: owner,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
    });

    // Verifier (owner) gets 409 SAME_PERSON
    const errOwner = await post(`/vendor-bills/${bill.id}/payout`, {}, 409, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(errOwner.error.code).toBe('SAME_PERSON');

    // Payout-details editor (acc1) gets 409 SAME_PERSON
    const errAcc1 = await post(`/vendor-bills/${bill.id}/payout`, {}, 409, acc1, {
      'X-Step-Up': acc1Up,
      'Idempotency-Key': randomUUID(),
    });
    expect(errAcc1.error.code).toBe('SAME_PERSON');

    // Third person (acc2) succeeds
    const okAcc2 = (
      await post(`/vendor-bills/${bill.id}/payout`, {}, 200, acc2, {
        'X-Step-Up': acc2Up,
        'Idempotency-Key': randomUUID(),
      })
    ).data;
    expect(okAcc2.payout.state).toBe('PENDING');

    // Remove rule => verifier (owner) can send directly
    await t
      .http()
      .delete('/api/v1/approval-rules/WORK_ORDER')
      .set(auth(owner))
      .set('X-Step-Up', ownerUp)
      .expect(204);
    const b2 = await createVerifiedBill({
      s: owner,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
    });
    const okOwner = (
      await post(`/vendor-bills/${b2.bill.id}/payout`, {}, 200, owner, {
        'X-Step-Up': ownerUp,
        'Idempotency-Key': randomUUID(),
      })
    ).data;
    expect(okOwner.payout.state).toBe('PENDING');
  });

  it('8. failure, timeout sweep, open-payout blocks pay & void, and concurrent void vs send lock', async () => {
    const account = await setUpB2c();
    const { unit } = await seedPropertyAndUnit();
    const vendor = await seedVendor(owner, { mpesaPhone: '0722444555' });
    const { bill } = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(800),
    });

    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });

    // While PENDING, manual pay & void both return 409 VENDOR_BILL_PAYOUT_OPEN
    const payBlocked = await post(
      `/vendor-bills/${bill.id}/pay`,
      { paidOn: TODAY, method: 'CASH' },
      409,
    );
    expect(payBlocked.error.code).toBe('VENDOR_BILL_PAYOUT_OPEN');
    const voidBlocked = await post(`/vendor-bills/${bill.id}/void`, { reason: 'Wrong' }, 409);
    expect(voidBlocked.error.code).toBe('VENDOR_BILL_PAYOUT_OPEN');

    // Failed callback -> FAILED, bill stays UNPAID, staff notified, can resend
    await postB2cResult(account.callbackUrls.result, {
      n: 1,
      code: 2001,
      desc: 'Insufficient funds',
    });
    const afterFail = (await get(`/vendor-bills/${bill.id}`)).data;
    expect(afterFail.status).toBe('UNPAID');
    expect(afterFail.payout.state).toBe('FAILED');
    const failAudit = await t.prisma.auditLog.findFirst({
      where: { action: 'vendor_bill.payout_failed', entityId: bill.id },
    });
    expect(failAudit?.after).toMatchObject({ number: bill.number, desc: 'Insufficient funds' });
    const failNotifs = (await get('/notifications')).data as { title: string }[];
    expect(failNotifs.some((n) => n.title === `M-Pesa payout failed for ${bill.number}`)).toBe(
      true,
    );

    // Resend succeeds, then age > 30m and sweep -> UNCERTAIN, staff notified
    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });
    await t.prisma.payout.updateMany({
      where: { vendorBillId: bill.id, state: 'FAILED' },
      data: { createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    });
    await t.prisma.payout.updateMany({
      where: { vendorBillId: bill.id, state: 'PENDING' },
      data: { createdAt: new Date(Date.now() - 45 * 60 * 1000) },
    });
    const payoutsSvc = t.app.get(PayoutsService);
    const swept = await payoutsSvc.sweep();
    expect(swept.uncertain).toBeGreaterThanOrEqual(1);

    const afterSweep = (await get(`/vendor-bills/${bill.id}`)).data;
    expect(afterSweep.payout.state).toBe('UNCERTAIN');
    const uncNotifs = (await get('/notifications')).data as { title: string }[];
    expect(uncNotifs.some((n) => n.title === `M-Pesa payout unconfirmed for ${bill.number}`)).toBe(
      true,
    );

    // While UNCERTAIN, manual pay & void still blocked
    expect(
      (await post(`/vendor-bills/${bill.id}/pay`, { paidOn: TODAY, method: 'CASH' }, 409)).error
        .code,
    ).toBe('VENDOR_BILL_PAYOUT_OPEN');
    expect(
      (await post(`/vendor-bills/${bill.id}/void`, { reason: 'Cancel' }, 409)).error.code,
    ).toBe('VENDOR_BILL_PAYOUT_OPEN');

    // Concurrent void + send on a fresh bill: exactly one succeeds, never a VOID bill with an open payout
    const bRace = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(600),
    });
    const [voidRes, sendRes] = await Promise.all([
      t
        .http()
        .post(`/api/v1/vendor-bills/${bRace.bill.id}/void`)
        .set(auth(owner))
        .send({ reason: 'Concurrent void' }),
      t
        .http()
        .post(`/api/v1/vendor-bills/${bRace.bill.id}/payout`)
        .set(auth(owner))
        .set({ 'X-Step-Up': ownerUp, 'Idempotency-Key': randomUUID() })
        .send({}),
    ]);
    const statuses = [voidRes.status, sendRes.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const finalBill = await t.prisma.vendorBill.findUniqueOrThrow({ where: { id: bRace.bill.id } });
    const openPayouts = await t.prisma.payout.count({
      where: { vendorBillId: bRace.bill.id, state: { in: ['PENDING', 'UNCERTAIN'] } },
    });
    expect(finalBill.status === 'VOID' && openPayouts > 0).toBe(false);
  });

  it('9. resolve uncertain payout: PAID with receipt, NOT_PAID allows resend, step-up & second-person enforced', async () => {
    await setUpB2c();
    const { unit } = await seedPropertyAndUnit();
    const vendor = await seedVendor(owner, { mpesaPhone: '0722555666' });
    const acc = await addMember(t, owner, {
      email: 'acc-res@example.invalid',
      phone: '+254700000096',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, acc, '+254700000096');

    const { bill } = await createVerifiedBill({
      s: owner,
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(900),
    });
    // Send by acc, then make UNCERTAIN
    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, acc, {
      'X-Step-Up': accUp,
      'Idempotency-Key': randomUUID(),
    });
    await t.prisma.payout.updateMany({
      where: { vendorBillId: bill.id, state: 'PENDING' },
      data: { state: 'UNCERTAIN' },
    });

    // Without step-up => 403
    expect(
      (
        await post(
          `/vendor-bills/${bill.id}/payout/resolve`,
          { outcome: 'NOT_PAID', note: 'Checked statement' },
          403,
          acc,
        )
      ).error.code,
    ).toBe('STEP_UP_REQUIRED');

    // Turn on WORK_ORDER rule => verifier (owner) gets 409 SAME_PERSON on resolve
    await put('/approval-rules/WORK_ORDER', { minAmount: KES(500) }, 200, owner, {
      'X-Step-Up': ownerUp,
    });
    expect(
      (
        await post(
          `/vendor-bills/${bill.id}/payout/resolve`,
          { outcome: 'NOT_PAID', note: 'Checked statement' },
          409,
          owner,
          { 'X-Step-Up': ownerUp },
        )
      ).error.code,
    ).toBe('SAME_PERSON');

    // acc resolves NOT_PAID -> payout FAILED, can send again
    const notPaid = (
      await post(
        `/vendor-bills/${bill.id}/payout/resolve`,
        { outcome: 'NOT_PAID', note: 'Not on M-Pesa statement' },
        200,
        acc,
        { 'X-Step-Up': accUp },
      )
    ).data;
    expect(notPaid.status).toBe('UNPAID');
    expect(notPaid.payout.state).toBe('FAILED');

    // Resend and make UNCERTAIN again, then resolve PAID with receipt
    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, acc, {
      'X-Step-Up': accUp,
      'Idempotency-Key': randomUUID(),
    });
    await t.prisma.payout.updateMany({
      where: { vendorBillId: bill.id, state: 'PENDING' },
      data: { state: 'UNCERTAIN' },
    });

    const paid = (
      await post(
        `/vendor-bills/${bill.id}/payout/resolve`,
        { outcome: 'PAID', receipt: 'RKT9MANUAL1', note: 'Confirmed on statement' },
        200,
        acc,
        { 'X-Step-Up': accUp },
      )
    ).data;
    expect(paid.status).toBe('PAID');
    expect(paid.paidMethod).toBe('MPESA');
    expect(paid.paidReference).toBe('RKT9MANUAL1');
    const billRow = await t.prisma.vendorBill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(billRow.paidById).toBe(acc.body.user.id);
  });

  it('10. existing payouts untouched: remittance & deposit-refund still work, stale remittance sweeps with vendor bill, DB check rejects two targets', async () => {
    const account = await setUpB2c();

    // 1. Remittance payout: create landlord with M-Pesa phone, collect rent, create remittance, send B2C, sweep
    const landlord = await seedLandlord(owner, {
      name: 'Remit Landlord',
      mpesaPhone: '+254711999888',
    });
    const { unit } = await seedPropertyAndUnit(owner, { landlordId: landlord.id });
    await post(
      '/agreements',
      {
        landlordId: landlord.id,
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
        startDate: day(-90),
      },
      201,
    );
    const ty = (
      await post(
        '/tenancies',
        {
          unitId: unit.id,
          tenant: { firstName: 'Jane', lastName: 'Tenant', phone: '0712888777' },
          startDate: day(-60),
          depositHeld: KES(20000),
          issueMoveInInvoice: false,
        },
        201,
      )
    ).data;
    await post(
      `/landlords/${landlord.id}/ledger/adjustments`,
      { bucket: 'PAYABLE', amount: KES(10000), memo: 'Opening balance for remittance test' },
      201,
      owner,
      { 'X-Step-Up': ownerUp },
    );
    const acc = await addMember(t, owner, {
      email: 'acc-remit10@example.invalid',
      phone: '+254700000109',
      role: 'ACCOUNTANT',
    });
    const accUp = await stepUp(t, acc, '+254700000109');
    const rem = (await post('/remittances', { landlordId: landlord.id, period: PERIOD }, 201, acc))
      .data;
    await post(`/remittances/${rem.id}/approve`, {}, 200, owner, { 'X-Step-Up': ownerUp });
    await post(`/remittances/${rem.id}/send`, {}, 200, acc, { 'X-Step-Up': accUp });
    await postB2cResult(account.callbackUrls.result, {
      n: 1,
      amountKes: Number(BigInt(rem.net) / 100n),
      receipt: 'REMITOK1',
    });
    const remAfter = (await get(`/remittances/${rem.id}`)).data;
    expect(remAfter.status).toBe('PAID');

    // 2. Deposit-refund payout: move out, settle, send B2C, complete
    await post(`/tenancies/${ty.id}/move-out`, { endDate: TODAY }, 200);
    await put(`/tenancies/${ty.id}/deposit-settlement`, { note: 'All good', deductions: [] }, 200);
    const sentStmt = (await post(`/tenancies/${ty.id}/deposit-settlement/send`, {}, 200)).data;
    await post(
      `/tenancies/${ty.id}/deposit-settlement/approve`,
      {
        updatedAt: sentStmt.settlement.updatedAt,
        resolutionNote: 'Full refund agreed with tenant at move-out',
      },
      200,
    );
    await post(
      `/tenancies/${ty.id}/deposit-settlement/payout`,
      { to: 'TENANT_PHONE' },
      200,
      owner,
      { 'X-Step-Up': ownerUp },
    );
    await postB2cResult(account.callbackUrls.result, {
      n: 2,
      amountKes: 20000,
      receipt: 'REFUNDOK1',
    });
    expect((await get(`/tenancies/${ty.id}/deposit-settlement`)).data.settlement.status).toBe(
      'PAID',
    );

    // 3. Stale remittance payout + stale vendor-bill payout both go UNCERTAIN in the same sweep
    await post(
      `/landlords/${landlord.id}/ledger/adjustments`,
      { bucket: 'PAYABLE', amount: KES(5000), memo: 'Second remittance balance' },
      201,
      owner,
      { 'X-Step-Up': ownerUp },
    );
    const rem2 = (
      await post(
        '/remittances',
        { landlordId: landlord.id, period: nextMonthDate(PERIOD).slice(0, 7) },
        201,
        acc,
      )
    ).data;
    await post(`/remittances/${rem2.id}/approve`, {}, 200, owner, { 'X-Step-Up': ownerUp });
    await post(`/remittances/${rem2.id}/send`, {}, 200, acc, { 'X-Step-Up': accUp });

    const vendor = await seedVendor(owner, { mpesaPhone: '0722777888' });
    const { bill } = await createVerifiedBill({
      unitId: unit.id,
      vendorId: vendor.id,
      amount: KES(1000),
    });
    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, owner, {
      'X-Step-Up': ownerUp,
      'Idempotency-Key': randomUUID(),
    });

    await t.prisma.payout.updateMany({
      where: { state: 'PENDING' },
      data: { createdAt: new Date(Date.now() - 45 * 60 * 1000) },
    });
    const swept = await t.app.get(PayoutsService).sweep();
    expect(swept.uncertain).toBe(2);

    const [rem2Payout, billPayout] = await Promise.all([
      t.prisma.payout.findFirstOrThrow({ where: { remittanceId: rem2.id } }),
      t.prisma.payout.findFirstOrThrow({ where: { vendorBillId: bill.id } }),
    ]);
    expect(rem2Payout.state).toBe('UNCERTAIN');
    expect(billPayout.state).toBe('UNCERTAIN');

    // 4. DB constraint refuses a payout with two targets set
    await expect(
      t.prisma.payout.create({
        data: {
          orgId,
          remittanceId: rem.id,
          vendorBillId: bill.id,
          accountId: account.id,
          amount: 10000n,
          phone: '+254722777888',
          originatorConversationId: 'TEST-TWO-TARGETS',
          requestedById: owner.body.user.id,
        },
      }),
    ).rejects.toThrow(/payouts_exactly_one_target_chk/);
  });

  it('11. permissions backfill: grants vendor-bills:pay to LANDLORD/AGENCY ACCOUNTANT only, leaves others untouched, idempotent on re-run', async () => {
    const landlordOrg = await onboardOrg(t, admin, {
      name: 'Backfill Landlord',
      kind: 'LANDLORD',
      ownerEmail: 'bf-ll@example.invalid',
      ownerPhone: '+254700000097',
    });
    const hostOrg = await onboardOrg(t, admin, {
      name: 'Backfill Host',
      kind: 'HOST',
      ownerEmail: 'bf-host@example.invalid',
      ownerPhone: '+254700000098',
    });
    const customRole = (
      await post('/roles', { name: 'Custom Finance', permissions: ['expenses:view'] }, 201)
    ).data;

    // Simulate pre-migration state by stripping vendor-bills:pay from ACCOUNTANT roles
    await t.prisma.$executeRawUnsafe(`
      UPDATE "roles"
      SET "permissions" = array_remove("permissions", 'vendor-bills:pay')
      WHERE "systemKey" = 'ACCOUNTANT'
    `);

    const migrationSql = readFileSync(
      resolve(
        process.cwd(),
        'prisma/migrations/20270110090000_vendor_bill_payouts_and_withholding/migration.sql',
      ),
      'utf8',
    );
    const backfillStart = migrationSql.indexOf('UPDATE "roles"');
    expect(backfillStart).toBeGreaterThan(-1);
    const backfillSql = migrationSql.slice(backfillStart).trim();

    const firstCount = await t.prisma.$executeRawUnsafe(backfillSql);
    expect(firstCount).toBe(2); // AGENCY + LANDLORD ACCOUNTANT roles

    // Running again updates 0 rows (idempotent)
    const secondCount = await t.prisma.$executeRawUnsafe(backfillSql);
    expect(secondCount).toBe(0);

    const roles = await t.prisma.role.findMany({
      where: { orgId: { in: [orgId, landlordOrg.orgId, hostOrg.orgId] } },
      select: { id: true, orgId: true, systemKey: true, permissions: true },
    });
    const byKey = (oid: string, key: string) =>
      roles.find((r) => r.orgId === oid && r.systemKey === key);

    expect(byKey(orgId, 'ACCOUNTANT')?.permissions).toContain('vendor-bills:pay');
    expect(byKey(landlordOrg.orgId, 'ACCOUNTANT')?.permissions).toContain('vendor-bills:pay');
    expect(byKey(orgId, 'MANAGER')?.permissions).not.toContain('vendor-bills:pay');
    expect(byKey(orgId, 'CARETAKER')?.permissions).not.toContain('vendor-bills:pay');
    expect(byKey(hostOrg.orgId, 'ACCOUNTANT')?.permissions ?? []).not.toContain('vendor-bills:pay');
    expect(roles.find((r) => r.id === customRole.id)?.permissions).not.toContain(
      'vendor-bills:pay',
    );
  });

  // Added at review (Claude).
  it('12. send is limited to the sender’s properties; an M-Pesa success on a bill that already moved stays SUCCESS and tells staff', async () => {
    const account = await setUpB2c();
    const p1 = await seedPropertyAndUnit();
    const p2 = await seedPropertyAndUnit();
    const vendor = await seedVendor(owner, { mpesaPhone: '0722555666' });
    const { bill: bill1 } = await createVerifiedBill({
      unitId: p1.unit.id,
      vendorId: vendor.id,
      amount: KES(700),
    });
    const { bill: bill2 } = await createVerifiedBill({
      unitId: p2.unit.id,
      vendorId: vendor.id,
      amount: KES(900),
    });

    const payerRole = (
      await post('/roles', { name: 'Scoped Payer', permissions: ['vendor-bills:pay'] }, 201)
    ).data;
    await post(
      '/users/invitations',
      {
        email: 'scoped-payer@example.invalid',
        firstName: 'Scoped',
        lastName: 'Payer',
        roleId: payerRole.id,
        propertyIds: [p1.prop.id],
      },
      201,
    );
    const scoped = await acceptInvite(t, 'scoped-payer@example.invalid');
    const scopedUp = await stepUp(t, scoped, 'scoped-payer@example.invalid');

    // A bill on a property outside the sender's scope is not found, and nothing is sent.
    const outOfScope = await post(`/vendor-bills/${bill2.id}/payout`, {}, 404, scoped, {
      'X-Step-Up': scopedUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(outOfScope.error.code).toBe('NOT_FOUND');
    expect(await t.prisma.payout.count({ where: { vendorBillId: bill2.id } })).toBe(0);
    expect(fake.b2cCalls).toHaveLength(0);

    // A bill on the sender's own property can be sent.
    await post(`/vendor-bills/${bill1.id}/payout`, {}, 200, scoped, {
      'X-Step-Up': scopedUp,
      'Idempotency-Key': randomUUID(),
    });
    expect(fake.b2cCalls).toHaveLength(1);

    // The bill moves while the payout is open (should not happen; the lock prevents it).
    await t.prisma.vendorBill.update({
      where: { id: bill1.id },
      data: { status: 'VOID', voidedAt: new Date(), voidReason: 'Moved behind the lock' },
    });

    const cb = await postB2cResult(account.callbackUrls.result, {
      n: 1,
      amountKes: 700,
      receipt: 'RKT9MOVED1',
    });
    expect(cb.status).toBe(200);

    // The money left, so the payout is SUCCESS; the bill is left alone and staff are told.
    const payout = await t.prisma.payout.findFirstOrThrow({ where: { vendorBillId: bill1.id } });
    expect(payout.state).toBe('SUCCESS');
    expect(payout.receipt).toBe('RKT9MOVED1');
    const after = await t.prisma.vendorBill.findUniqueOrThrow({ where: { id: bill1.id } });
    expect(after.status).toBe('VOID');
    const notifs = (await get('/notifications')).data as { title: string; body: string }[];
    const check = notifs.find((n) => n.title === `Check vendor bill ${bill1.number}`);
    expect(check?.body).toContain('already VOID');
  });
});

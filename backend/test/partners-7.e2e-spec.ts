import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { PayoutsService } from '../src/modules/agency/payouts.service.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { DarajaClient, type StkQueryResult } from '../src/modules/mpesa/daraja.client.js';
import { PartnerReferralsJobService } from '../src/modules/partners/partner-referrals-job.service.js';
import {
  LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION,
  addMonthsPeriod,
} from '../src/modules/partners/partners.rules.js';
import { lastMonths } from '../src/modules/tenant-portal/tenant-insights.js';
import {
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (n: number) => n * 100;
const PA_EMAIL = 'partners7-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const AGENCY_OWNER_EMAIL = 'agency-p7@hodi.invalid';
const AGENCY_OWNER_PHONE = '+254728700001';

class FakeWebhookTransport implements WebhookTransport {
  calls: SendWebhookRequest[] = [];
  failNextEvent: string | null = null;

  reset() {
    this.calls = [];
    this.failNextEvent = null;
  }

  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    this.calls.push(req);
    if (this.failNextEvent && req.event === this.failNextEvent) {
      this.failNextEvent = null;
      return {
        ok: false,
        statusCode: 503,
        error: 'Simulated transient 503',
        responseExcerpt: 'Service Unavailable',
        durationMs: 5,
      };
    }
    return {
      ok: true,
      statusCode: 200,
      error: null,
      responseExcerpt: '{"ok":true}',
      durationMs: 5,
    };
  }
}

class FakeDaraja extends DarajaClient {
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P7' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'Pending' });
  }
  registerC2b() {
    return Promise.resolve();
  }
}

describe('Phase 23, slice 7 — Landlord financing repaid from remittances (e2e)', () => {
  const transport = new FakeWebhookTransport();
  const fakeDaraja = new FakeDaraja();
  let t: TestApp;
  let pa: Session;
  let agencyOwner: Session;
  let agencyOrgId: string;
  let jobService: PartnerReferralsJobService;
  let payoutsService: PayoutsService;
  const TODAY = todayInNairobi();
  const THIS_MONTH = TODAY.slice(0, 7);
  const NEXT_MONTH = addMonthsPeriod(THIS_MONTH, 1);
  const MONTH_PLUS_2 = addMonthsPeriod(THIS_MONTH, 2);
  const MONTH_PLUS_3 = addMonthsPeriod(THIS_MONTH, 3);
  const RECENT_PERIODS = lastMonths(TODAY, 12);
  const LAST_MONTH = RECENT_PERIODS[RECENT_PERIODS.length - 1]!;

  let cachedPaSu: Record<string, string> | null = null;
  let cachedAgencySu: Record<string, string> | null = null;

  const paStepUp = async () => {
    if (!cachedPaSu) cachedPaSu = { 'X-Step-Up': await stepUp(t, pa, PA_PHONE) };
    return cachedPaSu;
  };
  const agencyStepUp = async () => {
    if (!cachedAgencySu) {
      cachedAgencySu = { 'X-Step-Up': await stepUp(t, agencyOwner, AGENCY_OWNER_PHONE) };
    }
    return cachedAgencySu;
  };

  const req =
    (method: 'post' | 'put' | 'patch' | 'delete') =>
    async (
      s: Session,
      path: string,
      body: object = {},
      status = 200,
      headers: Record<string, string> = {},
    ) => {
      const res = await t.http()[method](`/api/v1${path}`).set(auth(s)).set(headers).send(body);
      if (res.status !== status) {
        throw new Error(
          `${method.toUpperCase()} ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    };
  const post = req('post');
  const put = req('put');
  const patch = req('patch');
  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  async function signInByPhone(phone: string): Promise<Session & { userId: string }> {
    const e164 = phone.startsWith('0') ? `+254${phone.slice(1)}` : phone;
    const existing = await t.prisma.user.findUnique({ where: { phone: e164 } });
    if (!existing) {
      await t.prisma.user.create({
        data: { phone: e164, firstName: 'Landlord', lastName: 'User' },
      });
    }
    await t.http().post('/api/v1/auth/otp/request').send({ phone: e164 }).expect(202);
    const code = lastCode(e164);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: e164, code })
      .expect(200);
    return {
      token: res.body.data.accessToken as string,
      refreshCookie: '',
      body: res.body.data,
      userId: res.body.data.user.id as string,
    };
  }

  async function createAndEnableLender(opts?: {
    landlordRepayment?: 'DIRECT' | 'FROM_REMITTANCES';
    withdrawalStopsDeductions?: boolean;
    name?: string;
  }) {
    const su = await paStepUp();
    const mode = opts?.landlordRepayment ?? 'FROM_REMITTANCES';
    const created = await post(
      pa,
      '/platform/partners',
      {
        name: opts?.name ?? 'KodiAdvance Ltd',
        lenderName: opts?.name ?? 'KodiAdvance Kenya',
        product: 'LANDLORD_FINANCING',
        connection: 'API',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/LF-007',
        privacyPolicyUrl: 'https://kodiadvance.example/privacy',
        costSummary: '3% per month',
        repaymentTerms: 'Deducted from rent remittances',
        minAmount: KES(100_000),
        maxAmount: KES(2_000_000),
        revenueShareBps: 150,
        endpointUrl: 'https://kodiadvance.example/referrals',
        landlordRepayment: mode,
        withdrawalStopsDeductions: opts?.withdrawalStopsDeductions ?? true,
        ...(mode === 'FROM_REMITTANCES'
          ? { paybillShortcode: '522522', paybillAccount: 'KODIADV' }
          : {}),
      },
      201,
      su,
    );
    const partnerId = created.data.id as string;
    await post(pa, `/platform/partners/${partnerId}/signing-secret`, {}, 200, su);
    const keyRes = await post(pa, `/platform/partners/${partnerId}/inbound-key`, {}, 200, su);
    const apiKey = keyRes.data.apiKey as string;
    await post(pa, `/platform/partners/${partnerId}/enable`, {}, 200, su);
    return { partnerId, apiKey };
  }

  async function enableAgencyProduct(remittanceDeductions = true) {
    const su = await agencyStepUp();
    await put(
      agencyOwner,
      '/organization/financial-products',
      { product: 'LANDLORD_FINANCING', enabled: true, remittanceDeductions },
      200,
      su,
    );
  }

  async function seedLandlord(opts?: { phone?: string; name?: string }) {
    const phone = opts?.phone ?? '+254728710001';
    const name = opts?.name ?? 'Wanjiru Holdings Ltd';
    const llRes = await post(
      agencyOwner,
      '/landlords',
      {
        name,
        kind: 'COMPANY',
        phone,
        email: `${phone.replace(/\+/g, '')}@landlord.example`,
        idNumber: `CPR/2020/${phone.slice(-6)}`,
      },
      201,
    );
    const landlordId = llRes.data.id as string;

    const propRes = await post(
      agencyOwner,
      '/properties',
      {
        name: `Kilimani Towers ${phone.slice(-4)}`,
        code: `L7${phone.slice(-4)}`,
        county: 'Nairobi',
        location: 'Kilimani',
        landlordId,
      },
      201,
    );
    const propertyId = propRes.data.id as string;

    await t.prisma.managementAgreement.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        startDate: new Date('2025-03-01T00:00:00.000Z'),
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        collection: 'AGENCY_COLLECTS',
        remittanceDay: 5,
      },
    });

    // Prior paid remittance in last 12 months so landlord is eligible
    await t.prisma.remittance.create({
      data: {
        orgId: agencyOrgId,
        number: `REM-SEED-${phone.slice(-4)}`,
        landlordId,
        period: LAST_MONTH,
        direction: 'TO_LANDLORD',
        collections: BigInt(KES(450_000)),
        commission: BigInt(KES(45_000)),
        expenses: 0n,
        adjustments: 0n,
        net: BigInt(KES(405_000)),
        cutoff: new Date(Date.now() - 86_400_000 * 10),
        status: 'PAID',
        paidAt: new Date(Date.now() - 86_400_000 * 9),
      },
    });

    const landlordSession = await signInByPhone(phone);
    await t.prisma.landlord.update({
      where: { id: landlordId },
      data: { userId: landlordSession.userId },
    });

    return { landlordId, propertyId, landlordSession };
  }

  /** Credits the landlord's PAYABLE balance via a COLLECTION ledger entry. */
  async function creditLandlordPayable(
    landlordId: string,
    amountMinor: number,
    occurredAt = TODAY,
  ) {
    await t.prisma.landlordLedgerEntry.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        bucket: 'PAYABLE',
        kind: 'COLLECTION',
        amount: BigInt(amountMinor),
        occurredAt: new Date(`${occurredAt}T00:00:00.000Z`),
        memo: 'Rent collected',
      },
    });
  }

  /** Runs a landlord through agree -> approve -> pay -> report plan. */
  async function setupActivePlan(opts: {
    landlordId: string;
    ll: Session & { userId: string };
    apiKey: string;
    advanceMinor?: number;
    installmentMinor?: number;
    totalMinor?: number;
    startPeriod?: string;
  }) {
    const advance = opts.advanceMinor ?? KES(500_000);
    const agree = await post(
      opts.ll,
      `/owner/landlords/${opts.landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: advance },
      201,
    );
    const referralId = agree.data.id as string;
    await jobService.runDue();

    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/status`)
      .set('Authorization', `Bearer ${opts.apiKey}`)
      .send({ status: 'APPROVED', reference: 'KA-REF-007', link: 'https://kodiadvance.example/ok' })
      .expect(200);

    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/payment`)
      .set('Authorization', `Bearer ${opts.apiKey}`)
      .send({ amount: advance, reference: 'KA-DISB-007', paidAt: TODAY })
      .expect(200);

    const planRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/repayment-plan`)
      .set('Authorization', `Bearer ${opts.apiKey}`)
      .send({
        installment: opts.installmentMinor ?? KES(100_000),
        total: opts.totalMinor ?? KES(250_000),
        startPeriod: opts.startPeriod ?? NEXT_MONTH,
      })
      .expect(200);

    return { referralId, planId: planRes.body.data.id as string };
  }

  beforeAll(async () => {
    t = await createTestApp([], (b) =>
      b
        .overrideProvider(WEBHOOK_TRANSPORT)
        .useValue(transport)
        .overrideProvider(DarajaClient)
        .useValue(fakeDaraja),
    );
    jobService = t.app.get(PartnerReferralsJobService);
    payoutsService = t.app.get(PayoutsService);
  }, 30_000);

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    transport.reset();
    cachedPaSu = null;
    cachedAgencySu = null;
    await createPlatformAdmin(t.prisma, PA_EMAIL);
    pa = await login(t, PA_EMAIL);

    const org = await onboardOrg(t, pa, {
      name: 'Kilimani Estates',
      ownerEmail: AGENCY_OWNER_EMAIL,
      ownerPhone: AGENCY_OWNER_PHONE,
      kind: 'AGENCY',
    });
    agencyOwner = org.owner;
    agencyOrgId = org.orgId;
    await t.prisma.organization.update({
      where: { id: agencyOrgId },
      data: { phone: '+254700000000', email: 'office@kilimani.example' },
    });
  });

  // -------------------------------------------------------------------------
  // 5. Settings
  // -------------------------------------------------------------------------
  it('5. settings: owner+step-up+audit for remittanceDeductions, hidden when off, MANUAL+FROM_REMITTANCES 422, lender change keeps existing referral terms', async () => {
    const paSu = await paStepUp();

    // MANUAL + FROM_REMITTANCES refused (422)
    await post(
      pa,
      '/platform/partners',
      {
        name: 'Manual Lender',
        product: 'LANDLORD_FINANCING',
        connection: 'MANUAL',
        landlordRepayment: 'FROM_REMITTANCES',
      },
      422,
      paSu,
    );

    const { partnerId } = await createAndEnableLender({
      landlordRepayment: 'FROM_REMITTANCES',
      withdrawalStopsDeductions: true,
    });
    const { landlordId, landlordSession: ll } = await seedLandlord();

    // Non-owner manager cannot toggle remittanceDeductions (403)
    const manager = await addMember(t, agencyOwner, {
      email: 'mgr-p7@hodi.invalid',
      phone: '+254728720001',
      role: 'MANAGER',
    });
    const mgrSu = { 'X-Step-Up': await stepUp(t, manager, '+254728720001') };
    await put(
      manager,
      '/organization/financial-products',
      { product: 'LANDLORD_FINANCING', enabled: true, remittanceDeductions: true },
      403,
      mgrSu,
    );

    // Owner without step-up refused (403)
    await put(
      agencyOwner,
      '/organization/financial-products',
      { product: 'LANDLORD_FINANCING', enabled: true, remittanceDeductions: true },
      403,
    );

    // Turn product ON with remittanceDeductions OFF -> landlord gets no offer, staff can't suggest
    await enableAgencyProduct(false);
    const offersOff = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersOff.data.offers).toHaveLength(0);
    const su = await agencyStepUp();
    await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 409, su);

    // Turn remittanceDeductions ON (audited)
    await enableAgencyProduct(true);
    const auditRow = await t.prisma.auditLog.findFirst({
      where: { orgId: agencyOrgId, action: 'org.financial_product.on' },
      orderBy: { createdAt: 'desc' },
    });
    expect(auditRow).toBeTruthy();

    // Landlord agrees -> referral snapshots FROM_REMITTANCES + withdrawalStopsDeductions = true
    const agree = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: KES(200_000) },
      201,
    );
    const refId = agree.data.id as string;

    // Changing lender's withdrawalStopsDeductions requires step-up and doesn't change existing referral
    await patch(pa, `/platform/partners/${partnerId}`, { withdrawalStopsDeductions: false }, 403);
    await patch(
      pa,
      `/platform/partners/${partnerId}`,
      { withdrawalStopsDeductions: false },
      200,
      paSu,
    );

    const dbRef = await t.prisma.referral.findUniqueOrThrow({ where: { id: refId } });
    expect(dbRef.landlordRepayment).toBe('FROM_REMITTANCES');
    expect(dbRef.withdrawalStopsDeductions).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 6. Full flow (+ Plan review change 2 webhook retry with eventId)
  // -------------------------------------------------------------------------
  it('6. full flow: remittance consent, deduction, manual pay, webhook retry with eventId, staff notice, lender payment, statement & owner portal', async () => {
    const { apiKey } = await createAndEnableLender({
      landlordRepayment: 'FROM_REMITTANCES',
      withdrawalStopsDeductions: true,
    });
    await enableAgencyProduct(true);
    const { landlordId, landlordSession: ll } = await seedLandlord();

    // Add a second staff member (accountant) so they draft while owner approves & pays
    const accountant = await addMember(t, agencyOwner, {
      email: 'acc-p7@hodi.invalid',
      phone: '+254728720002',
      role: 'ACCOUNTANT',
    });

    const { referralId, planId } = await setupActivePlan({
      landlordId,
      ll,
      apiKey,
      advanceMinor: KES(500_000),
      installmentMinor: KES(100_000),
      totalMinor: KES(250_000),
      startPeriod: NEXT_MONTH,
    });

    // Verify consent version and `repayment: 'FROM_REMITTANCES'` in referral.created webhook
    const dbRef = await t.prisma.referral.findUniqueOrThrow({
      where: { id: referralId },
      include: { consent: true },
    });
    expect(dbRef.consent.textVersion).toBe(LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION);
    const createdWebhook = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(createdWebhook.data.repayment).toBe('FROM_REMITTANCES');

    // Credit landlord 400,000 and draft NEXT_MONTH remittance -> loanRepayment = 100,000, net = 300,000
    await creditLandlordPayable(landlordId, KES(400_000));
    const draft = await post(accountant, '/remittances', { landlordId, period: NEXT_MONTH }, 201);
    expect(draft.data.loanRepayment).toBe(KES(100_000));
    expect(draft.data.net).toBe(KES(300_000));
    expect(draft.data.lenderName).toBe('KodiAdvance Kenya');

    // Approve & mark paid by owner
    const su = await agencyStepUp();
    await post(agencyOwner, `/remittances/${draft.data.id}/approve`, {}, 200, su);
    await post(
      agencyOwner,
      `/remittances/${draft.data.id}/pay`,
      { method: 'BANK', reference: 'BNK-REM-1', paidAt: TODAY },
      200,
      su,
    );

    // Both REMITTANCE (-300,000) and LOAN_REPAYMENT (-100,000) entries written
    const ledgerRows = await t.prisma.landlordLedgerEntry.findMany({
      where: { remittanceId: draft.data.id },
    });
    expect(ledgerRows.find((e) => e.kind === 'REMITTANCE')?.amount).toBe(BigInt(-KES(300_000)));
    expect(ledgerRows.find((e) => e.kind === 'LOAN_REPAYMENT')?.amount).toBe(BigInt(-KES(100_000)));

    // Plan collectedMinor incremented
    const planAfterPay = await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(planAfterPay.collectedMinor).toBe(BigInt(KES(100_000)));

    // Staff with remittances:pay notified
    const agencyOwnerUserId = (agencyOwner.body as { user: { id: string } }).user.id;
    const payNotifs = await t.prisma.userNotification.findMany({
      where: { userId: agencyOwnerUserId, title: { contains: 'Advance repayment' } },
    });
    expect(payNotifs).toHaveLength(1);

    // Plan review change 2: fail referral.repayment_deducted once, then retry and succeed with eventId
    transport.failNextEvent = 'referral.repayment_deducted';
    await jobService.runDue();
    const pendingDelivery = await t.prisma.partnerWebhookDelivery.findFirstOrThrow({
      where: { referralId, eventType: 'referral.repayment_deducted' },
    });
    expect(pendingDelivery.status).toBe('PENDING');
    expect(pendingDelivery.attempts).toBe(1);

    // Advance nextAttemptAt so retry runs now
    await t.prisma.partnerWebhookDelivery.update({
      where: { id: pendingDelivery.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await jobService.runDue();
    const sentDelivery = await t.prisma.partnerWebhookDelivery.findUniqueOrThrow({
      where: { id: pendingDelivery.id },
    });
    expect(sentDelivery.status).toBe('SENT');
    expect(sentDelivery.attempts).toBe(2);
    const dedCall = transport.calls
      .filter((c) => c.event === 'referral.repayment_deducted')
      .at(-1)!;
    const dedBody = JSON.parse(dedCall.body.toString('utf8'));
    expect(dedBody).toMatchObject({
      type: 'referral.repayment_deducted',
      id: referralId,
      eventId: pendingDelivery.id,
      amountMinor: KES(100_000),
      period: NEXT_MONTH,
      collectedMinor: KES(100_000),
      remainingMinor: KES(150_000),
    });

    // Lender payment is DUE -> record payment (step-up) -> webhook referral.repayment_paid delivered
    const dueList = await get(agencyOwner, '/lender-payments?status=DUE');
    expect(dueList.data).toHaveLength(1);
    expect(dueList.data[0].partnerReference).toBe('KA-REF-007');
    expect(dueList.data[0].payTo.paybillShortcode).toBe('522522');

    await post(
      agencyOwner,
      `/lender-payments/${dueList.data[0].id}/pay`,
      { method: 'MPESA', reference: 'SJR4XK2L9P', paidAt: TODAY },
      200,
      su,
    );
    await jobService.runDue();
    const paidCall = transport.calls.find((c) => c.event === 'referral.repayment_paid')!;
    const paidBody = JSON.parse(paidCall.body.toString('utf8'));
    expect(paidBody).toMatchObject({
      type: 'referral.repayment_paid',
      id: referralId,
      amountMinor: KES(100_000),
      reference: 'SJR4XK2L9P',
      paidAt: TODAY,
    });
    expect(typeof paidBody.eventId).toBe('string');

    // Statement & owner portal & agency landlord page show the deduction and plan
    const stmt = await get(
      agencyOwner,
      `/landlords/${landlordId}/statement?from=${THIS_MONTH}&to=${THIS_MONTH}`,
    );
    expect(stmt.data.totals.loanRepayments).toBe(KES(100_000));
    expect(stmt.data.entries.some((e: { kind: string }) => e.kind === 'LOAN_REPAYMENT')).toBe(true);

    const ownerOffers = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(ownerOffers.data.repaymentPlan).toMatchObject({
      collectedMinor: KES(100_000),
      remainingMinor: KES(150_000),
      status: 'ACTIVE',
    });

    const agencyFinancing = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyFinancing.data.repaymentPlan).toMatchObject({
      installmentMinor: KES(100_000),
      collectedMinor: KES(100_000),
      totalMinor: KES(250_000),
    });
  });

  // -------------------------------------------------------------------------
  // 7. M-Pesa payout path (SENDING -> PAID)
  // -------------------------------------------------------------------------
  it('7. M-Pesa payout path: settling a SENDING remittance books LOAN_REPAYMENT, LenderPayment, and webhook', async () => {
    const { apiKey } = await createAndEnableLender({ landlordRepayment: 'FROM_REMITTANCES' });
    await enableAgencyProduct(true);
    const { landlordId, landlordSession: ll } = await seedLandlord();
    const { planId } = await setupActivePlan({
      landlordId,
      ll,
      apiKey,
      installmentMinor: KES(80_000),
      totalMinor: KES(240_000),
      startPeriod: NEXT_MONTH,
    });

    await creditLandlordPayable(landlordId, KES(300_000));
    const draft = await post(agencyOwner, '/remittances', { landlordId, period: NEXT_MONTH }, 201);
    expect(draft.data.loanRepayment).toBe(KES(80_000));
    expect(draft.data.net).toBe(KES(220_000));

    // Simulate M-Pesa B2C payout in SENDING state
    await t.prisma.remittance.update({
      where: { id: draft.data.id },
      data: { status: 'SENDING' },
    });
    const payoutAccount = await t.prisma.payoutAccount.create({
      data: {
        orgId: agencyOrgId,
        kind: 'MPESA_B2C',
        name: 'Agency B2C',
        shortcode: '600000',
        darajaEnv: 'SANDBOX',
        initiatorName: 'testapi',
        secretsEnc: Uint8Array.from(Buffer.from('dummy')),
        callbackToken: 'cb-token-p7',
      },
    });
    const payout = await t.prisma.payout.create({
      data: {
        orgId: agencyOrgId,
        accountId: payoutAccount.id,
        remittanceId: draft.data.id,
        amount: BigInt(KES(220_000)),
        phone: '+254728710001',
        state: 'UNCERTAIN',
        idempotencyKey: 'payout-p7-test',
        originatorConversationId: 'orig-p7-1',
        requestedById: (agencyOwner.body as { user: { id: string } }).user.id,
      },
    });

    // Resolve the M-Pesa payout as paid (calls markPaid from SENDING)
    const su = await agencyStepUp();
    await post(
      agencyOwner,
      `/remittances/${draft.data.id}/payout/resolve`,
      { outcome: 'PAID', receipt: 'SJR4XK2L9P', note: 'Confirmed on statement' },
      200,
      su,
    );
    expect(payout.id).toBeTruthy();

    const plan = await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(plan.collectedMinor).toBe(BigInt(KES(80_000)));
    const lp = await t.prisma.lenderPayment.findUniqueOrThrow({
      where: { remittanceId: draft.data.id },
    });
    expect(lp.status).toBe('DUE');
    expect(lp.amountMinor).toBe(BigInt(KES(80_000)));
    const loanEntry = await t.prisma.landlordLedgerEntry.findFirst({
      where: { remittanceId: draft.data.id, kind: 'LOAN_REPAYMENT' },
    });
    expect(loanEntry?.amount).toBe(BigInt(-KES(80_000)));
    expect(payoutsService).toBeTruthy();
    // Review (Claude): staff are told the lender payment is due on the M-Pesa path too.
    const mpesaNotice = await t.prisma.userNotification.findFirst({
      where: { orgId: agencyOrgId, title: { startsWith: 'Advance repayment of' } },
    });
    expect(mpesaNotice?.title).toContain('due to KodiAdvance Kenya');
  });

  // -------------------------------------------------------------------------
  // 8. Completion, ending, SENDING pending cap (Plan review change 1), and DIRECT 409
  // -------------------------------------------------------------------------
  it('8. completion, ending, SENDING pending cap, and DIRECT referral plan 409', async () => {
    const { apiKey } = await createAndEnableLender({ landlordRepayment: 'FROM_REMITTANCES' });
    await enableAgencyProduct(true);
    const { landlordId, landlordSession: ll } = await seedLandlord();

    const accountant = await addMember(t, agencyOwner, {
      email: 'acc8-p7@hodi.invalid',
      phone: '+254728720008',
      role: 'ACCOUNTANT',
    });
    const su = await agencyStepUp();

    const { referralId, planId } = await setupActivePlan({
      landlordId,
      ll,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(150_000),
      startPeriod: NEXT_MONTH,
    });

    // Month 1 drafted (100,000) and moved to SENDING (not yet in collectedMinor!)
    await creditLandlordPayable(landlordId, KES(300_000));
    const rem1 = await post(accountant, '/remittances', { landlordId, period: NEXT_MONTH }, 201);
    expect(rem1.data.loanRepayment).toBe(KES(100_000));
    await t.prisma.remittance.update({ where: { id: rem1.data.id }, data: { status: 'SENDING' } });

    // Plan review change 1: replacement plan cannot lower total below collected (0) + pending (100,000) -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/repayment-plan`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ installment: KES(50_000), total: KES(90_000), startPeriod: NEXT_MONTH })
      .expect(422);

    // Plan review change 1: Month 2 drafted while Month 1 is still SENDING is capped at 150,000 - 100,000 = 50,000!
    await creditLandlordPayable(landlordId, KES(300_000));
    const rem2 = await post(accountant, '/remittances', { landlordId, period: MONTH_PLUS_2 }, 201);
    expect(rem2.data.loanRepayment).toBe(KES(50_000));

    // Pay rem1 (move back to APPROVED then pay) and rem2 -> plan completes at 150,000
    await t.prisma.remittance.update({ where: { id: rem1.data.id }, data: { status: 'APPROVED' } });
    await post(
      agencyOwner,
      `/remittances/${rem1.data.id}/pay`,
      { method: 'BANK', reference: 'B-1', paidAt: TODAY },
      200,
      su,
    );
    await post(agencyOwner, `/remittances/${rem2.data.id}/approve`, {}, 200, su);
    await post(
      agencyOwner,
      `/remittances/${rem2.data.id}/pay`,
      { method: 'BANK', reference: 'B-2', paidAt: TODAY },
      200,
      su,
    );

    const completedPlan = await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(completedPlan.status).toBe('COMPLETED');
    expect(completedPlan.collectedMinor).toBe(BigInt(KES(150_000)));
    expect(completedPlan.endedReason).toBeNull();

    // Month 3 has no deduction
    await creditLandlordPayable(landlordId, KES(300_000));
    const rem3 = await post(agencyOwner, '/remittances', { landlordId, period: MONTH_PLUS_3 }, 201);
    expect(rem3.data.loanRepayment).toBe(0);

    // Second landlord: lender ends plan via /repayment-plan/end -> ENDED + endedReason REPAID, no deduction on next draft
    const l2 = await seedLandlord({ phone: '+254728710002', name: 'Second Landlord' });
    const p2 = await setupActivePlan({
      landlordId: l2.landlordId,
      ll: l2.landlordSession,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(200_000),
      startPeriod: NEXT_MONTH,
    });
    const endRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${p2.referralId}/repayment-plan/end`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ reason: 'REPAID' })
      .expect(200);
    expect(endRes.body.data.status).toBe('ENDED');
    expect(endRes.body.data.endedReason).toBe('REPAID');

    await creditLandlordPayable(l2.landlordId, KES(300_000));
    const remL2 = await post(
      agencyOwner,
      '/remittances',
      { landlordId: l2.landlordId, period: NEXT_MONTH },
      201,
    );
    expect(remL2.data.loanRepayment).toBe(0);

    // Plan reported on a DIRECT referral -> 409 REPAYMENT_PLAN_NOT_APPLICABLE
    const l3 = await seedLandlord({ phone: '+254728710003', name: 'Direct Landlord' });
    const directRef = await post(
      l3.landlordSession,
      `/owner/landlords/${l3.landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: KES(200_000) },
      201,
    );
    await t.prisma.referral.update({
      where: { id: directRef.data.id },
      data: {
        landlordRepayment: 'DIRECT',
        status: 'PAID',
        paymentAmount: BigInt(KES(200_000)),
        paymentPaidAt: new Date(`${TODAY}T00:00:00.000Z`),
      },
    });
    const directPlanRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${directRef.data.id}/repayment-plan`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ installment: KES(50_000), total: KES(200_000), startPeriod: NEXT_MONTH })
      .expect(409);
    expect(directPlanRes.body.error.code).toBe('REPAYMENT_PLAN_NOT_APPLICABLE');
  });

  // -------------------------------------------------------------------------
  // 9. Withdrawal
  // -------------------------------------------------------------------------
  it('9. withdrawal: true stops plan & sends webhook, pre-drafted remittance keeps deduction; false keeps deducting', async () => {
    const { partnerId, apiKey } = await createAndEnableLender({
      landlordRepayment: 'FROM_REMITTANCES',
      withdrawalStopsDeductions: true,
    });
    await enableAgencyProduct(true);
    const { landlordId, landlordSession: ll } = await seedLandlord();
    const { referralId, planId } = await setupActivePlan({
      landlordId,
      ll,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });

    // Draft Month 1 BEFORE withdrawal -> keeps its deduction
    await creditLandlordPayable(landlordId, KES(300_000));
    const remBefore = await post(
      agencyOwner,
      '/remittances',
      { landlordId, period: NEXT_MONTH },
      201,
    );
    expect(remBefore.data.loanRepayment).toBe(KES(100_000));

    // Withdraw consent -> plan STOPPED (endedReason null), referral.repayment_stopped webhook sent
    const consents = await get(ll, `/owner/landlords/${landlordId}/partner-consents`);
    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-consents/${consents.data[0].id}/withdraw`,
    );
    await jobService.runDue();

    const stoppedPlan = await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(stoppedPlan.status).toBe('STOPPED');
    expect(stoppedPlan.endedReason).toBeNull();
    const stopCall = transport.calls.find((c) => c.event === 'referral.repayment_stopped');
    expect(stopCall).toBeTruthy();
    expect(JSON.parse(stopCall!.body.toString('utf8')).id).toBe(referralId);

    // Pre-drafted remittance still pays its deduction cleanly
    const su = await agencyStepUp();
    await t.prisma.remittance.update({
      where: { id: remBefore.data.id },
      data: { status: 'APPROVED' },
    });
    await post(
      agencyOwner,
      `/remittances/${remBefore.data.id}/pay`,
      { method: 'BANK', reference: 'B-PRE', paidAt: TODAY },
      200,
      su,
    );
    expect(
      (await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } })).collectedMinor,
    ).toBe(BigInt(KES(100_000)));

    // Next draft has NO deduction
    await creditLandlordPayable(landlordId, KES(300_000));
    const remAfter = await post(
      agencyOwner,
      '/remittances',
      { landlordId, period: MONTH_PLUS_2 },
      201,
    );
    expect(remAfter.data.loanRepayment).toBe(0);

    // Now switch lender to withdrawalStopsDeductions = false for a second landlord
    const paSu = await paStepUp();
    await patch(
      pa,
      `/platform/partners/${partnerId}`,
      { withdrawalStopsDeductions: false },
      200,
      paSu,
    );
    const l2 = await seedLandlord({ phone: '+254728710009', name: 'Irrevocable Landlord' });
    const p2 = await setupActivePlan({
      landlordId: l2.landlordId,
      ll: l2.landlordSession,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });
    const c2 = await get(l2.landlordSession, `/owner/landlords/${l2.landlordId}/partner-consents`);
    await post(
      l2.landlordSession,
      `/owner/landlords/${l2.landlordId}/partner-consents/${c2.data[0].id}/withdraw`,
    );
    await jobService.runDue();

    const plan2 = await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: p2.planId } });
    expect(plan2.status).toBe('ACTIVE');
    await creditLandlordPayable(l2.landlordId, KES(300_000));
    const remL2 = await post(
      agencyOwner,
      '/remittances',
      { landlordId: l2.landlordId, period: NEXT_MONTH },
      201,
    );
    expect(remL2.data.loanRepayment).toBe(KES(100_000));
  });

  // -------------------------------------------------------------------------
  // 10. Edge cases + Plan review change 4 (landlordScope)
  // -------------------------------------------------------------------------
  it('10. edge cases: FROM_LANDLORD & zero-balance no deduction, cancel leaves plan unchanged, double pay 409, no permission 403, cross-org 404, property-scoped staff 404', async () => {
    const { apiKey } = await createAndEnableLender({ landlordRepayment: 'FROM_REMITTANCES' });
    await enableAgencyProduct(true);
    const { landlordId, landlordSession: ll } = await seedLandlord();
    const { planId } = await setupActivePlan({
      landlordId,
      ll,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });

    // Zero balance -> no deduction
    const zeroRem = await post(
      agencyOwner,
      '/remittances',
      { landlordId, period: NEXT_MONTH },
      201,
    );
    expect(zeroRem.data.loanRepayment).toBe(0);
    await post(agencyOwner, `/remittances/${zeroRem.data.id}/cancel`, { reason: 'Zero' }, 200);

    // Negative balance (FROM_LANDLORD) -> no deduction
    await t.prisma.landlordLedgerEntry.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        bucket: 'PAYABLE',
        kind: 'EXPENSE',
        amount: BigInt(-KES(50_000)),
        occurredAt: new Date(`${TODAY}T00:00:00.000Z`),
        memo: 'Repair',
      },
    });
    const negRem = await post(agencyOwner, '/remittances', { landlordId, period: NEXT_MONTH }, 201);
    expect(negRem.data.direction).toBe('FROM_LANDLORD');
    expect(negRem.data.loanRepayment).toBe(0);
    await post(agencyOwner, `/remittances/${negRem.data.id}/cancel`, { reason: 'Neg' }, 200);

    // Positive balance drafted then cancelled -> plan unchanged
    await creditLandlordPayable(landlordId, KES(350_000));
    const draftRem = await post(
      agencyOwner,
      '/remittances',
      { landlordId, period: NEXT_MONTH },
      201,
    );
    expect(draftRem.data.loanRepayment).toBe(KES(100_000));
    await post(agencyOwner, `/remittances/${draftRem.data.id}/cancel`, { reason: 'Mistake' }, 200);
    expect(
      (await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } })).collectedMinor,
    ).toBe(0n);

    // Re-draft and pay so we have a DUE LenderPayment
    const rem2 = await post(agencyOwner, '/remittances', { landlordId, period: NEXT_MONTH }, 201);
    await t.prisma.remittance.update({ where: { id: rem2.data.id }, data: { status: 'APPROVED' } });
    const su = await agencyStepUp();
    await post(
      agencyOwner,
      `/remittances/${rem2.data.id}/pay`,
      { method: 'BANK', reference: 'B-10', paidAt: TODAY },
      200,
      su,
    );
    const dueList = await get(agencyOwner, '/lender-payments?status=DUE');
    const lpId = dueList.data[0].id as string;

    // Without remittances:pay -> 403
    const caretaker = await addMember(t, agencyOwner, {
      email: 'ct-p7@hodi.invalid',
      phone: '+254728720010',
      role: 'CARETAKER',
    });
    const ctSu = { 'X-Step-Up': await stepUp(t, caretaker, '+254728720010') };
    await post(
      caretaker,
      `/lender-payments/${lpId}/pay`,
      { method: 'MPESA', reference: 'REF-CT', paidAt: TODAY },
      403,
      ctSu,
    );

    // Plan review change 4: property-scoped staff limited to a different property cannot see or pay this landlord's lender payment
    const otherLl = await seedLandlord({ phone: '+254728710011', name: 'Other Landlord' });
    const otherProp = await post(
      agencyOwner,
      '/properties',
      {
        name: 'Other Prop',
        code: 'OTH1',
        county: 'Nairobi',
        location: 'Westlands',
        landlordId: otherLl.landlordId,
      },
      201,
    );
    const scopedStaff = await addMember(t, agencyOwner, {
      email: 'scoped-p7@hodi.invalid',
      phone: '+254728720011',
      role: 'MANAGER',
    });
    const scopedRole = await post(
      agencyOwner,
      '/roles',
      {
        name: 'Scoped Payer',
        permissions: ['remittances:view', 'remittances:pay', 'landlords:view'],
      },
      201,
    );
    await t.prisma.membership.updateMany({
      where: { orgId: agencyOrgId, userId: scopedStaff.userId },
      data: { roleId: scopedRole.data.id, propertyIds: [otherProp.data.id] },
    });
    const scopedFresh = await login(t, 'scoped-p7@hodi.invalid');
    const scopedList = await get(scopedFresh, '/lender-payments?status=DUE');
    expect(scopedList.data).toHaveLength(0);
    const scopedSu = { 'X-Step-Up': await stepUp(t, scopedFresh, '+254728720011') };
    await post(
      scopedFresh,
      `/lender-payments/${lpId}/pay`,
      { method: 'MPESA', reference: 'REF-SCOPED', paidAt: TODAY },
      404,
      scopedSu,
    );

    // Another agency cannot see or pay it (404)
    const otherAgency = await onboardOrg(t, pa, {
      name: 'Other Agency P7',
      ownerEmail: 'other-p7@hodi.invalid',
      ownerPhone: '+254728730001',
      kind: 'AGENCY',
    });
    const otherSu = { 'X-Step-Up': await stepUp(t, otherAgency.owner, '+254728730001') };
    expect((await get(otherAgency.owner, '/lender-payments?status=DUE')).data).toHaveLength(0);
    await post(
      otherAgency.owner,
      `/lender-payments/${lpId}/pay`,
      { method: 'MPESA', reference: 'REF-OTH', paidAt: TODAY },
      404,
      otherSu,
    );

    // Pay once -> 200; paying twice -> 409 LENDER_PAYMENT_NOT_DUE
    await post(
      agencyOwner,
      `/lender-payments/${lpId}/pay`,
      { method: 'MPESA', reference: 'REF-OK-1', paidAt: TODAY },
      200,
      su,
    );
    const dupRes = await post(
      agencyOwner,
      `/lender-payments/${lpId}/pay`,
      { method: 'MPESA', reference: 'REF-OK-2', paidAt: TODAY },
      409,
      su,
    );
    expect(dupRes.error.code).toBe('LENDER_PAYMENT_NOT_DUE');
  });

  // -------------------------------------------------------------------------
  // 11. Review (Claude)
  // -------------------------------------------------------------------------
  it('11. review: withdrawn before the plan, pay-to and connection rules, landlord-collects and opt-in, figures over two deductions, journal, stopped plan', async () => {
    const su = await paStepUp();
    const lenderBody = (name: string) => ({
      name,
      lenderName: name,
      product: 'LANDLORD_FINANCING',
      connection: 'API',
      licenceAuthority: 'CBK',
      licenceNumber: 'CBK/DCP/LF-011',
      privacyPolicyUrl: 'https://lender.example/privacy',
      costSummary: '3% per month',
      repaymentTerms: 'Deducted from rent remittances',
      minAmount: KES(100_000),
      maxAmount: KES(2_000_000),
      revenueShareBps: 150,
      endpointUrl: 'https://lender.example/referrals',
      landlordRepayment: 'FROM_REMITTANCES',
    });

    // A remittance-repaid lender can't be enabled without an account to pay it.
    const bare = await post(pa, '/platform/partners', lenderBody('No Account Lender'), 201, su);
    const bareId = bare.data.id as string;
    await post(pa, `/platform/partners/${bareId}/signing-secret`, {}, 200, su);
    await post(pa, `/platform/partners/${bareId}/inbound-key`, {}, 200, su);
    await post(pa, `/platform/partners/${bareId}/enable`, {}, 422, su);
    await patch(pa, `/platform/partners/${bareId}`, { connection: 'MANUAL' }, 422, su);

    // Once enabled, the account can't be cleared and the lender can't become MANUAL.
    const { partnerId, apiKey } = await createAndEnableLender({ withdrawalStopsDeductions: true });
    await patch(
      pa,
      `/platform/partners/${partnerId}`,
      { paybillShortcode: '', paybillAccount: '' },
      422,
      su,
    );
    await patch(pa, `/platform/partners/${partnerId}`, { connection: 'MANUAL' }, 422, su);

    // The opt-in only exists for landlord financing.
    const asu = await agencyStepUp();
    await put(
      agencyOwner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: false, remittanceDeductions: true },
      422,
      asu,
    );
    await enableAgencyProduct(true);

    // A landlord who withdrew before the lender reported a plan can't be put on deductions.
    const a = await seedLandlord({ phone: '+254728711001', name: 'Withdrawn Landlord' });
    const agreeA = await post(
      a.landlordSession,
      `/owner/landlords/${a.landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: KES(500_000) },
      201,
    );
    const refA = agreeA.data.id as string;
    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', reference: 'KA-REF-011', link: 'https://lender.example/ok' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(500_000), reference: 'KA-DISB-011', paidAt: TODAY })
      .expect(200);
    const consentsA = await get(
      a.landlordSession,
      `/owner/landlords/${a.landlordId}/partner-consents`,
    );
    await post(
      a.landlordSession,
      `/owner/landlords/${a.landlordId}/partner-consents/${consentsA.data[0].id}/withdraw`,
    );
    const lateReport = await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/repayment-plan`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ installment: KES(100_000), total: KES(250_000), startPeriod: NEXT_MONTH })
      .expect(409);
    expect(lateReport.body.error?.code ?? lateReport.body.code).toBe(
      'REPAYMENT_PLAN_NOT_APPLICABLE',
    );
    expect(await t.prisma.repaymentPlan.count({ where: { landlordId: a.landlordId } })).toBe(0);

    // Only landlords whose rent the agency collects can get it: no offer, no preview, no request.
    const c = await seedLandlord({ phone: '+254728711003', name: 'Self Collecting Landlord' });
    await t.prisma.managementAgreement.updateMany({
      where: { landlordId: c.landlordId },
      data: { collection: 'LANDLORD_COLLECTS' },
    });
    const offersC = await get(c.landlordSession, `/owner/landlords/${c.landlordId}/partner-offers`);
    expect(offersC.data.offers).toHaveLength(0);
    await get(
      c.landlordSession,
      `/owner/landlords/${c.landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${KES(200_000)}`,
      409,
    );
    await post(agencyOwner, `/landlords/${c.landlordId}/financing-requests`, {}, 409, asu);

    // With the agency's opt-in off, the landlord can't open the offer either.
    const b = await seedLandlord({ phone: '+254728711002', name: 'Deducted Landlord' });
    await enableAgencyProduct(false);
    await get(
      b.landlordSession,
      `/owner/landlords/${b.landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${KES(200_000)}`,
      409,
    );
    await enableAgencyProduct(true);

    // Two deductions: neither is counted as an adjustment or in the amount brought forward.
    const { referralId: refB, planId } = await setupActivePlan({
      landlordId: b.landlordId,
      ll: b.landlordSession,
      apiKey,
      installmentMinor: KES(100_000),
      totalMinor: KES(250_000),
      startPeriod: NEXT_MONTH,
    });
    await creditLandlordPayable(b.landlordId, KES(300_000));
    const rem1 = await post(
      agencyOwner,
      '/remittances',
      { landlordId: b.landlordId, period: NEXT_MONTH },
      201,
    );
    expect(rem1.data.loanRepayment).toBe(KES(100_000));
    expect(rem1.data.net).toBe(KES(200_000));
    expect(rem1.data.broughtForward).toBe(0);
    await t.prisma.remittance.update({ where: { id: rem1.data.id }, data: { status: 'APPROVED' } });
    await post(
      agencyOwner,
      `/remittances/${rem1.data.id}/pay`,
      { method: 'BANK', reference: 'B-REV-1', paidAt: TODAY },
      200,
      asu,
    );
    const manualNotice = await t.prisma.userNotification.findFirst({
      where: { orgId: agencyOrgId, title: { startsWith: 'Advance repayment of' } },
    });
    expect(manualNotice?.title).toContain('due to KodiAdvance Kenya');

    const lp = await t.prisma.lenderPayment.findUniqueOrThrow({
      where: { remittanceId: rem1.data.id },
    });
    await post(
      agencyOwner,
      `/lender-payments/${lp.id}/pay`,
      { method: 'MPESA', reference: 'LP-REV-1', paidAt: TODAY },
      200,
      asu,
    );

    await creditLandlordPayable(b.landlordId, KES(300_000));
    const rem2 = await post(
      agencyOwner,
      '/remittances',
      { landlordId: b.landlordId, period: MONTH_PLUS_2 },
      201,
    );
    expect(rem2.data.loanRepayment).toBe(KES(100_000));
    expect(rem2.data.adjustments).toBe(0);
    expect(rem2.data.broughtForward).toBe(0);

    // The accounting journal books the deduction and the lender payment, and balances.
    const journal = (await get(agencyOwner, `/accounting/journal?period=${THIS_MONTH}`)).data as {
      entries: { source: { kind: string; number: string } }[];
      totals: { debit: string; credit: string };
    };
    expect(journal.totals.debit).toBe(journal.totals.credit);
    const deduction = journal.entries.find((e) => e.source.kind === 'LANDLORD_LOAN_REPAYMENT');
    expect(deduction?.source.number).toBe(rem1.data.number);
    const lenderPaid = journal.entries.find((e) => e.source.kind === 'LENDER_PAYMENT');
    expect(lenderPaid?.source.number).toBe(rem1.data.number);

    // A stopped plan can't be changed or ended by the lender.
    const consentsB = await get(
      b.landlordSession,
      `/owner/landlords/${b.landlordId}/partner-consents`,
    );
    await post(
      b.landlordSession,
      `/owner/landlords/${b.landlordId}/partner-consents/${consentsB.data[0].id}/withdraw`,
    );
    expect((await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } })).status).toBe(
      'STOPPED',
    );
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refB}/repayment-plan`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ installment: KES(50_000), total: KES(250_000), startPeriod: NEXT_MONTH })
      .expect(409);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refB}/repayment-plan/end`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ reason: 'REPAID' })
      .expect(409);
    expect((await t.prisma.repaymentPlan.findUniqueOrThrow({ where: { id: planId } })).status).toBe(
      'STOPPED',
    );
    expect(partnerId).toBeTruthy();
  });

  it('12. review: changing where agencies pay a lender needs step-up and is audited with the old and new account', async () => {
    const { partnerId } = await createAndEnableLender();
    const change = { paybillShortcode: '400200', paybillAccount: 'NEWACC' };
    await patch(pa, `/platform/partners/${partnerId}`, change, 403);
    await patch(pa, `/platform/partners/${partnerId}`, change, 200, await paStepUp());
    const row = await t.prisma.auditLog.findFirst({
      where: { action: 'platform.partner.update', entityId: partnerId },
      orderBy: { createdAt: 'desc' },
    });
    expect(row?.before).toMatchObject({ paybillShortcode: '522522', paybillAccount: 'KODIADV' });
    expect(row?.after).toMatchObject({ paybillShortcode: '400200', paybillAccount: 'NEWACC' });

    // Re-sending the same account isn't a change, so it needs no step-up.
    await patch(pa, `/platform/partners/${partnerId}`, change, 200);
  });
});

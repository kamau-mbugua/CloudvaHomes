import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../src/common/errors/app-error.js';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { PAYOUT_ANSWER_MS, PayoutsService } from '../src/modules/agency/payouts.service.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import {
  DarajaClient,
  type B2bRequest,
  type B2cAccepted,
  type B2cRequest,
  type DarajaTarget,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { PartnerReferralsJobService } from '../src/modules/partners/partner-referrals-job.service.js';
import { addMonthsPeriod } from '../src/modules/partners/partners.rules.js';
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
const PA_EMAIL = 'partners8-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const AGENCY_OWNER_EMAIL = 'agency-p8@hodi.invalid';
const AGENCY_OWNER_PHONE = '+254728800001';

class FakeWebhookTransport implements WebhookTransport {
  calls: SendWebhookRequest[] = [];

  reset() {
    this.calls = [];
  }

  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    this.calls.push(req);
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
  b2cCalls: { target: DarajaTarget; req: B2cRequest; ids: B2cAccepted }[] = [];
  b2bCalls: { target: DarajaTarget; req: B2bRequest; ids: B2cAccepted }[] = [];
  nextB2bError: Error | null = null;
  nextB2cError: Error | null = null;
  private seq = 0;

  reset() {
    this.b2cCalls = [];
    this.b2bCalls = [];
    this.nextB2bError = null;
    this.nextB2cError = null;
  }

  override async b2c(target: DarajaTarget, req: B2cRequest): Promise<B2cAccepted> {
    if (this.nextB2cError) {
      const err = this.nextB2cError;
      this.nextB2cError = null;
      throw err;
    }
    this.seq += 1;
    const ids = {
      conversationId: `CONV-B2C-${this.seq}`,
      originatorConversationId: `ORIG-B2C-${this.seq}`,
    };
    this.b2cCalls.push({ target, req, ids });
    return ids;
  }

  override async b2b(target: DarajaTarget, req: B2bRequest): Promise<B2cAccepted> {
    if (this.nextB2bError) {
      const err = this.nextB2bError;
      this.nextB2bError = null;
      throw err;
    }
    this.seq += 1;
    const ids = {
      conversationId: `CONV-B2B-${this.seq}`,
      originatorConversationId: `ORIG-B2B-${this.seq}`,
    };
    this.b2bCalls.push({ target, req, ids });
    return ids;
  }

  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P8' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'Pending' });
  }
  registerC2b() {
    return Promise.resolve();
  }
}

describe('Phase 23, slice 8 — Paying lenders automatically through M-Pesa (e2e)', () => {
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
      expect(res.status, `${method.toUpperCase()} ${path}: ${JSON.stringify(res.body)}`).toBe(
        status,
      );
      return res.body;
    };
  const post = req('post');
  const put = req('put');
  const del = req('delete');
  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    expect(res.status, `GET ${path}: ${JSON.stringify(res.body)}`).toBe(status);
    return res.body;
  };

  async function loginPhone(e164: string): Promise<Session & { userId: string }> {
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

  async function setupB2cAccount(ownerSession = agencyOwner, suHeaders?: Record<string, string>) {
    const su = suHeaders ?? (await agencyStepUp());
    const res = await put(
      ownerSession,
      '/payout-accounts/b2c',
      {
        name: 'Agency M-Pesa B2C',
        shortcode: '600888',
        environment: 'SANDBOX',
        initiatorName: 'hodi_init',
        consumerKey: 'consumer-key-test-1234',
        consumerSecret: 'consumer-secret-test-1234',
        securityCredential: 'security-credential-test-1234567890',
      },
      200,
      su,
    );
    const acc = await t.prisma.payoutAccount.findFirstOrThrow({
      where: { id: res.data.id as string },
    });
    return acc;
  }

  async function createAndEnableLender(opts?: {
    paybillShortcode?: string | null;
    paybillAccount?: string | null;
    bankName?: string | null;
    bankAccountNumber?: string | null;
    name?: string;
  }) {
    const su = await paStepUp();
    const hasPaybill = opts?.paybillShortcode !== null;
    const created = await post(
      pa,
      '/platform/partners',
      {
        name: opts?.name ?? 'KodiAdvance Ltd',
        lenderName: opts?.name ?? 'KodiAdvance Kenya',
        product: 'LANDLORD_FINANCING',
        connection: 'API',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/LF-008',
        privacyPolicyUrl: 'https://kodiadvance.example/privacy',
        costSummary: '3% per month',
        repaymentTerms: 'Deducted from rent remittances',
        minAmount: KES(100_000),
        maxAmount: KES(2_000_000),
        revenueShareBps: 150,
        endpointUrl: 'https://kodiadvance.example/referrals',
        landlordRepayment: 'FROM_REMITTANCES',
        withdrawalStopsDeductions: true,
        ...(hasPaybill
          ? {
              paybillShortcode: opts?.paybillShortcode ?? '522522',
              paybillAccount: opts?.paybillAccount ?? 'KODIADV-8',
            }
          : {
              bankName: opts?.bankName ?? 'Equity Bank',
              bankAccountNumber: opts?.bankAccountNumber ?? '0123456789',
              bankAccountName: 'KodiAdvance Kenya Ltd',
            }),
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

  async function enableAgencyProduct(opts?: {
    remittanceDeductions?: boolean;
    lenderPayments?: 'RECORDED' | 'MPESA';
  }) {
    const su = await agencyStepUp();
    await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: opts?.remittanceDeductions ?? true,
        ...(opts?.lenderPayments ? { lenderPayments: opts.lenderPayments } : {}),
      },
      200,
      su,
    );
  }

  async function seedLandlord(opts?: { phone?: string; name?: string; mpesaPayout?: boolean }) {
    const phone = opts?.phone ?? '+254728810001';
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

    if (opts?.mpesaPayout) {
      const su = await agencyStepUp();
      await put(
        agencyOwner,
        `/landlords/${landlordId}/payout`,
        { method: 'MPESA', phone },
        200,
        su,
      );
    }

    const propRes = await post(
      agencyOwner,
      '/properties',
      {
        name: `Kilimani Towers ${phone.slice(-4)}`,
        code: `L8${phone.slice(-4)}`,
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

    await t.prisma.remittance.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        number: `REM-SEED-${phone.slice(-4)}`,
        period: LAST_MONTH,
        cutoff: new Date(`${LAST_MONTH}-28T00:00:00.000Z`),
        status: 'PAID',
        direction: 'TO_LANDLORD',
        collections: BigInt(KES(400_000)),
        commission: BigInt(KES(40_000)),
        expenses: 0n,
        adjustments: 0n,
        net: BigInt(KES(360_000)),
        draftedById: agencyOwner.body.user.id,
        paidAt: new Date(`${LAST_MONTH}-05T00:00:00.000Z`),
      },
    });

    const ownerSession = await loginPhone(phone);
    await t.prisma.landlord.update({
      where: { id: landlordId },
      data: { userId: ownerSession.userId },
    });
    return { landlordId, propertyId, ownerSession };
  }

  async function createPaidAdvanceWithPlan(
    landlordId: string,
    ownerSession: Session,
    apiKey: string,
    opts?: { installmentMinor?: number; totalMinor?: number; startPeriod?: string },
  ) {
    const agreed = await post(
      ownerSession,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: KES(500_000) },
      201,
    );
    const referralId = agreed.data.id as string;
    await jobService.runDue();

    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', reference: 'KA-8001' })
      .expect(200);

    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(500_000), reference: 'MPESA-ADV-8001', paidAt: TODAY })
      .expect(200);

    const planRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/repayment-plan`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        installment: opts?.installmentMinor ?? KES(100_000),
        total: opts?.totalMinor ?? KES(550_000),
        startPeriod: opts?.startPeriod ?? NEXT_MONTH,
      })
      .expect(200);

    return { referralId, planId: planRes.body.data.id as string };
  }

  async function seedPayableBalance(landlordId: string, amountMinor: number) {
    await t.prisma.landlordLedgerEntry.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        bucket: 'PAYABLE',
        kind: 'COLLECTION',
        amount: BigInt(amountMinor),
        occurredAt: new Date(`${TODAY}T00:00:00.000Z`),
        memo: 'Rent collection for test',
      },
    });
  }

  async function draftAndApproveRemittance(landlordId: string, period: string, approver: Session) {
    const drafted = await post(agencyOwner, '/remittances', { landlordId, period }, 201);
    const remittanceId = drafted.data.id as string;
    const approverSu = { 'X-Step-Up': await stepUp(t, approver, '+254728800002') };
    await post(approver, `/remittances/${remittanceId}/approve`, {}, 200, approverSu);
    return drafted.data as { id: string; number: string; net: string; loanRepayment: string };
  }

  async function addAgencyApprover(email = 'approver-p8@hodi.invalid', phone = '+254728800002') {
    const m = await addMember(t, agencyOwner, { email, phone, role: 'MANAGER' });
    const role = await t.prisma.role.findFirstOrThrow({
      where: { orgId: agencyOrgId, systemKey: 'MANAGER' },
    });
    const perms = new Set(role.permissions);
    perms.add('remittances:approve');
    perms.add('remittances:pay');
    perms.add('vendor-bills:pay');
    await t.prisma.role.update({ where: { id: role.id }, data: { permissions: [...perms] } });
    return { ...(await login(t, email)), userId: m.userId };
  }

  async function postB2bCallback(
    callbackToken: string,
    ids: B2cAccepted,
    opts?: {
      resultCode?: number;
      resultDesc?: string;
      amountKes?: number;
      txId?: string;
      timeout?: boolean;
    },
  ) {
    const resultCode = opts?.resultCode ?? 0;
    const payload = {
      Result: {
        ResultType: 0,
        ResultCode: resultCode,
        ResultDesc:
          opts?.resultDesc ??
          (resultCode === 0
            ? 'The service request is processed successfully.'
            : 'Insufficient funds'),
        OriginatorConversationID: ids.originatorConversationId,
        ConversationID: ids.conversationId,
        TransactionID: resultCode === 0 ? (opts?.txId ?? 'B2B_REC_001') : '',
        ...(resultCode === 0 && opts?.amountKes !== undefined
          ? {
              ResultParameters: {
                ResultParameter: [{ Key: 'Amount', Value: opts.amountKes }],
              },
            }
          : {}),
      },
    };
    const path = opts?.timeout
      ? `/api/v1/hooks/payout/${callbackToken}/timeout`
      : `/api/v1/hooks/payout/${callbackToken}/result`;
    await t.http().post(path).send(payload).expect(200);
  }

  async function postB2cCallback(
    callbackToken: string,
    ids: B2cAccepted,
    opts?: {
      resultCode?: number;
      resultDesc?: string;
      amountKes?: number;
      receipt?: string;
      timeout?: boolean;
    },
  ) {
    const resultCode = opts?.resultCode ?? 0;
    const payload = {
      Result: {
        ResultType: 0,
        ResultCode: resultCode,
        ResultDesc: opts?.resultDesc ?? 'OK',
        OriginatorConversationID: ids.originatorConversationId,
        ConversationID: ids.conversationId,
        TransactionID: resultCode === 0 ? (opts?.receipt ?? 'B2C_REC_001') : '',
        ...(resultCode === 0 && opts?.amountKes !== undefined
          ? {
              ResultParameters: {
                ResultParameter: [
                  { Key: 'TransactionAmount', Value: opts.amountKes },
                  { Key: 'TransactionReceipt', Value: opts.receipt ?? 'B2C_REC_001' },
                ],
              },
            }
          : {}),
      },
    };
    const path = opts?.timeout
      ? `/api/v1/hooks/payout/${callbackToken}/timeout`
      : `/api/v1/hooks/payout/${callbackToken}/result`;
    await t.http().post(path).send(payload).expect(200);
  }

  beforeAll(async () => {
    // CI has no .env: let the test app accept M-Pesa callbacks from localhost, as the other
    // M-Pesa hook tests do.
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    t = await createTestApp([], (b) =>
      b
        .overrideProvider(WEBHOOK_TRANSPORT)
        .useValue(transport)
        .overrideProvider(DarajaClient)
        .useValue(fakeDaraja),
    );
    jobService = t.app.get(PartnerReferralsJobService);
    payoutsService = t.app.get(PayoutsService);
  });

  afterAll(async () => {
    delete process.env.MPESA_CALLBACK_IPS;
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    transport.reset();
    fakeDaraja.reset();
    cachedPaSu = null;
    cachedAgencySu = null;
    await createPlatformAdmin(t.prisma, PA_EMAIL);
    pa = await login(t, PA_EMAIL);
    const agency = await onboardOrg(t, pa, {
      name: 'Kilimani Estates',
      ownerEmail: AGENCY_OWNER_EMAIL,
      ownerPhone: AGENCY_OWNER_PHONE,
      kind: 'AGENCY',
    });
    agencyOwner = agency.owner;
    agencyOrgId = agency.orgId;
    await t.prisma.organization.update({
      where: { id: agencyOrgId },
      data: { phone: '+254700000000', email: 'office@kilimani.example' },
    });
  });

  // ── 3. The setting ──
  it('3. lenderPayments setting: owner-only, step-up, audited, needs deductions & payout account, preserved when deductions turned off', async () => {
    await createAndEnableLender();
    const approver = await addAgencyApprover();
    const su = await agencyStepUp();

    // Non-owner cannot change it (403)
    const approverSu = { 'X-Step-Up': await stepUp(t, approver, '+254728800002') };
    await put(
      approver,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: true,
        lenderPayments: 'MPESA',
      },
      403,
      approverSu,
    );

    // Without step-up: 403
    await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: true,
        lenderPayments: 'MPESA',
      },
      403,
    );

    // Refused while remittanceDeductions is off (422)
    await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: false,
        lenderPayments: 'MPESA',
      },
      422,
      su,
    );

    // Refused without an M-Pesa payout account (422 NO_PAYOUT_ACCOUNT)
    const noAccRes = await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: true,
        lenderPayments: 'MPESA',
      },
      422,
      su,
    );
    expect(noAccRes.error.code).toBe('NO_PAYOUT_ACCOUNT');

    // Configure B2C payout account, then turn on MPESA
    await setupB2cAccount();

    // Review: with a payout account, deductions off is still refused, for lenderPayments.
    const offRes = await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: false,
        lenderPayments: 'MPESA',
      },
      422,
      su,
    );
    expect(offRes.error.details[0].field).toBe('lenderPayments');
    // Review: the setting only exists for landlord financing.
    const nonLf = await put(
      agencyOwner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: false, lenderPayments: 'MPESA' },
      422,
      su,
    );
    expect(nonLf.error.details[0].field).toBe('lenderPayments');

    const enabledRes = await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: true,
        lenderPayments: 'MPESA',
      },
      200,
      su,
    );
    const lf = (enabledRes.data as Array<{ product: string; lenderPayments?: string }>).find(
      (p) => p.product === 'LANDLORD_FINANCING',
    );
    expect(lf?.lenderPayments).toBe('MPESA');

    // Audited
    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId: agencyOrgId, action: 'org.financial_product.on' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.after).toMatchObject({
      product: 'LANDLORD_FINANCING',
      lenderPayments: 'MPESA',
    });

    // Plan review change 1: turning remittanceDeductions off does NOT reset lenderPayments
    const offDedRes = await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
        remittanceDeductions: false,
      },
      200,
      su,
    );
    const lfAfter = (
      offDedRes.data as Array<{
        product: string;
        remittanceDeductions?: boolean;
        lenderPayments?: string;
      }>
    ).find((p) => p.product === 'LANDLORD_FINANCING');
    expect(lfAfter?.remittanceDeductions).toBe(false);
    expect(lfAfter?.lenderPayments).toBe('MPESA');
  });

  // ── 4. Automatic send after a remittance is paid by hand ──
  it('4. automatic send after manual remittance pay: SENDING → PAID with receipt, webhook, journal to M-Pesa', async () => {
    const account = await setupB2cAccount();
    const { apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'MPESA' });
    const approver = await addAgencyApprover();
    const { landlordId, ownerSession } = await seedLandlord();

    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(100_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });
    await seedPayableBalance(landlordId, KES(250_000));
    const rem = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    expect(Number(rem.loanRepayment)).toBe(KES(100_000));

    // Pay remittance by hand
    const su = await agencyStepUp();
    await post(
      agencyOwner,
      `/remittances/${rem.id}/pay`,
      { method: 'BANK', reference: 'EFT-REM-001', paidAt: TODAY },
      200,
      su,
    );

    // Daraja B2B was called automatically after commit
    expect(fakeDaraja.b2bCalls).toHaveLength(1);
    const b2bCall = fakeDaraja.b2bCalls[0]!;
    expect(b2bCall.req.paybill).toBe('522522');
    expect(b2bCall.req.accountReference).toBe('KODIADV-8');
    expect(b2bCall.req.amountKes).toBe(100_000);

    // Lender payment is SENDING with Payout row (phone = null, paybill set)
    const lpList = await get(agencyOwner, '/lender-payments');
    expect(lpList.data).toHaveLength(1);
    const lp = lpList.data[0] as {
      id: string;
      status: string;
      payout: { state: string; paybill: string; accountReference: string };
    };
    expect(lp.status).toBe('SENDING');
    expect(lp.payout.state).toBe('PENDING');
    expect(lp.payout.paybill).toBe('522522');
    expect(lp.payout.accountReference).toBe('KODIADV-8');

    const payoutRow = await t.prisma.payout.findFirstOrThrow({
      where: { lenderPaymentId: lp.id },
    });
    expect(payoutRow.phone).toBeNull();
    expect(payoutRow.paybill).toBe('522522');
    expect(payoutRow.amount).toBe(BigInt(KES(100_000)));

    // Plan review change 2: no upfront due/by-hand notification while sending
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(notices).toHaveLength(0);

    // Simulate B2B success callback with Amount + TransactionID
    await postB2bCallback(account.callbackToken, b2bCall.ids, {
      resultCode: 0,
      amountKes: 100_000,
      txId: 'B2BREC9001',
    });

    const lpAfter = await t.prisma.lenderPayment.findUniqueOrThrow({ where: { id: lp.id } });
    expect(lpAfter.status).toBe('PAID');
    expect(lpAfter.method).toBe('MPESA');
    expect(lpAfter.reference).toBe('B2BREC9001');
    expect(lpAfter.paidById).toBe(agencyOwner.body.user.id);

    // Webhook queued & delivered
    transport.reset();
    await jobService.runDue();
    const paidWebhook = transport.calls.find((c) => c.event === 'referral.repayment_paid');
    expect(paidWebhook).toBeDefined();
    expect(JSON.parse(paidWebhook!.body.toString('utf8'))).toMatchObject({
      type: 'referral.repayment_paid',
      amountMinor: KES(100_000),
      reference: 'B2BREC9001',
    });

    // Accounting journal books the lender payment to M-Pesa (1010)
    const journal = await get(agencyOwner, `/accounting/journal?period=${THIS_MONTH}`);
    const entries = journal.data.entries as Array<{
      memo: string;
      lines: Array<{ code: string; debit: string; credit: string }>;
    }>;
    const lpEntry = entries.find((e) => e.memo.includes('B2BREC9001'));
    expect(lpEntry).toBeDefined();
    expect(
      lpEntry!.lines.some((l) => l.code === '1015' && String(l.credit) === String(KES(100_000))),
    ).toBe(true);

    // Remittance itself stayed PAID unaffected
    const remAfter = await t.prisma.remittance.findUniqueOrThrow({ where: { id: rem.id } });
    expect(remAfter.status).toBe('PAID');
    expect(remAfter.reference).toBe('EFT-REM-001');
  });

  // ── 5. Automatic send after M-Pesa remittance payout succeeds (callback + manual resolve) ──
  it('5. automatic send after M-Pesa remittance payout succeeds (callback and manual confirm of UNCERTAIN)', async () => {
    const account = await setupB2cAccount();
    const { apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'MPESA' });
    const approver = await addAgencyApprover();
    const { landlordId, ownerSession } = await seedLandlord({ mpesaPayout: true });

    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(80_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });

    // Case A: B2C callback confirms remittance payout → triggers B2B lender send
    await seedPayableBalance(landlordId, KES(200_000));
    const remA = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    const su = await agencyStepUp();
    await post(agencyOwner, `/remittances/${remA.id}/send`, {}, 200, su);
    expect(fakeDaraja.b2cCalls).toHaveLength(1);
    expect(fakeDaraja.b2bCalls).toHaveLength(0);

    await postB2cCallback(account.callbackToken, fakeDaraja.b2cCalls[0]!.ids, {
      resultCode: 0,
      amountKes: Number(remA.net) / 100,
      receipt: 'B2C_REM_A',
    });

    expect(fakeDaraja.b2bCalls).toHaveLength(1);
    expect(fakeDaraja.b2bCalls[0]!.req.amountKes).toBe(80_000);

    // Complete B2B A
    await postB2bCallback(account.callbackToken, fakeDaraja.b2bCalls[0]!.ids, {
      resultCode: 0,
      amountKes: 80_000,
      txId: 'B2B_A_REC',
    });
    const lpA = await t.prisma.lenderPayment.findFirstOrThrow({ where: { remittanceId: remA.id } });
    expect(lpA.status).toBe('PAID');
    expect(lpA.paidById).toBe(agencyOwner.body.user.id);

    // Case B (Plan review change 5): person confirms an UNCERTAIN remittance payout as PAID → starts B2B lender send
    const periodB = addMonthsPeriod(NEXT_MONTH, 1);
    await seedPayableBalance(landlordId, KES(200_000));
    const remB = await draftAndApproveRemittance(landlordId, periodB, approver);
    await post(agencyOwner, `/remittances/${remB.id}/send`, {}, 200, su);
    expect(fakeDaraja.b2cCalls).toHaveLength(2);

    // Timeout the B2C remittance payout so it becomes UNCERTAIN
    await postB2cCallback(account.callbackToken, fakeDaraja.b2cCalls[1]!.ids, { timeout: true });
    expect(fakeDaraja.b2bCalls).toHaveLength(1); // not yet sent

    // Owner confirms the remittance payout as PAID
    await post(
      agencyOwner,
      `/remittances/${remB.id}/payout/resolve`,
      { outcome: 'PAID', receipt: 'B2CREMB001', note: 'Confirmed on B2C portal' },
      200,
      su,
    );

    expect(fakeDaraja.b2bCalls).toHaveLength(2);
    expect(fakeDaraja.b2bCalls[1]!.req.amountKes).toBe(80_000);
    const lpB = await t.prisma.lenderPayment.findFirstOrThrow({ where: { remittanceId: remB.id } });
    expect(lpB.status).toBe('SENDING');
  });

  // ── 6. Not sent, and the reason given in the notice ──
  it('6. not sent: setting off (no by-hand notice), bank-only lender, cents, no payout account, unexpected error', async () => {
    const account = await setupB2cAccount();
    const approver = await addAgencyApprover();
    const su = await agencyStepUp();

    // 6a. Setting off (RECORDED): nothing sent, slice 7 due notice only, NO "by hand" notice
    const { partnerId, apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'RECORDED' });
    const { landlordId, ownerSession } = await seedLandlord();
    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(50_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });
    await seedPayableBalance(landlordId, KES(200_000));
    const remOff = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    await post(
      agencyOwner,
      `/remittances/${remOff.id}/pay`,
      { method: 'BANK', reference: 'EFT-OFF', paidAt: TODAY },
      200,
      su,
    );
    expect(fakeDaraja.b2bCalls).toHaveLength(0);
    const noticesOff = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(noticesOff.length).toBeGreaterThan(0);
    expect(noticesOff.every((n) => !n.body.includes('by hand'))).toBe(true);

    // Turn MPESA on for the remaining sub-cases
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'MPESA' });

    // 6b. Bank-only lender (remove paybill, set bank only)
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    await t.prisma.financialPartner.update({
      where: { id: partnerId },
      data: {
        paybillShortcode: null,
        paybillAccount: null,
        bankName: 'Equity Bank',
        bankAccountNumber: '0999888777',
      },
    });
    const periodBank = addMonthsPeriod(NEXT_MONTH, 1);
    await seedPayableBalance(landlordId, KES(200_000));
    const remBank = await draftAndApproveRemittance(landlordId, periodBank, approver);
    await post(
      agencyOwner,
      `/remittances/${remBank.id}/pay`,
      { method: 'BANK', reference: 'EFT-BANK', paidAt: TODAY },
      200,
      su,
    );
    expect(fakeDaraja.b2bCalls).toHaveLength(0);
    const lpBank = await t.prisma.lenderPayment.findFirstOrThrow({
      where: { remittanceId: remBank.id },
    });
    expect(lpBank.status).toBe('DUE');
    const noticesBank = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(noticesBank.some((n) => n.body.includes('by hand') && n.body.includes('paybill'))).toBe(
      true,
    );

    // Restore paybill for 6c (cents)
    await t.prisma.financialPartner.update({
      where: { id: partnerId },
      data: { paybillShortcode: '522522', paybillAccount: 'KODIADV-8' },
    });
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    const periodCents = addMonthsPeriod(NEXT_MONTH, 2);
    // Payable balance has 50 cents, smaller than installment so deduction has 50 cents
    await seedPayableBalance(landlordId, 20_000_50);
    const remCents = await draftAndApproveRemittance(landlordId, periodCents, approver);
    expect(Number(remCents.loanRepayment)).toBe(20_000_50);
    await post(
      agencyOwner,
      `/remittances/${remCents.id}/pay`,
      { method: 'BANK', reference: 'EFT-CENTS', paidAt: TODAY },
      200,
      su,
    );
    expect(fakeDaraja.b2bCalls).toHaveLength(0);
    const noticesCents = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(
      noticesCents.some((n) => n.body.includes('by hand') && n.body.includes('whole shillings')),
    ).toBe(true);

    // 6d. No payout account (remove it after turning setting on)
    await del(agencyOwner, '/payout-accounts/b2c', {}, 204, su);
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    const periodNoAcc = addMonthsPeriod(NEXT_MONTH, 3);
    await seedPayableBalance(landlordId, KES(200_000));
    const remNoAcc = await draftAndApproveRemittance(landlordId, periodNoAcc, approver);
    await post(
      agencyOwner,
      `/remittances/${remNoAcc.id}/pay`,
      { method: 'BANK', reference: 'EFT-NOACC', paidAt: TODAY },
      200,
      su,
    );
    expect(fakeDaraja.b2bCalls).toHaveLength(0);
    const noticesNoAcc = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(
      noticesNoAcc.some((n) => n.body.includes('by hand') && n.body.includes('payout account')),
    ).toBe(true);
    expect(account.id).toBeTruthy();
  });

  // ── 7. Failures: refusal, lost connection, 30-min sweep, different amount ──
  it('7. failures: Daraja refusal → FAILED + DUE, lost connection / sweep / different amount → UNCERTAIN', async () => {
    const account = await setupB2cAccount();
    const { apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'MPESA' });
    const approver = await addAgencyApprover();
    const { landlordId, ownerSession } = await seedLandlord();
    const su = await agencyStepUp();

    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(50_000),
      totalMinor: KES(400_000),
      startPeriod: NEXT_MONTH,
    });

    // 7a. Safaricom refuses immediately (AppError): Payout FAILED, LenderPayment back to DUE, staff notified, remittance still PAID
    await seedPayableBalance(landlordId, KES(200_000));
    const rem1 = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    fakeDaraja.nextB2bError = new AppError(502, 'DARAJA_ERROR', 'M-Pesa said: Insufficient funds');
    await post(
      agencyOwner,
      `/remittances/${rem1.id}/pay`,
      { method: 'BANK', reference: 'EFT-FAIL-1', paidAt: TODAY },
      200,
      su,
    );
    const lp1 = await t.prisma.lenderPayment.findFirstOrThrow({
      where: { remittanceId: rem1.id },
      include: { payouts: true },
    });
    expect(lp1.status).toBe('DUE');
    expect(lp1.payouts[0]?.state).toBe('FAILED');
    const failNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, title: { contains: 'failed' } },
    });
    expect(failNotices.length).toBeGreaterThan(0);
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'lender_payment.payout_failed', entityId: lp1.id },
      }),
    ).toBe(1);

    // Review: a refusal on a staff /send is returned to them, and the payment stays DUE.
    fakeDaraja.nextB2bError = new AppError(502, 'DARAJA_ERROR', 'M-Pesa said: Insufficient funds');
    const refused = await t
      .http()
      .post(`/api/v1/lender-payments/${lp1.id}/send`)
      .set(auth(agencyOwner))
      .set(su)
      .send({});
    expect(refused.status).toBe(502);
    expect((await t.prisma.lenderPayment.findUniqueOrThrow({ where: { id: lp1.id } })).status).toBe(
      'DUE',
    );

    // 7b. Lost connection (non-AppError): Payout UNCERTAIN, LenderPayment stays SENDING
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    fakeDaraja.nextB2bError = new Error('ECONNRESET');
    await post(agencyOwner, `/lender-payments/${lp1.id}/send`, {}, 200, su);
    const lp1AfterNet = await t.prisma.lenderPayment.findUniqueOrThrow({
      where: { id: lp1.id },
      include: { payouts: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    expect(lp1AfterNet.status).toBe('SENDING');
    expect(lp1AfterNet.payouts[0]?.state).toBe('UNCERTAIN');

    // 7c. No answer after 30 minutes: sweep marks UNCERTAIN and notifies staff
    const period2 = addMonthsPeriod(NEXT_MONTH, 1);
    await seedPayableBalance(landlordId, KES(200_000));
    const rem2 = await draftAndApproveRemittance(landlordId, period2, approver);
    await post(
      agencyOwner,
      `/remittances/${rem2.id}/pay`,
      { method: 'BANK', reference: 'EFT-SWEEP', paidAt: TODAY },
      200,
      su,
    );
    const lp2 = await t.prisma.lenderPayment.findFirstOrThrow({
      where: { remittanceId: rem2.id },
      include: { payouts: true },
    });
    expect(lp2.payouts[0]?.state).toBe('PENDING');
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    const sweepRes = await payoutsService.sweep(Date.now() + PAYOUT_ANSWER_MS + 60_000);
    expect(sweepRes.uncertain).toBeGreaterThanOrEqual(1);
    const p2After = await t.prisma.payout.findUniqueOrThrow({ where: { id: lp2.payouts[0]!.id } });
    expect(p2After.state).toBe('UNCERTAIN');
    const sweepNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, title: { contains: 'unconfirmed' } },
    });
    expect(sweepNotices.length).toBeGreaterThan(0);

    // 7d. Result with a different amount: UNCERTAIN
    const period3 = addMonthsPeriod(NEXT_MONTH, 2);
    await seedPayableBalance(landlordId, KES(200_000));
    const rem3 = await draftAndApproveRemittance(landlordId, period3, approver);
    await post(
      agencyOwner,
      `/remittances/${rem3.id}/pay`,
      { method: 'BANK', reference: 'EFT-MISMATCH', paidAt: TODAY },
      200,
      su,
    );
    const lastB2b = fakeDaraja.b2bCalls[fakeDaraja.b2bCalls.length - 1]!;
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    await postB2bCallback(account.callbackToken, lastB2b.ids, {
      resultCode: 0,
      amountKes: 49_999, // differs from 50_000
      txId: 'B2B_WRONG_AMT',
    });
    const lp3 = await t.prisma.lenderPayment.findFirstOrThrow({
      where: { remittanceId: rem3.id },
      include: { payouts: true },
    });
    expect(lp3.status).toBe('SENDING');
    expect(lp3.payouts[0]?.state).toBe('UNCERTAIN');
    const amountNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, title: { contains: 'unconfirmed' } },
    });
    expect(amountNotices.some((n) => n.body.includes('different amount'))).toBe(true);
  });

  // ── 8. Staff actions, permissions, scoping, concurrency ──
  it('8. staff actions: /send with Idempotency-Key & concurrency, /resolve PAID/FAILED, 409 while SENDING, 403 & 404 guards', async () => {
    const account = await setupB2cAccount();
    const { apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'RECORDED' });
    const approver = await addAgencyApprover();
    const { landlordId, ownerSession } = await seedLandlord();
    const su = await agencyStepUp();

    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(60_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });
    await seedPayableBalance(landlordId, KES(200_000));
    const rem = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    await post(
      agencyOwner,
      `/remittances/${rem.id}/pay`,
      { method: 'BANK', reference: 'EFT-STAFF', paidAt: TODAY },
      200,
      su,
    );
    const lp = await t.prisma.lenderPayment.findFirstOrThrow({ where: { remittanceId: rem.id } });
    expect(lp.status).toBe('DUE');

    // Without step-up: 403
    await post(agencyOwner, `/lender-payments/${lp.id}/send`, {}, 403);

    // Staff without remittances:pay (CARETAKER): 403 on /send and /payout/resolve
    const viewer = await addMember(t, agencyOwner, {
      email: 'viewer-p8@hodi.invalid',
      phone: '+254728800003',
      role: 'CARETAKER',
    });
    const viewerSu = { 'X-Step-Up': await stepUp(t, viewer, '+254728800003') };
    await post(viewer, `/lender-payments/${lp.id}/send`, {}, 403, viewerSu);
    await post(
      viewer,
      `/lender-payments/${lp.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'nope' },
      403,
      viewerSu,
    );

    // Another agency: 404
    const otherAgency = await onboardOrg(t, pa, {
      name: 'Other Agency Ltd',
      ownerEmail: 'other-agency-p8@hodi.invalid',
      ownerPhone: '+254728800099',
      kind: 'AGENCY',
    });
    const otherSu = { 'X-Step-Up': await stepUp(t, otherAgency.owner, '+254728800099') };
    await post(otherAgency.owner, `/lender-payments/${lp.id}/send`, {}, 404, otherSu);
    await post(
      otherAgency.owner,
      `/lender-payments/${lp.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'nope' },
      404,
      otherSu,
    );

    // Property-scoped staff out of scope: 404
    const otherLl = await post(
      agencyOwner,
      '/landlords',
      { name: 'Other Landlord', kind: 'INDIVIDUAL', phone: '+254728810099' },
      201,
    );
    const otherPropRes = await post(
      agencyOwner,
      '/properties',
      {
        name: 'Westlands Plaza',
        code: 'WP8',
        county: 'Nairobi',
        location: 'Westlands',
        landlordId: otherLl.data.id as string,
      },
      201,
    );
    const scoped = await addMember(t, agencyOwner, {
      email: 'scoped-p8@hodi.invalid',
      phone: '+254728800004',
      role: 'ACCOUNTANT',
    });
    await t.prisma.membership.updateMany({
      where: { orgId: agencyOrgId, userId: scoped.userId },
      data: { propertyIds: [otherPropRes.data.id as string] },
    });
    const scopedReLogin = await login(t, 'scoped-p8@hodi.invalid');
    const scopedSu = { 'X-Step-Up': await stepUp(t, scopedReLogin, '+254728800004') };
    await post(scopedReLogin, `/lender-payments/${lp.id}/send`, {}, 404, scopedSu);

    // Concurrent /send calls: only one payout created
    const [r1, r2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/lender-payments/${lp.id}/send`)
        .set(auth(agencyOwner))
        .set({ ...su, 'Idempotency-Key': 'lp-idem-1' })
        .send({}),
      t
        .http()
        .post(`/api/v1/lender-payments/${lp.id}/send`)
        .set(auth(agencyOwner))
        .set({ ...su, 'Idempotency-Key': 'lp-idem-2' })
        .send({}),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const payoutsAfterRace = await t.prisma.payout.findMany({
      where: { lenderPaymentId: lp.id },
    });
    expect(payoutsAfterRace).toHaveLength(1);

    // Replay same Idempotency-Key returns 200 without creating a second payout
    const winningKey = r1.status === 200 ? 'lp-idem-1' : 'lp-idem-2';
    await post(agencyOwner, `/lender-payments/${lp.id}/send`, {}, 200, {
      ...su,
      'Idempotency-Key': winningKey,
    });
    expect(await t.prisma.payout.count({ where: { lenderPaymentId: lp.id } })).toBe(1);
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'lender_payment.payout_send', entityId: lp.id },
      }),
    ).toBe(1);
    // Review: the same key for a different lender payment is refused.
    const mismatch = await post(agencyOwner, `/lender-payments/${rem.id}/send`, {}, 409, {
      ...su,
      'Idempotency-Key': winningKey,
    });
    expect(mismatch.error.code).toBe('IDEMPOTENCY_MISMATCH');

    // Recording by hand while SENDING returns 409 LENDER_PAYMENT_SENDING
    const payWhileSending = await post(
      agencyOwner,
      `/lender-payments/${lp.id}/pay`,
      { method: 'MPESA', reference: 'MANUAL1', paidAt: TODAY },
      409,
      su,
    );
    expect(payWhileSending.error.code).toBe('LENDER_PAYMENT_SENDING');

    // Timeout the payout so it becomes UNCERTAIN, then resolve as FAILED → back to DUE
    await t.prisma.userNotification.deleteMany({ where: { orgId: agencyOrgId } });
    await postB2bCallback(account.callbackToken, fakeDaraja.b2bCalls[0]!.ids, { timeout: true });
    const timeoutNotices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, title: { contains: 'unconfirmed' } },
    });
    expect(timeoutNotices.some((n) => n.body.includes('timed out'))).toBe(true);
    // Review: resolving needs step-up.
    await post(
      agencyOwner,
      `/lender-payments/${lp.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'Not on M-Pesa statement' },
      403,
    );
    const resolvedFail = await post(
      agencyOwner,
      `/lender-payments/${lp.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'Not on M-Pesa statement' },
      200,
      su,
    );
    expect(resolvedFail.data.status).toBe('DUE');
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'lender_payment.payout_resolve', entityId: lp.id },
      }),
    ).toMatchObject({ after: { outcome: 'NOT_PAID', paybill: '522522' } });
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'lender_payment.payout_failed', entityId: lp.id },
      }),
    ).toBe(1);

    // Retry /send, timeout again, resolve as PAID → PAID + webhook queued
    await post(agencyOwner, `/lender-payments/${lp.id}/send`, {}, 200, su);
    await postB2bCallback(account.callbackToken, fakeDaraja.b2bCalls[1]!.ids, { timeout: true });
    const resolvedPaid = await post(
      agencyOwner,
      `/lender-payments/${lp.id}/payout/resolve`,
      { outcome: 'PAID', receipt: 'b2bman0001', note: 'Confirmed on M-Pesa statement' },
      200,
      su,
    );
    expect(resolvedPaid.data.status).toBe('PAID');
    expect(resolvedPaid.data.reference).toBe('B2BMAN0001');
    expect(
      await t.prisma.auditLog.findFirst({
        where: { action: 'lender_payment.pay', entityId: lp.id },
      }),
    ).toMatchObject({ after: { method: 'MPESA', reference: 'B2BMAN0001' } });

    transport.reset();
    await jobService.runDue();
    expect(transport.calls.some((c) => c.event === 'referral.repayment_paid')).toBe(true);
  });

  // ── 9. Existing B2C payouts still work + DB check constraint ──
  it('9. existing B2C payouts (remittance + vendor bill) still work with phone set & paybill null; payouts_destination_chk enforced', async () => {
    const account = await setupB2cAccount();
    const approver = await addAgencyApprover();
    const { landlordId, propertyId } = await seedLandlord({ mpesaPayout: true });
    const su = await agencyStepUp();

    // 9a. Landlord remittance via B2C
    await seedPayableBalance(landlordId, KES(150_000));
    const rem = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);
    await post(agencyOwner, `/remittances/${rem.id}/send`, {}, 200, su);
    expect(fakeDaraja.b2cCalls).toHaveLength(1);
    const remPayout = await t.prisma.payout.findFirstOrThrow({
      where: { remittanceId: rem.id },
    });
    expect(remPayout.phone).toBe('+254728810001');
    expect(remPayout.paybill).toBeNull();
    await postB2cCallback(account.callbackToken, fakeDaraja.b2cCalls[0]!.ids, {
      resultCode: 0,
      amountKes: Number(rem.net) / 100,
      receipt: 'B2C_REM_9',
    });
    const remAfter = await t.prisma.remittance.findUniqueOrThrow({ where: { id: rem.id } });
    expect(remAfter.status).toBe('PAID');

    // 9b. Vendor bill via B2C
    const vendorRes = await post(
      agencyOwner,
      '/vendors',
      {
        name: 'PlumbPro Services',
        phone: '+254722111222',
        trades: ['PLUMBING'],
      },
      201,
    );
    const vendorId = vendorRes.data.id as string;
    await put(
      agencyOwner,
      `/vendors/${vendorId}/payout`,
      { method: 'MPESA', phone: '+254722111222' },
      200,
      su,
    );
    const mr = await t.prisma.maintenanceRequest.create({
      data: {
        orgId: agencyOrgId,
        propertyId,
        number: 'MR-2027-0001',
        title: 'Fix main pipe',
        description: 'Leaking pipe in block A',
        category: 'PLUMBING',
        priority: 'MEDIUM',
        status: 'IN_PROGRESS',
        createdById: agencyOwner.body.user.id,
      },
    });
    const wo = await t.prisma.workOrder.create({
      data: {
        orgId: agencyOrgId,
        maintenanceRequestId: mr.id,
        vendorId,
        number: 'WO-2027-0001',
        status: 'VERIFIED',
        createdById: agencyOwner.body.user.id,
        verifiedById: agencyOwner.body.user.id,
      },
    });
    const exp = await t.prisma.expense.create({
      data: {
        orgId: agencyOrgId,
        propertyId,
        category: 'REPAIRS',
        name: 'Pipe repair',
        amount: BigInt(KES(15_000)),
        incurredOn: new Date(`${TODAY}T00:00:00.000Z`),
        createdById: agencyOwner.body.user.id,
      },
    });
    const bill = await t.prisma.vendorBill.create({
      data: {
        orgId: agencyOrgId,
        workOrderId: wo.id,
        vendorId,
        propertyId,
        expenseId: exp.id,
        number: 'VB-2027-0001',
        amount: BigInt(KES(15_000)),
        withholdingAmount: 0n,
        withholdingExemptReason: 'Below threshold',
        payer: 'OWNER',
        status: 'UNPAID',
        createdById: agencyOwner.body.user.id,
      },
    });
    const billId = bill.id;

    const approverSu = { 'X-Step-Up': await stepUp(t, approver, '+254728800002') };
    await post(approver, `/vendor-bills/${billId}/payout`, {}, 200, approverSu);
    expect(fakeDaraja.b2cCalls).toHaveLength(2);
    const billPayout = await t.prisma.payout.findFirstOrThrow({
      where: { vendorBillId: billId },
    });
    expect(billPayout.phone).toBe('+254722111222');
    expect(billPayout.paybill).toBeNull();
    await postB2cCallback(account.callbackToken, fakeDaraja.b2cCalls[1]!.ids, {
      resultCode: 0,
      amountKes: 15_000,
      receipt: 'B2C_VB_9',
    });
    const billAfter = await t.prisma.vendorBill.findUniqueOrThrow({ where: { id: billId } });
    expect(billAfter.status).toBe('PAID');

    // 9c. DB check constraint payouts_destination_chk: neither phone nor paybill fails; both set fails
    await expect(
      t.prisma.payout.create({
        data: {
          orgId: agencyOrgId,
          remittanceId: rem.id,
          accountId: account.id,
          amount: 1000n,
          phone: null,
          paybill: null,
          accountReference: null,
          originatorConversationId: 'CHK-NONE-1',
          requestedById: agencyOwner.body.user.id,
        },
      }),
    ).rejects.toThrow();

    await expect(
      t.prisma.payout.create({
        data: {
          orgId: agencyOrgId,
          remittanceId: rem.id,
          accountId: account.id,
          amount: 1000n,
          phone: '+254722000000',
          paybill: '522522',
          accountReference: 'ACC1',
          originatorConversationId: 'CHK-BOTH-1',
          requestedById: agencyOwner.body.user.id,
        },
      }),
    ).rejects.toThrow();
  });

  it('10. review: an unexpected error starting the send leaves the remittance paid and tells staff to pay by hand', async () => {
    const account = await setupB2cAccount();
    const { apiKey } = await createAndEnableLender();
    await enableAgencyProduct({ remittanceDeductions: true, lenderPayments: 'MPESA' });
    const approver = await addAgencyApprover();
    const { landlordId, ownerSession } = await seedLandlord();
    await createPaidAdvanceWithPlan(landlordId, ownerSession, apiKey, {
      installmentMinor: KES(50_000),
      totalMinor: KES(300_000),
      startPeriod: NEXT_MONTH,
    });
    await seedPayableBalance(landlordId, KES(200_000));
    const rem = await draftAndApproveRemittance(landlordId, NEXT_MONTH, approver);

    // Secrets that can't be decrypted make the send fail unexpectedly.
    await t.prisma.payoutAccount.update({
      where: { id: account.id },
      data: { secretsEnc: Buffer.from('not-encrypted') },
    });
    const su = await agencyStepUp();
    await post(
      agencyOwner,
      `/remittances/${rem.id}/pay`,
      { method: 'BANK', reference: 'EFT-ERR', paidAt: TODAY },
      200,
      su,
    );

    expect(fakeDaraja.b2bCalls).toHaveLength(0);
    expect((await t.prisma.remittance.findUniqueOrThrow({ where: { id: rem.id } })).status).toBe(
      'PAID',
    );
    const lp = await t.prisma.lenderPayment.findFirstOrThrow({ where: { remittanceId: rem.id } });
    expect(lp.status).toBe('DUE');
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId: agencyOrgId, actionUrl: '/app/remittances?tab=lender-payments' },
    });
    expect(notices.map((n) => n.body)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('by hand: Couldn’t start the M-Pesa payment'),
      ]),
    );
  });
});

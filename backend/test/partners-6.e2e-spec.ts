import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { DarajaClient, type StkQueryResult } from '../src/modules/mpesa/daraja.client.js';
import { PartnerReferralsJobService } from '../src/modules/partners/partner-referrals-job.service.js';
import {
  LANDLORD_FINANCING_CONSENT_VERSION,
  simulatedPaymentReference,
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
  raceAgainstRowLock,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (n: number) => n * 100;
const PA_EMAIL = 'partners6-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const AGENCY_OWNER_EMAIL = 'agency-p6@hodi.invalid';
const AGENCY_OWNER_PHONE = '+254728600001';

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
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P6' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'Pending' });
  }
  registerC2b() {
    return Promise.resolve();
  }
}

describe('Phase 23, slice 6 — Landlord financing for agencies (e2e)', () => {
  const transport = new FakeWebhookTransport();
  const fakeDaraja = new FakeDaraja();
  let t: TestApp;
  let pa: Session;
  let agencyOwner: Session;
  let agencyOrgId: string;
  let jobService: PartnerReferralsJobService;
  const TODAY = todayInNairobi();
  const RECENT_PERIODS = lastMonths(TODAY, 12);
  const LAST_MONTH = RECENT_PERIODS[RECENT_PERIODS.length - 1]!;
  const PREV_MONTH = RECENT_PERIODS[RECENT_PERIODS.length - 2]!;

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
  const del = req('delete');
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
        data: {
          phone: e164,
          firstName: 'Landlord',
          lastName: 'User',
        },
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

  async function createAndEnableLandlordPartner(opts?: {
    connection?: 'API' | 'SIMULATED' | 'MANUAL';
    name?: string;
    minAmount?: number;
    maxAmount?: number;
    revenueShareBps?: number;
  }) {
    const connection = opts?.connection ?? 'API';
    const su = await paStepUp();
    const created = await post(
      pa,
      '/platform/partners',
      {
        name: opts?.name ?? 'KodiAdvance Ltd',
        lenderName: opts?.name ?? 'KodiAdvance Kenya',
        product: 'LANDLORD_FINANCING',
        connection,
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/LF-001',
        privacyPolicyUrl: 'https://kodiadvance.example/privacy',
        costSummary: '3% per month on the advance',
        repaymentTerms: 'Repay directly to KodiAdvance over 3 to 6 months',
        minAmount: String(opts?.minAmount ?? KES(100_000)),
        maxAmount: String(opts?.maxAmount ?? KES(2_000_000)),
        revenueShareBps: opts?.revenueShareBps ?? 150,
        ...(connection === 'API' ? { endpointUrl: 'https://kodiadvance.example/referrals' } : {}),
      },
      201,
      su,
    );
    const partnerId = created.data.id as string;
    let apiKey: string | null = null;
    if (connection === 'API') {
      await post(pa, `/platform/partners/${partnerId}/signing-secret`, {}, 200, su);
      const keyRes = await post(pa, `/platform/partners/${partnerId}/inbound-key`, {}, 200, su);
      apiKey = keyRes.data.apiKey as string;
    }
    await post(pa, `/platform/partners/${partnerId}/enable`, {}, 200, su);
    return { partnerId, apiKey };
  }

  async function enableLandlordFinancingForAgency(
    s: Session = agencyOwner,
    headers?: Record<string, string>,
  ) {
    const h = headers ?? (await agencyStepUp());
    await put(
      s,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: true,
      },
      200,
      h,
    );
  }

  async function seedLandlordWithRemittances(opts?: {
    phone?: string;
    name?: string;
    kind?: 'INDIVIDUAL' | 'COMPANY';
    withPortalUser?: boolean;
    withPaidRemittance?: boolean;
    orgId?: string;
    staffSession?: Session;
  }) {
    const phone = opts?.phone ?? '+254728610001';
    const name = opts?.name ?? 'Wanjiru Holdings Ltd';
    const orgId = opts?.orgId ?? agencyOrgId;
    const staff = opts?.staffSession ?? agencyOwner;

    const llRes = await post(
      staff,
      '/landlords',
      {
        name,
        kind: opts?.kind ?? 'COMPANY',
        phone,
        email: `${phone.replace(/\+/g, '')}@landlord.example`,
        kraPin: 'P051234567X',
        idNumber: `CPR/2020/${phone.slice(-6)}`,
      },
      201,
    );
    const landlordId = llRes.data.id as string;

    // Create a property, 2 units (1 occupied), and an agreement
    const propRes = await post(
      staff,
      '/properties',
      {
        name: `Kilimani Towers ${phone.slice(-4)}`,
        code: `LF${phone.slice(-4)}`,
        county: 'Nairobi',
        location: 'Kilimani',
        landlordId,
      },
      201,
    );
    const propertyId = propRes.data.id as string;

    const u1 = await post(
      staff,
      '/units',
      { propertyId, number: 'A1', rentAmount: KES(50_000) },
      201,
    );
    await post(staff, '/units', { propertyId, number: 'A2', rentAmount: KES(50_000) }, 201);

    // Move a tenant into A1 so occupiedUnits = 1, units = 2
    await post(
      staff,
      '/tenancies',
      {
        unitId: u1.data.id,
        startDate: '2026-01-01',
        tenant: {
          firstName: 'Secret',
          lastName: 'Tenant',
          phone: `+254729${phone.slice(-6)}`,
          idNumber: `88${phone.slice(-6)}`,
        },
        issueMoveInInvoice: false,
      },
      201,
    );

    // Management agreement starting 2025-03-01
    await t.prisma.managementAgreement.create({
      data: {
        orgId,
        landlordId,
        startDate: new Date('2025-03-01T00:00:00.000Z'),
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
      },
    });

    if (opts?.withPaidRemittance !== false) {
      await t.prisma.remittance.createMany({
        data: [
          {
            orgId,
            number: `REM-${phone.slice(-4)}-1`,
            landlordId,
            period: PREV_MONTH,
            direction: 'TO_LANDLORD',
            collections: BigInt(KES(450_000)),
            commission: BigInt(KES(45_000)),
            expenses: 0n,
            adjustments: 0n,
            net: BigInt(KES(395_000)),
            cutoff: new Date(),
            status: 'PAID',
            paidAt: new Date(),
          },
          {
            orgId,
            number: `REM-${phone.slice(-4)}-2`,
            landlordId,
            period: LAST_MONTH,
            direction: 'TO_LANDLORD',
            collections: BigInt(KES(460_000)),
            commission: BigInt(KES(46_000)),
            expenses: BigInt(KES(4_000)),
            adjustments: 0n,
            net: BigInt(KES(410_000)),
            cutoff: new Date(),
            status: 'PAID',
            paidAt: new Date(),
          },
          // Draft remittance — must not be included
          {
            orgId,
            number: `REM-${phone.slice(-4)}-3`,
            landlordId,
            period: '2023-01',
            direction: 'TO_LANDLORD',
            collections: BigInt(KES(300_000)),
            commission: BigInt(KES(30_000)),
            expenses: 0n,
            adjustments: 0n,
            net: BigInt(KES(270_000)),
            cutoff: new Date(),
            status: 'PAID',
            paidAt: new Date(),
          },
        ],
      });
    }

    let landlordSession: (Session & { userId: string }) | null = null;
    if (opts?.withPortalUser !== false) {
      landlordSession = await signInByPhone(phone);
      await t.prisma.landlord.update({
        where: { id: landlordId },
        data: { userId: landlordSession.userId },
      });
    }

    return { landlordId, propertyId, landlordSession };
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
  // 5. Landlord starts
  // -------------------------------------------------------------------------
  it('5. landlord starts: offer shows, preview has §5 data, bad amount 422, Agree stores consent & referral, webhook has §5 keys, agency sees nothing', async () => {
    await createAndEnableLandlordPartner({ connection: 'API' });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;

    // Owner-portal offer shows
    const offersRes = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersRes.data.offers).toHaveLength(1);
    expect(offersRes.data.offers[0]).toMatchObject({
      product: 'LANDLORD_FINANCING',
      lenderName: 'KodiAdvance Kenya',
      licenceAuthority: 'CBK',
      licenceNumber: 'CBK/DCP/LF-001',
      minAmount: KES(100_000),
      maxAmount: KES(2_000_000),
    });
    expect(offersRes.data.requests).toHaveLength(0);
    expect(offersRes.data.referrals).toHaveLength(0);

    // Amount outside range or not whole shillings → 422 on preview and Agree (Plan review change 3)
    await get(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${KES(50_000)}`,
      422,
    );
    await get(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${KES(3_000_000)}`,
      422,
    );
    await get(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=50000050`,
      422,
    );
    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(50_000)) },
      422,
    );
    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: '50000050' },
      422,
    );

    // Valid preview shows exact §5 data
    const amountMinor = KES(500_000);
    const previewRes = await get(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${amountMinor}`,
    );
    expect(previewRes.data.consent.version).toBe(LANDLORD_FINANCING_CONSENT_VERSION);
    expect(previewRes.data.showAgencySeesAnswer).toBe(false);
    expect(Object.keys(previewRes.data.data).sort()).toEqual([
      'agencyEmail',
      'agencyName',
      'agencyPhone',
      'email',
      'fullName',
      'landlordKind',
      'managedSince',
      'occupiedUnits',
      'phone',
      'properties',
      'remittances12m',
      'repayment',
      'requestedAmountMinor',
      'units',
    ]);
    expect(previewRes.data.data).toMatchObject({
      fullName: 'Wanjiru Holdings Ltd',
      landlordKind: 'COMPANY',
      agencyName: 'Kilimani Estates',
      agencyPhone: '+254700000000',
      agencyEmail: 'office@kilimani.example',
      requestedAmountMinor: amountMinor,
      managedSince: '2025-03-01',
      properties: 1,
      units: 2,
      occupiedUnits: 1,
      remittances12m: [
        { period: LAST_MONTH, netMinor: KES(410_000) },
        { period: PREV_MONTH, netMinor: KES(395_000) },
      ],
    });
    const previewStr = JSON.stringify(previewRes.data);
    expect(previewStr).not.toContain('P051234567X');
    expect(previewStr).not.toContain('CPR/2020/610001');
    expect(previewStr).not.toContain('Secret');
    expect(previewStr).not.toContain('payTo');

    // Agree stores consent + referral (landlordId set, tenantId/invoiceId/tenancyId null)
    const agreeRes = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(amountMinor) },
      201,
    );
    const referralId = agreeRes.data.id as string;
    const dbRef = await t.prisma.referral.findUniqueOrThrow({
      where: { id: referralId },
      include: { consent: true },
    });
    expect(dbRef.landlordId).toBe(landlordId);
    expect(dbRef.tenantId).toBeNull();
    expect(dbRef.invoiceId).toBeNull();
    expect(dbRef.tenancyId).toBeNull();
    expect(dbRef.product).toBe('LANDLORD_FINANCING');
    expect(dbRef.consent.landlordId).toBe(landlordId);
    expect(dbRef.consent.tenantId).toBeNull();
    expect(dbRef.consent.textVersion).toBe(LANDLORD_FINANCING_CONSENT_VERSION);

    // Webhook delivers exact §5 keys
    await jobService.runDue();
    expect(transport.calls).toHaveLength(1);
    const webhookBody = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(webhookBody.type).toBe('referral.created');
    expect(webhookBody.product).toBe('LANDLORD_FINANCING');
    expect(Object.keys(webhookBody.data).sort()).toEqual([
      'agencyEmail',
      'agencyName',
      'agencyPhone',
      'email',
      'fullName',
      'landlordKind',
      'managedSince',
      'occupiedUnits',
      'phone',
      'properties',
      'remittances12m',
      'repayment',
      'requestedAmountMinor',
      'units',
    ]);
    expect(JSON.stringify(webhookBody)).not.toContain('P051234567X');
    expect(JSON.stringify(webhookBody)).not.toContain('payTo');

    // Agency's landlord page shows nothing about a landlord-started referral
    const agencyView = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyView.data.request).toBeNull();
    expect(agencyView.data.available).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 6. Agency request
  // -------------------------------------------------------------------------
  it('6. agency request: step-up + audit, landlord notified & agrees, agency sees only agreed, guards & non-agency 422', async () => {
    await createAndEnableLandlordPartner({ connection: 'API' });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;

    // Non-agency org cannot turn LANDLORD_FINANCING on (422)
    const landlordOrg = await onboardOrg(t, pa, {
      name: 'Direct Landlord Org',
      ownerEmail: 'direct-landlord@hodi.invalid',
      ownerPhone: '+254728620001',
      kind: 'LANDLORD',
    });
    const landlordOrgSu = { 'X-Step-Up': await stepUp(t, landlordOrg.owner, '+254728620001') };
    await put(
      landlordOrg.owner,
      '/organization/financial-products',
      { product: 'LANDLORD_FINANCING', enabled: true },
      422,
      landlordOrgSu,
    );

    // Staff without landlords:update → 403
    const caretaker = await addMember(t, agencyOwner, {
      email: 'caretaker-p6@hodi.invalid',
      phone: '+254728620002',
      role: 'CARETAKER',
    });
    const caretakerSu = { 'X-Step-Up': await stepUp(t, caretaker, '+254728620002') };
    await post(caretaker, `/landlords/${landlordId}/financing-requests`, {}, 403, caretakerSu);

    // Without step-up → refused (403)
    await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 403);

    // Landlord without portal access → 409
    const noPortal = await seedLandlordWithRemittances({
      phone: '+254728610002',
      name: 'No Portal Landlord',
      withPortalUser: false,
    });
    const su = await agencyStepUp();
    await post(agencyOwner, `/landlords/${noPortal.landlordId}/financing-requests`, {}, 409, su);

    // Landlord without paid remittance → 409
    const noRemit = await seedLandlordWithRemittances({
      phone: '+254728610003',
      name: 'No Remittance Landlord',
      withPaidRemittance: false,
    });
    await post(agencyOwner, `/landlords/${noRemit.landlordId}/financing-requests`, {}, 409, su);

    // Staff sends request with step-up (audited)
    const reqRes = await post(
      agencyOwner,
      `/landlords/${landlordId}/financing-requests`,
      {},
      201,
      su,
    );
    const requestId = reqRes.data.id as string;
    expect(reqRes.data.status).toBe('REQUESTED');

    const auditRow = await t.prisma.auditLog.findFirst({
      where: { orgId: agencyOrgId, action: 'landlord.financing.request', entityId: landlordId },
    });
    expect(auditRow).toBeTruthy();

    // Second open request → 409
    await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 409, su);

    // Landlord is notified (in-app, /owner) and sees the request
    const llNotifs = await t.prisma.userNotification.findMany({
      where: { userId: ll.userId, kind: 'PARTNER_CONSENT_REQUEST' },
    });
    expect(llNotifs).toHaveLength(1);
    expect(llNotifs[0]!.title).toContain('Kilimani Estates suggests an advance against your rent');
    expect(llNotifs[0]!.actionUrl).toBe('/owner');

    const offersRes = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersRes.data.requests).toHaveLength(1);
    expect(offersRes.data.requests[0].id).toBe(requestId);

    // Preview with requestId sets agencySeesAnswer: true
    const previewRes = await get(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/preview?product=LANDLORD_FINANCING&amount=${KES(300_000)}&requestId=${requestId}`,
    );
    expect(previewRes.data.showAgencySeesAnswer).toBe(true);

    // Landlord agrees → request moves to AGREED
    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(300_000)), requestId },
      201,
    );

    const agencyView = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyView.data.request.status).toBe('AGREED');
    expect(agencyView.data.request.answeredAt).toBeTruthy();
    // Agency sees nothing more: no decision, amount, payment, referral
    expect(Object.keys(agencyView.data).sort()).toEqual(['available', 'request']);
    expect(Object.keys(agencyView.data.request).sort()).toEqual([
      'answeredAt',
      'expiresAt',
      'id',
      'lenderName',
      'requestedAt',
      'status',
    ]);
  });

  // -------------------------------------------------------------------------
  // 7. Declining, expiring, cancelling, and Agree vs Cancel race
  // -------------------------------------------------------------------------
  it('7. declining, expiring, cancelling, closed/disabled errors, and Agree racing Cancel', async () => {
    const { partnerId } = await createAndEnableLandlordPartner({ connection: 'API' });
    await enableLandlordFinancingForAgency();
    const su = await agencyStepUp();

    // (a) Decline
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;
    const r1 = await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 201, su);
    await post(ll, `/owner/landlords/${landlordId}/partner-offers/requests/${r1.data.id}/decline`);
    let agencyView = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyView.data.request.status).toBe('DECLINED');

    // Answering a closed request → 409 REQUEST_NOT_OPEN
    const closedDecline = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/requests/${r1.data.id}/decline`,
      {},
      409,
    );
    expect(closedDecline.error.code).toBe('REQUEST_NOT_OPEN');
    const closedAgree = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)), requestId: r1.data.id },
      409,
    );
    expect(closedAgree.error.code).toBe('REQUEST_NOT_OPEN');

    // (b) Expiry by the job
    const r2 = await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 201, su);
    await t.prisma.partnerConsentRequest.update({
      where: { id: r2.data.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await jobService.runDue();
    agencyView = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyView.data.request.status).toBe('EXPIRED');

    // (c) Staff cancel (audited)
    const r3 = await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 201, su);
    await post(agencyOwner, `/landlords/${landlordId}/financing-requests/${r3.data.id}/cancel`);
    agencyView = await get(agencyOwner, `/landlords/${landlordId}/financing`);
    expect(agencyView.data.request.status).toBe('CANCELLED');
    const cancelAudit = await t.prisma.auditLog.findFirst({
      where: { orgId: agencyOrgId, action: 'landlord.financing.cancel', entityId: landlordId },
    });
    expect(cancelAudit).toBeTruthy();

    // (d) Product turned off after request → 409 OFFER_NO_LONGER_AVAILABLE
    const r4 = await post(agencyOwner, `/landlords/${landlordId}/financing-requests`, {}, 201, su);
    await put(
      agencyOwner,
      '/organization/financial-products',
      {
        product: 'LANDLORD_FINANCING',
        enabled: false,
      },
      200,
      su,
    );
    const prodOffRes = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)), requestId: r4.data.id },
      409,
    );
    expect(prodOffRes.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
    await enableLandlordFinancingForAgency();

    // (e) Partner disabled after request → 409 OFFER_NO_LONGER_AVAILABLE
    const paSu = await paStepUp();
    await post(pa, `/platform/partners/${partnerId}/disable`, {}, 200, paSu);
    const partnerOffRes = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)), requestId: r4.data.id },
      409,
    );
    expect(partnerOffRes.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
    await post(pa, `/platform/partners/${partnerId}/enable`, {}, 200, paSu);

    // (f) Plan review change 2: Agree racing Cancel on partner_consent_requests leaves one outcome only
    const raceRes = await raceAgainstRowLock(
      t,
      r4.data.id,
      () =>
        t
          .http()
          .post(`/api/v1/owner/landlords/${landlordId}/partner-offers/referrals`)
          .set(auth(ll))
          .send({
            product: 'LANDLORD_FINANCING',
            amount: String(KES(250_000)),
            requestId: r4.data.id,
          }),
      `UPDATE "partner_consent_requests" SET status = 'CANCELLED', "answeredAt" = NOW() WHERE id = $1::uuid`,
      'partner_consent_requests',
    );
    expect(raceRes.status).toBe(409);
    expect(raceRes.body.error.code).toBe('REQUEST_NOT_OPEN');
    const finalReq = await t.prisma.partnerConsentRequest.findUniqueOrThrow({
      where: { id: r4.data.id },
    });
    expect(finalReq.status).toBe('CANCELLED');
    const refCount = await t.prisma.referral.count({
      where: { landlordId, product: 'LANDLORD_FINANCING' },
    });
    expect(refCount).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 8. The lender's answer and payment (+ Plan review change 1: offer shows again after PAID)
  // -------------------------------------------------------------------------
  it('8. lender answer & payment: approved link, /policy 409, over-cap 422, PAID + commission + offer returns, payment linking skips, no staff notified', async () => {
    const { apiKey } = await createAndEnableLandlordPartner({
      connection: 'API',
      revenueShareBps: 200, // 2%
    });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;

    const requested = KES(400_000);
    const agreeRes = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(requested) },
      201,
    );
    const referralId = agreeRes.data.id as string;
    await jobService.runDue();

    // Offer is hidden while SENT
    let offersRes = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersRes.data.offers).toHaveLength(0);

    // Lender approves with link
    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        status: 'APPROVED',
        link: 'https://kodiadvance.example/sign/abc',
        message: 'Approved for KES 400,000',
      })
      .expect(200);

    offersRes = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersRes.data.referrals[0]).toMatchObject({
      id: referralId,
      status: 'APPROVED',
      partnerLink: 'https://kodiadvance.example/sign/abc',
    });

    // /policy returns 409 POLICY_NOT_APPLICABLE
    const policyRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/policy`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        policyNumber: 'POL-1',
        coverStart: TODAY,
        coverEnd: '2027-12-10',
        premium: '100000',
      })
      .expect(409);
    expect(policyRes.body.error.code).toBe('POLICY_NOT_APPLICABLE');

    // Payment above requested amount → 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        amount: String(requested + KES(1)),
        reference: 'LF-OVER-001',
        paidAt: TODAY,
      })
      .expect(422);

    // Valid payment report → PAID
    await t
      .http()
      .post(`/api/partners/v1/referrals/${referralId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        amount: String(requested),
        reference: 'LF-PAY-001',
        paidAt: TODAY,
      })
      .expect(200);

    // Payment linking job skips landlord referrals
    await jobService.runDue();
    const paidRef = await t.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    expect(paidRef.status).toBe('PAID');
    expect(paidRef.paymentId).toBeNull();
    // 2% of 400,000 = 8,000
    expect(paidRef.commissionAmount).toBe(BigInt(KES(8_000)));

    // Plan review change 1: once PAID, the offer shows again
    offersRes = await get(ll, `/owner/landlords/${landlordId}/partner-offers`);
    expect(offersRes.data.offers).toHaveLength(1);
    expect(offersRes.data.offers[0].product).toBe('LANDLORD_FINANCING');

    // Commission shows in superadmin commission report
    const month = TODAY.slice(0, 7);
    const commRes = await get(pa, `/platform/partners/commission?from=${month}&to=${month}`);
    expect(commRes.data.totals.commissionTotal).toBe(KES(8_000));

    // Landlord received both decision and payment notifications (/owner); no staff notified
    const llNotifs = await t.prisma.userNotification.findMany({
      where: { userId: ll.userId },
      orderBy: { createdAt: 'asc' },
    });
    expect(llNotifs.map((n) => n.title)).toEqual([
      'KodiAdvance Kenya answered your advance request',
      'KodiAdvance Kenya paid your advance',
    ]);
    expect(llNotifs.every((n) => n.actionUrl === '/owner')).toBe(true);

    const agencyOwnerUserId = (agencyOwner.body as { user: { id: string } }).user.id;
    const staffNotifs = await t.prisma.userNotification.findMany({
      where: {
        userId: agencyOwnerUserId,
        kind: { in: ['PARTNER_REFERRAL_STATUS', 'PARTNER_CONSENT_REQUEST'] },
      },
    });
    expect(staffNotifs).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // 9. Withdrawal
  // -------------------------------------------------------------------------
  it('9. withdrawal: landlord withdraws consent in owner portal and lender is told', async () => {
    await createAndEnableLandlordPartner({ connection: 'API' });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;

    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)) },
      201,
    );
    await jobService.runDue();
    expect(transport.calls).toHaveLength(1);

    const consentsRes = await get(ll, `/owner/landlords/${landlordId}/partner-consents`);
    expect(consentsRes.data).toHaveLength(1);
    const consentId = consentsRes.data[0].id as string;

    await post(ll, `/owner/landlords/${landlordId}/partner-consents/${consentId}/withdraw`);
    await jobService.runDue();

    expect(transport.calls).toHaveLength(2);
    const withdrawPayload = JSON.parse(transport.calls[1]!.body.toString('utf8'));
    expect(withdrawPayload.type).toBe('referral.consent_withdrawn');

    const afterConsents = await get(ll, `/owner/landlords/${landlordId}/partner-consents`);
    expect(afterConsents.data[0].withdrawnAt).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // 10. Simulated
  // -------------------------------------------------------------------------
  it('10. simulated: approves on one run and reports payment on the next', async () => {
    await createAndEnableLandlordPartner({ connection: 'SIMULATED', name: 'SimAdvance' });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;

    const agreeRes = await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(350_000)) },
      201,
    );
    const referralId = agreeRes.data.id as string;

    // Run 1: deliver (PENDING -> SENT)
    await jobService.runDue();
    let refRow = await t.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    expect(refRow.status).toBe('SENT');

    // Run 2: approve (SENT -> APPROVED)
    await jobService.runDue();
    refRow = await t.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    expect(refRow.status).toBe('APPROVED');
    expect(refRow.partnerLink).toBeTruthy();

    // Run 3: report payment (APPROVED -> PAID)
    await jobService.runDue();
    refRow = await t.prisma.referral.findUniqueOrThrow({ where: { id: referralId } });
    expect(refRow.status).toBe('PAID');
    expect(refRow.paymentAmount).toBe(BigInt(KES(350_000)));
    expect(refRow.paymentReference).toBe(simulatedPaymentReference(referralId));
    expect(refRow.paymentId).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 11. Isolation and access
  // -------------------------------------------------------------------------
  it('11. isolation & access: other user 404, other agency 404, owner routes stay read-only, tenant ignores landlord rows, landlord delete 409', async () => {
    await createAndEnableLandlordPartner({ connection: 'API' });
    await enableLandlordFinancingForAgency();
    const { landlordId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;
    const su = await agencyStepUp();

    const reqRes = await post(
      agencyOwner,
      `/landlords/${landlordId}/financing-requests`,
      {},
      201,
      su,
    );

    // Another user cannot use this landlord's owner-portal routes (404)
    const stranger = await signInByPhone('+254728699999');
    await get(stranger, `/owner/landlords/${landlordId}/partner-offers`, 404);
    await post(
      stranger,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)) },
      404,
    );
    await post(
      stranger,
      `/owner/landlords/${landlordId}/partner-offers/requests/${reqRes.data.id}/decline`,
      {},
      404,
    );
    await get(stranger, `/owner/landlords/${landlordId}/partner-consents`, 404);

    // Another agency cannot read or cancel the request (404)
    const otherAgency = await onboardOrg(t, pa, {
      name: 'Other Agency Ltd',
      ownerEmail: 'other-agency-p6@hodi.invalid',
      ownerPhone: '+254728630001',
      kind: 'AGENCY',
    });
    await get(otherAgency.owner, `/landlords/${landlordId}/financing`, 404);
    await post(
      otherAgency.owner,
      `/landlords/${landlordId}/financing-requests/${reqRes.data.id}/cancel`,
      {},
      404,
    );

    // Landlord's other routes remain read-only: cannot call agency staff write endpoints
    await post(ll, '/landlords', { name: 'Hack', kind: 'INDIVIDUAL', phone: '+254728699900' }, 403);
    await post(ll, `/landlords/${landlordId}/financing-requests`, {}, 403);

    // Landlord agrees so there's a referral & consent on this landlord
    await post(
      ll,
      `/owner/landlords/${landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)), requestId: reqRes.data.id },
      201,
    );

    // A tenant's offers and consents never include landlord rows (even if same userId)
    const tenantRec = await t.prisma.tenant.findFirstOrThrow({ where: { orgId: agencyOrgId } });
    await t.prisma.tenant.update({
      where: { id: tenantRec.id },
      data: { userId: ll.userId },
    });
    const tenantOffers = await get(ll, `/tenant/accounts/${tenantRec.id}/partner-offers`);
    expect(tenantOffers.data.referrals).toHaveLength(0);
    expect(tenantOffers.data.requests).toHaveLength(0);
    const tenantConsents = await get(ll, `/tenant/accounts/${tenantRec.id}/consents`);
    expect(tenantConsents.data).toHaveLength(0);

    // Deleting a landlord with a referral (even after removing properties) is refused with 409 LANDLORD_HAS_RECORDS
    const llWithNoProps = await seedLandlordWithRemittances({
      phone: '+254728610099',
      name: 'Delete Guard Landlord',
    });
    await post(
      llWithNoProps.landlordSession!,
      `/owner/landlords/${llWithNoProps.landlordId}/partner-offers/referrals`,
      { product: 'LANDLORD_FINANCING', amount: String(KES(200_000)) },
      201,
    );
    // Detach property so propertyCount === 0, isolating the LANDLORD_HAS_RECORDS check
    await t.prisma.property.updateMany({
      where: { landlordId: llWithNoProps.landlordId },
      data: { landlordId: null },
    });
    const delRes = await del(agencyOwner, `/landlords/${llWithNoProps.landlordId}`, {}, 409);
    expect(delRes.error.code).toBe('LANDLORD_HAS_RECORDS');
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------
  it('12. review: payload counts, closed and replaced requests, staff cancel rules, request-only delete guard, simulated decision notice, non-agency product list', async () => {
    const partnerA = await createAndEnableLandlordPartner();
    await enableLandlordFinancingForAgency();
    const { landlordId, propertyId, landlordSession } = await seedLandlordWithRemittances();
    const ll = landlordSession!;
    const base = `/owner/landlords/${landlordId}/partner-offers`;

    // An ended tenancy doesn't count as let, and managedSince is the earliest agreement.
    const a2 = await t.prisma.unit.findFirstOrThrow({ where: { propertyId, number: 'A2' } });
    const ended = await post(
      agencyOwner,
      '/tenancies',
      {
        unitId: a2.id,
        startDate: '2026-01-01',
        tenant: { firstName: 'Former', lastName: 'Tenant', phone: '+254729777001' },
        issueMoveInInvoice: false,
      },
      201,
    );
    await t.prisma.tenancy.update({ where: { id: ended.data.id }, data: { status: 'ENDED' } });
    await t.prisma.managementAgreement.create({
      data: {
        orgId: agencyOrgId,
        landlordId,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 5,
      },
    });
    const preview = (
      await get(ll, `${base}/preview?product=LANDLORD_FINANCING&amount=${KES(300_000)}`)
    ).data;
    expect(preview.data).toMatchObject({ units: 2, occupiedUnits: 1, managedSince: '2025-03-01' });

    // A declined request can't be previewed, and staff can't cancel it.
    const r1 = (
      await post(
        agencyOwner,
        `/landlords/${landlordId}/financing-requests`,
        {},
        201,
        await agencyStepUp(),
      )
    ).data;
    await post(ll, `${base}/requests/${r1.id}/decline`, {}, 200);
    const closed = await get(
      ll,
      `${base}/preview?product=LANDLORD_FINANCING&amount=${KES(300_000)}&requestId=${r1.id}`,
      409,
    );
    expect(closed.error.code).toBe('REQUEST_NOT_OPEN');
    const cancelClosed = await post(
      agencyOwner,
      `/landlords/${landlordId}/financing-requests/${r1.id}/cancel`,
      {},
      409,
    );
    expect(cancelClosed.error.code).toBe('REQUEST_NOT_OPEN');

    // A request made with one lender is hidden and refused once another lender replaces it.
    const r2 = (
      await post(
        agencyOwner,
        `/landlords/${landlordId}/financing-requests`,
        {},
        201,
        await agencyStepUp(),
      )
    ).data;
    await post(pa, `/platform/partners/${partnerA.partnerId}/disable`, {}, 200, await paStepUp());
    await createAndEnableLandlordPartner({ connection: 'SIMULATED', name: 'Other Lender' });
    expect((await get(ll, base)).data.requests).toHaveLength(0);
    const replaced = await get(
      ll,
      `${base}/preview?product=LANDLORD_FINANCING&amount=${KES(300_000)}&requestId=${r2.id}`,
      409,
    );
    expect(replaced.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // A landlord with only a (cancelled) request still can't be deleted.
    await post(agencyOwner, `/landlords/${landlordId}/financing-requests/${r2.id}/cancel`, {}, 200);
    await t.prisma.property.updateMany({ where: { landlordId }, data: { landlordId: null } });
    const delRes = await del(agencyOwner, `/landlords/${landlordId}`, {}, 409);
    expect(delRes.error.code).toBe('LANDLORD_HAS_RECORDS');
    await t.prisma.property.update({ where: { id: propertyId }, data: { landlordId } });

    // The simulated lender's approval is notified to the landlord, not to staff.
    const ref = (
      await post(
        ll,
        `${base}/referrals`,
        { product: 'LANDLORD_FINANCING', amount: String(KES(300_000)) },
        201,
      )
    ).data;
    await jobService.runDue();
    await jobService.runDue();
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } })).status).toBe(
      'APPROVED',
    );
    const decisions = await t.prisma.userNotification.findMany({
      where: { kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(decisions.map((n) => n.userId)).toEqual([ll.userId]);

    // A landlord organisation isn't offered landlord financing in its settings.
    const other = await onboardOrg(t, pa, {
      name: 'Solo Landlord',
      ownerEmail: 'solo-landlord@hodi.invalid',
      ownerPhone: '+254728610099',
      kind: 'LANDLORD',
    });
    const products = (await get(other.owner, '/organization/financial-products')).data as {
      product: string;
    }[];
    expect(products.map((p) => p.product)).not.toContain('LANDLORD_FINANCING');
  });
});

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
  CONTENTS_INSURANCE_CONSENT_VERSION,
  simulatedPolicyNumber,
} from '../src/modules/partners/partners.rules.js';
import {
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
const PA_EMAIL = 'partners4-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const OWNER_PHONE = '+254728400001';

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
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P4' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'Pending' });
  }
  registerC2b() {
    return Promise.resolve();
  }
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

describe('Phase 23, slice 4 — Tenant contents insurance (e2e)', () => {
  const transport = new FakeWebhookTransport();
  const fakeDaraja = new FakeDaraja();
  let t: TestApp;
  let pa: Session;
  let owner: Session;
  let ownerOrgId: string;
  let jobService: PartnerReferralsJobService;
  const TODAY = todayInNairobi();

  let cachedPaSu: Record<string, string> | null = null;
  let cachedOwnerSu: Record<string, string> | null = null;

  const paStepUp = async () => {
    if (!cachedPaSu) cachedPaSu = { 'X-Step-Up': await stepUp(t, pa, PA_PHONE) };
    return cachedPaSu;
  };
  const ownerStepUp = async () => {
    if (!cachedOwnerSu) cachedOwnerSu = { 'X-Step-Up': await stepUp(t, owner, OWNER_PHONE) };
    return cachedOwnerSu;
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

  async function signInAsTenant(phone: string): Promise<Session> {
    const e164 = phone.startsWith('0') ? `+254${phone.slice(1)}` : phone;
    await t.http().post('/api/v1/auth/otp/request').send({ phone: e164 }).expect(202);
    const code = lastCode(e164);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone: e164, code })
      .expect(200);
    const body = res.body.data;
    return { token: body.accessToken, refreshCookie: '', body };
  }

  async function createAndEnableInsurancePartner(opts?: {
    connection?: 'API' | 'MANUAL' | 'SIMULATED';
    name?: string;
    revenueShareBps?: number;
  }) {
    const connection = opts?.connection ?? 'API';
    const created = (
      await post(
        pa,
        '/platform/partners',
        {
          name: opts?.name ?? 'BimaSure Kenya',
          product: 'CONTENTS_INSURANCE',
          connection,
          revenueShareBps: opts?.revenueShareBps ?? 1500,
          licenceAuthority: 'IRA',
          licenceNumber: 'IRA/001/2026',
          privacyPolicyUrl: 'https://insurer.example/privacy',
          lenderName: opts?.name ?? 'BimaSure Kenya',
          costSummary: 'From KES 1,200/year',
          repaymentTerms: 'Covers fire, theft, and water damage up to KES 500,000',
          endpointUrl: connection === 'API' ? 'https://insurer.example/referrals' : undefined,
        },
        201,
      )
    ).data;

    let inboundKey: string | null = null;
    if (connection === 'API') {
      await post(pa, `/platform/partners/${created.id}/signing-secret`, {}, 200, await paStepUp());
      const keyRes = (
        await post(pa, `/platform/partners/${created.id}/inbound-key`, {}, 200, await paStepUp())
      ).data;
      inboundKey = keyRes.apiKey;
    }

    await post(pa, `/platform/partners/${created.id}/enable`, {}, 200, await paStepUp());
    return { id: created.id as string, inboundKey };
  }

  async function createAndEnableLoanPartner() {
    const created = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'M-Rent Credit',
          product: 'RENT_ADVANCE',
          connection: 'API',
          revenueShareBps: 150,
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/2026/001',
          privacyPolicyUrl: 'https://lender.example/privacy',
          lenderName: 'M-Rent Credit Ltd',
          costSummary: '5% fee',
          repaymentTerms: '30 days',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
          endpointUrl: 'https://lender.example/referrals',
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${created.id}/signing-secret`, {}, 200, await paStepUp());
    const keyRes = (
      await post(pa, `/platform/partners/${created.id}/inbound-key`, {}, 200, await paStepUp())
    ).data;
    await post(pa, `/platform/partners/${created.id}/enable`, {}, 200, await paStepUp());
    return { id: created.id as string, inboundKey: keyRes.apiKey as string };
  }

  let propCounter = 0;

  async function seedTenantWithTenancy(opts?: {
    phone?: string;
    rent?: number;
    withInvoice?: boolean;
  }) {
    propCounter += 1;
    const phone = opts?.phone ?? '+254712400001';
    const rent = opts?.rent ?? KES(30_000);

    const prop = (
      await post(
        owner,
        '/properties',
        {
          name: 'Acacia Heights',
          code: `AC${propCounter}`,
          location: 'Argwings Kodhek Rd',
          county: 'Nairobi',
        },
        201,
      )
    ).data;

    await post(
      owner,
      '/payment-channels',
      {
        name: `Acacia Paybill ${propCounter}`,
        kind: 'MPESA_PAYBILL',
        shortcode: '522522',
        propertyIds: [prop.id],
      },
      201,
      await ownerStepUp(),
    );

    const unit = (
      await post(owner, '/units', { propertyId: prop.id, number: 'B2', rentAmount: rent }, 201)
    ).data;

    const tenant = (
      await post(
        owner,
        '/tenants',
        {
          firstName: 'Amina',
          lastName: 'Ochieng',
          phone,
          email: `amina${propCounter}@example.com`,
          idNumber: `2999888${propCounter}`,
        },
        201,
      )
    ).data;

    const tenancy = (
      await post(
        owner,
        '/tenancies',
        {
          tenantId: tenant.id,
          unitId: unit.id,
          startDate: TODAY,
          rentAmount: rent,
        },
        201,
      )
    ).data;

    let invoiceId: string | null = null;
    if (opts?.withInvoice) {
      const inv = (
        await post(
          owner,
          '/invoices',
          {
            tenancyId: tenancy.id,
            dueDate: addDays(TODAY, 7),
            lines: [{ description: 'Rent', amount: rent }],
          },
          201,
        )
      ).data;
      invoiceId = inv.id;
    }

    await post(owner, `/tenants/${tenant.id}/portal-access`, {}, 200);
    const tenantSession = await signInAsTenant(phone);
    return { prop, unit, tenant, tenancy, invoiceId, tenantSession };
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
  });

  afterAll(async () => {
    if (t) await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    transport.reset();
    cachedPaSu = null;
    cachedOwnerSu = null;
    await createPlatformAdmin(t.prisma, PA_EMAIL);
    pa = await login(t, PA_EMAIL);
    const onboarded = await onboardOrg(t, pa, {
      name: 'Kilimani Estates',
      ownerEmail: 'owner-p4@hodi.invalid',
      ownerPhone: OWNER_PHONE,
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
  });

  // -------------------------------------------------------------------------
  // Test 6: Offer and consent
  // -------------------------------------------------------------------------
  it('6. offer and consent: active tenancy sees offer, preview & webhook have exact §4 keys, duplicate 409, wrong subject 422', async () => {
    await createAndEnableInsurancePartner();
    await createAndEnableLoanPartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, invoiceId, tenantSession } = await seedTenantWithTenancy({
      withInvoice: true,
    });

    // Offers list shows CONTENTS_INSURANCE with eligibleTenancies
    const offersRes = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`))
      .data;
    const insOffer = offersRes.offers.find(
      (o: { product: string }) => o.product === 'CONTENTS_INSURANCE',
    );
    expect(insOffer).toBeDefined();
    expect(insOffer.eligibleTenancies).toHaveLength(1);
    expect(insOffer.eligibleTenancies[0].tenancyId).toBe(tenancy.id);
    expect(insOffer.eligibleInvoices).toBeUndefined();
    expect(offersRes.policies).toEqual([]);

    // Preview shows exact §4 keys and no ID number
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    expect(preview.consent.version).toBe(CONTENTS_INSURANCE_CONSENT_VERSION);
    expect(Object.keys(preview.data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'location',
      'monthlyRentMinor',
      'organizationName',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(JSON.stringify(preview.data)).not.toContain('29998888');
    expect(preview.data.propertyName).toBe('Acacia Heights');
    expect(preview.data.location).toBe('Argwings Kodhek Rd');
    expect(preview.data.unitNumber).toBe('B2');

    // Wrong subject: CONTENTS_INSURANCE with invoiceId -> 422
    await post(
      tenantSession,
      `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
      {
        product: 'CONTENTS_INSURANCE',
        invoiceId,
      },
      422,
    );

    // Wrong subject: RENT_ADVANCE with tenancyId -> 422
    await post(
      tenantSession,
      `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
      {
        product: 'RENT_ADVANCE',
        tenancyId: tenancy.id,
      },
      422,
    );

    // Agree stores CONTENTS_INSURANCE + V1, tenancyId set, invoiceId null
    const created = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
        },
        201,
      )
    ).data;
    expect(created.product).toBe('CONTENTS_INSURANCE');
    expect(created.tenancyId).toBe(tenancy.id);
    expect(created.invoiceId).toBeNull();

    const dbRef = await t.prisma.referral.findUniqueOrThrow({
      where: { id: created.id },
      include: { consent: true },
    });
    expect(dbRef.tenancyId).toBe(tenancy.id);
    expect(dbRef.invoiceId).toBeNull();
    expect(dbRef.consent.textVersion).toBe(CONTENTS_INSURANCE_CONSENT_VERSION);

    // Second Agree for same tenancy -> 409
    await post(
      tenantSession,
      `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
      {
        product: 'CONTENTS_INSURANCE',
        tenancyId: tenancy.id,
      },
      409,
    );

    // Deliver webhook and check payload
    await jobService.runDue({ now: new Date() });
    expect(transport.calls).toHaveLength(1);
    const body = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(body.type).toBe('referral.created');
    expect(body.product).toBe('CONTENTS_INSURANCE');
    expect(Object.keys(body.data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'location',
      'monthlyRentMinor',
      'organizationName',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(JSON.stringify(body)).not.toContain('29998888');
  });

  // -------------------------------------------------------------------------
  // Test 7: Policy issued
  // -------------------------------------------------------------------------
  it('7. policy issued: insurer reports policy, tenant & org see right fields, idempotent 200, conflict 409, /payment & loan /policy refused', async () => {
    const insPartner = await createAndEnableInsurancePartner();
    const loanPartner = await createAndEnableLoanPartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, invoiceId, tenantSession } = await seedTenantWithTenancy({
      withInvoice: true,
    });

    // Create insurance referral
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    await jobService.runDue({ now: new Date() });

    const coverStart = TODAY;
    const coverEnd = addDays(TODAY, 364);
    const policyBody = {
      policyNumber: 'pol-2026/001',
      coverStart,
      coverEnd,
      premium: KES(1_200),
      sumInsured: KES(500_000),
    };

    // Policy report from SENT -> 409 REFERRAL_NOT_APPROVED
    const fromSent = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send(policyBody)
      .expect(409);
    expect(fromSent.body.error.code).toBe('REFERRAL_NOT_APPROVED');

    // Approve insurance referral
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ status: 'APPROVED', reference: 'INS-REF-1' })
      .expect(200);

    // /payment on insurance referral -> 409 PAYMENT_NOT_APPLICABLE
    const payOnIns = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/payment`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ amount: KES(1_200), reference: 'MPESA12345', paidAt: TODAY })
      .expect(409);
    expect(payOnIns.body.error.code).toBe('PAYMENT_NOT_APPLICABLE');

    // Report policy -> 200 ISSUED
    const issued = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send(policyBody)
      .expect(200);
    expect(issued.body.data.status).toBe('ISSUED');
    expect(issued.body.data.policy.policyNumber).toBe('POL-2026/001');
    expect(issued.body.data.policy.status).toBe('ACTIVE');

    // Repeating same report -> 200 idempotent
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send(policyBody)
      .expect(200);

    // Different policy report -> 409 POLICY_ALREADY_REPORTED
    const diffRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ ...policyBody, policyNumber: 'POL-2026/002' })
      .expect(409);
    expect(diffRes.body.error.code).toBe('POLICY_ALREADY_REPORTED');

    // Status endpoint cannot move ISSUED -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ status: 'EXPIRED' })
      .expect(422);

    // Tenant notifications (Plan review change 5: actionUrl is /tenant for no-invoice referrals)
    const notifs = await t.prisma.userNotification.findMany({
      where: { tenantId: tenant.id },
      orderBy: { createdAt: 'asc' },
    });
    const decisionNotif = notifs.find((n) => n.kind === 'PARTNER_REFERRAL_DECISION');
    const policyNotif = notifs.find((n) => n.kind === 'PARTNER_REFERRAL_POLICY');
    expect(decisionNotif?.actionUrl).toBe('/tenant');
    expect(policyNotif).toBeDefined();
    expect(policyNotif?.title).toContain('BimaSure Kenya');
    expect(policyNotif?.title).toContain('POL-2026/001');
    expect(policyNotif?.actionUrl).toBe('/tenant');

    // Tenant sees policy card in partner-offers
    const tenantOffers = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`))
      .data;
    expect(tenantOffers.policies).toHaveLength(1);
    expect(tenantOffers.policies[0]).toMatchObject({
      insurerName: 'BimaSure Kenya',
      policyNumber: 'POL-2026/001',
      coverStart,
      coverEnd,
      premiumMinor: KES(1_200),
      sumInsuredMinor: KES(500_000),
      status: 'ACTIVE',
      sharedWithOrganization: true,
    });

    // Org tenancy detail shows contentsInsurance with NO premium, sumInsured, commission, or referral
    const tenancyDetail = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(tenancyDetail.contentsInsurance).toEqual({
      insurerName: 'BimaSure Kenya',
      policyNumber: 'POL-2026/001',
      coverStart,
      coverEnd,
      status: 'ACTIVE',
    });
    expect(Object.keys(tenancyDetail.contentsInsurance).sort()).toEqual([
      'coverEnd',
      'coverStart',
      'insurerName',
      'policyNumber',
      'status',
    ]);

    // Plan review change 3: /policy on a loan referral -> 409 POLICY_NOT_APPLICABLE
    const loanPreview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=RENT_ADVANCE&invoiceId=${invoiceId}`,
      )
    ).data;
    const loanRef = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'RENT_ADVANCE',
          invoiceId,
          consentVersion: loanPreview.consentVersion,
          consentTextHash: loanPreview.consentTextHash,
          expectedAmountDueMinor: loanPreview.data.amountDueMinor,
        },
        201,
      )
    ).data;
    await t
      .http()
      .post(`/api/partners/v1/referrals/${loanRef.id}/status`)
      .set('Authorization', `Bearer ${loanPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    const policyOnLoan = await t
      .http()
      .post(`/api/partners/v1/referrals/${loanRef.id}/policy`)
      .set('Authorization', `Bearer ${loanPartner.inboundKey}`)
      .send(policyBody)
      .expect(409);
    expect(policyOnLoan.body.error.code).toBe('POLICY_NOT_APPLICABLE');
  });

  // -------------------------------------------------------------------------
  // Test 8: Renewal and cancellation
  // -------------------------------------------------------------------------
  it('8. renewal and cancellation: hidden while >30d left, returns within 30d, cancel shows Cancelled to both sides, bad date 422, second diff date 409', async () => {
    const insPartner = await createAndEnableInsurancePartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    const coverStart = TODAY;
    const coverEnd = addDays(TODAY, 364);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({
        policyNumber: 'POL-REN-1',
        coverStart,
        coverEnd,
        premium: KES(1_200),
      })
      .expect(200);

    // Hidden while policy covers today + 30 days
    let offers = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`)).data;
    expect(offers.offers[0].eligibleTenancies).toHaveLength(0);

    // Move policy coverEnd to today + 29 days -> renewal offer appears
    await t.prisma.insurancePolicy.update({
      where: { referralId: ref.id },
      data: { coverEnd: new Date(`${addDays(TODAY, 29)}T00:00:00Z`) },
    });
    offers = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`)).data;
    expect(offers.offers[0].eligibleTenancies).toHaveLength(1);
    expect(offers.offers[0].product).toBe('CONTENTS_INSURANCE');

    // Restore coverEnd to +364 days, then test cancellation
    await t.prisma.insurancePolicy.update({
      where: { referralId: ref.id },
      data: { coverEnd: new Date(`${coverEnd}T00:00:00Z`) },
    });

    // cancelledOn outside cover -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy/cancel`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ cancelledOn: addDays(coverStart, -1) })
      .expect(422);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy/cancel`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ cancelledOn: addDays(coverEnd, 1) })
      .expect(422);

    // Valid cancellation -> 200
    const cancelDate = addDays(coverStart, 1);
    const cancelled = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy/cancel`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ cancelledOn: cancelDate })
      .expect(200);
    expect(cancelled.body.data.policy.status).toBe('CANCELLED');
    expect(cancelled.body.data.policy.cancelledOn).toBe(cancelDate);

    // Repeating same cancellation date -> 200
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy/cancel`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ cancelledOn: cancelDate })
      .expect(200);

    // Plan review change 4: second cancellation with a different date -> 409 POLICY_ALREADY_CANCELLED
    const diffCancel = await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy/cancel`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ cancelledOn: addDays(coverStart, 2) })
      .expect(409);
    expect(diffCancel.body.error.code).toBe('POLICY_ALREADY_CANCELLED');

    // Both sides see CANCELLED, and offer comes back for tenant
    const tenantAfter = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`))
      .data;
    expect(tenantAfter.policies[0].status).toBe('CANCELLED');
    expect(tenantAfter.offers[0].eligibleTenancies).toHaveLength(1);

    const orgAfter = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(orgAfter.contentsInsurance.status).toBe('CANCELLED');
  });

  // -------------------------------------------------------------------------
  // Test 9: Withdrawal
  // -------------------------------------------------------------------------
  it('9. withdrawal: withdrawing consent after issue hides policy from org, keeps for tenant, and tells insurer', async () => {
    const insPartner = await createAndEnableInsurancePartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    await jobService.runDue({ now: new Date() });
    transport.reset();

    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({
        policyNumber: 'POL-WD-1',
        coverStart: TODAY,
        coverEnd: addDays(TODAY, 364),
        premium: KES(1_200),
      })
      .expect(200);

    // Org sees policy before withdrawal
    const before = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(before.contentsInsurance?.policyNumber).toBe('POL-WD-1');

    // Tenant withdraws consent
    const consents = (await get(tenantSession, `/tenant/accounts/${tenant.id}/consents`)).data;
    expect(consents).toHaveLength(1);
    await post(
      tenantSession,
      `/tenant/accounts/${tenant.id}/consents/${consents[0].id}/withdraw`,
      {},
      200,
    );

    // Org no longer sees policy
    const afterOrg = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(afterOrg.contentsInsurance).toBeNull();

    // Tenant still sees policy, with sharedWithOrganization = false
    const afterTenant = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`))
      .data;
    expect(afterTenant.policies).toHaveLength(1);
    expect(afterTenant.policies[0].policyNumber).toBe('POL-WD-1');
    expect(afterTenant.policies[0].sharedWithOrganization).toBe(false);

    // Insurer receives withdrawal webhook
    await jobService.runDue({ now: new Date() });
    expect(transport.calls).toHaveLength(1);
    const notice = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(notice.type).toBe('referral.consent_withdrawn');
    expect(notice.id).toBe(ref.id);
  });

  // -------------------------------------------------------------------------
  // Test 10: The organisation sees nothing else (+ Plan review change 1: delete tenancy)
  // -------------------------------------------------------------------------
  it('10. isolation: tenancy list, statement, webhooks carry no policy/referral; staff blocked; other org 404; tenancy with referral refuses delete neutrally', async () => {
    const insPartner = await createAndEnableInsurancePartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const su = await ownerStepUp();
    await post(
      owner,
      '/webhook-endpoints',
      { url: 'https://hooks.example.com/org', events: ['tenancy.started'] },
      201,
      su,
    );
    const apiKeyRes = (await post(owner, '/api-keys', { name: 'Isolation check' }, 201, su)).data;

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    // Plan review change 1: tenancy with NO invoices and an insurance referral cannot be deleted,
    // and the 409 TENANCY_HAS_RECORDS message must not mention partner, insurance, or referral.
    const delRes = await del(owner, `/tenancies/${tenancy.id}`, {}, 409);
    expect(delRes.error.code).toBe('TENANCY_HAS_RECORDS');
    const delMsg = String(delRes.error.message).toLowerCase();
    expect(delMsg).not.toContain('partner');
    expect(delMsg).not.toContain('insurance');
    expect(delMsg).not.toContain('referral');

    // Issue policy
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${insPartner.inboundKey}`)
      .send({
        policyNumber: 'POL-ISO-1',
        coverStart: TODAY,
        coverEnd: addDays(TODAY, 364),
        premium: KES(1_200),
      })
      .expect(200);

    // Tenancy list carries no policy or referral
    const listRes = (await get(owner, '/tenancies')).data;
    expect(JSON.stringify(listRes)).not.toContain('POL-ISO-1');
    expect(JSON.stringify(listRes)).not.toContain('contentsInsurance');
    expect(JSON.stringify(listRes)).not.toContain('referral');

    // Public API tenancy carries no policy or referral
    const publicTenancy = await t
      .http()
      .get(`/api/public/v1/tenancies/${tenancy.id}`)
      .set('Authorization', `Bearer ${apiKeyRes.secret}`)
      .expect(200);
    expect(JSON.stringify(publicTenancy.body)).not.toContain('POL-ISO-1');
    expect(JSON.stringify(publicTenancy.body)).not.toContain('contentsInsurance');
    expect(JSON.stringify(publicTenancy.body)).not.toContain('referral');

    // tenancy.started webhook payload carries no policy or referral
    const events = await t.prisma.outboxEvent.findMany({
      where: { orgId: ownerOrgId, type: 'tenancy.started' },
    });
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(events)).not.toContain('POL-ISO-1');
    expect(JSON.stringify(events)).not.toContain('contentsInsurance');
    expect(JSON.stringify(events)).not.toContain('referral');

    // Tenant statement carries no policy or referral
    const stmtRes = (await get(owner, `/tenants/${tenant.id}/statement`)).data;
    expect(JSON.stringify(stmtRes)).not.toContain('POL-ISO-1');
    expect(JSON.stringify(stmtRes)).not.toContain('BimaSure');

    // Staff cannot reach platform referrals
    await get(owner, '/platform/partners/referrals', 403);

    // Another organisation cannot read the tenancy / policy
    const otherOrg = await onboardOrg(t, pa, {
      name: 'Other Org',
      ownerEmail: 'other-p4@hodi.invalid',
      ownerPhone: '+254728400099',
    });
    await get(otherOrg.owner, `/tenancies/${tenancy.id}`, 404);
    expect(otherOrg.orgId).not.toBe(ownerOrgId);
  });

  // -------------------------------------------------------------------------
  // Test 11: Manual and simulated
  // -------------------------------------------------------------------------
  it('11. manual & simulated: manual record/cancel need step-up, are audited, manual-only; simulated approves then issues SIM- policy', async () => {
    const manualPartner = await createAndEnableInsurancePartner({
      connection: 'MANUAL',
      name: 'Manual Bima',
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    // Download & approve manually
    await post(pa, `/platform/partners/referrals/${ref.id}/download`, {}, 200, await paStepUp());
    await post(pa, `/platform/partners/referrals/${ref.id}/outcome`, { status: 'APPROVED' }, 200);

    const policyPayload = {
      policyNumber: 'MAN-POL-1',
      coverStart: TODAY,
      coverEnd: addDays(TODAY, 364),
      premium: KES(1_500),
    };

    // Without step-up -> 403
    await post(pa, `/platform/partners/referrals/${ref.id}/policy`, policyPayload, 403);

    // With step-up -> 200 & audited
    const recorded = (
      await post(
        pa,
        `/platform/partners/referrals/${ref.id}/policy`,
        policyPayload,
        200,
        await paStepUp(),
      )
    ).data;
    expect(recorded.status).toBe('ISSUED');
    expect(recorded.policy.policyNumber).toBe('MAN-POL-1');

    // Cancel without step-up -> 403
    await post(
      pa,
      `/platform/partners/referrals/${ref.id}/policy/cancel`,
      { cancelledOn: TODAY },
      403,
    );

    // Cancel with step-up -> 200 & audited
    const cancelled = (
      await post(
        pa,
        `/platform/partners/referrals/${ref.id}/policy/cancel`,
        { cancelledOn: TODAY },
        200,
        await paStepUp(),
      )
    ).data;
    expect(cancelled.policy.status).toBe('CANCELLED');

    const audits = await t.prisma.auditLog.findMany({
      where: { entityId: ref.id },
      select: { action: true },
    });
    expect(audits.map((a) => a.action)).toContain('platform.referral.policy');
    expect(audits.map((a) => a.action)).toContain('platform.referral.policy_cancel');

    // Disable manual partner, enable API partner and verify manual route refuses API partner (422)
    await post(pa, `/platform/partners/${manualPartner.id}/disable`, {}, 200, await paStepUp());
    const apiPartner = await createAndEnableInsurancePartner({
      connection: 'API',
      name: 'API Bima',
    });
    const apiRef = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
        },
        201,
      )
    ).data;
    await post(
      pa,
      `/platform/partners/referrals/${apiRef.id}/policy`,
      policyPayload,
      422,
      await paStepUp(),
    );

    // Switch to SIMULATED insurer: run 1 approves, run 2 issues SIM- policy
    await post(pa, `/platform/partners/${apiPartner.id}/disable`, {}, 200, await paStepUp());
    await createAndEnableInsurancePartner({
      connection: 'SIMULATED',
      name: 'Sim Bima',
    });
    const simSeed = await seedTenantWithTenancy({ phone: '+254712400002' });
    const simPreview = (
      await get(
        simSeed.tenantSession,
        `/tenant/accounts/${simSeed.tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${simSeed.tenancy.id}`,
      )
    ).data;
    const simRef = (
      await post(
        simSeed.tenantSession,
        `/tenant/accounts/${simSeed.tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: simSeed.tenancy.id,
          consentVersion: simPreview.consentVersion,
          consentTextHash: simPreview.consentTextHash,
        },
        201,
      )
    ).data;

    // Run 1: sends PENDING -> SENT
    await jobService.runDue({ now: new Date() });
    const afterRun1 = await t.prisma.referral.findUniqueOrThrow({ where: { id: simRef.id } });
    expect(afterRun1.status).toBe('SENT');

    // Run 2: approves SENT -> APPROVED
    await jobService.runDue({ now: new Date() });
    const afterRun2 = await t.prisma.referral.findUniqueOrThrow({ where: { id: simRef.id } });
    expect(afterRun2.status).toBe('APPROVED');

    // Run 3: issues SIM- policy (APPROVED -> ISSUED)
    await jobService.runDue({ now: new Date() });
    const afterRun3 = await t.prisma.referral.findUniqueOrThrow({
      where: { id: simRef.id },
      include: { insurancePolicy: true },
    });
    expect(afterRun3.status).toBe('ISSUED');
    expect(afterRun3.insurancePolicy?.policyNumber).toBe(simulatedPolicyNumber(simRef.id));
    expect(afterRun3.insurancePolicy?.premiumMinor).toBe(BigInt(KES(1_200)));
    expect(afterRun3.commissionAmount).toBe(0n);
  });

  // -------------------------------------------------------------------------
  // Test 12: Superadmin and commission
  // -------------------------------------------------------------------------
  it('12. superadmin & commission: IRA licence required, referrals list shows policy, commission report counts ISSUED in coverStart month with new CSV header', async () => {
    // Creating an insurance partner with CBK licence fails enable with 422
    const bad = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Bad Licence Insurer',
          product: 'CONTENTS_INSURANCE',
          connection: 'MANUAL',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/999',
          privacyPolicyUrl: 'https://insurer.example/privacy',
          lenderName: 'Bad Insurer',
          costSummary: 'KES 1,200/yr',
          repaymentTerms: 'Fire and theft',
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${bad.id}/enable`, {}, 422, await paStepUp());

    // Valid IRA partner with 15% revenue share (1500 bps)
    const partner = await createAndEnableInsurancePartner({
      connection: 'API',
      name: 'Bima Commission Ltd',
      revenueShareBps: 1500,
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=CONTENTS_INSURANCE&tenancyId=${tenancy.id}`,
      )
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        {
          product: 'CONTENTS_INSURANCE',
          tenancyId: tenancy.id,
          consentVersion: preview.consentVersion,
          consentTextHash: preview.consentTextHash,
        },
        201,
      )
    ).data;

    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${partner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    const coverStart = TODAY;
    const coverEnd = addDays(TODAY, 364);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${partner.inboundKey}`)
      .send({
        policyNumber: 'POL-COMM-1',
        coverStart,
        coverEnd,
        premium: KES(2_000),
      })
      .expect(200);

    // Referrals list shows policy
    const refsList = (await get(pa, '/platform/partners/referrals?product=CONTENTS_INSURANCE'))
      .data;
    expect(refsList).toHaveLength(1);
    expect(refsList[0].policy).toEqual({
      policyNumber: 'POL-COMM-1',
      coverStart,
      coverEnd,
      cancelledOn: null,
      status: 'ACTIVE',
    });

    // Commission report counts ISSUED in coverStart month, amounts = 0, revenue share = 15% of 2,000 = 300 KES
    const month = coverStart.slice(0, 7);
    const report = (await get(pa, `/platform/partners/commission?from=${month}&to=${month}`)).data;
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      partnerName: 'Bima Commission Ltd',
      month,
      referralsPaid: 1,
      amountReported: 0,
      amountReceived: 0,
      commissionReported: 0,
      commissionRevenueShare: KES(300),
      commissionTotal: KES(300),
    });

    // CSV has the new header
    const csvRes = await t
      .http()
      .get(`/api/v1/platform/partners/commission?from=${month}&to=${month}&format=csv`)
      .set(auth(pa))
      .expect(200);
    expect(csvRes.text).toContain('Referrals paid or issued');
    expect(csvRes.text).toContain('Bima Commission Ltd');
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------
  it('13. review: both subjects 422, commission above premium 422, expired policy shows Expired, racing cancellations keep the first', async () => {
    const ins = await createAndEnableInsurancePartner();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    const { tenant, tenancy, invoiceId, tenantSession } = await seedTenantWithTenancy({
      phone: '+254712400013',
      withInvoice: true,
    });
    const agreePath = `/tenant/accounts/${tenant.id}/partner-offers/referrals`;

    await post(
      tenantSession,
      agreePath,
      { product: 'CONTENTS_INSURANCE', tenancyId: tenancy.id, invoiceId },
      422,
    );
    const ref = (
      await post(
        tenantSession,
        agreePath,
        { product: 'CONTENTS_INSURANCE', tenancyId: tenancy.id },
        201,
      )
    ).data;
    await jobService.runDue({ now: new Date() });
    const partnerApi = (path: string, body: object) =>
      t
        .http()
        .post(`/api/partners/v1/referrals/${ref.id}${path}`)
        .set('Authorization', `Bearer ${ins.inboundKey}`)
        .send(body);
    await partnerApi('/status', { status: 'APPROVED', reference: 'INS-REV-13' }).expect(200);

    const policyBody = {
      policyNumber: 'POL-REV-13',
      coverStart: TODAY,
      coverEnd: addDays(TODAY, 364),
      premium: KES(1_200),
    };
    await partnerApi('/policy', { ...policyBody, commission: KES(1_200) + 1 }).expect(422);
    await partnerApi('/policy', policyBody).expect(200);
    const policy = await t.prisma.insurancePolicy.findUniqueOrThrow({
      where: { referralId: ref.id },
    });

    // Cover that has ended shows "Expired" to the organisation.
    await t.prisma.$executeRaw`
      UPDATE "insurance_policies"
      SET "coverStart" = ${addDays(TODAY, -400)}::date, "coverEnd" = ${addDays(TODAY, -10)}::date
      WHERE id = ${policy.id}::uuid`;
    expect((await get(owner, `/tenancies/${tenancy.id}`)).data.contentsInsurance.status).toBe(
      'EXPIRED',
    );
    await t.prisma.$executeRaw`
      UPDATE "insurance_policies"
      SET "coverStart" = ${policyBody.coverStart}::date, "coverEnd" = ${policyBody.coverEnd}::date
      WHERE id = ${policy.id}::uuid`;

    // A cancellation that lands while another waits on the row keeps its date.
    const firstDate = addDays(TODAY, 10);
    const raced = await raceAgainstRowLock(
      t,
      policy.id,
      async () => partnerApi('/policy/cancel', { cancelledOn: addDays(TODAY, 20) }),
      `UPDATE "insurance_policies" SET "cancelledOn" = DATE '${firstDate}' WHERE id = $1::uuid`,
      'insurance_policies',
    );
    expect(raced.status).toBe(409);
    expect(raced.body.error.code).toBe('POLICY_ALREADY_CANCELLED');
    const after = await t.prisma.insurancePolicy.findUniqueOrThrow({ where: { id: policy.id } });
    expect(after.cancelledOn?.toISOString().slice(0, 10)).toBe(firstDate);
  });
});

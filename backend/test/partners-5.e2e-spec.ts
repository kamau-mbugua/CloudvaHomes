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
  RENT_GUARANTEE_CONSENT_VERSION,
  simulatedPolicyNumber,
} from '../src/modules/partners/partners.rules.js';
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
const PA_EMAIL = 'partners5-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const OWNER_EMAIL = 'owner-p5@hodi.invalid';
const OWNER_PHONE = '+254728500001';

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
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P5' });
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

describe('Phase 23, slice 5 — Landlord rent-guarantee insurance (e2e)', () => {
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

  async function createAndEnablePartner(opts: {
    product: 'RENT_GUARANTEE_INSURANCE' | 'CONTENTS_INSURANCE';
    connection?: 'API' | 'MANUAL' | 'SIMULATED';
    name?: string;
    revenueShareBps?: number;
  }) {
    const connection = opts.connection ?? 'API';
    const created = (
      await post(
        pa,
        '/platform/partners',
        {
          name:
            opts.name ??
            (opts.product === 'RENT_GUARANTEE_INSURANCE' ? 'RentGuard Kenya' : 'BimaSure Kenya'),
          product: opts.product,
          connection,
          revenueShareBps: opts.revenueShareBps ?? 1000,
          licenceAuthority: 'IRA',
          licenceNumber:
            opts.product === 'RENT_GUARANTEE_INSURANCE' ? 'IRA/RG/2026/01' : 'IRA/CI/2026/01',
          privacyPolicyUrl: 'https://insurer.example/privacy',
          lenderName:
            opts.name ??
            (opts.product === 'RENT_GUARANTEE_INSURANCE' ? 'RentGuard Kenya' : 'BimaSure Kenya'),
          costSummary: '4% of annual rent',
          repaymentTerms: 'Covers up to 6 months unpaid rent',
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

  let propCounter = 0;

  async function seedTenantWithTenancy(opts?: { phone?: string; rent?: number }) {
    propCounter += 1;
    const phone = opts?.phone ?? `+25471250000${propCounter}`;
    const rent = opts?.rent ?? KES(35_000);

    const prop = (
      await post(
        owner,
        '/properties',
        {
          name: `Kilimani Heights ${propCounter}`,
          code: `RG${propCounter}`,
          location: 'Argwings Kodhek Rd',
          county: 'Nairobi',
        },
        201,
      )
    ).data;

    const unit = (
      await post(owner, '/units', { propertyId: prop.id, number: 'A1', rentAmount: rent }, 201)
    ).data;

    const tenant = (
      await post(
        owner,
        '/tenants',
        {
          firstName: 'Amina',
          lastName: 'Ochieng',
          phone,
          email: `amina-rg-${propCounter}@example.com`,
          idNumber: `3888777${propCounter}`,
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
          leaseEndDate: addDays(TODAY, 365),
          rentAmount: rent,
        },
        201,
      )
    ).data;

    await post(owner, `/tenants/${tenant.id}/portal-access`, {}, 200);
    const tenantSession = await signInAsTenant(phone);
    return { prop, unit, tenant, tenancy, tenantSession };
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
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    transport.reset();
    cachedPaSu = null;
    cachedOwnerSu = null;
    propCounter = 0;
    await createPlatformAdmin(t.prisma, PA_EMAIL);
    pa = await login(t, PA_EMAIL);
    const onboarded = await onboardOrg(t, pa, {
      name: 'Kilimani Estates',
      ownerEmail: OWNER_EMAIL,
      ownerPhone: OWNER_PHONE,
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
  });

  // -------------------------------------------------------------------------
  // Test 5: Request and agreement
  // -------------------------------------------------------------------------
  it('5. request & agreement: staff request audited, tenant notified & previews exact §3 data, Agree creates V1 consent + referral, webhook has org business contact & no staff details, org sees SENT', async () => {
    await createAndEnablePartner({ product: 'RENT_GUARANTEE_INSURANCE', connection: 'API' });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();

    // Org tenancy shows rentGuarantee.available = true
    const before = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(before.rentGuarantee.available).toBe(true);
    expect(before.rentGuarantee.request).toBeNull();

    // Staff requests cover with step-up
    const reqRes = (
      await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    expect(reqRes.status).toBe('REQUESTED');
    expect(reqRes.insurerName).toBe('RentGuard Kenya');

    // Audited
    const audit = await t.prisma.auditLog.findFirst({
      where: { entityId: tenancy.id, action: 'tenancy.rent_guarantee.request' },
    });
    expect(audit).toBeTruthy();

    // Tenant notified in-app
    const tenantNotifs = await t.prisma.userNotification.findMany({
      where: { tenantId: tenant.id, kind: 'PARTNER_CONSENT_REQUEST' },
    });
    expect(tenantNotifs).toHaveLength(1);
    expect(tenantNotifs[0]!.title).toContain('Kilimani Estates');
    expect(tenantNotifs[0]!.title).toContain('RentGuard Kenya');

    // Tenant sees request in partner-offers (and NOT in offers)
    const offers = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`)).data;
    expect(offers.offers).toHaveLength(0);
    expect(offers.requests).toHaveLength(1);
    expect(offers.requests[0]).toMatchObject({
      id: reqRes.id,
      organizationName: 'Kilimani Estates',
      insurerName: 'RentGuard Kenya',
      tenancyId: tenancy.id,
    });

    // Preview shows exact §3 keys
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/preview?product=RENT_GUARANTEE_INSURANCE&requestId=${reqRes.id}`,
      )
    ).data;
    expect(preview.consent.version).toBe(RENT_GUARANTEE_CONSENT_VERSION);
    expect(Object.keys(preview.data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'leaseEndDate',
      'location',
      'monthlyRentMinor',
      'organizationEmail',
      'organizationName',
      'organizationPhone',
      'paymentHistory12m',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(preview.data.organizationEmail).toBe(`office+${OWNER_EMAIL}`);
    expect(preview.data.organizationPhone).not.toBe(OWNER_PHONE);
    expect(JSON.stringify(preview.data)).not.toContain('3888777');
    expect(JSON.stringify(preview.data)).not.toContain(OWNER_PHONE);

    // Tenant agrees
    const agreed = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: reqRes.id },
        201,
      )
    ).data;
    expect(agreed.product).toBe('RENT_GUARANTEE_INSURANCE');
    expect(agreed.tenancyId).toBe(tenancy.id);
    expect(agreed.invoiceId).toBeNull();

    const dbReq = await t.prisma.partnerConsentRequest.findUniqueOrThrow({
      where: { id: reqRes.id },
      include: { referral: { include: { consent: true } } },
    });
    expect(dbReq.status).toBe('AGREED');
    expect(dbReq.referralId).toBe(agreed.id);
    expect(dbReq.referral?.consent.textVersion).toBe(RENT_GUARANTEE_CONSENT_VERSION);

    // Deliver webhook and check exact §3 keys + org contact + no staff/ID
    await jobService.runDue({ now: new Date() });
    expect(transport.calls).toHaveLength(1);
    const webhookBody = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(webhookBody.type).toBe('referral.created');
    expect(webhookBody.product).toBe('RENT_GUARANTEE_INSURANCE');
    expect(Object.keys(webhookBody.data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'leaseEndDate',
      'location',
      'monthlyRentMinor',
      'organizationEmail',
      'organizationName',
      'organizationPhone',
      'paymentHistory12m',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(webhookBody.data.organizationPhone).toBeTruthy();
    expect(webhookBody.data.organizationEmail).toBe(`office+${OWNER_EMAIL}`);
    expect(JSON.stringify(webhookBody)).not.toContain(OWNER_PHONE);
    expect(JSON.stringify(webhookBody)).not.toContain('3888777');

    // Org tenancy detail shows AGREED request + SENT decision
    const after = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(after.rentGuarantee.available).toBe(false);
    expect(after.rentGuarantee.request.status).toBe('AGREED');
    expect(after.rentGuarantee.decision.status).toBe('SENT');
  });

  // -------------------------------------------------------------------------
  // Test 6: Request rules (permissions, step-up, duplicate, product off, notice, property scope)
  // -------------------------------------------------------------------------
  it('6. request rules: 403 without permission, 403 without step-up, 409 duplicate, 409 product off / notice, 404 out of property scope', async () => {
    await createAndEnablePartner({ product: 'RENT_GUARANTEE_INSURANCE', connection: 'API' });
    const { prop, tenancy } = await seedTenantWithTenancy();

    // Product off -> 409 RENT_GUARANTEE_NOT_AVAILABLE
    const offRes = await post(
      owner,
      `/tenancies/${tenancy.id}/rent-guarantee`,
      {},
      409,
      await ownerStepUp(),
    );
    expect(offRes.error.code).toBe('RENT_GUARANTEE_NOT_AVAILABLE');

    // Turn product on
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    // Without step-up -> 403
    await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 403);

    // Staff without tenancies:update -> 403
    const viewer = await addMember(t, owner, {
      email: 'viewer-p5@hodi.invalid',
      phone: '+254728500010',
      role: 'ACCOUNTANT',
    });
    const viewerSu = { 'X-Step-Up': await stepUp(t, viewer, '+254728500010') };
    await post(viewer, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 403, viewerSu);

    // Staff scoped to another property -> 404
    const otherProp = (
      await post(owner, '/properties', { name: 'Other Prop', code: 'OTH', county: 'Nairobi' }, 201)
    ).data;
    const scoped = await addMember(t, owner, {
      email: 'scoped-p5@hodi.invalid',
      phone: '+254728500011',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { userId: scoped.userId, orgId: ownerOrgId },
      data: { propertyIds: [otherProp.id] },
    });
    const scopedSu = { 'X-Step-Up': await stepUp(t, scoped, '+254728500011') };
    await post(scoped, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 404, scopedSu);
    expect(prop.id).not.toBe(otherProp.id);

    // First request succeeds
    await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp());

    // Second request while one is open -> 409
    await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 409, await ownerStepUp());

    // Tenancy on notice -> 409 RENT_GUARANTEE_NOT_AVAILABLE
    const noticeSeed = await seedTenantWithTenancy();
    await post(
      owner,
      `/tenancies/${noticeSeed.tenancy.id}/notice`,
      { endDate: addDays(TODAY, 30) },
      200,
    );
    const noticeRes = await post(
      owner,
      `/tenancies/${noticeSeed.tenancy.id}/rent-guarantee`,
      {},
      409,
      await ownerStepUp(),
    );
    expect(noticeRes.error.code).toBe('RENT_GUARANTEE_NOT_AVAILABLE');
  });

  // -------------------------------------------------------------------------
  // Test 7: Declining, expiring, cancelling, product-off / partner-disabled re-check, Agree racing Cancel
  // -------------------------------------------------------------------------
  it('7. declining, expiring, cancelling, re-checks (product off & partner disabled -> 409 OFFER_NO_LONGER_AVAILABLE), and Agree racing Cancel', async () => {
    const partner = await createAndEnablePartner({
      product: 'RENT_GUARANTEE_INSURANCE',
      connection: 'API',
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    // 7a. Tenant declines -> org sees DECLINED; Agree/Decline again -> 409 REQUEST_NOT_OPEN
    const s1 = await seedTenantWithTenancy();
    const r1 = (
      await post(owner, `/tenancies/${s1.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    await post(
      s1.tenantSession,
      `/tenant/accounts/${s1.tenant.id}/partner-offers/requests/${r1.id}/decline`,
      {},
      200,
    );
    const org1 = (await get(owner, `/tenancies/${s1.tenancy.id}`)).data;
    expect(org1.rentGuarantee.request.status).toBe('DECLINED');

    const agreeAfterDecline = await post(
      s1.tenantSession,
      `/tenant/accounts/${s1.tenant.id}/partner-offers/referrals`,
      { product: 'RENT_GUARANTEE_INSURANCE', requestId: r1.id },
      409,
    );
    expect(agreeAfterDecline.error.code).toBe('REQUEST_NOT_OPEN');
    const declineAgain = await post(
      s1.tenantSession,
      `/tenant/accounts/${s1.tenant.id}/partner-offers/requests/${r1.id}/decline`,
      {},
      409,
    );
    expect(declineAgain.error.code).toBe('REQUEST_NOT_OPEN');

    // 7b. Request 15 days old expires when job runs
    const s2 = await seedTenantWithTenancy();
    await post(owner, `/tenancies/${s2.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp());
    const fifteenDaysLater = new Date(Date.now() + 15 * 86_400_000);
    await jobService.runDue({ now: fifteenDaysLater });
    const org2 = (await get(owner, `/tenancies/${s2.tenancy.id}`)).data;
    expect(org2.rentGuarantee.request.status).toBe('EXPIRED');

    // 7c. Staff cancels open request (audited)
    const s3 = await seedTenantWithTenancy();
    const r3 = (
      await post(owner, `/tenancies/${s3.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    await post(owner, `/tenancies/${s3.tenancy.id}/rent-guarantee/${r3.id}/cancel`, {}, 200);
    const org3 = (await get(owner, `/tenancies/${s3.tenancy.id}`)).data;
    expect(org3.rentGuarantee.request.status).toBe('CANCELLED');
    const cancelAudit = await t.prisma.auditLog.findFirst({
      where: { entityId: s3.tenancy.id, action: 'tenancy.rent_guarantee.cancel' },
    });
    expect(cancelAudit).toBeTruthy();

    // 7d. Plan review change 1: product turned off & partner disabled hide from listOffers & 409 OFFER_NO_LONGER_AVAILABLE
    const s4 = await seedTenantWithTenancy();
    const r4 = (
      await post(owner, `/tenancies/${s4.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;

    // Turn org product off
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: false },
      200,
      await ownerStepUp(),
    );
    const offersOff = (
      await get(s4.tenantSession, `/tenant/accounts/${s4.tenant.id}/partner-offers`)
    ).data;
    expect(offersOff.requests).toHaveLength(0);
    const prevOff = await get(
      s4.tenantSession,
      `/tenant/accounts/${s4.tenant.id}/partner-offers/preview?product=RENT_GUARANTEE_INSURANCE&requestId=${r4.id}`,
      409,
    );
    expect(prevOff.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
    const agreeOff = await post(
      s4.tenantSession,
      `/tenant/accounts/${s4.tenant.id}/partner-offers/referrals`,
      { product: 'RENT_GUARANTEE_INSURANCE', requestId: r4.id },
      409,
    );
    expect(agreeOff.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // Turn org product back on, then disable partner
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    await post(pa, `/platform/partners/${partner.id}/disable`, {}, 200, await paStepUp());
    const offersDis = (
      await get(s4.tenantSession, `/tenant/accounts/${s4.tenant.id}/partner-offers`)
    ).data;
    expect(offersDis.requests).toHaveLength(0);
    const agreeDis = await post(
      s4.tenantSession,
      `/tenant/accounts/${s4.tenant.id}/partner-offers/referrals`,
      { product: 'RENT_GUARANTEE_INSURANCE', requestId: r4.id },
      409,
    );
    expect(agreeDis.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // Re-enable partner for 7e race test
    await post(pa, `/platform/partners/${partner.id}/enable`, {}, 200, await paStepUp());

    // 7e. Agree racing Cancel via raceAgainstRowLock leaves one outcome only
    const raceStatus = await raceAgainstRowLock(
      t,
      r4.id,
      () =>
        t
          .http()
          .post(`/api/v1/tenant/accounts/${s4.tenant.id}/partner-offers/referrals`)
          .set(auth(s4.tenantSession))
          .send({ product: 'RENT_GUARANTEE_INSURANCE', requestId: r4.id })
          .then((res) => ({ status: res.status, code: res.body?.error?.code })),
      `UPDATE "partner_consent_requests" SET status = 'CANCELLED', "answeredAt" = NOW() WHERE id = $1::uuid`,
      'partner_consent_requests',
    );
    expect(raceStatus.status).toBe(409);
    expect(raceStatus.code).toBe('REQUEST_NOT_OPEN');
    const raceRefs = await t.prisma.referral.count({ where: { tenancyId: s4.tenancy.id } });
    expect(raceRefs).toBe(0);
  });

  // -------------------------------------------------------------------------
  // Test 8: Insurer's answer & policy (+ Plan review change 2)
  // -------------------------------------------------------------------------
  it('8. insurer answer & policy: approved notifies requester (not tenant), policy notifies both, org sees policy with no sensitive fields, commission in report, contents offer still shown', async () => {
    const rgPartner = await createAndEnablePartner({
      product: 'RENT_GUARANTEE_INSURANCE',
      connection: 'API',
      revenueShareBps: 1000,
    });
    await createAndEnablePartner({ product: 'CONTENTS_INSURANCE', connection: 'API' });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const reqRow = (
      await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: reqRow.id },
        201,
      )
    ).data;

    // Insurer approves with link
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${rgPartner.inboundKey}`)
      .send({
        status: 'APPROVED',
        link: 'https://insurer.example/accept/rg-1',
        message: 'Approved for 12 months cover',
      })
      .expect(200);

    // Org tenancy shows link and message
    const afterApprove = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(afterApprove.rentGuarantee.decision).toEqual({
      status: 'APPROVED',
      partnerLink: 'https://insurer.example/accept/rg-1',
      partnerMessage: 'Approved for 12 months cover',
    });

    // Plan review change 2: requester notified, tenant NOT notified of decision
    const ownerDecisionNotifs = await t.prisma.userNotification.findMany({
      where: { userId: owner.body.user.id, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(ownerDecisionNotifs).toHaveLength(1);
    expect(ownerDecisionNotifs[0]!.title).toContain('RentGuard Kenya');
    const tenantDecisionNotifs = await t.prisma.userNotification.findMany({
      where: { tenantId: tenant.id, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(tenantDecisionNotifs).toHaveLength(0);

    // Insurer reports policy
    const coverStart = TODAY;
    const coverEnd = addDays(TODAY, 364);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/policy`)
      .set('Authorization', `Bearer ${rgPartner.inboundKey}`)
      .send({
        policyNumber: 'RG-POL-001',
        coverStart,
        coverEnd,
        premium: KES(10_000),
        sumInsured: KES(210_000),
      })
      .expect(200);

    // Both requester and tenant get policy notification
    const ownerPolicyNotifs = await t.prisma.userNotification.findMany({
      where: { userId: owner.body.user.id, kind: 'PARTNER_REFERRAL_POLICY' },
    });
    expect(ownerPolicyNotifs).toHaveLength(1);
    expect(ownerPolicyNotifs[0]!.title).toContain('RG-POL-001');
    const tenantPolicyNotifs = await t.prisma.userNotification.findMany({
      where: { tenantId: tenant.id, kind: 'PARTNER_REFERRAL_POLICY' },
    });
    expect(tenantPolicyNotifs).toHaveLength(1);

    // Org tenancy shows policy with NO payload, consent, commission, or premium
    const orgDetail = (await get(owner, `/tenancies/${tenancy.id}`)).data;
    expect(orgDetail.rentGuarantee.policy).toEqual({
      insurerName: 'RentGuard Kenya',
      policyNumber: 'RG-POL-001',
      coverStart,
      coverEnd,
      status: 'ACTIVE',
    });
    expect(orgDetail.contentsInsurance).toBeNull();
    const rgJson = JSON.stringify(orgDetail.rentGuarantee);
    expect(rgJson).not.toContain('payload');
    expect(rgJson).not.toContain('consent');
    expect(rgJson).not.toContain('commission');
    expect(rgJson).not.toContain('premium');

    // Tenant sees policy with product = RENT_GUARANTEE_INSURANCE AND still sees CONTENTS_INSURANCE offer
    const tenantOffers = (await get(tenantSession, `/tenant/accounts/${tenant.id}/partner-offers`))
      .data;
    expect(tenantOffers.policies).toHaveLength(1);
    expect(tenantOffers.policies[0].product).toBe('RENT_GUARANTEE_INSURANCE');
    expect(tenantOffers.policies[0].policyNumber).toBe('RG-POL-001');
    const ciOffer = tenantOffers.offers.find(
      (o: { product: string }) => o.product === 'CONTENTS_INSURANCE',
    );
    expect(ciOffer?.eligibleTenancies).toHaveLength(1);

    // Commission is in the report (10% of 10,000 = 1,000 KES)
    const month = coverStart.slice(0, 7);
    const report = (await get(pa, `/platform/partners/commission?from=${month}&to=${month}`)).data;
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      partnerName: 'RentGuard Kenya',
      referralsPaid: 1,
      commissionRevenueShare: KES(1_000),
      commissionTotal: KES(1_000),
    });

    // Plan review change 2: a requester who is no longer an active member is NOT notified
    const formerMgr = await addMember(t, owner, {
      email: 'former-p5@hodi.invalid',
      phone: '+254728500012',
      role: 'MANAGER',
    });
    const formerSu = { 'X-Step-Up': await stepUp(t, formerMgr, '+254728500012') };
    const sFormer = await seedTenantWithTenancy();
    const reqFormer = (
      await post(formerMgr, `/tenancies/${sFormer.tenancy.id}/rent-guarantee`, {}, 201, formerSu)
    ).data;
    const refFormer = (
      await post(
        sFormer.tenantSession,
        `/tenant/accounts/${sFormer.tenant.id}/partner-offers/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: reqFormer.id },
        201,
      )
    ).data;
    await t.prisma.membership.deleteMany({
      where: { userId: formerMgr.userId, orgId: ownerOrgId },
    });
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refFormer.id}/status`)
      .set('Authorization', `Bearer ${rgPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    const formerNotifs = await t.prisma.userNotification.findMany({
      where: { userId: formerMgr.userId, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(formerNotifs).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // Test 9: Withdrawal (before insurer answers + after issue)
  // -------------------------------------------------------------------------
  it('9. withdrawal: withdrawing before insurer answers shows WITHDRAWN to org; withdrawing after issue tells insurer and keeps policy on org tenancy', async () => {
    const rgPartner = await createAndEnablePartner({
      product: 'RENT_GUARANTEE_INSURANCE',
      connection: 'API',
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    // 9a. Plan review change 3: withdrawn before insurer answers -> org sees WITHDRAWN
    const s1 = await seedTenantWithTenancy();
    const r1 = (
      await post(owner, `/tenancies/${s1.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    await post(
      s1.tenantSession,
      `/tenant/accounts/${s1.tenant.id}/partner-offers/referrals`,
      { product: 'RENT_GUARANTEE_INSURANCE', requestId: r1.id },
      201,
    );
    await jobService.runDue({ now: new Date() });
    const consents1 = (await get(s1.tenantSession, `/tenant/accounts/${s1.tenant.id}/consents`))
      .data;
    await post(
      s1.tenantSession,
      `/tenant/accounts/${s1.tenant.id}/consents/${consents1[0].id}/withdraw`,
      {},
      200,
    );
    const org1 = (await get(owner, `/tenancies/${s1.tenancy.id}`)).data;
    expect(org1.rentGuarantee.decision.status).toBe('WITHDRAWN');

    // 9b. Withdrawn after policy issue -> insurer told, policy stays on org tenancy
    const s2 = await seedTenantWithTenancy();
    const r2 = (
      await post(owner, `/tenancies/${s2.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    const ref2 = (
      await post(
        s2.tenantSession,
        `/tenant/accounts/${s2.tenant.id}/partner-offers/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: r2.id },
        201,
      )
    ).data;
    await jobService.runDue({ now: new Date() });
    transport.reset();

    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref2.id}/status`)
      .set('Authorization', `Bearer ${rgPartner.inboundKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref2.id}/policy`)
      .set('Authorization', `Bearer ${rgPartner.inboundKey}`)
      .send({
        policyNumber: 'RG-WD-1',
        coverStart: TODAY,
        coverEnd: addDays(TODAY, 364),
        premium: KES(8_000),
      })
      .expect(200);

    const consents2 = (await get(s2.tenantSession, `/tenant/accounts/${s2.tenant.id}/consents`))
      .data;
    await post(
      s2.tenantSession,
      `/tenant/accounts/${s2.tenant.id}/consents/${consents2[0].id}/withdraw`,
      {},
      200,
    );

    // Policy stays visible on org's tenancy
    const org2 = (await get(owner, `/tenancies/${s2.tenancy.id}`)).data;
    expect(org2.rentGuarantee.policy?.policyNumber).toBe('RG-WD-1');

    // Insurer receives withdrawal notice
    await jobService.runDue({ now: new Date() });
    expect(transport.calls).toHaveLength(1);
    const notice = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(notice.type).toBe('referral.consent_withdrawn');
    expect(notice.id).toBe(ref2.id);
  });

  // -------------------------------------------------------------------------
  // Test 10: Simulated insurer (+ Plan review change 2)
  // -------------------------------------------------------------------------
  it('10. simulated insurer: approves on run after send (notifies requester, not tenant) and issues SIM- policy on next run', async () => {
    await createAndEnablePartner({
      product: 'RENT_GUARANTEE_INSURANCE',
      connection: 'SIMULATED',
      name: 'Sim RentGuard',
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const { tenant, tenancy, tenantSession } = await seedTenantWithTenancy();
    const reqRow = (
      await post(owner, `/tenancies/${tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenant.id}/partner-offers/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: reqRow.id },
        201,
      )
    ).data;

    // Run 1: PENDING -> SENT
    await jobService.runDue({ now: new Date() });
    const after1 = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(after1.status).toBe('SENT');

    // Run 2: SENT -> APPROVED (notifies requester, NOT tenant)
    await jobService.runDue({ now: new Date() });
    const after2 = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(after2.status).toBe('APPROVED');
    const ownerDec = await t.prisma.userNotification.findMany({
      where: { userId: owner.body.user.id, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(ownerDec).toHaveLength(1);
    const tenantDec = await t.prisma.userNotification.findMany({
      where: { tenantId: tenant.id, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(tenantDec).toHaveLength(0);

    // Run 3: APPROVED -> ISSUED with SIM- policy
    await jobService.runDue({ now: new Date() });
    const after3 = await t.prisma.referral.findUniqueOrThrow({
      where: { id: ref.id },
      include: { insurancePolicy: true },
    });
    expect(after3.status).toBe('ISSUED');
    expect(after3.insurancePolicy?.product).toBe('RENT_GUARANTEE_INSURANCE');
    expect(after3.insurancePolicy?.policyNumber).toBe(simulatedPolicyNumber(ref.id));
  });

  // -------------------------------------------------------------------------
  // Test 11: Isolation & delete guard
  // -------------------------------------------------------------------------
  it('11. isolation: other org cannot read/cancel; other tenant cannot see/answer; tenancy with request refuses delete neutrally', async () => {
    await createAndEnablePartner({ product: 'RENT_GUARANTEE_INSURANCE', connection: 'API' });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );

    const s1 = await seedTenantWithTenancy();
    const s2 = await seedTenantWithTenancy();
    const reqRow = (
      await post(owner, `/tenancies/${s1.tenancy.id}/rent-guarantee`, {}, 201, await ownerStepUp())
    ).data;

    // Another organisation cannot read tenancy or cancel request
    const otherOrg = await onboardOrg(t, pa, {
      name: 'Other Org',
      ownerEmail: 'other-p5@hodi.invalid',
      ownerPhone: '+254728500099',
    });
    expect(otherOrg.orgId).not.toBe(ownerOrgId);
    await get(otherOrg.owner, `/tenancies/${s1.tenancy.id}`, 404);
    await post(
      otherOrg.owner,
      `/tenancies/${s1.tenancy.id}/rent-guarantee/${reqRow.id}/cancel`,
      {},
      404,
    );

    // Another tenant cannot see or answer the request
    const s2Offers = (
      await get(s2.tenantSession, `/tenant/accounts/${s2.tenant.id}/partner-offers`)
    ).data;
    expect(s2Offers.requests).toHaveLength(0);
    await get(
      s2.tenantSession,
      `/tenant/accounts/${s2.tenant.id}/partner-offers/preview?product=RENT_GUARANTEE_INSURANCE&requestId=${reqRow.id}`,
      404,
    );
    await post(
      s2.tenantSession,
      `/tenant/accounts/${s2.tenant.id}/partner-offers/requests/${reqRow.id}/decline`,
      {},
      404,
    );

    // Tenancy with open request (and no invoices) refuses delete with 409 TENANCY_HAS_RECORDS
    const delRes = await del(owner, `/tenancies/${s1.tenancy.id}`, {}, 409);
    expect(delRes.error.code).toBe('TENANCY_HAS_RECORDS');
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------
  it('12. review: stale requests refused, subject checks, staff cancel and re-request rules, fresh requests survive the job, tenant never gets the insurer link, contents preview ignores rent-guarantee cover', async () => {
    const partnerA = await createAndEnablePartner({
      product: 'RENT_GUARANTEE_INSURANCE',
      name: 'RentGuard Kenya',
    });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    const offersPath = (s: { tenant: { id: string } }) =>
      `/tenant/accounts/${s.tenant.id}/partner-offers`;
    const previewPath = (s: { tenant: { id: string } }, requestId: string) =>
      `${offersPath(s)}/preview?product=RENT_GUARANTEE_INSURANCE&requestId=${requestId}`;
    const request = async (tenancyId: string) =>
      (await post(owner, `/tenancies/${tenancyId}/rent-guarantee`, {}, 201, await ownerStepUp()))
        .data;

    // A request survives a job run before it expires.
    const s1 = await seedTenantWithTenancy();
    const r1 = await request(s1.tenancy.id);
    await jobService.runDue({ now: new Date() });
    expect(
      (await get(owner, `/tenancies/${s1.tenancy.id}`)).data.rentGuarantee.request.status,
    ).toBe('REQUESTED');

    // "Agree" for rent guarantee with a tenancyId as well: 422.
    await post(
      s1.tenantSession,
      `${offersPath(s1)}/referrals`,
      { product: 'RENT_GUARANTEE_INSURANCE', requestId: r1.id, tenancyId: s1.tenancy.id },
      422,
    );

    // The tenancy goes on notice after the request: hidden and refused.
    await post(owner, `/tenancies/${s1.tenancy.id}/notice`, { endDate: addDays(TODAY, 30) }, 200);
    expect((await get(s1.tenantSession, offersPath(s1))).data.requests).toHaveLength(0);
    const onNotice = await get(s1.tenantSession, previewPath(s1, r1.id), 409);
    expect(onNotice.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // Staff can't cancel a request that's no longer open.
    const s2 = await seedTenantWithTenancy();
    const r2 = await request(s2.tenancy.id);
    await post(s2.tenantSession, `${offersPath(s2)}/requests/${r2.id}/decline`, {}, 200);
    const cancelDeclined = await post(
      owner,
      `/tenancies/${s2.tenancy.id}/rent-guarantee/${r2.id}/cancel`,
      {},
      409,
    );
    expect(cancelDeclined.error.code).toBe('REQUEST_NOT_OPEN');

    // Once the tenant agrees, staff can't request again while the referral is open.
    const s3 = await seedTenantWithTenancy();
    const r3 = await request(s3.tenancy.id);
    const ref3 = (
      await post(
        s3.tenantSession,
        `${offersPath(s3)}/referrals`,
        { product: 'RENT_GUARANTEE_INSURANCE', requestId: r3.id },
        201,
      )
    ).data;
    const again = await post(
      owner,
      `/tenancies/${s3.tenancy.id}/rent-guarantee`,
      {},
      409,
      await ownerStepUp(),
    );
    expect(again.error.code).toBe('RENT_GUARANTEE_NOT_AVAILABLE');

    // The insurer's link and message are for the organisation, not the tenant.
    const partnerApi = (path: string, body: object) =>
      t
        .http()
        .post(`/api/partners/v1/referrals/${ref3.id}${path}`)
        .set('Authorization', `Bearer ${partnerA.inboundKey}`)
        .send(body);
    await jobService.runDue({ now: new Date() });
    await partnerApi('/status', {
      status: 'APPROVED',
      link: 'https://insurer.example/accept/rg-12',
      message: 'Premium KES 16,800 a year',
    }).expect(200);
    const tenantRef = (await get(s3.tenantSession, offersPath(s3))).data.referrals.find(
      (r: { id: string }) => r.id === ref3.id,
    );
    expect(tenantRef.status).toBe('APPROVED');
    expect(tenantRef.partnerLink).toBeNull();
    expect(tenantRef.partnerMessage).toBeNull();

    // Rent-guarantee cover doesn't stop the tenant asking for contents insurance.
    await partnerApi('/policy', {
      policyNumber: 'RG-POL-12',
      coverStart: TODAY,
      coverEnd: addDays(TODAY, 364),
      premium: KES(16_800),
    }).expect(200);
    await createAndEnablePartner({ product: 'CONTENTS_INSURANCE' });
    await put(
      owner,
      '/organization/financial-products',
      { product: 'CONTENTS_INSURANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
    await get(
      s3.tenantSession,
      `${offersPath(s3)}/preview?product=CONTENTS_INSURANCE&tenancyId=${s3.tenancy.id}`,
      200,
    );

    // A request made with one insurer can't be agreed once another insurer replaces it.
    const s4 = await seedTenantWithTenancy();
    const r4 = await request(s4.tenancy.id);
    await post(pa, `/platform/partners/${partnerA.id}/disable`, {}, 200, await paStepUp());
    await createAndEnablePartner({ product: 'RENT_GUARANTEE_INSURANCE', name: 'Other Insurer' });
    expect((await get(s4.tenantSession, offersPath(s4))).data.requests).toHaveLength(0);
    const replaced = await get(s4.tenantSession, previewPath(s4, r4.id), 409);
    expect(replaced.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
  });
});

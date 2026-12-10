import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { ENV } from '../src/config/config.module.js';
import type { Env } from '../src/config/env.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { PartnerReferralsJobService } from '../src/modules/partners/partner-referrals-job.service.js';
import { verifyWebhookSignature } from '../src/modules/webhooks/webhooks.signing.js';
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
const PA_EMAIL = 'partners-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const OWNER_PHONE = '+254728100001';

class FakeWebhookTransport implements WebhookTransport {
  calls: SendWebhookRequest[] = [];
  nextResult: SendWebhookResult | null = null;
  alwaysFail = false;
  onSend: ((req: SendWebhookRequest) => Promise<void>) | null = null;

  reset() {
    this.calls = [];
    this.nextResult = null;
    this.alwaysFail = false;
    this.onSend = null;
  }

  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    this.calls.push(req);
    if (this.onSend) {
      const hook = this.onSend;
      this.onSend = null;
      await hook(req);
    }
    if (this.nextResult) {
      const r = this.nextResult;
      this.nextResult = null;
      return r;
    }
    if (this.alwaysFail) {
      return {
        ok: false,
        statusCode: 503,
        error: 'Partner temporarily unavailable',
        responseExcerpt: null,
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

describe('Phase 23, slice 1 — Partners, opt-in, consent and rent-advance referrals (e2e)', () => {
  const transport = new FakeWebhookTransport();
  let t: TestApp;
  let pa: Session;
  let owner: Session;
  let ownerOrgId: string;
  let jobService: PartnerReferralsJobService;
  const TODAY = todayInNairobi();
  const RUN_DATE = `${TODAY.slice(0, 7)}-01`;

  const req =
    (method: 'post' | 'put' | 'patch') =>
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

  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const post = req('post');
  const put = req('put');
  const patch = req('patch');

  async function paStepUp(): Promise<Record<string, string>> {
    return { 'X-Step-Up': await stepUp(t, pa, PA_PHONE) };
  }

  async function ownerStepUp(): Promise<Record<string, string>> {
    return { 'X-Step-Up': await stepUp(t, owner, OWNER_PHONE) };
  }

  async function signInAsTenant(phone: string): Promise<Session> {
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const res = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(`+254${phone.slice(1)}`) })
      .expect(200);
    return { token: res.body.data.accessToken, refreshCookie: null, body: res.body.data };
  }

  async function seedTenantWithUnpaidInvoice(
    s: Session,
    opts: { phone: string; rent?: number; county?: string; idNumber?: string } = {
      phone: '0711223344',
    },
  ) {
    const rent = opts.rent ?? KES(25_000);
    const code = `P${Math.floor(Math.random() * 900 + 100)}`;
    const prop = (
      await post(
        s,
        '/properties',
        { name: `Kilimani ${code}`, code, county: opts.county ?? 'Nairobi' },
        201,
      )
    ).data;
    const unit = (
      await post(s, '/units', { propertyId: prop.id, number: 'A1', rentAmount: rent }, 201)
    ).data;
    const tenancy = (
      await post(
        s,
        '/tenancies',
        {
          unitId: unit.id,
          tenant: {
            firstName: 'Amina',
            lastName: 'Ochieng',
            phone: opts.phone,
            email: `${opts.phone}@tenant.test`,
            idNumber: opts.idNumber ?? opts.phone.slice(-8),
          },
          startDate: RUN_DATE,
          billingDay: 1,
          rentAmount: rent,
        },
        201,
      )
    ).data;
    await post(s, '/invoices/run', { date: RUN_DATE }, 200);
    await post(s, `/tenants/${tenancy.tenant.id}/portal-access`, {}, 200);
    const invoices = (await get(s, `/invoices?tenantId=${tenancy.tenant.id}`)).data;
    const tenantSession = await signInAsTenant(opts.phone);
    return {
      tenantId: tenancy.tenant.id as string,
      invoiceId: invoices[0].id as string,
      tenantSession,
    };
  }

  async function createAndEnableApiPartner() {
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
          privacyPolicyUrl: 'https://mrent.example/privacy',
          lenderName: 'M-Rent Credit Ltd',
          costSummary: '5% facilitation fee, 0% interest for 30 days',
          repaymentTerms: 'Repay in 1 or 2 instalments within 30 days',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
          endpointUrl: 'https://mrent.example/webhooks/kodihq',
        },
        201,
      )
    ).data;

    const su1 = await paStepUp();
    const { signingSecret } = (
      await post(pa, `/platform/partners/${created.id}/signing-secret`, {}, 200, su1)
    ).data;
    const su2 = await paStepUp();
    const { apiKey } = (
      await post(pa, `/platform/partners/${created.id}/inbound-key`, {}, 200, su2)
    ).data;
    const su3 = await paStepUp();
    await post(pa, `/platform/partners/${created.id}/enable`, {}, 200, su3);
    return {
      partnerId: created.id as string,
      signingSecret: signingSecret as string,
      apiKey: apiKey as string,
    };
  }

  async function enableOrgRentAdvance() {
    const su = await ownerStepUp();
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      200,
      su,
    );
  }

  beforeAll(async () => {
    t = await createTestApp([], (b) => b.overrideProvider(WEBHOOK_TRANSPORT).useValue(transport));
    jobService = t.app.get(PartnerReferralsJobService);
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    transport.reset();
    await createPlatformAdmin(t.prisma, PA_EMAIL);
    pa = await login(t, PA_EMAIL);
    const onboarded = await onboardOrg(t, pa, {
      name: 'Kilimani Homes',
      kind: 'LANDLORD',
      ownerEmail: 'owner-p23@hodi.invalid',
      ownerPhone: OWNER_PHONE,
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
    // Ensure PA has a phone or email for step-up (PA_EMAIL receives OTP)
    void PA_PHONE;
  });

  // -------------------------------------------------------------------------
  // 5. Superadmin: create, enable validation (422), second enabled (409), secrets once + step-up, audit, non-SA 403
  // -------------------------------------------------------------------------
  it('5. superadmin partner management: create, 422 without licence, 409 second enabled, secrets once + step-up, audited, non-SA 403', async () => {
    // Non-superadmin gets 403
    await get(owner, '/platform/partners', 403);

    // Create incomplete partner (missing licence & secret)
    const p1 = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Incomplete Lender',
          product: 'RENT_ADVANCE',
          connection: 'API',
          endpointUrl: 'https://lender1.example/hook',
        },
        201,
      )
    ).data;

    // Enable without step-up -> 403
    await post(pa, `/platform/partners/${p1.id}/enable`, {}, 403);

    // Enable without licence -> 422 listing missing fields
    const su = await paStepUp();
    const missing = await post(pa, `/platform/partners/${p1.id}/enable`, {}, 422, su);
    expect(missing.error.details.some((d: { field: string }) => d.field === 'licenceNumber')).toBe(
      true,
    );

    // Complete p1, rotate secret & key (shown once, step-up required), and enable
    await patch(
      pa,
      `/platform/partners/${p1.id}`,
      {
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/01',
        privacyPolicyUrl: 'https://lender1.example/privacy',
        lenderName: 'Lender One Ltd',
        costSummary: '5% fee',
        repaymentTerms: '30 days',
        minAmount: KES(5_000),
        maxAmount: KES(50_000),
      },
      200,
    );
    await post(pa, `/platform/partners/${p1.id}/signing-secret`, {}, 403);
    const secretRes = await post(
      pa,
      `/platform/partners/${p1.id}/signing-secret`,
      {},
      200,
      await paStepUp(),
    );
    expect(secretRes.data.signingSecret).toMatch(/^kps_/);

    const keyRes = await post(
      pa,
      `/platform/partners/${p1.id}/inbound-key`,
      {},
      200,
      await paStepUp(),
    );
    expect(keyRes.data.apiKey).toMatch(/^kpp_/);

    // List never exposes secret or raw key
    const list = await get(pa, '/platform/partners');
    expect(JSON.stringify(list)).not.toContain(secretRes.data.signingSecret);
    expect(JSON.stringify(list)).not.toContain(keyRes.data.apiKey);

    await post(pa, `/platform/partners/${p1.id}/enable`, {}, 200, await paStepUp());

    // Enabling a second RENT_ADVANCE partner -> 409 PARTNER_PRODUCT_TAKEN
    const p2 = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Second Lender',
          product: 'RENT_ADVANCE',
          connection: 'MANUAL',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/02',
          privacyPolicyUrl: 'https://lender2.example/privacy',
          lenderName: 'Lender Two Ltd',
          costSummary: '6% fee',
          repaymentTerms: '30 days',
          minAmount: KES(5_000),
          maxAmount: KES(50_000),
        },
        201,
      )
    ).data;
    const conflict = await post(
      pa,
      `/platform/partners/${p2.id}/enable`,
      {},
      409,
      await paStepUp(),
    );
    expect(conflict.error.code).toBe('PARTNER_PRODUCT_TAKEN');

    // Audit entries recorded
    const audits = await t.prisma.auditLog.findMany({
      where: { entity: 'financial_partner' },
      select: { action: true },
    });
    const actions = audits.map((a) => a.action);
    expect(actions).toContain('platform.partner.create');
    expect(actions).toContain('platform.partner.update');
    expect(actions).toContain('platform.partner.signing_secret');
    expect(actions).toContain('platform.partner.inbound_key');
    expect(actions).toContain('platform.partner.enable');
  });

  // -------------------------------------------------------------------------
  // 6. Organisation opt-in: owner-only + step-up, hides/shows offer, audited, visible on PA org detail
  // -------------------------------------------------------------------------
  it('6. org opt-in: owner-only with step-up, toggles offer visibility, audited, shown on superadmin org detail', async () => {
    await createAndEnableApiPartner();
    const { tenantId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223306',
    });

    // Offer is hidden while off
    const offersOff = await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`);
    expect(offersOff.data.offer).toBeNull();

    // Non-owner manager gets 403
    const manager = await addMember(t, owner, {
      email: 'mgr-p23@hodi.invalid',
      phone: '+254728100002',
      role: 'MANAGER',
    });
    await put(
      manager,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      403,
    );

    // Owner without step-up -> 403
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      403,
    );

    // Owner with step-up turns it on
    await enableOrgRentAdvance();
    const offersOn = await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`);
    expect(offersOn.data.offer).not.toBeNull();
    expect(offersOn.data.offer.eligibleInvoices).toHaveLength(1);

    // Superadmin org detail shows enabled financialProducts
    const orgDetail = await get(pa, `/platform/organizations/${ownerOrgId}`);
    expect(orgDetail.data.financialProducts.map((f: { product: string }) => f.product)).toEqual([
      'RENT_ADVANCE',
    ]);

    // Turning off hides offer again
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: false },
      200,
      await ownerStepUp(),
    );
    const offersOffAgain = await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`);
    expect(offersOffAgain.data.offer).toBeNull();

    const audits = await t.prisma.auditLog.findMany({
      where: {
        orgId: ownerOrgId,
        action: { in: ['org.financial_product.on', 'org.financial_product.off'] },
      },
      select: { action: true },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'org.financial_product.off',
      'org.financial_product.on',
    ]);
  });

  // -------------------------------------------------------------------------
  // 7. Tenant flow: preview, agree stores consent + PENDING referral, duplicate refused, changed amount 409, another tenant 404
  // -------------------------------------------------------------------------
  it('7. tenant offer preview, consent+referral creation, duplicate & changed-amount 409, and cross-tenant 404', async () => {
    await createAndEnableApiPartner();
    await enableOrgRentAdvance();
    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223307',
      rent: KES(30_000),
      county: 'Kiambu',
      idNumber: '99887766',
    });

    const preview = await get(
      tenantSession,
      `/tenant/accounts/${tenantId}/partner-offers/preview?invoiceId=${invoiceId}`,
    );
    expect(preview.data.data.fullName).toBe('Amina Ochieng');
    expect(preview.data.data.county).toBe('Kiambu');
    expect(preview.data.data.amountDueMinor).toBe(KES(30_000));
    expect(JSON.stringify(preview.data)).not.toContain('99887766');

    // Changed amount due -> 409 OFFER_NO_LONGER_AVAILABLE (Plan review change 4)
    const staleAmt = await post(
      tenantSession,
      `/tenant/accounts/${tenantId}/partner-offers/referrals`,
      { invoiceId, expectedAmountDueMinor: KES(20_000) },
      409,
    );
    expect(staleAmt.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // Agree -> creates consent (version, hash, IP, user-agent) + PENDING referral
    const res = await t
      .http()
      .post(`/api/v1/tenant/accounts/${tenantId}/partner-offers/referrals`)
      .set(auth(tenantSession))
      .set('User-Agent', 'KodiHQ-Test-Browser/1.0')
      .send({ invoiceId, expectedAmountDueMinor: KES(30_000) })
      .expect(201);
    expect(res.body.data.status).toBe('PENDING');

    const consent = await t.prisma.partnerConsent.findFirstOrThrow({
      where: { tenantId },
    });
    expect(consent.textVersion).toBe('RENT_ADVANCE_CONSENT_V1');
    expect(consent.textHash).toMatch(/^[a-f0-9]{64}$/);
    expect(consent.userAgent).toBe('KodiHQ-Test-Browser/1.0');

    // Second referral for same invoice -> 409
    await post(
      tenantSession,
      `/tenant/accounts/${tenantId}/partner-offers/referrals`,
      { invoiceId },
      409,
    );

    // Another tenant's account -> 404
    const other = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223399' });
    await get(other.tenantSession, `/tenant/accounts/${tenantId}/partner-offers`, 404);
    await get(other.tenantSession, `/tenant/accounts/${tenantId}/consents`, 404);
  });

  // -------------------------------------------------------------------------
  // 8. API partner delivery: signed body (§5 fields only), 2xx -> SENT, failure retries, >24h FAILED, concurrent runs send once
  // -------------------------------------------------------------------------
  it('8. API delivery: signed §5 body, retries on failure, FAILED after 24h, concurrent runs send once', async () => {
    const { signingSecret } = await createAndEnableApiPartner();
    await enableOrgRentAdvance();
    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223308',
      idNumber: '55443322',
    });

    const created = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenantId}/partner-offers/referrals`,
        { invoiceId },
        201,
      )
    ).data;

    // Two concurrent job runs send it ONLY once
    await Promise.all([jobService.runDue(), jobService.runDue()]);
    expect(transport.calls.length).toBe(1);

    const sentReq = transport.calls[0]!;
    expect(
      verifyWebhookSignature({
        secret: signingSecret,
        header: sentReq.signature,
        rawBody: sentReq.body,
      }),
    ).toBe(true);
    const parsed = JSON.parse(sentReq.body.toString('utf8'));
    expect(parsed.type).toBe('referral.created');
    expect(parsed.id).toBe(created.id);
    expect(parsed.product).toBe('RENT_ADVANCE');
    expect(JSON.stringify(parsed)).not.toContain('55443322');

    const sentRow = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    expect(sentRow.status).toBe('SENT');
    expect(sentRow.sentAt).not.toBeNull();

    // Failure retries, then FAILED after 24 hours
    const second = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223388' });
    const ref2 = (
      await post(
        second.tenantSession,
        `/tenant/accounts/${second.tenantId}/partner-offers/referrals`,
        { invoiceId: second.invoiceId },
        201,
      )
    ).data;

    transport.alwaysFail = true;
    const t0 = new Date();
    await jobService.runDue({ now: t0 });
    const afterFail1 = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref2.id } });
    expect(afterFail1.status).toBe('PENDING');
    expect(afterFail1.attempts).toBe(1);
    expect(afterFail1.nextAttemptAt).not.toBeNull();

    // Advance past 24 hours -> FAILED
    await jobService.runDue({ now: new Date(t0.getTime() + 25 * 60 * 60 * 1000) });
    const after24h = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref2.id } });
    expect(after24h.status).toBe('FAILED');
  });

  // -------------------------------------------------------------------------
  // 9. Partner API: wrong key 401, other partner 404, APPROVED + HTTPS link + notice, non-HTTPS 422, repeat no-op, withdrawn 409, rate limit
  // -------------------------------------------------------------------------
  it('9. Partner API: auth, isolation, APPROVED+notice, non-HTTPS 422, idempotent repeat, withdrawn 409, rate limit', async () => {
    const { apiKey } = await createAndEnableApiPartner();
    await enableOrgRentAdvance();
    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223309',
    });

    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenantId}/partner-offers/referrals`,
        { invoiceId },
        201,
      )
    ).data;
    await jobService.runDue();

    // Wrong key -> 401
    await t
      .http()
      .get(`/api/partners/v1/referrals/${ref.id}`)
      .set('Authorization', 'Bearer kpp_wrongkey')
      .expect(401);

    // GET referral returns status without tenant data
    const getRes = await t
      .http()
      .get(`/api/partners/v1/referrals/${ref.id}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(200);
    expect(getRes.body.data.status).toBe('SENT');
    expect(JSON.stringify(getRes.body)).not.toContain('Amina');

    // Non-HTTPS link -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', link: 'http://insecure.example/go' })
      .expect(422);

    // APPROVED with HTTPS link -> updates tenant card and creates in-app notification
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        status: 'APPROVED',
        reference: 'MRENT-001',
        link: 'https://mrent.example/accept/MRENT-001',
        message: 'Approved for 30 days',
      })
      .expect(200);

    const offers = await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`);
    expect(offers.data.referrals[0]).toMatchObject({
      status: 'APPROVED',
      partnerLink: 'https://mrent.example/accept/MRENT-001',
    });
    const notices = await t.prisma.userNotification.findMany({
      where: { tenantId, kind: 'PARTNER_REFERRAL_DECISION' },
    });
    expect(notices.length).toBe(1);

    // Repeating same status is a 200 no-op (does not send a second notification)
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED' })
      .expect(200);
    expect(
      await t.prisma.userNotification.count({
        where: { tenantId, kind: 'PARTNER_REFERRAL_DECISION' },
      }),
    ).toBe(1);

    // Withdrawn referral -> 409 REFERRAL_WITHDRAWN
    const other = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223391' });
    const refW = (
      await post(
        other.tenantSession,
        `/tenant/accounts/${other.tenantId}/partner-offers/referrals`,
        { invoiceId: other.invoiceId },
        201,
      )
    ).data;
    await post(
      other.tenantSession,
      `/tenant/accounts/${other.tenantId}/consents/${refW.consentId}/withdraw`,
      {},
      200,
    );
    const wRes = await t
      .http()
      .post(`/api/partners/v1/referrals/${refW.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED' })
      .expect(409);
    expect(wRes.body.error.code).toBe('REFERRAL_WITHDRAWN');

    // Another partner's referral -> 404 (swap partnerId on refW to a second partner)
    const p2 = (
      await post(
        pa,
        '/platform/partners',
        { name: 'Other Partner', product: 'RENT_ADVANCE', connection: 'MANUAL' },
        201,
      )
    ).data;
    await t.prisma.referral.update({ where: { id: refW.id }, data: { partnerId: p2.id } });
    await t
      .http()
      .get(`/api/partners/v1/referrals/${refW.id}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(404);

    // Rate limit (60 req/min): pre-fill bucket to 60 and confirm next call is 429
    const partnerRow = await t.prisma.financialPartner.findFirstOrThrow({
      where: { enabled: true },
    });
    await t.prisma.rateLimitBucket.updateMany({
      where: { key: `partner-api:${partnerRow.id}` },
      data: { count: 60 },
    });
    await t
      .http()
      .get(`/api/partners/v1/referrals/${ref.id}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(429);
  });

  // -------------------------------------------------------------------------
  // 10. Withdrawal: normal + mid-send race (Plan review change 1) + post-decision notice (Plan review change 2)
  // -------------------------------------------------------------------------
  it('10. withdrawal: marks WITHDRAWN, notifies partner (including mid-send race & post-decision), never sends unsent PENDING', async () => {
    await createAndEnableApiPartner();
    await enableOrgRentAdvance();

    // Case A: mid-send withdrawal race (Plan review change 1)
    const tA = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223310' });
    const refA = (
      await post(
        tA.tenantSession,
        `/tenant/accounts/${tA.tenantId}/partner-offers/referrals`,
        { invoiceId: tA.invoiceId },
        201,
      )
    ).data;

    transport.onSend = async () => {
      // Tenant withdraws consent while the referral HTTP POST is in flight!
      await post(
        tA.tenantSession,
        `/tenant/accounts/${tA.tenantId}/consents/${refA.consentId}/withdraw`,
        {},
        200,
      );
    };
    await jobService.runDue();
    // Run job again to flush the queued withdrawal notice
    await jobService.runDue();

    const rowA = await t.prisma.referral.findUniqueOrThrow({ where: { id: refA.id } });
    expect(rowA.status).toBe('WITHDRAWN');
    expect(rowA.sentAt).not.toBeNull();
    expect(rowA.withdrawalNoticeStatus).toBe('SENT');
    expect(transport.calls.map((c) => c.event)).toEqual([
      'referral.created',
      'referral.consent_withdrawn',
    ]);

    // Case B: unsent PENDING referral withdrawn -> no referral or withdrawal notice ever sent
    transport.reset();
    const tB = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223311' });
    const refB = (
      await post(
        tB.tenantSession,
        `/tenant/accounts/${tB.tenantId}/partner-offers/referrals`,
        { invoiceId: tB.invoiceId },
        201,
      )
    ).data;
    await post(
      tB.tenantSession,
      `/tenant/accounts/${tB.tenantId}/consents/${refB.consentId}/withdraw`,
      {},
      200,
    );
    await jobService.runDue();
    expect(transport.calls.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 11. Manual partner: download (step-up, audited) marks SENT; record outcome updates tenant card; withdrawnAt shown
  // -------------------------------------------------------------------------
  it('11. manual partner: download marks SENT with step-up & audit, outcome updates tenant card, withdrawal date visible', async () => {
    const manual = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Manual Sacco',
          product: 'RENT_ADVANCE',
          connection: 'MANUAL',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/MANUAL/1',
          privacyPolicyUrl: 'https://sacco.example/privacy',
          lenderName: 'Manual Sacco Ltd',
          costSummary: '4% flat fee',
          repaymentTerms: '30 days',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${manual.id}/enable`, {}, 200, await paStepUp());
    await enableOrgRentAdvance();

    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223312',
    });
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenantId}/partner-offers/referrals`,
        { invoiceId },
        201,
      )
    ).data;

    // Superadmin referral list hides tenant name and phone
    const listBefore = await get(pa, `/platform/partners/referrals?partnerId=${manual.id}`);
    expect(listBefore.data).toHaveLength(1);
    expect(JSON.stringify(listBefore.data)).not.toContain('Amina');
    expect(JSON.stringify(listBefore.data)).not.toContain('0711223312');

    // Download requires step-up
    await post(pa, `/platform/partners/referrals/${ref.id}/download`, {}, 403);
    const dl = await post(
      pa,
      `/platform/partners/referrals/${ref.id}/download`,
      {},
      200,
      await paStepUp(),
    );
    expect(dl.data.data.fullName).toBe('Amina Ochieng');

    // Marked SENT + audited
    const afterDl = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(afterDl.status).toBe('SENT');

    // Record outcome -> APPROVED updates tenant card
    await post(
      pa,
      `/platform/partners/referrals/${ref.id}/outcome`,
      {
        status: 'APPROVED',
        reference: 'SACCO-99',
        link: 'https://sacco.example/accept/99',
      },
      200,
    );
    const offers = await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`);
    expect(offers.data.referrals[0].status).toBe('APPROVED');

    // Withdraw after APPROVED keeps APPROVED status AND surfaces consentWithdrawnAt in superadmin list
    await post(
      tenantSession,
      `/tenant/accounts/${tenantId}/consents/${ref.consentId}/withdraw`,
      {},
      200,
    );
    const listAfterWithdraw = await get(pa, `/platform/partners/referrals?partnerId=${manual.id}`);
    expect(listAfterWithdraw.data[0].status).toBe('APPROVED');
    expect(listAfterWithdraw.data[0].consentWithdrawnAt).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // 12. Isolation: org staff cannot reach referrals/consents; another org's tenant sees nothing
  // -------------------------------------------------------------------------
  it('12. isolation: org staff cannot access referrals/consents, and another org tenant sees nothing', async () => {
    await createAndEnableApiPartner();
    await enableOrgRentAdvance();
    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223313',
    });
    await post(
      tenantSession,
      `/tenant/accounts/${tenantId}/partner-offers/referrals`,
      { invoiceId },
      201,
    );

    // Owner/staff cannot call tenant partner-offers or consents for a tenant they don't own (404) or platform routes (403)
    await get(owner, `/tenant/accounts/${tenantId}/partner-offers`, 404);
    await get(owner, `/tenant/accounts/${tenantId}/consents`, 404);
    await get(owner, '/platform/partners/referrals', 403);

    // Another organisation (which has NOT opted in) sees no offer and cannot see org 1's tenant
    const { owner: otherOwner } = await onboardOrg(t, pa, {
      name: 'Other Org P23',
      kind: 'LANDLORD',
      ownerEmail: 'other-p23@hodi.invalid',
      ownerPhone: '+254728100099',
    });
    const otherTenant = await seedTenantWithUnpaidInvoice(otherOwner, { phone: '0711223314' });
    const otherOffers = await get(
      otherTenant.tenantSession,
      `/tenant/accounts/${otherTenant.tenantId}/partner-offers`,
    );
    expect(otherOffers.data.offer).toBeNull();
    expect(otherOffers.data.referrals).toEqual([]);
    await get(otherTenant.tenantSession, `/tenant/accounts/${tenantId}/partner-offers`, 404);
  });

  // -------------------------------------------------------------------------
  // 13. SIMULATED partner: refused in production; outside production PENDING -> SENT -> APPROVED over two runs
  // -------------------------------------------------------------------------
  it('13. SIMULATED partner is refused in production and advances PENDING -> SENT -> APPROVED over two runs', async () => {
    // Refused when NODE_ENV === 'production'
    const env = t.app.get<Env>(ENV);
    const origNodeEnv = env.NODE_ENV;
    (env as { NODE_ENV: string }).NODE_ENV = 'production';
    try {
      await post(
        pa,
        '/platform/partners',
        { name: 'Sim Prod', product: 'RENT_ADVANCE', connection: 'SIMULATED' },
        422,
      );
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = origNodeEnv;
    }

    // Outside production: create & enable SIMULATED partner
    const sim = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Sim Lender',
          product: 'RENT_ADVANCE',
          connection: 'SIMULATED',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/SIM/01',
          privacyPolicyUrl: 'https://sim.example/privacy',
          lenderName: 'Simulated Credit Ltd',
          costSummary: '0% (simulation)',
          repaymentTerms: '30 days (simulation)',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${sim.id}/enable`, {}, 200, await paStepUp());
    await enableOrgRentAdvance();

    const { tenantId, invoiceId, tenantSession } = await seedTenantWithUnpaidInvoice(owner, {
      phone: '0711223315',
    });
    const ref = (
      await post(
        tenantSession,
        `/tenant/accounts/${tenantId}/partner-offers/referrals`,
        { invoiceId },
        201,
      )
    ).data;
    expect(ref.status).toBe('PENDING');

    // Run 1: PENDING -> SENT (no network call)
    await jobService.runDue();
    expect(transport.calls.length).toBe(0);
    const afterRun1 = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(afterRun1.status).toBe('SENT');

    // Run 2: SENT -> APPROVED with /simulated-partner/<id> link
    await jobService.runDue();
    const afterRun2 = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(afterRun2.status).toBe('APPROVED');
    expect(afterRun2.partnerLink).toContain(`/simulated-partner/${ref.id}`);
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------

  /**
   * Holds the referral's row lock, starts `request`, waits until it blocks on that lock, then
   * applies `change` (another writer) and commits, so `request` resumes on a row it read stale.
   */
  async function raceAgainstRowLock<T>(
    referralId: string,
    request: () => Promise<T>,
    change: string,
  ): Promise<T> {
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    const holder = t.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "referrals" WHERE id = ${referralId}::uuid FOR UPDATE`;
        locked();
        await released;
        await tx.$executeRawUnsafe(change, referralId);
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const pending = request();
    for (let i = 0; i < 200; i++) {
      const [{ n }] = await t.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (n > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    release();
    await holder;
    return pending;
  }

  const createReferral = async (s: {
    tenantId: string;
    invoiceId: string;
    tenantSession: Session;
  }) =>
    (
      await post(
        s.tenantSession,
        `/tenant/accounts/${s.tenantId}/partner-offers/referrals`,
        { invoiceId: s.invoiceId },
        201,
      )
    ).data as { id: string; consentId: string };

  const withdraw = (
    s: { tenantId: string; tenantSession: Session },
    consentId: string,
    status = 200,
  ) =>
    post(
      s.tenantSession,
      `/tenant/accounts/${s.tenantId}/consents/${consentId}/withdraw`,
      {},
      status,
    );

  it('14. review: a send recorded mid-withdrawal still queues the notice; a decision never overwrites a withdrawal', async () => {
    const { apiKey } = await createAndEnableApiPartner();
    await enableOrgRentAdvance();

    // The job records the 2xx after the withdrawal read the referral as unsent.
    const a = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223316' });
    const refA = await createReferral(a);
    await raceAgainstRowLock(
      refA.id,
      () => withdraw(a, refA.consentId),
      `UPDATE "referrals" SET status = 'SENT', "sentAt" = now(), "statusAt" = now()
       WHERE id = $1::uuid AND status = 'PENDING'`,
    );
    const rowA = await t.prisma.referral.findUniqueOrThrow({ where: { id: refA.id } });
    expect(rowA.status).toBe('WITHDRAWN');
    expect(rowA.sentAt).not.toBeNull();
    expect(rowA.withdrawalNoticeStatus).toBe('PENDING');

    // The tenant withdraws after the partner read the referral as SENT.
    const b = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223317' });
    const refB = await createReferral(b);
    await jobService.runDue();
    const res = await raceAgainstRowLock(
      refB.id,
      async () =>
        t
          .http()
          .post(`/api/partners/v1/referrals/${refB.id}/status`)
          .set('Authorization', `Bearer ${apiKey}`)
          .send({ status: 'APPROVED', link: 'https://mrent.example/accept/B' }),
      `UPDATE "referrals" SET status = 'WITHDRAWN', "statusAt" = now() WHERE id = $1::uuid`,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REFERRAL_WITHDRAWN');
    const rowB = await t.prisma.referral.findUniqueOrThrow({ where: { id: refB.id } });
    expect(rowB.status).toBe('WITHDRAWN');
    expect(rowB.partnerLink).toBeNull();
  });

  it('15. review: withdrawing after an API partner decided keeps the decision and still notifies the partner', async () => {
    const { apiKey } = await createAndEnableApiPartner();
    await enableOrgRentAdvance();
    const c = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223318' });
    const ref = await createReferral(c);
    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'DECLINED' })
      .expect(200);

    await withdraw(c, ref.consentId);
    transport.reset();
    await jobService.runDue();

    const row = await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } });
    expect(row.status).toBe('DECLINED');
    expect(row.withdrawalNoticeStatus).toBe('SENT');
    expect(transport.calls.map((x) => x.event)).toEqual(['referral.consent_withdrawn']);
    expect(JSON.parse(transport.calls[0].body.toString('utf8'))).toEqual({
      type: 'referral.consent_withdrawn',
      id: ref.id,
    });
  });

  it('16. review: no download after withdrawal, no stripping an enabled partner, no offers in a closed organisation', async () => {
    const manual = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Manual Sacco',
          product: 'RENT_ADVANCE',
          connection: 'MANUAL',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/MANUAL/2',
          privacyPolicyUrl: 'https://sacco.example/privacy',
          lenderName: 'Manual Sacco Ltd',
          costSummary: '4% flat fee',
          repaymentTerms: '30 days',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${manual.id}/enable`, {}, 200, await paStepUp());
    await enableOrgRentAdvance();

    // A withdrawn referral's details are never downloaded.
    const d = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223319' });
    const ref = await createReferral(d);
    await withdraw(d, ref.consentId);
    const dl = await post(
      pa,
      `/platform/partners/referrals/${ref.id}/download`,
      {},
      409,
      await paStepUp(),
    );
    expect(dl.error.code).toBe('REFERRAL_WITHDRAWN');
    expect(await t.prisma.auditLog.count({ where: { action: 'platform.referral.download' } })).toBe(
      0,
    );

    // An enabled partner can't lose what enabling required.
    await patch(pa, `/platform/partners/${manual.id}`, { licenceNumber: '' }, 422);
    await patch(pa, `/platform/partners/${manual.id}`, { costSummary: '' }, 422);
    const row = await t.prisma.financialPartner.findUniqueOrThrow({ where: { id: manual.id } });
    expect(row.licenceNumber).toBe('CBK/DCP/MANUAL/2');
    expect(row.costSummary).toBe('4% flat fee');

    // A closed organisation's tenant gets nothing, as on the other tenant routes.
    await t.prisma.organization.update({ where: { id: ownerOrgId }, data: { status: 'CLOSED' } });
    await get(d.tenantSession, `/tenant/accounts/${d.tenantId}/partner-offers`, 404);
    await post(
      d.tenantSession,
      `/tenant/accounts/${d.tenantId}/partner-offers/referrals`,
      { invoiceId: d.invoiceId },
      404,
    );
  });

  it('17. review: guards the earlier tests left open', async () => {
    const { partnerId, apiKey } = await createAndEnableApiPartner();
    const paSu = await paStepUp();

    // An organisation can't turn on a product with no enabled partner.
    await post(pa, `/platform/partners/${partnerId}/disable`, {}, 403);
    await post(pa, `/platform/partners/${partnerId}/disable`, {}, 200, paSu);
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      422,
      await ownerStepUp(),
    );
    // A disabled partner's key no longer works.
    await t
      .http()
      .get(`/api/partners/v1/referrals/${partnerId}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(401);
    await post(pa, `/platform/partners/${partnerId}/enable`, {}, 200, paSu);
    await enableOrgRentAdvance();

    // The partner's endpoint must pass the outgoing-URL guard.
    await patch(
      pa,
      `/platform/partners/${partnerId}`,
      { endpointUrl: 'http://mrent.example/hook' },
      422,
    );

    // An invoice with an open referral is no longer offered.
    const e = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223320' });
    const before = await get(e.tenantSession, `/tenant/accounts/${e.tenantId}/partner-offers`);
    expect(
      before.data.offer.eligibleInvoices.map((i: { invoiceId: string }) => i.invoiceId),
    ).toEqual([e.invoiceId]);
    const ref = await createReferral(e);
    const after = await get(e.tenantSession, `/tenant/accounts/${e.tenantId}/partner-offers`);
    expect(after.data.offer.eligibleInvoices).toEqual([]);

    // Another API partner can't decide on this partner's referral.
    await jobService.runDue();
    await post(pa, `/platform/partners/${partnerId}/disable`, {}, 200, paSu);
    await t.prisma.rateLimitBucket.deleteMany(); // the step-up codes above used up the OTP limit
    const second = await createAndEnableApiPartner();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${ref.id}/status`)
      .set('Authorization', `Bearer ${second.apiKey}`)
      .send({ status: 'APPROVED' })
      .expect(404);

    // "Agree" re-checks eligibility: an offer the organisation turned off meanwhile is refused.
    const f = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223321' });
    const preview = await get(
      f.tenantSession,
      `/tenant/accounts/${f.tenantId}/partner-offers/preview?invoiceId=${f.invoiceId}`,
    );
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: false },
      200,
      await ownerStepUp(),
    );
    const refused = await post(
      f.tenantSession,
      `/tenant/accounts/${f.tenantId}/partner-offers/referrals`,
      { invoiceId: f.invoiceId, expectedAmountDueMinor: preview.data.data.amountDueMinor },
      409,
    );
    expect(refused.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // A SENT referral to an API partner is never auto-approved by the simulation pass.
    await jobService.runDue();
    await jobService.runDue();
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } })).status).toBe(
      'SENT',
    );
  });

  it('18. review: no simulated partner is enabled or approved in production', async () => {
    const sim = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Sim Lender',
          product: 'RENT_ADVANCE',
          connection: 'SIMULATED',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/SIM/02',
          privacyPolicyUrl: 'https://sim.example/privacy',
          lenderName: 'Simulated Credit Ltd',
          costSummary: '0% (simulation)',
          repaymentTerms: '30 days (simulation)',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
        },
        201,
      )
    ).data;
    const env = t.app.get<Env>(ENV);
    const origNodeEnv = env.NODE_ENV;
    const asProduction = async (fn: () => Promise<unknown>) => {
      (env as { NODE_ENV: string }).NODE_ENV = 'production';
      try {
        await fn();
      } finally {
        (env as { NODE_ENV: string }).NODE_ENV = origNodeEnv;
      }
    };

    const su = await paStepUp();
    await asProduction(() => post(pa, `/platform/partners/${sim.id}/enable`, {}, 422, su));
    await post(pa, `/platform/partners/${sim.id}/enable`, {}, 200, await paStepUp());
    await enableOrgRentAdvance();
    const g = await seedTenantWithUnpaidInvoice(owner, { phone: '0711223322' });
    const ref = await createReferral(g);
    await jobService.runDue();
    await asProduction(() => jobService.runDue());
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: ref.id } })).status).toBe(
      'SENT',
    );
  });
});

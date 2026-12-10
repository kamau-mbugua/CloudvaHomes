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
import { DarajaClient, type StkQueryResult } from '../src/modules/mpesa/daraja.client.js';
import { PartnerReferralsJobService } from '../src/modules/partners/partner-referrals-job.service.js';
import { simulatedPaymentReference } from '../src/modules/partners/partners.rules.js';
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
const PA_EMAIL = 'partners2-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const OWNER_PHONE = '+254728200001';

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
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P2' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: 'Pending' });
  }
  registerC2b() {
    return Promise.resolve();
  }
}

describe('Phase 23, slice 2 — Partner payments and commission (e2e)', () => {
  const transport = new FakeWebhookTransport();
  const fakeDaraja = new FakeDaraja();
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
  const post = req('post');
  const put = req('put');
  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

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

  async function seedTenantWithHome(
    s: Session,
    opts: {
      phone: string;
      rent?: number;
      withPaybill?: boolean;
      withBank?: boolean;
      withTill?: boolean;
      darajaPaybill?: boolean;
    },
  ) {
    const rent = opts.rent ?? KES(25_000);
    const code = `P${Math.floor(Math.random() * 900 + 100)}`;
    const prop = (
      await post(s, '/properties', { name: `Kilimani ${code}`, code, county: 'Nairobi' }, 201)
    ).data;
    const unit = (
      await post(s, '/units', { propertyId: prop.id, number: 'A1', rentAmount: rent }, 201)
    ).data;

    let paybillChannelId: string | null = null;
    let c2bToken: string | null = null;
    const su = s === owner ? await ownerStepUp() : {};

    if (opts.withPaybill !== false) {
      const ch = (
        await post(
          s,
          '/payment-channels',
          {
            kind: 'MPESA_PAYBILL',
            name: `Paybill ${code}`,
            shortcode: '522522',
            propertyIds: [prop.id],
          },
          201,
          su,
        )
      ).data;
      paybillChannelId = ch.id;
      if (opts.darajaPaybill) {
        const cfg = (
          await put(
            s,
            `/payment-channels/${ch.id}/daraja`,
            {
              environment: 'SANDBOX',
              consumerKey: 'test-consumer-key',
              consumerSecret: 'test-consumer-secret',
              passkey: 'test-passkey',
            },
            200,
            su,
          )
        ).data;
        c2bToken = /hooks\/pay\/([^/]+)\//.exec(cfg.daraja.callbackUrls.stk)![1]!;
      }
    }
    if (opts.withBank) {
      await post(
        s,
        '/payment-channels',
        {
          kind: 'BANK_ACCOUNT',
          name: `KCB ${code}`,
          bankName: 'KCB',
          accountNumber: '1234567890',
          accountName: 'Kilimani Homes Ltd',
          propertyIds: [prop.id],
        },
        201,
        su,
      );
    }
    if (opts.withTill) {
      await post(
        s,
        '/payment-channels',
        {
          kind: 'MPESA_TILL',
          name: `Till ${code}`,
          shortcode: '889900',
          propertyIds: [prop.id],
        },
        201,
        su,
      );
    }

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
            idNumber: opts.phone.slice(-8),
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
      propertyId: prop.id as string,
      tenantId: tenancy.tenant.id as string,
      tenantCode: tenancy.tenant.code as string,
      invoiceId: invoices[0].id as string,
      paybillChannelId,
      c2bToken,
      tenantSession,
    };
  }

  async function createAndEnablePartner(opts?: {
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
          name: opts?.name ?? 'M-Rent Credit',
          product: 'RENT_ADVANCE',
          connection,
          revenueShareBps: opts?.revenueShareBps ?? 150,
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/2026/002',
          privacyPolicyUrl: 'https://mrent.example/privacy',
          lenderName: opts?.name ?? 'M-Rent Credit Ltd',
          costSummary: '5% facilitation fee',
          repaymentTerms: 'Repay in 30 days',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
          ...(connection === 'API' ? { endpointUrl: 'https://mrent.example/webhooks/kodihq' } : {}),
        },
        201,
      )
    ).data;

    let apiKey = '';
    if (connection === 'API') {
      await post(pa, `/platform/partners/${created.id}/signing-secret`, {}, 200, await paStepUp());
      apiKey = (
        await post(pa, `/platform/partners/${created.id}/inbound-key`, {}, 200, await paStepUp())
      ).data.apiKey;
    }
    await post(pa, `/platform/partners/${created.id}/enable`, {}, 200, await paStepUp());
    return { partnerId: created.id as string, apiKey };
  }

  async function enableOrgRentAdvance() {
    await put(
      owner,
      '/organization/financial-products',
      { product: 'RENT_ADVANCE', enabled: true },
      200,
      await ownerStepUp(),
    );
  }

  async function createApprovedApiReferral(
    apiKey: string,
    tenant: { tenantId: string; invoiceId: string; tenantSession: Session },
  ) {
    const created = (
      await post(
        tenant.tenantSession,
        `/tenant/accounts/${tenant.tenantId}/partner-offers/referrals`,
        { invoiceId: tenant.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data;
    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        status: 'APPROVED',
        reference: 'MR-APP-1',
        link: 'https://mrent.example/continue/MR-APP-1',
      })
      .expect(200);
    return created.id as string;
  }

  beforeAll(async () => {
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    process.env.PUBLIC_API_URL = 'https://api.example.invalid';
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
    delete process.env.MPESA_CALLBACK_IPS;
    delete process.env.PUBLIC_API_URL;
    await t?.close();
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
      ownerEmail: 'owner-p2@hodi.invalid',
      ownerPhone: OWNER_PHONE,
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
  });

  // -------------------------------------------------------------------------
  // Test 6: Referral payTo, preview, V2 consent, till-only hides offer
  // -------------------------------------------------------------------------
  it('6. referral data includes payTo for home channels only, preview lists it, consent is V2, till-only hides offer', async () => {
    await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    // Another property with its own paybill — must NOT appear in tenant A's payTo
    const otherProp = (
      await post(owner, '/properties', { name: 'Westlands', code: 'WST', county: 'Nairobi' }, 201)
    ).data;
    await post(
      owner,
      '/payment-channels',
      {
        kind: 'MPESA_PAYBILL',
        name: 'Westlands Paybill',
        shortcode: '999000',
        propertyIds: [otherProp.id],
      },
      201,
      await ownerStepUp(),
    );

    const a = await seedTenantWithHome(owner, {
      phone: '0712000006',
      withPaybill: true,
      withBank: true,
      withTill: true,
    });

    const preview = (
      await get(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/preview?invoiceId=${a.invoiceId}&product=RENT_ADVANCE`,
      )
    ).data;
    expect(preview.consent.version).toBe('RENT_ADVANCE_CONSENT_V2');
    expect(preview.data.payTo).toEqual([
      { kind: 'MPESA_PAYBILL', paybill: '522522', account: a.tenantCode },
      {
        kind: 'BANK_ACCOUNT',
        bankName: 'KCB',
        accountNumber: '1234567890',
        accountName: 'Kilimani Homes Ltd',
        reference: a.tenantCode,
      },
    ]);

    await post(
      a.tenantSession,
      `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
      { invoiceId: a.invoiceId, product: 'RENT_ADVANCE' },
      201,
    );
    await jobService.runDue();
    const sentBody = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(sentBody.data.payTo).toEqual(preview.data.payTo);

    const consents = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/consents`)).data;
    expect(consents[0].textVersion).toBe('RENT_ADVANCE_CONSENT_V2');

    // Home with ONLY a till sees no offer
    const tillOnly = await seedTenantWithHome(owner, {
      phone: '0712000066',
      withPaybill: false,
      withBank: false,
      withTill: true,
    });
    const offers = (
      await get(tillOnly.tenantSession, `/tenant/accounts/${tillOnly.tenantId}/partner-offers`)
    ).data;
    expect(offers.offers[0].eligibleInvoices).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Test 7: Paid before report (C2B payment arrives -> partner reports -> links immediately)
  // -------------------------------------------------------------------------
  it('7. paid before report: C2B paybill payment arrives, report links immediately and tenant card shows receipt number', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API', revenueShareBps: 150 });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, {
      phone: '0712000007',
      rent: KES(25_000),
      withPaybill: true,
      darajaPaybill: true,
    });
    const refId = await createApprovedApiReferral(apiKey, tenant);

    // Partner pays via M-Pesa C2B to the paybill using the tenant's account code
    await t
      .http()
      .post(`/api/v1/hooks/pay/${tenant.c2bToken}/c2b/confirm`)
      .send({
        TransactionType: 'Pay Bill',
        TransID: 'SJR4XK2L9P',
        TransTime: `${TODAY.replace(/-/g, '')}101500`,
        TransAmount: '25000.00',
        BusinessShortCode: '522522',
        BillRefNumber: tenant.tenantCode,
        MSISDN: '2547 ***** 999',
        FirstName: 'M-RENT',
      })
      .expect(200);

    // Partner reports the payment
    const report = await t
      .http()
      .post(`/api/partners/v1/referrals/${refId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        amount: KES(25_000),
        reference: 'sjr4xk2l9p',
        paidAt: TODAY,
      })
      .expect(200);

    expect(report.body.data.status).toBe('PAID');
    expect(report.body.data.received).toBe(true);
    expect(report.body.data.commission).toEqual({ amount: 37_500, source: 'REVENUE_SHARE' });

    // Partner GET shows payment, commission, received: true — never receipt number
    const partnerGet = await t
      .http()
      .get(`/api/partners/v1/referrals/${refId}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(200);
    expect(partnerGet.body.data.received).toBe(true);
    expect(partnerGet.body.data.payment.reference).toBe('SJR4XK2L9P');
    expect(partnerGet.body.data.receiptNumber).toBeUndefined();

    // Tenant's card shows the linked receipt number
    const offers = (
      await get(tenant.tenantSession, `/tenant/accounts/${tenant.tenantId}/partner-offers`)
    ).data;
    const card = offers.referrals.find((r: { id: string }) => r.id === refId);
    expect(card.status).toBe('PAID');
    expect(card.receiptNumber).toMatch(/^RCT-/);
  });

  // -------------------------------------------------------------------------
  // Test 8: Reported before payment -> unlinked -> payment arrives -> job links once
  // -------------------------------------------------------------------------
  it('8. reported before payment: card shows unlinked paid, payment arrives, job links it once under concurrency', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, { phone: '0712000008', rent: KES(20_000) });
    const refId = await createApprovedApiReferral(apiKey, tenant);

    const report = await t
      .http()
      .post(`/api/partners/v1/referrals/${refId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(20_000), reference: 'MPESA88899', paidAt: TODAY })
      .expect(200);
    expect(report.body.data.received).toBe(false);

    // Tenant card shows paid without receipt yet
    let offers = (
      await get(tenant.tenantSession, `/tenant/accounts/${tenant.tenantId}/partner-offers`)
    ).data;
    expect(offers.referrals[0].status).toBe('PAID');
    expect(offers.referrals[0].receiptNumber).toBeNull();
    expect(offers.referrals[0].paymentAmount).toBe(KES(20_000));

    // Payment arrives
    await post(
      owner,
      '/payments',
      {
        tenantId: tenant.tenantId,
        channelId: tenant.paybillChannelId,
        amount: KES(20_000),
        receivedAt: TODAY,
        reference: 'MPESA88899',
      },
      201,
    );

    // Two concurrent job runs link it once
    const [r1, r2] = await Promise.all([jobService.runDue(), jobService.runDue()]);
    expect(r1.paymentsLinked + r2.paymentsLinked).toBe(1);

    offers = (await get(tenant.tenantSession, `/tenant/accounts/${tenant.tenantId}/partner-offers`))
      .data;
    expect(offers.referrals[0].receiptNumber).toMatch(/^RCT-/);
  });

  // -------------------------------------------------------------------------
  // Test 9: Report rules (409, 422, idempotent 200, 404, PAID final)
  // -------------------------------------------------------------------------
  it('9. report rules: wrong status 409, > amountDue 422, future date 422, repeat 200, different ref 409, wrong partner 404, PAID final', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    // A: SENT referral -> 409 REFERRAL_NOT_APPROVED
    const a = await seedTenantWithHome(owner, { phone: '0712000009', rent: KES(25_000) });
    const refSent = (
      await post(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
        { invoiceId: a.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data.id as string;
    await jobService.runDue();
    const resSent = await t
      .http()
      .post(`/api/partners/v1/referrals/${refSent}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123456', paidAt: TODAY })
      .expect(409);
    expect(resSent.body.error.code).toBe('REFERRAL_NOT_APPROVED');

    // Decline it -> still 409 REFERRAL_NOT_APPROVED
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refSent}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'DECLINED' })
      .expect(200);
    const resDeclined = await t
      .http()
      .post(`/api/partners/v1/referrals/${refSent}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123456', paidAt: TODAY })
      .expect(409);
    expect(resDeclined.body.error.code).toBe('REFERRAL_NOT_APPROVED');

    // B: Withdrawn referral -> 409 REFERRAL_NOT_APPROVED
    const b = await seedTenantWithHome(owner, { phone: '0712000019', rent: KES(25_000) });
    const refB = (
      await post(
        b.tenantSession,
        `/tenant/accounts/${b.tenantId}/partner-offers/referrals`,
        { invoiceId: b.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data;
    await post(
      b.tenantSession,
      `/tenant/accounts/${b.tenantId}/consents/${refB.consentId}/withdraw`,
      {},
      200,
    );
    const resWithdrawn = await t
      .http()
      .post(`/api/partners/v1/referrals/${refB.id}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123457', paidAt: TODAY })
      .expect(409);
    expect(resWithdrawn.body.error.code).toBe('REFERRAL_NOT_APPROVED');

    // C: Approved referral validation + idempotency + conflict + final PAID
    const c = await seedTenantWithHome(owner, { phone: '0712000029', rent: KES(25_000) });
    const refC = await createApprovedApiReferral(apiKey, c);

    // > amountDue -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_001), reference: 'REF123458', paidAt: TODAY })
      .expect(422);

    // Future paidAt -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123458', paidAt: '2099-01-01' })
      .expect(422);

    // Valid report -> 200
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123458', paidAt: TODAY })
      .expect(200);

    // Identical repeat -> 200 no-op
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'ref123458', paidAt: TODAY })
      .expect(200);

    // Different reference -> 409 PAYMENT_ALREADY_REPORTED
    const resDiff = await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'DIFFREF99', paidAt: TODAY })
      .expect(409);
    expect(resDiff.body.error.code).toBe('PAYMENT_ALREADY_REPORTED');

    // Status endpoint cannot move a PAID referral
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'EXPIRED' })
      .expect(422);

    // Another partner's referral -> 404
    // Disable first partner, create and enable second partner
    const partnersList = (await get(pa, '/platform/partners')).data;
    await post(pa, `/platform/partners/${partnersList[0].id}/disable`, {}, 200, await paStepUp());
    const p2 = await createAndEnablePartner({ connection: 'API', name: 'Other Lender' });
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${p2.apiKey}`)
      .send({ amount: KES(25_000), reference: 'REF123458', paidAt: TODAY })
      .expect(404);
  });

  // -------------------------------------------------------------------------
  // Test 10: No link (wrong tenant, wrong amount, reversed, 1-to-1, 3-day Not received)
  // -------------------------------------------------------------------------
  it('10. no link on wrong tenant/amount/reversed, one payment never links twice, 3+ days shows Not received', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    const a = await seedTenantWithHome(owner, { phone: '0712000010', rent: KES(25_000) });
    const b = await seedTenantWithHome(owner, { phone: '0712000011', rent: KES(25_000) });
    const refA = await createApprovedApiReferral(apiKey, a);

    // Wrong tenant payment with same reference and amount
    await post(
      owner,
      '/payments',
      {
        tenantId: b.tenantId,
        channelId: b.paybillChannelId,
        amount: KES(25_000),
        receivedAt: TODAY,
        reference: 'NOLINK001',
      },
      201,
    );

    // Wrong amount payment on tenant A
    await post(
      owner,
      '/payments',
      {
        tenantId: a.tenantId,
        channelId: a.paybillChannelId,
        amount: KES(24_000),
        receivedAt: TODAY,
        reference: 'NOLINK002',
      },
      201,
    );

    // Reversed payment on tenant A
    const revPay = (
      await post(
        owner,
        '/payments',
        {
          tenantId: a.tenantId,
          channelId: a.paybillChannelId,
          amount: KES(25_000),
          receivedAt: TODAY,
          reference: 'NOLINK003',
        },
        201,
      )
    ).data;
    await post(
      owner,
      `/payments/${revPay.id}/reverse`,
      { reason: 'Duplicate' },
      200,
      await ownerStepUp(),
    );

    // Report with NOLINK001 -> does not link (wrong tenant)
    const rA = await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'NOLINK001', paidAt: TODAY })
      .expect(200);
    expect(rA.body.data.received).toBe(false);

    // Age paymentReportedAt by 4 days -> superadmin list shows notReceivedDays >= 4
    await t.prisma.referral.update({
      where: { id: refA },
      data: { paymentReportedAt: new Date(Date.now() - 4 * 86_400_000) },
    });
    const adminList = (await get(pa, '/platform/partners/referrals')).data;
    const rowA = adminList.find((r: { id: string }) => r.id === refA);
    expect(rowA.paymentReceived).toBe(false);
    expect(rowA.notReceivedDays).toBeGreaterThanOrEqual(4);

    // One payment never links to two referrals; reversed linked payment shows paymentReversed: true
    const c = await seedTenantWithHome(owner, { phone: '0712000012', rent: KES(25_000) });
    const refC = await createApprovedApiReferral(apiKey, c);
    const payC = (
      await post(
        owner,
        '/payments',
        {
          tenantId: c.tenantId,
          channelId: c.paybillChannelId,
          amount: KES(25_000),
          receivedAt: TODAY,
          reference: 'UNIQUEPAY1',
        },
        201,
      )
    ).data;
    const rC = await t
      .http()
      .post(`/api/partners/v1/referrals/${refC}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'UNIQUEPAY1', paidAt: TODAY })
      .expect(200);
    expect(rC.body.data.received).toBe(true);

    // Reverse linked payment -> link stays, superadmin sees paymentReversed: true
    await post(
      owner,
      `/payments/${payC.id}/reverse`,
      { reason: 'Bank reversal' },
      200,
      await ownerStepUp(),
    );
    const adminListAfter = (await get(pa, '/platform/partners/referrals')).data;
    const rowC = adminListAfter.find((r: { id: string }) => r.id === refC);
    expect(rowC.paymentReceived).toBe(true);
    expect(rowC.paymentReversed).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Test 11: Manual partner "Record payment" (step-up, audited, links like API)
  // -------------------------------------------------------------------------
  it('11. manual partner: Record payment requires step-up, is audited, and links like the API', async () => {
    await createAndEnablePartner({
      connection: 'MANUAL',
      name: 'Manual Lender',
      revenueShareBps: 200,
    });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, { phone: '0712000011', rent: KES(30_000) });
    const ref = (
      await post(
        tenant.tenantSession,
        `/tenant/accounts/${tenant.tenantId}/partner-offers/referrals`,
        { invoiceId: tenant.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data;

    await post(pa, `/platform/partners/referrals/${ref.id}/download`, {}, 200, await paStepUp());
    await post(pa, `/platform/partners/referrals/${ref.id}/outcome`, {
      status: 'APPROVED',
      reference: 'MAN-1',
    });

    // Payment arrives
    await post(
      owner,
      '/payments',
      {
        tenantId: tenant.tenantId,
        channelId: tenant.paybillChannelId,
        amount: KES(30_000),
        receivedAt: TODAY,
        reference: 'MANPAY001',
      },
      201,
    );

    // Without step-up -> 403
    await post(
      pa,
      `/platform/partners/referrals/${ref.id}/payment`,
      { amount: KES(30_000), reference: 'MANPAY001', paidAt: TODAY },
      403,
    );

    // With step-up -> 200, linked, audited
    const recorded = (
      await post(
        pa,
        `/platform/partners/referrals/${ref.id}/payment`,
        { amount: KES(30_000), reference: 'MANPAY001', paidAt: TODAY },
        200,
        await paStepUp(),
      )
    ).data;
    expect(recorded.status).toBe('PAID');
    expect(recorded.received).toBe(true);
    expect(recorded.commission).toEqual({ amount: 60_000, source: 'REVENUE_SHARE' });

    const audit = await t.prisma.auditLog.findFirst({
      where: { action: 'platform.referral.payment', entityId: ref.id },
    });
    expect(audit).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // Test 12: Commission report (reported & revenue-share, CSV, >24m 422, non-superadmin 403)
  // -------------------------------------------------------------------------
  it('12. commission report: reported and revenue-share split, CSV download, >24 months 422, non-superadmin 403', async () => {
    const { apiKey } = await createAndEnablePartner({
      connection: 'API',
      name: 'Comm Lender',
      revenueShareBps: 200,
    });
    await enableOrgRentAdvance();

    const a = await seedTenantWithHome(owner, { phone: '0712000112', rent: KES(25_000) });
    const b = await seedTenantWithHome(owner, { phone: '0712000212', rent: KES(20_000) });
    const refA = await createApprovedApiReferral(apiKey, a);
    const refB = await createApprovedApiReferral(apiKey, b);

    // Link payment for A only
    await post(
      owner,
      '/payments',
      {
        tenantId: a.tenantId,
        channelId: a.paybillChannelId,
        amount: KES(25_000),
        receivedAt: TODAY,
        reference: 'COMMREF01',
      },
      201,
    );

    // A: revenue share (200 bps of 25,000 KES = 500 KES = 50_000 minor)
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'COMMREF01', paidAt: TODAY })
      .expect(200);

    // B: reported commission (350 KES = 35_000 minor), unlinked
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refB}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({
        amount: KES(20_000),
        reference: 'COMMREF02',
        paidAt: TODAY,
        commission: KES(350),
      })
      .expect(200);

    const month = TODAY.slice(0, 7);
    const rep = (await get(pa, `/platform/partners/commission?from=${month}&to=${month}`)).data;
    expect(rep.rows).toHaveLength(1);
    expect(rep.rows[0]).toMatchObject({
      partnerName: 'Comm Lender',
      month,
      referralsPaid: 2,
      amountReported: KES(45_000),
      amountReceived: KES(25_000),
      commissionReported: KES(350),
      commissionRevenueShare: KES(500),
      commissionTotal: KES(850),
    });

    // CSV download
    const csvRes = await t
      .http()
      .get(`/api/v1/platform/partners/commission?from=${month}&to=${month}&format=csv`)
      .set(auth(pa))
      .expect(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('Comm Lender');
    expect(csvRes.text).toContain('850.00');

    // > 24 months -> 422
    await get(pa, '/platform/partners/commission?from=2024-01&to=2026-01', 422);

    // Non-superadmin -> 403
    await get(owner, `/platform/partners/commission?from=${month}&to=${month}`, 403);
  });

  // -------------------------------------------------------------------------
  // Test 13: Organisation sees an ordinary payment (payment, receipt, statement, webhook, public API)
  // -------------------------------------------------------------------------
  it('13. organisation sees an ordinary payment everywhere and cannot reach referrals', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, { phone: '0712000013', rent: KES(25_000) });
    const refId = await createApprovedApiReferral(apiKey, tenant);

    const pay = (
      await post(
        owner,
        '/payments',
        {
          tenantId: tenant.tenantId,
          channelId: tenant.paybillChannelId,
          amount: KES(25_000),
          receivedAt: TODAY,
          reference: 'ORDPAY001',
        },
        201,
      )
    ).data;

    await t
      .http()
      .post(`/api/partners/v1/referrals/${refId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'ORDPAY001', paidAt: TODAY })
      .expect(200);

    const checkNoPartnerLeak = (obj: unknown) => {
      const s = JSON.stringify(obj).toLowerCase();
      expect(s).not.toContain('referral');
      expect(s).not.toContain('partner');
      expect(s).not.toContain('commission');
      expect(s).not.toContain('m-rent');
    };

    // Payment detail & receipt PDF
    const payDetail = (await get(owner, `/payments/${pay.id}`)).data;
    checkNoPartnerLeak(payDetail);

    const receiptPdf = await t
      .http()
      .get(`/api/v1/payments/${pay.id}/receipt`)
      .set(auth(owner))
      .expect(200);
    expect(receiptPdf.headers['content-type']).toContain('application/pdf');
    checkNoPartnerLeak(receiptPdf.body.toString('latin1'));

    // Tenant statement
    const stmt = (await get(owner, `/tenants/${tenant.tenantId}/statement`)).data;
    checkNoPartnerLeak(stmt);

    // payment.received webhook outbox event
    const outboxEvent = await t.prisma.outboxEvent.findFirst({
      where: { orgId: ownerOrgId, type: 'payment.received' },
    });
    if (outboxEvent) {
      checkNoPartnerLeak(outboxEvent.payload);
    }

    // Public API payment
    const apiKeyRes = (
      await post(
        owner,
        '/api-keys',
        { name: 'Read Payments', scopes: ['payments:view'] },
        201,
        await ownerStepUp(),
      )
    ).data;
    const pubPay = await t
      .http()
      .get('/api/public/v1/payments')
      .set('Authorization', `Bearer ${apiKeyRes.secret}`)
      .expect(200);
    checkNoPartnerLeak(pubPay.body);

    // Org staff still cannot reach referrals
    const staff = await addMember(t, owner, {
      email: 'staff-p2@hodi.invalid',
      phone: '+254728200099',
      role: 'MANAGER',
    });
    await get(staff, '/platform/partners/referrals', 403);
  });

  // -------------------------------------------------------------------------
  // Test 14: After payment (second referral refused; withdrawal keeps PAID + notifies partner)
  // -------------------------------------------------------------------------
  it('14. after payment: second referral for same invoice refused; withdrawing consent keeps PAID and notifies partner', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, { phone: '0712000014', rent: KES(25_000) });
    const created = (
      await post(
        tenant.tenantSession,
        `/tenant/accounts/${tenant.tenantId}/partner-offers/referrals`,
        { invoiceId: tenant.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data;
    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', reference: 'APP-14' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(25_000), reference: 'PAID14001', paidAt: TODAY })
      .expect(200);

    // Second referral for same invoice -> 409 OFFER_NO_LONGER_AVAILABLE
    const dup = await post(
      tenant.tenantSession,
      `/tenant/accounts/${tenant.tenantId}/partner-offers/referrals`,
      { invoiceId: tenant.invoiceId, product: 'RENT_ADVANCE' },
      409,
    );
    expect(dup.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');

    // Withdraw consent -> referral stays PAID and partner receives referral.consent_withdrawn
    transport.reset();
    await post(
      tenant.tenantSession,
      `/tenant/accounts/${tenant.tenantId}/consents/${created.consentId}/withdraw`,
      {},
      200,
    );
    await jobService.runDue();

    const partnerGet = await t
      .http()
      .get(`/api/partners/v1/referrals/${created.id}`)
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(200);
    expect(partnerGet.body.data.status).toBe('PAID');

    expect(transport.calls).toHaveLength(1);
    const notice = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(notice).toEqual({ type: 'referral.consent_withdrawn', id: created.id });
  });

  // -------------------------------------------------------------------------
  // Test 15: Simulated partner (run after approval reports SIM- payment; recording payment links it)
  // -------------------------------------------------------------------------
  it('15. simulated partner: run after approval reports SIM- payment, and recording a payment with that reference links it', async () => {
    await createAndEnablePartner({
      connection: 'SIMULATED',
      name: 'Sim Lender',
      revenueShareBps: 0,
    });
    await enableOrgRentAdvance();

    const tenant = await seedTenantWithHome(owner, { phone: '0712000015', rent: KES(25_000) });
    const created = (
      await post(
        tenant.tenantSession,
        `/tenant/accounts/${tenant.tenantId}/partner-offers/referrals`,
        { invoiceId: tenant.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data;

    // Run 1: PENDING -> SENT
    await jobService.runDue();
    let ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    expect(ref.status).toBe('SENT');

    // Run 2: SENT -> APPROVED (not PAID on the same run!)
    await jobService.runDue();
    ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    expect(ref.status).toBe('APPROVED');

    // Run 3: APPROVED -> PAID with SIM-<last 8 chars>, 0 commission, unlinked
    await jobService.runDue();
    ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    const expectedSimRef = simulatedPaymentReference(created.id);
    expect(ref.status).toBe('PAID');
    expect(ref.paymentReference).toBe(expectedSimRef);
    expect(ref.commissionAmount).toBe(0n);
    expect(ref.paymentId).toBeNull();

    // Recording a payment with that reference links on next job run
    await post(
      owner,
      '/payments',
      {
        tenantId: tenant.tenantId,
        channelId: tenant.paybillChannelId,
        amount: KES(25_000),
        receivedAt: TODAY,
        reference: expectedSimRef,
      },
      201,
    );
    await jobService.runDue();
    ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    expect(ref.paymentId).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------
  it('16. review: reports that never match do not starve newer ones in the linking pass', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();
    const tenant = await seedTenantWithHome(owner, { phone: '0712000016', rent: KES(20_000) });
    const refId = await createApprovedApiReferral(apiKey, tenant);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${refId}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(20_000), reference: 'NEWER-PAY-1', paidAt: TODAY })
      .expect(200);

    // A full batch of older reports whose money never arrives.
    await t.prisma.$executeRaw`
      INSERT INTO "referrals" (
        id, "orgId", "tenantId", "partnerId", product, "consentId", "invoiceId", status,
        "payloadEnc", "paymentAmount", "paymentReference", "paymentPaidAt", "paymentReportedAt",
        "statusAt", "createdAt", "updatedAt"
      )
      SELECT gen_random_uuid(), "orgId", "tenantId", "partnerId", product, "consentId",
        gen_random_uuid(), 'PAID', "payloadEnc", "paymentAmount", 'NEVER-' || g, "paymentPaidAt",
        "paymentReportedAt" - interval '1 day', now(), now(), now()
      FROM "referrals", generate_series(1, 50) AS g
      WHERE id = ${refId}::uuid`;

    await post(
      owner,
      '/payments',
      {
        tenantId: tenant.tenantId,
        channelId: tenant.paybillChannelId,
        amount: KES(20_000),
        receivedAt: TODAY,
        reference: 'NEWER-PAY-1',
      },
      201,
    );
    await jobService.runDue();
    await jobService.runDue();

    const ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: refId } });
    expect(ref.paymentId).not.toBeNull();
  });

  it('17. review: report guards, manual-only recording, "Not received" only after 3 days, payTo on preview, no simulated payment in production', async () => {
    const { apiKey, partnerId } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();
    const a = await seedTenantWithHome(owner, { phone: '0712000017', rent: KES(20_000) });
    const refA = await createApprovedApiReferral(apiKey, a);
    const report = (id: string, body: object) =>
      t
        .http()
        .post(`/api/partners/v1/referrals/${id}/payment`)
        .set('Authorization', `Bearer ${apiKey}`)
        .send(body);

    // Paid before the referral existed, or commission above the amount: 422.
    const yesterday = todayInNairobi(new Date(Date.now() - 86_400_000));
    await report(refA, { amount: KES(20_000), reference: 'EARLY-PAY-1', paidAt: yesterday }).expect(
      422,
    );
    await report(refA, {
      amount: KES(20_000),
      reference: 'COMM-PAY-1',
      paidAt: TODAY,
      commission: KES(20_000) + 1,
    }).expect(422);

    // An expiry landing while a report is in flight wins.
    const raced = await raceAgainstRowLock(
      t,
      refA,
      async () => report(refA, { amount: KES(20_000), reference: 'RACE-PAY-1', paidAt: TODAY }),
      `UPDATE "referrals" SET status = 'EXPIRED', "statusAt" = now() WHERE id = $1::uuid`,
    );
    expect(raced.status).toBe(409);
    expect(raced.body.error.code).toBe('REFERRAL_NOT_APPROVED');
    const rowA = await t.prisma.referral.findUniqueOrThrow({ where: { id: refA } });
    expect(rowA.status).toBe('EXPIRED');
    expect(rowA.paymentReference).toBeNull();

    // "Record payment" is for manual partners only.
    const b = await seedTenantWithHome(owner, { phone: '0712000018', rent: KES(20_000) });
    const refB = await createApprovedApiReferral(apiKey, b);
    await post(
      pa,
      `/platform/partners/referrals/${refB}/payment`,
      { amount: KES(20_000), reference: 'MANUAL-ONLY-1', paidAt: TODAY },
      422,
      await paStepUp(),
    );

    // "Not received" shows only from the third day.
    await report(refB, { amount: KES(20_000), reference: 'LATE-PAY-1', paidAt: TODAY }).expect(200);
    await t.prisma.referral.update({
      where: { id: refB },
      data: { paymentReportedAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    const list = (await get(pa, `/platform/partners/referrals?partnerId=${partnerId}`)).data as {
      id: string;
      notReceivedDays: number | null;
    }[];
    expect(list.find((r) => r.id === refB)?.notReceivedDays).toBeNull();

    // The preview and "Agree" need somewhere to pay, not only the offer list.
    const till = await seedTenantWithHome(owner, {
      phone: '0712000019',
      withPaybill: false,
      withBank: false,
      withTill: true,
    });
    await get(
      till.tenantSession,
      `/tenant/accounts/${till.tenantId}/partner-offers/preview?invoiceId=${till.invoiceId}&product=RENT_ADVANCE`,
      409,
    );
    await post(
      till.tenantSession,
      `/tenant/accounts/${till.tenantId}/partner-offers/referrals`,
      { invoiceId: till.invoiceId, product: 'RENT_ADVANCE' },
      409,
    );

    // A simulated partner never reports a payment in production.
    await post(pa, `/platform/partners/${partnerId}/disable`, {}, 200, await paStepUp());
    await createAndEnablePartner({ connection: 'SIMULATED', name: 'Sim Lender' });
    const c = await seedTenantWithHome(owner, { phone: '0712000020', rent: KES(20_000) });
    const refC = (
      await post(
        c.tenantSession,
        `/tenant/accounts/${c.tenantId}/partner-offers/referrals`,
        { invoiceId: c.invoiceId, product: 'RENT_ADVANCE' },
        201,
      )
    ).data.id as string;
    await jobService.runDue();
    await jobService.runDue();
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: refC } })).status).toBe(
      'APPROVED',
    );
    const env = t.app.get<Env>(ENV);
    const origNodeEnv = env.NODE_ENV;
    (env as { NODE_ENV: string }).NODE_ENV = 'production';
    try {
      await jobService.runDue();
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = origNodeEnv;
    }
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: refC } })).status).toBe(
      'APPROVED',
    );
  });

  it('18. review: an older same-reference payment for another tenant or amount does not hide the right one', async () => {
    const { apiKey } = await createAndEnablePartner({ connection: 'API' });
    await enableOrgRentAdvance();
    const a = await seedTenantWithHome(owner, {
      phone: '0712000021',
      rent: KES(20_000),
      withBank: true,
    });
    const bankA = await t.prisma.paymentChannel.findFirstOrThrow({
      where: { kind: 'BANK_ACCOUNT', propertyIds: { has: a.propertyId } },
    });
    const b = await seedTenantWithHome(owner, { phone: '0712000022', rent: KES(20_000) });
    const refA = await createApprovedApiReferral(apiKey, a);
    const pay = (tenant: typeof a, amount: number, channelId = tenant.paybillChannelId) =>
      post(
        owner,
        '/payments',
        {
          tenantId: tenant.tenantId,
          channelId,
          amount,
          receivedAt: TODAY,
          reference: 'SHARED-REF-1',
        },
        201,
      );
    await pay(b, KES(20_000));
    await pay(a, KES(19_000), bankA.id);
    const right = (await pay(a, KES(20_000))).data;

    const res = await t
      .http()
      .post(`/api/partners/v1/referrals/${refA}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(20_000), reference: 'SHARED-REF-1', paidAt: TODAY })
      .expect(200);
    expect(res.body.data.received).toBe(true);
    const ref = await t.prisma.referral.findUniqueOrThrow({ where: { id: refA } });
    expect(ref.paymentId).toBe(right.id);
  });
});

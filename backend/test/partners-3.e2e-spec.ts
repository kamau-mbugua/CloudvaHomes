import sharp from 'sharp';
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
  consentTextForDepositFinancing,
  consentTextHash,
  simulatedPaymentReference,
} from '../src/modules/partners/partners.rules.js';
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
const PA_EMAIL = 'partners3-pa@hodi.invalid';
const PA_PHONE = '+254700000099';
const OWNER_PHONE = '+254728300001';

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
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'ws_CO_P3' });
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

describe('Phase 23, slice 3 — Deposit financing (e2e)', () => {
  const transport = new FakeWebhookTransport();
  const fakeDaraja = new FakeDaraja();
  let t: TestApp;
  let pa: Session;
  let owner: Session;
  let ownerOrgId: string;
  let jobService: PartnerReferralsJobService;
  let realJpeg: Buffer;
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
    product: 'RENT_ADVANCE' | 'DEPOSIT_FINANCING';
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
            opts.name ?? (opts.product === 'DEPOSIT_FINANCING' ? 'DepositLend' : 'M-Rent Credit'),
          product: opts.product,
          connection,
          revenueShareBps: opts.revenueShareBps ?? 150,
          licenceAuthority: 'CBK',
          licenceNumber:
            opts.product === 'DEPOSIT_FINANCING' ? 'CBK/DCP/2026/010' : 'CBK/DCP/2026/001',
          privacyPolicyUrl: 'https://lender.example/privacy',
          lenderName:
            opts.name ??
            (opts.product === 'DEPOSIT_FINANCING' ? 'DepositLend Ltd' : 'M-Rent Credit Ltd'),
          costSummary: '6% facilitation fee',
          repaymentTerms: 'Repay in 6 monthly instalments',
          minAmount: KES(5_000),
          maxAmount: KES(200_000),
          ...(connection === 'API'
            ? { endpointUrl: 'https://lender.example/webhooks/kodihq' }
            : {}),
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

  async function setOrgProduct(product: 'RENT_ADVANCE' | 'DEPOSIT_FINANCING', enabled: boolean) {
    await put(
      owner,
      '/organization/financial-products',
      { product, enabled },
      200,
      await ownerStepUp(),
    );
  }

  async function seedPropertyWithDeposit(opts?: {
    rent?: number;
    depositMonths?: number;
    feeAmount?: number;
    darajaPaybill?: boolean;
  }) {
    const rent = opts?.rent ?? KES(25_000);
    const code = `D${Math.floor(Math.random() * 900 + 100)}`;
    const prop = (
      await post(owner, '/properties', { name: `Kilimani ${code}`, code, county: 'Nairobi' }, 201)
    ).data;
    const unit = (
      await post(owner, '/units', { propertyId: prop.id, number: 'A1', rentAmount: rent }, 201)
    ).data;

    await post(
      owner,
      '/move-in-charges',
      {
        propertyId: prop.id,
        name: 'Security Deposit',
        kind: 'DEPOSIT',
        rentMonths: opts?.depositMonths ?? 2,
        refundable: true,
      },
      201,
    );
    if (opts?.feeAmount) {
      await post(
        owner,
        '/move-in-charges',
        { propertyId: prop.id, name: 'Agreement fee', kind: 'FEE', amount: opts.feeAmount },
        201,
      );
    }

    const su = await ownerStepUp();
    const ch = (
      await post(
        owner,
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

    let c2bToken: string | null = null;
    if (opts?.darajaPaybill) {
      const cfg = (
        await put(
          owner,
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

    return { prop, unit, rent, paybillChannelId: ch.id as string, c2bToken };
  }

  async function moveInTenantWithDeposit(opts: {
    phone: string;
    rent?: number;
    depositMonths?: number;
    feeAmount?: number;
    startDate?: string;
    leaseEndDate?: string;
    darajaPaybill?: boolean;
  }) {
    const { prop, unit, rent, paybillChannelId, c2bToken } = await seedPropertyWithDeposit({
      rent: opts.rent,
      depositMonths: opts.depositMonths,
      feeAmount: opts.feeAmount,
      darajaPaybill: opts.darajaPaybill,
    });
    const tenancy = (
      await post(
        owner,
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
          startDate: opts.startDate ?? TODAY,
          leaseEndDate: opts.leaseEndDate ?? addDays(TODAY, 365),
          billingDay: 1,
          rentAmount: rent,
        },
        201,
      )
    ).data;

    await post(owner, `/tenants/${tenancy.tenant.id}/portal-access`, {}, 200);
    const invoices = (await get(owner, `/invoices?tenantId=${tenancy.tenant.id}`)).data;
    const moveInInvoice = invoices.find((i: { kind: string }) => i.kind === 'MOVE_IN');
    const tenantSession = await signInAsTenant(opts.phone);
    return {
      prop,
      unit,
      tenancyId: tenancy.id as string,
      tenantId: tenancy.tenant.id as string,
      tenantCode: tenancy.tenant.code as string,
      moveInInvoiceId: moveInInvoice.id as string,
      paybillChannelId,
      c2bToken,
      tenantSession,
    };
  }

  beforeAll(async () => {
    process.env.MPESA_CALLBACK_IPS = '127.0.0.1,::1,::ffff:127.0.0.1';
    process.env.PUBLIC_API_URL = 'https://api.example.invalid';
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    realJpeg = await sharp({
      create: { width: 400, height: 300, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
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
    delete process.env.SITE_DOMAIN;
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
      ownerEmail: 'owner-p3@hodi.invalid',
      ownerPhone: OWNER_PHONE,
    });
    owner = onboarded.owner;
    ownerOrgId = onboarded.orgId;
  });

  // -------------------------------------------------------------------------
  // Test 6: Through "Make tenant" (applicant conversion -> deposit offer -> consent V1 -> webhook)
  // -------------------------------------------------------------------------
  it('6. through Make tenant: applicant with ID converted, deposit offer has deposit amount, preview/consent V1, webhook has exact §3 keys and no ID', async () => {
    await createAndEnablePartner({ product: 'DEPOSIT_FINANCING', connection: 'API' });
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const { unit } = await seedPropertyWithDeposit({ rent: KES(25_000), depositMonths: 2 });

    // Publish org's public site so applicant invitation links can be issued.
    await patch(owner, '/host/site', {
      slug: 'kilimani-p3',
      businessName: 'Kilimani Estates',
      contactPhone: OWNER_PHONE,
      whatsappPhone: OWNER_PHONE,
      published: true,
    });

    // Create vacancy, applicant, invite, submit application with ID number, approve, and convert ("Make tenant")
    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: 'Sunny 1BR in Kilimani',
          rentAmount: KES(25_000),
          availableFrom: TODAY,
        },
        201,
      )
    ).data;

    const appPhone = '+254722300060';
    const applicant = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Grace Wanjiku', phone: appPhone, source: 'PHONE' },
        201,
      )
    ).data;
    const invite = (await post(owner, `/applicants/${applicant.id}/invite`, {})).data;
    const token = new URL(invite.link).pathname.split('/').pop()!;

    await t
      .http()
      .post(`/api/v1/public/applications/${token}/documents`)
      .field('kind', 'ID_DOCUMENT')
      .attach('file', realJpeg, { filename: 'id.jpg', contentType: 'image/jpeg' })
      .expect(201);

    await t
      .http()
      .post(`/api/v1/public/applications/${token}`)
      .send({
        firstName: 'Grace',
        lastName: 'Wanjiku',
        email: 'grace@example.test',
        idNumber: '25678901',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 1,
        consent: true,
      })
      .expect(200);

    await post(owner, `/applicants/${applicant.id}/approve`, {});
    const leaseEnd = addDays(TODAY, 365);
    const converted = (
      await post(
        owner,
        `/applicants/${applicant.id}/convert`,
        { startDate: TODAY, leaseEndDate: leaseEnd, billingDay: 1 },
        200,
      )
    ).data;

    const tenantId = converted.tenant.id as string;
    const tenantCode = converted.tenant.code as string;
    await post(owner, `/tenants/${tenantId}/portal-access`, {}, 200);
    const invoices = (await get(owner, `/invoices?tenantId=${tenantId}`)).data;
    const moveInInv = invoices.find((i: { kind: string }) => i.kind === 'MOVE_IN');
    expect(moveInInv).toBeTruthy();

    const tenantSession = await signInAsTenant(appPhone);
    const offersRes = (await get(tenantSession, `/tenant/accounts/${tenantId}/partner-offers`))
      .data;
    expect(offersRes.offers).toHaveLength(1);
    expect(offersRes.offers[0].product).toBe('DEPOSIT_FINANCING');
    expect(offersRes.offers[0].organizationName).toBe('Kilimani Estates');
    expect(offersRes.offers[0].eligibleInvoices).toEqual([
      expect.objectContaining({
        invoiceId: moveInInv.id,
        amountMinor: KES(50_000),
      }),
    ]);

    // Preview shows exact §3 data
    const preview = (
      await get(
        tenantSession,
        `/tenant/accounts/${tenantId}/partner-offers/preview?invoiceId=${moveInInv.id}&product=DEPOSIT_FINANCING`,
      )
    ).data;
    expect(preview.consent.version).toBe('DEPOSIT_FINANCING_CONSENT_V1');
    expect(preview.data).toEqual({
      fullName: 'Grace Wanjiku',
      phone: appPhone,
      email: 'grace@example.test',
      organizationName: 'Kilimani Estates',
      county: 'Nairobi',
      amountDueMinor: KES(50_000),
      depositMinor: KES(50_000),
      dueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      moveInDate: TODAY,
      monthlyRentMinor: KES(25_000),
      leaseEndDate: leaseEnd,
      payTo: [{ kind: 'MPESA_PAYBILL', paybill: '522522', account: tenantCode }],
    });
    expect(JSON.stringify(preview)).not.toContain('25678901');

    // Agree stores DEPOSIT_FINANCING + V1 consent
    await post(
      tenantSession,
      `/tenant/accounts/${tenantId}/partner-offers/referrals`,
      {
        invoiceId: moveInInv.id,
        product: 'DEPOSIT_FINANCING',
        expectedAmountDueMinor: KES(50_000),
      },
      201,
    );

    const consent = await t.prisma.partnerConsent.findFirstOrThrow({ where: { tenantId } });
    expect(consent.product).toBe('DEPOSIT_FINANCING');
    expect(consent.textVersion).toBe('DEPOSIT_FINANCING_CONSENT_V1');

    // Webhook delivers product DEPOSIT_FINANCING and exact §3 keys with no ID number
    await jobService.runDue();
    expect(transport.calls).toHaveLength(1);
    const body = JSON.parse(transport.calls[0]!.body.toString('utf8'));
    expect(body.product).toBe('DEPOSIT_FINANCING');
    expect(Object.keys(body.data).sort()).toEqual([
      'amountDueMinor',
      'county',
      'depositMinor',
      'dueDate',
      'email',
      'fullName',
      'leaseEndDate',
      'monthlyRentMinor',
      'moveInDate',
      'organizationName',
      'payTo',
      'phone',
    ]);
    expect(JSON.stringify(body)).not.toContain('25678901');
  });

  // -------------------------------------------------------------------------
  // Test 7: Not offered (org off, monthly invoice, older open invoice, deposit paid, day 31, NOTICE)
  // -------------------------------------------------------------------------
  it('7. not offered when org off, monthly invoice, older open invoice, deposit paid, day 31 after start, or NOTICE', async () => {
    await createAndEnablePartner({ product: 'RENT_ADVANCE', connection: 'API' });
    await createAndEnablePartner({ product: 'DEPOSIT_FINANCING', connection: 'API' });

    // Org has RENT_ADVANCE on, DEPOSIT_FINANCING off -> only RENT_ADVANCE offered
    await setOrgProduct('RENT_ADVANCE', true);
    const a = await moveInTenantWithDeposit({
      phone: '0713000007',
      rent: KES(25_000),
      depositMonths: 2,
    });
    let res = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`)).data;
    expect(res.offers.map((o: { product: string }) => o.product)).toEqual(['RENT_ADVANCE']);

    // Turn DEPOSIT_FINANCING on
    await setOrgProduct('DEPOSIT_FINANCING', true);

    // Monthly invoice is not offered for deposit financing
    await post(owner, '/invoices/run', { date: `${TODAY.slice(0, 7)}-01` }, 200);
    const allInvs = (await get(owner, `/invoices?tenantId=${a.tenantId}`)).data;
    const monthlyInv = allInvs.find((i: { kind: string }) => i.kind === 'MONTHLY');
    res = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`)).data;
    const depOfferA = res.offers.find(
      (o: { product: string }) => o.product === 'DEPOSIT_FINANCING',
    );
    expect(depOfferA.eligibleInvoices.map((i: { invoiceId: string }) => i.invoiceId)).not.toContain(
      monthlyInv?.id,
    );

    // Older open invoice ahead of move-in invoice in ledger order -> move-in invoice hidden
    const b = await moveInTenantWithDeposit({
      phone: '0713000017',
      rent: KES(25_000),
      depositMonths: 2,
    });
    await post(
      owner,
      '/invoices',
      {
        tenancyId: b.tenancyId,
        dueDate: addDays(TODAY, -10),
        lines: [{ description: 'Prior balance', amount: KES(5_000) }],
      },
      201,
    );
    res = (await get(b.tenantSession, `/tenant/accounts/${b.tenantId}/partner-offers`)).data;
    const depOfferB = res.offers.find(
      (o: { product: string }) => o.product === 'DEPOSIT_FINANCING',
    );
    expect(depOfferB.eligibleInvoices).toEqual([]);

    // Deposit already paid -> hidden
    const c = await moveInTenantWithDeposit({
      phone: '0713000027',
      rent: KES(25_000),
      depositMonths: 2,
    });
    await post(
      owner,
      '/payments',
      {
        tenantId: c.tenantId,
        channelId: c.paybillChannelId,
        amount: KES(50_000),
        receivedAt: TODAY,
        reference: 'DEPPAID01',
      },
      201,
    );
    res = (await get(c.tenantSession, `/tenant/accounts/${c.tenantId}/partner-offers`)).data;
    const depOfferC = res.offers.find(
      (o: { product: string }) => o.product === 'DEPOSIT_FINANCING',
    );
    expect(depOfferC.eligibleInvoices).toEqual([]);

    // 31 days after tenancy start -> hidden
    const d = await moveInTenantWithDeposit({
      phone: '0713000037',
      rent: KES(25_000),
      depositMonths: 2,
      startDate: addDays(TODAY, -31),
    });
    res = (await get(d.tenantSession, `/tenant/accounts/${d.tenantId}/partner-offers`)).data;
    const depOfferD = res.offers.find(
      (o: { product: string }) => o.product === 'DEPOSIT_FINANCING',
    );
    expect(depOfferD.eligibleInvoices).toEqual([]);

    // Tenancy on NOTICE -> hidden
    const e = await moveInTenantWithDeposit({
      phone: '0713000047',
      rent: KES(25_000),
      depositMonths: 2,
    });
    await post(owner, `/tenancies/${e.tenancyId}/notice`, { endDate: addDays(TODAY, 30) }, 200);
    res = (await get(e.tenantSession, `/tenant/accounts/${e.tenantId}/partner-offers`)).data;
    const depOfferE = res.offers.find(
      (o: { product: string }) => o.product === 'DEPOSIT_FINANCING',
    );
    expect(depOfferE.eligibleInvoices).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Test 8: One open referral per invoice across products
  // -------------------------------------------------------------------------
  it('8. one open referral per invoice: after deposit referral, rent advance on that invoice is hidden and Agree is 409', async () => {
    await createAndEnablePartner({ product: 'RENT_ADVANCE', connection: 'API' });
    await createAndEnablePartner({ product: 'DEPOSIT_FINANCING', connection: 'API' });
    await setOrgProduct('RENT_ADVANCE', true);
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const a = await moveInTenantWithDeposit({
      phone: '0713000008',
      rent: KES(25_000),
      depositMonths: 2,
    });

    // Both products offered initially on move-in invoice
    let res = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`)).data;
    expect(res.offers).toHaveLength(2);
    for (const o of res.offers) {
      expect(o.eligibleInvoices.map((i: { invoiceId: string }) => i.invoiceId)).toContain(
        a.moveInInvoiceId,
      );
    }

    // Agree to DEPOSIT_FINANCING
    await post(
      a.tenantSession,
      `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
      { invoiceId: a.moveInInvoiceId, product: 'DEPOSIT_FINANCING' },
      201,
    );

    // RENT_ADVANCE on that invoice is now hidden, and Agree is 409
    res = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`)).data;
    const raOffer = res.offers.find((o: { product: string }) => o.product === 'RENT_ADVANCE');
    expect(raOffer.eligibleInvoices).toEqual([]);

    const dup = await post(
      a.tenantSession,
      `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
      { invoiceId: a.moveInInvoiceId, product: 'RENT_ADVANCE' },
      409,
    );
    expect(dup.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
  });

  // -------------------------------------------------------------------------
  // Test 9: Paid and linked -> depositHeld rises by deposit amount
  // -------------------------------------------------------------------------
  it('9. paid and linked: > deposit owed is 422; partner reports deposit + C2B arrives -> links, card shows receipt, depositHeld rises', async () => {
    const { apiKey } = await createAndEnablePartner({
      product: 'DEPOSIT_FINANCING',
      connection: 'API',
    });
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const a = await moveInTenantWithDeposit({
      phone: '0713000009',
      rent: KES(25_000),
      depositMonths: 2,
      darajaPaybill: true,
    });

    const created = (
      await post(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
        { invoiceId: a.moveInInvoiceId, product: 'DEPOSIT_FINANCING' },
        201,
      )
    ).data;
    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', reference: 'DEP-APP-9' })
      .expect(200);

    // Reporting more than deposit owed (KES 50,001 > KES 50,000) -> 422
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(50_001), reference: 'DEPC2B009', paidAt: TODAY })
      .expect(422);

    // Partner reports KES 50,000 deposit
    const rep = await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(50_000), reference: 'DEPC2B009', paidAt: TODAY })
      .expect(200);
    expect(rep.body.data.received).toBe(false);

    // C2B payment of KES 50,000 with tenant's code arrives
    await t
      .http()
      .post(`/api/v1/hooks/pay/${a.c2bToken}/c2b/confirm`)
      .send({
        TransactionType: 'Pay Bill',
        TransID: 'DEPC2B009',
        TransTime: `${TODAY.replace(/-/g, '')}101500`,
        TransAmount: '50000.00',
        BusinessShortCode: '522522',
        BillRefNumber: a.tenantCode,
        MSISDN: '2547 ***** 999',
        FirstName: 'DEPOSITLEND',
      })
      .expect(200);

    // Job links it
    const run = await jobService.runDue();
    expect(run.paymentsLinked).toBe(1);

    // Tenant's card shows the receipt number
    const offers = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`))
      .data;
    const card = offers.referrals.find((r: { id: string }) => r.id === created.id);
    expect(card.status).toBe('PAID');
    expect(card.receiptNumber).toMatch(/^RCT-/);

    // Tenancy's depositHeld rose by KES 50,000
    const tenancy = await t.prisma.tenancy.findUniqueOrThrow({ where: { id: a.tenancyId } });
    expect(tenancy.depositHeld).toBe(BigInt(KES(50_000)));
  });

  // -------------------------------------------------------------------------
  // Test 10: Simulated deposit-financing partner
  // -------------------------------------------------------------------------
  it('10. simulated deposit-financing partner approves on run 2 and reports SIM- payment on run 3', async () => {
    await createAndEnablePartner({
      product: 'DEPOSIT_FINANCING',
      connection: 'SIMULATED',
      name: 'SimDeposit',
      revenueShareBps: 0,
    });
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const a = await moveInTenantWithDeposit({
      phone: '0713000010',
      rent: KES(25_000),
      depositMonths: 2,
    });
    const created = (
      await post(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
        { invoiceId: a.moveInInvoiceId, product: 'DEPOSIT_FINANCING' },
        201,
      )
    ).data;

    await jobService.runDue();
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } })).status).toBe(
      'SENT',
    );

    await jobService.runDue();
    expect((await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } })).status).toBe(
      'APPROVED',
    );

    await jobService.runDue();
    const paid = await t.prisma.referral.findUniqueOrThrow({ where: { id: created.id } });
    expect(paid.status).toBe('PAID');
    expect(paid.paymentReference).toBe(simulatedPaymentReference(created.id));
    expect(paid.paymentAmount).toBe(BigInt(KES(50_000)));
  });

  // -------------------------------------------------------------------------
  // Test 11: Organisation opt-in isolation
  // -------------------------------------------------------------------------
  it('11. organisation opt-in: step-up & audit, turning deposit off leaves rent advance on, staff blocked', async () => {
    await createAndEnablePartner({ product: 'RENT_ADVANCE', connection: 'API' });
    await createAndEnablePartner({ product: 'DEPOSIT_FINANCING', connection: 'API' });

    // Without step-up -> 403
    await put(
      owner,
      '/organization/financial-products',
      { product: 'DEPOSIT_FINANCING', enabled: true },
      403,
    );

    await setOrgProduct('RENT_ADVANCE', true);
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const auditOn = await t.prisma.auditLog.findFirst({
      where: { orgId: ownerOrgId, action: 'org.financial_product.on' },
      orderBy: { createdAt: 'desc' },
    });
    expect(auditOn).toBeTruthy();

    // Turning DEPOSIT_FINANCING off hides deposit offers but keeps RENT_ADVANCE
    await setOrgProduct('DEPOSIT_FINANCING', false);
    const a = await moveInTenantWithDeposit({
      phone: '0713000011',
      rent: KES(25_000),
      depositMonths: 2,
    });
    const offers = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`))
      .data.offers;
    expect(offers.map((o: { product: string }) => o.product)).toEqual(['RENT_ADVANCE']);

    // Staff cannot reach referrals
    const staff = await addMember(t, owner, { email: 'staff-p3@hodi.invalid', role: 'MANAGER' });
    await get(staff, '/platform/partners/referrals', 403);
  });

  // -------------------------------------------------------------------------
  // Test 12: Superadmin partner creation, CBK licence 422, referrals product filter
  // -------------------------------------------------------------------------
  it('12. superadmin: creates deposit partner, enabling without CBK licence is 422, referrals list shows and filters by product', async () => {
    // Deposit partner without CBK licence -> enable is 422
    const bad = (
      await post(
        pa,
        '/platform/partners',
        {
          name: 'Unlicensed Deposit Co',
          product: 'DEPOSIT_FINANCING',
          connection: 'MANUAL',
          licenceAuthority: 'IRA',
          licenceNumber: 'IRA/123',
          privacyPolicyUrl: 'https://bad.example/privacy',
          lenderName: 'Unlicensed Deposit Co',
          costSummary: '5%',
          repaymentTerms: '6 months',
          minAmount: KES(5_000),
          maxAmount: KES(100_000),
        },
        201,
      )
    ).data;
    await post(pa, `/platform/partners/${bad.id}/enable`, {}, 422, await paStepUp());

    // Create & enable both products, create one referral of each, filter by product
    await createAndEnablePartner({
      product: 'RENT_ADVANCE',
      connection: 'MANUAL',
      name: 'RA Partner',
    });
    await createAndEnablePartner({
      product: 'DEPOSIT_FINANCING',
      connection: 'MANUAL',
      name: 'DF Partner',
    });
    await setOrgProduct('RENT_ADVANCE', true);
    await setOrgProduct('DEPOSIT_FINANCING', true);

    const a = await moveInTenantWithDeposit({
      phone: '0713000012',
      rent: KES(25_000),
      depositMonths: 2,
    });
    const b = await moveInTenantWithDeposit({
      phone: '0713000022',
      rent: KES(25_000),
      depositMonths: 2,
    });

    await post(
      a.tenantSession,
      `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
      { invoiceId: a.moveInInvoiceId, product: 'RENT_ADVANCE' },
      201,
    );
    await post(
      b.tenantSession,
      `/tenant/accounts/${b.tenantId}/partner-offers/referrals`,
      { invoiceId: b.moveInInvoiceId, product: 'DEPOSIT_FINANCING' },
      201,
    );

    const all = (await get(pa, '/platform/partners/referrals')).data;
    expect(all).toHaveLength(2);
    expect(all.map((r: { product: string }) => r.product).sort()).toEqual([
      'DEPOSIT_FINANCING',
      'RENT_ADVANCE',
    ]);

    const onlyDf = (await get(pa, '/platform/partners/referrals?product=DEPOSIT_FINANCING')).data;
    expect(onlyDf).toHaveLength(1);
    expect(onlyDf[0].product).toBe('DEPOSIT_FINANCING');
  });

  // -------------------------------------------------------------------------
  // Added at review (Claude)
  // -------------------------------------------------------------------------
  it('13. review: with a fee on the move-in invoice the offer, consent and payment cap use the deposit, and Agree re-checks the ledger order', async () => {
    const { apiKey } = await createAndEnablePartner({
      product: 'DEPOSIT_FINANCING',
      connection: 'API',
    });
    await setOrgProduct('DEPOSIT_FINANCING', true);
    const a = await moveInTenantWithDeposit({
      phone: '0713000013',
      rent: KES(25_000),
      depositMonths: 2,
      feeAmount: KES(3_000),
    });

    const offers = (await get(a.tenantSession, `/tenant/accounts/${a.tenantId}/partner-offers`))
      .data;
    const dep = offers.offers.find((o: { product: string }) => o.product === 'DEPOSIT_FINANCING');
    expect(dep.eligibleInvoices).toEqual([
      expect.objectContaining({ invoiceId: a.moveInInvoiceId, amountMinor: KES(50_000) }),
    ]);

    const preview = (
      await get(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/preview?invoiceId=${a.moveInInvoiceId}&product=DEPOSIT_FINANCING`,
      )
    ).data;
    expect(preview.data.amountDueMinor).toBe(KES(50_000));
    expect(preview.data.depositMinor).toBe(KES(50_000));
    expect(preview.consent.text).toBe(
      consentTextForDepositFinancing(preview.partner.lenderName as string),
    );

    const created = (
      await post(
        a.tenantSession,
        `/tenant/accounts/${a.tenantId}/partner-offers/referrals`,
        {
          invoiceId: a.moveInInvoiceId,
          product: 'DEPOSIT_FINANCING',
          expectedAmountDueMinor: KES(50_000),
        },
        201,
      )
    ).data;
    const consent = await t.prisma.partnerConsent.findFirstOrThrow({
      where: { tenantId: a.tenantId },
    });
    expect(consent.textHash).toBe(consentTextHash(preview.consent.text as string));

    await jobService.runDue();
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/status`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ status: 'APPROVED', reference: 'DEP-APP-13' })
      .expect(200);
    await t
      .http()
      .post(`/api/partners/v1/referrals/${created.id}/payment`)
      .set('Authorization', `Bearer ${apiKey}`)
      .send({ amount: KES(50_000) + 1, reference: 'DEPCAP013', paidAt: TODAY })
      .expect(422);

    // The screen was loaded, then an older invoice appeared: "Agree" refuses.
    const b = await moveInTenantWithDeposit({
      phone: '0713000014',
      rent: KES(25_000),
      depositMonths: 2,
    });
    await post(
      owner,
      '/invoices',
      {
        tenancyId: b.tenancyId,
        dueDate: addDays(TODAY, -10),
        lines: [{ description: 'Prior balance', amount: KES(5_000) }],
      },
      201,
    );
    const res = await t
      .http()
      .post(`/api/v1/tenant/accounts/${b.tenantId}/partner-offers/referrals`)
      .set(auth(b.tenantSession))
      .send({ invoiceId: b.moveInInvoiceId, product: 'DEPOSIT_FINANCING' })
      .expect(409);
    expect(res.body.error.code).toBe('OFFER_NO_LONGER_AVAILABLE');
  });
});

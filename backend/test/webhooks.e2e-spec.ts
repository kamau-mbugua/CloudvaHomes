import { DB, type Db } from '../src/prisma/prisma.module.js';
import {
  WEBHOOK_TRANSPORT,
  type SendWebhookRequest,
  type SendWebhookResult,
  type WebhookTransport,
} from '../src/common/http/safe-webhook-request.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { PaymentsService } from '../src/modules/payments/payments.service.js';
import { WebhookSweepService } from '../src/modules/webhooks/webhook-sweep.service.js';
import { WEBHOOK_RETRY_OFFSETS_SECONDS } from '../src/modules/webhooks/webhooks.rules.js';
import { verifyWebhookSignature } from '../src/modules/webhooks/webhooks.signing.js';
import {
  acceptInvite,
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  roleId,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const JOB_SECRET = 'webhook-sweep-test-secret-0123456789abcdef';

const EXPECTED_SHAPES = {
  tenancies: [
    'billingDay',
    'createdAt',
    'currency',
    'depositHeld',
    'endDate',
    'finalBillInvoiceId',
    'id',
    'kind',
    'leaseEndDate',
    'moveOutReason',
    'noticeDays',
    'noticeEndsOn',
    'noticeGivenAt',
    'noticeSource',
    'propertyId',
    'quotaBps',
    'rentAmount',
    'startDate',
    'status',
    'tenantId',
    'unitId',
    'updatedAt',
  ],
  invoices: [
    'amountPaid',
    'balance',
    'createdAt',
    'creditedAmount',
    'currency',
    'dueDate',
    'id',
    'issueDate',
    'kind',
    'lateFeeForId',
    'number',
    'period',
    'propertyId',
    'status',
    'tenancyId',
    'tenantId',
    'total',
    'unitId',
    'updatedAt',
    'voidReason',
    'voidedAt',
  ],
  payments: [
    'amount',
    'channelId',
    'createdAt',
    'currency',
    'id',
    'method',
    'number',
    'paidBy',
    'receivedAt',
    'reference',
    'reversalReason',
    'reversedById',
    'reversesId',
    'tenancyId',
    'tenantId',
    'unallocated',
  ],
  bookings: [
    'amountPaid',
    'amountRefunded',
    'amountWrittenOff',
    'balanceDueOn',
    'cancelReason',
    'cancelledAt',
    'cancelledBy',
    'checkIn',
    'checkOut',
    'checkedInAt',
    'checkedOutAt',
    'code',
    'createdAt',
    'currency',
    'dueNow',
    'guestId',
    'guests',
    'holdExpiresAt',
    'id',
    'listingId',
    'propertyId',
    'requestExpiresAt',
    'source',
    'status',
    'total',
    'unitId',
    'updatedAt',
  ],
  maintenanceRequests: [
    'assignedAt',
    'category',
    'createdAt',
    'description',
    'expenseId',
    'id',
    'number',
    'priority',
    'propertyId',
    'resolutionNote',
    'resolvedAt',
    'status',
    'tenancyId',
    'tenantId',
    'title',
    'unitId',
    'updatedAt',
    'vendorCompletedAt',
    'vendorId',
    'vendorNote',
  ],
} as const;

interface RecordedWebhookCall {
  url: string;
  event: string;
  deliveryId: string;
  signature: string;
  rawBody: string;
  parsedBody: {
    id: string;
    type: string;
    apiVersion: string;
    createdAt: string;
    organizationId: string;
    data: { object: Record<string, unknown> };
  };
}

class RecordingWebhookTransport implements WebhookTransport {
  calls: RecordedWebhookCall[] = [];
  handler: (req: SendWebhookRequest) => Promise<SendWebhookResult> = async () => ({
    ok: true,
    statusCode: 200,
    error: null,
    responseExcerpt: '{"ok":true}',
    durationMs: 4,
  });

  reset() {
    this.calls = [];
    this.handler = async () => ({
      ok: true,
      statusCode: 200,
      error: null,
      responseExcerpt: '{"ok":true}',
      durationMs: 4,
    });
  }

  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    const rawBody = req.body.toString('utf8');
    this.calls.push({
      url: req.url,
      event: req.event,
      deliveryId: req.deliveryId,
      signature: req.signature,
      rawBody,
      parsedBody: JSON.parse(rawBody),
    });
    return this.handler(req);
  }
}

describe('Phase 25, slice 3: webhooks (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  const fakeTransport = new RecordingWebhookTransport();

  beforeAll(async () => {
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp([], (builder) =>
      builder.overrideProvider(WEBHOOK_TRANSPORT).useValue(fakeTransport),
    );
  });

  afterAll(async () => {
    delete process.env.JOBS_SHARED_SECRET;
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    fakeTransport.reset();
    await createPlatformAdmin(t.prisma, 'admin@example.invalid');
    admin = await login(t, 'admin@example.invalid');
  });

  async function createWebhookEndpoint(
    owner: Session,
    ownerPhone: string,
    body: { url: string; events: string[]; description?: string },
  ): Promise<{
    id: string;
    url: string;
    events: string[];
    secretPrefix: string;
    status: string;
    secret: string;
  }> {
    const token = await stepUp(t, owner, ownerPhone);
    const res = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(owner))
      .set('x-step-up', token)
      .send(body)
      .expect(201);
    return res.body.data;
  }

  async function createOwnerApiKey(owner: Session, ownerPhone: string): Promise<string> {
    const token = await stepUp(t, owner, ownerPhone);
    const res = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', token)
      .send({ name: 'Verify public shape' })
      .expect(201);
    return res.body.data.secret;
  }

  async function runSweepViaJob(now?: Date) {
    const res = await t
      .http()
      .post('/api/v1/internal/jobs/webhook-sweep')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send(now ? { now: now.toISOString() } : {})
      .expect(200);
    return res.body.data;
  }

  it('1. Managing endpoints: owner-only, conditional step-up, one-time secret, 10-limit, kind filter & OpenAPI docs', async () => {
    const { owner } = await onboardOrg(t, admin, {
      name: 'Kilimani Homes',
      ownerEmail: 'owner1@example.invalid',
      ownerPhone: '+254710100001',
      kind: 'LANDLORD',
    });

    // Give a custom role every permission in the catalogue -> still 403 OWNER_ONLY
    const permsRes = await t.http().get('/api/v1/permissions').set(auth(owner)).expect(200);
    const allPerms = (permsRes.body.data as { permissions: { key: string }[] }[]).flatMap((g) =>
      g.permissions.map((p) => p.key),
    );
    const superRole = await t
      .http()
      .post('/api/v1/roles')
      .set(auth(owner))
      .send({ name: 'AllPermsManager', permissions: allPerms })
      .expect(201);
    await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .send({
        firstName: 'Max',
        lastName: 'Manager',
        email: 'mgr1@example.invalid',
        phone: '+254710100002',
        roleId: superRole.body.data.id,
      })
      .expect(201);
    const manager = await acceptInvite(t, 'mgr1@example.invalid');

    const forbiddenGet = await t
      .http()
      .get('/api/v1/webhook-endpoints')
      .set(auth(manager))
      .expect(403);
    expect(forbiddenGet.body.error.code).toBe('OWNER_ONLY');

    const forbiddenPost = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(manager))
      .send({ url: 'https://hooks.example.com/a', events: ['payment.received'] })
      .expect(403);
    expect(forbiddenPost.body.error.code).toBe('OWNER_ONLY');

    // Offered events for LANDLORD exclude booking.confirmed; subscribing to it -> 422
    const eventsRes = await t
      .http()
      .get('/api/v1/webhook-endpoints/events')
      .set(auth(owner))
      .expect(200);
    expect(eventsRes.body.data.map((e: { type: string }) => e.type)).toEqual([
      'payment.received',
      'invoice.issued',
      'tenancy.started',
      'tenancy.notice',
      'maintenance.created',
      'applicant.created',
    ]);

    const suReject = await stepUp(t, owner, '+254710100001');
    const rejectedBooking = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(owner))
      .set('x-step-up', suReject)
      .send({ url: 'https://hooks.example.com/a', events: ['booking.confirmed'] })
      .expect(422);
    expect(rejectedBooking.body.error.code).toBe('VALIDATION_FAILED');

    // Step-up required on create
    const noStepCreate = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(owner))
      .send({ url: 'https://hooks.example.com/1', events: ['payment.received'] })
      .expect(403);
    expect(noStepCreate.body.error.code).toBe('STEP_UP_REQUIRED');

    const created = await createWebhookEndpoint(owner, '+254710100001', {
      url: 'https://hooks.example.com/1',
      events: ['payment.received'],
      description: 'Accounting webhook',
    });
    expect(created.secret.startsWith('whsec_')).toBe(true);
    expect(created.secretPrefix).toBe(created.secret.slice(0, 12));

    // Events-only & description-only PATCH need NO step-up
    const patchedNoStep = await t
      .http()
      .patch(`/api/v1/webhook-endpoints/${created.id}`)
      .set(auth(owner))
      .send({
        events: ['payment.received', 'invoice.issued'],
        description: 'Updated description',
      })
      .expect(200);
    expect(patchedNoStep.body.data.events).toEqual(['payment.received', 'invoice.issued']);
    expect(patchedNoStep.body.data.secret).toBeUndefined();

    // Changing URL on PATCH DOES require step-up
    const urlPatchNoStep = await t
      .http()
      .patch(`/api/v1/webhook-endpoints/${created.id}`)
      .set(auth(owner))
      .send({ url: 'https://hooks.example.com/changed/tok-9f3a?sig=q1' })
      .expect(403);
    expect(urlPatchNoStep.body.error.code).toBe('STEP_UP_REQUIRED');

    const suPatchUrl = await stepUp(t, owner, '+254710100001');
    await t
      .http()
      .patch(`/api/v1/webhook-endpoints/${created.id}`)
      .set(auth(owner))
      .set('x-step-up', suPatchUrl)
      .send({ url: 'https://hooks.example.com/changed/tok-9f3a?sig=q1' })
      .expect(200);

    // Disable & enable need NO step-up
    const disabledRes = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${created.id}/disable`)
      .set(auth(owner))
      .send({})
      .expect(200);
    expect(disabledRes.body.data.status).toBe('DISABLED');
    expect(disabledRes.body.data.disabledReason).toBe('OWNER');
    expect(disabledRes.body.data.secret).toBeUndefined();

    const enabledRes = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${created.id}/enable`)
      .set(auth(owner))
      .send({})
      .expect(200);
    expect(enabledRes.body.data.status).toBe('ACTIVE');

    // Rotate secret requires step-up and returns new secret once
    const rotateNoStep = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${created.id}/rotate-secret`)
      .set(auth(owner))
      .send({})
      .expect(403);
    expect(rotateNoStep.body.error.code).toBe('STEP_UP_REQUIRED');

    const suRotate1 = await stepUp(t, owner, '+254710100001');
    const rotatedRes = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${created.id}/rotate-secret`)
      .set(auth(owner))
      .set('x-step-up', suRotate1)
      .send({})
      .expect(200);
    const rotatedSecret: string = rotatedRes.body.data.secret;
    expect(rotatedSecret.startsWith('whsec_')).toBe(true);
    expect(rotatedSecret).not.toBe(created.secret);

    // Secret never appears in GET list or audit_logs
    const listRes = await t.http().get('/api/v1/webhook-endpoints').set(auth(owner)).expect(200);
    const listJson = JSON.stringify(listRes.body);
    expect(listJson).not.toContain(created.secret);
    expect(listJson).not.toContain(rotatedSecret);

    const audits = await t.prisma.auditLog.findMany();
    const auditJson = JSON.stringify(audits);
    expect(auditJson).not.toContain(created.secret);
    expect(auditJson).not.toContain(rotatedSecret);
    // Only the origin of a URL is audited: paths and queries can carry the receiver's token.
    expect(auditJson).not.toContain('tok-9f3a');
    const urlAudit = audits.find((a) => a.action === 'webhook_endpoint.update');
    expect((urlAudit?.after as { urlOrigin?: string } | null)?.urlOrigin).toBe(
      'https://hooks.example.com',
    );

    // Create 9 more endpoints (up to 10 total), then 11th -> 409 WEBHOOK_LIMIT
    await clearRateLimits(t.prisma);
    const bulkStepUp = await stepUp(t, owner, '+254710100001');
    for (let i = 2; i <= 10; i++) {
      await t
        .http()
        .post('/api/v1/webhook-endpoints')
        .set(auth(owner))
        .set('x-step-up', bulkStepUp)
        .send({
          url: `https://hooks.example.com/${i}`,
          events: ['payment.received'],
        })
        .expect(201);
    }
    const eleventh = await t
      .http()
      .post('/api/v1/webhook-endpoints')
      .set(auth(owner))
      .set('x-step-up', bulkStepUp)
      .send({ url: 'https://hooks.example.com/11', events: ['payment.received'] })
      .expect(409);
    expect(eleventh.body.error.code).toBe('WEBHOOK_LIMIT');

    // Delete requires step-up
    const delNoStep = await t
      .http()
      .delete(`/api/v1/webhook-endpoints/${created.id}`)
      .set(auth(owner))
      .expect(403);
    expect(delNoStep.body.error.code).toBe('STEP_UP_REQUIRED');

    await t
      .http()
      .delete(`/api/v1/webhook-endpoints/${created.id}`)
      .set(auth(owner))
      .set('x-step-up', bulkStepUp)
      .expect(204);

    // Public OpenAPI spec includes Webhooks section and zero internal routes
    const openApiRes = await t.http().get('/api/public/v1/openapi.json').expect(200);
    expect(openApiRes.body.info.description).toContain('### Webhooks');
    expect(openApiRes.body.info.description).toContain('X-KodiHQ-Signature');
    expect(Object.keys(openApiRes.body.paths)).not.toContain('/api/v1/webhook-endpoints');
  });

  it('2. URL checks at registration reject unsafe URLs with 422 on url', async () => {
    const { owner } = await onboardOrg(t, admin, {
      name: 'URL Check Estates',
      ownerEmail: 'owner2@example.invalid',
      ownerPhone: '+254710200001',
    });

    const badUrls = [
      'http://hooks.example.com/kodihq',
      'https://hooks.example.com:8443/kodihq',
      'https://admin:secret@hooks.example.com/kodihq',
      'https://127.0.0.1/kodihq',
      'https://[::1]/kodihq',
      'https://localhost/kodihq',
      'https://x.internal/kodihq',
      'https://x.local/kodihq',
    ];

    for (const badUrl of badUrls) {
      const res = await t
        .http()
        .post('/api/v1/webhook-endpoints')
        .set(auth(owner))
        .send({ url: badUrl, events: ['payment.received'] })
        .expect(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'url' })]),
      );
    }
  });

  it('3. No endpoint, no outbox: writes zero outbox rows when unsubscribed or unconfigured', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Silent Gardens',
      ownerEmail: 'owner3@example.invalid',
      ownerPhone: '+254710300001',
    });

    const prop = await t.prisma.property.create({
      data: { orgId, name: 'Garden Court', code: 'GDN' },
    });
    const unit = await t.prisma.unit.create({
      data: { orgId, propertyId: prop.id, number: 'G1', rentAmount: 2_000_000n },
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00001',
        firstName: 'Amina',
        lastName: 'Hassan',
        phone: '+254722300001',
      },
    });
    await t.prisma.tenancy.create({
      data: {
        orgId,
        tenantId: tenant.id,
        unitId: unit.id,
        rentAmount: 2_000_000n,
        billingDay: 1,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash Office', kind: 'CASH' },
    });

    // 3a: Zero endpoints -> recording payment writes 0 OutboxEvent
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 500_000,
        receivedAt: '2026-10-01',
        reference: 'REF-NO-EP',
        notifyTenant: false,
      })
      .expect(201);
    expect(await t.prisma.outboxEvent.count()).toBe(0);
    expect(await t.prisma.webhookDelivery.count()).toBe(0);

    // 3b: Endpoint subscribed only to invoice.issued -> recording payment still writes 0 OutboxEvent
    await createWebhookEndpoint(owner, '+254710300001', {
      url: 'https://hooks.example.com/invoices-only',
      events: ['invoice.issued'],
    });
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 500_000,
        receivedAt: '2026-10-02',
        reference: 'REF-WRONG-SUB',
        notifyTenant: false,
      })
      .expect(201);
    expect(await t.prisma.outboxEvent.count()).toBe(0);
    expect(await t.prisma.webhookDelivery.count()).toBe(0);
  });

  it('4. Each of the six events end to end: exact Slice 1 shapes, valid HMAC signatures, and no emit on deposit/reversal', async () => {
    // Part A: LANDLORD org covering tenancy.started, invoice.issued, payment.received, tenancy.notice, maintenance.created
    const { orgId: landlordOrgId, owner: landlordOwner } = await onboardOrg(t, admin, {
      name: 'Westlands Plaza',
      ownerEmail: 'owner4a@example.invalid',
      ownerPhone: '+254710400001',
      kind: 'LANDLORD',
    });
    const landlordApiKey = await createOwnerApiKey(landlordOwner, '+254710400001');
    const landlordHook = await createWebhookEndpoint(landlordOwner, '+254710400001', {
      url: 'https://hooks.example.com/landlord',
      events: [
        'payment.received',
        'invoice.issued',
        'tenancy.started',
        'tenancy.notice',
        'maintenance.created',
      ],
    });

    const prop = await t.prisma.property.create({
      data: { orgId: landlordOrgId, name: 'Westlands Towers', code: 'WST' },
    });
    const unit = await t.prisma.unit.create({
      data: { orgId: landlordOrgId, propertyId: prop.id, number: 'B2', rentAmount: 3_000_000n },
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId: landlordOrgId,
        code: 'T00009',
        firstName: 'Kamau',
        lastName: 'Njoroge',
        phone: '+254722400009',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId: landlordOrgId, name: 'Bank KCB', kind: 'BANK_ACCOUNT' },
    });

    // (1) tenancy.started via move-in (with depositHeld so we can test deposit apply later)
    const moveInRes = await t
      .http()
      .post('/api/v1/tenancies')
      .set(auth(landlordOwner))
      .send({
        unitId: unit.id,
        tenantId: tenant.id,
        startDate: '2026-09-01',
        rentAmount: 3_000_000,
        depositHeld: 3_000_000,
        issueMoveInInvoice: false,
      })
      .expect(201);
    const tenancyId: string = moveInRes.body.data.id;

    // (2) invoice.issued via ad-hoc invoice
    const invoiceRes = await t
      .http()
      .post('/api/v1/invoices')
      .set(auth(landlordOwner))
      .send({
        tenancyId,
        lines: [{ description: 'September Rent', amount: 3_000_000 }],
      })
      .expect(201);
    const invoiceId: string = invoiceRes.body.data.id;

    // (3) payment.received via manual payment (partial: 1,000,000 so 2,000,000 remains open)
    const paymentRes = await t
      .http()
      .post('/api/v1/payments')
      .set(auth(landlordOwner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 1_000_000,
        receivedAt: '2026-09-05',
        reference: 'PAY-E2E-1',
        notifyTenant: false,
      })
      .expect(201);
    const paymentId: string = paymentRes.body.data.id;

    // (4) tenancy.notice
    await t
      .http()
      .post(`/api/v1/tenancies/${tenancyId}/notice`)
      .set(auth(landlordOwner))
      .send({ endDate: '2026-10-01' })
      .expect(200);

    // (5) maintenance.created
    const maintRes = await t
      .http()
      .post('/api/v1/maintenance-requests')
      .set(auth(landlordOwner))
      .send({
        unitId: unit.id,
        category: 'PLUMBING',
        priority: 'MEDIUM',
        title: 'Kitchen tap leaking',
        description: 'Steady drip under sink',
      })
      .expect(201);
    const maintId: string = maintRes.body.data.id;

    // Part B: HOST org covering booking.confirmed
    const { orgId: hostOrgId, owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Diani Beach Stays',
      ownerEmail: 'owner4b@example.invalid',
      ownerPhone: '+254710400002',
      kind: 'HOST',
    });
    const hostApiKey = await createOwnerApiKey(hostOwner, '+254710400002');
    const hostHook = await createWebhookEndpoint(hostOwner, '+254710400002', {
      url: 'https://hooks.example.com/host',
      events: ['booking.confirmed'],
    });

    const hostProp = await t.prisma.property.create({
      data: { orgId: hostOrgId, name: 'Diani Villa', code: 'DNI' },
    });
    const hostUnit = await t.prisma.unit.create({
      data: { orgId: hostOrgId, propertyId: hostProp.id, number: 'V1', rentAmount: 0n },
    });
    const listing = await t.prisma.listing.create({
      data: {
        orgId: hostOrgId,
        propertyId: hostProp.id,
        unitId: hostUnit.id,
        title: 'Diani Oceanfront Villa',
        nightlyPrice: 1_200_000n,
        maxGuests: 4,
        published: true,
      },
    });

    // (6) booking.confirmed via host booking creation
    const bookingRes = await t
      .http()
      .post('/api/v1/host/bookings')
      .set(auth(hostOwner))
      .send({
        listingId: listing.id,
        checkIn: '2026-12-20',
        checkOut: '2026-12-23',
        guests: 2,
        guest: { name: 'Zawadi Ouma', phone: '+254722499999' },
      })
      .expect(201);
    const bookingId: string = bookingRes.body.data.id;

    expect(await t.prisma.outboxEvent.count()).toBe(6);

    // Sweep sends all 6 once
    const sweepTime = new Date();
    const sweepStats = await runSweepViaJob(sweepTime);
    expect(sweepStats.claimed).toBe(6);
    expect(sweepStats.succeeded).toBe(6);
    expect(fakeTransport.calls).toHaveLength(6);

    const byType = new Map(fakeTransport.calls.map((c) => [c.event, c]));

    // Verify signatures and exact Slice 1 shapes + field-for-field match against public GET
    const checks: {
      event: string;
      secret: string;
      apiKey: string;
      publicPath: string;
      expectedKeys: readonly string[];
    }[] = [
      {
        event: 'tenancy.started',
        secret: landlordHook.secret,
        apiKey: landlordApiKey,
        publicPath: `/api/public/v1/tenancies/${tenancyId}`,
        expectedKeys: EXPECTED_SHAPES.tenancies,
      },
      {
        event: 'invoice.issued',
        secret: landlordHook.secret,
        apiKey: landlordApiKey,
        publicPath: `/api/public/v1/invoices/${invoiceId}`,
        expectedKeys: EXPECTED_SHAPES.invoices,
      },
      {
        event: 'payment.received',
        secret: landlordHook.secret,
        apiKey: landlordApiKey,
        publicPath: `/api/public/v1/payments/${paymentId}`,
        expectedKeys: EXPECTED_SHAPES.payments,
      },
      {
        event: 'tenancy.notice',
        secret: landlordHook.secret,
        apiKey: landlordApiKey,
        publicPath: `/api/public/v1/tenancies/${tenancyId}`,
        expectedKeys: EXPECTED_SHAPES.tenancies,
      },
      {
        event: 'maintenance.created',
        secret: landlordHook.secret,
        apiKey: landlordApiKey,
        publicPath: `/api/public/v1/maintenance-requests/${maintId}`,
        expectedKeys: EXPECTED_SHAPES.maintenanceRequests,
      },
      {
        event: 'booking.confirmed',
        secret: hostHook.secret,
        apiKey: hostApiKey,
        publicPath: `/api/public/v1/bookings/${bookingId}`,
        expectedKeys: EXPECTED_SHAPES.bookings,
      },
    ];

    const nowSec = Math.floor(sweepTime.getTime() / 1000);
    for (const item of checks) {
      const call = byType.get(item.event);
      expect(call, `Missing webhook call for ${item.event}`).toBeDefined();
      expect(call!.parsedBody.type).toBe(item.event);
      expect(call!.parsedBody.apiVersion).toBe('v1');
      expect(
        verifyWebhookSignature({
          secret: item.secret,
          header: call!.signature,
          rawBody: call!.rawBody,
          nowSec,
        }),
      ).toBe(true);
      expect(Object.keys(call!.parsedBody.data.object).sort()).toEqual(item.expectedKeys);
    }

    // Verify latest states match GET /api/public/v1/<resource>/:id field for field
    const publicNoticeTenancy = await t
      .http()
      .get(`/api/public/v1/tenancies/${tenancyId}`)
      .set('Authorization', `Bearer ${landlordApiKey}`)
      .expect(200);
    expect(byType.get('tenancy.notice')!.parsedBody.data.object).toEqual(
      publicNoticeTenancy.body.data,
    );

    const publicBooking = await t
      .http()
      .get(`/api/public/v1/bookings/${bookingId}`)
      .set('Authorization', `Bearer ${hostApiKey}`)
      .expect(200);
    expect(byType.get('booking.confirmed')!.parsedBody.data.object).toEqual(
      publicBooking.body.data,
    );

    // Non-emitting payment flows: reversal and deposit application must NOT emit payment.received
    fakeTransport.calls = [];
    const beforeOutboxCount = await t.prisma.outboxEvent.count();

    // Reverse the payment (step-up required)
    const suReverse = await stepUp(t, landlordOwner, '+254710400001');
    await t
      .http()
      .post(`/api/v1/payments/${paymentId}/reverse`)
      .set(auth(landlordOwner))
      .set('x-step-up', suReverse)
      .send({ reason: 'Cheque bounced at bank' })
      .expect(200);

    // End tenancy and settle deposit onto the unpaid invoice
    await t
      .http()
      .post(`/api/v1/tenancies/${tenancyId}/move-out`)
      .set(auth(landlordOwner))
      .send({ endDate: '2026-10-01', reason: 'Lease ended' })
      .expect(200);

    const suDeposit = await stepUp(t, landlordOwner, '+254710400001');
    await t
      .http()
      .post(`/api/v1/tenancies/${tenancyId}/deposit/settle`)
      .set(auth(landlordOwner))
      .set('x-step-up', suDeposit)
      .send({ applyAmount: 1_000_000, refundAmount: 2_000_000, refundReference: 'DEP-REF-1' })
      .expect(200);

    expect(await t.prisma.outboxEvent.count()).toBe(beforeOutboxCount);
    await runSweepViaJob();
    expect(fakeTransport.calls).toHaveLength(0);
  });

  it('5. Rollback: failure after emit inside the same transaction leaves no event and sends nothing', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Rollback Heights',
      ownerEmail: 'owner5@example.invalid',
      ownerPhone: '+254710500001',
    });

    await createWebhookEndpoint(owner, '+254710500001', {
      url: 'https://hooks.example.com/rollback',
      events: ['payment.received'],
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00055',
        firstName: 'Baraka',
        lastName: 'Otieno',
        phone: '+254722500001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'M-Pesa Paybill', kind: 'MPESA_PAYBILL', shortcode: '600111' },
    });
    const inbound = await t.prisma.inboundTransaction.create({
      data: {
        orgId,
        channelId: channel.id,
        source: 'MPESA_C2B',
        providerRef: 'MPESA-ROLLBACK-1',
        amount: 750_000n,
        occurredAt: new Date('2026-10-10T10:00:00.000Z'),
        raw: {},
      },
    });

    const db = t.app.get<Db>(DB);
    const payments = t.app.get(PaymentsService);

    await expect(
      db.$transaction(async (tx) => {
        await payments.recordAutomatic(tx, {
          orgId,
          tenantId: tenant.id,
          channel,
          amount: 750_000n,
          reference: 'MPESA-ROLLBACK-1',
          receivedAt: new Date('2026-10-10T10:00:00.000Z'),
          paidBy: 'Baraka Otieno',
          inboundId: inbound.id,
        });
        throw new Error('Simulated downstream failure after outbox.emit');
      }),
    ).rejects.toThrow('Simulated downstream failure after outbox.emit');

    expect(await t.prisma.outboxEvent.count()).toBe(0);
    expect(await t.prisma.webhookDelivery.count()).toBe(0);
    await runSweepViaJob();
    expect(fakeTransport.calls).toHaveLength(0);
  });

  it('6. Retries: 500 follows exact schedule up to +24h then FAILED; 3xx counts as failure without following Location', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Retry Estates',
      ownerEmail: 'owner6@example.invalid',
      ownerPhone: '+254710600001',
    });

    await createWebhookEndpoint(owner, '+254710600001', {
      url: 'https://hooks.example.com/flaky',
      events: ['payment.received'],
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00060',
        firstName: 'Halima',
        lastName: 'Ali',
        phone: '+254722600001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });

    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 200_000,
        receivedAt: '2026-10-05',
        reference: 'RETRY-1',
        notifyTenant: false,
      })
      .expect(201);

    let delivery = await t.prisma.webhookDelivery.findFirstOrThrow();
    const createdAt = delivery.createdAt;

    fakeTransport.handler = async () => ({
      ok: false,
      statusCode: 500,
      error: 'HTTP 500',
      responseExcerpt: 'Internal Server Error',
      durationMs: 12,
    });

    // Attempt 1 -> nextAttemptAt = createdAt + 1 minute
    await runSweepViaJob(createdAt);
    delivery = await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(delivery.status).toBe('PENDING');
    expect(delivery.attempts).toBe(1);
    expect(delivery.nextAttemptAt?.toISOString()).toBe(
      new Date(createdAt.getTime() + 60_000).toISOString(),
    );

    // Advance through remaining retry steps: +1m, +5m, +15m, +1h, +3h, +6h, +12h
    for (let idx = 0; idx < WEBHOOK_RETRY_OFFSETS_SECONDS.length - 1; idx++) {
      const tick = new Date(createdAt.getTime() + WEBHOOK_RETRY_OFFSETS_SECONDS[idx]! * 1000);
      await runSweepViaJob(tick);
      delivery = await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
      const expectedNext = new Date(
        createdAt.getTime() + WEBHOOK_RETRY_OFFSETS_SECONDS[idx + 1]! * 1000,
      );
      expect(delivery.status).toBe('PENDING');
      expect(delivery.attempts).toBe(idx + 2);
      expect(delivery.nextAttemptAt?.toISOString()).toBe(expectedNext.toISOString());
    }

    // Final retry at +24h fails -> status becomes FAILED, nextAttemptAt = null
    const at24h = new Date(createdAt.getTime() + 24 * 3600_000);
    await runSweepViaJob(at24h);
    delivery = await t.prisma.webhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
    expect(delivery.status).toBe('FAILED');
    expect(delivery.attempts).toBe(9);
    expect(delivery.nextAttemptAt).toBeNull();

    // Verify 3xx counts as a failure and never fetches a redirect Location
    fakeTransport.calls = [];
    fakeTransport.handler = async () => ({
      ok: false,
      statusCode: 302,
      error: 'HTTP 302 (redirects are not followed)',
      responseExcerpt: null,
      durationMs: 5,
    });
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 200_000,
        receivedAt: '2026-10-05',
        reference: 'RETRY-302',
        notifyTenant: false,
      })
      .expect(201);

    await runSweepViaJob(new Date(Date.now() + 5_000));
    expect(fakeTransport.calls).toHaveLength(1);
    const redirectedDelivery = await t.prisma.webhookDelivery.findFirstOrThrow({
      where: { id: { not: delivery.id } },
    });
    expect(redirectedDelivery.status).toBe('PENDING');
    expect(redirectedDelivery.lastStatusCode).toBe(302);
  });

  it('7. No double sending: two concurrent sweeps claim with SKIP LOCKED and send each delivery once', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Concurrent Towers',
      ownerEmail: 'owner7@example.invalid',
      ownerPhone: '+254710700001',
    });

    await createWebhookEndpoint(owner, '+254710700001', {
      url: 'https://hooks.example.com/concurrent',
      events: ['payment.received'],
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00070',
        firstName: 'Juma',
        lastName: 'Bakari',
        phone: '+254722700001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });

    for (let i = 1; i <= 5; i++) {
      await t
        .http()
        .post('/api/v1/payments')
        .set(auth(owner))
        .send({
          tenantId: tenant.id,
          channelId: channel.id,
          amount: 100_000 * i,
          receivedAt: '2026-10-06',
          reference: `CONC-${i}`,
          notifyTenant: false,
        })
        .expect(201);
    }

    fakeTransport.handler = async () => {
      await new Promise((r) => setTimeout(r, 40));
      return { ok: true, statusCode: 200, error: null, responseExcerpt: 'ok', durationMs: 40 };
    };

    const sweep = t.app.get(WebhookSweepService);
    const [s1, s2] = await Promise.all([sweep.runSweep(), sweep.runSweep()]);

    expect(s1.claimed + s2.claimed).toBe(5);
    expect(s1.succeeded + s2.succeeded).toBe(5);
    expect(fakeTransport.calls).toHaveLength(5);
    expect(new Set(fakeTransport.calls.map((c) => c.deliveryId)).size).toBe(5);
  });

  it('7b. One broken delivery does not abort the sweep: the others are still sent', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Poison Towers',
      ownerEmail: 'owner7b@example.invalid',
      ownerPhone: '+254710700002',
    });

    const broken = await createWebhookEndpoint(owner, '+254710700002', {
      url: 'https://hooks.example.com/broken',
      events: ['payment.received'],
    });
    await createWebhookEndpoint(owner, '+254710700002', {
      url: 'https://hooks.example.com/healthy',
      events: ['payment.received'],
    });
    // A secret that can no longer be decrypted (e.g. a removed field key) makes deliverOne throw.
    await t.prisma.webhookEndpoint.update({
      where: { id: broken.id },
      data: { secretEnc: Buffer.from('not-a-ciphertext') },
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00071',
        firstName: 'Amina',
        lastName: 'Odhiambo',
        phone: '+254722700002',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 100_000,
        receivedAt: '2026-10-06',
        reference: 'POISON-1',
        notifyTenant: false,
      })
      .expect(201);

    const stats = await runSweepViaJob();
    expect(stats.claimed).toBe(2);
    expect(stats.succeeded).toBe(1);
    expect(fakeTransport.calls.map((c) => c.url)).toEqual(['https://hooks.example.com/healthy']);

    const stuck = await t.prisma.webhookDelivery.findFirstOrThrow({
      where: { endpointId: broken.id },
    });
    expect(stuck.status).toBe('PENDING');
    expect(stuck.attempts).toBe(0);
  });

  it('8. Switching off: failure after 3 days of failingSince disables endpoint, fails pending deliveries, notifies owners only, and enable restores', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Three Day Courts',
      ownerEmail: 'owner8a@example.invalid',
      ownerPhone: '+254710800001',
    });

    // Add a second active OWNER and a MANAGER
    const ownerRoleId = await roleId(t, owner, 'OWNER');
    const suInviteOwner = await stepUp(t, owner, '+254710800001');
    const secondOwnerInvite = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .set('x-step-up', suInviteOwner)
      .send({
        firstName: 'Oscar',
        lastName: 'CoOwner',
        email: 'owner8b@example.invalid',
        phone: '+254710800002',
        roleId: ownerRoleId,
      })
      .expect(201);
    const secondOwner = await acceptInvite(t, 'owner8b@example.invalid');
    const manager = await addMember(t, owner, {
      email: 'mgr8@example.invalid',
      phone: '+254710800003',
      role: 'MANAGER',
    });

    const endpoint = await createWebhookEndpoint(owner, '+254710800001', {
      url: 'https://hooks.example.com/down-for-3-days',
      events: ['payment.received'],
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00080',
        firstName: 'Neema',
        lastName: 'Wambui',
        phone: '+254722800001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });

    // Queue 2 payments -> 2 pending deliveries (one due now, one scheduled in +10m)
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 100_000,
        receivedAt: '2026-10-07',
        reference: 'FAIL3D-1',
        notifyTenant: false,
      })
      .expect(201);
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 200_000,
        receivedAt: '2026-10-07',
        reference: 'FAIL3D-2',
        notifyTenant: false,
      })
      .expect(201);

    const allDeliveries = await t.prisma.webhookDelivery.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(allDeliveries).toHaveLength(2);
    // Defer the second delivery to the future so the first delivery's failure must fail pending ones
    await t.prisma.webhookDelivery.update({
      where: { id: allDeliveries[1]!.id },
      data: { nextAttemptAt: new Date(Date.now() + 600_000) },
    });

    // Backdate failingSince to 72 hours + 1 minute ago
    await t.prisma.webhookEndpoint.update({
      where: { id: endpoint.id },
      data: { failingSince: new Date(Date.now() - (72 * 3600_000 + 60_000)) },
    });

    outbox.length = 0;
    fakeTransport.handler = async () => ({
      ok: false,
      statusCode: 503,
      error: 'HTTP 503',
      responseExcerpt: 'Service Unavailable',
      durationMs: 8,
    });

    const stats = await runSweepViaJob();
    expect(stats.disabledEndpoints).toBe(1);

    const epAfter = await t.prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: endpoint.id },
    });
    expect(epAfter.status).toBe('DISABLED');
    expect(epAfter.disabledReason).toBe('FAILING');

    const deliveriesAfter = await t.prisma.webhookDelivery.findMany();
    expect(deliveriesAfter.every((d) => d.status === 'FAILED')).toBe(true);

    // Each owner gets 1 WEBHOOK_DISABLED notification and 1 email; manager gets 0
    const owner1Notices = await t.prisma.userNotification.findMany({
      where: { userId: owner.body.user.id, kind: 'WEBHOOK_DISABLED' },
    });
    const owner2Notices = await t.prisma.userNotification.findMany({
      where: { userId: secondOwner.body.user.id, kind: 'WEBHOOK_DISABLED' },
    });
    const managerNotices = await t.prisma.userNotification.findMany({
      where: { userId: manager.userId, kind: 'WEBHOOK_DISABLED' },
    });
    expect(owner1Notices).toHaveLength(1);
    expect(owner2Notices).toHaveLength(1);
    expect(managerNotices).toHaveLength(0);
    expect(secondOwnerInvite.body.data.userId).toBe(secondOwner.body.user.id);

    const emailsToOwner1 = outbox.filter(
      (m) => m.channel === 'email' && m.to === 'owner8a@example.invalid',
    );
    const emailsToOwner2 = outbox.filter(
      (m) => m.channel === 'email' && m.to === 'owner8b@example.invalid',
    );
    const emailsToManager = outbox.filter(
      (m) => m.channel === 'email' && m.to === 'mgr8@example.invalid',
    );
    expect(emailsToOwner1).toHaveLength(1);
    expect(emailsToOwner2).toHaveLength(1);
    expect(emailsToManager).toHaveLength(0);
    expect(emailsToOwner1[0]!.text).toContain(endpoint.url);
    expect(emailsToOwner1[0]!.text).toContain('HTTP 503');

    // New events write NO deliveries while disabled
    const countBeforeDisabledEvent = await t.prisma.webhookDelivery.count();
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 300_000,
        receivedAt: '2026-10-07',
        reference: 'WHILE-DISABLED',
        notifyTenant: false,
      })
      .expect(201);
    expect(await t.prisma.webhookDelivery.count()).toBe(countBeforeDisabledEvent);

    // Enable restores it (status ACTIVE, failingSince null)
    const restored = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/enable`)
      .set(auth(owner))
      .send({})
      .expect(200);
    expect(restored.body.data.status).toBe('ACTIVE');
    expect(restored.body.data.failingSince).toBeNull();
    expect(restored.body.data.disabledReason).toBeNull();
  });

  it('9. Log, resend and test: delivery log, new delivery on resend, 409 WEBHOOK_DISABLED, and test rate limit (10/min)', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Log & Resend Co',
      ownerEmail: 'owner9@example.invalid',
      ownerPhone: '+254710900001',
    });

    const endpoint = await createWebhookEndpoint(owner, '+254710900001', {
      url: 'https://hooks.example.com/log-test',
      events: ['payment.received'],
    });

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00090',
        firstName: 'Zuri',
        lastName: 'Muthoni',
        phone: '+254722900001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });

    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 150_000,
        receivedAt: '2026-10-08',
        reference: 'LOG-1',
        notifyTenant: false,
      })
      .expect(201);

    fakeTransport.handler = async () => ({
      ok: false,
      statusCode: 502,
      error: 'HTTP 502',
      responseExcerpt: 'Bad Gateway',
      durationMs: 6,
    });
    await runSweepViaJob();

    const logRes = await t
      .http()
      .get(`/api/v1/webhook-endpoints/${endpoint.id}/deliveries`)
      .set(auth(owner))
      .expect(200);
    expect(logRes.body.data).toHaveLength(1);
    const originalDelivery = logRes.body.data[0];
    expect(originalDelivery.status).toBe('PENDING');
    expect(originalDelivery.lastStatusCode).toBe(502);
    expect(originalDelivery.lastError).toBe('HTTP 502');
    expect(originalDelivery.eventType).toBe('payment.received');

    // Resend makes a NEW delivery row for the same eventId (old row preserved)
    const resentRes = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/deliveries/${originalDelivery.id}/resend`)
      .set(auth(owner))
      .send({})
      .expect(200);
    expect(resentRes.body.data.id).not.toBe(originalDelivery.id);
    expect(resentRes.body.data.eventId).toBe(originalDelivery.eventId);
    expect(resentRes.body.data.status).toBe('PENDING');
    expect(resentRes.body.data.attempts).toBe(0);

    // Resend on a disabled endpoint -> 409 WEBHOOK_DISABLED
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/disable`)
      .set(auth(owner))
      .send({})
      .expect(200);

    const resendDisabled = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/deliveries/${originalDelivery.id}/resend`)
      .set(auth(owner))
      .send({})
      .expect(409);
    expect(resendDisabled.body.error.code).toBe('WEBHOOK_DISABLED');

    // Re-enable and run `test`: returns fake's result, logs `ping`, and limits to 10/min
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/enable`)
      .set(auth(owner))
      .send({})
      .expect(200);

    fakeTransport.handler = async () => ({
      ok: true,
      statusCode: 204,
      error: null,
      responseExcerpt: null,
      durationMs: 9,
    });

    for (let i = 1; i <= 10; i++) {
      const testRes = await t
        .http()
        .post(`/api/v1/webhook-endpoints/${endpoint.id}/test`)
        .set(auth(owner))
        .send({})
        .expect(200);
      expect(testRes.body.data).toMatchObject({
        ok: true,
        statusCode: 204,
        error: null,
      });
    }

    const eleventhTest = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/test`)
      .set(auth(owner))
      .send({})
      .expect(429);
    expect(eleventhTest.body.error.code).toBe('RATE_LIMITED');

    const succeededLog = await t
      .http()
      .get(`/api/v1/webhook-endpoints/${endpoint.id}/deliveries?status=SUCCEEDED`)
      .set(auth(owner))
      .expect(200);
    expect(succeededLog.body.data).toHaveLength(10);
    expect(succeededLog.body.data[0].eventType).toBe('ping');
  });

  it('10. Organisation isolation: org A gets 404 on org B endpoints/deliveries and never receives org B events', async () => {
    const { owner: ownerA } = await onboardOrg(t, admin, {
      name: 'Org Alpha',
      ownerEmail: 'owner10a@example.invalid',
      ownerPhone: '+254711000001',
    });
    const { orgId: orgBId, owner: ownerB } = await onboardOrg(t, admin, {
      name: 'Org Bravo',
      ownerEmail: 'owner10b@example.invalid',
      ownerPhone: '+254711000002',
    });

    await createWebhookEndpoint(ownerA, '+254711000001', {
      url: 'https://hooks.example.com/org-a',
      events: ['payment.received'],
    });
    const epB = await createWebhookEndpoint(ownerB, '+254711000002', {
      url: 'https://hooks.example.com/org-b',
      events: ['payment.received'],
    });

    // Trigger an event in Org B
    const tenantB = await t.prisma.tenant.create({
      data: {
        orgId: orgBId,
        code: 'T00100',
        firstName: 'Bravo',
        lastName: 'Tenant',
        phone: '+254722100002',
      },
    });
    const channelB = await t.prisma.paymentChannel.create({
      data: { orgId: orgBId, name: 'Cash', kind: 'CASH' },
    });
    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(ownerB))
      .send({
        tenantId: tenantB.id,
        channelId: channelB.id,
        amount: 400_000,
        receivedAt: '2026-10-09',
        reference: 'ORGB-PAY-1',
        notifyTenant: false,
      })
      .expect(201);

    await runSweepViaJob();
    // Only Org B's endpoint receives Org B's payment!
    expect(fakeTransport.calls).toHaveLength(1);
    expect(fakeTransport.calls[0]!.url).toBe('https://hooks.example.com/org-b');

    const bDeliveries = await t
      .http()
      .get(`/api/v1/webhook-endpoints/${epB.id}/deliveries`)
      .set(auth(ownerB))
      .expect(200);
    const bDeliveryId: string = bDeliveries.body.data[0].id;

    // Org A sees only its own endpoint in list, and gets 404 on every route targeting Org B
    const listA = await t.http().get('/api/v1/webhook-endpoints').set(auth(ownerA)).expect(200);
    expect(listA.body.data).toHaveLength(1);
    expect(listA.body.data[0].url).toBe('https://hooks.example.com/org-a');

    await t
      .http()
      .patch(`/api/v1/webhook-endpoints/${epB.id}`)
      .set(auth(ownerA))
      .send({ description: 'Hijack' })
      .expect(404);
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${epB.id}/disable`)
      .set(auth(ownerA))
      .send({})
      .expect(404);
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${epB.id}/test`)
      .set(auth(ownerA))
      .send({})
      .expect(404);
    await t
      .http()
      .get(`/api/v1/webhook-endpoints/${epB.id}/deliveries`)
      .set(auth(ownerA))
      .expect(404);
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${epB.id}/deliveries/${bDeliveryId}/resend`)
      .set(auth(ownerA))
      .send({})
      .expect(404);
    const suDelCrossOrg = await stepUp(t, ownerA, '+254711000001');
    await t
      .http()
      .delete(`/api/v1/webhook-endpoints/${epB.id}`)
      .set(auth(ownerA))
      .set('x-step-up', suDelCrossOrg)
      .expect(404);
  });

  it('11. Rotation: after rotate-secret, the next attempt signs with the new secret and fails verification with the old one', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Rotation Properties',
      ownerEmail: 'owner11@example.invalid',
      ownerPhone: '+254711100001',
    });

    const created = await createWebhookEndpoint(owner, '+254711100001', {
      url: 'https://hooks.example.com/rotate',
      events: ['payment.received'],
    });
    const oldSecret = created.secret;

    const suRotate11 = await stepUp(t, owner, '+254711100001');
    const rotatedRes = await t
      .http()
      .post(`/api/v1/webhook-endpoints/${created.id}/rotate-secret`)
      .set(auth(owner))
      .set('x-step-up', suRotate11)
      .send({})
      .expect(200);
    const newSecret: string = rotatedRes.body.data.secret;
    expect(newSecret).not.toBe(oldSecret);

    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00110',
        firstName: 'Lulu',
        lastName: 'Kariuki',
        phone: '+254722110001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });

    await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: tenant.id,
        channelId: channel.id,
        amount: 250_000,
        receivedAt: '2026-10-10',
        reference: 'ROTATE-PAY-1',
        notifyTenant: false,
      })
      .expect(201);

    const sweepTime = new Date();
    await runSweepViaJob(sweepTime);
    expect(fakeTransport.calls).toHaveLength(1);

    const sent = fakeTransport.calls[0]!;
    const nowSec = Math.floor(sweepTime.getTime() / 1000);

    expect(
      verifyWebhookSignature({
        secret: newSecret,
        header: sent.signature,
        rawBody: sent.rawBody,
        nowSec,
      }),
    ).toBe(true);
    expect(
      verifyWebhookSignature({
        secret: oldSecret,
        header: sent.signature,
        rawBody: sent.rawBody,
        nowSec,
      }),
    ).toBe(false);
  });

  it('12. Recovery, switching off by hand and retention: success clears failingSince, a switched-off endpoint gets nothing, old rows are pruned', async () => {
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Recovery Heights',
      ownerEmail: 'owner12@example.invalid',
      ownerPhone: '+254711200001',
    });
    const endpoint = await createWebhookEndpoint(owner, '+254711200001', {
      url: 'https://hooks.example.com/recovers',
      events: ['payment.received'],
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00120',
        firstName: 'Baraka',
        lastName: 'Mutua',
        phone: '+254722120001',
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, name: 'Cash', kind: 'CASH' },
    });
    const recordPayment = (reference: string) =>
      t
        .http()
        .post('/api/v1/payments')
        .set(auth(owner))
        .send({
          tenantId: tenant.id,
          channelId: channel.id,
          amount: 100_000,
          receivedAt: '2026-10-06',
          reference,
          notifyTenant: false,
        })
        .expect(201);

    // A failure marks the endpoint as failing...
    await recordPayment('REC-1');
    fakeTransport.handler = async () => ({
      ok: false,
      statusCode: 503,
      error: null,
      responseExcerpt: 'down',
      durationMs: 3,
    });
    expect((await runSweepViaJob()).retried).toBe(1);
    const failing = await t.prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: endpoint.id },
    });
    expect(failing.failingSince).not.toBeNull();

    // ...and the next success clears it, so a later failure starts a fresh 3-day clock.
    fakeTransport.reset();
    expect((await runSweepViaJob(new Date(Date.now() + 2 * 60_000))).succeeded).toBe(1);
    const recovered = await t.prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: endpoint.id },
    });
    expect(recovered.failingSince).toBeNull();
    expect(recovered.consecutiveFailures).toBe(0);
    expect(recovered.lastSuccessAt).not.toBeNull();

    // A delivery already queued when the owner switches the endpoint off is never sent.
    await recordPayment('REC-2');
    await t
      .http()
      .post(`/api/v1/webhook-endpoints/${endpoint.id}/disable`)
      .set(auth(owner))
      .expect(200);
    fakeTransport.reset();
    await runSweepViaJob(new Date(Date.now() + 2 * 60_000));
    expect(fakeTransport.calls).toHaveLength(0);
    const queued = await t.prisma.webhookDelivery.findFirstOrThrow({
      where: { endpointId: endpoint.id, status: { not: 'SUCCEEDED' } },
    });
    expect(queued.status).toBe('FAILED');
    expect(queued.lastError).toBe('endpoint disabled');

    // After 30 days, deliveries and then their events are pruned.
    expect(await t.prisma.webhookDelivery.count({ where: { orgId } })).toBe(2);
    expect(await t.prisma.outboxEvent.count({ where: { orgId } })).toBe(2);
    const stats = await runSweepViaJob(new Date(Date.now() + 31 * 24 * 3600_000));
    expect(stats.prunedDeliveries).toBe(2);
    expect(stats.prunedEvents).toBe(2);
    expect(await t.prisma.webhookDelivery.count({ where: { orgId } })).toBe(0);
    expect(await t.prisma.outboxEvent.count({ where: { orgId } })).toBe(0);
  });
});

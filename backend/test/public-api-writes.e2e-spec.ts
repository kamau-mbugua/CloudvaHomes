import { hashPassword } from '../src/modules/auth/crypto.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  PASSWORD,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const EXPECTED_PAYMENT_KEYS = [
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
];

const EXPECTED_MAINTENANCE_KEYS = [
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
];

const EXPECTED_CHANNEL_KEYS = ['id', 'kind', 'name', 'propertyIds', 'status'];

const EXPECTED_PUBLIC_OPENAPI_PATHS = [
  '/api/public/v1/applicants',
  '/api/public/v1/applicants/{id}',
  '/api/public/v1/bookings',
  '/api/public/v1/bookings/{id}',
  '/api/public/v1/invoices',
  '/api/public/v1/invoices/{id}',
  '/api/public/v1/maintenance-requests',
  '/api/public/v1/maintenance-requests/{id}',
  '/api/public/v1/payment-channels',
  '/api/public/v1/payments',
  '/api/public/v1/payments/{id}',
  '/api/public/v1/properties',
  '/api/public/v1/properties/{id}',
  '/api/public/v1/remittances',
  '/api/public/v1/remittances/{id}',
  '/api/public/v1/tenancies',
  '/api/public/v1/tenancies/{id}',
  '/api/public/v1/tenants',
  '/api/public/v1/tenants/{id}',
  '/api/public/v1/units',
  '/api/public/v1/units/{id}',
  '/api/public/v1/vacancies',
  '/api/public/v1/vacancies/{id}',
];

describe('Phase 25, slice 2: public API writes with Idempotency-Key (e2e)', () => {
  let t: TestApp;
  let admin: Session;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await clearRateLimits(t.prisma);
    await createPlatformAdmin(t.prisma, 'admin@example.invalid');
    admin = await login(t, 'admin@example.invalid');
  });

  async function createOwnerKey(
    owner: Session,
    ownerPhone: string,
    body: { name: string; scopes?: string[] } = { name: 'Integration key' },
  ): Promise<{ id: string; name: string; prefix: string; scopes: string[]; secret: string }> {
    const token = await stepUp(t, owner, ownerPhone);
    const res = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', token)
      .send(body)
      .expect(201);
    return res.body.data;
  }

  async function seedBillingFixture(orgId: string) {
    const prop = await t.prisma.property.create({
      data: { orgId, name: 'Sunrise Apartments', code: 'SUN' },
    });
    const unit = await t.prisma.unit.create({
      data: { orgId, propertyId: prop.id, number: 'A1', rentAmount: 2_500_000n },
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00001',
        firstName: 'Wanjiru',
        lastName: 'Mwangi',
        phone: '+254722111000',
      },
    });
    const tenancy = await t.prisma.tenancy.create({
      data: {
        orgId,
        tenantId: tenant.id,
        unitId: unit.id,
        rentAmount: 2_500_000n,
        billingDay: 1,
        startDate: new Date('2026-01-01'),
      },
    });
    const invoice = await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2026-000001',
        tenancyId: tenancy.id,
        tenantId: tenant.id,
        unitId: unit.id,
        propertyId: prop.id,
        period: '2026-01',
        kind: 'MONTHLY',
        issueDate: new Date('2026-01-01'),
        dueDate: new Date('2026-01-08'),
        total: 2_500_000n,
      },
    });
    const channel = await t.prisma.paymentChannel.create({
      data: { orgId, kind: 'CASH', name: 'Office cash' },
    });
    return { prop, unit, tenant, tenancy, invoice, channel };
  }

  // ── 1. Scopes ──

  it('1. offers write scopes marked write, omits them by default, and rejects POSTs on read-only keys with 403', async () => {
    const ownerPhone = '+254711000001';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Scopes Org',
      ownerEmail: 'owner@scopes-w.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);

    const scopesRes = await t.http().get('/api/v1/api-keys/scopes').set(auth(owner)).expect(200);
    const allPerms: Array<{ key: string; access: string }> = scopesRes.body.data.flatMap(
      (g: { permissions: Array<{ key: string; access: string }> }) => g.permissions,
    );
    expect(allPerms.filter((p) => p.access === 'write').map((p) => p.key)).toEqual([
      'payments:create',
      'maintenance:create',
    ]);
    expect(allPerms.filter((p) => p.access === 'read').length).toBe(9);

    // Key created without `scopes` gets read scopes only
    const defaultKey = await createOwnerKey(owner, ownerPhone, { name: 'Default key' });
    expect(defaultKey.scopes).not.toContain('payments:create');
    expect(defaultKey.scopes).not.toContain('maintenance:create');

    await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(defaultKey.secret))
      .set('Idempotency-Key', 'pay-1')
      .send({
        tenantId: fx.tenant.id,
        channelId: fx.channel.id,
        amount: 1_000_000,
        receivedAt: '2026-01-05',
      })
      .expect(403);

    await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(defaultKey.secret))
      .set('Idempotency-Key', 'mnt-1')
      .send({
        unitId: fx.unit.id,
        title: 'Broken window latch',
        description: 'Bedroom latch does not close',
      })
      .expect(403);
  });

  // ── 2. The header ──

  it('2. rejects missing, empty, >100-char, space-containing, and non-ASCII Idempotency-Key headers with 422 naming Idempotency-Key', async () => {
    const ownerPhone = '+254711000002';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Header Org',
      ownerEmail: 'owner@header-w.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Writer',
      scopes: ['payments:create', 'maintenance:create'],
    });

    const paymentBody = {
      tenantId: fx.tenant.id,
      channelId: fx.channel.id,
      amount: 500_000,
      receivedAt: '2026-01-05',
    };
    const maintenanceBody = {
      unitId: fx.unit.id,
      title: 'Leaking pipe',
      description: 'Pipe under bathroom basin leaks',
    };

    // Missing header
    const missingPay = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .send(paymentBody)
      .expect(422);
    expect(missingPay.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
    );

    const missingMnt = await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(key.secret))
      .send(maintenanceBody)
      .expect(422);
    expect(missingMnt.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
    );

    // Empty, 101 chars, inner space, non-ASCII
    for (const bad of ['', 'x'.repeat(101), 'abc def', 'kes-¢-99']) {
      const pRes = await t
        .http()
        .post('/api/public/v1/payments')
        .set(auth(key.secret))
        .set('Idempotency-Key', bad)
        .send(paymentBody)
        .expect(422);
      expect(pRes.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
      );

      const mRes = await t
        .http()
        .post('/api/public/v1/maintenance-requests')
        .set(auth(key.secret))
        .set('Idempotency-Key', bad)
        .send(maintenanceBody)
        .expect(422);
      expect(mRes.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
      );
    }

    expect(await t.prisma.payment.count({ where: { orgId } })).toBe(0);
    expect(await t.prisma.maintenanceRequest.count({ where: { orgId } })).toBe(0);
  });

  // ── 3 & 4. Recording a payment + Replay ──

  it('3 & 4. records a payment (exact shape, allocation, recordedById, receipt, owner PAYMENT_RECEIVED notice, audit apiKeyId) and handles replay + mismatch', async () => {
    const ownerPhone = '+254711000003';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Pay & Replay Org',
      ownerEmail: 'owner@payreplay.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'ERP Payments',
      scopes: ['payments:create'],
    });

    outbox.length = 0;
    const body = {
      tenantId: fx.tenant.id,
      channelId: fx.channel.id,
      amount: 1_500_000,
      receivedAt: '2026-01-05',
      reference: 'slip-101',
      paidBy: 'Wanjiru Mwangi',
    };

    const first = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'erp-pay-001')
      .send(body)
      .expect(201);

    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(Object.keys(first.body.data).sort()).toEqual(EXPECTED_PAYMENT_KEYS);
    expect(first.body.data.amount).toBe(1_500_000);
    expect(first.body.data.unallocated).toBe(0);
    expect(first.body.data.currency).toBe('KES');

    // Invoice amountPaid increased
    const invAfter = await t.prisma.invoice.findUniqueOrThrow({ where: { id: fx.invoice.id } });
    expect(invAfter.amountPaid).toBe(1_500_000n);

    // recordedById is the key's creator, and stored idempotencyKey is namespaced
    const dbPayment = await t.prisma.payment.findUniqueOrThrow({
      where: { id: first.body.data.id },
    });
    expect(dbPayment.recordedById).toBe(owner.body.user.id);
    expect(dbPayment.idempotencyKey).toBe(`api:${key.id}:erp-pay-001`);

    // One SMS receipt sent to tenant
    const tenantReceipts = outbox.filter((m) => m.to === fx.tenant.phone);
    expect(tenantReceipts).toHaveLength(1);

    // Key's creator received PAYMENT_RECEIVED notification once
    const ownerPaymentNotifs = await t.prisma.userNotification.findMany({
      where: { orgId, userId: owner.body.user.id, kind: 'PAYMENT_RECEIVED' },
    });
    expect(ownerPaymentNotifs).toHaveLength(1);

    // Audit row records both apiKeyId and actorId = creator
    const auditRow = await t.prisma.auditLog.findFirstOrThrow({
      where: { orgId, action: 'payment.create', entityId: first.body.data.id },
    });
    expect(auditRow.apiKeyId).toBe(key.id);
    expect(auditRow.actorId).toBe(owner.body.user.id);

    // 4. Replay with same key & body -> 201, Idempotent-Replayed: true, same id, no extra row/receipt/notice
    const replayRes = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'erp-pay-001')
      .send(body)
      .expect(201);

    expect(replayRes.headers['idempotent-replayed']).toBe('true');
    expect(replayRes.body.data.id).toBe(first.body.data.id);
    expect(await t.prisma.payment.count({ where: { orgId } })).toBe(1);
    expect(outbox.filter((m) => m.to === fx.tenant.phone)).toHaveLength(1);
    expect(
      await t.prisma.userNotification.count({
        where: { orgId, userId: owner.body.user.id, kind: 'PAYMENT_RECEIVED' },
      }),
    ).toBe(1);

    // Same key with different amount -> 409 IDEMPOTENCY_MISMATCH
    const mismatch = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'erp-pay-001')
      .send({ ...body, amount: 2_000_000 })
      .expect(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });

  // ── 5. Namespaces ──

  it('5. isolates Idempotency-Key namespaces per API key and from web POST /payments, and refuses api: on internal POST /payments', async () => {
    const ownerPhone = '+254711000005';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Namespace Org',
      ownerEmail: 'owner@ns.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key1 = await createOwnerKey(owner, ownerPhone, {
      name: 'Key One',
      scopes: ['payments:create'],
    });
    const key2 = await createOwnerKey(owner, ownerPhone, {
      name: 'Key Two',
      scopes: ['payments:create'],
    });

    const basePayload = {
      tenantId: fx.tenant.id,
      channelId: fx.channel.id,
      amount: 400_000,
      receivedAt: '2026-01-05',
      notifyTenant: false,
    };

    const p1 = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key1.secret))
      .set('Idempotency-Key', 'same-raw-key')
      .send(basePayload)
      .expect(201);

    const p2 = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key2.secret))
      .set('Idempotency-Key', 'same-raw-key')
      .send(basePayload)
      .expect(201);
    expect(p2.headers['idempotent-replayed']).toBeUndefined();
    expect(p2.body.data.id).not.toBe(p1.body.data.id);

    // Web POST /api/v1/payments with the same raw key makes a third payment
    const p3 = await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .set('Idempotency-Key', 'same-raw-key')
      .send(basePayload)
      .expect(201);
    expect(p3.body.data.id).not.toBe(p1.body.data.id);
    expect(p3.body.data.id).not.toBe(p2.body.data.id);
    expect(await t.prisma.payment.count({ where: { orgId } })).toBe(3);

    // Web POST /api/v1/payments with a key starting `api:` -> 422
    const refused = await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .set('Idempotency-Key', `api:${key1.id}:forged`)
      .send(basePayload)
      .expect(422);
    expect(refused.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
    );
  });

  // ── 6. Racing ──

  it('6. deduplicates two parallel identical requests so only one row is created and both answer 201 with the same id', async () => {
    const ownerPhone = '+254711000006';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Race Org',
      ownerEmail: 'owner@race.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Race Writer',
      scopes: ['payments:create', 'maintenance:create'],
    });

    const payPayload = {
      tenantId: fx.tenant.id,
      channelId: fx.channel.id,
      amount: 800_000,
      receivedAt: '2026-01-05',
      notifyTenant: false,
    };

    const [r1, r2] = await Promise.all([
      t
        .http()
        .post('/api/public/v1/payments')
        .set(auth(key.secret))
        .set('Idempotency-Key', 'race-pay-key')
        .send(payPayload),
      t
        .http()
        .post('/api/public/v1/payments')
        .set(auth(key.secret))
        .set('Idempotency-Key', 'race-pay-key')
        .send(payPayload),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r1.body.data.id).toBe(r2.body.data.id);
    expect(await t.prisma.payment.count({ where: { orgId } })).toBe(1);

    const mntPayload = {
      unitId: fx.unit.id,
      title: 'Balcony door jammed',
      description: 'Sliding door roller stuck on track',
    };

    const [m1, m2] = await Promise.all([
      t
        .http()
        .post('/api/public/v1/maintenance-requests')
        .set(auth(key.secret))
        .set('Idempotency-Key', 'race-mnt-key')
        .send(mntPayload),
      t
        .http()
        .post('/api/public/v1/maintenance-requests')
        .set(auth(key.secret))
        .set('Idempotency-Key', 'race-mnt-key')
        .send(mntPayload),
    ]);

    expect(m1.status).toBe(201);
    expect(m2.status).toBe(201);
    expect(m1.body.data.id).toBe(m2.body.data.id);
    expect(await t.prisma.maintenanceRequest.count({ where: { orgId } })).toBe(1);
  });

  // ── 7. Other organisations ──

  it('7. rejects another organisation’s tenant or channel with 404 and invoice allocation with 422 allocations[0].invoiceId, writing nothing', async () => {
    const { orgId: orgAId, owner: ownerA } = await onboardOrg(t, admin, {
      name: 'Org A',
      ownerEmail: 'owner@orga-w.test',
      ownerPhone: '+254711000071',
    });
    const { orgId: orgBId } = await onboardOrg(t, admin, {
      name: 'Org B',
      ownerEmail: 'owner@orgb-w.test',
      ownerPhone: '+254711000072',
    });

    const fxA = await seedBillingFixture(orgAId);
    const fxB = await seedBillingFixture(orgBId);
    const keyA = await createOwnerKey(ownerA, '+254711000071', {
      name: 'Org A Writer',
      scopes: ['payments:create', 'maintenance:create'],
    });

    // Org B tenant -> 404
    await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(keyA.secret))
      .set('Idempotency-Key', 'cross-tenant')
      .send({
        tenantId: fxB.tenant.id,
        channelId: fxA.channel.id,
        amount: 500_000,
        receivedAt: '2026-01-05',
      })
      .expect(404);

    // Org B channel -> 404
    await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(keyA.secret))
      .set('Idempotency-Key', 'cross-channel')
      .send({
        tenantId: fxA.tenant.id,
        channelId: fxB.channel.id,
        amount: 500_000,
        receivedAt: '2026-01-05',
      })
      .expect(404);

    // Org B invoice in allocations -> 422 naming allocations[0].invoiceId
    const badAlloc = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(keyA.secret))
      .set('Idempotency-Key', 'cross-invoice')
      .send({
        tenantId: fxA.tenant.id,
        channelId: fxA.channel.id,
        amount: 500_000,
        receivedAt: '2026-01-05',
        allocations: [{ invoiceId: fxB.invoice.id, amount: 500_000 }],
      })
      .expect(422);
    expect(badAlloc.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'allocations[0].invoiceId' })]),
    );

    // Org B unit on maintenance -> 404
    await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(keyA.secret))
      .set('Idempotency-Key', 'cross-unit')
      .send({
        unitId: fxB.unit.id,
        title: 'Roof leak',
        description: 'Water dripping in hallway',
      })
      .expect(404);

    expect(await t.prisma.payment.count()).toBe(0);
    expect(await t.prisma.maintenanceRequest.count()).toBe(0);
  });

  // ── 8. Suspended organisation ──

  it('8. allows POST /payments (201) while refusing POST /maintenance-requests (403 ORG_SUSPENDED) when suspended', async () => {
    const ownerPhone = '+254711000008';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Suspended Write Org',
      ownerEmail: 'owner@susp-w.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Suspended Key',
      scopes: ['payments:create', 'maintenance:create'],
    });

    await t.prisma.organization.update({
      where: { id: orgId },
      data: { status: 'SUSPENDED' },
    });

    await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'susp-pay-1')
      .send({
        tenantId: fx.tenant.id,
        channelId: fx.channel.id,
        amount: 1_000_000,
        receivedAt: '2026-01-05',
        notifyTenant: false,
      })
      .expect(201);

    const mntDenied = await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'susp-mnt-1')
      .send({
        unitId: fx.unit.id,
        title: 'Gate hinge',
        description: 'Main gate hinge squeaks',
      })
      .expect(403);
    expect(mntDenied.body.error.code).toBe('ORG_SUSPENDED');
  });

  // ── 9. Maintenance ──

  it('9. creates maintenance requests with tenant + property-scoped staff notices once, skips notices on replay, and rejects title mismatch with 409', async () => {
    const ownerPhone = '+254711000009';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Maint Org',
      ownerEmail: 'owner@maint-w.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const otherProp = await t.prisma.property.create({
      data: { orgId, name: 'Other Court', code: 'OTH' },
    });

    // Link tenant to a portal User account
    const tenantUser = await t.prisma.user.create({
      data: {
        email: 'wanjiru@tenant.test',
        phone: fx.tenant.phone,
        firstName: 'Wanjiru',
        lastName: 'Mwangi',
        passwordHash: await hashPassword(PASSWORD),
      },
    });
    await t.prisma.tenant.update({
      where: { id: fx.tenant.id },
      data: { userId: tenantUser.id },
    });

    // Caretaker 1: maintenance:update on fx.prop -> SHOULD be notified
    const caretakerProp1 = await addMember(t, owner, {
      email: 'ct1@maint-w.test',
      phone: '+254711000091',
      role: 'CARETAKER',
    });
    await t.prisma.membership.update({
      where: { orgId_userId: { orgId, userId: caretakerProp1.userId } },
      data: { propertyIds: [fx.prop.id] },
    });

    // Caretaker 2: maintenance:update limited to otherProp -> MUST NOT be notified
    const caretakerProp2 = await addMember(t, owner, {
      email: 'ct2@maint-w.test',
      phone: '+254711000092',
      role: 'CARETAKER',
    });
    await t.prisma.membership.update({
      where: { orgId_userId: { orgId, userId: caretakerProp2.userId } },
      data: { propertyIds: [otherProp.id] },
    });

    // Accountant: no maintenance:update permission -> MUST NOT be notified
    const accountant = await addMember(t, owner, {
      email: 'acc@maint-w.test',
      phone: '+254711000093',
      role: 'ACCOUNTANT',
    });
    expect(accountant.body.permissions).not.toContain('maintenance:update');

    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Helpdesk Bot',
      scopes: ['maintenance:create'],
    });

    const payload = {
      unitId: fx.unit.id,
      title: 'Burst kitchen pipe',
      description: 'Cold water supply line under sink burst',
      category: 'PLUMBING',
      priority: 'URGENT',
    };

    const created = await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'mnt-bot-001')
      .send(payload)
      .expect(201);

    expect(created.headers['idempotent-replayed']).toBeUndefined();
    expect(Object.keys(created.body.data).sort()).toEqual(EXPECTED_MAINTENANCE_KEYS);
    const ticketNumber: string = created.body.data.number;

    // Tenant notified once
    const tenantNotifs = await t.prisma.userNotification.findMany({
      where: { orgId, userId: tenantUser.id, kind: 'MAINTENANCE_CREATED' },
    });
    expect(tenantNotifs).toHaveLength(1);

    // Caretaker on fx.prop (and owner) notified once with key name in title
    const ct1Notifs = await t.prisma.userNotification.findMany({
      where: { orgId, userId: caretakerProp1.userId, kind: 'MAINTENANCE_CREATED' },
    });
    expect(ct1Notifs).toHaveLength(1);
    expect(ct1Notifs[0]!.title).toBe(`New maintenance ticket ${ticketNumber} from Helpdesk Bot`);
    expect(ct1Notifs[0]!.actionUrl).toBe(`/app/maintenance?q=${encodeURIComponent(ticketNumber)}`);

    // Caretaker on otherProp and Accountant without permission are NOT notified
    expect(
      await t.prisma.userNotification.count({
        where: { orgId, userId: caretakerProp2.userId, kind: 'MAINTENANCE_CREATED' },
      }),
    ).toBe(0);
    expect(
      await t.prisma.userNotification.count({
        where: { orgId, userId: accountant.userId, kind: 'MAINTENANCE_CREATED' },
      }),
    ).toBe(0);

    const totalNotifsAfterCreate = await t.prisma.userNotification.count({
      where: { orgId, kind: 'MAINTENANCE_CREATED' },
    });

    // Replay -> 201, Idempotent-Replayed: true, no new notifications
    const replay = await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'mnt-bot-001')
      .send(payload)
      .expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.data.id).toBe(created.body.data.id);
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'MAINTENANCE_CREATED' } }),
    ).toBe(totalNotifsAfterCreate);

    // Different title with same key -> 409 IDEMPOTENCY_MISMATCH
    const mismatch = await t
      .http()
      .post('/api/public/v1/maintenance-requests')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'mnt-bot-001')
      .send({ ...payload, title: 'Different title' })
      .expect(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });

  // ── 10. Payment channels ──

  it('10. lists payment channels for payments:view or payments:create with exact safe fields and pagination, and 403 otherwise', async () => {
    const ownerPhone = '+254711000010';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Channels Org',
      ownerEmail: 'owner@channels-w.test',
      ownerPhone,
    });

    await t.prisma.paymentChannel.create({
      data: {
        orgId,
        kind: 'MPESA_PAYBILL',
        name: 'Main M-Pesa Paybill',
        shortcode: '522522',
        secretsEnc: Buffer.from('daraja-encrypted-secrets'),
        callbackToken: 'secret-callback-token-1',
      },
    });
    await t.prisma.paymentChannel.create({
      data: {
        orgId,
        kind: 'BANK_ACCOUNT',
        name: 'KCB Rent Collection',
        bankName: 'KCB',
        accountNumber: '1234567890',
        bankAdapter: 'HODI_JSON',
        callbackToken: 'secret-callback-token-2',
      },
    });
    await t.prisma.paymentChannel.create({
      data: { orgId, kind: 'CASH', name: 'Office Cash', status: 'INACTIVE' },
    });

    const viewKey = await createOwnerKey(owner, ownerPhone, {
      name: 'View Key',
      scopes: ['payments:view'],
    });
    const createOnlyKey = await createOwnerKey(owner, ownerPhone, {
      name: 'Create Key',
      scopes: ['payments:create'],
    });
    const neitherKey = await createOwnerKey(owner, ownerPhone, {
      name: 'Neither Key',
      scopes: ['properties:view'],
    });

    const p1 = await t
      .http()
      .get('/api/public/v1/payment-channels?limit=2')
      .set(auth(viewKey.secret))
      .expect(200);
    expect(p1.body.data).toHaveLength(2);
    expect(typeof p1.body.nextCursor).toBe('string');
    for (const ch of p1.body.data) {
      expect(Object.keys(ch).sort()).toEqual(EXPECTED_CHANNEL_KEYS);
    }
    const raw = JSON.stringify(p1.body);
    expect(raw).not.toContain('secret-callback-token');
    expect(raw).not.toContain('1234567890');
    expect(raw).not.toContain('522522');
    expect(raw).not.toContain('HODI_JSON');

    const p2 = await t
      .http()
      .get(
        `/api/public/v1/payment-channels?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`,
      )
      .set(auth(createOnlyKey.secret))
      .expect(200);
    expect(p2.body.data).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();

    await t.http().get('/api/public/v1/payment-channels').set(auth(neitherKey.secret)).expect(403);
  });

  // ── 11. Audit ──

  it('11. returns apiKey { id, name, prefix } on GET /audit-logs for key writes (even after key revocation) and null for human writes', async () => {
    const ownerPhone = '+254711000011';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Audit Key Org',
      ownerEmail: 'owner@auditkey.test',
      ownerPhone,
    });
    const fx = await seedBillingFixture(orgId);
    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Xero Sync',
      scopes: ['payments:create'],
    });

    // Payment via API key
    const apiPay = await t
      .http()
      .post('/api/public/v1/payments')
      .set(auth(key.secret))
      .set('Idempotency-Key', 'audit-pay-1')
      .send({
        tenantId: fx.tenant.id,
        channelId: fx.channel.id,
        amount: 500_000,
        receivedAt: '2026-01-05',
        notifyTenant: false,
      })
      .expect(201);

    // Payment via human session
    const humanPay = await t
      .http()
      .post('/api/v1/payments')
      .set(auth(owner))
      .send({
        tenantId: fx.tenant.id,
        channelId: fx.channel.id,
        amount: 300_000,
        receivedAt: '2026-01-05',
        notifyTenant: false,
      })
      .expect(201);

    const logsBeforeRevoke = await t
      .http()
      .get('/api/v1/audit-logs?entity=payment&pageSize=20')
      .set(auth(owner))
      .expect(200);

    const apiAudit = logsBeforeRevoke.body.data.find(
      (e: { entityId: string }) => e.entityId === apiPay.body.data.id,
    );
    const humanAudit = logsBeforeRevoke.body.data.find(
      (e: { entityId: string }) => e.entityId === humanPay.body.data.id,
    );

    expect(apiAudit.apiKey).toEqual({
      id: key.id,
      name: 'Xero Sync',
      prefix: key.prefix,
    });
    expect(humanAudit.apiKey).toBeNull();

    // Revoke the key -> historical audit row still shows apiKey
    const su = await stepUp(t, owner, ownerPhone);
    await t
      .http()
      .delete(`/api/v1/api-keys/${key.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(204);

    const logsAfterRevoke = await t
      .http()
      .get('/api/v1/audit-logs?entity=payment&pageSize=20')
      .set(auth(owner))
      .expect(200);
    const apiAuditAfter = logsAfterRevoke.body.data.find(
      (e: { entityId: string }) => e.entityId === apiPay.body.data.id,
    );
    expect(apiAuditAfter.apiKey).toEqual({
      id: key.id,
      name: 'Xero Sync',
      prefix: key.prefix,
    });
  });

  // ── 12. OpenAPI ──

  it('12. documents required Idempotency-Key and Idempotent-Replayed on both POST operations and includes /api/public/v1/payment-channels', async () => {
    const res = await t.http().get('/api/public/v1/openapi.json').expect(200);
    expect(Object.keys(res.body.paths).sort()).toEqual(EXPECTED_PUBLIC_OPENAPI_PATHS);
    expect(res.body.info.description).toContain('Idempotency-Key');

    for (const postPath of ['/api/public/v1/payments', '/api/public/v1/maintenance-requests']) {
      const postOp = res.body.paths[postPath].post;
      expect(postOp).toBeDefined();
      expect(postOp.parameters).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
          }),
        ]),
      );
      expect(Object.keys(postOp.responses)).toEqual(
        expect.arrayContaining(['201', '401', '403', '404', '409', '422', '429']),
      );
      expect(postOp.responses['201'].headers['Idempotent-Replayed']).toBeDefined();
    }
  });
});

import { buildOpenApiDocument } from '../src/app.setup.js';
import { windowStartFor } from '../src/common/rate-limit/rate-limit.service.js';
import { sha256 } from '../src/modules/auth/crypto.js';
import {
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

const EXPECTED_RESOURCE_KEYS = {
  properties: [
    'code',
    'county',
    'createdAt',
    'floors',
    'id',
    'landlordId',
    'location',
    'mode',
    'name',
    'restrictAmenitiesAfterDays',
    'status',
    'updatedAt',
    'use',
  ],
  units: [
    'categoryId',
    'createdAt',
    'currency',
    'description',
    'featureIds',
    'floor',
    'id',
    'number',
    'propertyId',
    'readiness',
    'rentAmount',
    'sizeSqft',
    'status',
    'unitTypeId',
    'updatedAt',
  ],
  tenants: [
    'code',
    'companyName',
    'createdAt',
    'creditBalance',
    'currency',
    'email',
    'firstName',
    'id',
    'lastName',
    'phone',
    'remindersOff',
    'updatedAt',
  ],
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
  vacancies: [
    'availableFrom',
    'bathrooms',
    'bedrooms',
    'closeReason',
    'closedAt',
    'createdAt',
    'currency',
    'description',
    'features',
    'furnished',
    'id',
    'propertyId',
    'publishedAt',
    'rentAmount',
    'status',
    'title',
    'unitId',
    'updatedAt',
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

describe('Phase 25, slice 1: API keys and read-only public API (e2e)', () => {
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
  ): Promise<{ id: string; prefix: string; scopes: string[]; secret: string }> {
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

  // ── 1. Managing keys ──

  it('1. manages keys (step-up, secret once, scopes validation, 10-key limit, OWNER_ONLY, audit redaction)', async () => {
    const ownerPhone = '+254710000001';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Kilimani Courts',
      ownerEmail: 'owner@kilimani.test',
      ownerPhone,
      kind: 'LANDLORD',
    });

    // Without step-up -> 403 STEP_UP_REQUIRED
    const noStepUp = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .send({ name: 'Accounting sync' })
      .expect(403);
    expect(noStepUp.body.error.code).toBe('STEP_UP_REQUIRED');

    // With step-up & no scopes -> 201, khq_ secret, 12-char prefix, all LANDLORD read scopes
    const su = await stepUp(t, owner, ownerPhone);
    const created = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Accounting sync' })
      .expect(201);

    const firstKey = created.body.data;
    expect(firstKey.secret.startsWith('khq_')).toBe(true);
    expect(firstKey.prefix).toBe(firstKey.secret.slice(0, 12));
    expect(firstKey.prefix).toHaveLength(12);
    expect(firstKey.scopes).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'vacancies:view',
      'maintenance:view',
    ]);

    // GET /api-keys never contains secret or secretHash
    const listed = await t.http().get('/api/v1/api-keys').set(auth(owner)).expect(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].secret).toBeUndefined();
    expect(listed.body.data[0].secretHash).toBeUndefined();
    expect(JSON.stringify(listed.body)).not.toContain(firstKey.secret);
    expect(JSON.stringify(listed.body)).not.toContain(sha256(firstKey.secret));

    // Invalid scopes: bookings:view on LANDLORD -> 422; write scope -> 422; empty -> 422
    await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Bad host scope', scopes: ['bookings:view'] })
      .expect(422);

    await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Bad write scope', scopes: ['invoices:create'] })
      .expect(422);

    await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Empty scopes', scopes: [] })
      .expect(422);

    // Rename without step-up succeeds; changing scopes without step-up -> 403 STEP_UP_REQUIRED
    await t
      .http()
      .patch(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .send({ name: 'Renamed sync' })
      .expect(200);

    const patchNoSu = await t
      .http()
      .patch(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .send({ scopes: ['properties:view'] })
      .expect(403);
    expect(patchNoSu.body.error.code).toBe('STEP_UP_REQUIRED');

    await t
      .http()
      .patch(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ scopes: ['properties:view', 'units:view'] })
      .expect(200);

    // Rotate and revoke without step-up -> 403 STEP_UP_REQUIRED, and nothing changes
    const rotateNoSu = await t
      .http()
      .post(`/api/v1/api-keys/${firstKey.id}/rotate`)
      .set(auth(owner))
      .expect(403);
    expect(rotateNoSu.body.error.code).toBe('STEP_UP_REQUIRED');
    const revokeNoSu = await t
      .http()
      .delete(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .expect(403);
    expect(revokeNoSu.body.error.code).toBe('STEP_UP_REQUIRED');
    const untouched = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: firstKey.id } });
    expect(untouched.revokedAt).toBeNull();
    expect(untouched.secretHash).toBe(sha256(firstKey.secret));

    // Rotate -> 200 with a new secret
    const rotated = await t
      .http()
      .post(`/api/v1/api-keys/${firstKey.id}/rotate`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(200);
    const rotatedSecret: string = rotated.body.data.secret;
    expect(rotatedSecret.startsWith('khq_')).toBe(true);
    expect(rotatedSecret).not.toBe(firstKey.secret);

    // Create 9 more active keys (total 10 active) -> 11th active key returns 409 API_KEY_LIMIT
    for (let i = 2; i <= 10; i++) {
      await t
        .http()
        .post('/api/v1/api-keys')
        .set(auth(owner))
        .set('x-step-up', su)
        .send({ name: `Key ${i}` })
        .expect(201);
    }

    const eleventh = await t
      .http()
      .post('/api/v1/api-keys')
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Key 11' })
      .expect(409);
    expect(eleventh.body.error.code).toBe('API_KEY_LIMIT');

    // Manager with settings:update -> 403 OWNER_ONLY on every /api-keys route
    const mgrRoleId = await roleId(t, owner, 'MANAGER');
    await t.prisma.role.update({
      where: { id: mgrRoleId },
      data: { permissions: { push: 'settings:update' } },
    });
    const manager = await addMember(t, owner, {
      email: 'manager@kilimani.test',
      phone: '+254710000002',
      role: 'MANAGER',
    });
    expect(manager.body.permissions).toContain('settings:update');

    for (const call of [
      () => t.http().get('/api/v1/api-keys').set(auth(manager)),
      () => t.http().get('/api/v1/api-keys/scopes').set(auth(manager)),
      () => t.http().post('/api/v1/api-keys').set(auth(manager)).send({ name: 'Mgr key' }),
      () =>
        t.http().patch(`/api/v1/api-keys/${firstKey.id}`).set(auth(manager)).send({ name: 'X' }),
      () => t.http().post(`/api/v1/api-keys/${firstKey.id}/rotate`).set(auth(manager)),
      () => t.http().delete(`/api/v1/api-keys/${firstKey.id}`).set(auth(manager)),
    ]) {
      const denied = await call().expect(403);
      expect(denied.body.error.code).toBe('OWNER_ONLY');
    }

    // Revoke key (twice -> 204 both times); editing/rotating a revoked key -> 409 API_KEY_REVOKED
    await t
      .http()
      .delete(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(204);
    await t
      .http()
      .delete(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(204);

    const editRevoked = await t
      .http()
      .patch(`/api/v1/api-keys/${firstKey.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ name: 'Still revoked' })
      .expect(409);
    expect(editRevoked.body.error.code).toBe('API_KEY_REVOKED');

    const rotateRevoked = await t
      .http()
      .post(`/api/v1/api-keys/${firstKey.id}/rotate`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(409);
    expect(rotateRevoked.body.error.code).toBe('API_KEY_REVOKED');

    // Audit log has all four actions and never contains any secret or secretHash
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: 'api_key' },
      orderBy: { createdAt: 'asc' },
    });
    const actions = new Set(audits.map((a) => a.action));
    expect(actions).toEqual(
      new Set(['api_key.create', 'api_key.update', 'api_key.rotate', 'api_key.revoke']),
    );
    const serializedAudits = JSON.stringify(audits);
    expect(serializedAudits).not.toContain(firstKey.secret);
    expect(serializedAudits).not.toContain(sha256(firstKey.secret));
    expect(serializedAudits).not.toContain(rotatedSecret);
    expect(serializedAudits).not.toContain(sha256(rotatedSecret));
  });

  // ── 2. Signing in ──

  it('2. authenticates API keys on /api/public/v1, rejects session tokens there, and rejects API keys on /api/v1', async () => {
    const ownerPhone = '+254710000010';
    const { owner } = await onboardOrg(t, admin, {
      name: 'Sign-In Org',
      ownerEmail: 'owner@signin.test',
      ownerPhone,
    });

    const key = await createOwnerKey(owner, ownerPhone);

    // Valid key -> 200, and no CORS headers even with Origin
    const okRes = await t
      .http()
      .get('/api/public/v1/properties')
      .set('Origin', 'https://example.com')
      .set(auth(key.secret))
      .expect(200);
    expect(okRes.body).toEqual({ data: [], nextCursor: null });
    expect(okRes.headers['access-control-allow-origin']).toBeUndefined();

    // Missing header -> 401 API_KEY_REQUIRED
    const missing = await t.http().get('/api/public/v1/properties').expect(401);
    expect(missing.body.error.code).toBe('API_KEY_REQUIRED');

    // Session token on a public route -> 401 API_KEY_REQUIRED
    const sessionOnPublic = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(owner))
      .expect(401);
    expect(sessionOnPublic.body.error.code).toBe('API_KEY_REQUIRED');

    // Wrong khq_ key -> 401 API_KEY_INVALID
    const wrongKey = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth('khq_0000000000000000000000000000000000000000000'))
      .expect(401);
    expect(wrongKey.body.error.code).toBe('API_KEY_INVALID');

    // API key on /api/v1/properties -> 401 API_KEY_NOT_ALLOWED
    const onInternal = await t.http().get('/api/v1/properties').set(auth(key.secret)).expect(401);
    expect(onInternal.body.error.code).toBe('API_KEY_NOT_ALLOWED');

    // Rotate: old secret -> 401, new secret -> 200
    const su = await stepUp(t, owner, ownerPhone);
    const rotated = await t
      .http()
      .post(`/api/v1/api-keys/${key.id}/rotate`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(200);
    const newSecret: string = rotated.body.data.secret;

    const oldAfterRotate = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(key.secret))
      .expect(401);
    expect(oldAfterRotate.body.error.code).toBe('API_KEY_INVALID');

    await t.http().get('/api/public/v1/properties').set(auth(newSecret)).expect(200);

    // Revoked key -> 401 API_KEY_INVALID with identical message to wrong key
    await t
      .http()
      .delete(`/api/v1/api-keys/${key.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .expect(204);

    const revokedRes = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(newSecret))
      .expect(401);
    expect(revokedRes.body.error.code).toBe('API_KEY_INVALID');
    expect(revokedRes.body.error.message).toBe(wrongKey.body.error.message);
  });

  // ── 3. The key's owner leaves ──

  it('3. returns 401 API_KEY_INACTIVE when the creator is demoted from owner, removed, or the organisation is closed', async () => {
    const ownerPhone = '+254710000020';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Lifecycle Org',
      ownerEmail: 'owner@lifecycle.test',
      ownerPhone,
    });
    const key = await createOwnerKey(owner, ownerPhone);
    const ownerRole = await roleId(t, owner, 'OWNER');
    const managerRole = await roleId(t, owner, 'MANAGER');

    // Demote creator from OWNER to MANAGER
    await t.prisma.membership.update({
      where: { orgId_userId: { orgId, userId: owner.body.user.id } },
      data: { roleId: managerRole },
    });
    const demoted = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(key.secret))
      .expect(401);
    expect(demoted.body.error.code).toBe('API_KEY_INACTIVE');

    // Restore OWNER role, then remove creator's membership
    await t.prisma.membership.update({
      where: { orgId_userId: { orgId, userId: owner.body.user.id } },
      data: { roleId: ownerRole },
    });
    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);

    await t.prisma.membership.delete({
      where: { orgId_userId: { orgId, userId: owner.body.user.id } },
    });
    const removed = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(key.secret))
      .expect(401);
    expect(removed.body.error.code).toBe('API_KEY_INACTIVE');

    // Re-create active OWNER membership, then close the organisation
    await t.prisma.membership.create({
      data: {
        orgId,
        userId: owner.body.user.id,
        roleId: ownerRole,
        status: 'ACTIVE',
        joinedAt: new Date(),
      },
    });
    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);

    await t.prisma.organization.update({
      where: { id: orgId },
      data: { status: 'CLOSED' },
    });
    const closed = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(key.secret))
      .expect(401);
    expect(closed.body.error.code).toBe('API_KEY_INACTIVE');
  });

  // ── 4. Scopes ──

  it('4. enforces per-route scopes and applies PATCH scope additions immediately', async () => {
    const ownerPhone = '+254710000030';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Scopes Org',
      ownerEmail: 'owner@scopes.test',
      ownerPhone,
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00001',
        firstName: 'Amina',
        lastName: 'Otieno',
        phone: '+254722111222',
      },
    });

    const key = await createOwnerKey(owner, ownerPhone, {
      name: 'Properties only',
      scopes: ['properties:view'],
    });

    await t.http().get('/api/public/v1/tenants').set(auth(key.secret)).expect(403);
    await t.http().get(`/api/public/v1/tenants/${tenant.id}`).set(auth(key.secret)).expect(403);

    const su = await stepUp(t, owner, ownerPhone);
    await t
      .http()
      .patch(`/api/v1/api-keys/${key.id}`)
      .set(auth(owner))
      .set('x-step-up', su)
      .send({ scopes: ['properties:view', 'tenants:view'] })
      .expect(200);

    const listAfter = await t
      .http()
      .get('/api/public/v1/tenants')
      .set(auth(key.secret))
      .expect(200);
    expect(listAfter.body.data.map((r: { id: string }) => r.id)).toEqual([tenant.id]);

    await t.http().get(`/api/public/v1/tenants/${tenant.id}`).set(auth(key.secret)).expect(200);
  });

  // ── 5. Organisation isolation ──

  it('5. isolates organisations: Org A gets 404 on Org B ids and sees only Org A rows in lists', async () => {
    const { orgId: orgAId, owner: ownerA } = await onboardOrg(t, admin, {
      name: 'Org A',
      ownerEmail: 'owner@orga.test',
      ownerPhone: '+254710000041',
    });
    const { orgId: orgBId } = await onboardOrg(t, admin, {
      name: 'Org B',
      ownerEmail: 'owner@orgb.test',
      ownerPhone: '+254710000042',
    });

    const keyA = await createOwnerKey(ownerA, '+254710000041');

    const propA = await t.prisma.property.create({
      data: { orgId: orgAId, name: 'Prop A', code: 'PROPA' },
    });
    const propB = await t.prisma.property.create({
      data: { orgId: orgBId, name: 'Prop B', code: 'PROPB' },
    });
    const unitB = await t.prisma.unit.create({
      data: { orgId: orgBId, propertyId: propB.id, number: 'B1', rentAmount: 2_000_000n },
    });
    const tenantB = await t.prisma.tenant.create({
      data: {
        orgId: orgBId,
        code: 'T00001',
        firstName: 'Bob',
        lastName: 'Kamau',
        phone: '+254733000111',
      },
    });
    const tenancyB = await t.prisma.tenancy.create({
      data: {
        orgId: orgBId,
        tenantId: tenantB.id,
        unitId: unitB.id,
        rentAmount: 2_000_000n,
        billingDay: 1,
        startDate: new Date('2026-01-01'),
      },
    });
    const invoiceB = await t.prisma.invoice.create({
      data: {
        orgId: orgBId,
        number: 'INV-2026-000001',
        tenancyId: tenancyB.id,
        tenantId: tenantB.id,
        unitId: unitB.id,
        propertyId: propB.id,
        period: '2026-01',
        kind: 'MONTHLY',
        issueDate: new Date('2026-01-01'),
        dueDate: new Date('2026-01-08'),
        total: 2_000_000n,
      },
    });

    await t.http().get(`/api/public/v1/properties/${propB.id}`).set(auth(keyA.secret)).expect(404);
    await t.http().get(`/api/public/v1/units/${unitB.id}`).set(auth(keyA.secret)).expect(404);
    await t.http().get(`/api/public/v1/tenants/${tenantB.id}`).set(auth(keyA.secret)).expect(404);
    await t.http().get(`/api/public/v1/invoices/${invoiceB.id}`).set(auth(keyA.secret)).expect(404);

    const listProps = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(keyA.secret))
      .expect(200);
    expect(listProps.body.data.map((p: { id: string }) => p.id)).toEqual([propA.id]);
  });

  // ── 6. Cursor pagination ──

  it('6. paginates 5 units with limit=2 across three pages in id order, and rejects invalid cursor/limit with 422', async () => {
    const ownerPhone = '+254710000050';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Paging Org',
      ownerEmail: 'owner@paging.test',
      ownerPhone,
    });
    const key = await createOwnerKey(owner, ownerPhone);

    const prop = await t.prisma.property.create({
      data: { orgId, name: 'Tower', code: 'TWR' },
    });
    const createdUnits = [];
    for (let i = 1; i <= 5; i++) {
      createdUnits.push(
        await t.prisma.unit.create({
          data: { orgId, propertyId: prop.id, number: `U${i}`, rentAmount: 1_500_000n },
        }),
      );
    }
    const expectedIds = createdUnits.map((u) => u.id).sort();

    const p1 = await t.http().get('/api/public/v1/units?limit=2').set(auth(key.secret)).expect(200);
    expect(p1.body.data).toHaveLength(2);
    expect(typeof p1.body.nextCursor).toBe('string');

    const p2 = await t
      .http()
      .get(`/api/public/v1/units?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`)
      .set(auth(key.secret))
      .expect(200);
    expect(p2.body.data).toHaveLength(2);
    expect(typeof p2.body.nextCursor).toBe('string');

    const p3 = await t
      .http()
      .get(`/api/public/v1/units?limit=2&cursor=${encodeURIComponent(p2.body.nextCursor)}`)
      .set(auth(key.secret))
      .expect(200);
    expect(p3.body.data).toHaveLength(1);
    expect(p3.body.nextCursor).toBeNull();

    const seenIds = [...p1.body.data, ...p2.body.data, ...p3.body.data].map(
      (u: { id: string }) => u.id,
    );
    expect(seenIds).toEqual(expectedIds);

    await t
      .http()
      .get('/api/public/v1/units?cursor=not-a-valid-cursor')
      .set(auth(key.secret))
      .expect(422);
    await t.http().get('/api/public/v1/units?limit=0').set(auth(key.secret)).expect(422);
    await t.http().get('/api/public/v1/units?limit=101').set(auth(key.secret)).expect(422);
  });

  // ── 7 & 11. Filters + Organisation kind + Default row rules ──

  it('7 & 11. supports propertyId, updatedSince, createdSince, HOST bookings, and leaves out calendar BLOCK rows', async () => {
    const landlordPhone = '+254710000060';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Filter Org',
      ownerEmail: 'owner@filter.test',
      ownerPhone: landlordPhone,
      kind: 'LANDLORD',
    });
    const key = await createOwnerKey(owner, landlordPhone);

    const oldTime = new Date('2026-06-01T00:00:00.000Z');
    const cutoff = new Date('2026-09-01T00:00:00.000Z');
    const newTime = new Date('2026-11-01T00:00:00.000Z');

    const prop1 = await t.prisma.property.create({
      data: { orgId, name: 'Prop 1', code: 'P1' },
    });
    const prop2 = await t.prisma.property.create({
      data: { orgId, name: 'Prop 2', code: 'P2', status: 'INACTIVE' },
    });

    const unitOld = await t.prisma.unit.create({
      data: { orgId, propertyId: prop1.id, number: '1A', rentAmount: 1_000_000n },
    });
    const unitNew = await t.prisma.unit.create({
      data: { orgId, propertyId: prop2.id, number: '2A', rentAmount: 1_200_000n },
    });
    await t.prisma
      .$executeRaw`UPDATE "units" SET "updatedAt" = ${oldTime} WHERE "id" = ${unitOld.id}::uuid`;
    await t.prisma
      .$executeRaw`UPDATE "units" SET "updatedAt" = ${newTime} WHERE "id" = ${unitNew.id}::uuid`;

    // units?propertyId=
    const byProp = await t
      .http()
      .get(`/api/public/v1/units?propertyId=${prop1.id}`)
      .set(auth(key.secret))
      .expect(200);
    expect(byProp.body.data.map((u: { id: string }) => u.id)).toEqual([unitOld.id]);

    // updatedSince leaves out rows updated earlier
    const sinceUnits = await t
      .http()
      .get(`/api/public/v1/units?updatedSince=${encodeURIComponent(cutoff.toISOString())}`)
      .set(auth(key.secret))
      .expect(200);
    expect(sinceUnits.body.data.map((u: { id: string }) => u.id)).toEqual([unitNew.id]);

    // payments?createdSince=
    const tenant = await t.prisma.tenant.create({
      data: { orgId, code: 'T00009', firstName: 'Jane', lastName: 'Njeri', phone: '+254744000111' },
    });
    const cashChannel = await t.prisma.paymentChannel.create({
      data: { orgId, kind: 'CASH', name: 'Office cash' },
    });
    const payOld = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000001',
        tenantId: tenant.id,
        channelId: cashChannel.id,
        method: 'CASH',
        amount: 500_000n,
        receivedAt: new Date('2026-05-15'),
        createdAt: oldTime,
      },
    });
    const payNew = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000002',
        tenantId: tenant.id,
        channelId: cashChannel.id,
        method: 'CASH',
        amount: 600_000n,
        receivedAt: new Date('2026-10-15'),
        createdAt: newTime,
      },
    });
    expect(payOld.id).not.toBe(payNew.id);

    const sincePayments = await t
      .http()
      .get(`/api/public/v1/payments?createdSince=${encodeURIComponent(cutoff.toISOString())}`)
      .set(auth(key.secret))
      .expect(200);
    expect(sincePayments.body.data.map((p: { id: string }) => p.id)).toEqual([payNew.id]);

    // HOST organisation: vacancies:view not offered; key reads /bookings; BLOCK rows are excluded
    const hostPhone = '+254710000061';
    const { orgId: hostOrgId, owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Makini Stays',
      ownerEmail: 'owner@makinistays.test',
      ownerPhone: hostPhone,
      kind: 'HOST',
    });

    const hostScopesRes = await t
      .http()
      .get('/api/v1/api-keys/scopes')
      .set(auth(hostOwner))
      .expect(200);
    const offeredKeys = hostScopesRes.body.data.flatMap((g: { permissions: { key: string }[] }) =>
      g.permissions.map((p) => p.key),
    );
    expect(offeredKeys).toContain('bookings:view');
    expect(offeredKeys).not.toContain('vacancies:view');

    const hostKey = await createOwnerKey(hostOwner, hostPhone);
    const hostProp = await t.prisma.property.create({
      data: { orgId: hostOrgId, name: 'Diani Villa', code: 'DIA' },
    });
    const hostUnit = await t.prisma.unit.create({
      data: { orgId: hostOrgId, propertyId: hostProp.id, number: 'V1', rentAmount: 0n },
    });
    const listing = await t.prisma.listing.create({
      data: {
        orgId: hostOrgId,
        propertyId: hostProp.id,
        unitId: hostUnit.id,
        title: 'Oceanfront Villa',
        maxGuests: 4,
        nightlyPrice: 1_200_000n,
        published: true,
      },
    });
    const guest = await t.prisma.guest.create({
      data: { orgId: hostOrgId, name: 'David Mwangi', phone: '+254755123456' },
    });
    const stayBooking = await t.prisma.booking.create({
      data: {
        orgId: hostOrgId,
        code: 'B00001',
        kind: 'STAY',
        unitId: hostUnit.id,
        propertyId: hostProp.id,
        listingId: listing.id,
        guestId: guest.id,
        checkIn: new Date('2026-12-10'),
        checkOut: new Date('2026-12-13'),
        guests: 2,
        status: 'CONFIRMED',
        source: 'SITE',
        total: 3_600_000n,
        dueNow: 1_800_000n,
        amountPaid: 1_800_000n,
        lines: [],
        rules: {},
      },
    });
    const calendarBlock = await t.prisma.booking.create({
      data: {
        orgId: hostOrgId,
        code: 'BLK001',
        kind: 'BLOCK',
        unitId: hostUnit.id,
        propertyId: hostProp.id,
        listingId: listing.id,
        checkIn: new Date('2026-12-20'),
        checkOut: new Date('2026-12-24'),
        guests: 1,
        status: 'CONFIRMED',
        source: 'HOST',
        lines: [],
        rules: {},
      },
    });

    const bookingsList = await t
      .http()
      .get('/api/public/v1/bookings')
      .set(auth(hostKey.secret))
      .expect(200);
    expect(bookingsList.body.data.map((b: { id: string }) => b.id)).toEqual([stayBooking.id]);

    await t
      .http()
      .get(`/api/public/v1/bookings/${calendarBlock.id}`)
      .set(auth(hostKey.secret))
      .expect(404);
  });

  // ── 8. Field safety ──

  it('8. returns the exact expected key set for all nine resources, with no idNumber, *Enc, or storage/upload keys', async () => {
    const landlordPhone = '+254710000070';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Safety Landlord',
      ownerEmail: 'owner@safety.test',
      ownerPhone: landlordPhone,
      kind: 'LANDLORD',
    });
    const key = await createOwnerKey(owner, landlordPhone);

    const upload = await t.prisma.upload.create({
      data: {
        orgId,
        purpose: 'LEASE_DOCUMENT',
        key: 'private/secret-storage-key.pdf',
        contentType: 'application/pdf',
        size: 1024,
        sha256: '0'.repeat(64),
        uploadedById: owner.body.user.id,
      },
    });

    const prop = await t.prisma.property.create({
      data: { orgId, name: 'Safe Heights', code: 'SAFE', location: 'Westlands', county: 'Nairobi' },
    });
    const unit = await t.prisma.unit.create({
      data: {
        orgId,
        propertyId: prop.id,
        number: 'S1',
        rentAmount: 3_000_000n,
        description: 'Corner unit',
      },
    });
    const tenant = await t.prisma.tenant.create({
      data: {
        orgId,
        code: 'T00077',
        firstName: 'Peter',
        lastName: 'Njoroge',
        phone: '+254766000111',
        email: 'peter@example.com',
        kraPin: 'A001234567Z',
        idNumberEnc: Buffer.from('encrypted-id-number'),
        idNumberIndex: 'idx-secret',
        idNumberHint: '••89',
        emergencyContactName: 'Mary',
        emergencyContactPhone: '+254766000222',
        notes: 'Internal staff note',
      },
    });
    const tenancy = await t.prisma.tenancy.create({
      data: {
        orgId,
        tenantId: tenant.id,
        unitId: unit.id,
        rentAmount: 3_000_000n,
        depositHeld: 3_000_000n,
        billingDay: 5,
        startDate: new Date('2026-02-01'),
        forwardingPhone: '+254766999999',
        leaseUploadId: upload.id,
      },
    });
    const invoice = await t.prisma.invoice.create({
      data: {
        orgId,
        number: 'INV-2026-000077',
        tenancyId: tenancy.id,
        tenantId: tenant.id,
        unitId: unit.id,
        propertyId: prop.id,
        period: '2026-02',
        kind: 'MONTHLY',
        issueDate: new Date('2026-02-01'),
        dueDate: new Date('2026-02-08'),
        total: 3_000_000n,
      },
    });
    const mpesaChannel = await t.prisma.paymentChannel.create({
      data: { orgId, kind: 'MPESA_PAYBILL', name: 'Paybill 522522', shortcode: '522522' },
    });
    const payment = await t.prisma.payment.create({
      data: {
        orgId,
        number: 'RCT-2026-000077',
        tenantId: tenant.id,
        tenancyId: tenancy.id,
        channelId: mpesaChannel.id,
        method: 'MPESA_PAYBILL',
        amount: 3_000_000n,
        reference: 'QWE123RTY',
        note: 'Internal payment note',
        receivedAt: new Date('2026-02-03'),
        idempotencyKey: 'idem-secret-123',
      },
    });
    const vacancy = await t.prisma.vacancy.create({
      data: {
        orgId,
        propertyId: prop.id,
        unitId: unit.id,
        status: 'PUBLISHED',
        title: 'Bright 1BR in Westlands',
        rentAmount: 3_000_000n,
        availableFrom: new Date('2026-03-01'),
        publishedAt: new Date('2026-02-15T09:00:00.000Z'),
      },
    });
    const maintenance = await t.prisma.maintenanceRequest.create({
      data: {
        orgId,
        propertyId: prop.id,
        unitId: unit.id,
        tenancyId: tenancy.id,
        tenantId: tenant.id,
        number: 'MNT-2026-000077',
        category: 'PLUMBING',
        priority: 'HIGH',
        status: 'OPEN',
        title: 'Leaking tap',
        description: 'Kitchen sink tap drips',
        photoUploadIds: [upload.id],
        vendorPhotoUploadIds: [upload.id],
        vendorTokenHash: 'vendor-hash-secret',
        vendorTokenEnc: Buffer.from('vendor-token-enc'),
      },
    });

    // Host org for bookings detail shape
    const hostPhone = '+254710000071';
    const { orgId: hostOrgId, owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Safety Host',
      ownerEmail: 'owner@safetyhost.test',
      ownerPhone: hostPhone,
      kind: 'HOST',
    });
    const hostKey = await createOwnerKey(hostOwner, hostPhone);
    const hProp = await t.prisma.property.create({
      data: { orgId: hostOrgId, name: 'Host Prop', code: 'HPR' },
    });
    const hUnit = await t.prisma.unit.create({
      data: { orgId: hostOrgId, propertyId: hProp.id, number: 'H1', rentAmount: 0n },
    });
    const hListing = await t.prisma.listing.create({
      data: {
        orgId: hostOrgId,
        propertyId: hProp.id,
        unitId: hUnit.id,
        title: 'Studio',
        maxGuests: 2,
        nightlyPrice: 500_000n,
      },
    });
    const hGuest = await t.prisma.guest.create({
      data: {
        orgId: hostOrgId,
        name: 'Guest One',
        phone: '+254777111222',
        idNumberEnc: Buffer.from('guest-id-enc'),
        idNumberHint: '••12',
      },
    });
    const booking = await t.prisma.booking.create({
      data: {
        orgId: hostOrgId,
        code: 'B00077',
        kind: 'STAY',
        unitId: hUnit.id,
        propertyId: hProp.id,
        listingId: hListing.id,
        guestId: hGuest.id,
        checkIn: new Date('2026-12-05'),
        checkOut: new Date('2026-12-07'),
        guests: 2,
        status: 'CONFIRMED',
        source: 'SITE',
        total: 1_000_000n,
        dueNow: 1_000_000n,
        amountPaid: 1_000_000n,
        guestNote: 'Private guest note',
        hostNote: 'Private host note',
        accessTokenHash: 'booking-token-hash-secret',
        lines: [],
        rules: {},
      },
    });

    const checks: Array<{
      name: keyof typeof EXPECTED_RESOURCE_KEYS;
      url: string;
      secret: string;
    }> = [
      { name: 'properties', url: `/api/public/v1/properties/${prop.id}`, secret: key.secret },
      { name: 'units', url: `/api/public/v1/units/${unit.id}`, secret: key.secret },
      { name: 'tenants', url: `/api/public/v1/tenants/${tenant.id}`, secret: key.secret },
      { name: 'tenancies', url: `/api/public/v1/tenancies/${tenancy.id}`, secret: key.secret },
      { name: 'invoices', url: `/api/public/v1/invoices/${invoice.id}`, secret: key.secret },
      { name: 'payments', url: `/api/public/v1/payments/${payment.id}`, secret: key.secret },
      { name: 'vacancies', url: `/api/public/v1/vacancies/${vacancy.id}`, secret: key.secret },
      { name: 'bookings', url: `/api/public/v1/bookings/${booking.id}`, secret: hostKey.secret },
      {
        name: 'maintenanceRequests',
        url: `/api/public/v1/maintenance-requests/${maintenance.id}`,
        secret: key.secret,
      },
    ];

    for (const check of checks) {
      const res = await t.http().get(check.url).set(auth(check.secret)).expect(200);
      const data = res.body.data as Record<string, unknown>;
      const actualKeys = Object.keys(data).sort();
      expect(actualKeys).toEqual(EXPECTED_RESOURCE_KEYS[check.name]);

      for (const k of actualKeys) {
        expect(k).not.toBe('idNumber');
        expect(k.endsWith('Enc')).toBe(false);
        expect(k.toLowerCase()).not.toContain('upload');
        expect(k.toLowerCase()).not.toContain('storage');
      }
      const rawJson = JSON.stringify(data);
      expect(rawJson).not.toContain('private/secret-storage-key.pdf');
      expect(rawJson).not.toContain('encrypted-id-number');
      expect(rawJson).not.toContain('vendor-token-enc');
      expect(rawJson).not.toContain('booking-token-hash-secret');
    }
  });

  // ── 9. Rate limits ──

  it('9. enforces 120/min per-key and 30/min failed-IP rate limits with 429 RATE_LIMITED and Retry-After', async () => {
    const ownerPhone = '+254710000080';
    const { owner } = await onboardOrg(t, admin, {
      name: 'Rate Limit Org',
      ownerEmail: 'owner@ratelimit.test',
      ownerPhone,
    });
    const key = await createOwnerKey(owner, ownerPhone);

    const now = new Date();
    const windowStart = windowStartFor(now, 60);
    const expiresAt = new Date(windowStart.getTime() + 60_000);

    await t.prisma.rateLimitBucket.upsert({
      where: { key_windowStart: { key: `apikey:${key.id}`, windowStart } },
      create: { key: `apikey:${key.id}`, windowStart, count: 120, expiresAt },
      update: { count: 120, expiresAt },
    });

    const keyLimited = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth(key.secret))
      .expect(429);
    expect(keyLimited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(keyLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Trigger one wrong-key attempt to record the exact IP bucket key, set count to 30, then verify 429
    await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth('khq_wrong_secret_for_ip_bucket_probe_00000000000'))
      .expect(401);

    const ipBucket = await t.prisma.rateLimitBucket.findFirstOrThrow({
      where: { key: { startsWith: 'apikey-fail:ip:' } },
    });
    await t.prisma.rateLimitBucket.update({
      where: { key_windowStart: { key: ipBucket.key, windowStart: ipBucket.windowStart } },
      data: { count: 30 },
    });

    const ipLimited = await t
      .http()
      .get('/api/public/v1/properties')
      .set(auth('khq_wrong_secret_for_ip_bucket_probe_00000000000'))
      .expect(429);
    expect(ipLimited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(ipLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  // ── 10. Last used ──

  it('10. sets lastUsedAt on first request and does not rewrite it within 60 seconds', async () => {
    const ownerPhone = '+254710000090';
    const { owner } = await onboardOrg(t, admin, {
      name: 'Last Used Org',
      ownerEmail: 'owner@lastused.test',
      ownerPhone,
    });
    const key = await createOwnerKey(owner, ownerPhone);

    const beforeUse = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(beforeUse.lastUsedAt).toBeNull();

    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);
    const afterFirst = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(afterFirst.lastUsedAt).not.toBeNull();

    await new Promise((r) => setTimeout(r, 25));
    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);
    const afterSecond = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(afterSecond.lastUsedAt?.toISOString()).toBe(afterFirst.lastUsedAt?.toISOString());

    // Once older than 60s, the next request updates lastUsedAt
    const twoMinutesAgo = new Date(Date.now() - 120_000);
    await t.prisma.apiKey.update({
      where: { id: key.id },
      data: { lastUsedAt: twoMinutesAgo },
    });
    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);
    const afterStale = await t.prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect((afterStale.lastUsedAt?.getTime() ?? 0) > twoMinutesAgo.getTime()).toBe(true);
  });

  // ── 12. Suspended organisation ──

  it('12. still answers 200 on GET public API routes when the organisation is SUSPENDED', async () => {
    const ownerPhone = '+254710000100';
    const { orgId, owner } = await onboardOrg(t, admin, {
      name: 'Suspended Org',
      ownerEmail: 'owner@suspended.test',
      ownerPhone,
    });
    const key = await createOwnerKey(owner, ownerPhone);

    await t.prisma.organization.update({
      where: { id: orgId },
      data: { status: 'SUSPENDED' },
    });

    await t.http().get('/api/public/v1/properties').set(auth(key.secret)).expect(200);
    await t.http().get('/api/public/v1/invoices').set(auth(key.secret)).expect(200);
  });

  // ── 13. OpenAPI ──

  it('13. serves /api/public/v1/openapi.json without a key with the exact 23 paths, and omits /api/public from internal OpenAPI', async () => {
    const res = await t.http().get('/api/public/v1/openapi.json').expect(200);
    expect(res.body.info.title).toBe('KodiHQ Public API');
    expect(res.body.info.version).toBe('1.0.0');

    const publicPaths = Object.keys(res.body.paths).sort();
    expect(publicPaths).toEqual(EXPECTED_PUBLIC_OPENAPI_PATHS);

    for (const p of publicPaths) {
      const getOp = res.body.paths[p].get;
      expect(getOp).toBeDefined();
      expect(Object.keys(getOp.responses)).toEqual(
        expect.arrayContaining(['200', '401', '403', '404', '422', '429']),
      );
    }

    const docsHtml = await t.http().get('/api/public/v1/docs').expect(200);
    expect(docsHtml.text).toContain('KodiHQ Public API');

    const internalDoc = buildOpenApiDocument(t.app);
    const internalPaths = Object.keys(internalDoc.paths);
    expect(internalPaths.some((p) => p.startsWith('/api/public'))).toBe(false);
  });
});

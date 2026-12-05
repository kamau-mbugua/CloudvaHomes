import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { PayoutsService } from '../src/modules/agency/payouts.service.js';
import { TaskPushesService } from '../src/modules/maintenance/task-pushes.service.js';
import {
  DarajaClient,
  type B2cAccepted,
  type B2cRequest,
  type StkQueryResult,
} from '../src/modules/mpesa/daraja.client.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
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

const KES = (major: number) => major * 100;

class FakeDaraja extends DarajaClient {
  b2cCalls: B2cRequest[] = [];
  stkPush() {
    return Promise.resolve({ merchantRequestId: 'M', checkoutRequestId: 'C' });
  }
  stkQuery(): Promise<StkQueryResult> {
    return Promise.resolve({ resultCode: null, resultDesc: '' });
  }
  registerC2b() {
    return Promise.resolve();
  }
  override b2c(_t: unknown, r: B2cRequest): Promise<B2cAccepted> {
    this.b2cCalls.push(r);
    const n = this.b2cCalls.length;
    return Promise.resolve({ conversationId: `AG_${n}`, originatorConversationId: `OC_${n}` });
  }
}

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Response targets, tenant view & ratings, vendor ratings/area, payout fix (phase 18, slice 5, e2e)', () => {
  let t: TestApp;
  let fake: FakeDaraja;
  let admin: Session;
  let owner: Session;
  let ownerUp: string;
  let orgId: string;
  let seq = 0;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().post(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const put = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().put(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const patch = async (
    path: string,
    body: object = {},
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().patch(`/api/v1${path}`).set(auth(s)).set(headers).send(body), status);
  const del = async (
    path: string,
    status = 200,
    s: Session = owner,
    headers: Record<string, string> = {},
  ) => check(await t.http().delete(`/api/v1${path}`).set(auth(s)).set(headers), status);

  const pubGet = (token: string) =>
    t.http().get(`/api/v1/public/work-orders/${encodeURIComponent(token)}`);
  const pubPost = (token: string, sub: string, body: object = {}) =>
    t
      .http()
      .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}${sub}`)
      .send(body);

  beforeAll(async () => {
    fake = new FakeDaraja();
    t = await createTestApp([], (b) => b.overrideProvider(DarajaClient).useValue(fake));
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    fake.b2cCalls = [];
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const created = await onboardOrg(t, admin, {
      name: 'Slice5 Landlord Org',
      kind: 'LANDLORD',
      ownerEmail: 's5-owner@example.invalid',
      ownerPhone: '+254700000121',
    });
    owner = created.owner;
    orgId = created.orgId;
    ownerUp = await stepUp(t, owner, '+254700000121');
  });

  async function seedPropertyAndUnit(s: Session = owner, code?: string) {
    seq += 1;
    const c = code ?? `S5P${seq}`;
    const prop = (await post('/properties', { name: `Prop ${c}`, code: c }, 201, s)).data;
    const unit = (
      await post(
        '/units',
        { propertyId: prop.id, number: `U${seq}`, rentAmount: KES(25000) },
        201,
        s,
      )
    ).data;
    return { prop, unit };
  }

  async function seedTenantSession(s: Session, unitId: string, phone: string, firstName = 'Amina') {
    const e164 = `+254${phone.replace(/^0/, '')}`;
    const ty = (
      await post(
        '/tenancies',
        {
          unitId,
          tenant: { firstName, lastName: 'Tenant', phone },
          startDate: '2026-01-01',
          issueMoveInInvoice: false,
        },
        201,
        s,
      )
    ).data;
    await post(`/tenants/${ty.tenant.id}/portal-access`, {}, 200, s);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const otp = await t
      .http()
      .post('/api/v1/auth/otp/verify')
      .send({ phone, code: lastCode(e164) })
      .expect(200);
    const session: Session = {
      token: otp.body.data.accessToken,
      refreshCookie: null,
      body: otp.body.data,
    };
    return { ty, tenantId: ty.tenant.id as string, session };
  }

  async function seedVendor(
    s: Session = owner,
    opts: { name?: string; phone?: string; trades?: string[]; propertyIds?: string[] } = {},
  ) {
    seq += 1;
    return (
      await post(
        '/vendors',
        {
          name: opts.name ?? `Vendor ${seq}`,
          phone: opts.phone ?? `072290${String(seq).padStart(4, '0')}`,
          trades: opts.trades ?? ['PLUMBING'],
          ...(opts.propertyIds !== undefined ? { propertyIds: opts.propertyIds } : {}),
        },
        201,
        s,
      )
    ).data as { id: string; name: string; phone: string; propertyIds: string[] };
  }

  async function setUpB2c(s: Session = owner, step = ownerUp) {
    return (
      await put(
        '/payout-accounts/b2c',
        {
          name: 'Slice5 B2C',
          shortcode: '600955',
          environment: 'SANDBOX',
          initiatorName: 'apiop',
          consumerKey: 'b2c-consumer-key',
          consumerSecret: 'b2c-consumer-secret',
          securityCredential: 'c2VjdXJpdHktY3JlZGVudGlhbC1zYW1wbGU=',
        },
        200,
        s,
        { 'X-Step-Up': step },
      )
    ).data;
  }

  async function createVerifiedBill(unitId: string, vendorId: string, amount = KES(1000)) {
    const job = (
      await post(
        '/maintenance-requests',
        {
          unitId,
          title: 'Burst pipe',
          description: 'Replace valve',
          category: 'PLUMBING',
          priority: 'HIGH',
        },
        201,
      )
    ).data;
    const wo = (
      await post(
        `/maintenance-requests/${job.id}/work-orders`,
        {
          vendorId,
          quoteRequired: false,
          agreedAmount: amount,
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    const url: string = (await get(`/work-orders/${wo.id}/link`)).data.url;
    check(await pubPost(url.split('/w/')[1]!, '/done', { note: 'Fixed' }), 200);
    const verified = (
      await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER', billAmount: amount }, 200)
    ).data;
    return { job, wo: verified, bill: verified.bill };
  }

  it('6. targets: validation & audit, late list/filter/dashboard, and per-org daily late-job push', async () => {
    // Bounds and decreasing order -> 422
    await patch(
      '/organization',
      {
        responseTargets: {
          hours: { URGENT: 0, HIGH: 72, MEDIUM: 168, LOW: 336 },
          showToTenants: false,
        },
      },
      422,
    );
    await patch(
      '/organization',
      {
        responseTargets: {
          hours: { URGENT: 24, HIGH: 72, MEDIUM: 168, LOW: 2161 },
          showToTenants: false,
        },
      },
      422,
    );
    const badOrder = await patch(
      '/organization',
      {
        responseTargets: {
          hours: { URGENT: 48, HIGH: 24, MEDIUM: 168, LOW: 336 },
          showToTenants: false,
        },
      },
      422,
    );
    expect(badOrder.error.details?.[0]?.field).toBe('responseTargets.hours.HIGH');

    // Valid save without step-up works and is audited
    const saved = (
      await patch(
        '/organization',
        {
          responseTargets: {
            hours: { URGENT: 2, HIGH: 24, MEDIUM: 72, LOW: 168 },
            showToTenants: false,
          },
        },
        200,
      )
    ).data;
    expect(saved.responseTargets).toEqual({
      hours: { URGENT: 2, HIGH: 24, MEDIUM: 72, LOW: 168 },
      showToTenants: false,
    });
    expect(
      await t.prisma.auditLog.count({ where: { orgId, action: 'organization.update' } }),
    ).toBeGreaterThanOrEqual(1);

    // Org B with default targets (24/72/168/336)
    const orgB = await onboardOrg(t, admin, {
      name: 'Default Target Org',
      kind: 'LANDLORD',
      ownerEmail: 's5-orgb@example.invalid',
      ownerPhone: '+254700000122',
    });

    const aUnit = (await seedPropertyAndUnit(owner, 'ORGA')).unit;
    const bUnit = (await seedPropertyAndUnit(orgB.owner, 'ORGB')).unit;

    const jobA = (
      await post(
        '/maintenance-requests',
        {
          unitId: aUnit.id,
          title: 'Urgent leak A',
          description: 'Water flooding',
          category: 'PLUMBING',
          priority: 'URGENT',
        },
        201,
        owner,
      )
    ).data;
    const jobB = (
      await post(
        '/maintenance-requests',
        {
          unitId: bUnit.id,
          title: 'Urgent leak B',
          description: 'Water flooding',
          category: 'PLUMBING',
          priority: 'URGENT',
        },
        201,
        orgB.owner,
      )
    ).data;

    // Backdate both to 3 hours ago
    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000);
    await t.prisma.maintenanceRequest.updateMany({
      where: { id: { in: [jobA.id, jobB.id] } },
      data: { createdAt: threeHoursAgo },
    });

    // Org A (2h URGENT): late in list, late=true filter, and dashboard
    const listA = (await get('/maintenance-requests', 200, owner)).data;
    expect(listA[0].overdue).toBe(true);
    const lateA = (await get('/maintenance-requests?late=true', 200, owner)).data;
    expect(lateA).toHaveLength(1);
    const dashA = (await get('/reports/dashboard', 200, owner)).data;
    const lateActionA = (dashA.actions as { kind: string; count: number }[]).find(
      (i) => i.kind === 'WORK_ORDERS_OVERDUE',
    );
    expect(lateActionA?.count).toBe(1);
    // Added at review (Claude): the Today page's repair list uses the organisation's hours too.
    const todayA = (await get('/reports/today', 200, owner)).data;
    expect(
      (todayA.openRepairs as { id: string; overdue: boolean }[]).find((r) => r.id === jobA.id)
        ?.overdue,
    ).toBe(true);

    // Org B (24h default): NOT late at 3h
    const listB = (await get('/maintenance-requests', 200, orgB.owner)).data;
    expect(listB[0].overdue).toBe(false);
    expect((await get('/maintenance-requests?late=true', 200, orgB.owner)).data).toHaveLength(0);
    const dashB = (await get('/reports/dashboard', 200, orgB.owner)).data;
    expect(
      (dashB.actions as { kind: string }[]).find((i) => i.kind === 'WORK_ORDERS_OVERDUE'),
    ).toBeUndefined();

    // Daily push: Org A pushes with "2-hour target", Org B does not push for 3h job
    const pushes = t.app.get(TaskPushesService);
    const res1 = await pushes.runMaintenanceLate();
    expect(res1.late).toBe(1);

    const notifsA = (await get('/notifications', 200, owner)).data as { body: string }[];
    expect(notifsA.some((n) => n.body.includes('past its 2-hour target'))).toBe(true);
    const notifsB1 = (await get('/notifications', 200, orgB.owner)).data as { body: string }[];
    expect(notifsB1.some((n) => n.body.includes('target'))).toBe(false);

    // Move Org B's job to 25h ago -> Org B now pushes with "24-hour target"
    await t.prisma.maintenanceRequest.update({
      where: { id: jobB.id },
      data: { createdAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    const res2 = await pushes.runMaintenanceLate();
    expect(res2.late).toBe(1);
    const notifsB2 = (await get('/notifications', 200, orgB.owner)).data as { body: string }[];
    expect(notifsB2.some((n) => n.body.includes('past its 24-hour target'))).toBe(true);
  });

  it('7. tenant view: drops staff-only keys, tracks stage progression, respects showToTenants, isolates other tenants', async () => {
    const { unit: u1 } = await seedPropertyAndUnit(owner, 'TV1');
    const { unit: u2 } = await seedPropertyAndUnit(owner, 'TV2');
    const t1 = await seedTenantSession(owner, u1.id, '0712001001', 'Amina');
    const t2 = await seedTenantSession(owner, u2.id, '0712001002', 'Brian');
    const vendor = await seedVendor(owner, { name: 'Kariuki Plumbers', phone: '0722555111' });

    // Create as tenant 1
    const created = (
      await post(
        `/tenant/accounts/${t1.tenantId}/requests`,
        {
          unitId: u1.id,
          category: 'PLUMBING',
          priority: 'URGENT',
          title: 'Tap broken',
          description: 'Kitchen tap leaks constantly',
        },
        201,
        t1.session,
      )
    ).data;

    // Must not expose staff-only keys
    const forbiddenKeys = [
      'expense',
      'vendor',
      'tenant',
      'amount',
      'canResolve',
      'canCancel',
      'canConvertToExpense',
    ];
    for (const k of forbiddenKeys) {
      expect(created).not.toHaveProperty(k);
    }
    expect(created.stage).toBe('REPORTED');
    expect(created.vendorName).toBeNull();
    expect(created.targetAt).toBeNull();
    expect(created.late).toBeNull();
    expect(created.canRate).toBe(false);

    // List also drops staff-only keys
    const listed = (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session)).data;
    expect(listed).toHaveLength(1);
    for (const k of forbiddenKeys) {
      expect(listed[0]).not.toHaveProperty(k);
    }

    // Staff sends work order -> ARRANGED + vendorName (no phone)
    const wo = (
      await post(
        `/maintenance-requests/${created.id}/work-orders`,
        {
          vendorId: vendor.id,
          quoteRequired: false,
          agreedAmount: KES(1500),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    const afterSend = (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session))
      .data[0];
    expect(afterSend.stage).toBe('ARRANGED');
    expect(afterSend.vendorName).toBe('Kariuki Plumbers');
    expect(JSON.stringify(afterSend)).not.toContain('722555111');

    // Vendor accepts (on a fixed-price work order, accept moves SENT -> IN_PROGRESS)
    const url: string = (await get(`/work-orders/${wo.id}/link`)).data.url;
    const token = url.split('/w/')[1]!;
    check(await pubPost(token, '/accept', {}), 200);
    expect(
      (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session)).data[0].stage,
    ).toBe('IN_PROGRESS');

    // Vendor marks done -> CHECKING
    check(await pubPost(token, '/done', { note: 'Replaced tap' }), 200);
    expect(
      (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session)).data[0].stage,
    ).toBe('CHECKING');

    // Enable showToTenants -> targetAt and late populated
    await patch(
      '/organization',
      {
        responseTargets: {
          hours: { URGENT: 2, HIGH: 24, MEDIUM: 72, LOW: 168 },
          showToTenants: true,
        },
      },
      200,
    );
    const withTarget = (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session))
      .data[0];
    expect(withTarget.targetAt).toBeTruthy();
    expect(withTarget.late).toBe(false);

    // Staff verifies & resolves -> RESOLVED, canRate true
    await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER', billAmount: KES(1500) }, 200);
    await patch(
      `/maintenance-requests/${created.id}`,
      { status: 'RESOLVED', resolutionNote: 'Done' },
      200,
    );
    const resolved = (await get(`/tenant/accounts/${t1.tenantId}/requests`, 200, t1.session))
      .data[0];
    expect(resolved.stage).toBe('RESOLVED');
    expect(resolved.canRate).toBe(true);

    // Another tenant gets 404 trying to rate tenant 1's request
    await post(
      `/tenant/accounts/${t2.tenantId}/requests/${created.id}/rating`,
      { stars: 5 },
      404,
      t2.session,
    );
  });

  it('8. tenant rating: state/window/once checks, audit & staff view, low rating notifies property staff only', async () => {
    const { prop: p1, unit: u1 } = await seedPropertyAndUnit(owner, 'RT1');
    const { prop: p2, unit: u2 } = await seedPropertyAndUnit(owner, 'RT2');
    const t1 = await seedTenantSession(owner, u1.id, '0712002001', 'Caleb');
    const t2 = await seedTenantSession(owner, u2.id, '0712002002', 'Diana');

    // Property-scoped staff on p1 and p2
    const role = (
      await post(
        '/roles',
        { name: 'Maint Staff', permissions: ['maintenance:update', 'maintenance:view'] },
        201,
      )
    ).data;
    await post(
      '/users/invitations',
      {
        email: 'staff-p1@example.invalid',
        firstName: 'S1',
        lastName: 'User',
        roleId: role.id,
        propertyIds: [p1.id],
      },
      201,
    );
    const staffP1 = await acceptInvite(t, 'staff-p1@example.invalid');
    await post(
      '/users/invitations',
      {
        email: 'staff-p2@example.invalid',
        firstName: 'S2',
        lastName: 'User',
        roleId: role.id,
        propertyIds: [p2.id],
      },
      201,
    );
    const staffP2 = await acceptInvite(t, 'staff-p2@example.invalid');

    const r1 = (
      await post(
        `/tenant/accounts/${t1.tenantId}/requests`,
        { unitId: u1.id, title: 'Door hinge', description: 'Loose hinge', category: 'CARPENTRY' },
        201,
        t1.session,
      )
    ).data;

    // Not resolved -> 409 NOT_RESOLVED
    const notRes = await post(
      `/tenant/accounts/${t1.tenantId}/requests/${r1.id}/rating`,
      { stars: 2 },
      409,
      t1.session,
    );
    expect(notRes.error.code).toBe('NOT_RESOLVED');

    // Resolve and backdate resolvedAt 31 days ago -> 409 RATING_CLOSED
    await patch(`/maintenance-requests/${r1.id}`, { status: 'RESOLVED' }, 200);
    await t.prisma.maintenanceRequest.update({
      where: { id: r1.id },
      data: { resolvedAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    const closedErr = await post(
      `/tenant/accounts/${t1.tenantId}/requests/${r1.id}/rating`,
      { stars: 2 },
      409,
      t1.session,
    );
    expect(closedErr.error.code).toBe('RATING_CLOSED');

    // Bring resolvedAt back to today; submit 2-star rating -> stored, audited, staff on p1 notified (not p2)
    await t.prisma.maintenanceRequest.update({
      where: { id: r1.id },
      data: { resolvedAt: new Date() },
    });
    const rated = (
      await post(
        `/tenant/accounts/${t1.tenantId}/requests/${r1.id}/rating`,
        { stars: 2, comment: 'Still squeaks' },
        200,
        t1.session,
      )
    ).data;
    expect(rated.rating).toMatchObject({ stars: 2, comment: 'Still squeaks' });
    expect(rated.canRate).toBe(false);

    // Second attempt -> 409 ALREADY_RATED
    const dup = await post(
      `/tenant/accounts/${t1.tenantId}/requests/${r1.id}/rating`,
      { stars: 5 },
      409,
      t1.session,
    );
    expect(dup.error.code).toBe('ALREADY_RATED');

    // Audited & visible on staff view
    expect(
      await t.prisma.auditLog.count({
        where: { orgId, action: 'maintenance.tenant_rating', entityId: r1.id },
      }),
    ).toBe(1);
    const staffReq = (await get(`/maintenance-requests/${r1.id}`)).data;
    expect(staffReq.tenantRating).toMatchObject({ stars: 2, comment: 'Still squeaks' });

    // Staff on p1 notified; staff on p2 NOT notified
    const n1 = (await get('/notifications', 200, staffP1)).data as { body: string }[];
    const n2 = (await get('/notifications', 200, staffP2)).data as { body: string }[];
    expect(n1.some((n) => n.body === `${r1.number} was rated 2/5 by the tenant`)).toBe(true);
    expect(n2.some((n) => n.body.includes(r1.number))).toBe(false);

    // 4-star rating on p2 does NOT notify staffP2
    const r2 = (
      await post(
        `/tenant/accounts/${t2.tenantId}/requests`,
        { unitId: u2.id, title: 'Bulb', description: 'Replace bulb', category: 'ELECTRICAL' },
        201,
        t2.session,
      )
    ).data;
    await patch(`/maintenance-requests/${r2.id}`, { status: 'RESOLVED' }, 200);
    await post(
      `/tenant/accounts/${t2.tenantId}/requests/${r2.id}/rating`,
      { stars: 4, comment: 'Good' },
      200,
      t2.session,
    );
    const n2After = (await get('/notifications', 200, staffP2)).data as { body: string }[];
    expect(n2After.some((n) => n.body.includes(r2.number))).toBe(false);
  });

  it('9. vendor ratings & service area: verify/PUT rating, hidden from vendor link, aggregates across two-vendor job, service area validation/scope/filter', async () => {
    const { prop: p1, unit: u1 } = await seedPropertyAndUnit(owner, 'VR1');
    const { prop: p2 } = await seedPropertyAndUnit(owner, 'VR2');
    const t1 = await seedTenantSession(owner, u1.id, '0712003001', 'Eva');

    const vAll = await seedVendor(owner, { name: 'All-Props Plumber', trades: ['PLUMBING'] });
    const vP1 = await seedVendor(owner, {
      name: 'P1 Electrician',
      trades: ['ELECTRICAL'],
      propertyIds: [p1.id],
    });

    // Service area: unknown property -> 422
    await post(
      '/vendors',
      { name: 'Bad Area', phone: '0722999888', propertyIds: [randomUUID()] },
      422,
    );

    // Property-scoped staff sending propertyIds -> 403 SERVICE_AREA_SCOPE
    const scopedRole = (
      await post(
        '/roles',
        { name: 'Scoped Maint', permissions: ['maintenance:update', 'maintenance:view'] },
        201,
      )
    ).data;
    await post(
      '/users/invitations',
      {
        email: 'scoped-sa@example.invalid',
        firstName: 'Sc',
        lastName: 'Op',
        roleId: scopedRole.id,
        propertyIds: [p1.id],
      },
      201,
    );
    const scopedStaff = await acceptInvite(t, 'scoped-sa@example.invalid');
    const scopeErr = await patch(`/vendors/${vP1.id}`, { propertyIds: [p1.id] }, 403, scopedStaff);
    expect(scopeErr.error.code).toBe('SERVICE_AREA_SCOPE');

    // ?propertyId= filter: p1 returns both vAll (empty) and vP1; p2 returns only vAll
    const forP1 = (await get(`/vendors?propertyId=${p1.id}`)).data as { id: string }[];
    expect(forP1.map((v) => v.id).sort()).toEqual([vAll.id, vP1.id].sort());
    const forP2 = (await get(`/vendors?propertyId=${p2.id}`)).data as { id: string }[];
    expect(forP2.map((v) => v.id)).toEqual([vAll.id]);

    // Create a request with TWO work orders (vAll and vP1) so tenant rating counts for BOTH vendors
    const req = (
      await post(
        `/tenant/accounts/${t1.tenantId}/requests`,
        {
          unitId: u1.id,
          title: 'Water heater',
          description: 'Plumbing & wiring',
          category: 'PLUMBING',
        },
        201,
        t1.session,
      )
    ).data;

    const wo1 = (
      await post(
        `/maintenance-requests/${req.id}/work-orders`,
        {
          vendorId: vAll.id,
          quoteRequired: false,
          agreedAmount: KES(1000),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    const wo2 = (
      await post(
        `/maintenance-requests/${req.id}/work-orders`,
        {
          vendorId: vP1.id,
          quoteRequired: false,
          agreedAmount: KES(800),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;

    // Rating before verified -> 409 WORK_ORDER_STATE
    const earlyRate = await put(`/work-orders/${wo1.id}/rating`, { stars: 5 }, 409);
    expect(earlyRate.error.code).toBe('WORK_ORDER_STATE');

    // Complete both work orders; verify wo1 with 4 stars + note, wo2 with 5 stars
    const tok1 = ((await get(`/work-orders/${wo1.id}/link`)).data.url as string).split('/w/')[1]!;
    const tok2 = ((await get(`/work-orders/${wo2.id}/link`)).data.url as string).split('/w/')[1]!;
    check(await pubPost(tok1, '/done', { note: 'Done 1' }), 200);
    check(await pubPost(tok2, '/done', { note: 'Done 2' }), 200);

    const ver1 = (
      await post(
        `/work-orders/${wo1.id}/verify`,
        { payer: 'OWNER', billAmount: KES(1000), vendorRating: 4, vendorRatingNote: 'Prompt' },
        200,
      )
    ).data;
    expect(ver1.vendorRating).toBe(4);
    expect(ver1.vendorRatingNote).toBe('Prompt');

    // Update wo1 rating later via PUT /work-orders/:id/rating -> 5 stars
    const rerated = (
      await put(`/work-orders/${wo1.id}/rating`, { stars: 5, note: 'Excellent follow-up' }, 200)
    ).data;
    expect(rerated.vendorRating).toBe(5);
    expect(rerated.vendorRatingNote).toBe('Excellent follow-up');

    await post(
      `/work-orders/${wo2.id}/verify`,
      { payer: 'OWNER', billAmount: KES(800), vendorRating: 3 },
      200,
    );

    // Public vendor link /w/<token> must NOT expose vendorRating or vendorRatingNote
    const pub1 = check(await pubGet(tok1), 200).data;
    expect(pub1).not.toHaveProperty('vendorRating');
    expect(pub1).not.toHaveProperty('vendorRatingNote');
    expect(JSON.stringify(pub1)).not.toContain('Excellent follow-up');

    // Resolve request and have tenant rate 4 stars -> counts for BOTH vAll and vP1
    await patch(`/maintenance-requests/${req.id}`, { status: 'RESOLVED' }, 200);
    await post(
      `/tenant/accounts/${t1.tenantId}/requests/${req.id}/rating`,
      { stars: 4 },
      200,
      t1.session,
    );

    // Second job for vAll only (staff 4 stars, tenant 5 stars) -> vAll staff avg (5+4)/2 = 4.5, tenant avg (4+5)/2 = 4.5
    const req2 = (
      await post(
        `/tenant/accounts/${t1.tenantId}/requests`,
        { unitId: u1.id, title: 'Sink', description: 'Unclog', category: 'PLUMBING' },
        201,
        t1.session,
      )
    ).data;
    const wo3 = (
      await post(
        `/maintenance-requests/${req2.id}/work-orders`,
        {
          vendorId: vAll.id,
          quoteRequired: false,
          agreedAmount: KES(500),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    // Added at review (Claude): vP1 also gets a work order on req2 that is cancelled, so vP1
    // didn't do this job and the tenant's 5 stars must not count for vP1.
    const wo4 = (
      await post(
        `/maintenance-requests/${req2.id}/work-orders`,
        {
          vendorId: vP1.id,
          quoteRequired: false,
          agreedAmount: KES(300),
          send: true,
          notify: false,
        },
        201,
      )
    ).data;
    await post(`/work-orders/${wo4.id}/cancel`, { reason: 'Not needed' }, 200);
    const tok3 = ((await get(`/work-orders/${wo3.id}/link`)).data.url as string).split('/w/')[1]!;
    check(await pubPost(tok3, '/done', {}), 200);
    await post(
      `/work-orders/${wo3.id}/verify`,
      { payer: 'OWNER', billAmount: KES(500), vendorRating: 4 },
      200,
    );
    await patch(`/maintenance-requests/${req2.id}`, { status: 'RESOLVED' }, 200);
    await post(
      `/tenant/accounts/${t1.tenantId}/requests/${req2.id}/rating`,
      { stars: 5 },
      200,
      t1.session,
    );

    const vAllView = (await get(`/vendors/${vAll.id}`)).data;
    expect(vAllView.ratings).toEqual({
      staff: { average: 4.5, count: 2 },
      tenant: { average: 4.5, count: 2 },
    });
    const vP1View = (await get(`/vendors/${vP1.id}`)).data;
    expect(vP1View.ratings).toEqual({
      staff: { average: 3, count: 1 },
      tenant: { average: 4, count: 1 },
    });
  });

  it('10. vendor payout fix: last editor always blocked (owner exempt), SMS & owner notice on change/remove, in-transaction lock re-check catches race', async () => {
    await setUpB2c();
    const { unit } = await seedPropertyAndUnit();

    const acc1 = await addMember(t, owner, {
      email: 'acc1-s5@example.invalid',
      phone: '+254700000124',
      role: 'ACCOUNTANT',
    });
    const acc1Up = await stepUp(t, acc1, '+254700000124');

    const acc2 = await addMember(t, owner, {
      email: 'acc2-s5@example.invalid',
      phone: '+254700000125',
      role: 'ACCOUNTANT',
    });
    const acc2Up = await stepUp(t, acc2, '+254700000125');

    const vendor = await seedVendor(owner, { name: 'Mwangi Works', phone: '0722666777' });

    // 1. acc1 sets vendor payout details -> vendor contact phone gets SMS with masked hint, owner gets in-app notice
    outbox.length = 0;
    await put(`/vendors/${vendor.id}/payout`, { method: 'MPESA', phone: '0733111567' }, 200, acc1, {
      'X-Step-Up': acc1Up,
    });
    const setSms = outbox.find((m) => m.to === '+254722666777');
    expect(setSms).toBeDefined();
    expect(setSms!.text).toContain('567');
    expect(setSms!.text).not.toContain('733111567');
    const ownerNotifs1 = (await get('/notifications', 200, owner)).data as {
      title: string;
      body: string;
    }[];
    expect(ownerNotifs1.some((n) => n.title === 'Vendor payout details changed')).toBe(true);

    // 2. With NO WORK_ORDER approval rule: acc1 (last editor) gets 409 SAME_PERSON on send AND on resolve; acc2 can send
    const { bill } = await createVerifiedBill(unit.id, vendor.id, KES(1000));
    const acc1SendErr = await post(`/vendor-bills/${bill.id}/payout`, {}, 409, acc1, {
      'X-Step-Up': acc1Up,
      'Idempotency-Key': randomUUID(),
    });
    expect(acc1SendErr.error.code).toBe('SAME_PERSON');

    await post(`/vendor-bills/${bill.id}/payout`, {}, 200, acc2, {
      'X-Step-Up': acc2Up,
      'Idempotency-Key': randomUUID(),
    });
    await t.prisma.payout.updateMany({
      where: { vendorBillId: bill.id, state: 'PENDING' },
      data: { state: 'UNCERTAIN' },
    });
    const acc1ResolveErr = await post(
      `/vendor-bills/${bill.id}/payout/resolve`,
      { outcome: 'NOT_PAID', note: 'Checked statement' },
      409,
      acc1,
      { 'X-Step-Up': acc1Up },
    );
    expect(acc1ResolveErr.error.code).toBe('SAME_PERSON');

    // 3. Owner changes payout details -> owner is exempt and CAN send
    const { bill: ownerBill } = await createVerifiedBill(unit.id, vendor.id, KES(900));
    await put(
      `/vendors/${vendor.id}/payout`,
      { method: 'MPESA', phone: '0733222890' },
      200,
      owner,
      {
        'X-Step-Up': ownerUp,
      },
    );
    const ownerSent = (
      await post(`/vendor-bills/${ownerBill.id}/payout`, {}, 200, owner, {
        'X-Step-Up': ownerUp,
        'Idempotency-Key': randomUUID(),
      })
    ).data;
    expect(ownerSent.payout.state).toBe('PENDING');

    // 4. Removing payout details texts the vendor with "removed"
    outbox.length = 0;
    await del(`/vendors/${vendor.id}/payout`, 200, owner, { 'X-Step-Up': ownerUp });
    const removeSms = outbox.find((m) => m.to === '+254722666777');
    expect(removeSms).toBeDefined();
    expect(removeSms!.text.toLowerCase()).toContain('removed');

    // 5. Race test (E3): payoutUpdatedById changes to acc2 AFTER the early check and BEFORE the transaction lock.
    // Must fail with 409 SAME_PERSON inside the lock (if the in-tx re-check is removed, this succeeds and fails the test).
    await put(`/vendors/${vendor.id}/payout`, { method: 'MPESA', phone: '0733444555' }, 200, acc1, {
      'X-Step-Up': acc1Up,
    });
    const { bill: raceBill } = await createVerifiedBill(unit.id, vendor.id, KES(700));

    const payoutsSvc = t.app.get(PayoutsService);
    const dbRef = (payoutsSvc as unknown as { db: typeof t.prisma }).db;
    const origFindFirst = dbRef.payoutAccount.findFirst.bind(dbRef.payoutAccount);
    const spy = vi.spyOn(dbRef.payoutAccount, 'findFirst').mockImplementationOnce(((
      ...args: Parameters<typeof origFindFirst>
    ) =>
      (async () => {
        // Simulate acc2 updating the vendor's payout details right after the early check passed
        await t.prisma.vendor.update({
          where: { id: vendor.id },
          data: { payoutUpdatedById: acc2.userId },
        });
        return origFindFirst(...args);
      })()) as unknown as typeof origFindFirst);

    try {
      const raceRes = await post(`/vendor-bills/${raceBill.id}/payout`, {}, 409, acc2, {
        'X-Step-Up': acc2Up,
        'Idempotency-Key': randomUUID(),
      });
      expect(raceRes.error.code).toBe('SAME_PERSON');
      expect(await t.prisma.payout.count({ where: { vendorBillId: raceBill.id } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

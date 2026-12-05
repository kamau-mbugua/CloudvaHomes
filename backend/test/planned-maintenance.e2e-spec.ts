import { vi } from 'vitest';
import { emptyContext, runWithContext } from '../src/common/context/request-context.js';
import { parseDateOnly } from '../src/common/dates/date-only.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { PlannedJobsService } from '../src/modules/maintenance/planned-jobs.service.js';
import { TaskPushesService } from '../src/modules/maintenance/task-pushes.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;
const JOB_SECRET = 'test-planned-maintenance-secret-32-chars!!';

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Whole-property requests and planned maintenance (phase 18, slice 6, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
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
  const patch = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const del = async (path: string, status = 204, s: Session = owner) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  const jobPost = async (path: string, status = 200, withSecret = true) => {
    const req = t.http().post(`/api/v1/internal/jobs/${path}`);
    if (withSecret) req.set('Authorization', `Bearer ${JOB_SECRET}`);
    return check(await req.send({}), status);
  };

  const nextPhone = () => {
    seq++;
    return `+254744${String(100000 + seq).slice(-6)}`;
  };

  const nextEmail = () => {
    seq++;
    return `planned-${seq}@example.invalid`;
  };

  async function seedPropertyAndUnit(name: string, code: string, s: Session = owner) {
    const prop = (await post('/properties', { name, code }, 201, s)).data;
    await post(
      '/units/bulk',
      { propertyId: prop.id, numbers: ['A1'], rentAmount: KES(30_000) },
      201,
      s,
    );
    const unit = (await get(`/units?propertyId=${prop.id}`, 200, s)).data[0];
    return { prop, unit };
  }

  async function createVendor(name: string, s: Session = owner) {
    return (
      await post('/vendors', { name, phone: nextPhone(), trades: ['PLUMBING', 'OTHER'] }, 201, s)
    ).data;
  }

  async function createScopedCaretaker(propertyIds: string[], s: Session = owner) {
    const member = await addMember(t, s, {
      email: nextEmail(),
      role: 'CARETAKER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: member.userId },
      data: { propertyIds },
    });
    return member;
  }

  beforeAll(async () => {
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'Sunrise Homes',
      ownerEmail: 'owner@sunrise.invalid',
      ownerPhone: '+254700001100',
    }));
  });

  // ── Test 5: Whole-property requests ──

  it('validates, creates, dispatches, verifies, and late-pushes whole-property requests without undefined', async () => {
    const { prop: propA, unit: unitA } = await seedPropertyAndUnit('Sunrise Court', 'SUN');
    const { prop: propB } = await seedPropertyAndUnit('Kilimani Plaza', 'KIL');
    const vendor = await createVendor('Lift Masters');
    const caretakerA = await createScopedCaretaker([propA.id]);

    // Both unitId and propertyId -> 422; neither -> 422
    await post(
      '/maintenance-requests',
      {
        unitId: unitA.id,
        propertyId: propA.id,
        title: 'Broken lift',
        description: 'Lift stuck on floor 3',
      },
      422,
    );
    await post(
      '/maintenance-requests',
      { title: 'Broken lift', description: 'Lift stuck on floor 3' },
      422,
    );

    // Property outside caretaker's scope -> 404
    await post(
      '/maintenance-requests',
      { propertyId: propB.id, title: 'Gate motor', description: 'Main gate motor jammed' },
      404,
      caretakerA,
    );

    // Whole-property create succeeds with unit: null, tenancy/tenant null
    const created = (
      await post(
        '/maintenance-requests',
        {
          propertyId: propA.id,
          category: 'STRUCTURAL',
          priority: 'URGENT',
          title: 'Main water pump',
          description: 'Booster pump tripped at basement',
        },
        201,
        owner,
      )
    ).data;
    expect(created.unit).toBeNull();
    expect(created.tenant).toBeNull();
    expect(created.property.id).toBe(propA.id);

    // Listed and filtered by propertyId
    const listA = (await get(`/maintenance-requests?propertyId=${propA.id}`)).data;
    expect(listA.some((r: any) => r.id === created.id && r.unit === null)).toBe(true);
    const listB = (await get(`/maintenance-requests?propertyId=${propB.id}`)).data;
    expect(listB.some((r: any) => r.id === created.id)).toBe(false);

    // Create & send work order on whole-property request
    outbox.length = 0;
    const wo = (
      await post(
        `/maintenance-requests/${created.id}/work-orders`,
        {
          vendorId: vendor.id,
          quoteRequired: false,
          agreedAmount: KES(12_000),
          send: true,
        },
        201,
      )
    ).data;
    expect(wo.status).toBe('SENT');

    const vendorSms = outbox.find((m) => m.to === vendor.phone);
    expect(vendorSms).toBeDefined();
    expect(vendorSms!.text).toContain('Sunrise Court (whole property)');
    expect(vendorSms!.text).not.toContain('undefined');

    // Extract vendor token from SMS and inspect /w/<token>
    const match = vendorSms!.text.match(/\/w\/([A-Za-z0-9_-]+)/);
    expect(match).not.toBeNull();
    const token = match![1]!;
    const pubWo = check(
      await t.http().get(`/api/v1/public/work-orders/${encodeURIComponent(token)}`),
      200,
    ).data;
    expect(pubWo.unit).toBeNull();
    expect(pubWo.place).toBe('Sunrise Court (whole property)');
    expect(JSON.stringify(pubWo)).not.toContain('undefined');

    // Vendor marks done; verify with TENANT payer -> 422; OWNER payer -> expense with unitId: null
    check(
      await t
        .http()
        .post(`/api/v1/public/work-orders/${encodeURIComponent(token)}/done`)
        .send({ note: 'Pump motor replaced' }),
      200,
    );

    await post(`/work-orders/${wo.id}/verify`, { payer: 'TENANT', billAmount: KES(12_000) }, 422);

    const verified = (
      await post(`/work-orders/${wo.id}/verify`, { payer: 'OWNER', billAmount: KES(12_000) }, 200)
    ).data;
    expect(verified.status).toBe('VERIFIED');
    const expense = await t.prisma.expense.findFirstOrThrow({
      where: { orgId, reference: wo.number },
    });
    expect(expense.unitId).toBeNull();
    expect(expense.propertyId).toBe(propA.id);

    // Late-job push on a whole-property request names the place cleanly with no "undefined"
    const lateReq = (
      await post(
        '/maintenance-requests',
        {
          propertyId: propA.id,
          priority: 'URGENT',
          title: 'Roof tank overflow',
          description: 'Float valve stuck',
        },
        201,
      )
    ).data;
    const thirtyHoursAgo = new Date(Date.now() - 30 * 3600 * 1000);
    await t.prisma.maintenanceRequest.update({
      where: { id: lateReq.id },
      data: { createdAt: thirtyHoursAgo },
    });
    const pushes = t.app.get(TaskPushesService);
    const pushRes = await pushes.runMaintenanceLate();
    expect(pushRes.late).toBeGreaterThanOrEqual(1);

    const lateNotifs = ((await get('/notifications')).data as any[]).filter(
      (n) => n.kind === 'MAINTENANCE_LATE',
    );
    expect(lateNotifs.length).toBeGreaterThanOrEqual(1);
    expect(lateNotifs[0].body).toContain('Sunrise Court (whole property)');
    expect(lateNotifs[0].body).not.toContain('undefined');
  });

  // ── Test 6: Planned-job routes, validation, audit, IN_USE delete, property scoping ──

  it('validates planned-job CRUD, audits changes, blocks IN_USE delete, and enforces property scope', async () => {
    const { prop: propA } = await seedPropertyAndUnit('Sunrise Court', 'SUN');
    const { prop: propB, unit: unitB } = await seedPropertyAndUnit('Kilimani Plaza', 'KIL');
    const activeVendor = await createVendor('CleanTanks Ltd');
    const archivedVendor = await createVendor('Old Vendor');
    await patch(`/vendors/${archivedVendor.id}`, { active: false }, 200);
    const caretakerA = await createScopedCaretaker([propA.id]);

    // Unit on another property -> 422
    await post(
      '/planned-jobs',
      {
        propertyId: propA.id,
        unitId: unitB.id,
        title: 'Bad unit plan',
        description: 'Unit belongs to propB',
        everyMonths: 3,
        startDate: '2026-07-01',
      },
      422,
    );

    // Inactive vendor -> 422
    await post(
      '/planned-jobs',
      {
        propertyId: propA.id,
        vendorId: archivedVendor.id,
        title: 'Archived vendor plan',
        description: 'Should fail validation',
        everyMonths: 3,
        startDate: '2026-07-01',
      },
      422,
    );

    // quoteRequired: false without agreedAmount -> 422
    await post(
      '/planned-jobs',
      {
        propertyId: propA.id,
        vendorId: activeVendor.id,
        quoteRequired: false,
        title: 'Missing amount plan',
        description: 'Fixed price with no amount',
        everyMonths: 3,
        startDate: '2026-07-01',
      },
      422,
    );

    // Create, edit, pause, resume
    const jobA = (
      await post(
        '/planned-jobs',
        {
          propertyId: propA.id,
          vendorId: activeVendor.id,
          title: 'Tank cleaning',
          description: 'Scrub and chlorinate roof water tanks',
          category: 'PLUMBING',
          priority: 'MEDIUM',
          everyMonths: 6,
          startDate: todayInNairobi(),
        },
        201,
      )
    ).data;
    expect(jobA.status).toBe('ACTIVE');
    expect(jobA.unit).toBeNull();

    const edited = (
      await patch(`/planned-jobs/${jobA.id}`, { title: 'Roof tank cleaning', everyMonths: 3 }, 200)
    ).data;
    expect(edited.title).toBe('Roof tank cleaning');
    expect(edited.everyMonths).toBe(3);

    const paused = (await patch(`/planned-jobs/${jobA.id}`, { status: 'INACTIVE' }, 200)).data;
    expect(paused.status).toBe('INACTIVE');
    const resumed = (await patch(`/planned-jobs/${jobA.id}`, { status: 'ACTIVE' }, 200)).data;
    expect(resumed.status).toBe('ACTIVE');

    // Unused plan can be deleted
    const disposable = (
      await post(
        '/planned-jobs',
        {
          propertyId: propB.id,
          title: 'Disposable plan',
          description: 'Never run',
          everyMonths: 1,
          startDate: '2027-01-01',
        },
        201,
      )
    ).data;
    await del(`/planned-jobs/${disposable.id}`, 204);

    // Property-scoped caretaker cannot see or touch propB's plan
    const jobB = (
      await post(
        '/planned-jobs',
        {
          propertyId: propB.id,
          title: 'Prop B fumigation',
          description: 'Quarterly pest control',
          everyMonths: 3,
          startDate: '2027-01-01',
        },
        201,
      )
    ).data;
    const caretakerList = (await get('/planned-jobs', 200, caretakerA)).data;
    expect(caretakerList.map((j: any) => j.id)).toEqual([jobA.id]);
    await get(`/planned-jobs/${jobB.id}`, 404, caretakerA);
    await patch(`/planned-jobs/${jobB.id}`, { title: 'Hacked' }, 404, caretakerA);
    await del(`/planned-jobs/${jobB.id}`, 404, caretakerA);

    // Run creates a request from jobA -> DELETE now returns 409 IN_USE
    const runRes = (await post('/planned-jobs/run', {}, 200)).data;
    expect(runRes.created).toBe(1);
    const delErr = await del(`/planned-jobs/${jobA.id}`, 409);
    expect(delErr.error.code).toBe('IN_USE');

    // Audit entries exist for create, update, delete
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: 'planned_job' },
      select: { action: true },
    });
    const actions = new Set(audits.map((a) => a.action));
    expect(actions.has('planned_job.create')).toBe(true);
    expect(actions.has('planned_job.update')).toBe(true);
    expect(actions.has('planned_job.delete')).toBe(true);
  });

  // ── Test 7: Run mechanics, idempotency, skip-while-open, endDate, auto-send, inactive vendor, runAll ──

  it('executes planned runs with no catch-up flood, skip-while-open, auto-send limits, inactive vendor guard, and multi-org resilience', async () => {
    const { prop, unit } = await seedPropertyAndUnit('Sunrise Court', 'SUN');
    const vendor = await createVendor('Pro Service');
    const plannedSvc = t.app.get(PlannedJobsService);

    // Put an active tenant in unit A1 to prove unit-level planned requests keep tenantId/tenancyId null
    const tenant = (
      await post(
        '/tenants',
        { firstName: 'Jane', lastName: 'Doe', phone: nextPhone(), email: nextEmail() },
        201,
      )
    ).data;
    await post(
      '/tenancies',
      {
        unitId: unit.id,
        tenantId: tenant.id,
        startDate: '2026-01-01',
        rentAmount: KES(30_000),
      },
      201,
    );

    // 1) Due job on occupied unit -> creates 1 request with plannedJobId/plannedFor, tenant=null, advances nextDue
    const unitPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          unitId: unit.id,
          title: 'AC filter service',
          description: 'Clean indoor AC filters',
          everyMonths: 1,
          startDate: '2026-06-01',
        },
        201,
      )
    ).data;

    const r1 = await runWithContext(emptyContext({ orgId }), () => plannedSvc.run('2026-06-01'));
    expect(r1).toEqual({ created: 1, skipped: 0, sent: 0, drafted: 0 });

    const req1 = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: unitPlan.id },
    });
    expect(req1.tenantId).toBeNull();
    expect(req1.tenancyId).toBeNull();
    expect(req1.description).toBe('Planned: Clean indoor AC filters');
    expect(req1.plannedFor?.toISOString().slice(0, 10)).toBe('2026-06-01');

    const unitPlanAfter1 = (await get(`/planned-jobs/${unitPlan.id}`)).data;
    expect(unitPlanAfter1.nextDue).toBe('2026-07-01');

    // Staff view exposes plannedJob and plannedFor
    const staffReq = (await get(`/maintenance-requests/${req1.id}`)).data;
    expect(staffReq.plannedJob).toEqual({ id: unitPlan.id, title: 'AC filter service' });
    expect(staffReq.plannedFor).toBe('2026-06-01');

    // 2) Running again on the same day creates nothing
    const rSameDay = await runWithContext(emptyContext({ orgId }), () =>
      plannedSvc.run('2026-06-01'),
    );
    expect(rSameDay).toEqual({ created: 0, skipped: 0, sent: 0, drafted: 0 });

    // 3) Next month while previous request is still OPEN -> skipped, nextDue moves on, staff notified
    const rSkip = await runWithContext(emptyContext({ orgId }), () => plannedSvc.run('2026-07-01'));
    expect(rSkip).toEqual({ created: 0, skipped: 1, sent: 0, drafted: 0 });
    expect((await get(`/planned-jobs/${unitPlan.id}`)).data.nextDue).toBe('2026-08-01');
    const skipNotifs = ((await get('/notifications')).data as any[]).filter((n) =>
      String(n.body).includes("wasn't created because the last one"),
    );
    expect(skipNotifs.length).toBeGreaterThanOrEqual(1);
    expect(skipNotifs[0].body).toContain(req1.number);

    // Resolve req1, then simulate 3 missed months -> only ONE request created (latest due date)
    await patch(`/maintenance-requests/${req1.id}`, { status: 'RESOLVED', resolutionNote: 'Done' });
    const rCatchup = await runWithContext(emptyContext({ orgId }), () =>
      plannedSvc.run('2026-10-15'),
    );
    expect(rCatchup.created).toBe(1);
    const allUnitReqs = await t.prisma.maintenanceRequest.findMany({
      where: { plannedJobId: unitPlan.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(allUnitReqs).toHaveLength(2);
    expect(allUnitReqs[1]!.plannedFor?.toISOString().slice(0, 10)).toBe('2026-10-01');
    expect((await get(`/planned-jobs/${unitPlan.id}`)).data.nextDue).toBe('2026-11-01');

    // Pause unitPlan so later assertions are clean
    await patch(`/planned-jobs/${unitPlan.id}`, { status: 'INACTIVE' });

    // 4) endDate passed -> job becomes INACTIVE
    const endingPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          title: 'Final inspection',
          description: 'Last scheduled check',
          everyMonths: 3,
          startDate: '2026-06-01',
          endDate: '2026-07-15',
        },
        201,
      )
    ).data;
    const rEnd = await runWithContext(emptyContext({ orgId }), () => plannedSvc.run('2026-06-01'));
    expect(rEnd.created).toBe(1);
    expect((await get(`/planned-jobs/${endingPlan.id}`)).data.status).toBe('INACTIVE');

    // 5) Auto-send with quoteRequired: true -> SENT + vendor SMS
    outbox.length = 0;
    const quoteAutoPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          vendorId: vendor.id,
          title: 'Lift quarterly service',
          description: 'Inspect lift cables and brakes',
          quoteRequired: true,
          autoSend: true,
          everyMonths: 3,
          startDate: '2026-06-05',
        },
        201,
      )
    ).data;
    const rSent = await runWithContext(emptyContext({ orgId }), () => plannedSvc.run('2026-06-05'));
    expect(rSent).toEqual({ created: 1, skipped: 0, sent: 1, drafted: 0 });
    const sentReq = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: quoteAutoPlan.id },
      include: { workOrders: true },
    });
    expect(sentReq.status).toBe('IN_PROGRESS');
    expect(sentReq.workOrders[0]!.status).toBe('SENT');
    expect(outbox.some((m) => m.to === vendor.phone && m.text.includes('(whole property)'))).toBe(
      true,
    );
    await patch(`/planned-jobs/${quoteAutoPlan.id}`, { status: 'INACTIVE' });

    // 6) Auto-send with agreedAmount >= WORK_ORDER rule -> DRAFT + "needs approval" + no SMS
    const up = await stepUp(t, owner, '+254700001100');
    await put('/approval-rules/WORK_ORDER', { minAmount: KES(10_000) }, 200, owner, {
      'X-Step-Up': up,
    });
    outbox.length = 0;
    const overRulePlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          vendorId: vendor.id,
          title: 'Generator overhaul',
          description: 'Full generator service',
          quoteRequired: false,
          agreedAmount: KES(15_000),
          autoSend: true,
          everyMonths: 6,
          startDate: '2026-06-06',
        },
        201,
      )
    ).data;
    const rOverRule = await runWithContext(emptyContext({ orgId }), () =>
      plannedSvc.run('2026-06-06'),
    );
    expect(rOverRule).toEqual({ created: 1, skipped: 0, sent: 0, drafted: 1 });
    const overRuleReq = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: overRulePlan.id },
      include: { workOrders: true },
    });
    expect(overRuleReq.workOrders[0]!.status).toBe('DRAFT');
    expect(outbox).toHaveLength(0);
    const approvalNotifs = ((await get('/notifications')).data as any[]).filter((n) =>
      String(n.body).includes('needs approval before it can be sent'),
    );
    expect(approvalNotifs.length).toBeGreaterThanOrEqual(1);
    await patch(`/planned-jobs/${overRulePlan.id}`, { status: 'INACTIVE' });

    // 7) autoSend: false -> DRAFT + "is ready to send" + no SMS
    outbox.length = 0;
    const manualPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          vendorId: vendor.id,
          title: 'Fumigation',
          description: 'Common area fumigation',
          quoteRequired: true,
          autoSend: false,
          everyMonths: 3,
          startDate: '2026-06-07',
        },
        201,
      )
    ).data;
    const rManual = await runWithContext(emptyContext({ orgId }), () =>
      plannedSvc.run('2026-06-07'),
    );
    expect(rManual).toEqual({ created: 1, skipped: 0, sent: 0, drafted: 1 });
    expect(outbox).toHaveLength(0);
    const readyNotifs = ((await get('/notifications')).data as any[]).filter((n) =>
      String(n.body).includes('is ready to send'),
    );
    expect(readyNotifs.length).toBeGreaterThanOrEqual(1);
    await patch(`/planned-jobs/${manualPlan.id}`, { status: 'INACTIVE' });

    // 8) Inactive vendor at run time -> request created ONLY (no work order), staff notified
    const doomedVendor = await createVendor('Retired Plumbers');
    const inactiveVendorPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: prop.id,
          vendorId: doomedVendor.id,
          title: 'Drain jetting',
          description: 'Flush main storm drains',
          quoteRequired: true,
          autoSend: true,
          everyMonths: 6,
          startDate: '2026-06-08',
        },
        201,
      )
    ).data;
    await patch(`/vendors/${doomedVendor.id}`, { active: false }, 200);
    outbox.length = 0;
    const rInactiveVendor = await runWithContext(emptyContext({ orgId }), () =>
      plannedSvc.run('2026-06-08'),
    );
    expect(rInactiveVendor).toEqual({ created: 1, skipped: 0, sent: 0, drafted: 0 });
    const inactiveVendorReq = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: inactiveVendorPlan.id },
      include: { workOrders: true },
    });
    expect(inactiveVendorReq.workOrders).toHaveLength(0);
    expect(outbox).toHaveLength(0);
    const noWoNotifs = ((await get('/notifications')).data as any[]).filter((n) =>
      String(n.body).includes(
        'was created without a work order because Retired Plumbers is no longer active.',
      ),
    );
    expect(noWoNotifs.length).toBeGreaterThanOrEqual(1);
    await patch(`/planned-jobs/${inactiveVendorPlan.id}`, { status: 'INACTIVE' });

    // 9) Agency landlord repairApprovalLimit -> DRAFT + "needs approval"
    const agency = await onboardOrg(t, admin, {
      name: 'Nairobi Lettings',
      kind: 'AGENCY',
      ownerEmail: 'agency@lettings.invalid',
      ownerPhone: '+254700002200',
    });
    const landlord = (
      await post(
        '/landlords',
        { kind: 'INDIVIDUAL', name: 'Grace Wanjiku', phone: nextPhone(), email: nextEmail() },
        201,
        agency.owner,
      )
    ).data;
    const agencyProp = (
      await post(
        '/properties',
        { name: 'Westlands Heights', code: 'WST', landlordId: landlord.id },
        201,
        agency.owner,
      )
    ).data;
    await post(
      '/agreements',
      {
        landlordId: landlord.id,
        startDate: '2026-01-01',
        commissionBasis: 'PERCENT_OF_COLLECTED',
        commissionBps: 1000,
        remittanceDay: 10,
        repairApprovalLimit: KES(8_000),
      },
      201,
      agency.owner,
    );
    const agencyVendor = await createVendor('Westlands Tech', agency.owner);
    const agencyPlan = (
      await post(
        '/planned-jobs',
        {
          propertyId: agencyProp.id,
          vendorId: agencyVendor.id,
          title: 'Fire alarm test',
          description: 'Annual fire system certification',
          quoteRequired: false,
          agreedAmount: KES(10_000),
          autoSend: true,
          everyMonths: 12,
          startDate: '2026-06-09',
        },
        201,
        agency.owner,
      )
    ).data;
    outbox.length = 0;
    const rAgency = await runWithContext(emptyContext({ orgId: agency.orgId }), () =>
      plannedSvc.run('2026-06-09'),
    );
    expect(rAgency).toEqual({ created: 1, skipped: 0, sent: 0, drafted: 1 });
    const agencyReq = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: agencyPlan.id },
      include: { workOrders: true },
    });
    expect(agencyReq.workOrders[0]!.status).toBe('DRAFT');
    expect(outbox).toHaveLength(0);

    // 10) POST /internal/jobs/planned-maintenance: requires JobsGuard; one org failing doesn't stop the next
    await jobPost('planned-maintenance', 401, false);

    // Schedule a due job for today on BOTH orgs so whichever org runs second creates 1 request
    const today = todayInNairobi();
    await post(
      '/planned-jobs',
      {
        propertyId: prop.id,
        title: 'Boundary wall check',
        description: 'Inspect electric fence and perimeter',
        everyMonths: 1,
        startDate: today,
      },
      201,
      owner,
    );
    await post(
      '/planned-jobs',
      {
        propertyId: agencyProp.id,
        title: 'Gate lubrication',
        description: 'Oil sliding gate tracks',
        everyMonths: 1,
        startDate: today,
      },
      201,
      agency.owner,
    );
    await t.prisma.plannedJob.update({
      where: { id: agencyPlan.id },
      data: { nextDue: parseDateOnly('2027-06-09') },
    });

    const origRun = plannedSvc.run.bind(plannedSvc);
    let calls = 0;
    const spy = vi.spyOn(plannedSvc, 'run').mockImplementation(async (d) => {
      calls++;
      if (calls === 1) throw new Error('Simulated org failure');
      return origRun(d);
    });
    try {
      const internalRes = (await jobPost('planned-maintenance', 200, true)).data;
      expect(internalRes.organizations).toBe(2);
      expect(calls).toBe(2);
      expect(internalRes.created).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  // ── Added at review: property scope on create/edit/run, skip-notice recipients, unique replay ──

  it('scopes create, edit and run to the person’s properties, notifies only that property’s staff, and moves nextDue past an already-created date', async () => {
    const { prop: propA } = await seedPropertyAndUnit('Sunrise Court', 'SUN');
    const { prop: propB, unit: unitB } = await seedPropertyAndUnit('Kilimani Plaza', 'KIL');
    const archivedVendor = await createVendor('Old Vendor');
    await patch(`/vendors/${archivedVendor.id}`, { active: false }, 200);
    const caretakerA = await createScopedCaretaker([propA.id]);
    const caretakerB = await createScopedCaretaker([propB.id]);
    const plannedSvc = t.app.get(PlannedJobsService);

    // Creating on a property outside the person's scope -> 404
    await post(
      '/planned-jobs',
      {
        propertyId: propB.id,
        title: 'Out of scope plan',
        description: 'Should not be created',
        everyMonths: 1,
        startDate: '2026-06-01',
      },
      404,
      caretakerA,
    );

    const jobA = (
      await post(
        '/planned-jobs',
        {
          propertyId: propA.id,
          title: 'Pump service',
          description: 'Service the booster pump',
          everyMonths: 1,
          startDate: '2026-06-01',
        },
        201,
      )
    ).data;
    const jobB = (
      await post(
        '/planned-jobs',
        {
          propertyId: propB.id,
          title: 'Gate service',
          description: 'Service the gate motor',
          everyMonths: 1,
          startDate: '2026-06-01',
        },
        201,
      )
    ).data;

    // Editing to a unit on another property, or to an archived vendor -> 422
    await patch(`/planned-jobs/${jobA.id}`, { unitId: unitB.id }, 422);
    await patch(`/planned-jobs/${jobA.id}`, { vendorId: archivedVendor.id }, 422);

    // "Run now" by a scoped person only runs their properties' jobs
    const scopedRun = (await post('/planned-jobs/run', {}, 200, caretakerA)).data;
    expect(scopedRun.created).toBe(1);
    expect(await t.prisma.maintenanceRequest.count({ where: { plannedJobId: jobA.id } })).toBe(1);
    expect(await t.prisma.maintenanceRequest.count({ where: { plannedJobId: jobB.id } })).toBe(0);
    expect((await get(`/planned-jobs/${jobB.id}`)).data.nextDue).toBe('2026-06-01');
    await patch(`/planned-jobs/${jobB.id}`, { status: 'INACTIVE' });

    // Skip notice goes to staff on that property only
    const reqA = await t.prisma.maintenanceRequest.findFirstOrThrow({
      where: { plannedJobId: jobA.id },
    });
    const nextA = (await get(`/planned-jobs/${jobA.id}`)).data.nextDue;
    await runWithContext(emptyContext({ orgId }), () => plannedSvc.run(nextA));
    const skipFor = async (s: Session) =>
      ((await get('/notifications', 200, s)).data as any[]).filter((n) =>
        String(n.body).includes("wasn't created because the last one"),
      );
    expect(await skipFor(caretakerA)).toHaveLength(1);
    expect(await skipFor(caretakerB)).toHaveLength(0);

    // nextDue set back to a date that already has a request: nothing is created, nextDue moves on
    await patch(`/maintenance-requests/${reqA.id}`, { status: 'RESOLVED', resolutionNote: 'Done' });
    const firstFor = reqA.plannedFor!.toISOString().slice(0, 10);
    await patch(`/planned-jobs/${jobA.id}`, { nextDue: firstFor });
    const rReplay = await runWithContext(emptyContext({ orgId }), () => plannedSvc.run(firstFor));
    expect(rReplay).toEqual({ created: 0, skipped: 0, sent: 0, drafted: 0 });
    expect(await t.prisma.maintenanceRequest.count({ where: { plannedJobId: jobA.id } })).toBe(1);
    expect((await get(`/planned-jobs/${jobA.id}`)).data.nextDue).not.toBe(firstFor);
  });
});

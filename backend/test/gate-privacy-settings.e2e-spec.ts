import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import {
  formatMinute,
  formatRepeatSchedule,
  nairobiNowParts,
} from '../src/modules/gate/gate.rules.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  roleId,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

type Res = { status: number; body: any; text: string };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function addDays(day: string, days: number): string {
  const d = parseDateOnly(day);
  return formatDateOnly(new Date(d.getTime() + days * 86_400_000));
}

function windowAroundNow(minuteOfDay: number): { from: string; to: string } {
  const start = Math.min(Math.max(0, minuteOfDay - 15), 1410);
  const end = Math.min(1440, start + 60);
  return { from: formatMinute(start), to: formatMinute(end) };
}

describe('Gate privacy and settings (phase 27, slice 5, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let seq = 0;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const nextPhone = () => {
    seq++;
    return `+254799${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `gatepriv-${seq}@example.invalid`;
  };

  async function seedProperty(name: string, code: string) {
    const prop = (
      await post('/properties', { name, code, mode: 'ESTATE', visitorPassesEnabled: true }, 201)
    ).data;
    await post(
      '/units/bulk',
      { propertyId: prop.id, numbers: ['A1', 'A2'], rentAmount: KES(30_000) },
      201,
    );
    const units = (await get(`/units?propertyId=${prop.id}`)).data as any[];
    return { prop, unit1: units[0], unit2: units[1] };
  }

  async function createResidentSession(unitId: string, firstName: string) {
    const phone = nextPhone();
    const tenant = (
      await post('/tenants', { firstName, lastName: 'Resident', phone, email: nextEmail() }, 201)
    ).data;
    await post(
      '/tenancies',
      { unitId, tenantId: tenant.id, startDate: '2026-01-01', rentAmount: KES(30_000) },
      201,
    );
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const verify = check(
      await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) }),
      200,
    ).data;
    const session: Session = { token: verify.accessToken, refreshCookie: null, body: verify };
    return { tenant, phone, session };
  }

  async function addUserWithRole(roleIdStr: string, propertyIds: string[] = []) {
    const email = nextEmail();
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .send({ firstName: 'Staff', lastName: 'Member', email, roleId: roleIdStr })
      .expect(201);
    const session = await acceptInvite(t, email);
    if (propertyIds.length > 0) {
      await t.prisma.membership.updateMany({
        where: { orgId, userId: res.body.data.userId },
        data: { propertyIds },
      });
    }
    return { ...session, userId: res.body.data.userId as string };
  }

  beforeAll(async () => {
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
      name: 'Kilimani Estates',
      ownerEmail: 'owner@kilimani.invalid',
      ownerPhone: '+254700007700',
    }));
  });

  // ── Test 5 & 6: Masking & Gate screen dropping turned-away walk-ins ──

  it('masks visitor phones for guards/caretakers, reveals for owner/manager/custom reports role, and drops refused walk-ins from gate list', async () => {
    const { prop, unit1 } = await seedProperty('Sunrise Court', 'SUN');
    const resident = await createResidentSession(unit1.id, 'Amina');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const caretaker = await addUserWithRole(await roleId(t, owner, 'CARETAKER'), [prop.id]);
    const manager = await addUserWithRole(await roleId(t, owner, 'MANAGER'), [prop.id]);

    // Custom role with gate:view + reports:view
    const customRole = (
      await post(
        '/roles',
        { name: 'Gate Auditor', permissions: ['properties:view', 'gate:view', 'reports:view'] },
        201,
      )
    ).data;
    const auditor = await addUserWithRole(customRole.id, [prop.id]);

    const today = nairobiNowParts(new Date()).today;
    const passPhone = '+254712345678';
    const walkInPhone = '+254798765432';

    const pass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        { visitorName: 'Peter Guest', visitorPhone: passPhone, validFrom: today, validTo: today },
        201,
        resident.session,
      )
    ).data;
    await post(`/gate/passes/${pass.id}/entry`, {}, 200, guard);

    // 4 walk-ins: pending (with phone), approved not entered (no phone), resident-rejected, guard-refused
    const wPending = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop.id,
          unitId: unit1.id,
          visitorName: 'Pending Visitor',
          visitorPhone: walkInPhone,
        },
        201,
        guard,
      )
    ).data;
    const wApproved = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Approved Visitor' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${wApproved.id}/approve`,
      {},
      200,
      resident.session,
    );

    const wRejected = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Rejected Visitor' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${wRejected.id}/reject`,
      {},
      200,
      resident.session,
    );

    const wGuardRefused = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Guard Refused Visitor' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: wGuardRefused.id },
      data: { askedAt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    await post(`/gate/walk-ins/${wGuardRefused.id}/decide`, { admit: false }, 200, guard);

    // Test 5: Guard and Caretaker get masked phones; null stays null
    for (const maskedCaller of [guard, caretaker]) {
      const passes = (await get(`/visitor-passes?propertyId=${prop.id}`, 200, maskedCaller))
        .data as any[];
      expect(passes[0].visitorPhone).toBe('••••678');

      const events = (await get(`/gate-events?propertyId=${prop.id}`, 200, maskedCaller))
        .data as any[];
      expect(events[0].visitorPhone).toBe('••••678');

      const walkIns = (await get(`/walk-ins?propertyId=${prop.id}`, 200, maskedCaller))
        .data as any[];
      expect(walkIns.find((w) => w.id === wPending.id).visitorPhone).toBe('••••432');
      expect(walkIns.find((w) => w.id === wApproved.id).visitorPhone).toBeNull();
    }

    // Owner, Manager, and custom role (gate:view + reports:view) get full phones
    for (const fullCaller of [owner, manager, auditor]) {
      const passes = (await get(`/visitor-passes?propertyId=${prop.id}`, 200, fullCaller))
        .data as any[];
      expect(passes[0].visitorPhone).toBe(passPhone);

      const events = (await get(`/gate-events?propertyId=${prop.id}`, 200, fullCaller))
        .data as any[];
      expect(events[0].visitorPhone).toBe(passPhone);

      const walkIns = (await get(`/walk-ins?propertyId=${prop.id}`, 200, fullCaller)).data as any[];
      expect(walkIns.find((w) => w.id === wPending.id).visitorPhone).toBe(walkInPhone);
      expect(walkIns.find((w) => w.id === wApproved.id).visitorPhone).toBeNull();
    }

    // Test 6: Gate screen list drops REJECTED & GUARD_REFUSED, keeps PENDING & APPROVED (not entered)
    const gateList = (await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard)).data as any[];
    const gateIds = gateList.map((w) => w.id);
    expect(gateIds).toContain(wPending.id);
    expect(gateIds).toContain(wApproved.id);
    expect(gateIds).not.toContain(wRejected.id);
    expect(gateIds).not.toContain(wGuardRefused.id);
    // Gate list carries no visitorPhone at all
    expect(gateList[0].visitorPhone).toBeUndefined();

    // Staff Walk-ins tab still shows all 4
    const staffWalkIns = (await get(`/walk-ins?propertyId=${prop.id}`, 200, owner)).data as any[];
    expect(staffWalkIns).toHaveLength(4);
  });

  // ── Test 7 & 8: Gate settings validation, audit, permissions, and custom wait ──

  it('saves and audits gate settings, rejects bad types/values, and applies configured guard wait', async () => {
    const { prop, unit1 } = await seedProperty('Kilimani Heights', 'KIL');
    await createResidentSession(unit1.id, 'Amina');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const manager = await addUserWithRole(await roleId(t, owner, 'MANAGER'), [prop.id]);

    // Defaults on GET /organization
    const initialOrg = (await get('/organization')).data;
    expect(initialOrg.gate).toEqual({
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      logRetentionMonths: 12,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    });

    // Manager without settings:update gets 403
    await patch(
      '/organization',
      {
        gate: {
          walkInGuardWaitMinutes: 2,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      },
      403,
      manager,
    );

    // Bad values & wrong types (never coerced) -> 422
    const badPayloads = [
      {
        walkInGuardWaitMinutes: 0,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 16,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 2.5,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: '5',
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: 'true',
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: 'http://bad.example.com',
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      }, // missing privacyPolicyUrl
    ];
    for (const gate of badPayloads) {
      await patch('/organization', { gate }, 422, owner);
    }

    // With default 3 minutes, walk-in asked 2 minutes ago is TOO_EARLY ("Wait 3 minutes...")
    const wDefault = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Default Wait Guest' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: wDefault.id },
      data: { askedAt: new Date(Date.now() - 2 * 60 * 1000) },
    });
    const earlyDefault = await post(
      `/gate/walk-ins/${wDefault.id}/decide`,
      { admit: true },
      409,
      guard,
    );
    expect(earlyDefault.error.code).toBe('TOO_EARLY');
    expect(earlyDefault.error.message).toContain('Wait 3 minutes');

    // Owner saves all gate settings -> audited & read back
    const saved = (
      await patch('/organization', {
        gate: {
          walkInGuardWaitMinutes: 1,
          exportReasonRequired: true,
          privacyPolicyUrl: 'https://kilimani.co.ke/privacy',
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      })
    ).data;
    expect(saved.gate).toEqual({
      walkInGuardWaitMinutes: 1,
      exportReasonRequired: true,
      privacyPolicyUrl: 'https://kilimani.co.ke/privacy',
      logRetentionMonths: 12,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    });

    const orgAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'organization.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect((orgAudit?.after as any)?.gate).toEqual({
      walkInGuardWaitMinutes: 1,
      exportReasonRequired: true,
      privacyPolicyUrl: 'https://kilimani.co.ke/privacy',
      logRetentionMonths: 12,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    });

    // Test 8: With 1-minute wait, walk-in asked 50s ago shows ~10s left (±2) and gets 409 TOO_EARLY ("Wait 1 minute...")
    const wOneMin = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Short Wait Guest' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: wOneMin.id },
      data: { askedAt: new Date(Date.now() - 50 * 1000) },
    });

    const gateList50s = (await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard))
      .data as any[];
    const item50s = gateList50s.find((w) => w.id === wOneMin.id);
    expect(item50s.secondsUntilGuardCanDecide).toBeGreaterThanOrEqual(8);
    expect(item50s.secondsUntilGuardCanDecide).toBeLessThanOrEqual(12);
    expect(item50s.canGuardDecide).toBe(false);

    const early1m = await post(`/gate/walk-ins/${wOneMin.id}/decide`, { admit: true }, 409, guard);
    expect(early1m.error.code).toBe('TOO_EARLY');
    expect(early1m.error.message).toContain('Wait 1 minute ');

    // Asked 61s ago -> guard can decide now (200)
    await t.prisma.walkIn.update({
      where: { id: wOneMin.id },
      data: { askedAt: new Date(Date.now() - 61 * 1000) },
    });
    const decided = (await post(`/gate/walk-ins/${wOneMin.id}/decide`, { admit: true }, 200, guard))
      .data;
    expect(decided.status).toBe('GUARD_ADMITTED');
  });

  // ── Test 9, 10, 11: Export reason, privacy link on pass page, office-made pass notification ──

  it('enforces export reason, exposes privacyPolicyUrl on public pass, and notifies resident of office-made passes', async () => {
    const { prop, unit1 } = await seedProperty('Sunrise Court', 'SUN');
    const resident = await createResidentSession(unit1.id, 'Amina');
    const manager = await addUserWithRole(await roleId(t, owner, 'MANAGER'), [prop.id]);
    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Test 9 (exportReasonRequired = false): CSV works without reason, and with reason records it trimmed
    await t
      .http()
      .get(`/api/v1/gate/reports/log?from=${today}&to=${today}`)
      .set(auth(owner))
      .expect(200);
    await t
      .http()
      .get(
        `/api/v1/gate/reports/daily?from=${today}&to=${today}&format=csv&reason=${encodeURIComponent('  Board meeting  ')}`,
      )
      .set(auth(owner))
      .expect(200);

    const auditWithReason = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'gate_report.export' },
      orderBy: { createdAt: 'desc' },
    });
    expect((auditWithReason?.after as any)?.reason).toBe('Board meeting');

    // Switch exportReasonRequired ON and set privacyPolicyUrl
    await patch('/organization', {
      gate: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://sunrise.co.ke/privacy',
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
    });

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    // JSON views still work with no reason
    await get(`/gate/reports/daily?from=${today}&to=${today}`, 200);
    await get(
      `/gate/reports/inside-at?propertyId=${prop.id}&at=${encodeURIComponent(pastIso)}`,
      200,
    );

    // CSV without reason or with spaces-only reason -> 422 on reason
    const noReasonLog = check(
      await t.http().get(`/api/v1/gate/reports/log?from=${today}&to=${today}`).set(auth(owner)),
      422,
    );
    expect(noReasonLog.error.details).toEqual([
      { field: 'reason', message: 'Enter a reason for this export.' },
    ]);

    await t
      .http()
      .get(
        `/api/v1/gate/reports/daily?from=${today}&to=${today}&format=csv&reason=${encodeURIComponent('   ')}`,
      )
      .set(auth(owner))
      .expect(422);

    await t
      .http()
      .get(
        `/api/v1/gate/reports/inside-at?propertyId=${prop.id}&at=${encodeURIComponent(pastIso)}&format=csv`,
      )
      .set(auth(owner))
      .expect(422);

    // CSV with reason succeeds and saves trimmed reason in audit
    await t
      .http()
      .get(
        `/api/v1/gate/reports/log?from=${today}&to=${today}&reason=${encodeURIComponent('  Incident #12  ')}`,
      )
      .set(auth(owner))
      .expect(200);
    const requiredAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'gate_report.export' },
      orderBy: { createdAt: 'desc' },
    });
    expect((requiredAudit?.after as any)?.reason).toBe('Incident #12');

    // Test 10 & 11: Resident-created pass sends NO VISITOR_PASS_BY_OFFICE notification; public pass has privacyPolicyUrl
    const resPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        { visitorName: 'My Friend', visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        resident.session,
      )
    ).data;
    const token = resPass.passUrl.split('/v/')[1];
    const pubWithLink = check(
      await t.http().get(`/api/v1/public/visitor-passes/${token}`),
      200,
    ).data;
    expect(pubWithLink.privacyPolicyUrl).toBe('https://sunrise.co.ke/privacy');

    // Clear privacyPolicyUrl -> public pass returns null
    await patch('/organization', {
      gate: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
    });
    const pubCleared = check(
      await t.http().get(`/api/v1/public/visitor-passes/${token}`),
      200,
    ).data;
    expect(pubCleared.privacyPolicyUrl).toBeNull();

    // No VISITOR_PASS_BY_OFFICE notification for resident-created pass
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'VISITOR_PASS_BY_OFFICE' } }),
    ).toBe(0);

    // Staff creates repeating pass -> 1 VISITOR_PASS_BY_OFFICE notification with schedule
    await post(
      '/visitor-passes',
      {
        unitId: unit1.id,
        tenantId: resident.tenant.id,
        visitorName: 'House Help',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: addDays(today, 30),
        repeat: { days: [1, 2, 3, 4, 5], from: openWin.from, to: openWin.to },
      },
      201,
      manager,
    );

    const officeNotifs = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'VISITOR_PASS_BY_OFFICE' },
    });
    expect(officeNotifs).toHaveLength(1);
    expect(officeNotifs[0]!.title).toBe('The office made a visitor pass for you');
    expect(officeNotifs[0]!.body).toContain('House Help');
    expect(officeNotifs[0]!.body).toContain(
      formatRepeatSchedule(
        [1, 2, 3, 4, 5],
        Number(openWin.from.slice(0, 2)) * 60 + Number(openWin.from.slice(3, 5)),
        openWin.to === '24:00'
          ? 1440
          : Number(openWin.to.slice(0, 2)) * 60 + Number(openWin.to.slice(3, 5)),
      ),
    );
    expect(officeNotifs[0]!.body).toContain('You can cancel it in Visitors.');
    expect(officeNotifs[0]!.actionUrl).toBe('/tenant/visitors');
  });

  // ── Fixed after review (Claude): cases the first build left untested ──

  it('masks walk-in gate events, keeps only open walk-ins on the gate screen, and uses the wait on create', async () => {
    const { prop, unit1 } = await seedProperty('Lavington Gardens', 'LAV');
    const resident = await createResidentSession(unit1.id, 'Wanjiku');
    const guard = await addUserWithRole(await roleId(t, owner, 'GUARD'), [prop.id]);
    const walkInPhone = '+254711222333';

    // A walk-in let in by the resident and entered: its gate event is masked for the guard,
    // whole for the owner, and it leaves the gate screen.
    const entered = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop.id,
          unitId: unit1.id,
          visitorName: 'Entered Visitor',
          visitorPhone: walkInPhone,
        },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${entered.id}/approve`,
      {},
      200,
      resident.session,
    );
    await post(`/gate/walk-ins/${entered.id}/entry`, {}, 200, guard);

    const guardEvents = (await get(`/gate-events?propertyId=${prop.id}`, 200, guard)).data as any[];
    expect(guardEvents.find((e) => e.walkInId === entered.id).visitorPhone).toBe('••••333');
    const ownerEvents = (await get(`/gate-events?propertyId=${prop.id}`)).data as any[];
    expect(ownerEvents.find((e) => e.walkInId === entered.id).visitorPhone).toBe(walkInPhone);

    // A walk-in the guard let in after the wait, not yet entered, stays on the gate screen.
    const admitted = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Admitted Visitor' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: admitted.id },
      data: { askedAt: new Date(Date.now() - 5 * 60 * 1000) },
    });
    await post(`/gate/walk-ins/${admitted.id}/decide`, { admit: true }, 200, guard);

    const gateIds = (
      (await get(`/gate/walk-ins?propertyId=${prop.id}`, 200, guard)).data as any[]
    ).map((w) => w.id);
    expect(gateIds).toContain(admitted.id);
    expect(gateIds).not.toContain(entered.id);

    // The create response counts down from the organisation's wait (1 minute here).
    await patch('/organization', {
      gate: {
        walkInGuardWaitMinutes: 1,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
    });
    const fresh = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Fresh Visitor' },
        201,
        guard,
      )
    ).data;
    expect(fresh.secondsUntilGuardCanDecide).toBeGreaterThanOrEqual(58);
    expect(fresh.secondsUntilGuardCanDecide).toBeLessThanOrEqual(60);
  });
});

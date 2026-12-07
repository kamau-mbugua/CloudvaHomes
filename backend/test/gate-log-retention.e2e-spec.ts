import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { formatMinute, nairobiNowParts } from '../src/modules/gate/gate.rules.js';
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
const JOB_SECRET = 'gate-log-purge-test-secret-0123456789abcdef';

type Res = { status: number; body: any };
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

describe('Gate log retention and nightly purge (phase 27, slice 6, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let prevSecret: string | undefined;
  let seq = 0;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);

  const runPurge = async (now: Date, status = 200) =>
    check(
      await t
        .http()
        .post('/api/v1/internal/jobs/gate-log-purge')
        .set('Authorization', `Bearer ${JOB_SECRET}`)
        .send({ now: now.toISOString() }),
      status,
    );

  const nextPhone = () => {
    seq++;
    return `+254744${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `gateret-${seq}@example.invalid`;
  };

  async function seedPropertyFor(s: Session, name: string, code: string) {
    const prop = (
      await post('/properties', { name, code, mode: 'ESTATE', visitorPassesEnabled: true }, 201, s)
    ).data;
    await post(
      '/units/bulk',
      { propertyId: prop.id, numbers: ['A1', 'A2'], rentAmount: KES(30_000) },
      201,
      s,
    );
    const units = (await get(`/units?propertyId=${prop.id}`, 200, s)).data as any[];
    return { prop, unit1: units[0] };
  }

  async function createResidentFor(s: Session, unitId: string, firstName: string) {
    const phone = nextPhone();
    const tenant = (
      await post('/tenants', { firstName, lastName: 'Resident', phone, email: nextEmail() }, 201, s)
    ).data;
    await post(
      '/tenancies',
      { unitId, tenantId: tenant.id, startDate: '2026-01-01', rentAmount: KES(30_000) },
      201,
      s,
    );
    await post(`/tenants/${tenant.id}/portal-access`, {}, 200, s);
    await t.http().post('/api/v1/auth/otp/request').send({ phone }).expect(202);
    const verify = check(
      await t
        .http()
        .post('/api/v1/auth/otp/verify')
        .send({ phone, code: lastCode(phone) }),
      200,
    ).data;
    const session: Session = { token: verify.accessToken, refreshCookie: null, body: verify };
    return { tenant, userId: verify.user.id as string, session };
  }

  async function addGuardFor(s: Session, targetOrgId: string, propId: string) {
    const rId = await roleId(t, s, 'GUARD');
    const email = nextEmail();
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(s))
      .send({ firstName: 'Gate', lastName: 'Guard', email, roleId: rId })
      .expect(201);
    const session = await acceptInvite(t, email);
    await t.prisma.membership.updateMany({
      where: { orgId: targetOrgId, userId: res.body.data.userId },
      data: { propertyIds: [propId] },
    });
    return session;
  }

  beforeAll(async () => {
    prevSecret = process.env.JOBS_SHARED_SECRET;
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
    if (prevSecret === undefined) delete process.env.JOBS_SHARED_SECRET;
    else process.env.JOBS_SHARED_SECRET = prevSecret;
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ owner, orgId } = await onboardOrg(t, admin, {
      name: 'Kilimani Estates',
      ownerEmail: 'owner@kilimani.invalid',
      ownerPhone: '+254700008800',
    }));
  });

  // ── Tests 5, 6, 7, 10, 11: Default 12m purge, cross-cutoff visit, recent-use pass, audit, idempotency, 401 ──

  it('purges records older than 12 months, keeps newer/cross-cutoff/recent-use records, audits counts only, and requires secret', async () => {
    // Test 11: 401 without secret
    check(await t.http().post('/api/v1/internal/jobs/gate-log-purge').send({}), 401);

    const { prop, unit1 } = await seedPropertyFor(owner, 'Sunrise Court', 'SUN');
    const resident = await createResidentFor(owner, unit1.id, 'Amina');
    const guard = await addGuardFor(owner, orgId, prop.id);

    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Purge "now" = 2028-06-15 01:50 Nairobi -> 12-month cutoff = 2027-06-15 00:00 Nairobi
    const purgeNow = new Date('2028-06-15T01:50:00+03:00');
    const oldAt = new Date('2027-05-10T10:00:00+03:00'); // 13 months before purgeNow
    const oldExitAt = new Date('2027-05-10T12:00:00+03:00');
    const newAt = new Date('2027-07-20T10:00:00+03:00'); // 11 months before purgeNow
    const newExitAt = new Date('2027-07-20T12:00:00+03:00');

    // 1. Old pass + ENTRY + EXIT -> all deleted
    const oldPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Old Pass Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resident.session,
      )
    ).data;
    const oldEntry = (await post(`/gate/passes/${oldPass.id}/entry`, {}, 200, guard)).data;
    const oldExit = (await post(`/gate/events/${oldEntry.id}/exit`, {}, 200, guard)).data;
    await t.prisma.visitorPass.update({
      where: { id: oldPass.id },
      data: { validFrom: parseDateOnly('2027-05-10'), validTo: parseDateOnly('2027-05-10') },
    });
    await t.prisma.gateEvent.update({ where: { id: oldEntry.id }, data: { at: oldAt } });
    await t.prisma.gateEvent.update({ where: { id: oldExit.id }, data: { at: oldExitAt } });

    // 2. Old walk-in with notice, ENTRY, EXIT -> all deleted
    const oldWalkIn = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Old WalkIn' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${oldWalkIn.id}/approve`,
      {},
      200,
      resident.session,
    );
    const oldWEntry = (await post(`/gate/walk-ins/${oldWalkIn.id}/entry`, {}, 200, guard)).data;
    const oldWExit = (await post(`/gate/events/${oldWEntry.id}/exit`, {}, 200, guard)).data;
    await t.prisma.walkIn.update({
      where: { id: oldWalkIn.id },
      data: { createdAt: oldAt, askedAt: oldAt },
    });
    await t.prisma.gateEvent.update({ where: { id: oldWEntry.id }, data: { at: oldAt } });
    await t.prisma.gateEvent.update({ where: { id: oldWExit.id }, data: { at: oldExitAt } });

    // 3. Old resident-turned-away walk-in with no events -> deleted
    const oldRejectedW = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Old Refused' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${oldRejectedW.id}/reject`,
      {},
      200,
      resident.session,
    );
    await t.prisma.walkIn.update({
      where: { id: oldRejectedW.id },
      data: { createdAt: oldAt, askedAt: oldAt },
    });

    // 3b. Newer resident-turned-away walk-in with no events -> stays
    const newRejectedW = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'New Refused' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/walk-ins/${newRejectedW.id}/reject`,
      {},
      200,
      resident.session,
    );
    await t.prisma.walkIn.update({
      where: { id: newRejectedW.id },
      data: { createdAt: newAt, askedAt: newAt },
    });

    // 3c. Old cancelled pass, never used -> deleted; newer unused pass -> stays
    const oldCancelledPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Old Cancelled',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resident.session,
      )
    ).data;
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes/${oldCancelledPass.id}/cancel`,
      {},
      200,
      resident.session,
    );
    const newUnusedPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        { visitorName: 'New Unused', visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        resident.session,
      )
    ).data;
    await t.prisma.visitorPass.update({
      where: { id: oldCancelledPass.id },
      data: { validFrom: parseDateOnly('2027-05-10'), validTo: parseDateOnly('2027-05-10') },
    });
    await t.prisma.visitorPass.update({
      where: { id: newUnusedPass.id },
      data: { validFrom: parseDateOnly('2027-07-20'), validTo: parseDateOnly('2027-07-20') },
    });

    // 4. Newer pass + ENTRY + EXIT -> stays
    const newPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'New Pass Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resident.session,
      )
    ).data;
    const newEntry = (await post(`/gate/passes/${newPass.id}/entry`, {}, 200, guard)).data;
    const newExit = (await post(`/gate/events/${newEntry.id}/exit`, {}, 200, guard)).data;
    await t.prisma.visitorPass.update({
      where: { id: newPass.id },
      data: { validFrom: parseDateOnly('2027-07-20'), validTo: parseDateOnly('2027-07-20') },
    });
    await t.prisma.gateEvent.update({ where: { id: newEntry.id }, data: { at: newAt } });
    await t.prisma.gateEvent.update({ where: { id: newExit.id }, data: { at: newExitAt } });

    // 5. Test 6: Visit across the cutoff (ENTRY before cutoff, EXIT after cutoff) -> both & pass stay
    const crossPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Cross Cutoff Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resident.session,
      )
    ).data;
    const crossEntry = (await post(`/gate/passes/${crossPass.id}/entry`, {}, 200, guard)).data;
    const crossExit = (await post(`/gate/events/${crossEntry.id}/exit`, {}, 200, guard)).data;
    await t.prisma.visitorPass.update({
      where: { id: crossPass.id },
      data: { validFrom: parseDateOnly('2027-06-14'), validTo: parseDateOnly('2027-06-14') },
    });
    await t.prisma.gateEvent.update({
      where: { id: crossEntry.id },
      data: { at: new Date('2027-06-14T23:00:00+03:00') },
    });
    await t.prisma.gateEvent.update({
      where: { id: crossExit.id },
      data: { at: new Date('2027-06-15T01:00:00+03:00') },
    });

    // 6. Test 7: Repeating pass with validTo before cutoff, one old event + one recent event -> pass & recent event stay, old event goes
    const repPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Repeating Worker',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: addDays(today, 30),
          maxEntries: 2,
          repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
        },
        201,
        resident.session,
      )
    ).data;
    const repOldEntry = (await post(`/gate/passes/${repPass.id}/entry`, {}, 200, guard)).data;
    const repNewEntry = (await post(`/gate/passes/${repPass.id}/entry`, {}, 200, guard)).data;
    await t.prisma.visitorPass.update({
      where: { id: repPass.id },
      data: { validFrom: parseDateOnly('2027-04-01'), validTo: parseDateOnly('2027-06-01') },
    });
    await t.prisma.gateEvent.update({ where: { id: repOldEntry.id }, data: { at: oldAt } });
    await t.prisma.gateEvent.update({ where: { id: repNewEntry.id }, data: { at: newAt } });

    // 7. Old gate notifications -> deleted; newer gate notification + old non-gate notification -> stay
    await t.prisma.userNotification.updateMany({
      where: { orgId },
      data: { createdAt: oldAt },
    });
    const recentGateNotif = await t.prisma.userNotification.create({
      data: {
        userId: resident.userId,
        orgId,
        kind: 'VISITOR_ARRIVED',
        title: 'Recent arrival',
        body: 'Recent visitor arrived',
        createdAt: newAt,
      },
    });
    const oldOtherNotif = await t.prisma.userNotification.create({
      data: {
        userId: resident.userId,
        orgId,
        kind: 'INVOICE_ISSUED',
        title: 'Old invoice',
        body: 'Invoice issued long ago',
        createdAt: oldAt,
      },
    });

    // Run purge!
    const res1 = (await runPurge(purgeNow)).data;
    expect(res1.organisations).toHaveLength(1);
    expect(res1.organisations[0]).toMatchObject({
      orgId,
      cutoffDay: '2027-06-15',
      exitEvents: 2, // oldExit + oldWExit
      entryEvents: 3, // oldEntry + oldWEntry + repOldEntry
      walkIns: 2, // oldWalkIn + oldRejectedW
      passes: 2, // oldPass + oldCancelledPass
    });
    expect(res1.organisations[0].notifications).toBeGreaterThanOrEqual(1);

    // Verify deleted rows are gone
    expect(await t.prisma.visitorPass.findUnique({ where: { id: oldPass.id } })).toBeNull();
    expect(
      await t.prisma.visitorPass.findUnique({ where: { id: oldCancelledPass.id } }),
    ).toBeNull();
    expect(await t.prisma.walkIn.findUnique({ where: { id: oldWalkIn.id } })).toBeNull();
    expect(await t.prisma.walkIn.findUnique({ where: { id: oldRejectedW.id } })).toBeNull();
    expect(await t.prisma.walkInNotice.count({ where: { walkInId: oldWalkIn.id } })).toBe(0);
    expect(await t.prisma.gateEvent.findUnique({ where: { id: repOldEntry.id } })).toBeNull();

    expect(
      await t.prisma.userNotification.count({
        where: {
          orgId,
          kind: { in: ['VISITOR_ARRIVED', 'WALK_IN_AT_GATE', 'WALK_IN_DECIDED'] },
          createdAt: { lt: new Date('2027-06-15T00:00:00+03:00') },
        },
      }),
    ).toBe(0);

    // Verify kept rows remain
    expect(await t.prisma.walkIn.findUnique({ where: { id: newRejectedW.id } })).not.toBeNull();
    expect(await t.prisma.visitorPass.findUnique({ where: { id: newPass.id } })).not.toBeNull();
    expect(
      await t.prisma.visitorPass.findUnique({ where: { id: newUnusedPass.id } }),
    ).not.toBeNull();
    expect(await t.prisma.visitorPass.findUnique({ where: { id: crossPass.id } })).not.toBeNull();
    expect(await t.prisma.gateEvent.findUnique({ where: { id: crossEntry.id } })).not.toBeNull();
    expect(await t.prisma.gateEvent.findUnique({ where: { id: crossExit.id } })).not.toBeNull();
    expect(await t.prisma.visitorPass.findUnique({ where: { id: repPass.id } })).not.toBeNull();
    expect(await t.prisma.gateEvent.findUnique({ where: { id: repNewEntry.id } })).not.toBeNull();
    expect(
      await t.prisma.userNotification.findUnique({ where: { id: recentGateNotif.id } }),
    ).not.toBeNull();
    expect(
      await t.prisma.userNotification.findUnique({ where: { id: oldOtherNotif.id } }),
    ).not.toBeNull();

    // Test 10: Audit row has counts + cutoffDay and no visitor names
    const audits1 = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'gate_log.purge' },
    });
    expect(audits1).toHaveLength(1);
    expect(audits1[0]).toMatchObject({
      entity: 'organization',
      entityId: orgId,
      orgId,
      actorId: null,
      after: {
        cutoffDay: '2027-06-15',
        exitEvents: 2,
        entryEvents: 3,
        walkIns: 2,
        passes: 2,
      },
    });
    expect(JSON.stringify(audits1[0].after)).not.toContain('Old Pass Guest');
    expect(JSON.stringify(audits1[0].after)).not.toContain('Old WalkIn');

    // Second run straight away deletes nothing and writes no audit row
    const res2 = (await runPurge(purgeNow)).data;
    expect(res2.organisations).toEqual([]);
    expect(await t.prisma.auditLog.count({ where: { orgId, action: 'gate_log.purge' } })).toBe(1);
  });

  // ── Tests 8, 9, 12: Keep everything (null), multi-org (6m vs 12m), and settings validation ──

  it('respects keep-everything (null), isolates organisations with different retentions, and validates logRetentionMonths', async () => {
    // Test 12: Settings — save 24, then null, reject 7 / "12" / missing
    const saved24 = (
      await patch('/organization', {
        gate: {
          walkInGuardWaitMinutes: 3,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: 24,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      })
    ).data;
    expect(saved24.gate.logRetentionMonths).toBe(24);

    const savedNull = (
      await patch('/organization', {
        gate: {
          walkInGuardWaitMinutes: 3,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: null,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      })
    ).data;
    expect(savedNull.gate.logRetentionMonths).toBeNull();
    expect((await get('/organization')).data.gate.logRetentionMonths).toBeNull();

    for (const bad of [
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 7,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
      {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      },
    ]) {
      await patch('/organization', { gate: bad }, 422, owner);
    }

    // Org 1 (owner): set to keep everything (null) -> loses nothing (Test 8)
    const { prop: prop1, unit1 } = await seedPropertyFor(owner, 'KeepAll Estate', 'KAE');
    const res1 = await createResidentFor(owner, unit1.id, 'Amina');
    const today = nairobiNowParts(new Date()).today;
    const pKeepAll = (
      await post(
        `/tenant/accounts/${res1.tenant.id}/visitor-passes`,
        {
          visitorName: 'Kept Forever',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        res1.session,
      )
    ).data;
    await t.prisma.visitorPass.update({
      where: { id: pKeepAll.id },
      data: { validFrom: parseDateOnly('2025-01-01'), validTo: parseDateOnly('2025-01-01') },
    });

    // Org 2: 6 months retention
    const org2 = await onboardOrg(t, admin, {
      name: 'Six Month Estates',
      ownerEmail: 'owner2@sixmonth.invalid',
      ownerPhone: '+254700008802',
    });
    await patch(
      '/organization',
      {
        gate: {
          walkInGuardWaitMinutes: 3,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: 6,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      },
      200,
      org2.owner,
    );
    const { unit1: unit2 } = await seedPropertyFor(org2.owner, 'SixM Court', 'SXM');
    const res2 = await createResidentFor(org2.owner, unit2.id, 'Brian');
    const pOrg2_8m = (
      await post(
        `/tenant/accounts/${res2.tenant.id}/visitor-passes`,
        { visitorName: 'Org2 8m Old', visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        res2.session,
      )
    ).data;
    await t.prisma.visitorPass.update({
      where: { id: pOrg2_8m.id },
      data: { validFrom: parseDateOnly('2027-04-10'), validTo: parseDateOnly('2027-04-10') },
    });

    // Org 3: default 12 months retention
    const org3 = await onboardOrg(t, admin, {
      name: 'Twelve Month Estates',
      ownerEmail: 'owner3@twelvemonth.invalid',
      ownerPhone: '+254700008803',
    });
    const { prop: prop3, unit1: unit3 } = await seedPropertyFor(org3.owner, 'TwelveM Court', 'TWM');
    const res3 = await createResidentFor(org3.owner, unit3.id, 'Carol');
    const guard3 = await addGuardFor(org3.owner, org3.orgId, prop3.id);
    const pOrg3_8m = (
      await post(
        `/tenant/accounts/${res3.tenant.id}/visitor-passes`,
        { visitorName: 'Org3 8m Old', visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        res3.session,
      )
    ).data;
    // Org 3's 8-month-old records of every kind must survive Org 2's 6-month purge:
    // a pass with ENTRY + EXIT, an admitted walk-in still inside (ENTRY, no EXIT), a turned-away
    // walk-in with no events, and a gate notification.
    const org3Entry = (await post(`/gate/passes/${pOrg3_8m.id}/entry`, {}, 200, guard3)).data;
    const org3Exit = (await post(`/gate/events/${org3Entry.id}/exit`, {}, 200, guard3)).data;
    const org3Inside = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop3.id, unitId: unit3.id, visitorName: 'Org3 Inside' },
        201,
        guard3,
      )
    ).data;
    await post(
      `/tenant/accounts/${res3.tenant.id}/walk-ins/${org3Inside.id}/approve`,
      {},
      200,
      res3.session,
    );
    const org3InsideEntry = (await post(`/gate/walk-ins/${org3Inside.id}/entry`, {}, 200, guard3))
      .data;
    const org3Refused = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop3.id, unitId: unit3.id, visitorName: 'Org3 Refused' },
        201,
        guard3,
      )
    ).data;
    await post(
      `/tenant/accounts/${res3.tenant.id}/walk-ins/${org3Refused.id}/reject`,
      {},
      200,
      res3.session,
    );
    const org3Old = new Date('2027-04-10T10:00:00+03:00');
    await t.prisma.visitorPass.update({
      where: { id: pOrg3_8m.id },
      data: { validFrom: parseDateOnly('2027-04-10'), validTo: parseDateOnly('2027-04-10') },
    });
    await t.prisma.gateEvent.updateMany({ where: { orgId: org3.orgId }, data: { at: org3Old } });
    await t.prisma.walkIn.updateMany({
      where: { orgId: org3.orgId },
      data: { createdAt: org3Old, askedAt: org3Old },
    });
    // The walk-in flow's own notices were created today, before Org 3's 12-month cutoff.
    await t.prisma.userNotification.updateMany({
      where: { orgId: org3.orgId },
      data: { createdAt: org3Old },
    });
    const org3Notice = await t.prisma.userNotification.create({
      data: {
        userId: res3.userId,
        orgId: org3.orgId,
        kind: 'VISITOR_ARRIVED',
        title: 'Visitor arrived',
        body: 'Org3 8m Old arrived',
        createdAt: org3Old,
      },
    });

    // Purge as of 2027-12-15:
    // - Org 1 (null): untouched
    // - Org 2 (6m, cutoff 2027-06-15): 2027-04-10 pass deleted!
    // - Org 3 (12m, cutoff 2026-12-15): 2027-04-10 pass kept!
    const purgeRes = (await runPurge(new Date('2027-12-15T01:50:00+03:00'))).data;
    expect(purgeRes.organisations).toHaveLength(1);
    expect(purgeRes.organisations[0].orgId).toBe(org2.orgId);
    expect(purgeRes.organisations[0].passes).toBe(1);

    expect(await t.prisma.visitorPass.findUnique({ where: { id: pKeepAll.id } })).not.toBeNull();
    expect(await t.prisma.visitorPass.findUnique({ where: { id: pOrg2_8m.id } })).toBeNull();
    expect(await t.prisma.visitorPass.findUnique({ where: { id: pOrg3_8m.id } })).not.toBeNull();
    for (const id of [org3Entry.id, org3Exit.id, org3InsideEntry.id]) {
      expect(await t.prisma.gateEvent.findUnique({ where: { id } })).not.toBeNull();
    }
    for (const id of [org3Inside.id, org3Refused.id]) {
      expect(await t.prisma.walkIn.findUnique({ where: { id } })).not.toBeNull();
    }
    expect(
      await t.prisma.userNotification.findUnique({ where: { id: org3Notice.id } }),
    ).not.toBeNull();
    expect(prop1.id).toBeTruthy();
  });
});

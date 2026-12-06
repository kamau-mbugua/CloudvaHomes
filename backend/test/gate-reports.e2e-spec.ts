import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { GateReportsService } from '../src/modules/gate/gate-reports.service.js';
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

type Res = { status: number; body: any; text: string; headers: Record<string, string> };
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

describe('Gate reports and CSV export (phase 27, slice 4, e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let seq = 0;

  const get = async (path: string, status = 200, s: Session = owner) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (path: string, body: object = {}, status = 200, s: Session = owner) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);

  const nextPhone = () => {
    seq++;
    return `+254788${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `gaterep-${seq}@example.invalid`;
  };

  async function seedProperty(name: string, code: string, visitorPassesEnabled = true) {
    const prop = (
      await post('/properties', { name, code, mode: 'ESTATE', visitorPassesEnabled }, 201)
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

  async function addRoleUser(
    systemKey: 'MANAGER' | 'CARETAKER' | 'ACCOUNTANT' | 'GUARD',
    propertyIds: string[] = [],
  ): Promise<Session & { userId: string }> {
    const rId = await roleId(t, owner, systemKey);
    const email = nextEmail();
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .send({ firstName: systemKey, lastName: 'Staff', email, roleId: rId })
      .expect(201);
    const session = await acceptInvite(t, email);
    if (propertyIds.length > 0) {
      await t.prisma.membership.updateMany({
        where: { orgId, userId: res.body.data.userId },
        data: { propertyIds },
      });
    }
    return { ...session, userId: res.body.data.userId };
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
      ownerPhone: '+254700006600',
    }));
  });

  // ── Test 5: Inside at ──

  it('reports who was inside at a past moment (JSON + CSV), older un-exited count, and rejects future or naive timestamps', async () => {
    const { prop, unit1 } = await seedProperty('Sunrise Court', 'SUN');
    const resident = await createResidentSession(unit1.id, 'Amina');
    const guard = await addRoleUser('GUARD', [prop.id]);
    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Choose a past moment `at` = 2 hours ago (always in the past)
    const atDate = new Date(Date.now() - 2 * 60 * 60 * 1000);
    atDate.setMilliseconds(0);
    const atIso = atDate.toISOString();

    // 1. One-off pass: entered 1h before `at`, no exit -> IN
    const p1 = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'OneOff Inside',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 3,
        },
        201,
        resident.session,
      )
    ).data;
    const e1 = (await post(`/gate/passes/${p1.id}/entry`, { plate: 'KDA 111A' }, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: e1.id },
      data: { at: new Date(atDate.getTime() - 60 * 60 * 1000) },
    });

    // 2. Repeating pass: entered 30m before `at`, exited 30m AFTER `at` -> IN with leftAt
    const p2 = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Repeating LeftLater',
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
    const e2 = (await post(`/gate/passes/${p2.id}/entry`, {}, 200, guard)).data;
    const x2 = (await post(`/gate/events/${e2.id}/exit`, {}, 200, guard)).data;
    const leftLaterAt = new Date(atDate.getTime() + 30 * 60 * 1000);
    await t.prisma.gateEvent.update({
      where: { id: e2.id },
      data: { at: new Date(atDate.getTime() - 30 * 60 * 1000) },
    });
    await t.prisma.gateEvent.update({ where: { id: x2.id }, data: { at: leftLaterAt } });

    // 3. Walk-in admitted by Guard: entered 20m before `at`, no exit -> IN with residentName "Guard"
    const w1 = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'WalkIn GuardAdmit' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: w1.id },
      data: { askedAt: new Date(Date.now() - 10 * 60 * 1000) },
    });
    await post(`/gate/walk-ins/${w1.id}/decide`, { admit: true }, 200, guard);
    const ew1 = (await post(`/gate/walk-ins/${w1.id}/entry`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: ew1.id },
      data: { at: new Date(atDate.getTime() - 20 * 60 * 1000) },
    });

    // 4. Exited BEFORE `at` -> OUT
    const eLeftBefore = (await post(`/gate/passes/${p1.id}/entry`, {}, 200, guard)).data;
    const xLeftBefore = (await post(`/gate/events/${eLeftBefore.id}/exit`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: eLeftBefore.id },
      data: { at: new Date(atDate.getTime() - 3 * 60 * 60 * 1000) },
    });
    await t.prisma.gateEvent.update({
      where: { id: xLeftBefore.id },
      data: { at: new Date(atDate.getTime() - 10 * 60 * 1000) },
    });

    // 5. Entered 26h before `at` with no exit -> NOT listed, counted in notMarkedOutOlder
    const eOld = (await post(`/gate/passes/${p1.id}/entry`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: eOld.id },
      data: { at: new Date(atDate.getTime() - 26 * 60 * 60 * 1000) },
    });

    // 6. Boundaries: an entry exactly 24h before `at` (no exit) and one exactly at `at` are
    //    listed; an exit exactly at `at` means out.
    const boundaryEntry = async (visitorName: string, entryAt: Date, exitAt?: Date) => {
      const pass = (
        await post(
          `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
          { visitorName, visitorPhone: nextPhone(), validFrom: today, validTo: today },
          201,
          resident.session,
        )
      ).data;
      const entry = (await post(`/gate/passes/${pass.id}/entry`, {}, 200, guard)).data;
      if (exitAt) {
        const exit = (await post(`/gate/events/${entry.id}/exit`, {}, 200, guard)).data;
        await t.prisma.gateEvent.update({ where: { id: exit.id }, data: { at: exitAt } });
      }
      await t.prisma.gateEvent.update({ where: { id: entry.id }, data: { at: entryAt } });
    };
    await boundaryEntry('Boundary Exact24h', new Date(atDate.getTime() - 24 * 60 * 60 * 1000));
    await boundaryEntry('Boundary AtMoment', atDate);
    await boundaryEntry(
      'Boundary ExitAtMoment',
      new Date(atDate.getTime() - 50 * 60 * 1000),
      atDate,
    );

    const res = (
      await get(`/gate/reports/inside-at?propertyId=${prop.id}&at=${encodeURIComponent(atIso)}`)
    ).data;
    expect(res.notMarkedOutOlder).toBe(1);
    expect(res.rows.map((r: any) => r.visitorName)).toEqual([
      'Boundary Exact24h',
      'OneOff Inside',
      'Repeating LeftLater',
      'WalkIn GuardAdmit',
      'Boundary AtMoment',
    ]);
    expect(res.rows[1]).toMatchObject({
      source: 'ONE_OFF_PASS',
      plate: 'KDA 111A',
      leftAt: null,
      residentName: 'Amina Resident',
    });
    expect(res.rows[2]).toMatchObject({
      source: 'REPEATING_PASS',
      leftAt: leftLaterAt.toISOString(),
    });
    expect(res.rows[3]).toMatchObject({
      source: 'WALK_IN',
      residentName: 'Guard',
    });

    // JSON view is NOT audited
    const auditBefore = await t.prisma.auditLog.count({
      where: { orgId, action: 'gate_report.export' },
    });
    expect(auditBefore).toBe(0);

    // CSV download IS audited
    const csvRes = await t
      .http()
      .get(
        `/api/v1/gate/reports/inside-at?propertyId=${prop.id}&at=${encodeURIComponent(atIso)}&format=csv`,
      )
      .set(auth(owner))
      .expect(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('OneOff Inside');
    expect(csvRes.text).toContain('Repeating LeftLater');
    expect(csvRes.text).toContain('WalkIn GuardAdmit');

    const auditAfter = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'gate_report.export' },
    });
    expect(auditAfter).toMatchObject({
      entity: 'organization',
      entityId: orgId,
      after: { report: 'inside_at', propertyId: prop.id, rowCount: 5 },
    });

    // Future `at` -> 422
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await get(
      `/gate/reports/inside-at?propertyId=${prop.id}&at=${encodeURIComponent(futureIso)}`,
      422,
    );

    // Naive timestamp (no offset or Z) -> 422
    await get(`/gate/reports/inside-at?propertyId=${prop.id}&at=2026-12-06T10:00:00`, 422);
  });

  // ── Test 6: Daily counts ──

  it('computes daily counts across two properties and three days, handles switched-off property history, and validates 92-day limit', async () => {
    const { prop: propA, unit1: unitA } = await seedProperty('Alpha Estate', 'ALP');
    const { prop: propB, unit1: unitB } = await seedProperty('Beta Estate', 'BET');
    const resA = await createResidentSession(unitA.id, 'Amina');
    const resB = await createResidentSession(unitB.id, 'Brian');
    const guard = await addRoleUser('GUARD', [propA.id, propB.id]);

    const nowParts = nairobiNowParts(new Date());
    const d3 = nowParts.today;
    const d2 = addDays(d3, -1);
    const d1 = addDays(d3, -2);
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Day 1 on propA: 1 one-off entry + 1 exit
    const pA = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        { visitorName: 'Guest A', visitorPhone: nextPhone(), validFrom: d3, validTo: d3 },
        201,
        resA.session,
      )
    ).data;
    const eA = (await post(`/gate/passes/${pA.id}/entry`, {}, 200, guard)).data;
    const xA = (await post(`/gate/events/${eA.id}/exit`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: eA.id },
      data: { at: new Date(`${d1}T09:00:00+03:00`) },
    });
    await t.prisma.gateEvent.update({
      where: { id: xA.id },
      data: { at: new Date(`${d1}T11:00:00+03:00`) },
    });

    // Day 2: empty for both properties!

    // Day 3 on propB: 1 repeating entry + 1 refused walk-in
    const pB = (
      await post(
        `/tenant/accounts/${resB.tenant.id}/visitor-passes`,
        {
          visitorName: 'Worker B',
          visitorPhone: nextPhone(),
          validFrom: d3,
          validTo: addDays(d3, 10),
          repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
        },
        201,
        resB.session,
      )
    ).data;
    const eB = (await post(`/gate/passes/${pB.id}/entry`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: eB.id },
      data: { at: new Date(`${d3}T10:00:00+03:00`) },
    });

    const wB = (
      await post(
        '/gate/walk-ins',
        { propertyId: propB.id, unitId: unitB.id, visitorName: 'Refused Guest' },
        201,
        guard,
      )
    ).data;
    await post(
      `/tenant/accounts/${resB.tenant.id}/walk-ins/${wB.id}/reject`,
      {},
      200,
      resB.session,
    );

    const daily = (await get(`/gate/reports/daily?from=${d1}&to=${d3}`)).data;
    // 3 days x 2 properties = 6 rows
    expect(daily.rows).toHaveLength(6);
    const findRow = (day: string, propId: string) =>
      daily.rows.find((r: any) => r.date === day && r.propertyId === propId);

    expect(findRow(d1, propA.id)).toMatchObject({
      entriesTotal: 1,
      entriesOneOff: 1,
      exits: 1,
      walkInsRecorded: 0,
      walkInsRefused: 0,
    });
    expect(findRow(d2, propA.id)).toMatchObject({ entriesTotal: 0, exits: 0 });
    expect(findRow(d2, propB.id)).toMatchObject({ entriesTotal: 0, exits: 0 });
    expect(findRow(d3, propB.id)).toMatchObject({
      entriesTotal: 1,
      entriesRepeating: 1,
      walkInsRecorded: 1,
      walkInsRefused: 1,
    });
    expect(daily.totals).toEqual({
      entriesTotal: 2,
      entriesOneOff: 1,
      entriesRepeating: 1,
      entriesWalkIn: 0,
      exits: 1,
      walkInsRecorded: 1,
      walkInsRefused: 1,
    });

    // CSV download + audit
    const csvRes = await t
      .http()
      .get(`/api/v1/gate/reports/daily?from=${d1}&to=${d3}&format=csv`)
      .set(auth(owner))
      .expect(200);
    expect(csvRes.text).toContain('Total,,2,1,1,0,1,1,1');

    // Switched-off property still reports its history when propertyId is explicitly given
    await t.prisma.property.update({
      where: { id: propA.id },
      data: { visitorPassesEnabled: false },
    });
    const hist = (await get(`/gate/reports/daily?from=${d1}&to=${d3}&propertyId=${propA.id}`)).data;
    expect(hist.totals.entriesTotal).toBe(1);
    // ...but drops out of the all-properties view
    const allOn = (await get(`/gate/reports/daily?from=${d1}&to=${d3}`)).data;
    expect(allOn.rows.map((r: any) => r.propertyId)).toEqual([propB.id, propB.id, propB.id]);

    // 93 inclusive days -> 422; to before from -> 422
    await get(`/gate/reports/daily?from=2026-01-01&to=2026-04-03`, 422);
    await get(`/gate/reports/daily?from=${d3}&to=${d1}`, 422);
  });

  // ── Test 7, 8, 9: Log export + inclusive row cap + access control + nothing deleted ──

  it('exports gate log CSV with formula guard, enforces inclusive row cap, enforces access control, and deletes nothing', async () => {
    const { prop: propA, unit1: unitA } = await seedProperty('Sunrise Court', 'SUN');
    const { prop: propB } = await seedProperty('Kilimani Plaza', 'KIL');
    const resA = await createResidentSession(unitA.id, 'Amina');

    const guard = await addRoleUser('GUARD', [propA.id]);
    const caretaker = await addRoleUser('CARETAKER', [propA.id]);
    const accountant = await addRoleUser('ACCOUNTANT', [propA.id]);
    const managerB = await addRoleUser('MANAGER', [propB.id]);

    const today = nairobiNowParts(new Date()).today;

    // Seed a pass with formula-like visitor name and 3 events (2 entries + 1 exit)
    const pass = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: '=cmd|calc',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 3,
        },
        201,
        resA.session,
      )
    ).data;
    const e1 = (await post(`/gate/passes/${pass.id}/entry`, { plate: 'KDA 100A' }, 200, guard))
      .data;
    const x1 = (await post(`/gate/events/${e1.id}/exit`, {}, 200, guard)).data;
    const e2 = (await post(`/gate/passes/${pass.id}/entry`, {}, 200, guard)).data;
    await t.prisma.gateEvent.update({
      where: { id: e1.id },
      data: { at: new Date(`${today}T08:00:00+03:00`) },
    });
    await t.prisma.gateEvent.update({
      where: { id: x1.id },
      data: { at: new Date(`${today}T09:00:00+03:00`) },
    });
    await t.prisma.gateEvent.update({
      where: { id: e2.id },
      data: { at: new Date(`${today}T10:00:00+03:00`) },
    });

    const countsBefore = {
      events: await t.prisma.gateEvent.count({ where: { orgId } }),
      passes: await t.prisma.visitorPass.count({ where: { orgId } }),
      walkIns: await t.prisma.walkIn.count({ where: { orgId } }),
    };

    // Test 7: Inclusive row cap (cap = 3: 3 rows -> 200, 4 rows -> 422 TOO_MANY_ROWS, no audit on refusal)
    const reportsSvc = t.app.get(GateReportsService);
    const originalCap = reportsSvc.maxLogRows;
    try {
      reportsSvc.maxLogRows = 3;

      // Exactly 3 rows -> 200
      const okCsv = await t
        .http()
        .get(`/api/v1/gate/reports/log?from=${today}&to=${today}&propertyId=${propA.id}`)
        .set(auth(owner))
        .expect(200);
      expect(okCsv.headers['content-disposition']).toContain(
        `gate-log-sun-${today}-to-${today}.csv`,
      );
      const lines = okCsv.text
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(lines).toHaveLength(4); // header + 3 rows
      expect(lines[0]).toBe(
        'Date and time (Nairobi),Event,Visitor,Phone,Plate,Property,Unit,Source,Resident or decider,Recorded by',
      );
      // Oldest first + formula guard
      expect(lines[1]).toContain(`${today} 08:00:00,Entry,'=cmd|calc`);
      expect(lines[2]).toContain(`${today} 09:00:00,Exit,'=cmd|calc`);
      expect(lines[3]).toContain(`${today} 10:00:00,Entry,'=cmd|calc`);

      const auditCountAfterOk = await t.prisma.auditLog.count({
        where: { orgId, action: 'gate_report.export' },
      });
      expect(auditCountAfterOk).toBe(1);
      expect(
        await t.prisma.auditLog.findFirst({ where: { orgId, action: 'gate_report.export' } }),
      ).toMatchObject({
        entity: 'organization',
        entityId: orgId,
        after: { report: 'log', from: today, to: today, propertyId: propA.id, rowCount: 3 },
      });

      // Add a 4th event -> exceeds cap 3 -> 422 TOO_MANY_ROWS, NO audit row written
      const x2 = (await post(`/gate/events/${e2.id}/exit`, {}, 200, guard)).data;
      await t.prisma.gateEvent.update({
        where: { id: x2.id },
        data: { at: new Date(`${today}T11:00:00+03:00`) },
      });

      const overRes = check(
        await t
          .http()
          .get(`/api/v1/gate/reports/log?from=${today}&to=${today}&propertyId=${propA.id}`)
          .set(auth(owner)),
        422,
      );
      expect(overRes.error.code).toBe('TOO_MANY_ROWS');
      expect(overRes.error.message).toBe('Pick fewer days or one property');

      const auditCountAfterRefusal = await t.prisma.auditLog.count({
        where: { orgId, action: 'gate_report.export' },
      });
      expect(auditCountAfterRefusal).toBe(1);
    } finally {
      reportsSvc.maxLogRows = originalCap;
    }

    // Test 8: Access control
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    for (const s of [guard, caretaker, accountant]) {
      await get(
        `/gate/reports/inside-at?propertyId=${propA.id}&at=${encodeURIComponent(pastIso)}`,
        403,
        s,
      );
      await get(`/gate/reports/daily?from=${today}&to=${today}`, 403, s);
      await get(`/gate/reports/log?from=${today}&to=${today}`, 403, s);
    }

    // Manager limited to propB -> 404 on propA, sees only propB in daily
    await get(
      `/gate/reports/inside-at?propertyId=${propA.id}&at=${encodeURIComponent(pastIso)}`,
      404,
      managerB,
    );
    await get(
      `/gate/reports/daily?from=${today}&to=${today}&propertyId=${propA.id}`,
      404,
      managerB,
    );
    await get(`/gate/reports/log?from=${today}&to=${today}&propertyId=${propA.id}`, 404, managerB);
    const mgrDaily = (await get(`/gate/reports/daily?from=${today}&to=${today}`, 200, managerB))
      .data;
    expect(mgrDaily.rows.every((r: any) => r.propertyId === propB.id)).toBe(true);
    // ...and their log export with no property picked holds none of propA's events
    const mgrLog = await t
      .http()
      .get(`/api/v1/gate/reports/log?from=${today}&to=${today}`)
      .set(auth(managerB))
      .expect(200);
    expect(mgrLog.text.replace(/^﻿/, '').trim().split('\r\n')).toHaveLength(1);

    // Host organisation has no gate:view -> 403
    const hostOrg = await onboardOrg(t, admin, {
      name: 'Nairobi Stays',
      kind: 'HOST',
      ownerEmail: 'host-rep@stays.invalid',
      ownerPhone: '+254700006699',
    });
    const hostManagerRole = await roleId(t, hostOrg.owner, 'MANAGER');
    const hostMgrEmail = nextEmail();
    await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(hostOrg.owner))
      .send({ firstName: 'Host', lastName: 'Mgr', email: hostMgrEmail, roleId: hostManagerRole })
      .expect(201);
    const hostMgr = await acceptInvite(t, hostMgrEmail);
    await get(`/gate/reports/daily?from=${today}&to=${today}`, 403, hostMgr);

    // Test 9: Nothing deleted (3 events before + 1 exit x2 added during test = 4 events; passes & walkIns unchanged)
    expect(await t.prisma.gateEvent.count({ where: { orgId } })).toBe(countsBefore.events + 1);
    expect(await t.prisma.visitorPass.count({ where: { orgId } })).toBe(countsBefore.passes);
    expect(await t.prisma.walkIn.count({ where: { orgId } })).toBe(countsBefore.walkIns);
  });
});

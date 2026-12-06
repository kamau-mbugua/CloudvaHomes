import { readFileSync } from 'node:fs';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { formatMinute, nairobiNowParts } from '../src/modules/gate/gate.rules.js';
import { outbox } from '../src/modules/notifications/senders.js';

function addDays(day: string, days: number): string {
  const d = parseDateOnly(day);
  return formatDateOnly(new Date(d.getTime() + days * 86_400_000));
}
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

const BACKFILL = new URL(
  '../prisma/migrations/20270115090000_repeating_visitor_passes/migration.sql',
  import.meta.url,
);
const KES = (major: number) => major * 100;

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

/** Window guaranteed to contain `minuteOfDay` (0..1439) and be >= 30 min within 00:00..24:00. */
function windowAroundNow(minuteOfDay: number): { from: string; to: string } {
  const start = Math.min(Math.max(0, minuteOfDay - 15), 1410);
  const end = Math.min(1440, start + 60);
  return { from: formatMinute(start), to: formatMinute(end) };
}

/** 60-minute window guaranteed NOT to contain `minuteOfDay` (0..1439). */
function windowOutsideNow(minuteOfDay: number): { from: string; to: string } {
  if (minuteOfDay >= 120) return { from: '00:00', to: '01:00' };
  return { from: '12:00', to: '13:00' };
}

describe('Repeating visitor passes (phase 27, slice 3, e2e)', () => {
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
    return `+254777${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `repeat-${seq}@example.invalid`;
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

  async function createResidentSession(
    unitId: string,
    firstName: string,
    kind: 'OCCUPANCY' | 'OWNERSHIP' = 'OCCUPANCY',
  ) {
    const phone = nextPhone();
    const tenant = (
      await post('/tenants', { firstName, lastName: 'Resident', phone, email: nextEmail() }, 201)
    ).data;
    let tenancyId: string;
    if (kind === 'OWNERSHIP') {
      const tc = await t.prisma.tenancy.create({
        data: {
          orgId,
          unitId,
          tenantId: tenant.id,
          kind: 'OWNERSHIP',
          status: 'ACTIVE',
          startDate: new Date('2026-01-01T00:00:00.000Z'),
          rentAmount: 0n,
          billingDay: 1,
        },
      });
      tenancyId = tc.id;
    } else {
      const tenancy = (
        await post(
          '/tenancies',
          { unitId, tenantId: tenant.id, startDate: '2026-01-01', rentAmount: KES(30_000) },
          201,
        )
      ).data;
      tenancyId = tenancy.id as string;
    }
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
    return { tenant, tenancyId, phone, session };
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
      ownerPhone: '+254700005500',
    }));
    // Give org SMS balance so visitor SMS sends cleanly
    await t.prisma.smsAccount.upsert({
      where: { orgId },
      create: { orgId, balance: 200 },
      update: { balance: 200 },
    });
  });

  // ── Test 6: Resident creates repeating pass, SMS, views, validation, 10-repeating cap ──

  it('lets a resident create a repeating pass, enforces validation and the 10-repeating unit cap', async () => {
    const { prop, unit1 } = await seedProperty('Sunrise Court', 'SUN');
    const resident = await createResidentSession(unit1.id, 'Amina');
    const resident2 = await createResidentSession(unit1.id, 'David', 'OWNERSHIP');
    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const end90 = addDays(today, 90);
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    outbox.length = 0;
    const visitorPhone = nextPhone();
    const created = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Grace Wanjiku',
          visitorPhone,
          validFrom: today,
          validTo: end90,
          maxEntries: 2,
          repeat: { days: [1, 2, 3, 4, 5], from: openWin.from, to: openWin.to },
        },
        201,
        resident.session,
      )
    ).data;

    expect(created.kind).toBe('REPEATING');
    expect(created.repeat).toMatchObject({
      days: [1, 2, 3, 4, 5],
      from: openWin.from,
      to: openWin.to,
      label: `Mon–Fri, ${openWin.from}–${openWin.to}`,
    });
    expect(created.entriesUsedToday).toBe(0);
    expect(created.entriesLeft).toBe(2);
    expect(created.state).toBe('VALID');
    expect(created.smsSent).toBe(true);

    // SMS contains schedule and never undefined
    const sms = outbox.find((m) => m.channel === 'sms' && m.to === visitorPhone);
    expect(sms).toBeDefined();
    expect(sms!.text).toContain(`Mon–Fri ${openWin.from}–${openWin.to} until`);
    expect(sms!.text).not.toContain('undefined');

    // Portal list shows schedule
    const portalList = (
      await get(`/tenant/accounts/${resident.tenant.id}/visitor-passes`, 200, resident.session)
    ).data as any[];
    expect(portalList[0].kind).toBe('REPEATING');
    expect(portalList[0].repeat.label).toBe(`Mon–Fri, ${openWin.from}–${openWin.to}`);
    expect(portalList[0].entriesUsedToday).toBe(0);

    // Staff list shows schedule
    const staffList = (await get(`/visitor-passes?propertyId=${prop.id}`)).data as any[];
    expect(staffList[0].kind).toBe('REPEATING');
    expect(staffList[0].repeat.label).toBe(`Mon–Fri, ${openWin.from}–${openWin.to}`);

    // Public pass page shows schedule and never visitorPhone
    const token = created.passUrl.split('/v/')[1];
    const pub = check(await t.http().get(`/api/v1/public/visitor-passes/${token}`), 200).data;
    expect(pub.valid).toBe(true);
    expect(pub.kind).toBe('REPEATING');
    expect(pub.repeat.label).toBe(`Mon–Fri, ${openWin.from}–${openWin.to}`);
    expect(pub.entriesUsedToday).toBe(0);
    expect(pub.visitorPhone).toBeUndefined();

    // Validation failures -> 422
    const baseBody = {
      visitorName: 'Bad Input',
      visitorPhone: nextPhone(),
      validFrom: today,
      validTo: end90,
      maxEntries: 1,
      repeat: { days: [1, 2], from: '07:00', to: '18:00' },
    };
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, repeat: { days: [], from: '07:00', to: '18:00' } },
      422,
      resident.session,
    );
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, repeat: { days: [1, 8], from: '07:00', to: '18:00' } },
      422,
      resident.session,
    );
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, repeat: { days: [1, 1], from: '07:00', to: '18:00' } },
      422,
      resident.session,
    );
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, repeat: { days: [1], from: '18:00', to: '07:00' } },
      422,
      resident.session,
    );
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, repeat: { days: [1], from: '10:00', to: '10:15' } },
      422,
      resident.session,
    );
    // 91-day span -> 422
    await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      { ...baseBody, validTo: addDays(today, 91) },
      422,
      resident.session,
    );

    // Create 9 more repeating passes on unit1 (total 10), then 11th -> 422 TOO_MANY_REPEATING
    for (let i = 0; i < 9; i++) {
      const r = i < 5 ? resident : resident2;
      await post(
        `/tenant/accounts/${r.tenant.id}/visitor-passes`,
        {
          visitorName: `Worker ${i}`,
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: addDays(today, 30),
          maxEntries: 1,
          repeat: { days: [1, 3, 5], from: '08:00', to: '17:00' },
        },
        201,
        r.session,
      );
    }

    const capErr = await post(
      `/tenant/accounts/${resident2.tenant.id}/visitor-passes`,
      {
        visitorName: 'Eleventh Worker',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: addDays(today, 30),
        maxEntries: 1,
        repeat: { days: [1], from: '08:00', to: '17:00' },
      },
      422,
      resident2.session,
    );
    expect(capErr.error.code).toBe('TOO_MANY_REPEATING');
  });

  // ── Test 7 & 8: Gate check/entry/exit, daily reset, outside hours, wrong day, concurrent guards ──

  it('enforces daily counts, yesterday reset, outside hours, wrong day, exit after window, and concurrent guards', async () => {
    const { prop, unit1 } = await seedProperty('Kilimani Heights', 'KIL');
    const resident = await createResidentSession(unit1.id, 'Amina');
    const guard1 = await addRoleUser('GUARD', [prop.id]);
    const guard2 = await addRoleUser('GUARD', [prop.id]);

    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const end30 = addDays(today, 30);
    const openWin = windowAroundNow(nowParts.minuteOfDay);
    const closedWin = windowOutsideNow(nowParts.minuteOfDay);
    const otherDay = (nowParts.weekday % 7) + 1;

    // 1. Valid repeating pass (maxEntries: 1 per day)
    const validPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Mary Njeri',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          maxEntries: 1,
          repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
        },
        201,
        resident.session,
      )
    ).data;

    const checkValid = (
      await post('/gate/check', { propertyId: prop.id, code: validPass.code }, 200, guard1)
    ).data;
    expect(checkValid.verdict).toBe('VALID');
    expect(checkValid.pass.repeat.label).toContain(openWin.from);
    expect(checkValid.pass.entriesUsedToday).toBe(0);

    // First entry succeeds
    const entry1 = (
      await post(`/gate/passes/${validPass.id}/entry`, { plate: 'KDA 123A' }, 200, guard1)
    ).data;
    expect(entry1.entriesUsed).toBe(1);
    expect(entry1.entriesUsedToday).toBe(1);

    // Second entry same day -> 409 USED_UP, and check shows USED_UP
    const checkUsed = (
      await post('/gate/check', { propertyId: prop.id, code: validPass.code }, 200, guard1)
    ).data;
    expect(checkUsed.verdict).toBe('USED_UP');

    const secondEntryErr = await post(`/gate/passes/${validPass.id}/entry`, {}, 409, guard1);
    expect(secondEntryErr.error.code).toBe('USED_UP');

    // Move entry1's `at` to yesterday (25 hours ago): today's count resets to 0!
    await t.prisma.gateEvent.update({
      where: { id: entry1.id },
      data: { at: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });

    const checkReset = (
      await post('/gate/check', { propertyId: prop.id, code: validPass.code }, 200, guard1)
    ).data;
    expect(checkReset.verdict).toBe('VALID');
    expect(checkReset.pass.entriesUsedToday).toBe(0);

    // Test 8: Two guards at once on the last entry of the day -> exactly one 200, one 409 USED_UP
    const [r1, r2] = await Promise.all([
      t
        .http()
        .post(`/api/v1/gate/passes/${validPass.id}/entry`)
        .set(auth(guard1))
        .send({ plate: 'KDB 111B' }),
      t
        .http()
        .post(`/api/v1/gate/passes/${validPass.id}/entry`)
        .set(auth(guard2))
        .send({ plate: 'KDB 222B' }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    const winner = r1.status === 200 ? r1 : r2;
    expect(loser.body.error.code).toBe('USED_UP');

    // Move pass's window outside now -> exit STILL works after window closes!
    const closedStartMin = Number(closedWin.from.slice(0, 2)) * 60;
    const closedEndMin = Number(closedWin.to.slice(0, 2)) * 60;
    await t.prisma.visitorPass.update({
      where: { id: validPass.id },
      data: { windowStartMinute: closedStartMin, windowEndMinute: closedEndMin },
    });
    const exitRes = (await post(`/gate/events/${winner.body.data.id}/exit`, {}, 200, guard1)).data;
    expect(exitRes.kind).toBe('EXIT');

    // 2. Outside-hours pass -> OUTSIDE_HOURS on check & 409 OUTSIDE_HOURS on entry
    const outsidePass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Water Delivery',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          maxEntries: 2,
          repeat: { days: [nowParts.weekday], from: closedWin.from, to: closedWin.to },
        },
        201,
        resident.session,
      )
    ).data;

    const checkOut = (
      await post('/gate/check', { propertyId: prop.id, code: outsidePass.code }, 200, guard1)
    ).data;
    expect(checkOut.verdict).toBe('OUTSIDE_HOURS');
    expect(checkOut.pass.repeat.label).toContain(`${closedWin.from}–${closedWin.to}`);
    const entryOutErr = await post(`/gate/passes/${outsidePass.id}/entry`, {}, 409, guard1);
    expect(entryOutErr.error.code).toBe('OUTSIDE_HOURS');

    // 3. Wrong-day pass -> NOT_TODAY on check & 409 NOT_TODAY on entry
    const wrongDayPass = (
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        {
          visitorName: 'Gardener',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          maxEntries: 1,
          repeat: { days: [otherDay], from: openWin.from, to: openWin.to },
        },
        201,
        resident.session,
      )
    ).data;

    const checkWrongDay = (
      await post('/gate/check', { propertyId: prop.id, code: wrongDayPass.code }, 200, guard1)
    ).data;
    expect(checkWrongDay.verdict).toBe('NOT_TODAY');
    const entryWrongDayErr = await post(`/gate/passes/${wrongDayPass.id}/entry`, {}, 409, guard1);
    expect(entryWrongDayErr.error.code).toBe('NOT_TODAY');
  });

  // ── Test 9, 10, 11, 12: Staff create, permissions, scope/switch 404, slice 1&2, audit, migration ──

  it('handles staff create, permissions, scope/switch 404s, slice 1 & 2, audit, and migration backfill', async () => {
    const { prop: propA, unit1: unitA, unit2: unitA2 } = await seedProperty('Sunrise Court', 'SUN');
    const { prop: propB } = await seedProperty('Kilimani Plaza', 'KIL');
    const { unit1: unitOff } = await seedProperty('No Gate Estate', 'NOG', false);

    const residentA = await createResidentSession(unitA.id, 'Amina');
    const residentA2 = await createResidentSession(unitA2.id, 'Brian');

    const managerA = await addRoleUser('MANAGER', [propA.id]);
    const managerB = await addRoleUser('MANAGER', [propB.id]);
    const caretaker = await addRoleUser('CARETAKER', [propA.id]);
    const accountant = await addRoleUser('ACCOUNTANT', [propA.id]);
    const guardA = await addRoleUser('GUARD', [propA.id]);

    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const end30 = addDays(today, 30);
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // Manager gets current residents of unitA (id & fullName only)
    const residents = (await get(`/gate/units/${unitA.id}/residents`, 200, managerA)).data as any[];
    expect(residents).toEqual([{ id: residentA.tenant.id, fullName: 'Amina Resident' }]);

    // Manager creates repeating pass for residentA
    const staffCreated = (
      await post(
        '/visitor-passes',
        {
          unitId: unitA.id,
          tenantId: residentA.tenant.id,
          visitorName: 'Nanny Jane',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          maxEntries: 2,
          repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
        },
        201,
        managerA,
      )
    ).data;
    expect(staffCreated.kind).toBe('REPEATING');
    expect(staffCreated.resident.id).toBe(residentA.tenant.id);

    // Resident sees it in portal and can cancel it
    const residentList = (
      await get(`/tenant/accounts/${residentA.tenant.id}/visitor-passes`, 200, residentA.session)
    ).data as any[];
    expect(residentList.some((p) => p.id === staffCreated.id)).toBe(true);

    // Entry + exit before cancel so audit captures create, entry, exit, cancel (Test 11)
    const entryRes = (
      await post(`/gate/passes/${staffCreated.id}/entry`, { plate: 'KDC 999Z' }, 200, guardA)
    ).data;
    await post(`/gate/events/${entryRes.id}/exit`, {}, 200, guardA);

    const cancelled = (
      await post(
        `/tenant/accounts/${residentA.tenant.id}/visitor-passes/${staffCreated.id}/cancel`,
        {},
        200,
        residentA.session,
      )
    ).data;
    expect(cancelled.status).toBe('CANCELLED');

    // Non-resident tenant of unitA -> 422
    await post(
      '/visitor-passes',
      {
        unitId: unitA.id,
        tenantId: residentA2.tenant.id,
        visitorName: 'Wrong Resident',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: end30,
        repeat: { days: [1], from: '07:00', to: '18:00' },
      },
      422,
      managerA,
    );

    // Caretaker, accountant, guard -> 403 on both staff routes
    for (const s of [caretaker, accountant, guardA]) {
      await get(`/gate/units/${unitA.id}/residents`, 403, s);
      await post(
        '/visitor-passes',
        {
          unitId: unitA.id,
          tenantId: residentA.tenant.id,
          visitorName: 'No Perm',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          repeat: { days: [1], from: '07:00', to: '18:00' },
        },
        403,
        s,
      );
    }

    // Manager limited to propB -> 404 on unitA (both routes)
    await get(`/gate/units/${unitA.id}/residents`, 404, managerB);
    await post(
      '/visitor-passes',
      {
        unitId: unitA.id,
        tenantId: residentA.tenant.id,
        visitorName: 'Out of Scope',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: end30,
        repeat: { days: [1], from: '07:00', to: '18:00' },
      },
      404,
      managerB,
    );

    // Property with visitorPassesEnabled = false -> 404 on both routes (Plan review #1)
    await get(`/gate/units/${unitOff.id}/residents`, 404, owner);
    await post(
      '/visitor-passes',
      {
        unitId: unitOff.id,
        tenantId: residentA.tenant.id,
        visitorName: 'Switch Off',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: end30,
        repeat: { days: [1], from: '07:00', to: '18:00' },
      },
      404,
      owner,
    );

    // Host organisation has no gate:manage anywhere
    const hostOrg = await onboardOrg(t, admin, {
      name: 'Nairobi Stays',
      kind: 'HOST',
      ownerEmail: 'host@stays.invalid',
      ownerPhone: '+254700005599',
    });
    const hostRoles = await t.prisma.role.findMany({ where: { orgId: hostOrg.orgId } });
    for (const r of hostRoles) {
      expect(r.permissions).not.toContain('gate:manage');
    }

    // Test 10: Slice 1 one-off pass (7-day limit, entries), RESIDENT_LEFT on repeating, and walk-in
    await post(
      `/tenant/accounts/${residentA.tenant.id}/visitor-passes`,
      {
        visitorName: 'Too Long One-Off',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: addDays(today, 8),
      },
      422,
      residentA.session,
    );
    const oneOff = (
      await post(
        `/tenant/accounts/${residentA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Day Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 1,
        },
        201,
        residentA.session,
      )
    ).data;
    expect(oneOff.kind).toBe('ONE_OFF');
    await post(`/gate/passes/${oneOff.id}/entry`, {}, 200, guardA);
    const oneOffUsed = await post(`/gate/passes/${oneOff.id}/entry`, {}, 409, guardA);
    expect(oneOffUsed.error.code).toBe('USED_UP');

    // Walk-in still works
    const walkIn = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unitA.id, visitorName: 'Walk In Guest' },
        201,
        guardA,
      )
    ).data;
    expect(walkIn.status).toBe('PENDING');

    // Repeating pass stops working (RESIDENT_LEFT) once resident moves out
    const repForMoveOut = (
      await post(
        '/visitor-passes',
        {
          unitId: unitA.id,
          tenantId: residentA.tenant.id,
          visitorName: 'Cleaner',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: end30,
          maxEntries: 1,
          repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
        },
        201,
        managerA,
      )
    ).data;

    await t.prisma.tenancy.update({
      where: { id: residentA.tenancyId },
      data: { status: 'ENDED', endDate: new Date() },
    });

    const checkLeft = (
      await post(
        '/gate/check',
        {
          propertyId: propA.id,
          code: (
            await get(
              `/tenant/accounts/${residentA.tenant.id}/visitor-passes`,
              200,
              residentA.session,
            )
          ).data.find((p: any) => p.id === repForMoveOut.id).code,
        },
        200,
        guardA,
      )
    ).data;
    expect(checkLeft.verdict).toBe('RESIDENT_LEFT');
    const entryLeft = await post(`/gate/passes/${repForMoveOut.id}/entry`, {}, 409, guardA);
    expect(entryLeft.error.code).toBe('RESIDENT_LEFT');

    // Test 11: Audit log has create (resident + staff), cancel, entry, exit
    const audits = await t.prisma.auditLog.findMany({
      where: {
        orgId,
        action: {
          in: ['visitor_pass.create', 'visitor_pass.cancel', 'gate_event.entry', 'gate_event.exit'],
        },
      },
    });
    expect(
      audits.some(
        (a) => a.action === 'visitor_pass.create' && (a.after as any)?.createdByStaff === true,
      ),
    ).toBe(true);
    expect(
      audits.some(
        (a) => a.action === 'visitor_pass.create' && (a.after as any)?.createdByStaff === false,
      ),
    ).toBe(true);
    expect(
      audits.some((a) => a.action === 'visitor_pass.cancel' && a.entityId === staffCreated.id),
    ).toBe(true);
    expect(
      audits.some(
        (a) =>
          a.action === 'gate_event.entry' && (a.after as any)?.visitorPassId === staffCreated.id,
      ),
    ).toBe(true);
    expect(
      audits.some(
        (a) =>
          a.action === 'gate_event.exit' && (a.after as any)?.visitorPassId === staffCreated.id,
      ),
    ).toBe(true);

    // Test 12: Migration check — DB default is ONE_OFF, DB check blocks invalid repeatDays, backfill roles
    const oneOffRow = await t.prisma.visitorPass.findUniqueOrThrow({ where: { id: oneOff.id } });
    expect(oneOffRow.kind).toBe('ONE_OFF');
    expect(oneOffRow.repeatDays).toEqual([]);
    expect(oneOffRow.windowStartMinute).toBeNull();
    expect(oneOffRow.windowEndMinute).toBeNull();

    // DB check constraint rejects invalid repeatDays [8]
    await expect(
      t.prisma.$executeRaw`
        UPDATE "visitor_passes"
           SET "repeatDays" = ARRAY[8]
         WHERE "id" = ${repForMoveOut.id}::uuid`,
    ).rejects.toThrow();

    // Verify role permissions via GET /roles: OWNER & MANAGER have gate:manage; ACCOUNTANT, CARETAKER, GUARD do not
    const orgRoles = (await get('/roles')).data as {
      systemKey: string | null;
      permissions: string[];
    }[];
    const byKey = new Map(orgRoles.map((r) => [r.systemKey, r.permissions]));
    expect(byKey.get('OWNER')).toContain('gate:manage');
    expect(byKey.get('MANAGER')).toContain('gate:manage');
    expect(byKey.get('ACCOUNTANT')).not.toContain('gate:manage');
    expect(byKey.get('CARETAKER')).not.toContain('gate:manage');
    expect(byKey.get('GUARD')).not.toContain('gate:manage');

    // The migration's backfill, run against roles as they were before this slice: only built-in
    // OWNER and MANAGER roles of landlord and agency organisations gain gate:manage, once.
    const allRoles = await t.prisma.role.findMany();
    for (const r of allRoles) {
      await t.prisma.role.update({
        where: { id: r.id },
        data: { permissions: r.permissions.filter((p) => p !== 'gate:manage') },
      });
    }
    const custom = await t.prisma.role.create({
      data: { orgId, name: 'Estate office', permissions: ['gate:view'] },
    });
    const sql = readFileSync(BACKFILL, 'utf8');
    const backfill = sql.slice(sql.indexOf('UPDATE "roles"'));
    await t.prisma.$executeRawUnsafe(backfill);
    await t.prisma.$executeRawUnsafe(backfill); // running twice adds nothing twice

    const afterRoles = await t.prisma.role.findMany({
      include: { organization: { select: { kind: true } } },
    });
    for (const r of afterRoles) {
      const count = r.permissions.filter((p) => p === 'gate:manage').length;
      const expected =
        r.organization.kind !== 'HOST' && (r.systemKey === 'OWNER' || r.systemKey === 'MANAGER')
          ? 1
          : 0;
      expect({ role: r.systemKey ?? r.name, kind: r.organization.kind, count }).toEqual({
        role: r.systemKey ?? r.name,
        kind: r.organization.kind,
        count: expected,
      });
    }
    expect(afterRoles.some((r) => r.id === custom.id)).toBe(true);
    expect(afterRoles.some((r) => r.organization.kind === 'HOST' && r.systemKey === 'OWNER')).toBe(
      true,
    );
  });

  it('keeps staff-made passes out of the resident daily cap and used repeating passes in the live cap', async () => {
    const { prop, unit1 } = await seedProperty('Cap Court', 'CAP');
    const resident = await createResidentSession(unit1.id, 'Wanjiru');
    const coOwner = await createResidentSession(unit1.id, 'Otieno', 'OWNERSHIP');
    const nowParts = nairobiNowParts(new Date());
    const today = nowParts.today;
    const openWin = windowAroundNow(nowParts.minuteOfDay);

    // A pass staff make for the resident doesn't use up the resident's 10 new passes today
    await post(
      '/visitor-passes',
      {
        unitId: unit1.id,
        tenantId: resident.tenant.id,
        visitorName: 'House Help',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: addDays(today, 30),
        repeat: { days: [nowParts.weekday], from: openWin.from, to: openWin.to },
      },
      201,
    );
    for (let i = 0; i < 10; i++) {
      await post(
        `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
        { visitorName: `Guest ${i}`, visitorPhone: nextPhone(), validFrom: today, validTo: today },
        201,
        resident.session,
      );
    }

    // A repeating pass whose lifetime entries reached maxEntries is still live: 1 staff-made +
    // 9 used repeating + 10 one-off + 10 seeded one-off = 30, so the next pass is refused
    const day = new Date(`${today}T00:00:00.000Z`);
    await t.prisma.visitorPass.createMany({
      data: Array.from({ length: 19 }, (_, i) => ({
        orgId,
        propertyId: prop.id,
        unitId: unit1.id,
        tenantId: resident.tenant.id,
        visitorName: `Seeded ${i}`,
        visitorPhone: '+254700000000',
        validFrom: day,
        validTo: i < 9 ? new Date(day.getTime() + 30 * 86_400_000) : day,
        ...(i < 9
          ? {
              kind: 'REPEATING' as const,
              repeatDays: [1, 2, 3, 4, 5, 6, 7],
              windowStartMinute: 0,
              windowEndMinute: 1440,
              entriesUsed: 1,
            }
          : {}),
        maxEntries: 1,
        codeHash: `cap-code-${i}`,
        codeEnc: new Uint8Array([1]),
        tokenHash: `cap-token-${i}`,
        tokenEnc: new Uint8Array([1]),
      })),
    });
    const capErr = await post(
      `/tenant/accounts/${coOwner.tenant.id}/visitor-passes`,
      { visitorName: 'One Too Many', visitorPhone: nextPhone(), validFrom: today, validTo: today },
      422,
      coOwner.session,
    );
    expect(capErr.error.code).toBe('PASS_LIMIT_REACHED');
  });
});

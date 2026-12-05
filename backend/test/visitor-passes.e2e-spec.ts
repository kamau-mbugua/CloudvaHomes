import { todayInNairobi } from '../src/modules/billing/billing-math.js';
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
  roleId,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function addDays(day: string, delta: number): string {
  const dt = new Date(
    Date.UTC(
      Number(day.slice(0, 4)),
      Number(day.slice(5, 7)) - 1,
      Number(day.slice(8, 10)) + delta,
    ),
  );
  return dt.toISOString().slice(0, 10);
}

describe('Visitor passes and gate screen (phase 27, slice 1, e2e)', () => {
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
    return `+254755${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `gate-${seq}@example.invalid`;
  };

  async function seedProperty(
    name: string,
    code: string,
    opts: { visitorPassesEnabled?: boolean; mode?: 'RENTAL' | 'ESTATE' } = {},
  ) {
    const prop = (
      await post(
        '/properties',
        {
          name,
          code,
          mode: opts.mode ?? 'RENTAL',
          visitorPassesEnabled: opts.visitorPassesEnabled ?? false,
        },
        201,
      )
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
    opts: { firstName: string; kind?: 'OCCUPANCY' | 'OWNERSHIP' },
  ) {
    const phone = nextPhone();
    const tenant = (
      await post(
        '/tenants',
        { firstName: opts.firstName, lastName: 'Resident', phone, email: nextEmail() },
        201,
      )
    ).data;
    if (opts.kind === 'OWNERSHIP') {
      await t.prisma.tenancy.create({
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
    } else {
      await post(
        '/tenancies',
        {
          unitId,
          tenantId: tenant.id,
          startDate: '2026-01-01',
          rentAmount: KES(30_000),
        },
        201,
      );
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
    const session: Session = {
      token: verify.accessToken,
      refreshCookie: null,
      body: verify,
    };
    return { tenant, phone, session };
  }

  async function addGuard(propertyIds: string[] = []): Promise<Session & { userId: string }> {
    const guardRoleId = await roleId(t, owner, 'GUARD');
    const email = nextEmail();
    const res = await t
      .http()
      .post('/api/v1/users/invitations')
      .set(auth(owner))
      .send({ firstName: 'Gate', lastName: 'Guard', email, roleId: guardRoleId })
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
      ownerPhone: '+254700003300',
    }));
  });

  // ── Test 7: Property switch & roles ──

  it('seeds Guard role with least privilege and blocks resident passes when property switch is off', async () => {
    const roles = (await get('/roles')).data as any[];
    const guardRole = roles.find((r) => r.systemKey === 'GUARD');
    expect(guardRole).toBeDefined();
    expect([...(guardRole.permissions as string[])].sort((a, b) => a.localeCompare(b))).toEqual([
      'gate:record',
      'gate:view',
      'properties:view',
    ]);

    const guard = await addGuard();
    await get('/tenants', 403, guard);
    await get('/invoices', 403, guard);
    await get('/maintenance-requests', 403, guard);

    const { unit1 } = await seedProperty('Closed Court', 'CLS', { visitorPassesEnabled: false });
    const resident = await createResidentSession(unit1.id, { firstName: 'Amina' });
    const today = todayInNairobi();

    const err = await post(
      `/tenant/accounts/${resident.tenant.id}/visitor-passes`,
      {
        visitorName: 'Peter Mwangi',
        visitorPhone: '0712345678',
        validFrom: today,
        validTo: today,
      },
      409,
      resident.session,
    );
    expect(err.error.code).toBe('VISITOR_PASSES_OFF');
  });

  // ── Test 8 & 9: Residents (tenant & estate owner), limits, SMS, cancel/resend, public pass page ──

  it('supports tenant & owner passes, enforces date/daily/resend/owner rules, and locks down public pass page', async () => {
    const { prop, unit1, unit2 } = await seedProperty('Sunrise Estate', 'SUN', {
      visitorPassesEnabled: true,
      mode: 'ESTATE',
    });
    const tenantRes = await createResidentSession(unit1.id, {
      firstName: 'Amina',
      kind: 'OCCUPANCY',
    });
    const ownerRes = await createResidentSession(unit1.id, {
      firstName: 'David',
      kind: 'OWNERSHIP',
    });
    const today = todayInNairobi();

    // Both tenant and estate owner can create a pass for unit1
    outbox.length = 0;
    const visitorPhone = nextPhone();
    const pass1 = (
      await post(
        `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
        {
          visitorName: 'Peter Mwangi',
          visitorPhone,
          validFrom: today,
          validTo: addDays(today, 2),
          maxEntries: 2,
        },
        201,
        tenantRes.session,
      )
    ).data;
    expect(pass1.code).toMatch(/^\d{6}$/);
    expect(pass1.smsSent).toBe(true);
    expect(pass1.state).toBe('VALID');

    const sms = outbox.find((m) => m.to === visitorPhone);
    expect(sms).toBeDefined();
    expect(sms!.text).toContain(pass1.code);
    expect(sms!.text).toContain('Pass:');
    expect(sms!.text).not.toContain('undefined');

    const ownerPass = (
      await post(
        `/tenant/accounts/${ownerRes.tenant.id}/visitor-passes`,
        {
          visitorName: 'Grace Njeri',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        ownerRes.session,
      )
    ).data;
    expect(ownerPass.property.id).toBe(prop.id);

    // Another unit is refused (404)
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        unitId: unit2.id,
        visitorName: 'Wrong Unit',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
      },
      404,
      tenantRes.session,
    );

    // Another resident on the same unit cannot cancel or resend pass1 (404)
    await post(
      `/tenant/accounts/${ownerRes.tenant.id}/visitor-passes/${pass1.id}/cancel`,
      {},
      404,
      ownerRes.session,
    );
    await post(
      `/tenant/accounts/${ownerRes.tenant.id}/visitor-passes/${pass1.id}/resend`,
      {},
      404,
      ownerRes.session,
    );

    // Date rules & maxEntries -> 422
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        visitorName: 'Past',
        visitorPhone: nextPhone(),
        validFrom: addDays(today, -1),
        validTo: today,
      },
      422,
      tenantRes.session,
    );
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        visitorName: 'Too Far',
        visitorPhone: nextPhone(),
        validFrom: addDays(today, 31),
        validTo: addDays(today, 31),
      },
      422,
      tenantRes.session,
    );
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        visitorName: 'Too Long',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: addDays(today, 8),
      },
      422,
      tenantRes.session,
    );
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        visitorName: 'Too Many',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
        maxEntries: 11,
      },
      422,
      tenantRes.session,
    );

    // Resend 3 times succeeds; 4th resend -> 429 RESEND_LIMIT
    for (let i = 0; i < 3; i++) {
      await post(
        `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes/${pass1.id}/resend`,
        {},
        200,
        tenantRes.session,
      );
    }
    const resendErr = await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes/${pass1.id}/resend`,
      {},
      429,
      tenantRes.session,
    );
    expect(resendErr.error.code).toBe('RESEND_LIMIT');

    // Public pass page while valid: shows code & QR, NEVER resident or visitor phone
    const token = pass1.passUrl.split('/v/')[1]!;
    const pubValid = check(
      await t.http().get(`/api/v1/public/visitor-passes/${encodeURIComponent(token)}`),
      200,
    ).data;
    expect(pubValid.valid).toBe(true);
    expect(pubValid.code).toBe(pass1.code);
    expect(pubValid.qrContent).toBe(`KODIHQ-PASS:${token}`);
    const pubJson = JSON.stringify(pubValid);
    expect(pubJson).not.toContain(visitorPhone);
    expect(pubJson).not.toContain(tenantRes.phone);

    // Cancel -> public page shows ONLY "This pass is no longer valid"
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes/${pass1.id}/cancel`,
      {},
      200,
      tenantRes.session,
    );
    const pubCancelled = check(
      await t.http().get(`/api/v1/public/visitor-passes/${encodeURIComponent(token)}`),
      200,
    ).data;
    expect(pubCancelled).toEqual({ valid: false, message: 'This pass is no longer valid' });

    // 10 passes per resident per day: already created 1 (pass1), create 9 more, 11th -> 429
    for (let i = 0; i < 9; i++) {
      await post(
        `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
        {
          visitorName: `Guest ${i + 2}`,
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        tenantRes.session,
      );
    }
    await post(
      `/tenant/accounts/${tenantRes.tenant.id}/visitor-passes`,
      {
        visitorName: 'Guest 11',
        visitorPhone: nextPhone(),
        validFrom: today,
        validTo: today,
      },
      429,
      tenantRes.session,
    );
  });

  // ── Test 10 & 11: Gate check/entry/exit/inside, concurrency, scope, miss-limit, notifications, staff ──

  it('enforces gate checks, atomic entries, exits, scope/off 404s, miss rate limit, notifications, and staff views', async () => {
    const { prop: propA, unit1: unitA } = await seedProperty('Sunrise Court', 'SUN', {
      visitorPassesEnabled: true,
    });
    const { prop: propB, unit1: unitB } = await seedProperty('Kilimani Plaza', 'KIL', {
      visitorPassesEnabled: true,
    });
    const { prop: propOff } = await seedProperty('Off Court', 'OFF', {
      visitorPassesEnabled: false,
    });

    const resA = await createResidentSession(unitA.id, { firstName: 'Amina' });
    const resB = await createResidentSession(unitB.id, { firstName: 'Brian' });
    const guardA = await addGuard([propA.id]);
    const guardB = await addGuard([propB.id]);
    const today = todayInNairobi();

    // 2-entry pass on propA
    const pass2 = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'John Kamau',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 2,
        },
        201,
        resA.session,
      )
    ).data;
    const token2 = pass2.passUrl.split('/v/')[1]!;

    // Check by code and by QR token -> VALID without using an entry
    const byCode = (
      await post('/gate/check', { propertyId: propA.id, code: pass2.code }, 200, guardA)
    ).data;
    expect(byCode.verdict).toBe('VALID');
    expect(byCode.pass.entriesUsed).toBe(0);

    const byQr = (
      await post(
        '/gate/check',
        { propertyId: propA.id, qrToken: `KODIHQ-PASS:${token2}` },
        200,
        guardA,
      )
    ).data;
    expect(byQr.verdict).toBe('VALID');
    expect(byQr.pass.entriesUsed).toBe(0);

    // Plate > 15 chars -> 422; blank plate -> null; valid plate -> uppercased
    await post(`/gate/passes/${pass2.id}/entry`, { plate: '1234567890123456' }, 422, guardA);
    const entry1 = (await post(`/gate/passes/${pass2.id}/entry`, { plate: '   ' }, 200, guardA))
      .data;
    expect(entry1.plate).toBeNull();
    expect(entry1.entriesUsed).toBe(1);

    const entry2 = (
      await post(`/gate/passes/${pass2.id}/entry`, { plate: ' kda 123a ' }, 200, guardA)
    ).data;
    expect(entry2.plate).toBe('KDA 123A');
    expect(entry2.entriesUsed).toBe(2);

    // 3rd entry -> 409 USED_UP
    const usedUpErr = await post(`/gate/passes/${pass2.id}/entry`, {}, 409, guardA);
    expect(usedUpErr.error.code).toBe('USED_UP');

    // Resident got "arrived" notification
    const resNotifs = ((await get('/notifications', 200, resA.session)).data as any[]).filter(
      (n) => n.kind === 'VISITOR_ARRIVED',
    );
    expect(resNotifs.length).toBeGreaterThanOrEqual(1);
    expect(resNotifs[0].body).toBe('John Kamau arrived at Sunrise Court');

    // Exit once succeeds; second exit -> 409 ALREADY_EXITED; inside lists only open entries
    await post(`/gate/events/${entry1.id}/exit`, {}, 200, guardA);
    const dupExit = await post(`/gate/events/${entry1.id}/exit`, {}, 409, guardA);
    expect(dupExit.error.code).toBe('ALREADY_EXITED');

    const insideNow = (await get(`/gate/inside?propertyId=${propA.id}`, 200, guardA)).data;
    expect(insideNow.map((i: any) => i.entryId)).toEqual([entry2.id]);

    // Concurrent entry race on a 1-entry pass -> exactly one succeeds, one gets 409 USED_UP
    const pass1 = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Race Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 1,
        },
        201,
        resA.session,
      )
    ).data;
    const [raceA, raceB] = await Promise.all([
      t.http().post(`/api/v1/gate/passes/${pass1.id}/entry`).set(auth(guardA)).send({}),
      t.http().post(`/api/v1/gate/passes/${pass1.id}/entry`).set(auth(guardA)).send({}),
    ]);
    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // NOT_YET, EXPIRED, CANCELLED passes give their verdicts and cannot enter
    const futurePass = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Future Guest',
          visitorPhone: nextPhone(),
          validFrom: addDays(today, 2),
          validTo: addDays(today, 3),
        },
        201,
        resA.session,
      )
    ).data;
    expect(
      (await post('/gate/check', { propertyId: propA.id, code: futurePass.code }, 200, guardA)).data
        .verdict,
    ).toBe('NOT_YET');
    expect((await post(`/gate/passes/${futurePass.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'NOT_YET',
    );

    const cancelledPass = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Cancelled Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resA.session,
      )
    ).data;
    await post(
      `/tenant/accounts/${resA.tenant.id}/visitor-passes/${cancelledPass.id}/cancel`,
      {},
      200,
      resA.session,
    );
    expect(
      (await post('/gate/check', { propertyId: propA.id, code: cancelledPass.code }, 200, guardA))
        .data.verdict,
    ).toBe('CANCELLED');
    expect((await post(`/gate/passes/${cancelledPass.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'CANCELLED',
    );

    // Backdate a pass to yesterday to test EXPIRED
    const expiredPass = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Expired Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resA.session,
      )
    ).data;
    const yesterday = new Date(`${addDays(today, -1)}T00:00:00.000Z`);
    await t.prisma.visitorPass.update({
      where: { id: expiredPass.id },
      data: { validFrom: yesterday, validTo: yesterday },
    });
    expect(
      (await post('/gate/check', { propertyId: propA.id, code: expiredPass.code }, 200, guardA))
        .data.verdict,
    ).toBe('EXPIRED');
    expect((await post(`/gate/passes/${expiredPass.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'EXPIRED',
    );

    // Property scope & passes-off 404s across ALL 4 gate routes (check, entry, exit, inside)
    const passB = (
      await post(
        `/tenant/accounts/${resB.tenant.id}/visitor-passes`,
        {
          visitorName: 'Prop B Guest',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resB.session,
      )
    ).data;
    const entryB = (await post(`/gate/passes/${passB.id}/entry`, {}, 200, guardB)).data;

    await post('/gate/check', { propertyId: propB.id, code: passB.code }, 404, guardA);
    await post(`/gate/passes/${passB.id}/entry`, {}, 404, guardA);
    await post(`/gate/events/${entryB.id}/exit`, {}, 404, guardA);
    await get(`/gate/inside?propertyId=${propB.id}`, 404, guardA);

    // Code from B checked at A -> NOT_FOUND
    const wrongPropCode = (
      await post('/gate/check', { propertyId: propA.id, code: passB.code }, 200, guardA)
    ).data;
    expect(wrongPropCode.verdict).toBe('NOT_FOUND');

    // Property with passes OFF -> 404 on gate routes (even for owner)
    await post('/gate/check', { propertyId: propOff.id, code: '123456' }, 404, owner);
    await get(`/gate/inside?propertyId=${propOff.id}`, 404, owner);

    // Miss limit stops guessing: after 10 NOT_FOUND misses on propA, even a VALID code gets 429!
    const validPassForMissTest = (
      await post(
        `/tenant/accounts/${resA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Valid After Misses',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        resA.session,
      )
    ).data;
    // Already had 1 miss above (wrongPropCode); send 9 more misses -> total 10 misses
    for (let i = 0; i < 9; i++) {
      const miss = (
        await post('/gate/check', { propertyId: propA.id, code: `99990${i}` }, 200, guardA)
      ).data;
      expect(miss.verdict).toBe('NOT_FOUND');
    }
    // 11th check with a VALID code must get 429!
    await post(
      '/gate/check',
      { propertyId: propA.id, code: validPassForMissTest.code },
      429,
      guardA,
    );

    // Audit logs recorded for create, cancel, entry, exit
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: { in: ['visitor_pass', 'gate_event'] } },
      select: { action: true },
    });
    const actions = new Set(audits.map((a) => a.action));
    expect(actions.has('visitor_pass.create')).toBe(true);
    expect(actions.has('visitor_pass.cancel')).toBe(true);
    expect(actions.has('gate_event.entry')).toBe(true);
    expect(actions.has('gate_event.exit')).toBe(true);

    // Test 11: Staff — property-scoped manager sees only propA; accountant gets 403
    const managerA = await addMember(t, owner, { email: nextEmail(), role: 'MANAGER' });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerA.userId },
      data: { propertyIds: [propA.id] },
    });
    const accountant = await addMember(t, owner, { email: nextEmail(), role: 'ACCOUNTANT' });

    const mgrPasses = (await get('/visitor-passes', 200, managerA)).data as any[];
    expect(mgrPasses.length).toBeGreaterThan(0);
    expect(mgrPasses.every((p) => p.property.id === propA.id)).toBe(true);

    const mgrEvents = (await get(`/gate-events?date=${today}`, 200, managerA)).data as any[];
    expect(mgrEvents.length).toBeGreaterThan(0);
    expect(mgrEvents.every((e) => e.property.id === propA.id)).toBe(true);

    await get('/visitor-passes', 403, accountant);
    await get('/gate-events', 403, accountant);

    // Turning off passes on propB makes exit on entryB return 404 even for guardB
    await patch(`/properties/${propB.id}`, { visitorPassesEnabled: false }, 200, owner);
    await post(`/gate/events/${entryB.id}/exit`, {}, 404, guardB);
  });

  // ── Added at review: QR from another property, entry with passes off, unit cap, ended
  //    tenancy, expired pass page, staff cancel scope ──

  it('binds QR and entry to the gate property, caps live passes per unit, refuses ended tenancies, and hides expired passes', async () => {
    const {
      prop: propA,
      unit1: unitA,
      unit2: unitA2,
    } = await seedProperty('Sunrise Court', 'SUN', {
      visitorPassesEnabled: true,
    });
    const { unit1: unitB } = await seedProperty('Kilimani Plaza', 'KIL', {
      visitorPassesEnabled: true,
    });
    const resA = await createResidentSession(unitA.id, { firstName: 'Amina' });
    const resB = await createResidentSession(unitB.id, { firstName: 'Brian' });
    const today = todayInNairobi();
    const newPass = (res: typeof resA, name: string, status = 201) =>
      post(
        `/tenant/accounts/${res.tenant.id}/visitor-passes`,
        { visitorName: name, visitorPhone: nextPhone(), validFrom: today, validTo: today },
        status,
        res.session,
      );

    // A QR pass from property B is NOT_FOUND at property A, even for someone who covers both
    const passB = (await newPass(resB, 'Prop B Guest')).data;
    const tokenB = passB.passUrl.split('/v/')[1]!;
    const qrAtA = (
      await post('/gate/check', { propertyId: propA.id, qrToken: `KODIHQ-PASS:${tokenB}` }, 200)
    ).data;
    expect(qrAtA.verdict).toBe('NOT_FOUND');

    // Staff scoped to property A can't cancel property B's pass
    const managerA = await addMember(t, owner, { email: nextEmail(), role: 'MANAGER' });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerA.userId },
      data: { propertyIds: [propA.id] },
    });
    await post(`/visitor-passes/${passB.id}/cancel`, {}, 404, managerA);

    // The pass page for an expired pass shows only "no longer valid"
    const expiring = (await newPass(resA, 'Yesterday Guest')).data;
    const yesterday = new Date(`${addDays(today, -1)}T00:00:00.000Z`);
    await t.prisma.visitorPass.update({
      where: { id: expiring.id },
      data: { validFrom: yesterday, validTo: yesterday },
    });
    const expiredPage = check(
      await t
        .http()
        .get(
          `/api/v1/public/visitor-passes/${encodeURIComponent(expiring.passUrl.split('/v/')[1]!)}`,
        ),
      200,
    ).data;
    expect(expiredPage).toEqual({ valid: false, message: 'This pass is no longer valid' });

    // 30 live passes on a unit: the next is refused; a used-up pass doesn't count
    const other = await t.prisma.tenant.create({
      data: { orgId, code: 'T99999', firstName: 'Other', lastName: 'Resident', phone: nextPhone() },
    });
    await t.prisma.visitorPass.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        orgId,
        propertyId: propA.id,
        unitId: unitA.id,
        tenantId: other.id,
        visitorName: `Seeded ${i}`,
        visitorPhone: '+254700000000',
        validFrom: new Date(`${today}T00:00:00.000Z`),
        validTo: new Date(`${today}T00:00:00.000Z`),
        codeHash: `seeded-code-${i}`,
        codeEnc: new Uint8Array([1]),
        tokenHash: `seeded-token-${i}`,
        tokenEnc: new Uint8Array([1]),
      })),
    });
    const capErr = await newPass(resA, 'One Too Many', 422);
    expect(capErr.error.code).toBe('PASS_LIMIT_REACHED');
    await t.prisma.visitorPass.updateMany({
      where: { tenantId: other.id, visitorName: 'Seeded 0' },
      data: { entriesUsed: 1 },
    });
    const passA = (await newPass(resA, 'Fits Again')).data;

    // Entry is refused once the property switches passes off
    await patch(`/properties/${propA.id}`, { visitorPassesEnabled: false }, 200, owner);
    await post(`/gate/passes/${passA.id}/entry`, {}, 404);
    await patch(`/properties/${propA.id}`, { visitorPassesEnabled: true }, 200, owner);

    // A resident whose tenancy has ended can't create passes
    const leaver = await createResidentSession(unitA2.id, { firstName: 'Leaver' });
    await t.prisma.tenancy.updateMany({
      where: { tenantId: leaver.tenant.id },
      data: { status: 'ENDED' },
    });
    await newPass(leaver, 'After Moving Out', 404);
  });
});

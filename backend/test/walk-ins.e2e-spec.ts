import { todayInNairobi } from '../src/modules/billing/billing-math.js';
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

type Res = { status: number; body: any };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

describe('Walk-in visitors and slice 1 residency fix (phase 27, slice 2, e2e)', () => {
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
    return `+254766${String(100000 + seq).slice(-6)}`;
  };
  const nextEmail = () => {
    seq++;
    return `walkin-${seq}@example.invalid`;
  };

  async function seedProperty(name: string, code: string, visitorPassesEnabled = true) {
    const prop = (
      await post('/properties', { name, code, mode: 'ESTATE', visitorPassesEnabled }, 201)
    ).data;
    await post(
      '/units/bulk',
      { propertyId: prop.id, numbers: ['A1', 'A2', 'A3'], rentAmount: KES(30_000) },
      201,
    );
    const units = (await get(`/units?propertyId=${prop.id}`)).data as any[];
    return { prop, unit1: units[0], unit2: units[1], vacantUnit: units[2] };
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
    let tenancyId: string;
    if (opts.kind === 'OWNERSHIP') {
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
      const tc = (
        await post(
          '/tenancies',
          { unitId, tenantId: tenant.id, startDate: '2026-01-01', rentAmount: KES(30_000) },
          201,
        )
      ).data;
      tenancyId = tc.id;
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

  async function noticeTokenFor(walkInId: string, tenantId: string): Promise<string> {
    const notice = await t.prisma.walkInNotice.findUniqueOrThrow({
      where: { walkInId_tenantId: { walkInId, tenantId } },
    });
    // Use short link or find via SMS? We can decrypt with FieldCipher from the app!
    const { FieldCipher } = await import('../src/common/crypto/field-cipher.js');
    const { walkInTokenContext } = await import('../src/modules/gate/walk-in.rules.js');
    const cipher = t.app.get(FieldCipher);
    return cipher.decrypt(notice.tokenEnc, walkInTokenContext(orgId));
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
      ownerPhone: '+254700004400',
    }));
  });

  // ── Test 4: Recording, notifications, GET /gate/units, old pending >30m, TOO_MANY_PENDING, rate limit ──

  it('records walk-ins, asks tenant & owner, hides names in /gate/units, ignores >30m pending, and enforces limits', async () => {
    const { prop: propA, unit1, vacantUnit } = await seedProperty('Sunrise Court', 'SUN');
    const { unit1: unitB } = await seedProperty('Kilimani Plaza', 'KIL');
    const tenantRes = await createResidentSession(unit1.id, {
      firstName: 'Amina',
      kind: 'OCCUPANCY',
    });
    const ownerRes = await createResidentSession(unit1.id, {
      firstName: 'David',
      kind: 'OWNERSHIP',
    });
    const guardA = await addGuard([propA.id]);

    // GET /gate/units has id, number, hasResidents, and NO resident names
    const gateUnits = (await get(`/gate/units?propertyId=${propA.id}`, 200, guardA)).data as any[];
    expect(gateUnits).toHaveLength(3);
    expect(JSON.stringify(gateUnits)).not.toContain('Amina');
    expect(JSON.stringify(gateUnits)).not.toContain('David');
    expect(gateUnits.find((u) => u.id === unit1.id).hasResidents).toBe(true);
    expect(gateUnits.find((u) => u.id === vacantUnit.id).hasResidents).toBe(false);

    // Unit on another property -> 422
    await post(
      '/gate/walk-ins',
      { propertyId: propA.id, unitId: unitB.id, visitorName: 'Wrong Unit' },
      422,
      guardA,
    );

    // Record walk-in -> both tenant and estate owner get SMS + in-app notification
    outbox.length = 0;
    const w1 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: propA.id,
          unitId: unit1.id,
          visitorName: 'Peter Mwangi',
          visitorPhone: '0712345678',
          plate: 'kda 123a',
          reason: 'Delivery',
        },
        201,
        guardA,
      )
    ).data;
    expect(w1.status).toBe('PENDING');
    expect(w1.noticesSent).toBe(2);
    expect(w1.plate).toBe('KDA 123A');

    const smsTenant = outbox.find((m) => m.to === tenantRes.phone);
    const smsOwner = outbox.find((m) => m.to === ownerRes.phone);
    expect(smsTenant).toBeDefined();
    expect(smsOwner).toBeDefined();
    expect(smsTenant!.text).toContain('Peter Mwangi');
    expect(smsTenant!.text).not.toContain('undefined');
    expect(smsOwner!.text).not.toBe(smsTenant!.text); // distinct per-resident links

    const notifsTenant = (
      (await get('/notifications', 200, tenantRes.session)).data as any[]
    ).filter((n) => n.kind === 'WALK_IN_AT_GATE');
    const notifsOwner = ((await get('/notifications', 200, ownerRes.session)).data as any[]).filter(
      (n) => n.kind === 'WALK_IN_AT_GATE',
    );
    expect(notifsTenant.length).toBe(1);
    expect(notifsOwner.length).toBe(1);

    // smsSent records that each resident's text went out
    const w1Notices = await t.prisma.walkInNotice.findMany({ where: { walkInId: w1.id } });
    expect(w1Notices).toHaveLength(2);
    expect(w1Notices.every((n) => n.smsSent)).toBe(true);

    // 2nd and 3rd pending succeed; 4th -> 409 TOO_MANY_PENDING
    const w2 = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unit1.id, visitorName: 'Guest 2' },
        201,
        guardA,
      )
    ).data;
    const w3 = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unit1.id, visitorName: 'Guest 3' },
        201,
        guardA,
      )
    ).data;
    const err4 = await post(
      '/gate/walk-ins',
      { propertyId: propA.id, unitId: unit1.id, visitorName: 'Guest 4' },
      409,
      guardA,
    );
    expect(err4.error.code).toBe('TOO_MANY_PENDING');

    // Plan review #1: 3 pending walk-ins older than 30 minutes do NOT block a new one,
    // and portal marks older ones as closed
    const fortyMinAgo = new Date(Date.now() - 40 * 60 * 1000);
    await t.prisma.walkIn.updateMany({
      where: { id: { in: [w1.id, w2.id, w3.id] } },
      data: { askedAt: fortyMinAgo },
    });
    const portalList = (
      await get(`/tenant/accounts/${tenantRes.tenant.id}/walk-ins`, 200, tenantRes.session)
    ).data as any[];
    expect(portalList.every((item) => item.closed === true && item.canAnswer === false)).toBe(true);

    const w4 = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unit1.id, visitorName: 'Guest Fresh' },
        201,
        guardA,
      )
    ).data;
    expect(w4.status).toBe('PENDING');

    // Guard rate limit: 20 walk-ins per guard per property per 10 min -> 21st gives 429
    // Already made 5 attempts (w1, w2, w3, err4, w4); 15 more reach 20, then the 21st gets 429
    for (let i = 0; i < 15; i++) {
      const created = (
        await post(
          '/gate/walk-ins',
          { propertyId: propA.id, unitId: vacantUnit.id, visitorName: `Burst ${i}` },
          201,
          guardA,
        )
      ).data;
      await post(`/gate/walk-ins/${created.id}/decide`, { admit: false }, 200, guardA);
    }
    await post(
      '/gate/walk-ins',
      { propertyId: propA.id, unitId: vacantUnit.id, visitorName: 'Burst 21' },
      429,
      guardA,
    );
  });

  // ── Test 5 & 6: Answering (portal + SMS link), 30-min close, guard decide, empty unit, concurrency ──

  it('handles portal/SMS answers, 30-min close, guard 3-min wait, empty unit, and concurrent decide race', async () => {
    const { prop, unit1, unit2, vacantUnit } = await seedProperty('Sunrise Court', 'SUN');
    const tenantRes = await createResidentSession(unit1.id, {
      firstName: 'Amina',
      kind: 'OCCUPANCY',
    });
    const ownerRes = await createResidentSession(unit1.id, {
      firstName: 'David',
      kind: 'OWNERSHIP',
    });
    const outsiderRes = await createResidentSession(unit2.id, { firstName: 'Outsider' });
    const guard = await addGuard([prop.id]);

    // 1) Portal approve wins; other resident's SMS link gets 409; outsider gets 404; public page hides phone
    const visitorPhone = nextPhone();
    const w1 = (
      await post(
        '/gate/walk-ins',
        {
          propertyId: prop.id,
          unitId: unit1.id,
          visitorName: 'Sarah Wanjiku',
          visitorPhone,
          reason: 'Plumber',
        },
        201,
        guard,
      )
    ).data;
    const ownerToken = await noticeTokenFor(w1.id, ownerRes.tenant.id);

    const pubView = check(
      await t.http().get(`/api/v1/public/walk-ins/${encodeURIComponent(ownerToken)}`),
      200,
    ).data;
    expect(pubView.visitorName).toBe('Sarah Wanjiku');
    expect(JSON.stringify(pubView)).not.toContain(visitorPhone);

    // Outsider in portal -> 404
    await post(
      `/tenant/accounts/${outsiderRes.tenant.id}/walk-ins/${w1.id}/approve`,
      {},
      404,
      outsiderRes.session,
    );

    // Tenant approves via portal
    const approved = (
      await post(
        `/tenant/accounts/${tenantRes.tenant.id}/walk-ins/${w1.id}/approve`,
        {},
        200,
        tenantRes.session,
      )
    ).data;
    expect(approved.status).toBe('APPROVED');

    // Owner's SMS link now gets 409 APPROVED
    const ownerAnswerErr = check(
      await t
        .http()
        .post(`/api/v1/public/walk-ins/${encodeURIComponent(ownerToken)}/reject`)
        .send({}),
      409,
    );
    expect(ownerAnswerErr.error.code).toBe('APPROVED');

    // 2) Resident turns away via SMS link -> guard cannot let them in (409 REJECTED)
    const w2 = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Unwanted Guest' },
        201,
        guard,
      )
    ).data;
    const tenantToken2 = await noticeTokenFor(w2.id, tenantRes.tenant.id);
    check(
      await t
        .http()
        .post(`/api/v1/public/walk-ins/${encodeURIComponent(tenantToken2)}/reject`)
        .send({}),
      200,
    );
    const entryRejectedErr = await post(`/gate/walk-ins/${w2.id}/entry`, {}, 409, guard);
    expect(entryRejectedErr.error.code).toBe('REJECTED');

    // 3) After 30 minutes, link and portal give 409 WALK_IN_CLOSED
    const w3 = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Stale Guest' },
        201,
        guard,
      )
    ).data;
    const tenantToken3 = await noticeTokenFor(w3.id, tenantRes.tenant.id);
    await t.prisma.walkIn.update({
      where: { id: w3.id },
      data: { askedAt: new Date(Date.now() - 31 * 60 * 1000) },
    });
    expect(
      check(
        await t
          .http()
          .post(`/api/v1/public/walk-ins/${encodeURIComponent(tenantToken3)}/approve`)
          .send({}),
        409,
      ).error.code,
    ).toBe('WALK_IN_CLOSED');
    expect(
      (
        await post(
          `/tenant/accounts/${tenantRes.tenant.id}/walk-ins/${w3.id}/approve`,
          {},
          409,
          tenantRes.session,
        )
      ).error.code,
    ).toBe('WALK_IN_CLOSED');

    // 4) Guard decide: before 3 min -> 409 TOO_EARLY; after 3 min -> GUARD_ADMITTED, residents notified, later answer 409
    const w4 = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Wait Guest' },
        201,
        guard,
      )
    ).data;
    expect(
      (await post(`/gate/walk-ins/${w4.id}/decide`, { admit: true }, 409, guard)).error.code,
    ).toBe('TOO_EARLY');
    await t.prisma.walkIn.update({
      where: { id: w4.id },
      data: { askedAt: new Date(Date.now() - 4 * 60 * 1000) },
    });
    const guardAdmitted = (
      await post(`/gate/walk-ins/${w4.id}/decide`, { admit: true }, 200, guard)
    ).data;
    expect(guardAdmitted.status).toBe('GUARD_ADMITTED');

    const guardUpdateNotifs = (
      (await get('/notifications', 200, tenantRes.session)).data as any[]
    ).filter((n) => n.kind === 'WALK_IN_DECIDED');
    expect(guardUpdateNotifs.length).toBeGreaterThanOrEqual(1);

    const lateAns = await post(
      `/tenant/accounts/${tenantRes.tenant.id}/walk-ins/${w4.id}/reject`,
      {},
      409,
      tenantRes.session,
    );
    expect(lateAns.error.code).toBe('GUARD_ADMITTED');

    // 5) Empty unit -> 0 notices, 0 seconds left, guard decides straight away
    const wEmpty = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: vacantUnit.id, visitorName: 'Painter' },
        201,
        guard,
      )
    ).data;
    expect(wEmpty.noticesSent).toBe(0);
    expect(wEmpty.secondsUntilGuardCanDecide).toBe(0);
    const decidedEmpty = (
      await post(`/gate/walk-ins/${wEmpty.id}/decide`, { admit: true }, 200, guard)
    ).data;
    expect(decidedEmpty.status).toBe('GUARD_ADMITTED');

    // 6) Concurrent answer race (resident + guard after 3 min) -> exactly one wins
    const wRace = (
      await post(
        '/gate/walk-ins',
        { propertyId: prop.id, unitId: unit1.id, visitorName: 'Race Visitor' },
        201,
        guard,
      )
    ).data;
    await t.prisma.walkIn.update({
      where: { id: wRace.id },
      data: { askedAt: new Date(Date.now() - 4 * 60 * 1000) },
    });
    const [rRes, gRes] = await Promise.all([
      t
        .http()
        .post(`/api/v1/tenant/accounts/${tenantRes.tenant.id}/walk-ins/${wRace.id}/approve`)
        .set(auth(tenantRes.session))
        .send({}),
      t
        .http()
        .post(`/api/v1/gate/walk-ins/${wRace.id}/decide`)
        .set(auth(guard))
        .send({ admit: false }),
    ]);
    expect([rRes.status, gRes.status].sort((a, b) => a - b)).toEqual([200, 409]);

    // 7) The answer link is rate-limited per token: 60 requests in 15 minutes, then 429
    const ownerRaceToken = await noticeTokenFor(wRace.id, ownerRes.tenant.id);
    for (let i = 0; i < 60; i++) {
      check(
        await t.http().get(`/api/v1/public/walk-ins/${encodeURIComponent(ownerRaceToken)}`),
        200,
      );
    }
    check(await t.http().get(`/api/v1/public/walk-ins/${encodeURIComponent(ownerRaceToken)}`), 429);
  });

  // ── Test 7, 8, 9, 10: Entry/exit, day bound, scope, slice 1 regression, audit, & Section G fix ──

  it('handles walk-in entry/exit, day bound, scope 404s, slice 1 passes, audit, and Section G RESIDENT_LEFT', async () => {
    const {
      prop: propA,
      unit1: unitA,
      vacantUnit: vacantA,
    } = await seedProperty('Sunrise Court', 'SUN');
    const { prop: propB } = await seedProperty('Kilimani Plaza', 'KIL');
    const tenantA = await createResidentSession(unitA.id, {
      firstName: 'Amina',
      kind: 'OCCUPANCY',
    });
    const ownerA = await createResidentSession(unitA.id, {
      firstName: 'David',
      kind: 'OWNERSHIP',
    });
    const guardA = await addGuard([propA.id]);
    const guardB = await addGuard([propB.id]);
    const today = todayInNairobi();

    // Approved walk-in enters once; 2nd entry -> 409 ALREADY_ENTERED; shows in inside; exits once; appears in gate log
    const w1 = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unitA.id, visitorName: 'Walk-in Guest', plate: 'KDB 456B' },
        201,
        guardA,
      )
    ).data;
    await post(
      `/tenant/accounts/${tenantA.tenant.id}/walk-ins/${w1.id}/approve`,
      {},
      200,
      tenantA.session,
    );

    const wEntry = (await post(`/gate/walk-ins/${w1.id}/entry`, {}, 200, guardA)).data;
    expect(wEntry.walkInId).toBe(w1.id);
    expect((await post(`/gate/walk-ins/${w1.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'ALREADY_ENTERED',
    );

    const inside = (await get(`/gate/inside?propertyId=${propA.id}`, 200, guardA)).data as any[];
    expect(inside.some((i) => i.entryId === wEntry.id && i.source === 'WALK_IN')).toBe(true);

    await post(`/gate/events/${wEntry.id}/exit`, {}, 200, guardA);
    const gateLog = (await get(`/gate-events?propertyId=${propA.id}&date=${today}`, 200, owner))
      .data as any[];
    expect(
      gateLog.some((e) => e.walkInId === w1.id && e.source === 'WALK_IN' && e.kind === 'ENTRY'),
    ).toBe(true);
    expect(
      gateLog.some((e) => e.walkInId === w1.id && e.source === 'WALK_IN' && e.kind === 'EXIT'),
    ).toBe(true);

    const staffWalkIns = (await get(`/walk-ins?propertyId=${propA.id}&date=${today}`, 200, owner))
      .data as any[];
    expect(staffWalkIns.some((w) => w.id === w1.id && w.decisionChannel === 'PORTAL')).toBe(true);
    // Staff limited to another property see none of these walk-ins
    expect((await get(`/walk-ins?propertyId=${propA.id}`, 200, guardB)).data).toEqual([]);

    // Plan review #4: yesterday's approved walk-in cannot enter today -> 409 WALK_IN_CLOSED
    const wOld = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unitA.id, visitorName: 'Yesterday Guest' },
        201,
        guardA,
      )
    ).data;
    await post(
      `/tenant/accounts/${tenantA.tenant.id}/walk-ins/${wOld.id}/approve`,
      {},
      200,
      tenantA.session,
    );
    await t.prisma.walkIn.update({
      where: { id: wOld.id },
      data: { createdAt: new Date(Date.now() - 30 * 3600 * 1000) },
    });
    expect((await post(`/gate/walk-ins/${wOld.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'WALK_IN_CLOSED',
    );

    // Guard B gets 404 on every walk-in route for propA
    await get(`/gate/units?propertyId=${propA.id}`, 404, guardB);
    await get(`/gate/walk-ins?propertyId=${propA.id}`, 404, guardB);
    await post(
      '/gate/walk-ins',
      { propertyId: propA.id, unitId: unitA.id, visitorName: 'Cross Guard' },
      404,
      guardB,
    );
    await post(`/gate/walk-ins/${w1.id}/decide`, { admit: true }, 404, guardB);
    await post(`/gate/walk-ins/${w1.id}/entry`, {}, 404, guardB);

    // Test 8: Slice 1 pass entry & exit still work cleanly alongside walk-ins
    const passA = (
      await post(
        `/tenant/accounts/${tenantA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Pass Visitor',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
          maxEntries: 2,
        },
        201,
        tenantA.session,
      )
    ).data;
    const ownerPass = (
      await post(
        `/tenant/accounts/${ownerA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Owner Pass Visitor',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        ownerA.session,
      )
    ).data;
    const pEntry = (await post(`/gate/passes/${passA.id}/entry`, {}, 200, guardA)).data;
    await post(`/gate/events/${pEntry.id}/exit`, {}, 200, guardA);

    // A pass tenantA cancelled before leaving keeps its own verdict (RESIDENT_LEFT replaces only VALID)
    const cancelledPass = (
      await post(
        `/tenant/accounts/${tenantA.tenant.id}/visitor-passes`,
        {
          visitorName: 'Cancelled Visitor',
          visitorPhone: nextPhone(),
          validFrom: today,
          validTo: today,
        },
        201,
        tenantA.session,
      )
    ).data;
    await post(
      `/tenant/accounts/${tenantA.tenant.id}/visitor-passes/${cancelledPass.id}/cancel`,
      {},
      200,
      tenantA.session,
    );

    // Create a walk-in BEFORE ending tenantA's tenancy so tenantA gets a link
    const wBeforeLeave = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unitA.id, visitorName: 'Before Leave' },
        201,
        guardA,
      )
    ).data;
    const tenantALinkToken = await noticeTokenFor(wBeforeLeave.id, tenantA.tenant.id);

    // Test 10 (Section G + Plan review #5, #6, #7): end tenantA's tenancy
    await t.prisma.tenancy.update({
      where: { id: tenantA.tenancyId },
      data: { status: 'ENDED', endDate: new Date(`${today}T00:00:00.000Z`) },
    });

    // Gate check by code and by QR gives RESIDENT_LEFT (and does NOT count as a miss)
    const tokenA = passA.passUrl.split('/v/')[1]!;
    expect(
      (await post('/gate/check', { propertyId: propA.id, code: passA.code }, 200, guardA)).data
        .verdict,
    ).toBe('RESIDENT_LEFT');
    expect(
      (
        await post(
          '/gate/check',
          { propertyId: propA.id, qrToken: `KODIHQ-PASS:${tokenA}` },
          200,
          guardA,
        )
      ).data.verdict,
    ).toBe('RESIDENT_LEFT');

    expect(
      (await post('/gate/check', { propertyId: propA.id, code: cancelledPass.code }, 200, guardA))
        .data.verdict,
    ).toBe('CANCELLED');

    // Entry gives 409 RESIDENT_LEFT
    expect((await post(`/gate/passes/${passA.id}/entry`, {}, 409, guardA)).error.code).toBe(
      'RESIDENT_LEFT',
    );

    // Pass page shows only "This pass is no longer valid"
    expect(
      check(await t.http().get(`/api/v1/public/visitor-passes/${encodeURIComponent(tokenA)}`), 200)
        .data,
    ).toEqual({ valid: false, message: 'This pass is no longer valid' });

    // Resend by former resident gives 409 RESIDENT_LEFT (Plan review #7)
    expect(
      (
        await post(
          `/tenant/accounts/${tenantA.tenant.id}/visitor-passes/${passA.id}/resend`,
          {},
          409,
          tenantA.session,
        )
      ).error.code,
    ).toBe('RESIDENT_LEFT');

    // Other still-current resident's pass on the same unit keeps working
    expect(
      (await post('/gate/check', { propertyId: propA.id, code: ownerPass.code }, 200, guardA)).data
        .verdict,
    ).toBe('VALID');
    await post(`/gate/passes/${ownerPass.id}/entry`, {}, 200, guardA);

    // Former resident's earlier walk-in link gets 404 on GET and POST; portal list shows none
    check(
      await t.http().get(`/api/v1/public/walk-ins/${encodeURIComponent(tenantALinkToken)}`),
      404,
    );
    check(
      await t
        .http()
        .post(`/api/v1/public/walk-ins/${encodeURIComponent(tenantALinkToken)}/approve`)
        .send({}),
      404,
    );
    const formerPortalWalkIns = (
      await get(`/tenant/accounts/${tenantA.tenant.id}/walk-ins`, 200, tenantA.session)
    ).data as any[];
    expect(formerPortalWalkIns).toEqual([]);

    // New walk-in on unitA only asks ownerA, NOT tenantA
    outbox.length = 0;
    const wAfterLeave = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: unitA.id, visitorName: 'After Leave' },
        201,
        guardA,
      )
    ).data;
    expect(wAfterLeave.noticesSent).toBe(1);
    expect(outbox.some((m) => m.to === tenantA.phone)).toBe(false);
    expect(outbox.some((m) => m.to === ownerA.phone)).toBe(true);

    // A guard decision on an empty unit, for the audit check below
    const wVacant = (
      await post(
        '/gate/walk-ins',
        { propertyId: propA.id, unitId: vacantA.id, visitorName: 'Meter Reader' },
        201,
        guardA,
      )
    ).data;
    await post(`/gate/walk-ins/${wVacant.id}/decide`, { admit: true }, 200, guardA);

    // Test 9: Audit entries exist for walk-in create, answer, decide, entry, exit
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, entity: { in: ['walk_in', 'gate_event'] } },
      select: { action: true },
    });
    const actions = new Set(audits.map((a) => a.action));
    expect(actions.has('walk_in.create')).toBe(true);
    expect(actions.has('walk_in.answer')).toBe(true);
    expect(actions.has('walk_in.decide')).toBe(true);
    expect(actions.has('gate_event.entry')).toBe(true);
    expect(actions.has('gate_event.exit')).toBe(true);

    // A resident sees only walk-ins from their own tenancy on, never a previous resident's
    // visitors: ownerA "moved in" today, and wBeforeLeave was recorded three days ago
    await t.prisma.tenancy.update({
      where: { id: ownerA.tenancyId },
      data: { startDate: new Date(`${today}T00:00:00.000Z`) },
    });
    await t.prisma.walkIn.update({
      where: { id: wBeforeLeave.id },
      data: { createdAt: new Date(Date.now() - 3 * 86_400_000) },
    });
    const ownerWalkIns = (
      await get(`/tenant/accounts/${ownerA.tenant.id}/walk-ins`, 200, ownerA.session)
    ).data as any[];
    expect(ownerWalkIns.some((w) => w.id === wBeforeLeave.id)).toBe(false);
    expect(ownerWalkIns.some((w) => w.id === wAfterLeave.id)).toBe(true);

    // With passes switched off on the property, decide and entry are 404
    await t.prisma.property.update({
      where: { id: propA.id },
      data: { visitorPassesEnabled: false },
    });
    await post(`/gate/walk-ins/${wAfterLeave.id}/decide`, { admit: true }, 404, guardA);
    await post(`/gate/walk-ins/${wVacant.id}/entry`, {}, 404, guardA);
  });
});

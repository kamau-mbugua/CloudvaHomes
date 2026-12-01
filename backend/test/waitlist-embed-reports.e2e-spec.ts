import sharp from 'sharp';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import {
  encryptWaitlistToken,
  generateWaitlistToken,
  hashWaitlistToken,
} from '../src/modules/applicants/waitlist-rules.js';
import { WaitlistService } from '../src/modules/applicants/waitlist.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
  addMember,
  auth,
  clearRateLimits,
  createPlatformAdmin,
  createTestApp,
  followShortLink,
  lastCode,
  login,
  onboardOrg,
  resetDb,
  roleId,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;
const JOB_SECRET = 'waitlist-purge-test-secret-0123456789abcdef';
const GSM7_FORBIDDEN = /[—–·‘’“”…]/;

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

function smsMessagesTo(phone: string): string[] {
  return outbox.filter((m) => m.channel === 'sms' && m.to === phone).map((m) => m.text);
}

function allShortLinksIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/go\.[^/\s]+\/[0-9A-Za-z]{8,16}\b/g)].map((m) => m[0]);
}

function stopTokenFromAppUrl(resolvedUrl: string): string {
  const m = /\/waitlist\/stop\/([A-Za-z0-9_-]+)$/.exec(resolvedUrl);
  if (!m) throw new Error(`Expected /waitlist/stop/{token}, got: ${resolvedUrl}`);
  return m[1]!;
}

describe('Phase 15 Slice 4 — Waitlist, embeddable list, and vacancy reports (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let realJpeg: Buffer;

  const get = async (s: Session, path: string, status = 200) =>
    check(await t.http().get(`/api/v1${path}`).set(auth(s)), status);
  const post = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().post(`/api/v1${path}`).set(auth(s)).send(body), status);
  const patch = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().patch(`/api/v1${path}`).set(auth(s)).send(body), status);
  const put = async (s: Session, path: string, body: object, status = 200) =>
    check(await t.http().put(`/api/v1${path}`).set(auth(s)).send(body), status);
  const del = async (s: Session, path: string, status = 200) =>
    check(await t.http().delete(`/api/v1${path}`).set(auth(s)), status);

  const runPurge = async (now: Date, status = 200) =>
    check(
      await t
        .http()
        .post('/api/v1/internal/jobs/applicant-purge')
        .set('Authorization', `Bearer ${JOB_SECRET}`)
        .send({ now: now.toISOString() }),
      status,
    );

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    realJpeg = await sharp({
      create: { width: 1000, height: 700, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
    t = await createTestApp();
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    delete process.env.JOBS_SHARED_SECRET;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Amani Homes',
      kind: 'AGENCY',
      ownerEmail: 'amani-owner@example.invalid',
      ownerPhone: '+254700000801',
    }));
    await t.prisma.smsAccount.upsert({
      where: { orgId },
      create: { orgId, balance: 2_000 },
      update: { balance: 2_000 },
    });
  });

  async function uploadVacancyPhoto(s: Session, filename = 'photo.jpg'): Promise<string> {
    const res = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(s))
        .field('purpose', 'VACANCY_PHOTO')
        .attach('file', realJpeg, { filename, contentType: 'image/jpeg' }),
      201,
    );
    return res.data.id as string;
  }

  let landlordSeq = 1;
  async function createLandlordForAgency(s: Session, label = '1'): Promise<string> {
    const num = String(landlordSeq++).padStart(4, '0');
    const landlord = (
      await post(
        s,
        '/landlords',
        {
          kind: 'INDIVIDUAL',
          name: `Owner ${label}`,
          phone: `+25470009${num}`,
        },
        201,
      )
    ).data;
    return landlord.id as string;
  }

  async function createPropertyAndUnit(
    s: Session,
    opts?: {
      landlordId?: string;
      name?: string;
      code?: string;
      unitNumber?: string;
      rentKes?: number;
    },
  ) {
    const landlordId = opts?.landlordId ?? (await createLandlordForAgency(s, opts?.code ?? '1'));
    const prop = (
      await post(
        s,
        '/properties',
        {
          landlordId,
          name: opts?.name ?? 'Sunrise Courts',
          code: opts?.code ?? 'SC',
          location: 'Kilimani, Nairobi',
        },
        201,
      )
    ).data;
    const unit = (
      await post(
        s,
        '/units',
        {
          propertyId: prop.id,
          number: opts?.unitNumber ?? 'A1',
          rentAmount: KES(opts?.rentKes ?? 35_000),
        },
        201,
      )
    ).data;
    return { landlordId, prop, unit };
  }

  async function publishSite(s: Session, slug = 'amani-homes', businessName = 'Amani Homes') {
    await patch(s, '/host/site', {
      slug,
      businessName,
      contactPhone: '0712345678',
      whatsappPhone: '0712345678',
      published: true,
    });
  }

  async function createDraftVacancyWithPhoto(
    s: Session,
    unitId: string,
    opts?: { title?: string; bedrooms?: number | null; rentKes?: number },
  ) {
    const v = (
      await post(
        s,
        '/vacancies',
        {
          unitId,
          title: opts?.title ?? 'Sunny 2BR in Kilimani',
          ...(opts?.bedrooms !== undefined ? { bedrooms: opts.bedrooms } : { bedrooms: 2 }),
          ...(opts?.rentKes !== undefined ? { rentAmount: KES(opts.rentKes) } : {}),
        },
        201,
      )
    ).data;
    const photo = await uploadVacancyPhoto(s, `${unitId.slice(0, 6)}.jpg`);
    await put(s, `/vacancies/${v.id}/photos`, { uploadIds: [photo] });
    return v;
  }

  async function verifyAndJoinPublic(
    slug: string,
    phone: string,
    body: {
      name?: string;
      propertyId?: string | null;
      minBedrooms?: number | null;
      maxRent?: number | null;
      consent?: boolean;
    } = {},
    ip = '203.0.113.10',
  ) {
    check(
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/waitlist/verify`)
        .set('X-Forwarded-For', ip)
        .send({ phone }),
      202,
    );
    const code = lastCode(phone);
    return t
      .http()
      .post(`/api/v1/public/sites/${slug}/waitlist`)
      .set('X-Forwarded-For', ip)
      .send({
        name: body.name ?? 'Jane Wanjiru',
        phone,
        code,
        ...(body.propertyId !== undefined ? { propertyId: body.propertyId } : {}),
        ...(body.minBedrooms !== undefined ? { minBedrooms: body.minBedrooms } : {}),
        ...(body.maxRent !== undefined ? { maxRent: body.maxRent } : {}),
        consent: body.consent ?? true,
      });
  }

  it('1. public joining: verifies phone, stores criteria with 90d expiry and main-app stop link, updates existing entry, enforces consent/code/rate-limits, and 404s on hosts', async () => {
    await publishSite(owner, 'amani-homes');
    const {
      landlordId,
      prop: propPublished,
      unit,
    } = await createPropertyAndUnit(owner, {
      code: 'SC',
      name: 'Sunrise Courts',
    });
    const unadvertisedProp = (
      await post(
        owner,
        '/properties',
        { landlordId, name: 'Quiet Villa', code: 'QV', location: 'Karen' },
        201,
      )
    ).data;

    // Publish one vacancy on propPublished so propPublished qualifies for public waitlist propertyId.
    const v1 = await createDraftVacancyWithPhoto(owner, unit.id);
    await post(owner, `/vacancies/${v1.id}/publish`, {});

    const phone = '+254722400001';
    outbox.length = 0;

    // Missing consent -> 422 (before burning OTP).
    check(
      await t.http().post('/api/v1/public/sites/amani-homes/waitlist/verify').send({ phone }),
      202,
    );
    const firstCode = lastCode(phone);
    check(
      await t.http().post('/api/v1/public/sites/amani-homes/waitlist').send({
        name: 'Jane Wanjiru',
        phone,
        code: firstCode,
        consent: false,
      }),
      422,
    );

    // Wrong code -> 422.
    check(
      await t.http().post('/api/v1/public/sites/amani-homes/waitlist').send({
        name: 'Jane Wanjiru',
        phone,
        code: '000000',
        consent: true,
      }),
      422,
    );

    // Valid join #1 (uses attempt #2 of 3/day for this phone+org).
    const beforeJoin = Date.now();
    const join1Res = check(
      await t
        .http()
        .post('/api/v1/public/sites/amani-homes/waitlist')
        .send({
          name: 'Jane Wanjiru',
          phone,
          code: firstCode,
          propertyId: propPublished.id,
          minBedrooms: 2,
          maxRent: KES(40_000),
          consent: true,
        }),
      200,
    ).data;

    expect(Object.keys(join1Res).sort()).toEqual(['expiresAt', 'joined']);
    expect(join1Res.joined).toBe(true);
    const expiresMs = new Date(join1Res.expiresAt).getTime();
    expect(expiresMs).toBeGreaterThanOrEqual(beforeJoin + 89.9 * 86_400_000);
    expect(expiresMs).toBeLessThanOrEqual(Date.now() + 90.1 * 86_400_000);

    const smsList1 = smsMessagesTo(phone);
    const joinedSms = smsList1[smsList1.length - 1]!;
    expect(joinedSms).toContain("Amani Homes: you're on our list.");
    expect(joinedSms).toContain('To stop:');
    expect(joinedSms).not.toMatch(GSM7_FORBIDDEN);

    const resolvedStopUrl = await followShortLink(t, joinedSms);
    expect(resolvedStopUrl).toMatch(/\/waitlist\/stop\/[A-Za-z0-9_-]+$/);
    expect(resolvedStopUrl).not.toContain('amani-homes.kodihq.co.ke');

    const dbEntry1 = await t.prisma.waitlistEntry.findFirstOrThrow({
      where: { orgId, phone },
    });
    expect(dbEntry1.status).toBe('ACTIVE');
    expect(dbEntry1.propertyId).toBe(propPublished.id);
    expect(dbEntry1.minBedrooms).toBe(2);
    expect(dbEntry1.maxRent).toBe(BigInt(KES(40_000)));

    // Joining again with the same phone (attempt #3 of 3/day) updates the SAME entry,
    // and an unadvertised propertyId is ignored (= null).
    const join2 = check(
      await verifyAndJoinPublic('amani-homes', phone, {
        name: 'Jane Updated',
        propertyId: unadvertisedProp.id,
        minBedrooms: 3,
        maxRent: KES(55_000),
      }),
      200,
    ).data;
    expect(join2.joined).toBe(true);

    const allForPhone = await t.prisma.waitlistEntry.findMany({ where: { orgId, phone } });
    expect(allForPhone).toHaveLength(1);
    expect(allForPhone[0]!.id).toBe(dbEntry1.id);
    expect(allForPhone[0]!.name).toBe('Jane Updated');
    expect(allForPhone[0]!.propertyId).toBeNull();
    expect(allForPhone[0]!.minBedrooms).toBe(3);
    expect(allForPhone[0]!.maxRent).toBe(BigInt(KES(55_000)));

    // 4th join attempt in a day from the same phone to the same org -> 429.
    check(
      await t
        .http()
        .post('/api/v1/public/sites/amani-homes/waitlist/verify')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ phone }),
      202,
    );
    const fourthCode = lastCode(phone);
    check(
      await t
        .http()
        .post('/api/v1/public/sites/amani-homes/waitlist')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({
          name: 'Jane Fourth',
          phone,
          code: fourthCode,
          consent: true,
        }),
      429,
    );

    // Host site -> 404 on both verify and join.
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Cozy Stays',
      kind: 'HOST',
      ownerEmail: 'cozy-host@example.invalid',
      ownerPhone: '+254700000899',
    });
    await patch(hostOwner, '/host/site', {
      slug: 'cozy-stays',
      businessName: 'Cozy Stays',
      published: true,
    });
    await t
      .http()
      .post('/api/v1/public/sites/cozy-stays/waitlist/verify')
      .send({ phone: '+254722400002' })
      .expect(404);
    await t
      .http()
      .post('/api/v1/public/sites/cozy-stays/waitlist')
      .send({
        name: 'Host Visitor',
        phone: '+254722400002',
        code: '123456',
        consent: true,
      })
      .expect(404);
  });

  it('2. stop link: sets REMOVED, gives identical reply on reuse or unknown token, keeps working across match SMS, re-join, site unpublish, and slug rename', async () => {
    await publishSite(owner, 'amani-homes');
    const {
      unit: u1,
      landlordId,
      prop,
    } = await createPropertyAndUnit(owner, {
      code: 'SC',
      unitNumber: 'A1',
      rentKes: 30_000,
    });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'A2', rentAmount: KES(30_000) },
        201,
      )
    ).data;
    void landlordId;

    // Person A joins, gets match SMS, joins again with new criteria -> original stop link still works!
    const phoneA = '+254722400011';
    outbox.length = 0;
    check(await verifyAndJoinPublic('amani-homes', phoneA, { minBedrooms: 1 }), 200);
    const joinedSmsA = smsMessagesTo(phoneA).at(-1)!;
    const stopUrlA = await followShortLink(t, joinedSmsA);
    const tokenA = stopTokenFromAppUrl(stopUrlA);

    // Publish vacancy on u1 -> sends waitlist_match SMS to phoneA.
    outbox.length = 0;
    const v1 = await createDraftVacancyWithPhoto(owner, u1.id, { bedrooms: 2, rentKes: 30_000 });
    await post(owner, `/vacancies/${v1.id}/publish`, {});
    const matchSmsA = smsMessagesTo(phoneA).at(-1)!;
    expect(matchSmsA).toContain('a home you asked about is free');

    // Join again with new criteria.
    await clearRateLimits(t.prisma);
    check(
      await verifyAndJoinPublic('amani-homes', phoneA, { minBedrooms: 3, maxRent: KES(50_000) }),
      200,
    );

    // Stop using the ORIGINAL token from the very first joined SMS -> sets REMOVED!
    const stopReply1 = check(
      await t.http().post(`/api/v1/public/waitlist/${tokenA}/stop`),
      200,
    ).data;
    expect(stopReply1).toEqual({ stopped: true, message: "You're off the list." });

    const entryAAfter = await t.prisma.waitlistEntry.findFirstOrThrow({
      where: { orgId, phone: phoneA },
    });
    expect(entryAAfter.status).toBe('REMOVED');

    // Using the same token again, or an unknown token, gives the exact same reply.
    const stopReplyAgain = check(
      await t.http().post(`/api/v1/public/waitlist/${tokenA}/stop`),
      200,
    ).data;
    const stopReplyUnknown = check(
      await t.http().post('/api/v1/public/waitlist/UnknownToken_0123456789abcdefghijklm/stop'),
      200,
    ).data;
    expect(stopReplyAgain).toEqual(stopReply1);
    expect(stopReplyUnknown).toEqual(stopReply1);

    // Owner go-ahead case (a): Person B joins, then the site is UNPUBLISHED -> stop link still works!
    const phoneB = '+254722400012';
    outbox.length = 0;
    check(await verifyAndJoinPublic('amani-homes', phoneB), 200);
    const joinedSmsB = smsMessagesTo(phoneB).at(-1)!;

    await patch(owner, '/host/site', { published: false });
    await t.http().get('/api/v1/public/sites/amani-homes').expect(404);

    const resolvedStopB = await followShortLink(t, joinedSmsB);
    const tokenB = stopTokenFromAppUrl(resolvedStopB);
    check(await t.http().post(`/api/v1/public/waitlist/${tokenB}/stop`), 200);
    expect(
      (await t.prisma.waitlistEntry.findFirstOrThrow({ where: { orgId, phone: phoneB } })).status,
    ).toBe('REMOVED');

    // Re-publish site, then Owner go-ahead case (b): Person C joins, then site SLUG changes -> stop link still works!
    await patch(owner, '/host/site', { published: true });
    const phoneC = '+254722400013';
    outbox.length = 0;
    check(await verifyAndJoinPublic('amani-homes', phoneC), 200);
    const joinedSmsC = smsMessagesTo(phoneC).at(-1)!;

    await patch(owner, '/host/site', { slug: 'amani-renamed' });
    const resolvedStopC = await followShortLink(t, joinedSmsC);
    const tokenC = stopTokenFromAppUrl(resolvedStopC);
    check(await t.http().post(`/api/v1/public/waitlist/${tokenC}/stop`), 200);
    expect(
      (await t.prisma.waitlistEntry.findFirstOrThrow({ where: { orgId, phone: phoneC } })).status,
    ).toBe('REMOVED');

    // Also verify public enquiries accept `WAITLIST` and `EMBED` sources (`?src=waitlist` and `?src=embed`).
    const v2 = await createDraftVacancyWithPhoto(owner, u2.id, { title: 'Garden Flat' });
    await post(owner, `/vacancies/${v2.id}/publish`, {});
    for (const [idx, src] of (['WAITLIST', 'EMBED'] as const).entries()) {
      const p = `+25472240002${idx}`;
      check(
        await t
          .http()
          .post(`/api/v1/public/sites/amani-renamed/rent/${v2.id}/verify`)
          .send({ phone: p }),
        202,
      );
      check(
        await t
          .http()
          .post(`/api/v1/public/sites/amani-renamed/rent/${v2.id}/enquiries`)
          .send({
            name: `Source ${src}`,
            phone: p,
            code: lastCode(p),
            source: src,
          }),
        200,
      );
      const appRow = await t.prisma.applicant.findFirstOrThrow({
        where: { vacancyId: v2.id, phone: p },
      });
      expect(appRow.source).toBe(src);
    }
  });

  it('3. matching on publish: texts matching entries once with ?src=waitlist, skips non-matching/removed/expired, honours notifyWaitlist=false, and reports waitlist-matches counts', async () => {
    await publishSite(owner, 'amani-homes');
    const {
      landlordId,
      prop: prop1,
      unit: u1,
    } = await createPropertyAndUnit(owner, {
      code: 'P1',
      name: 'Prop One',
      unitNumber: 'A1',
      rentKes: 35_000,
    });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop1.id, number: 'A2', rentAmount: KES(35_000) },
        201,
      )
    ).data;
    const prop2 = (
      await post(
        owner,
        '/properties',
        { landlordId, name: 'Prop Two', code: 'P2', location: 'Westlands' },
        201,
      )
    ).data;

    // Seed waitlist entries via staff endpoint + DB adjustments for expired/removed.
    const addEntry = async (
      phone: string,
      criteria: {
        propertyId?: string | null;
        minBedrooms?: number | null;
        maxRent?: number | null;
      },
    ) =>
      (
        await post(
          owner,
          '/waitlist',
          {
            name: `Person ${phone.slice(-3)}`,
            phone,
            propertyId: criteria.propertyId ?? null,
            minBedrooms: criteria.minBedrooms ?? null,
            maxRent: criteria.maxRent ?? null,
            source: 'WALK_IN',
            theyAsked: true,
          },
          201,
        )
      ).data;

    const matchExact = await addEntry('+254722400101', {
      propertyId: prop1.id,
      minBedrooms: 2,
      maxRent: KES(40_000),
    });
    const matchAny = await addEntry('+254722400102', {});
    const wrongProp = await addEntry('+254722400103', { propertyId: prop2.id });
    const tooManyBeds = await addEntry('+254722400104', { minBedrooms: 3 });
    const tooLowRent = await addEntry('+254722400105', { maxRent: KES(30_000) });
    const removedEntry = await addEntry('+254722400106', {});
    const expiredEntry = await addEntry('+254722400107', {});

    await del(owner, `/waitlist/${removedEntry.id}`);
    await t.prisma.waitlistEntry.update({
      where: { id: expiredEntry.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const vac1 = await createDraftVacancyWithPhoto(owner, u1.id, {
      title: '2BR Prop One',
      bedrooms: 2,
      rentKes: 35_000,
    });

    // Before publishing: waitlist-matches returns 2 (matchExact + matchAny).
    expect((await get(owner, `/vacancies/${vac1.id}/waitlist-matches`)).data).toEqual({ count: 2 });

    outbox.length = 0;
    await post(owner, `/vacancies/${vac1.id}/publish`, {});

    expect(smsMessagesTo(matchExact.phone)).toHaveLength(1);
    expect(smsMessagesTo(matchAny.phone)).toHaveLength(1);
    expect(smsMessagesTo(wrongProp.phone)).toHaveLength(0);
    expect(smsMessagesTo(tooManyBeds.phone)).toHaveLength(0);
    expect(smsMessagesTo(tooLowRent.phone)).toHaveLength(0);
    expect(smsMessagesTo(removedEntry.phone)).toHaveLength(0);
    expect(smsMessagesTo(expiredEntry.phone)).toHaveLength(0);

    const smsBody = smsMessagesTo(matchExact.phone)[0]!;
    expect(smsBody).toContain(
      'Amani Homes: a home you asked about is free. 2BR Prop One, KES 35,000 a month.',
    );
    expect(smsBody).not.toMatch(GSM7_FORBIDDEN);
    const links = allShortLinksIn(smsBody);
    expect(links).toHaveLength(2);
    const vacResolved = await followShortLink(t, links[0]!);
    expect(vacResolved).toBe(`https://amani-homes.kodihq.co.ke/rent/${vac1.id}?src=waitlist`);
    const stopResolved = await followShortLink(t, links[1]!);
    expect(stopResolved).toMatch(/\/waitlist\/stop\/[A-Za-z0-9_-]+$/);

    // After publishing: waitlist-matches returns 0.
    expect((await get(owner, `/vacancies/${vac1.id}/waitlist-matches`)).data).toEqual({ count: 0 });

    // Unpublish and publish again -> no second SMS!
    outbox.length = 0;
    await post(owner, `/vacancies/${vac1.id}/unpublish`, {});
    await post(owner, `/vacancies/${vac1.id}/publish`, {});
    expect(outbox).toHaveLength(0);

    // Clear cooldown on matchExact & matchAny, create vac2 on u2, and publish with notifyWaitlist: false -> 0 SMS!
    await t.prisma.waitlistEntry.updateMany({
      where: { id: { in: [matchExact.id, matchAny.id] } },
      data: { lastNotifiedAt: null },
    });
    const vac2 = await createDraftVacancyWithPhoto(owner, u2.id, {
      title: '2BR Quiet Unit',
      bedrooms: 2,
      rentKes: 35_000,
    });
    expect((await get(owner, `/vacancies/${vac2.id}/waitlist-matches`)).data).toEqual({ count: 2 });
    outbox.length = 0;
    await post(owner, `/vacancies/${vac2.id}/publish`, { notifyWaitlist: false });
    expect(outbox).toHaveLength(0);
  });

  it('4. caps: skips an entry texted yesterday (and never texts it later for that vacancy) and caps publish sends at 300 oldest entries', async () => {
    await publishSite(owner, 'amani-homes');
    const { prop, unit: u1 } = await createPropertyAndUnit(owner, {
      code: 'CP',
      unitNumber: 'C1',
      rentKes: 30_000,
    });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'C2', rentAmount: KES(30_000) },
        201,
      )
    ).data;

    // Entry texted yesterday for another vacancy.
    const recentEntry = (
      await post(
        owner,
        '/waitlist',
        {
          name: 'Texted Yesterday',
          phone: '+254722400200',
          source: 'WALK_IN',
          theyAsked: true,
        },
        201,
      )
    ).data;
    await t.prisma.waitlistEntry.update({
      where: { id: recentEntry.id },
      data: { lastNotifiedAt: new Date(Date.now() - 24 * 3_600_000) },
    });

    const vac1 = await createDraftVacancyWithPhoto(owner, u1.id, {
      title: 'Cooldown Vacancy',
      bedrooms: 2,
      rentKes: 30_000,
    });
    expect((await get(owner, `/vacancies/${vac1.id}/waitlist-matches`)).data).toEqual({ count: 0 });

    outbox.length = 0;
    await post(owner, `/vacancies/${vac1.id}/publish`, {});
    expect(smsMessagesTo(recentEntry.phone)).toHaveLength(0);

    // Even 5 days later, if vac1 is unpublished and republished, recentEntry is NOT texted for vac1.
    await t.prisma.waitlistEntry.update({
      where: { id: recentEntry.id },
      data: { lastNotifiedAt: new Date(Date.now() - 5 * 86_400_000) },
    });
    await post(owner, `/vacancies/${vac1.id}/unpublish`, {});
    expect((await get(owner, `/vacancies/${vac1.id}/waitlist-matches`)).data).toEqual({ count: 0 });
    await post(owner, `/vacancies/${vac1.id}/publish`, {});
    expect(smsMessagesTo(recentEntry.phone)).toHaveLength(0);

    // Remove recentEntry, then insert 301 active matching entries directly -> exactly 300 oldest get SMS!
    await del(owner, `/waitlist/${recentEntry.id}`);

    const cipher = t.app.get(FieldCipher);
    const baseCreated = Date.now() - 10 * 86_400_000;
    const expires = new Date(Date.now() + 80 * 86_400_000);
    const bulkRows = Array.from({ length: 301 }, (_, idx) => {
      const tok = generateWaitlistToken();
      const phone = `+254733${String(100_000 + idx).padStart(6, '0')}`;
      return {
        orgId,
        name: `Waiter ${idx}`,
        phone,
        propertyId: prop.id,
        minBedrooms: 1,
        maxRent: BigInt(KES(35_000)),
        status: 'ACTIVE' as const,
        source: 'WEBSITE' as const,
        consentAt: new Date(baseCreated + idx * 1_000),
        expiresAt: expires,
        removeTokenHash: hashWaitlistToken(tok),
        removeTokenEnc: encryptWaitlistToken(cipher, orgId, tok),
        createdAt: new Date(baseCreated + idx * 1_000),
      };
    });
    await t.prisma.waitlistEntry.createMany({ data: bulkRows });

    const vac2 = await createDraftVacancyWithPhoto(owner, u2.id, {
      title: '300 Cap Vacancy',
      bedrooms: 2,
      rentKes: 30_000,
    });
    expect((await get(owner, `/vacancies/${vac2.id}/waitlist-matches`)).data).toEqual({
      count: 300,
    });

    outbox.length = 0;
    await post(owner, `/vacancies/${vac2.id}/publish`, {});

    const matchMessages = outbox.filter(
      (m) => m.channel === 'sms' && m.text.includes('300 Cap Vacancy'),
    );
    expect(matchMessages).toHaveLength(300);
    // The 301st (newest, idx=300) was NOT texted, while idx=0 (oldest) WAS texted.
    expect(matchMessages.some((m) => m.to === bulkRows[0]!.phone)).toBe(true);
    expect(matchMessages.some((m) => m.to === bulkRows[300]!.phone)).toBe(false);
  });

  it('5. staff API: enforces theyAsked & duplicate check, scopes list/remove by property, supports adding from an applicant, blocks accountants (403) and hosts (409), and omits PII from audit logs', async () => {
    await publishSite(owner, 'amani-homes');
    const {
      landlordId,
      prop: propA,
      unit: uA,
    } = await createPropertyAndUnit(owner, {
      code: 'PA',
      name: 'Property Alpha',
      unitNumber: 'A1',
      rentKes: 38_000,
    });
    const propB = (
      await post(
        owner,
        '/properties',
        { landlordId, name: 'Property Beta', code: 'PB', location: 'Lavington' },
        201,
      )
    ).data;

    // Missing `theyAsked: true` -> 422.
    await post(
      owner,
      '/waitlist',
      {
        name: 'Secret WaiterName',
        phone: '+254722555101',
        source: 'WALK_IN',
        theyAsked: false,
      },
      422,
    );

    outbox.length = 0;
    const entryA = (
      await post(
        owner,
        '/waitlist',
        {
          name: 'Secret WaiterAlpha',
          phone: '+254722555101',
          propertyId: propA.id,
          minBedrooms: 2,
          maxRent: KES(40_000),
          source: 'WALK_IN',
          theyAsked: true,
        },
        201,
      )
    ).data;
    expect(smsMessagesTo('+254722555101')).toHaveLength(1);

    // Second active entry for the same phone -> 409 WAITLIST_EXISTS.
    const dup = await post(
      owner,
      '/waitlist',
      {
        name: 'Duplicate Person',
        phone: '0722555101',
        source: 'PHONE',
        theyAsked: true,
      },
      409,
    );
    expect(dup.error.code).toBe('WAITLIST_EXISTS');

    const entryB = (
      await post(
        owner,
        '/waitlist',
        {
          name: 'Secret WaiterBeta',
          phone: '+254722555102',
          propertyId: propB.id,
          source: 'PHONE',
          theyAsked: true,
        },
        201,
      )
    ).data;
    const entryAny = (
      await post(
        owner,
        '/waitlist',
        {
          name: 'Secret WaiterAny',
          phone: '+254722555103',
          source: 'REFERRAL',
          theyAsked: true,
        },
        201,
      )
    ).data;

    // Caretaker limited to propA sees propA + org-wide (null propertyId), never propB.
    const caretakerRoleId = await roleId(t, owner, 'CARETAKER');
    await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Care',
        lastName: 'Taker',
        email: 'caretaker-a@example.invalid',
        phone: '+254700000811',
        roleId: caretakerRoleId,
        propertyIds: [propA.id],
      },
      201,
    );
    const caretakerA = await acceptInvite(t, 'caretaker-a@example.invalid');

    const scopedList = (await get(caretakerA, '/waitlist')).data as { id: string }[];
    expect(scopedList.map((e) => e.id).sort((a, b) => a.localeCompare(b))).toEqual(
      [entryA.id as string, entryAny.id as string].sort((a, b) => a.localeCompare(b)),
    );

    // Add from an applicant (using applicant detail fields: name, phone, property, bedrooms, rentAmount).
    const vacA = await createDraftVacancyWithPhoto(owner, uA.id, {
      title: 'Alpha 3BR',
      bedrooms: 3,
      rentKes: 38_000,
    });
    const appCreated = (
      await post(
        owner,
        '/applicants',
        {
          vacancyId: vacA.id,
          name: 'Secret FromApplicant',
          phone: '+254722555104',
          source: 'WHATSAPP',
        },
        201,
      )
    ).data;
    const appDetail = (await get(owner, `/applicants/${appCreated.id}`)).data;
    expect(appDetail.vacancy.bedrooms).toBe(3);

    const fromApplicantEntry = (
      await post(
        owner,
        '/waitlist',
        {
          name: appDetail.name,
          phone: appDetail.phone,
          propertyId: appDetail.property.id,
          minBedrooms: appDetail.vacancy.bedrooms,
          maxRent: appDetail.vacancy.rentAmount,
          source: appDetail.source,
          theyAsked: true,
        },
        201,
      )
    ).data;
    expect(fromApplicantEntry.propertyId).toBe(propA.id);
    expect(fromApplicantEntry.minBedrooms).toBe(3);
    expect(fromApplicantEntry.maxRent).toBe(KES(38_000));

    // Staff remove sets REMOVED with NO SMS.
    outbox.length = 0;
    const removed = (await del(owner, `/waitlist/${entryB.id}`)).data;
    expect(removed.status).toBe('REMOVED');
    expect(outbox).toHaveLength(0);

    // Accountant (no applicants:view or applicants:update) -> 403.
    const accountant = await addMember(t, owner, {
      email: 'acct@example.invalid',
      phone: '+254700000812',
      role: 'ACCOUNTANT',
    });
    await get(accountant, '/waitlist', 403);
    await post(
      accountant,
      '/waitlist',
      { name: 'Nope', phone: '+254722555199', source: 'WALK_IN', theyAsked: true },
      403,
    );

    // Host organisation -> 409 HOST_ORG_NO_APPLICANTS.
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Host Stays',
      kind: 'HOST',
      ownerEmail: 'host-s5@example.invalid',
      ownerPhone: '+254700000813',
    });
    const hostListErr = await get(hostOwner, '/waitlist', 409);
    expect(hostListErr.error.code).toBe('HOST_ORG_NO_APPLICANTS');

    // Audit rows contain ZERO waitlist names or phone numbers.
    const waitlistAudits = await t.prisma.auditLog.findMany({
      where: {
        orgId,
        action: {
          in: [
            'waitlist.join',
            'waitlist.add',
            'waitlist.remove',
            'waitlist.stop',
            'waitlist.notify',
          ],
        },
      },
    });
    expect(waitlistAudits.length).toBeGreaterThanOrEqual(4);
    const serializedAudits = JSON.stringify(waitlistAudits);
    expect(serializedAudits).not.toContain('Secret Waiter');
    expect(serializedAudits).not.toContain('FromApplicant');
    expect(serializedAudits).not.toContain('72255510');
  });

  it('6. embed headers & validation: sets frame-ancestors and omits X-Frame-Options ONLY on /embed of landlord/agency sites, keeps /rent and hosts unchanged, and validates embedOrigins', async () => {
    await publishSite(owner, 'amani-homes');

    // Default (empty embedOrigins): /embed has `frame-ancestors 'none'` and NO X-Frame-Options.
    const emptyEmbedRes = await t
      .http()
      .get('/api/v1/public/site-html?host=amani-homes.kodihq.co.ke&path=/embed');
    expect(emptyEmbedRes.status).toBe(200);
    expect(emptyEmbedRes.headers['content-security-policy']).toContain("frame-ancestors 'none';");
    expect(emptyEmbedRes.headers['x-frame-options']).toBeUndefined();

    // Configure embedOrigins -> /embed has `frame-ancestors https://agency.example` and NO X-Frame-Options.
    const savedSite = (
      await patch(owner, '/host/site', {
        embedOrigins: ['https://agency.example'],
      })
    ).data;
    expect(savedSite.embedOrigins).toEqual(['https://agency.example']);

    const pubSiteJson = check(await t.http().get('/api/v1/public/sites/amani-homes'), 200).data;
    expect(pubSiteJson.embedEnabled).toBe(true);

    const allowedEmbedRes = await t
      .http()
      .get('/api/v1/public/site-html?host=amani-homes.kodihq.co.ke&path=/embed');
    expect(allowedEmbedRes.status).toBe(200);
    expect(allowedEmbedRes.headers['content-security-policy']).toContain(
      'frame-ancestors https://agency.example;',
    );
    expect(allowedEmbedRes.headers['content-security-policy']).toContain("default-src 'self'");
    expect(allowedEmbedRes.headers['x-frame-options']).toBeUndefined();

    // `path=/rent` on the SAME site still has `frame-ancestors 'self'` and `X-Frame-Options`.
    const rentHtmlRes = await t
      .http()
      .get('/api/v1/public/site-html?host=amani-homes.kodihq.co.ke&path=/rent');
    expect(rentHtmlRes.status).toBe(200);
    expect(rentHtmlRes.headers['content-security-policy']).toContain("frame-ancestors 'self';");
    expect(rentHtmlRes.headers['x-frame-options']).toBe('SAMEORIGIN');

    // Invalid embedOrigins -> 422 (path, http://, wildcard, IP, or 6 entries).
    await patch(owner, '/host/site', { embedOrigins: ['https://agency.example/homes'] }, 422);
    await patch(owner, '/host/site', { embedOrigins: ['http://agency.example'] }, 422);
    await patch(owner, '/host/site', { embedOrigins: ['https://*.agency.example'] }, 422);
    await patch(owner, '/host/site', { embedOrigins: ['https://192.168.1.10'] }, 422);
    await patch(
      owner,
      '/host/site',
      {
        embedOrigins: [
          'https://one.example',
          'https://two.example',
          'https://three.example',
          'https://four.example',
          'https://five.example',
          'https://six.example',
        ],
      },
      422,
    );

    // Host site: embedOrigins rejected with 422, and every path (including /embed) keeps frame-ancestors 'self' + X-Frame-Options!
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Ocean Stays',
      kind: 'HOST',
      ownerEmail: 'ocean-host@example.invalid',
      ownerPhone: '+254700000820',
    });
    await patch(hostOwner, '/host/site', {
      slug: 'ocean-stays',
      businessName: 'Ocean Stays',
      published: true,
    });
    const hostSiteView = (await get(hostOwner, '/host/site')).data;
    expect(hostSiteView.embedOrigins).toBeUndefined();
    await patch(hostOwner, '/host/site', { embedOrigins: ['https://agency.example'] }, 422);

    for (const p of ['/', '/embed']) {
      const hostRes = await t
        .http()
        .get(`/api/v1/public/site-html?host=ocean-stays.kodihq.co.ke&path=${p}`);
      expect(hostRes.status).toBe(200);
      expect(hostRes.headers['content-security-policy']).toContain("frame-ancestors 'self';");
      expect(hostRes.headers['x-frame-options']).toBe('SAMEORIGIN');
    }
  });

  it('7 & 8. vacancy report & purge preservation: computes daysVacant, funnel, daysToLet, sources, property scope, 366d limit, CSVs, and keeps exact counts after applicant-purge', async () => {
    await publishSite(owner, 'amani-homes');
    const {
      landlordId,
      prop: prop1,
      unit: u1,
    } = await createPropertyAndUnit(owner, {
      code: 'R1',
      name: 'Report Towers',
      unitNumber: 'U1',
      rentKes: 40_000,
    });
    const prop2 = (
      await post(
        owner,
        '/properties',
        { landlordId, name: 'Other Towers', code: 'R2', location: 'Kileleshwa' },
        201,
      )
    ).data;
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop2.id, number: 'U2', rentAmount: KES(30_000) },
        201,
      )
    ).data;
    void u2;

    // Backdate u1 creation before report window `[2026-11-01, 2026-11-30]` (30 days).
    await t.prisma.unit.update({
      where: { id: u1.id },
      data: { createdAt: new Date('2026-01-01T09:00:00.000+03:00') },
    });

    // Open vacancy on u1, backdated to opened = 2026-11-01.
    const vac = await createDraftVacancyWithPhoto(owner, u1.id, {
      title: 'Report 2BR',
      bedrooms: 2,
      rentKes: 40_000,
    });
    await post(owner, `/vacancies/${vac.id}/publish`, {});
    await t.prisma.vacancy.update({
      where: { id: vac.id },
      data: {
        createdAt: new Date('2026-11-01T09:00:00.000+03:00'),
        publishedAt: new Date('2026-11-01T10:00:00.000+03:00'),
      },
    });

    // 3 enquiries on `vac`:
    // (1) App 1 (WHATSAPP): books viewing -> marked ATTENDED -> rejected.
    const app1 = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vac.id, name: 'PurgeApp One', phone: '+254722600001', source: 'WHATSAPP' },
        201,
      )
    ).data;
    const pastSlot1 = new Date(Date.now() + 2 * 3_600_000);
    pastSlot1.setUTCMinutes(0, 0, 0);
    const app1Booked = (
      await post(
        owner,
        `/applicants/${app1.id}/viewings`,
        { startsAt: pastSlot1.toISOString() },
        201,
      )
    ).data;
    const viewing1Id = app1Booked.viewings[0].id as string;
    await t.prisma.viewing.update({
      where: { id: viewing1Id },
      data: { startsAt: new Date(Date.now() - 2 * 3_600_000) },
    });
    await post(owner, `/viewings/${viewing1Id}/attended`, {});
    await post(owner, `/applicants/${app1.id}/reject`, { reason: 'Chose another home' });

    // (2) App 2 (FACEBOOK): books viewing (not attended) -> rejected.
    const app2 = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vac.id, name: 'PurgeApp Two', phone: '+254722600002', source: 'FACEBOOK' },
        201,
      )
    ).data;
    const futureSlot2 = new Date(Date.now() + 3 * 3_600_000);
    futureSlot2.setUTCMinutes(0, 0, 0);
    await post(
      owner,
      `/applicants/${app2.id}/viewings`,
      { startsAt: futureSlot2.toISOString() },
      201,
    );
    await post(owner, `/applicants/${app2.id}/reject`, { reason: 'Budget mismatch' });

    // (3) App 3 (WAITLIST): invited -> applies -> approved -> converted with startDate = 2026-11-16!
    // Period 2026-11-01..2026-11-30: vacant Nov 1..15 (15 days), let Nov 16..30 (15 days), daysToLet = 15!
    const app3 = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vac.id, name: 'Winner Three', phone: '+254722600003', source: 'WAITLIST' },
        201,
      )
    ).data;
    const inviteRes = (await post(owner, `/applicants/${app3.id}/invite`, {})).data;
    const applyTok = /\/apply\/([A-Za-z0-9_-]+)$/.exec(inviteRes.link)![1]!;
    const idUpload = check(
      await t
        .http()
        .post(`/api/v1/public/applications/${applyTok}/documents`)
        .field('kind', 'ID_DOCUMENT')
        .attach('file', realJpeg, { filename: 'id.jpg', contentType: 'image/jpeg' }),
      201,
    ).data;
    expect(idUpload.id).toBeTruthy();
    check(
      await t.http().post(`/api/v1/public/applications/${applyTok}`).send({
        firstName: 'Winner',
        lastName: 'Three',
        idNumber: '33445566',
        incomeRange: 'FROM_100K_TO_250K',
        occupants: 2,
        consent: true,
      }),
      200,
    );
    await post(owner, `/applicants/${app3.id}/approve`, {});
    await post(owner, `/applicants/${app3.id}/convert`, {
      startDate: '2026-11-16',
      issueMoveInInvoice: false,
    });

    // Pin closedAt on vac to 2026-11-16 so `daysOpen` is deterministic (15 days).
    await t.prisma.vacancy.update({
      where: { id: vac.id },
      data: { closedAt: new Date('2026-11-16T11:00:00.000+03:00') },
    });

    // Range > 366 days apart -> 422.
    await get(owner, '/reports/vacancies?from=2025-01-01&to=2026-01-10', 422);

    const reportBefore = (
      await get(owner, `/reports/vacancies?from=2026-11-01&to=2026-11-30&propertyId=${prop1.id}`)
    ).data;

    expect(reportBefore.units).toHaveLength(1);
    expect(reportBefore.units[0]).toMatchObject({
      unit: { id: u1.id, number: 'U1' },
      daysVacant: 15,
      vacantNow: false,
    });
    expect(reportBefore.vacancies).toHaveLength(1);
    expect(reportBefore.vacancies[0]).toMatchObject({
      id: vac.id,
      status: 'CLOSED',
      closeReason: 'TENANCY_STARTED',
      opened: '2026-11-01',
      closed: '2026-11-16',
      daysOpen: 15,
      daysToLet: 15,
      funnel: {
        enquiries: 3,
        viewingsBooked: 2,
        viewingsAttended: 1,
        applied: 1,
        approved: 1,
        converted: 1,
      },
    });
    expect(reportBefore.sources).toEqual({
      WHATSAPP: 1,
      FACEBOOK: 1,
      WAITLIST: 1,
    });
    expect(reportBefore.totals).toMatchObject({
      units: 1,
      averageDaysVacant: 15,
      vacancies: 1,
      medianDaysToLet: 15,
      funnel: {
        enquiries: 3,
        viewingsBooked: 2,
        viewingsAttended: 1,
        applied: 1,
        approved: 1,
        converted: 1,
      },
    });

    // Staff member limited to prop2 does NOT see prop1's units or vacancies.
    const reportViewerRole = (
      await post(owner, '/roles', { name: 'Property Viewer', permissions: ['reports:view'] }, 201)
    ).data;
    await post(
      owner,
      '/users/invitations',
      {
        firstName: 'Scoped',
        lastName: 'Viewer',
        email: 'scoped-report@example.invalid',
        phone: '+254700000830',
        roleId: reportViewerRole.id,
        propertyIds: [prop2.id],
      },
      201,
    );
    const scopedViewer = await acceptInvite(t, 'scoped-report@example.invalid');
    const scopedReport = (
      await get(scopedViewer, '/reports/vacancies?from=2026-11-01&to=2026-11-30')
    ).data;
    expect(scopedReport.vacancies).toHaveLength(0);
    expect(scopedReport.units.map((x: { unit: { number: string } }) => x.unit.number)).toEqual([
      'U2',
    ]);
    await get(
      scopedViewer,
      `/reports/vacancies?from=2026-11-01&to=2026-11-30&propertyId=${prop1.id}`,
      404,
    );

    // CSV works for both `part=vacancies` (and default) and `part=units`.
    const csvVacRes = await t
      .http()
      .get(
        `/api/v1/reports/vacancies?from=2026-11-01&to=2026-11-30&propertyId=${prop1.id}&format=csv&part=vacancies`,
      )
      .set(auth(owner));
    expect(csvVacRes.status).toBe(200);
    expect(csvVacRes.headers['content-type']).toContain('text/csv');
    expect(csvVacRes.text).toContain('Days to let');
    expect(csvVacRes.text).toContain('Report 2BR');

    const csvUnitsRes = await t
      .http()
      .get(
        `/api/v1/reports/vacancies?from=2026-11-01&to=2026-11-30&propertyId=${prop1.id}&format=csv&part=units`,
      )
      .set(auth(owner));
    expect(csvUnitsRes.status).toBe(200);
    expect(csvUnitsRes.headers['content-type']).toContain('text/csv');
    expect(csvUnitsRes.text).toContain('Days vacant');
    expect(csvUnitsRes.text).toContain('U1');

    // Test 8: backdate the two rejected applicants' closedAt to 2026-06-01, run applicant-purge
    // 6 months + 1 day later (2026-12-02), and verify the report funnel & sources are UNCHANGED!
    await t.prisma.applicant.updateMany({
      where: { id: { in: [app1.id, app2.id] } },
      data: { closedAt: new Date('2026-06-01T12:00:00.000+03:00') },
    });

    const purgeOut = (await runPurge(new Date('2026-12-02T01:40:00.000+03:00'))).data;
    expect(purgeOut.applicants).toBe(2);
    expect(await t.prisma.applicant.findUnique({ where: { id: app1.id } })).toBeNull();
    expect(await t.prisma.applicant.findUnique({ where: { id: app2.id } })).toBeNull();

    const reportAfterPurge = (
      await get(owner, `/reports/vacancies?from=2026-11-01&to=2026-11-30&propertyId=${prop1.id}`)
    ).data;
    expect(reportAfterPurge.vacancies[0].funnel).toEqual(reportBefore.vacancies[0].funnel);
    expect(reportAfterPurge.sources).toEqual(reportBefore.sources);
    expect(reportAfterPurge.totals).toEqual(reportBefore.totals);

    // Inspect `vacancy.purgedCounts` directly: counts only, zero PII or IDs!
    const vacAfterPurge = await t.prisma.vacancy.findUniqueOrThrow({ where: { id: vac.id } });
    expect(vacAfterPurge.purgedCounts).toEqual({
      enquiries: 2,
      viewingsBooked: 2,
      viewingsAttended: 1,
      applied: 0,
      approved: 0,
      converted: 0,
      sources: { WHATSAPP: 1, FACEBOOK: 1 },
    });
    const purgedJson = JSON.stringify(vacAfterPurge.purgedCounts);
    expect(purgedJson).not.toContain('PurgeApp');
    expect(purgedJson).not.toContain('72260000');
  });

  it('9. waitlist retention: applicant-purge deletes REMOVED and expired waitlist entries (and their notices) while keeping active unexpired ones', async () => {
    await publishSite(owner, 'amani-homes');
    const { unit } = await createPropertyAndUnit(owner, { code: 'WT', unitNumber: 'W1' });

    const activeKeep = (
      await post(
        owner,
        '/waitlist',
        { name: 'Keep Active', phone: '+254722700001', source: 'WALK_IN', theyAsked: true },
        201,
      )
    ).data;
    const removedDel = (
      await post(
        owner,
        '/waitlist',
        { name: 'Delete Removed', phone: '+254722700002', source: 'WALK_IN', theyAsked: true },
        201,
      )
    ).data;
    const expiredDel = (
      await post(
        owner,
        '/waitlist',
        { name: 'Delete Expired', phone: '+254722700003', source: 'WALK_IN', theyAsked: true },
        201,
      )
    ).data;

    // Publish a vacancy so all 3 have WaitlistNotice rows, then mark removedDel REMOVED and expire expiredDel.
    const vac = await createDraftVacancyWithPhoto(owner, unit.id);
    await post(owner, `/vacancies/${vac.id}/publish`, {});
    expect(await t.prisma.waitlistNotice.count({ where: { vacancyId: vac.id } })).toBe(3);

    await del(owner, `/waitlist/${removedDel.id}`);
    const now = new Date('2026-12-02T01:40:00.000+03:00');
    await t.prisma.waitlistEntry.update({
      where: { id: expiredDel.id },
      data: { expiresAt: new Date(now.getTime() - 1_000) },
    });
    await t.prisma.waitlistEntry.update({
      where: { id: activeKeep.id },
      data: { expiresAt: new Date(now.getTime() + 30 * 86_400_000) },
    });

    const res = (await runPurge(now)).data;
    expect(res).toEqual({ applicants: 0, notices: 0, waitlist: 2 });

    expect(await t.prisma.waitlistEntry.findUnique({ where: { id: removedDel.id } })).toBeNull();
    expect(await t.prisma.waitlistEntry.findUnique({ where: { id: expiredDel.id } })).toBeNull();
    expect(
      await t.prisma.waitlistEntry.findUnique({ where: { id: activeKeep.id } }),
    ).not.toBeNull();
    // Cascaded notices for deleted entries are gone; activeKeep's notice remains.
    expect(await t.prisma.waitlistNotice.count({ where: { vacancyId: vac.id } })).toBe(1);
  });

  it('10. hosts unchanged: short-stay host public site payload, headers, and vacancy report rejection stay intact', async () => {
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Savanna Stays',
      kind: 'HOST',
      ownerEmail: 'savanna@example.invalid',
      ownerPhone: '+254700000840',
    });
    await patch(hostOwner, '/host/site', {
      slug: 'savanna-stays',
      businessName: 'Savanna Stays',
      published: true,
    });

    const pubHost = check(await t.http().get('/api/v1/public/sites/savanna-stays'), 200).data;
    expect(pubHost.kind).toBe('HOST');
    expect(pubHost.embedEnabled).toBeUndefined();
    expect(pubHost.rentProperties).toBeUndefined();

    await get(hostOwner, '/reports/vacancies', 409);
  });

  it('11. (review) concurrent texting runs never text twice or fail, and a failed run does not fail the publish', async () => {
    await publishSite(owner, 'amani-homes');
    const { prop, unit: u1 } = await createPropertyAndUnit(owner, { code: 'RV', unitNumber: 'R1' });
    const u2 = (
      await post(
        owner,
        '/units',
        { propertyId: prop.id, number: 'R2', rentAmount: KES(35_000) },
        201,
      )
    ).data;
    const entry = (
      await post(
        owner,
        '/waitlist',
        { name: 'Race Waiter', phone: '+254722500300', source: 'WALK_IN', theyAsked: true },
        201,
      )
    ).data;

    const vacA = await createDraftVacancyWithPhoto(owner, u1.id, { title: 'Race Home A' });
    const vacB = await createDraftVacancyWithPhoto(owner, u2.id, { title: 'Race Home B' });
    await post(owner, `/vacancies/${vacA.id}/publish`, { notifyWaitlist: false });
    await post(owner, `/vacancies/${vacB.id}/publish`, { notifyWaitlist: false });

    const waitlist = t.app.get(WaitlistService);
    const run = (v: { id: string }, title: string) =>
      waitlist.notifyMatchesForPublishedVacancy({
        id: v.id,
        orgId,
        propertyId: prop.id,
        title,
        bedrooms: 2,
        rentAmount: BigInt(KES(35_000)),
        siteSlug: 'amani-homes',
        businessName: 'Amani Homes',
      });

    // Same vacancy twice at once (a quick unpublish and publish): one SMS, and neither run fails.
    outbox.length = 0;
    const same = await Promise.all([run(vacA, 'Race Home A'), run(vacA, 'Race Home A')]);
    expect(same.map((r) => r.sent).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(smsMessagesTo(entry.phone)).toHaveLength(1);
    expect(await t.prisma.waitlistNotice.count({ where: { vacancyId: vacA.id } })).toBe(1);

    // Two different vacancies at once: the 3-day limit still allows only one SMS.
    await t.prisma.waitlistNotice.deleteMany({});
    await t.prisma.waitlistEntry.update({
      where: { id: entry.id },
      data: { lastNotifiedAt: null },
    });
    outbox.length = 0;
    const both = await Promise.all([run(vacA, 'Race Home A'), run(vacB, 'Race Home B')]);
    expect(both.map((r) => r.sent).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(smsMessagesTo(entry.phone)).toHaveLength(1);
    // The run that lost is recorded as skipped, so that vacancy never texts this entry later.
    expect(await t.prisma.waitlistNotice.count({ where: { entryId: entry.id } })).toBe(2);

    // A failure while texting after the publish commits doesn't turn the publish into an error.
    const vacC = await createDraftVacancyWithPhoto(
      owner,
      (
        await post(
          owner,
          '/units',
          { propertyId: prop.id, number: 'R3', rentAmount: KES(35_000) },
          201,
        )
      ).data.id,
      { title: 'Race Home C' },
    );
    const spy = vi
      .spyOn(waitlist, 'notifyMatchesForPublishedVacancy')
      .mockRejectedValueOnce(new Error('SMS provider down'));
    try {
      const published = (await post(owner, `/vacancies/${vacC.id}/publish`, {})).data;
      expect(published.status).toBe('PUBLISHED');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

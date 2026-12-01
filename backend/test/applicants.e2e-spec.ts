import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { outbox } from '../src/modules/notifications/senders.js';
import {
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
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => major * 100;

type Res = { status: number; body: any; headers: Record<string, string> };
const check = (res: Res, status: number) => {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
};

const BACKFILL_SQL = readFileSync(
  resolve(
    import.meta.dirname,
    '../prisma/migrations/20261208090100_backfill_applicant_permissions/migration.sql',
  ),
  'utf8',
);

function smsMessagesTo(phone: string): string[] {
  return outbox.filter((m) => m.channel === 'sms' && m.to === phone).map((m) => m.text);
}

describe('Phase 15 Slice 2 — Enquiries, viewings and the applicant pipeline (e2e)', () => {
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

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    realJpeg = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: '#2E6B4E' },
    })
      .jpeg()
      .toBuffer();
    t = await createTestApp();
    // Listen once so concurrent supertest requests in Promise.all share one open server.
    await t.app.listen(0);
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner } = await onboardOrg(t, admin, {
      name: 'Amani Homes',
      kind: 'LANDLORD',
      ownerEmail: 'amani-owner@example.invalid',
      ownerPhone: '+254700000601',
    }));
  });

  async function setUpPublishedVacancy(opts?: {
    slug?: string;
    propCode?: string;
    propName?: string;
    unitNumber?: string;
    published?: boolean;
  }) {
    const slug = opts?.slug ?? 'amani-homes';
    await patch(owner, '/host/site', {
      slug,
      businessName: 'Amani Homes',
      contactPhone: '+254712000111',
      whatsappPhone: '+254712000111',
      published: true,
    });

    const prop = (
      await post(
        owner,
        '/properties',
        {
          name: opts?.propName ?? 'Sunrise Courts',
          code: opts?.propCode ?? 'SC',
          location: 'Kilimani, Nairobi',
        },
        201,
      )
    ).data;

    const unit = (
      await post(
        owner,
        '/units',
        {
          propertyId: prop.id,
          number: opts?.unitNumber ?? 'B2',
          rentAmount: KES(35000),
        },
        201,
      )
    ).data;

    const vacancy = (
      await post(
        owner,
        '/vacancies',
        {
          unitId: unit.id,
          title: 'Sunny 2BR in Kilimani',
          bedrooms: 2,
          bathrooms: 2,
        },
        201,
      )
    ).data;

    const uploadRes = check(
      await t
        .http()
        .post('/api/v1/uploads')
        .set(auth(owner))
        .field('purpose', 'VACANCY_PHOTO')
        .attach('file', realJpeg, { filename: 'cover.jpg', contentType: 'image/jpeg' }),
      201,
    );
    await put(owner, `/vacancies/${vacancy.id}/photos`, {
      uploadIds: [uploadRes.data.id],
    });

    if (opts?.published ?? true) {
      await post(owner, `/vacancies/${vacancy.id}/publish`, {});
    }

    return { slug, prop, unit, vacancy };
  }

  /** Sets every weekday (0..6) to have viewing windows so any day in the next 14 days offers slots. */
  async function saveEveryDaySlots(
    s: Session,
    propertyId: string,
    opts?: { startTime?: string; endTime?: string; slotMinutes?: number; capacity?: number },
  ) {
    const slots = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      startTime: opts?.startTime ?? '08:00',
      endTime: opts?.endTime ?? '18:00',
      slotMinutes: opts?.slotMinutes ?? 60,
      capacity: opts?.capacity ?? 1,
    }));
    return (await put(s, `/properties/${propertyId}/viewing-slots`, { slots })).data;
  }

  async function requestEnquiryCode(
    slug: string,
    vacancyId: string,
    phone: string,
  ): Promise<string> {
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancyId}/verify`).send({ phone }),
      202,
    );
    return lastCode(phone);
  }

  it('1. manages viewing slots, rejects overlaps or reversed times (422), enforces property scope (404), and refuses HOST orgs (409)', async () => {
    const { prop } = await setUpPublishedVacancy();
    const otherProp = (
      await post(
        owner,
        '/properties',
        { name: 'Westlands Heights', code: 'WH', location: 'Westlands' },
        201,
      )
    ).data;

    const manager = await addMember(t, owner, {
      email: 'mgr@example.invalid',
      role: 'MANAGER',
    });

    // Manager saves weekly windows.
    const saved = (
      await put(manager, `/properties/${prop.id}/viewing-slots`, {
        slots: [
          { weekday: 2, startTime: '10:00', endTime: '12:00', slotMinutes: 30, capacity: 2 },
          { weekday: 6, startTime: '09:00', endTime: '13:00', slotMinutes: 60, capacity: 1 },
        ],
      })
    ).data;
    expect(saved.slots).toHaveLength(2);
    expect(saved.nextTimes.length).toBeGreaterThan(0);

    // End before start → 422; overlapping windows on the same day → 422.
    await put(
      manager,
      `/properties/${prop.id}/viewing-slots`,
      { slots: [{ weekday: 2, startTime: '14:00', endTime: '12:00', slotMinutes: 30 }] },
      422,
    );
    await put(
      manager,
      `/properties/${prop.id}/viewing-slots`,
      {
        slots: [
          { weekday: 2, startTime: '10:00', endTime: '12:00', slotMinutes: 30 },
          { weekday: 2, startTime: '11:30', endTime: '13:00', slotMinutes: 30 },
        ],
      },
      422,
    );

    // Caretaker assigned only to otherProp gets 404 on prop.
    const caretaker = await addMember(t, owner, {
      email: 'ct@example.invalid',
      role: 'CARETAKER',
    });
    await patch(owner, `/users/${caretaker.userId}`, { propertyIds: [otherProp.id] });
    await get(caretaker, `/properties/${prop.id}/viewing-slots`, 404);
    await put(caretaker, `/properties/${prop.id}/viewing-slots`, { slots: [] }, 404);

    // HOST owner gets 409 HOST_ORG_NO_APPLICANTS.
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Cozy Stays',
      kind: 'HOST',
      ownerEmail: 'host@example.invalid',
      ownerPhone: '+254700000690',
    });
    const hostProp = (
      await post(hostOwner, '/properties', { name: 'Beach Villa', code: 'BV' }, 201)
    ).data;
    const hostErr = await get(hostOwner, `/properties/${hostProp.id}/viewing-slots`, 409);
    expect(hostErr.error.code).toBe('HOST_ORG_NO_APPLICANTS');
    expect((await get(hostOwner, '/applicants', 409)).error.code).toBe('HOST_ORG_NO_APPLICANTS');
    expect((await get(hostOwner, '/viewings', 409)).error.code).toBe('HOST_ORG_NO_APPLICANTS');
  });

  it('2. returns public bookable times within [2h, 14d], omits full slots, and 404s on unpublished vacancies or host sites', async () => {
    const { slug, prop, vacancy } = await setUpPublishedVacancy();
    await saveEveryDaySlots(owner, prop.id, {
      startTime: '10:00',
      endTime: '12:00',
      slotMinutes: 60,
      capacity: 1,
    });

    const beforeMs = Date.now();
    const res1 = check(
      await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
      200,
    ).data;
    expect(res1.times.length).toBeGreaterThan(2);

    for (const iso of res1.times as string[]) {
      const ms = Date.parse(iso);
      expect(ms).toBeGreaterThanOrEqual(beforeMs + 2 * 3_600_000 - 5_000);
      expect(ms).toBeLessThanOrEqual(beforeMs + 14 * 86_400_000 + 5_000);
    }

    // Book the first slot (capacity = 1) → omitted from viewing-times.
    const firstSlot = res1.times[0] as string;
    const phone = '+254722100001';
    const code = await requestEnquiryCode(slug, vacancy.id, phone);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Faith Njeri',
        phone,
        code,
        viewingAt: firstSlot,
      }),
      200,
    );

    const res2 = check(
      await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
      200,
    ).data;
    expect(res2.times).not.toContain(firstSlot);

    // Unpublish vacancy → 404 on viewing-times.
    await post(owner, `/vacancies/${vacancy.id}/unpublish`, {});
    await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`).expect(404);

    // Host site → 404 on viewing-times.
    const { owner: hostOwner } = await onboardOrg(t, admin, {
      name: 'Sunset Host',
      kind: 'HOST',
      ownerEmail: 'sunset@example.invalid',
      ownerPhone: '+254700000691',
    });
    await patch(hostOwner, '/host/site', {
      slug: 'sunset-host',
      businessName: 'Sunset Host',
      published: true,
    });
    await t
      .http()
      .get(`/api/v1/public/sites/sunset-host/rent/${vacancy.id}/viewing-times`)
      .expect(404);
  });

  it('3. handles public enquiry without viewing: verifies code, rejects wrong code (422), reuses open applicant + appends note, and exposes no IDs', async () => {
    const { slug, vacancy } = await setUpPublishedVacancy();
    const phone = '+254722100002';
    const code = await requestEnquiryCode(slug, vacancy.id, phone);

    // Wrong code → 422 INVALID_CODE.
    const badCode = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`)
      .send({ name: 'John Doe', phone, code: '000000', message: 'Hello' });
    expect(badCode.status).toBe(422);
    expect(badCode.body.error.code).toBe('INVALID_CODE');

    // Correct code → 200 { received: true, viewing: null }, no IDs in response.
    const ok1 = check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'John Mwangi',
        phone,
        code,
        moveInDate: '2027-01-15',
        message: 'Is parking included?',
      }),
      200,
    ).data;
    expect(ok1).toEqual({ received: true, viewing: null });
    expect(Object.keys(ok1)).toEqual(['received', 'viewing']);

    const list1 = (await get(owner, '/applicants')).data;
    expect(list1).toHaveLength(1);
    expect(list1[0]).toMatchObject({
      name: 'John Mwangi',
      phone,
      source: 'WEBSITE',
      status: 'ENQUIRY',
      moveInDate: '2027-01-15',
      message: 'Is parking included?',
    });

    // Second enquiry from the same phone updates the same applicant and appends a note.
    const code2 = await requestEnquiryCode(slug, vacancy.id, phone);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'John K. Mwangi',
        phone,
        code: code2,
        moveInDate: '2027-02-01',
        message: 'Also asking if fibre internet is installed.',
      }),
      200,
    );

    const list2 = (await get(owner, '/applicants')).data;
    expect(list2).toHaveLength(1);
    const detail = (await get(owner, `/applicants/${list2[0].id}`)).data;
    expect(detail.name).toBe('John K. Mwangi');
    expect(detail.moveInDate).toBe('2027-02-01');
    expect(detail.notes).toHaveLength(1);
    expect(detail.notes[0].body).toBe('Also asking if fibre internet is installed.');
    expect(detail.notes[0].author).toBeNull();
  });

  it('4. books a viewing from a public enquiry, sends viewing_booked SMS, and refuses invalid/full times without burning the code', async () => {
    const { slug, prop, vacancy } = await setUpPublishedVacancy();
    await saveEveryDaySlots(owner, prop.id, {
      startTime: '10:00',
      endTime: '12:00',
      slotMinutes: 60,
      capacity: 1,
    });

    const times = check(
      await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
      200,
    ).data.times as string[];
    const slot1 = times[0]!;
    const slot2 = times[1]!;

    // First person fills slot1 (capacity = 1).
    const phone1 = '+254722100010';
    const code1 = await requestEnquiryCode(slug, vacancy.id, phone1);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'First Viewer',
        phone: phone1,
        code: code1,
        viewingAt: slot1,
      }),
      200,
    );

    // Second person requests one code:
    // (a) invalid non-slot time → 422 VIEWING_TIME_INVALID (code NOT burned)
    // (b) already-full slot1 → 409 VIEWING_TIME_FULL (code NOT burned)
    // (c) available slot2 with THE SAME CODE → 200 VIEWING!
    const phone2 = '+254722100011';
    const sharedCode = await requestEnquiryCode(slug, vacancy.id, phone2);

    const invalidTimeRes = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`)
      .send({
        name: 'Second Viewer',
        phone: phone2,
        code: sharedCode,
        viewingAt: '2026-12-09T07:13:00.000Z',
      });
    expect(invalidTimeRes.status).toBe(422);
    expect(invalidTimeRes.body.error.code).toBe('VIEWING_TIME_INVALID');

    const fullTimeRes = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`)
      .send({
        name: 'Second Viewer',
        phone: phone2,
        code: sharedCode,
        viewingAt: slot1,
      });
    expect(fullTimeRes.status).toBe(409);
    expect(fullTimeRes.body.error.code).toBe('VIEWING_TIME_FULL');

    // Retry with the exact same OTP code on slot2 → succeeds!
    const bookedRes = check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Second Viewer',
        phone: phone2,
        code: sharedCode,
        viewingAt: slot2,
      }),
      200,
    ).data;
    expect(bookedRes).toEqual({
      received: true,
      viewing: { startsAt: slot2 },
    });

    const applicants = (await get(owner, '/applicants?status=VIEWING')).data;
    const secondApp = applicants.find((a: { phone: string }) => a.phone === phone2);
    expect(secondApp).toBeTruthy();
    expect(secondApp.status).toBe('VIEWING');
    expect(secondApp.nextViewing.startsAt).toBe(slot2);

    const smsList = smsMessagesTo(phone2);
    expect(smsList.some((m) => m.includes('your viewing of Sunny 2BR in Kilimani is on'))).toBe(
      true,
    );
  });

  it('5. prevents two concurrent enquiries from taking the last place on a capacity-1 viewing slot', async () => {
    const { slug, prop, vacancy } = await setUpPublishedVacancy();
    await saveEveryDaySlots(owner, prop.id, {
      startTime: '10:00',
      endTime: '11:00',
      slotMinutes: 60,
      capacity: 1,
    });

    const targetSlot = (
      check(
        await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
        200,
      ).data.times as string[]
    )[0]!;

    const phoneA = '+254722100021';
    const phoneB = '+254722100022';
    const codeA = await requestEnquiryCode(slug, vacancy.id, phoneA);
    const codeB = await requestEnquiryCode(slug, vacancy.id, phoneB);

    const [resA, resB] = await Promise.all([
      t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Racer Alpha',
        phone: phoneA,
        code: codeA,
        viewingAt: targetSlot,
      }),
      t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Racer Beta',
        phone: phoneB,
        code: codeB,
        viewingAt: targetSlot,
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const loser = resA.status === 409 ? resA : resB;
    expect(loser.body.error.code).toBe('VIEWING_TIME_FULL');

    const bookedCount = await t.prisma.viewing.count({
      where: { propertyId: prop.id, startsAt: new Date(targetSlot), status: 'BOOKED' },
    });
    expect(bookedCount).toBe(1);
  });

  it('6. enforces phone OTP rate limits (5 per 10m) and daily enquiry limits (3 per phone per org per day, even with wrong codes)', async () => {
    const { slug, vacancy } = await setUpPublishedVacancy();
    const verifyPhone = '+254722100031';

    for (let i = 0; i < 5; i++) {
      check(
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/verify`)
          .send({ phone: verifyPhone }),
        202,
      );
    }
    const sixthVerify = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/verify`)
      .send({ phone: verifyPhone });
    expect(sixthVerify.status).toBe(429);

    await clearRateLimits(t.prisma);

    // 3 wrong-code enquiries consume the daily 3/phone/org bucket; the 4th returns 429 before code check.
    const submitPhone = '+254722100032';
    for (let i = 0; i < 3; i++) {
      const r = await t
        .http()
        .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`)
        .send({ name: 'Repeat Caller', phone: submitPhone, code: '999999' });
      expect(r.status).toBe(422);
    }
    const fourthSubmit = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`)
      .send({ name: 'Repeat Caller', phone: submitPhone, code: '999999' });
    expect(fourthSubmit.status).toBe(429);
    expect(fourthSubmit.body.error.message).toBe(
      "You've already sent us a few enquiries today. We'll be in touch.",
    );
  });

  it('7. notifies scoped staff (in-app/push) on enquiries & viewings, skips unassigned caretakers & accountants, and texts viewing_staff only to recipients with no device token', async () => {
    const { slug, prop, vacancy } = await setUpPublishedVacancy();
    const otherProp = (await post(owner, '/properties', { name: 'Other Court', code: 'OC' }, 201))
      .data;
    await saveEveryDaySlots(owner, prop.id, { capacity: 2 });

    const managerWithApp = await addMember(t, owner, {
      email: 'mgr-app@example.invalid',
      phone: '+254733000101',
      role: 'MANAGER',
    });
    // Register a push device token for managerWithApp → should NOT get viewing_staff SMS.
    await post(
      managerWithApp,
      '/notifications/devices',
      { token: 'fcm-manager-device-token-12345', platform: 'android' },
      200,
    );

    const caretakerNoApp = await addMember(t, owner, {
      email: 'ct-noapp@example.invalid',
      phone: '+254733000102',
      role: 'CARETAKER',
    });
    await patch(owner, `/users/${caretakerNoApp.userId}`, { propertyIds: [prop.id] });

    const caretakerOtherProp = await addMember(t, owner, {
      email: 'ct-other@example.invalid',
      phone: '+254733000103',
      role: 'CARETAKER',
    });
    await patch(owner, `/users/${caretakerOtherProp.userId}`, { propertyIds: [otherProp.id] });

    const accountant = await addMember(t, owner, {
      email: 'acc@example.invalid',
      phone: '+254733000104',
      role: 'ACCOUNTANT',
    });

    outbox.length = 0;

    // 1. Public enquiry without viewing → APPLICANT_ENQUIRY to owner, managerWithApp, caretakerNoApp.
    const p1 = '+254722100041';
    const c1 = await requestEnquiryCode(slug, vacancy.id, p1);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Mercy Wambui',
        phone: p1,
        code: c1,
      }),
      200,
    );

    const enqNotices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'APPLICANT_ENQUIRY' },
    });
    const enqUsers = new Set(enqNotices.map((n) => n.userId));
    expect(enqUsers.has(managerWithApp.userId)).toBe(true);
    expect(enqUsers.has(caretakerNoApp.userId)).toBe(true);
    expect(enqUsers.has(caretakerOtherProp.userId)).toBe(false);
    expect(enqUsers.has(accountant.userId)).toBe(false);

    // 2. Public enquiry WITH viewing → VIEWING_BOOKED notices + viewing_staff SMS only to recipients without device tokens.
    const slot = (
      check(
        await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
        200,
      ).data.times as string[]
    )[0]!;
    const p2 = '+254722100042';
    const c2 = await requestEnquiryCode(slug, vacancy.id, p2);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Kevin Kiprop',
        phone: p2,
        code: c2,
        viewingAt: slot,
      }),
      200,
    );

    const viewNotices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'VIEWING_BOOKED' },
    });
    const viewUsers = new Set(viewNotices.map((n) => n.userId));
    expect(viewUsers.has(managerWithApp.userId)).toBe(true);
    expect(viewUsers.has(caretakerNoApp.userId)).toBe(true);
    expect(viewUsers.has(caretakerOtherProp.userId)).toBe(false);
    expect(viewUsers.has(accountant.userId)).toBe(false);

    // Caretaker without a push token got the viewing_staff SMS; manager with a push token did NOT!
    expect(smsMessagesTo('+254733000102').some((m) => m.includes('viewing on'))).toBe(true);
    expect(smsMessagesTo('+254733000101')).toHaveLength(0);
    expect(smsMessagesTo('+254733000103')).toHaveLength(0);
    expect(smsMessagesTo('+254733000104')).toHaveLength(0);
  });

  it('8. handles staff actions: walk-in creation, duplicate 409, booking/cancelling viewings, outcome timing check, silent reject, and closed-applicant 409', async () => {
    const { vacancy } = await setUpPublishedVacancy();
    const walkInPhone = '+254722100051';

    const created = (
      await post(
        owner,
        '/applicants',
        {
          vacancyId: vacancy.id,
          name: 'Samuel Ochieng',
          phone: walkInPhone,
          source: 'WALK_IN',
          message: 'Stopped by the gatehouse',
        },
        201,
      )
    ).data;
    expect(created.status).toBe('ENQUIRY');
    expect(created.source).toBe('WALK_IN');

    // Duplicate open walk-in for same phone + vacancy → 409 APPLICANT_EXISTS with applicantId.
    const dupRes = await post(
      owner,
      '/applicants',
      { vacancyId: vacancy.id, name: 'Samuel O.', phone: walkInPhone, source: 'PHONE' },
      409,
    );
    expect(dupRes.error.code).toBe('APPLICANT_EXISTS');
    expect(dupRes.error.details?.[0]?.message).toBe(created.id);

    // Staff books a future viewing on :30, then cancels it → applicant gets viewing_cancelled SMS.
    const futureHalfHour = new Date(
      Math.ceil((Date.now() + 4 * 3_600_000) / (30 * 60_000)) * (30 * 60_000),
    );
    const afterBook = (
      await post(
        owner,
        `/applicants/${created.id}/viewings`,
        { startsAt: futureHalfHour.toISOString() },
        201,
      )
    ).data;
    expect(afterBook.status).toBe('VIEWING');
    const viewing1Id = afterBook.nextViewing.id as string;

    outbox.length = 0;
    const cancelled = (
      await post(owner, `/viewings/${viewing1Id}/cancel`, { reason: 'Caretaker away' })
    ).data;
    expect(cancelled.status).toBe('CANCELLED');
    expect(
      smsMessagesTo(walkInPhone).some(
        (m) => m.includes('has been cancelled') && m.includes('Caretaker away'),
      ),
    ).toBe(true);

    // Rebook, try marking attended before start → 422 VIEWING_NOT_STARTED; move start to past → ATTENDED.
    const afterRebook = (
      await post(
        owner,
        `/applicants/${created.id}/viewings`,
        { startsAt: new Date(futureHalfHour.getTime() + 3_600_000).toISOString() },
        201,
      )
    ).data;
    const viewing2Id = afterRebook.nextViewing.id as string;

    const earlyErr = await post(owner, `/viewings/${viewing2Id}/attended`, {}, 422);
    expect(earlyErr.error.code).toBe('VIEWING_NOT_STARTED');

    await t.prisma.viewing.update({
      where: { id: viewing2Id },
      data: { startsAt: new Date(Date.now() - 10 * 60_000) },
    });
    const attended = (await post(owner, `/viewings/${viewing2Id}/attended`, {})).data;
    expect(attended.status).toBe('ATTENDED');

    // Book one more viewing, then reject the applicant → REJECTED, viewing CANCELLED, NO SMS sent!
    await post(
      owner,
      `/applicants/${created.id}/viewings`,
      { startsAt: new Date(futureHalfHour.getTime() + 7_200_000).toISOString() },
      201,
    );
    outbox.length = 0;
    const rejected = (
      await post(owner, `/applicants/${created.id}/reject`, { reason: 'Chose another unit' })
    ).data;
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.nextViewing).toBeNull();
    expect(rejected.viewings.every((v: { status: string }) => v.status !== 'BOOKED')).toBe(true);
    expect(smsMessagesTo(walkInPhone)).toHaveLength(0);

    // Acting on a closed applicant → 409 APPLICANT_CLOSED.
    expect((await post(owner, `/applicants/${created.id}/reject`, {}, 409)).error.code).toBe(
      'APPLICANT_CLOSED',
    );
    expect((await post(owner, `/applicants/${created.id}/withdraw`, {}, 409)).error.code).toBe(
      'APPLICANT_CLOSED',
    );
    expect(
      (
        await post(
          owner,
          `/applicants/${created.id}/viewings`,
          { startsAt: new Date(futureHalfHour.getTime() + 10_800_000).toISOString() },
          409,
        )
      ).error.code,
    ).toBe('APPLICANT_CLOSED');
  });

  it('9. cancels future booked viewings and texts applicants when a tenancy starts on the unit, while keeping open applicants open', async () => {
    const { slug, prop, unit, vacancy } = await setUpPublishedVacancy();
    await saveEveryDaySlots(owner, prop.id, { capacity: 3 });

    const times = check(
      await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
      200,
    ).data.times as string[];

    // Applicant 1 has a future BOOKED viewing; Applicant 2 is in ENQUIRY without a viewing.
    const phoneViewing = '+254722100061';
    const codeViewing = await requestEnquiryCode(slug, vacancy.id, phoneViewing);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Viewer One',
        phone: phoneViewing,
        code: codeViewing,
        viewingAt: times[0]!,
      }),
      200,
    );

    const phoneEnquiry = '+254722100062';
    const codeEnquiry = await requestEnquiryCode(slug, vacancy.id, phoneEnquiry);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Enquirer Two',
        phone: phoneEnquiry,
        code: codeEnquiry,
      }),
      200,
    );

    outbox.length = 0;

    // Start a tenancy on the unit → closes vacancy, cancels future BOOKED viewing, sends viewing_cancelled SMS.
    await post(
      owner,
      '/tenancies',
      {
        unitId: unit.id,
        startDate: '2026-12-01',
        tenant: { firstName: 'New', lastName: 'Tenant', phone: '0733999888' },
      },
      201,
    );

    const viewings = (await get(owner, '/viewings')).data;
    expect(viewings).toHaveLength(1);
    expect(viewings[0].status).toBe('CANCELLED');
    expect(viewings[0].cancelReason).toBe('The unit has been let');

    expect(
      smsMessagesTo(phoneViewing).some(
        (m) => m.includes('has been cancelled') && m.includes('The unit has been let'),
      ),
    ).toBe(true);
    expect(smsMessagesTo(phoneEnquiry)).toHaveLength(0);

    // Open applicants on the closed vacancy are closed as REJECTED ("The unit has been let").
    const allApps = (await get(owner, '/applicants')).data;
    expect(allApps).toHaveLength(2);
    expect(allApps.map((a: { status: string }) => a.status)).toEqual(['REJECTED', 'REJECTED']);
    expect(allApps.map((a: { closeReason: string }) => a.closeReason)).toEqual([
      'The unit has been let',
      'The unit has been let',
    ]);
  });

  it('8b. cancelling a viewing whose time has passed sends no SMS; a future one does', async () => {
    const { prop, vacancy } = await setUpPublishedVacancy();
    const phone = '+254722100092';
    const applicant = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Past Viewer', phone, source: 'PHONE' },
        201,
      )
    ).data;
    const past = new Date(Date.now() - 3_600_000);
    await t.prisma
      .$executeRaw`INSERT INTO "viewings" ("id", "orgId", "propertyId", "vacancyId", "applicantId", "startsAt", "status", "updatedAt")
      VALUES (gen_random_uuid(), ${orgId}::uuid, ${prop.id}::uuid, ${vacancy.id}::uuid, ${applicant.id}::uuid, ${past}, 'BOOKED', now())`;
    const pastViewing = (await get(owner, '/viewings')).data[0];
    outbox.length = 0;
    await post(owner, `/viewings/${pastViewing.id}/cancel`, { reason: 'Never came' });
    expect(smsMessagesTo(phone)).toHaveLength(0);

    const future = new Date(Date.now() + 2 * 86_400_000);
    future.setUTCMinutes(0, 0, 0);
    await post(
      owner,
      `/applicants/${applicant.id}/viewings`,
      { startsAt: future.toISOString() },
      201,
    );
    const booked = (await get(owner, '/viewings')).data.find(
      (v: { status: string }) => v.status === 'BOOKED',
    );
    outbox.length = 0;
    await post(owner, `/viewings/${booked.id}/cancel`, {});
    expect(smsMessagesTo(phone).some((m) => m.includes('has been cancelled'))).toBe(true);
  });

  it('9b. a viewing booked while the vacancy is closing is still cancelled by the close', async () => {
    const { prop, unit, vacancy } = await setUpPublishedVacancy();
    const applicant = (
      await post(
        owner,
        '/applicants',
        { vacancyId: vacancy.id, name: 'Late Booker', phone: '+254722100091', source: 'PHONE' },
        201,
      )
    ).data;
    const startsAt = new Date(Date.now() + 3 * 86_400_000);

    // Hold the property lock the way a booking does. Start the move-in, then book the viewing
    // and commit while the move-in is closing the vacancy.
    let moveIn!: Promise<{ status: number; body: any }>;
    await t.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${prop.id}::uuid FOR UPDATE`;
        moveIn = t
          .http()
          .post('/api/v1/tenancies')
          .set(auth(owner))
          .send({
            unitId: unit.id,
            startDate: '2026-12-01',
            tenant: { firstName: 'New', lastName: 'Tenant', phone: '0733999877' },
          })
          .then((r) => r as unknown as { status: number; body: any });
        await new Promise((r) => setTimeout(r, 400));
        await tx.$executeRaw`INSERT INTO "viewings" ("id", "orgId", "propertyId", "vacancyId", "applicantId", "startsAt", "status", "updatedAt")
          VALUES (gen_random_uuid(), ${orgId}::uuid, ${prop.id}::uuid, ${vacancy.id}::uuid, ${applicant.id}::uuid, ${startsAt}, 'BOOKED', now())`;
      },
      { timeout: 10_000 },
    );

    expect((await moveIn).status).toBe(201);
    const viewings = (await get(owner, '/viewings')).data;
    expect(viewings).toHaveLength(1);
    expect(viewings[0].status).toBe('CANCELLED');
    expect(viewings[0].cancelReason).toBe('The unit has been let');
  });

  it('10. enforces accountant 403, backfills manager & caretaker permissions idempotently, isolates orgs (404), and writes zero PII to audit_logs', async () => {
    const { slug, prop, vacancy } = await setUpPublishedVacancy();
    await saveEveryDaySlots(owner, prop.id);
    const slot = (
      check(
        await t.http().get(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/viewing-times`),
        200,
      ).data.times as string[]
    )[0]!;

    const secretName = 'UniquePrivacyPersonName';
    const secretPhone = '+254722887766';
    const secretMessage = 'ConfidentialEnquiryMessageText';
    const secretNote = 'ConfidentialStaffNoteBodyText';
    const secretReason = 'ConfidentialRejectReasonText';

    const code = await requestEnquiryCode(slug, vacancy.id, secretPhone);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: secretName,
        phone: secretPhone,
        code,
        message: secretMessage,
        viewingAt: slot,
      }),
      200,
    );

    const appRow = (await get(owner, '/applicants')).data[0];
    await post(owner, `/applicants/${appRow.id}/notes`, { body: secretNote }, 201);
    await post(owner, `/applicants/${appRow.id}/reject`, { reason: secretReason });

    // Accountant gets 403 on /applicants, /viewings, and /properties/:id/viewing-slots.
    const accountant = await addMember(t, owner, {
      email: 'acc-check@example.invalid',
      role: 'ACCOUNTANT',
    });
    expect(accountant.body.permissions.some((p) => p.startsWith('applicants:'))).toBe(false);
    await get(accountant, '/applicants', 403);
    await get(accountant, '/viewings', 403);
    await get(accountant, `/properties/${prop.id}/viewing-slots`, 403);

    // Another organisation's applicant → 404.
    const { owner: otherOwner, orgId: agencyOrgId } = await onboardOrg(t, admin, {
      name: 'Other Agency',
      kind: 'AGENCY',
      ownerEmail: 'other-agency@example.invalid',
      ownerPhone: '+254700000688',
    });
    await get(otherOwner, `/applicants/${appRow.id}`, 404);

    // Host org roles unchanged by backfill, and stripping + re-running backfill twice restores MANAGER & CARETAKER.
    const { orgId: hostOrgId } = await onboardOrg(t, admin, {
      name: 'Host Check',
      kind: 'HOST',
      ownerEmail: 'host-check@example.invalid',
      ownerPhone: '+254700000689',
    });
    const customRole = (
      await post(owner, '/roles', { name: 'Custom Viewer', permissions: ['units:view'] }, 201)
    ).data;

    for (const targetOrg of [orgId, agencyOrgId]) {
      const sysRoles = await t.prisma.role.findMany({
        where: { orgId: targetOrg, systemKey: { in: ['MANAGER', 'CARETAKER', 'ACCOUNTANT'] } },
      });
      for (const r of sysRoles) {
        await t.prisma.role.update({
          where: { id: r.id },
          data: { permissions: r.permissions.filter((p) => !p.startsWith('applicants:')) },
        });
      }
    }

    for (const stmt of BACKFILL_SQL.split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      await t.prisma.$executeRawUnsafe(stmt);
    }
    for (const stmt of BACKFILL_SQL.split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      await t.prisma.$executeRawUnsafe(stmt);
    }

    for (const key of ['MANAGER', 'CARETAKER'] as const) {
      const r = await t.prisma.role.findFirstOrThrow({ where: { orgId, systemKey: key } });
      expect(r.permissions).toEqual(
        expect.arrayContaining(['applicants:view', 'applicants:update']),
      );
      expect(new Set(r.permissions).size).toBe(r.permissions.length);
    }
    const accRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'ACCOUNTANT' },
    });
    expect(accRole.permissions.some((p) => p.startsWith('applicants:'))).toBe(false);

    const hostRoles = await t.prisma.role.findMany({ where: { orgId: hostOrgId } });
    for (const hr of hostRoles) {
      expect(hr.permissions.some((p) => p.startsWith('applicants:'))).toBe(false);
    }
    const customAfter = await t.prisma.role.findUniqueOrThrow({ where: { id: customRole.id } });
    expect(customAfter.permissions).toEqual(['units:view']);

    // Search all audit_logs JSON: zero applicant phone, name, message, note text, or close/cancel reasons!
    const audits = await t.prisma.auditLog.findMany({ where: { orgId } });
    const auditDump = JSON.stringify(audits);
    expect(auditDump).not.toContain(secretName);
    expect(auditDump).not.toContain(secretPhone);
    expect(auditDump).not.toContain('722887766');
    expect(auditDump).not.toContain(secretMessage);
    expect(auditDump).not.toContain(secretNote);
    expect(auditDump).not.toContain(secretReason);
  });

  it('11. generates ?src=whatsapp and ?src=facebook short links on share, stores FACEBOOK source, and coerces WALK_IN on public form to WEBSITE', async () => {
    const { slug, vacancy } = await setUpPublishedVacancy();

    const share1 = (await get(owner, `/vacancies/${vacancy.id}/share`)).data;
    const share2 = (await get(owner, `/vacancies/${vacancy.id}/share`)).data;
    expect(share2.shortUrl).toBe(share1.shortUrl);
    expect(share2.whatsappUrl).toBe(share1.whatsappUrl);
    expect(share2.facebookUrl).toBe(share1.facebookUrl);

    const waText = decodeURIComponent(share1.whatsappUrl.split('text=')[1]!);
    expect(await followShortLink(t, waText)).toBe(`${share1.url}?src=whatsapp`);

    const fbParam = decodeURIComponent(share1.facebookUrl.split('u=')[1]!);
    expect(await followShortLink(t, fbParam)).toBe(`${share1.url}?src=facebook`);

    // Public enquiry with source: 'FACEBOOK' → stored as FACEBOOK.
    const fbPhone = '+254722100071';
    const fbCode = await requestEnquiryCode(slug, vacancy.id, fbPhone);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Facebook Lead',
        phone: fbPhone,
        code: fbCode,
        source: 'FACEBOOK',
      }),
      200,
    );

    // Public enquiry with source: 'WALK_IN' → coerced to WEBSITE!
    const spoofPhone = '+254722100072';
    const spoofCode = await requestEnquiryCode(slug, vacancy.id, spoofPhone);
    check(
      await t.http().post(`/api/v1/public/sites/${slug}/rent/${vacancy.id}/enquiries`).send({
        name: 'Spoofed Walkin',
        phone: spoofPhone,
        code: spoofCode,
        source: 'WALK_IN',
      }),
      200,
    );

    const apps = (await get(owner, '/applicants')).data;
    const fbApp = apps.find((a: { phone: string }) => a.phone === fbPhone);
    const spoofApp = apps.find((a: { phone: string }) => a.phone === spoofPhone);
    expect(fbApp.source).toBe('FACEBOOK');
    expect(spoofApp.source).toBe('WEBSITE');
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { bookingLinkToken } from '../src/modules/stays/bookings/booking-link.js';
import { BookingsService } from '../src/modules/stays/bookings/bookings.service.js';
import {
  addMember,
  auth,
  createPlatformAdmin,
  createTestApp,
  followShortLink,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => String(major * 100);
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Minimal valid 1x1 PNG buffer (passes magic-byte image sniffing).
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const TINY_PDF = Buffer.from('%PDF-1.4\n%fake\n', 'utf8');

describe('Phase 22, slice 1 — Pre-arrival guest registration form (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let orgId: string;
  let cipher: FieldCipher;
  let bookingsService: BookingsService;

  const TODAY = todayInNairobi();

  const req = (method: 'get' | 'post' | 'patch' | 'put', s: Session | null, path: string) => {
    const r = t.http()[method](`/api/v1${path}`);
    return s ? r.set(auth(s)) : r;
  };
  const check = (res: { status: number; body: unknown }, status: number) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as { data: any; error?: { code: string; message: string; details?: any } };
  };
  const get = async (s: Session | null, path: string, status = 200) =>
    check(await req('get', s, path), status);
  const post = async (s: Session | null, path: string, body: object, status = 201) =>
    check(await req('post', s, path).send(body), status);
  const patch = async (s: Session | null, path: string, body: object, status = 200) =>
    check(await req('patch', s, path).send(body), status);
  const put = async (s: Session | null, path: string, body: object, status = 200) =>
    check(await req('put', s, path).send(body), status);

  const texts = (phone: string) =>
    outbox.filter((m) => m.channel === 'sms' && m.to === phone).map((m) => m.text);

  async function seedListing(opts?: {
    accessCode?: string;
    houseManual?: string;
    propertyCode?: string;
  }) {
    const prop = await post(host, '/properties', {
      name: `Kilimani Stays ${opts?.propertyCode ?? 'A'}`,
      code: opts?.propertyCode ?? 'KSA1',
      county: 'Nairobi',
      location: 'Kilimani',
    });
    const propertyId = prop.data.id as string;
    const listing = await post(host, '/host/listings', {
      propertyId,
      unitNumber: 'A1',
      title: 'Sunny Kilimani 2BR',
      nightlyPrice: KES(8_000),
      maxGuests: 4,
      published: true,
      ...(opts?.accessCode ? { accessCode: opts.accessCode } : {}),
      ...(opts?.houseManual ? { houseManual: opts.houseManual } : {}),
    });
    return {
      propertyId,
      unitId: listing.data.unitId as string,
      listingId: listing.data.id as string,
    };
  }

  async function createHostBooking(
    listingId: string,
    opts?: {
      checkIn?: string;
      checkOut?: string;
      guests?: number;
      guestPhone?: string;
      guestName?: string;
      guestEmail?: string;
      paid?: boolean;
    },
  ) {
    const checkIn = opts?.checkIn ?? addDays(TODAY, 3);
    const checkOut = opts?.checkOut ?? addDays(checkIn, 2);
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn,
      checkOut,
      guests: opts?.guests ?? 2,
      guest: {
        name: opts?.guestName ?? 'Amina Wanjiru',
        phone: opts?.guestPhone ?? '+254722100001',
        email: opts?.guestEmail ?? 'amina@example.invalid',
      },
    });
    const bookingId = res.data.id as string;
    if (opts?.paid) {
      await post(
        host,
        `/host/bookings/${bookingId}/payments`,
        {
          amount: res.data.total,
          method: 'CASH',
          reference: `CSH${bookingId.slice(0, 6).toUpperCase()}`,
          receivedAt: TODAY,
        },
        201,
      );
    }
    const token = bookingLinkToken(cipher, bookingId);
    return { bookingId, code: res.data.code as string, token, total: res.data.total as string };
  }

  async function uploadPhoto(token: string, buf = TINY_PNG, filename = 'id.png', status = 201) {
    const res = await t
      .http()
      .post(`/api/v1/public/bookings/${token}/registration/photos`)
      .attach('file', buf, filename);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as { data?: { id: string }; error?: { code: string; message: string } };
  }

  beforeAll(async () => {
    process.env.SITE_DOMAIN = 'kodihq.co.ke';
    t = await createTestApp();
    cipher = t.app.get(FieldCipher);
    bookingsService = t.app.get(BookingsService);
  });

  afterAll(async () => {
    delete process.env.SITE_DOMAIN;
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner: host } = await onboardOrg(t, admin, {
      name: 'Kilimani Stays Ltd',
      kind: 'HOST',
      ownerEmail: 'host-p22@example.invalid',
      ownerPhone: '+254700000221',
    }));
  });

  // ── 4. Settings ──
  it('4. settings: requires site:update, audited, guestIdPhotos on while guestRegistration off is 422', async () => {
    const caretaker = await addMember(t, host, {
      email: 'caretaker-p22@example.invalid',
      phone: '+254700000222',
      role: 'CARETAKER',
    });
    await patch(caretaker, '/host/site', { guestRegistration: true }, 403);

    // guestIdPhotos true while guestRegistration false -> 422
    await patch(host, '/host/site', { guestIdPhotos: true }, 422);
    await patch(host, '/host/site', { guestRegistration: false, guestIdPhotos: true }, 422);

    // Turning both on succeeds and is audited
    const saved = await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
    });
    expect(saved.data.guestRegistration).toBe(true);
    expect(saved.data.guestIdPhotos).toBe(true);

    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'host_site.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.after).toMatchObject({ guestRegistration: true, guestIdPhotos: true });
  });

  // ── 5. Host-made booking links ──
  it('5. host-made booking links: published site sends CONFIRMED link that opens guest page; unpublished site has no link', async () => {
    const { listingId } = await seedListing();

    // Unpublished site (even with a slug) -> no link in CONFIRMED SMS
    await patch(host, '/host/site', { slug: 'kilimani-stays', published: false });
    await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 5),
      checkOut: addDays(TODAY, 7),
      guestPhone: '+254722100010',
    });
    const unpubSms = texts('+254722100010')[0] ?? '';
    expect(unpubSms).toContain('is confirmed.');
    expect(unpubSms).not.toContain('http');

    // Published site -> CONFIRMED SMS has link, and guest page opens with it
    await patch(host, '/host/site', { published: true });
    outbox.length = 0;
    const { code } = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 8),
      checkOut: addDays(TODAY, 10),
      guestPhone: '+254722100011',
    });
    const pubSms = texts('+254722100011')[0] ?? '';
    const match = /https:\/\/\S+/.exec(pubSms);
    expect(match).toBeTruthy();
    const resolvedUrl = await followShortLink(t, match![0]);
    const token = resolvedUrl.split('/b/')[1]!;
    expect(token).toBeTruthy();

    const page = await get(null, `/public/bookings/${token}`);
    expect(page.data.code).toBe(code);
  });

  // ── 6. The form ──
  it('6. form: complete sends 1 staff notice, incomplete clears completedAt, IDs encrypted, photos cap/type/release/cross-booking, closed refusals', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
      houseRules: 'No smoking indoors.',
    });
    const { listingId } = await seedListing();
    const { bookingId, code, token } = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 3),
      checkOut: addDays(TODAY, 5),
      guests: 2,
      guestPhone: '+254722100020',
    });
    const other = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 8),
      checkOut: addDays(TODAY, 10),
      guests: 2,
      guestPhone: '+254722100021',
    });

    // Reject non-image (PDF) -> 415
    await uploadPhoto(token, TINY_PDF, 'id.pdf', 415);

    // Upload photos for this booking & test 2 * guests (4) unattached cap (Plan review change 5)
    const p1 = (await uploadPhoto(token)).data!.id;
    const p2 = (await uploadPhoto(token)).data!.id;
    const p3 = (await uploadPhoto(token)).data!.id;
    const p4 = (await uploadPhoto(token)).data!.id;
    // 5th unattached photo in 24h -> 422
    const capRes = await uploadPhoto(token, TINY_PNG, 'id5.png', 422);
    expect(capRes.error?.code).toBe('VALIDATION_FAILED');

    // Another booking's photo cannot be attached to this booking
    const otherPhoto = (await uploadPhoto(other.token)).data!.id;
    await put(
      null,
      `/public/bookings/${token}/registration`,
      {
        arrivalTime: '15:00',
        rulesAccepted: true,
        people: [
          {
            name: 'Amina Wanjiru',
            document: 'NATIONAL_ID',
            nationality: 'KE',
            idNumber: '12345678',
            photoUploadId: otherPhoto,
          },
        ],
      },
      422,
    );

    // More people than booking.guests (3 > 2) -> 422 (Plan review change 7)
    await put(
      null,
      `/public/bookings/${token}/registration`,
      {
        arrivalTime: '15:00',
        rulesAccepted: true,
        people: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
      },
      422,
    );

    // Incomplete save (fewer people: 1 < 2) succeeds with completedAt = null
    const partial = await put(null, `/public/bookings/${token}/registration`, {
      arrivalTime: '15:00',
      carPlate: 'KDA 123A',
      rulesAccepted: true,
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '12345678',
          photoUploadId: p1,
        },
      ],
    });
    expect(partial.data.completedAt).toBeNull();

    // Complete save (concurrent saves should still send only 1 staff notice — Plan review change 6)
    const completeBody = {
      arrivalTime: '15:00',
      carPlate: 'KDA 123A',
      rulesAccepted: true,
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '12345678',
          photoUploadId: p1,
        },
        {
          name: 'Baby Leo',
          document: null,
          nationality: null,
          idNumber: null,
          photoUploadId: null,
        },
      ],
    };
    const [s1, s2] = await Promise.all([
      put(null, `/public/bookings/${token}/registration`, completeBody),
      put(null, `/public/bookings/${token}/registration`, completeBody),
    ]);
    expect(s1.data.completedAt).toBeTruthy();
    expect(s2.data.completedAt).toBeTruthy();

    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, title: `Arrival details in for ${code}` },
    });
    expect(notices).toHaveLength(1);

    // Verify ID number & car plate are encrypted at rest (plaintext not stored)
    const dbReg = await t.prisma.guestRegistration.findUniqueOrThrow({
      where: { bookingId },
      include: { people: { orderBy: { position: 'asc' } } },
    });
    expect(dbReg.carPlateEnc).toBeTruthy();
    expect(Buffer.from(dbReg.carPlateEnc!).toString('utf8')).not.toContain('KDA');
    expect(dbReg.people[0]!.idNumberEnc).toBeTruthy();
    expect(Buffer.from(dbReg.people[0]!.idNumberEnc!).toString('utf8')).not.toContain('12345678');
    expect(dbReg.people[0]!.idNumberHint).toBe('678');

    // Replace photo p1 with p2 -> p1 is released (attachedAt = null, createdAt = epoch), no second notice
    await put(null, `/public/bookings/${token}/registration`, {
      ...completeBody,
      people: [{ ...completeBody.people[0], photoUploadId: p2 }, completeBody.people[1]],
    });
    const oldUpload = await t.prisma.upload.findUniqueOrThrow({ where: { id: p1 } });
    expect(oldUpload.attachedAt).toBeNull();
    expect(oldUpload.createdAt.getTime()).toBe(0);
    const noticesAfterEdit = await t.prisma.userNotification.findMany({
      where: { orgId, title: `Arrival details in for ${code}` },
    });
    expect(noticesAfterEdit).toHaveLength(1);

    // Later incomplete save clears completedAt
    const cleared = await put(null, `/public/bookings/${token}/registration`, {
      ...completeBody,
      rulesAccepted: false,
    });
    expect(cleared.data.completedAt).toBeNull();
    expect(p3 && p4).toBeTruthy();

    // Refused when registration is turned off -> 409 REGISTRATION_CLOSED
    await patch(host, '/host/site', { guestRegistration: false });
    const offRes = await put(null, `/public/bookings/${token}/registration`, completeBody, 409);
    expect(offRes.error?.code).toBe('REGISTRATION_CLOSED');
    await patch(host, '/host/site', { guestRegistration: true });

    // Refused once checked in -> 409 REGISTRATION_CLOSED
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: { status: 'CHECKED_IN' },
    });
    const checkedInRes = await put(
      null,
      `/public/bookings/${token}/registration`,
      completeBody,
      409,
    );
    expect(checkedInRes.error?.code).toBe('REGISTRATION_CLOSED');

    // Refused after check-in day -> 409 REGISTRATION_CLOSED
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        status: 'CONFIRMED',
        checkIn: new Date(`${addDays(TODAY, -1)}T00:00:00.000Z`),
      },
    });
    const pastRes = await put(null, `/public/bookings/${token}/registration`, completeBody, 409);
    expect(pastRes.error?.code).toBe('REGISTRATION_CLOSED');
  });

  it('6b. re-saving keeps saved ID numbers and photos the guest can only see masked; a renamed guest must give the number again', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
    });
    const { listingId } = await seedListing();
    const { bookingId, token } = await createHostBooking(listingId, { guests: 2 });
    const p1 = (await uploadPhoto(token)).data!.id;
    const p2 = (await uploadPhoto(token)).data!.id;
    const first = await put(null, `/public/bookings/${token}/registration`, {
      arrivalTime: '15:00',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '12345678',
          photoUploadId: p1,
        },
        {
          name: 'Otieno Juma',
          document: 'PASSPORT',
          nationality: 'UG',
          idNumber: 'B7654321',
          photoUploadId: p2,
        },
      ],
    });
    expect(first.data.completedAt).toBeTruthy();

    // The guest changes only the arrival time: the numbers come back masked, so they're kept
    const kept = {
      arrivalTime: '18:30',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          keepIdNumber: true,
          photoUploadId: p1,
        },
        {
          name: 'Otieno Juma',
          document: 'PASSPORT',
          nationality: 'UG',
          keepIdNumber: true,
          photoUploadId: p2,
        },
      ],
    };
    const again = await put(null, `/public/bookings/${token}/registration`, kept);
    expect(again.data.completedAt).toBe(first.data.completedAt);
    expect(again.data.arrivalTime).toBe('18:30');
    expect(again.data.people.map((p: { idNumber: string }) => p.idNumber)).toEqual(
      first.data.people.map((p: { idNumber: string }) => p.idNumber),
    );
    const full = await get(host, `/host/bookings/${bookingId}/registration?ids=full`);
    expect(full.data.people.map((p: { idNumber: string }) => p.idNumber)).toEqual([
      '12345678',
      'B7654321',
    ]);
    for (const id of [p1, p2]) {
      expect((await t.prisma.upload.findUniqueOrThrow({ where: { id } })).attachedAt).toBeTruthy();
    }

    // A kept number belongs to the guest it was given for: renamed, it must be given again
    const renamed = await put(
      null,
      `/public/bookings/${token}/registration`,
      { ...kept, people: [kept.people[0], { ...kept.people[1], name: 'Wanjiku Mwangi' }] },
      422,
    );
    expect(renamed.error?.details?.[0]?.field).toBe('people.1.idNumber');

    // Without keepIdNumber, a blank number still clears it and releases the photo
    const dropped = await put(null, `/public/bookings/${token}/registration`, {
      ...kept,
      people: [kept.people[0], { name: 'Otieno Juma' }],
    });
    expect(dropped.data.people[1].idNumber).toBeNull();
    expect((await t.prisma.upload.findUniqueOrThrow({ where: { id: p2 } })).attachedAt).toBeNull();
  });

  it('6c. attaching and replacing photos does not get round the upload cap: 4 × guests a day per booking', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
    });
    const { listingId } = await seedListing();
    const { token } = await createHostBooking(listingId, { guests: 1 });
    // Each save attaches the new photo and releases the last, so at most one is ever unattached
    for (let i = 0; i < 4; i++) {
      const photo = (await uploadPhoto(token)).data!.id;
      await put(null, `/public/bookings/${token}/registration`, {
        arrivalTime: '15:00',
        people: [
          {
            name: 'Amina Wanjiru',
            document: 'NATIONAL_ID',
            nationality: 'KE',
            idNumber: '12345678',
            photoUploadId: photo,
          },
        ],
      });
    }
    const refused = await uploadPhoto(token, TINY_PNG, 'id5.png', 429);
    expect(refused.error?.code).toBe('RATE_LIMITED');
  });

  // ── 7. Door code ──
  it('7. door code: held back until registration is complete, then shown under existing rules; house manual unaffected', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: false,
    });
    const { listingId } = await seedListing({
      accessCode: '4829',
      houseManual: 'Wi-Fi: Kilimani5G',
    });
    // Paid booking checking in TODAY
    const { token } = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 2),
      guests: 1,
      paid: true,
    });

    const before = await get(null, `/public/bookings/${token}`);
    expect(before.data.houseManual).toBe('Wi-Fi: Kilimani5G');
    expect(before.data.accessCode).toBeNull();
    expect(before.data.accessCodeNote).toBe('Fill in your arrival details to see the door code.');

    // Complete registration -> door code now shows
    await put(null, `/public/bookings/${token}/registration`, {
      arrivalTime: '14:00',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '22334455',
        },
      ],
    });
    const after = await get(null, `/public/bookings/${token}`);
    expect(after.data.accessCode).toBe('4829');
    expect(after.data.accessCodeNote).toBeNull();
  });

  // ── 8. CHECKIN_INFO SMS ──
  it('8. CHECKIN_INFO ends with Arrival details link only while incomplete', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: false,
    });
    const { listingId } = await seedListing();

    // Booking 1: check-in tomorrow (incomplete) -> CHECKIN_INFO includes Arrival details link
    const b1 = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 3),
      checkOut: addDays(TODAY, 5),
      guests: 1,
      guestPhone: '+254722100030',
    });
    outbox.length = 0;
    await bookingsService.dailyAll(addDays(TODAY, 2));
    const smsIncomplete = texts('+254722100030').find((s) => s.includes('welcome on'));
    expect(smsIncomplete).toContain('Arrival details: http');

    // Booking 2: complete registration BEFORE daily job -> CHECKIN_INFO has NO Arrival details link
    const b2 = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 6),
      checkOut: addDays(TODAY, 8),
      guests: 1,
      guestPhone: '+254722100031',
    });
    await put(null, `/public/bookings/${b2.token}/registration`, {
      arrivalTime: '16:00',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '33445566',
        },
      ],
    });
    outbox.length = 0;
    await bookingsService.dailyAll(addDays(TODAY, 5));
    const smsComplete = texts('+254722100031').find((s) => s.includes('welcome on'));
    expect(smsComplete).toBeTruthy();
    expect(smsComplete).not.toContain('Arrival details:');
    expect(b1.bookingId).toBeTruthy();
  });

  // ── 9. Staff view, permissions & scoping (including Plan review change 1) ──
  it('9. staff view: booking detail follows showGuestContact, /registration needs guests:view, full IDs & photo need guests:update (audited), 404 cross-org/out-of-scope', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
    });
    const { listingId } = await seedListing({ propertyCode: 'P9A' });
    const futureStay = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 3),
      checkOut: addDays(TODAY, 5),
      guests: 1,
      guestPhone: '+254722100040',
    });
    const todayStay = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 2),
      guests: 1,
      guestPhone: '+254722100041',
    });

    const photoId = (await uploadPhoto(futureStay.token)).data!.id;
    const savedReg = await put(null, `/public/bookings/${futureStay.token}/registration`, {
      arrivalTime: '15:30',
      carPlate: 'KDC 789C',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '99887766',
          photoUploadId: photoId,
        },
      ],
    });
    const personId = savedReg.data.people[0].id as string;

    await put(null, `/public/bookings/${todayStay.token}/registration`, {
      arrivalTime: '14:00',
      people: [
        {
          name: 'Amina Today',
          document: 'PASSPORT',
          nationality: 'KE',
          idNumber: 'A1234567',
          photoUploadId: (await uploadPhoto(todayStay.token)).data!.id,
        },
      ],
    });

    // Caretaker has bookings:view, NOT guests:view or guests:update
    const caretaker = await addMember(t, host, {
      email: 'caretaker-9@example.invalid',
      phone: '+254700000229',
      role: 'CARETAKER',
    });
    // Future stay: caretaker gets NO registration on GET /host/bookings/:id
    const caretakerFuture = await get(caretaker, `/host/bookings/${futureStay.bookingId}`);
    expect(caretakerFuture.data.registration).toBeUndefined();
    // Active today stay: caretaker DOES get masked registration on GET /host/bookings/:id
    const caretakerToday = await get(caretaker, `/host/bookings/${todayStay.bookingId}`);
    expect(caretakerToday.data.registration.people[0].idNumber).toBe('•••••567');
    // Caretaker cannot call /registration or /photos -> 403
    await get(caretaker, `/host/bookings/${futureStay.bookingId}/registration`, 403);
    await get(
      caretaker,
      `/host/bookings/${futureStay.bookingId}/registration/photos/${personId}`,
      403,
    );

    // Staff with guests:view (but NOT guests:update): masked /registration 200, full & photo 403
    await addMember(t, host, {
      email: 'acc-9@example.invalid',
      phone: '+254700000228',
      role: 'ACCOUNTANT',
    });
    const accRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, systemKey: 'ACCOUNTANT' },
    });
    const accPerms = new Set(accRole.permissions);
    accPerms.add('guests:view');
    accPerms.delete('guests:update');
    await t.prisma.role.update({ where: { id: accRole.id }, data: { permissions: [...accPerms] } });
    const accFresh = await login(t, 'acc-9@example.invalid');

    const accMasked = await get(accFresh, `/host/bookings/${futureStay.bookingId}/registration`);
    expect(accMasked.data.carPlate).toBe('KDC 789C');
    expect(accMasked.data.people[0].idNumber).toBe('•••••766');
    await get(accFresh, `/host/bookings/${futureStay.bookingId}/registration?ids=full`, 403);
    await get(
      accFresh,
      `/host/bookings/${futureStay.bookingId}/registration/photos/${personId}`,
      403,
    );

    // Host owner (has guests:update): full IDs + photo 200, both audited
    const fullView = await get(
      host,
      `/host/bookings/${futureStay.bookingId}/registration?ids=full`,
    );
    expect(fullView.data.people[0].idNumber).toBe('99887766');
    const photoRes = await t
      .http()
      .get(`/api/v1/host/bookings/${futureStay.bookingId}/registration/photos/${personId}`)
      .set(auth(host));
    expect(photoRes.status).toBe(200);
    expect(photoRes.headers['content-type']).toBe('image/png');

    const viewIdsAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'guest_registration.view_ids', entityId: futureStay.bookingId },
    });
    expect(viewIdsAudit).toBeTruthy();
    const viewPhotoAudit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'guest_registration.view_photo', entityId: futureStay.bookingId },
    });
    expect(viewPhotoAudit?.after).toMatchObject({ position: 1 });

    // Another organisation -> 404
    const otherOrg = await onboardOrg(t, admin, {
      name: 'Other Host Ltd',
      kind: 'HOST',
      ownerEmail: 'other-host-p22@example.invalid',
      ownerPhone: '+254700000299',
    });
    await get(otherOrg.owner, `/host/bookings/${futureStay.bookingId}/registration`, 404);
    await get(
      otherOrg.owner,
      `/host/bookings/${futureStay.bookingId}/registration/photos/${personId}`,
      404,
    );

    // Out-of-scope property staff -> 404
    const otherProp = await seedListing({ propertyCode: 'P9B' });
    const scoped = await addMember(t, host, {
      email: 'scoped-9@example.invalid',
      phone: '+254700000227',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: scoped.userId },
      data: { propertyIds: [otherProp.propertyId] },
    });
    const scopedLogin = await login(t, 'scoped-9@example.invalid');
    await get(scopedLogin, `/host/bookings/${futureStay.bookingId}/registration`, 404);
    await get(
      scopedLogin,
      `/host/bookings/${futureStay.bookingId}/registration/photos/${personId}`,
      404,
    );
  });

  // ── 10. Guest register CSV ──
  it('10. guest register: one row per registered person with new columns (phone/email on lead only); one row without registration; masked & full', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: false,
    });
    const { listingId } = await seedListing();
    const regStay = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 2),
      checkOut: addDays(TODAY, 4),
      guests: 2,
      guestName: 'Amina Wanjiru',
      guestPhone: '+254722100050',
      guestEmail: 'amina50@example.invalid',
    });
    const plainStay = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 5),
      checkOut: addDays(TODAY, 7),
      guests: 1,
      guestName: 'Kamau Njoroge',
      guestPhone: '+254722100051',
      guestEmail: 'kamau51@example.invalid',
    });

    await put(null, `/public/bookings/${regStay.token}/registration`, {
      arrivalTime: '15:00',
      carPlate: 'KDD 111D',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '11223344',
        },
        {
          name: 'David Otieno',
          document: 'PASSPORT',
          nationality: 'UG',
          idNumber: 'UG998877',
        },
      ],
    });

    const from = addDays(TODAY, 1);
    const to = addDays(TODAY, 10);

    const maskedRes = await t
      .http()
      .get(`/api/v1/host/reports/guest-register?from=${from}&to=${to}`)
      .set(auth(host))
      .expect(200);
    const lines = maskedRes.text.trim().split('\n');
    expect(lines[0]).toContain('Document,Nationality,ID / passport,Arrival time,Car plate');
    // Header + 2 rows for regStay + 1 row for plainStay = 4 lines
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain(
      "Amina Wanjiru,'+254722100050,amina50@example.invalid,NATIONAL_ID,KE,•••••344,15:00,KDD 111D",
    );
    // Companion row has empty phone and email
    expect(lines[2]).toContain('David Otieno,,,PASSPORT,UG,•••••877,15:00,KDD 111D');
    // Unregistered stay has 1 row as before
    expect(lines[3]).toContain("Kamau Njoroge,'+254722100051,kamau51@example.invalid");

    const fullRes = await t
      .http()
      .get(`/api/v1/host/reports/guest-register?from=${from}&to=${to}&idNumbers=full`)
      .set(auth(host))
      .expect(200);
    expect(fullRes.text).toContain('11223344');
    expect(fullRes.text).toContain('UG998877');

    // Audit count stays the number of stays (2), not rows (3)
    const audit = await t.prisma.auditLog.findFirst({
      where: { orgId, action: 'guest_register.export' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.after).toMatchObject({ stays: 2, fullIdNumbers: true });
    expect(plainStay.bookingId).toBeTruthy();
  });

  // ── 11. 90-day deletion (including CONFIRMED booking — Plan review change 4) ──
  it('11. 90-day purge clears IDs, photos & car plate (any status including CONFIRMED), releases photos, keeps names/arrivalTime, leaves 89-day stay untouched, audits counts only', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-stays',
      published: true,
      guestRegistration: true,
      guestIdPhotos: true,
    });
    const { listingId } = await seedListing();

    const oldCompleted = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 1),
      guests: 1,
      guestPhone: '+254722100060',
    });
    const oldConfirmed = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 2),
      checkOut: addDays(TODAY, 3),
      guests: 1,
      guestPhone: '+254722100061',
    });
    const recent89 = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 4),
      checkOut: addDays(TODAY, 5),
      guests: 1,
      guestPhone: '+254722100062',
    });

    const pOldComp = (await uploadPhoto(oldCompleted.token)).data!.id;
    await put(null, `/public/bookings/${oldCompleted.token}/registration`, {
      arrivalTime: '14:00',
      carPlate: 'KAA 001A',
      people: [
        {
          name: 'Old Completed Guest',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '55551111',
          photoUploadId: pOldComp,
        },
      ],
    });

    const pOldConf = (await uploadPhoto(oldConfirmed.token)).data!.id;
    await put(null, `/public/bookings/${oldConfirmed.token}/registration`, {
      arrivalTime: '15:00',
      carPlate: 'KAA 002A',
      people: [
        {
          name: 'Old Unclosed Guest',
          document: 'PASSPORT',
          nationality: 'KE',
          idNumber: '55552222',
          photoUploadId: pOldConf,
        },
      ],
    });

    const pRecent = (await uploadPhoto(recent89.token)).data!.id;
    await put(null, `/public/bookings/${recent89.token}/registration`, {
      arrivalTime: '16:00',
      carPlate: 'KAA 003A',
      people: [
        {
          name: 'Day 89 Guest',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '55553333',
          photoUploadId: pRecent,
        },
      ],
    });

    // Backdate checkOut: oldCompleted (COMPLETED, 90 days ago), oldConfirmed (CONFIRMED, 90 days ago), recent89 (COMPLETED, 89 days ago)
    await t.prisma.booking.update({
      where: { id: oldCompleted.bookingId },
      data: {
        status: 'COMPLETED',
        checkIn: new Date(`${addDays(TODAY, -92)}T00:00:00.000Z`),
        checkOut: new Date(`${addDays(TODAY, -90)}T00:00:00.000Z`),
      },
    });
    await t.prisma.booking.update({
      where: { id: oldConfirmed.bookingId },
      data: {
        status: 'CONFIRMED',
        checkIn: new Date(`${addDays(TODAY, -92)}T00:00:00.000Z`),
        checkOut: new Date(`${addDays(TODAY, -90)}T00:00:00.000Z`),
      },
    });
    await t.prisma.booking.update({
      where: { id: recent89.bookingId },
      data: {
        status: 'COMPLETED',
        checkIn: new Date(`${addDays(TODAY, -91)}T00:00:00.000Z`),
        checkOut: new Date(`${addDays(TODAY, -89)}T00:00:00.000Z`),
      },
    });

    const res = await bookingsService.dailyAll(TODAY);
    expect(res.purgedRegistrations).toEqual({ registrations: 2, people: 2, photos: 2 });

    // Both 90-day stays: IDs, photos & car plate cleared; names & arrivalTime kept; uploads released
    for (const [bId, expectedName, expectedTime, photoId] of [
      [oldCompleted.bookingId, 'Old Completed Guest', '14:00', pOldComp],
      [oldConfirmed.bookingId, 'Old Unclosed Guest', '15:00', pOldConf],
    ] as const) {
      const reg = await t.prisma.guestRegistration.findUniqueOrThrow({
        where: { bookingId: bId },
        include: { people: true },
      });
      expect(reg.carPlateEnc).toBeNull();
      expect(reg.arrivalTime).toBe(expectedTime);
      expect(reg.people[0]!.name).toBe(expectedName);
      expect(reg.people[0]!.idNumberEnc).toBeNull();
      expect(reg.people[0]!.idNumberHint).toBeNull();
      expect(reg.people[0]!.photoUploadId).toBeNull();
      const u = await t.prisma.upload.findUniqueOrThrow({ where: { id: photoId } });
      expect(u.attachedAt).toBeNull();
      expect(u.createdAt.getTime()).toBe(0);
    }

    // 89-day stay is untouched
    const kept = await t.prisma.guestRegistration.findUniqueOrThrow({
      where: { bookingId: recent89.bookingId },
      include: { people: true },
    });
    expect(kept.carPlateEnc).toBeTruthy();
    expect(kept.people[0]!.idNumberEnc).toBeTruthy();
    expect(kept.people[0]!.photoUploadId).toBe(pRecent);

    // Audited once with counts only
    const purgeAudit = await t.prisma.auditLog.findFirst({
      where: { action: 'guest_registration.purge' },
      orderBy: { createdAt: 'desc' },
    });
    expect(purgeAudit?.entityId).toBeNull();
    expect(purgeAudit?.after).toEqual({ registrations: 2, people: 2, photos: 2 });
  });
});

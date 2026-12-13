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
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (major: number) => String(major * 100);
const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('Phase 22, slice 2 — Self check-in and check-out (e2e)', () => {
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

  async function seedListing(propertyCode = 'SCI1') {
    const prop = await post(host, '/properties', {
      name: `Kilimani Stays ${propertyCode}`,
      code: propertyCode,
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
      checkInInstructions: 'Collect keys at the gate.',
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
      paid?: boolean;
    },
  ) {
    const checkIn = opts?.checkIn ?? TODAY;
    const checkOut = opts?.checkOut ?? addDays(checkIn, 2);
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn,
      checkOut,
      guests: opts?.guests ?? 1,
      guest: {
        name: opts?.guestName ?? 'Amina Wanjiru',
        phone: opts?.guestPhone ?? '+254722200001',
        email: 'amina@example.invalid',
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

  async function publishSite(opts?: {
    selfCheckIn?: boolean;
    guestRegistration?: boolean;
    slug?: string;
  }) {
    await patch(host, '/host/site', {
      slug: opts?.slug ?? 'kilimani-self',
      published: true,
      businessName: 'Kilimani Stays',
      ...(opts?.selfCheckIn !== undefined ? { selfCheckIn: opts.selfCheckIn } : {}),
      ...(opts?.guestRegistration !== undefined
        ? { guestRegistration: opts.guestRegistration }
        : {}),
    });
  }

  beforeAll(async () => {
    t = await createTestApp();
    cipher = t.app.get(FieldCipher);
    bookingsService = t.app.get(BookingsService);
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    outbox.length = 0;
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const onboarded = await onboardOrg(t, admin, {
      name: 'Kilimani Stays Ltd',
      kind: 'HOST',
      ownerEmail: 'host@kilimani.invalid',
      ownerPhone: '+254711000201',
    });
    orgId = onboarded.orgId;
    host = onboarded.owner;
  });

  // E2E test 3: The setting
  it('3. setting defaults to false, toggles with audit, refuses landlord/agency orgs and users without site:update', async () => {
    const initial = await get(host, '/host/site');
    expect(initial.data.selfCheckIn).toBe(false);

    const enabled = await patch(host, '/host/site', { selfCheckIn: true });
    expect(enabled.data.selfCheckIn).toBe(true);

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'host_site.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect((audits[0].before as { selfCheckIn?: boolean }).selfCheckIn).toBe(false);
    expect((audits[0].after as { selfCheckIn?: boolean }).selfCheckIn).toBe(true);

    // Staff without site:update -> 403
    const viewer = await addMember(t, host, {
      email: 'viewer@kilimani.invalid',
      phone: '+254711000202',
      role: 'CARETAKER',
    });
    await patch(viewer, '/host/site', { selfCheckIn: false }, 403);

    // Landlord org -> 422
    const ll = await onboardOrg(t, admin, {
      name: 'Landlord Co',
      kind: 'LANDLORD',
      ownerEmail: 'll@example.invalid',
      ownerPhone: '+254711000203',
    });
    await patch(ll.owner, '/host/site', { selfCheckIn: true }, 422);
  });

  // E2E test 4: The guest page
  it('4. guest page selfCheck reflects setting off, before check-in, incomplete registration, ready to arrive, balance due, and ready to leave', async () => {
    await publishSite({ selfCheckIn: false });
    const { listingId } = await seedListing();
    const { bookingId, token, total } = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 2),
      checkOut: addDays(TODAY, 4),
      paid: false,
    });

    // Setting off -> selfCheck is null
    let page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toBeNull();

    // Setting on, before check-in day -> note
    await publishSite({ selfCheckIn: true, guestRegistration: true });
    page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toEqual({
      canArrive: false,
      canLeave: false,
      note: `You can check in here from ${addDays(TODAY, 2)}.`,
    });

    // Move dates to today, registration still incomplete -> registration note
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${TODAY}T00:00:00Z`),
        checkOut: new Date(`${addDays(TODAY, 2)}T00:00:00Z`),
      },
    });
    page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toEqual({
      canArrive: false,
      canLeave: false,
      note: 'Fill in your arrival details to check in.',
    });

    // Complete registration -> canArrive: true (even with balance)
    await put(null, `/public/bookings/${token}/registration`, {
      arrivalTime: '15:00',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '22334455',
        },
      ],
    });
    page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toEqual({
      canArrive: true,
      canLeave: false,
      note: null,
    });

    // Check in -> balance still owed -> balance note
    await post(null, `/public/bookings/${token}/check-in`, {}, 200);
    page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toEqual({
      canArrive: false,
      canLeave: false,
      note: 'Pay the balance to check out.',
    });

    // Pay balance -> canLeave: true
    await post(
      host,
      `/host/bookings/${bookingId}/payments`,
      {
        amount: total,
        method: 'CASH',
        reference: 'CSH-PAY-4',
        receivedAt: TODAY,
      },
      201,
    );
    page = await get(null, `/public/bookings/${token}`);
    expect(page.data.selfCheck).toEqual({
      canArrive: false,
      canLeave: true,
      note: null,
    });
  });

  // E2E test 5: "I've arrived"
  it('5. self check-in refuses invalid cases, allows with balance, audits with null actorId, notifies once, and handles repeats & concurrency', async () => {
    await publishSite({ selfCheckIn: false });
    const { listingId } = await seedListing();
    const guestPhone = '+254722200005';
    const { bookingId, code, token } = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 2),
      guestPhone,
      paid: false,
    });

    // Refused when setting is off
    const offRes = await post(null, `/public/bookings/${token}/check-in`, {}, 409);
    expect(offRes.error?.code).toBe('SELF_CHECK_IN_OFF');

    // Turn on selfCheckIn + guestRegistration
    await publishSite({ selfCheckIn: true, guestRegistration: true });

    // Refused before check-in day
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${addDays(TODAY, 1)}T00:00:00Z`),
        checkOut: new Date(`${addDays(TODAY, 3)}T00:00:00Z`),
      },
    });
    const earlyRes = await post(null, `/public/bookings/${token}/check-in`, {}, 409);
    expect(earlyRes.error?.code).toBe('TOO_EARLY');

    // Refused once stay is over (checkOut === today)
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${addDays(TODAY, -2)}T00:00:00Z`),
        checkOut: new Date(`${TODAY}T00:00:00Z`),
      },
    });
    const endedRes = await post(null, `/public/bookings/${token}/check-in`, {}, 409);
    expect(endedRes.error?.code).toBe('STAY_ENDED');

    // Move back to today; refused while registration is incomplete
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${TODAY}T00:00:00Z`),
        checkOut: new Date(`${addDays(TODAY, 2)}T00:00:00Z`),
      },
    });
    const regRes = await post(null, `/public/bookings/${token}/check-in`, {}, 409);
    expect(regRes.error?.code).toBe('REGISTRATION_INCOMPLETE');

    // Refused for a HELD booking
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: { status: 'HELD' },
    });
    const heldRes = await post(null, `/public/bookings/${token}/check-in`, {}, 409);
    expect(heldRes.error?.code).toBe('INVALID_STATUS');
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: { status: 'CONFIRMED' },
    });

    // Complete registration and allow check-in with balance still owed
    await put(null, `/public/bookings/${token}/registration`, {
      arrivalTime: '14:30',
      people: [
        {
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID',
          nationality: 'KE',
          idNumber: '22334455',
        },
      ],
    });

    outbox.length = 0;

    // Two concurrent taps at once -> both 200, only one audit and one notice
    const [r1, r2] = await Promise.all([
      req('post', null, `/public/bookings/${token}/check-in`).send({}),
      req('post', null, `/public/bookings/${token}/check-in`).send({}),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body.data.status).toBe('CHECKED_IN');
    expect(r2.body.data.status).toBe('CHECKED_IN');

    // Second sequential tap -> 200, adds nothing
    const repeat = await post(null, `/public/bookings/${token}/check-in`, {}, 200);
    expect(repeat.data.status).toBe('CHECKED_IN');

    const row = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(row.status).toBe('CHECKED_IN');
    expect(row.checkedInAt).not.toBeNull();

    // Audited with actor: 'GUEST' and actorId: null, exactly once
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'booking.checked_in', entityId: bookingId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect((audits[0].after as { actor?: string }).actor).toBe('GUEST');

    // Staff got one STAY_SELF_CHECK_IN notice
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'STAY_SELF_CHECK_IN' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe(`Guest checked in: ${code}`);
    expect(notices[0].actionUrl).toBe(`/app/bookings/${bookingId}`);

    // No SMS sent to guest
    expect(texts(guestPhone)).toHaveLength(0);
  });

  // E2E test 6: "I've left"
  it('6. self check-out refuses invalid cases, creates one cleaning task, audits with null actorId, notifies once, and handles repeats & concurrency', async () => {
    await publishSite({ selfCheckIn: false });
    const { listingId } = await seedListing('SCI6');
    const guestPhone = '+254722200006';
    const { bookingId, code, token, total } = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 2),
      guestPhone,
      paid: false,
    });

    // Refused when setting is off
    const offRes = await post(null, `/public/bookings/${token}/check-out`, {}, 409);
    expect(offRes.error?.code).toBe('SELF_CHECK_IN_OFF');

    await publishSite({ selfCheckIn: true });

    // Refused before checking in
    const notInRes = await post(null, `/public/bookings/${token}/check-out`, {}, 409);
    expect(notInRes.error?.code).toBe('INVALID_STATUS');

    // Guest checks in with balance still owed
    await post(null, `/public/bookings/${token}/check-in`, {}, 200);

    // Refused with a balance
    const balRes = await post(null, `/public/bookings/${token}/check-out`, {}, 409);
    expect(balRes.error?.code).toBe('BALANCE_DUE');

    // Pay balance in full
    await post(
      host,
      `/host/bookings/${bookingId}/payments`,
      {
        amount: total,
        method: 'CASH',
        reference: 'CSH-PAY-6',
        receivedAt: TODAY,
      },
      201,
    );

    outbox.length = 0;

    // Two concurrent taps at once -> both 200, one cleaning task, one audit, one notice
    const [r1, r2] = await Promise.all([
      req('post', null, `/public/bookings/${token}/check-out`).send({}),
      req('post', null, `/public/bookings/${token}/check-out`).send({}),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body.data.status).toBe('COMPLETED');
    expect(r2.body.data.status).toBe('COMPLETED');

    // Sequential repeat -> 200, adds nothing
    const repeat = await post(null, `/public/bookings/${token}/check-out`, {}, 200);
    expect(repeat.data.status).toBe('COMPLETED');

    const row = await t.prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(row.status).toBe('COMPLETED');
    expect(row.checkedOutAt).not.toBeNull();

    const tasks = await t.prisma.cleaningTask.findMany({ where: { bookingId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('OPEN');

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'booking.completed', entityId: bookingId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect((audits[0].after as { actor?: string }).actor).toBe('GUEST');

    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'STAY_SELF_CHECK_OUT' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe(`Guest checked out: ${code}`);
    expect(notices[0].body).toContain('The cleaning task is open.');
    expect(notices[0].actionUrl).toBe(`/app/bookings/${bookingId}`);

    // No SMS sent to guest
    expect(texts(guestPhone)).toHaveLength(0);
  });

  // E2E test 7: The host still can
  it('7. host can check out a guest-checked-in stay, and can still check in when self check-in is off', async () => {
    const { listingId } = await seedListing('SCI7');
    await publishSite({ selfCheckIn: true });

    // Guest checks in, host checks out
    const b1 = await createHostBooking(listingId, {
      checkIn: TODAY,
      checkOut: addDays(TODAY, 2),
      paid: true,
    });
    await post(null, `/public/bookings/${b1.token}/check-in`, {}, 200);
    const hostOut = await post(host, `/host/bookings/${b1.bookingId}/check-out`, {}, 200);
    expect(hostOut.data.status).toBe('COMPLETED');
    const tasks = await t.prisma.cleaningTask.findMany({ where: { bookingId: b1.bookingId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('OPEN');

    // Setting off -> guest is refused, host check-in still works
    await patch(host, '/host/site', { selfCheckIn: false });
    const b2 = await createHostBooking(listingId, {
      checkIn: addDays(TODAY, 5),
      checkOut: addDays(TODAY, 7),
      paid: true,
    });
    await t.prisma.booking.update({
      where: { id: b2.bookingId },
      data: {
        checkIn: new Date(`${TODAY}T00:00:00Z`),
        checkOut: new Date(`${addDays(TODAY, 2)}T00:00:00Z`),
      },
    });
    const guestRefused = await post(null, `/public/bookings/${b2.token}/check-in`, {}, 409);
    expect(guestRefused.error?.code).toBe('SELF_CHECK_IN_OFF');

    const hostIn = await post(host, `/host/bookings/${b2.bookingId}/check-in`, {}, 200);
    expect(hostIn.data.status).toBe('CHECKED_IN');
  });

  // E2E test 8: CHECKIN_INFO from the daily job
  it('8. daily job CHECKIN_INFO includes Check in here when selfCheckIn is on, Arrival details instead while incomplete, and neither when off', async () => {
    const { listingId } = await seedListing('SCI8');
    const checkInDay = addDays(TODAY, 3);
    const dayBefore = addDays(TODAY, 2);

    // Case A: selfCheckIn ON, guestRegistration OFF -> "Check in here:"
    await publishSite({ selfCheckIn: true, guestRegistration: false });
    const phoneA = '+254722200081';
    await createHostBooking(listingId, {
      checkIn: checkInDay,
      checkOut: addDays(checkInDay, 2),
      guestPhone: phoneA,
      paid: true,
    });
    outbox.length = 0;
    await bookingsService.dailyAll(dayBefore);
    const smsA = texts(phoneA).find((m) => m.includes('welcome on'));
    expect(smsA).toBeDefined();
    expect(smsA).toContain('Check in here:');
    expect(smsA).not.toContain('Arrival details:');

    // Case B: selfCheckIn ON, guestRegistration ON (incomplete) -> "Arrival details:", never both
    await patch(host, '/host/site', { selfCheckIn: true, guestRegistration: true });
    const phoneB = '+254722200082';
    const { listingId: listingB } = await seedListing('SC8B');
    await createHostBooking(listingB, {
      checkIn: checkInDay,
      checkOut: addDays(checkInDay, 2),
      guestPhone: phoneB,
      paid: true,
    });
    outbox.length = 0;
    await bookingsService.dailyAll(dayBefore);
    const smsB = texts(phoneB).find((m) => m.includes('welcome on'));
    expect(smsB).toBeDefined();
    expect(smsB).toContain('Arrival details:');
    expect(smsB).not.toContain('Check in here:');

    // Case C: selfCheckIn OFF, guestRegistration OFF -> neither link
    await patch(host, '/host/site', { selfCheckIn: false, guestRegistration: false });
    const phoneC = '+254722200083';
    const { listingId: listingC } = await seedListing('SC8C');
    await createHostBooking(listingC, {
      checkIn: checkInDay,
      checkOut: addDays(checkInDay, 2),
      guestPhone: phoneC,
      paid: true,
    });
    outbox.length = 0;
    await bookingsService.dailyAll(dayBefore);
    const smsC = texts(phoneC).find((m) => m.includes('welcome on'));
    expect(smsC).toBeDefined();
    expect(smsC).not.toContain('Check in here:');
    expect(smsC).not.toContain('Arrival details:');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { nairobiToday } from '../src/modules/stays/bookings/booking-view.js';
import {
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  type Session,
  type TestApp,
} from './helpers.js';

function plusDays(base: string, days: number): string {
  return formatDateOnly(new Date(parseDateOnly(base).getTime() + days * 86_400_000));
}

function latestOtpFromSms(phone: string): string {
  for (let i = outbox.length - 1; i >= 0; i--) {
    const s = outbox[i]!;
    if (s.channel === 'sms' && s.to === phone) {
      const m = /\b(\d{6})\b/.exec(s.text);
      if (m) return m[1]!;
    }
  }
  throw new Error(`No 6-digit OTP found in outbox for ${phone}`);
}

describe('Phase 21, slice 3 — Last-minute and early-bird prices (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let propertyId: string;
  let listingId: string;
  const slug = 'booking-time-villa';

  const post = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .post(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  const patch = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .patch(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  const get = (path: string, expectStatus: number, session?: Session) =>
    t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .expect(expectStatus);

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);

    const adminEmail = 'bt-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Booking Time Villa Host',
      kind: 'HOST',
      ownerEmail: 'bt-owner@hodi.invalid',
      ownerPhone: '+254726000031',
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    await patch(
      '/host/site',
      {
        slug,
        businessName: 'Booking Time Villa',
        published: true,
        rules: {
          bookingMode: 'INSTANT',
          payWhen: 'ON_ARRIVAL',
          cancellation: 'FLEXIBLE',
        },
      },
      200,
    );

    const prop = (
      await post(
        '/properties',
        { name: 'Booking Time Compound', code: 'BTC', county: 'Kilifi' },
        201,
      )
    ).body.data as { id: string };
    propertyId = prop.id;

    // No weekend price, no seasons -> amounts never depend on the weekday
    const listing = (
      await post(
        '/host/listings',
        {
          propertyId,
          unitNumber: 'B1',
          title: 'Coral Cottage',
          nightlyPrice: '1000000', // KES 10,000
          cleaningFee: '0',
          maxGuests: 4,
          published: true,
        },
        201,
      )
    ).body.data as { id: string };
    listingId = listing.id;
  });

  afterAll(async () => {
    await t.close();
  });

  it('7. saves, validates, partially updates, clears, and enforces DB check on booking-time fields', async () => {
    // Save all four fields and read back
    const saved = (
      await patch(
        `/host/listings/${listingId}`,
        {
          lastMinuteDays: 3,
          lastMinuteBps: -1500,
          earlyBirdDays: 60,
          earlyBirdBps: -1000,
        },
        200,
      )
    ).body.data;
    expect(saved.lastMinuteDays).toBe(3);
    expect(saved.lastMinuteBps).toBe(-1500);
    expect(saved.earlyBirdDays).toBe(60);
    expect(saved.earlyBirdBps).toBe(-1000);

    const fetched = (await get(`/host/listings/${listingId}`, 200)).body.data;
    expect(fetched.lastMinuteDays).toBe(3);
    expect(fetched.lastMinuteBps).toBe(-1500);
    expect(fetched.earlyBirdDays).toBe(60);
    expect(fetched.earlyBirdBps).toBe(-1000);

    // 0 days is a real value, not off: save and read back 0
    const zeroDays = (
      await patch(`/host/listings/${listingId}`, { lastMinuteDays: 0, lastMinuteBps: -1500 }, 200)
    ).body.data;
    expect(zeroDays.lastMinuteDays).toBe(0);
    expect(zeroDays.lastMinuteBps).toBe(-1500);

    // Partial update: sending only lastMinuteBps succeeds while days are set
    const partialOk = (await patch(`/host/listings/${listingId}`, { lastMinuteBps: -2000 }, 200))
      .body.data;
    expect(partialOk.lastMinuteDays).toBe(0);
    expect(partialOk.lastMinuteBps).toBe(-2000);

    // Clear last-minute pair with nulls
    const cleared = (
      await patch(`/host/listings/${listingId}`, { lastMinuteDays: null, lastMinuteBps: null }, 200)
    ).body.data;
    expect(cleared.lastMinuteDays).toBeNull();
    expect(cleared.lastMinuteBps).toBeNull();

    // Partial update sending only lastMinuteBps when days are null -> 422 on lastMinuteDays
    const partialFail = await patch(`/host/listings/${listingId}`, { lastMinuteBps: -1500 }, 422);
    expect(partialFail.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'lastMinuteDays',
          message: 'Set both the days and the percentage',
        }),
      ]),
    );

    // Validation failures on create/update:
    // 1) only one of a pair
    const oneHalf = await patch(`/host/listings/${listingId}`, { lastMinuteDays: 3 }, 422);
    expect(oneHalf.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'lastMinuteBps',
          message: 'Set both the days and the percentage',
        }),
      ]),
    );

    // 2) lastMinuteDays: 31
    const tooManyDays = await patch(
      `/host/listings/${listingId}`,
      { lastMinuteDays: 31, lastMinuteBps: -1500 },
      422,
    );
    expect(tooManyDays.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'lastMinuteDays',
          message: 'Last-minute days must be between 0 and 30',
        }),
      ]),
    );

    // 3) 0 percentage
    const zeroPct = await patch(
      `/host/listings/${listingId}`,
      { lastMinuteDays: 3, lastMinuteBps: 0 },
      422,
    );
    expect(zeroPct.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'lastMinuteBps',
          message: "The change can't be 0%",
        }),
      ]),
    );

    // 4) early-bird days not after last-minute days
    const badOrder = await patch(
      `/host/listings/${listingId}`,
      {
        lastMinuteDays: 10,
        lastMinuteBps: -1500,
        earlyBirdDays: 10,
        earlyBirdBps: -1000,
      },
      422,
    );
    expect(badOrder.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'earlyBirdDays',
          message: 'Early-bird must start after the last-minute days',
        }),
      ]),
    );

    // Database check refuses a half-set pair created directly through Prisma
    const unit = await t.prisma.unit.create({
      data: { orgId, propertyId, number: 'DBCHK', rentAmount: 0n },
    });
    await expect(
      t.prisma.listing.create({
        data: {
          orgId,
          unitId: unit.id,
          propertyId,
          title: 'Half-set DB check',
          maxGuests: 2,
          nightlyPrice: 500_000n,
          cleaningFee: 0n,
          lastMinuteDays: 3,
          lastMinuteBps: null,
        },
      }),
    ).rejects.toThrow(/listings_booking_time_chk/);
  });

  it('7b. creating a listing checks and saves the booking-time fields', async () => {
    const bad = await post(
      '/host/listings',
      {
        propertyId,
        unitNumber: 'B3',
        title: 'Bad Window Cottage',
        nightlyPrice: '500000',
        cleaningFee: '0',
        maxGuests: 2,
        lastMinuteDays: 31,
        lastMinuteBps: -1500,
      },
      422,
    );
    expect(bad.body.error.details).toEqual([
      { field: 'lastMinuteDays', message: 'Last-minute days must be between 0 and 30' },
    ]);

    const created = (
      await post(
        '/host/listings',
        {
          propertyId,
          unitNumber: 'B3',
          title: 'Window Cottage',
          nightlyPrice: '500000',
          cleaningFee: '0',
          maxGuests: 2,
          lastMinuteDays: 0,
          lastMinuteBps: -1250,
          earlyBirdDays: 45,
          earlyBirdBps: 500,
        },
        201,
      )
    ).body.data;
    expect([
      created.lastMinuteDays,
      created.lastMinuteBps,
      created.earlyBirdDays,
      created.earlyBirdBps,
    ]).toEqual([0, -1250, 45, 500]);
  });

  it('8. applies LAST_MINUTE and EARLY_BIRD on host and public quotes, and neither in between', async () => {
    await patch(
      `/host/listings/${listingId}`,
      {
        lastMinuteDays: 3,
        lastMinuteBps: -1500,
        earlyBirdDays: 60,
        earlyBirdBps: -1000,
      },
      200,
    );

    const today = nairobiToday();

    // today+1 -> LAST_MINUTE (-15% of 2,000,000 = -300,000)
    const lmIn = plusDays(today, 1);
    const lmOut = plusDays(today, 3);
    const hostLm = (
      await post(
        '/host/bookings/quote',
        { listingId, checkIn: lmIn, checkOut: lmOut, guests: 2 },
        201,
      )
    ).body.data.quote;
    expect(hostLm.lines).toEqual(
      expect.arrayContaining([
        {
          kind: 'LAST_MINUTE',
          label: 'Last-minute discount (15%)',
          amount: '-300000',
        },
      ]),
    );
    expect(hostLm.total).toBe('1700000');

    const pubLm = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: lmIn, checkOut: lmOut, guests: 2 })
        .expect(200)
    ).body.data;
    expect(pubLm.lines).toEqual(hostLm.lines);
    expect(pubLm.total).toBe('1700000');

    // today+90 -> EARLY_BIRD (-10% of 2,000,000 = -200,000)
    const ebIn = plusDays(today, 90);
    const ebOut = plusDays(today, 92);
    const hostEb = (
      await post(
        '/host/bookings/quote',
        { listingId, checkIn: ebIn, checkOut: ebOut, guests: 2 },
        201,
      )
    ).body.data.quote;
    expect(hostEb.lines).toEqual(
      expect.arrayContaining([
        {
          kind: 'EARLY_BIRD',
          label: 'Early-bird discount (10%)',
          amount: '-200000',
        },
      ]),
    );
    expect(hostEb.total).toBe('1800000');

    // today+10 and today+30 -> neither
    for (const offset of [10, 30]) {
      const ci = plusDays(today, offset);
      const co = plusDays(today, offset + 2);
      const q = (
        await post('/host/bookings/quote', { listingId, checkIn: ci, checkOut: co, guests: 2 }, 201)
      ).body.data.quote;
      expect(
        q.lines.some((l: { kind: string }) => l.kind === 'LAST_MINUTE' || l.kind === 'EARLY_BIRD'),
      ).toBe(false);
      expect(q.total).toBe('2000000');
    }
  });

  it('9. public and host bookings persist the LAST_MINUTE line and host override adds ADJUSTMENT on top', async () => {
    const today = nairobiToday();
    const pubIn = plusDays(today, 1);
    const pubOut = plusDays(today, 2); // 1 night = 1,000,000 - 15% = 850,000

    const pubQuote = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: pubIn, checkOut: pubOut, guests: 2 })
        .expect(200)
    ).body.data;
    expect(pubQuote.total).toBe('850000');

    const guestPhone = '+254712345678';
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/verify`)
      .send({ phone: guestPhone })
      .expect(202);
    const otp = latestOtpFromSms(guestPhone);

    const pubBookingData = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: pubIn,
          checkOut: pubOut,
          guests: 2,
          name: 'Amina Guest',
          phone: guestPhone,
          code: otp,
        })
        .expect(201)
    ).body.data as { code: string };
    const pubBooking = await t.prisma.booking.findFirstOrThrow({
      where: { orgId, code: pubBookingData.code },
    });
    expect(pubBooking.total).toBe(850_000n);
    expect(pubBooking.lines).toEqual(
      expect.arrayContaining([
        {
          kind: 'LAST_MINUTE',
          label: 'Last-minute discount (15%)',
          amount: '-150000',
        },
      ]),
    );

    // Host booking at today+2 -> today+3 with custom total override adds ADJUSTMENT on top
    const hostIn = plusDays(today, 2);
    const hostOut = plusDays(today, 3);
    const hostBookingRes = await post(
      '/host/bookings',
      {
        listingId,
        checkIn: hostIn,
        checkOut: hostOut,
        guests: 2,
        guest: { name: 'Host Guest', phone: '+254712345679' },
        total: '800000', // 50,000 below 850,000 quoted total
      },
      201,
    );
    const hostBookingId = hostBookingRes.body.data.id as string;
    const hostBooking = await t.prisma.booking.findUniqueOrThrow({ where: { id: hostBookingId } });
    expect(hostBooking.total).toBe(800_000n);
    expect(hostBooking.lines).toEqual(
      expect.arrayContaining([
        {
          kind: 'LAST_MINUTE',
          label: 'Last-minute discount (15%)',
          amount: '-150000',
        },
        {
          kind: 'ADJUSTMENT',
          label: 'Host adjustment',
          amount: '-50000',
        },
      ]),
    );
  });

  it('10. listing created without booking-time fields quotes as before with no new line', async () => {
    const plain = (
      await post(
        '/host/listings',
        {
          propertyId,
          unitNumber: 'B2',
          title: 'Plain Cottage',
          nightlyPrice: '500000',
          cleaningFee: '0',
          maxGuests: 2,
          published: true,
        },
        201,
      )
    ).body.data as {
      id: string;
      lastMinuteDays: number | null;
      lastMinuteBps: number | null;
      earlyBirdDays: number | null;
      earlyBirdBps: number | null;
    };

    expect(plain.lastMinuteDays).toBeNull();
    expect(plain.lastMinuteBps).toBeNull();
    expect(plain.earlyBirdDays).toBeNull();
    expect(plain.earlyBirdBps).toBeNull();

    const today = nairobiToday();
    const ci = plusDays(today, 1);
    const co = plusDays(today, 3);
    const q = (
      await post(
        '/host/bookings/quote',
        { listingId: plain.id, checkIn: ci, checkOut: co, guests: 2 },
        201,
      )
    ).body.data.quote;
    expect(
      q.lines.some((l: { kind: string }) => l.kind === 'LAST_MINUTE' || l.kind === 'EARLY_BIRD'),
    ).toBe(false);
    expect(q.total).toBe('1000000');
  });
});

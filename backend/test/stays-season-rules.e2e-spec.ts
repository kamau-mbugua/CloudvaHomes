import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outbox } from '../src/modules/notifications/senders.js';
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

describe('Phase 21, slice 2 — Stay rules per season & gap nights (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let propId: string;
  const slug = 'season-rules-villa';
  let unitSeq = 0;
  let phoneSeq = 7000;

  const nextPhone = () => `+254727${String(++phoneSeq).padStart(6, '0')}`;

  const post = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .post(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .send(body)
      .expect(expectStatus);

  const put = (path: string, body: object, expectStatus: number, session?: Session) =>
    t
      .http()
      .put(`/api/v1${path}`)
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

  async function makeListing(opts?: { minNights?: number; fillGapNights?: boolean }) {
    const n = ++unitSeq;
    const res = await post(
      '/host/listings',
      {
        propertyId: propId,
        unitNumber: `SR-${n}`,
        title: `Rule Villa ${n}`,
        nightlyPrice: '500000',
        cleaningFee: '0',
        minNights: opts?.minNights ?? 2,
        fillGapNights: opts?.fillGapNights ?? false,
        published: true,
      },
      201,
    );
    return res.body.data.id as string;
  }

  async function verifyGuestPhone(phone: string): Promise<string> {
    await t.http().post(`/api/v1/public/sites/${slug}/verify`).send({ phone }).expect(202);
    return latestOtpFromSms(phone);
  }

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);

    const adminEmail = 'sr-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Season Rules Host',
      kind: 'HOST',
      ownerEmail: 'sr-owner@hodi.invalid',
      ownerPhone: '+254727000001',
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    await patch(
      '/host/site',
      {
        slug,
        businessName: 'Season Rules Villa',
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
        { code: 'SRV', name: 'Rule House', county: 'Nairobi', location: 'Karen' },
        201,
      )
    ).body.data;
    propId = prop.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 7: Saving stay rules, sorting checkInDays, rules-only season, 422s & DB check ──
  it('saves seasons with stay rules (sorting checkInDays), rules-only seasons, refuses invalid ones, and enforces DB check (test 7)', async () => {
    const listingId = await makeListing({ minNights: 2 });

    const saved = (
      await put(
        `/host/listings/${listingId}/seasons`,
        {
          items: [
            {
              name: 'High season',
              fromDay: '12-15',
              toDay: '01-05',
              adjustBps: 2000,
              minNights: 5,
              maxNights: 14,
              checkInDays: [6, 5],
            },
            {
              name: 'Rules only',
              fromDay: '07-01',
              toDay: '07-31',
              minNights: 3,
              checkInDays: [6],
            },
          ],
        },
        200,
      )
    ).body.data;

    const fetched = (await get(`/host/listings/${listingId}`, 200)).body.data;
    expect(fetched.seasons).toHaveLength(2);
    expect(fetched.seasons[0]).toMatchObject({
      name: 'Rules only',
      nightlyPrice: null,
      adjustBps: null,
      minNights: 3,
      maxNights: null,
      checkInDays: [6],
    });
    // Plan review change 6: [6, 5] saved & read back sorted ascending as [5, 6]
    expect(fetched.seasons[1]).toMatchObject({
      name: 'High season',
      adjustBps: 2000,
      minNights: 5,
      maxNights: 14,
      checkInDays: [5, 6],
    });
    expect(saved.seasons[1].checkInDays).toEqual([5, 6]);

    // 422: max below min
    const badMax = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [{ name: 'Bad', fromDay: '06-01', toDay: '06-10', minNights: 5, maxNights: 4 }],
      },
      422,
    );
    expect(badMax.body.error.details[0].field).toBe('items[0].maxNights');

    // 422: a season maximum below the listing's minimum (2), when the season sets no minimum
    const belowListingMin = await put(
      `/host/listings/${listingId}/seasons`,
      { items: [{ name: 'Bad', fromDay: '06-01', toDay: '06-10', maxNights: 1 }] },
      422,
    );
    expect(belowListingMin.body.error.details[0].field).toBe('items[0].maxNights');

    // 422: checkInDays: [7]
    const badDay = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [{ name: 'BadDay', fromDay: '06-01', toDay: '06-10', checkInDays: [7] }],
      },
      422,
    );
    expect(badDay.body.error.details[0].field).toBe('items[0].checkInDays');

    // 422: season that changes nothing
    const empty = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [{ name: 'Empty', fromDay: '06-01', toDay: '06-10' }],
      },
      422,
    );
    expect(empty.body.error.details[0]).toEqual({
      field: 'items[0]',
      message: 'Set a price change or a stay rule',
    });

    // DB check constraint refuses a row that changes nothing
    await expect(
      t.prisma.seasonRule.create({
        data: {
          orgId,
          listingId,
          name: 'DB Empty',
          fromDay: '06-01',
          toDay: '06-10',
          nightlyPrice: null,
          adjustBps: null,
          minNights: null,
          maxNights: null,
          checkInDays: [],
        },
      }),
    ).rejects.toThrow();
  });

  // ── Tests 8, 9, 12 & 13: Quotes, public booking, availability, and host booking ──
  it('enforces season stay rules on quotes, public booking, availability, and warns (not blocks) host bookings (tests 8, 9, 12, 13)', async () => {
    const listingId = await makeListing({ minNights: 2, fillGapNights: false });
    await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [
          {
            name: 'High season',
            fromDay: '12-15',
            toDay: '01-05',
            minNights: 5,
            checkInDays: [6], // Saturday only
          },
        ],
      },
      200,
    );

    // 2027-12-17 is Friday; 3 nights (to 2027-12-20) breaks both Saturday-only check-in and 5-night minimum
    const hostQuote = (
      await post(
        '/host/bookings/quote',
        { listingId, checkIn: '2027-12-17', checkOut: '2027-12-20', guests: 2 },
        201,
      )
    ).body.data;
    expect(hostQuote.available).toBe(false);
    expect(hostQuote.problems).toEqual([
      'Check-in is on Saturday only (High season)',
      'Minimum stay is 5 nights (High season)',
    ]);

    const pubQuote = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2027-12-17', checkOut: '2027-12-20', guests: 2 })
        .expect(200)
    ).body.data;
    expect(pubQuote.available).toBe(false);
    expect(pubQuote.problems).toEqual([
      'Check-in is on Saturday only (High season)',
      'Minimum stay is 5 nights (High season)',
    ]);

    // Same 3-night stay starting the day before the season (2027-12-14, Tue) gets neither problem
    const beforeQuote = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2027-12-14', checkOut: '2027-12-17', guests: 2 })
        .expect(200)
    ).body.data;
    expect(beforeQuote.available).toBe(true);
    expect(beforeQuote.problems).toEqual([]);

    // Test 9: Public booking refuses the Friday stay with 422 on checkIn, then accepts valid Sat 5-night stay
    const phone1 = nextPhone();
    const otp1 = await verifyGuestPhone(phone1);
    const badBook = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: '2027-12-17',
        checkOut: '2027-12-20',
        guests: 2,
        name: 'Friday Guest',
        phone: phone1,
        code: otp1,
      })
      .expect(422);
    expect(badBook.body.error.details[0]).toEqual({
      field: 'checkIn',
      message: 'Check-in is on Saturday only (High season)',
    });

    const phone2 = nextPhone();
    const otp2 = await verifyGuestPhone(phone2);
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: '2027-12-18', // Saturday
        checkOut: '2027-12-23', // 5 nights
        guests: 2,
        name: 'Saturday Guest',
        phone: phone2,
        code: otp2,
      })
      .expect(201);

    // Test 12: Availability returns noCheckIn, minNights (only where != listing min), and fillGapNights
    const avail = (
      await t
        .http()
        .get(
          `/api/v1/public/sites/${slug}/listings/${listingId}/availability?from=2027-12-14&to=2027-12-21`,
        )
        .expect(200)
    ).body.data;
    expect(avail.fillGapNights).toBe(false);
    // 2027-12-14 is outside season; 2027-12-18 is Saturday; 15, 16, 17, 19, 20 are noCheckIn
    expect(avail.noCheckIn).toEqual([
      '2027-12-15',
      '2027-12-16',
      '2027-12-17',
      '2027-12-19',
      '2027-12-20',
    ]);
    expect(avail.minNights).toEqual({
      '2027-12-15': 5,
      '2027-12-16': 5,
      '2027-12-17': 5,
      '2027-12-18': 5,
      '2027-12-19': 5,
      '2027-12-20': 5,
    });

    // Test 13: Host booking still saves inside a season that refuses those dates
    await post(
      '/host/bookings',
      {
        listingId,
        checkIn: '2027-12-24', // Friday, 2 nights (breaks both rules)
        checkOut: '2027-12-26',
        guests: 2,
        guest: { name: 'Host Override Guest', phone: nextPhone() },
      },
      201,
    );
  });

  // ── Tests 10 & 11: Gap nights, touching bookings, and date search ──
  it('handles gap nights, touching bookings, and date search filtering (tests 10 & 11)', async () => {
    const listingId = await makeListing({ minNights: 2, fillGapNights: false });
    await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [
          {
            name: 'High season',
            fromDay: '12-15',
            toDay: '01-05',
            minNights: 5,
            checkInDays: [6], // Saturday only
          },
        ],
      },
      200,
    );

    // Date search (test 11): refuses Friday 3-night stay, accepts Saturday 5-night stay
    const searchBad = (
      await t
        .http()
        .get(
          `/api/v1/public/sites/${slug}/available?checkIn=2028-12-15&checkOut=2028-12-18&guests=2`,
        )
        .expect(200)
    ).body.data;
    expect(searchBad.listingIds).not.toContain(listingId);

    // 2028-12-16 is Saturday
    const searchGood = (
      await t
        .http()
        .get(
          `/api/v1/public/sites/${slug}/available?checkIn=2028-12-16&checkOut=2028-12-21&guests=2`,
        )
        .expect(200)
    ).body.data;
    expect(searchGood.listingIds).toContain(listingId);

    // Create two bookings leaving a 2-night gap: 2028-12-19 (Tue) to 2028-12-21 (Thu)
    await post(
      '/host/bookings',
      {
        listingId,
        checkIn: '2028-12-16',
        checkOut: '2028-12-19',
        guests: 2,
        guest: { name: 'Left Side', phone: nextPhone() },
        confirm: true,
      },
      201,
    );
    await post(
      '/host/bookings',
      {
        listingId,
        checkIn: '2028-12-21',
        checkOut: '2028-12-23', // checks out Saturday 2028-12-23
        guests: 2,
        guest: { name: 'Right Side', phone: nextPhone() },
        confirm: true,
      },
      201,
    );

    // Plan review change 1: back-to-back stay starting on checkout day (2028-12-23 Sat, 5 nights)
    // quotes as available with fillGapNights OFF (touching booking is not a clash)
    const touchingQuote = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2028-12-23', checkOut: '2028-12-28', guests: 2 })
        .expect(200)
    ).body.data;
    expect(touchingQuote.available).toBe(true);
    expect(touchingQuote.problems).toEqual([]);

    // With fillGapNights OFF: gap is not in search and booking the gap is 422
    const gapSearchOff = (
      await t
        .http()
        .get(
          `/api/v1/public/sites/${slug}/available?checkIn=2028-12-19&checkOut=2028-12-21&guests=2`,
        )
        .expect(200)
    ).body.data;
    expect(gapSearchOff.listingIds).not.toContain(listingId);

    // With fillGapNights OFF, the quote for the gap keeps the season's rules
    const gapQuoteOff = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2028-12-19', checkOut: '2028-12-21', guests: 2 })
        .expect(200)
    ).body.data;
    expect(gapQuoteOff.available).toBe(false);
    expect(gapQuoteOff.problems).toEqual([
      'Check-in is on Saturday only (High season)',
      'Minimum stay is 5 nights (High season)',
    ]);

    const phoneOff = nextPhone();
    const otpOff = await verifyGuestPhone(phoneOff);
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: '2028-12-19',
        checkOut: '2028-12-21',
        guests: 2,
        name: 'Gap Off Guest',
        phone: phoneOff,
        code: otpOff,
      })
      .expect(422);

    // Turn fillGapNights ON
    await patch(`/host/listings/${listingId}`, { fillGapNights: true }, 200);

    // Plan review change 1: public quote of the gap returns available: true
    const gapQuoteOn = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2028-12-19', checkOut: '2028-12-21', guests: 2 })
        .expect(200)
    ).body.data;
    expect(gapQuoteOn.available).toBe(true);
    expect(gapQuoteOn.problems).toEqual([]);

    // Test 11: gap now appears in date search
    const gapSearchOn = (
      await t
        .http()
        .get(
          `/api/v1/public/sites/${slug}/available?checkIn=2028-12-19&checkOut=2028-12-21&guests=2`,
        )
        .expect(200)
    ).body.data;
    expect(gapSearchOn.listingIds).toContain(listingId);

    // 1-night stay at start of gap (does not fill it) is still 422
    const phonePartial = nextPhone();
    const otpPartial = await verifyGuestPhone(phonePartial);
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: '2028-12-19',
        checkOut: '2028-12-20',
        guests: 2,
        name: 'Partial Gap Guest',
        phone: phonePartial,
        code: otpPartial,
      })
      .expect(422);

    // Booking the exact gap succeeds (201)
    const phoneGap = nextPhone();
    const otpGap = await verifyGuestPhone(phoneGap);
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: '2028-12-19',
        checkOut: '2028-12-21',
        guests: 2,
        name: 'Exact Gap Guest',
        phone: phoneGap,
        code: otpGap,
      })
      .expect(201);
  });
});

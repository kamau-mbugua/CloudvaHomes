import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outbox } from '../src/modules/notifications/senders.js';
import {
  acceptInvite,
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

describe('Phase 21, slice 1 — Seasons for stay pricing (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let listingId: string;
  const slug = 'seasons-villa';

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

  beforeAll(async () => {
    t = await createTestApp();
    await resetDb(t.prisma);

    const adminEmail = 'seasons-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Seasons Villa Host',
      kind: 'HOST',
      ownerEmail: 'seasons-owner@hodi.invalid',
      ownerPhone: '+254726000001',
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    // Publish host site with ON_ARRIVAL payment so public booking works without Daraja
    await patch(
      '/host/site',
      {
        slug,
        businessName: 'Seasons Villa',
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
        { code: 'SVH', name: 'Seasons House', county: 'Nairobi', location: 'Karen' },
        201,
      )
    ).body.data;

    const listing = (
      await post(
        '/host/listings',
        {
          propertyId: prop.id,
          unitNumber: 'V1',
          title: 'Garden Villa',
          nightlyPrice: '500000', // KES 5,000
          weekendPrice: '600000', // KES 6,000
          cleaningFee: '100000', // KES 1,000
          weeklyDiscountBps: 1000,
          published: true,
        },
        201,
      )
    ).body.data;
    listingId = listing.id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Test 6: Saving seasons, ordering, trimming, audit, clearing, Caretaker 403 ──
  it('saves seasons (trimming names, ordered by fromDay), audits, clears, and blocks Caretaker (test 6)', async () => {
    const saved = (
      await put(
        `/host/listings/${listingId}/seasons`,
        {
          items: [
            { name: '  High season  ', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
            { name: 'Mid year', fromDay: '07-01', toDay: '07-31', nightlyPrice: '750000' },
          ],
        },
        200,
      )
    ).body.data;

    expect(
      saved.seasons.map((s: { name: string; fromDay: string }) => [s.name, s.fromDay]),
    ).toEqual([
      ['Mid year', '07-01'],
      ['High season', '12-15'],
    ]);

    // GET /host/listings/:id returns them in fromDay order with trimmed name
    const fetched = (await get(`/host/listings/${listingId}`, 200)).body.data;
    expect(fetched.seasons).toHaveLength(2);
    expect(fetched.seasons[0]).toMatchObject({
      name: 'Mid year',
      fromDay: '07-01',
      toDay: '07-31',
      nightlyPrice: '750000',
      adjustBps: null,
    });
    expect(fetched.seasons[1]).toMatchObject({
      name: 'High season',
      fromDay: '12-15',
      toDay: '01-05',
      nightlyPrice: null,
      adjustBps: 2000,
    });

    // Audit log has listing.seasons with before and after
    const auditRow = await t.prisma.auditLog.findFirst({
      where: { orgId, entity: 'listing', entityId: listingId, action: 'listing.seasons' },
      orderBy: { createdAt: 'desc' },
    });
    expect(auditRow).toBeTruthy();
    expect((auditRow!.before as { seasons: unknown[] }).seasons).toEqual([]);
    expect((auditRow!.after as { seasons: unknown[] }).seasons).toHaveLength(2);

    // { items: [] } clears them
    const cleared = (await put(`/host/listings/${listingId}/seasons`, { items: [] }, 200)).body
      .data;
    expect(cleared.seasons).toEqual([]);

    // Caretaker (has listings:view, not listings:update) gets 403
    const caretakerRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, name: 'Caretaker' },
      select: { id: true },
    });
    const ctEmail = 'seasons-caretaker@hodi.invalid';
    await post(
      '/users/invitations',
      { firstName: 'Care', lastName: 'Taker', email: ctEmail, roleId: caretakerRole.id },
      201,
    );
    const caretaker = await acceptInvite(t, ctEmail);
    await put(`/host/listings/${listingId}/seasons`, { items: [] }, 403, caretaker);
  });

  // ── Test 7: Refusals (422) + direct Prisma DB CHECK constraint ──
  it('refuses invalid seasons (overlap across New Year, 02-29, both price and percent, 21 seasons) and enforces DB check (test 7)', async () => {
    // Overlap across New Year
    const overlap = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [
          { name: 'High season', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
          { name: 'New Year', fromDay: '01-01', toDay: '01-03', nightlyPrice: '900000' },
        ],
      },
      422,
    );
    expect(overlap.body.error.details[0].field).toBe('items');

    // 02-29 boundary
    const leap = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [{ name: 'Leap', fromDay: '02-29', toDay: '03-05', adjustBps: 1000 }],
      },
      422,
    );
    expect(leap.body.error.details[0].field).toBe('items[0].fromDay');

    // Both price and percent
    const both = await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [
          {
            name: 'Both',
            fromDay: '06-01',
            toDay: '06-10',
            nightlyPrice: '700000',
            adjustBps: 1500,
          },
        ],
      },
      422,
    );
    expect(both.body.error.details[0].field).toBe('items[0]');

    // 21 seasons
    const twentyOne = Array.from({ length: 21 }, (_, i) => {
      const m = String((i % 12) + 1).padStart(2, '0');
      const d = String(Math.floor(i / 12) + 1).padStart(2, '0');
      return { name: `S${i + 1}`, fromDay: `${m}-${d}`, toDay: `${m}-${d}`, adjustBps: 1000 };
    });
    const tooMany = await put(`/host/listings/${listingId}/seasons`, { items: twentyOne }, 422);
    expect(tooMany.body.error.details[0].field).toBe('items');

    // Direct Prisma seasonRule.create with both nightlyPrice and adjustBps must fail DB CHECK constraint
    await expect(
      t.prisma.seasonRule.create({
        data: {
          orgId,
          listingId,
          name: 'DB Check Violation',
          fromDay: '06-01',
          toDay: '06-10',
          nightlyPrice: 700_000n,
          adjustBps: 1000,
        },
      }),
    ).rejects.toThrow();
  });

  // ── Tests 8 & 9: Host/public quotes, special price precedence, and frozen booking lines ──
  it('quotes seasons identically on host & public endpoints, lets special price win, and freezes booking lines (tests 8 & 9)', async () => {
    await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [
          { name: 'High season', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 }, // +20%
          { name: 'Mid year', fromDay: '07-01', toDay: '07-31', nightlyPrice: '750000' }, // fixed KES 7,500
        ],
      },
      200,
    );

    // Special price on 2027-12-24 inside High season
    await put(
      `/host/listings/${listingId}/special-prices`,
      {
        items: [
          {
            fromDate: '2027-12-24',
            toDate: '2027-12-24',
            nightlyPrice: '950000',
            label: 'Christmas Eve',
          },
        ],
      },
      200,
    );

    // 2027-12-23 (Thu, 500k +20% = 600k), 2027-12-24 (special = 950k), 2027-12-25 (Sat, 600k +20% = 720k) + 100k cleaning = 2,370,000
    const hostQuote = (
      await post(
        '/host/bookings/quote',
        { listingId, checkIn: '2027-12-23', checkOut: '2027-12-26', guests: 2 },
        201,
      )
    ).body.data.quote;

    expect(hostQuote.total).toBe('2370000');
    expect(hostQuote.lines.filter((l: { kind: string }) => l.kind === 'NIGHT')).toEqual([
      {
        kind: 'NIGHT',
        date: '2027-12-23',
        label: 'Night of 2027-12-23 (High season)',
        amount: '600000',
      },
      {
        kind: 'NIGHT',
        date: '2027-12-24',
        label: 'Night of 2027-12-24 (Christmas Eve)',
        amount: '950000',
      },
      {
        kind: 'NIGHT',
        date: '2027-12-25',
        label: 'Night of 2027-12-25 (High season)',
        amount: '720000',
      },
    ]);

    // Public quote gives the exact same lines and total
    const pubQuote = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn: '2027-12-23', checkOut: '2027-12-26', guests: 2 })
        .expect(200)
    ).body.data;
    expect(pubQuote.total).toBe(hostQuote.total);
    expect(pubQuote.lines).toEqual(hostQuote.lines);

    // Fixed-price season quote in July: 2027-07-02 (Fri) + 2027-07-03 (Sat) -> both 750k + 100k cleaning = 1,600,000
    const julyQuote = (
      await post(
        '/host/bookings/quote',
        { listingId, checkIn: '2027-07-02', checkOut: '2027-07-04', guests: 2 },
        201,
      )
    ).body.data.quote;
    expect(julyQuote.total).toBe('1600000');
    expect(julyQuote.lines[0]).toMatchObject({
      label: 'Night of 2027-07-02 (Mid year)',
      amount: '750000',
    });

    // Test 9: Frozen lines — public booking + host booking keep their lines & total after seasons change
    const guestPhone = '+254726000099';
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/verify`)
      .send({ phone: guestPhone })
      .expect(202);
    const otp = latestOtpFromSms(guestPhone);

    const pubBooking = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: '2027-12-23',
          checkOut: '2027-12-26',
          guests: 2,
          name: 'Public Guest',
          phone: guestPhone,
          code: otp,
        })
        .expect(201)
    ).body.data;

    const hostBooking = (
      await post(
        '/host/bookings',
        {
          listingId,
          checkIn: '2027-07-02',
          checkOut: '2027-07-04',
          guests: 2,
          guest: { name: 'Host Guest', phone: '+254726000088' },
        },
        201,
      )
    ).body.data;

    const pubRow = await t.prisma.booking.findFirstOrThrow({
      where: { orgId, code: pubBooking.code },
      select: { id: true },
    });
    const pubBefore = (await get(`/host/bookings/${pubRow.id}`, 200)).body.data;
    expect(pubBefore.total).toBe('2370000');
    expect(pubBefore.lines).toEqual(hostQuote.lines);
    expect(hostBooking.total).toBe('1600000');
    expect(hostBooking.lines).toEqual(julyQuote.lines);

    // Change seasons afterwards -> neither booking's lines or total change
    await put(
      `/host/listings/${listingId}/seasons`,
      {
        items: [{ name: 'Changed', fromDay: '01-01', toDay: '12-31', nightlyPrice: '100000' }],
      },
      200,
    );

    const pubAfter = (await get(`/host/bookings/${pubRow.id}`, 200)).body.data;
    const hostAfter = (await get(`/host/bookings/${hostBooking.id}`, 200)).body.data;
    expect(pubAfter.total).toBe('2370000');
    expect(pubAfter.lines).toEqual(hostQuote.lines);
    expect(hostAfter.total).toBe('1600000');
    expect(hostAfter.lines).toEqual(julyQuote.lines);
  });

  // ── Test 10: Special prices from the web's shape (items + one-night range + overlap 422) ──
  it('saves a one-night special price via { items } and still refuses overlaps (test 10)', async () => {
    const saved = (
      await put(
        `/host/listings/${listingId}/special-prices`,
        {
          items: [
            {
              fromDate: '2028-01-01',
              toDate: '2028-01-01',
              nightlyPrice: '900000',
              label: 'New Year Night',
            },
          ],
        },
        200,
      )
    ).body.data;
    expect(saved.specialPrices).toHaveLength(1);
    expect(saved.specialPrices[0]).toMatchObject({
      fromDate: '2028-01-01',
      toDate: '2028-01-01',
      nightlyPrice: '900000',
      label: 'New Year Night',
    });

    await put(
      `/host/listings/${listingId}/special-prices`,
      {
        items: [
          { fromDate: '2028-01-01', toDate: '2028-01-03', nightlyPrice: '900000' },
          { fromDate: '2028-01-03', toDate: '2028-01-05', nightlyPrice: '850000' },
        ],
      },
      422,
    );
  });
});

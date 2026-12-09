import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatDateOnly, parseDateOnly } from '../src/common/dates/date-only.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { BookingsService } from '../src/modules/stays/bookings/bookings.service.js';
import { nairobiToday } from '../src/modules/stays/bookings/booking-view.js';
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

describe('Phase 21, slice 4 — Promo codes (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let owner: Session;
  let orgId: string;
  let listingId: string;
  let secondListingId: string;
  let otherOwner: Session;
  let otherListingId: string;
  const slug = 'promo-villa';
  const otherSlug = 'other-promo-villa';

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

  const del = (path: string, expectStatus: number, session?: Session) =>
    t
      .http()
      .delete(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .expect(expectStatus);

  const get = (path: string, expectStatus: number, session?: Session) =>
    t
      .http()
      .get(`/api/v1${path}`)
      .set(auth(session ?? owner))
      .expect(expectStatus);

  async function verifyPhone(siteSlug: string, phone: string): Promise<string> {
    await t.http().post(`/api/v1/public/sites/${siteSlug}/verify`).send({ phone }).expect(202);
    return latestOtpFromSms(phone);
  }

  let prevTrustProxy: string | undefined;

  beforeAll(async () => {
    prevTrustProxy = process.env.TRUST_PROXY_HOPS;
    process.env.TRUST_PROXY_HOPS = '1';
    t = await createTestApp();
    await resetDb(t.prisma);

    const adminEmail = 'promo-admin@hodi.invalid';
    await createPlatformAdmin(t.prisma, adminEmail);
    admin = await login(t, adminEmail);

    const onboarded = await onboardOrg(t, admin, {
      name: 'Promo Villa Host',
      kind: 'HOST',
      ownerEmail: 'promo-owner@hodi.invalid',
      ownerPhone: '+254726000041',
    });
    orgId = onboarded.orgId;
    owner = onboarded.owner;

    await patch(
      '/host/site',
      {
        slug,
        businessName: 'Promo Villa',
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
      await post('/properties', { name: 'Promo Compound', code: 'PRC', county: 'Kilifi' }, 201)
    ).body.data as { id: string };

    const listing = (
      await post(
        '/host/listings',
        {
          propertyId: prop.id,
          unitNumber: 'P1',
          title: 'Palm Villa',
          nightlyPrice: '1000000', // KES 10,000
          cleaningFee: '100000', // KES 1,000
          maxGuests: 4,
          published: true,
        },
        201,
      )
    ).body.data as { id: string };
    listingId = listing.id;

    const listing2 = (
      await post(
        '/host/listings',
        {
          propertyId: prop.id,
          unitNumber: 'P2',
          title: 'Garden Studio',
          nightlyPrice: '500000',
          cleaningFee: '0',
          maxGuests: 2,
          published: true,
        },
        201,
      )
    ).body.data as { id: string };
    secondListingId = listing2.id;

    // Second host org for cross-org checks
    const other = await onboardOrg(t, admin, {
      name: 'Other Promo Host',
      kind: 'HOST',
      ownerEmail: 'promo-other@hodi.invalid',
      ownerPhone: '+254726000042',
    });
    otherOwner = other.owner;
    await patch(
      '/host/site',
      {
        slug: otherSlug,
        businessName: 'Other Promo Villa',
        published: true,
        rules: { bookingMode: 'INSTANT', payWhen: 'ON_ARRIVAL', cancellation: 'FLEXIBLE' },
      },
      200,
      otherOwner,
    );
    const otherProp = (
      await post(
        '/properties',
        { name: 'Other Compound', code: 'OPC', county: 'Kwale' },
        201,
        otherOwner,
      )
    ).body.data as { id: string };
    otherListingId = (
      await post(
        '/host/listings',
        {
          propertyId: otherProp.id,
          unitNumber: 'O1',
          title: 'Other Suite',
          nightlyPrice: '800000',
          cleaningFee: '0',
          maxGuests: 2,
          published: true,
        },
        201,
        otherOwner,
      )
    ).body.data.id as string;
  });

  afterAll(async () => {
    if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY_HOPS;
    else process.env.TRUST_PROXY_HOPS = prevTrustProxy;
    await t.close();
  });

  it('5. manages promo codes: create, list, edit, pause, validate 422, 409 duplicate, delete unused/used, Caretaker RBAC, and DB check', async () => {
    const created = (
      await post(
        '/host/promo-codes',
        {
          code: ' karibu10 ',
          kind: 'PERCENT',
          percentBps: 1000,
          listingId: null,
          minNights: 2,
          maxUses: 10,
        },
        201,
      )
    ).body.data;
    expect(created).toMatchObject({
      code: 'KARIBU10',
      kind: 'PERCENT',
      percentBps: 1000,
      amountOff: null,
      listingId: null,
      listingTitle: null,
      minNights: 2,
      maxUses: 10,
      active: true,
      usesInHand: 0,
    });

    // List includes the code with usesInHand
    const list1 = (await get('/host/promo-codes', 200)).body.data as { id: string }[];
    expect(list1.some((p) => p.id === created.id)).toBe(true);

    // Edit & pause
    const updated = (
      await patch(`/host/promo-codes/${created.id}`, { percentBps: 1500, active: false }, 200)
    ).body.data;
    expect(updated.percentBps).toBe(1500);
    expect(updated.active).toBe(false);

    // A PATCH that sends one field keeps the saved values for the rest
    const partial = (await patch(`/host/promo-codes/${created.id}`, { maxUses: 20 }, 200)).body
      .data;
    expect([partial.kind, partial.percentBps, partial.maxUses, partial.active]).toEqual([
      'PERCENT',
      1500,
      20,
      false,
    ]);

    // A PATCH can't move a code to another organisation's listing
    const otherListingPatch = await patch(
      `/host/promo-codes/${created.id}`,
      { listingId: otherListingId },
      422,
    );
    expect(otherListingPatch.body.error.details[0].field).toBe('listingId');

    // 409 duplicate case-ignored
    await post('/host/promo-codes', { code: 'karibu10', kind: 'PERCENT', percentBps: 500 }, 409);

    // 422 on field: bad code format
    const badFormat = await post(
      '/host/promo-codes',
      { code: 'AB', kind: 'PERCENT', percentBps: 1000 },
      422,
    );
    expect(badFormat.body.error.details[0].field).toBe('code');

    // 422 on field: both percentage and amount
    const bothValues = await post(
      '/host/promo-codes',
      { code: 'BOTH10', kind: 'PERCENT', percentBps: 1000, amountOff: '50000' },
      422,
    );
    expect(bothValues.body.error.details[0].field).toBe('amountOff');

    // 422 on field: 0%
    const zeroPct = await post(
      '/host/promo-codes',
      { code: 'ZERO10', kind: 'PERCENT', percentBps: 0 },
      422,
    );
    expect(zeroPct.body.error.details[0].field).toBe('percentBps');

    // 422 on field: validTo before validFrom
    const badDates = await post(
      '/host/promo-codes',
      {
        code: 'DATES10',
        kind: 'PERCENT',
        percentBps: 1000,
        validFrom: '2027-06-10',
        validTo: '2027-06-05',
      },
      422,
    );
    expect(badDates.body.error.details[0].field).toBe('validTo');

    // 422 on field: listing from another organisation
    const otherListingErr = await post(
      '/host/promo-codes',
      { code: 'OTHER10', kind: 'PERCENT', percentBps: 1000, listingId: otherListingId },
      422,
    );
    expect(otherListingErr.body.error.details[0].field).toBe('listingId');

    // Delete unused code succeeds
    await del(`/host/promo-codes/${created.id}`, 200);
    const listAfterDel = (await get('/host/promo-codes', 200)).body.data as { id: string }[];
    expect(listAfterDel.some((p) => p.id === created.id)).toBe(false);

    // Caretaker can list (listings:view) but gets 403 creating (listings:update)
    const caretakerRole = await t.prisma.role.findFirstOrThrow({
      where: { orgId, name: 'Caretaker' },
      select: { id: true },
    });
    const ctEmail = 'promo-caretaker@hodi.invalid';
    await post(
      '/users/invitations',
      { firstName: 'Care', lastName: 'Taker', email: ctEmail, roleId: caretakerRole.id },
      201,
    );
    const caretaker = await acceptInvite(t, ctEmail);
    await get('/host/promo-codes', 200, caretaker);
    await post(
      '/host/promo-codes',
      { code: 'CT10', kind: 'PERCENT', percentBps: 1000 },
      403,
      caretaker,
    );

    // Database check refuses a PERCENT row with amountOff set directly via Prisma
    await expect(
      t.prisma.promoCode.create({
        data: {
          orgId,
          code: 'DBCHK1',
          kind: 'PERCENT',
          percentBps: 1000,
          amountOff: 50_000n,
        },
      }),
    ).rejects.toThrow(/promo_codes_valid_chk/);
  });

  it('5b. another organisation can neither see nor change a code', async () => {
    const mine = (
      await post('/host/promo-codes', { code: 'MINEONLY', kind: 'PERCENT', percentBps: 1000 }, 201)
    ).body.data as { id: string };

    const theirList = (await get('/host/promo-codes', 200, otherOwner)).body.data as {
      id: string;
    }[];
    expect(theirList.some((p) => p.id === mine.id)).toBe(false);
    await patch(`/host/promo-codes/${mine.id}`, { active: false }, 404, otherOwner);
    await del(`/host/promo-codes/${mine.id}`, 404, otherOwner);

    const still = (await get('/host/promo-codes', 200)).body.data as {
      id: string;
      active: boolean;
    }[];
    expect(still.find((p) => p.id === mine.id)?.active).toBe(true);
  });

  it('6. public quote applies lower-case code, reports every Decision 5 problem while keeping stay available, rejects cross-org code, and host quote has no promo', async () => {
    const today = nairobiToday();
    const checkIn = plusDays(today, 20);
    const checkOut = plusDays(today, 22); // 2 nights = 2,000,000 + 100,000 cleaning = 2,100,000

    await post('/host/promo-codes', { code: 'WELCOME10', kind: 'PERCENT', percentBps: 1000 }, 201);
    await post(
      '/host/promo-codes',
      { code: 'PAUSED10', kind: 'PERCENT', percentBps: 1000, active: false },
      201,
    );
    await post(
      '/host/promo-codes',
      { code: 'STUDIOONLY', kind: 'PERCENT', percentBps: 1000, listingId: secondListingId },
      201,
    );
    await post(
      '/host/promo-codes',
      { code: 'FUTURE10', kind: 'PERCENT', percentBps: 1000, validFrom: plusDays(today, 5) },
      201,
    );
    await post(
      '/host/promo-codes',
      { code: 'EXPIRED10', kind: 'PERCENT', percentBps: 1000, validTo: plusDays(today, -2) },
      201,
    );
    await post(
      '/host/promo-codes',
      { code: 'MIN3NIGHTS', kind: 'PERCENT', percentBps: 1000, minNights: 3 },
      201,
    );
    // Code belonging to the other org
    await post(
      '/host/promo-codes',
      { code: 'OTHERORG10', kind: 'PERCENT', percentBps: 1000 },
      201,
      otherOwner,
    );

    // Lower-case code applies: 10% off 2,000,000 = -200,000; cleaning 100,000 untouched -> 1,900,000
    const applied = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn, checkOut, guests: 2, promoCode: ' welcome10 ' })
        .expect(200)
    ).body.data;
    expect(applied.promo).toEqual({ code: 'WELCOME10', applied: true, problem: null });
    expect(applied.total).toBe('1900000');
    expect(applied.lines[applied.lines.length - 1]).toEqual({
      kind: 'PROMO',
      label: 'Promo code WELCOME10 (10%)',
      amount: '-200000',
    });

    // Every problem keeps stay available & priced without the code (2,100,000)
    const cases: [string, string][] = [
      ['DOESNOTEXIST', "This code isn't valid"],
      ['PAUSED10', "This code isn't valid"],
      ['STUDIOONLY', "This code isn't valid"],
      ['OTHERORG10', "This code isn't valid"],
      ['FUTURE10', "This code isn't valid yet"],
      ['EXPIRED10', 'This code has expired'],
      ['MIN3NIGHTS', 'This code needs a stay of at least 3 nights'],
    ];
    for (const [code, expectedProblem] of cases) {
      const q = (
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .send({ checkIn, checkOut, guests: 2, promoCode: code })
          .expect(200)
      ).body.data;
      expect(q.available).toBe(true);
      expect(q.total).toBe('2100000');
      expect(q.promo).toEqual({ code, applied: false, problem: expectedProblem });
      expect(q.lines.some((l: { kind: string }) => l.kind === 'PROMO')).toBe(false);
    }

    // No promoCode -> promo: null
    const noPromo = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({ checkIn, checkOut, guests: 2 })
        .expect(200)
    ).body.data;
    expect(noPromo.promo).toBeNull();

    // Host quote has no promo field
    const hostQ = (
      await post('/host/bookings/quote', { listingId, checkIn, checkOut, guests: 2 }, 201)
    ).body.data;
    expect(hostQ.promo).toBeUndefined();
  });

  it('7. public booking saves PROMO line, lowered total/dueNow, and PromoRedemption; invalid code is 422 on promoCode; used code cannot be deleted (409)', async () => {
    const today = nairobiToday();
    const checkIn = plusDays(today, 30);
    const checkOut = plusDays(today, 32); // 2 nights = 2,000,000 + 100,000 cleaning

    const fixedCode = (
      await post(
        '/host/promo-codes',
        { code: 'SAVE500', kind: 'AMOUNT', amountOff: '50000' }, // KES 500 off
        201,
      )
    ).body.data as { id: string };

    // Invalid code is 422 on promoCode
    const badPhone = '+254712300001';
    const badOtp = await verifyPhone(slug, badPhone);
    const badRes = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn,
        checkOut,
        guests: 2,
        name: 'Bad Promo Guest',
        phone: badPhone,
        code: badOtp,
        promoCode: 'EXPIRED10',
      })
      .expect(422);
    expect(badRes.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'promoCode', message: 'This code has expired' }),
      ]),
    );

    // Valid booking with SAVE500 -> total 2,050,000; ON_ARRIVAL -> dueNow 0
    const phone = '+254712300002';
    const otp = await verifyPhone(slug, phone);
    const booked = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn,
          checkOut,
          guests: 2,
          name: 'Good Promo Guest',
          phone,
          code: otp,
          promoCode: 'save500',
        })
        .expect(201)
    ).body.data as { code: string };

    const row = await t.prisma.booking.findFirstOrThrow({
      where: { orgId, code: booked.code },
      include: { promoRedemption: true },
    });
    expect(row.total).toBe(2_050_000n);
    expect(row.dueNow).toBe(0n);
    expect(row.lines).toEqual(
      expect.arrayContaining([{ kind: 'PROMO', label: 'Promo code SAVE500', amount: '-50000' }]),
    );
    expect(row.promoRedemption).toMatchObject({
      promoCodeId: fixedCode.id,
      bookingId: row.id,
      amount: 50_000n,
    });

    // Deleting a used code returns 409
    const delRes = await del(`/host/promo-codes/${fixedCode.id}`, 409);
    expect(delRes.body.error.message).toBe('This code has been used. Pause it instead');
  });

  it('8. maxUses: 1 blocks second booking, frees use on cancel and on HELD expiry', async () => {
    const today = nairobiToday();
    await post(
      '/host/promo-codes',
      { code: 'ONCE10', kind: 'PERCENT', percentBps: 1000, maxUses: 1 },
      201,
    );

    // First booking takes the 1 use
    const p1 = '+254712300011';
    const otp1 = await verifyPhone(slug, p1);
    const b1 = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: plusDays(today, 40),
          checkOut: plusDays(today, 41),
          guests: 2,
          name: 'First Guest',
          phone: p1,
          code: otp1,
          promoCode: 'ONCE10',
        })
        .expect(201)
    ).body.data as { code: string };

    // Public quote reports "This code has been used up"
    const usedUpQ = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .send({
          checkIn: plusDays(today, 45),
          checkOut: plusDays(today, 46),
          guests: 2,
          promoCode: 'ONCE10',
        })
        .expect(200)
    ).body.data;
    expect(usedUpQ.promo).toEqual({
      code: 'ONCE10',
      applied: false,
      problem: 'This code has been used up',
    });

    // Second booking is 422 "This code has been used up"
    const p2 = '+254712300012';
    const otp2 = await verifyPhone(slug, p2);
    const blocked = await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: plusDays(today, 45),
        checkOut: plusDays(today, 46),
        guests: 2,
        name: 'Second Guest',
        phone: p2,
        code: otp2,
        promoCode: 'ONCE10',
      })
      .expect(422);
    expect(blocked.body.error.details[0]).toMatchObject({
      field: 'promoCode',
      message: 'This code has been used up',
    });

    // Cancel first booking -> frees use
    const b1Row = await t.prisma.booking.findFirstOrThrow({ where: { orgId, code: b1.code } });
    const usesOf = async (code: string) =>
      (
        (await get('/host/promo-codes', 200)).body.data as { code: string; usesInHand: number }[]
      ).find((p) => p.code === code)?.usesInHand;
    expect(await usesOf('ONCE10')).toBe(1);
    await post(`/host/bookings/${b1Row.id}/cancel`, { reason: 'Guest changed plans' }, 200);
    // The host list stops counting the cancelled booking's use
    expect(await usesOf('ONCE10')).toBe(0);

    // Switch site to FULL payment so the next booking is HELD (with holdExpiresAt)
    await patch(
      '/host/site',
      { rules: { bookingMode: 'INSTANT', payWhen: 'FULL', cancellation: 'FLEXIBLE' } },
      200,
    );

    // Now second booking succeeds as HELD and uses ONCE10
    const p3 = '+254712300013';
    const otp3 = await verifyPhone(slug, p3);
    const b2 = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: plusDays(today, 45),
          checkOut: plusDays(today, 46),
          guests: 2,
          name: 'Held Guest',
          phone: p3,
          code: otp3,
          promoCode: 'ONCE10',
        })
        .expect(201)
    ).body.data as { code: string; status: string };
    expect(b2.status).toBe('HELD');

    // Expire the HELD booking with expireAll(laterTime) -> frees its use
    const bookingsSvc = t.app.get(BookingsService);
    const expired = await bookingsSvc.expireAll(new Date(Date.now() + 24 * 3600_000));
    expect(expired.held).toBeGreaterThanOrEqual(1);

    // Switch back to ON_ARRIVAL and confirm ONCE10 can be booked again
    await patch(
      '/host/site',
      { rules: { bookingMode: 'INSTANT', payWhen: 'ON_ARRIVAL', cancellation: 'FLEXIBLE' } },
      200,
    );
    const p4 = '+254712300014';
    const otp4 = await verifyPhone(slug, p4);
    await t
      .http()
      .post(`/api/v1/public/sites/${slug}/bookings`)
      .send({
        listingId,
        checkIn: plusDays(today, 50),
        checkOut: plusDays(today, 51),
        guests: 2,
        name: 'After Expiry Guest',
        phone: p4,
        code: otp4,
        promoCode: 'ONCE10',
      })
      .expect(201);
  });

  it('9. concurrent bookings with maxUses: 1 yield exactly one 201, one 422, and one redemption', async () => {
    const today = nairobiToday();
    const raceCode = (
      await post(
        '/host/promo-codes',
        { code: 'RACE1', kind: 'PERCENT', percentBps: 1000, maxUses: 1 },
        201,
      )
    ).body.data as { id: string };

    const phoneA = '+254712300021';
    const phoneB = '+254712300022';
    const otpA = await verifyPhone(slug, phoneA);
    const otpB = await verifyPhone(slug, phoneB);

    const [resA, resB] = await Promise.all([
      t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: plusDays(today, 60),
          checkOut: plusDays(today, 61),
          guests: 2,
          name: 'Race Guest A',
          phone: phoneA,
          code: otpA,
          promoCode: 'RACE1',
        }),
      t
        .http()
        .post(`/api/v1/public/sites/${slug}/bookings`)
        .send({
          listingId,
          checkIn: plusDays(today, 65),
          checkOut: plusDays(today, 66),
          guests: 2,
          name: 'Race Guest B',
          phone: phoneB,
          code: otpB,
          promoCode: 'RACE1',
        }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 422]);

    const loser = resA.status === 422 ? resA : resB;
    expect(loser.body.error.details[0]).toMatchObject({
      field: 'promoCode',
      message: 'This code has been used up',
    });

    const redemptions = await t.prisma.promoRedemption.count({
      where: { promoCodeId: raceCode.id },
    });
    expect(redemptions).toBe(1);
  });

  it('10. rate-limits failed promo lookups per IP per site without blocking valid codes or other IPs/sites (slice 4b)', async () => {
    const today = nairobiToday();
    const checkIn = plusDays(today, 20);
    const checkOut = plusDays(today, 22);
    const ipA = '198.51.100.10';
    const ipB = '198.51.100.11';
    const ipC = '198.51.100.12';

    // 1. 20 failed guesses from IP A each get "This code isn't valid"
    for (let i = 1; i <= 20; i++) {
      const q = (
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .set('X-Forwarded-For', ipA)
          .send({ checkIn, checkOut, guests: 2, promoCode: `GUESS${i}` })
          .expect(200)
      ).body.data;
      expect(q.available).toBe(true);
      expect(q.promo).toEqual({
        code: `GUESS${i}`,
        applied: false,
        problem: "This code isn't valid",
      });
    }

    // 21st quote from IP A, even with a valid code, is rate-limited in promo.problem, priced without code, still available
    const limited = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .set('X-Forwarded-For', ipA)
        .send({ checkIn, checkOut, guests: 2, promoCode: 'WELCOME10' })
        .expect(200)
    ).body.data;
    expect(limited.available).toBe(true);
    expect(limited.total).toBe('2100000');
    expect(limited.lines.some((l: { kind: string }) => l.kind === 'PROMO')).toBe(false);
    expect(limited.promo).toEqual({
      code: 'WELCOME10',
      applied: false,
      problem: 'Too many codes tried. Try again later.',
    });

    // 2. Another IP on the same site at the same time still applies the valid code
    const otherIp = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .set('X-Forwarded-For', ipB)
        .send({ checkIn, checkOut, guests: 2, promoCode: 'WELCOME10' })
        .expect(200)
    ).body.data;
    expect(otherIp.promo).toEqual({ code: 'WELCOME10', applied: true, problem: null });
    expect(otherIp.total).toBe('1900000');

    // 3. Applied codes don't count: 25 quotes with a valid code from fresh IP C all apply
    for (let i = 0; i < 25; i++) {
      const okQ = (
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .set('X-Forwarded-For', ipC)
          .send({ checkIn, checkOut, guests: 2, promoCode: 'WELCOME10' })
          .expect(200)
      ).body.data;
      expect(okQ.promo).toEqual({ code: 'WELCOME10', applied: true, problem: null });
    }

    // 4. The limit is per site: limited IP A still gets a normal answer on the other organisation's site
    const otherSite = (
      await t
        .http()
        .post(`/api/v1/public/sites/${otherSlug}/listings/${otherListingId}/quote`)
        .set('X-Forwarded-For', ipA)
        .send({ checkIn, checkOut, guests: 2, promoCode: 'OTHERORG10' })
        .expect(200)
    ).body.data;
    expect(otherSite.promo).toEqual({ code: 'OTHERORG10', applied: true, problem: null });
  });

  it('11. burst of 30 simultaneous guesses gives exactly 20 invalid and 10 rate-limited, all 200 (slice 4c)', async () => {
    const today = nairobiToday();
    const checkIn = plusDays(today, 20);
    const checkOut = plusDays(today, 22);
    const burstIp = '198.51.100.20';

    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .set('X-Forwarded-For', burstIp)
          .send({ checkIn, checkOut, guests: 2, promoCode: `BURST${i + 1}` }),
      ),
    );

    expect(results.every((r) => r.status === 200)).toBe(true);
    const problems = results.map((r) => r.body.data.promo.problem as string);
    expect(problems.filter((p) => p === "This code isn't valid")).toHaveLength(20);
    expect(problems.filter((p) => p === 'Too many codes tried. Try again later.')).toHaveLength(10);
  });

  it('12. applied codes refund their slot so only failures stay counted in rateLimitBucket (slice 4c)', async () => {
    const today = nairobiToday();
    const checkIn = plusDays(today, 20);
    const checkOut = plusDays(today, 22);
    const refundIp = '198.51.100.21';

    // 19 failed guesses
    for (let i = 1; i <= 19; i++) {
      const q = (
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .set('X-Forwarded-For', refundIp)
          .send({ checkIn, checkOut, guests: 2, promoCode: `MISS${i}` })
          .expect(200)
      ).body.data;
      expect(q.promo.problem).toBe("This code isn't valid");
    }

    // 5 quotes with valid WELCOME10 all apply and refund their slots
    for (let i = 0; i < 5; i++) {
      const q = (
        await t
          .http()
          .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
          .set('X-Forwarded-For', refundIp)
          .send({ checkIn, checkOut, guests: 2, promoCode: 'WELCOME10' })
          .expect(200)
      ).body.data;
      expect(q.promo).toEqual({ code: 'WELCOME10', applied: true, problem: null });
    }

    // 20th failed guess still gets "This code isn't valid"
    const twentieth = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .set('X-Forwarded-For', refundIp)
        .send({ checkIn, checkOut, guests: 2, promoCode: 'MISS20' })
        .expect(200)
    ).body.data;
    expect(twentieth.promo.problem).toBe("This code isn't valid");

    // Read the IP's rateLimitBucket right after the 20th failed guess: count is exactly 20
    const bucket = await t.prisma.rateLimitBucket.findFirstOrThrow({
      where: { key: `pub:promo:ip:${refundIp}:${orgId}` },
    });
    expect(bucket.count).toBe(20);

    // Next quote, even with WELCOME10, is rate-limited
    const limited = (
      await t
        .http()
        .post(`/api/v1/public/sites/${slug}/listings/${listingId}/quote`)
        .set('X-Forwarded-For', refundIp)
        .send({ checkIn, checkOut, guests: 2, promoCode: 'WELCOME10' })
        .expect(200)
    ).body.data;
    expect(limited.promo).toEqual({
      code: 'WELCOME10',
      applied: false,
      problem: 'Too many codes tried. Try again later.',
    });
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { bookingLinkToken } from '../src/modules/stays/bookings/booking-link.js';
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

describe('Phase 22, slice 4 — Host guest ratings (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let orgId: string;
  let cipher: FieldCipher;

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

  async function seedListing(code: string) {
    const prop = await post(host, '/properties', {
      name: `Property ${code}`,
      code,
      county: 'Nairobi',
      location: 'Kilimani',
    });
    const propertyId = prop.data.id as string;
    const listing = await post(host, '/host/listings', {
      propertyId,
      unitNumber: 'A1',
      title: `Listing ${code}`,
      nightlyPrice: KES(8_000),
      maxGuests: 4,
      published: true,
    });
    return {
      propertyId,
      unitId: listing.data.unitId as string,
      listingId: listing.data.id as string,
    };
  }

  async function createStay(
    listingId: string,
    opts?: {
      status?: 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'NO_SHOW';
      guestPhone?: string;
      guestName?: string;
      offsetDays?: number;
    },
  ) {
    const checkIn = addDays(TODAY, 10 + (opts?.offsetDays ?? 0) * 3);
    const checkOut = addDays(checkIn, 2);
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn,
      checkOut,
      guests: 2,
      guest: {
        name: opts?.guestName ?? 'Amina Wanjiru',
        phone: opts?.guestPhone ?? '+254722400001',
        email: 'amina@example.invalid',
      },
    });
    const bookingId = res.data.id as string;
    const guestId = res.data.guest.id as string;
    const status = opts?.status ?? 'COMPLETED';
    if (status !== 'CONFIRMED') {
      await t.prisma.booking.update({
        where: { id: bookingId },
        data: { status, checkedOutAt: status === 'COMPLETED' ? new Date() : null },
      });
    }
    const token = bookingLinkToken(cipher, bookingId);
    return { bookingId, guestId, code: res.data.code as string, token };
  }

  beforeAll(async () => {
    t = await createTestApp();
    cipher = t.app.get(FieldCipher);
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const onboarded = await onboardOrg(t, admin, {
      name: 'Kilimani Stays Ltd',
      kind: 'HOST',
      ownerEmail: 'host-gr@kilimani.invalid',
      ownerPhone: '+254711000401',
    });
    orgId = onboarded.orgId;
    host = onboarded.owner;
  });

  // E2E test 3: Rating
  it('3. rating saves, updates, handles concurrent first saves, enforces permissions, statuses, scoping, validation, and host-only', async () => {
    const { listingId: l1, propertyId: p1, unitId: u1 } = await seedListing('GR3A');
    const { listingId: l2, propertyId: p2 } = await seedListing('GR3B');

    const bDone = await createStay(l1, { status: 'COMPLETED', offsetDays: 1 });
    const bNoShow = await createStay(l1, { status: 'NO_SHOW', offsetDays: 2 });
    const bConfirmed = await createStay(l1, { status: 'CONFIRMED', offsetDays: 3 });
    const bCheckedIn = await createStay(l1, { status: 'CHECKED_IN', offsetDays: 4 });

    // Create a block on u1
    const block = await post(host, '/host/blocks', {
      unitId: u1,
      from: addDays(TODAY, 40),
      to: addDays(TODAY, 42),
    });
    const blockId = block.data.id as string;

    // 422 invalid stars & >1,000 char note
    await put(host, `/host/bookings/${bDone.bookingId}/guest-rating`, { stars: 0 }, 422);
    await put(host, `/host/bookings/${bDone.bookingId}/guest-rating`, { stars: 6 }, 422);
    await put(host, `/host/bookings/${bDone.bookingId}/guest-rating`, { stars: 2.5 }, 422);
    await put(
      host,
      `/host/bookings/${bDone.bookingId}/guest-rating`,
      { stars: 4, note: 'x'.repeat(1001) },
      422,
    );

    // 409 CANNOT_RATE_YET for CONFIRMED and CHECKED_IN
    const confErr = await put(
      host,
      `/host/bookings/${bConfirmed.bookingId}/guest-rating`,
      { stars: 5 },
      409,
    );
    expect(confErr.error?.code).toBe('CANNOT_RATE_YET');
    const ciErr = await put(
      host,
      `/host/bookings/${bCheckedIn.bookingId}/guest-rating`,
      { stars: 5 },
      409,
    );
    expect(ciErr.error?.code).toBe('CANNOT_RATE_YET');

    // 404 for block
    await get(host, `/host/bookings/${blockId}/guest-rating`, 404);
    await put(host, `/host/bookings/${blockId}/guest-rating`, { stars: 5 }, 404);

    // Plan review change 2: two concurrent first saves both return 200 with one row
    const [r1, r2] = await Promise.all([
      req('put', host, `/host/bookings/${bDone.bookingId}/guest-rating`).send({
        stars: 4,
        note: 'First concurrent note',
      }),
      req('put', host, `/host/bookings/${bDone.bookingId}/guest-rating`).send({
        stars: 4,
        note: 'Second concurrent note',
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const rowsAfterConcurrent = await t.prisma.guestRating.findMany({
      where: { bookingId: bDone.bookingId },
    });
    expect(rowsAfterConcurrent).toHaveLength(1);

    // Force the race: another save inserts the row (uncommitted) after this one has looked and
    // found nothing, so this one's insert hits the unique key and must retry as an update.
    await t.prisma.guestRating.deleteMany({ where: { bookingId: bDone.bookingId } });
    const doneRow = await t.prisma.booking.findUniqueOrThrow({
      where: { id: bDone.bookingId },
    });
    let raced: Promise<{ status: number }> | undefined;
    await t.prisma.$transaction(async (tx) => {
      await tx.guestRating.create({
        data: { orgId, bookingId: bDone.bookingId, guestId: doneRow.guestId!, stars: 2 },
      });
      raced = req('put', host, `/host/bookings/${bDone.bookingId}/guest-rating`)
        .send({ stars: 5 })
        .then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect((await raced!).status).toBe(200);
    const afterRace = await t.prisma.guestRating.findMany({
      where: { bookingId: bDone.bookingId },
    });
    expect(afterRace).toHaveLength(1);
    expect(afterRace[0].stars).toBe(5);

    // Clear audits from concurrent test and verify clean save + update audit without note text
    await t.prisma.auditLog.deleteMany({
      where: { orgId, action: 'guest.rate', entityId: bNoShow.bookingId },
    });

    // NO_SHOW can be rated and then updated
    const firstNoShow = await put(host, `/host/bookings/${bNoShow.bookingId}/guest-rating`, {
      stars: 2,
      note: 'Never showed up at all.',
    });
    expect(firstNoShow.data.rating.stars).toBe(2);
    expect(firstNoShow.data.rating.note).toBe('Never showed up at all.');
    expect(firstNoShow.data.rating.ratedBy?.name).toBeTruthy();

    const updatedNoShow = await put(host, `/host/bookings/${bNoShow.bookingId}/guest-rating`, {
      stars: 1,
      note: 'No show and unreachable.',
    });
    expect(updatedNoShow.data.rating.stars).toBe(1);

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'guest.rate', entityId: bNoShow.bookingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits).toHaveLength(2);
    expect(audits[0].before).toBeNull();
    expect(audits[0].after).toEqual({ stars: 2, noteLength: 'Never showed up at all.'.length });
    expect(audits[1].before).toEqual({ stars: 2, noteLength: 'Never showed up at all.'.length });
    expect(audits[1].after).toEqual({ stars: 1, noteLength: 'No show and unreachable.'.length });
    expect(JSON.stringify(audits)).not.toContain('Never showed up');

    // Permissions: custom role with only guests:view can GET but gets 403 on PUT; role without guests:view gets 403 on GET
    const viewOnlyRole = await post(host, '/roles', {
      name: 'Guest Viewer',
      permissions: ['guests:view'],
    });
    const noGuestRole = await post(host, '/roles', {
      name: 'No Guest Access',
      permissions: ['bookings:view'],
    });
    const viewer = await addMember(t, host, {
      email: 'gview@kilimani.invalid',
      phone: '+254711000402',
      role: 'CARETAKER',
    });
    const noAccess = await addMember(t, host, {
      email: 'noguest@kilimani.invalid',
      phone: '+254711000403',
      role: 'CARETAKER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'gview@kilimani.invalid' } },
      data: { roleId: viewOnlyRole.data.id },
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'noguest@kilimani.invalid' } },
      data: { roleId: noGuestRole.data.id },
    });

    const getView = await get(viewer, `/host/bookings/${bNoShow.bookingId}/guest-rating`);
    expect(getView.data.rating.stars).toBe(1);
    expect(getView.data.rating.ratedBy?.name).toBeTruthy();
    await put(viewer, `/host/bookings/${bNoShow.bookingId}/guest-rating`, { stars: 3 }, 403);
    await get(noAccess, `/host/bookings/${bNoShow.bookingId}/guest-rating`, 403);

    // 404 for out-of-property-scope booking
    const scoped = await addMember(t, host, {
      email: 'scoped-gr@kilimani.invalid',
      phone: '+254711000404',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'scoped-gr@kilimani.invalid' } },
      data: { propertyIds: [p2] },
    });
    expect(p1).not.toBe(p2);
    await get(scoped, `/host/bookings/${bDone.bookingId}/guest-rating`, 404);
    await put(scoped, `/host/bookings/${bDone.bookingId}/guest-rating`, { stars: 5 }, 404);

    // 404 for another host org's booking
    const otherHost = await onboardOrg(t, admin, {
      name: 'Other Host',
      kind: 'HOST',
      ownerEmail: 'other-gr@example.invalid',
      ownerPhone: '+254711000405',
    });
    await get(otherHost.owner, `/host/bookings/${bDone.bookingId}/guest-rating`, 404);
    await put(otherHost.owner, `/host/bookings/${bDone.bookingId}/guest-rating`, { stars: 5 }, 404);

    // Agency org -> 409 HOST_ONLY
    const agency = await onboardOrg(t, admin, {
      name: 'Agency Co',
      kind: 'AGENCY',
      ownerEmail: 'agency-gr@example.invalid',
      ownerPhone: '+254711000406',
    });
    const agencyErr = await get(
      agency.owner,
      `/host/bookings/${bDone.bookingId}/guest-rating`,
      409,
    );
    expect(agencyErr.error?.code).toBe('HOST_ONLY');
    const agencyPut = await put(
      agency.owner,
      `/host/bookings/${bDone.bookingId}/guest-rating`,
      { stars: 5 },
      409,
    );
    expect(agencyPut.error?.code).toBe('HOST_ONLY');

    // Keep l2 used cleanly
    expect(l2).toBeTruthy();
  });

  // E2E test 4: The offer, profile, property scope, and never public
  it('4. offer does not mutate doNotAccept, earlier & profile respect propertyScope, and public endpoints leak nothing', async () => {
    await patch(host, '/host/site', {
      slug: 'kilimani-gr',
      published: true,
      businessName: 'Kilimani Stays',
      guestReviews: true,
    });
    const { listingId: l1, propertyId: p1 } = await seedListing('GR4A');
    const { listingId: l2, propertyId: p2 } = await seedListing('GR4B');

    const b1 = await createStay(l1, { status: 'COMPLETED', offsetDays: 1 });
    const b2 = await createStay(l1, { status: 'COMPLETED', offsetDays: 2 });
    const b3 = await createStay(l2, { status: 'COMPLETED', offsetDays: 3 });

    // 2 stars -> suggestDoNotAccept: true, but guest.doNotAccept stays false
    const save2 = await put(host, `/host/bookings/${b1.bookingId}/guest-rating`, {
      stars: 2,
      note: 'Secret private rating note A',
    });
    expect(save2.data.suggestDoNotAccept).toBe(true);
    expect(save2.data.earlier).toBeNull();
    let guestRow = await t.prisma.guest.findUniqueOrThrow({ where: { id: b1.guestId } });
    expect(guestRow.doNotAccept).toBe(false);

    // 3 stars on b2 -> suggestDoNotAccept: false; earlier covers only b1 (2.0 from 1)
    const save3 = await put(host, `/host/bookings/${b2.bookingId}/guest-rating`, {
      stars: 3,
      note: 'Secret private rating note B',
    });
    expect(save3.data.suggestDoNotAccept).toBe(false);
    expect(save3.data.earlier).toEqual({ average: 2, count: 1 });

    // Rate b3 on property 2 with 5 stars
    await put(host, `/host/bookings/${b3.bookingId}/guest-rating`, {
      stars: 5,
      note: 'Secret property 2 note',
    });

    // Mark guest doNotAccept, then 1 star -> suggestDoNotAccept: false
    await patch(host, `/host/guests/${b1.guestId}`, { doNotAccept: true });
    const save1Blocked = await put(host, `/host/bookings/${b1.bookingId}/guest-rating`, {
      stars: 1,
      note: 'Updated low rating',
    });
    expect(save1Blocked.data.suggestDoNotAccept).toBe(false);
    guestRow = await t.prisma.guest.findUniqueOrThrow({ where: { id: b1.guestId } });
    expect(guestRow.doNotAccept).toBe(true);

    // Full owner profile sees all 3 ratings: (1 + 3 + 5) / 3 = 3.0
    const ownerProfile = await get(host, `/host/guests/${b1.guestId}`);
    expect(ownerProfile.data.rating).toEqual({ average: 3, count: 3 });
    const stayB2 = ownerProfile.data.stays.find((s: { id: string }) => s.id === b2.bookingId);
    expect(stayB2.rating).toEqual({ stars: 3, note: 'Secret private rating note B' });

    // Plan review change 1: manager scoped to property 1 only sees ratings from p1 (1 & 3 -> 2.0, count 2), NOT p2's 5
    const scopedMgr = await addMember(t, host, {
      email: 'scoped-gr4@kilimani.invalid',
      phone: '+254711000410',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'scoped-gr4@kilimani.invalid' } },
      data: { propertyIds: [p1] },
    });
    expect(p1).not.toBe(p2);

    const scopedProfile = await get(scopedMgr, `/host/guests/${b1.guestId}`);
    expect(scopedProfile.data.rating).toEqual({ average: 2, count: 2 });

    const scopedBookingRating = await get(scopedMgr, `/host/bookings/${b2.bookingId}/guest-rating`);
    // Earlier for b2 inside p1 is ONLY b1 (1 star), NOT b3 (5 stars from p2)
    expect(scopedBookingRating.data.earlier).toEqual({ average: 1, count: 1 });

    // Never public: guest page and listing page contain no rating or note
    const pubBooking = await get(null, `/public/bookings/${b2.token}`);
    expect(JSON.stringify(pubBooking.data)).not.toContain('Secret private rating note');
    expect(pubBooking.data.guestRating).toBeUndefined();

    const pubListing = await get(null, `/public/sites/kilimani-gr/listings/${l1}`);
    expect(JSON.stringify(pubListing.data)).not.toContain('Secret private rating note');
  });
});

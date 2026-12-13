import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldCipher } from '../src/common/crypto/field-cipher.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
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

describe('Phase 22, slice 3 — Guest reviews (e2e)', () => {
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
  const emails = (email: string) => outbox.filter((m) => m.channel === 'email' && m.to === email);

  async function publishSite(opts?: {
    guestReviews?: boolean;
    published?: boolean;
    slug?: string;
  }) {
    await patch(host, '/host/site', {
      slug: opts?.slug ?? 'kilimani-reviews',
      published: opts?.published ?? true,
      businessName: 'Kilimani Stays',
      ...(opts?.guestReviews !== undefined ? { guestReviews: opts.guestReviews } : {}),
    });
  }

  async function seedListing(propertyCode = 'REV1') {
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
    });
    return {
      propertyId,
      unitId: listing.data.unitId as string,
      listingId: listing.data.id as string,
    };
  }

  async function createCompletedBooking(
    listingId: string,
    opts?: {
      checkOut?: string;
      status?: 'COMPLETED' | 'CHECKED_IN' | 'NO_SHOW' | 'CANCELLED';
      guestName?: string;
      guestPhone?: string;
      guestEmail?: string;
      offsetDays?: number;
    },
  ) {
    const checkOut = opts?.checkOut ?? addDays(TODAY, -1);
    const checkIn = addDays(checkOut, -2);
    // Create future booking so host create succeeds cleanly, then adjust dates & status.
    const futureIn = addDays(TODAY, 20 + (opts?.offsetDays ?? 0) * 3);
    const futureOut = addDays(futureIn, 2);
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn: futureIn,
      checkOut: futureOut,
      guests: 2,
      guest: {
        name: opts?.guestName ?? 'Amina Wanjiru',
        phone: opts?.guestPhone ?? '+254722300001',
        email: opts?.guestEmail ?? 'amina@example.invalid',
      },
    });
    const bookingId = res.data.id as string;
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${checkIn}T00:00:00Z`),
        checkOut: new Date(`${checkOut}T00:00:00Z`),
        status: opts?.status ?? 'COMPLETED',
        checkedOutAt: (opts?.status ?? 'COMPLETED') === 'COMPLETED' ? new Date() : null,
      },
    });
    const token = bookingLinkToken(cipher, bookingId);
    return { bookingId, code: res.data.code as string, token };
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
      ownerPhone: '+254711000301',
    });
    orgId = onboarded.orgId;
    host = onboarded.owner;
  });

  // E2E test 4: Setting
  it('4. setting defaults to false, toggles with audit, requires site:update, and is refused on an agency site', async () => {
    const initial = await get(host, '/host/site');
    expect(initial.data.guestReviews).toBe(false);

    const enabled = await patch(host, '/host/site', { guestReviews: true });
    expect(enabled.data.guestReviews).toBe(true);

    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'host_site.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect((audits[0].before as { guestReviews?: boolean }).guestReviews).toBe(false);
    expect((audits[0].after as { guestReviews?: boolean }).guestReviews).toBe(true);

    // Without site:update -> 403
    const caretaker = await addMember(t, host, {
      email: 'caretaker@kilimani.invalid',
      phone: '+254711000302',
      role: 'CARETAKER',
    });
    await patch(caretaker, '/host/site', { guestReviews: false }, 403);

    // Agency org -> 422
    const agency = await onboardOrg(t, admin, {
      name: 'Agency Co',
      kind: 'AGENCY',
      ownerEmail: 'agency@example.invalid',
      ownerPhone: '+254711000303',
    });
    await patch(agency.owner, '/host/site', { guestReviews: true }, 422);
  });

  // E2E test 5: The request
  it('5. daily job sends REVIEW_REQUEST text (no email) once for eligible completed stays and skips ineligible or unpublished ones', async () => {
    const { listingId } = await seedListing('REV5');

    // Setting off -> nothing sent
    await publishSite({ guestReviews: false, published: true });
    const phoneEligible = '+254722300051';
    const emailEligible = 'eligible@example.invalid';
    const bEligible = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestPhone: phoneEligible,
      guestEmail: emailEligible,
      offsetDays: 1,
    });
    outbox.length = 0;
    const offRun = await bookingsService.dailyAll(TODAY);
    expect(offRun.reviewRequests).toBe(0);
    expect(texts(phoneEligible)).toHaveLength(0);

    // Turn setting on, seed ineligible bookings too
    await patch(host, '/host/site', { guestReviews: true });
    const phoneNoShow = '+254722300052';
    const phoneCancelled = '+254722300053';
    const phoneOld = '+254722300054';
    const phoneReviewed = '+254722300055';

    await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      status: 'NO_SHOW',
      guestPhone: phoneNoShow,
      offsetDays: 2,
    });
    await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      status: 'CANCELLED',
      guestPhone: phoneCancelled,
      offsetDays: 3,
    });
    await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -15),
      guestPhone: phoneOld,
      offsetDays: 4,
    });
    const bReviewed = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestPhone: phoneReviewed,
      offsetDays: 5,
    });
    // Submit a review for bReviewed first
    await post(
      null,
      `/public/bookings/${bReviewed.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      201,
    );

    // Checked out today: the request waits until tomorrow
    const phoneToday = '+254722300057';
    await createCompletedBooking(listingId, {
      checkOut: TODAY,
      guestPhone: phoneToday,
      offsetDays: 7,
    });

    // Text only: the email sender is never asked for a review request
    const sendGuestEmail = vi.spyOn(t.app.get(NotificationsService), 'sendGuestEmail');
    outbox.length = 0;
    const firstRun = await bookingsService.dailyAll(TODAY);
    expect(firstRun.reviewRequests).toBe(1);
    expect(sendGuestEmail).not.toHaveBeenCalled();
    sendGuestEmail.mockRestore();
    expect(texts(phoneToday)).toHaveLength(0);
    const sentTexts = texts(phoneEligible);
    expect(sentTexts).toHaveLength(1);
    expect(sentTexts[0]).toContain('Leave a review:');
    // Plan review change 4: guest with email gets SMS only, no email
    expect(emails(emailEligible)).toHaveLength(0);

    expect(texts(phoneNoShow)).toHaveLength(0);
    expect(texts(phoneCancelled)).toHaveLength(0);
    expect(texts(phoneOld)).toHaveLength(0);
    expect(texts(phoneReviewed)).toHaveLength(0);

    const claimedRow = await t.prisma.booking.findUniqueOrThrow({
      where: { id: bEligible.bookingId },
    });
    expect(claimedRow.reviewRequestedAt).not.toBeNull();

    // Second run sends nothing
    outbox.length = 0;
    const secondRun = await bookingsService.dailyAll(TODAY);
    expect(secondRun.reviewRequests).toBe(0);
    expect(texts(phoneEligible)).toHaveLength(0);

    // Unpublished site -> skipped AND not claimed
    await patch(host, '/host/site', { published: false, guestReviews: true });
    const phoneUnpub = '+254722300056';
    const bUnpub = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestPhone: phoneUnpub,
      offsetDays: 6,
    });
    outbox.length = 0;
    const unpubRun = await bookingsService.dailyAll(TODAY);
    expect(unpubRun.reviewRequests).toBe(0);
    expect(texts(phoneUnpub)).toHaveLength(0);
    const unpubRow = await t.prisma.booking.findUniqueOrThrow({ where: { id: bUnpub.bookingId } });
    expect(unpubRow.reviewRequestedAt).toBeNull();
  });

  // E2E test 6: Giving a review
  it('6. giving a review validates, saves, audits without comment, notifies staff, and enforces window & concurrency', async () => {
    await publishSite({ guestReviews: true, published: true });
    const { listingId } = await seedListing('REV6');

    // Validation 422 cases
    const bVal = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestName: 'Amina Wanjiru',
      offsetDays: 1,
    });
    await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 0, accuracy: 4, location: 4, value: 4 },
      422,
    );
    await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 6, accuracy: 4, location: 4, value: 4 },
      422,
    );
    await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 4.5, accuracy: 4, location: 4, value: 4 },
      422,
    );
    await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 4, accuracy: 4, location: 4, value: 4, comment: 'x'.repeat(2001) },
      422,
    );

    // 409 REVIEW_CLOSED: CHECKED_IN
    const bCheckedIn = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, 1),
      status: 'CHECKED_IN',
      offsetDays: 2,
    });
    const ciRes = await post(
      null,
      `/public/bookings/${bCheckedIn.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      409,
    );
    expect(ciRes.error?.code).toBe('REVIEW_CLOSED');

    // 409 REVIEW_CLOSED: after 14 days
    const bExpired = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -15),
      offsetDays: 3,
    });
    const expRes = await post(
      null,
      `/public/bookings/${bExpired.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      409,
    );
    expect(expRes.error?.code).toBe('REVIEW_CLOSED');

    // 409 REVIEW_CLOSED: setting off
    await patch(host, '/host/site', { guestReviews: false });
    const offRes = await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      409,
    );
    expect(offRes.error?.code).toBe('REVIEW_CLOSED');
    await patch(host, '/host/site', { guestReviews: true });

    // Guest page shows canReview: true before submitting
    const beforePage = await get(null, `/public/bookings/${bVal.token}`);
    expect(beforePage.data.review).toEqual({ canReview: true });

    // Two concurrent submissions -> one 201, one 409 ALREADY_REVIEWED, one review, one notice
    const comment = 'Very clean place with an easy check-in and great views.';
    const [r1, r2] = await Promise.all([
      req('post', null, `/public/bookings/${bVal.token}/review`).send({
        cleanliness: 4,
        accuracy: 4,
        location: 5,
        value: 4,
        comment,
      }),
      req('post', null, `/public/bookings/${bVal.token}/review`).send({
        cleanliness: 4,
        accuracy: 4,
        location: 5,
        value: 4,
        comment,
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    const conflictBody = r1.status === 409 ? r1.body : r2.body;
    expect(conflictBody.error.code).toBe('ALREADY_REVIEWED');

    // Sequential repeat -> 409 ALREADY_REVIEWED
    const rep = await post(
      null,
      `/public/bookings/${bVal.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      409,
    );
    expect(rep.error?.code).toBe('ALREADY_REVIEWED');

    // Saved with overall 4.3 (4,4,5,4), first name "Amina", and check-out month
    const reviews = await t.prisma.review.findMany({ where: { bookingId: bVal.bookingId } });
    expect(reviews).toHaveLength(1);
    expect(reviews[0].guestFirstName).toBe('Amina');
    expect(reviews[0].stayMonth).toBe(addDays(TODAY, -1).slice(0, 7));

    // Audited without comment, actorId null
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'review.create', entityId: bVal.bookingId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].actorId).toBeNull();
    expect((audits[0].after as { overall?: number; comment?: unknown }).overall).toBe(4.3);
    expect((audits[0].after as { comment?: unknown }).comment).toBeUndefined();

    // Staff got one STAY_REVIEW notice
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'STAY_REVIEW' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('New review: 4.3/5 for Sunny Kilimani 2BR');
    expect(notices[0].body).toBe(comment.slice(0, 100));
    expect(notices[0].actionUrl).toBe(`/app/listings/${listingId}`);

    // Guest page now shows given read-only review
    const afterPage = await get(null, `/public/bookings/${bVal.token}`);
    expect(afterPage.data.review).toMatchObject({
      canReview: false,
      given: {
        cleanliness: 4,
        accuracy: 4,
        location: 5,
        value: 4,
        overall: 4.3,
        comment,
        guestFirstName: 'Amina',
        hostReply: null,
      },
    });

    // Review with no comment uses "No comment." as staff notice body (plan review change 3)
    const bNoComment = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestName: 'Brian Otieno',
      offsetDays: 4,
    });
    await post(
      null,
      `/public/bookings/${bNoComment.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      201,
    );
    const noticesAfter = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'STAY_REVIEW' },
      orderBy: { createdAt: 'desc' },
    });
    expect(noticesAfter[0].body).toBe('No comment.');

    // With the setting off, the guest page shows no review section, even one already given
    await patch(host, '/host/site', { guestReviews: false });
    const offPage = await get(null, `/public/bookings/${bVal.token}`);
    expect(offPage.data.review).toBeNull();
  });

  // E2E test 7: The listing page
  it('7. listing page returns null when off, count without average for 2, averages from 3, 20 newest only, and no PII', async () => {
    await publishSite({ guestReviews: false, published: true, slug: 'kilimani-list' });
    const { listingId } = await seedListing('REV7');

    // Setting off -> reviews is null
    const offPage = await get(null, `/public/sites/kilimani-list/listings/${listingId}`);
    expect(offPage.data.reviews).toBeNull();

    // Turn setting on -> 2 reviews: count 2, average null, categories null
    await patch(host, '/host/site', { guestReviews: true });
    const b1 = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -2),
      guestName: 'Amina Wanjiru',
      guestPhone: '+254722300701',
      offsetDays: 1,
    });
    const b2 = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -2),
      guestName: 'Brian Otieno',
      guestPhone: '+254722300702',
      offsetDays: 2,
    });
    await post(
      null,
      `/public/bookings/${b1.token}/review`,
      { cleanliness: 5, accuracy: 4, location: 5, value: 4, comment: 'First review' },
      201,
    );
    await post(
      null,
      `/public/bookings/${b2.token}/review`,
      { cleanliness: 4, accuracy: 4, location: 5, value: 4, comment: 'Second review' },
      201,
    );

    const twoPage = await get(null, `/public/sites/kilimani-list/listings/${listingId}`);
    expect(twoPage.data.reviews.count).toBe(2);
    expect(twoPage.data.reviews.average).toBeNull();
    expect(twoPage.data.reviews.categories).toBeNull();
    expect(twoPage.data.reviews.items).toHaveLength(2);

    // Add a 3rd review -> averages appear
    const b3 = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -2),
      guestName: 'Carol Muthoni',
      guestPhone: '+254722300703',
      offsetDays: 3,
    });
    await post(
      null,
      `/public/bookings/${b3.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 4, value: 5, comment: 'Third review' },
      201,
    );
    const threePage = await get(null, `/public/sites/kilimani-list/listings/${listingId}`);
    expect(threePage.data.reviews.count).toBe(3);
    expect(threePage.data.reviews.average).toBe(4.5);
    expect(threePage.data.reviews.categories).toEqual({
      cleanliness: 4.7,
      accuracy: 4.3,
      location: 4.7,
      value: 4.3,
    });

    // Seed 18 more reviews directly (total 21) -> only 20 newest returned
    for (let i = 4; i <= 21; i++) {
      const b = await createCompletedBooking(listingId, {
        checkOut: addDays(TODAY, -2),
        guestName: `Guest${i} SecretLastName`,
        guestPhone: `+2547223007${String(i).padStart(2, '0')}`,
        offsetDays: i,
      });
      await t.prisma.review.create({
        data: {
          orgId,
          bookingId: b.bookingId,
          listingId,
          cleanliness: 5,
          accuracy: 5,
          location: 5,
          value: 5,
          comment: `Review #${i}`,
          guestFirstName: `Guest${i}`,
          stayMonth: addDays(TODAY, -2).slice(0, 7),
        },
      });
    }

    const fullPage = await get(null, `/public/sites/kilimani-list/listings/${listingId}`);
    expect(fullPage.data.reviews.count).toBe(21);
    expect(fullPage.data.reviews.items).toHaveLength(20);
    // No full name, phone, or booking code anywhere in the response
    const rawJson = JSON.stringify(fullPage.data.reviews);
    expect(rawJson).not.toContain('Wanjiru');
    expect(rawJson).not.toContain('SecretLastName');
    expect(rawJson).not.toContain('+254722300701');
    expect(rawJson).not.toContain(b1.code);
  });

  // E2E test 8: Replies
  it('8. host replies: set & edit with listings:update (audited), 403 without, 404 cross-org/out-of-scope, 422 invalid, shown on listing and guest pages', async () => {
    await publishSite({ guestReviews: true, published: true, slug: 'kilimani-reply' });
    const { listingId, propertyId } = await seedListing('REV8');
    const { listingId: listing2 } = await seedListing('RV8B');
    const b1 = await createCompletedBooking(listingId, {
      checkOut: addDays(TODAY, -1),
      guestName: 'Amina Wanjiru',
      offsetDays: 1,
    });
    const created = await post(
      null,
      `/public/bookings/${b1.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5, comment: 'Wonderful!' },
      201,
    );
    const reviewId = created.data.id as string;

    // 422 for empty/whitespace or > 1,000 chars
    await put(host, `/host/reviews/${reviewId}/reply`, { text: '   ' }, 422);
    await put(host, `/host/reviews/${reviewId}/reply`, { text: 'a'.repeat(1001) }, 422);

    // 403 without listings:update
    const caretaker = await addMember(t, host, {
      email: 'caretaker-r8@kilimani.invalid',
      phone: '+254711000381',
      role: 'CARETAKER',
    });
    await put(caretaker, `/host/reviews/${reviewId}/reply`, { text: 'Hello' }, 403);

    // 404 for another org's review
    const otherHost = await onboardOrg(t, admin, {
      name: 'Other Host Ltd',
      kind: 'HOST',
      ownerEmail: 'other@host.invalid',
      ownerPhone: '+254711000382',
    });
    await put(otherHost.owner, `/host/reviews/${reviewId}/reply`, { text: 'Snooping' }, 404);

    // 404 for a listing out of property scope
    const scopedManager = await addMember(t, host, {
      email: 'scoped-r8@kilimani.invalid',
      phone: '+254711000383',
      role: 'MANAGER',
    });
    const scopedMembership = await t.prisma.membership.findFirstOrThrow({
      where: { orgId, user: { email: 'scoped-r8@kilimani.invalid' } },
    });
    // Limit manager to property 2 only (listing2), NOT propertyId (listingId)
    const prop2 = await t.prisma.listing.findUniqueOrThrow({
      where: { id: listing2 },
      select: { propertyId: true },
    });
    expect(prop2.propertyId).not.toBe(propertyId);
    await t.prisma.membership.update({
      where: { id: scopedMembership.id },
      data: { propertyIds: [prop2.propertyId] },
    });
    await put(scopedManager, `/host/reviews/${reviewId}/reply`, { text: 'Out of scope' }, 404);
    await get(scopedManager, `/host/listings/${listingId}/reviews`, 404);

    // Set reply
    const reply1 = await put(host, `/host/reviews/${reviewId}/reply`, {
      text: 'Thank you for staying with us!',
    });
    expect(reply1.data.hostReply).toBe('Thank you for staying with us!');
    expect(reply1.data.hostRepliedAt).not.toBeNull();
    const firstRepliedAt = reply1.data.hostRepliedAt as string;

    // Wait briefly so timestamp advances on edit
    await new Promise((r) => setTimeout(r, 15));
    const reply2 = await put(host, `/host/reviews/${reviewId}/reply`, {
      text: 'Thank you so much for staying with us, Amina!',
    });
    expect(reply2.data.hostReply).toBe('Thank you so much for staying with us, Amina!');
    expect(reply2.data.hostRepliedAt).not.toBe(firstRepliedAt);

    // Audited with replyLength only (never the reply text)
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'review.reply', entityId: reviewId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits).toHaveLength(2);
    expect(audits[0].after).toEqual({ replyLength: 'Thank you for staying with us!'.length });
    expect(JSON.stringify(audits)).not.toContain('Thank you');

    // Host listing reviews endpoint returns bookingCode and reply
    const hostList = await get(host, `/host/listings/${listingId}/reviews`);
    expect(hostList.data.count).toBe(1);
    expect(hostList.data.items[0].bookingCode).toBe(b1.code);
    expect(hostList.data.items[0].hostReply).toBe('Thank you so much for staying with us, Amina!');

    // Reply shows on public listing page AND guest booking page
    const pubListing = await get(null, `/public/sites/kilimani-reply/listings/${listingId}`);
    expect(pubListing.data.reviews.items[0].hostReply).toBe(
      'Thank you so much for staying with us, Amina!',
    );
    const guestPage = await get(null, `/public/bookings/${b1.token}`);
    expect(guestPage.data.review.given.hostReply).toBe(
      'Thank you so much for staying with us, Amina!',
    );

    // An agency isn't a host: refused before any lookup
    const agency = await onboardOrg(t, admin, {
      name: 'Agency Ltd',
      kind: 'AGENCY',
      ownerEmail: 'agency@reviews.invalid',
      ownerPhone: '+254711000389',
    });
    const agencyReply = await put(
      agency.owner,
      `/host/reviews/${reviewId}/reply`,
      { text: 'Not a host' },
      409,
    );
    expect(agencyReply.error?.code).toBe('HOST_ONLY');
  });
});

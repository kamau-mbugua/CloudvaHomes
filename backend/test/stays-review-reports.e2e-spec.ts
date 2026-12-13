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

describe('Phase 22, slice 4 — Review reports and KodiHQ moderation (e2e)', () => {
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
    return res.body as { data: any; meta?: any; error?: { code: string; message: string } };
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

  async function createReviewedStay(
    listingId: string,
    opts?: {
      guestName?: string;
      comment?: string;
      stars?: number;
      offsetDays?: number;
    },
  ) {
    const futureIn = addDays(TODAY, 20 + (opts?.offsetDays ?? 0) * 3);
    const futureOut = addDays(futureIn, 2);
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn: futureIn,
      checkOut: futureOut,
      guests: 2,
      guest: {
        name: opts?.guestName ?? 'Amina Wanjiru',
        phone: `+2547225000${String(10 + (opts?.offsetDays ?? 0))}`,
        email: 'amina@example.invalid',
      },
    });
    const bookingId = res.data.id as string;
    const checkOut = addDays(TODAY, -1);
    const checkIn = addDays(checkOut, -2);
    await t.prisma.booking.update({
      where: { id: bookingId },
      data: {
        checkIn: new Date(`${checkIn}T00:00:00Z`),
        checkOut: new Date(`${checkOut}T00:00:00Z`),
        status: 'COMPLETED',
        checkedOutAt: new Date(),
      },
    });
    const token = bookingLinkToken(cipher, bookingId);
    const s = opts?.stars ?? 4;
    const rev = await post(
      null,
      `/public/bookings/${token}/review`,
      {
        cleanliness: s,
        accuracy: s,
        location: s,
        value: s,
        comment: opts?.comment ?? 'A guest comment.',
      },
      201,
    );
    return { bookingId, token, reviewId: rev.data.id as string };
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
      ownerEmail: 'host-rr@kilimani.invalid',
      ownerPhone: '+254711000501',
    });
    orgId = onboarded.orgId;
    host = onboarded.owner;
    await patch(host, '/host/site', {
      slug: 'kilimani-rr',
      published: true,
      businessName: 'Kilimani Stays',
      guestReviews: true,
    });
  });

  // E2E test 5: Reporting
  it('5. reporting saves with listings:update, audits without note text, keeps review public, validates, and claims atomically', async () => {
    const { listingId: l1, propertyId: p1 } = await seedListing('RR5A');
    const { propertyId: p2 } = await seedListing('RR5B');
    const { reviewId } = await createReviewedStay(l1, { offsetDays: 1 });

    // 422 unknown reason & OTHER without note
    await post(host, `/host/reviews/${reviewId}/report`, { reason: 'BOGUS' }, 422);
    await post(host, `/host/reviews/${reviewId}/report`, { reason: 'OTHER', note: '   ' }, 422);
    await post(
      host,
      `/host/reviews/${reviewId}/report`,
      { reason: 'OFFENSIVE', note: 'x'.repeat(501) },
      422,
    );

    // 403 without listings:update
    const caretaker = await addMember(t, host, {
      email: 'caretaker-rr5@kilimani.invalid',
      phone: '+254711000502',
      role: 'CARETAKER',
    });
    await post(caretaker, `/host/reviews/${reviewId}/report`, { reason: 'OFFENSIVE' }, 403);

    // 404 cross-org
    const otherHost = await onboardOrg(t, admin, {
      name: 'Other Host',
      kind: 'HOST',
      ownerEmail: 'other-rr5@example.invalid',
      ownerPhone: '+254711000503',
    });
    await post(otherHost.owner, `/host/reviews/${reviewId}/report`, { reason: 'OFFENSIVE' }, 404);

    // 404 out of property scope
    const scoped = await addMember(t, host, {
      email: 'scoped-rr5@kilimani.invalid',
      phone: '+254711000504',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'scoped-rr5@kilimani.invalid' } },
      data: { propertyIds: [p2] },
    });
    expect(p1).not.toBe(p2);
    await post(scoped, `/host/reviews/${reviewId}/report`, { reason: 'OFFENSIVE' }, 404);

    // Concurrent reports: one 200, one 409 ALREADY_REPORTED, one audit entry without note text
    const secretNote = 'Sensitive report explanation text';
    const [r1, r2] = await Promise.all([
      req('post', host, `/host/reviews/${reviewId}/report`).send({
        reason: 'OFFENSIVE',
        note: secretNote,
      }),
      req('post', host, `/host/reviews/${reviewId}/report`).send({
        reason: 'OFFENSIVE',
        note: secretNote,
      }),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const conflict = r1.status === 409 ? r1.body : r2.body;
    expect(conflict.error.code).toBe('ALREADY_REPORTED');

    // Sequential second report -> 409 ALREADY_REPORTED
    const rep2 = await post(host, `/host/reviews/${reviewId}/report`, { reason: 'UNRELATED' }, 409);
    expect(rep2.error?.code).toBe('ALREADY_REPORTED');

    // One audit entry, without note text
    const audits = await t.prisma.auditLog.findMany({
      where: { orgId, action: 'review.report', entityId: reviewId },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].after).toEqual({ reason: 'OFFENSIVE', noteLength: secretNote.length });
    expect(JSON.stringify(audits)).not.toContain(secretNote);

    // Review still shows on the listing page while waiting, with no report details leaked
    const pub = await get(null, `/public/sites/kilimani-rr/listings/${l1}`);
    expect(pub.data.reviews.count).toBe(1);
    expect(pub.data.reviews.items).toHaveLength(1);
    expect(JSON.stringify(pub.data.reviews)).not.toContain('OFFENSIVE');
    expect(JSON.stringify(pub.data.reviews)).not.toContain(secretNote);
  });

  // E2E test 6: Deciding
  it('6. superadmin removes and keeps reports with org audits & staff notices, enforces guards/validation/concurrency, and updates stats & lists', async () => {
    const { listingId } = await seedListing('RR6');
    const rev1 = await createReviewedStay(listingId, { comment: 'First comment', offsetDays: 1 });
    const rev2 = await createReviewedStay(listingId, { comment: 'Second comment', offsetDays: 2 });
    const revUnreported = await createReviewedStay(listingId, {
      comment: 'Unreported',
      offsetDays: 3,
    });

    // Report rev1, then rev2 so rev1 is older
    await post(host, `/host/reviews/${rev1.reviewId}/report`, { reason: 'OFFENSIVE' }, 200);
    await new Promise((r) => setTimeout(r, 15));
    await post(
      host,
      `/host/reviews/${rev2.reviewId}/report`,
      { reason: 'OTHER', note: 'Spam link' },
      200,
    );

    // Stats show openReviewReports: 2 for superadmin
    const statsBefore = await get(admin, '/platform/stats');
    expect(statsBefore.data.openReviewReports).toBe(2);

    // "To check" list is oldest report first
    const openList = await get(admin, '/platform/review-reports?status=OPEN');
    expect(openList.data.map((r: { id: string }) => r.id)).toEqual([rev1.reviewId, rev2.reviewId]);

    // 403 for salesperson and org user
    const sp = await post(
      admin,
      '/platform/operators',
      {
        email: 'sales-rr6@example.invalid',
        phone: '+254711000510',
        firstName: 'Sam',
        lastName: 'Sales',
        role: 'SALESPERSON',
        password: 'Password123!',
      },
      201,
    );
    expect(sp.data.id).toBeTruthy();
    const salesperson = await login(t, 'sales-rr6@example.invalid', 'Password123!');
    await get(salesperson, '/platform/review-reports?status=OPEN', 403);
    await post(
      salesperson,
      `/platform/review-reports/${rev1.reviewId}/keep`,
      { note: 'Nope' },
      403,
    );
    await get(host, '/platform/review-reports?status=OPEN', 403);

    // 409 REVIEW_NOT_REPORTED for unreported review
    const notRep = await post(
      admin,
      `/platform/review-reports/${revUnreported.reviewId}/keep`,
      {},
      409,
    );
    expect(notRep.error?.code).toBe('REVIEW_NOT_REPORTED');

    // 422 removal reason < 3 or > 500 chars
    await post(admin, `/platform/review-reports/${rev1.reviewId}/remove`, { reason: 'ab' }, 422);
    await post(
      admin,
      `/platform/review-reports/${rev1.reviewId}/remove`,
      { reason: 'x'.repeat(501) },
      422,
    );

    // Two concurrent decisions on rev1 -> one 200, one 409 REVIEW_ALREADY_DECIDED
    const [d1, d2] = await Promise.all([
      req('post', admin, `/platform/review-reports/${rev1.reviewId}/remove`).send({
        reason: 'Violates abusive language rule.',
      }),
      req('post', admin, `/platform/review-reports/${rev1.reviewId}/keep`).send({
        note: 'Looks fine.',
      }),
    ]);
    expect([d1.status, d2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const decidedConflict = d1.status === 409 ? d1.body : d2.body;
    expect(decidedConflict.error.code).toBe('REVIEW_ALREADY_DECIDED');

    // Sequential second decision -> 409 REVIEW_ALREADY_DECIDED
    const decAgain = await post(admin, `/platform/review-reports/${rev1.reviewId}/keep`, {}, 409);
    expect(decAgain.error?.code).toBe('REVIEW_ALREADY_DECIDED');

    // Decide rev2 cleanly: if rev1 was removed, keep rev2; otherwise remove rev2
    const rev1Row = await t.prisma.review.findUniqueOrThrow({ where: { id: rev1.reviewId } });
    await new Promise((r) => setTimeout(r, 15));
    if (rev1Row.decision === 'REMOVED') {
      await post(admin, `/platform/review-reports/${rev2.reviewId}/keep`, {}, 200);
    } else {
      await post(
        admin,
        `/platform/review-reports/${rev2.reviewId}/remove`,
        { reason: 'Confirmed spam link.' },
        200,
      );
    }

    // Both audited under review's orgId, never containing comment
    const modAudits = await t.prisma.auditLog.findMany({
      where: { orgId, action: { in: ['platform.review.remove', 'platform.review.keep'] } },
    });
    expect(modAudits).toHaveLength(2);
    expect(JSON.stringify(modAudits)).not.toContain('First comment');
    expect(JSON.stringify(modAudits)).not.toContain('Second comment');

    // Two STAY_REVIEW_DECISION staff notices (one per decision)
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'STAY_REVIEW_DECISION' },
      orderBy: { createdAt: 'asc' },
    });
    expect(notices).toHaveLength(2);
    expect(notices[0].actionUrl).toBe(`/app/listings/${listingId}`);
    if (rev1Row.decision === 'REMOVED') {
      expect(notices[0].title).toBe('KodiHQ removed a review on Listing RR6');
      expect(notices[0].body).toBe('Violates abusive language rule.');
      expect(notices[1].title).toBe('KodiHQ kept a review on Listing RR6');
      expect(notices[1].body).toBe('No note.');
    }

    // Decided list is newest decision first (rev2 before rev1), and openReviewReports is now 0
    const decidedList = await get(admin, '/platform/review-reports?status=DECIDED');
    expect(decidedList.data.map((r: { id: string }) => r.id)).toEqual([
      rev2.reviewId,
      rev1.reviewId,
    ]);
    const statsAfter = await get(admin, '/platform/stats');
    expect(statsAfter.data.openReviewReports).toBe(0);
  });

  // E2E test 7: After removal
  it('7. after removal: excluded from public & host counts/averages, shown on guest page with reason, host list shows state, reply returns 409 REVIEW_REMOVED', async () => {
    const { listingId } = await seedListing('RR7');
    const r1 = await createReviewedStay(listingId, { stars: 5, comment: 'Great 1', offsetDays: 1 });
    const r2 = await createReviewedStay(listingId, { stars: 4, comment: 'Great 2', offsetDays: 2 });
    const r3 = await createReviewedStay(listingId, { stars: 1, comment: 'Bad 3', offsetDays: 3 });

    // Before removal: 3 reviews -> average shown
    const pubBefore = await get(null, `/public/sites/kilimani-rr/listings/${listingId}`);
    expect(pubBefore.data.reviews.count).toBe(3);
    expect(pubBefore.data.reviews.average).not.toBeNull();

    // Report and remove r3
    await post(host, `/host/reviews/${r3.reviewId}/report`, { reason: 'PERSONAL_INFO' }, 200);
    await post(
      admin,
      `/platform/review-reports/${r3.reviewId}/remove`,
      { reason: 'Shared private phone number.' },
      200,
    );

    // Public listing page: count 2, no average, r3 omitted
    const pubAfter = await get(null, `/public/sites/kilimani-rr/listings/${listingId}`);
    expect(pubAfter.data.reviews.count).toBe(2);
    expect(pubAfter.data.reviews.average).toBeNull();
    expect(pubAfter.data.reviews.categories).toBeNull();
    expect(pubAfter.data.reviews.items.map((i: { id: string }) => i.id)).not.toContain(r3.reviewId);

    // A kept review stays on the listing page; a keep note over 500 characters is refused
    await post(host, `/host/reviews/${r2.reviewId}/report`, { reason: 'UNRELATED' }, 200);
    await post(
      admin,
      `/platform/review-reports/${r2.reviewId}/keep`,
      { note: 'x'.repeat(501) },
      422,
    );
    await post(admin, `/platform/review-reports/${r2.reviewId}/keep`, {}, 200);
    const pubKept = await get(null, `/public/sites/kilimani-rr/listings/${listingId}`);
    expect(pubKept.data.reviews.count).toBe(2);
    expect(pubKept.data.reviews.items.map((i: { id: string }) => i.id)).toContain(r2.reviewId);

    // Plan review change 3: host list keeps r3 in items[] with REMOVED state, but count is 2 and average is null
    const hostList = await get(host, `/host/listings/${listingId}/reviews`);
    expect(hostList.data.count).toBe(2);
    expect(hostList.data.average).toBeNull();
    expect(hostList.data.items).toHaveLength(3);
    const removedRow = hostList.data.items.find((i: { id: string }) => i.id === r3.reviewId);
    expect(removedRow.moderationState).toBe('REMOVED');
    expect(removedRow.decisionNote).toBe('Shared private phone number.');

    // Guest page still shows the review with removal reason, and cannot review again
    const guestPage = await get(null, `/public/bookings/${r3.token}`);
    expect(guestPage.data.review).toMatchObject({
      canReview: false,
      given: {
        removed: true,
        removalReason: 'Shared private phone number.',
        comment: 'Bad 3',
      },
    });
    const reReview = await post(
      null,
      `/public/bookings/${r3.token}/review`,
      { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
      409,
    );
    expect(reReview.error?.code).toBe('ALREADY_REVIEWED');

    // Replying to removed review -> 409 REVIEW_REMOVED
    const replyRemoved = await put(
      host,
      `/host/reviews/${r3.reviewId}/reply`,
      { text: 'Trying to reply' },
      409,
    );
    expect(replyRemoved.error?.code).toBe('REVIEW_REMOVED');

    // Keep r1 & r2 used cleanly
    expect(r1.reviewId).not.toBe(r2.reviewId);
  });
});

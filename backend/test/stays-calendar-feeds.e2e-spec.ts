import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CALENDAR_FETCH_TRANSPORT,
  type CalendarFetchTransport,
  type SafeFetchCalendarRequest,
  type SafeFetchCalendarResult,
} from '../src/common/http/safe-fetch.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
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
const yyyymmdd = (iso: string) => iso.replace(/-/g, '');
const JOB_SECRET = 'calendar-feeds-test-secret-0123456789abcdef';

function makeIcs(events: Array<{ uid: string; start: string; end: string; summary?: string }>) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0'];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTART;VALUE=DATE:${yyyymmdd(e.start)}`,
      `DTEND;VALUE=DATE:${yyyymmdd(e.end)}`,
      ...(e.summary ? [`SUMMARY:${e.summary}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

describe('Phase 20, slice 1 — Calendar feeds and import (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let orgId: string;
  let prevJobSecret: string | undefined;

  const TODAY = todayInNairobi();

  // Fake transport map: url -> handler
  const fakeResponses = new Map<
    string,
    (req: SafeFetchCalendarRequest) => SafeFetchCalendarResult | Promise<SafeFetchCalendarResult>
  >();
  let fetchCalls: SafeFetchCalendarRequest[] = [];

  const fakeTransport: CalendarFetchTransport = {
    async fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult> {
      fetchCalls.push(req);
      const handler = fakeResponses.get(req.url);
      if (!handler) {
        return {
          ok: false,
          notModified: false,
          statusCode: 404,
          body: null,
          etag: null,
          error: 'The calendar link answered 404',
        };
      }
      return handler(req);
    },
  };

  const req = (method: 'get' | 'post' | 'patch' | 'delete', s: Session | null, path: string) => {
    const r = t.http()[method](`/api/v1${path}`);
    return s ? r.set(auth(s)) : r;
  };
  const check = (res: { status: number; body: unknown }, status: number) => {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body as { data: any; error?: { code: string; message: string } };
  };
  const get = async (s: Session | null, path: string, status = 200) =>
    check(await req('get', s, path), status);
  const post = async (s: Session | null, path: string, body: object, status = 201) =>
    check(await req('post', s, path).send(body), status);
  const patch = async (s: Session | null, path: string, body: object, status = 200) =>
    check(await req('patch', s, path).send(body), status);
  const del = async (s: Session | null, path: string, status = 204) =>
    check(await req('delete', s, path), status);

  const jobPost = async (path: string, body: object = {}, status = 200) =>
    check(
      await t.http().post(`/api/v1${path}`).set('Authorization', `Bearer ${JOB_SECRET}`).send(body),
      status,
    );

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

  beforeAll(async () => {
    prevJobSecret = process.env.JOBS_SHARED_SECRET;
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp([], (b) =>
      b.overrideProvider(CALENDAR_FETCH_TRANSPORT).useValue(fakeTransport),
    );
  });

  afterAll(async () => {
    await t.close();
    if (prevJobSecret === undefined) delete process.env.JOBS_SHARED_SECRET;
    else process.env.JOBS_SHARED_SECRET = prevJobSecret;
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fakeResponses.clear();
    fetchCalls = [];
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    const onboarded = await onboardOrg(t, admin, {
      name: 'Kilimani Stays Ltd',
      kind: 'HOST',
      ownerEmail: 'host-cf@kilimani.invalid',
      ownerPhone: '+254711000601',
    });
    orgId = onboarded.orgId;
    host = onboarded.owner;
    await patch(host, '/host/site', {
      slug: 'kilimani-cf',
      published: true,
      businessName: 'Kilimani Stays',
    });
  });

  // E2E test 3: Managing feeds
  it('3. managing feeds: create, list, edit, remove audited without link; guards, 422, FEED_EXISTS, TOO_MANY_FEEDS, HOST_ONLY, failed first sync', async () => {
    const { listingId: l1, propertyId: p1 } = await seedListing('CF3A');
    const { propertyId: p2 } = await seedListing('CF3B');
    const secretUrl = 'https://www.airbnb.com/calendar/ical/secret-token-999.ics';
    const secondUrl = 'https://admin.booking.com/calendar/ical/bcom-token-2.ics';

    fakeResponses.set(secretUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([]),
      etag: '"e1"',
      error: null,
    }));

    // 422 bad link
    await post(
      host,
      `/host/listings/${l1}/calendar-feeds`,
      { channel: 'AIRBNB', url: 'http://www.airbnb.com/ical.ics' },
      422,
    );

    // 403 without listings:update
    const caretaker = await addMember(t, host, {
      email: 'caretaker-cf3@kilimani.invalid',
      phone: '+254711000602',
      role: 'CARETAKER',
    });
    await post(
      caretaker,
      `/host/listings/${l1}/calendar-feeds`,
      { channel: 'AIRBNB', url: secretUrl },
      403,
    );

    // 404 cross-org and out-of-scope
    const otherHost = await onboardOrg(t, admin, {
      name: 'Other Host',
      kind: 'HOST',
      ownerEmail: 'other-cf3@example.invalid',
      ownerPhone: '+254711000603',
    });
    await get(otherHost.owner, `/host/listings/${l1}/calendar-feeds`, 404);

    const scoped = await addMember(t, host, {
      email: 'scoped-cf3@kilimani.invalid',
      phone: '+254711000604',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'scoped-cf3@kilimani.invalid' } },
      data: { propertyIds: [p2] },
    });
    expect(p1).not.toBe(p2);
    await get(scoped, `/host/listings/${l1}/calendar-feeds`, 404);

    // Agency -> 409 HOST_ONLY
    const agency = await onboardOrg(t, admin, {
      name: 'Agency Co',
      kind: 'AGENCY',
      ownerEmail: 'agency-cf3@example.invalid',
      ownerPhone: '+254711000605',
    });
    const agErr = await get(agency.owner, `/host/listings/${l1}/calendar-feeds`, 409);
    expect(agErr.error?.code).toBe('HOST_ONLY');

    // Create feed 1 -> succeeds and syncs
    const created = await post(host, `/host/listings/${l1}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: secretUrl,
      label: 'Main Airbnb',
    });
    const feedId = created.data.feed.id as string;
    expect(created.data.feed.urlHost).toBe('www.airbnb.com');
    expect(created.data.sync.ok).toBe(true);

    // List never contains the link
    const listed = await get(host, `/host/listings/${l1}/calendar-feeds`);
    expect(listed.data).toHaveLength(1);
    expect(JSON.stringify(listed.data)).not.toContain('secret-token-999');

    // Duplicate link -> 409 FEED_EXISTS
    const dup = await post(
      host,
      `/host/listings/${l1}/calendar-feeds`,
      { channel: 'AIRBNB', url: secretUrl },
      409,
    );
    expect(dup.error?.code).toBe('FEED_EXISTS');

    // Failed first sync still saves feed with lastError
    const failUrl = 'https://www.vrbo.com/ical/broken.ics';
    const failCreated = await post(host, `/host/listings/${l1}/calendar-feeds`, {
      channel: 'VRBO',
      url: failUrl,
    });
    expect(failCreated.data.sync.ok).toBe(false);
    expect(failCreated.data.feed.lastError).toBe('The calendar link answered 404');

    // Edit feed 1
    fakeResponses.set(secondUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([]),
      etag: '"e2"',
      error: null,
    }));
    const edited = await patch(host, `/host/calendar-feeds/${feedId}`, {
      channel: 'BOOKING_COM',
      label: 'Renamed',
      url: secondUrl,
    });
    expect(edited.data.feed.channel).toBe('BOOKING_COM');
    expect(edited.data.feed.label).toBe('Renamed');
    expect(edited.data.feed.urlHost).toBe('admin.booking.com');
    expect(edited.data.sync.ok).toBe(true);

    // Add 3 more feeds (total 5) then 6th returns 409 TOO_MANY_FEEDS
    for (let i = 3; i <= 5; i++) {
      await post(host, `/host/listings/${l1}/calendar-feeds`, {
        channel: 'OTHER',
        url: `https://feeds.example.com/cal-${i}.ics`,
      });
    }
    const tooMany = await post(
      host,
      `/host/listings/${l1}/calendar-feeds`,
      { channel: 'OTHER', url: 'https://feeds.example.com/cal-6.ics' },
      409,
    );
    expect(tooMany.error?.code).toBe('TOO_MANY_FEEDS');

    // Delete feed 1
    await del(host, `/host/calendar-feeds/${feedId}`, 204);

    // Audits exist for create, update, delete and NEVER contain any link
    const audits = await t.prisma.auditLog.findMany({
      where: {
        orgId,
        action: { in: ['calendar_feed.create', 'calendar_feed.update', 'calendar_feed.delete'] },
      },
    });
    expect(audits.length).toBeGreaterThanOrEqual(3);
    const auditJson = JSON.stringify(audits);
    expect(auditJson).not.toContain('secret-token-999');
    expect(auditJson).not.toContain('bcom-token-2');
  });

  // E2E test 4: Syncing (blocks, moves, removals, overlaps, past events kept, 304, errors, delete, 2,000 events)
  it('4. syncing creates/moves/cancels blocks, handles overlaps via savepoint, preserves past blocks, handles 304/errors/delete, and syncs 2,000 events', async () => {
    const { listingId, unitId } = await seedListing('CF4');
    const url = 'https://www.airbnb.com/calendar/ical/unit-cf4.ics';

    const d1 = addDays(TODAY, 5);
    const d2 = addDays(TODAY, 8);
    const d3 = addDays(TODAY, 12);
    const d4 = addDays(TODAY, 15);

    // Create an existing guest stay on d3..d4 so an overlapping external event hits the constraint
    const stay = await post(host, '/host/bookings', {
      listingId,
      checkIn: d3,
      checkOut: d4,
      guests: 2,
      guest: { name: 'Amina Wanjiru', phone: '+254722600001' },
    });
    const stayId = stay.data.id as string;

    // Initial feed: ev-1 (free d1..d2) + ev-overlap (clashes with stay d3..d4)
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([
        { uid: 'ev-1', start: d1, end: d2, summary: 'Reserved' },
        { uid: 'ev-overlap', start: d3, end: d4, summary: 'Double book' },
      ]),
      etag: '"v1"',
      error: null,
    }));

    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url,
    });
    const feedId = created.data.feed.id as string;
    expect(created.data.sync.ok).toBe(true);
    expect(created.data.feed.eventCount).toBe(2);

    // Plan review change 3: ev-1 got its EXTERNAL block while ev-overlap was kept with bookingId: null
    const eventsAfter1 = await t.prisma.externalEvent.findMany({
      where: { feedId },
      orderBy: { uid: 'asc' },
    });
    const ev1 = eventsAfter1.find((e) => e.uid === 'ev-1')!;
    const evOv = eventsAfter1.find((e) => e.uid === 'ev-overlap')!;
    expect(ev1.bookingId).not.toBeNull();
    expect(evOv.bookingId).toBeNull();

    // Direct booking on d1..d2 on the public site is refused (unavailable)
    const quoteOverlap = await post(
      null,
      `/public/sites/kilimani-cf/listings/${listingId}/quote`,
      { checkIn: d1, checkOut: d2, guests: 2 },
      200,
    );
    expect(quoteOverlap.data.available).toBe(false);

    // Cancel the guest stay -> next sync creates a block for ev-overlap AND moves ev-1 to new dates
    await post(host, `/host/bookings/${stayId}/cancel`, { reason: 'Guest cancelled' }, 200);
    const d1Moved = addDays(TODAY, 6);
    const d2Moved = addDays(TODAY, 9);
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([
        { uid: 'ev-1', start: d1Moved, end: d2Moved, summary: 'Reserved' },
        { uid: 'ev-overlap', start: d3, end: d4, summary: 'Now free' },
      ]),
      etag: '"v2"',
      error: null,
    }));
    await post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);

    const ev1Moved = await t.prisma.externalEvent.findUniqueOrThrow({
      where: { feedId_uid: { feedId, uid: 'ev-1' } },
      include: { booking: true },
    });
    expect(ev1Moved.booking!.checkIn.toISOString().slice(0, 10)).toBe(d1Moved);
    expect(ev1Moved.booking!.checkOut.toISOString().slice(0, 10)).toBe(d2Moved);

    const evOvNow = await t.prisma.externalEvent.findUniqueOrThrow({
      where: { feedId_uid: { feedId, uid: 'ev-overlap' } },
    });
    expect(evOvNow.bookingId).not.toBeNull();

    // 304 changes nothing and counts as a sync
    await t.prisma.rateLimitBucket.deleteMany({});
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: true,
      statusCode: 304,
      body: null,
      etag: '"v2"',
      error: null,
    }));
    const nmRes = await post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);
    expect(nmRes.data.sync.ok).toBe(true);
    expect(nmRes.data.sync.notModified).toBe(true);
    expect(nmRes.data.feed.eventCount).toBe(2);

    // Failed fetch changes nothing and records error
    await t.prisma.rateLimitBucket.deleteMany({});
    fakeResponses.set(url, () => ({
      ok: false,
      notModified: false,
      statusCode: 503,
      body: null,
      etag: null,
      error: 'The calendar link answered 503',
    }));
    const errRes = await post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);
    expect(errRes.data.sync.ok).toBe(false);
    expect(errRes.data.feed.lastError).toBe('The calendar link answered 503');
    expect(await t.prisma.externalEvent.count({ where: { feedId } })).toBe(2);

    // Plan review change 4: a past event leaving the feed deletes its ExternalEvent but keeps its block CONFIRMED;
    // a future event leaving cancels its block and frees the dates.
    const pastIn = addDays(TODAY, -4);
    const pastOut = addDays(TODAY, -2);
    const pastBlock = await t.prisma.booking.create({
      data: {
        orgId,
        code: 'B99901',
        kind: 'EXTERNAL',
        unitId,
        propertyId: (await t.prisma.listing.findUniqueOrThrow({ where: { id: listingId } }))
          .propertyId,
        listingId,
        checkIn: new Date(`${pastIn}T00:00:00Z`),
        checkOut: new Date(`${pastOut}T00:00:00Z`),
        guests: 0,
        status: 'CONFIRMED',
        source: 'CHANNEL',
        total: 0n,
        dueNow: 0n,
        lines: [],
        rules: {},
        hostNote: 'Airbnb: Past stay',
      },
    });
    await t.prisma.externalEvent.create({
      data: {
        orgId,
        feedId,
        uid: 'ev-past',
        checkIn: new Date(`${pastIn}T00:00:00Z`),
        checkOut: new Date(`${pastOut}T00:00:00Z`),
        summary: 'Past stay',
        bookingId: pastBlock.id,
      },
    });

    // Next sync drops ev-past AND ev-overlap (future), keeps only ev-1
    await t.prisma.rateLimitBucket.deleteMany({});
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'ev-1', start: d1Moved, end: d2Moved, summary: 'Reserved' }]),
      etag: '"v3"',
      error: null,
    }));
    await post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);

    // Past block stays CONFIRMED; future ev-overlap block is CANCELLED
    const pastBlockAfter = await t.prisma.booking.findUniqueOrThrow({
      where: { id: pastBlock.id },
    });
    expect(pastBlockAfter.status).toBe('CONFIRMED');
    const futureBlockAfter = await t.prisma.booking.findUniqueOrThrow({
      where: { id: evOvNow.bookingId! },
    });
    expect(futureBlockAfter.status).toBe('CANCELLED');
    expect(futureBlockAfter.cancelReason).toBe('Removed from the Airbnb calendar');

    // Removing the feed cancels remaining active blocks (ev-1)
    await del(host, `/host/calendar-feeds/${feedId}`, 204);
    const ev1BlockAfterDelete = await t.prisma.booking.findUniqueOrThrow({
      where: { id: ev1Moved.bookingId! },
    });
    expect(ev1BlockAfterDelete.status).toBe('CANCELLED');

    // Plan review change 2: sync a 2,000-event feed within the explicit transaction timeout
    const { listingId: listing2k } = await seedListing('CF2K');
    const url2k = 'https://www.airbnb.com/calendar/ical/2000-events.ics';
    const bigEvents: Array<{ uid: string; start: string; end: string; summary: string }> = [];
    // 500 future non-overlapping events + 1,500 past events = 2,000 VEVENTs (valid under MAX_ICS_EVENTS)
    for (let i = 0; i < 500; i++) {
      bigEvents.push({
        uid: `big-fut-${i}`,
        start: addDays(TODAY, 1 + i),
        end: addDays(TODAY, 2 + i),
        summary: 'Reserved',
      });
    }
    for (let i = 0; i < 1500; i++) {
      bigEvents.push({
        uid: `big-past-${i}`,
        start: addDays(TODAY, -1600 + i),
        end: addDays(TODAY, -1599 + i),
        summary: 'Past',
      });
    }
    fakeResponses.set(url2k, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs(bigEvents),
      etag: '"big1"',
      error: null,
    }));
    const bigRes = await post(host, `/host/listings/${listing2k}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: url2k,
    });
    expect(bigRes.data.sync.ok).toBe(true);
    expect(bigRes.data.feed.eventCount).toBe(500);
    expect(bigRes.data.feed.skippedCount).toBe(1500);
  });

  // E2E test 5: Rules around blocks
  it('5. external blocks: unblock returns 404, iCal export includes them, calendar shows channel, bookings list leaves them out', async () => {
    const { listingId } = await seedListing('CF5');
    const url = 'https://www.airbnb.com/calendar/ical/unit-cf5.ics';
    const d1 = addDays(TODAY, 3);
    const d2 = addDays(TODAY, 6);

    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'ext-5', start: d1, end: d2, summary: 'Reserved' }]),
      etag: '"v1"',
      error: null,
    }));

    await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url,
    });

    const extBlock = await t.prisma.booking.findFirstOrThrow({
      where: { orgId, listingId, kind: 'EXTERNAL' },
    });

    // unblock on an external block is 404
    await del(host, `/host/blocks/${extBlock.id}`, 404);

    // Export includes the external block
    const icalInfo = await get(host, `/host/listings/${listingId}/ical`);
    const icalPath = new URL(icalInfo.data.url).pathname.replace(/^\/api\/v1/, '');
    const icalRes = await t.http().get(`/api/v1${icalPath}`);
    expect(icalRes.status).toBe(200);
    expect(icalRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(d1)}`);
    expect(icalRes.text).toContain(`DTEND;VALUE=DATE:${yyyymmdd(d2)}`);
    expect(icalRes.text).toContain('SUMMARY:Not available');

    // Calendar API shows external block with channel name
    const cal = await get(host, `/host/bookings/calendar?from=${TODAY}&to=${addDays(TODAY, 14)}`);
    const calItem = cal.data.items.find((i: { id: string }) => i.id === extBlock.id);
    expect(calItem).toBeDefined();
    expect(calItem.kind).toBe('EXTERNAL');
    expect(calItem.channel).toBe('AIRBNB');
    expect(calItem.hostNote).toBe('Airbnb: Reserved');

    // Bookings list leaves out external blocks
    const list = await get(host, '/host/bookings');
    expect(list.data.find((b: { id: string }) => b.id === extBlock.id)).toBeUndefined();
  });

  // E2E test 6: The job and "Sync now"
  it('6. job syncs due feeds (max 50), claims atomically, isolates failures, Sync now is 429 within 1 min, and two syncs of one feed at once stay clean', async () => {
    const { listingId } = await seedListing('CF6');
    const okUrl = 'https://www.airbnb.com/calendar/ical/job-ok.ics';
    const failUrl = 'https://www.airbnb.com/calendar/ical/job-fail.ics';
    const d1 = addDays(TODAY, 4);
    const d2 = addDays(TODAY, 6);

    fakeResponses.set(okUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'job-ev-1', start: d1, end: d2, summary: 'Reserved' }]),
      etag: '"j1"',
      error: null,
    }));

    const fOk = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: okUrl,
    });
    const fFail = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'VRBO',
      url: failUrl,
    });
    const okFeedId = fOk.data.feed.id as string;
    const failFeedId = fFail.data.feed.id as string;

    // Make both feeds due now
    const pastDue = new Date(Date.now() - 60_000);
    await t.prisma.calendarFeed.updateMany({
      where: { id: { in: [okFeedId, failFeedId] } },
      data: { nextSyncAt: pastDue },
    });

    // Two concurrent job runs claim each feed once; one failing feed doesn't stop the other
    fetchCalls = [];
    const [j1, j2] = await Promise.all([
      jobPost('/internal/jobs/calendar-sync', {}),
      jobPost('/internal/jobs/calendar-sync', {}),
    ]);
    expect(j1.data.synced + j2.data.synced).toBe(1);
    expect(j1.data.failed + j2.data.failed).toBe(1);
    expect(fetchCalls.filter((c) => c.url === okUrl)).toHaveLength(1);
    expect(fetchCalls.filter((c) => c.url === failUrl)).toHaveLength(1);

    // nextSyncAt moved into the future
    const afterOk = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: okFeedId } });
    expect(afterOk.nextSyncAt.getTime()).toBeGreaterThan(Date.now());

    // Plan review change 1: two syncs of ONE feed at once (job + Sync now) -> one set of events/blocks, no error
    await t.prisma.calendarFeed.update({
      where: { id: okFeedId },
      data: { nextSyncAt: pastDue },
    });
    await t.prisma.rateLimitBucket.deleteMany({});
    // Fixed after review (Claude): both fetches return together with an event neither sync has
    // seen, so the two applies really race.
    const okBody = (): SafeFetchCalendarResult => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([
        { uid: 'job-ev-1', start: d1, end: d2, summary: 'Reserved' },
        { uid: 'job-ev-2', start: addDays(TODAY, 8), end: addDays(TODAY, 10), summary: 'Reserved' },
      ]),
      etag: '"j2"',
      error: null,
    });
    const held: Array<() => void> = [];
    fakeResponses.set(
      okUrl,
      () =>
        new Promise<SafeFetchCalendarResult>((resolve) => {
          held.push(() => resolve(okBody()));
          if (held.length === 2) held.forEach((go) => go());
          else setTimeout(() => held.forEach((go) => go()), 2000);
        }),
    );
    const [syncNowRes, jobRes] = await Promise.all([
      req('post', host, `/host/calendar-feeds/${okFeedId}/sync`).send({}),
      t
        .http()
        .post('/api/v1/internal/jobs/calendar-sync')
        .set('Authorization', `Bearer ${JOB_SECRET}`)
        .send({}),
    ]);
    expect(syncNowRes.status).toBe(200);
    expect(jobRes.status).toBe(200);
    const feedAfterRace = await t.prisma.calendarFeed.findUniqueOrThrow({
      where: { id: okFeedId },
    });
    expect(held).toHaveLength(2);
    expect(jobRes.body.data).toEqual({ synced: 1, failed: 0 });
    expect(feedAfterRace.lastError).toBeNull();
    expect(await t.prisma.externalEvent.count({ where: { feedId: okFeedId } })).toBe(2);
    expect(
      await t.prisma.booking.count({
        where: { listingId, kind: 'EXTERNAL', status: 'CONFIRMED' },
      }),
    ).toBe(2);
    fakeResponses.set(okUrl, okBody);

    // Sync now a second time within a minute -> 429 RATE_LIMITED
    const rateLimited = await post(host, `/host/calendar-feeds/${okFeedId}/sync`, {}, 429);
    expect(rateLimited.error?.code).toBe('RATE_LIMITED');

    // Batch limit: 52 due feeds -> one job run processes at most 50
    const sampleFeed = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: okFeedId } });
    const bulkRows = Array.from({ length: 52 }, (_, i) => ({
      orgId,
      listingId,
      channel: 'OTHER' as const,
      label: `Bulk ${i}`,
      urlEnc: sampleFeed.urlEnc,
      urlHost: sampleFeed.urlHost,
      nextSyncAt: new Date(Date.now() - (100 - i) * 1000),
    }));
    await t.prisma.calendarFeed.createMany({ data: bulkRows });
    const batchRes = await jobPost('/internal/jobs/calendar-sync', {});
    expect(batchRes.data.synced + batchRes.data.failed).toBe(50);
  });

  // Fixed after review (Claude)
  it('7. a 304 still retries waiting events, removing a feed keeps past blocks, and the sync details', async () => {
    const { listingId, unitId, propertyId } = await seedListing('CF7');
    const url = 'https://www.airbnb.com/calendar/ical/unit-cf7.ics';
    const d1 = addDays(TODAY, 3);
    const d2 = addDays(TODAY, 5);
    const d3 = addDays(TODAY, 8);
    const d4 = addDays(TODAY, 10);
    const d5 = addDays(TODAY, 14);
    const d6 = addDays(TODAY, 16);
    const stay = await post(host, '/host/bookings', {
      listingId,
      checkIn: d3,
      checkOut: d4,
      guests: 2,
      guest: { name: 'Baraka Otieno', phone: '+254722600071' },
    });

    // The channel answers 304 whenever KodiHQ sends its current ETag.
    let etagNow = '"e1"';
    let failing = false;
    let body = makeIcs([
      { uid: 'a', start: d1, end: d2, summary: 'Reserved' },
      { uid: 'b', start: d3, end: d4, summary: 'Reserved' },
    ]);
    fakeResponses.set(url, (r) => {
      if (failing) {
        return {
          ok: false,
          notModified: false,
          statusCode: 503,
          body: null,
          etag: null,
          error: 'The calendar link answered 503',
        };
      }
      return r.etag === etagNow
        ? { ok: true, notModified: true, statusCode: 304, body: null, etag: etagNow, error: null }
        : { ok: true, notModified: false, statusCode: 200, body, etag: etagNow, error: null };
    });
    const sync = async () => {
      await t.prisma.rateLimitBucket.deleteMany({});
      fetchCalls = [];
      return post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);
    };
    const event = (uid: string) =>
      t.prisma.externalEvent.findUnique({
        where: { feedId_uid: { feedId, uid } },
        include: { booking: true },
      });

    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url,
    });
    const feedId = created.data.feed.id as string;
    expect((await event('b'))!.bookingId).toBeNull();

    // 1. Once the stay is cancelled, the next sync blocks its dates though the calendar is the
    // same: while an event waits for its dates, KodiHQ asks for the whole calendar.
    await post(host, `/host/bookings/${stay.data.id}/cancel`, { reason: 'Guest cancelled' }, 200);
    await sync();
    expect(fetchCalls[0]!.etag).toBeNull();
    expect((await event('b'))!.booking!.status).toBe('CONFIRMED');

    // 2. With every event blocked, the ETag goes back and a 304 counts as a sync.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        lastSyncAt: new Date('2026-01-01T00:00:00Z'),
        lastError: 'The calendar link answered 503',
        failingSince: new Date('2026-01-01T00:00:00Z'),
      },
    });
    const notModified = await sync();
    expect(fetchCalls[0]!.etag).toBe('"e1"');
    expect(notModified.data.sync.notModified).toBe(true);
    expect(Date.parse(notModified.data.feed.lastSyncAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(notModified.data.feed.failingSince).toBeNull();
    expect(notModified.data.feed.lastError).toBeNull();

    // 3. A new summary updates the block's note; dates moved onto a stay cancel the old block
    // and leave the event waiting.
    await post(host, '/host/bookings', {
      listingId,
      checkIn: d5,
      checkOut: d6,
      guests: 1,
      guest: { name: 'Chebet Kiprono', phone: '+254722600072' },
    });
    const blockA = (await event('a'))!.bookingId!;
    body = makeIcs([
      { uid: 'a', start: d5, end: d6, summary: 'Reserved' },
      { uid: 'b', start: d3, end: d4, summary: 'Not available' },
    ]);
    etagNow = '"e2"';
    await sync();
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: blockA } })).status).toBe(
      'CANCELLED',
    );
    expect((await event('a'))!.bookingId).toBeNull();
    expect((await event('b'))!.booking!.hostNote).toBe('Airbnb: Not available');

    // 4. A failure keeps the time the feed started failing; a success clears it.
    const failingSince = new Date('2026-01-01T00:00:00Z');
    await t.prisma.calendarFeed.update({ where: { id: feedId }, data: { failingSince } });
    failing = true;
    const failed = await sync();
    expect(failed.data.feed.failingSince).toBe(failingSince.toISOString());
    failing = false;
    body = makeIcs([{ uid: 'b', start: d3, end: d4, summary: 'Not available' }]);
    etagNow = '"e3"';
    const recovered = await sync();
    expect(recovered.data.feed.failingSince).toBeNull();
    expect(recovered.data.feed.lastError).toBeNull();
    expect(await event('a')).toBeNull();

    // 5. A new link drops the saved ETag.
    const url2 = 'https://www.airbnb.com/calendar/ical/unit-cf7-new.ics';
    fakeResponses.set(url2, fakeResponses.get(url)!);
    fetchCalls = [];
    await patch(host, `/host/calendar-feeds/${feedId}`, { url: url2 });
    expect(fetchCalls[0]!.url).toBe(url2);
    expect(fetchCalls[0]!.etag).toBeNull();

    // 6. Staff without the property can't see or change its feeds.
    const other = await seedListing('CF7B');
    const scoped = await addMember(t, host, {
      email: 'scoped-cf7@kilimani.invalid',
      phone: '+254711000701',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, user: { email: 'scoped-cf7@kilimani.invalid' } },
      data: { propertyIds: [other.propertyId] },
    });
    await patch(scoped, `/host/calendar-feeds/${feedId}`, { label: 'Mine' }, 404);
    await post(scoped, `/host/calendar-feeds/${feedId}/sync`, {}, 404);
    await del(scoped, `/host/calendar-feeds/${feedId}`, 404);

    // 7. Removing the feed cancels blocks still to come and keeps past ones.
    const pastIn = new Date(`${addDays(TODAY, -4)}T00:00:00Z`);
    const pastOut = new Date(`${addDays(TODAY, -2)}T00:00:00Z`);
    const pastBlock = await t.prisma.booking.create({
      data: {
        orgId,
        code: 'B99971',
        kind: 'EXTERNAL',
        unitId,
        propertyId,
        listingId,
        checkIn: pastIn,
        checkOut: pastOut,
        guests: 0,
        status: 'CONFIRMED',
        source: 'CHANNEL',
        total: 0n,
        dueNow: 0n,
        lines: [],
        rules: {},
        hostNote: 'Airbnb: Reserved',
      },
    });
    await t.prisma.externalEvent.create({
      data: {
        orgId,
        feedId,
        uid: 'past',
        checkIn: pastIn,
        checkOut: pastOut,
        summary: 'Reserved',
        bookingId: pastBlock.id,
      },
    });
    const blockB = (await event('b'))!.bookingId!;
    await del(host, `/host/calendar-feeds/${feedId}`);
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: pastBlock.id } })).status).toBe(
      'CONFIRMED',
    );
    expect((await t.prisma.booking.findUniqueOrThrow({ where: { id: blockB } })).status).toBe(
      'CANCELLED',
    );

    // 8. The job leaves feeds that aren't due.
    const url3 = 'https://www.airbnb.com/calendar/ical/unit-cf7b.ics';
    fakeResponses.set(url3, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'c', start: d1, end: d2, summary: 'Reserved' }]),
      etag: null,
      error: null,
    }));
    const feed3 = await post(host, `/host/listings/${other.listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: url3,
    });
    expect(Date.parse(feed3.data.feed.lastSyncAt)).toBeGreaterThan(0);
    fetchCalls = [];
    await jobPost('/internal/jobs/calendar-sync', {});
    expect(fetchCalls.filter((c) => c.url === url3)).toHaveLength(0);

    // 9. Reports count its block as blocked nights, not booked ones.
    const summary = await get(
      host,
      `/host/reports/summary?from=${TODAY}&to=${addDays(TODAY, 30)}&propertyId=${other.propertyId}`,
    );
    const row = summary.data.rows.find((r: { unitId: string }) => r.unitId === other.unitId);
    expect(row.nights).toBe(0);
  });
});

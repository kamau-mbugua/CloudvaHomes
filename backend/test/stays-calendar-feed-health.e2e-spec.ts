import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CALENDAR_FETCH_TRANSPORT,
  type CalendarFetchTransport,
  type SafeFetchCalendarRequest,
  type SafeFetchCalendarResult,
} from '../src/common/http/safe-fetch.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import {
  FEED_ALERT_AFTER_MS,
  FEED_PAUSE_AFTER_MS,
} from '../src/modules/stays/rules/calendar-feed-health.js';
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
const JOB_SECRET = 'calendar-feed-health-test-secret-0123456789abcdef';
const EMPTY_ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR';

describe('Phase 20, slice 3 — Calendar feed health (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let orgId: string;
  let prevJobSecret: string | undefined;

  const fakeResponses = new Map<
    string,
    (req: SafeFetchCalendarRequest) => SafeFetchCalendarResult | Promise<SafeFetchCalendarResult>
  >();
  let fetchUrls: string[] = [];

  const fakeTransport: CalendarFetchTransport = {
    async fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult> {
      fetchUrls.push(req.url);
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

  async function runCalendarJob() {
    const res = await t
      .http()
      .post('/api/v1/internal/jobs/calendar-sync')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { synced: number; failed: number };
  }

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
      listingId: listing.data.id as string,
      title: `Listing ${code}`,
    };
  }

  function setFailing(url: string, error = 'The calendar link answered 500') {
    fakeResponses.set(url, () => ({
      ok: false,
      notModified: false,
      statusCode: 500,
      body: null,
      etag: null,
      error,
    }));
  }

  function setOk(url: string, etag = '"ok-v1"') {
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: EMPTY_ICS,
      etag,
      error: null,
    }));
  }

  function setNotModified(url: string, etag = '"ok-v1"') {
    fakeResponses.set(url, () => ({
      ok: true,
      notModified: true,
      statusCode: 304,
      body: null,
      etag,
      error: null,
    }));
  }

  beforeAll(async () => {
    prevJobSecret = process.env.JOBS_SHARED_SECRET;
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp([], (b) =>
      b.overrideProvider(CALENDAR_FETCH_TRANSPORT).useValue(fakeTransport),
    );
  });

  afterAll(async () => {
    if (prevJobSecret === undefined) delete process.env.JOBS_SHARED_SECRET;
    else process.env.JOBS_SHARED_SECRET = prevJobSecret;
    await t.close();
  });

  beforeEach(async () => {
    fakeResponses.clear();
    fetchUrls = [];
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner: host } = await onboardOrg(t, admin, {
      name: 'Kilimani Stays',
      kind: 'HOST',
      ownerEmail: 'fh-owner@example.invalid',
      ownerPhone: '+254700200001',
    }));
  });

  it('3. The 6-hour notice: skips <6h, alerts listings:update staff once at 6h, resets on 200 and 304, deduplicates concurrent failures, and ignores notice errors', async () => {
    const { propertyId: propA, listingId: listingA, title: titleA } = await seedListing('FH3A');
    const { propertyId: propB } = await seedListing('FH3B');

    // Manager with listings:update on propA -> gets notice.
    const managerA = await addMember(t, host, {
      email: 'fh3-mgr-a@example.invalid',
      phone: '+254700200002',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerA.userId },
      data: { propertyIds: [propA] },
    });
    // Accountant without listings:update on propA -> no notice.
    const viewerA = await addMember(t, host, {
      email: 'fh3-viewer-a@example.invalid',
      phone: '+254700200003',
      role: 'ACCOUNTANT',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: viewerA.userId },
      data: { propertyIds: [propA] },
    });
    // Manager on propB only -> no notice.
    const managerB = await addMember(t, host, {
      email: 'fh3-mgr-b@example.invalid',
      phone: '+254700200004',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerB.userId },
      data: { propertyIds: [propB] },
    });

    const url = 'https://www.airbnb.com/calendar/ical/fh3.ics';
    setFailing(url, 'The calendar link answered 503');

    // Initial failing sync (< 6h) -> sends nothing.
    const created = await post(host, `/host/listings/${listingA}/calendar-feeds`, {
      channel: 'AIRBNB',
      url,
    });
    const feedId = created.data.feed.id as string;
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_FEED_FAILING' } }),
    ).toBe(0);

    // Move failingSince back 5h50m and run job -> still under 6h, sends nothing.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        failingSince: new Date(Date.now() - (FEED_ALERT_AFTER_MS - 10 * 60_000)),
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });
    await runCalendarJob();
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_FEED_FAILING' } }),
    ).toBe(0);

    // Move failingSince back 6h + 1m -> first failure at 6h sends one notice to owner + managerA.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        failingSince: new Date(Date.now() - (FEED_ALERT_AFTER_MS + 60_000)),
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });
    await runCalendarJob();

    const ownerUser = await t.prisma.user.findFirstOrThrow({
      where: { email: 'fh-owner@example.invalid' },
      select: { id: true },
    });
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_FEED_FAILING' },
    });
    expect(notices.map((n) => n.userId).sort((a, b) => a.localeCompare(b))).toEqual(
      [ownerUser.id, managerA.userId].sort((a, b) => a.localeCompare(b)),
    );
    expect(notices.map((n) => n.userId)).not.toContain(viewerA.userId);
    expect(notices.map((n) => n.userId)).not.toContain(managerB.userId);
    expect(notices[0]!.title).toBe(`Calendar not syncing · ${titleA}`);
    expect(notices[0]!.body).toBe(
      "KodiHQ couldn't read the Airbnb calendar for 6 hours: The calendar link answered 503. New bookings there aren't blocking dates here.",
    );
    expect(notices[0]!.actionUrl).toBe(`/app/listings/${listingA}`);

    // Later failure sends nothing more.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_FEED_FAILING' } }),
    ).toBe(2);

    // A 200 success clears failingSince and failureAlertedAt.
    setOk(url, '"etag-1"');
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();
    const afterOk = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedId } });
    expect(afterOk.failingSince).toBeNull();
    expect(afterOk.failureAlertedAt).toBeNull();
    expect(afterOk.pausedAt).toBeNull();

    // New run of failures alerts again after 6 hours — test with TWO CONCURRENT failing syncs
    // (job + "Sync now") synchronized by a barrier fake so both hit recordFailure together.
    let arrivals = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    fakeResponses.set(url, async () => {
      arrivals++;
      if (arrivals >= 2) releaseBarrier();
      await barrier;
      return {
        ok: false,
        notModified: false,
        statusCode: 502,
        body: null,
        etag: null,
        error: 'The calendar link answered 502',
      };
    });

    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        failingSince: new Date(Date.now() - (FEED_ALERT_AFTER_MS + 60_000)),
        failureAlertedAt: null,
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });

    await Promise.all([
      runCalendarJob(),
      post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200),
    ]);
    expect(arrivals).toBe(2);
    // Exactly one new alert round (2 -> 4 total notifications across owner + managerA).
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_FEED_FAILING' } }),
    ).toBe(4);

    // Plan review change 3: a 304 Not Modified also clears failingSince, failureAlertedAt and pausedAt.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        pausedAt: new Date(Date.now() - 60_000),
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });
    setNotModified(url, '"etag-1"');
    // Clear rate-limit bucket so Sync now can run immediately.
    await t.prisma.rateLimitBucket.deleteMany({});
    const res304 = await post(host, `/host/calendar-feeds/${feedId}/sync`, {}, 200);
    expect(res304.data.sync.ok).toBe(true);
    expect(res304.data.sync.notModified).toBe(true);
    const after304 = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedId } });
    expect(after304.failingSince).toBeNull();
    expect(after304.failureAlertedAt).toBeNull();
    expect(after304.pausedAt).toBeNull();

    // A failed notice does not change the sync's result.
    setFailing(url, 'The calendar link answered 504');
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: {
        failingSince: new Date(Date.now() - (FEED_ALERT_AFTER_MS + 60_000)),
        failureAlertedAt: null,
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });
    const notifications = t.app.get(NotificationsService);
    const spy = vi
      .spyOn(notifications, 'notifyUsers')
      .mockRejectedValueOnce(new Error('Push gateway down'));
    try {
      const jobRes = await runCalendarJob();
      expect(jobRes).toEqual({ synced: 0, failed: 1 });
      expect(spy).toHaveBeenCalledTimes(1);
      const afterErr = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedId } });
      expect(afterErr.lastError).toBe('The calendar link answered 504');
      expect(afterErr.failureAlertedAt).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('4. Pausing: pauses at 7 days, job skips paused while syncing others, Sync now unpauses on success, and PATCH resets and re-queues', async () => {
    const { listingId } = await seedListing('FH4A');
    const urlA = 'https://www.airbnb.com/calendar/ical/fh4-a.ics';
    const urlB = 'https://admin.booking.com/calendar/fh4-b.ics';
    setFailing(urlA, 'The calendar link answered 404');
    setOk(urlB);

    const feedAId = (
      await post(host, `/host/listings/${listingId}/calendar-feeds`, {
        channel: 'AIRBNB',
        url: urlA,
      })
    ).data.feed.id as string;
    const feedBId = (
      await post(host, `/host/listings/${listingId}/calendar-feeds`, {
        channel: 'BOOKING_COM',
        url: urlB,
      })
    ).data.feed.id as string;

    // Move feed A's failingSince back 7 days + 1 min -> next job failure sets pausedAt.
    await t.prisma.calendarFeed.update({
      where: { id: feedAId },
      data: {
        failingSince: new Date(Date.now() - (FEED_PAUSE_AFTER_MS + 60_000)),
        failureAlertedAt: new Date(Date.now() - FEED_PAUSE_AFTER_MS),
        nextSyncAt: new Date(Date.now() - 60_000),
      },
    });
    await runCalendarJob();
    const pausedFeed = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedAId } });
    expect(pausedFeed.pausedAt).not.toBeNull();

    // Job now skips feed A (fetch not called for urlA) while still syncing due feed B.
    fetchUrls = [];
    await t.prisma.calendarFeed.updateMany({
      where: { id: { in: [feedAId, feedBId] } },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    const jobRes = await runCalendarJob();
    expect(jobRes).toEqual({ synced: 1, failed: 0 });
    expect(fetchUrls).not.toContain(urlA);
    expect(fetchUrls).toContain(urlB);

    // "Sync now" on the paused feed fetches; failure keeps it paused.
    fetchUrls = [];
    const failSync = await post(host, `/host/calendar-feeds/${feedAId}/sync`, {}, 200);
    expect(fetchUrls).toContain(urlA);
    expect(failSync.data.sync.ok).toBe(false);
    expect(failSync.data.feed.pausedAt).not.toBeNull();

    // "Sync now" succeeding unpauses it, and the job takes it again.
    await t.prisma.rateLimitBucket.deleteMany({});
    setOk(urlA);
    const okSync = await post(host, `/host/calendar-feeds/${feedAId}/sync`, {}, 200);
    expect(okSync.data.sync.ok).toBe(true);
    expect(okSync.data.feed.pausedAt).toBeNull();
    expect(okSync.data.feed.failingSince).toBeNull();

    fetchUrls = [];
    await t.prisma.calendarFeed.update({
      where: { id: feedAId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();
    expect(fetchUrls).toContain(urlA);

    // Pause again, then PATCH (label change) clears pausedAt, failingSince, failureAlertedAt,
    // sets nextSyncAt to now, and next job run takes it.
    await t.prisma.calendarFeed.update({
      where: { id: feedAId },
      data: {
        failingSince: new Date(Date.now() - (FEED_PAUSE_AFTER_MS + 60_000)),
        failureAlertedAt: new Date(Date.now() - FEED_PAUSE_AFTER_MS),
        pausedAt: new Date(Date.now() - 60_000),
        nextSyncAt: new Date(Date.now() + 3600_000),
      },
    });
    await patch(host, `/host/calendar-feeds/${feedAId}`, { label: 'Fixed label' });
    const afterPatch = await t.prisma.calendarFeed.findUniqueOrThrow({ where: { id: feedAId } });
    expect(afterPatch.pausedAt).toBeNull();
    expect(afterPatch.failingSince).toBeNull();
    expect(afterPatch.failureAlertedAt).toBeNull();

    fetchUrls = [];
    await runCalendarJob();
    expect(fetchUrls).toContain(urlA);
  });

  it("6. Paused feeds never take the job's 50 places, so a due feed behind 50 of them still syncs", async () => {
    const { listingId } = await seedListing('FH6A');
    const okUrl = 'https://www.airbnb.com/calendar/ical/fh6-ok.ics';
    setOk(okUrl);
    const okFeedId = (
      await post(host, `/host/listings/${listingId}/calendar-feeds`, {
        channel: 'AIRBNB',
        url: okUrl,
      })
    ).data.feed.id as string;

    // 50 paused feeds that have been due for longer than the healthy one.
    const long = new Date(Date.now() - FEED_PAUSE_AFTER_MS - 3_600_000);
    await t.prisma.calendarFeed.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        orgId,
        listingId,
        channel: 'OTHER' as const,
        urlEnc: Buffer.from(`paused-${i}`),
        urlHost: 'example.com',
        failingSince: long,
        failureAlertedAt: long,
        pausedAt: long,
        nextSyncAt: long,
      })),
    });
    await t.prisma.calendarFeed.update({
      where: { id: okFeedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });

    fetchUrls = [];
    expect(await runCalendarJob()).toEqual({ synced: 1, failed: 0 });
    expect(fetchUrls).toEqual([okUrl]);
  });

  it('5. Feed list and "Needs you": list exposes failingSince/pausedAt; dashboard lists >=6h failing feeds in scope and drops them after recovery', async () => {
    const { propertyId: propA, listingId: listingA, title: titleA } = await seedListing('FH5A');
    const { propertyId: propB, listingId: listingB } = await seedListing('FH5B');

    const scopedMgr = await addMember(t, host, {
      email: 'fh5-mgr-a@example.invalid',
      phone: '+254700200010',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: scopedMgr.userId },
      data: { propertyIds: [propA] },
    });
    void propB;

    const urlLong = 'https://www.airbnb.com/calendar/ical/fh5-long.ics';
    const urlShort = 'https://admin.booking.com/calendar/fh5-short.ics';
    const urlOther = 'https://www.vrbo.com/calendar/fh5-other.ics';
    setFailing(urlLong, 'Long error');
    setFailing(urlShort, 'Short error');
    setFailing(urlOther, 'Other prop error');

    const longId = (
      await post(host, `/host/listings/${listingA}/calendar-feeds`, {
        channel: 'AIRBNB',
        label: 'Main Airbnb',
        url: urlLong,
      })
    ).data.feed.id as string;
    const shortId = (
      await post(host, `/host/listings/${listingA}/calendar-feeds`, {
        channel: 'BOOKING_COM',
        url: urlShort,
      })
    ).data.feed.id as string;
    const otherId = (
      await post(host, `/host/listings/${listingB}/calendar-feeds`, {
        channel: 'VRBO',
        url: urlOther,
      })
    ).data.feed.id as string;

    const sevenHoursAgo = new Date(Date.now() - 7 * 60 * 60 * 1000);
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const pausedTime = new Date(Date.now() - 60_000);

    await t.prisma.calendarFeed.update({
      where: { id: longId },
      data: { failingSince: sevenHoursAgo, pausedAt: pausedTime },
    });
    await t.prisma.calendarFeed.update({
      where: { id: shortId },
      data: { failingSince: twoHoursAgo },
    });
    await t.prisma.calendarFeed.update({
      where: { id: otherId },
      data: { failingSince: sevenHoursAgo },
    });

    // Feed list returns failingSince and pausedAt.
    const listRes = await get(host, `/host/listings/${listingA}/calendar-feeds`);
    const longRow = listRes.data.find((f: any) => f.id === longId);
    expect(longRow.failingSince).toBe(sevenHoursAgo.toISOString());
    expect(longRow.pausedAt).toBe(pausedTime.toISOString());

    // Scoped manager's dashboard includes only longId (>=6h on propA), not shortId (<6h) or otherId (propB).
    const dashRes = await get(scopedMgr, '/host/dashboard');
    expect(dashRes.data.failingFeeds).toEqual([
      {
        feedId: longId,
        listingId: listingA,
        listingTitle: titleA,
        channel: 'AIRBNB',
        label: 'Main Airbnb',
        failingSince: sevenHoursAgo.toISOString(),
        lastError: 'Long error',
        paused: true,
      },
    ]);

    // After a successful sync, the feed leaves failingFeeds.
    setOk(urlLong);
    await post(host, `/host/calendar-feeds/${longId}/sync`, {}, 200);
    const dashAfter = await get(scopedMgr, '/host/dashboard');
    expect(dashAfter.data.failingFeeds).toEqual([]);
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CALENDAR_FETCH_TRANSPORT,
  type CalendarFetchTransport,
  type SafeFetchCalendarRequest,
  type SafeFetchCalendarResult,
} from '../src/common/http/safe-fetch.js';
import { todayInNairobi } from '../src/modules/billing/billing-math.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { outbox } from '../src/modules/notifications/senders.js';
import { formatShortDayMonth } from '../src/modules/stays/rules/calendar-conflicts.js';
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
const JOB_SECRET = 'calendar-conflicts-test-secret-0123456789abcdef';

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

describe('Phase 20, slice 2 — Double-booking conflicts and per-channel export (e2e)', () => {
  let t: TestApp;
  let admin: Session;
  let host: Session;
  let orgId: string;
  let prevJobSecret: string | undefined;

  const TODAY = todayInNairobi();

  const fakeResponses = new Map<
    string,
    (req: SafeFetchCalendarRequest) => SafeFetchCalendarResult | Promise<SafeFetchCalendarResult>
  >();

  const fakeTransport: CalendarFetchTransport = {
    async fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult> {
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

  const smsTo = (phone: string) =>
    outbox.filter((m) => m.channel === 'sms' && m.to === phone).map((m) => m.text);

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
      title: `Listing ${code}`,
    };
  }

  async function createConfirmedStay(
    listingId: string,
    checkIn: string,
    checkOut: string,
    guest = { name: 'Amina Hassan', phone: '+254722111001' },
  ) {
    const res = await post(host, '/host/bookings', {
      listingId,
      checkIn,
      checkOut,
      guests: 2,
      guest,
    });
    return res.data as { id: string; code: string };
  }

  async function runCalendarJob() {
    const res = await t
      .http()
      .post('/api/v1/internal/jobs/calendar-sync')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data;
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
    outbox.length = 0;
    await resetDb(t.prisma);
    await createPlatformAdmin(t.prisma);
    admin = await login(t, 'admin@example.invalid');
    ({ orgId, owner: host } = await onboardOrg(t, admin, {
      name: 'Kilimani Stays',
      kind: 'HOST',
      ownerEmail: 'host-owner@example.invalid',
      ownerPhone: '+254700100001',
    }));
  });

  it('4. Flagging and alerts: flags overlap, notifies bookings:update staff on property via in-app + SMS, skips others, and repeats send nothing new', async () => {
    const { propertyId: propA, listingId: listingA, title: titleA } = await seedListing('C4A');
    const { propertyId: propB } = await seedListing('C4B');

    // Manager with bookings:update on propA -> should receive in-app + SMS.
    const managerA = await addMember(t, host, {
      email: 'mgr-a@example.invalid',
      phone: '+254700100002',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerA.userId },
      data: { propertyIds: [propA] },
    });
    // Viewer (ACCOUNTANT has bookings:view, not bookings:update) on propA -> should receive neither.
    const viewerA = await addMember(t, host, {
      email: 'viewer-a@example.invalid',
      phone: '+254700100003',
      role: 'ACCOUNTANT',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: viewerA.userId },
      data: { propertyIds: [propA] },
    });
    // Manager with bookings:update on propB only -> should receive neither.
    const managerB = await addMember(t, host, {
      email: 'mgr-b@example.invalid',
      phone: '+254700100004',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: managerB.userId },
      data: { propertyIds: [propB] },
    });

    const stayIn = addDays(TODAY, 10);
    const stayOut = addDays(TODAY, 14);
    const stay = await createConfirmedStay(listingA, stayIn, stayOut);

    // Event partially overlaps stay (extends past stayOut -> NOT an echo -> SMS sent).
    const evIn = addDays(TODAY, 12);
    const evOut = addDays(TODAY, 16);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c4.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c4-1', start: evIn, end: evOut, summary: 'Reserved' }]),
      etag: '"v1"',
      error: null,
    }));

    outbox.length = 0;
    const created = await post(host, `/host/listings/${listingA}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const feedId = created.data.feed.id as string;

    // Event has no block and is flagged with the stay.
    const ev = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId, uid: 'air-c4-1' },
    });
    expect(ev.bookingId).toBeNull();
    expect(ev.conflictBookingId).toBe(stay.id);
    expect(ev.conflictSince).not.toBeNull();
    expect(ev.conflictDismissedAt).toBeNull();

    // In-app notifications: owner + managerA get CALENDAR_CONFLICT; viewerA and managerB get none.
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    const ownerUser = await t.prisma.user.findFirstOrThrow({
      where: { email: 'host-owner@example.invalid' },
      select: { id: true },
    });
    const recipientIds = notices.map((n) => n.userId).sort((a, b) => a.localeCompare(b));
    expect(recipientIds).toEqual(
      [ownerUser.id, managerA.userId].sort((a, b) => a.localeCompare(b)),
    );
    expect(recipientIds).not.toContain(viewerA.userId);
    expect(recipientIds).not.toContain(managerB.userId);
    expect(notices[0]!.title).toBe(`Possible double booking · ${titleA}`);
    expect(notices[0]!.actionUrl).toBe(`/app/bookings/${stay.id}`);

    // SMS: exact text + type 'calendar_conflict' logged, sent to owner & managerA only.
    const expectedSms = `Kilimani Stays: possible double booking at ${titleA}. Airbnb has ${formatShortDayMonth(evIn)}-${formatShortDayMonth(evOut)}, overlapping booking ${stay.code}. Check it in KodiHQ.`;
    expect(smsTo('+254700100001')).toEqual([expectedSms]);
    expect(smsTo('+254700100002')).toEqual([expectedSms]);
    expect(smsTo('+254700100003')).toEqual([]);
    expect(smsTo('+254700100004')).toEqual([]);

    const smsLogs = await t.prisma.smsLog.findMany({
      where: { orgId, type: 'calendar_conflict' },
    });
    expect(smsLogs).toHaveLength(2);

    // Second sync (via job) sends nothing new.
    outbox.length = 0;
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();

    const noticesAfter = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    expect(noticesAfter).toHaveLength(2);
    expect(smsTo('+254700100001')).toEqual([]);
    expect(smsTo('+254700100002')).toEqual([]);
  });

  it('5. Echoes and non-conflicts: event inside stay skips SMS; HELD stay, host block and external block are not flagged', async () => {
    const { listingId, unitId } = await seedListing('C5A');

    // 1. Confirmed stay for echo check (event completely inside stay dates).
    const stayIn = addDays(TODAY, 5);
    const stayOut = addDays(TODAY, 10);
    const stay = await createConfirmedStay(listingId, stayIn, stayOut);

    // 2. HELD stay (direct create in DB).
    const heldIn = addDays(TODAY, 15);
    const heldOut = addDays(TODAY, 18);
    await t.prisma.booking.create({
      data: {
        orgId,
        code: 'B99001',
        kind: 'STAY',
        unitId,
        propertyId: (await t.prisma.listing.findUniqueOrThrow({ where: { id: listingId } }))
          .propertyId,
        listingId,
        checkIn: new Date(`${heldIn}T00:00:00Z`),
        checkOut: new Date(`${heldOut}T00:00:00Z`),
        guests: 1,
        status: 'HELD',
        source: 'SITE',
        total: 10000n,
        dueNow: 10000n,
        lines: [],
        rules: {},
      },
    });

    // 3. Host BLOCK.
    const blockIn = addDays(TODAY, 20);
    const blockOut = addDays(TODAY, 23);
    await post(host, '/host/blocks', {
      unitId,
      from: blockIn,
      to: blockOut,
    });

    // 4. Another feed's EXTERNAL block.
    const extIn = addDays(TODAY, 25);
    const extOut = addDays(TODAY, 28);
    const otherFeedUrl = 'https://admin.booking.com/calendar/c5-other.ics';
    fakeResponses.set(otherFeedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'bk-c5-1', start: extIn, end: extOut }]),
      etag: null,
      error: null,
    }));
    await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'BOOKING_COM',
      url: otherFeedUrl,
    });

    // Now add Airbnb feed with events overlapping all four.
    const airUrl = 'https://www.airbnb.com/calendar/ical/c5-air.ics';
    fakeResponses.set(airUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([
        // Inside stay (echo)
        { uid: 'air-echo', start: addDays(TODAY, 6), end: addDays(TODAY, 9) },
        // Overlaps HELD stay
        { uid: 'air-held', start: heldIn, end: addDays(heldOut, 1) },
        // Overlaps host BLOCK
        { uid: 'air-block', start: blockIn, end: addDays(blockOut, 1) },
        // Overlaps Booking.com EXTERNAL block
        { uid: 'air-ext', start: extIn, end: addDays(extOut, 1) },
      ]),
      etag: null,
      error: null,
    }));

    outbox.length = 0;
    const res = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: airUrl,
    });
    const airFeedId = res.data.feed.id as string;

    const events = await t.prisma.externalEvent.findMany({ where: { feedId: airFeedId } });
    const byUid = new Map(events.map((e) => [e.uid, e]));

    // Echo is flagged and sends in-app notice, but NO SMS.
    expect(byUid.get('air-echo')!.conflictBookingId).toBe(stay.id);
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    expect(notices).toHaveLength(1);
    expect(smsTo('+254700100001')).toEqual([]);

    // Non-conflicts are not flagged.
    expect(byUid.get('air-held')!.conflictBookingId).toBeNull();
    expect(byUid.get('air-block')!.conflictBookingId).toBeNull();
    expect(byUid.get('air-ext')!.conflictBookingId).toBeNull();
  });

  it('6. "Not a double booking": dismisses, audits into booking activity, stays dismissed on sync, re-flags on date change, and enforces 403/404/409', async () => {
    const { propertyId: propA, listingId: listingA } = await seedListing('C6A');
    const { propertyId: propB } = await seedListing('C6B');

    const viewer = await addMember(t, host, {
      email: 'c6-viewer@example.invalid',
      phone: '+254700100011',
      role: 'ACCOUNTANT',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: viewer.userId },
      data: { propertyIds: [propA] },
    });
    const otherPropMgr = await addMember(t, host, {
      email: 'c6-mgr-b@example.invalid',
      phone: '+254700100012',
      role: 'MANAGER',
    });
    await t.prisma.membership.updateMany({
      where: { orgId, userId: otherPropMgr.userId },
      data: { propertyIds: [propB] },
    });
    const { owner: otherOrgHost } = await onboardOrg(t, admin, {
      name: 'Other Host',
      kind: 'HOST',
      ownerEmail: 'c6-other-org@example.invalid',
      ownerPhone: '+254700100013',
    });

    const stayIn = addDays(TODAY, 10);
    const stayOut = addDays(TODAY, 14);
    const stay = await createConfirmedStay(listingA, stayIn, stayOut);

    let evIn = addDays(TODAY, 12);
    let evOut = addDays(TODAY, 16);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c6.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c6', start: evIn, end: evOut }]),
      etag: null,
      error: null,
    }));

    const created = await post(host, `/host/listings/${listingA}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const feedId = created.data.feed.id as string;
    const ev = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId, uid: 'air-c6' },
    });

    // Guard checks before dismissing: 403 without bookings:update, 404 for other property and other org.
    await post(viewer, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 403);
    await post(otherPropMgr, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 404);
    await post(otherOrgHost, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 404);

    // Dismiss -> 200.
    const dismissed = await post(host, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 200);
    expect(dismissed.data).toEqual({ ok: true });
    const ownerId = (
      await t.prisma.user.findFirstOrThrow({ where: { email: 'host-owner@example.invalid' } })
    ).id;
    expect(
      (await t.prisma.externalEvent.findUniqueOrThrow({ where: { id: ev.id } }))
        .conflictDismissedById,
    ).toBe(ownerId);

    // Repeat dismiss -> 409 NO_CONFLICT.
    const repeat = await post(host, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 409);
    expect(repeat.error?.code).toBe('NO_CONFLICT');

    // Audit recorded and shown in booking's activity.
    const bookingRes = await get(host, `/host/bookings/${stay.id}`);
    expect(
      bookingRes.data.activity.some((a: any) => a.action === 'calendar_conflict.dismiss'),
    ).toBe(true);

    // Next sync with unchanged dates stays dismissed and sends nothing new.
    outbox.length = 0;
    const noticeCountBefore = await t.prisma.userNotification.count({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();

    const evAfterSame = await t.prisma.externalEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(evAfterSame.conflictDismissedAt).not.toBeNull();
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_CONFLICT' } }),
    ).toBe(noticeCountBefore);
    expect(smsTo('+254700100001')).toEqual([]);

    // Channel moves the event's dates (still overlapping) -> re-flagged with a new alert.
    evIn = addDays(TODAY, 13);
    evOut = addDays(TODAY, 17);
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();

    const evAfterMove = await t.prisma.externalEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(evAfterMove.conflictBookingId).toBe(stay.id);
    expect(evAfterMove.conflictDismissedAt).toBeNull();
    expect(
      await t.prisma.userNotification.count({ where: { orgId, kind: 'CALENDAR_CONFLICT' } }),
    ).toBe(noticeCountBefore + 1);
    expect(smsTo('+254700100001')).toHaveLength(1);
  });

  it('7. Closing by itself: cancelling the stay hides calendarConflicts immediately; next sync creates the block, clears the conflict, and removes the need', async () => {
    const { listingId } = await seedListing('C7A');
    const stayIn = addDays(TODAY, 10);
    const stayOut = addDays(TODAY, 14);
    const stay = await createConfirmedStay(listingId, stayIn, stayOut);

    const evIn = addDays(TODAY, 12);
    const evOut = addDays(TODAY, 16);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c7.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c7', start: evIn, end: evOut }]),
      etag: null,
      error: null,
    }));

    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const feedId = created.data.feed.id as string;

    // Confirm need is present before cancel.
    const dashBefore = await get(host, '/host/dashboard');
    expect(dashBefore.data.needs.some((n: any) => n.kind === 'DOUBLE_BOOKING')).toBe(true);

    // Cancel the stay.
    await post(host, `/host/bookings/${stay.id}/cancel`, { reason: 'Guest cancelled' }, 200);

    // Plan review change 3: right after cancel, before next sync, calendarConflicts is already [].
    const bookingAfterCancel = await get(host, `/host/bookings/${stay.id}`);
    expect(bookingAfterCancel.data.calendarConflicts).toEqual([]);

    // Next sync blocks the dates, clears conflict fields, and removes the need.
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();

    const ev = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId, uid: 'air-c7' },
    });
    expect(ev.bookingId).not.toBeNull();
    expect(ev.conflictBookingId).toBeNull();
    expect(ev.conflictSince).toBeNull();

    const dashAfter = await get(host, '/host/dashboard');
    expect(dashAfter.data.needs.some((n: any) => n.kind === 'DOUBLE_BOOKING')).toBe(false);
  });

  it('8. A moved block: moving onto a stay cancels the old block with "Moved on the Airbnb calendar", flags the event and alerts', async () => {
    const { listingId } = await seedListing('C8A');
    const stayIn = addDays(TODAY, 20);
    const stayOut = addDays(TODAY, 24);
    const stay = await createConfirmedStay(listingId, stayIn, stayOut);

    let evIn = addDays(TODAY, 5);
    let evOut = addDays(TODAY, 8);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c8.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c8', start: evIn, end: evOut }]),
      etag: null,
      error: null,
    }));

    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const feedId = created.data.feed.id as string;
    const evBefore = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId, uid: 'air-c8' },
    });
    expect(evBefore.bookingId).not.toBeNull();
    const oldBlockId = evBefore.bookingId!;

    // Move the Airbnb event onto the stay's dates.
    outbox.length = 0;
    evIn = addDays(TODAY, 22);
    evOut = addDays(TODAY, 26);
    await t.prisma.calendarFeed.update({
      where: { id: feedId },
      data: { nextSyncAt: new Date(Date.now() - 60_000) },
    });
    await runCalendarJob();

    const oldBlock = await t.prisma.booking.findUniqueOrThrow({ where: { id: oldBlockId } });
    expect(oldBlock.status).toBe('CANCELLED');
    expect(oldBlock.cancelReason).toBe('Moved on the Airbnb calendar');

    const evAfter = await t.prisma.externalEvent.findUniqueOrThrow({ where: { id: evBefore.id } });
    expect(evAfter.bookingId).toBeNull();
    expect(evAfter.conflictBookingId).toBe(stay.id);

    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    expect(notices).toHaveLength(1);
    expect(smsTo('+254700100001')).toHaveLength(1);
  });

  it('9. Where it shows: dashboard lists DOUBLE_BOOKING first with channel and dates, booking lists calendarConflicts, and both disappear on dismiss', async () => {
    const { listingId, unitId, propertyId } = await seedListing('C9A');

    // Create an overdue CHECKED_IN stay on another unit so OVERDUE_CHECKOUT is also in needs.
    const listing2 = await post(host, '/host/listings', {
      propertyId,
      unitNumber: 'A2',
      title: 'Listing C9A-2',
      nightlyPrice: KES(7_000),
      maxGuests: 2,
      published: true,
    });
    await t.prisma.booking.create({
      data: {
        orgId,
        code: 'B99002',
        kind: 'STAY',
        unitId: listing2.data.unitId,
        propertyId,
        listingId: listing2.data.id,
        checkIn: new Date(`${addDays(TODAY, -5)}T00:00:00Z`),
        checkOut: new Date(`${addDays(TODAY, -1)}T00:00:00Z`),
        guests: 1,
        status: 'CHECKED_IN',
        source: 'HOST',
        total: 10000n,
        dueNow: 0n,
        lines: [],
        rules: {},
      },
    });
    void unitId;

    const stayIn = addDays(TODAY, 10);
    const stayOut = addDays(TODAY, 14);
    const stay = await createConfirmedStay(listingId, stayIn, stayOut);

    const evIn = addDays(TODAY, 12);
    const evOut = addDays(TODAY, 16);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c9.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c9', start: evIn, end: evOut }]),
      etag: null,
      error: null,
    }));
    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const ev = await t.prisma.externalEvent.findFirstOrThrow({
      where: { feedId: created.data.feed.id, uid: 'air-c9' },
    });

    const dash = await get(host, '/host/dashboard');
    expect(dash.data.needs.map((n: any) => n.kind)).toEqual(['DOUBLE_BOOKING', 'OVERDUE_CHECKOUT']);
    expect(dash.data.needs[0].conflict).toEqual({
      eventId: ev.id,
      channel: 'AIRBNB',
      checkIn: evIn,
      checkOut: evOut,
    });

    const booking = await get(host, `/host/bookings/${stay.id}`);
    expect(booking.data.calendarConflicts).toEqual([
      { id: ev.id, channel: 'AIRBNB', checkIn: evIn, checkOut: evOut },
    ]);

    // Dismiss -> both disappear.
    await post(host, `/host/calendar-conflicts/${ev.id}/dismiss`, {}, 200);

    const dashAfter = await get(host, '/host/dashboard');
    expect(dashAfter.data.needs.map((n: any) => n.kind)).toEqual(['OVERDUE_CHECKOUT']);

    const bookingAfter = await get(host, `/host/bookings/${stay.id}`);
    expect(bookingAfter.data.calendarConflicts).toEqual([]);
  });

  it('10. Export skip: omits skipped feed blocks, keeps stays/host blocks/other feeds, ignores bad/removed/other-listing skip, and keeps 404 on wrong token', async () => {
    const { listingId: listingA, unitId: unitA } = await seedListing('C10A');
    const { listingId: listingB } = await seedListing('C10B');

    // Stay on listing A.
    const stayIn = addDays(TODAY, 3);
    const stayOut = addDays(TODAY, 5);
    await createConfirmedStay(listingA, stayIn, stayOut);

    // Host block on listing A.
    const blockIn = addDays(TODAY, 7);
    const blockOut = addDays(TODAY, 9);
    await post(host, '/host/blocks', {
      unitId: unitA,
      from: blockIn,
      to: blockOut,
    });

    // Feed A (Airbnb) on listing A.
    const feedAIn = addDays(TODAY, 12);
    const feedAOut = addDays(TODAY, 14);
    const urlA = 'https://www.airbnb.com/calendar/ical/c10-a.ics';
    fakeResponses.set(urlA, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-10', start: feedAIn, end: feedAOut }]),
      etag: null,
      error: null,
    }));
    const feedAId = (
      await post(host, `/host/listings/${listingA}/calendar-feeds`, {
        channel: 'AIRBNB',
        url: urlA,
      })
    ).data.feed.id as string;

    // Feed B (Booking.com) on listing A.
    const feedBIn = addDays(TODAY, 17);
    const feedBOut = addDays(TODAY, 19);
    const urlB = 'https://admin.booking.com/calendar/c10-b.ics';
    fakeResponses.set(urlB, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'bk-10', start: feedBIn, end: feedBOut }]),
      etag: null,
      error: null,
    }));
    await post(host, `/host/listings/${listingA}/calendar-feeds`, {
      channel: 'BOOKING_COM',
      url: urlB,
    });

    // Feed C on listing B (another listing).
    const urlC = 'https://www.vrbo.com/calendar/c10-c.ics';
    fakeResponses.set(urlC, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([]),
      etag: null,
      error: null,
    }));
    const feedOtherListingId = (
      await post(host, `/host/listings/${listingB}/calendar-feeds`, {
        channel: 'VRBO',
        url: urlC,
      })
    ).data.feed.id as string;

    // Fetch listing A's export URL & extract path.
    const icalInfo = await get(host, `/host/listings/${listingA}/ical`);
    const exportPath = new URL(icalInfo.data.url).pathname;

    // ?skip=<feedA> omits feed A's block, keeps stay, host block and feed B's block.
    const skippedRes = await t.http().get(`${exportPath}?skip=${feedAId}`);
    expect(skippedRes.status).toBe(200);
    expect(skippedRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(stayIn)}`);
    expect(skippedRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(blockIn)}`);
    expect(skippedRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(feedBIn)}`);
    expect(skippedRes.text).not.toContain(`DTSTART;VALUE=DATE:${yyyymmdd(feedAIn)}`);

    // Non-UUID, missing/removed feed UUID, and another listing's feed UUID all return whole calendar.
    for (const badSkip of [
      'not-a-uuid',
      '00000000-0000-0000-0000-000000000000',
      feedOtherListingId,
    ]) {
      const fullRes = await t.http().get(`${exportPath}?skip=${badSkip}`);
      expect(fullRes.status).toBe(200);
      expect(fullRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(feedAIn)}`);
      expect(fullRes.text).toContain(`DTSTART;VALUE=DATE:${yyyymmdd(feedBIn)}`);
    }

    // Wrong token is still 404 even with a valid skip.
    const badTokenRes = await t
      .http()
      .get(`/api/v1/public/ical/${listingA}/wrong-token.ics?skip=${feedAId}`);
    expect(badTokenRes.status).toBe(404);
  });

  it('12. A stay confirmed after its hold is flagged and alerted once, and an echo beside a real conflict sends one text', async () => {
    const { listingId, unitId } = await seedListing('C12A');
    const listing = await t.prisma.listing.findUniqueOrThrow({ where: { id: listingId } });
    const heldIn = addDays(TODAY, 10);
    const heldOut = addDays(TODAY, 14);
    const held = await t.prisma.booking.create({
      data: {
        orgId,
        code: 'B99012',
        kind: 'STAY',
        unitId,
        propertyId: listing.propertyId,
        listingId,
        checkIn: new Date(`${heldIn}T00:00:00Z`),
        checkOut: new Date(`${heldOut}T00:00:00Z`),
        guests: 1,
        status: 'HELD',
        source: 'SITE',
        total: 10000n,
        dueNow: 10000n,
        lines: [],
        rules: {},
      },
    });
    const echoStay = await createConfirmedStay(listingId, addDays(TODAY, 20), addDays(TODAY, 25));

    const feedUrl = 'https://www.airbnb.com/calendar/ical/c12.ics';
    const events = [{ uid: 'air-c12-held', start: addDays(TODAY, 12), end: addDays(TODAY, 16) }];
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs(events),
      etag: null,
      error: null,
    }));
    outbox.length = 0;
    const created = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
      channel: 'AIRBNB',
      url: feedUrl,
    });
    const feedId = created.data.feed.id as string;
    const heldEvent = () =>
      t.prisma.externalEvent.findFirstOrThrow({ where: { feedId, uid: 'air-c12-held' } });
    expect((await heldEvent()).conflictBookingId).toBeNull();
    expect(smsTo('+254700100001')).toEqual([]);

    // The guest pays, and the channel echoes the other stay back: the next sync flags both, the
    // held event with unchanged dates, and texts only for the real conflict.
    await t.prisma.booking.update({ where: { id: held.id }, data: { status: 'CONFIRMED' } });
    events.push({ uid: 'air-c12-echo', start: addDays(TODAY, 21), end: addDays(TODAY, 24) });
    const sync = async () => {
      await t.prisma.calendarFeed.update({
        where: { id: feedId },
        data: { nextSyncAt: new Date(Date.now() - 60_000) },
      });
      await runCalendarJob();
    };
    outbox.length = 0;
    await sync();
    expect((await heldEvent()).conflictBookingId).toBe(held.id);
    expect(
      (await t.prisma.externalEvent.findFirstOrThrow({ where: { feedId, uid: 'air-c12-echo' } }))
        .conflictBookingId,
    ).toBe(echoStay.id);
    expect(smsTo('+254700100001')).toHaveLength(1);
    expect(smsTo('+254700100001')[0]).toContain('B99012');

    outbox.length = 0;
    await sync();
    expect(smsTo('+254700100001')).toEqual([]);
    const notices = await t.prisma.userNotification.findMany({
      where: { orgId, kind: 'CALENDAR_CONFLICT' },
    });
    expect(notices).toHaveLength(2);
  });

  it('11. Failed alerts: when SMS sending fails, the sync still succeeds and the conflict is still flagged', async () => {
    const { listingId } = await seedListing('C11A');
    const stayIn = addDays(TODAY, 10);
    const stayOut = addDays(TODAY, 14);
    const stay = await createConfirmedStay(listingId, stayIn, stayOut);

    const evIn = addDays(TODAY, 12);
    const evOut = addDays(TODAY, 16);
    const feedUrl = 'https://www.airbnb.com/calendar/ical/c11.ics';
    fakeResponses.set(feedUrl, () => ({
      ok: true,
      notModified: false,
      statusCode: 200,
      body: makeIcs([{ uid: 'air-c11', start: evIn, end: evOut }]),
      etag: null,
      error: null,
    }));

    const notifications = t.app.get(NotificationsService);
    const spy = vi
      .spyOn(notifications, 'sendSms')
      .mockRejectedValueOnce(new Error('No SMS route configured'));

    try {
      const res = await post(host, `/host/listings/${listingId}/calendar-feeds`, {
        channel: 'AIRBNB',
        url: feedUrl,
      });
      expect(res.data.sync.ok).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);

      const ev = await t.prisma.externalEvent.findFirstOrThrow({
        where: { feedId: res.data.feed.id, uid: 'air-c11' },
      });
      expect(ev.bookingId).toBeNull();
      expect(ev.conflictBookingId).toBe(stay.id);
    } finally {
      spy.mockRestore();
    }
  });
});

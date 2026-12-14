# Phase 20, slice 3: feed health

The third and last slice of Phase 20. Plan: `docs/plans/2026-12-13-phase-20-plan.md`; read
decision 7 first. Slices 1 and 2 (`docs/plans/2026-12-13-phase-20-slice-1-feeds-and-import.md`,
`docs/plans/2026-12-13-phase-20-slice-2-conflicts.md`) built the feeds, the sync, external
blocks and conflicts. Read their "Plan review changes" and "Fixed after review" too.

A feed that keeps failing is dangerous in a quiet way. The dates it blocked stay blocked, but
new bookings on Airbnb or Booking.com no longer reach KodiHQ, so a guest can book those dates
directly. Today a failing feed only shows its last error in red on the listing's page. This
slice:

- alerts staff once after 6 hours of failures;
- lists failing feeds under "Needs you";
- stops checking a feed after 7 days of failures, until someone fixes it.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-14)

### 1. The data

On **`CalendarFeed`**, add two nullable timestamps:

- `failureAlertedAt`: when the 6-hour notice was sent for the current run of failures;
- `pausedAt`: when the feed stopped being checked by the job.

`failingSince` already exists and marks the start of the current run of failures.

### 2. The rules

Put the thresholds and the decision in a small pure function, for example
`feedHealthStep({ failingSince, failureAlertedAt, pausedAt, now })` returning
`{ alert: boolean; pause: boolean }`, in a new
`backend/src/modules/stays/rules/calendar-feed-health.ts`:

- **`alert`:** `failingSince` is at least 6 hours before `now`, and `failureAlertedAt` is
  empty;
- **`pause`:** `failingSince` is at least 7 days before `now`, and `pausedAt` is empty.

Both are judged after the failure is recorded, so `failingSince` is the run's real start.

**After every failed sync** (`recordFailure`, whether from the job, "Sync now", a new feed or a
new link):

- **When `alert`:** claim the alert with an `updateMany` where `failureAlertedAt` is still
  empty, setting it to now. Send the notice (section 3) only if the claim updated a row, so two
  syncs at once can't send two.
- **When `pause`:** set `pausedAt` to now.

**After every successful sync** (a 200 that applied, or a 304): clear `failingSince`,
`failureAlertedAt` and `pausedAt` along with `lastError`. A later run of failures alerts
again.

**The job** (`syncDue`) skips paused feeds: `pausedAt: null` in the query that finds due feeds,
and in the claim.

**Resuming a paused feed:**

- **"Sync now"** works on a paused feed, as on any other. If it succeeds, the feed is
  unpaused. If it fails, the feed stays paused.
- **Saving the feed** (`PATCH /host/calendar-feeds/:id`, any change) is the host asking KodiHQ
  to try again from scratch. It clears `pausedAt`, `failingSince` and `failureAlertedAt`, and
  sets `nextSyncAt` to now so the next job run takes it. A new link already syncs at once, as
  in slice 1.

The pause has no alert of its own. By then the feed has been under "Needs you" for most of a
week and has sent the 6-hour notice.

### 3. The notice

- **Recipients:** `findStaffWithPermission(orgId, { permission: 'listings:update', propertyId
  })`, where `propertyId` is the listing's property. They're the staff who can fix a feed.
- **In-app and push**, through `notifyUsers`. There's no SMS.
  - `kind: 'CALENDAR_FEED_FAILING'`;
  - title "Calendar not syncing · {listing title}";
  - body "KodiHQ couldn't read the {Channel} calendar for 6 hours: {lastError}. New bookings
    there aren't blocking dates here.";
  - `actionUrl: '/app/listings/{listingId}'`.
- **Failures:** sent after the failure is saved. A failed notice is logged and never changes
  the sync's result.

### 4. The feed list and the listing page

- **`GET /host/listings/:id/calendar-feeds`** adds `pausedAt` (it already returns
  `failingSince`).
- **Each feed card** in `CalendarFeeds.tsx`:
  - while failing, shows "Failing since {time}" beside the red error;
  - when paused, shows: "KodiHQ stopped checking this calendar after 7 days of errors. Fix the
    link with Edit, or tap Sync now to try again.";
  - times use `formatDateTime()`.

### 5. "Needs you"

`GET /host/dashboard` adds **`failingFeeds`**: the feeds on the dashboard's listings that have
been failing for at least 6 hours, oldest `failingSince` first. Each has:

- `feedId`, `listingId`, `listingTitle`, `channel`, `label`;
- `failingSince`, `lastError`, `paused` (a boolean).

Feeds aren't bookings, so this is a separate list beside `needs` rather than a new need kind.

- Load the feeds in `host-dashboard.service.ts`, and pass them into `buildDashboard` as plain
  data, so the math stays pure. The 6-hour rule uses the same function or constant as
  section 2.
- On the web (`TodayPage.tsx`, with a pure helper in `dashboard.ts` like `needView`), failing
  feeds show in the "Needs you" card, after double bookings and before the other needs:
  - tone amber, or red when paused;
  - title "Calendar not syncing", or "Calendar paused" when paused;
  - detail "{Channel} calendar for {listing title} has failed since {time}: {lastError}";
  - action "Open listing", which goes to `/app/listings/{listingId}`.
- The count beside "Needs you" includes failing feeds, and "Nothing needs you right now" shows
  only when both lists are empty.

## Out of scope

- **SMS for failing feeds.** The in-app notice and "Needs you" are enough. A failing feed
  doesn't double-book anyone by itself.
- **A notice when a feed is paused.**
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - where the rules run after a failure and after a success, and how the alert is claimed;
   - the job's query and claim changes;
   - what `PATCH` changes;
   - the dashboard changes;
   - the web components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once. Run it in the day: between midnight and 03:00 Nairobi time some older tests
   fail because the Nairobi date is ahead of UTC.
6. **Make no real network calls.** Feeds come from the fake transport, as in
   `stays-calendar-feeds.e2e-spec.ts`.
7. **CI has no `backend/.env`.** Don't rely on anything only `.env` sets; set what a test needs
   in the test.
8. Don't touch `hodi_app/` or `mobile/`.
9. Don't run Prettier on frontend files.
10. Web tests are `.test.ts` files rendered with `renderToStaticMarkup`, as
    `frontend/src/features/stays/calendarConflicts.test.ts` does (Node environment, no jsdom).
11. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The sync and failures:** `syncFeedById`, `recordFailure`, `syncDue`, `update` and
  `syncNow` in `backend/src/modules/stays/ical/calendar-feeds.service.ts`.
- **Notices:** `findStaffWithPermission` and `notifyUsers` in
  `backend/src/modules/notifications/notifications.service.ts`. Slice 2's
  `sendConflictAlerts` in the same service file is the nearest example.
- **"Needs you":** `dashboard-math.ts` and `host-dashboard.service.ts`; on the web,
  `dashboard.ts` (`needView`) and `TodayPage.tsx` (`TodayNeedItem`).
- **The feeds section:** `frontend/src/features/stays/CalendarFeeds.tsx` (`CalendarFeedsView`).

## Tests that must exist

**Unit**
1. **`feedHealthStep()`:**
   - neither under 6 hours;
   - `alert` at exactly 6 hours, and not again once `failureAlertedAt` is set;
   - `pause` at exactly 7 days, and not again once `pausedAt` is set;
   - nothing with no `failingSince`.
2. **The dashboard** (`dashboard-math.spec.ts`): `failingFeeds` lists only feeds failing for at
   least 6 hours, oldest first, with `paused` set.

**E2E** (a new `backend/test/stays-calendar-feed-health.e2e-spec.ts`, with the fake fetch;
move `failingSince` back in the database rather than waiting)
3. **The 6-hour notice:**
   - failures under 6 hours send nothing;
   - the first failure at 6 hours sends one notice (kind, title, body and link) to staff with
     `listings:update` on the property, and not to staff without the permission or the
     property;
   - later failures send nothing more;
   - a success clears `failingSince` and `failureAlertedAt`, and a new run of failures alerts
     again after 6 hours;
   - two failing syncs of one feed at once send one notice;
   - a failed notice doesn't change the sync's result.
4. **Pausing:**
   - a failure at 7 days sets `pausedAt`;
   - the job then skips the feed (the fake fetch isn't called for it), while other due feeds
     still sync;
   - "Sync now" on the paused feed fetches. A failure keeps it paused, and a success unpauses
     it, after which the job takes it again;
   - saving the feed (a label change) clears `pausedAt`, `failingSince` and
     `failureAlertedAt`, and the next job run takes it.
5. **The feed list and "Needs you":**
   - the feed list returns `failingSince` and `pausedAt`;
   - `GET /host/dashboard`'s `failingFeeds` lists a feed failing for 6 hours with its details,
     but not one failing for less, nor one on a property out of the caller's scope;
   - a feed leaves the list after a success.

**Web**
6. **The feed card:** "Failing since …" while failing, and the paused text when paused.
7. **"Needs you":** a failing feed and a paused feed, each with its title, detail and
   "Open listing". The count includes failing feeds, and "Nothing needs you right now" doesn't
   show while one is failing.

## Plan review changes (added at plan review)

1. **Keep `buildDashboard` pure.** The plan adds an optional `now` that defaults to
   `new Date()` inside the math, which makes the result depend on the clock. Make `now` a
   required field of `DashInput`, passed by `host-dashboard.service.ts`, and add it to the
   spec's `base()` helper (that one-line helper edit is fine).
2. **Make the two-at-once test really concurrent.** Two "Sync now" calls can't run together:
   the second gets 429 from the once-a-minute limit. Use a barrier fake that makes both
   fetches fail together, as slice 1's e2e test 6 does, and start the two syncs with the job
   and "Sync now" (or two direct `syncFeedById` calls). Then both reach `recordFailure` at the
   same time, and exactly one notice is sent.
3. **Test both success paths.** The 304 path and the 200 path each write their own update.
   E2e test 3 or 4 checks that a 304 also clears `failingSince`, `failureAlertedAt` and
   `pausedAt`, not only a full calendar.

## Progress

Built on 2026-12-14 with all three plan review changes applied.

### What was built
- **Schema & migration:** Added `failureAlertedAt` and `pausedAt` to `CalendarFeed` (`calendar_feeds`) in `backend/prisma/schema.prisma`, with additive migration `backend/prisma/migrations/20270216090000_stays_calendar_feed_health/migration.sql` (applied to `hodi_dev` and `hodi_test`; `prisma migrate diff` confirmed zero diff on `calendar_feeds`).
- **Pure feed-health rules:** Added `backend/src/modules/stays/rules/calendar-feed-health.ts` (`FEED_ALERT_AFTER_MS`, `FEED_PAUSE_AFTER_MS`, `isFeedFailingForAlert`, `feedHealthStep`).
- **Sync, alerts, pause & resume (`backend/src/modules/stays/ical/calendar-feeds.service.ts`):**
  - `recordFailure` evaluates `feedHealthStep` after computing `failingSince`, sets `pausedAt` at 7 days, atomically claims `failureAlertedAt` via `updateMany({ where: { id: feedId, failureAlertedAt: null }, data: { failureAlertedAt: now } })`, and after commit sends `CALENDAR_FEED_FAILING` (in-app/push only, no SMS) to `findStaffWithPermission(orgId, { permission: 'listings:update', propertyId })`, catching and logging any alert error without affecting the sync outcome.
  - Both the `304 Not Modified` and `200` apply-transaction success paths in `syncFeedById` clear `failingSince`, `failureAlertedAt`, and `pausedAt` alongside `lastError`.
  - `syncDue` filters `pausedAt: null` in both the due-feeds `findMany` and the atomic claim `updateMany`.
  - `update` (`PATCH /host/calendar-feeds/:id`) clears `pausedAt`, `failingSince`, and `failureAlertedAt` and sets `nextSyncAt` to `now` on any save.
  - `CalendarFeedView` / `toView` includes `pausedAt`.
- **Dashboard (`backend/src/modules/stays/dashboard/`):**
  - Made `now: Date` a required field on `DashInput` (plan review change 1), added `DashFeed` / `FailingFeedRow`, and returned `failingFeeds` filtered by `isFeedFailingForAlert` on visible listings, sorted oldest `failingSince` first with `paused` boolean.
  - `HostDashboardService.get` loads failing feeds for the scoped listings and passes `feeds` and `now` into `buildDashboard`.
- **Web UI (`frontend/src/features/stays/`):**
  - Added `pausedAt` to `CalendarFeed` in `types.ts`.
  - Updated `CalendarFeeds.tsx` to display `Failing since {formatDateTime(f.failingSince)}` beside the red error and the exact 7-day paused notice when `pausedAt` is set.
  - Added `DashFailingFeed` and `failingFeedView` in `dashboard.ts` (amber / `"Calendar not syncing"`, red / `"Calendar paused"`, exact detail with `formatDateTime`, `"Open listing"` → `/app/listings/{listingId}`).
  - Added `TodayNeedsCard` in `TodayPage.tsx`, placing failing feeds after double bookings and before other needs, counting both lists in the badge, and showing `"Nothing needs you right now."` only when both lists are empty.
- **Tests:**
  - Backend unit (1–2): `backend/src/modules/stays/rules/calendar-feed-health.spec.ts` and additions to `backend/src/modules/stays/dashboard/dashboard-math.spec.ts` (plus `now: NOW` in `base()`).
  - Backend E2E (3–5): `backend/test/stays-calendar-feed-health.e2e-spec.ts` (including barrier-synchronized concurrent job + "Sync now" failure test and 304 recovery clearing `failingSince`, `failureAlertedAt`, and `pausedAt`).
  - Web unit (6–7): `frontend/src/features/stays/calendarFeedHealth.test.ts` (plus `pausedAt: null` on existing `CalendarFeed` fixtures in `calendarFeeds.test.ts` and `calendarConflicts.test.ts`).

### What wasn't built / differences
- Nothing omitted; everything in the brief and plan review changes was built as specified.

### Checks run
- `backend`: `npx prisma migrate deploy` (`hodi_dev` and `hodi_test`), `npx prisma generate`, `npx prisma migrate diff` (zero diff on `calendar_feeds`), `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npx prettier --check "src/**/*.ts" "test/**/*.ts"`, `npm test` (119 files / 720 tests passed), `npm run build`, and full `npm run test:e2e` (109 files / 824 tests passed, single daytime run).
- `frontend`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (110 files / 970 tests passed), `npm run build`.

### Fixed after review (Claude)

Claude's review ran the full checks and mutation-tested the new code: 30 mutants in the health
rules, the failure and success paths, the job, `PATCH`, the dashboard and the web. The tests
Antigravity wrote killed 28 of them. No bugs were found.

Test added for a mutant that survived:

- **E2e test 6:** a due feed queued behind 50 paused feeds still syncs. The job's query has to
  leave paused feeds out, not just its claim. A paused feed's `nextSyncAt` never moves, so it
  stays at the front of the queue. Without the filter, 50 paused feeds anywhere on the platform
  would fill every run's 50 places and stop all calendars from syncing.

Accepted survivor: the `pausedAt: null` in the job's claim. The query already leaves paused
feeds out, so the claim's check only matters when a feed is paused between the two, and then
the cost is one extra sync.

Each full check had one e2e failure in a file this slice doesn't touch:
`public-api-applicants-remittances.e2e-spec.ts` in the first run (5 of 5 passes on its own),
and `waitlist-embed-reports.e2e-spec.ts` in the last, after the machine slept mid-test (3 of 3
passes on its own). Everything else passed: 720 unit, 824 e2e and 970 web tests.

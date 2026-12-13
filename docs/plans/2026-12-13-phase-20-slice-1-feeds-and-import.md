# Phase 20, slice 1: calendar feeds and import

The first slice of Phase 20. Plan: `docs/plans/2026-12-13-phase-20-plan.md`. Read its
"Already built", "What the channels send" and decisions first, especially 1, 2, 3, 6 and 8.

A host pastes their Airbnb or Booking.com calendar link into a listing. KodiHQ fetches it
every 15 minutes (or at once with "Sync now") and blocks those dates, so no one can book them
directly on the host's site. Changed events move their block, and removed events free the
dates. Conflicts with a guest's stay and feed health alerts are slices 2 and 3; in this slice
an event that overlaps any existing booking or block is just kept without a block.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-13)

### 1. The data

**`CalendarFeed`** (table `calendar_feeds`):

- `orgId`, `listingId`, `channel` (a new enum `CalendarChannel`: `AIRBNB`, `BOOKING_COM`,
  `VRBO`, `OTHER`), `label` (optional, up to 60 characters);
- `urlEnc` (the link, encrypted with `FieldCipher`) and `urlHost` (its domain, for display);
- `etag`, `lastSyncAt` (the last successful sync), `lastAttemptAt`, `lastError` (up to 500
  characters), `failingSince`, `eventCount`, `skippedCount`;
- `nextSyncAt` (when the job should next take it), `createdAt`, `updatedAt`.

The listing foreign key is `ON DELETE CASCADE`, with an index on `nextSyncAt`.

**`ExternalEvent`** (table `external_events`):

- `orgId`, `feedId`, `uid`, `checkIn` and `checkOut` (dates), `summary` (up to 200
  characters), `bookingId` (nullable, unique), `createdAt`, `updatedAt`;
- unique on (`feedId`, `uid`). The feed foreign key is `ON DELETE CASCADE`, and the booking
  foreign key is `ON DELETE SET NULL`.

Add both models to `ORG_SCOPED_MODELS`.

**Enums:** `BookingKind` gets `EXTERNAL` and `BookingSource` gets `CHANNEL`.

### 2. Managing feeds

All routes call `assertHostOrg()` and find the listing through `propertyScope()` (404
otherwise).

- `GET /host/listings/:id/calendar-feeds` (`listings:view`) lists the feeds with channel,
  label, `urlHost`, `lastSyncAt`, `lastAttemptAt`, `lastError`, `eventCount`,
  `skippedCount`. It never returns the link.
- `POST /host/listings/:id/calendar-feeds` (`listings:update`), with `{ channel, url, label }`:
  - the link must pass the URL checks (section 3) with feed wording, e.g. "Calendar link must
    use https://";
  - at most 5 feeds per listing (409 `TOO_MANY_FEEDS`), and the same link twice on one listing
    is a 409 `FEED_EXISTS` (compare the normalised link before encrypting);
  - audited as `calendar_feed.create` with the channel, label and domain, never the link;
  - after saving it syncs the feed once, and returns the feed with that sync's result. A
    failed first sync still saves the feed, with `lastError` set.
- `PATCH /host/calendar-feeds/:id` (`listings:update`) changes the label, channel or link. A
  new link is checked, clears `etag` and syncs at once. Audited as `calendar_feed.update`.
- `DELETE /host/calendar-feeds/:id` (`listings:update`) removes the feed, its events and its
  blocks (blocks are cancelled, not deleted, as in section 4). Audited as
  `calendar_feed.delete`.
- `POST /host/calendar-feeds/:id/sync` (`listings:update`) syncs at once and returns the
  result. At most once a minute per feed: 429 `RATE_LIMITED` through `RateLimitService`
  (`calendar-sync:feed:{id}`).

### 3. Fetching safely

Add a GET fetch beside the webhook sender (for example `safe-fetch.ts` in
`backend/src/common/http/`), reusing `isBlockedAddress()`, the pinned lookup and the checks in
`assertWebhookUrl()` (factor out what both need rather than copying it):

- HTTPS on port 443 only, no username or password, a public domain name (no IP addresses,
  localhost or internal domains), and at most 2,048 characters;
- every resolved address checked, with the connection pinned to the checked address;
- up to 3 redirects, each `Location` checked again by the same rules. A fourth redirect, or
  one to a link that fails the checks, fails the sync;
- a 15-second deadline for the whole fetch, redirects included, and at most 2 MB read (the
  sync fails beyond that);
- headers: `User-Agent: KodiHQ-Calendar/1`, `Accept: text/calendar, */*`, and
  `If-None-Match` when the feed has an `etag`. No cookies, credentials or other headers;
- a 304 is a successful sync with no changes. Any other non-2xx status fails the sync with
  "The calendar link answered {status}".

Errors saved on the feed must not name the address a domain resolved to, as the webhook code
already avoids.

### 4. Syncing a feed

A pure parser, `parseIcsEvents(text, today)` in `backend/src/modules/stays/rules/ical.ts`,
follows decision 8 of the plan. It returns `{ events: [{ uid, checkIn, checkOut, summary }],
skipped }`, or throws for something that isn't a calendar (no `BEGIN:VCALENDAR`) or has more
than 2,000 events. A `UID` that appears twice keeps the first.

Each sync of one feed, in one transaction per feed:

- **A new `UID`** creates an `ExternalEvent` and, when its dates are free for the unit, an
  external block. The block is a `Booking` with:
  - `kind: 'EXTERNAL'`, `status: 'CONFIRMED'`, `source: 'CHANNEL'`, `guests: 0`, zero money,
    empty `lines` and `rules`;
  - `hostNote` set to the channel name and summary, e.g. "Airbnb: Reserved";
  - a code from the usual sequence.

  When the dates aren't free (the overlap constraint refuses it), keep the event with
  `bookingId: null` and carry on. Use a savepoint or a pre-check, so one overlap doesn't undo
  the rest of the sync.
- **Changed dates** on a known `UID` move its block. If the new dates aren't free, cancel the
  block and keep the event without one. An event without a block tries again on each sync.
- **A `UID` gone from the feed** deletes the event and cancels its block (`status:
  'CANCELLED'`, `cancelledAt`, `cancelledBy: 'SYSTEM'`, `cancelReason: "Removed from the
  {channel} calendar"`).
- **The feed row records** `lastSyncAt`, `lastAttemptAt`, `etag`, `eventCount`,
  `skippedCount`, and clears `lastError` and `failingSince`.
- **A failed sync** changes no events or blocks. It sets `lastAttemptAt`, `lastError`, and
  `failingSince` if it's empty.
- **`nextSyncAt`** moves to 15 minutes after the attempt, whether it worked or not.

No audit entry for each block, since there could be thousands. One `calendar_feed.sync` audit
entry per manual sync is enough; the job doesn't audit.

### 5. The job

`POST /internal/jobs/calendar-sync` (`JobsGuard`), added to `infra/vm/cron/crontab` every 5
minutes and to `infra/gcp/README.md`'s schedule:

- it takes up to 50 feeds with `nextSyncAt <= now`, oldest first, across organisations
  (`withoutOrgScope()`, then each feed inside `runWithContext(emptyContext({ orgId }))`);
- it claims each with an `updateMany` where `nextSyncAt` still matches, moving it 15 minutes
  on, so two runs never sync the same feed;
- feeds sync one at a time, and one feed's failure never stops the others;
- it returns `{ synced, failed }`.

### 6. Blocks elsewhere

- `BookingsService.unblock` already only finds `BLOCK`s, so external blocks can't be removed
  there. Check every other place that branches on `kind` (backend and web), so an external
  block is treated as a host block, except that it can't be changed or removed in the app.
- **The export** (`GET /public/ical/...`) includes external blocks like any other block.
- **The calendar API and page** show an external block with its channel name ("Airbnb") and
  summary, with no remove action.
- **The bookings list** leaves out external blocks, as it leaves out host blocks today (check
  it does).

### 7. The web

On the listing page (`ListingEditorPage.tsx`), under the existing `CalendarExport`, add a
"Calendars from other sites" section:

- each feed shows its channel, label and domain, "Last synced {time}" or "Not synced yet",
  "{n} dates blocked" from `eventCount`, and the last error in red when the last attempt
  failed;
- "Add a calendar" (with `listings:update`) asks for the channel, the link and a label. The
  help text: "Paste the calendar (iCal) link from Airbnb, Booking.com or another site. KodiHQ
  checks it every 15 minutes and blocks those dates here.";
- each feed has "Sync now", "Edit" and "Remove", with `listings:update`. "Remove" confirms:
  "Remove this calendar? Dates it blocked will be free to book here.";
- times are shown with `formatDateTime()` (Nairobi time).

## Out of scope

- **Conflict alerts, "Not a double booking", "Needs you" and the link per channel:** slice 2.
- **Failure alerts and pausing failed feeds:** slice 3.
- **Two-way channel APIs, prices and guest details from channels.**
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - every new or changed route with its guard;
   - how the safe fetch reuses the webhook code, and how redirects are checked;
   - how a sync applies changes and handles an overlap without undoing the rest;
   - how the job claims feeds;
   - every place that branches on `BookingKind` and what you'll change there;
   - the web components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once. Run it in the day: between midnight and 03:00 Nairobi time some older tests
   fail because the Nairobi date is ahead of UTC.
6. **Make no real network calls.** Tests fetch feeds through a fake transport or a local
   HTTPS server, as `safe-webhook-request.spec.ts` does.
7. **CI has no `backend/.env`.** Don't rely on anything only `.env` sets; set what a test needs
   in the test, as the M-Pesa hook tests set `MPESA_CALLBACK_IPS`.
8. Don't touch `hodi_app/` or `mobile/`.
9. Don't run Prettier on frontend files.
10. Web tests are `.test.ts` files rendered with `renderToStaticMarkup`, as
    `frontend/src/features/stays/ratingsAndReports.test.ts` does (Node environment, no jsdom).
11. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The export and its token check:** `public-site.service.ts` (search `icalToken`),
  `frontend/src/features/stays/CalendarExport.tsx`.
- **Blocks:** `BookingsService.block` / `unblock` / `calendar` in
  `backend/src/modules/stays/bookings/bookings.service.ts`; `CalendarPage.tsx` on the web.
- **The overlap constraint:** `bookings_no_overlap` in
  `backend/prisma/migrations/20261106100000_hosts_short_stays/migration.sql`.
- **Outgoing request safeguards:** `backend/src/common/http/safe-webhook-request.ts` and its
  spec (local HTTPS server, `lookupAll` override).
- **Jobs:** `JobsGuard` (`backend/src/modules/jobs/job-auth.ts`), and
  `accounting-sync-jobs.controller.ts` as a 5-minute job; `infra/vm/cron/crontab`.
- **Encryption:** `FieldCipher` (`backend/src/common/crypto/field-cipher.ts`).
- **Rate limits:** `RateLimitService` (`backend/src/common/rate-limit/`).
- **Org scoping:** `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.

## Tests that must exist

**Unit**
1. **`parseIcsEvents()`:**
   - folded lines;
   - `VALUE=DATE` and date-time starts (a late-evening UTC time lands on the next Nairobi
     day);
   - a missing `DTEND` means one night;
   - skips for past, more than 2 years ahead, `RRULE`, and no `UID`;
   - a repeated `UID` keeps the first;
   - an Airbnb-style and a Booking.com-style sample;
   - throws for non-calendar text and for more than 2,000 events.
2. **The fetch checks:**
   - refused: `http://`, a port, credentials, an IP address, `localhost`, an internal
     domain, and a domain resolving to a private address;
   - a redirect to a private address and a fourth redirect fail;
   - over 2 MB fails;
   - a 304 counts as no change;
   - only the allowed headers are sent.

**E2E** (`backend/test/stays-calendar-feeds.e2e-spec.ts`, with a fake fetch)
3. **Managing feeds:**
   - create, list, edit and remove with `listings:update`, each audited without the link;
   - the list never contains the link;
   - 403 without the permission; 404 for another organisation's listing and one out of
     scope;
   - 422 for a bad link; 409 `FEED_EXISTS` and `TOO_MANY_FEEDS`;
   - an agency gets 409 `HOST_ONLY`;
   - a first sync that fails still saves the feed with its error.
4. **Syncing:**
   - new events make `EXTERNAL` blocks, and a direct booking on those dates on the site is
     refused;
   - changed dates move the block, and a removed `UID` cancels it and frees the dates;
   - an event overlapping a guest's stay or a host block is kept with no block, and gets one
     once the stay is cancelled;
   - a failed fetch or bad calendar changes nothing and records the error; a 304 changes
     nothing and counts as a sync;
   - removing the feed cancels its blocks.
5. **Rules around blocks:**
   - `unblock` on an external block is a 404;
   - the export includes external blocks;
   - the calendar shows them with the channel name;
   - the bookings list leaves them out.
6. **The job and "Sync now":**
   - the job syncs only due feeds, at most 50, and moves `nextSyncAt`;
   - two runs at once sync each feed once;
   - one failing feed doesn't stop the others;
   - "Sync now" a second time within a minute is a 429.

**Web**
7. **The feeds section:** the help text, a synced feed's details, a failed feed's error, and
   "Add a calendar", "Sync now", "Edit" and "Remove" only with `listings:update`.
8. **The calendar:** an external block shows its channel name and no remove action.

## Plan review changes (added at plan review)

1. **One feed syncs one at a time.** The job claims feeds, but "Sync now", a new link, and the
   job can still sync the same feed at once. Two syncs would both insert the same `UID` and
   one would fail with a spurious `lastError`.
   - Fetch outside the database transaction (it can take 15 seconds).
   - Start the apply transaction by locking the feed row (`SELECT … FOR UPDATE` on
     `calendar_feeds`), then re-read the feed's events, so a second sync applies after the
     first and changes nothing.
   - E2e test 6 runs two syncs of one feed at once: one set of events and blocks, and no
     error recorded.
2. **Give the apply transaction an explicit timeout.** Prisma's interactive transactions
   default to 5 seconds, and a 2,000-event feed with a savepoint per block can run longer.
   Set `timeout` (and `maxWait`) as `ledger-sync.service.ts` does with
   `REFRESH_TX_TIMEOUT_MS`, e.g. 60 seconds. E2e test 4 syncs a feed of 2,000 events.
3. **Follow the existing savepoint pattern** in `stay-payments.service.ts`
   (`sp_booking_reconfirm`) for `tryWriteBlock`. E2e test 4 checks that in one sync, an event
   that overlaps a stay is kept without a block while the other events in the same feed still
   get theirs.
4. **Past events are left alone.**
   - The parser skips events with `checkOut <= today`, since they have no nights left.
   - A `UID` that leaves the feed after its stay is over (`checkOut <= today`) must not cancel
     its block. Channels drop past reservations from their feeds, and cancelling those blocks
     would take the nights out of past occupancy reports. Delete the `ExternalEvent` row and
     leave the block as it is.
   - Only events with nights still to come cancel their block when they go.
   - E2e test 4 checks a past event leaving the feed keeps its block `CONFIRMED`.

## Progress

**Built (2026-12-13):**
- **Schema & migrations:** added `BookingKind.EXTERNAL`, `BookingSource.CHANNEL`, `CalendarChannel` enum (`AIRBNB`, `BOOKING_COM`, `VRBO`, `OTHER`), `CalendarFeed` (`calendar_feeds`, `ON DELETE CASCADE` on `listingId`, index on `nextSyncAt`), and `ExternalEvent` (`external_events`, unique `("feedId", "uid")`, unique `"bookingId"`, `ON DELETE CASCADE` on `feedId`, `ON DELETE SET NULL` on `bookingId`) in `backend/prisma/schema.prisma`, `backend/prisma/migrations/20270214090000_stays_calendar_feeds_enums/migration.sql`, and `backend/prisma/migrations/20270214090100_stays_calendar_feeds/migration.sql` (applied to `hodi_dev` and `hodi_test`). Added `'CalendarFeed'` and `'ExternalEvent'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
- **Safe URL & fetch:**
  - Factored shared `isBlockedAddress()`, `assertSafeUrl()`, `WebhookBlockedAddressError`, and `createPinnedLookup()` into `backend/src/common/http/safe-url.ts` and reused/re-exported them from `safe-webhook-request.ts`.
  - Added `backend/src/common/http/safe-fetch.ts` (`safeFetchCalendar`, `assertCalendarUrl`, `CALENDAR_FETCH_TRANSPORT` DI token): HTTPS on port 443, public domain, DNS-pinned every hop, up to 3 redirects each re-validated, 15s total deadline, 2 MB cap, strict headers (`User-Agent: KodiHQ-Calendar/1`, `Accept: text/calendar, */*`, `If-None-Match`), 304 no-change support, and no resolved IPs in errors.
- **Pure iCal parser (`backend/src/modules/stays/rules/ical.ts`):** `parseIcsEvents(text, today)` unfolds lines, parses `VALUE=DATE` and UTC/local date-times (UTC shifted to Africa/Nairobi), treats missing `DTEND` as 1 night, skips `checkOut <= today`, `checkIn > today + 2 years`, `RRULE`, missing `UID`, and invalid dates, keeps first duplicate `UID`, and throws for missing `BEGIN:VCALENDAR` or > 2,000 events.
- **Calendar feeds, sync & job (`backend/src/modules/stays/ical/calendar-feeds.*`):**
  - `GET /host/listings/:id/calendar-feeds` (`listings:view`) and `POST /host/listings/:id/calendar-feeds` (`listings:update`): encrypted URL (`FieldCipher`), 5-feed cap (`TOO_MANY_FEEDS`), duplicate check (`FEED_EXISTS`), audited without link, immediate first sync (still saves feed with `lastError` on failure).
  - `PATCH /host/calendar-feeds/:id`, `DELETE /host/calendar-feeds/:id` (cancels active `EXTERNAL` blocks), `POST /host/calendar-feeds/:id/sync` (1/min per feed via `RateLimitService`, audited `calendar_feed.sync`).
  - Sync engine fetches & parses outside the DB transaction, locks `calendar_feeds` row (`SELECT ... FOR UPDATE`) inside a 60s timeout/maxWait transaction, uses `SAVEPOINT sp_cal_block` (matching `sp_booking_reconfirm`) so overlaps never undo other events, and leaves past blocks (`checkOut <= today`) `CONFIRMED` when their `UID` leaves the feed while cancelling future ones.
  - `POST /internal/jobs/calendar-sync` (`JobsGuard`) claims up to 50 due feeds atomically via `updateMany` on `nextSyncAt` and syncs one at a time; scheduled every 5 minutes in `infra/vm/cron/crontab` and `infra/gcp/README.md`.
- **`BookingKind` & `BookingSource` updates:** widened `ical.ts`, `dashboard-math.ts`, `host-reports.service.ts` (external blocks treated like host blocks in export and occupancy), `bookings.service.ts` (`calendar` returns `channel` on external blocks; `unblock` stays `BLOCK`-only; `list` stays `STAY`-only), and `public-api.dto.ts` (`source` widened to include `'CHANNEL'`).
- **Web:**
  - `frontend/src/features/stays/CalendarFeeds.tsx` + `ListingEditorPage.tsx`: "Calendars from other sites" section under `CalendarExport` with add/edit/remove/sync-now gated on `listings:update`, `formatDateTime()`, event count, and red error display.
  - `frontend/src/features/stays/CalendarPage.tsx` + `types.ts`: `CalendarBar` renders `EXTERNAL` blocks with channel name & summary and no remove action.
- **Tests:**
  - Unit 1: `backend/src/modules/stays/rules/ical.spec.ts`
  - Unit 2: `backend/src/common/http/safe-fetch.spec.ts` (local HTTPS server, zero network)
  - E2E 3–6: `backend/test/stays-calendar-feeds.e2e-spec.ts` (fake transport, self-contained `JOBS_SHARED_SECRET`, includes 2,000-event feed, savepoint overlap, past block preservation, 50-feed batch limit, and two concurrent syncs of one feed)
  - Web 7–8: `frontend/src/features/stays/calendarFeeds.test.ts` (`renderToStaticMarkup`)

**Not built / done differently:**
- Nothing omitted; all four plan review changes implemented as specified. Also updated `PublicBookingDto.source` in `backend/src/modules/public-api/public-api.dto.ts` to include `'CHANNEL'` so `public-api.mappers.ts` typechecks with the widened `BookingSource` enum.

**Checks run:**
- `backend`: `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — passed
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `backend`: `npm run typecheck` — passed
- `backend`: `npm run lint` — passed (0 warnings, 0 errors)
- `backend`: `npm test` — passed (117 files, 710 tests)
- `backend`: `npm run build` — passed
- `backend`: `npm run test:e2e` — passed (107 files, 811 tests; run in the day at 16:01 Nairobi time)
- `frontend`: `npm run typecheck` — passed
- `frontend`: `npm run lint` — passed (0 warnings, 0 errors)
- `frontend`: `npm test` — passed (108 files)
- `frontend`: `npm run build` — passed

### Fixed after review (Claude)

Claude's review ran the full checks and mutation-tested the new code: 49 mutants in the parser,
the fetch, the sync service, the job, occupancy and the web. The tests Antigravity wrote killed
30 of them. Two gaps were real bugs, and each now has a test that failed before the fix.

1. **A 304 hid events waiting for their dates.** An event that overlaps a stay is kept without
   a block and retried on each sync. Channels that answer `If-None-Match` with 304 would skip
   that retry, so after the guest's stay was cancelled the dates stayed open to direct bookings
   until the channel's calendar changed. While any of the feed's events has no block, the sync
   now sends no ETag and gets the whole calendar (`calendar-feeds.service.ts`). E2e test 7,
   steps 1 and 2.
2. **Removing a feed cancelled finished blocks.** Plan review change 4 kept past blocks when an
   event leaves the feed, but `DELETE /host/calendar-feeds/:id` still cancelled every block,
   taking the nights out of past occupancy. It now cancels only blocks with nights still to
   come. E2e test 7, step 7.

Tests added for mutants that survived:

- **Parser:** an event that ends the day it starts is skipped.
- **Fetch:**
  - the saved link is checked again on every fetch;
  - the 15-second deadline covers all redirects together, not each one.
- **Concurrency:** e2e test 6 tested two syncs at once with events both had already seen, so it
  passed without the row lock. Both fetches now return together with a new event, and the test
  fails without `FOR UPDATE`.
- **E2e test 7:**
  - dates moved onto a stay cancel the old block and leave the event waiting;
  - a new summary updates the block's note;
  - a 304 updates `lastSyncAt` and clears the error;
  - a second failure keeps `failingSince`, and a success clears it;
  - a new link drops the ETag;
  - feed routes are 404 for staff without the property;
  - the job skips feeds that aren't due;
  - reports count an external block as blocked nights, not booked nights.
- **Elsewhere:**
  - the export labels an external block "Not available" (e2e test 5);
  - the dashboard treats it as a host block (`dashboard-math.spec.ts`);
  - with no summary, the calendar bar names the channel (web test 8).

Accepted survivor: dropping `If-None-Match` after a redirect to another domain. Sending it there
is harmless.

Left for slice 2: when an event's new dates overlap a stay, its old block is cancelled with the
reason "Removed from the {channel} calendar", though the event is still in the feed. Slice 2
turns this case into a conflict, so the wording belongs there.

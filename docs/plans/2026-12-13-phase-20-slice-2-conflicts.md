# Phase 20, slice 2: double-booking conflicts and the link per channel

The second slice of Phase 20. Plan: `docs/plans/2026-12-13-phase-20-plan.md`. Read its
"What the channels send" section and decisions 4 and 5 first. Slice 1
(`docs/plans/2026-12-13-phase-20-slice-1-feeds-and-import.md`) built the feeds, the sync and
external blocks. Read its "Plan review changes" and "Fixed after review" too.

In slice 1, an imported event that overlaps a booking is kept without a block and tried again
on every sync. That's right for a host block. But when it overlaps a guest's stay, it may be a
real double booking, and the host must find out. This slice:

- flags those events as conflicts with the stay;
- alerts the host's staff in the app, by push and by SMS;
- lets staff close a conflict with "Not a double booking";
- shows open conflicts under "Needs you" and on the booking's page;
- gives each imported channel its own export link, so that channel doesn't get its own
  bookings back.

KodiHQ never cancels or changes a guest's stay because of an import.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-13)

### 1. The data

On **`ExternalEvent`**, add:

- `conflictBookingId`: nullable, with a foreign key to `bookings` (`ON DELETE SET NULL`) and an
  index. This is the stay the event overlaps;
- `conflictSince`: a nullable timestamp, set when this conflict was flagged and alerted;
- `conflictDismissedAt` and `conflictDismissedById`: both nullable, set by "Not a double
  booking". Follow how other `…ById` columns on stays tables are declared.

A conflict is **open** when `conflictBookingId` is set and `conflictDismissedAt` is empty.

### 2. When an event is in conflict

Only stays count. A **conflicting stay** must be all of these:

- a `Booking` with `kind: 'STAY'`;
- on the feed's unit;
- `REQUESTED`, `CONFIRMED` or `CHECKED_IN`;
- with dates that overlap the event's (`checkIn < event.checkOut` and
  `checkOut > event.checkIn`).

Some overlaps are never conflicts:

- **A `HELD` stay** is a guest still paying. The event just waits. If the stay is confirmed,
  the next sync flags it. If the hold expires, the next sync blocks the dates.
- **A host block or another feed's block.** The event waits, as in slice 1.

**On each sync, an event with no active block after this sync** (new, retried, or moved and
refused) looks for the conflicting stay. If several stays overlap, take the one with the
earliest check-in. Then:

1. **No conflicting stay:** clear all four conflict fields.
2. **The same stay as `conflictBookingId`, and the event's dates didn't change in this sync:**
   leave everything as it is. There's no new alert, and a dismissal stays.
3. **Otherwise** (a new conflict, a different stay, or the event's dates changed): set
   `conflictBookingId` and `conflictSince` to now, clear both dismissal fields, and queue an
   alert (section 3).

**An event that has an active block** after this sync has all four fields cleared. So when the
stay is cancelled or moves away, the next sync makes the block and the conflict closes by
itself.

Put the decision in a small pure function, for example `conflictStep({ previousBookingId,
datesChanged, foundBookingId })` returning `'clear' | 'keep' | 'flag'`, in
`backend/src/modules/stays/rules/ical.ts` or a new `rules/calendar-conflicts.ts`.

**Cancel reason for a refused move.** When a known event's new dates are refused and its old
block is cancelled (slice 1's "New dates overlap" branch), the reason becomes "Moved on the
{channel} calendar". "Removed from the {channel} calendar" stays for events that left the feed
and for removed feeds.

### 3. Alerts

Alerts go out **after the sync's transaction commits**. The apply transaction returns the
conflicts it flagged, and the sync sends their alerts afterwards. A failed notice or SMS is
logged and never fails the sync or changes its result.

For each flagged conflict:

- **Recipients:** `NotificationsService.findStaffWithPermission(orgId, { permission:
  'bookings:update', propertyId })`, where `propertyId` is the listing's property.
- **In-app and push**, through `notifyUsers`:
  - `kind: 'CALENDAR_CONFLICT'`;
  - title "Possible double booking · {listing title}";
  - body "{Channel} has {range}, overlapping {code} ({guest name})". Leave out the guest part
    when the stay has no guest name;
  - `actionUrl: '/app/bookings/{stayId}'`.
- **SMS** to each recipient with a phone, unless the event is **inside** the stay
  (`event.checkIn >= stay.checkIn` and `event.checkOut <= stay.checkOut`). An event inside the
  stay is most likely KodiHQ's own booking echoed back by the channel, so the in-app notice is
  enough.
  - The SMS goes through the organisation's route with a new `OrgSmsType`,
    `'calendar_conflict'`. Add it to `sms-types.ts` and give it a label in
    `frontend/src/features/admin/smsLog.ts` (both lists there), e.g. "Double-booking alert to
    staff".
  - The text comes from a pure function, following `viewingStaffSmsText` (`toGsm7Plain` on
    names): "{Org name}: possible double booking at {listing title}. {Channel} has {12 Jan}-{15
    Jan}, overlapping booking {code}. Check it in KodiHQ."
  - Send one text per recipient per flagged conflict. A failed text is logged, as in
    `applicants.service.ts`.

A conflict that stays open across syncs alerts once (rule 2 above).

### 4. "Not a double booking"

`POST /host/calendar-conflicts/:id/dismiss` (`bookings:update`), where `:id` is the
`ExternalEvent` id:

- it calls `assertHostOrg()` and finds the event through its feed's listing and
  `propertyScope()`, so another organisation or a property out of scope gets 404;
- an event with no open conflict is a 409 `NO_CONFLICT`;
- it sets `conflictDismissedAt` and `conflictDismissedById`;
- it's audited as `calendar_conflict.dismiss` on entity `booking` (the stay's id), with the
  channel and the event's dates, so it shows in the booking's activity if
  `BOOKING_ACTIVITY` lists it. Add it there, with a label on the web if activity labels are
  mapped;
- it returns `{ ok: true }`.

A dismissed conflict comes back, with a new alert, only under rule 3: the event's dates change,
or a different stay is the overlap.

### 5. Where staff see conflicts

- **"Needs you"** (`dashboard-math.ts`, `host-dashboard.service.ts`): a new need,
  `DOUBLE_BOOKING`, for each open conflict whose stay is in the dashboard's listings. List
  these **first**, before overdue check-outs.
  - The need carries the stay's usual `booking` row plus `conflict: { eventId, channel,
    checkIn, checkOut }`.
  - Load the events in the service: open conflicts whose stay's `unitId` is among the
    dashboard's units. Pass them into `buildDashboard` as plain data, so the math stays pure.
- **The booking's page:** `GET /host/bookings/:id` (`BookingsService.get`) adds
  `calendarConflicts: [{ id, channel, checkIn, checkOut }]` for the stay's open conflicts,
  ordered by check-in. It's an empty array for other bookings.
- **The web:**
  - **Today page, `needView`:** tone red, title "Possible double booking", detail "{Channel}
    has {unit title} booked {range}, overlapping {guest}'s stay ({code}, {stay range})." The
    actions are "Open booking", and "Not a double booking" with `bookings:update`. A
    successful dismissal refreshes the dashboard.
  - **`BookingDetailPage.tsx`:** for each open conflict, a red notice: "Possible double
    booking: {Channel} has this unit booked {range}. Check both bookings and cancel one where
    it was made. If it's this same stay, tap Not a double booking." The button needs
    `bookings:update`.

### 6. The link per channel

- **The export** `GET /public/ical/<listingId>/<token>.ics` takes an optional `?skip=<feedId>`.
  When it's a UUID of a feed on that listing, leave out the `EXTERNAL` bookings made from that
  feed (through `ExternalEvent.feedId`). Everything else stays: stays, host blocks and other
  feeds' blocks.
  - Any other value, a missing feed or another listing's feed is ignored, and the whole
    calendar is returned. A link copied before a feed was removed keeps working.
  - The token check is unchanged and still comes first.
- **The web:**
  - **Each feed row** in `CalendarFeeds.tsx` gets "Copy link for {Channel}", with
    `listings:update`. It copies the listing's export link with `?skip={feedId}` added, with
    the help text "Paste this into {Channel} instead of the plain link, so {Channel} doesn't
    get its own bookings back."
  - **The export link:** use the same query as `CalendarExport` (same key and fetch), so
    "New link" updates these links too.
  - **`CalendarExport`'s help text** adds: "If you also import that site's calendar below, use
    the link next to it instead."

## Out of scope

- **Failure alerts and pausing failed feeds:** slice 3.
- **Showing conflicting events on the calendar grid.**
- **Cancelling or changing a stay because of an import.** That never happens.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - how a sync finds the conflicting stay and applies section 2's three rules, including for
     an event whose move is refused;
   - how alerts are collected in the transaction and sent after it commits;
   - every new or changed route with its guard;
   - the dashboard and booking-view changes;
   - how the export applies `skip`;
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
    `frontend/src/features/stays/calendarFeeds.test.ts` does (Node environment, no jsdom).
11. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The sync:** `CalendarFeedsService.syncFeedById` in
  `backend/src/modules/stays/ical/calendar-feeds.service.ts`. Its three passes (gone, known,
  new UIDs), `tryCreateExternalBlock` and `tryWriteBlock` are where events end up without a
  block.
- **Notices:** `findStaffWithPermission` and `notifyUsers` in
  `backend/src/modules/notifications/notifications.service.ts`; `sendSms(spec, phone, text)`.
- **A staff SMS to copy:** the `viewing_staff` text in `applicants.service.ts` and
  `viewingStaffSmsText` in `applicants/viewing-times.ts`.
- **The export:** `PublicSiteService.icalFeed` in
  `backend/src/modules/stays/public/public-site.service.ts`, and the route in
  `public-site.controller.ts`.
- **"Needs you":** `dashboard-math.ts` (`NeedKind`, `Need`) and `host-dashboard.service.ts`;
  on the web, `dashboard.ts` (`needView`) and `TodayPage.tsx`.
- **SMS in e2e tests:** the `outbox` and `texts()` helpers in
  `backend/test/stays-guest-notices.e2e-spec.ts`.

## Tests that must exist

**Unit**
1. **`conflictStep()`:** each of the three outcomes, including same stay with changed dates
   (`flag`), and a different stay with unchanged dates (`flag`).
2. **The SMS text:** the exact text for a sample, and names passed through `toGsm7Plain`.
3. **The dashboard** (`dashboard-math.spec.ts`): a `DOUBLE_BOOKING` need comes before an
   overdue check-out and carries the conflict's channel and dates.

**E2E** (a new `backend/test/stays-calendar-conflicts.e2e-spec.ts`, with the fake fetch)
4. **Flagging and alerts:**
   - an event overlapping a `CONFIRMED` stay gets no block and is flagged with that stay;
   - staff with `bookings:update` on the property get the in-app notice and the SMS (type
     `calendar_conflict`, exact text);
   - staff without the permission, or without the property, get neither;
   - a second sync sends nothing new.
5. **Echoes and non-conflicts:**
   - an event inside the stay's dates gets the in-app notice but no SMS;
   - an event overlapping a `HELD` stay, a host block or another feed's block isn't flagged.
6. **"Not a double booking":**
   - 200, audited, and shown in the booking's activity;
   - the next sync sends nothing;
   - when the channel moves the event's dates (still overlapping), it's flagged again with a
     new alert;
   - 403 without `bookings:update`, 404 for another organisation and for a property out of
     scope, and 409 `NO_CONFLICT` when there's no open conflict.
7. **Closing by itself:** after the stay is cancelled, the next sync blocks the dates and
   clears the conflict, and the need leaves "Needs you".
8. **A moved block:** a block whose dates move onto a stay is cancelled with "Moved on the
   Airbnb calendar", and the event is flagged and alerted.
9. **Where it shows:** the dashboard's `DOUBLE_BOOKING` need (first, with channel and dates)
   and the booking's `calendarConflicts`. Both disappear after a dismissal.
10. **The export's `skip`:**
    - `?skip=<feed A>` leaves out feed A's blocks, and keeps stays, host blocks and feed B's
      blocks;
    - a value that isn't a UUID, a removed feed and another listing's feed all return the
      whole calendar;
    - a wrong token is still 404.
11. **Failed alerts:** when the SMS fails (for example, no SMS route), the sync still succeeds
    and the conflict is still flagged.

**Web**
12. **`needView` for `DOUBLE_BOOKING`:** the title and detail. "Not a double booking" shows
    only with `bookings:update`.
13. **The booking page notice:** the text, and the button only with `bookings:update`.
14. **The feeds section:** "Copy link for Airbnb" copies the export link with `?skip=<id>`,
    with its help text, only with `listings:update`.

## Plan review changes (added at plan review)

1. **"Not a double booking" on the Today page.** Section 5 asks for two actions on the
   `DOUBLE_BOOKING` need: "Open booking", and "Not a double booking" with `bookings:update`.
   The plan only has "Open booking". Add the second action, which calls the dismiss route and
   refreshes the dashboard. Web test 12 checks it shows only with `bookings:update`.
2. **Use the brief's wording**, word for word:
   - the booking page notice (section 5);
   - the sentence added to `CalendarExport` (section 6);
   - the help text beside each "Copy link for {Channel}" (section 6).
3. **Don't show a conflict whose stay has ended.** A stay cancelled between syncs keeps its
   open conflict until the next sync, up to 15 minutes. `calendarConflicts` on
   `GET /host/bookings/:id` must be empty unless the stay is `REQUESTED`, `CONFIRMED` or
   `CHECKED_IN`. The dashboard already only lists live stays. E2e test 7 checks the booking
   view right after the cancel, before the next sync.
4. **Write conflict fields only when they change.** A 2,000-event feed must not update 2,000
   rows on every sync. Fold the conflict fields into the existing "only update the event when
   something changed" check in pass 3b, rather than clearing them on every event with a
   block.
5. **The migration only adds.** Naming the two `ExternalEvent` ↔ `Booking` relations must not
   drop or recreate the existing `bookingId` foreign key or its unique index. The migration
   should only add the four columns, the two foreign keys and the index. After applying it,
   `prisma migrate diff` against the schema must be empty.
6. **Number the e2e tests by the brief (4 to 11) and include every case**, including the ones
   missing from the plan:
   - test 4: the SMS's type `calendar_conflict` and its exact text;
   - test 6: `calendar_conflict.dismiss` appears in the booking's `activity` (the web doesn't
     render activity, so no label is needed);
   - test 7: the need leaves "Needs you";
   - test 11: when the SMS fails (no SMS route), the sync still succeeds and the conflict is
     still flagged.

   Unit test 3 checks the need carries the channel and dates. Web test 14 checks "Copy link
   for Airbnb" shows only with `listings:update`.

## Progress

Built on 2026-12-13 with all six plan review changes applied.

### What was built
- **Schema & migration:** Added `conflictBookingId`, `conflictSince`, `conflictDismissedAt`, and `conflictDismissedById` to `ExternalEvent` (`external_events`) in `backend/prisma/schema.prisma`, with `ON DELETE SET NULL` FKs to `bookings` and `users` and an index on `conflictBookingId`. Added migration `backend/prisma/migrations/20270215090000_stays_calendar_conflicts/migration.sql` (applied to `hodi_dev` and `hodi_test`; `prisma migrate diff` confirmed zero diff on `external_events` and no changes to the existing `bookingId` FK or unique index).
- **Pure conflict rules & SMS type:** Added `backend/src/modules/stays/rules/calendar-conflicts.ts` (`conflictStep`, `isEchoConflict`, `formatShortDayMonth`, `formatConflictRange`, `formatConflictSms`, `CONFLICT_STAY_STATUSES`) and added `'calendar_conflict'` to `OrgSmsType` in `backend/src/modules/notifications/sms/sms-types.ts` and both lists in `frontend/src/features/admin/smsLog.ts`.
- **Sync detection & post-commit alerts:** Updated `CalendarFeedsService.syncFeedById` in `backend/src/modules/stays/ical/calendar-feeds.service.ts` to:
  - find overlapping live stays (`kind: 'STAY'`, `REQUESTED`/`CONFIRMED`/`CHECKED_IN`, earliest `checkIn` first) whenever an event ends up without a block;
  - cancel refused moves with `"Moved on the {channel} calendar"`;
  - apply `conflictStep` and fold conflict-field changes into pass 3b's existing change check so unchanged rows are never updated;
  - collect pending alerts inside the apply transaction and send in-app/push (`CALENDAR_CONFLICT`) + SMS (`calendar_conflict`, skipped when `isEchoConflict` is true) after commit, logging and ignoring alert failures so a failed SMS never fails the sync.
- **Dismiss route:** Added `POST /host/calendar-conflicts/:id/dismiss` (`bookings:update`, `assertHostOrg()`, `propertyScope()`) in `CalendarConflictsController` (`backend/src/modules/stays/ical/calendar-feeds.controller.ts`, registered in `stays.module.ts`), returning 404 out of scope, 409 `NO_CONFLICT` if no open conflict, auditing `calendar_conflict.dismiss` on the stay booking, and adding `'calendar_conflict.dismiss'` to `BOOKING_ACTIVITY`.
- **Dashboard & booking views:** Added `DOUBLE_BOOKING` need first (before `OVERDUE_CHECKOUT`) in `backend/src/modules/stays/dashboard/dashboard-math.ts` and `host-dashboard.service.ts`; added `calendarConflicts` to `BookingsService.get()` (empty unless the stay is `REQUESTED`, `CONFIRMED`, or `CHECKED_IN`).
- **Export `?skip=<feedId>`:** Updated `PublicSiteController.ical` and `PublicSiteService.icalFeed` to keep the token check first and, when `skip` is a valid UUID of a feed on that listing, exclude `EXTERNAL` blocks linked to that feed while keeping stays, host blocks, and other feeds' blocks (invalid/missing/other-listing values ignored).
- **Web UI:** Updated `frontend/src/features/stays/dashboard.ts`, `TodayPage.tsx` (`TodayNeedItem` with `"Open booking"` and `"Not a double booking"` gated by `bookings:update`), `BookingDetailPage.tsx` (`BookingConflictsBanner` with exact notice copy and `"Not a double booking"` gated by `bookings:update`), `CalendarFeeds.tsx` (`"Copy link for {Channel}"` with exact help text sharing `CalendarExport`'s `['stays', 'listing-ical', listingId]` query), `calendar.ts` (`channelExportUrl`), `CalendarExport.tsx` (added exact help sentence), and `types.ts`.
- **Tests:**
  - Backend unit (1–3): `backend/src/modules/stays/rules/calendar-conflicts.spec.ts` and additions to `backend/src/modules/stays/dashboard/dashboard-math.spec.ts`.
  - Backend E2E (4–11): `backend/test/stays-calendar-conflicts.e2e-spec.ts`.
  - Web unit (12–14): `frontend/src/features/stays/calendarConflicts.test.ts`.

### What wasn't built / differences
- Nothing omitted; everything in the brief and plan review changes was built.
- Moved `channelExportUrl` into `frontend/src/features/stays/calendar.ts` to keep `CalendarFeeds.tsx` compliant with `react/only-export-components`.

### Checks run
- `backend`: `npx prisma migrate deploy` (both `hodi_dev` and `hodi_test`), `npx prisma generate`, `npx prisma migrate diff` (zero diff on `external_events`), `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npx prettier --check "src/**/*.ts" "test/**/*.ts"`, `npm test` (118 files / 717 tests passed), `npm run build`, and full `npm run test:e2e` (108 files / 820 tests passed, single run).
- `frontend`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (109 files passed), `npm run build`.

### Fixed after review (Claude)

Claude's review ran the full checks and mutation-tested the new code: 35 mutants in the conflict
rules, the sync, the alerts, the dismiss route, the booking view, the dashboard, the export and
the web. The tests Antigravity wrote killed 31 of them. One gap was a small bug, and it now has a
test that failed before the fix.

1. **"Needs you" listed conflicts on stays that had ended.** The dashboard loads completed and
   held stays too, so a conflict whose stay had just checked out, or gone from requested to
   waiting for payment, stayed under "Needs you" until the next sync. Plan review change 3 hid
   these on the booking page but not on the dashboard. `buildDashboard` now lists conflicts only
   for requested, confirmed and checked-in stays (`dashboard-math.spec.ts`).

Tests added for mutants that survived:

- **E2e test 12:** a held stay that gets confirmed, with the event's dates unchanged, is flagged
  and alerted once; nothing more on the next sync. Without saving the conflict on a change that
  touches nothing else, staff would get the alert on every sync. In the same sync, an echo of
  another stay is flagged but sends no text, so exactly one text goes out.
- **E2e test 6:** "Not a double booking" records who dismissed it.

Accepted survivor: dropping the unit filter from the dashboard's conflict query. The dashboard
math already keeps only conflicts on stays it shows, so only the query's size changes.

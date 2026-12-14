# Phase 20, slice 4: mobile fixes for imported blocks and double bookings

A follow-up to Phase 20. Plan: `docs/plans/2026-12-13-phase-20-plan.md`. Slices 1 to 3 built
calendar import, conflicts and feed health for the web only. Read their "Plan review changes"
and "Fixed after review" first:

- `docs/plans/2026-12-13-phase-20-slice-1-feeds-and-import.md`
- `docs/plans/2026-12-13-phase-20-slice-2-conflicts.md`
- `docs/plans/2026-12-14-phase-20-slice-3-feed-health.md`

The Flutter app (`mobile/`) wasn't changed, and two Phase 20 changes now break it:

1. **"Needs you" on the Today tab.** The dashboard now sends `DOUBLE_BOOKING` needs. The app
   doesn't know that kind, so `needView()` (`mobile/lib/features/host/host_dashboard.dart`)
   falls through to its `default` branch. That branch shows "Guest never arrived" with a
   one-tap "Mark no-show". From the check-in day on, that tap marks a real guest's stay as a
   no-show, and a no-show can't be undone.
2. **Imported blocks on the mobile calendar.** `CalItem.fromJson`
   (`mobile/lib/features/host/calendar_rules.dart`) turns every kind that isn't `BLOCK` into
   `BOOKING`. So an Airbnb or Booking.com block shows as a guest stay, with Check in, Check out
   and Open booking. The backend accepts those actions on an `EXTERNAL` booking:
   - cancel or no-show frees the dates on the direct site until the next sync recreates the
     block;
   - check-in sticks, and checking out then creates a cleaning task.

This slice:

- makes the backend refuse guest-stay actions on anything that isn't a stay. That protects
  the app builds already on phones, which send no version header;
- fixes the app: double bookings, imported blocks, and a confirmation before a no-show.

The app fixes reach hosts only with a new app release. Claude reviews the result against this
file.

## Decisions (Claude, 2026-12-14)

### 1. Backend: only stays take stay actions

In `backend/src/modules/stays/bookings/bookings.service.ts`, refuse these actions when the
booking's `kind` isn't `STAY`:

- `accept`, `decline`, `checkIn`, `checkOut`, `writeOff`, `noShow`, `cancel`.

In `backend/src/modules/stays/payments/stay-payments.service.ts`, refuse the same way in:

- `createManual`, `createRefund`, `promptMpesa`.

The rules:

- **The error:** `AppError.conflict(..., 'NOT_A_STAY')`, with the message "This isn't a guest
  stay. Blocks from other calendars change on that calendar's site, and your own blocks are
  removed with Unblock."
- **Where:** right after the booking is found, before any other check. So the host never gets
  `TOO_EARLY`, `STAY_ENDED` or `BALANCE_DUE` for a block. Use one small helper rather than
  seven copies of the check.
- **What stays as it is:**
  - `unblock` (`DELETE /host/blocks/:id`) still cancels a `BLOCK`;
  - `move()` stays unchanged, because `unblock` and the guest flows in `public-site.service.ts`
    call it;
  - the calendar sync still writes external blocks directly, as now.

### 2. App: double bookings in "Needs you"

In `mobile/lib/features/host/host_dashboard.dart`:

- **Parse the conflict.** `DashNeed` gets an optional `conflict`: `eventId`, `channel`,
  `checkIn`, `checkOut`, read from `n['conflict']`. Parse it leniently, like the rest of the
  file. Update the kind list in its doc comment.
- **`needView()`, case `DOUBLE_BOOKING`.** Same text as the web's `needView`
  (`frontend/src/features/stays/dashboard.ts`):
  - tone `red`;
  - title "Possible double booking";
  - detail "{Channel} has {unit title} booked {conflict range}, overlapping {guest}'s stay
    ({code}, {stay range})." Use "Another site" when there's no conflict, and then the stay's
    own range;
  - action `open-booking`, label "Open booking".
- **`needView()`, case `NEVER_ARRIVED`.** An explicit case with today's text and
  `no-show` action.
- **`needView()`, `default`.** For any kind the app doesn't know yet, never a destructive
  action:
  - tone `amber`;
  - title "Check this booking";
  - detail "{code}, {unit title}, {stay range}.";
  - action `open-booking`, label "Open booking".
- **Channel names.** Add one map from channel to name, matching `CALENDAR_CHANNEL_LABELS` in
  `frontend/src/features/stays/types.ts`: Airbnb, Booking.com, Vrbo, Other. Put it where both
  the dashboard and the calendar can import it. An unknown channel shows "Another site".

In `mobile/lib/features/host/today_screen.dart`, the need icon switch gets
`'DOUBLE_BOOKING' => Icons.report_outlined` and `'NEVER_ARRIVED' => Icons.person_off_outlined`.
The default becomes `Icons.info_outline`.

The app doesn't add "Not a double booking" to the Today card. The booking screen has it
(section 4).

### 3. App: imported blocks on the calendar

In `mobile/lib/features/host/calendar_rules.dart`:

- **Parse the kind.** `CalItem.kind` becomes `BOOKING | BLOCK | EXTERNAL`: `EXTERNAL` from
  `j['kind'] == 'EXTERNAL'`, and `BOOKING` for everything else, as now. Add `channel` (a
  nullable string) from `j['channel']`.
- **Treat an imported block like your own block** everywhere a block counts:
  - the bar style (`spanKind` gives `blocked`);
  - the tallies;
  - `freeTonight` and `bookedNights`.

  It's never a guest, an arrival or a booked night.
- **`unitLine`:**
  - "Booked on {Channel} until {day}" (tone `block`) while it takes tonight;
  - "Free tonight · {Channel} booking from {day}" when it's the next item.
- **`dayInfo`** for a night an imported block takes:
  - pill "Booked on {Channel}", tone `grey`;
  - text "Booked on {Channel}, {from} to {to}. Change or cancel it on {Channel}. KodiHQ
    updates at the next sync.";
  - **no actions**;
  - `item` set.

Nothing in `unit_month_screen.dart` should offer Check in, Check out, M-Pesa, Open booking or
Unblock for an imported block. Unblock calls `DELETE /host/blocks/:id`, which only finds
`BLOCK`s.

### 4. App: the booking screen

In `mobile/lib/features/host/host_models.dart`, `HostBooking` gets `calendarConflicts`: a list
of `id`, `channel`, `checkIn`, `checkOut`, read from `GET /host/bookings/:id`. An empty list
when it's absent.

In `booking_detail_screen.dart`, show one red banner per conflict, above the actions, with the
web's text (`ConflictBanners` in `frontend/src/features/stays/BookingDetailPage.tsx`):

> Possible double booking: {Channel} has this unit booked {range}. Check both bookings and
> cancel one where it was made. If it's this same stay, tap Not a double booking.

- **The button:** with `bookings:update`, the banner has a "Not a double booking" button. It
  calls `POST /host/calendar-conflicts/:id/dismiss`, adds `dismissConflict(id)` to
  `host_api.dart`, then reloads the booking.
- **While saving:** the button shows "Saving…" and is disabled.
- **On failure:** the error shows the way the screen already shows action errors.

`sourceLabel` and the activity title in `booking_view.dart` stay as they are. Imported blocks
can no longer be opened from the app (section 3), and the bookings list only returns stays.

### 5. App: confirm before a no-show

A no-show can't be undone and frees the nights. Before calling `no-show`, from the Today card
and from `booking_detail_screen.dart`, ask:

- title "Mark {guest} as a no-show?" ("this guest" when there's no name);
- body "{code} closes and its nights become free to book. This can't be undone.";
- buttons "Cancel" and "Mark no-show".

Only "Mark no-show" sends the request. Follow the existing `showDialog<bool>` pattern in
`mobile/lib/features/staff/more/expenses_screens.dart`. Put the dialog in one place that both
screens call.

Check-out stays one tap: it can be fixed, and the backend refuses it while money is owed.

## Out of scope

- **The rest of Phases 17 to 27 in the app:** feeds, seasons, promo codes, reviews, work
  orders, visitor passes and the others. Each needs its own brief.
- **"Not a double booking" on the Today card.**
- **Push links** for new notification kinds.
- **An app version header**, or any server-side check of app versions.
- **Releasing the app** to the stores.
- **`hodi_app/`.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for the files
   these decisions name, and their tests. Don't change other mobile code.
3. **Before writing code**, reply with:
   - the helper and every method that gets the stay check;
   - the mobile files and functions you will change;
   - where the channel map and the no-show dialog live;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once. Run it in the day: between midnight and 03:00 Nairobi time some older tests
   fail because the Nairobi date is ahead of UTC.
6. **CI has no `backend/.env`.** Don't rely on anything only `.env` sets.
7. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or packages.
8. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
   This slice doesn't change the frontend.
9. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Booking actions:** `bookings.service.ts` (`accept` … `cancel`, `unblock`, `move`).
  Payments are in `stay-payments.service.ts`. The e2e tests for imported blocks are in
  `backend/test/stays-calendar-feeds.e2e-spec.ts`, and for conflicts in
  `stays-calendar-conflicts.e2e-spec.ts`. Both use the fake fetch.
- **"Needs you" on the web:** `needView` in `frontend/src/features/stays/dashboard.ts`, and
  `DashNeedConflict`. On the backend, `DOUBLE_BOOKING` needs come from `dashboard-math.ts`.
- **App:**
  - `host_dashboard.dart` (`DashNeed`, `needView`);
  - `today_screen.dart` (`_needAction`, `_act`, the need icon switch);
  - `calendar_rules.dart` (`CalItem`, `spanKind`, `unitLine`, `dayInfo`, the tallies);
  - `unit_month_screen.dart` (day actions);
  - `booking_detail_screen.dart` and `booking_view.dart`;
  - `host_models.dart` (`HostBooking`);
  - `host_api.dart`.
- **App tests:** `mobile/test/features/host/` (`today_test.dart`, `calendar_rules_test.dart`,
  `calendar_screens_test.dart`, `host_lists_test.dart`).

## Tests that must exist

**E2E** (a new `backend/test/stays-not-a-stay.e2e-spec.ts`, creating an imported block through
a feed with the fake fetch, as `stays-calendar-feeds.e2e-spec.ts` does, and a manual block
through `POST /host/blocks`)

1. **Status actions:**
   - on the imported block's check-in day, `check-in`, `no-show` and `cancel` each get 409
     `NOT_A_STAY`, and the block stays `CONFIRMED`;
   - the same for the manual block;
   - `accept`, `decline`, `check-out` and `write-off` on a block get `NOT_A_STAY`;
   - a block before its check-in day gets `NOT_A_STAY`, not `TOO_EARLY`.
2. **Money:** a manual payment, a refund and an M-Pesa prompt on a block each get 409
   `NOT_A_STAY`, and nothing is recorded or sent.
3. **What still works:**
   - `DELETE /host/blocks/:id` still removes a manual block;
   - a stay on the same listing still checks in, checks out and records a payment.

**App** (`flutter test`)

4. **`needView`:**
   - `DOUBLE_BOOKING` with a conflict gives the red card with the channel, both ranges and
     "Open booking";
   - without a conflict it says "Another site";
   - `NEVER_ARRIVED` still gives "Mark no-show";
   - an unknown kind gives "Check this booking" with `open-booking`, never `no-show`.
5. **The dashboard parser** reads `conflict` from a `DOUBLE_BOOKING` need, and a need without
   one.
6. **Imported blocks in `calendar_rules`:**
   - `CalItem.fromJson` keeps `EXTERNAL` and `channel`;
   - `spanKind` gives `blocked`;
   - `dayInfo` gives "Booked on Airbnb" with no actions;
   - `unitLine` gives "Booked on Booking.com until …" and the next-item text;
   - `freeTonight` is false while it takes tonight, and `arrivingToday` and `bookedNights`
     don't count it.
7. **Widget tests:**
   - the Today card for a double booking shows "Open booking", and no "Mark no-show";
   - on the unit month screen, an imported night shows no action buttons;
   - the booking screen shows the conflict banner and, with `bookings:update`, "Not a double
     booking", which calls the dismiss endpoint;
   - without the permission there is no button.
8. **The no-show dialog:** on Today and on the booking screen, "Cancel" sends nothing, and
   "Mark no-show" sends `no-show` once.

## Plan review changes (added at plan review)

1. **Test the cancel preview too.** The app asks `cancel` with `dryRun: true` for the suggested
   refund before it cancels. The stay check runs before the dry-run branch, so e2e test 1 also
   checks that a dry-run cancel on a block gets `NOT_A_STAY`.
2. **Check that no M-Pesa prompt goes out.** In e2e test 2, assert that the fake M-Pesa client
   wasn't called, not only that no payment row exists.
3. **Test the dialog's fallback name.** Test 8 also checks that a booking with no guest name
   asks "Mark this guest as a no-show?".

The plan's note that `booking_detail_screen.dart` already imports `host_dashboard.dart` is
wrong. It doesn't, so add that import for `stayRange` and `channelLabel`.

## Progress

Built on 2026-12-14 with all three plan review changes applied.

### What was built
- **Backend stay guard (`NOT_A_STAY`):**
  - Exported `assertStay(booking: { kind: string })` in `backend/src/modules/stays/bookings/bookings.service.ts` throwing `AppError.conflict(..., 'NOT_A_STAY')` whenever `booking.kind !== 'STAY'`.
  - Called `assertStay` immediately after the booking lookup (and before dry-run, `TOO_EARLY`, `STAY_ENDED`, `BALANCE_DUE`, or any other check) in `accept`, `decline`, `checkIn`, `checkOut`, `writeOff`, `noShow`, and `cancel` (`bookings.service.ts`), and in `createManual`, `createRefund`, and `promptMpesa` (`backend/src/modules/stays/payments/stay-payments.service.ts`). Left `unblock`, `move`, and calendar sync unchanged.
- **Mobile — Today & double bookings:**
  - Added `calendarChannelLabels`, `channelLabel()`, `DashNeedConflict`, and optional `DashNeed.conflict` in `mobile/lib/features/host/host_dashboard.dart`.
  - Updated `needView()` with explicit `DOUBLE_BOOKING` (red, channel + both ranges, `"Open booking"`, `"Another site"` fallback), explicit `NEVER_ARRIVED` (`"Mark no-show"`), and a safe non-destructive `default` (`"Check this booking"`, `"Open booking"`).
  - Updated `_NeedCard` icons in `mobile/lib/features/host/today_screen.dart` (`DOUBLE_BOOKING` → `Icons.report_outlined`, `NEVER_ARRIVED` → `Icons.person_off_outlined`, default → `Icons.info_outline`).
- **Mobile — Imported blocks on the calendar:**
  - Updated `CalItem` in `mobile/lib/features/host/calendar_rules.dart` to preserve `EXTERNAL` and `channel`.
  - Treated `EXTERNAL` like `BLOCK` in `spanKind`, `rowSpans`, and `monthStats` (never a guest, arrival, or booked night); added `EXTERNAL` copy in `unitLine` and `dayInfo` (pill `"Booked on {Channel}"`, grey tone, no actions).
- **Mobile — Booking detail conflicts & dismiss:**
  - Added `HostCalendarConflict` and `HostBooking.calendarConflicts` in `mobile/lib/features/host/host_models.dart`, and `dismissConflict(eventId)` in `mobile/lib/features/host/host_api.dart`.
  - Updated `mobile/lib/features/host/booking_detail_screen.dart` (importing `channelLabel` and `stayRange` from `host_dashboard.dart`) to show one red conflict banner per open conflict above the cards, with `"Not a double booking"` gated by `bookings:update`, `"Saving…"` while busy, and action-error handling via `showMessage`.
- **Mobile — No-show confirmation dialog:**
  - Added shared `confirmNoShow(context, code:, guestName:)` in `mobile/lib/features/host/detail_ui.dart` (title `"Mark {guest} as a no-show?"` with `"this guest"` fallback, exact body, `"Cancel"` and `"Mark no-show"`), called before `no-show` in both `today_screen.dart` and `booking_detail_screen.dart`.
- **Tests:**
  - Backend E2E (tests 1–3): `backend/test/stays-not-a-stay.e2e-spec.ts` (including dry-run cancel on a block → 409 `NOT_A_STAY` and asserting `FakeDaraja.pushes` is empty on M-Pesa prompt).
  - Mobile tests (tests 4–8): additions to `mobile/test/features/host/today_test.dart`, `calendar_rules_test.dart`, `calendar_screens_test.dart`, and new `booking_conflicts_test.dart` (including the `"Mark this guest as a no-show?"` fallback when `guestName` is null).

### What wasn't built / differences
- Nothing omitted; everything in the brief and plan review changes was built. `frontend/` and `hodi_app/` were not touched.

### Checks run
- `backend`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npx prettier --check "src/**/*.ts" "test/**/*.ts"`, `npm test` (119 files / 720 tests passed), `npm run build`, and full `npm run test:e2e` (110 files / 828 tests passed, single daytime run).
- `mobile`: `dart format --output=none --set-exit-if-changed lib test` (204 files, 0 changed), `flutter analyze --fatal-infos --fatal-warnings` (0 issues), `flutter test` via `flutter_dart-mcp-server` `run_tests` (+341: all tests passed; direct shell `flutter test` failed with local proxy 403 on `127.0.0.1` WebSocket, so tests were run through the Flutter MCP test runner).

### Fixed after review (Claude)

Claude's review ran the full checks and mutation-tested the new code: 11 mutants in the backend
stay check (each of the ten calls, and the check itself) and 23 in the app (the double-booking
and fallback cards, imported blocks on the calendar, the conflict banner and its permission,
the dismiss call, and the no-show confirmation on both screens). The tests Antigravity wrote
killed all 34. No bugs were found, and nothing was changed.

Checks:

- **Backend:** Prettier, typecheck, lint and 720 unit tests passed. A clean full e2e run
  passed 828 of 828.
- **App:** `flutter test` from the shell passed 341 of 341, along with `dart format` and
  `flutter analyze --fatal-infos --fatal-warnings`.
- **Web:** 970 tests passed.

The first full e2e run overlapped the app mutation runs. It slowed to almost two hours and
had 14 timeouts in 9 files this slice doesn't touch. All 9 files passed on their own, and the
clean rerun passed in full.

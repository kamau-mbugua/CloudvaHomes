# Phase 22, slice 2: self check-in and check-out

The second slice of Phase 22. Plan: `docs/plans/2026-12-11-phase-22-plan.md`. Read its
"Already built" and decisions first, especially 1, 2 and 6. Slice 1 (the pre-arrival form) is
built: `docs/plans/2026-12-11-phase-22-slice-1-pre-arrival-form.md`.

Hosts can let guests check themselves in and out on the guest page. The guest taps "I've
arrived" on the check-in day and "I've left" when they go. The booking moves as it does when
the host does it, check-out opens a cleaning task, and staff get a notice. The host can still
do both.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-11)

### 1. The setting

**`HostSite.selfCheckIn`** (boolean, default `false`): "Guests can check themselves in and
out". Edited in Site settings with `site:update`, host sites only (add it to the host-only
fields in `HostSiteService.update`, as slice 1 did), and audited as the other site settings
are.

- The help text: "Guests tap “I've arrived” and “I've left” on their booking page. You can
  still check them in and out yourself."
- Turning it off stops the guest buttons at once. It never changes a booking.
- Like the slice 1 routes, the new routes need only this setting. Don't add a published-site
  check (slice 1 plan review change 3).

### 2. When the guest can tap each button

One pure function in `backend/src/modules/stays/rules/`, say `selfCheckState()`, decides it,
for the guest page and for both routes. It takes the setting, the status, today (Nairobi),
the check-in and check-out days, what's owed, and whether registration is on and complete.
It returns `{ canArrive, canLeave, note }`:

- **Setting off:** nothing (the guest page gets `selfCheck: null`).
- **`CONFIRMED`:**
  - before the check-in day: no button, "You can check in here from {checkIn}.";
  - on or after the check-out day: no button and no note. The stay is over; the host
    deals with it;
  - registration on and not complete: no button, "Fill in your arrival details to check
    in.";
  - otherwise "I've arrived".
- **`CHECKED_IN`:**
  - something owed: no button, "Pay the balance to check out.";
  - otherwise "I've left", also after the check-out day (they forgot to tap it).
- **Any other status:** nothing.

These are the host's rules (`BookingsService.checkIn` / `checkOut`) plus the registration
check: a guest can check in with a balance, as the host can, but the door code still waits for
it (`doorCodeState()` is unchanged).

### 3. The routes

- **`POST /public/bookings/:token/check-in`** and **`POST /public/bookings/:token/check-out`**,
  with the guest page rate limit (`pub:booking:ip:{ip}`, 60 a minute). No OTP: the link is the
  guest's, as for the pre-arrival form.
- **They return `{ status }`;** the page then reloads the booking.
- **Refused with 409** and these codes, with the note's wording where there is one:
  - `SELF_CHECK_IN_OFF` ("Ask your host to check you in.");
  - `TOO_EARLY`, `STAY_ENDED`, `REGISTRATION_INCOMPLETE`, `BALANCE_DUE` (the existing codes
    where they exist);
  - `INVALID_STATUS` for any other status (checking out before checking in, a `HELD` or
    cancelled booking).
- **Tapping again is fine:** "I've arrived" on a booking already `CHECKED_IN`, or "I've left"
  on one already `COMPLETED`, returns 200 with the status and does nothing else: no audit, no
  notice, no second cleaning task.
- **Decide inside the transaction.** Lock the booking row (`SELECT … FOR UPDATE`, as slice 1's
  save does), then read the status, the amounts and the registration and call
  `selfCheckState()` on what was read. Two taps at once then give one move, one audit and one
  notice.

### 4. What a guest check-in or check-out does

- **It goes through `BookingsService.move()`** with `actor: 'GUEST'` and `userId: null`, inside
  `runWithContext(emptyContext({ orgId }))` as the guest's cancel does
  (`cancelBookingByToken`). The audit is `booking.checked_in` / `booking.completed` with
  `actor: 'GUEST'` and no actor id; `checkedInAt` / `checkedOutAt` are set by `move()`.
- **Check-out opens the cleaning task** exactly as the host's check-out does. Move that
  `cleaningTask.upsert` into one helper used by both; don't copy it.
- **Staff get an in-app notice** after the commit (`notifyOrgStaff`, failures logged and
  ignored, as slice 1's notice is):
  - `STAY_SELF_CHECK_IN`: "Guest checked in: {code}", "{guest} checked in to {listing}.";
  - `STAY_SELF_CHECK_OUT`: "Guest checked out: {code}", "{guest} checked out of {listing}.
    The cleaning task is open.";
  - the action link is `/app/bookings/{id}`.
- **The guest gets no text.** The page shows the result.

### 5. The guest page

- `GET /public/bookings/:token` gains **`selfCheck: { canArrive, canLeave, note } | null`**
  from `selfCheckState()`.
- **`frontend/src/site/BookingPage.tsx`** shows a small "Your stay" section when `selfCheck`
  isn't null:
  - "I've arrived" or "I've left" when allowed, otherwise the note;
  - **"I've left" asks first**, on the page (not `window.confirm`): "Have you left and handed
    back the keys? You can't undo this." with "Yes, I've left" and "Not yet";
  - after either, it reloads the booking, so the door code and status update.
  - Show the API's message if a tap is refused.

### 6. Texts

`CHECKIN_INFO` (the day before) has no link unless the pre-arrival form needs filling in
(slice 1: " Arrival details: {link}"). With `selfCheckIn` on and no arrival-details link, it
ends with **" Check in here: {link}"** (the same short guest page link). Never both links. With
the setting off, nothing changes.

### 7. Staff

Nothing new on the host side apart from the setting. The booking detail page already shows
the status; the host's own "Check in" and "Check out" buttons stay as they are.

## Out of scope

- **Checking guests out automatically** when nobody taps "I've left".
- **Check-in times** (before 14:00): it goes by the day, as the host's check-in does.
- **Reviews and rating guests:** slices 3 and 4.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - the new routes, and how each is rate limited and refused;
   - where the row lock is taken, and what is read after it;
   - the helper shared with the host's check-out;
   - the web components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.**
7. Don't touch `hodi_app/` or `mobile/`.
8. Don't run Prettier on frontend files.
9. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Host check-in and check-out:** `BookingsService.checkIn`, `checkOut` and `move()` in
  `backend/src/modules/stays/bookings/bookings.service.ts`; the status moves in
  `rules/status.ts`.
- **Guest actions from a link:** `cancelBookingByToken` and `findBookingByToken` in
  `backend/src/modules/stays/public/public-site.service.ts`, and slice 1's
  `GuestRegistrationService.saveByToken` (row lock, notice after commit).
- **The guest page:** `getBookingByToken` and `arrivalExtras()`, `public-site.controller.ts`,
  and `frontend/src/site/BookingPage.tsx`.
- **Registration:** `rules/registration.ts` (`isRegistrationComplete`, `doorCodeState`).
- **Texts:** `rules/messages.ts` and `notices/guest-notices.service.ts` (`arrivalLink`).
- **Site settings:** `backend/src/modules/stays/site/` and
  `frontend/src/features/stays/SiteSettingsPage.tsx` (`GuestRegistrationSettingsFields`).

## Tests that must exist

**Unit**
1. **`selfCheckState()`:** every case in §2, including the check-in day itself, the check-out
   day for each status, a balance before and after check-in, and registration on and off.
2. **`CHECKIN_INFO`:** the check-in link with self check-in on; the arrival-details link
   instead while the form is incomplete; neither when both settings are off.

**E2E** (`backend/test/stays-self-check-in.e2e-spec.ts`)
3. **Setting:** off by default; only with `site:update`; audited; refused on an agency site.
4. **The guest page:** `selfCheck` is null with the setting off; the note before the check-in
   day and while registration is incomplete; "I've arrived" on the day; "I've left" or the
   balance note once checked in.
5. **"I've arrived":**
   - refused with the setting off, before the check-in day, once the stay is over, while
     registration is incomplete, and for a `HELD` booking;
   - allowed with a balance; the booking is `CHECKED_IN` with `checkedInAt`, audited with
     `actor: 'GUEST'` and no actor id, and staff get one notice;
   - a second tap is 200 and adds no audit or notice; two taps at once give one of each.
6. **"I've left":**
   - refused with the setting off, before checking in, and with a balance;
   - allowed: `COMPLETED` with `checkedOutAt`, one `OPEN` cleaning task, audited as the
     guest, one staff notice;
   - a second tap is 200 and adds nothing; two taps at once give one cleaning task and one
     notice.
7. **The host still can:** the host checks out a stay the guest checked in; with the setting
   off, the guest is refused and the host isn't.
8. **`CHECKIN_INFO`** from the daily job: the check-in link with self check-in on, the
   arrival-details link instead while the form is incomplete, nothing new with it off.

**Web**
9. **Site settings:** the setting's wording and help text.
10. **The guest page:** "I've arrived" when allowed, the note when not, "I've left" when
    allowed, and nothing when `selfCheck` is null.

## Plan review changes (added at plan review)

1. **The column is `"selfCheckIn"`, with no `@map`.** `host_sites` uses camelCase column names
   (`"guestRegistration"`, `"guestIdPhotos"`); `self_check_in` would be the only snake_case
   one.
2. **`selfCheckState()` also gives the refusal code,** and the routes use it rather than
   repeating the checks. Return `{ canArrive, canLeave, note, arriveRefusal, leaveRefusal }`
   (or similar), where each refusal is `TOO_EARLY`, `STAY_ENDED`, `REGISTRATION_INCOMPLETE`,
   `BALANCE_DUE` or `INVALID_STATUS`, or null when allowed. The route then:
   - refuses with `SELF_CHECK_IN_OFF` when the setting is off;
   - returns 200 for a repeat (already `CHECKED_IN` / already `COMPLETED`);
   - otherwise refuses with the function's code and message.

   The page and the routes can then never disagree. Unit test 1 covers the codes.
3. **Web tests are `.test.ts` files rendered with `renderToStaticMarkup`,** as
   `frontend/src/features/stays/preArrival.test.ts` does. `vite.config.ts` only runs
   `src/**/*.test.ts` in the Node environment, with no jsdom, so a `.test.tsx` file would never
   run, and nothing can be clicked. Don't add jsdom or Testing Library.
   - Web test 10 renders `SelfCheckSection` for each case: nothing when `selfCheck` is null,
     each button, the note, and the "I've left" confirmation, by giving the component an
     optional prop for its starting state (e.g. `initialConfirming`), not by clicking.
   - Web test 9 renders the setting with its wording and help text, like
     `GuestRegistrationSettingsFields`.
4. **The label is "Guests can check themselves in and out"** (the brief's wording), not
   "Guests check themselves in and out".
5. **Add the missing e2e tests from the brief:**
   - **test 4, the guest page:** `selfCheck` is null with the setting off; the note before the
     check-in day and while registration is incomplete; "I've arrived" on the day; "I've
     left", or the balance note, once checked in;
   - **test 7, the host still can:** the host checks out a stay the guest checked in; with the
     setting off, the guest is refused and the host's check-in still works.
6. **The guest audit has no actor id:** check `actorId` is null on `booking.checked_in` and
   `booking.completed`, as well as `after.actor === 'GUEST'`.
7. **Two taps at once** (e2e test 7 in your plan) should check the audit, the notice and, for
   check-out, the cleaning task each exist exactly once, not only that both calls return 200.
8. **In the host's `checkOut()`,** keep its existing balance check and its transaction;
   only the `move` + `cleaningTask.upsert` pair moves into `completeStayWithCleaning()`.

## Progress

**Built (2026-12-11):**
- **Schema & migration:** added `HostSite.selfCheckIn` (`BOOLEAN NOT NULL DEFAULT false`, camelCase column `"selfCheckIn"` with no `@map`) in `backend/prisma/schema.prisma` and `backend/prisma/migrations/20270211090000_stays_self_check_in/migration.sql`, applied to both `hodi_dev` and `hodi_test`.
- **Host site settings:** wired `selfCheckIn` through `UpdateHostSiteDto` and `HostSiteService` (host-only guard, persisted, returned, and audited via `toView()`/`auditView()`).
- **Pure rule:** added `backend/src/modules/stays/rules/self-check.ts` with `selfCheckState()` returning `{ canArrive, canLeave, note, arriveRefusal, leaveRefusal } | null` and `selfCheckRefusalMessage()`, shared by `GET /public/bookings/:token` and both public POST routes so they cannot disagree.
- **Public routes & concurrency:** added `@Public()` `POST /public/bookings/:token/check-in` and `POST /public/bookings/:token/check-out` (rate limit `pub:booking:ip:{ip}`, 60/min, no OTP, no published-site check). Inside `runWithContext(emptyContext({ orgId }))` and `this.db.$transaction`, takes `SELECT id FROM bookings WHERE id = $1::uuid FOR UPDATE`, re-reads booking, `HostSite`, and `GuestRegistration`, checks `SELF_CHECK_IN_OFF`, handles 200 idempotent repeats (`CHECKED_IN` / `COMPLETED`), validates via `selfCheckState()`, transitions via `BookingsService.move()` / `completeStayWithCleaning()` with `{ userId: null, actor: 'GUEST' }`, and sends `STAY_SELF_CHECK_IN` / `STAY_SELF_CHECK_OUT` staff in-app notices after commit (failures logged and ignored; no guest SMS).
- **Shared check-out helper:** extracted `BookingsService.completeStayWithCleaning(id, orgId, by, tx)` (`move` + `cleaningTask.upsert`) used by both `BookingsService.checkOut()` (which keeps its balance check and transaction) and guest self check-out.
- **Pre-arrival `CHECKIN_INFO` SMS:** added `checkInLink?: string` to `GuestSmsData` in `backend/src/modules/stays/rules/messages.ts` and populated it in `GuestNoticesService` when `site.selfCheckIn` is on and `arrivalLink` is absent (never both links).
- **Web:** added `selfCheckIn` to `HostSite` and `SiteSettingsPage.tsx` (`SelfCheckInSettingField` with label *"Guests can check themselves in and out"* and brief help text); added `selfCheck`, `selfCheckIn()`, and `selfCheckOut()` to `frontend/src/site/api.ts`; added `SelfCheckSection` ("Your stay") to `frontend/src/site/BookingPage.tsx` with inline leave confirmation and `initialConfirming` prop for SSR testing.
- **Tests:**
  - Unit 1: `backend/src/modules/stays/rules/self-check.spec.ts`
  - Unit 2: added cases to `backend/src/modules/stays/rules/messages.spec.ts`
  - E2E 3–8: `backend/test/stays-self-check-in.e2e-spec.ts`
  - Web 9–10: `frontend/src/features/stays/selfCheckIn.test.ts` (using `renderToStaticMarkup`)

**Not built / done differently:**
- Nothing omitted. `completeStayWithCleaning()` takes `orgId` explicitly rather than reading `orgContext()` so guest self check-out (where `userId` is `null`) does not trigger an unauthenticated error.

**Checks run:**
- `backend`: `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — passed
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `backend`: `npm run typecheck` — passed
- `backend`: `npm run lint` — passed (0 warnings, 0 errors)
- `backend`: `npm test` — passed (114 files, 695 tests)
- `backend`: `npm run build` — passed
- `backend`: `npm run test:e2e` — passed (103 files, 797 tests)
- `frontend`: `npm run typecheck` — passed
- `frontend`: `npm run lint` — passed (0 warnings, 0 errors)
- `frontend`: `npm test` — passed (105 files)
- `frontend`: `npm run build` — passed

### Fixed after review (Claude)

The build matched the brief and the eight plan review changes. No behaviour bugs were found.
Mutation testing (25 mutants across `selfCheckState()`, the guest routes and the guest page
view, the shared check-out helper, the check-in text, the site setting and both web
components) killed all 25, including removing the row lock, which the two-taps-at-once tests
catch.

- **Removed an unused read:** the guest route loaded the booking's guest and listing after
  taking the lock, but only the staff notice needs them, and it uses the booking `move()`
  returns.
- **Checks:** a full run late at night failed in unrelated suites. The machine was overloaded
  (database resets timing out), and between midnight and 03:00 Nairobi time the Nairobi date
  is a day ahead of UTC, which older tests mixing the two don't allow for. The final run in the
  day passed: 695 unit, 797 e2e (103 files) and 954 web tests, with Prettier, typecheck and lint
  clean.

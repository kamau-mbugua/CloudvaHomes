# Mobile catch-up, slice 1: visitor passes for residents

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Phase 27 built visitor passes for the
web only. Read its plan, and the "Plan review changes" and "Fixed after review" sections of its
slices 1, 2, 3 and 8, first:

- `docs/plans/2026-12-05-phase-27-plan.md`
- `docs/plans/2026-12-05-phase-27-slice-1-visitor-passes.md`
- `docs/plans/2026-12-05-phase-27-slice-2-walk-ins.md`
- `docs/plans/2026-12-06-phase-27-slice-3-repeating-passes.md`
- `docs/plans/2026-12-07-phase-27-slice-8-visitor-photos.md`

**What's wrong today.** Residents (tenants and estate owners, both tenant mode in the app) can't
see or make passes in the app. Worse, when a walk-in visitor arrives, the resident gets a push,
"Visitor at the gate", whose link is `/tenant/visitors`. The app doesn't know that link, so the
tap opens the tenant home, with nothing to answer. The resident has to find the SMS link
instead, while the guard waits 3 minutes (an organisation setting, 1 to 15) before deciding
alone.

This slice adds a Visitors screen to tenant mode that matches the web's
`frontend/src/features/tenant/TenantVisitorsPage.tsx`, and points that push at it. It doesn't
change the backend. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### 1. Where it lives

- **Route:** `/tenant/visitors`, a full-screen page outside the tab shell, like
  `/tenant/documents` (`mobile/lib/features/tenant/tenant_routes.dart`). The screen goes in a
  new `mobile/lib/features/tenant/tenant_visitors_screen.dart`.
- **More tab** (`tenant_more_screen.dart`): a "Visitors" item at the top of the list, with
  `Icons.badge_outlined`, shown only when at least one unit in `session.tenantOf` has
  `visitorPassesEnabled`. This is the rule the web menu uses (`TenantShell.tsx`).
- **Push and notification taps** (`mobileRouteForActionUrl` in `push_service.dart`):
  `/tenant/visitors` maps to route `/tenant/visitors`, mode tenant. It must come before the
  generic `/tenant` fallback. Four notifications use that link: the two walk-in ones
  (`WALK_IN_AT_GATE`, `WALK_IN_DECIDED`), "Visitor arrived" (`VISITOR_ARRIVED`) and "The
  office made a visitor pass for you" (`VISITOR_PASS_BY_OFFICE`).
- **When passes aren't switched on** for any home in view, the screen shows the web's empty
  state: "Visitor passes are not enabled" / "Your property does not currently use gate visitor
  passes." A tap on an old notification must not show a blank screen or an error.

### 2. The session

`TenantUnitRef` (`mobile/lib/core/auth/session.dart`) also reads `unitId`, `propertyId`, `kind`
and `visitorPassesEnabled` from each `tenantOf[].units[]` item. The API already sends them
(`backend/src/modules/auth/sessions.service.ts`). Parse them leniently: missing means null, or
false for `visitorPassesEnabled`.

### 3. Which accounts the screen shows

Follow the home switcher, as the web does (`useScopedAccounts` in
`frontend/src/features/tenant/tenantContext.ts`):

- **All homes:** every `tenantOf` account that has a unit with passes switched on;
- **One home:** that home's account, if it has one.

Show one section per account. When there's more than one section, each starts with the
organisation's name. Within an account, list everything the API returns for it, as the web
does; don't filter by unit.

### 4. "At the gate now"

For each account, load `GET /tenant/accounts/:id/walk-ins?pageSize=20`. Show a walk-in when
`canAnswer` is true, or when it was asked today (its `askedAt` as a Nairobi day equals today's
Nairobi day). This is the web's `isAtGateNow` (`frontend/src/features/gate/walkInRules.ts`).
Hide the heading when there are none.

Each card shows:

- the visitor's name and the time asked;
- "{property} · Unit {number}", then " · {plate}" and " · {reason}" when present;
- the wording from a Dart copy of the web's `walkInAnswerWording`:
  - pending and not closed: "This visitor is waiting at the gate. Let them in?", with answer
    buttons;
  - pending and closed: "This request has closed.";
  - approved, or let in by the guard: "Already {statusLabel, first letter lower-cased}.";
  - anything else: the same "Already …" form.
- **The photo**, only while the resident can answer and `hasPhoto` is true. Load it with
  `ApiClient.bytes('/tenant/accounts/:id/walk-ins/:walkInId/photo')` and show it from memory
  (`Image.memory`). Never write it to the device: no file, no cache, no share.
- **"Let in"** and **"Turn away"** buttons, only when the wording says the resident can answer.
  They call `POST .../walk-ins/:walkInId/approve` or `/reject` with an empty body. Both buttons
  are disabled while either request is running.
  - On success: "Approved — the guard has been notified." or "Turned away — the guard has been
    notified.", then reload the walk-ins.
  - On failure (for example, someone else in the home answered first): show the server's
    message, then reload the walk-ins.

**Keep it fresh:** while the screen is open, reload the walk-ins every 10 seconds, as the web
does. Stop the timer when the screen closes. Pull-to-refresh reloads everything.

### 5. The passes list

For each account, load `GET /tenant/accounts/:id/visitor-passes?pageSize=50`. Each card shows:

- the visitor's name;
- "{property} · Unit {number} · {visitorPhone}";
- a state badge:

  | State | Label | Tone |
  |---|---|---|
  | `VALID` | Valid | good |
  | `UPCOMING` | Upcoming | warn |
  | `USED_UP` | Used up | neutral |
  | `EXPIRED` | Expired | neutral |
  | `CANCELLED` | Cancelled | bad |

- one line, then " · Code {code}":
  - a repeating pass: "{repeat.label} · until {validTo} · {entriesUsedToday, or 0} of
    {maxEntries} today";
  - a one-off pass: its day (or "{from} – {to}" when the days differ), then " · Entries
    {entriesUsed} / {maxEntries}".

  Days use the app's `formatDay`.

**Actions:**

- **"Copy code"** and **"Copy link"** (`passUrl`) copy to the clipboard and say "Gate code
  copied." or "Pass link copied.".
- **"Resend SMS"**, only when `canResend` is true, calls `POST .../visitor-passes/:passId/resend`.
  It then says "SMS resent to your visitor." when the response has `smsSent: true`, or "Could
  not send SMS; copy the code instead." when it doesn't. Then it reloads the list.
- **"Cancel"**, only when `canCancel` is true. The web cancels in one tap, but a cancelled pass
  can't be restored and a mis-tap is easier on a phone, so the app asks first:
  - title "Cancel this pass?";
  - body "{visitor name} won't be able to use code {code}.";
  - buttons "Keep" and "Cancel pass".

  Only "Cancel pass" calls `POST .../visitor-passes/:passId/cancel`. It then says "Visitor pass
  cancelled." and reloads the list. Use the `showDialog<bool>` pattern of `confirmNoShow` in
  `mobile/lib/features/host/detail_ui.dart`.

When an account has no passes, show "No visitor passes yet" / "Create a pass to send your
visitor a 6-digit gate code and QR pass by SMS."

### 6. Creating a pass

An "Invite visitor" button opens a bottom sheet titled "Invite a visitor". Use a
`FloatingActionButton.extended`, as the Repairs tab does. With more than one account in view,
the sheet first asks which home it's for.

The fields match the web's `CreateVisitorPassSheet`:

- **Unit:** only when the account has more than one unit with passes on and a `unitId`.
  Each option reads "{property} · Unit {number}". With one such unit, use it without asking.
- **Visitor name**, and **visitor phone** with the app's `PhoneField`
  (`mobile/lib/core/widgets/phone_field.dart`).
- The note "Your visitor's name and phone are shared with the gate and the estate office."
- **"Valid from"** and **"Valid to"**, both today by default. Moving "Valid from" past
  "Valid to" moves "Valid to" with it.
- **"Allowed entries (1–10)"**, 1 by default.
- **A "Repeats on certain days" switch.** When it's on:
  - "Valid to" reads "End date (up to 90 days)", and the entries field reads "Entries per day
    (1–10)";
  - day chips Mon to Sun, Monday to Friday chosen by default;
  - "From time" (07:00) and "To time" (18:00), with a "Midnight (24:00)" option that sends
    `24:00`.

**Checks before sending:** a Dart copy of the web's `validateResidentPassForm` and
`validateRepeatForm` (`frontend/src/features/gate/rules.ts`), with the same messages and the
same order, using today in Nairobi (`todayIso()` in `mobile/lib/core/dates.dart`). A failed
check shows its message in the sheet and sends nothing.

**Sending:** `POST /tenant/accounts/:id/visitor-passes` with the web's body: `unitId` when one
is chosen, `visitorName` and `visitorPhone` trimmed, `validFrom`, `validTo`, `maxEntries` as a
number, and `repeat: { days, from, to }` only when the switch is on.

- The button reads "Create & send SMS", and "Creating…" while sending.
- **On success**, close the sheet, reload that account's passes, and say "Pass created (code
  {code}) and texted to {visitor name}." or, when `smsSent` isn't true, "Pass created (code
  {code}). SMS could not be sent — share the code or link."
- **On failure**, keep the sheet open and show the server's message in it. That covers the
  arrears rule's message, the limits on passes per resident, and a phone the server refuses.

### 7. Where the code goes

- **Pure rules:** a new `mobile/lib/features/tenant/visitor_rules.dart` holds:
  - the state labels and tones;
  - the pass line;
  - `walkInAnswerWording` and `isAtGateNow`;
  - the form checks, including the time parser that allows `24:00` only as an end time.

  No Flutter imports, so plain unit tests cover it.
- **Models and API calls:** in `mobile/lib/features/tenant/tenant_api.dart`, next to the
  repairs calls:
  - `ResidentVisitorPass` and `ResidentWalkIn`, parsed leniently like the rest of the file;
  - `TenantApi` methods for the list, create, cancel and resend calls, the walk-ins list,
    approve and reject, and the photo.

## Out of scope

- **The gate screen** for guards and caretakers (slice 2).
- **Passes and the gate log for staff**, and repeating passes set up by the office.
- **A QR code in the app.** The visitor's QR is on their pass page; residents share the code or
  link.
- **A "Visitors" card on the tenant home.**
- **Any backend or web change.** If the API is missing something this brief needs, stop and say
  so.
- **New packages.** Clipboard, `share_plus`, `image_picker` and the rest are already there; this
  slice needs none of them beyond the clipboard.
- **`hodi_app/`.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for the files
   these decisions name, and their tests. Don't change other mobile code, the backend or the
   frontend.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the models' fields and the `TenantApi` method signatures;
   - how the screen picks the accounts to show from the home switcher;
   - how the 10-second reload starts and stops;
   - the tests you will add, and the existing tests you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or packages.
6. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
7. This slice changes no backend code, so the backend e2e suite isn't needed. Say so in
   Progress.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **API** (all under `tenant/accounts/:id/`, in
  `backend/src/modules/tenant-portal/tenant-portal.controller.ts`):
  - `GET visitor-passes` (paged) and `POST visitor-passes` (`CreateVisitorPassDto` in
    `backend/src/modules/gate/gate.dto.ts`);
  - `POST visitor-passes/:passId/cancel` and `POST visitor-passes/:passId/resend`;
  - `GET walk-ins` (paged), `POST walk-ins/:walkInId/approve` and `/reject`, and
    `GET walk-ins/:walkInId/photo`.

  Response shapes are `ResidentVisitorPass` and `ResidentWalkInItem` in
  `frontend/src/features/gate/types.ts`.
- **Web:** `frontend/src/features/tenant/TenantVisitorsPage.tsx`, with rules in
  `frontend/src/features/gate/rules.ts` and `walkInRules.ts` and their tests.
- **App, tenant mode:**
  - `tenant_routes.dart`, `tenant_more_screen.dart`;
  - `tenant_api.dart` (`TenantApi`, `_page`, `homeScopeProvider`, `currentTenantIdProvider`,
    `allHomesProvider`);
  - `home_scope.dart`;
  - `tenant_requests_screen.dart`, the nearest model for a list with a create sheet.
- **App, shared:** `ApiClient.bytes`, `PhoneField`, `formatDay` and `todayIso`, the `Tone`
  badges, and `showMessage`. Also `confirmNoShow` in `features/host/detail_ui.dart`, the
  pattern for the cancel dialog.
- **App tests:**
  - `mobile/test/tenant/` (`tenant_pages_test.dart`, `tenant_routes_test.dart`,
    `home_scope_test.dart`);
  - `test/core/push_routes_test.dart` and `session_test.dart`;
  - `test/helpers/fake_http.dart` and `app_harness.dart`.

## Tests that must exist

All `flutter test`.

**Rules** (`visitor_rules.dart`)

1. **The form checks**, one test per message, in the web's order:
   - no unit when one is needed;
   - a name under 2 or over 80 characters;
   - a phone under 7 characters;
   - a missing date;
   - a start before today, or more than 30 days ahead;
   - an end before the start;
   - a one-off pass over 7 days, and a repeating pass over 90;
   - entries of 0 or 11;
   - for a repeating pass:
     - no days;
     - a bad start time;
     - a bad end time;
     - an end at or before the start;
     - a window under 30 minutes.

   Also these that pass:
   - today to 7 days ahead, one-off;
   - 90 days, repeating;
   - an end time of `24:00`.

   And: `24:00` is refused as a start time.
2. **Labels and lines:**
   - each state's label and tone;
   - the one-off line, for a single day and for a range;
   - the repeating line, with `entriesUsedToday` null giving 0.
3. **Walk-in wording and "at the gate now":**
   - each case of the wording;
   - a walk-in that can still be answered is shown even if it was asked yesterday;
   - one closed yesterday isn't shown;
   - one asked at 21:30 UTC the previous UTC day counts as today in Nairobi.

**Session and links**

4. **`TenantUnitRef`** reads `unitId` and `visitorPassesEnabled`, and a unit without them
   gives null and false.
5. **`mobileRouteForActionUrl('/tenant/visitors')`** gives route `/tenant/visitors`, mode
   tenant. `/tenant/notices` and plain `/tenant` still map as before.

**Screens** (widget tests with the fake HTTP client)

6. **More tab:** "Visitors" shows only when a unit has passes on, and opens the screen.
7. **Empty states:**
   - with passes off everywhere, the screen shows "Visitor passes are not enabled" and makes
     no passes or walk-ins request;
   - with passes on and no passes, it shows "No visitor passes yet".
8. **The passes list:**
   - a card shows the label, the line and the code;
   - "Resend SMS" posts once and shows the right message for `smsSent` true and false;
   - "Cancel" asks first: "Keep" sends nothing, and "Cancel pass" posts once;
   - with `canResend` and `canCancel` false, neither button shows.
9. **At the gate now:**
   - a pending walk-in shows the question, loads the photo when `hasPhoto` is true, and
     "Let in" posts `approve` once and shows the message;
   - "Turn away" posts `reject`;
   - a closed walk-in shows "This request has closed.", with no buttons and no photo request;
   - a walk-in decided yesterday isn't shown;
   - a failed answer shows the server's message and reloads the walk-ins.
10. **Reloading:**
    - with the screen open, the walk-ins are fetched again after 10 seconds;
    - after the screen closes, they aren't.
11. **Creating a pass:**
    - with one eligible unit, there's no unit picker, and the body carries that `unitId`;
    - with two, the picker is required, and leaving it empty shows "Select which unit this
      visitor is visiting." and sends nothing;
    - a repeating pass with "Midnight (24:00)" sends `repeat: { days, from, to: '24:00' }`;
    - a server error (409 with a message) shows that message and keeps the sheet open;
    - success closes the sheet, reloads the list and shows the "Pass created (code …)"
      message.
12. **Several accounts:**
    - with all homes in view, two accounts with passes on show two sections headed by their
      organisations' names;
    - with one home chosen, only its account shows.
13. **The push link:** opening `/tenant/visitors` from a notification lands on the Visitors
    screen, not the tenant home.

## Plan review changes (added at plan review)

1. **One reload timer, owned by the screen.** Don't give each section its own timer, and don't
   rely on `didUpdateWidget`. The accounts in view come from providers (the session and the
   home switcher), not from the widget's arguments, so `didUpdateWidget` won't run when they
   change.
   - The screen's `State` starts one `Timer.periodic` of 10 seconds and cancels it in
     `dispose`.
   - Each tick reloads the walk-ins of the accounts in view at that moment.
   - A tick does nothing while the previous reload is still running, or when no account is in
     view.
2. **Fetch each photo once, not every 10 seconds.**
   - Keep a walk-in's photo bytes in the screen's state, keyed by the walk-in's id.
   - Fetch them once, while the walk-in can be answered and `hasPhoto` is true.
   - Drop them as soon as the walk-in can't be answered, or leaves the list.
   - Test 9 also checks that after a 10-second reload the photo isn't requested again.
3. **Nothing from this screen goes into the offline cache.** Passes and walk-ins hold visitors'
   names and phones, and walk-ins can hold photos.
   - Don't use `OfflineCache`, `Cached<T>` or any `core/offline` provider for them. Load them
     live, as the Repairs tab does.
   - After an error, show an error state with retry, not saved data.
4. **The account choice in the invite sheet.**
   - When more than one account is in view, the first field is "Home", with one option per
     account, labelled with the organisation's name, and nothing chosen.
   - Sending without one shows "Choose which home this visitor is for." and sends nothing.
   - The unit rule then applies within the chosen account.
   - Test 11 also covers this.

## Progress

### What was built
- **Session & routing:**
  - `mobile/lib/core/auth/session.dart`: added nullable `unitId`, `propertyId`, `kind` and `visitorPassesEnabled` (default `false`) to `TenantUnitRef`.
  - `mobile/lib/core/notifications/push_service.dart`: mapped `/tenant/visitors` in `mobileRouteForActionUrl` to `/tenant/visitors` in tenant mode.
  - `mobile/lib/features/tenant/tenant_routes.dart`: added full-screen `/tenant/visitors` route outside the tab shell.
  - `mobile/lib/features/tenant/tenant_more_screen.dart`: added "Visitors" row (`Icons.badge_outlined`) at the top of the More list when any unit on `session.tenantOf` has `visitorPassesEnabled == true`.
- **Pure rules:**
  - `mobile/lib/features/tenant/visitor_rules.dart`: ported the web's gate/walk-in rules with no Flutter imports (`visitorWeekdayOptions`, `passStateMeta`, `formatPassLine`, `walkInAnswerWording`, `isAtGateNow`, `parseTimeMinute`, `validateRepeatForm`, `validateResidentPassForm`).
- **API & models:**
  - `mobile/lib/features/tenant/tenant_api.dart`: added `RepeatScheduleView`, `ResidentVisitorPass`, `ResidentWalkIn`, and 8 `TenantApi` methods (`visitorPasses`, `createVisitorPass`, `cancelVisitorPass`, `resendVisitorPass`, `walkIns`, `approveWalkIn`, `rejectWalkIn`, `walkInPhoto`).
- **Visitors screen & invite sheet:**
  - `mobile/lib/features/tenant/tenant_visitors_screen.dart`: implemented `TenantVisitorsScreen` and `_InviteVisitorSheet` with all four plan review changes:
    1. Single 10-second `Timer.periodic` owned by `_TenantVisitorsScreenState`, cancelled in `dispose`, reloading walk-ins for the accounts currently in view and skipping ticks when a reload is already running or no account is in view.
    2. Walk-in photos fetched once into in-memory `_photoBytes` keyed by walk-in id while `canAnswer && hasPhoto`, and dropped as soon as the walk-in can no longer be answered or leaves the list.
    3. Live loading only — no `OfflineCache`, `Cached<T>`, or `core/offline` providers used; load failures show an error card with retry.
    4. Multi-account invite sheet shows a required "Home" picker first (labelled with organisation name, nothing pre-selected; missing choice shows "Choose which home this visitor is for."), then applies the unit picker rule within the chosen account.
- **Tests (1–13):**
  - `mobile/test/tenant/visitor_rules_test.dart` (tests 1–3).
  - `mobile/test/core/session_test.dart` (test 4).
  - `mobile/test/core/push_routes_test.dart` (test 5).
  - `mobile/test/tenant/tenant_routes_test.dart` (route registration check for `/tenant/visitors`).
  - `mobile/test/tenant/tenant_visitors_test.dart` (tests 6–13, including plan review additions for photo caching across 10s reload and multi-account "Home" picker).

### Done differently
- `mobile/test/tenant/tenant_visitors_test.dart` uses a local `_VisitorsAdapter` instead of modifying `mobile/test/helpers/fake_http.dart` so raw PNG bytes can be returned for `GET walk-ins/:walkInId/photo` without touching shared test helpers.
- `mobile/lib/features/tenant/tenant_visitors_screen.dart` wraps walk-in action buttons in `Expanded` and sets `minimumSize: const Size(0, 40)` on `Wrap`/dialog buttons to work cleanly with `hodiTheme`'s full-width button default (`Size(double.infinity, 52)`).

### Checks run
- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (`Formatted 208 files (0 changed)`).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (`No issues found!`).
- Full Flutter test suite (`flutter_dart-mcp-server` `run_tests` on `mobile/`) — passed (`+363: All tests passed!`).
- Backend E2E suite — not run, because this slice changes no backend code.

### Fixed after review (Claude)

**No bugs found in the app code.** I read the diff against the brief and the four plan review
changes. I checked that `PhoneField` fills its controller with the whole number and that the
server accepts it, and that Nairobi days come from `todayIso`. Then I ran 42 mutants against the
new code:

- **Rules:** 17 mutants (form limits, the 24:00 rules, wording, labels, Nairobi days). All
  killed.
- **Screen:** 19 mutants. 12 killed on the first run.
- **API, session, push link, More tab:** 6 mutants. All killed.

**Test gaps fixed** (each mutant killed after the fix):

- **`tapAndWait` gives up quietly** after 3 seconds if its condition never holds. So test 9
  ("a failed answer reloads the walk-ins") and test 11 ("success reloads the list") passed
  without the reload. Both now assert it.
- **Test 8** checks that one account shows no organisation heading, and the page sizes the
  brief sets (50 passes, 20 walk-ins).
- **Test 11** types the name with spaces around it and checks that the body sends it trimmed.
- **New test:** "Let in" and "Turn away" are disabled while an answer is being sent, and a
  second tap sends nothing. The fake adapter can now hold a request open (`hold`).
- **New test:** moving "Valid from" past "Valid to" moves "Valid to" with it, and the body
  carries both.

**One mutant can't be tested:** dropping a walk-in's photo bytes from memory once it can't be
answered. The screen already hides the photo then, so nothing on screen changes. The code
drops them as the brief asks.

**Cleanup:** `_submit` in the invite sheet checked for a missing home twice, with the same
message. I removed the first check; the second covers both cases.

**Checks after the fixes** (in `mobile/`):

- `dart format --output=none --set-exit-if-changed lib test`: 208 files, 0 changed.
- `flutter analyze --fatal-infos --fatal-warnings`: no issues.
- `flutter test`: 365 passed.

The backend and web are unchanged, so their suites weren't rerun.

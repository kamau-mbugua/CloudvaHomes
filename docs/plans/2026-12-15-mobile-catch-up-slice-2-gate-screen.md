# Mobile catch-up, slice 2: the gate screen for guards and caretakers

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Slice 1 added visitor passes for
residents (`docs/plans/2026-12-15-mobile-catch-up-slice-1-resident-visitors.md`). Read its
"Plan review changes" and "Fixed after review" first, then the Phase 27 briefs this slice
copies from:

- `docs/plans/2026-12-05-phase-27-slice-1-visitor-passes.md` (the gate screen, codes and QR);
- `docs/plans/2026-12-05-phase-27-slice-2-walk-ins.md` (walk-ins and the guard's decision);
- `docs/plans/2026-12-06-phase-27-slice-5-gate-privacy-settings.md` (masked phones);
- `docs/plans/2026-12-07-phase-27-slice-8-visitor-photos.md` (walk-in photos).

**What's wrong today.** The gate screen only exists in the web app
(`frontend/src/features/gate/GatePage.tsx`). A guard who signs in to the app lands on the
staff tabs (Home, Units, Tenants, Money, More). Their role only has `properties:view`,
`gate:view` and `gate:record`, which none of those tabs is built for. Caretakers, who also
have `gate:record`, have no way to reach the gate from the app.

This slice adds the gate screen to staff mode, with QR scanning through the `mobile_scanner`
package (the owner approved it on 2026-12-15). A guard-only account opens straight on it. It
doesn't change the backend. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### 1. Where it lives, and who lands on it

- **Route:** `/staff/gate`, a full-screen page outside the staff tab shell, like the
  full-screen tenant pages (`staffRoutes()` in `mobile/lib/features/staff/staff_routes.dart`).
  The screen goes in a new `mobile/lib/features/staff/gate/gate_screen.dart`.
- **Guard-only accounts.** Add a Dart copy of the web's `isGuardOnlyPermissions`
  (`frontend/src/features/gate/rules.ts`): true when the permissions include `gate:record`
  and hold nothing besides `gate:record`, `gate:view` and `properties:view`.
  - In `redirectFor` (`mobile/lib/core/router.dart`), a guard-only session in staff mode has
    `/staff/gate` as its home.
  - Any other `/staff…` location redirects to `/staff/gate`.
  - `redirectFor` is pure and already unit-tested, so the rule goes there.
- **Everyone else with `gate:record`** (caretakers, managers, owners) gets a "Gate" item on
  the More tab (`more_screen.dart`), with `Icons.qr_code_scanner`, in the same `can()` style
  as the other items. It pushes `/staff/gate`, which has a back button.
- **The app bar.** Title "Gate", with the organisation's name under it.
  - A guard-only account gets a "Sign out" action there, because it has no More tab.
  - Others get the normal back button and no sign-out.

### 2. The property

- **Which properties:** load `GET /properties?status=ACTIVE&pageSize=100` (`StaffApi`
  already has `propertyRows()`) and keep those with `visitorPassesEnabled: true`. The server
  already limits a guard to their own properties.
- **None:** the web's empty state, "Visitor passes are not switched on" / "Ask your manager to
  switch on visitor passes for your property in Properties."
- **One:** show "Property: {name}" with no picker.
- **More than one:** a "Gate property" picker. The choice is kept on the phone per user,
  under `gate.property.<userId>`, the way `home_scope.dart` keeps the tenant's home. A saved
  property that's no longer in the list falls back to the first one.
- **Changing the property** clears the pass result and reloads everything below.

### 3. "Pass / QR" and "Walk-in"

Two buttons switch the screen between the modes, as on the web. "Pass / QR" is the default.
"Inside now" (section 6) shows in both modes.

### 4. Checking a pass

- **The code box:** "6-digit gate code", digits only, at most 6, with a large centred font.
  "Check" is disabled until there are 6 digits, and reads "Checking…" while it runs.
- **The scanner:** "Scan QR pass" opens a full-screen scanner page (section 7). When it reads
  a code, it closes and the screen sends the token.
- **The request:** `POST /gate/check` with `{ propertyId, code }` or `{ propertyId, qrToken }`.
  A scanned value goes through a Dart copy of `extractQrToken`, which strips the
  `KODIHQ-PASS:` prefix. An empty token sends nothing.
- **On failure** (for example, 429 after too many wrong codes), show the server's message.
- **The result card** uses a Dart copy of the web's `gateResultCard` (heading and detail for
  each verdict, including the repeating schedule's label). It's green for `VALID` and red for
  everything else. When there's a pass, it shows:
  - **Visitor:** "{visitorName} ({visitorPhoneMasked})". The server masks the phone; show it
    as sent.
  - **Visiting:** "Unit {unitNumber} · {residentFirstName}".
  - **"Schedule"** for a repeating pass: "{repeat.label} · until {validTo}". Otherwise
    **"Valid dates"**: the day, or "{from} – {to}".
  - **"Entries today"** for a repeating pass: "{entriesUsedToday, or 0} of {maxEntries}
    today". Otherwise **"Entries"**: "{entriesUsed} of {maxEntries} used".
- **Letting in, only for `VALID`:**
  - an optional "Car plate (optional, e.g. KDA 123A)" field, at most 15 characters;
  - a "Let in" button that sends `POST /gate/passes/:id/entry` with `{ plate }`, or no plate
    when the field is empty after trimming. It reads "Recording…" while sending.
  - On success it says "Visitor checked in.", clears the code, plate and result, and reloads
    "Inside now".

### 5. Walk-ins

**The form** ("Record walk-in visitor"):

- **Unit:** from `GET /gate/units?propertyId=`. Each option reads "Unit {number}", plus
  " (vacant)" when `hasResidents` is false. Required.
- **Visitor full name:** 2 to 80 characters, required.
- **Phone:** optional, with the app's `PhoneField`. Send nothing when it's empty.
- **Car plate** (optional, at most 15) and **Reason** (optional, e.g. delivery, at most 80).
- **The photo**, only when `meta.visitorPhotos` from `GET /gate/walk-ins` is true:
  - first the notice, word for word from the web's `visitorPhotoNoticeText(days)`, with
    `meta.visitorPhotoDays`;
  - then "Take photo (optional)", which opens the **camera only**, never the gallery;
  - once taken, a preview with "Retake" and "Remove".
- **"Ask resident"** is disabled until there's a unit and a name of at least 2 characters. It
  reads "Asking resident…" while sending.

**The photo is handled like slice 8 on the web:**

- **Upload only when the walk-in is saved**, never when the photo is taken. A retaken or
  removed photo never leaves the phone.
- **Shrink and re-encode it as JPEG** the way `pickPhoto` does (`staff/more/photo.dart`), but
  without the gallery choice. Then delete the picker's file from the phone once the bytes
  are read. Keep only the bytes in memory until the walk-in is saved or the form is cleared.
- **Upload with purpose `WALK_IN_PHOTO`** (`StaffApi.upload`), then send its id as
  `photoUploadId` in `POST /gate/walk-ins`.
- **iOS:** update `NSCameraUsageDescription` in `ios/Runner/Info.plist` to "Take photos of
  meter readings, expense receipts and visitors at the gate, and scan visitor passes."

**Sending:** `POST /gate/walk-ins` with `propertyId`, `unitId`, `visitorName` trimmed, and
`visitorPhone`, `plate`, `reason` and `photoUploadId` only when present.

- On success, say "Resident asked about {name}." when `noticesSent` is more than 0, or
  "Walk-in recorded for empty Unit {number}. You can decide now." when it's 0. Then clear the
  form, keeping the unit, and reload the walk-ins.
- On failure, show the server's message and keep the form.

**The walk-in cards.** Show each walk-in from `GET /gate/walk-ins?propertyId=` that has no
`entryEventId`, in walk-in mode. Use a Dart copy of the web's `walkInCardState` and
`formatCountdown` (`frontend/src/features/gate/walkInRules.ts`) for the heading and detail.

- **The border:** green for approved, red for rejected, amber otherwise.
- **The text:** "{visitorName} · Unit {number}", the heading as a badge, and the detail plus
  " · {reason}" and " · {plate}".
- **The photo,** when `hasPhoto` and `photoUploadId` are set. Load it with
  `ApiClient.bytes('/uploads/:photoUploadId/content')`, with no width. Show it from memory
  only, fetched once per walk-in, and drop it when the card goes. This follows slice 1's rule.
- **`canGuardDecide`:** "Let in" and "Turn away" send `POST /gate/walk-ins/:id/decide` with
  `{ admit: true | false }`. They say "Walk-in admitted by guard." or "Walk-in turned away.".
- **`canEnter`:** "Let in" sends `POST /gate/walk-ins/:id/entry` with `{}`, says "Walk-in
  visitor checked in.", and reloads the walk-ins and "Inside now". It reads "Recording…"
  while sending.
- **While a request is running,** that card's buttons are disabled. On failure, show the
  server's message and reload the walk-ins.

**Keep it fresh:** while any walk-in is `PENDING` with no `entryEventId`, reload the walk-ins
every 5 seconds, as the web does. Stop when none are pending, and when the screen closes. The
screen owns the one timer (slice 1, plan review change 1).

### 6. Inside now

- **Load:** `GET /gate/inside?propertyId=`. The heading reads "Inside now ({count})", with a
  "Refresh" button.
- **Empty:** "No visitors currently inside."
- **Each row:**
  - the visitor's name, with a "Walk-in" badge when `source` is `WALK_IN`;
  - "Unit {unitNumber}", then " · {residentFirstName}" and " · {plate}" when present, then
    " · {enteredAt}" (`formatTimestamp`);
  - a "Left" button that sends `POST /gate/events/:entryId/exit` with `{}`, says "Visitor
    marked out.", and reloads the list.
- **Pull-to-refresh** reloads everything on the screen.

### 7. The QR scanner

- **Add `mobile_scanner: ^7.5.1`** to `mobile/pubspec.yaml`. It resolves with the current
  packages on Flutter 3.41.1. Commit the updated `pubspec.lock`. No other package changes,
  and no upgrades.
- **The scanner page** is a new `mobile/lib/features/staff/gate/qr_scan_page.dart`:
  - `MobileScanner` with `formats: [BarcodeFormat.qrCode]`, the back camera, and a "Cancel"
    button;
  - the first barcode with a non-empty `rawValue` closes the page and returns that value;
  - later detections are ignored, so one scan sends one check;
  - the controller is disposed when the page closes.
- **When the camera can't start** (permission refused, no camera), close the page and say
  "Could not access the camera. Type the 6-digit code instead." This is the web's wording.
- **Tests can't run a camera.** Open the scanner through one small seam the widget tests can
  replace: a provider returning `Future<String?> Function(BuildContext)`. The app's value
  pushes the scanner page; tests return a fixed string or null.
- **Platforms:**
  - Android: the plugin adds the `CAMERA` permission itself. `minSdk` is already 23.
  - iOS: 15.5 is supported. The camera text changes as in section 5.
  - Don't change the Podfile, Gradle files or other native settings unless the build fails
    without it. If it does, stop and say so.

### 8. Where the code goes

- **Pure rules:** a new `mobile/lib/features/staff/gate/gate_rules.dart`, with no Flutter
  imports. It holds:
  - `isGuardOnlyPermissions`, `extractQrToken` and `gateResultCard`;
  - `walkInCardState` and `formatCountdown`;
  - the photo notice text;
  - the check-result field lines.
- **Models and API calls:** a new `mobile/lib/features/staff/gate/gate_api.dart`, with
  `GateCheckResult`, `GateCheckPass`, `GateInsideItem`, `GateUnitOption`, `GateWalkIn` and the
  walk-ins response with its `meta`. Calls go through `ApiClient`, parsed leniently like
  `staff_models.dart`. Photo uploads reuse `StaffApi.upload`.
- **No offline cache.** As in slice 1: nothing here uses `OfflineCache`, `Cached<T>` or
  `core/offline`. Visitors' names, plates and photos are only ever loaded live.

## Out of scope

- **Staff lists of passes and walk-ins,** gate reports, CSV exports and gate settings: office
  work, kept on the web.
- **Repeating passes set up by the office.**
- **Push notifications to guards.** The 5-second reload covers walk-ins.
- **Several gates per property** (not in Phase 27 either).
- **Any backend or web change.** If the API is missing something this brief needs, stop and
  say so.
- **Version numbers and store settings.**
- **`hodi_app/`.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for these
   files and their tests:
   - the files these decisions name;
   - `pubspec.yaml` and `pubspec.lock`, for `mobile_scanner` only;
   - `ios/Runner/Info.plist`, for the camera text only.

   Don't change other mobile code, the backend or the frontend.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the guard-only rule in `redirectFor`, and the locations it sends where;
   - the models' fields and the API method signatures;
   - how the scanner seam works in the app and in tests;
   - how the 5-second reload starts and stops;
   - how the walk-in photo is taken, kept, uploaded and cleared, including deleting the
     picker's file;
   - the tests you will add, and the existing tests you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or other packages.
6. **Also build the Android debug app once** (`flutter build apk --debug`) to prove the new
   plugin compiles. Say so in Progress. If you have Xcode, also run `flutter build ios
   --no-codesign --debug`; if you don't, say so.
7. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
8. This slice changes no backend code, so the backend e2e suite isn't needed. Say so in
   Progress.
9. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **API** (`backend/src/modules/gate/gate.controller.ts` and `walk-ins.controller.ts`, DTOs
  in `gate.dto.ts`):
  - `POST /gate/check`, `POST /gate/passes/:id/entry`, `POST /gate/events/:entryId/exit` and
    `GET /gate/inside`, all needing `gate:record`;
  - `GET /gate/units` and `GET /gate/walk-ins`, which returns `{ data, meta }` unwrapped;
  - `POST /gate/walk-ins`, `POST /gate/walk-ins/:id/decide` and
    `POST /gate/walk-ins/:id/entry`;
  - `POST /uploads` (multipart, `purpose`) and `GET /uploads/:id/content`.

  Response shapes are in `frontend/src/features/gate/types.ts`: `GateCheckResult`,
  `GateInsideItem`, `GateUnitOption`, `GateWalkInItem` and `GateWalkInsResponse`.
- **Web:**
  - `frontend/src/features/gate/GatePage.tsx`;
  - the rules in `rules.ts`, `walkInRules.ts` and `gateSettingsRules.ts`
    (`visitorPhotoNoticeText`), with their tests;
  - `/gate` in `frontend/src/App.tsx`.
- **App:**
  - `mobile/lib/core/router.dart` (`redirectFor`), `features/staff/staff_routes.dart`,
    `more/more_screen.dart` (`can()`);
  - `staff_api.dart` (`propertyRows()`, `upload()`), `more/photo.dart` (`pickPhoto`);
  - `core/widgets/phone_field.dart`, `core/dates.dart` (`formatDay`, `formatTimestamp`);
  - `features/tenant/home_scope.dart`, the pattern for a choice saved per user;
  - `features/tenant/tenant_visitors_screen.dart`, slice 1's timer, photo handling and live
    loading.
- **App tests:**
  - `mobile/test/core/router_test.dart` (`redirectFor`);
  - `test/staff/` (`routes_test.dart`, `permissions_test.dart`, `helpers.dart`);
  - `test/tenant/tenant_visitors_test.dart`, whose adapter can return bytes and hold a
    request open.

## Tests that must exist

All `flutter test`.

**Rules** (`gate_rules.dart`)

1. **`isGuardOnlyPermissions`:**
   - true for the Guard role's three permissions;
   - false without `gate:record`;
   - false with any other permission added, such as the caretaker's;
   - false when empty.
2. **`extractQrToken`:** strips `KODIHQ-PASS:` and surrounding spaces, and leaves other text
   as it is.
3. **`gateResultCard`:**
   - every verdict's heading and tone;
   - `NOT_TODAY` and `OUTSIDE_HOURS`, with and without a schedule label.
4. **`walkInCardState` and `formatCountdown`:**
   - every branch, including:
     - "Already inside" when there's an entry;
     - "No resident in this unit" when no notices were sent;
     - the countdown while waiting;
     - "No answer from resident" once it reaches 0;
   - `formatCountdown(125)` is "2:05", and a negative number gives "0:00".
5. **The photo notice:** the exact text with 30 days and with 7.

**Routing**

6. **`redirectFor`:**
   - a guard-only staff session goes from `/`, `/staff` and `/staff/units` to `/staff/gate`,
     and stays on `/staff/gate`;
   - a caretaker stays on `/staff` and can open `/staff/gate`.
7. **The More tab:**
   - "Gate" shows with `gate:record` and not without it;
   - it opens `/staff/gate`.

**Screen** (widget tests with a fake HTTP client)

8. **Properties:**
   - none with passes on shows "Visitor passes are not switched on";
   - one shows "Property: {name}" with no picker;
   - with two, changing the picker reloads "Inside now" for the new property and clears a
     shown result.
9. **Checking a code:**
   - "Check" stays disabled until there are 6 digits;
   - a `VALID` result shows the card, the masked phone and the fields;
   - "Let in" with a plate sends `{ plate }`, and without one sends no plate;
   - success says "Visitor checked in.", clears the result and reloads "Inside now";
   - a `USED_UP` result shows "No entries left" with no "Let in";
   - a 429 shows the server's message.
10. **Scanning:**
    - with the seam returning `KODIHQ-PASS:tok123`, "Scan QR pass" sends
      `{ propertyId, qrToken: 'tok123' }`;
    - with null, nothing is sent.
11. **Walk-ins:**
    - "Ask resident" is disabled until there's a unit and a name;
    - the body trims the name and leaves out empty optional fields;
    - each success message for `noticesSent` above 0 and equal to 0;
    - the cards:
      - a pending card shows the countdown;
      - `canGuardDecide` gives "Let in" and "Turn away", which send `decide` with
        `admit: true` and `false`;
      - `canEnter` gives "Let in", which sends `entry` and reloads "Inside now";
    - a failed decide shows the server's message.
12. **Walk-in photos:**
    - with `visitorPhotos` false, there's no notice and no photo button;
    - with it true, the notice shows with the organisation's days;
    - a taken photo is uploaded only when "Ask resident" is pressed, and its id goes in the
      body;
    - "Remove" before saving means no upload and no `photoUploadId`;
    - the guard's card loads `/uploads/:id/content` once across reloads.

    The camera goes through a seam too, the same way as the scanner.
13. **Reloading:**
    - with a pending walk-in, the walk-ins are fetched again after 5 seconds;
    - with none pending, they aren't;
    - after the screen closes, they aren't.
14. **Inside now:**
    - the rows show their text and the "Walk-in" badge;
    - "Left" sends `exit` once and reloads;
    - an empty list shows "No visitors currently inside."
15. **Guard-only app bar:** "Sign out" shows for a guard-only session and not for a caretaker.

## Plan review changes (added at plan review)

1. **The guard-only redirect covers `/staff…` only.** The plan adds a catch-all, "if
   guard-only and not on `/staff/gate`, go to `/staff/gate`", after the mode checks. Don't.
   The brief's rule is narrower:
   - a guard-only session's staff home is `/staff/gate`;
   - a `/staff…` location other than `/staff/gate` redirects there.

   Locations for other modes already go home through the existing mode checks. A catch-all
   would also catch any route added later outside `/staff`, such as shared account pages.
   Test 6 also checks that `/staff/more` goes to `/staff/gate`.
2. **A guard-only account gets the account menu, not a bare "Sign out".** A guard has no More
   tab and no drawer. The shared `AccountButton` (`core/widgets/account_sheet.dart`) is the
   only way they can reach:
   - "Profile & password";
   - "Where you're signed in";
   - "Delete account", which the app stores require to be reachable inside the app;
   - "Sign out".

   So the gate screen's app bar shows `AccountButton` for a guard-only session. A caretaker
   or manager who opened it from More gets the back button and no `AccountButton`, as the
   brief says. Test 15 checks:
   - the guard-only session shows `AccountButton`, and opening it shows "Sign out" and
     "Delete account";
   - the caretaker sees neither the button nor those items.

Everything else in the plan stands. That includes `staffRoutes()` returning
`List<RouteBase>`, which only `router.dart` and `test/staff/routes_test.dart` call.

## Progress

### What was built
- **Dependencies & iOS plist:**
  - `mobile/pubspec.yaml` and `mobile/pubspec.lock`: added `mobile_scanner: ^7.5.1` (no other package changes or upgrades).
  - `mobile/ios/Runner/Info.plist`: updated `NSCameraUsageDescription` to `"Take photos of meter readings, expense receipts and visitors at the gate, and scan visitor passes."`.
  - `mobile/ios/Podfile.lock`: updated by `pod install` during the iOS build attempt.
- **Pure gate rules:**
  - `mobile/lib/features/staff/gate/gate_rules.dart` (no Flutter imports): `isGuardOnlyPermissions`, `extractQrToken`, `gateResultCard`, `walkInCardState`, `formatCountdown`, `visitorPhotoNoticeText`, `defaultVisitorPhotoDays`, `gatePassScheduleField`, `gatePassEntriesField`.
- **Gate API & per-user property store:**
  - `mobile/lib/features/staff/gate/gate_api.dart`: `GateProperty`, `GateRepeatSchedule`, `GateCheckPass`, `GateCheckResult`, `GateInsideItem`, `GateUnitOption`, `GateWalkIn`, `GateWalkInsMeta`, `GateWalkInsResponse`, `GateApi` (`gateApiProvider`), and `GatePropertyStore` (`gate.property.<userId>`). Live-only, no offline cache.
- **QR scanner & gate screen:**
  - `mobile/lib/features/staff/gate/qr_scan_page.dart`: full-screen `MobileScanner` page (`BarcodeFormat.qrCode`, back camera, Cancel button, single-detection guard, camera-error fallback message) and `qrScannerProvider` seam.
  - `mobile/lib/features/staff/gate/gate_screen.dart`: `GateScreen` (Pass / QR check, Let in with optional plate, Walk-in form & cards, camera-only `captureWalkInPhoto` via `walkInCameraProvider` that compresses to JPEG and deletes the picker's temp file, upload-on-save `WALK_IN_PHOTO`, single-fetch in-memory card photos, single 5-second reload timer while any walk-in is pending with no entry, Inside now with Walk-in badge and Left, pull-to-refresh). Guard-only app bar shows `AccountButton` (plan review change 2); caretaker/other staff get the normal back button and no `AccountButton`.
- **Routing & More tab:**
  - `mobile/lib/core/router.dart`: guard-only staff home is `/staff/gate`, and `/staff…` locations other than `/staff/gate` redirect to `/staff/gate` (plan review change 1, no catch-all); spreads `...staffRoutes()`.
  - `mobile/lib/features/staff/staff_routes.dart`: returns `List<RouteBase>` with `/staff/gate` outside `StatefulShellRoute.indexedStack`.
  - `mobile/lib/features/staff/more/more_screen.dart`: added **Gate** (`Icons.qr_code_scanner`) in `dayToDay` when `can(ref, 'gate:record')`, pushing `/staff/gate`.
- **Tests (1–15):**
  - `mobile/test/staff/gate_rules_test.dart` (tests 1–5).
  - `mobile/test/core/router_test.dart` (test 6, including `/staff/more` → `/staff/gate`).
  - `mobile/test/staff/routes_test.dart` (updated `routes: staffRoutes()`).
  - `mobile/test/staff/gate_screen_test.dart` (tests 7–15, including `AccountButton` with Sign out and Delete account for guard-only in test 15).

### Done differently
- `mobile/lib/features/staff/gate/gate_screen.dart` triggers `_loadProperties()` via `WidgetsBinding.instance.addPostFrameCallback` instead of synchronously inside `initState()` so widget tests don't hit pending `FakeAsync` timers from Dio.

### Checks run
- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (`Formatted 214 files (0 changed)`).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (`No issues found!`).
- Full Flutter test suite (`flutter_dart-mcp-server` `run_tests` on `mobile/`) — passed (`+385: All tests passed!`).
- Android debug build: `cd mobile && flutter build apk --debug --flavor dev -t lib/main_dev.dart` — passed (`Built build/app/outputs/flutter-apk/app-dev-debug.apk`).
- iOS debug build: `cd mobile && flutter build ios --no-codesign --debug` (Xcode 27.2) — `pod install` succeeded, but Xcode failed with pre-existing `Target Integrity` errors in `ios/Pods/Pods.xcodeproj` because several third-party pods have `IPHONEOS_DEPLOYMENT_TARGET` set to 9.0–13.0 while Xcode 27.2 requires 15.0–27.2.x. Left `ios/Podfile` untouched as instructed ("Don't change the Podfile... If it does, stop and say so").
- Backend E2E suite — not run, because this slice changes no backend code.

### Fixed after review (Claude)

Reviewed against the brief and both plan review changes. The code matches the web gate
screen and API shapes, and no app code changed. The fixes below are all in tests.

- **Mutation testing.** 77 mutants across the rules, router, More item, routes, API and
  screen. 59 were caught at first; 16 of the 18 survivors are now caught by stronger tests.
  Two are accepted:
  - S9, releasing a walk-in card's photo from memory once the card is gone. It can't be
    seen on screen.
  - S22b, the second guard in "Left". The row's button is already disabled while its exit
    is sent, and testing the guard through another row would lock in a silently ignored
    tap.
- **`gate_rules_test.dart`:** new "Pass card fields" tests for `gatePassScheduleField` and
  `gatePassEntriesField`. They cover a repeating pass with and without a label, a one-day
  pass, entries used, and entries today with and without a count. Nothing tested these
  before.
- **`gate_screen_test.dart`:**
  - The fake server can hold a request open (`hold`).
  - Test 8: opening the screen again picks the saved property straight away.
  - Test 9: the plate is entered with spaces and sent trimmed.
  - Test 10: a QR code with only the `KODIHQ-PASS:` prefix sends nothing.
  - Test 11:
    - "Ask resident" stays disabled with a name but no unit, and with a one-letter name;
    - the waiting card shows its reason and plate;
    - a walk-in already inside gets no card;
    - both card buttons are disabled while a decision is sent;
    - the walk-ins reload after a decision that succeeds and after one that fails.
  - Test 14:
    - a pass visitor shows without the "Walk-in" badge;
    - "Left" is disabled while its exit is sent, and one exit goes out;
    - only that row leaves;
    - the empty text shows after Refresh.
- **Checks:** `dart format`, `flutter analyze --fatal-infos --fatal-warnings` and
  `flutter test` (387) pass.
- **iOS build, not caused by this slice.** Xcode 27.2 refuses pods that target iOS below
  15. The app's existing pods include many at 9.0–13.0 (GoogleUtilities, nanopb,
  SDWebImage, libwebp, `image_picker_ios`, `url_launcher_ios`, `share_plus` and others).
  `mobile_scanner` adds one more at 12.0. The usual fix sets every pod's deployment target
  to 15.5 in the Podfile's `post_install`. That's left for a separate change.
- **`ios/Podfile.lock`:** `pod install` added `mobile_scanner`. It belongs with this slice.

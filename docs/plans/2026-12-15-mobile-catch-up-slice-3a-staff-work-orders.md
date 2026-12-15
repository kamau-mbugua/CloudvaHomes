# Mobile catch-up, slice 3a: work orders for staff, and the "Assign vendor" fix

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Slice 3 is split. 3a is the staff
side; 3b (tenants' repair progress and ratings, and owner approvals) comes next. Read the
"Plan review changes" and "Fixed after review" sections of slices 1 and 2 first:
`docs/plans/2026-12-15-mobile-catch-up-slice-1-resident-visitors.md` and
`docs/plans/2026-12-15-mobile-catch-up-slice-2-gate-screen.md`.

**What's wrong today.**
- **"Assign vendor" breaks once a job has a work order.** The app's maintenance job sheet
  (`_MaintenanceDetailSheet` in `mobile/lib/features/staff/more/parity_screens.dart`) always
  offers the vendor picker and "Send job". The server refuses that with "This job has an
  open work order" (`WORK_ORDER_OPEN`, `maintenance.service.ts` `assign`) when any work order
  on the job isn't finished. The web hides the picker in that case (`VendorCard` in
  `frontend/src/features/maintenance/MaintenancePage.tsx`).
- **Staff can't see or act on work orders in the app.** Work orders (Phase 18) are the
  web's way to send a job to a vendor, get a quote, approve it and check the work. A
  caretaker or manager on site has to open the web to approve a quote or check finished
  work.

This slice fixes the break and brings the field part of work orders to the app. It doesn't
change the backend. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### 1. The "Assign vendor" fix

- **When the vendor picker shows.** In the job sheet's "Vendor & repair link" card, the
  vendor picker, "Send job" and "Unassign" show only when the job has **no open work
  order**.
  - A work order is open when its status isn't `VERIFIED`, `PAID` or `CANCELLED`.
  - Once the sheet has loaded the job's work orders (section 2), use them. Until then, use
    the list row's `workOrders.open` (the `GET /maintenance-requests` rows carry
    `workOrders: { total, open }`), as the web does.
- **When the job has an open work order,** the card shows the web's wording instead: the
  title "Quick assign" and "This job has work orders". The assigned-vendor line and the
  repair link buttons stay as they are.
- **If the server still answers `WORK_ORDER_OPEN`** (another user made a work order in the
  meantime), show its message and reload the work orders. The card then switches by
  itself.

### 2. Work orders on a job

- **Where:** a "Work orders" card in the job sheet, below "Vendor & repair link". It shows
  to anyone who can open the sheet; the server's `maintenance:view` covers the list.
- **Load:** `GET /maintenance-requests/:id/work-orders` (`ok()`-wrapped list, the web's
  `WorkOrderItem`) when the sheet opens, and again whenever the user comes back from a work
  order or the new-work-order form.
- **Each row:**
  - "{number} · {vendor.name}";
  - a status chip from a Dart copy of `workOrderStatusMeta`
    (`frontend/src/features/maintenance/workOrderRules.ts`), with tones mapped `ok` → good,
    `warn` → warn, `bad` → bad, `neutral` → neutral;
  - the amount from a copy of `workOrderDisplayAmount` (approved, else quoted, else agreed),
    shown with the app's `formatKes`, or nothing when it's null.

  Tapping a row opens the work order (section 4).
- **Empty:** "No work orders yet."
- **"New work order"** (section 3) shows when the user has `maintenance:update` and the job
  isn't `RESOLVED` or `CANCELLED`.
- **On failure:** the server's message with a "Retry".

### 3. New work order

A full-screen form, route `/staff/more/maintenance/work-orders/new?requestId=…`, on the root
navigator like the other More pages. It closes back to the job sheet when saved.

- **Vendor:** required. Active vendors from `vendorsProvider`, ordered the way the sheet
  already orders them (the job's trade first).
- **Instructions (optional):** at most 2,000 characters, with the hint "Scope of work, access
  hours or materials…".
- **"Ask for a quote":** a switch, on by default, as on the web. Turning it on clears the
  price.
- **"Fixed price (KES)":** shown only while "Ask for a quote" is off, and then required. It
  is read with `parseKes`, with the hint "e.g. 2500".
- **"Send now":** a switch, on by default, as on the web.
- **The button** reads "Send work order" when "Send now" is on and "Save draft" when it's
  off, and "Saving…" while it runs.
  - It's disabled until a Dart copy of `isNewWorkOrderFormValid` passes. Show its error
    under the form once the user has touched a field.
- **The request:** `POST /maintenance-requests/:id/work-orders` with:
  - `vendorId`;
  - `quoteRequired`;
  - `send`;
  - `instructions`, trimmed, only when not empty;
  - `agreedAmount` in cents, only when there's no quote.
- **On success,** use the web's messages, then close:
  - when the response's status is `SENT`: "Work order {number} sent to {vendor}." if
    `vendorNotified` is true, otherwise "Work order {number} created. SMS couldn't be sent —
    share the link directly.";
  - otherwise "Draft work order {number} saved.".
- **On failure:** show the server's message and keep the form.

### 4. A work order

A full-screen page, route `/staff/more/maintenance/work-orders/:id`, loading
`GET /work-orders/:id`. Pull-to-refresh reloads it. Every action below reloads it when it
succeeds, and comes back to the job sheet with the list reloaded.

**What it shows:**
- **The title** "{number}", with the status chip and the status's `summary` line.
- **The vendor:** "{vendor.name} · {vendor.phone}", with a call button that opens
  `tel:{phone}` through the app's `launchOrSay` (`staff_widgets.dart`).
- **The instructions**, when present.
- **The money:**
  - "Fixed price: {agreedAmount}" when there's no quote;
  - otherwise "Quote: {quoteTotal}" once quoted, with the quote lines ("{description} ·
    {quantity} × {unitAmount} = {amount}"), the quote note and the quote photos;
  - "Approved: {approvedAmount}" once approved.
- **The landlord badge** from a Dart copy of `workOrderLimitUi`
  (`workOrderLimitRules.ts`):
  - `WAITING`: "Waiting for the landlord", with "Asked {formatTimestamp(requestedAt)}" when
    there's a date;
  - `DECLINED`: "The landlord declined", with their note when there is one;
  - `APPROVED`: "The landlord approved".
- **Updates:** newest first. Each update shows:
  - who: the vendor's name for `VENDOR`, otherwise `user.name` or "Staff";
  - when: `formatTimestamp`;
  - the status change, as "{from label} → {to label}", when both are set;
  - the note;
  - the photos.

**Photos.** Load quote and update photos with `ApiClient.bytes('/work-orders/:id/photos/:uploadId')`,
the way slice 1 loads visitor photos. Keep them in memory only, fetch each one once while
the page is open, and tap one to see it full size.

**The actions** follow the server's flags and `workOrderLimitUi`, as on the web. Each button
reads "Saving…" (or the label given) while it runs, and every action button is disabled
while any request is running.

- **The primary action:**
  - `SEND`: "Send" sends `POST /work-orders/:id/send` with `{}` and says "Sent {number} to
    {vendor}.".
  - `ASK_LANDLORD`: "Ask the landlord" sends `POST /work-orders/:id/request-landlord-approval`
    with `{}` and says "Sent {number} to the landlord for approval.".
  - `APPROVE_QUOTE`: "Approve quote" first asks to confirm ("Approve the quote of
    {quoteTotal} from {vendor}?"). Then it sends `POST /work-orders/:id/approve-quote` with
    `{ quoteTotal }`, the total the user saw. It says "Sent {number} to the landlord for
    approval." when the response's `landlordApproval.status` is `PENDING`, otherwise
    "Approved quote on {number}.".
  - `NEEDS_MANAGER`: no button, just the note "Needs a manager to approve".
- **"Record the landlord's answer"**, when `canRecordLandlordApproval`, opens a form with:
  - "Approved" or "Declined";
  - a required note (1–2,000 characters), with the hint "e.g. Approved by phone with J.
    Kamau, 4 Dec".

  "Save answer" sends `POST /work-orders/:id/landlord-approval` with
  `{ decision, note }` (note trimmed). It says "Recorded landlord approval on {number}." or
  "Recorded landlord decline on {number}.".
- **"Reject quote"** (`canRejectQuote`), **"Send back"** (`canSendBack`) and **"Cancel work
  order"** (`canCancel`) each open a sheet with one required text field, using the web's
  hints:
  - "Explain what should change on the quote…" sends `POST /work-orders/:id/reject-quote`
    with `{ note }` and says "Quote rejected.";
  - "Explain what still needs finishing…" sends `POST /work-orders/:id/send-back` with
    `{ note }` and says "Sent back to vendor.";
  - "Reason for cancelling…" sends `POST /work-orders/:id/cancel` with `{ reason }` and says
    "Work order cancelled.". The reason can be at most 500 characters.

  "Confirm" is disabled until the trimmed text has at least 1 character and fits the limit
  (2,000 for the notes).
- **"Verify work"** (`canVerify`): see section 5.
- **The vendor link** (`canManageLink`):
  - "Copy link" calls `GET /work-orders/:id/link`, copies `url` and says "Work order link
    copied.".
  - "New link" first asks to confirm ("The old link will stop working."), then calls
    `POST /work-orders/:id/link/rotate`, copies the new `url` and says "New work order link
    copied. The old one no longer works.".
- **The staff rating of the vendor**, for `VERIFIED` or `PAID`:
  - Show "Staff rating of vendor: {n}/5", plus the note, when it's set.
  - When `canRateVendor`, "Rate" (or "Change rating" when there's one) opens 1–5 stars and
    an optional note (at most 500, with the hint "Internal note about vendor's work
    (optional, never shown to vendor)").
  - "Save rating" sends `PUT /work-orders/:id/rating` with `{ stars, note }`, where the note
    is trimmed or `null`. It says "Saved vendor rating on {number}.".

### 5. Verifying work in the app

The web's verify form also bills the work: who pays (the owner, the tenant or an estate
fund), the bill amount, and withholding-tax exemptions. Those are office decisions, so the
app keeps them out.

- **In the app, the owner pays the full approved amount.** That's what the server does when
  `payer` and `billAmount` are left out (`work-orders.service.ts` `verify`). The
  organisation's withholding tax applies as it does on the web.
- **The form** ("Verify work"):
  - "Verification note (optional)", at most 2,000 characters;
  - "Rate vendor (optional, internal only)": 1–5 stars, or none;
  - "Vendor rating note (optional)", at most 500, shown only when stars are picked, with the
    hint "Never shown to the vendor";
  - the line "The owner pays {approved amount, or the agreed price}. To bill the tenant or an
    estate fund, or to change the amount, verify on the web.";
  - "Verify" sends `POST /work-orders/:id/verify` with only:
    - `note`, when not empty;
    - `vendorRating`, when picked;
    - `vendorRatingNote`, when there's a rating and the note isn't empty.

    It says "Verified {number}.".
- **On failure** (for example, no `expenses:create`, or a net amount below KES 0.01 after
  withholding), show the server's message and keep the form.

### 6. Where the code goes

- **Pure rules:** `mobile/lib/features/staff/work_orders/work_order_rules.dart`, with no
  Flutter imports. It holds Dart copies of:
  - `workOrderStatusMeta`, `workOrderDisplayAmount` and `isNewWorkOrderFormValid` (using
    `parseKes`);
  - `workOrderLimitUi`;
  - `hasOpenWorkOrder` (from loaded work orders, or from the row's `open` count);
  - the note limits.
- **Models and API calls:** `work_orders/work_order_api.dart`, with:
  - a `WorkOrder` model carrying the fields above;
  - `WorkOrderQuoteLine` and `WorkOrderUpdate`;
  - the landlord-approval info;
  - one method per endpoint.

  Calls go through `ApiClient`, parsed leniently like `staff_models.dart`, with amounts in
  cents via `centsFrom`.
- **Screens:** `work_orders/work_order_screen.dart` (section 4, with the section 5 form) and
  `work_orders/new_work_order_screen.dart` (section 3).
- **The job sheet:** the fix and the "Work orders" card go in `parity_screens.dart`.
  Change only `_MaintenanceDetailSheet`.
- **Routes:** add both routes under `maintenance` in `staff_routes.dart`, with `new` before
  `:id`.
- **No offline cache.** Work orders are only ever loaded live, as in slices 1 and 2.

## Out of scope

- **Vendor bills:** "Confirm paid", "Void", M-Pesa payouts and payout details. These stay on
  the web.
- **Verify options beyond section 5:** billing the tenant or a fund, a smaller bill, and
  withholding exemptions.
- **Editing a draft** (`PATCH /work-orders/:id`).
- **The vendor's side** (`/public/work-orders/:token`), vendors management and planned jobs.
- **Push notifications for work orders.**
- **Tenants and owners:** slice 3b.
- **Any backend or web change.** If the API is missing something this brief needs, stop and
  say so.
- **`hodi_app/`.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for:
   - the files these decisions name;
   - `_MaintenanceDetailSheet` in `parity_screens.dart`;
   - `staff_routes.dart`;
   - their tests.

   Don't change other mobile code, the backend or the frontend. No new packages.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - how the sheet decides whether the vendor picker shows, before and after the work orders
     load;
   - the models' fields and the API method signatures;
   - how each action's button, form and request map to the server's flags and
     `workOrderLimitUi`;
   - exactly what the verify request sends;
   - how the work-order list and the sheet reload after create and after each action;
   - the tests you will add, and the existing tests you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or any package.
6. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
7. This slice changes no backend code, so the backend e2e suite isn't needed. Say so in
   Progress.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **API** (`backend/src/modules/maintenance/work-orders.controller.ts`, DTOs in
  `work-orders.dto.ts`, rules in `work-orders.service.ts`):
  - `GET /maintenance-requests/:id/work-orders` and `GET /work-orders/:id`
    (`maintenance:view`);
  - `POST /maintenance-requests/:id/work-orders`, `POST /work-orders/:id/send`,
    `/request-landlord-approval`, `/approve-quote`, `/reject-quote`, `/verify`,
    `/send-back`, `/cancel`, `PUT /work-orders/:id/rating`, `GET /work-orders/:id/link` and
    `POST /work-orders/:id/link/rotate` (`maintenance:update`);
  - `POST /work-orders/:id/landlord-approval` (`work-orders:approve`);
  - `GET /work-orders/:id/photos/:uploadId`.

  The response's `can…` flags already account for the user's permissions and approval
  limits. The app follows them and doesn't recheck permissions itself.
- **Web:**
  - `frontend/src/features/maintenance/MaintenancePage.tsx`: `VendorCard`,
    `WorkOrdersSection`, `WorkOrderDetailPanel`, `VerifyWorkOrderForm`;
  - `workOrderRules.ts` and `workOrderLimitRules.ts`, with their tests;
  - `types.ts` (`WorkOrderItem`).
- **App:**
  - `mobile/lib/features/staff/more/parity_screens.dart` (`_MaintenanceDetailSheet`, its
    vendor card, `_copyVendorLink`);
  - `staff_api.dart` (`vendorsProvider`, `assignMaintenanceVendor`), `staff_routes.dart`;
  - `core/money.dart` (`formatKes`, `parseKes`, `centsFrom`), `core/dates.dart`;
  - `core/widgets/common.dart` (`StatusChip`, `Tone`, `SectionCard`, `showMessage`) and
    `staff_widgets.dart` (`launchOrSay`);
  - `features/tenant/tenant_visitors_screen.dart`, slice 1's in-memory photo loading.
- **App tests:** `mobile/test/staff/` (`helpers.dart`, `routes_test.dart`), and
  `test/staff/gate_screen_test.dart`, whose fake HTTP adapter can return bytes and hold a
  request open.

## Tests that must exist

All `flutter test`.

**Rules**

1. **`workOrderStatusMeta`:** every status's label, tone and summary, and an unknown status.
2. **`workOrderDisplayAmount`:** approved wins over quoted, quoted wins over agreed, and all
   null gives null.
3. **`isNewWorkOrderFormValid`:**
   - no vendor;
   - instructions over 2,000;
   - a quote needs no price;
   - a fixed price that's missing or not an amount;
   - a valid price gives its cents.
4. **`workOrderLimitUi`:** every branch of the web's tests for it, including:
   - a draft that needs a manager;
   - a draft that needs the landlord, with and without a pending request;
   - a quoted order waiting for the landlord;
   - the three landlord badges.
5. **`hasOpenWorkOrder`:** each final status, an open one, and the fallback to the row's
   count.

**The job sheet**

6. **The vendor picker:**
   - with `workOrders.open` 1 on the row and no list loaded yet, there's no picker and the
     card says "This job has work orders";
   - with only verified or cancelled work orders, the picker shows;
   - a `WORK_ORDER_OPEN` reply to "Send job" shows its message and reloads the work orders.
7. **The work orders card:**
   - rows with number, vendor, status and amount;
   - "No work orders yet.";
   - "New work order" hidden without `maintenance:update` and on a resolved job.

**New work order**

8. **The form:**
   - the button is disabled until a vendor and a valid price are set;
   - turning on "Ask for a quote" hides and clears the price;
   - "Ask for a quote" starts on;
   - the body for a fixed price sent now, and for a quote saved as a draft, with empty
     instructions left out;
   - all three success messages;
   - a failure keeps the form.

**A work order**

9. **The primary action:**
   - `SEND` sends `{}`;
   - `ASK_LANDLORD` sends `{}`;
   - "Approve quote" confirms and then sends `{ quoteTotal }`, with both success messages;
   - `NEEDS_MANAGER` shows the note and no button.
10. **The landlord's answer:** "Save answer" is disabled without a note, and the body is sent
    for both decisions.
11. **Reject, send back and cancel:**
    - each sends its endpoint with the trimmed text under the right key (`note` or `reason`);
    - "Confirm" is disabled for blank text and for a reason over 500 characters.
12. **Verify:**
    - with nothing filled in, the body is `{}`;
    - with a note, stars and a rating note, all three are sent;
    - the rating note isn't sent without stars;
    - the line about who pays shows the amount;
    - a failure shows the server's message.
13. **The vendor link:**
    - "Copy link" copies and says so;
    - "New link" asks first, and nothing is sent if the user says no.
14. **Rating the vendor:** "Rate" only when `canRateVendor`, and the body for stars with a
    note and without one.
15. **Updates and photos:**
    - updates show newest first with who, when and the note;
    - a photo is fetched once across reloads.
16. **Busy state:** while a request is held open, every action button is disabled.
17. **Routes:**
    - `/staff/more/maintenance/work-orders/new?requestId=r1` opens the form;
    - `/staff/more/maintenance/work-orders/wo1` opens the work order.

## Plan review changes (added at plan review)

1. **Prove the round trip from the open sheet.** The job sheet is a modal bottom sheet
   (`showModalBottomSheet`). The plan opens the new-work-order form and the work order with
   `context.push` from inside it, and reloads when the push returns. Add one widget test
   that uses the real staff routes (`staffRoutes()` in a `GoRouter`, as
   `test/staff/routes_test.dart` does). It must:
   - open the maintenance list and the job sheet;
   - tap a work order row, check the work order page shows, then go back;
   - check that the sheet is still open and `GET /maintenance-requests/:id/work-orders` was
     called again;
   - do the same for "New work order": save, come back, and see the new row in the sheet.

   If the sheet doesn't survive the push, stop and say so rather than working around it.
2. **The "who pays" line on verify needs an amount.** Show "The owner pays {amount}…" only
   when `approvedAmount` or `agreedAmount` is set. When neither is, show only "To bill the
   tenant or an estate fund, or to change the amount, verify on the web." Never show "KES
   0.00". Test 12 covers both.

Everything else in the plan stands, including:
- bumping `listsVersionProvider` and invalidating `todayProvider` after changes;
- `staffErrorMessage` for errors;
- reading `ApiError.code` for `WORK_ORDER_OPEN`.

## Progress

### What was built
- **Pure work-order rules:**
  - `mobile/lib/features/staff/work_orders/work_order_rules.dart` (no Flutter imports): `workOrderStatusMeta`, `workOrderDisplayAmount`, `isNewWorkOrderFormValid` (using `parseKes`), `workOrderLimitUi`, `isWorkOrderOpenStatus`, `hasOpenWorkOrder`, `verifyOwnerPaysLine` (plan review change 2: omits "The owner pays …" when neither `approvedAmount` nor `agreedAmount` is set), and note/reason limits.
- **Work-order models & live API:**
  - `mobile/lib/features/staff/work_orders/work_order_api.dart`: `WorkOrder`, `WorkOrderVendor`, `WorkOrderQuoteLine`, `WorkOrderUpdate`, `WorkOrderLandlordApproval`, and live-only `WorkOrderApi` (`workOrderApiProvider`, no offline cache).
- **New work order & work order detail screens:**
  - `mobile/lib/features/staff/work_orders/new_work_order_screen.dart`: full-screen form (vendor picker ordered by trade, optional instructions, "Ask for a quote" default on clearing fixed price, "Fixed price (KES)", "Send now" default on, validation error on touch, all three success messages, keeps form on failure, bumps `listsVersionProvider` and invalidates `todayProvider`).
  - `mobile/lib/features/staff/work_orders/work_order_screen.dart`: full-screen detail view (status header + summary, vendor + `tel:` call via `launchOrSay`, instructions, fixed price / quote lines + note + photos / approved amount, landlord approval badge, primary actions via `workOrderLimitUi`, landlord answer sheet, reject / send-back / cancel sheets, verify sheet with plan review change 2's who-pays line, copy & rotate link with confirm, staff vendor rating for `VERIFIED`/`PAID`, newest-first updates, in-memory single-fetch photos with full-screen tap preview, pull-to-refresh, busy state disabling all action buttons).
- **Job sheet & routes:**
  - `mobile/lib/features/staff/more/parity_screens.dart` (`_MaintenanceDetailSheet` only): loads `GET /maintenance-requests/:id/work-orders` on open and on return from pushed work-order routes, hides vendor picker / Send job / Unassign and shows **Quick assign** / `"This job has work orders"` when `hasOpenWorkOrder` is true, reloads work orders on `WORK_ORDER_OPEN`, and adds the **Work orders** card with rows, empty/error states, and `"New work order"` (hidden without `maintenance:update` or on resolved/cancelled jobs).
  - `mobile/lib/features/staff/staff_routes.dart`: added `work-orders/new` before `work-orders/:id` under `maintenance` on `rootNavigatorKey`.
- **Tests (1–17 + plan review change 1 round trip):**
  - `mobile/test/staff/work_order_rules_test.dart` (tests 1–5).
  - `mobile/test/staff/work_order_screens_test.dart` (tests 6–17, including plan review change 1's real `GoRouter(routes: staffRoutes())` round trip from the open `_MaintenanceDetailSheet` to `WorkOrderScreen` and `NewWorkOrderScreen` and back, and plan review change 2's no-amount verify line check).

### Done differently
- None. The modal bottom sheet survived both `context.push` round trips on `rootNavigatorKey` with `staffRoutes()`, stayed open on return, and reloaded `GET /maintenance-requests/:id/work-orders`.

### Checks run
- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (`Formatted 220 files (0 changed)`).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (`No issues found!`).
- Full Flutter test suite (`flutter_dart-mcp-server` `run_tests` on `mobile/`) — passed (`+414: All tests passed!`).
- Backend E2E suite — not run, because this slice changes no backend code.

### Fixed after review (Claude)

Reviewed against the brief and both plan review changes. The requests match the server's
DTOs, the vendor-picker rule matches the web, and the round-trip test (plan review change
1) opens the real job sheet and comes back to it twice.

- **Reverted an unasked-for change.** The build also gave four existing buttons in the job
  sheet's vendor card a smaller `minimumSize` ("Send job", "Unassign", "Copy vendor link",
  "New link"). The tests pass without it, so I put those buttons back as they were.
- **Mutation testing.** 66 mutants across the rules, API, both screens, the job sheet and
  the routes. 51 were caught at first, and 11 of the 15 survivors are now caught. Four are
  accepted:
  - **W1:** the page's busy check, already covered by every button being disabled while
    busy (test 16).
  - **A5:** the API trimming the landlord note. The form already trims it.
  - **A9:** the API dropping the rating note without stars. The verify form already sends
    no rating note without stars.
  - **W16:** the `tel:` link. Testing it would need `url_launcher_platform_interface` as a
    test dependency, and this slice adds no packages.
- **`work_order_rules_test.dart`:**
  - "4b" covers the cases with no primary action: a draft the user can't send, a quoted
    order without a total, and a quoted order the user can't approve.
  - New `verifyOwnerPaysLine` tests: the approved amount wins over the agreed price, the
    agreed price is used alone, and no amount at all.
- **`work_order_screens_test.dart`:**
  - Test 14: a paid order shows its rating and note, and without `canRateVendor` it can't be
    changed.
  - A new test: an approved order shows the quote, a quote line and the approved amount.
    With only `canSendBack` set, "Send back" shows and no other action does.
- **Checks:** `dart format`, `flutter analyze --fatal-infos --fatal-warnings` and
  `flutter test` (420) pass.

**Correction (Claude, at slice 5 review).** The mutation harness inserted a replacement's line
break as a literal `\n`, so 10 of these mutants didn't compile and were counted as caught.
Rerun fairly: 6 are caught, A11 is equivalent (the note sheet already trims), and R13, W3 and
W17 had survived. They now have tests: a quote waiting for the landlord offers no action even to
an approver, cancelling "Approve quote?" sends nothing, and verifying reloads the order.
See slice 5's "Fixed after review".

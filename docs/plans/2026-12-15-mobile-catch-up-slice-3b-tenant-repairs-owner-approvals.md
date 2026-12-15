# Mobile catch-up, slice 3b: repair progress and ratings for tenants, repair approvals for owners

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. This is the second half of slice 3;
3a (staff work orders) is done. Read the "Plan review changes" and "Fixed after review"
sections of slices 1, 2 and 3a first:
- `docs/plans/2026-12-15-mobile-catch-up-slice-1-resident-visitors.md`;
- `docs/plans/2026-12-15-mobile-catch-up-slice-2-gate-screen.md`;
- `docs/plans/2026-12-15-mobile-catch-up-slice-3a-staff-work-orders.md`.

**What's missing today.**
- **Tenants see only "Open", "In progress" or "Resolved".** The web's tenant portal shows
  where a repair is (Reported → Arranged → Under way → Being checked → Resolved), who the
  repairer is, when the agency aims to fix it, and whether it's late. Once a repair is
  resolved, the tenant can rate it once, within 30 days. The app's requests list
  (`mobile/lib/features/tenant/tenant_requests_screen.dart`) shows none of this, and the
  server already sends it all.
- **Owners can't approve repairs in the app.** When a repair costs more than the agency may
  spend alone, the landlord gets an email or SMS asking them to approve it on the web
  (`OwnerRepairsSection` in `frontend/src/features/owner/OwnerPortal.tsx`). The app's owner
  mode has no way to approve or decline.

This slice adds both. It doesn't change the backend. Claude reviews the result against this
file.

## Decisions (Claude, 2026-12-15)

### Part A: tenants

#### 1. The request model

Add these fields to `TenantMaintenanceRequest` (`mobile/lib/features/tenant/tenant_api.dart`),
read from the existing `GET /tenant/accounts/:id/requests` rows
(`maintenance.service.ts`, the tenant view around `stage: tenantStage(...)`):

| Field | JSON | When missing |
|---|---|---|
| `stage` | `stage` | `'REPORTED'` |
| `vendorName` | `vendorName` | `null` |
| `targetAt` | `targetAt` (ISO timestamp) | `null` |
| `late` | `late` | `false` (the server sends `null` when targets are hidden) |
| `rating` | `rating`: `{stars, comment, ratedAt}` | `null` |
| `canRate` | `canRate` | `false` |

Keep `status`: the dashboard still uses it to pick open requests.

#### 2. The request card

On each card in the requests list:
- **The chip** shows the stage, not the status:

  | Stage | Label | Tone |
  |---|---|---|
  | `REPORTED` | Reported | bad |
  | `ARRANGED` | Arranged | warn |
  | `IN_PROGRESS` | Under way | warn |
  | `CHECKING` | Being checked | warn |
  | `RESOLVED` | Resolved | good |
  | `CANCELLED` | Cancelled | neutral |

  An unknown stage shows its raw value with a neutral tone. The labels and tones are the
  web's (`frontend/src/features/tenant/requestProgress.ts`, and the badge in
  `TenantPortal.tsx`).
- **A "Late" chip** (bad tone) next to it when `late` is true.
- **A progress line** under the title, except for cancelled repairs: "Reported → Arranged →
  Under way → Being checked → Resolved". The current step is bold. Later steps are faded.
- **"Repairer: {vendorName}"** when there is one.
- **"We aim to fix this by {day}"** when `targetAt` is set, with the day from
  `formatNairobiDay`. *The web shows this line even once a repair is resolved; the app hides
  it for resolved and cancelled repairs.*
- The description, the reference line and "Update: …" stay as they are.
- **The rating:**
  - When the request has a rating: "Your rating: {stars}/5", then " — {comment}" when there
    is a comment.
  - When `canRate` is true and there is no rating: a "Rate this repair" button.

#### 3. Rating a repair

"Rate this repair" opens a bottom sheet, matching the web's (`RateRepairSheet` in
`TenantPortal.tsx`):
- **Title:** "Rate repair — {number}".
- **"How was the repair?":** five choices, "1 star" to "5 stars". 5 is chosen at first.
- **"Comment (optional)":** at most 500 characters, with the counter showing. Hint: "Share
  anything that went well or could be better…".
- **"Submit rating"** ("Saving…" while saving) and **"Cancel"**.

It sends `POST /tenant/accounts/:tenantId/requests/:requestId/rating` with `{stars}`, plus
`comment` (trimmed) only when the trimmed comment isn't empty. Add
`TenantApi.rateRequest(String tenantId, String requestId, {required int stars, String? comment})`.

- **On success:** close the sheet, show "Thank you for rating this repair.", and reload the
  list by bumping `_tenantRequestsVersionProvider`.
- **On failure:** keep the sheet open and show the server's message (`messageOf`). The
  server's refusals are already plain English: "Only a resolved repair can be rated.",
  "Ratings close 30 days after a repair is resolved." and "This repair has already been
  rated." When the error is a 409, also reload the list, because the request has changed.
- While saving, both buttons are disabled.

#### 4. The tenant dashboard

On the dashboard's "Maintenance" card (`tenant_dashboard_screen.dart`), each open request's
subtitle shows its stage label instead of "In progress" or "Open". Nothing else changes
there.

### Part B: owners

#### 5. Repairs to approve, on the owner overview

Add a "Repairs to approve" card to `OwnerOverviewScreen`
(`mobile/lib/features/owner/owner_screens.dart`), below the balance card (`CurvedHeroCard`)
and above the properties card.

**Loading.** A new `ownerRepairsProvider` (`FutureProvider.autoDispose`) calls
`GET /owner/landlords/:landlordId/work-orders?status=PENDING` and `?status=DECIDED` for every
landlord in `session.ownerOf`, as `ownerOverviewProvider` does for the overview. The server's
`OwnerService.as(landlordId)` sets the landlord for each call, so no context switch is
needed. Each item keeps the landlord ID it came from, because the approve and decline URLs
need it.
- **Waiting:** sorted by `requestedAt`, oldest first, across all landlords.
- **Recent decisions:** sorted by `decidedAt`, newest first, and only the 5 latest. The
  server returns every decision ever made, so the app caps the list.
- **When a property is chosen** on the overview (`selectedOwnerPropertyIdProvider`): only
  items for that property.
- **Pull to refresh** on the overview also reloads this provider.

The item shape is the web's `OwnerWorkOrderItem` (`frontend/src/features/agency/types.ts`):
`id`, `number`, `jobTitle`, `jobDescription`, `property {id, name}`, `unit {id, number}?`,
`vendor {name}`, `agency {name}`, `quoteLines` (`description`, `quantity`, `unitAmount`,
`amount`), `amount`, `decision`, `requestedAt`, `decidedAt`, `decisionNote`.

**What the card shows:**
- **Nothing** while loading for the first time, and nothing when both lists are empty, as on
  the web.
- **On a load error:** a card saying "Couldn't load repairs to approve." with "Try again".
- **Title:** "Repairs to approve ({number waiting})".
- **Hint:** "{agency} will tell the vendor once you approve." With items from more than one
  agency: "The agency will tell the vendor once you approve."
- **When nothing is waiting:** "No repairs waiting for your approval."
- **Each waiting repair**, as a tappable row:
  - "{number} · {jobTitle}", with the amount (`formatKes`) when `amount` isn't null;
  - "{property} · Unit {n}" (or "Whole property") "· Vendor: {vendor}", then
    "· Asked {formatTimestamp(requestedAt)}" when set;
  - "For {landlord name}" when the user owns more than one landlord account.
- **"Recent decisions"**, when there are any. Each row:
  - "{number} · {jobTitle}", with an "Approved" (good) or "Declined" (bad) chip;
  - "{property} · {unit or Whole property} · {vendor}", then "· {amount}" and
    "· {formatTimestamp(decidedAt)}" when set;
  - the decision note, when there is one.

#### 6. Approving or declining

Tapping a waiting repair opens a bottom sheet, matching the web's `OwnerPendingRepairCard`:
- the title, amount, location line, vendor and description;
- the quote lines, each as "{description} · {quantity} × {unitAmount} = {amount}";
- a note field, at most 2,000 characters. Its label is "Note (optional)" with the hint
  "Optional note for the agency…";
- **"Approve"** and **"Decline"**.

"Decline" doesn't send anything yet. It changes the field's label to "Reason for declining
(required)" and its hint to "Tell the agency why you are declining…". The buttons become
**"Confirm decline"**, disabled until the trimmed note isn't empty, and **"Cancel"**, which
goes back to Approve and Decline and keeps the note.

The requests, both to `/owner/landlords/:landlordId/work-orders/:id`, with the item's own
landlord ID:
- **`POST …/approve`** with `{note}` (trimmed) only when the trimmed note isn't empty,
  otherwise `{}`. While it runs, the button reads "Approving…". On success: "Approved
  {number}. {agency} will tell the vendor."
- **`POST …/decline`** with `{note: trimmed note}`. While it runs, the button reads
  "Declining…". On success: "Declined {number}. {agency} has been notified."

On success, close the sheet and reload `ownerRepairsProvider`. On failure, keep the sheet open
and show `messageOf(error)`. On a 404 or 409, also reload the list: someone else may have
decided, or the agency may have changed the work order. The server's 409 says "This work
order has moved on. Refresh to see where it is." While a request runs, every button in the
sheet is disabled.

Approve has no extra confirm dialog. The sheet is the review step, as on the web.

### 7. Where the code goes

- **Tenants:**
  - `mobile/lib/features/tenant/repair_rules.dart` (new, no Flutter imports):
    - `tenantStageLabel`, `tenantStageTone` (returning `'good'`, `'warn'`, `'bad'` or
      `'neutral'`) and `tenantProgressSteps`;
    - `tenantStageDisplay(stage)`, returning the label, `isCancelled` and `activeIndex`;
    - `tenantRatingDisplay(canRate:, hasRating:)`;
    - `showRepairTarget(stage:, targetAt:)`;
    - `tenantRatingBody(stars:, comment:)`.
  - `tenant_api.dart`: the model fields and `rateRequest`.
  - `tenant_requests_screen.dart`: the card and the rating sheet.
  - `tenant_dashboard_screen.dart`: the subtitle only.
- **Owners:**
  - `mobile/lib/features/owner/owner_repair_rules.dart` (new, no Flutter imports):
    - `ownerRepairLocation(propertyName:, unitNumber:)`;
    - `ownerAgencyHint(agencyNames)`;
    - `mergeOwnerRepairs(...)`, which sorts, caps and filters;
    - `ownerDecisionBody(note)`.
  - `mobile/lib/features/owner/owner_repairs.dart` (new): the `OwnerRepair` model,
    `ownerRepairsProvider`, the card and the approve/decline sheet.
  - `owner_screens.dart`: place the card, and reload it on pull to refresh. Nothing else.

## Out of scope

- **Push notifications to owners.** The server tells landlords by email and SMS, with a link
  to the web. Nothing to wire in the app.
- **Owners seeing work orders they weren't asked to approve,** or a work order's full detail.
- **Tenants seeing work-order detail,** photos from the vendor, or changing a rating. A
  rating is one-time on the server.
- **Anything in staff mode.** Slice 3a covered it.
- New routes. Both parts live on existing screens.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for:
   - the files these decisions name, and only the parts they name;
   - their tests.

   Don't change other mobile code, the backend or the frontend. No new packages. Don't
   restyle existing widgets that this slice doesn't otherwise change.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the new model fields and how each is parsed when missing;
   - the rules' signatures;
   - how the rating sheet and the approve/decline sheet build their request bodies;
   - how the requests list and the owner card reload after success and after a 404 or 409;
   - how `ownerRepairsProvider` loads, merges, sorts, caps and filters;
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

- **API:**
  - `GET /tenant/accounts/:id/requests` and
    `POST /tenant/accounts/:id/requests/:requestId/rating`
    (`backend/src/modules/tenant-portal/tenant-portal.controller.ts`). The rating DTO is
    `RateMaintenanceRequestDto`: `stars` from 1 to 5, and `comment` up to 500. The rules are
    in `maintenance.service.ts` `rateForTenant`, and
    `maintenance/tenant-maintenance.rules.ts` (`tenantStage`, `canTenantRate`).
  - `GET /owner/landlords/:landlordId/work-orders?status=PENDING|DECIDED`, and `POST …/:id/approve`
    (`WorkOrderOptionalNoteDto`) and `POST …/:id/decline` (`WorkOrderNoteRequiredDto`), both
    with notes up to 2,000 characters
    (`backend/src/modules/maintenance/owner-work-orders.controller.ts`; `listForOwner`,
    `toOwnerView`, `ownerApprove` and `ownerDecline` in `work-orders.service.ts`).
- **Web:**
  - `frontend/src/features/tenant/requestProgress.ts` (with its tests) and `TenantPortal.tsx`
    (the request card and `RateRepairSheet`);
  - `frontend/src/features/owner/OwnerPortal.tsx` (`OwnerRepairsSection`,
    `OwnerPendingRepairCard`) and `features/agency/types.ts` (`OwnerWorkOrderItem`).
- **App:**
  - `features/tenant/tenant_requests_screen.dart` (`PagedList` with `resetKey`,
    `_tenantRequestsVersionProvider`, the create-request sheet's error handling),
    `tenant_api.dart`, `tenant_dashboard_screen.dart`;
  - `features/owner/owner_screens.dart` (`currentOwnerIdProvider`, `ownerOverviewProvider`,
    `selectedOwnerPropertyIdProvider`, `OwnerOverviewScreen`);
  - `core/money.dart` (`formatKes`, `centsFrom`), `core/dates.dart` (`formatNairobiDay`,
    `formatTimestamp`), `core/api/api_error.dart` (`messageOf`, `ApiError`);
  - `core/widgets/common.dart` (`StatusChip`, `Tone`, `SectionCard`, `showMessage`).
- **App tests:**
  - `mobile/test/tenant/tenant_visitors_test.dart` and `tenant_dashboard_test.dart`, with a
    fake HTTP adapter and a tenant session;
  - `mobile/test/staff/work_order_screens_test.dart`, whose adapter can hold a request
    open.

  There are no tests yet for the requests list or the owner screens. Add
  `mobile/test/owner/`.

## Tests that must exist

**Tenant rules** (`mobile/test/tenant/repair_rules_test.dart`)

1. Every stage's label and tone, and an unknown stage's fallback.
2. `tenantStageDisplay`: each of the five steps gives index 0 to 4. `CANCELLED` gives
   `isCancelled` and -1.
3. `tenantRatingDisplay`:
   - `canRate` without a rating shows the button;
   - with a rating, the saved rating shows and the button doesn't, even when `canRate` is
     true;
   - with neither, nothing shows.
4. `showRepairTarget`: true only when `targetAt` is set and the stage isn't `RESOLVED` or
   `CANCELLED`.
5. `tenantRatingBody`: the comment is trimmed, and a blank comment is left out.

**Tenant screens** (`mobile/test/tenant/tenant_requests_test.dart`)

6. **The card:**
   - the stage chip;
   - "Late" only when `late` is true;
   - the progress line, which is absent for a cancelled repair;
   - "Repairer: …" only with a vendor name;
   - the target day in Nairobi time, hidden once resolved.
7. **Saved rating:** "Your rating: 4/5 — Quick fix", and "Your rating: 3/5" without a
   comment.
8. **Rating with a comment:**
   - the sheet's title, with 5 chosen at first;
   - choosing 4 and a padded comment sends `{stars: 4, comment: 'trimmed'}`;
   - the thank-you message shows;
   - the list reloads, and the button is gone, because the fixture now returns the rating.
9. **Rating without a comment** sends `{stars: 5}`, with no `comment` key.
10. **Refused rating:** a 409 `RATING_CLOSED` keeps the sheet open, shows the server's
    message, and reloads the list.
11. **Busy:** while the rating request is held open, "Submit rating" and "Cancel" are
    disabled.
12. **Dashboard:** the Maintenance card's subtitle shows the stage label. Extend
    `tenant_dashboard_test.dart` for this.

**Owner rules** (`mobile/test/owner/owner_repair_rules_test.dart`)

13. `ownerRepairLocation`: "Unit 4" or "Whole property".
14. `ownerAgencyHint`: one agency name, and more than one.
15. **`mergeOwnerRepairs`:**
    - waiting items are oldest first across landlords;
    - decisions are newest first, capped at 5;
    - a chosen property filters both lists.
16. `ownerDecisionBody`: `{}` for a blank note, and `{note: trimmed}` otherwise.

**Owner screens** (`mobile/test/owner/owner_repairs_test.dart`)

17. **Showing the card:**
    - it's hidden when both lists are empty;
    - the title shows the count;
    - with only decisions, "No repairs waiting for your approval." shows.
18. **Two landlord accounts:**
    - both landlords' `PENDING` and `DECIDED` lists are requested;
    - "For {landlord}" shows on rows. With one account it doesn't.
19. **Approve:**
    - without a note, `{}` is sent to the item's own landlord's URL;
    - with a padded note, the trimmed note is sent;
    - the message shows, the sheet closes, and the lists are requested again.
20. **Decline:**
    - the label changes, and "Confirm decline" stays disabled until the note isn't blank;
    - the trimmed note is sent, and the message shows;
    - "Cancel" goes back to Approve and keeps the note.
21. **Refused:** a 409 `WORK_ORDER_STATE` keeps the sheet open, shows the server's message,
    and reloads the lists.
22. **Busy:** while a request is held open, every button in the sheet is disabled.
23. **Load error, retry and property filter:**
    - a load error shows "Couldn't load repairs to approve." and "Try again" reloads;
    - pulling to refresh the overview reloads the lists;
    - choosing a property hides other properties' repairs.

## Plan review changes (added at plan review)

Antigravity's plan matches this brief, with these changes:

1. **There is no `OwnerAccountRef` type.** `Session.ownerOf` is a list of records:
   `({String landlordId, String name, String orgName})` in `mobile/lib/core/auth/session.dart`.
   Read `landlordId` and `name` from those records. Don't add a type, and don't change
   `session.dart`.
2. **The owner card stays on screen while it reloads.**
   - Build it from the provider's last value (`valueOrNull`), so approving or pulling to
     refresh doesn't make it vanish and come back.
   - It's hidden only on the very first load, and when both lists are empty.
   - The error card shows only when there is no earlier value.

   Test 19 must also check that the card, with its title, is still showing while the
   reload request is held open.
3. **Keep the parts of the brief the plan left out:**
   - the busy labels: "Saving…" on "Submit rating", "Approving…" on "Approve", and
     "Declining…" on "Confirm decline";
   - "For {landlord name}" only when the user owns more than one landlord account;
   - the success messages, which must still show after the sheet closes. Take the
     `ScaffoldMessenger` (or the screen's context) before popping, and don't use the
     sheet's context after it's gone.

## Progress

### What was built
- **Part A — Tenants:**
  - `mobile/lib/features/tenant/repair_rules.dart` (no Flutter imports): `tenantProgressSteps`, `tenantStageLabel`, `tenantStageTone`, `tenantStageDisplay`, `tenantRatingDisplay`, `showRepairTarget`, `tenantRatingBody`.
  - `mobile/lib/features/tenant/tenant_api.dart`: added `TenantRepairRating`, new fields (`stage`, `vendorName`, `targetAt`, `late`, `rating`, `canRate`) on `TenantMaintenanceRequest` keeping `status`, and `TenantApi.rateRequest(...)`.
  - `mobile/lib/features/tenant/tenant_requests_screen.dart`: updated the request card (stage chip, Late chip, 5-step progress line hidden for cancelled, repairer, Nairobi target day hidden for resolved/cancelled, saved rating, "Rate this repair" button) and added `_RateRepairSheet` (1–5 stars defaulting to 5, optional 500-char comment with counter, `"Saving…"` busy label, both buttons disabled while saving, `ScaffoldMessenger` captured before pop so the thank-you message survives closing, reloads list on success and on 409).
  - `mobile/lib/features/tenant/tenant_dashboard_screen.dart`: updated the Maintenance card's open-request subtitle to `tenantStageLabel(r.stage)`.
- **Part B — Owners:**
  - `mobile/lib/features/owner/owner_repair_rules.dart` (no Flutter imports): `ownerRepairLocation`, `ownerAgencyHint`, `mergeOwnerRepairs`, `ownerDecisionBody`, `ownerMaxNoteLength`.
  - `mobile/lib/features/owner/owner_repairs.dart`: `OwnerRepair`, `OwnerRepairQuoteLine`, `ownerRepairsProvider` (reads `Session.ownerOf` records directly without touching `session.dart`), `OwnerRepairsCard` (builds from `valueOrNull` so it stays visible while reloading, shows error card only when there is no earlier value, shows `"For {landlord name}"` only when owning >1 landlord account), and `_OwnerRepairSheet` (quote lines, optional note / Decline toggle to required reason with Cancel keeping note, `"Approving…"` / `"Declining…"` busy labels, `ScaffoldMessenger` captured before pop, reloads on success and on 404/409).
  - `mobile/lib/features/owner/owner_screens.dart`: placed `OwnerRepairsCard` below `CurvedHeroCard` and above the properties card, and invalidated `ownerRepairsProvider` on pull-to-refresh.
- **Tests (1–23):**
  - `mobile/test/tenant/repair_rules_test.dart` (tests 1–5).
  - `mobile/test/tenant/tenant_requests_test.dart` (tests 6–11).
  - `mobile/test/tenant/tenant_dashboard_test.dart` (test 12).
  - `mobile/test/owner/owner_repair_rules_test.dart` (tests 13–16).
  - `mobile/test/owner/owner_repairs_test.dart` (tests 17–23, including plan review change 2's check that the card stays visible while reload is held open in test 19).

### Done differently
- None.

### Checks run
- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (`Formatted 227 files (0 changed)`).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (`No issues found!`).
- Full Flutter test suite (`flutter_dart-mcp-server` `run_tests` on `mobile/`) — passed (`+443: All tests passed!`).
- Backend E2E suite — not run, because this slice changes no backend code.

### Fixed after review (Claude)

Reviewed against the brief and the three plan review changes. All three are in: the owner
card builds from the last value while it reloads, it uses `Session.ownerOf` records, and the
busy labels and the success messages after closing are there. The requests match the
server's DTOs.

- **A sheet swiped away mid-request.** Both sheets checked `mounted` and used `ref` after
  the request returned. If the user swiped the sheet away while it was saving:
  - on success, the list never reloaded, so "Rate this repair" or the waiting repair stayed
    on screen;
  - on a refusal, the app threw "Cannot use ref after the widget was disposed".

  Both sheets now take what they need before sending the request. The rating sheet takes the
  list's version notifier, and the approval sheet takes the `ProviderContainer`. The list
  reloads and the message shows either way. Four new tests (tenant and owner, success and
  409) failed before the fix.
- **Mutation testing.** 52 mutants across the rules, the model, both sheets, the card and the
  two screens. 44 were caught at first, and 8 of the 10 survivors are now caught. Two are
  accepted:
  - **S3:** dropping the check for an empty vendor name. The server sends `null`, never `''`.
  - **S11:** the bold current step. It's visual only.
- **New tests:**
  - `owner_repair_rules_test.dart`: repairs without a date sort last.
  - `owner_repairs_test.dart`:
    - the "Asked …" time on a waiting repair;
    - a declined decision's chip and amount;
    - the 2,000-character note limit;
    - with two landlord accounts, approving posts to the repair's own landlord.
  - `tenant_requests_test.dart`:
    - a resolved repair without `canRate` has no "Rate this repair";
    - the 500-character comment limit.
- **Checks:** `dart format`, `flutter analyze --fatal-infos --fatal-warnings` and
  `flutter test` (451) pass.

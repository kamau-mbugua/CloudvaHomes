# Phase 18, slice 5: response targets, the tenant's view and ratings

The fifth slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18):
"The organisation sets a target per priority … the tenant sees progress in the portal and can
rate the job", and the vendor's "service area (properties) and a rating". Plan:
`docs/plans/2026-12-04-phase-18-plan.md` (slice 5). Slices 1–4 are built.

Five things:

- **Response targets that each organisation sets**, in place of the fixed 24/72/168/336 hours.
- **The tenant's own view of a request**: a simple progress stage, with no costs or staff
  details, and the target only if the organisation chooses to show it.
- **The tenant rates a resolved job**, once, 1–5 stars.
- **Vendor ratings and service area.** Staff rate the vendor when verifying a work order. The
  vendor shows the staff average and the tenants' average, side by side. A vendor can be
  limited to some properties.
- **A fix to slice 4's vendor payouts**, from the security review (decided by the owner on
  2026-12-05). The person who last changed a vendor's payout details can never send or
  resolve that vendor's payout, whatever the approval rule says. The organisation's owner is
  exempt. The vendor gets a text when their payout details change.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how every caller of `sla.ts` gets the organisation's targets, **including the daily
     late-job push, which runs across organisations** (A4);
   - the tenant view's exact fields, and how the stage is worked out (B2);
   - the exact steps of a tenant rating, with each check and error (C);
   - the exact order of checks in `sendVendorBill` after the change, including which rows
     are locked and where the payout details are read (E3);
   - the existing tests you will edit and why. E1 may need one or two in
     `vendor-payouts.e2e-spec.ts`. Name each one and say why.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - With no targets saved, every organisation behaves exactly as today (24/72/168/336 hours).
   - API changes are additive, **except the tenant request endpoints (B1)**, which drop
     staff-only fields on purpose. The web tenant page and the Flutter app
     (`mobile/lib/features/tenant/tenant_api.dart`) read only fields that stay.
   - **Existing tests stay unedited**, except the ones the plan names under rule 3, and the
     two unit specs in plan-review change 2.
8. **Money rules.** E changes who may send a payout, not the money itself. Every new write is
   audited.

## Plan review changes (added at plan review)

1. **No `SLA_HOURS` alias.** Rename it to `DEFAULT_RESPONSE_HOURS` and make `hours` a
   **required** argument of `isOverdue`, `overdueWhere`, `targetAt`, `becameLateInLast24h`
   and `recentlyOverdueWhere`. A caller that forgets the organisation's hours must fail to
   compile, not fall back to the defaults without anyone noticing.
2. **Two existing unit specs may be edited, mechanically only:**
   - `sla.spec.ts` already exists. Extend it; don't create a new one. Its existing
     `isOverdue(p, now)` calls get `DEFAULT_RESPONSE_HOURS` as the third argument.
   - `task-pushes.rules.spec.ts`: change the `SLA_HOURS` import to `DEFAULT_RESPONSE_HOURS`,
     and pass it to the existing `becameLateInLast24h` calls.
   - Every existing assertion stays exactly as it is. New cases go in new `it` blocks.
3. **The race test in test 10 must fail without the in-transaction re-check.** Claude will
   remove the re-check of `payoutUpdatedById` inside the lock as a mutant. The test has to
   catch it. If spying on the org-scoped client is fragile, test the in-transaction check
   directly instead, and say which approach you used in Progress.
4. Everything else in the plan is approved as written:
   - A4: load the organisations with open requests, group the default-target ones into one
     branch, and filter with each organisation's hours;
   - the tenant view's fields and `tenantStage` order;
   - the rating steps;
   - E3's order: lock the bill, then the vendor, re-check the last editor, decrypt inside
     the lock, check for an open payout;
   - no edits to `vendor-payouts.e2e-spec.ts`.

## What already exists (read it first; extend it, don't rebuild it)

- **Targets** (`maintenance/sla.ts`): `SLA_HOURS`, `isOverdue(p, now)` and
  `overdueWhere(now)`. Callers:
  - `MaintenanceService.view` (`overdue`) and its `late` filter (`where`);
  - `ReportsService`: the dashboard's `lateJobs` count (`WORK_ORDERS_OVERDUE`) and the
    maintenance list it sorts by `overdue`;
  - `task-pushes.rules.ts` (`becameLateInLast24h`, `recentlyOverdueWhere`) and
    `TaskPushesService`, which runs **across all organisations** under `withoutOrgScope`. Its
    message says "past its N-hour target".
- **Organisation settings:** `Organization.settings` JSON. `lateFees` and `withholdingTax`
  (slice 4) are the pattern: `read…`/`store…` helpers, the DTO in `organizations.dto.ts`, and
  `updateCurrent` in `organizations.service.ts`, through `PATCH /organization`.
- **The tenant's requests:** `TenantPortalService.requestsList` / `createRequest` call
  `MaintenanceService.listForTenant` / `createForTenant`. **Both return the staff `view()`**,
  which includes the expense, the vendor's phone, `canResolve`-style flags and more. The web
  page is `TenantRequestsPage` / `RequestsSection` in `features/tenant/TenantPortal.tsx`.
- **Status:** `MaintenanceRequest.status` is `OPEN | IN_PROGRESS | RESOLVED | CANCELLED`,
  with `resolvedAt`. Work orders have their own statuses (`DRAFT … PAID`, `CANCELLED`), and a
  request uses either quick assign (`vendorId`) or work orders.
- **Verify** (`WorkOrdersService.verify`, `VerifyWorkOrderDto`) and the vendor's `/w/<token>`
  view, which must not show staff-only data.
- **Vendors** (`vendors.service.ts`, `vendors.controller.ts`, `VendorsPage.tsx`) have trades.
  The vendor pickers in `MaintenancePage.tsx` sort by trade.
- **`Membership.propertyIds`** (empty = all properties) is the pattern for a list of
  properties.
- **Vendor payouts** (slice 4): `PayoutsService.assertVendorBillSecondPerson`,
  `sendVendorBill`, `resolveVendorBill`, `lockVendorBillRow`. `VendorsService.setPayout` /
  `removePayout` set `payoutUpdatedById`. `ctx.isOwner` is set by `auth.guard.ts`.
- **Texts to vendors:** `NotificationsService.sendVendorJob(orgId, phone, text)`, sent from
  the organisation's SMS setup. Staff notices go through `notifyOrgStaff` and `notifyUser`.

## What to build

### A. Response targets for each organisation

1. **The setting:** `settings.responseTargets = { hours: { URGENT, HIGH, MEDIUM, LOW },
   showToTenants: boolean }`.
   - Hours are whole numbers from 1 to 2160 (90 days).
   - They must not decrease from URGENT to LOW (`URGENT ≤ HIGH ≤ MEDIUM ≤ LOW`). Otherwise
     `422`, with the field.
   - Missing means today's defaults (24, 72, 168, 336) and `showToTenants: false`.
   - Set through `PATCH /organization` with `responseTargets`, under that route's existing
     permission. No step-up, because no money moves. Audited like the other settings.
   - Open to every organisation kind, because maintenance isn't rent-only.
2. **`sla.ts`** takes the targets instead of reading constants:
   - `readResponseTargets(settings)` / `storeResponseTargets(…)`, like `readWithholdingTax`;
   - `DEFAULT_RESPONSE_HOURS` replaces `SLA_HOURS`;
   - `isOverdue(p, now, hours)`, `overdueWhere(now, hours)` and `targetAt(p, hours)`.
3. **Each caller inside an organisation** reads that organisation's targets once per request
   and passes them in: the maintenance list (`overdue` flag and `late` filter) and the
   dashboard (count and list).
4. **The daily late-job push runs across organisations.** It must use each organisation's own
   hours, both in the query and in `becameLateInLast24h`, and say each organisation's hours in
   its message. Grouping by organisation is fine. A single query with one branch per
   organisation and priority is also fine. Explain the approach in the plan.
5. **Targets are a rule, not stored on each job.** Changing them changes which open jobs are
   late at once. That's intended. The push still sends only for jobs whose new target passed
   in the last 24 hours, and `claim` still stops repeats.

### B. The tenant's view of a request

1. **A tenant view of its own** (`tenantView` in `MaintenanceService`). It's used by
   `listForTenant` and `createForTenant`, and by any new tenant route. Fields:
   - `id`, `number`, `title`, `description`, `category`, `priority`, `status`, `createdAt`,
     `resolvedAt`, `resolutionNote`;
   - `property: { id, name }`, `unit: { id, number }`, and the tenant's own `photoUploadIds`;
   - `stage` (B2);
   - `vendorName`: the name only, once a vendor is assigned or a work order is sent. Never
     the vendor's phone;
   - `targetAt` and `late`, **only when `showToTenants` is on**. Otherwise both are `null`;
   - `rating: { stars, comment, ratedAt } | null`, and `canRate` (C).

   Nothing else. No expense, amounts, quotes, work-order notes or updates, staff names,
   vendor details, or `can…` flags other than `canRate`.
2. **The stage** is a pure, unit-tested function `tenantStage(request, workOrders)`:
   - `CANCELLED` or `RESOLVED`: from the request's status;
   - `CHECKING` ("Work done, being checked"): some work order is `DONE` or later, none is
     `IN_PROGRESS`, and the request isn't resolved. Also when quick assign has
     `vendorCompletedAt` set;
   - `IN_PROGRESS` ("Repair under way"): the request is `IN_PROGRESS`, or a work order is
     `IN_PROGRESS`;
   - `ARRANGED` ("A repairer has been arranged"): a vendor is assigned by quick assign, or a
     work order is `SENT`, `QUOTED` or `APPROVED`;
   - `REPORTED` otherwise.

   Cancelled work orders count for nothing. Check from the top of the list down; the first
   match wins.
3. **Web** (`TenantPortal.tsx`): each request shows its stage as a short label and a
   five-step progress line (Reported → Arranged → Under way → Being checked → Resolved;
   Cancelled stands alone). Show the vendor's name, and "We aim to fix this by <date>" and a
   Late badge when the target is shown. Labels and their order live in a tested helper.

### C. The tenant rates the job

1. **Fields** on `MaintenanceRequest`: `tenantRating Int?` (with a database check, 1–5),
   `tenantRatingComment String?` (up to 500 characters) and `tenantRatedAt DateTime?`.
2. **Route:** `POST /tenant/accounts/:id/requests/:requestId/rating` with
   `{ stars, comment? }`, inside `TenantPortalService.as(...)`.
   - It must be the tenant's own request. Otherwise `404`.
   - The request must be `RESOLVED`. Otherwise `409 NOT_RESOLVED`.
   - The rating must come within 30 days of `resolvedAt`. Otherwise `409 RATING_CLOSED`.
   - Once only: a conditioned update `WHERE tenantRating IS NULL`. A second attempt gets
     `409 ALREADY_RATED`.
   - `canRate` in the view follows the same three rules.
   - Audited as `maintenance.tenant_rating`.
   - 1 or 2 stars notify staff with `maintenance:update` on that property: "<number> was
     rated <n>/5 by the tenant".
3. **Staff see it:** the staff `view()` adds
   `tenantRating: { stars, comment, ratedAt } | null`, and `MaintenancePage.tsx` shows it on
   the request.
4. **Web:** a "Rate this repair" button when `canRate` is true opens a sheet with stars and
   an optional comment. Afterwards the rating shows on the request.

### D. Vendor ratings and service area

1. **Staff rate the vendor at verify.**
   - `VerifyWorkOrderDto` gets an optional `vendorRating` (1–5) and `vendorRatingNote` (up to
     500 characters). They're stored on `WorkOrder` (`vendorRating Int?` with a 1–5 check,
     `vendorRatingNote String?`).
   - `PUT /work-orders/:id/rating` with `{ stars, note? }` (`maintenance:update`) sets or
     changes it later, while the work order is `VERIFIED` or `PAID`. Otherwise
     `409 WORK_ORDER_STATE`. Audited.
   - **The vendor never sees the rating or the note**, on the `/w/<token>` link or anywhere
     else.
2. **The vendor's ratings**, on `GET /vendors` and `GET /vendors/:id`:
   `ratings: { staff: { average, count }, tenant: { average, count } }`.
   - `average` is rounded half up to one decimal, or `null` when `count` is 0.
   - Staff: the work orders' `vendorRating`.
   - Tenant: `tenantRating` on requests where this vendor did the work, through quick assign
     (`vendorId`) or a `VERIFIED` or `PAID` work order. A request with two vendors counts for
     each.
   - Worked out with an aggregate query, not by loading every row.
3. **Service area:** `Vendor.propertyIds String[] @db.Uuid`, empty meaning all properties.
   - Set on create and update. Every id must be one of the organisation's properties.
     Otherwise `422` on `propertyIds`.
   - Only staff who see all properties may change it. A property-scoped person who sends
     `propertyIds` gets `403 SERVICE_AREA_SCOPE`.
   - `GET /vendors?propertyId=` returns vendors with an empty list or one that contains it.
4. **Web:**
   - `VendorsPage.tsx` shows both averages (with counts) and the service area, and edits the
     service area.
   - The verify dialog has optional stars and a note. A verified work order shows its
     rating, and a "Rate" action when it has none.
   - The vendor pickers in `MaintenancePage.tsx` list vendors serving the request's property
     first, then by trade. Others are marked "(outside service area)". The ordering is a
     tested helper.

### E. Vendor payouts: block the last editor, and text the vendor (slice 4 security review)

Decided by the owner on 2026-12-05.

1. **Last editor, always.** In `assertVendorBillSecondPerson`:
   - if `vendor.payoutUpdatedById` is the sender, refuse `409 SAME_PERSON`, **whether or not
     the `WORK_ORDER` rule applies**, unless the sender is the organisation's owner
     (`ctx.isOwner`);
   - the verifier check (`bill.createdById`) stays under the rule, as today;
   - `resolveVendorBill` uses the same function, so it follows.
2. **Text the vendor when their payout details change.**
   - After `setPayout` or `removePayout` commits, text the vendor's contact phone
     (`vendor.phone`, not the new payout number) through `sendVendorJob`, along the lines of
     "<Organisation> changed where you are paid for jobs to M-Pesa ••••567. If you didn't
     ask for this, call <organisation phone>." Use the masked hint. Say "removed" for a
     removal.
   - The organisation's owner(s) also get an in-app notice, so a change to the vendor's phone
     at the same time doesn't hide it.
   - Best effort: a failed text is logged and doesn't undo the change.
3. **Read the payout details inside the lock.** In `sendVendorBill`'s transaction, after
   `lockVendorBillRow`:
   - lock the vendor row (`SELECT … FROM "vendors" WHERE "id" = $1 FOR UPDATE`);
   - re-read `payoutMethod`, `payoutEnc` and `payoutUpdatedById`;
   - re-run the last-editor check on the fresh values;
   - decrypt the phone there, and use that phone for the payout row and the B2C call.

   A change that races the send then either waits for it or is seen by it. The checks before
   the transaction can stay, for early, friendly errors.

## Tests that must exist

**Unit**

1. `sla.spec.ts`:
   - the defaults match today's values;
   - custom hours change `isOverdue`;
   - `readResponseTargets` falls back on missing or bad values;
   - order and bounds are validated.
2. `task-pushes.rules.spec.ts`: two organisations with different hours. Each job becomes
   late by its own organisation's hours.
3. `tenantStage`: every stage, cancelled work orders ignored, and the first match winning
   (a work order `DONE` beside one `IN_PROGRESS` gives `IN_PROGRESS`).
4. The vendor-ratings average: rounding half up to one decimal, and `null` for none.
5. Frontend helpers: the stage labels and their order, `canRate` display, and vendor-picker
   ordering (in area and trade, in area only, trade only, neither).

**E2E** (new files, so existing tests stay unedited):

6. **Targets.**
   - Saving targets: bounds and order give `422`, and the change is audited.
   - With URGENT set to 2 hours, a 3-hour-old urgent job is late in the list, under the
     `late` filter and on the dashboard count. With no targets saved, it isn't.
   - The daily push: org A (URGENT 2 h) pushes for a job that went late in the last day;
     org B (defaults) doesn't for the same age. The message says each organisation's hours.
7. **Tenant view.**
   - The tenant list and create response contain none of: `expense`, `vendor`, `tenant`,
     amounts, or `canResolve`. Check the JSON keys.
   - The stage moves through Reported → Arranged → Under way → Being checked → Resolved as
     staff and the vendor act.
   - `targetAt` and `late` are `null` until `showToTenants` is on, then filled in.
   - Another tenant's request gets `404`.
8. **Tenant rating.**
   - Not resolved gives `409 NOT_RESOLVED`. Resolved 31 days ago gives `409 RATING_CLOSED`.
     A second rating gives `409 ALREADY_RATED`. Another tenant gets `404`.
   - A valid rating is stored, audited, and shown on the staff view.
   - 2 stars notify staff on that property; 4 stars don't.
9. **Vendor rating and service area.**
   - Verify with stars stores them, and `PUT /work-orders/:id/rating` changes them. On a
     work order that isn't verified, `409`.
   - The vendor's `/w/<token>` response doesn't contain the rating or the note.
   - The vendor shows both averages and counts across several jobs, including a request with
     two vendors.
   - Service area: an unknown property gives `422`. A scoped person gives
     `403 SERVICE_AREA_SCOPE`. `?propertyId=` filters correctly, and an empty list means all.
10. **Vendor payout fix.**
    - With **no** `WORK_ORDER` rule, an accountant who changed the vendor's payout details
      gets `409 SAME_PERSON` on send and on resolve. Another accountant can send. The owner
      who changed them can send.
    - Changing payout details texts the vendor's contact phone with the masked number (check
      the outbox), and the owner gets an in-app notice. A removal says so.
    - A payout-details change made after the early check but before the transaction is seen
      by the send. Either call `setPayout` from another user between a stubbed early step and
      the transaction, or test the in-transaction check directly. Explain the approach in the
      plan.

## What the owner sees

- **Settings → Organisation** has response hours for each priority, and a switch to show
  the target to tenants (off by default).
- **The tenant portal** shows each repair's stage and progress line, and the repairer's
  name. It shows the target date only if that switch is on. Once a repair is resolved, the
  tenant can rate it within 30 days.
- **Staff** see the tenant's rating on the request, and get a notice for a low rating.
- **Vendors** show a staff rating and a tenant rating, and the properties they serve. The
  vendor picker puts vendors serving the property first.
- **Vendor payouts:** whoever last changed a vendor's payout details can't also pay that
  vendor (the owner is exempt). The vendor gets a text whenever their payout details change.

## Legal / Compliance

- **Showing a target date to tenants** can read as a promise. It's off by default, and the
  organisation turns it on. The screen says "We aim to fix this by", not a guarantee.
- **Tenant comments** are personal data. Staff on the property see them, the vendor never
  does, and they follow the request's retention.
- **Texts to vendors** go to the contact number the organisation already holds, about their
  own payment details. No new data is collected.

## Progress

### What was built

**Schema & migration**
- Updated `backend/prisma/schema.prisma` with `Vendor.propertyIds` (`UUID[]`, default `[]`), `MaintenanceRequest.tenantRating` / `tenantRatingComment` / `tenantRatedAt`, and `WorkOrder.vendorRating` / `vendorRatingNote`.
- Added migration `backend/prisma/migrations/20270111090000_maintenance_targets_ratings_and_service_area/migration.sql` with the new columns and 1–5 check constraints on `maintenance_requests.tenantRating` and `work_orders.vendorRating`.

**Response targets & SLA callers (A)**
- Refactored `backend/src/modules/maintenance/sla.ts`: renamed `SLA_HOURS` to `DEFAULT_RESPONSE_HOURS` (no alias), made `hours` a required parameter of `isOverdue`, `overdueWhere`, `targetAt`, `becameLateInLast24h`, and `recentlyOverdueWhere`, and added `readResponseTargets`, `storeResponseTargets`, and `validateResponseHours`.
- Extended `GET/PATCH /organization` (`organizations.dto.ts`, `organizations.service.ts`) with `responseTargets: { hours, showToTenants }` (1–2160 integer hours, non-decreasing `URGENT <= HIGH <= MEDIUM <= LOW`, open to all org kinds, no step-up, audited).
- Updated `MaintenanceService`, `ReportsService` (`today` & `dashboard`), and `TaskPushesService.runMaintenanceLate` (loading active orgs with open/in-progress requests, grouping orgs with identical target hours into shared query branches, filtering and formatting push messages with each org's own hours).

**Tenant view & tenant ratings (B, C)**
- Added pure helper `backend/src/modules/maintenance/tenant-maintenance.rules.ts` (`tenantStage`, `tenantVendorName`, `canTenantRate`, `roundRatingAvg`) and unit tests in `tenant-maintenance.rules.spec.ts`.
- Added `MaintenanceService.tenantView` (used by `listForTenant`, `createForTenant`, and `rateForTenant`), dropping all staff-only fields (`expense`, `vendor`, `tenant`, amounts, staff `can…` flags) and exposing `stage`, `vendorName` (never phone), `targetAt`/`late` (only when `showToTenants` is on), `rating`, and `canRate`.
- Note on `tenantStage`: because sending a work order sets `maintenanceRequest.status = 'IN_PROGRESS'`, `tenantStage` evaluates sent/active work orders before falling back to `request.status === 'IN_PROGRESS'` (only when there are no live non-`DRAFT` work orders), so a request with a `SENT`/`QUOTED`/`APPROVED` work order stays `ARRANGED` until work actually starts.
- Added `POST /tenant/accounts/:id/requests/:requestId/rating` (`tenant-portal.controller.ts`, `tenant-portal.service.ts`, `maintenance.service.ts`) with ownership (`404`), resolved (`409 NOT_RESOLVED`), 30-day window (`409 RATING_CLOSED`), conditioned once-only update (`409 ALREADY_RATED`), `maintenance.tenant_rating` audit, and 1–2 star notifications to `maintenance:update` staff on that property. Exposed `tenantRating` on staff `view()`.

**Vendor ratings & service area (D)**
- Added optional `vendorRating` / `vendorRatingNote` to `VerifyWorkOrderDto` and `PUT /work-orders/:id/rating` (`maintenance:update`, `VERIFIED`/`PAID` only, audited as `work_order.rate_vendor`). Never exposed on `/w/<token>`.
- Added `GET /vendors/:id`, aggregate SQL ratings (`ratings: { staff, tenant }`, rounded half-up to one decimal) on `GET /vendors` and `GET /vendors/:id` (counting multi-vendor requests for each vendor), and `propertyIds` service area (all-property check `403 SERVICE_AREA_SCOPE`, org property validation `422`, `?propertyId=` filter).

**Vendor payout security fix (E)**
- Updated `PayoutsService.assertVendorBillSecondPerson` (and `canSendPayout`/`canResolvePayout` in `VendorBillsService` and `WorkOrdersService`): non-owner last editor of `vendor.payoutUpdatedById` is always blocked with `409 SAME_PERSON` on send and resolve regardless of `WORK_ORDER` approval rule; org owner is exempt; verifier check remains under the rule.
- Added `lockVendorRow(tx, vendorId)` inside `sendVendorBill`'s transaction after `lockVendorBillRow`, re-checking `payoutUpdatedById`, re-checking `MPESA`, and decrypting the payout phone inside the lock.
- Updated `VendorsService.setPayout` and `removePayout` to send a best-effort SMS to `vendor.phone` with the masked hint (or "removed") and an in-app notice to active org owner(s).
- Race test approach (test 10): spied on `payouts['db'].payoutAccount.findFirst` (invoked after the early `assertVendorBillSecondPerson` check and right before `$transaction`) to update `vendors.payoutUpdatedById` to the sending accountant's userId, verifying that the in-transaction lock re-check rejects with `409 SAME_PERSON` and creates no payout.

**Frontend**
- Added `ResponseTargetsSection` in `Settings → Organisation` (`OrganizationPage.tsx`, `lib/auth/types.ts`).
- Added `frontend/src/features/tenant/requestProgress.ts` (+ tests) and updated `TenantPortal.tsx` & `tenant/api.ts` with 5-step progress line, Cancelled standalone, `vendorName`, optional `"We aim to fix this by …"` + Late badge, and `"Rate this repair"` sheet.
- Added `frontend/src/features/maintenance/vendorPickerRules.ts` (+ tests) and updated `MaintenancePage.tsx` (tenant rating card, vendor picker ordering, verify stars/note, verified work order rating UI) and `VendorsPage.tsx` (ratings & service area columns and editor).

### What wasn't built / suggestions

- Everything in the slice 5 brief and plan-review changes was built as specified. `hodi_app/` and `mobile/` were not touched.
- Only `sla.spec.ts` and `task-pushes.rules.spec.ts` were edited among existing tests (mechanically for `DEFAULT_RESPONSE_HOURS`, plus new `it` blocks). `vendor-payouts.e2e-spec.ts` required no edits.

### Verification checks run

- `npx prisma generate` and `npx prisma migrate deploy` on both `hodi_dev` and `hodi_test` — passed.
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- `cd backend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors, 82 unit test files / 460 tests passed).
- `cd frontend && npm run typecheck && npm run lint && TZ=Africa/Nairobi npm test && npm run build` — passed (0 warnings/errors, 85 test files passed).
- `cd backend && npx vitest run --config ./vitest.config.e2e.ts test/maintenance-targets-tenant-ratings.e2e-spec.ts test/vendor-payouts.e2e-spec.ts test/vendor-bills.e2e-spec.ts test/work-orders.e2e-spec.ts test/work-order-limits.e2e-spec.ts test/vendors.e2e-spec.ts test/caretaker-pushes.e2e-spec.ts test/maintenance-and-signup.e2e-spec.ts test/tenant-portal.e2e-spec.ts` — passed (9 files, 67/67 tests).

### Fixed after review (Claude)

Claude re-ran every check independently: the full e2e suite (67 files), not just the 9 files
above. Then Claude read the build against the brief and the plan-review changes, and
mutation-tested it with 31 mutants against `maintenance-targets-tenant-ratings.e2e-spec.ts`
and the three unit specs. The code matched, so no code changed. 29 mutants were killed,
including removing the payout-editor re-check inside the lock (plan-review change 3).

- **Accepted deviation in `tenantStage`** (noted by Antigravity in Progress). Sending a work
  order already sets the request to `IN_PROGRESS`, so B2 as written would have skipped
  "Arranged" for every work-order job. A request with a sent, quoted or approved work order
  stays `ARRANGED` until a work order is actually `IN_PROGRESS`. The request's own
  `IN_PROGRESS` counts only when there are no sent work orders.
- **Test gaps, now covered** (both mutants survived before):
  - Test 6: the Today page's repair list (`GET /reports/today`, `openRepairs[].overdue`)
    uses the organisation's hours. Using the default hours there went unnoticed.
  - Test 9: a vendor whose work order on a job was cancelled doesn't get the tenant's rating
    for that job. Dropping the `VERIFIED`/`PAID` filter from the tenant-rating aggregate went
    unnoticed.
- **Equivalent, no change:** removing the state check before `rateVendor`'s update. The
  conditioned update (`status IN ('VERIFIED','PAID')`) refuses with the same
  `409 WORK_ORDER_STATE`.

After the fixes, both gap mutants were run again and are killed.
`maintenance-targets-tenant-ratings.e2e-spec.ts`: 5/5.

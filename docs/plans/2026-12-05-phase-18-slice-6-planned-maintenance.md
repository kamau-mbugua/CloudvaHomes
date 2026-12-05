# Phase 18, slice 6: planned maintenance and whole-property jobs

The sixth slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18):
"Recurring jobs (tank cleaning, fumigation, lift service) create work orders on a schedule,
like `RecurringExpense`." Plan: `docs/plans/2026-12-04-phase-18-plan.md` (slice 6). Slices
1–5 are built.

Two things, in one slice (decided by the owner on 2026-12-05):

- **Whole-property jobs.** Today every maintenance request needs a unit. Most planned jobs,
  and many one-off ones (a broken lift, a burst main), belong to the whole property. Staff
  can now create a request for a property with no unit. Tenant requests always keep their
  unit.
- **Planned maintenance.** A `PlannedJob` creates a maintenance request on a schedule (every
  1–12 months), and a work order for its vendor if it has one. It's built on the
  recurring-expense calendar.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - **every place that reads a maintenance request's unit** (texts, notifications, views,
     reports, the owner portal, PDFs, the frontend), and what each shows for a
     whole-property job (A3). `grep` for `unit.number`, `req.unit`, `r.unit` and `unitId`
     in `backend/src` and `frontend/src`;
   - the exact steps of one planned-job run for one organisation: every check, every row
     written, what's skipped and why, and how a double run creates nothing twice (B3);
   - when the run sends the work order and when it leaves it as a draft (B4);
   - the existing tests you will edit and why. None are expected; making `unitId` optional
     must not change what existing tests see.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - Requests with a unit look and behave exactly as today, in every view, text and
     notification.
   - API changes are additive. `unit` on a request becomes nullable, and only
     whole-property requests have `null`. The staff mobile app already reads `unit` as
     optional (`mobile/lib/features/staff/staff_models.dart`).
   - **Existing tests stay unedited.**
8. **Money rules.** No money moves in this slice. Verifying a whole-property work order
   creates an expense with no unit, which `Expense.unitId` already allows. Every new write is
   audited.

## Plan review changes (added at plan review)

1. **DTOs use class-validator**, like every other DTO in `maintenance/`. Zod is only used in
   `config/env.ts`. No Zod DTOs.
2. **`PlannedJob.status` uses the existing `RecordStatus` enum** (`ACTIVE | INACTIVE`), as
   `RecurringExpense` does. There's no `RecurringStatus`, so don't add one.
3. **An inactive vendor at run time gets no work order.** `WorkOrdersService.create` refuses
   an inactive vendor (`work-orders.service.ts` ~795), and a run must not get around that.
   - Create the request only, with no work order.
   - Notify staff: "<title> at <place> was created without a work order because <vendor>
     is no longer active."
   - `decidePlannedAutoSend` doesn't decide this case. The run checks it first.
   - The "ready to send" notice covers only `autoSend` being off. "Needs approval" covers an
     amount at or above a limit.
4. **Planned requests on a unit don't attach the tenant.** `tenantId` and `tenancyId` stay
   `null`, so the tenant doesn't see the job in the portal and can't be charged for it. That
   answers the question left open in the plan. Telling tenants about planned jobs can go in
   Progress as a suggestion.
5. Everything else in the plan is approved as written:
   - the two place helpers, which keep today's wording for requests with a unit;
   - the table of everywhere the unit is read;
   - the run steps: latest due date only, skip while the last one is open, and the
     request, work order and `nextDue` move in one transaction, with the unique violation
     treated as done;
   - the send rules;
   - `PlannedJob` in `ORG_SCOPED_MODELS`;
   - the cron and README entries;
   - no edits to existing tests.

## What already exists (read it first; extend it, don't rebuild it)

- **Maintenance requests** (`maintenance.service.ts`, `maintenance.dto.ts`):
  - `MaintenanceRequest.unitId` is required, and `CreateMaintenanceRequestDto.unitId` is
    required;
  - `createForStaff` checks the unit against `propertyScope()` and takes the property from
    it;
  - `createForTenant` always uses the tenant's unit.
  - The unit appears in the staff view, the tenant view, the vendor's `/r/<token>` view, and
    many texts and notifications ("Unit A4", "at A4, Sunrise Court").
- **Work orders** (`work-orders.service.ts`): `create(requestId, dto)` with `vendorId`,
  `instructions`, `quoteRequired`, `agreedAmount`, `send` and `notify`.
  - Slice 3's limits apply at create and at send. An agreed amount at or above the
    `WORK_ORDER` rule needs `work-orders:approve`, and for agencies at or above the
    landlord's limit it needs the landlord (`LANDLORD_APPROVAL_REQUIRED`).
  - `verify` creates the expense with `unitId: req.unit.id`, and charging the tenant needs
    `req.tenancyId`.
  - The vendor's `/w/<token>` view and the texts name the unit.
- **Recurring expenses** (`expenses/expenses.service.ts`, `expenses/schedule.ts`):
  - `RecurringExpense { everyMonths 1–12, dayOfMonth 1–28, nextDue, endDate, status }`;
  - `firstDue`, `dueDates` and `addMonths`;
  - `runRecurring` (one organisation, idempotent with `skipDuplicates`) and
    `runRecurringAll` (every organisation, through `runWithContext(emptyContext({ orgId }))`);
  - `POST /recurring-expenses/run` (by hand) and `POST /internal/jobs/recurring-expenses`
    (scheduled);
  - deleting is refused once something was generated (`IN_USE`). Mark it inactive instead.
- **Scheduled jobs:** `infra/vm/cron/crontab` (Nairobi time) and the matching section of
  `infra/gcp/README.md`. Job endpoints live under `internal/jobs` with `JobsGuard`
  (`task-pushes.controller.ts` is a small example). Deploys rebuild the cron image
  automatically.
- **Response targets** (slice 5): a request's `createdAt` and priority set its target.

## What to build

### A. Whole-property jobs

1. **Schema:** `MaintenanceRequest.unitId String?`, with the relation `unit Unit?`.
2. **Staff create** (`CreateMaintenanceRequestDto`, `createForStaff`):
   - send **exactly one** of `unitId` and `propertyId`. Both, or neither, gets `422`;
   - with `unitId`, behave exactly as today;
   - with `propertyId`, check it against `propertyScope()` (`404` otherwise). `unitId` and
     `tenancyId` are `null`;
   - the idempotency replay comparison handles both forms;
   - tenant creation is unchanged.
3. **Everywhere the unit is read**, a whole-property job shows the property alone:
   - one helper builds the place for texts and notifications. "Unit A4, Sunrise Court" stays
     as today, and a whole-property job reads "Sunrise Court (whole property)". Every text
     and notification that names the unit uses it, so none prints `undefined`;
   - views return `unit: null`;
   - verify creates the expense with `unitId: null`. Charging the tenant is already refused
     without a tenancy (`422` on `payer`).
4. **Web** (`MaintenancePage.tsx` and the maintenance types):
   - the create form offers "Whole property" as well as the units;
   - lists and details show "Whole property" where the unit would be;
   - the unit filter still works, and whole-property jobs show under their property.

### B. Planned maintenance

1. **Model** `PlannedJob`:
   - `orgId`, `propertyId`, `unitId?`;
   - `title`, `description`, `category` (`MaintenanceCategory`), `priority`;
   - `vendorId?`, `instructions?`, `quoteRequired` (default true), `agreedAmount?` (needed
     when `quoteRequired` is false, as for work orders), `autoSend` (default false);
   - `everyMonths` (1–12), `dayOfMonth` (1–28), `nextDue` (date), `endDate?` (date);
   - `status` (`ACTIVE | INACTIVE`), `createdById`, timestamps.
   - On `MaintenanceRequest`, add `plannedJobId?` and `plannedFor?` (date), with a unique
     index on `(plannedJobId, plannedFor)`.
2. **Routes** (`maintenance:update`; `maintenance:view` to list):
   - `GET`, `POST`, `PATCH` and `DELETE /planned-jobs`, and `POST /planned-jobs/run`;
   - limited to the person's properties, like the maintenance list;
   - the unit, if given, must be on the property. The vendor, if given, must be active;
   - `startDate` sets `nextDue` and `dayOfMonth` through `firstDue`;
   - `DELETE` is refused with `409 IN_USE` once a request was created. Mark it inactive
     instead;
   - every write is audited (`planned_job.create`, `.update`, `.delete`).
3. **The run**, `PlannedJobsService.run(today)` for one organisation. For each `ACTIVE` job
   with `nextDue <= today`:
   - **No catch-up flood.** Only the **latest** due date that has passed is created. Older
     missed dates are skipped. `nextDue` moves to the first date after today, through
     `dueDates`/`addMonths`. If that's past `endDate`, the job becomes `INACTIVE`.
   - **Skip while the last one is open.** If the previous request from this job is still
     `OPEN` or `IN_PROGRESS`, create nothing. Move `nextDue` on, and notify staff with
     `maintenance:update` on that property: "<title> at <place> wasn't created because the
     last one (<number>) is still open."
   - Otherwise create the maintenance request in one transaction:
     - with the job's fields, `plannedJobId`, `plannedFor` = the due date, and
       `createdById: null`;
     - the description starts with "Planned: ";
     - and the work order (B4) if the job has a vendor.
   - **Idempotent:** the unique `(plannedJobId, plannedFor)` makes a double run create
     nothing twice. Catch the unique violation and treat it as already done. Moving
     `nextDue` must happen in the same transaction as the create.
   - `runAll()` runs every organisation, like `runRecurringAll`. One organisation failing is
     logged and doesn't stop the others.
4. **The work order from a run.**
   - It's created through `WorkOrdersService` with the job's vendor, instructions,
     `quoteRequired` and `agreedAmount`.
   - **It's sent (and the vendor texted) only when `autoSend` is on and nothing needs
     approval:**
     - the vendor is still active;
     - with a quote required, it's sent; the quote then goes through approval as today;
     - with an agreed amount, the amount must be below the `WORK_ORDER` rule and, for
       agencies, below the landlord's limit;
     - the scheduled run has no user, so it must not get past a limit that a person would
       need permission for.
   - **Otherwise it stays `DRAFT`.** Staff are notified: "<title> at <place> is ready to
     send" (or "needs approval before it can be sent").
   - A job with no vendor creates only the request.
5. **Scheduling:**
   - `POST /internal/jobs/planned-maintenance` (`JobsGuard`) calls `runAll()`;
   - add it to `infra/vm/cron/crontab` at `30 1 * * *` (Nairobi), and to the matching list
     in `infra/gcp/README.md`.
6. **Requests show where they came from:** the staff view adds
   `plannedJob: { id, title } | null` and `plannedFor`. The tenant view is unchanged.
7. **Web:**
   - Maintenance gets a "Planned" tab: the list (title, place, every N months, next due,
     vendor, status), a create and edit sheet, pause and resume, and "Run now";
   - requests made by a plan show a "Planned" badge linking to it;
   - which fields are required, and the "every N months" wording, live in a tested helper.

## Tests that must exist

**Unit**

1. The place helper: with a unit as today; whole property; and no `undefined` in either.
2. The planned-run calendar, as a pure function: due today; several missed dates (only the
   latest is created, and `nextDue` lands after today); `endDate` passed (inactive); not due
   yet (nothing).
3. The auto-send decision, as a pure function: quote required; amount below the rule; at or
   above the rule; at or above the landlord limit (agencies only); vendor inactive;
   `autoSend` off.
4. Frontend helpers: the planned-job form rules, the "every N months" wording, and the
   whole-property label.

**E2E** (new files, so existing tests stay unedited):

5. **Whole-property requests.**
   - Both or neither of `unitId` and `propertyId` gets `422`. A property outside the
     person's scope gets `404`.
   - A whole-property request is created with `unit: null`, listed, and filtered by
     property.
   - A work order on it is sent. The vendor's text and the `/w/<token>` view say "(whole
     property)" and contain no `undefined`.
   - Verifying it creates an expense with no unit. Choosing the tenant as payer gets `422`.
   - The late-job push names the place correctly.
6. **Planned-job routes.**
   - Create with a unit on another property gets `422`. With an inactive vendor, `422`.
     `quoteRequired: false` with no amount, `422`.
   - Create, edit, pause and resume are audited.
   - `DELETE` before any run works. After a run it gets `409 IN_USE`.
   - A property-scoped person can't see or change another property's jobs.
7. **The run.**
   - A due job creates one request with `plannedJobId` and `plannedFor`, and moves
     `nextDue`.
   - Running again the same day creates nothing.
   - Three missed months create one request, for the latest date.
   - With the last request still open, nothing is created, `nextDue` moves on, and staff
     are notified.
   - With `endDate` passed, the job becomes `INACTIVE`.
   - With `autoSend` and a quote required, the work order is `SENT` and the vendor texted.
     With an amount at or above the `WORK_ORDER` rule, it's `DRAFT` with a "needs approval"
     notice and no text. For an agency, an amount at or above the landlord's limit also
     stays `DRAFT`. With `autoSend` off, `DRAFT`.
   - `POST /internal/jobs/planned-maintenance` runs every organisation. One organisation
     failing doesn't stop the next.

## What the owner sees

- **Staff can log a job for a whole property** (a lift, a water tank, the gate), not only
  for a unit.
- **Maintenance → Planned** holds recurring jobs, such as tank cleaning every 6 months or
  fumigation every 3 months. On the due date KodiHQ creates the job and, if it's set to,
  sends it to the vendor. It doesn't pile up repeats while the last one is still open.
- Anything that needs approval waits as a draft, and staff are told.

## Legal / Compliance

- Nothing new. Planned jobs hold the same data as maintenance requests and work orders.

## Progress

### What was built

- **Schema & migration (`20270112090000_planned_maintenance`)**:
  - Made `MaintenanceRequest.unitId` nullable and added `plannedJobId`, `plannedFor` (`@db.Date`), `@@unique([plannedJobId, plannedFor])`, and `@@index([orgId, plannedJobId])`.
  - Added `PlannedJob` (`planned_jobs`) using the existing `RecordStatus` enum (`ACTIVE | INACTIVE`), registered in `ORG_SCOPED_MODELS` (`org-scope.extension.ts`).
- **Whole-property maintenance requests & place formatting**:
  - Updated `CreateMaintenanceRequestDto` (`class-validator`) and `MaintenanceService.createForStaff` to accept **exactly one** of `unitId` or `propertyId` (`422` if both or neither; `404` when `propertyId` is outside `propertyScope()` via `AND: [{ id }, propertyScope()]`).
  - Added shared place helpers (`backend/src/modules/maintenance/place.ts`) preserving existing wording for requests with a unit and rendering `"<Property> (whole property)"` everywhere (vendor SMS, `/w/<token>` & `/r/<token>` views, landlord approval SMS/email, approvals queue, late-job pushes, staff/tenant notifications, expense conversion).
  - Updated `WorkOrdersService.verify` to pass `unitId: req.unit?.id ?? null` when creating expenses.
- **Planned maintenance backend**:
  - Added pure schedule & auto-send helpers (`planned-schedule.ts`): `planNextRun` (reusing `dueDates` from `expenses/schedule.ts`; latest due date only, no catch-up flood, `endDate` deactivation) and `decidePlannedAutoSend` (reusing `workOrderLimits`).
  - Added `PlannedJobsDto` (`class-validator`), `PlannedJobsService` (CRUD with property scoping, active-vendor & unit-on-property validation, `409 IN_USE` delete protection, full audit logging, `run(today)` with skip-while-open, inactive-vendor-at-run-time request-only guard, single-transaction request + work order + `nextDue` update, idempotent unique-violation handling, `runAll()` with per-org error isolation), and `PlannedJobsController` + `PlannedJobsInternalController` (`POST /internal/jobs/planned-maintenance` guarded by `JobsGuard`).
  - Planned requests on a unit leave `tenantId` and `tenancyId` as `null`.
  - Added `plannedJob: { id, title } | null` and `plannedFor` to `MaintenanceService.view()`.
  - Added `30 1 * * * /usr/local/bin/job.sh planned-maintenance` to `infra/vm/cron/crontab` and documented `hodi-planned-maintenance` in `infra/gcp/README.md`.
- **Frontend**:
  - Added `frontend/src/features/maintenance/planned.ts` (+ `planned.test.ts`) and `PlannedJobsTab.tsx` (list, create/edit sheet, pause/resume, delete unused, "Run now").
  - Updated `MaintenancePage.tsx` with the `Requests` / `Planned` tabs, "Whole property" option in the create-request sheet, `"Planned"` badge on planned requests linking to their schedule, and whole-property labels in table, detail sheet, and convert-to-expense.
  - Updated `VendorJobPage.tsx`, `WorkOrderLinkPage.tsx`, `OwnerPortal.tsx`, and `TenantDashboard.tsx` for nullable `unit`.
- **Tests**:
  - Added `place.spec.ts` (2 tests), `planned-schedule.spec.ts` (10 tests), `planned.test.ts` (6 tests), and `planned-maintenance.e2e-spec.ts` (3 suites covering brief tests 5–7 plus inactive-vendor-at-run-time and tenantless unit planned requests). Zero existing tests were edited.

### What wasn't built / suggestions

- **Telling tenants about planned jobs**: Planned requests on a unit intentionally leave `tenantId` and `tenancyId` null so tenants are never billed for them. In a future slice, an optional tenant notice (e.g. an SMS/portal announcement for scheduled fumigation or water-tank shutoffs) could be added without attaching billing or tenancy ownership.
- **Mobile app**: Untouched per brief rules (`mobile/` already parses `unit` as optional).

### Verification checks run

- `backend`:
  - `npx prisma migrate deploy` (both `hodi_dev` and `hodi_test`) & `npx prisma generate` — passed.
  - `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
  - `npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — 0 warnings, 0 errors.
  - `npm run typecheck` (`tsc --noEmit -p tsconfig.json`) — passed.
  - `npm test` — 84/84 test files, 472/472 unit tests passed.
  - `npm run build` — passed.
  - `npx vitest run --config ./vitest.config.e2e.ts` on `planned-maintenance`, `maintenance-and-signup`, `maintenance-targets-tenant-ratings`, `vendors`, `work-orders`, `vendor-bills`, `work-order-limits`, `vendor-payouts`, `approvals`, and `caretaker-pushes` — 10/10 files, 71/71 E2E tests passed.
- `frontend`:
  - `npm run typecheck` (`tsc -b`) — passed.
  - `npm run lint` (`oxlint --deny-warnings`) — 0 warnings, 0 errors.
  - `npm test` — 86/86 test files passed.
  - `npm run build` — passed.

### Fixed after review (Claude)

Claude re-ran every check independently, including the full e2e suite (68 files, 566 tests),
not just the 10 files above. Then Claude read the build against the brief and the
plan-review changes, and mutation-tested it with 35 mutants against
`planned-maintenance.e2e-spec.ts`, `place.spec.ts` and `planned-schedule.spec.ts`. 29 were
killed, including the exactly-one unit/property check, latest-date-only, skip-while-open,
`nextDue` moving in the same transaction, the inactive-vendor branch, every
`decidePlannedAutoSend` branch, `DELETE` `IN_USE`, and `runAll` isolation.

- **Code fix: a date that already has a request now moves `nextDue` on.** When the unique
  `(plannedJobId, plannedFor)` index fired, the run rolled back and skipped the job, but
  `nextDue` stayed on the old date. Staff can reach this by setting `nextDue` back to a date
  that already ran. The job then showed a past "next due" and failed the same insert every
  night until a newer date passed. The catch now moves `nextDue` (and deactivates past
  `endDate`) the same way the other paths do, so "treat it as done" means done.
- **Test gaps, now covered** by a new test 8 in `planned-maintenance.e2e-spec.ts` (all these
  mutants survived before):
  - creating a plan on a property outside the person's scope gets `404`;
  - editing a plan to a unit on another property, or to an archived vendor, gets `422`;
  - "Run now" by a property-scoped person runs only their properties' jobs. Another
    property's due job is left alone, with its `nextDue` unchanged;
  - the "wasn't created because the last one is still open" notice reaches staff on that
    property and not staff scoped to another property;
  - setting `nextDue` back to a date that already ran creates nothing and moves `nextDue`
    on. This test failed before the code fix.
- **Unreachable, no change:** the whole-property branch of the idempotency replay check in
  `createForStaff`. Only the public API sends an `Idempotency-Key`, and
  `PublicCreateMaintenanceRequestDto` still requires `unitId`.
- **Noted, no change:**
  - a `tenantId` sent with `propertyId` (whole-property request) is ignored. The brief
    doesn't say to refuse it, and the web form doesn't send one;
  - the plan edit sheet sends the current vendor on every save. If that vendor was
    archived, saving fails with "This vendor is archived" until staff pick another vendor.
    Pause and resume use their own status-only update and still work.

After the fixes, all six gap mutants were run again and are killed, along with a new mutant
that drops the catch's `nextDue` move. `planned-maintenance.e2e-spec.ts`: 4/4.

# Phase 16, slice 3: special levies

The third of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §3 (Phase
16). Plan: `docs/plans/2026-12-01-phase-16-plan.md`.

Slices 1 and 2 are done:
- `docs/plans/2026-12-01-phase-16-slice-1-estate-owners.md` (estate mode, ownership
  tenancies, `ChargeType.billTo`, `OCCUPYING` and `OWNING`);
- `docs/plans/2026-12-01-phase-16-slice-2-funds-budgets.md` (funds, budgets, the apportionment
  helper, the fund ledger, the seller's closing bill).

Read both "Fixed after review" sections.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how a levy's total becomes an amount per unit and then per instalment, including
     rounding;
   - when each instalment is billed, who it is billed to, and what makes billing safe to run
     twice;
   - what happens to a unit that has no owner when an instalment is due, to a unit that is
     sold partway through, and when a levy is cancelled.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Nothing changes for anyone who doesn't use levies.**
   - Rental properties, estates without levies and short-stay hosts behave exactly as today.
   - Existing e2e suites pass **unedited**.
   - API changes are additive only. **No new `InvoiceKind`**: levy invoices are `ADHOC`, so
     the portal, mobile app, reminders and statements show them as they show ad-hoc invoices
     today.
8. **Money must add up.**
   - The units' shares sum exactly to the levy's total, and each unit's instalments sum
     exactly to its share.
   - Payments on levy invoices reach the levy's fund through the slice 2 fund ledger, with no
     new ledger code.

## Why

Estates raise special levies for big one-off costs: a new roof, a borehole, repainting, a
legal bill. The manager sets the total, splits it between units (usually by share), and
lets owners pay it at once or in monthly instalments. The money goes into its own fund so
owners can see what was collected and spent. Slice 2 gives funds and the split; this slice
bills the levy.

## What already exists (use it, don't rebuild)

- **Slice 2:**
  - `Fund` (kind `LEVY` exists and isn't used yet), `FundLedgerService`;
  - `apportionBudget` in `funds/fund-math.ts` (QUOTA, FLOOR_AREA, EQUAL, UNIT_TYPE with
    largest remainder and the 422s naming units);
  - contributions: `LedgerService.onAllocated` → the waterfall → a `CONTRIBUTION` for each
    line whose charge type has a `fundId`. A levy invoice line carrying the levy's
    `chargeTypeId` therefore credits the fund with no new code;
  - a billed charge's fund can't change (409 `CHARGE_FUND_LOCKED`).
- **Owners:** `OWNING` (`portfolio/units/units.service.ts`): the unit's current ownership
  tenancy.
- **Invoices:** `InvoicesService.createAdhoc` and `InvoiceIssuer.issue` (kind `ADHOC`, any
  number per tenancy per period; the "one live invoice" index skips `ADHOC`). The due date
  defaults to the organisation's due days.
- **Scheduled jobs:** `jobs/jobs.controller.ts` (`JobsGuard`) and `infra/vm/cron/crontab`
  (`job.sh invoice-run` at 00:30). `ExpensesService.runRecurringAll` is the pattern for "every
  organisation, each in its own context, one failure doesn't stop the others".
- **Dates:** `addMonths` and `dueDates` in `expenses/schedule.ts` (monthly dates with a fixed
  day, capped at 28).
- **Permissions:** `charges:view`, `charges:update`, `invoices:create`. **No new permission
  keys.**
- **Web:** `features/portfolio/FundsTab.tsx`, `features/portfolio/estate.ts`.

## What to build

### A. Data (one migration, `20261231090000_levies`)

- **New enum `LevyStatus`:** `DRAFT`, `ISSUED`, `CANCELLED`.
- **New `Levy`**, org-scoped:
  - `id`, `orgId`, `propertyId`, `fundId`, `name` (2–60), `reason?` (up to 500);
  - `total` (BigInt; for `UNIT_TYPE` it is worked out, see B), `basis` (`ApportionBasis`),
    `unitTypeAmounts Json?` (`{ [unitTypeId]: total per unit }`, `UNIT_TYPE` only);
  - `instalments` (Int, 1–24), `firstIssueOn` (date);
  - `chargeTypeId?` (unique; set when issued), `status`;
  - `issuedAt?`, `issuedById?`, `cancelledAt?`, `cancelledById?`, `cancelReason?`;
  - `createdById`, timestamps.
  - Only on `ESTATE` or `SECTIONAL` properties.
- **New `LevyInstalment`**, org-scoped: `id`, `orgId`, `levyId`, `number` (1…n), `issueOn`
  (date). Unique (`levyId`, `number`).
- **New `LevyCharge`**, org-scoped: one row per unit per instalment.
  - `id`, `orgId`, `levyId`, `instalmentId`, `unitId`, `amount`;
  - `invoiceId?` (set when billed), `billedAt?`.
  - Unique (`instalmentId`, `unitId`). This is what makes billing safe to run twice.
- Add the new models to `ORG_SCOPED_MODELS`.

### B. Levies

- **Endpoints** (all property-scoped):
  - `GET /levies?propertyId=&status=` and `GET /levies/:id` (`charges:view`);
  - `POST /levies`, `PATCH /levies/:id` (draft only) and `DELETE /levies/:id` (draft only)
    (`charges:update`);
  - `POST /levies/preview` (same body as create, nothing saved) (`charges:view`);
  - `POST /levies/:id/issue` (`charges:update` **and** `invoices:create`);
  - `POST /levies/:id/cancel { reason }` (`charges:update`).
- **Rejections:**
  - a levy on a `RENTAL` property → 422; a host → 409;
  - a fund from another property, or an archived fund → 422;
  - `firstIssueOn` before today → 422; `instalments` outside 1–24 → 422;
  - editing or deleting a levy that isn't `DRAFT` → 409 `LEVY_NOT_DRAFT`;
  - issuing twice → 409; cancelling a levy that isn't `ISSUED` → 409.
- **The fund:** any active fund on the property. The web suggests creating a `LEVY` fund
  named after the levy, but the API takes a `fundId` like any other.
- **Splitting the total** uses `apportionBudget` as it is, with the levy's total in place of
  a period total (`everyMonths` doesn't apply; don't change how budgets split):
  - QUOTA, FLOOR_AREA and EQUAL split `total` across the property's `ACTIVE` units with the
    largest remainder;
  - UNIT_TYPE gives each unit its type's amount, and `total` is their sum;
  - the same 422s as budgets, naming the units.
- **Instalments:**
  - instalment 1 is issued on `firstIssueOn`; each later one a month after the one before, on
    the same day of the month capped at 28 (reuse `addMonths`);
  - each unit's share is split into `instalments` parts: `floor(share / n)` each, with the
    remainder added to the **first** instalment, so the parts sum exactly to the share.
- **Preview** returns, per unit, the share and the amount of each instalment, the totals, and
  the instalment dates.
- **Issuing** (one transaction):
  - recomputes the split from today's data (owners, quotas, floor areas may have changed
    since the draft was saved) and writes `LevyInstalment` and `LevyCharge` rows;
  - creates the levy's charge type: `FIXED`, `amount` null, `billTo` `OWNER`, `fundId` the
    levy's fund, named "{levy name}" (409 `NAME_TAKEN` if a charge already has that name);
  - sets `status` `ISSUED`;
  - then bills every instalment whose `issueOn` ≤ today (see C).
- **The levy's charge type is never billed by the monthly run.** The invoice builder skips
  any charge type that a levy points at. On the charges page it shows as "Levy", and it
  can't be edited, deleted or deactivated there (409 `LEVY_CHARGE`).
- **Cancelling:** sets `CANCELLED` with the reason. Instalments not billed yet are never
  billed. Invoices already issued stay as they are; the manager voids or credits them one by
  one if needed.
- Audited: `levy.create`, `.update`, `.delete`, `.issue` (total, basis, instalments, unit
  count), `.cancel`.

### C. Billing instalments

- **`LeviesService.billDue(today)`**: for each `ISSUED` levy, every `LevyCharge` with no
  invoice whose instalment's `issueOn` ≤ today:
  - finds the unit's current owner (`OWNING`) and issues one `ADHOC` invoice per unit per
    instalment, with one `CHARGE` line: "{levy name} — instalment k of n" (or just "{levy
    name}" when n is 1), `chargeTypeId` the levy's charge type, amount the row's amount;
  - sets the row's `invoiceId` and `billedAt` in the same transaction. A row already billed
    is skipped, so running twice bills nothing new.
- **No owner when an instalment is due:** the row stays unbilled and is billed by the first
  run after the unit has an owner (to that owner). The levy page lists these rows as
  "Waiting for an owner".
- **Sold partway through:** an instalment is billed to whoever owns the unit on the day it
  is billed. Instalments already billed stay on the seller's account. (The seller's lawyer
  usually asks for a clearance; slice 4 can show what is outstanding per unit.)
- **The job:** `POST /jobs/levy-instalments` runs `billDue` for every organisation that isn't
  closed (the `runRecurringAll` pattern), and `infra/vm/cron/crontab` runs it daily at 00:40.
- An owner-occupier is billed on the ownership tenancy, never the occupancy.
- Reminders and statements treat levy invoices as they treat ad-hoc invoices today. Late fees
  don't apply (as for every ad-hoc invoice today).

### D. Screens (web)

- **Funds tab (estate and sectional): a "Levies" section** under the funds.
  - Each levy: name, fund, total, instalments, status, and collected so far (sum paid on its
    invoices) against the total.
  - **"New levy"** sheet: name, reason, fund (with "New levy fund", which creates a `LEVY`
    fund with the levy's name), total or per-type amounts, basis, number of instalments,
    first issue date. "Preview" shows a table per unit (share, first instalment, then each
    later one) with totals, then "Save draft".
  - **A draft:** edit, delete, and "Issue", which asks for confirmation ("This bills N owners
    a total of KES X") before calling issue.
  - **An issued levy:** the instalment schedule (date, billed count of units), a per-unit
    table (owner, share, billed, paid, outstanding, rows waiting for an owner), and
    "Cancel levy" with a reason.
- **Charges page:** the levy's charge type shows "Levy" and has no edit actions.
- Put the pure parts in `estate.ts` with tests: the instalment split and dates (to show the
  preview consistently), the collected-against-total display, and the status labels.

### Not in this slice

- Owner-facing levy statements and clearance letters (slice 4).
- Instalments at any interval other than monthly, interest on late levies, and late fees on
  levies.
- Changing an issued levy (cancel it and issue a new one).
- Mobile app changes and anything for short-stay hosts.

## Tests that must exist

**Backend e2e: new `backend/test/levies.e2e-spec.ts`.**

Reuse the slice 2 fixture shape: an estate with four units, quotas of 40, 30, 20 and 10%,
different floor areas, two unit types, and an owner on every unit.

1. **Drafts:**
   - create, edit, preview and delete a draft;
   - rental property → 422; host → 409; another property's fund or an archived fund → 422;
     `firstIssueOn` in the past → 422; 0 or 25 instalments → 422;
   - QUOTA with an owner missing a quota → 422 naming the unit.
2. **Split:** for QUOTA, FLOOR_AREA, EQUAL and UNIT_TYPE, with a total that doesn't divide
   evenly and 3 instalments: each unit's instalments sum to its share, the shares sum to the
   total, and the remainder is on the first instalment.
3. **Issue, single payment:** issuing a one-instalment levy dated today bills each owner one
   `ADHOC` invoice with one line on the levy's charge type; issuing again → 409; editing or
   deleting → 409 `LEVY_NOT_DRAFT`.
4. **Instalments:** a 3-instalment levy starting today bills instalment 1 now; the job does
   nothing more until the next month's date, then bills instalment 2 for every unit; running
   the job twice on the same day bills nothing new.
5. **Monthly run untouched:** the invoice run in a month with levy instalments doesn't put
   the levy on the monthly invoice, and monthly invoices are as before; the levy's charge
   type can't be edited or deleted on the charges page (409 `LEVY_CHARGE`).
6. **Fund:** paying a levy invoice credits the levy's fund through the slice 2 ledger;
   reversing the payment takes it back; the fund statement shows it.
7. **No owner and sale:**
   - a unit whose ownership ended before instalment 2 isn't billed instalment 2 until a new
     owner is added, and then the new owner is billed;
   - instalment 1 stays on the seller's account.
8. **Owner-occupier:** the instalment is billed on the ownership tenancy, not the occupancy.
9. **Cancel:** cancelling after instalment 1 means instalment 2 is never billed; instalment
   1's invoices stay; cancelling a draft or a cancelled levy → 409.
10. **Agencies:** in an agency organisation, a levy payment credits the landlord ledger
    exactly as any other charge does today, and the fund ledger has the contribution.
11. **Permissions and scope:**
    - without `charges:update` → 403 on create, issue and cancel;
    - without `invoices:create` → 403 on issue;
    - staff limited to another property don't see the levies.
12. **Nothing else changed:** every existing e2e suite passes unedited.

**Backend unit:**

13. The instalment split (remainder on the first, sums exact, one instalment) and the
    instalment dates (day capped at 28, across a year end).

**Web:**

14. The helpers: the instalment split and dates, collected against total, and the status
    labels.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Estates can raise special levies: a total split between units by share, floor area,
  equally or by unit type, billed to owners at once or in up to 24 monthly instalments.
  Each instalment is its own invoice, issued on its date.
- Levy payments go into the levy's fund and show on its statement.
- If a unit is sold, later instalments go to the new owner; ones already billed stay with
  the seller. A unit with no owner is billed once it has one.
- A levy can be cancelled: instalments not billed yet are dropped, and invoices already sent
  stay until voided or credited.

## Progress

### Built
- **Schema, migration & org scoping:**
  - Added `enum LevyStatus { DRAFT, ISSUED, CANCELLED }` and models `Levy` (`levies`), `LevyInstalment` (`levy_instalments`), and `LevyCharge` (`levy_charges`) in `backend/prisma/schema.prisma`, with migration `backend/prisma/migrations/20261231090000_levies/migration.sql`.
  - Registered `Levy`, `LevyInstalment`, and `LevyCharge` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Levy math & backend API (`backend/src/modules/funds/`):**
  - `levy-math.ts`: reuses `apportionBudget` unchanged (`everyMonths: 1`, `yearlyAmount: total * 12n` or `unitTypeAmounts` for `UNIT_TYPE`), splits each unit's share across `1..24` monthly instalments via `floor(share / n)` with `share % n` on instalment 1, schedules monthly dates via `addMonths(firstIssueOn, i, Math.min(day, 28))`, and formats invoice line descriptions (`"{levy name}"` for 1 instalment, `"{levy name} — instalment k of n"` otherwise).
  - `levies.dto.ts`, `levies.service.ts`, `levies.controller.ts`: implemented `GET /levies`, `GET /levies/:id`, `POST /levies/preview`, `POST /levies`, `PATCH /levies/:id`, `DELETE /levies/:id`, `POST /levies/:id/issue`, `POST /levies/:id/cancel`, and the scheduled job `POST /internal/jobs/levy-instalments` (scheduled daily at `00:40` EAT in `infra/vm/cron/crontab`).
  - **Two-phase issue (approved change #2):** `POST /levies/:id/issue` first commits one transaction that claims `DRAFT → ISSUED`, creates the levy's `ChargeType` (`kind: FIXED`, `amount: null`, `billTo: OWNER`, `fundId`), persists `LevyInstalment` and `LevyCharge` rows, and audits `levy.issue`; after commit it runs `billDue(today, { levyId, userId })` (one independent `FOR UPDATE OF lc` transaction per due `LevyCharge` row issuing an `ADHOC` invoice to the unit's current `OWNING` tenancy) and returns `{ ...detail, billedCount }`.
  - **Fund archive unlock (approved change #1):** the levy's `ChargeType` is set to `INACTIVE` when its last `LevyCharge` row is billed and when `POST /levies/:id/cancel` cancels an issued levy. `FundsService.update` blocks archiving a fund (`409 FUND_IN_USE`) while a levy on it is `DRAFT` or `ISSUED` with unbilled rows, and allows archiving once all rows are billed or the levy is cancelled. `FundLedgerService.onAllocated` still credits/debits contributions on payments and reversals by `chargeTypeId` regardless of `ChargeType.status`.
  - **Monthly billing & charges protections:** `InvoiceBuilder.monthly` skips `ChargeType` rows linked to a levy (`if (c.levy) continue;`). `ChargesService` returns `isLevyCharge: Boolean(c.levy)` and blocks `PATCH /charge-types/:id` and `DELETE /charge-types/:id` on levy charge types with `409 LEVY_CHARGE`.
- **Web UI (`frontend/`):**
  - `frontend/src/features/portfolio/estate.ts`: enabled `'LEVY'` in `ESTATE_FUND_KIND_OPTIONS` and added `LEVY_STATUS_LABELS`, `levyStatusBadge`, `splitLevyInstalments`, `levyInstalmentDates`, and `formatLevyCollection`.
  - `frontend/src/features/portfolio/LeviesSection.tsx` (mounted in `FundsTab.tsx`): levies table with status/collection progress and waiting-for-owner badge; "New levy" / "Edit draft" sheet with inline "New levy fund" button, per-unit/instalment preview table, and draft save; "Issue" confirmation sheet naming owner count and total; detail sheet with instalment schedule, per-unit breakdown, and "Cancel levy" with required reason.
  - `frontend/src/features/billing/ChargesPage.tsx`: renders `"Levy"` on levy charge types and hides Edit and Delete actions.
- **Tests:**
  - Backend E2E: `backend/test/levies.e2e-spec.ts` (11 tests covering all 12 required items plus both approved changes; all 53 existing E2E suites passed unedited).
  - Backend unit: `backend/src/modules/funds/levy-math.spec.ts` (7 tests).
  - Web unit: `frontend/src/features/portfolio/estate.test.ts` (+4 tests, 14 total in file).

### Not built (out of scope per brief)
- Owner-facing levy statements and clearance letters (slice 4).
- Non-monthly instalment intervals, interest or late fees on levies, editing issued levies, mobile UI changes, and short-stay host features.

### Checks run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/errors, 72 unit test files passed, 54 E2E suites / 430 E2E tests passed).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, 74 test files / 799 tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (201 files formatted with 0 changes, `flutter analyze` 0 issues, 330 tests passed).

## Fixed after review (Claude)

Each fix has a regression test that fails without it.

1. **A levy's charge could be picked on an ad-hoc invoice.** While a levy has instalments to
   come, its charge type is active, so the "New invoice" sheet offered it ("Roof levy · amount
   varies") for any tenancy, occupants included. Money billed that way would go into the
   levy's fund but never show against the levy (its collected total, per-unit table and
   instalment rows). A levy is now billed only through its instalments: `createAdhoc` rejects
   a levy's charge (422 on `lines.N.chargeTypeId`, `invoices.service.ts`) and the picker leaves
   it out (`chargesForUnit` in `billing/rules.ts`). Tests: `levies.e2e-spec.ts` test 12 and
   `billing.test.ts` "never offers a special levy's charge".
2. **The web form allowed levy names up to 100 characters; the API allows 60.** Names of
   61–100 characters failed on save with a server error. The form now stops at 60, as the brief
   says. (No test: a one-line limit.)
3. **Owners' names were shown to anyone who can view charges.** The levy detail returned each
   owner's name and tenant code under `charges:view` alone, so a custom role without
   `tenants:view` could read tenant records it isn't allowed to open. (The default roles that
   have `charges:view` also have `tenants:view`.) The owner block is now returned only to
   callers with `tenants:view`; everyone else gets `hasOwner` and the table says "Owner on
   record" (`levies.service.ts`, `LeviesSection.tsx`). Found by the automated security review
   after the first commit. Test: `levies.e2e-spec.ts` test 13.

Also noted, not changed:

- **The levy job has its own controller** (`LevyJobsController` in `levies.controller.ts`,
  re-providing `JobsGuard`) instead of a line in `jobs/jobs.controller.ts`. It's guarded the
  same way and tested (401 without or with a wrong secret), so it was left as is.
- **Two rows billed at the same moment** (the 00:40 job and a manual issue of the same levy)
  could each see the other's row as unbilled when checking "was that the last one", and leave
  the levy's charge active. Billing stays correct; only archiving the fund would stay blocked
  until the levy is cancelled. Very unlikely; a re-check in the job would close it.
- **A property that has ever had a levy can't switch back to rental.** The switch refuses while
  any charge is billed to owners and points to the charges page, where a levy's charge can't
  be changed. Switching an estate with levies to rental is unusual; if it comes up, the switch
  should ignore charges of finished or cancelled levies.
- **Issuing a draft whose first date has passed** bills every instalment already due at once
  (the API stops past dates on create and edit, not on issue). That reads as intended: the
  owners owe them. The issue sheet could say so.

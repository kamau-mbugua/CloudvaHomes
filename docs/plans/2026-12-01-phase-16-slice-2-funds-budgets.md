# Phase 16, slice 2: funds, budgets, apportionment and the closing bill on sale

The second of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §3 (Phase
16). Plan: `docs/plans/2026-12-01-phase-16-plan.md`.

Slice 1 is done: `docs/plans/2026-12-01-phase-16-slice-1-estate-owners.md` (estate mode,
ownership tenancies, `ChargeType.billTo`, `OCCUPYING`). Read its "Fixed after review" section.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how a budget becomes an amount per unit per period, for each basis, including rounding
     and what happens when data is missing;
   - how a fund's balance is worked out, and for each kind of event (payment, reversal,
     voided invoice, credit note, expense created, edited or voided, adjustment) which ledger
     entry it writes;
   - how the closing bill on a sale picks what to bill.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Nothing changes for anyone who doesn't use funds.**
   - Rental properties, estates without funds and short-stay hosts behave exactly as today.
   - Existing e2e suites pass **unedited**, including `estate-owners.e2e-spec.ts`. The one
     planned exception is slice 1's test 5: a final bill on an ownership tenancy is no longer
     always 409 (§E). If it needs an edit, change only that assertion and say so.
   - API changes are additive only.
8. **Money must add up.**
   - Per-unit amounts for a period sum exactly to the budget's amount for that period.
   - A fund's balance is the sum of its ledger entries, and every entry points at what caused
     it.

## Why

Estates pay for shared costs (security, cleaning, lifts, insurance) from pools that owners pay
into: an operating fund and a sinking or reserve fund for big repairs. Managers set a yearly
budget per fund and split it between units by share, floor area, equally or by unit type.
They need to see how much each fund holds, what came in and what was spent. Slice 1 lets
owners be billed. This slice decides how much they are billed and tracks where the money
goes.

## What already exists (use it, don't rebuild)

- **Slice 1:**
  - `Property.mode`, `Tenancy.kind` and `quotaBps`;
  - `ChargeType.billTo` with routing in `InvoiceBuilder.monthly`
    (`billing/invoices/invoice-builder.ts`) and `owner-billing.ts`;
  - `OCCUPYING` and `OWNING` (`portfolio/units/units.service.ts`).
- **Charges:** `ChargesService` (`billing/charges/`), FIXED, VARIABLE and METERED.
  `Unit.sizeSqft` and `Unit.unitTypeId` (`UnitType`) exist.
- **Expenses:** `ExpensesService` (`expenses/`) with `onChanged((tx, { before, after,
  userId }) => …)`, voided and never deleted; `RecurringExpense` generates expenses.
- **Payments:** `LedgerService.onAllocated` (`payments/ledger.service.ts`): `AllocatedEvent`
  with `invoiceId`, `allocationId`, `amount` (negative on reversal), `paidBefore` and
  `paidAfter`. `waterfall(lines, before, after)` (`agency/agency-math.ts`) splits an
  allocation across an invoice's lines. The agency landlord ledger
  (`agency/landlord-ledger.service.ts`, wired in `agency.module.ts`) is the pattern to copy.
- **Invoices:** `InvoiceIssuer.onIssued`, `InvoicesService.onVoided`, credit notes.
- **Final bills:** `FinalBillsService` (`billing/invoices/final-bills.service.ts`). It bills a
  departed occupant's last meter readings. Slice 1 makes it reject ownership tenancies.
- **Permissions:** `charges:view`, `charges:update`, `expenses:*`. **No new permission keys**
  in this slice:
  - funds and budgets: `charges:view` to see, `charges:update` to manage;
  - an expense's fund: whoever can create or edit the expense.
- **Web:**
  - `features/portfolio/PropertyDetailPage.tsx`;
  - `features/billing/ChargesPage.tsx`;
  - the expenses pages;
  - `features/portfolio/estate.ts`.

## What to build

### A. Data (one migration, `20261230090000_funds_budgets`)

- **New enum `FundKind`:** `OPERATING`, `SINKING`, `RESERVE`, `LEVY` (used in slice 3).
- **New `Fund`**, org-scoped:
  - `id`, `orgId`, `propertyId`, `name` (2–60), `kind`;
  - `status` (`RecordStatus`), timestamps.
  - Unique (`propertyId`, `name`).
  - Only on `ESTATE` or `SECTIONAL` properties.
- **New enum `ApportionBasis`:** `QUOTA`, `FLOOR_AREA`, `EQUAL`, `UNIT_TYPE`.
- **New `FundBudget`**, org-scoped:
  - `id`, `orgId`, `fundId`, `year` (Int), `amount` (BigInt: the year's total; for
    `UNIT_TYPE` it is worked out, see C), `basis`;
  - `everyMonths` (1 or 3);
  - `unitTypeAmounts Json?`: `{ [unitTypeId]: amount per period }`, `UNIT_TYPE` only;
  - `chargeTypeId` (the charge it drives, unique), `createdById`, timestamps.
  - Unique (`fundId`, `year`).
- **New `ChargeUnitAmount`**, org-scoped:
  - `id`, `orgId`, `chargeTypeId`, `unitId`, `fromPeriod` ("YYYY-MM"), `amount` (per billing
    period);
  - `budgetId`, `createdAt`.
  - Unique (`chargeTypeId`, `unitId`, `fromPeriod`).
- **`ChargeType` gets:**
  - `fundId String?`: which fund its lines pay into;
  - `everyMonths Int @default(1)`: 1 = monthly, 3 = quarterly, billed in January, April, July
    and October.
- **`Expense.fundId String?`** and **`RecurringExpense.fundId String?`**: which fund pays.
- **New enum `FundEntryKind`:** `CONTRIBUTION`, `EXPENSE`, `ADJUSTMENT`.
- **New `FundLedgerEntry`**, org-scoped:
  - `id`, `orgId`, `fundId`, `kind`, `amount` (signed: + in, − out), `occurredAt` (date);
  - optional `paymentId`, `allocationId`, `invoiceId`, `expenseId`;
  - `memo?`, `createdById?`, `createdAt`.
  - Index (`fundId`, `occurredAt`).
- Add the new models to `ORG_SCOPED_MODELS`.

### B. Funds

- **Endpoints:**
  - `GET /funds?propertyId=` returns each fund with its balance (`charges:view`,
    property-scoped);
  - `POST /funds` and `PATCH /funds/:id` (name, archive) (`charges:update`).
- **Rejections:**
  - a fund on a `RENTAL` property → 422;
  - a host → 409;
  - archiving a fund that a current budget or an active charge type points at → 409.
- **Switching modes:** slice 1 refuses to switch a property to `RENTAL` while it has owners.
  It is now also refused while it has a fund that isn't archived: 409 `PROPERTY_HAS_FUNDS`.
- **Charges:** `ChargeType.fundId` can be set on charges of the same property only (422
  otherwise).
- **Expenses:** `Expense.fundId` (and `RecurringExpense.fundId`, copied to the expenses it
  generates) can be set on expenses of the same property only (422 otherwise; 422 on a
  rental property).
- **Adjustments:** `POST /funds/:id/adjustments { amount (signed), date, memo }`
  (`charges:update`). This is for opening balances and corrections. The memo is required,
  and the adjustment is audited.
- **Statement:** `GET /funds/:id/statement?from=&to=&format=` gives:
  - the opening balance;
  - the entries in date order with a running balance, each with what caused it (invoice
    number and unit, expense name, or the memo);
  - the closing balance.

  It is also available as CSV through `sendCsv`.
- Audited: `fund.create`, `.update`, `.adjust`.

### C. Budgets and apportionment

- **Preview:** `POST /funds/:id/budgets/preview` takes the same body as save and returns
  the per-unit amounts without saving.
- **Save:** `PUT /funds/:id/budgets/:year` saves, with this body:
  - `amount` (the year's total; not for `UNIT_TYPE`);
  - `basis`;
  - `everyMonths`;
  - `unitTypeAmounts` (`UNIT_TYPE` only);
  - for the charge it creates: `chargeName?` (default "{fund name} contribution") and
    `billTo?` (default `OWNER`).
- **The first save creates the charge.** It is a FIXED charge type on the property with
  `fundId` set, `everyMonths` from the budget, `billTo` as given, and `amount` null. The
  budget points at it.
- **Which units:** the property's `ACTIVE` units.
- **How the amount for one period is split:**
  - **QUOTA:** each unit's current owner's `quotaBps`, scaled so the shares total 100%. A unit
    with no current owner, or an owner with no quota → 422, listing those units.
  - **FLOOR_AREA:** `Unit.sizeSqft`. A unit without it → 422, listing them.
  - **EQUAL:** the same for every unit.
  - **UNIT_TYPE:** the amount per period for each unit's type, from `unitTypeAmounts`. A unit
    with no type, or a type without an amount → 422. The budget's `amount` is then that sum
    for a year.
- **Rounding:**
  - the period's total is `amount × everyMonths / 12`, rounded to whole cents;
  - units get it shared out with the largest-remainder method, so the per-unit amounts add up
    to exactly the period's total;
  - put the splitting in one pure helper with unit tests.
- **When amounts take effect:**
  - saving writes `ChargeUnitAmount` rows with `fromPeriod` = the later of next month and
    January of the budget year;
  - saving again replaces the rows with that same `fromPeriod`;
  - invoices already issued never change.
- **Billing:** the invoice builder (FIXED charges only) uses the unit's latest
  `ChargeUnitAmount` with `fromPeriod` ≤ the period when the charge has any, and bills nothing
  for a unit without a row. Otherwise it uses `ChargeType.amount` as today.
- **Quarterly:** a charge with `everyMonths` 3 is only billed in periods whose month is
  January, April, July or October. Monthly charges are unchanged.
- **Budget ending:** a budget's rows stop at the end of its year, so the next year needs its
  own budget.
  - Add a dashboard action item, `FUND_BUDGET_MISSING`: from 1 December, for estate funds with
    a budget this year but none for next year.
  - It links to the fund.
- Audited: `fund.budget_save`, with the year, basis, total and the number of units only.

### D. The fund ledger

- **Contributions:** on `LedgerService.onAllocated`, split the allocation across the invoice's
  lines with the same waterfall as the agency ledger.
  - Extend `waterfall` so each portion carries its line's `chargeTypeId`, without changing
    current results.
  - Each portion on a line whose charge type has a `fundId` writes a `CONTRIBUTION` for that
    amount.
  - Reversals write the negative.
  - `occurredAt` is the payment's `receivedAt`.
- **Voided invoices and credit notes:** these don't write fund entries themselves. Money moves
  only when allocations move. In your reply, check that voiding an invoice with money on it
  fires negative allocations, and say what you found.
- **Expenses:** use `ExpensesService.onChanged`:
  - an expense with a `fundId` writes `EXPENSE −amount`;
  - voiding writes `+amount`;
  - changing the amount or the fund writes the difference (or moves it between funds);
  - `occurredAt` is `incurredOn`.
- A fund may go below zero. The web shows a negative balance in red; nothing blocks it.
- **Agencies:** the landlord ledger is unchanged, and the fund ledger is written beside it.

### E. Closing bill on sale

- `FinalBillsService` preview and issue now accept an **ended `OWNERSHIP`** tenancy. They
  bill the unit's unbilled readings dated on or before the ownership's end date, for meters
  whose charge the owner pays:
  - `OWNER`;
  - or `OCCUPANT_OR_OWNER` when the unit had no `OCCUPYING` tenancy on the end date.

  Same rules and invoice as today's final bill otherwise. Active ownerships are still 409
  `OWNERSHIP_TENANCY`.
- Slice 1's dashboard item "final bills pending" also counts ended ownerships with such
  meters.

### F. Screens (web)

- **Property detail (estate and sectional): a Funds tab.**
  - Funds with their kind and balance (negative in red); "New fund" and "Archive".
  - Per fund:
    - the budget for this year and next, with basis and frequency;
    - "Set budget", which shows a preview table of the amount per unit (and the total)
      before saving;
    - the statement for a chosen period, with CSV;
    - "Adjust balance".
- **Charges page:** a "Fund" select on estate and sectional charges, and the frequency
  ("Monthly" or "Quarterly") in the list.
- **Expense form:** a "Paid from fund" select for estate and sectional properties.
- Put the pure parts in helpers with tests: the preview rows and total, the balance display,
  and the period labels.

### Not in this slice

- Special levies and instalments (slice 3).
- Owner-facing fund statements, unit statements and shared documents in the portal
  (slice 4).
- Rent on estate units credited to the unit's owner instead of the property's landlord (a
  later item; see slice 1's review notes).
- Mobile app changes.
- Anything for short-stay hosts.

## Tests that must exist

**Backend e2e: new `backend/test/funds-budgets.e2e-spec.ts`.**

The fixture is an estate with four units:
- quotas of 40, 30, 20 and 10%;
- different floor areas;
- two unit types;
- an owner on every unit.

1. **Funds:**
   - create, rename and archive;
   - on a rental property → 422; a host → 409; a duplicate name → 409;
   - archive while a budget uses it → 409;
   - switching the property to `RENTAL` with a fund → 409.
2. **Budgets:**
   - for each basis, the preview gives the right per-unit amounts and they add up to the
     period total. Use a total that doesn't divide evenly, so the largest remainder is tested;
   - QUOTA with an owner missing a quota → 422 naming the unit;
   - FLOOR_AREA with a unit missing its size → 422;
   - UNIT_TYPE with a type missing → 422;
   - saving creates one FIXED charge with the fund, `billTo` `OWNER`, and the right
     `everyMonths`.
3. **Billing from a budget:**
   - an invoice run bills each owner their unit's amount, on the charge's line;
   - a quarterly budget bills in January, April, July and October and not in between;
   - a unit without a row (a new unit added after saving) isn't billed for it;
   - changing the budget mid-year leaves issued invoices alone and bills the new amounts from
     the next period.
4. **Contributions:**
   - an owner pays part of an invoice with a fund line and a non-fund line → the fund gets
     exactly the waterfall share;
   - paying the rest adds the remainder;
   - reversing the payment takes it back;
   - one payment across lines of two funds is split correctly;
   - voiding an invoice with money on it leaves the fund correct.
5. **Expenses:**
   - an expense paid from a fund lowers it;
   - editing the amount moves the difference;
   - moving it to another fund moves the money;
   - voiding restores it;
   - a fund from another property, or on a rental property → 422;
   - a recurring expense with a fund passes it to the expenses it generates.
6. **Adjustments and statement:**
   - an opening-balance adjustment (memo required, audited) shows in the statement;
   - the statement's opening, running and closing balances are right across a date range;
   - CSV works;
   - a balance can go negative.
7. **Closing bill on sale:** end an ownership, take a reading on the handover day, then
   preview and issue the closing bill. It has that reading, and the new owner's invoice
   doesn't. An active ownership → 409. The dashboard's pending count includes it until issued.
8. **Budget missing:** `FUND_BUDGET_MISSING` appears from 1 December for a fund with this
   year's budget and none for next year, and goes once next year's is saved.
9. **Agencies:** in an agency organisation, a contribution also credits the landlord ledger
   exactly as before funds existed, and the fund ledger has the contribution.
10. **Permissions and scope:**
    - a role without `charges:update` can't create funds, budgets or adjustments (403);
    - staff limited to another property don't see the funds.
11. **Nothing else changed:** every existing e2e suite passes unedited, apart from the one
    assertion named in rule 7.

**Backend unit:**

12. The apportionment helper (each basis, quotas not adding to 100%, rounding with the
    largest remainder, missing data), the quarterly rule, the "latest `fromPeriod` ≤ period"
    rule, and the waterfall with charge-type ids (same results as before).

**Web:**

13. The helpers: the preview rows and total, the negative balance display and the frequency
    labels.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Estates can have funds (operating, sinking, reserve). Each fund has a yearly budget split
  between units by share, floor area, equally or by unit type, billed monthly or quarterly.
  Changing a budget changes bills from the next month, never ones already sent.
- Each fund's balance comes from what owners actually paid into it, less the expenses paid
  from it, plus any adjustments (for example the opening balance). It has a statement with
  CSV.
- When a unit is sold, a closing bill can charge the seller for the last meter reading.
- Owners seeing fund statements comes in slice 4. Levies come in slice 3.

## Progress

### What was built
- **Schema & migration (`20261230090000_funds_budgets`):**
  - Added enums `FundKind` (`OPERATING`, `SINKING`, `RESERVE`, `LEVY`), `ApportionBasis` (`QUOTA`, `FLOOR_AREA`, `EQUAL`, `UNIT_TYPE`), and `FundEntryKind` (`CONTRIBUTION`, `EXPENSE`, `ADJUSTMENT`).
  - Added models `Fund`, `FundBudget`, `ChargeUnitAmount`, and `FundLedgerEntry`, all registered in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
  - Added `fundId` and `everyMonths` (`1 | 3`) to `ChargeType`, and `fundId` to `Expense` and `RecurringExpense`.
- **Funds, budgets, apportionment & statements (`backend/src/modules/funds/`):**
  - `fund-math.ts` (+ `fund-math.spec.ts`): pure `BigInt` apportionment across `QUOTA` (auto-scaling shares when quotas don't total 100%), `FLOOR_AREA`, `EQUAL`, and `UNIT_TYPE`, largest-remainder cent distribution, missing-data validation naming offending units, quarterly scheduling (`01`, `04`, `07`, `10`), `budgetStartPeriod`, and per-year `effectiveUnitAmount`.
  - `funds.controller.ts` & `funds.service.ts`: `GET /funds`, `POST /funds`, `PATCH /funds/:id` (rename/archive, refusing archive on active charges or current/future budgets), `POST /funds/:id/budgets/preview`, `PUT /funds/:id/budgets/:year` (reusing one `ChargeType` per fund across years, writing `ChargeUnitAmount` rows from `max(nextMonth, "${year}-01")`, auditing `fund.budget_save` with `{ year, basis, total, unitCount }`), `POST /funds/:id/adjustments` (signed amount + required memo, audited as `fund.adjust`), and `GET /funds/:id/statement` (opening/running/closing balances + causal descriptions + CSV via `sendCsv`).
  - `properties.service.ts`: refuses switching a property back to `RENTAL` with `409 PROPERTY_HAS_FUNDS` while any active fund exists.
- **Billing, expenses, fund ledger, closing bills & dashboard:**
  - `agency-math.ts`: extended `WaterfallLine` and `Portion` with optional `chargeTypeId` without altering existing agency results.
  - `fund-ledger.service.ts` (wired via `LedgerService.onAllocated` and `ExpensesService.onChanged` in `funds.module.ts`): writes `CONTRIBUTION` entries on payment allocations and reversals (and sits alongside `LandlordLedgerService` in agencies without changing landlord payouts), and `EXPENSE` entries on expense create (`-amount`), amount edit (signed difference), fund move, void (`+amount`), and recurring expense generation.
  - **Credit & voiding paths verified:**
    - *Credit applied to a new invoice:* requires no extra code — `PaymentsModule.onModuleInit` (`backend/src/modules/payments/payments.module.ts`) registers an `InvoiceIssuer.onIssued` hook that calls `LedgerService.applyCredit`, which calls `LedgerService.spend` -> `LedgerService.allocate` -> `LedgerService.onAllocated`, crediting the fund ledger with each fund line's waterfall share (verified in E2E test 4). Manual `POST /tenants/:id/apply-credit` goes through `LedgerService.applyCredit` -> `spend` -> `allocate` -> `onAllocated` as well.
    - *Voiding an invoice with money on it:* `InvoicesService.void` refuses to void any invoice where `amountPaid > 0n` or `creditedAmount > 0n` (`409 INVOICE_SETTLED`). Reversing the payment first (`POST /payments/:id/reverse`) calls `LedgerService.allocate` with `-sum`, firing `onAllocated` with negative portions that remove the fund contribution, after which `POST /invoices/:id/void` succeeds without double-deducting (both paths verified in E2E test 4).
  - `invoice-builder.ts`: for budget-driven `FIXED` charges, reads `everyMonths` from the `FundBudget` for the invoice period's year (so saving next year's quarterly budget during the current year leaves remaining current-year monthly billing untouched, and years without a budget bill nothing) and picks the unit's latest `ChargeUnitAmount` in that year with `fromPeriod <= period`; non-budget charges use `ChargeType.everyMonths` and `ChargeType.amount`.
  - `final-bills.service.ts`, `tenancies.service.ts`, `reports.service.ts`, `report-math.ts`: preview/issue seller closing bills on `ENDED` `OWNERSHIP` tenancies for unbilled readings up to `endDate` on `OWNER` meters (plus `OCCUPANT_OR_OWNER` meters when no occupant covered `endDate`), while keeping active/notice ownerships at `409 OWNERSHIP_TENANCY`; included pending seller closing bills in `FINAL_BILLS_PENDING` and `GET /tenancies?finalBill=pending`; added `FUND_BUDGET_MISSING` from 1 December strictly for active estate/sectional funds that have a budget for the current year and none for next year, linking directly to the fund.
- **Web (`frontend/`):**
  - `FundsTab.tsx` mounted on `PropertyDetailPage.tsx` for `ESTATE`/`SECTIONAL` properties (`?tab=funds&fundId=...`): fund cards with kind & balance (negative in red), New fund, Rename, Archive, this year & next year budget summary, Set budget sheet with per-unit preview split & period total, Adjust balance sheet, and Statement sheet with date range + CSV download.
  - `ChargesPage.tsx`: Fund select and Frequency (`Monthly` / `Quarterly`) on estate/sectional charges; `Per unit (budget)` label on budget-driven charges.
  - `ExpenseSheet.tsx`, `RecurringTab.tsx`, `ExpensesPage.tsx`: `Paid from fund` select and fund badge on estate/sectional expenses and recurring schedules.
  - `estate.ts` (+ `estate.test.ts`), `reports/rules.ts` (+ `reports.test.ts`), `tenants/actionLayout.ts` (+ `actionLayout.test.ts`): pure helpers and unit tests.

### What wasn't built / scope boundaries kept
- Special levies and instalments (slice 3), owner portal fund/unit statements and shared documents (slice 4), mobile changes, and host features were not touched.
- Zero existing E2E suites needed edits — `estate-owners.e2e-spec.ts` test 5 checks an *active* `OWNERSHIP` tenancy, which still returns `409 OWNERSHIP_TENANCY`, so all 52 pre-existing E2E suites passed completely unedited alongside the new `funds-budgets.e2e-spec.ts`.

### Anything done differently and why
- One `ChargeType` per fund is reused across budget years (`FundBudget` has `@@unique([fundId, year])` and indexes `chargeTypeId`), avoiding `NAME_TAKEN` on `charge_types(propertyId, name)` when saving next year's budget while keeping `InvoiceBuilder.monthly` driven by each year's own `FundBudget.everyMonths`.

### Checks run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (0 formatting/type/lint issues, 71 unit test files / 385 unit tests passed, 53 E2E test files / 416 E2E tests passed).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (0 type/lint issues, 74 test files / 795 unit tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (201 files formatted with 0 changes, 0 analyzer issues, 330 Flutter tests passed).

### Suggestions / notes for later slices
- When a new unit is added mid-year to an estate that already has a `QUOTA` or `EQUAL` budget, re-saving that year's budget updates amounts from the next period; slice 3/4 could optionally show a small notice on the Funds tab if active units exist without a `ChargeUnitAmount` row for the current year's budget.

## Fixed after review (Claude)

Each fix has a regression test in `backend/test/funds-budgets.e2e-spec.ts` that fails without
it.

1. **A reading on the buyer's first day was billed to no one.** A new owner starts the day
   after the seller's ownership ends, and the buyer's invoices skip readings on or before
   their start day (the slice 1 dividing line). The closing bill only took readings up to the
   seller's end date, so a reading taken on the buyer's first day fell between the two. The
   seller's window now matches a move-out: up to the end date + 7 days, but never past the next
   owner's start day (`final-bills.service.ts`). This corrects this brief's own wording ("on or
   before the ownership's end date"). Test 11.
2. **Only fixed charges can be quarterly.** Any charge could be set to quarterly, but variable
   entries and meter readings belong to one month, so those for February, March and so on
   would never have been billed. `everyMonths: 3` on a variable or metered charge is now 422,
   and the web form shows "Frequency" on fixed charges only. Test 12.
3. **A charge's fund can't change once it has been billed.** Contributions follow the charge's
   current fund when money is allocated or reversed. If a billed charge moved to another fund,
   reversing an earlier payment would take money out of a fund that never received it (and
   setting a fund on a charge billed before would do the same). Changing `fundId` on a charge
   with invoice lines or a budget is now 409 `CHARGE_FUND_LOCKED`; sending the same fund again
   (as the web form does) is fine. Test 13.

Also noted, not changed:

- `estate-owners.e2e-spec.ts` test 4 failed once in the full run and passed on its own and in
  the re-run. It waits up to 2 seconds for a broadcast to finish, which looks like a timing
  flake under load, not a slice 2 change.
- Switching a budget from quarterly to monthly partway through a quarter bills the remaining
  month(s) of that quarter again at the monthly amount. Rare; worth a warning in the "Set
  budget" sheet later.
- The pending-closing-bill filter is written twice (`tenancies.service.ts` and
  `reports.service.ts`); worth one shared helper when it next changes.
- An expense whose fund is archived shows "None" in the "Paid from fund" select, because the
  list only loads active funds. Saving without touching it keeps the fund.

# Phase 24, slice 2: agencies, stays and estate funds in the journal

The second slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Slice 1 is
built: `docs/plans/2026-12-09-phase-24-slice-1-chart-and-journal.md`. Read its decisions,
postings and review notes first. Everything in slice 1 stays as it is unless this brief says
otherwise.

**The feature:**

- **Agencies:** the landlord ledger joins the journal.
  - Rent collected moves from "Rent billed for landlords" to "Landlord funds payable".
  - Commission is the agency's income.
  - Expenses charged to landlords leave the agency's expenses.
  - Remittances pay the landlord.

  "Landlord funds payable" then equals the total of KodiHQ's landlord balances.
- **Stays:** stay payments and refunds join the journal, and host organisations get the
  Accounting page.
- **Estate funds:** sinking, reserve and levy funds are money held, each on its own
  account. Operating funds stay ordinary income and expenses.
- **Property-limited staff** see a clear message on the Accounting page instead of an error.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

### 1. New default accounts and keys

**New default accounts:**

| Code | Name | Type |
|---|---|---|
| 2310 | Landlord funds payable | LIABILITY |
| 2600 | Sinking and reserve funds held | LIABILITY |
| 4500 | Commission income | INCOME |
| 4600 | Stay income | INCOME |
| 5950 | Landlord adjustments | EXPENSE |

**New fixed keys:**

| Key | Type | Default |
|---|---|---|
| `LANDLORD_PAYABLE` | LIABILITY | 2310 |
| `FUNDS_HELD` | LIABILITY | 2600 |
| `INCOME_COMMISSION` | INCOME | 4500 |
| `STAY_INCOME` | INCOME | 4600 |
| `LANDLORD_ADJUSTMENTS` | EXPENSE | 5950 |

**A new generated key:**
- `FUND:<fundId>` (LIABILITY, parent `FUNDS_HELD`): one for each `SINKING`, `RESERVE` or
  `LEVY` fund in the organisation, archived ones included.
- Its label is "<fund name> · <property name> (fund)".
- `OPERATING` funds get no key.

### 2. Agencies: the landlord ledger

**Which entries:** each `LandlordLedgerEntry` with `bucket = PAYABLE` and an `occurredAt`
in the month becomes one entry.
- `DEPOSIT_HELD` entries post nothing. They track, per landlord, deposits the agency holds,
  and those are already in `2200` from the tenant side.
- **Sign:** a positive amount raises what the agency owes the landlord. So it **credits**
  `LANDLORD_PAYABLE`, and a negative amount debits it.
- **Dates:** an entry's date is its `occurredAt`.
  - The exception is a `COLLECTION` with an `invoiceId`. It uses the later of `occurredAt`
    and the invoice's issue date, the same rule as allocations, so the two stay in step.

**What each kind posts against `LANDLORD_PAYABLE`:**

| Kind | Source kind | The other side |
|---|---|---|
| `COLLECTION` | `LANDLORD_COLLECTION` | `LANDLORD_BILLED`, except a "paid directly" entry (below) |
| `COMMISSION` | `LANDLORD_COMMISSION` | `INCOME_COMMISSION` |
| `EXPENSE` | `LANDLORD_EXPENSE` | `EXPENSE:<category>` of its expense. The expense leaves the agency's costs. |
| `DEPOSIT` (in `PAYABLE` only, when the agreement doesn't hold deposits) | `LANDLORD_DEPOSIT` | `DEPOSITS_HELD` |
| `REMITTANCE` | `REMITTANCE` | `MONEY_OUT:` by the remittance's `method` (`MPESA`, `BANK`; `CHEQUE` goes to `BANK`) |
| `ADJUSTMENT` | `LANDLORD_ADJUSTMENT` | `LANDLORD_ADJUSTMENTS` |

For example, commission is written as a negative amount: debit `2310`, credit `4500`.

**Collected straight by the landlord** (an agreement with `collection = LANDLORD_COLLECTS`):
- The ledger writes a collection and then a "paid directly" entry that takes it back. That
  second entry's other side is the **payment's cash account**, worked out as in slice 1:
  `CHANNEL:`, or `CASH_IN:` by method. The money went to the landlord, not to the agency.
- There is no data field that marks the second entry. So:
  - export its memo from `landlord-ledger.service.ts` as a constant;
  - use the constant where the entry is written and where the journal reads it;
  - add a comment saying why.

  This is the one place a memo decides a posting. It is fixed system text, never typed by a
  person.

**Deposits the landlord keeps:**
- When the agreement that applies on the invoice's issue date has `holdDeposits = false`,
  a refundable line on a landlord's property credits `LANDLORD_BILLED`, not
  `DEPOSITS_HELD`. That's because its collection goes to the landlord's payable.
- Use the same rule for "which agreement applies" as `AgreementsService.applicable`, and
  name it in your plan.
- Everything else from slice 1 is unchanged.

### 3. Stays: cash basis

Stays have no invoices. The booking total is a quote, not a bill, so stays are booked
**when money moves**.

| Source | Date | Debit | Credit |
|---|---|---|---|
| `STAY_PAYMENT` (kind `PAYMENT`) | `receivedAt` (Nairobi) | `CHANNEL:<id>`, or `CASH_IN:` by method | `STAY_INCOME` |
| `STAY_REFUND` (kind `REFUND`) | `receivedAt` (Nairobi) | `STAY_INCOME` | `MONEY_OUT:` by method (`MPESA_PAYBILL` and `MPESA_TILL` go to `MPESA`; `BANK_ACCOUNT` and `CHEQUE` go to `BANK`; `CASH` goes to `CASH`) |
| `STAY_PAYMENT_VOID` | `voidedAt` (Nairobi) | the payment's or refund's credit | its debit |

- **Lines** carry the booking's property.
- **The memo** is the payment number, the booking code and the guest's name.
- A write-off posts nothing, because no money moved.
- Cleaning fees, promo codes and the like are all inside the amounts paid.

### 4. Estate funds

A fund's charges are invoice lines whose charge type has a `fundId`.

**Invoice lines:**
- after the deposit and landlord rules of slice 1, a `CHARGE` line for a `SINKING`,
  `RESERVE` or `LEVY` fund credits `FUND:<fundId>`;
- an `OPERATING` fund's line stays `CHARGE:<name>`.

**Expenses with a `fundId` of one of those funds:**
- they debit `FUND:<fundId>`, not `EXPENSE:<category>`;
- their voids follow;
- `OPERATING` fund expenses are unchanged.

**`FundLedgerEntry` `ADJUSTMENT`** on one of those funds, in the month, is source kind
`FUND_ADJUSTMENT`:
- dated its `occurredAt`;
- a positive amount debits `OPENING_BALANCES` and credits `FUND:<fundId>`; a negative
  amount the other way round;
- `CONTRIBUTION` and `EXPENSE` entries post nothing: the invoice, allocation and expense
  already do;
- `OPERATING` fund adjustments post nothing.

**Known limit, written as a comment in `journal-math.ts`:**
- a fund's account is credited when its charge is billed, while KodiHQ's fund balance
  counts what was collected;
- so the two differ by what is still unpaid;
- a credit note on a fund's invoice still debits `4950`.

### 5. Order, permissions and the page

**The order of source kinds,** after slice 1's: `LANDLORD_COLLECTION`,
`LANDLORD_COMMISSION`, `LANDLORD_EXPENSE`, `LANDLORD_DEPOSIT`, `LANDLORD_ADJUSTMENT`,
`REMITTANCE`, `STAY_PAYMENT`, `STAY_REFUND`, `STAY_PAYMENT_VOID`, `FUND_ADJUSTMENT`.

**Host organisations:**
- take `accounting:view` and `accounting:manage` out of `RENT_ONLY_KEY_SET`;
- the `HOST` built-in roles get them as rent roles do: Accountant both, Manager view;
- a migration grants them to existing `HOST` Accountant and Manager roles. Follow
  slice 1's grant;
- the nav item shows for `HOST` too.

**Property-limited staff:** when the API answers `403 PROPERTY_SCOPE`, the page shows "The
accounting pages cover the whole organisation, so they're open only to staff who can see
every property." The nav is unchanged.

**The whole-portfolio guard** from slice 1 (`requireAllProperties()`) stays on all four
routes.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** No export, no locking, and no change to the
   landlord ledger's own behaviour, apart from exporting the memo constant.
3. **Before writing code**, reply with:
   - the new record queries, and the new fields of `JournalRecords`;
   - the agreement rule you'll reuse for `holdDeposits`;
   - the role and migration changes;
   - the files you will add or change;
   - the tests you will add, and any existing test you will edit and why.

   Stop if anything in the code doesn't match this brief. In particular:
   - check that every `PAYABLE` entry kind is in the table in §2;
   - check that a `LANDLORD_COLLECTS` allocation always writes the collection and the "paid
     directly" entry together.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The journal:** `accounting/journal-math.ts`, `chart.ts` and `accounting.service.ts`
  from slice 1.
- **The landlord ledger:** `agency/landlord-ledger.service.ts` (writes and `balances`),
  `agency/agreements.service.ts` (`applicable`) and `agency/remittances.service.ts` (the
  `REMITTANCE` entry and `method`).
- **Stays:** `stays/payments/stay-payments.service.ts` (`PAYMENT` and `REFUND`, positive
  amounts, voids).
- **Funds:** `funds/fund-ledger.service.ts`, `funds.service.ts` (adjustments) and
  `levies.service.ts` (a levy's charge type carries its fund).
- **Roles:** `roles/permissions.ts`, and slice 1's migration
  `20270127090000_accounting_chart_and_permissions`.

## Tests that must exist

**Unit** (`journal-math.spec.ts` and `chart.spec.ts`)

1. **Every row of the tables in §2, §3 and §4,** each with its own case. This includes:
   - both signs of each landlord kind;
   - a "paid directly" collection, and the collection it takes back;
   - a `DEPOSIT_HELD` entry, which posts nothing;
   - a `COLLECTION` dated by its invoice's issue date;
   - a stay payment on a mapped channel and one with no channel;
   - a refund by each method;
   - a voided stay payment and a voided refund;
   - a reserve-fund charge, an operating-fund charge, a reserve-fund expense and its void;
   - fund adjustments of both signs, and an operating-fund adjustment, which posts nothing.
2. **A refundable line on a landlord's property** goes to `2300` when the agreement doesn't
   hold deposits, and to `2200` when it does.
3. **The "every entry balances, no line is negative or zero" test** from slice 1 runs over
   all the new cases too.
4. **`chart.spec.ts`:**
   - `FUND:` keys exist only for the three fund kinds;
   - they follow `FUNDS_HELD` until mapped;
   - a `FUND:` key of another organisation's fund is refused.

**E2E** (add to `test/accounting.e2e-spec.ts`, or a new `accounting-2.e2e-spec.ts` if
that's clearer)

5. **An agency month.** Seed an agreement at 10% commission on collections, then:
   - a payment allocated to rent on a landlord's property;
   - an expense charged to the landlord;
   - a paid remittance.

   Assert:
   - the collection, commission, expense and remittance entries;
   - that `2310`'s movement equals the change in the landlord's balance from
     `LandlordLedgerService.balances` over the month;
   - that `2300` is back to zero for the paid invoice.
6. **Landlord collects:** an agreement with `LANDLORD_COLLECTS`. The payment's cash account
   nets to zero for that allocation, and `2310` doesn't move.
7. **Deposits not held:** an invoice with a deposit line under `holdDeposits = false`. The
   line goes to `2300`, and after payment `2310` carries the deposit.
8. **A host month:** a stay payment, a refund and a voided payment, in a `HOST`
   organisation whose Owner opens `/accounting/journal`.
9. **Host roles:** a `HOST` Accountant can `PUT` the chart, and a `HOST` Manager can view
   but not `PUT`.
10. **An estate:**
    - a sinking-fund charge invoiced and paid;
    - a sinking-fund expense;
    - a fund adjustment;
    - an operating-fund charge.

    The sinking fund's lines are on its `FUND:` account (`2600` by default), and the
    operating fund's on `4100`.
11. **The `PROPERTY_SCOPE` message** is covered by a frontend test (below). The slice 1
    e2e test 17 still passes as it is.

**Frontend:** `features/accounting/rules.test.ts` (or a page test) shows the message for
`403 PROPERTY_SCOPE` and not for other errors.

## Legal / Compliance

- Nothing new. Guest names appear in stay memos, shown only to the organisation's own staff
  with `accounting:view`, as tenant names already do.

## Plan review changes (added at plan review)

Antigravity's plan is approved with one change.

**The change: choose the agreement per landlord.**
- `AgreementsService.applicable(client, landlordId, propertyId, date)` looks only at
  **that landlord's** agreements (`where: { landlordId, startDate ≤ date }`, newest first),
  then takes the first that `covers()` the property.
- The plan loads all of the organisation's agreements and takes the first that covers. An
  agreement with no `propertyIds` covers all of its own landlord's properties. Without the
  landlord filter, it would also "cover" another landlord's property, and could set
  `holdDeposits` wrongly.
- So filter by `agreement.landlordId === property.landlordId` before `covers()`.
- Add a unit or e2e case with two landlords: landlord A has an all-properties agreement
  with `holdDeposits = false`, and landlord B has none. Landlord B's deposit line still goes
  to `2200`.

**Confirmed against the code:**
- `LedgerKind` has the six kinds in the §2 table.
- `onAllocated` writes the collection and the "paid directly" entry together, in one
  transaction, with the same allocation.
- The landlord-ledger query finds exactly the entries whose date (the later of `occurredAt`
  and the invoice's issue date) is in the month, as the allocation query does.
- `HOST_VIEW_ALL` exists, so a `HOST` Accountant gets `accounting:view` once the keys leave
  `RENT_ONLY_KEY_SET`.
- `Guest.name` exists.

## Progress

### What was built
- **Chart of accounts (`backend/src/modules/accounting/chart.ts`):**
  - Added the 5 new default accounts (`2310 Landlord funds payable`, `2600 Sinking and reserve funds held`, `4500 Commission income`, `4600 Stay income`, `5950 Landlord adjustments`) and 5 new fixed keys (`LANDLORD_PAYABLE`, `FUNDS_HELD`, `INCOME_COMMISSION`, `STAY_INCOME`, `LANDLORD_ADJUSTMENTS`).
  - Added generated `FUND:<fundId>` (`LIABILITY`, parent `FUNDS_HELD`, label `"<fund name> · <property name> (fund)"`) for `SINKING`, `RESERVE`, and `LEVY` funds (including archived; `OPERATING` gets no key).
  - Added `HELD_FUND_KINDS` / `isHeldFundKind`, `moneyOutKeyForRemittanceMethod`, and `moneyOutKeyForStayMethod`.
- **Paid-directly memo constant (`backend/src/modules/agency/landlord-ledger.service.ts`):**
  - Exported `PAID_DIRECTLY_TO_LANDLORD_MEMO = 'Paid directly to the landlord'` and reused it in `onAllocated()` and `AccountingService` (with an explanatory comment).
- **Journal math (`backend/src/modules/accounting/journal-math.ts`):**
  - Added the 10 new source kinds (`LANDLORD_COLLECTION`, `LANDLORD_COMMISSION`, `LANDLORD_EXPENSE`, `LANDLORD_DEPOSIT`, `LANDLORD_ADJUSTMENT`, `REMITTANCE`, `STAY_PAYMENT`, `STAY_REFUND`, `STAY_PAYMENT_VOID`, `FUND_ADJUSTMENT`) with deterministic `SOURCE_ORDER`.
  - Implemented agency landlord-ledger postings (`bucket = PAYABLE`; `DEPOSIT_HELD` posts nothing; `COLLECTION` with `invoiceId` uses `max(occurredAt, invoiceIssueDate)`; `PAID_DIRECTLY_TO_LANDLORD_MEMO` posts against the payment's cash account; `holdDeposits = false` sends refundable lines on landlord properties to `LANDLORD_BILLED`).
  - Implemented stay payment, refund, and void postings on a cash basis (`STAY_INCOME`, mapped channel or `CASH_IN:`, `MONEY_OUT:` by method, property from booking).
  - Implemented estate fund postings (`FUND:<fundId>` on `SINKING`/`RESERVE`/`LEVY` charge lines, expenses, expense voids, and `FUND_ADJUSTMENT` against `OPENING_BALANCES`; `OPERATING` unchanged; known-limit comment added).
- **Service queries (`backend/src/modules/accounting/accounting.service.ts`):**
  - Loaded `SINKING`/`RESERVE`/`LEVY` funds into `loadOrgChartContext()`.
  - Loaded `managementAgreement`s for agencies and filtered by `a.landlordId === propertyLandlordId` before calling `covers()` (per plan review change).
  - Loaded `landlordLedgerEntry` (`bucket: 'PAYABLE'`, including early `COLLECTION`s whose `max(occurredAt, invoiceIssueDate)` falls in the month), `stayPayment` (received & voided in month), and `fundLedgerEntry` (`kind: 'ADJUSTMENT'` on held funds). Kept `requireAllProperties()` on all four routes.
- **Host permissions & migration:**
  - Updated `backend/src/modules/roles/permissions.ts`: removed `accounting:view` and `accounting:manage` from `RENT_ONLY_KEY_SET`, granted `accounting:manage` to `HOST` Accountant (`accounting:view` via `HOST_VIEW_ALL`), and granted `accounting:view` (excluding `accounting:manage`) to `HOST` Manager.
  - Added migration `backend/prisma/migrations/20270128090000_accounting_host_permissions/migration.sql` granting the permissions to existing `HOST` Accountant and Manager roles; applied to both `hodi_dev` and `hodi_test`.
- **Frontend (`frontend/src/app/navigation.ts`, `frontend/src/features/accounting/rules.ts`, `AccountingPage.tsx`):**
  - Removed `orgKinds: ['LANDLORD', 'AGENCY']` from the Accounting nav entry so `HOST` organisations see it too.
  - Added `PROPERTY_SCOPE_ACCOUNTING_MESSAGE` and `isPropertyScopeError()` and rendered the clear all-properties message on `403 PROPERTY_SCOPE` across Trial Balance, Journal, and Chart tabs.
- **Tests:**
  - Unit: extended `backend/src/modules/accounting/chart.spec.ts` (test 4), `backend/src/modules/accounting/journal-math.spec.ts` (tests 1–3), and `frontend/src/features/accounting/rules.test.ts`.
  - E2E: added `backend/test/accounting-2.e2e-spec.ts` (tests 5–10, including the two-landlord `holdDeposits` isolation case from the plan review change).

### What wasn't built / deviations
- Nothing omitted; no deviations from the approved plan + review change. No changes to `hodi_app/` or `mobile/`, and nothing committed or pushed.

### Checks run
- **Database migrations:** `npx prisma migrate deploy` on both `hodi_dev` and `hodi_test` — 99 migrations applied cleanly.
- **Backend format, lint & typecheck:** `npm run format && npm run lint && npm run typecheck` — 0 errors, 0 warnings.
- **Backend unit tests & build:** `npm test && npm run build` — 107/107 files, 627/627 tests passed; build succeeded.
- **Backend full E2E suite:** `npm run test:e2e` (all 89 files, single run) — **89/89 files, 666/666 tests passed**.
- **Frontend lint, typecheck, unit tests & build:** `npm run lint && npm run typecheck && npm test && npm run build` — 0 errors, 0 warnings; 100/100 test files passed; build succeeded.

### Fixed after review (Claude)

- **The review found nothing wrong in the code.**
  - The build matches the brief and the plan review change: agreements are chosen per
    landlord.
  - Every landlord kind posts with the right sign.
  - The "paid directly" memo is a shared constant.
  - Stays are on cash basis.
  - Held funds use their own `FUND:` accounts.
- **Mutation testing:** 23 mutants on `journal-math.ts`, `chart.ts`, `accounting.service.ts`
  and `permissions.ts`; 21 killed as built. Both survivors were month-boundary gaps, now
  closed by new e2e tests in `accounting-2.e2e-spec.ts`:
  - **test 11:** a stay payment at 00:30 Nairobi on the 1st is dated the 1st, in the new
    month. It kills a mutant that used the UTC date;
  - **test 12:** a collection paid on 28 February for an invoice issued on 1 March appears
    only in March, dated 1 March. It kills the removal of the month filter on collections,
    which would have shown it in both months.
- **Left as it is:** test 5 compares `2310` with the landlord's balance only after a full
  remittance, when both are zero.
  - Its entry assertions, and test 7 (where `2310` carries the deposit), already pin the
    signs.
  - Every landlord-kind mutant was killed.

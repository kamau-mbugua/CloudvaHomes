# Phase 24, slice 1: chart of accounts and the rent journal

The first slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Read its
"Already built" and "Decisions" first.

**The feature:**

- **A chart of accounts per organisation,** with sensible defaults. Staff can rename
  accounts, add their own, and choose which account each kind of posting goes to.
- **A general-ledger journal for a month,** worked out from KodiHQ's records. It covers
  invoices, credit notes, payments, allocations, deposits, expenses and vendor bills, and
  every entry balances.
- **A trial balance for the month.**
- **A new web page, Accounting,** with three tabs: Trial balance, Journal and Chart of
  accounts.

Nothing is exported yet (slice 3). Agencies' landlord ledger, stays and estate funds come in
slice 2.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

### 1. The chart: defaults in code, the organisation's changes stored

- **Account types:** `ASSET`, `LIABILITY`, `EQUITY`, `INCOME`, `EXPENSE`.
- **The default accounts** are a constant in code (`accounting/chart.ts`):

  | Code | Name | Type |
  |---|---|---|
  | 1000 | Cash on hand | ASSET |
  | 1010 | M-Pesa collections | ASSET |
  | 1015 | M-Pesa payouts | ASSET |
  | 1020 | Bank | ASSET |
  | 1100 | Tenant receivables | ASSET |
  | 2000 | Accounts payable | LIABILITY |
  | 2100 | Tenant prepayments | LIABILITY |
  | 2200 | Tenant deposits held | LIABILITY |
  | 2300 | Rent billed for landlords | LIABILITY |
  | 2400 | Withholding tax payable | LIABILITY |
  | 3000 | Opening balances | EQUITY |
  | 4000 | Rent income | INCOME |
  | 4100 | Service charges and utilities | INCOME |
  | 4200 | Move-in fees | INCOME |
  | 4300 | Late fees | INCOME |
  | 4900 | Other income | INCOME |
  | 4950 | Credit notes and allowances | INCOME |
  | 5000 | Repairs and maintenance | EXPENSE |
  | 5100 | Utilities | EXPENSE |
  | 5200 | Security | EXPENSE |
  | 5300 | Cleaning | EXPENSE |
  | 5400 | Salaries and wages | EXPENSE |
  | 5500 | Taxes and rental income tax | EXPENSE |
  | 5600 | Insurance | EXPENSE |
  | 5700 | Management fees | EXPENSE |
  | 5800 | Rent paid | EXPENSE |
  | 5900 | Other expenses | EXPENSE |

- **Posting keys.** Each posting the journal makes has a fixed key, a type and a default
  account:

  | Key | Type | Default |
  |---|---|---|
  | `RECEIVABLES` | ASSET | 1100 |
  | `TENANT_CREDIT` | LIABILITY | 2100 |
  | `DEPOSITS_HELD` | LIABILITY | 2200 |
  | `LANDLORD_BILLED` | LIABILITY | 2300 |
  | `ACCOUNTS_PAYABLE` | LIABILITY | 2000 |
  | `WHT_PAYABLE` | LIABILITY | 2400 |
  | `OPENING_BALANCES` | EQUITY | 3000 |
  | `CASH_IN:MPESA`, `CASH_IN:BANK`, `CASH_IN:CASH` | ASSET | 1010, 1020, 1000 |
  | `MONEY_OUT:MPESA`, `MONEY_OUT:BANK`, `MONEY_OUT:CASH` | ASSET | 1015, 1020, 1000 |
  | `INCOME_RENT`, `INCOME_CHARGE`, `INCOME_MOVE_IN`, `INCOME_LATE_FEE`, `INCOME_ADJUSTMENT`, `INCOME_CREDIT_NOTES` | INCOME | 4000, 4100, 4200, 4300, 4900, 4950 |
  | `EXPENSE:<ExpenseCategory>` (each of the 10) | EXPENSE | 5000 … 5900, in the enum's order |

- **Two kinds of key are made from the organisation's own records.** Each one follows its
  parent key's account until it is mapped itself:
  - `CHANNEL:<paymentChannelId>`, one per payment channel, archived ones included. Its
    parent is `CASH_IN:` for the channel's kind:
    - `MPESA_PAYBILL` and `MPESA_TILL` go to `MPESA`;
    - `BANK_ACCOUNT` and `CHEQUE` go to `BANK`;
    - `CASH` goes to `CASH`.
  - `CHARGE:<name>`, one per distinct charge-type name in the organisation (trimmed and in
    lower case, so "Water" on two properties is one key). Its parent is `INCOME_CHARGE`.
- **What's stored is only the organisation's changes:**
  - `ChartAccount` `(orgId, code, name, type)`, `@@unique([orgId, code])`: an organisation's
    own account, or a new name for a default one;
  - `AccountMapping` `(orgId, key, code)`, `@@unique([orgId, key])`: a key mapped away from
    its default, or from its parent.

  A row that equals its default isn't stored. Saving the defaults back deletes the rows.
- **The rules, checked on save (`422`, with the field in the details):**
  - a code is 1 to 20 characters: letters, digits, `.` and `-`, starting with a letter or
    digit. A name is 1 to 80 characters, trimmed;
  - codes are unique within the chart;
  - a default account keeps its type. It can be renamed, but not removed;
  - a key must be known: a fixed key, or a `CHANNEL:` or `CHARGE:` key of this organisation;
  - a key maps to a code that is in the chart and has the key's type;
  - an organisation's own account can be removed only if no key maps to it.
- **Who can change it:** new permissions `accounting:view` and `accounting:manage`.
  - Built-in roles: Owner has both, Accountant has both, Manager has view.
  - Add them to `systemRoleDefaults` for `LANDLORD` and `AGENCY` organisations.
  - Write a migration that grants them to existing built-in roles, as
    `20270110090000_vendor_bill_payouts_and_withholding` did for `vendor-bills:pay`.

### 2. The journal: one pure function

- `buildJournal(records, chart)` in `accounting/journal-math.ts` takes plain records and the
  effective chart, and returns entries. The service only loads the records.
- **An entry** has:
  - `date` (`YYYY-MM-DD`);
  - `source`: `{ kind, id, number }`;
  - `memo`;
  - `lines`: `{ code, name, debit, credit, propertyId }`.
- **How lines are made:**
  - lines on the same account and property within one entry are summed;
  - a negative amount goes to the other side, so no line is negative;
  - zero lines are dropped, and an entry with no lines is dropped;
  - **every entry's debits equal its credits.** A test asserts this over every case.
- **Order:** by date, then source kind in the order of the table below, then number, then id.
- **Dates:** a timestamp becomes its Africa/Nairobi calendar date. Reuse the existing
  helper; name it in your plan.

### 3. The postings

| Source | Date | Debit | Credit |
|---|---|---|---|
| `INVOICE`: every invoice issued in the month, whatever its status now | `issueDate` | `RECEIVABLES`: total | each line (see below) |
| `INVOICE_VOID`: an invoice voided in the month | `voidedAt` | the invoice's credits | the invoice's debits |
| `CREDIT_NOTE` | `createdAt` | `INCOME_CREDIT_NOTES`, or `LANDLORD_BILLED` if the invoice is on a landlord's property (below) | `RECEIVABLES` |
| `PAYMENT`, not `DEPOSIT` | `receivedAt` | `CHANNEL:<id>`; with no channel, `CASH_IN:` by method | `TENANT_CREDIT` |
| `PAYMENT`, `DEPOSIT` (a deposit used) | `receivedAt` | `DEPOSITS_HELD` | `TENANT_CREDIT` |
| `ALLOCATION` | the later of its payment's `receivedAt` and its invoice's `issueDate` | `TENANT_CREDIT` | `RECEIVABLES` |
| `DEPOSIT_OPENING`: a `DepositTransaction` of kind `OPENING` | `createdAt` | `OPENING_BALANCES` | `DEPOSITS_HELD` |
| `DEPOSIT_REFUND`: kind `REFUNDED` | `createdAt` | `DEPOSITS_HELD` | `MONEY_OUT:MPESA` if it was paid by an M-Pesa payout, else `MONEY_OUT:BANK` |
| `EXPENSE` | `incurredOn` | `EXPENSE:<category>` | `ACCOUNTS_PAYABLE` if it has a vendor bill, else `MONEY_OUT:BANK` |
| `EXPENSE_VOID` | `voidedAt` | the expense's credit | the expense's debit |
| `VENDOR_BILL_PAID` | `paidOn` | `ACCOUNTS_PAYABLE`: `amount` | `MONEY_OUT:` by `paidMethod` (`CHEQUE` goes to `BANK`): `amount − withholdingAmount`; `WHT_PAYABLE`: `withholdingAmount` |

**Invoice lines,** each credited to:
- a `refundable` line: `DEPOSITS_HELD`;
- otherwise, **a landlord's property:** `LANDLORD_BILLED`, unless the agency keeps the late
  fee (`lateFeeKeptBy = AGENCY`).
  - A landlord's property is one with a `landlordId` in an `AGENCY` organisation: the same
    test as `LandlordLedgerService.landlordOf`.
- otherwise, by kind:
  - `RENT`: `INCOME_RENT`;
  - `CHARGE`: `CHARGE:<its charge type's name>`, or `INCOME_CHARGE` if it has none;
  - `MOVE_IN`: `INCOME_MOVE_IN`;
  - `LATE_FEE`: `INCOME_LATE_FEE`;
  - `ADJUSTMENT`: `INCOME_ADJUSTMENT`.

**Property on each line:**
- invoice, void, credit note and allocation lines carry the invoice's property;
- expense and vendor bill lines carry the expense's property;
- deposit lines carry the tenancy's property;
- payment lines carry `null`.

**Left out on purpose,** because another source already posts them:
- `DepositTransaction` `RECEIVED`: the invoice and the allocation;
- `APPLIED`: the `DEPOSIT` payment;
- `REVERSAL`: the negative payment and allocations.

**Memos:**
- the source's number, then the tenant's name, or for an expense its name and payee;
- for example, `INV-2026-000123 · Jane Wanjiru`.

**Checks your plan must report:**
- that an invoice's `total` always equals the sum of its lines' `amount`. If it doesn't,
  say where;
- how a `REFUNDED` transaction can be tied to an M-Pesa `Payout`. If it can't be tied
  reliably, say so, and every refund goes to `MONEY_OUT:BANK`;
- that a reversal's allocations belong to the negative payment.

**Known limit, written in the code where expenses are loaded:** expenses are edited in place,
so a past month's journal can change after the event. Period locking (slice 4) closes this.

### 4. The API

All routes are under `/accounting`, org-scoped, and need `accounting:view` unless noted.

- **`GET /accounting/chart`** returns:
  - `accounts`: `{ code, name, type, isDefault, isRenamed }`, sorted by code;
  - `mappings`: `{ key, label, group, type, code, parentKey, isDefault }`, for every fixed
    and generated key.

  A label reads like "Water (charge)" or "Paybill 123456 (payment channel)".
- **`PUT /accounting/chart`** (`accounting:manage`) takes
  `{ accounts: [{ code, name, type }], mappings: [{ key, code }] }`.
  - The body is the full set of changes, and replaces what is stored.
  - It is audited as `accounting.chart`, with the changed rows.
  - It returns the same body as `GET`.
- **`GET /accounting/journal?period=YYYY-MM`** returns `{ period, entries, totals: { debit, credit } }`.
- **`GET /accounting/trial-balance?period=YYYY-MM`** returns, from the same entries, the
  period's movement for each account used:
  - rows `{ code, name, type, debit, credit }`, sorted by code;
  - totals, where debits equal credits.

  Opening and closing balances are out of scope (see the plan).
- **`period`:** `YYYY-MM`, no later than the current Nairobi month. Anything else is `422`.
- **Money in responses** follows the existing reports endpoints. Name the one you follow.
- **The new models** go in `ORG_SCOPED_MODELS`.

### 5. The web page

- **Accounting** (`/app/accounting`) has its own nav item next to Reports.
  - It is shown with `accounting:view`.
  - It is not shown in `HOST` organisations until slice 2.
- **A month picker,** which defaults to last month (Nairobi).
- **Trial balance** (the default tab): code, account, debit, credit, and totals.
- **Journal:** entries grouped with their lines, 100 at a time with "Show more".
- **Chart of accounts:**
  - a table of accounts: rename, add, and remove one of the organisation's own;
  - a table of postings, by group, each with an account picker limited to the key's type,
    and "Use default";
  - Save and Cancel. Read-only without `accounting:manage`.
- **`features/accounting/rules.ts`** mirrors the save rules (same messages) and the "last
  month" default, with `rules.test.ts`.
- Follow `features/reports/` for layout, loading and empty states. Don't run Prettier on
  frontend files.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** No export, no locking, no landlord ledger, stays or
   funds in the journal.
3. **Before writing code**, reply with:
   - the schema and migration (including the permission grant);
   - the record queries for one month, and the input type of `buildJournal`;
   - the three checks from §3;
   - the files you will add or change;
   - the tests you will add, and any existing test you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Ledger:** `payments/ledger.service.ts` (allocations, deposit entries), `payments.service.ts`
  (reversals), `accounts.service.ts` and `deposit-settlement/` (deposit use and refunds).
- **Landlords:** `agency/landlord-ledger.service.ts` (`landlordOf`, `lateFeeKeptBy`).
- **Expenses:** `expenses/`; vendor bills in `maintenance/vendor-bills.service.ts`. A bill
  can be voided only while unpaid, and voiding it voids its expense.
- **Reports:** `reports/` (controller, service, `report-math.ts`), as the pattern for a
  read-only report with pure math and table tests.
- **Permissions:** `roles/permissions.ts` (catalogue, `systemRoleDefaults`).
- **Org scope:** `prisma/org-scope.extension.ts`.
- **Web:** `frontend/src/features/reports/` (`ReportsPage.tsx`, `api.ts`, `rules.ts`), and
  the nav in `App.tsx`.

## Tests that must exist

**Unit**

1. **`journal-math.spec.ts`,** table tests for every row of the postings table and every
   invoice-line rule, including:
   - a negative `ADJUSTMENT` line;
   - a `CHARGE` line with and without a charge type;
   - a `CHANNEL:` key that is mapped, and one that falls back to its kind;
   - a payment with no channel;
   - a `DEPOSIT` payment;
   - a negative (reversal) payment;
   - the allocation date rule, both ways;
   - a refund by payout and by hand;
   - an expense with and without a vendor bill;
   - a vendor bill paid by each method, with and without withholding;
   - a landlord's property, and an agency-kept late fee.
2. **In the same spec, one test runs every case above and asserts that each entry balances
   and no line is negative.**
3. **`chart.spec.ts`:** every save rule in §1, each with its own case. Also:
   - a generated key follows its parent until mapped;
   - rows equal to defaults are not stored.

**E2E** (`test/accounting.e2e-spec.ts`)

4. **A month's journal.** Seed:
   - an invoice with `RENT`, a `CHARGE` "Water" and a refundable deposit line;
   - an M-Pesa payment allocated to it;
   - a credit note;
   - an expense with no vendor bill.

   Assert the exact entries and lines, and that the totals balance. The trial balance has
   the same totals.
5. **The allocation date.** A payment received on the last day of one month, for an
   invoice issued on the 1st of the next:
   - the payment is in the first month and the allocation in the second;
   - `2100 Tenant prepayments` carries a credit in the first month's trial balance.
6. **A void.** An invoice issued in one month and voided in the next: the invoice is in the
   first month, and its reversal in the second.
7. **A payment reversal** posts with its sides swapped.
8. **Deposits:** a deposit used at move-out, and a refund.
9. **A vendor bill** with withholding, paid: the expense goes to `2000`, and the payment
   splits between the money-out account and `2400`.
10. **An agency:**
    - an invoice on a landlord's property goes to `2300`;
    - an agency-kept late fee goes to `4300`;
    - an invoice on the agency's own property (no landlord) goes to `4000`.
11. **The chart:**
    - renaming `1020`, adding `4110 Water income` and mapping `CHARGE:water` to it shows in
      the journal;
    - saving the defaults back removes the stored rows;
    - each save rule gives `422`.
12. **Permissions and audit:**
    - Caretaker gets `403` on `GET`;
    - Manager can `GET` but gets `403` on `PUT`;
    - Accountant can `PUT`;
    - `PUT` writes an `accounting.chart` audit row.
13. **Organisations stay apart:** another organisation's invoices, payments and expenses
    never appear, and its chart is unchanged by this one's `PUT`.
14. **`period`:** a bad format and a future month each give `422`.

**Frontend:** `features/accounting/rules.test.ts` covers each save rule and the
last-month default, including January.

## Legal / Compliance

- Nothing new. The journal shows the organisation's own records to its own staff, behind a
  new permission. Tenant names appear in memos, as they do in reports today.

## Plan review changes (added at plan review)

Antigravity's plan is approved with one change.

**The change: tie a refund to its payout by data, not by the note's text.**
- A `REFUNDED` transaction counts as paid by M-Pesa payout when:
  - its tenancy's `DepositSettlement` has a `payoutId`;
  - **and** the transaction's `reference` equals the settlement's `refundReference`.
- `recordRefund` sets both in the same transaction. The note `'Deposit settlement refund'`
  is display text and must not decide postings.
- Add a unit case where the references don't match, so the refund goes to `MONEY_OUT:BANK`.

**Confirmed against the code:**
- `todayInNairobi(date)` takes a `Date` (`billing-math.ts`).
- The allocation query is exact: the later of the two dates is in the month when both are
  on or before its last day and at least one is on or after its first.
- Invoices are only made by `InvoiceIssuer.issue()`, with `total` equal to the sum of the
  lines.
- A reversal's allocations belong to the negative payment.
- `RENT_VIEW_ALL` picks up `accounting:view` for Accountants. Caretakers have an explicit
  list, so they get neither permission.
- Leaving both keys out of `HOST` organisations (`RENT_ONLY_KEY_SET`) matches the brief
  until slice 2.

## Progress

**Built**
- **Schema, migration, org scope & permissions:**
  - Added `AccountType`, `ChartAccount` (`chart_accounts`), and `AccountMapping` (`account_mappings`) to `backend/prisma/schema.prisma`, with migration `backend/prisma/migrations/20270127090000_accounting_chart_and_permissions/migration.sql` creating the tables/unique indexes and idempotently granting `accounting:view` + `accounting:manage` to existing built-in `ACCOUNTANT` roles and `accounting:view` to `MANAGER` roles in `LANDLORD` and `AGENCY` organisations. Applied to `hodi_dev` and `hodi_test` and regenerated Prisma Client.
  - Added `'ChartAccount'` and `'AccountMapping'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
  - Added `accounting:view` and `accounting:manage` to `PERMISSION_CATALOGUE`, `RENT_ONLY_KEY_SET`, and `systemRoleDefaults` in `backend/src/modules/roles/permissions.ts`.
- **Backend pure modules:**
  - Added `backend/src/modules/accounting/chart.ts` with the 27 default accounts, all fixed posting keys, generated `CHANNEL:<id>` and `CHARGE:<name>` keys, `buildEffectiveChart()`, and `validateAndDiffChart()` (stripping rows equal to defaults).
  - Added `backend/src/modules/accounting/journal-math.ts` with `buildJournal()`, `journalTotals()`, `buildTrialBalance()`, and data-only `isDepositRefundPaidByPayout(txReference, settlement)` (requires both `settlement.payoutId !== null` and `txReference === settlement.refundReference`, never using note text).
- **Backend API:**
  - Added `backend/src/modules/accounting/` (`accounting.dto.ts`, `accounting.service.ts`, `accounting.controller.ts`, `accounting.module.ts`) and registered `AccountingModule` in `backend/src/app.module.ts`.
  - Routes: `GET /accounting/chart`, `PUT /accounting/chart` (`accounting:manage`, audited as `accounting.chart` using `accountCode` so `AuditService` doesn't redact account codes as OTP `code`), `GET /accounting/journal?period=YYYY-MM`, and `GET /accounting/trial-balance?period=YYYY-MM`.
  - Added the required inline comment in `AccountingService.loadMonthRecords()` noting that expenses are edited in place until period locking (slice 4).
- **Frontend:**
  - Added `frontend/src/features/accounting/` (`types.ts`, `rules.ts`, `rules.test.ts`, `api.ts`, `AccountingPage.tsx`) with Trial balance (default), Journal (100 entries at a time with "Show more"), and Chart of accounts tabs, plus a Nairobi last-month picker.
  - Added `Accounting` nav item next to `Reports` in `frontend/src/app/navigation.ts` (hidden in `HOST` orgs until slice 2), icon in `frontend/src/app/Sidebar.tsx`, and route in `frontend/src/App.tsx`.
- **Tests:**
  - Added `backend/src/modules/accounting/chart.spec.ts`, `backend/src/modules/accounting/journal-math.spec.ts` (including mismatched refund reference -> `MONEY_OUT:BANK` and full 23-entry balance/non-negative assertion), `frontend/src/features/accounting/rules.test.ts`, and `backend/test/accounting.e2e-spec.ts` (tests 4–14).
  - Updated one existing frontend test: `frontend/src/app/navigation.test.ts` (`lists the groups in the agreed order`) to include `'Accounting'` after `'Reports'`.

**Not built / done differently**
- Built exactly as specified in the brief and plan review change. In the `accounting.chart` audit log payload, stored account codes under `accountCode` (instead of `code`) because `AuditService` redacts keys named `code` (intended for OTPs).

**Checks run**
- `cd backend && npm run format && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 107 unit test files, 619 tests passed).
- `cd backend && npm run test:e2e`: passed (full suite — 88 E2E test files, 658 tests passed).
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 100 unit test files, 915 tests passed).

### Fixed after review (Claude)

- **A credit note on an agency-kept late fee was debited to the wrong account.** It went to
  `2300 Rent billed for landlords`, although the invoice itself credited `4300 Late fees`.
  - It now follows the same rule as the invoice lines: `LANDLORD_BILLED` only on a landlord's
    property, and not when `lateFeeKeptBy = AGENCY`.
  - `creditNotes` records carry `lateFeeKeptBy`.
- **Mutation testing:** 31 mutants on `journal-math.ts`, `chart.ts` and
  `accounting.service.ts`; 25 killed as built.
  - One is equivalent: removing `tx.kind === 'REFUNDED' &&` before the payout check, which
    only refunds use.
  - The other five were test gaps, closed by new tests:
    - **unit,** in `journal-math.spec.ts` under "added at review":
      - credit notes go to `4950`, to `2300` on a landlord's property, and to `4950` again
        for an agency-kept late fee;
      - a refund by payout goes to `1015`, and one by hand to `1020`;
      - a voided expense is reversed against `2000` with a vendor bill, and against `1020`
        without one;
      - lines that net to zero are dropped, and so is an entry left with none.
    - **e2e:**
      - test 15: a landlord organisation's property with a landlord still posts rent to
        `4000`;
      - test 16: a void at 00:30 Nairobi on the 1st is dated the 1st, in the new month.
  - All six, and a new mutant on the late-fee fix, are now killed.

### Fixed after commit (Claude, security review)

- **Staff limited to some properties could see and change the whole organisation's
  accounting.** The journal ignored `Membership.propertyIds`, so such staff saw every
  property's invoices, payments and tenant names. With `accounting:manage`, they could also
  change the organisation's chart.
  - The journal can't be cut down to some properties and still balance, because payments
    carry no property.
  - So all four accounting endpoints now call `requireAllProperties()`, as adding a property
    does. Such staff get `403 PROPERTY_SCOPE`.
  - The UI's single-property filter (`activePropertyId`) is not a limit and is ignored here:
    the ledger is organisation-wide.
- E2E test 17 invites an Accountant limited to one property and expects `403` on all four
  routes. It fails without the guard.

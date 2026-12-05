# Phase 18, slice 4: paying vendors

The fourth slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18):
"Paying it reuses payouts." Plan and decisions: `docs/plans/2026-12-04-phase-18-plan.md`
(slice 4, and the withholding tax decision of 2026-12-04). Slices 1–3 are built.

Two things:

- **Withholding tax, as a setting for each organisation, off by default.**
  - When it's on, a new vendor bill records the gross amount, the tax withheld at the
    organisation's rate, and the net amount owed to the vendor. Staff can mark a bill exempt,
    with a reason.
  - The expense stays at the gross amount.
  - A monthly report lists what was withheld, so the accountant can send it to KRA.
  - KodiHQ doesn't file or remit anything to KRA, and doesn't build KRA's rates into the code.
- **Paying a vendor bill by M-Pesa B2C**, through the payout machinery that already pays
  remittances and deposit refunds, with phase 26's checks.
  - The vendor gets the net amount.
  - Recording a bill paid by hand stays as it is.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration (including the payout target
     constraint and the role backfill);
   - how the withholding is worked out at verify (the function, its rounding, and where its
     result is stored);
   - the exact steps of sending a vendor bill payout, inside its one transaction: every check
     in order, every row written and each error;
   - the same for a successful result, a failed result, a timeout, and a person resolving an
     unconfirmed payout;
   - how the payout result reaches the vendor bill without `AgencyModule` importing
     `MaintenanceModule` (B6);
   - the existing tests you will edit and why. None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - With withholding off (the default), vendor bills work exactly as in slice 2.
   - Remittance and deposit-refund payouts work exactly as today.
   - API changes are additive.
   - **Existing tests stay unedited.**
8. **Money rules** (from the spec's "Rules that apply to every phase").
   - Integer minor units.
   - Nothing writes a balance directly.
   - Every send, result, resolve and setting change is audited.
   - A payout is never retried automatically, as today.
9. **Security** (phase 26).
   - Sending or resolving a vendor payout needs a step-up code and a new money permission.
   - The second-person rule applies as in B3.
   - Audit entries and logs keep only the masked phone.

## Plan review changes (added at plan review)

1. **The route is `PATCH /organization`** (`OrganizationController`), not
   `/organizations/current`. A1 means that route.
2. **Lock the bill row against a race.**
   - Without a lock, "void" (or "record paid") and "send" can both pass their checks at
     once. The bill would then end up `VOID` with M-Pesa money on its way to the vendor.
   - Add `lockVendorBillRow(tx, id)`: `SELECT … FROM "vendor_bills" WHERE "id" = $1 FOR
     UPDATE`, like `lockMaintenanceRequestRow`. Call it first inside:
     - the send transaction, then re-read the status and check for an open payout;
     - manual `pay` and `void`, then check for an open payout (`409
       VENDOR_BILL_PAYOUT_OPEN`) inside the transaction, not before it.
   - Test 8 adds: a void and a send at the same time (`Promise.all`). Exactly one succeeds,
     and never a `VOID` bill with an open payout.
3. **A success the bill can't take must not be lost.**
   - The hook calls `markPaidInTx` on a success. If its conditioned `UNPAID → PAID` matches
     nothing, which the lock should prevent:
     - keep the payout `SUCCESS` with its receipt;
     - log an error;
     - notify staff: "M-Pesa paid <bill> but the bill was already <status>. Check it."
   - Don't throw: that would roll back the payout's `SUCCESS`, and the money has gone.
4. **Existing payouts behave exactly as today.**
   - `dispatchB2c`'s error handling doesn't change for remittances or deposit refunds.
   - The new staff notifications happen only for vendor-bill payouts.
   - `sweep` keeps its one `updateMany` over **all** stale `PENDING` payouts. Before it, read
     the ids of the stale vendor-bill payouts, so it can notify after. Test 10 covers it.

## What already exists (read it first; extend it, don't rebuild it)

- **Vendor bills** (`maintenance/vendor-bills.service.ts`):
  - `VendorBill { amount, status UNPAID | PAID | VOID, paidOn, paidMethod, paidReference, … }`;
  - `pay` (by hand) is a conditioned `UNPAID → PAID`, plus the work order `VERIFIED → PAID`;
  - `void` reverses the expense and returns the work order to `DONE`.
  - `WorkOrdersService.verify` creates the bill (slice 2).
- **Vendor payout details** (`maintenance/vendors.service.ts`): `payoutMethod`, `payoutEnc`
  (context `<orgId>:vendor.<id>.payout`), `payoutHint`, `payoutUpdatedAt`.
- **Payouts** (`agency/payouts.service.ts`, `payouts.controller.ts`):
  - `Payout` has one target: `remittanceId` or `depositSettlementId`
    (`payouts_exactly_one_target_chk`).
  - At most one open payout per deposit settlement:
    `payouts_one_open_per_deposit_settlement`, `WHERE state IN ('PENDING','UNCERTAIN')`.
  - `sendDepositRefund` is the closest model: step-up, idempotency key, whole-shilling check,
    claim in one transaction, `dispatchB2c`.
  - `handleResult` → `succeed` / `fail`, which branch on the target.
  - `sweep` makes `PENDING` payouts older than 30 minutes `UNCERTAIN`.
  - `resolveDepositRefund` is a person's answer for an `UNCERTAIN` payout.
  - The B2C account is per organisation (`PayoutAccount`, kind `MPESA_B2C`).
- **Hooks across modules:** `ExpensesService.onChanged` and `LedgerService.onAllocated`,
  registered in a module's `onModuleInit` (see `AgencyModule`).
- **Approval rules:** the `WORK_ORDER` rule (slice 3), and
  `settlements.assertNotSameApprover` for the deposit second-person rule.
- **Organisation settings:** `Organization.settings` JSON. `lateFees` is the pattern:
  `storeLateFees`, the DTO in `organizations.dto.ts`, and `updateCurrent` in
  `organizations.service.ts`.
- **Reports:** `GET /reports/rental-income-tax?period&format=csv` (`reports.controller.ts`,
  `ReportsService.rentalIncomeTax` / `rentalIncomeTaxCsv`, `sendCsv`) is the pattern for a
  monthly tax report.
- **Permissions:** `roles/permissions.ts`; `MONEY_PERMISSIONS` in `auth/staff-two-factor.ts`.
  Backfills follow `20261208090100_backfill_applicant_permissions`.

## What to build

### A. Withholding tax

1. **The setting:** `settings.withholdingTax = { enabled: boolean, rateBps: number }`.
   - `rateBps` runs from 1 to 3000 (0.01%–30%).
   - Missing means off.
   - Set through `PATCH /organization` with `withholdingTax: { enabled, rateBps }`,
     stored like `lateFees`.
   - Turning it on or off, or changing the rate, needs a step-up, like `staffTwoFactor`. It's
     audited through the existing organisation update audit.
   - It's for landlord and agency organisations only. HOST gets `403`.
   - It's returned in the organisation view.
2. **New `VendorBill` columns:**
   - `withholdingRateBps Int?`: the rate used, or null when nothing was withheld;
   - `withholdingAmount BigInt @default(0)`;
   - `withholdingExemptReason String?`.
   - `amount` stays the gross amount. The net amount is `amount - withholdingAmount`, worked
     out in the view, never stored.
3. **A pure function**, `withholdingFor(gross: bigint, rateBps: number): bigint`.
   - It rounds half up to the cent: `(gross * bps + 5000n) / 10000n`.
   - It goes in `maintenance/vendor-bill-math.ts`, with unit tests that include the rounding
     edge.
4. **At verify** (`WorkOrdersService.verify`, when a bill is created), new optional body fields
   are `withholdingExempt?: boolean` and `withholdingExemptReason?: string`.
   - **Setting off:** the fields are ignored, and the bill has `withholdingAmount: 0` and a
     null rate, as today.
   - **Setting on, not exempt:** `withholdingRateBps` is the organisation's rate, and
     `withholdingAmount` is `withholdingFor(billAmount, rate)`.
   - **Setting on, exempt:** a reason is required (`422` otherwise). The rate is null, the
     amount is 0, and the reason is stored.
   - The net amount must be at least 1 cent, or `422`.
   - The expense, the landlord ledger, the fund and the tenant invoice all use the gross
     amount, as in slice 2.
   - Audit `vendor_bill.create` gains the withholding fields.
   - To change the withholding on a bill, void it and verify again (slice 2's flow). There is
     no edit.
5. **The bill view** adds:
   - `withholding: { rateBps, amount, exemptReason } | null`;
   - `netAmount`;
   - the vendor's `kraPin`.
6. **Recording paid by hand** is unchanged. The web shows the net amount as what to pay.
7. **The report:** `GET /reports/withholding-tax?period=YYYY-MM&format=csv` (`reports:view`).
   - It lists bills **paid in that month** (by `paidOn`) with `withholdingAmount > 0`:
     - bill number and paid date;
     - vendor name and KRA PIN;
     - property;
     - gross, rate, withheld and net;
     - payment method and reference.
   - Totals of gross, withheld and net.
   - The CSV follows `rentalIncomeTaxCsv`.
   - Property scope applies.

### B. Paying a vendor bill by M-Pesa

1. **New permission `vendor-bills:pay`** ("Pay vendor bills by M-Pesa") in the maintenance
   group, in `RENT_ONLY_KEY_SET`.
   - It's added to `MONEY_PERMISSIONS`, so staff two-factor rules treat it like the other
     payout permissions.
   - OWNER (all) and ACCOUNTANT have it.
   - MANAGER doesn't: add it to MANAGER's exclusion list next to `remittances:pay`.
   - A backfill adds it to existing ACCOUNTANT roles of LANDLORD and AGENCY organisations, and
     is safe to run twice.
2. **`Payout.vendorBillId String? @db.Uuid`**:
   - replace `payouts_exactly_one_target_chk` with one that allows exactly one of the three
     targets;
   - a partial unique index `payouts_one_open_per_vendor_bill`, on
     `("vendorBillId") WHERE state IN ('PENDING','UNCERTAIN')`;
   - an index on `(orgId, vendorBillId)`.
3. **`POST /vendor-bills/:id/payout`** (`vendor-bills:pay`, optional `Idempotency-Key`), in
   `PayoutsService`, modelled on `sendDepositRefund`.
   - Step-up.
   - The idempotency key, handled as in the existing sends.
   - The bill is `UNPAID`, or `409 VENDOR_BILL_STATE`.
   - **The second-person rule.** When the `WORK_ORDER` rule exists and the bill's gross amount
     is at or above it, the sender must not be the person who verified the work order (the
     bill's `createdById`), nor the person who last changed the vendor's payout details (B4).
     Otherwise `409 SAME_PERSON`. With no rule, anyone with the permission can send.
   - The vendor's payout method is `MPESA` with a phone, or `409 PAYOUT_NOT_MPESA`.
   - The net amount is whole shillings, or `422 WHOLE_SHILLINGS` ("Record this payment by
     hand").
   - A B2C account exists, or `409 NO_PAYOUT_ACCOUNT`.
   - **In one transaction:**
     - re-read the bill (still `UNPAID`);
     - check there's no open payout for it (`409 VENDOR_BILL_PAYOUT_OPEN`, and the unique
       index catches a race the same way);
     - create the `Payout` with `vendorBillId`, the net amount and the vendor's phone;
     - audit `vendor_bill.payout_send` with the masked phone and the amounts.
   - Then `dispatchB2c`, with remarks `<bill number> <work order number>`.
   - The bill stays `UNPAID` while the payout is open.
4. **`Vendor.payoutUpdatedById String? @db.Uuid`** (`SetNull`), set by `setPayout` and
   `removePayout`. It's needed for B3.
5. **While a payout is open** (`PENDING` or `UNCERTAIN`), recording the bill paid by hand and
   voiding it both get `409 VENDOR_BILL_PAYOUT_OPEN`.
6. **The result reaches the bill through a hook, with no circular import.**
   - `PayoutsService` gets
     `onVendorBillResult(hook: (tx, e: { payout, outcome: 'SUCCESS' | 'FAILED', receipt?, userId }) => Promise<void>)`.
   - `MaintenanceModule` registers it in `onModuleInit`. It already imports `AgencyModule`
     (slice 3): export `PayoutsService` from `AgencyModule`.
   - `succeed` and `fail` gain a `vendorBillId` branch that calls the hook in the same
     transaction as the payout's state change.
   - **On success**, the hook marks the bill paid with the same code as the manual pay. Pull
     it into `markPaidInTx(tx, bill, { method: 'MPESA', reference: receipt, paidOn: today,
     paidById })`, so both paths share it: the conditioned `UNPAID → PAID`, the work order
     `VERIFIED → PAID`, the `WorkOrderUpdate` and the audit. `paidById` is the person who sent
     it, or the person who resolved it.
   - **On failure**, the bill stays `UNPAID` and the failure is audited
     (`vendor_bill.payout_failed`).
   - Staff are notified on failure and when a payout becomes unconfirmed (`notifyOrgStaff`).
7. **`POST /vendor-bills/:id/payout/resolve`** (`vendor-bills:pay`, step-up), body
   `ResolvePayoutDto`.
   - It follows `resolveDepositRefund`, with the same second-person rule as B3.
   - `PAID` with a receipt marks the bill paid. `NOT_PAID` fails the payout, so it can be sent
     again.
   - Audited as `vendor_bill.payout_resolve`.
8. **The bill view** adds `payout: { state, amount, maskedPhone, receipt, resultDesc,
   createdAt } | null`, from the latest payout. It also adds `canSendPayout` and
   `canResolvePayout`, worked out on the server from the checks above (except step-up).

### C. Web

1. **Settings → Organisation:** a "Withholding tax" section.
   - A switch and a rate (%), behind the step-up prompt.
   - Help text: "Ask your accountant whether withholding tax applies to your vendors and at
     what rate. KodiHQ works out the amounts and lists them for you; it doesn't file or pay
     anything to KRA."
2. **The Verify dialog**, when withholding is on:
   - it shows gross, withheld and net under the bill amount;
   - an "Exempt from withholding" checkbox with a required reason;
   - a warning when the vendor has no KRA PIN.
3. **The Bill box and Vendors → Bills:**
   - gross, withheld and net;
   - **"Pay by M-Pesa"** when `canSendPayout`. The dialog shows the net amount and the masked
     number, then asks for step-up.
   - **Payout state:**
     - Sending…;
     - Paid (receipt);
     - Failed (reason, with "Pay by M-Pesa" again);
     - Unconfirmed, with "Check the M-Pesa statement" and a resolve dialog when
       `canResolvePayout`.
   - "Record paid" and "Void" are hidden while a payout is open.
4. **Reports:** a "Withholding tax" tab, with a month picker, the table, totals and CSV
   download.
5. **Rules in a tested helper,** `features/maintenance/vendorPayoutRules.ts`: which payout
   actions and labels show. There's also a withholding preview, so the numbers match the
   server's rounding. Vitest tests beside it.

## Tests that must exist

Backend e2e, in a new `backend/test/vendor-payouts.e2e-spec.ts`. Unit tests for
`withholdingFor`. The B2C call is mocked as the existing payout e2e tests do it.

1. **Withholding off.** Verify creates a bill exactly as in slice 2: `withholdingAmount: 0`,
   `netAmount` equal to `amount`. The exempt fields are ignored.
2. **Withholding on.**
   - Rate 300 (3%), bill 100,000.00: withheld 3,000.00, net 97,000.00.
   - The expense and the landlord ledger use 100,000.00.
   - A rounding case: gross 333.33 at 3% withholds 10.00 (999.99 cents rounds to 1,000 cents).
   - Exempt with no reason gets `422`. Exempt with a reason: 0 withheld, and the reason is
     stored.
3. **The setting.**
   - Turning it on without step-up gets `403 STEP_UP_REQUIRED`. With step-up it works and is
     audited.
   - A rate of 0 or 3001 gets `422`.
   - HOST gets `403`.
4. **Report.**
   - Two bills paid in the month and one in the next: only the two are listed, with correct
     totals and KRA PINs.
   - Exempt bills aren't listed.
   - A property-scoped user sees only their properties.
   - The CSV downloads.
5. **Send succeeds.**
   - The vendor's M-Pesa details are set; the net is whole shillings.
   - Send creates a `PENDING` payout for the net amount, and the bill is still `UNPAID`.
   - The success callback makes the payout `SUCCESS`, the bill `PAID` (method `MPESA`, the
     receipt as reference) and the work order `PAID`.
   - The audit has no full phone.
6. **Send refusals.**
   - Without step-up: `403`.
   - Without `vendor-bills:pay` (a manager): `403`.
   - Not M-Pesa: `409 PAYOUT_NOT_MPESA`.
   - Net not whole shillings: `422 WHOLE_SHILLINGS`.
   - No B2C account: `409 NO_PAYOUT_ACCOUNT`.
   - A paid or voided bill: `409 VENDOR_BILL_STATE`.
   - A second send while one is open: `409 VENDOR_BILL_PAYOUT_OPEN`.
   - The same idempotency key twice returns the first result and makes no second payout.
7. **The second-person rule.**
   - With a `WORK_ORDER` rule at or below the bill, the person who verified gets
     `409 SAME_PERSON`, and so does the person who last changed the vendor's payout details.
     Someone else can send.
   - With no rule, the verifier can send.
8. **Failure and timeout.**
   - A failed callback: payout `FAILED`, bill still `UNPAID`, staff notified, and it can be
     sent again.
   - A sweep after 30 minutes: `UNCERTAIN`, and staff notified.
   - While open, "record paid" and "void" get `409 VENDOR_BILL_PAYOUT_OPEN`.
   - *(Plan review)* A void and a send at the same time: exactly one succeeds, and there is
     never a `VOID` bill with an open payout.
9. **Resolve.**
   - `PAID` with a receipt marks the bill paid, with `paidById` set to the resolver.
   - `NOT_PAID` fails it, so it can be sent again.
   - Without step-up: `403`.
   - The second-person rule applies.
10. **Existing payouts are untouched.** A remittance payout and a deposit-refund payout still
    send and complete, and the target constraint refuses a payout with two targets.
    *(Plan review)* A stale remittance payout still becomes `UNCERTAIN` in the same sweep as a
    vendor-bill payout.
11. **Permissions backfill.**
    - Existing ACCOUNTANT roles get `vendor-bills:pay`. MANAGER, CARETAKER and custom roles
      don't.
    - Running it twice changes nothing.

Frontend: vitest for `vendorPayoutRules.ts`.

## What the owner sees

- **Settings → Organisation** has a withholding tax switch and rate. Off by default.
- **When it's on,** each new vendor bill shows the gross, the tax withheld and the net owed to
  the vendor. A bill can be marked exempt with a reason.
- **Reports → Withholding tax** lists, per month, what was withheld from which vendor (with
  KRA PINs) for the accountant.
- **Vendor bills can be paid by M-Pesa** from the bill, sending the net amount to the vendor's
  saved number. It needs a one-time code and the Accountant or Owner role. A second person is
  needed when the work-order approval limit applies. Recording a payment by hand still works.

## Legal / Compliance

- **Withholding tax.**
  - The organisation decides whether it applies and at what rate (owner decision,
    2026-12-04).
  - KodiHQ calculates, records and reports. It doesn't file returns, remit to KRA or issue
    withholding certificates.
  - The screen tells people to check with their accountant.
- **Vendor payout details and KRA PINs** remain encrypted or masked as in slice 2, and the
  report showing KRA PINs needs `reports:view`.

## Progress

### What was built

**Schema & migration**
- Updated `backend/prisma/schema.prisma` with `Vendor.payoutUpdatedById` (FK to `User`, `SetNull`), `VendorBill.withholdingRateBps`, `VendorBill.withholdingAmount`, `VendorBill.withholdingExemptReason`, and `Payout.vendorBillId` (FK to `VendorBill`, `Restrict`).
- Added migration `backend/prisma/migrations/20270110090000_vendor_bill_payouts_and_withholding/migration.sql` replacing `payouts_exactly_one_target_chk` for all three payout targets, adding the partial unique index `payouts_one_open_per_vendor_bill` (`state IN ('PENDING', 'UNCERTAIN')`), composite index `(orgId, vendorBillId)`, and idempotent `ACCOUNTANT` permission backfill for `LANDLORD`/`AGENCY` orgs.

**Backend**
- Added `vendor-bills:pay` permission (`permissions.ts`, `RENT_ONLY_KEY_SET`, `OWNER` and `ACCOUNTANT` only, excluded from `MANAGER`) and registered it in `MONEY_PERMISSIONS` (`staff-two-factor.ts`).
- Added pure withholding helper `backend/src/modules/maintenance/vendor-bill-math.ts` (`withholdingFor`, `readWithholdingTax`, `storeWithholdingTax`) with unit tests in `vendor-bill-math.spec.ts`.
- Extended `GET/PATCH /organization` (`organizations.dto.ts`, `organizations.service.ts`) with `withholdingTax: { enabled, rateBps }` (1–3000 bps, step-up required on changes, `403 RENT_ONLY` for `HOST`).
- Recorded `payoutUpdatedById` on `Vendor` in `vendors.service.ts` (`setPayout` and `removePayout`).
- Updated `WorkOrdersService.verify` (`work-orders.dto.ts`, `work-orders.service.ts`) to calculate withholding at verify time, enforce exempt reason and `net >= 1`, keep gross on expense/ledger/fund/tenant-invoice, and expose `vendor.kraPin`, `netAmount`, `withholding`, `payout`, `canSendPayout`, and `canResolvePayout`.
- Extended `PayoutsService` (`payouts.service.ts`, `agency.module.ts`) with `lockVendorBillRow`, `onVendorBillResult`, `sendVendorBill`, `resolveVendorBill`, and `vendorBillId` handling across `succeed`, `fail`, `dispatchB2c`, `handleResult`, and `sweep` (preserving the single `updateMany` sweep and leaving remittance and deposit-refund payouts unchanged, with vendor-bill-only staff notifications on failure/uncertain).
- Updated `VendorBillsService` & `VendorBillsController` (`vendor-bills.service.ts`, `vendor-bills.controller.ts`, `maintenance.module.ts`) with `POST /vendor-bills/:id/payout` and `POST /vendor-bills/:id/payout/resolve`, `markPaidInTx` (logging and notifying staff instead of rolling back if a bill already moved before a `SUCCESS` callback), and `lockVendorBillRow` + open-payout checks inside manual `pay` and `void`.
- Added `GET /reports/withholding-tax?period=YYYY-MM&format=csv` (`reports.controller.ts`, `reports.service.ts`), property-scoped and CSV-exportable.
- Added `backend/test/vendor-payouts.e2e-spec.ts` covering all 11 test groups (including concurrent `void` + `send`, stale remittance + vendor-bill sweep, DB target constraint, and idempotent backfill).

**Frontend**
- Added `frontend/src/features/maintenance/vendorPayoutRules.ts` (`previewWithholding`, `vendorBillPayoutUi`) and unit tests in `vendorPayoutRules.test.ts`.
- Added Withholding tax section to `Settings → Organisation` (`OrganizationPage.tsx`, `lib/auth/types.ts`).
- Added withholding preview, exempt checkbox + reason, and missing KRA PIN warning to `VerifyWorkOrderForm`, plus gross/withheld/net, payout status, M-Pesa payout confirmation (`Idempotency-Key` + step-up), resolve UI, and open-payout guards to `MaintenancePage.tsx` and `VendorsPage.tsx`.
- Added `Withholding tax` tab with month picker, totals, and CSV download to `ReportsPage.tsx` (`reports/types.ts`, `rules.ts`, `api.ts`).

### What wasn't built / suggestions

- Everything in the slice 4 brief and plan-review changes was built as specified. No existing test files were modified.
- `mobile/` was not in scope for this slice.

### Verification checks run

- `npx prisma generate` and `npx prisma migrate deploy` on both `hodi_dev` and `hodi_test` — passed.
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- `cd backend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors, 81 unit test files / 446 tests passed).
- `cd backend && npx vitest run --config ./vitest.config.e2e.ts test/vendor-payouts.e2e-spec.ts test/vendor-bills.e2e-spec.ts test/work-orders.e2e-spec.ts test/work-order-limits.e2e-spec.ts test/deposit-refund-payout.e2e-spec.ts test/banks-payouts.e2e-spec.ts test/expenses-reports.e2e-spec.ts test/approvals.e2e-spec.ts` — passed (8 files, 79/79 tests).
- `cd frontend && npm run typecheck && npm run lint && TZ=Africa/Nairobi npm test && npm run build` — passed (0 warnings/errors, 83 test files passed).

### Fixed after review (Claude)

Claude re-ran every check independently: the full e2e suite (66 files), not just the 8 files
above. Then Claude read the build against the brief and the plan-review changes, and
mutation-tested it with 31 mutants against `vendor-payouts.e2e-spec.ts` and
`vendor-bill-math.spec.ts`. The code matched the brief, so no code changed. 24 mutants were
killed. The gaps were in tests:

- **Sending a payout for a bill outside the sender's properties wasn't tested.**
  - Removing the property scope from `sendVendorBill`'s bill lookup survived. A
    property-scoped person with `vendor-bills:pay` could have paid any bill in the
    organisation.
  - New test 12: a scoped payer gets `404` for a bill on another property, with no payout row
    and no B2C call. The same person can send for a bill on their own property.
- **An M-Pesa success on a bill that had already moved wasn't tested.**
  - Two mutants survived: throwing instead of using `allowAlreadyMoved` (which rolls back the
    payout's `SUCCESS` after the money has left), and dropping the staff notice.
  - Test 12 voids the bill directly in the database while its payout is open, standing in for
    a state the lock prevents. It then posts the success callback. The payout must be `SUCCESS`
    with its receipt, the bill must stay `VOID`, and staff must get "Check vendor bill …".
- **The `vendor_bill.payout_failed` audit row wasn't checked.**
  - Test 8 now checks it after the failed callback.
- **`vendor-bills:pay` being a money permission wasn't tested.**
  - Removing it from `MONEY_PERMISSIONS` survived, which would mean payers skip the second code
    at sign-in under "roles that handle money".
  - `staff-two-factor.spec.ts` has a new case for it.
- **Equivalent or low value, no change:**
  - Removing the open-payout count in `sendVendorBill`'s transaction. The partial unique index
    `payouts_one_open_per_vendor_bill` still refuses a second open payout, and it's mapped to
    the same `409 VENDOR_BILL_PAYOUT_OPEN`. Both are kept on purpose.
  - `removePayout` setting `payoutUpdatedById`. While the details are removed, the vendor
    can't be paid by M-Pesa anyway, and setting them again records the new editor.
  - One mutant (rounding) first hit the doc comment, not the code. Run against the code, the
    existing unit test (`33_333n` at 300 bps gives `1_000n`) killed it.

After the fixes, all five gap mutants were run again and are killed: the send scope, the
moved-bill handling, the conflict notice, the failed-payout audit, and the money permission.
`vendor-payouts.e2e-spec.ts`: 12/12.

**Note for the owner, no change made:** when no rate has been saved, the settings form fills
the rate box with 3% (`DEFAULT_WITHHOLDING_RATE_BPS = 300`). Turning withholding on still
needs the admin to save a rate, and the API requires `rateBps` with every change, so nothing
is stored unless the admin saves it. To leave the box empty so the admin types their
accountant's rate, change the frontend default and the `readWithholdingTax` fallback.

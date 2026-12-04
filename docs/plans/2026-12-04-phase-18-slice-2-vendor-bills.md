# Phase 18, slice 2: the vendor bill and who pays

The second slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §5 (Phase 18). Plan
and decisions: `docs/plans/2026-12-04-phase-18-plan.md`. Slice 1 (work orders and the vendor's
link) is built.

When staff verify a work order, they now say who pays. Verifying records the cost as an
`Expense`, which already reaches the landlord ledger (agencies) or an estate fund (phase 16).
It also makes a `VendorBill` for what the organisation owes the vendor, and an invoice when the
tenant pays. Staff record the bill paid by hand. Vendors get KRA PINs and payout details.
Paying vendors by M-Pesa and approval limits come in slice 3.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - the exact steps of `verify` inside its one transaction, in order, with the conditioned
     update, every row written, the hooks that fire (landlord ledger, fund ledger, invoice
     issued) and each error;
   - the same for `pay` and `void` on a vendor bill;
   - how `ExpensesService` gets a version of create and void that runs in the caller's
     transaction, and why `create`, `update` and `void` behave exactly as before for every
     expense with no vendor bill;
   - how payout details are encrypted, masked, shown and audited, and which existing landlord
     code you copy;
   - the existing tests you will edit and why. None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - Expenses, invoices, the landlord ledger, funds and quick-assign jobs behave exactly as
     today, unless an expense belongs to a vendor bill (C4).
   - API changes are additive. Slice 1's `POST /work-orders/:id/verify` keeps working with no
     `payer`: it means OWNER (A5).
   - **Existing tests stay unedited.**
8. **Money rules** (from the spec's "Rules that apply to every phase").
   - Integer minor units.
   - Every money write goes through the existing services: expenses through `ExpensesService`
     (so the landlord-ledger and fund hooks fire), and invoices through `InvoiceIssuer`.
   - Nothing writes a balance directly.
   - Every create, pay and void is audited.
   - A failure at any step rolls back the whole verify, so there is never an expense without
     a bill, or a bill without its invoice.
9. **Security.**
   - Setting or removing a vendor's payout details needs a step-up code. Viewing the full
     details is audited. Audit entries and logs keep only the masked hint.
   - Every check is on the server, at the moment of the action.

## What already exists (read it first; extend it, don't rebuild it)

- **Slice 1:**
  - `maintenance/work-orders.service.ts`: `verify`, `lockMaintenanceRequestRow`, the status
    lists, `toStaffView`;
  - `work-orders.controller.ts`;
  - `backend/test/work-orders.e2e-spec.ts` and its helpers.
- **Expenses:** `expenses/expenses.service.ts`.
  - `create` checks the property, unit and fund, then writes in its own transaction and calls
    `changed()`, which runs the `onChanged` hooks.
  - `checkFundProperty` refuses a fund on a rental property, and a fund that is another
    property's or not active.
  - `void`, and `update` (which re-books the ledger when the amount or property changes).
- **The hooks:**
  - `agency/landlord-ledger.service.ts` `onExpenseChanged` books an `EXPENSE` against the
    landlord when the property has one, unless the agreement says `deductExpenses: false`;
  - `funds/fund-ledger.service.ts` `onExpenseChanged` books against a fund when the expense
    has `fundId`.
- **Invoices:** `billing/invoices/invoice-issuer.ts` `InvoiceIssuer.issue(tx, …)` in the
  caller's transaction. `funds/levies.service.ts` issues `ADHOC` invoices with one `CHARGE`
  line; copy that. `InvoicesService.void` refuses an invoice with money paid or credited
  (`409 INVOICE_SETTLED`).
- **Payout details:** `agency/landlord-admin.service.ts`:
  - `setPayout` and `removePayout` (step-up, `payoutEnc` with cipher context
    `<orgId>:landlord.<id>.payout`, `payoutHint`, masked audit);
  - `payoutHint`;
  - `PayoutDto` in `agency.dto.ts`.
- **KRA PIN format:** `KRA_PIN` in `organizations/organizations.dto.ts`.
- **The request-level expense:** `MaintenanceService.convertToExpense` and its
  `canConvertToExpense` flag (quick-assign jobs).

## What to build

### A. Who pays, and verifying with a bill

1. **Data (one migration):**

```
enum WorkOrderPayer   { OWNER TENANT FUND }
enum VendorBillStatus { UNPAID PAID VOID }
enum VendorBillPaidMethod { MPESA BANK CASH CHEQUE }

VendorBill
  id, orgId, number ("VB-2026-000001", per org per year, nextCode)
  workOrderId   uuid                 (at most one bill that isn't VOID per work order; see A6)
  vendorId, propertyId
  amount        BigInt               (> 0)
  payer         WorkOrderPayer
  expenseId     uuid  @unique
  fundId        uuid?                (FUND)
  tenantInvoiceId uuid? @unique      (TENANT)
  tenantAmount  BigInt?              (TENANT; 1 … amount)
  status        VendorBillStatus default UNPAID
  paidOn        Date?   paidMethod VendorBillPaidMethod?  paidReference String?  paidAt DateTime?  paidById uuid?
  voidedAt DateTime?  voidedById uuid?  voidReason String?
  createdById uuid?  (SET NULL, like the work order's user columns), createdAt, updatedAt
  @@unique([orgId, number]); @@index([orgId, status, createdAt]); @@index([orgId, vendorId, status])
```

   - Add `VendorBill` to the org-scoped models.
   - Relations to `WorkOrder`, `Vendor`, `Property`, `Expense`, `Fund` and `Invoice` use
     `Restrict`.
   - Raw SQL in the migration adds a partial unique index on `workOrderId` `WHERE status <>
     'VOID'`, as invoices do for their own rule.

2. **Verify takes who pays.** `POST /work-orders/:id/verify`:

   ```
   { note?, payer?: 'OWNER'|'TENANT'|'FUND', billAmount?, fundId?, tenantAmount? }
   ```

   - `billAmount` defaults to `approvedAmount`. It may be lower, but never higher: `422`
     "More than the approved amount". Raising it waits for slice 3's approval rules.
   - **OWNER:** an expense with no fund. For an agency, the landlord-ledger hook deducts it
     from the landlord's payout. For a landlord organisation it is the organisation's own
     expense.
   - **FUND:**
     - `fundId` is required and must pass `checkFundProperty` for the request's property;
       reuse its errors (`422` on `fundId`);
     - the expense gets that `fundId`, and the fund hook books it.
   - **TENANT:**
     - the request must have a `tenancyId`. If not, it is `422` on `payer`: "This job has no
       tenancy to charge";
     - `tenantAmount` defaults to `billAmount` and must be `1 … billAmount`;
     - the expense is booked as for OWNER (the organisation pays the vendor);
     - in addition, an `ADHOC` invoice with one `CHARGE` line, "Repair: <request title>
       (<WO number>)", for `tenantAmount` is issued through `InvoiceIssuer` to that tenancy.
       The invoice's dates and period are today in Nairobi, as levies use them;
     - for agencies, what the tenant pays reaches the landlord through the normal collection
       entries, so the landlord ends up even. Don't add anything for this.

3. **Verify's transaction, in order:**
   1. the conditioned `DONE → VERIFIED` update (as in slice 1);
   2. when `billAmount > 0`:
      - the expense, through the in-transaction create (C), with: category `REPAIRS`; name
        "<WO number> — <request title>" (≤ 200 characters); payee the vendor's name;
        reference the WO number; the request's property and unit; `fundId` for FUND;
        `incurredOn` the Nairobi date of `doneAt`; `createdById` the verifier;
      - the tenant invoice for TENANT;
      - the `VendorBill`;
   3. the `WorkOrderUpdate` row and the audit entries (`work_order.verify`,
      `vendor_bill.create`).

   With `billAmount = 0` (a free or warranty job), no expense and no bill are made. `payer` is
   then ignored.

4. **Who may verify with a bill:**
   - `maintenance:update`, plus `expenses:create` when a bill will be made. Without it, `403`;
   - TENANT also needs `invoices:create`;
   - check these in the service, since the route only checks `maintenance:update`.

5. **Compatibility with slice 1:**
   - no `payer` means `OWNER`, the same default as "convert to expense" today. Slice 1's tests
     verify paid work orders with no body as the owner, so they now also make an expense and
     a bill. They must pass unedited. Their audit check filters on `entity: 'work_order'`,
     so `vendor_bill.create` and `expense.create` entries don't change it;
   - the web always sends `payer`.

6. **A request can't be billed twice.**
   - `MaintenanceService.convertToExpense` refuses with `409 WORK_ORDER_BILLED` when any
     work order on the request has a bill that isn't `VOID`. `canConvertToExpense` is false
     then.
   - Verifying refuses with `409 ALREADY_CONVERTED` when the request already has a live
     request-level expense (`expenseId` set and not voided).
   - A voided bill makes room for a new one (the partial unique index in A1).
   - *(Added at plan review.)* **`convertToExpense` becomes one transaction.** Today it creates
     the expense in its own transaction and links it in a second one, with no lock. A verify
     running at the same time could then bill the same request twice. Now it runs the same
     checks first, then in one transaction:
     1. locks the request row (`lockMaintenanceRequestRow`);
     2. checks again for a live request-level expense (`ALREADY_CONVERTED`) and a live bill
        (`WORK_ORDER_BILLED`);
     3. creates the expense with `createInTx`;
     4. links it.

     Its responses and errors are otherwise unchanged.

### B. Paying and voiding a vendor bill

| Route | Permission | Does |
|---|---|---|
| `GET /vendor-bills?status&vendorId&propertyId&page` | `expenses:view` | List, in the person's property scope, newest first, with vendor, property, work order number, amount, payer and status. |
| `GET /vendor-bills/:id` | `expenses:view` | Detail, including the expense id, the tenant invoice number and status, and the fund name. |
| `POST /vendor-bills/:id/pay` `{ paidOn, method, reference? }` | `expenses:update` | `UNPAID → PAID` (conditioned). The work order goes `VERIFIED → PAID` (conditioned) in the same transaction. `paidOn` may not be in the future or before the verify date (`422`). `reference` is required for `MPESA` and `BANK` (`422`). |
| `POST /vendor-bills/:id/void` `{ reason }` | `expenses:update` | `UNPAID → VOID` (conditioned; a `PAID` bill is `409 VENDOR_BILL_PAID`). In one transaction: voids the expense through the in-transaction void, so the ledger hooks reverse it; and moves the work order `VERIFIED → DONE`, clearing `verifiedAt` and `verifiedById`, with an update row, so it can be verified again correctly. A TENANT bill whose invoice is still owed or paid is refused with `409 TENANT_INVOICE_OPEN` ("Void or credit invoice INV-… first"). *(Changed at plan review.)* The invoice counts as cleared when it is `VOID`, **or** when credit notes cover its whole total (`creditedAmount >= total`). An invoice that tenant credit paid on issue can't be voided, only credited, so "VOID only" would block the bill forever. |

- Every route goes through the bill's property scope (`404` otherwise).
- Every move is audited (`vendor_bill.pay`, `vendor_bill.void`) and writes a
  `WorkOrderUpdate` on the work order.
- No SMS is sent to the vendor in this slice.

### C. `ExpensesService` changes (only these)

1. **In-transaction versions.** Split `create` and `void` so their writes can run in a caller's
   transaction (for example `createInTx(tx, input, userId)` and `voidInTx(tx, before, reason,
   userId)`). The checks, the writes, `changed()` and the audit stay exactly as they are.
   `create` and `void` call them, and change nothing else.
2. **The checks run before the transaction**, as `create` does today (property, unit, fund),
   so verify calls the same checks.
3. **The expense view** gains `vendorBill: { id, number, status } | null`.
4. **An expense that belongs to a bill that isn't `VOID`:**
   - `PATCH` changing the amount, property, unit or fund is `409 VENDOR_BILL_LINKED` ("Change
     this through vendor bill VB-…"). Other edits, such as the receipt or reference, still
     work. *(Plan review: this includes `propertyId`. `UpdateExpenseDto` extends
     `ExpenseFieldsDto`, so the property can be changed today.)*
   - `POST …/void` is `409 VENDOR_BILL_LINKED`;
   - expenses with no bill are not affected.

### D. Vendor KRA PIN and payout details

- **New `Vendor` columns:** `kraPin String?`, `payoutMethod PayoutMethod?`, `payoutEnc
  Bytes?`, `payoutHint String?`, `payoutUpdatedAt DateTime?`.
- **`kraPin`** is on the existing create and update DTOs, validated with `KRA_PIN` and stored
  upper-case. An empty string clears it.
- **Payout details:**
  - `PUT /vendors/:id/payout` and `DELETE /vendors/:id/payout` need `expenses:update` and
    step-up;
  - the body and rules are the same as `PayoutDto`. Copy `setPayout` and `removePayout`,
    with the cipher context `<orgId>:vendor.<id>.payout`;
  - the audit keeps the method and the masked hint only;
  - don't text or email the vendor.
- **`GET /vendors/:id/payout`** (`expenses:update`) returns the full details to someone about
  to pay. It is audited as `vendor.payout_view`.
- **The vendor list and detail** add `kraPin` and `payout: { method, masked, updatedAt } |
  null`. They never include the full details.

### E. Web

- **Verify dialog** (work order detail panel):
  - **Who pays.** The first option is "Landlord (deducted from their payout)" for agencies and
    "Your organisation" otherwise. Next is "Tenant", shown only when the request has a tenancy.
    Last is "Estate fund", shown only on an estate or sectional property, with a fund picker
    of that property's active funds.
  - **Bill amount**, defaulting to the approved amount, never higher.
  - **For Tenant:** "Amount to charge the tenant" (defaulting to the bill amount), and the
    note "Only charge a tenant for damage they're responsible for under their lease."
  - A summary line of what will happen, for example "Records a KES 2,000 repair expense, a
    vendor bill to Kamau Plumbing, and invoice the tenant KES 2,000."
- **Bill box on a verified work order:**
  - the number, amount, status, who pays, and links to the expense and the tenant invoice;
  - "Record paid": date, method and reference, with the vendor's masked payout details shown
    and a "Show full details" button (audited);
  - "Void bill", with a reason. When the tenant invoice is still open, the box says to void
    it first.
- **Vendors page:**
  - a KRA PIN field;
  - a payout details section (set or remove behind the existing step-up prompt, like a
    landlord's payout details);
  - a "Bills" tab listing vendor bills, filtered by status (Unpaid by default), with "Record
    paid".
- **Expenses list:** a "Vendor bill VB-…" tag on linked expenses. Hide edit-amount and void
  for them, with a note pointing to the bill.
- **Rules** in pure files with vitest tests:
  - which payer options show;
  - the summary line;
  - the bill amount and tenant amount checks;
  - the KRA PIN check;
  - which bill buttons show.

## Tests that must exist

Backend e2e, new file `backend/test/vendor-bills.e2e-spec.ts` (copy the slice 1 helpers):

1. **OWNER in a landlord organisation.**
   - Verifying a 2,000 work order with `payer: OWNER` makes one expense (2,000, `REPAIRS`,
     the property and unit, payee the vendor, reference the WO number) and one `UNPAID`
     bill.
   - The work order is `VERIFIED`. Audit has `work_order.verify` and `vendor_bill.create`.
   - Paying it (`BANK`, with a reference) makes the bill `PAID` and the work order `PAID`.
2. **OWNER in an agency.**
   - The landlord ledger gets one `EXPENSE` entry of −2,000 with the expense id.
   - Voiding the unpaid bill reverses it (a +2,000 entry), voids the expense, and returns the
     work order to `DONE`.
   - Verifying again with a lower amount makes a new bill and a new expense. Both bills exist,
     and only one is not `VOID`.
   - With `deductExpenses: false` on the agreement, there is no ledger entry; this is the
     existing hook's rule.
3. **FUND.**
   - On an estate property with an active fund, the expense carries `fundId` and the fund
     ledger gets its entry.
   - On a rental property, `payer: FUND` is `422` on `fundId`.
   - A fund of another property is `422`.
4. **TENANT.**
   - With a tenancy and `tenantAmount` 1,500 of 2,000, one `ADHOC` invoice of 1,500 is issued
     to that tenancy (one `CHARGE` line with the WO number). The expense is 2,000, and the bill
     links the invoice.
   - No tenancy on the request is `422` on `payer`. `tenantAmount` over the bill amount, or 0,
     is `422`.
   - Without `invoices:create`, the verify is `403` and nothing is written: no expense,
     invoice or bill, and the work order is still `DONE`.
   - Voiding the bill while its invoice is open is `409 TENANT_INVOICE_OPEN`. After the
     invoice is voided, the bill void works.
   - *(Added at plan review.)* A tenant with credit on account: the invoice is paid from
     credit on issue, so it can't be voided. After a credit note for its whole total, the
     bill void works.
5. **All or nothing.**
   - Force the invoice step to fail (for example a tenancy whose unit's property doesn't
     match, or a test-only hook that throws). Afterwards there is no expense, no bill, no
     landlord-ledger entry, and the work order is still `DONE`.
6. **Amounts and wrong moves.**
   - `billAmount` above `approvedAmount` is `422`. `billAmount: 0` verifies with no expense and
     no bill.
   - Verifying with no `payer` makes an OWNER bill.
   - Paying twice: the second is `409`. Two pays sent at once: exactly one succeeds.
   - Voiding a `PAID` bill is `409 VENDOR_BILL_PAID`.
   - `paidOn` in the future, or before the verify date, is `422`. `MPESA` with no reference is
     `422`.
   - Without `expenses:create`, verifying with a bill is `403`. With `maintenance:update`
     only, a 0-amount verify still works.
7. **No double billing.**
   - A request with a live request-level expense refuses verify-with-bill: `409
     ALREADY_CONVERTED`.
   - A request with a live bill refuses `convertToExpense`: `409 WORK_ORDER_BILLED`. Its view
     has `canConvertToExpense: false`.
   - Once the bill is voided, convert works again.
   - *(Added at plan review.)* A convert and a verify-with-bill sent at once on the same
     request: exactly one succeeds. Afterwards there is one live expense, and the other
     request made nothing.
8. **Linked expenses are locked.**
   - On a bill's expense, `PATCH` of the amount or the property, and `POST …/void`, are `409
     VENDOR_BILL_LINKED`. `PATCH` of the reference works.
   - An expense with no bill can still be edited and voided as before.
9. **Vendor payout details and KRA PIN.**
   - Setting M-Pesa details without step-up is `403` (the step-up code), and with it works.
     The list shows only `M-Pesa •••• 1234`.
   - The audit entry for setting, and the `vendor.payout_view` entry, contain no full phone
     or account number (check the raw JSON). Removing the details needs step-up.
   - A bad KRA PIN is `422`. A lower-case good one is stored upper-case.
   - Someone without `expenses:update` gets `403` on all three payout routes.
10. **Scope.**
    - A staff member limited to another property gets `404` on the bill routes, and doesn't
      see the bill in the list.
    - Another organisation's bill is `404`.

Unit tests: the summary and amount rules on the backend if any are pure.

Web (vitest): the rules files in E.

## What the owner sees

- **Verifying a work order** asks who pays: the landlord or the organisation, the tenant, or
  an estate fund. It records the repair expense and a bill to pay the vendor, and invoices the
  tenant when they pay.
- **Vendor bills** list what's owed to vendors. Staff record each one paid by M-Pesa, bank,
  cash or cheque. A wrong bill can be voided and the work order verified again.
- **Vendors** have a KRA PIN and payout details, protected by a one-time code like a
  landlord's.
- **For agencies,** repairs paid for the landlord come off the landlord's next remittance
  automatically. When the tenant pays a repair invoice, it is credited back to the landlord.

## Legal / Compliance

- **Charging the tenant for a repair** must rest on the lease (damage the tenant caused). The
  dialog says so. **Legal to confirm the wording** before this goes to customers.
- **Vendor KRA PINs and payout details** are personal data for sole traders. They are
  encrypted, masked, need a step-up to change, and every full view is audited.
- **Withholding tax** is not calculated in this slice. *(Decided 2026-12-04: slice 3 adds it
  as a setting for each organisation, off by default. See the Phase 18 plan.)*

## Progress

### What was built

- **Schema, migration & org scoping**
  - Added enums `WorkOrderPayer` (`OWNER`, `TENANT`, `FUND`), `VendorBillStatus` (`UNPAID`, `PAID`, `VOID`), `VendorBillPaidMethod` (`MPESA`, `BANK`, `CASH`, `CHEQUE`); added `kraPin`, `payoutMethod`, `payoutEnc`, `payoutHint`, `payoutUpdatedAt` on `Vendor`; added `VendorBill` (with nullable `createdById` + `onDelete: SetNull` for user FKs and `onDelete: Restrict` for domain FKs) in `backend/prisma/schema.prisma`.
  - Added migration `backend/prisma/migrations/20270108090000_vendor_bills/migration.sql` with the partial unique index `CREATE UNIQUE INDEX "vendor_bills_workOrderId_active_key" ON "vendor_bills"("workOrderId") WHERE "status" <> 'VOID';` and applied it to `hodi_dev` and `hodi_test`.
  - Registered `'VendorBill'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Expenses & Maintenance double-billing protection**
  - Added `validateCreate`, `createInTx`, and `voidInTx` (and exposed `checkFundProperty`) on `ExpensesService` (`backend/src/modules/expenses/expenses.service.ts`), sharing the exact expense-creation/voiding logic and landlord/fund ledger hooks with `WorkOrdersService.verify` and `VendorBillsService.void`.
  - Added `vendorBill: { id, number, status } | null` to expense views and guarded `PATCH /expenses/:id` (`amount`, `unitId`, `fundId`, `propertyId`) and `POST /expenses/:id/void` with `409 VENDOR_BILL_LINKED` when a non-`VOID` bill is linked.
  - Refactored `MaintenanceService.convertToExpense` (`backend/src/modules/maintenance/maintenance.service.ts`) into a single transaction that calls `lockMaintenanceRequestRow(tx, id)`, re-checks for a live request-level expense (`409 ALREADY_CONVERTED`) and any live non-`VOID` vendor bill (`409 WORK_ORDER_BILLED`), creates the expense via `expenses.createInTx`, and links `expenseId`. Updated `canConvertToExpense` to `false` when any work order has a non-`VOID` bill.
- **Work-order verify & vendor bills**
  - Extended `POST /work-orders/:id/verify` (`backend/src/modules/maintenance/work-orders.service.ts`, `work-orders.dto.ts`, `work-orders.controller.ts`) to accept `payer` (defaults to `OWNER`), `billAmount` (defaults to `approvedAmount`, `<= approvedAmount`), `tenantAmount`, and `fundId`. Enforces `expenses:create` (+ `invoices:create` for `TENANT`), locks `maintenance_requests` (`FOR UPDATE`), refuses `409 ALREADY_CONVERTED`, runs conditioned `DONE → VERIFIED`, creates the expense via `expenses.createInTx`, issues an `ADHOC` invoice via `InvoiceIssuer.issue` when `payer === 'TENANT'`, creates `VendorBill` (`VB-YYYY-00001`), and writes `WorkOrderUpdate` and `work_order.verify` + `vendor_bill.create` audit entries in one transaction. `billAmount: 0` skips expense/bill/payer and only needs `maintenance:update`.
  - Added `VendorBillsController`, `VendorBillsService`, and `vendor-bills.dto.ts` (`GET /vendor-bills`, `GET /vendor-bills/:id`, `POST /vendor-bills/:id/pay`, `POST /vendor-bills/:id/void`) and wired `BillingModule` into `MaintenanceModule`.
  - `pay` enforces `paidOn` between verify date and today (Africa/Nairobi), `reference` required for `MPESA`, conditioned `UNPAID → PAID` (`409 VENDOR_BILL_STATE`), and `WorkOrder VERIFIED → PAID`.
  - `void` enforces `UNPAID` (`409 VENDOR_BILL_PAID` / `409 VENDOR_BILL_STATE`), checks linked tenant invoice cleared (`status === 'VOID' || creditedAmount >= total`, else `409 TENANT_INVOICE_OPEN`), voids the expense via `expenses.voidInTx`, and reverts `WorkOrder VERIFIED → DONE` clearing `verifiedAt` and `verifiedById`.
- **Vendor KRA PIN & encrypted payout details**
  - Added `kraPin` (`KRA_PIN`, stored upper-case, empty clears) to vendor create/update and masked `payout` to vendor responses (`backend/src/modules/maintenance/vendors.service.ts`, `vendors.controller.ts`, `maintenance.dto.ts`).
  - Added `GET /vendors/:id/payout` (`expenses:update`, audited `vendor.payout_view` with masked hint only), `PUT /vendors/:id/payout` and `DELETE /vendors/:id/payout` (`expenses:update` + `requireStepUp()`, encrypted with `FieldCipher` context `<orgId>:vendor.<id>.payout`, masked audit, no SMS/email).
- **Web UI & unit tests**
  - Added `frontend/src/features/maintenance/vendorBillRules.ts` and `vendorBillRules.test.ts` (5 unit tests).
  - Updated `frontend/src/features/maintenance/MaintenancePage.tsx` with the Verify & create bill form (who pays, fund picker for estate/sectional properties, bill/tenant amounts, lease notice, summary line) and Bill box on verified/paid work orders (expense & invoice links, Record paid with masked payout + audited Show full details, Void bill with open-invoice notice).
  - Updated `frontend/src/features/maintenance/VendorsPage.tsx` with KRA PIN, step-up payout details, and a Bills tab (default `UNPAID`, Record paid).
  - Updated `frontend/src/features/expenses/ExpensesPage.tsx` and `ExpenseSheet.tsx` to show the `"Vendor bill VB-…"` badge and disable voiding and amount/fund/unit editing on linked expenses.
- **Backend E2E tests**
  - Added `backend/test/vendor-bills.e2e-spec.ts` covering all 10 required test groups and all 3 plan-review additions. No existing test files were edited.

### What wasn't built / suggestions

- **Expense `PATCH` `propertyId` note**: `UpdateExpenseDto extends ExpenseFieldsDto` (`backend/src/modules/expenses/expenses.dto.ts`) does not declare `propertyId`, so `ValidationPipe` (`forbidNonWhitelisted`) already rejects `propertyId` on `PATCH /expenses/:id` with `422` for every expense. `ExpensesService.update` defensively guards `amount`, `unitId`, `fundId`, and `propertyId` with `409 VENDOR_BILL_LINKED`; test 8 verifies `amount` and `unitId` return `409 VENDOR_BILL_LINKED` while `reference` succeeds.
- **Tenant credit auto-paid invoice + credit note note**: `InvoicesService.creditNote` enforces `amount <= balanceOf(inv)` (`total - amountPaid - creditedAmount`). When a tenant has unallocated credit on account, `InvoiceIssuer.issue` auto-applies that credit on issue so `balanceOf(inv)` becomes `0` (`PAID`). Reversing the auto-applied payment reopens the balance so a full credit note (`creditedAmount >= total`) can be issued, after which voiding the vendor bill succeeds; test 4 exercises both the voided-invoice path and the credit-paid → reverse → full-credit-note path.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed (`All matched files use Prettier code style!`).
- `cd backend && npm run typecheck` — passed (0 errors).
- `cd backend && npm run lint` — passed (`Found 0 warnings and 0 errors`).
- `cd backend && npm test` — passed (**79/79** test files, **438/438** tests).
- `cd backend && npm run test:e2e` — passed (**64/64** test files, **533/533** tests, including `test/work-orders.e2e-spec.ts` 9/9 untouched and `test/vendor-bills.e2e-spec.ts` 10/10).
- `cd backend && npm run build` — passed (`nest build`).
- `cd frontend && npm run typecheck && npm run lint && TZ=Africa/Nairobi npm test && npm run build` — passed (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, **81/81** test files / **843/843** tests including `vendorBillRules.test.ts` 5/5, `vite build` succeeded).

### Fixed after review (Claude)

Claude re-ran every check independently: Prettier, type-check, lint, backend 438 unit and 533
e2e, frontend type-check, lint and 843 tests. All passed. A mutation run of 28 mutants against
`vendor-bills.e2e-spec.ts` killed 21. The seven survivors:

- **Test gaps, now covered:**
  - **B3: a part credit note counted as cleared.** Test 4 now issues a 50,000 credit, checks
    that voiding the bill still gives `409 TENANT_INVOICE_OPEN`, then credits the other 70,000
    and voids.
  - **E4: the `fundId` guard on a linked expense could be removed.** Test 3 now checks that
    `PATCH /expenses/:id { fundId: null }` on the bill's expense gives
    `409 VENDOR_BILL_LINKED`.
- **Dead code, removed (E2).** The `propertyId` part of the guard in `ExpensesService.update`
  could never run. `UpdateExpenseDto` has no `propertyId`, so validation rejects it with
  `422` first, as noted in Progress. The plan-review note in C asked for it on a wrong
  assumption. The branch is gone. Test 8 now checks the `422` on `propertyId`, so the
  protection is still pinned by a test.
- **Equivalent, no change (defence in depth):**
  - **V7:** the tenancy's property check. The tenancy is always the request's own, so it
    can't be in another property.
  - **V8:** the early `checkFundProperty` in verify. `validateCreate` runs the same check
    and gives the same `422`.
  - **B6 and B9:** the `UNPAID` condition on the bill updates in pay and void. When the bill
    isn't `UNPAID`, the work order is no longer `VERIFIED`, so the conditioned work-order
    update gives `409` and rolls back.

After the changes, B3, E4 and E1 were run again: all killed. `vendor-bills.e2e-spec.ts`:
10/10.

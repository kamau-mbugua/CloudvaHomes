# Phase 14, slice 2 — Deposit settlement: approve, book it, record the refund

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §1 Phase 14, step 4
("On approval: unpaid invoices are paid with `APPLIED` deposit transactions, deductions are
booked as income … and the refund goes out as a `REFUNDED` transaction"), and the owner's
decision of 2026-11-30: **a second approver for deposit refunds is an organisation setting.**
Slice 1 (statement, and the tenant agrees or disputes):
`docs/plans/2026-11-29-phase-14-slice-1-deposit-settlement.md`.

Claude reviews the result against this file.

## Where this slice sits

1. Done: the statement, sent to the tenant, who agrees or disputes.
2. **This slice.** Approve it, book the money (invoice the deductions, apply the deposit), then
   record the refund as paid by hand, with an optional separation of duties.
3. Later: pay the refund through M-Pesa B2C or bank, the final statement PDF, close.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - exactly what happens in the approval transaction, step by step (invoice, payment,
     allocations, deposit entries), and what is re-checked before it;
   - how the second-approver rule is enforced, and where;
   - every status change and which endpoint makes it.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.

## Why

After slice 1 the tenant can agree to the statement, but nothing happens with the money: staff
still have to work out the deposit by hand, and the deductions are never booked as income (or
posted to the landlord for agencies). Some organisations also want the person who approves a
refund not to be the one who pays it out.

## What already exists (use it, don't rebuild)

- **Slice 1:** `DepositSettlementService` (`backend/src/modules/payments/deposit-settlement/`):
  - statuses `DRAFT`, `SENT_TO_TENANT`, `AGREED`, `DISPUTED`, `APPROVED`, `PAID` (the last two
    unused so far), plus `approvedById`, `approvedAt` and `payoutId` columns;
  - `depositHeldAtSend`, `settlementAmounts` (refund due, still owed), `OPEN_WITH_TENANT`;
  - `isOpenWithTenant()`, which blocks the one-step `POST /tenancies/:id/deposit/settle`.
- **Invoices:** `InvoiceIssuer.issue(tx, { kind: 'ADHOC', lines, … })`
  (`billing/invoices/invoice-issuer.ts`). Its `onIssued` hook (in `PaymentsModule`) applies the
  tenant's credit to new invoices.
- **Ledger** (`payments/ledger.service.ts`):
  - `lockTenant`, `openInvoices`;
  - `allocate(tx, { orgId, paymentId, invoiceId, amount, userId })`;
  - `depositEntry(tx, { kind: 'APPLIED' | 'REFUNDED', amount, paymentId?, reference?, … })`;
  - `refreshCredit`; `receiptNumber` (`payments.service.ts`).
  - **The landlord ledger hooks into `allocate` and `depositEntry`**
    (`agency/landlord-ledger.service.ts`: `onAllocated`, `onDepositMoved`), so agency postings
    come for free if you use them.
- **Today's one-step settle** (`AccountsService.settleDeposit`) shows the pattern for a `DEPOSIT`
  payment plus `APPLIED` and `REFUNDED` entries. Copy its shape; don't call it.
- **Organisation settings:** `PATCH /organization` (`settings:update`); `staffTwoFactor` shows a
  change that needs a step-up code (`requireStepUp()` in `organizations.service.ts`). The web
  page is `frontend/src/features/settings/OrganizationPage.tsx` (where `noticeDays` is).
- **Notifications:** `notifyUser`, `notifyOrgStaff`, and `sendSms` with the org SMS type
  `deposit_settlement` from slice 1.
- **Web:** `DepositSettlementSection.tsx`, `payments/settlement.ts` (`tenantStatusText` already
  covers `APPROVED` and `PAID`). **App tenant card:** `deposit_statement_card.dart` (same).

## What to build

### A. Data (one migration, `20261201090000_deposit_settlement_approval`)

- `Organization.depositRefundSecondApprover Boolean @default(false)`.
- `DepositSettlement` gains:
  - `resolutionNote String?`: required when approving without the tenant's agreement;
  - `chargesInvoiceId String? @db.Uuid`: the move-out charges invoice created on approval;
  - `appliedPaymentId String? @db.Uuid`: the `DEPOSIT` payment;
  - `refundPaidAt DateTime?`, `refundPaidById String? @db.Uuid`,
    `refundMethod String?` (`MPESA`, `BANK`, `CASH`, `CHEQUE`), `refundReference String?`.

### B. The organisation setting

- `PATCH /organization` accepts `depositRefundSecondApprover: boolean`. **Changing it needs a
  step-up code**, the same as `staffTwoFactor`. Audited through the existing org update.
- Web: a checkbox under Settings → Organisation, next to the notice period. Label: "A second
  person must record deposit refunds". Hint: "The person who approves a deposit settlement can't
  also record its refund."

### C. Approve (`POST /tenancies/:id/deposit-settlement/approve`, `payments:refund`)

Body: `{ updatedAt, resolutionNote? }`. `updatedAt` is the version the approver saw.

**Preconditions**, each a 409 unless noted:

- `TENANCY_NOT_ENDED`: the tenancy must be `ENDED`. You can't take the deposit before the
  tenant leaves.
- `AGREED` → approve.
- `SENT_TO_TENANT` or `DISPUTED` → only with a `resolutionNote` of 10–1000 characters ("Approve
  without the tenant's agreement"); otherwise 422 on `resolutionNote`.
- `DRAFT` → `DEPOSIT_SETTLEMENT_NOT_SENT`. `APPROVED` or `PAID` → `DEPOSIT_SETTLEMENT_LOCKED`.
- `updatedAt` must match → `DEPOSIT_SETTLEMENT_CHANGED`.
- **Re-checks** (→ `DEPOSIT_SETTLEMENT_STALE`, with what changed):
  - the live `Tenancy.depositHeld` still equals `depositHeldAtSend`;
  - each `UNPAID_INVOICE` line's invoice is still open with a balance ≥ the line.

  If either fails, staff edit and resend.

**One transaction**, after `ledger.lockTenant`:

1. If there are `DAMAGE`, `CLEANING` or `OTHER` lines: issue one `ADHOC` invoice with one line
   per deduction (description = the reason; `kind: 'CHARGE'`), dated today (Nairobi), due
   today. Store its id as `chargesInvoiceId`.
2. `toApply` = min(held, deductions total). If above zero:
   - create a `DEPOSIT` payment for `toApply`;
   - allocate it, in order: first each `UNPAID_INVOICE` line's own invoice (up to the line's
     amount), then the charges invoice (`ledger.allocate`, not oldest-first: only the invoices
     this statement names);
   - `depositEntry` `APPLIED` (−`toApply`, with the payment id); `refreshCredit`.
   - Store `appliedPaymentId`.
3. Set `APPROVED`, `approvedById`, `approvedAt` and `resolutionNote`. If `refundDue` is 0, go
   straight to `PAID` (nothing to pay back) and set `refundPaidAt`.
4. Audit `deposit_settlement.approve`: amounts, invoice and payment ids, and whether it was
   approved without agreement.

What the deposit doesn't cover (`stillOwed`) simply stays unpaid on the charges invoice, as the
tenant's balance.

**After the commit:**

- notify the tenant: SMS (`deposit_settlement`) and in-app:
  - "{Org}: your deposit settlement for unit {n} is approved. Refund due: KES {x}." or
  - "… Amount still owed: KES {y}.";
- send the receipt for the `DEPOSIT` payment the way `settleDeposit` does
  (`payments.notifyReceipt`);
- notify staff when it was approved without agreement.

### D. Record the refund (`POST /tenancies/:id/deposit-settlement/refund`, `payments:refund`)

Body: `{ method, reference, paidOn }`.

- `method` is one of `MPESA`, `BANK`, `CASH` or `CHEQUE`. `reference` is required, 1–60 characters.
- `paidOn` is a date, not in the future and not before `approvedAt`'s date.
- Only from `APPROVED` (409 `DEPOSIT_SETTLEMENT_NOT_APPROVED` otherwise).
- **Second approver:** when the organisation's `depositRefundSecondApprover` is on and the caller
  is `approvedById` → **403 `SAME_APPROVER`**: "Someone other than the approver must record this
  refund."
- One transaction:
  - `depositEntry` `REFUNDED` (−`refundDue`, with the reference);
  - set `PAID` and the refund fields;
  - audit `deposit_settlement.refund`.
  - Re-check that `Tenancy.depositHeld` still covers `refundDue`; else 409
    `DEPOSIT_SETTLEMENT_STALE`.
- Tell the tenant: SMS and in-app, "{Org}: your deposit refund of KES {x} was paid ({method}
  {reference})."

### E. Guards elsewhere

- The one-step `POST /tenancies/:id/deposit/settle` returns 409 `DEPOSIT_SETTLEMENT_OPEN` while
  the settlement is `APPROVED` as well. Otherwise the refund could be paid twice.
- `PUT` and `send` already refuse `APPROVED` and `PAID` (slice 1).
- Dashboard: a new `ActionKind` `DEPOSIT_SETTLEMENTS_TO_APPROVE` (`AGREED` statements on ended
  tenancies), linking to a tenancy-list filter `depositToApprove=true`.

### F. Web (staff), in `DepositSettlementSection`

- `AGREED` on an ended tenancy: **Approve**. The confirmation shows what will happen:
  - "Invoice the move-out charges (KES …)";
  - "Use KES … of the deposit to pay {invoice numbers}";
  - "Refund due: KES …" or "Still owed: KES …".
- `SENT_TO_TENANT` or `DISPUTED` (ended tenancy): **Approve without agreement**, with the
  resolution note box and a warning that the tenant hasn't agreed.
- A tenancy still on notice: the buttons are disabled, with "Approve after the tenant moves out."
- `APPROVED`: "Approved by {name} on {date}", the charges invoice link, the deposit payment link,
  and **Record refund** (a sheet with method, reference and date). When the organisation
  setting is on and the viewer approved it, the button is replaced by "Someone else must record
  this refund."
- `PAID`: "Refund of KES … paid on {date} ({method} {reference})."
- The new texts go in the `settlement.ts` helpers, with tests.

### G. Tenant (web card and app card)

- Already show `APPROVED` and `PAID` texts. Extend `PAID` to include the reference: "Your refund
  of KES {x} was paid on {date} ({reference})." Add `refundPaidAt` and `refundReference` to the
  tenant view (not `refundPaidById`).

### Not in this slice

- M-Pesa B2C or bank payouts, the final statement PDF, closing the tenancy (slice 3).
- Phase 26's general approval rules (this setting is specific, and folds into them later).
- Reversing an approval. If it's wrong, staff reverse the payment and void the invoice with the
  existing tools; note it in Progress if you think a "reopen" is needed.
- App screens for staff.

## Tests that must exist

**Backend unit:**

1. The approval plan: given lines, the held amount and open balances, which invoices get what
   (unpaid invoices first, then charges), `toApply`, and the refund due or still owed.
   Include deductions above the deposit.

**Backend e2e (new `backend/test/deposit-settlement-approval.e2e-spec.ts`):**

2. Agreed, ended, KES 40,000 held, with damage 5,000, cleaning 2,000 and an unpaid invoice of
   3,000:
   - approve creates one `ADHOC` invoice of 7,000 with two lines, a `DEPOSIT` payment of 10,000
     allocated 3,000 to the unpaid invoice and 7,000 to the charges invoice (both `PAID`), an
     `APPLIED` entry of −10,000, and status `APPROVED`;
   - the tenant gets one SMS saying "Refund due: KES 30,000";
   - audited.
3. Deductions above the deposit (KES 2,000 held, 5,000 damage): 2,000 applied, and the charges
   invoice is left with 3,000 open (`PARTIALLY_PAID`); status `APPROVED` then straight to `PAID`
   (refund 0); the SMS says "Amount still owed: KES 3,000".
4. Record refund: `REFUNDED` −30,000 with the reference, `depositHeld` 0, status `PAID`, refund
   fields set, tenant SMS. Again → 409 `DEPOSIT_SETTLEMENT_NOT_APPROVED`.
5. Second approver:
   - with the setting on, the approver (the owner) recording the refund gets 403
     `SAME_APPROVER`, and an accountant (`addMember` with `ACCOUNTANT`, which has
     `payments:refund`) succeeds;
   - with the setting off, the approver can record it.
6. Setting change needs a step-up: `PATCH /organization` with `depositRefundSecondApprover`
   without the step-up header → refused the way `staffTwoFactor` is; with it → saved.
7. Preconditions:
   - tenancy still `NOTICE` → 409 `TENANCY_NOT_ENDED`;
   - `DRAFT` → 409 `DEPOSIT_SETTLEMENT_NOT_SENT`;
   - old `updatedAt` → 409 `DEPOSIT_SETTLEMENT_CHANGED`;
   - approving twice → 409 `DEPOSIT_SETTLEMENT_LOCKED`.
8. Without agreement: `DISPUTED` without a note → 422 `resolutionNote`; with a note → `APPROVED`,
   `resolutionNote` stored, staff notified, audit marks it.
9. Stale:
   - the tenant paid the unpaid invoice after agreeing → 409 `DEPOSIT_SETTLEMENT_STALE`, nothing
     booked (no invoice, payment or entry);
   - `depositHeld` changed since sending → 409 `DEPOSIT_SETTLEMENT_STALE`.
10. Agency: on a landlord's property in an agency, approval writes the landlord-ledger entries
    through the existing hooks (`DEPOSIT` entries for `APPLIED`, and the collection for the
    charges invoice); the refund writes the `REFUNDED` deposit entry.
11. The one-step `deposit/settle` → 409 `DEPOSIT_SETTLEMENT_OPEN` while `APPROVED`; works after
    `PAID` (or there's nothing held).
12. Dashboard: an agreed statement on an ended tenancy shows `DEPOSIT_SETTLEMENTS_TO_APPROVE` 1,
    and the filter lists it.
13. Permissions: `payments:view` only → 403 on approve and refund; another organisation's
    tenancy → 404.

**Web:**

14. Helper texts: the approve preview lines, approved and paid texts, and the "someone else must
    record" rule (setting on and viewer is the approver).

**App:**

15. The tenant card's `PAID` text includes the reference and date.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- This slice moves money: invoices, a `DEPOSIT` payment, and deposit entries that agencies'
  landlord ledgers pick up.
- "Approve without agreement" exists so that a tenant who never answers, or a dispute staff have
  resolved, doesn't block the refund. The note is stored on the settlement and in the audit
  log. Say if you'd rather require agreement.
- The migration ships with the push, as usual.

## Progress

### What was built

- **Migration (`20261201090000_deposit_settlement_approval`):**
  - Added `Organization.depositRefundSecondApprover Boolean @default(false)`.
  - Added `resolutionNote`, `chargesInvoiceId`, `appliedPaymentId`, `refundAmount` (`BigInt?`, per owner go-ahead adjustment), `refundPaidAt`, `refundPaidById`, `refundMethod`, and `refundReference` to `DepositSettlement`.
- **Organisation setting (`PATCH /organization`, `OrganizationPage.tsx`):**
  - Exposed `depositRefundSecondApprover` on `GET /organization` and accepted it on `PATCH /organization` (`settings:update`), guarded by `requireStepUp()` (`X-Step-Up`) whenever the value changes and audited via `organization.update`.
  - Added the checkbox ("A second person must record deposit refunds") and hint under Settings → Organisation next to `noticeDays`.
- **Approve (`POST /tenancies/:id/deposit-settlement/approve`, `payments:refund`):**
  - Enforces preconditions (`TENANCY_NOT_ENDED`, `DEPOSIT_SETTLEMENT_NOT_SENT`, `DEPOSIT_SETTLEMENT_LOCKED`, `DEPOSIT_SETTLEMENT_CHANGED` on `updatedAt`, 10–1000 char `resolutionNote` when approving `SENT_TO_TENANT` or `DISPUTED` without tenant agreement, and `DEPOSIT_SETTLEMENT_STALE` re-checks on live `depositHeld === depositHeldAtSend` and open balances of named `UNPAID_INVOICE` lines).
  - Inside one `$transaction` after `ledger.lockTenant`:
    1. Issues one `ADHOC` move-out charges invoice (`kind: 'CHARGE'`, dated and due today in Nairobi) for `DAMAGE`, `CLEANING`, and `OTHER` lines, storing `chargesInvoiceId`.
    2. Re-reads live open invoice balances after `InvoiceIssuer.issue` (whose `onIssued` hook runs `applyCredit`) and caps every planned allocation — both each named `UNPAID_INVOICE` line (first, in order) and the charges invoice (second) — against its live open balance via `planApproval`.
    3. Creates a `DEPOSIT` payment for `toApply` (the sum of the capped allocations) when `toApply > 0n`, calls `ledger.allocate` per planned allocation and `ledger.depositEntry` (`APPLIED`, `-toApply`), calls `ledger.refreshCredit`, and stores `appliedPaymentId` (firing agency `onAllocated` and `onDepositMoved` hooks automatically).
    4. Stores `refundAmount = held - toApply`, sets `APPROVED` (or straight to `PAID` with `refundPaidAt` when `refundAmount === 0n`), and records `deposit_settlement.approve` in the audit log.
  - Sends post-commit tenant SMS (`deposit_settlement`) + in-app notification using `refundAmount` / `stillOwed`, sends the payment receipt via `payments.notifyReceipt(appliedPaymentId)`, and notifies org staff (`DEPOSIT_SETTLEMENT_APPROVED`) when approved without tenant agreement.
- **Record refund (`POST /tenancies/:id/deposit-settlement/refund`, `payments:refund`):**
  - Validates `method` (`MPESA`, `BANK`, `CASH`, `CHEQUE`), `reference` (1–60 chars), and `paidOn` (not future, not before `approvedAt`'s Nairobi date).
  - Enforces `409 DEPOSIT_SETTLEMENT_NOT_APPROVED`, `403 SAME_APPROVER` when `depositRefundSecondApprover` is enabled and the caller is `approvedById`, and `409 DEPOSIT_SETTLEMENT_STALE` if live `Tenancy.depositHeld !== settlement.refundAmount`.
  - Books `ledger.depositEntry` (`REFUNDED`, `-refundAmount`, `reference`), sets `PAID` and refund fields, audits `deposit_settlement.refund`, and notifies the tenant via SMS and in-app.
- **Guards & dashboard:**
  - `DepositSettlementService.isOpenWithTenant` (`BLOCKS_ONE_STEP_SETTLE`) now also blocks `POST /tenancies/:id/deposit/settle` with `409 DEPOSIT_SETTLEMENT_OPEN` while `APPROVED`, while `DepositPanel.tsx` hides the one-step button accordingly.
  - Added dashboard `ActionKind` `DEPOSIT_SETTLEMENTS_TO_APPROVE` (`AGREED` statements on `ENDED` tenancies) and tenancy list filter `depositToApprove=true` on API and `TenanciesPage.tsx`.
- **Web (`DepositSettlementSection.tsx`, `settlement.ts`, `TenantDepositStatement.tsx`) & Mobile (`deposit_statement_card.dart`, `tenant_api.dart`):**
  - Added **Approve** confirmation preview, **Approve without agreement** sheet with warning + resolution note, disabled notice-tenancy state ("Approve after the tenant moves out."), `APPROVED` summary with move-out invoice and deposit payment links + **Record refund** sheet (or "Someone else must record this refund." when `depositRefundSecondApprover` is on and the viewer is `approvedById`), and `PAID` summary.
  - Extended tenant view (`forTenant`) with `refundPaidAt` and `refundReference` (omitting `refundPaidById`) and updated both web and mobile tenant cards to render `"Your refund of KES {x} was paid on {date} ({reference})."`

### Adjustments from owner go-ahead (done differently and why)

1. **`refundAmount BigInt?` stored on approval:** Added `refundAmount` to `DepositSettlement` in `20261201090000_deposit_settlement_approval` (`= held - toApply`) and used it everywhere after approval (`settlementAmounts` post-approval `refundDue`, `/refund` `REFUNDED` entry, `/refund` stale re-check `liveTenancy.depositHeld === refundAmount`, straight-to-`PAID` check `refundAmount === 0n`, and tenant/staff texts) rather than recomputing from frozen `depositHeldAtSend - deductionsTotal`.
2. **Live-balance capping across all allocations after `InvoiceIssuer.issue`:** Re-read `ledger.openInvoices(tx, tenantId)` after `issuer.issue` runs `applyCredit`, capping both named `UNPAID_INVOICE` lines and `chargesInvoice` against their live open balances and setting the `DEPOSIT` payment's amount to the sum of those capped allocations. Added the requested e2e case verifying KES 1,000 pre-existing tenant credit reduces the deposit applied by KES 1,000, increases `refundAmount` by KES 1,000, and `/refund` zeroes `depositHeld`.

### What was not built (per scope)

- M-Pesa B2C / bank automated refund payouts, final statement PDF, and closing the tenancy (slice 3).
- Reversing/reopening an approved settlement (if needed before slice 3, staff reverse the `DEPOSIT` payment and void the `ADHOC` invoice with existing tools; a dedicated "reopen after reversal" action could be considered later only if staff hit it in practice).
- Staff mobile screens for deposit settlement approval.

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (all formatting, `tsc`, `oxlint`, unit tests including `settlement-math.spec.ts` & `report-math.spec.ts`, and all 45 e2e suites / 329 tests including `deposit-settlement-approval.e2e-spec.ts` and `deposit-settlement.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b`, `oxlint`, and all 66 test files / 750 tests including `settlement.test.ts`).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (`dart format`, `flutter analyze --fatal-infos` with no issues, and all 325 `flutter test` cases including `deposit_statement_test.dart`).

## Fixed after review (Claude)

- **"Still owed" could differ between the approval SMS and the screens.** When the tenant had
  credit and the deductions were above the deposit, the views recomputed still-owed as deductions
  minus held, ignoring the credit applied to the charges. Example: 2,000 held, 5,000 damage and
  1,000 credit gave 3,000 on screen but 2,000 in the SMS and on the invoice. The figure is now
  stored at approval (`DepositSettlement.stillOwedAmount`, in the same migration), and
  `settlementAmounts` uses it. New e2e case "credit and deductions above the deposit: the views
  show the same still-owed figure as the SMS" (failed before the fix), plus a unit test.


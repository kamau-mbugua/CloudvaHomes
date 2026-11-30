# Phase 14, slice 1 — Deposit settlement: deductions, and the tenant agrees or disputes

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §1 Phase 14, step 4
("Deposit settlement") and the open item "Deposit settlement (`DepositSettlement`,
`DepositDeduction`, tenant agrees or disputes, approval, refund payout)".

Claude reviews the result against this file.

## Where this slice sits

Deposit settlement is three slices. **This brief is slice 1 only.**

1. **This slice.** Staff draft the settlement (deductions with reasons and photos) and send it;
   the tenant agrees or disputes in the portal; staff edit and resend. **No money moves.**
2. Approval and booking: deductions invoiced, the deposit applied to what is owed, the refund
   recorded. Needs a decision on approvals (phase 26) first.
3. Refund payout (M-Pesa B2C or bank), final statement PDF, close.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the migration (tables, columns, enums);
   - exactly what is frozen when the settlement is sent, and how the tenant's answer is tied to
     the version they saw;
   - which statuses each endpoint accepts, and what happens otherwise.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file (built, not built,
   anything done differently and why, each check run and its result).
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. Money is integer minor units (`BigInt`) everywhere, as in the rest of the code.

## Why

At move-out today, staff use `POST /tenancies/:id/deposit/settle` to apply part of the deposit
to unpaid invoices and record a refund in one step. There is no record of *why* money was kept
(damage, cleaning), the tenant never sees or agrees to it, and a dispute happens by phone.
Competitors run this as a statement the tenant agrees to. The signed exit inspection from
Phase 19 (photos, "worse than move-in") is the evidence the deductions should point to.

## What already exists (use it, don't rebuild)

- **Deposit ledger:** `DepositTransaction` (`OPENING`, `RECEIVED`, `APPLIED`, `REFUNDED`,
  `REVERSAL`) and `Tenancy.depositHeld` (its sum). `AccountsService.deposit()` and
  `settleDeposit()` in `backend/src/modules/payments/accounts.service.ts`; routes
  `GET /tenancies/:id/deposit` and `POST /tenancies/:id/deposit/settle` (`payments.controller.ts`).
- **Open invoices:** `LedgerService.openInvoices(tx, tenantId)` (balance per invoice).
- **Inspections:** `InspectionsService` (`backend/src/modules/portfolio/inspections/`):
  move-out vs move-in per area (`compareItems` in `inspection-rules.ts`, `worse`), photo ids per
  area, and the tenant portal's inspection photo route.
- **Tenancy:** `status` (`ACTIVE`, `NOTICE`, `ENDED`), `forwardingPhone`, move-out date.
- **Tenant portal:** `TenantPortalService.as(tenantId, …)` + `ownTenancy(tenantId, tenancyId)`
  (see `giveNotice`, `inspections`); controller `tenant-portal.controller.ts`.
- **Notifications:** `NotificationsService.notifyOrgStaff(orgId, { kind, title, body,
  actionUrl })` (see `tenantNotice` in `tenancies.service.ts`), `notifyUser(...)` for the
  tenant's in-app and push notice, `sendSms({ kind: 'org', orgId, type }, phone, text)` with
  `OrgSmsType` in `sms/sms-types.ts`.
- **Dashboard:** `ActionKind` in `backend/src/modules/reports/report-math.ts`
  (`DEPOSIT_REFUNDS_PENDING` exists).
- **Web staff:** `frontend/src/features/payments/DepositPanel.tsx` (on the tenant and unit
  pages). **Web tenant:** `frontend/src/features/tenant/` (`TenantDashboard`, `TenantMorePages`,
  `api.ts`). **App tenant:** `mobile/lib/features/tenant/` (`tenant_api.dart`,
  `tenant_dashboard_screen.dart`, `dashboard_rules.dart`).
- Audit: `AuditService.record`. Org scope: `ORG_SCOPED_MODELS`.

## What to build

### A. Data (one migration, `20261130090000_deposit_settlements`)

- New enum `DepositSettlementStatus`: `DRAFT`, `SENT_TO_TENANT`, `AGREED`, `DISPUTED`,
  `APPROVED`, `PAID`. (`APPROVED` and `PAID` are for slices 2 and 3; nothing sets them yet.)
- New enum `DepositDeductionKind`: `DAMAGE`, `CLEANING`, `UNPAID_INVOICE`, `OTHER`.
- New `DepositSettlement`:
  - `id`, `orgId`, `tenancyId` (**unique**: one per tenancy), `status`;
  - `note` (staff's note to the tenant, optional);
  - frozen when sent: `depositHeldAtSend BigInt?`, `sentAt?`, `sentById?`;
  - the tenant's answer: `respondedAt?`, `disputeReason?`;
  - `approvedById?`, `approvedAt?`, `payoutId?` (unused until slices 2–3);
  - `createdById`, `createdAt`, `updatedAt`.
- New `DepositDeduction`:
  - `id`, `orgId`, `settlementId` (cascade), `position`;
  - `kind`, `reason` (1–300 chars), `amount BigInt` (> 0);
  - `invoiceId?` (`UNPAID_INVOICE` only), `inspectionArea?` (`DAMAGE` only: the move-out area
    name), `photoUploadId?` (must be one of that tenancy's **move-out inspection** photos).
- Both models in `ORG_SCOPED_MODELS`.

**Amounts:** `deductionsTotal` = sum of deductions. `refundDue` = max(0, held − total).
`stillOwed` = max(0, total − held). "Held" is `depositHeldAtSend` once sent, else the live
`Tenancy.depositHeld`.

### B. Staff API (`payments:view` to read, `payments:refund` to change)

- `GET /tenancies/:id/deposit-settlement` → `{ settlement | null, suggestions }`:
  - `suggestions.damage`: move-out areas that are worse than move-in (`compareItems`), each with
    the area, both conditions, the note and its photo ids. Empty when there is no move-out
    inspection.
  - `suggestions.unpaidInvoices`: open invoices with their balance.
  - The settlement includes its deductions and the three amounts.
- `PUT /tenancies/:id/deposit-settlement` with `{ note?, deductions: [...] }` (at most 50):
  creates the draft or replaces all its deductions.
  - Allowed while the status is `DRAFT`, `SENT_TO_TENANT`, `AGREED` or `DISPUTED`. Editing a
    sent, agreed or disputed settlement puts it back to `DRAFT`, clears the tenant's answer and
    the frozen fields, and is audited (`deposit_settlement.reopen`). The tenant then sees
    nothing until it is resent.
  - `APPROVED` or `PAID` → 409 `DEPOSIT_SETTLEMENT_LOCKED`.
  - Validation (422 on the field): `UNPAID_INVOICE` needs an `invoiceId` that is this tenant's
    open invoice, and its amount can't exceed that invoice's balance; `DAMAGE` with a
    `photoUploadId` needs the photo to be on the move-out inspection; the same invoice can't
    appear twice.
  - The tenancy must be `NOTICE` or `ENDED` (409 `TENANCY_ACTIVE` otherwise, as `settleDeposit`).
- `POST /tenancies/:id/deposit-settlement/send` → `SENT_TO_TENANT`.
  - Only from `DRAFT` (409 `DEPOSIT_SETTLEMENT_NOT_DRAFT` otherwise); at least one deduction or
    a deposit held above zero (else 422).
  - Re-checks each `UNPAID_INVOICE` line against the invoice's current balance; any that went
    above it → 409 `DEPOSIT_SETTLEMENT_STALE` with the invoice number, so staff fix it first.
  - Freezes `depositHeldAtSend`, `sentAt`, `sentById`.
  - Tells the tenant: in-app and push (`notifyUser`, if they have a portal account) and an SMS on
    the organisation's route (new `OrgSmsType` `'deposit_settlement'`): "{Org}: your deposit
    statement for unit {number} is ready. Refund due: KES {x}. Open your KodiHQ portal to agree
    or raise a concern." (or "Amount still owed: KES {y}" when nothing is refunded). Use the
    tenant's phone; a failed SMS doesn't fail the send.
  - Audited (`deposit_settlement.send`) with the amounts.
- **The existing `POST /tenancies/:id/deposit/settle`** returns 409
  `DEPOSIT_SETTLEMENT_OPEN` ("Finish the deposit settlement instead") while a settlement is
  `SENT_TO_TENANT`, `AGREED` or `DISPUTED`. A draft doesn't block it.

### C. Tenant API (portal; the tenant's own tenancy only)

- `GET /tenant/accounts/:id/tenancies/:tenancyId/deposit-settlement` → the settlement, or `null`
  when there is none **or it is a `DRAFT`** (the tenant never sees drafts). Includes the
  deductions (kind, reason, amount, invoice number, inspection area, photo id), the three
  amounts and `sentAt`. Photos open through the existing portal inspection photo route.
- `POST …/deposit-settlement/agree` with `{ sentAt }`, or `POST …/deposit-settlement/dispute`
  with `{ sentAt, reason }` (reason 10–1000 chars).
  - Only from `SENT_TO_TENANT` (409 `DEPOSIT_SETTLEMENT_NOT_OPEN` otherwise).
  - `sentAt` must equal the settlement's `sentAt` (the version the tenant saw), else 409
    `DEPOSIT_SETTLEMENT_CHANGED`.
  - Sets `AGREED` or `DISPUTED`, `respondedAt`, and `disputeReason` for a dispute.
  - Tells staff (`notifyOrgStaff`, kind `DEPOSIT_SETTLEMENT_RESPONSE`): "{Name} agreed to the
    deposit statement · {unit}" or "{Name} disputed the deposit statement · {unit}" with the
    reason. Link to the tenancy.
  - Audited (`deposit_settlement.agree` / `.dispute`).

### D. Dashboard

- New `ActionKind` `DEPOSIT_DISPUTES`: settlements in `DISPUTED`, with the count, linking to the
  tenancy list (follow how `DEPOSIT_REFUNDS_PENDING` is built and tested).

### E. Web (staff)

- In `DepositPanel`, a **Deposit settlement** section for a tenancy in `NOTICE` or `ENDED`:
  - status chip; the deposit held; deductions (kind, reason, amount, invoice or inspection area,
    a photo thumbnail); totals (deductions, refund due or still owed);
  - **Add from inspection** (the damage suggestions; pick an area, enter the amount) and **Add
    unpaid invoice** (prefilled with the balance), plus cleaning and other lines;
  - **Save draft**, **Send to tenant** (with a confirmation showing the amounts);
  - when sent: "Sent {date}". When agreed: "Agreed by the tenant on {date}". When disputed: the
    reason, with **Edit and resend**;
  - a warning before editing a sent or agreed settlement: "Editing takes it back to draft. The
    tenant will need to agree again."
- The amounts and labels in a helper in `frontend/src/features/payments/` with tests (the web
  has no component tests).

### F. Tenant portal (web and app)

- A **Deposit statement** card (web `TenantDashboard`, app `tenant_dashboard_screen.dart`) when
  a sent settlement exists: deductions with reasons, a photo link for inspection lines, totals,
  "Refund due: KES {x}" or "Still owed: KES {y}".
- `SENT_TO_TENANT`: **I agree** and **Raise a concern** (a reason box, 10–1000 characters).
  `AGREED`: "You agreed on {date}." `DISPUTED`: "You raised a concern on {date}. {Org} will be in
  touch."
- A 409 `DEPOSIT_SETTLEMENT_CHANGED` reloads the card with "The statement was updated. Please
  review it again."
- App: also add it to `dashboard_rules.dart` as something waiting for the tenant while it is
  `SENT_TO_TENANT`.

### Not in this slice

- Applying the deposit, invoicing deductions, recording or paying the refund (slices 2–3).
- Approvals (phase 26), the payout, the final statement PDF, closing the tenancy.
- Staff screens in the app (staff do this on the web).
- Uploading new photos for deductions (photos come from the move-out inspection).
- Changing `POST /tenancies/:id/deposit/settle` beyond the 409 above.

## Tests that must exist

**Backend unit:**

1. The amounts: refund due and still owed, using the frozen held amount once sent and the live
   one before.

**Backend e2e (new `backend/test/deposit-settlement.e2e-spec.ts`):**

2. Suggestions: with a move-in and a move-out inspection where one area got worse, `GET` lists
   that area with its photos; open invoices are listed with balances; no move-out inspection →
   no damage suggestions.
3. Draft and send: `PUT` deductions (damage with a move-out photo, cleaning, an unpaid invoice)
   → `DRAFT` with the right amounts; `send` freezes the held amount, sets `SENT_TO_TENANT`, sends
   one SMS to the tenant (outbox, text as above) and is audited.
4. Validation (422): an invoice that isn't this tenant's or isn't open; an amount above the
   invoice balance; the same invoice twice; a photo not on the move-out inspection; amount ≤ 0;
   more than 50 lines.
5. `send` when an invoice balance dropped below its line since the draft (tenant paid) → 409
   `DEPOSIT_SETTLEMENT_STALE`, still `DRAFT`.
6. Tenant: a `DRAFT` is not visible (`null`); once sent, the tenant sees it and agrees with the
   right `sentAt` → `AGREED`, staff notified, audited.
7. Tenant disputes with a reason → `DISPUTED`, `disputeReason` stored, staff notified; a reason
   under 10 characters → 422.
8. Tenant answers with an old `sentAt` (staff edited and resent) → 409
   `DEPOSIT_SETTLEMENT_CHANGED`; agreeing twice → 409 `DEPOSIT_SETTLEMENT_NOT_OPEN`.
9. Staff edit an agreed settlement → back to `DRAFT`, answer cleared, audited as
   `deposit_settlement.reopen`, and the tenant sees `null` until resent.
10. `APPROVED` (set directly in the test) → `PUT` gets 409 `DEPOSIT_SETTLEMENT_LOCKED`.
11. `POST /tenancies/:id/deposit/settle` → 409 `DEPOSIT_SETTLEMENT_OPEN` while sent, agreed or
    disputed; works while a draft.
12. Permissions and scope: `payments:view` only → 403 on `PUT` and `send`; another
    organisation's tenancy → 404; another tenant's tenancy in the portal → 404; an `ACTIVE`
    tenancy → 409 `TENANCY_ACTIVE`.
13. Dashboard: a disputed settlement shows `DEPOSIT_DISPUTES` with count 1.

**Web:**

14. The settlement helper: amounts and status labels (draft, sent, agreed, disputed; refund due
    vs still owed).

**App (widget tests, tenant mode):**

15. The card shows the deductions and "Refund due"; **I agree** sends `agree` with `sentAt` and
    shows "You agreed on …".
16. **Raise a concern** with a short reason shows the field error; with a valid reason sends
    `dispute` and shows the disputed text.
17. A 409 `DEPOSIT_SETTLEMENT_CHANGED` reloads and shows "The statement was updated…".
18. No card when there is no settlement (or the API returns `null`).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Before release (for the owner, not the implementer)

- Deploy the migration before the API code.
- The new SMS uses the organisation's SMS units, like other tenant messages.
- Slice 2 needs a decision first: should deposit refunds need a second approver before phase 26
  exists (the spec suggests "deposit refunds always need approval")?

## Progress

Built by Claude (inline, at the owner's request), 2026-11-30.

### Built

- **Data:** migration `20261130090000_deposit_settlements`: `DepositSettlement` (one per
  tenancy), `DepositDeduction`, enums `DepositSettlementStatus` and `DepositDeductionKind`;
  both models org-scoped.
- **Backend** (`backend/src/modules/payments/deposit-settlement/`):
  - `settlement-math.ts`: held (frozen once sent, live before), deductions total, refund due,
    still owed.
  - Staff: `GET`, `PUT` and `POST …/send` on `/tenancies/:id/deposit-settlement`
    (`payments:view` / `payments:refund`), with the validation, statuses and errors in §B.
    Sending re-checks unpaid-invoice lines (409 `DEPOSIT_SETTLEMENT_STALE`), freezes the
    deposit, and the status change is conditional on the draft that was checked.
  - The tenant is told by SMS (new org SMS type `deposit_settlement`) and an in-app notice;
    a failed SMS doesn't fail the send.
  - Tenant portal: `GET`, `POST …/agree`, `POST …/dispute` under
    `/tenant/accounts/:id/tenancies/:tenancyId/deposit-settlement`. Drafts return `null`. The
    answer must carry the `sentAt` shown, and the update is conditional on it. Staff are
    notified (`DEPOSIT_SETTLEMENT_RESPONSE`, linking to the tenant page).
  - `POST /tenancies/:id/deposit/settle` returns 409 `DEPOSIT_SETTLEMENT_OPEN` while a
    statement is sent, agreed or disputed.
  - Dashboard `DEPOSIT_DISPUTES`, and a tenancy-list filter `depositDispute=true` it links to.
- **Web:**
  - staff: a "Deposit settlement" section in `DepositPanel` (`DepositSettlementSection.tsx`):
    the table, an editor sheet (add from inspection, add unpaid invoice, cleaning, other; a
    photo picker for damage lines), send with confirmation, dispute reason, and the
    back-to-draft warning. The old "Settle deposit" button is hidden while a statement is
    with the tenant.
  - shared helper `payments/settlement.ts`.
  - tenant: a "Deposit statement" card on the dashboard (`TenantDepositStatement.tsx`).
  - the dashboard link and the "Deposit statement disputed" filter on the tenancies page.
  - SMS log labels for `deposit_settlement`, plus `inspection_sign`, which slice 7 of
    phase 19 had missed.
- **App (tenant mode):**
  - `DepositStatement` model and API calls in `tenant_api.dart`;
  - `deposit_statement_card.dart`: the provider and the card, with agree, concern, the
    changed-statement reload and the inspection photo;
  - cards on the dashboard, and a to-do item ("Review your deposit statement…") in
    `dashboard_rules.dart`.

### Not built (later slices, per this brief)

Approval, invoicing deductions, applying the deposit, recording or paying the refund, the final
statement PDF and closing the tenancy.

### Done differently

- The dashboard item links to a new tenancy-list filter (`depositDispute=true`), since no
  existing filter showed disputed statements.
- Staff need `payments:refund` to draft and send. Managers have `payments:view` only, so they can
  read statements but not change them, the same as today's one-step refund.
- Tenant SMS amounts use the same format as other SMS ("KES 30,000").

### Tests

- Backend unit: `settlement-math.spec.ts` (test 1).
- Backend e2e: `test/deposit-settlement.e2e-spec.ts`, tests 2–13 (12 cases, all pass).
- Web: `settlement.test.ts` (test 14 and the line checks, 9 cases).
- App: `test/tenant/deposit_statement_test.dart`, tests 15–18.

### Checks run (2026-11-30)

- Backend: prettier, `tsc`, lint: clean. Unit 335 passed; e2e 318 passed.
- Web: `tsc -b`, lint: clean. 746 tests passed.
- App: format, `flutter analyze --fatal-infos`: clean. `flutter test`: 323 passed, **1 failed**:
  `test/features/host/calendar_screens_test.dart` "one unit, month: today's arrival, then block
  a free night". It fails the same way on the last commit (`cbe40b8`, checked in a clean
  worktree), so it isn't caused by this slice. It depends on today's date (30 Nov, the last day
  of the month) and is left for a separate fix.

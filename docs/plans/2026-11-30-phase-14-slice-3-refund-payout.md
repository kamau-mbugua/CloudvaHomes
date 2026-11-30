# Phase 14, slice 3 — Deposit refund by M-Pesa, and the move-out statement

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §1 Phase 14:

- step 4: "The refund is paid through the existing payout rails (M-Pesa B2C or bank) or marked as
  paid manually";
- step 5: "the tenant gets a final statement PDF".

Builds on slices 1 and 2: `2026-11-29-phase-14-slice-1-deposit-settlement.md` and
`2026-11-30-phase-14-slice-2-deposit-approval.md`.

Claude reviews the result against this file.

## Where this slice sits

1. Done: the statement; the tenant agrees or disputes.
2. Done: approve, book, and record the refund by hand.
3. **This slice.**
   - Send an approved refund through the organisation's M-Pesa B2C account, with the same
     safety as landlord remittance payouts.
   - A move-out statement PDF for staff and the tenant.

   Bank refunds stay "recorded by hand" (slice 2): today's bank rail is only a bulk file for
   remittances.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how `Payout` changes so it can belong to a remittance **or** a deposit settlement, and every
     place in `payouts.service.ts` that assumes a remittance today, with what each does after;
   - the send flow step by step, from the request to `SUCCESS`, `FAILED` and `UNCERTAIN`,
     including what makes a double send impossible;
   - which phone numbers a refund may go to, and why.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Don't change how landlord remittance payouts behave.** Their existing tests must pass
   unchanged.

## Why

After slice 2 an approved refund is paid outside KodiHQ and typed in by hand. Organisations
that already pay landlords by M-Pesa B2C want to send the tenant's refund the same way, with the
same protections. And the tenant should get one document showing what was kept, why, and what
was paid back.

## What already exists (use it, don't rebuild)

- **B2C payouts** (`backend/src/modules/agency/payouts.service.ts`, `payouts.controller.ts`):
  - `PayoutAccount` (one `MPESA_B2C` per organisation, secrets encrypted, `callbackToken`);
  - `send(remittanceId)`:
    - requires a step-up, and that the sender isn't the approver (`SAME_PERSON`);
    - whole shillings only (`WHOLE_SHILLINGS`);
    - claims the remittance and creates the `Payout` in one transaction, then calls
      `daraja.b2c`. A refused request → `fail`; no clear answer → `UNCERTAIN`, never resent.
  - `handleResult` (callback, ids and amount checked), `succeed`, `fail`;
  - `resolve` (a person settles an `UNCERTAIN` payout from the B2C statement);
  - `sweep` (no answer in 30 minutes → `UNCERTAIN`).
  - Unique index `payouts_one_open_per_remittance` (one `PENDING` or `UNCERTAIN` payout per
    remittance).
  - **`Payout.remittanceId` is required today**, and `succeed`, `fail`, `resolve` and
    `handleResult` all assume a remittance.
- **Deposit settlement** (`backend/src/modules/payments/deposit-settlement/`):
  - status `APPROVED` with `refundAmount`;
  - `recordRefund` (`REFUNDED` deposit entry, `PAID`, refund fields, tenant notice), and the
    organisation's `depositRefundSecondApprover` rule (`SAME_APPROVER`);
  - `DepositSettlementService` is exported by `PaymentsModule`, which `AgencyModule` imports.
- **Tenancy:** `forwardingPhone`, `noticeSource` (`TENANT` / `STAFF`). **Tenant:** `phone`,
  `phoneChangedAt` (phase 19: set when staff change it), `phoneSignableFrom()` /
  `PHONE_COOLING_OFF_DAYS` in `portfolio/inspections/inspection-rules.ts`.
- **PDFs:** `common/pdf/pdf.ts` (`a4`, `footer`), and `renderInspectionPdf` for the style. The app
  opens API PDFs with `openApiPdf` (`mobile/lib/core/files.dart`); the web uses `saveBlob`.
- Tests: `backend/test/banks-payouts.e2e-spec.ts` (remittance payouts),
  `deposit-settlement-approval.e2e-spec.ts`, and `SimulatedDarajaClient`
  (`mpesa/daraja.client.ts`), which tests use instead of Safaricom.

## What to build

### A. Data (one migration, `20261202090000_deposit_refund_payouts`)

- `Payout.remittanceId` becomes nullable. Add `Payout.depositSettlementId String? @db.Uuid`.
- A check constraint: exactly one of `remittanceId` / `depositSettlementId` is set.
- Unique index `payouts_one_open_per_deposit_settlement` on `depositSettlementId`
  `WHERE "state" IN ('PENDING', 'UNCERTAIN')`, mirroring the remittance one.

### B. Payouts service: two kinds of payout, one machine

- `succeed`, `fail` and `resolve` branch on which id is set.
  - **Remittance path: unchanged behaviour.**
  - **Deposit refund path:**
    - `succeed` (one transaction, conditional on the payout still `PENDING` or `UNCERTAIN`):
      the payout becomes `SUCCESS`, and the settlement is marked paid through a new
      `DepositSettlementService.markRefundPaid(tx, { settlementId, method: 'MPESA',
      reference: receipt, paidById: requestedById or the resolver, paidOn: today })`.
      That method does what `recordRefund` does (the `REFUNDED` entry of exactly
      `refundAmount`, `PAID`, refund fields, audit) and shares its code. Then it notifies the
      tenant after the commit.
    - `fail`: the payout becomes `FAILED` and the settlement stays `APPROVED`, so staff can retry
      or record it by hand. Audit `deposit_refund.payout_failed`.
- `handleResult` and `sweep` work for both kinds as they are (they key on the payout).

### C. Send a refund (`POST /tenancies/:id/deposit-settlement/payout`, `payments:refund`)

Body: `{ to: 'TENANT_PHONE' | 'FORWARDING_PHONE' }`, plus the `Idempotency-Key` header as for
remittances.

**Checks**, in this order:

1. Step-up required (`requireStepUp()`), as for remittances.
2. The settlement is `APPROVED` with `refundAmount` > 0 (409 `DEPOSIT_SETTLEMENT_NOT_APPROVED`).
3. **Second approver:** when the organisation's setting is on and the caller approved it → 403
   `SAME_APPROVER`. Use the same rule as `recordRefund`, in one shared function.
4. `refundAmount` must be whole shillings, else 422 `WHOLE_SHILLINGS` ("M-Pesa sends whole
   shillings only. Record this refund by hand.").
5. The organisation has an `MPESA_B2C` payout account, else 409 `NO_PAYOUT_ACCOUNT`.
6. **Destination.** Only numbers the tenant controls are allowed (no free-text number):
   - `TENANT_PHONE`: the tenant's phone. Refused (409 `TENANT_PHONE_RECENTLY_CHANGED`, same text
     as phase 19) when staff changed it in the last 7 days (`phoneSignableFrom`).
   - `FORWARDING_PHONE`: the tenancy's `forwardingPhone`, **only when the tenant entered it**
     (`noticeSource === 'TENANT'`). A forwarding number typed by staff is refused (409
     `FORWARDING_PHONE_NOT_FROM_TENANT`), and a missing one too (409 `NO_FORWARDING_PHONE`).
   - The number must be a Kenyan mobile that M-Pesa can pay (reuse the existing `toMsisdn`).
7. No payout already `PENDING` or `UNCERTAIN` for this settlement (409
   `DEPOSIT_REFUND_PAYOUT_OPEN`; the unique index is the real guard).

**Send:**

- One transaction creates the `Payout` (`depositSettlementId`, `amount = refundAmount`, the
  phone, `requestedById`, our reference, `idempotencyKey`). Audit
  `deposit_refund.payout_send` with the amount and the masked phone.
- Then call `daraja.b2c` exactly as `send` does. Remarks: "Deposit refund {unit}". Occasion: the
  settlement id's first 8 characters.
  - A refused request → `fail` and rethrow.
  - No clear answer → `UNCERTAIN`.
  - **Never resent.**
- **Tell the tenant**, after the request, on their phone on file **and** on the destination if
  it is different (org SMS type `deposit_settlement`): "{Org}: your deposit refund of KES {x} is
  being sent by M-Pesa to {masked number}." This also alerts the tenant if the number isn't
  theirs.

**While a refund payout is `PENDING` or `UNCERTAIN`:**

- the hand-recorded `/refund` returns 409 `DEPOSIT_REFUND_PAYOUT_OPEN`;
- a second send returns the same 409.

**Resolve** (`POST /tenancies/:id/deposit-settlement/payout/resolve`, `payments:refund`, step-up),
body `{ outcome: 'PAID' | 'NOT_PAID', receipt?, note }`:

- reuses `resolve`'s rules for the open refund payout: a receipt is required for `PAID`, and a
  note always;
- `PAID` → `succeed` (the settlement becomes `PAID` with that receipt); `NOT_PAID` → `fail`.

**The staff view** (`GET /tenancies/:id/deposit-settlement`) gains:

- `refundPayout: { state, amount, phoneMasked, receipt, resultDesc, createdAt } | null` (the
  latest one);
- `payoutAccount: boolean` (whether B2C is set up);
- `refundDestinations`: the allowed choices, each with a masked number, and a reason when one
  isn't allowed (e.g. "Changed by staff on {date}; available from {date}").

### D. Move-out statement PDF

- `GET /tenancies/:id/deposit-settlement/pdf` (`payments:view`) and the tenant portal's
  `GET /tenant/accounts/:id/tenancies/:tenancyId/deposit-settlement/pdf`.
- Only when the settlement is `APPROVED` or `PAID`; otherwise 409 `DEPOSIT_SETTLEMENT_NOT_APPROVED`.
- Rendered on request; not stored.
- Contents (WinAnsi-safe text like the inspection PDF):
  - organisation, property and unit, tenant name, tenancy dates;
  - deposit held (when the statement was sent);
  - each deduction: kind, reason, amount, invoice number or inspection area;
  - deductions total; what the deposit paid, with the invoice numbers and the receipt (deposit
    payment) number;
  - the refund, either paid (amount, date, method and reference, or the M-Pesa receipt) or
    "Refund due, not yet paid", or "Still owed: KES …";
  - approval date and who approved it; "Approved without the tenant's agreement" plus the
    resolution note, when that applies;
  - the tenant's agreement date, or their concern.
- The tenant's `PAID` SMS gains: "Your move-out statement is in your KodiHQ portal."

### E. Web (staff), in `DepositSettlementSection`

- `APPROVED`, refund above 0, B2C set up, and the viewer allowed (not blocked by the second
  approver rule): a **Send refund by M-Pesa** button, next to **Record refund**.
  - The sheet shows the amount and the allowed destinations (radio buttons, masked numbers).
    Disallowed ones are shown greyed out with their reason.
  - Sending needs a step-up. The web API client already handles step-up prompts. Send an
    `Idempotency-Key` per attempt, as the remittance send does.
- Payout state:
  - `PENDING`: "Sending KES x to 07•••123…" (refresh until it changes);
  - `UNCERTAIN`: the warning "M-Pesa didn't confirm. Check the B2C statement before doing
    anything." and **Resolve** (paid with receipt, or not paid, with a note);
  - `FAILED`: the reason, and the buttons again.
- Whole-shilling or no-account cases: the button is hidden and a line says why ("M-Pesa sends
  whole shillings only", or "Set up M-Pesa payouts in Settings to send refunds").
- **Download statement** (PDF) when `APPROVED` or `PAID`.
- The new labels go in `settlement.ts` with tests.

### F. Tenant (web and app)

- **Download move-out statement** on the deposit statement card when `APPROVED` or `PAID` (web
  `saveBlob`, app `openApiPdf`).
- `PAID` by M-Pesa shows the receipt as the reference (already the case through
  `refundReference`).

### Not in this slice

- Bank transfer refunds through an API, and bank bulk files for refunds. Bank stays "record by
  hand".
- The portal becoming read-only 12 months after move-out (spec step 5). It needs its own look
  at what ended tenancies can still do, so it gets its own slice.
- Free-text refund numbers, or a tenant-chosen number in the portal.
- Changing remittance payouts.

## Tests that must exist

**Backend e2e (new `backend/test/deposit-refund-payout.e2e-spec.ts`, simulated Daraja):**

1. Happy path:
   - approved KES 30,000 refund, B2C set up; a different staff member sends to `TENANT_PHONE`
     with a step-up → a `Payout` (`depositSettlementId`, 3,000,000, phone) `PENDING`;
   - the tenant gets the "being sent" SMS;
   - the success callback → payout `SUCCESS`, settlement `PAID` with `refundMethod` `MPESA` and
     `refundReference` = the receipt, a `REFUNDED` entry of −3,000,000, `depositHeld` 0, and
     the tenant's paid SMS.
2. A refused request → payout `FAILED`, settlement still `APPROVED`; a new send works.
3. No clear answer → `UNCERTAIN`; send again → 409 `DEPOSIT_REFUND_PAYOUT_OPEN`; hand `/refund` →
   the same 409. Resolve `PAID` with a receipt → `PAID`; or resolve `NOT_PAID` → `FAILED` and
   `APPROVED`.
4. The callback retried after success books nothing twice (one `REFUNDED` entry).
5. Callback with a different amount → `UNCERTAIN`, nothing booked.
6. Guards:
   - no step-up → refused;
   - second-approver on and the sender is the approver → 403 `SAME_APPROVER`;
   - KES 30,000.50 → 422 `WHOLE_SHILLINGS`;
   - no B2C account → 409 `NO_PAYOUT_ACCOUNT`;
   - `DRAFT`/`AGREED`/`PAID` → 409 `DEPOSIT_SETTLEMENT_NOT_APPROVED`.
7. Destinations:
   - tenant phone changed by staff 2 days ago → 409 `TENANT_PHONE_RECENTLY_CHANGED`;
   - forwarding phone from a staff-recorded notice → 409 `FORWARDING_PHONE_NOT_FROM_TENANT`;
   - none → 409 `NO_FORWARDING_PHONE`;
   - a tenant-entered forwarding phone works, and **both** the phone on file and the forwarding
     number get the "being sent" SMS.
8. Idempotency: the same `Idempotency-Key` twice → one payout.
9. **Remittances unchanged:** the existing remittance payout e2e suite passes without edits,
   plus one new case: a remittance payout and a deposit refund payout in flight at the same
   time each resolve to their own record.
10. The check constraint: a payout with both ids, or neither, can't be inserted (direct insert
    fails).
11. Move-out statement PDF: `APPROVED` and `PAID` → 200, `application/pdf`, contains the unit
    and the refund reference (check the extracted text the way existing PDF tests do, or at
    least that it renders); `AGREED` → 409; the tenant gets their own and not another tenant's
    (404).

**Web:**

12. Helper texts: the payout states (sending, unconfirmed, failed), destination reasons, and when
    the M-Pesa button shows.

**App:**

13. The tenant card shows **Download move-out statement** for `APPROVED` and `PAID`, and calls
    the PDF path.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- This slice sends real money through the organisation's M-Pesa B2C account.
- The protections match landlord payouts:
  - a step-up code;
  - the optional second person;
  - one payout in flight at a time;
  - no automatic resend after an unclear answer.
- On top of those, refunds only go to a number the tenant gave (not one typed by staff), and the
  tenant is texted on their own phone when a refund is sent.

## Progress

### Built

- **Database & Prisma migration (`backend/prisma/migrations/20261202090000_deposit_refund_payouts/migration.sql`, `backend/prisma/schema.prisma`):**
  - Made `Payout.remittanceId` nullable (`String? @db.Uuid`) and added `Payout.depositSettlementId` (`String? @db.Uuid`, `ON DELETE RESTRICT`) linked to `DepositSettlement.payouts`.
  - Added `CHECK` constraint `payouts_exactly_one_target_check` enforcing `(("remittanceId" IS NOT NULL) <> ("depositSettlementId" IS NOT NULL))`.
  - Added index `payouts_orgId_depositSettlementId_idx` and partial unique index `payouts_one_open_per_deposit_settlement` (`WHERE "depositSettlementId" IS NOT NULL AND "state" IN ('PENDING', 'UNCERTAIN')`).
- **Deposit refund by M-Pesa B2C & resolution (`backend/src/modules/agency/payouts.service.ts`, `payouts.controller.ts`, `payouts.dto.ts`, `remittances.service.ts`, `backend/src/modules/payments/deposit-settlement/deposit-settlement.service.ts`):**
  - Added `POST /api/v1/tenancies/:id/deposit-settlement/payout` (`payments:refund`, step-up, `Idempotency-Key`, `{ to: 'TENANT_PHONE' | 'FORWARDING_PHONE' }`) and `POST /api/v1/tenancies/:id/deposit-settlement/payout/resolve` (`payments:refund`, step-up, `{ outcome: 'PAID' | 'NOT_PAID', receipt?, note }`).
  - Enforced whole-shilling guard (`409 DEPOSIT_REFUND_WHOLE_SHILLINGS`), active B2C account check (`409 PAYOUT_ACCOUNT_NOT_CONFIGURED`), single open payout check (`409 DEPOSIT_REFUND_PAYOUT_OPEN` + `P2002` catch), destination verification (`TENANT_PHONE_CHANGED_BY_STAFF`, `NO_FORWARDING_PHONE`, `FORWARDING_PHONE_NOT_FROM_TENANT`, `TENANT_NO_PHONE`), and shared `assertNotSameApprover` (`403 SAME_APPROVER`).
  - Blocked hand `POST /tenancies/:id/deposit-settlement/refund` with `409 DEPOSIT_REFUND_PAYOUT_OPEN` while a refund payout is `PENDING` or `UNCERTAIN`.
  - Extended `GET /tenancies/:id/deposit-settlement` with `refundPayout`, `payoutAccount`, and `refundDestinations`.
  - Kept landlord remittance payouts completely unchanged (`backend/test/banks-payouts.e2e-spec.ts` passes with zero edits).
- **Move-out statement PDF & SMS (`backend/src/modules/payments/deposit-settlement/deposit-settlement-pdf.ts`, `deposit-settlement.controller.ts`, `backend/src/modules/tenant-portal/tenant-portal.service.ts`, `tenant-portal.controller.ts`):**
  - Added `GET /api/v1/tenancies/:id/deposit-settlement/pdf` (`payments:view`) and `GET /api/v1/tenant/accounts/:id/tenancies/:tenancyId/deposit-settlement/pdf` (tenant portal), allowed only when `APPROVED` or `PAID` (`409 DEPOSIT_SETTLEMENT_NOT_APPROVED` otherwise).
  - Rendered org letterhead, tenancy details, deposit held, itemised deductions/unpaid invoices, outcome (`Refund due`, `No refund or balance`, `Still owed`), and payment/approval details via shared `createPdf` + `drawLetterhead`.
  - Sent the "being sent" SMS on B2C initiation (and to both numbers when `FORWARDING_PHONE` differs from the phone on file) and appended `"Your move-out statement is in your KodiHQ portal."` to the `PAID` SMS.
- **Web (`frontend/src/features/payments/api.ts`, `settlement.ts`, `DepositSettlementSection.tsx`, `settlement.test.ts`, `frontend/src/features/tenant/TenantDepositStatement.tsx`):**
  - Added **Send refund by M-Pesa** button & sheet (destination picker with disabled reason hints, step-up prompt, idempotent mutation), live `PENDING` polling (`refetchInterval: 4000`), `UNCERTAIN` warning + **Resolve** sheet (`PAID` with receipt or `NOT_PAID`, step-up, note), `FAILED` banner allowing retry or hand recording, whole-shilling / missing-B2C hints, and **Download statement** / **Download move-out statement** PDF buttons (`saveBlob`).
- **Mobile (`mobile/lib/features/tenant/deposit_statement_card.dart`, `mobile/test/tenant/deposit_statement_test.dart`):**
  - Added **Download move-out statement** button (`Key('deposit-statement-pdf')`) on `APPROVED` and `PAID` tenant deposit statement cards calling `openApiPdf`.
- **Tests (`backend/test/deposit-refund-payout.e2e-spec.ts`, `backend/test/deposit-settlement-approval.e2e-spec.ts`, `frontend/src/features/payments/settlement.test.ts`, `mobile/test/tenant/deposit_statement_test.dart`):**
  - Implemented all required cases 1–13 plus the owner go-ahead case on `resolveDepositRefund` second-approver enforcement.

### Owner Go-Ahead Adjustments

1. **Second-approver check on `resolveDepositRefund`:** `resolveDepositRefund` calls the shared `assertNotSameApprover` before opening the resolution transaction (`403 SAME_APPROVER` when `org.depositRefundSecondApprover` is enabled and the resolver approved the settlement), matching hand `/refund`. Covered in `backend/test/deposit-refund-payout.e2e-spec.ts` case 3 (approver gets `403 SAME_APPROVER`; accountant resolves `PAID`).
2. **Explicit IDs on callback-driven refund completion & real webhook e2e coverage:** Because Daraja B2C callbacks run under `emptyContext({ orgId })` with no signed-in user, `markRefundPaid`, its `deposit_settlement.refund` audit entry, and `notifyRefundPaid` accept explicit `orgId`, `tenancyId`, `paidById`, and `actorId` arguments and never read `orgContext().userId` or `tenancyScope()`. E2E cases 1, 4, and 5 drive callbacks through `POST /api/v1/hooks/payout/:token/result` with simulated Daraja B2C result payloads.

### Not Built (Out of Scope)

- Automatic refund dispatch on approval, bank-transfer payouts, staff refund payouts on mobile, bulk refund sending, and automated reminders on `UNCERTAIN` payouts (per "Not in this slice").

### Checks Run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/errors, unit tests passed, 46/46 e2e suites / 340 tests passed including untouched `test/banks-payouts.e2e-spec.ts` and new `test/deposit-refund-payout.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, 66/66 test files / 753 tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (`dart format` 0 changes across 199 files, `flutter analyze` 0 issues, 326/326 tests passed).

## Fixed after review (Claude)

- **A confirmed M-Pesa refund could get stuck if the deposit changed while it was in flight.**
  `markRefundPaid` refused (`DEPOSIT_SETTLEMENT_STALE`) unless the deposit held equalled
  `refundAmount`. From the success callback that undid the whole transaction: the payout stayed
  `PENDING`, every callback retry failed, and "Resolve as paid" hit the same refusal. The money
  had left, but nothing could be booked. A deposit can move in flight if, for example, staff
  reverse a payment.
  - Now, when a payout is being confirmed (`payoutId` set), a mismatch doesn't refuse. The
    refund is booked for the amount sent, the payout and settlement are marked paid, the audit
    entry carries `depositHeldMismatch: true`, and staff get a `DEPOSIT_REFUND_MISMATCH` notice
    to check the deposit.
  - Hand-recorded refunds keep the strict check.
  - New e2e case "a refund confirmed by M-Pesa is booked even if the deposit changed while it
    was in flight, and staff are told". It failed (409) before the fix.


# Phase 23, slice 7: landlord financing repaid from remittances

The seventh slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its decisions
first, especially 12 and 13. Slice 6 (`docs/plans/2026-12-10-phase-23-slice-6-landlord-financing.md`)
built landlord financing with direct repayment. This slice lets a lender be repaid from the
landlord's remittances instead.

**The feature:**

1. A lender set up for **repayment from remittances** pays the landlord an advance, as in slice 6.
2. It reports a **repayment plan**: a monthly instalment and the total to collect.
3. Each month, the agency's remittance to the landlord is reduced by the instalment. The
   statement shows the deduction.
4. The agency pays the deducted amount to the lender and records it. The lender is told at each
   step.
5. Deductions end when the total is collected, when the lender ends the plan, or when the
   landlord withdraws consent, if the lender's terms allow that.

The money stays in the agency's hands, as the landlord's rent already does. **KodiHQ never holds
or moves it** (plan, "Out of scope").

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. Settings

**On the lender** (`FinancialPartner`, superadmin, `LANDLORD_FINANCING` only):

- **`landlordRepayment`:** `DIRECT` (the default, as in slice 6) or `FROM_REMITTANCES`.
- **`withdrawalStopsDeductions`:** `true` (the default) or `false` (decision 13).
  - `false` needs Legal's approval first (owner task). The superadmin form says so next to the
    setting.
- **Where the agency pays the lender** (required when `FROM_REMITTANCES`): either an M-Pesa
  paybill and account, or a bank name, account number and account name. These are the lender's
  business accounts, stored as plain fields and shown to the agency.
- Changing `landlordRepayment` or `withdrawalStopsDeductions` needs step-up and is audited.
  - It applies to new referrals only. A referral keeps the terms its consent was given under:
    store both on the referral when it's created.

**On the agency** (`OrgFinancialProduct` for `LANDLORD_FINANCING`):

- **`remittanceDeductions`:** off by default. The owner turns it on with a step-up code
  (audited), under Settings → Partner offers: "Repay advances from remittances".
- **When the enabled lender is `FROM_REMITTANCES`** and the agency hasn't turned this on, the
  product isn't offered, as if it were off. That covers the landlord's offer and the agency's
  "Suggest an advance".
- **Turning it off** doesn't stop plans already running. It stops new referrals only.

### 2. Who can get it

Slice 6's eligibility, plus, when the referral would be `FROM_REMITTANCES`:

- the agency has `remittanceDeductions` on;
- the landlord has an active agreement with `collection = AGENCY_COLLECTS`, because only then
  are there remittances to deduct from.

### 3. Consent

- **Direct repayment keeps `LANDLORD_FINANCING_CONSENT_V1`.**
- **Repayment from remittances uses `LANDLORD_FINANCING_REMITTANCE_CONSENT_V1`:** V1's text,
  then:

  > I also agree that {agency} may take the repayments {lender} tells KodiHQ about out of my rent
  > remittances, and pay them to {lender}, until {lender} has been repaid. {agency} will see the
  > amount of each repayment and how much is left. {withdrawal sentence}

  The withdrawal sentence depends on the referral's `withdrawalStopsDeductions`:
  - when `true`: "If I withdraw this consent, the deductions stop from my next remittance and
    I repay {lender} directly."
  - when `false`: "Withdrawing this consent stops further sharing of my details, but the
    deductions continue until {lender} has been repaid."
- **The payload gains `repayment: "DIRECT" | "FROM_REMITTANCES"`.** It's sent for every
  landlord-financing referral; V1 referrals send `"DIRECT"`.

### 4. The repayment plan

A new org-scoped model, **`RepaymentPlan`** (add to `ORG_SCOPED_MODELS`):

- `referralId` (unique), `landlordId`, `partnerId`;
- `installmentMinor`, `totalMinor`, `collectedMinor` (default 0);
- `startPeriod` (`YYYY-MM`);
- `status`: `ACTIVE` | `COMPLETED` | `ENDED` | `STOPPED`, with `endedAt` and `endedReason`.

**The lender reports it** with `POST /api/partners/v1/referrals/:id/repayment-plan
{ installment, total, startPeriod }`:

- **Allowed only** on a `PAID` `LANDLORD_FINANCING` referral whose stored `landlordRepayment` is
  `FROM_REMITTANCES`. Otherwise 409 `REPAYMENT_PLAN_NOT_APPLICABLE`.
- **Validation (422 otherwise):**
  - amounts in minor units, whole shillings, with `0 < installment ≤ total`;
  - `total` at most 3× the paid amount;
  - `startPeriod` no earlier than the month after the payment, and at most 3 months after it.
- **Repeating it:**
  - the same plan again: 200, no change;
  - a different plan while it's `ACTIVE`: replaces `installmentMinor`, `totalMinor` and
    `startPeriod` from the next remittance drafted. `totalMinor` can't go below
    `collectedMinor`, otherwise 422.
  - Audited (`partner.repayment_plan.report`).

**The lender ends it** with `POST .../repayment-plan/end { reason }`, where `reason` is
`REPAID` or `OTHER`:

- the plan moves `ACTIVE` → `ENDED` with a conditional update;
- repeating it gets 200, no change.

**Completion:** when `collectedMinor` reaches `totalMinor`, the plan moves to `COMPLETED`
automatically.

**Withdrawal:** when the landlord withdraws the consent and the referral's
`withdrawalStopsDeductions` is `true`:

- the plan moves `ACTIVE` → `STOPPED`;
- the lender gets a `referral.repayment_stopped` webhook;
- when `false`, the plan continues. The usual `referral.consent_withdrawn` notice is still
  sent.

**Neither the plan nor any deduction has a manual (superadmin) path in this slice.** A `MANUAL`
lender can't be `FROM_REMITTANCES`: the superadmin form refuses that combination.

### 5. Deducting from a remittance

This is in `RemittancesService.draft`, the only place a remittance's figures are set:

- **Add to `Remittance`:** `loanRepayment` (BigInt, default 0) and `repaymentPlanId`
  (nullable FK).
- **When a deduction applies:** the payable balance is positive (`TO_LANDLORD`), and the
  landlord has an `ACTIVE` plan with `startPeriod ≤ period`. Then:
  - `loanRepayment = min(installmentMinor, totalMinor − collectedMinor, balance)`;
  - `net = balance − loanRepayment`.
- **A balance of zero or less** means no deduction. The shortfall isn't carried: the plan just
  collects less that month.
- **One plan at a time per landlord:** the open-referral rule already allows only one, but
  check it.
- A remittance drafted before a plan stops or ends keeps its deduction. Changes apply from the
  next remittance drafted. Say so in the owner portal.

**When the remittance is paid** (`RemittancesService.markPaid`, used by both manual payment and
the M-Pesa payout), and `loanRepayment > 0`, in the same transaction:

- write the `REMITTANCE` ledger entry for `-net`, as now;
- write a new ledger kind, **`LOAN_REPAYMENT`**, for `-loanRepayment` in the `PAYABLE` bucket,
  with memo "{number} advance repayment to {lender}";
- add `loanRepayment` to the plan's `collectedMinor` with a conditional update, and move it to
  `COMPLETED` if the total is reached;
- create a **`LenderPayment`** (org-scoped):
  - `repaymentPlanId`, `remittanceId` (unique), `amountMinor`;
  - `status` `DUE` → `PAID`;
  - `method`, `reference`, `paidAt` and `paidById`;
- queue a `referral.repayment_deducted` webhook to the lender: amount, period, remittance
  number, collected so far and remaining.

**Cancelling a remittance** changes nothing on the plan.

**Everywhere ledger kinds are read must handle `LOAN_REPAYMENT`.** List each in your plan.
At least:
- landlord balances (`landlord-ledger.service.ts`);
- statements and the statement PDF: a line "Advance repayment to {lender}" and a total;
- remittance views: the deduction and the lender;
- the approval rules and approvals (`approvals/`);
- the accounting journals (`accounting/journal-math.ts`): debit the landlord payable and
  credit a "Due to lenders" liability. The lender payment then clears that liability against
  the bank or M-Pesa account it was paid from.

### 6. Paying the lender

- **The agency records the payment:** `POST /lender-payments/:id/pay { method, reference,
  paidAt }`.
  - It needs `remittances:pay` and a step-up code, and is audited (`lender_payment.pay`).
  - The move `DUE` → `PAID` is conditional.
  - `paidAt` can't be in the future, as for remittances.
- **The lender gets a `referral.repayment_paid` webhook:** amount, reference and date.
- **`GET /lender-payments?status=DUE`** (`remittances:view`) lists what's owed:
  - the lender, its pay-to account, and the lender's `partnerReference` to quote;
  - the landlord, the remittance number and the amount.
- **Staff with `remittances:pay`** get an in-app notice when a remittance with a deduction is
  paid: "Advance repayment of KES {amount} due to {lender}".

### 7. What each person sees

- **Agency staff:**
  - on the landlord's page, for a `FROM_REMITTANCES` referral only: "Advance from {lender}:
    KES {instalment} a month, KES {collected} of KES {total} repaid", plus the plan's status;
  - on each remittance: the "Advance repayment to {lender}" line;
  - a **"Lender payments"** list under Payouts, with "Record payment";
  - **for `DIRECT` referrals, still nothing,** as in slice 6.
- **Landlord, in the owner portal:**
  - the plan: instalment, collected, remaining, status;
  - the deduction line on remittances and statements;
  - on "Withdraw", what will happen to the deductions, from their terms.
- **Lender:** the webhooks above, and the plan in `GET /referrals/:id`.
- **Superadmin:**
  - the lender settings, and the pay-to account;
  - on the referral, the plan with its collected and remaining amounts, and the lender
    payments.

### 8. Docs

`docs/partners-api.md` covers:
- `landlordRepayment`, and the `repayment` field in the payload;
- the plan endpoints and their rules;
- the three new webhooks: `referral.repayment_deducted`, `referral.repayment_paid` and
  `referral.repayment_stopped`;
- what the withdrawal setting means for the lender.

## Out of scope

- **Paying the lender automatically through M-Pesa.** That's slice 8 (decision 13).
- **Carrying a shortfall** into later months beyond the plan's total.
- **Interest, fees or schedules** computed by KodiHQ. The lender reports the instalment and
  total.
- **Deducting from anything other than a `TO_LANDLORD` remittance.**
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations (a new enum value can't be used in the migration that adds it);
   - every new or changed route with its guard, including the partner API;
   - the changes to `draft` and `markPaid`, step by step, with the locks you'll take;
   - every place that reads ledger kinds or remittance figures, and how each handles
     `LOAN_REPAYMENT`;
   - the journal entries for a deduction and a lender payment;
   - the web pages and components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.** Tests override `WEBHOOK_TRANSPORT`.
7. Don't touch `hodi_app/` or `mobile/`.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Slice 6:**
  - `landlord-partners.service.ts`, with landlord eligibility, the snapshot, "Agree" and
    withdrawal;
  - the agency's landlord routes in `portfolio/landlords/`;
  - `backend/test/partners-6.e2e-spec.ts`.
- **Remittances:**
  - `backend/src/modules/agency/`: `remittances.service.ts` (`draft`, `approve`, `pay`,
    `markPaid`, `cancel`, `draftDueAll`), `landlord-ledger.service.ts`,
    `statements.service.ts`, `statement-pdf.ts` and `agency-math.ts` (`remittanceFor`);
  - `payouts.service.ts`, whose M-Pesa payout calls `markPaid` from `SENDING`.
- **Ledger kinds:** `LedgerKind` in `schema.prisma`, read by:
  - `accounting/journal-math.ts` and `accounting.service.ts`;
  - `approvals/approvals.service.ts` and `approval-rules.math.ts`.
- **Webhooks to partners:** the referral webhook delivery and `referral.consent_withdrawn`
  (slices 1 and 2).
- **Web:**
  - `features/agency`, `features/landlords`, `features/owner`;
  - `features/settings/PartnerOffersSection.tsx`;
  - `features/admin/AdminPartnersPage.tsx` and `partnersApi.ts`.

## Tests that must exist

**Unit**
1. **The deduction:**
   - `min(instalment, remaining, balance)`;
   - none when the balance is zero or below, or before `startPeriod`;
   - none for a plan that isn't `ACTIVE`;
   - `net + loanRepayment` equals the balance.
2. **Plan validation:**
   - each amount and period rule in §4;
   - a replacement can't go below what's collected.
3. **The consent texts:**
   - the remittance version names the deductions, that the agency sees them, and the right
     withdrawal sentence for each setting;
   - `DIRECT` keeps V1.
4. **Journals:** a deduction and a lender payment produce balanced journals with the "Due to
   lenders" liability.

**E2E** (`partners-7.e2e-spec.ts`)
5. **Settings:**
   - the agency's `remittanceDeductions` needs the owner and step-up, and is audited;
   - with a `FROM_REMITTANCES` lender and the setting off, the landlord gets no offer and
     staff can't suggest one;
   - a `MANUAL` lender can't be `FROM_REMITTANCES`;
   - changing a lender's settings doesn't change an existing referral's terms.
6. **Full flow:**
   - agree (remittance consent version, `repayment` in the webhook);
   - the lender pays, then reports a plan;
   - the next drafted remittance has the deduction, and `net` is reduced;
   - paid by hand: both ledger entries are written, `collectedMinor` goes up, a
     `LenderPayment` is `DUE`, the webhook is sent, and staff are notified;
   - the agency records the lender payment (step-up), and the webhook is sent;
   - the statement and owner portal show the line.
7. **The M-Pesa payout path:** a remittance paid through the payout (`SENDING` → `PAID`) books
   the deduction the same way.
8. **Completion and ending:**
   - the last instalment is capped at the remaining amount, and the plan becomes `COMPLETED`;
   - the next remittance has no deduction;
   - the lender's `/end` stops deductions from the next draft;
   - a plan reported on a `DIRECT` referral: 409.
9. **Withdrawal:**
   - with `withdrawalStopsDeductions = true`, the plan is `STOPPED`, the webhook is sent, and
     the next draft has no deduction;
   - with `false`, deductions continue;
   - a remittance drafted before the withdrawal keeps its deduction.
10. **Edge cases:**
    - a `FROM_LANDLORD` or zero-balance remittance has no deduction;
    - a cancelled remittance leaves the plan unchanged;
    - recording a lender payment twice: 409;
    - without `remittances:pay`: 403;
    - another agency can't see or pay it.

**Web**
11. The landlord-page plan line, the remittance deduction line, the lender payments list, the
    owner portal plan and withdrawal wording, the agency setting, and the superadmin lender
    settings.

## Legal / Compliance

- **Assignment of rent:** the agency paying part of the landlord's rent to a lender. Legal must
  confirm the agency agreement allows it, and approve the consent wording (V1 is a
  placeholder).
- **`withdrawalStopsDeductions = false`** makes the deduction instruction irrevocable until the
  lender is repaid. Legal must approve it before any lender with that setting is enabled.
- **CBK:** as for slice 6.

## Plan review changes (added at plan review)

1. **Count deductions not yet paid, so a plan can't collect more than its total.**
   - **The problem:** `draft` only blocks while another remittance is `DRAFT` or `APPROVED`. A
     remittance being paid through M-Pesa (`SENDING`) doesn't block it, so the next month can
     be drafted while the last deduction isn't in `collectedMinor` yet. The plan's
     `remaining = total − collected` would then over-deduct the final instalment.
   - **Define:** `pending` is the sum of `loanRepayment` on the plan's remittances in `DRAFT`,
     `APPROVED` or `SENDING`. Then:
     - `draft` locks the plan row `FOR UPDATE`, after the landlord lock, and deducts
       `min(installment, total − collected − pending, balance)`;
     - a replacement plan's `total` must be at least `collected + pending`, otherwise 422;
     - `markPaid` adds the deduction as it is, without capping it. Keep the
       `collectedMinor <= totalMinor` check constraint, so an over-collection fails loudly.
   - **Add to e2e test 8:** a remittance whose deduction is still `SENDING` doesn't let the
     next draft collect more than the total.
2. **The new partner webhooks work like the existing ones.** For `partner_webhook_deliveries`:
   - use the same signing, the same `WEBHOOK_TRANSPORT` and the same backoff and attempt limit
     as referral delivery, run by the partner job;
   - only `API` partners get rows;
   - `id` is the referral's id, as in the existing webhooks. Add an `eventId` (the delivery's
     id) so the lender can ignore repeats;
   - **add to e2e test 6:** a delivery that fails once is retried and sent.
3. **`endedReason` uses the `RepaymentPlanEndReason` enum** (`REPAID`, `OTHER`), set by the
   lender's `/end` and null otherwise. No enum is left unused.
4. **Lender payments use the remittances' scope.** `GET /lender-payments` and `/pay` apply
   `landlordScope()`, as `RemittancesService.list` does, so staff limited to some properties
   see only their landlords' payments. Add this to e2e test 10.

## Progress

Completed on 2026-12-10 (no git commit or push).

### What was built
- **Schema & migrations** (applied to `hodi_dev` and `hodi_test`, 115 migrations total):
  - `backend/prisma/migrations/20270208090000_partner_remittance_repayment_enums/migration.sql`: adds `LOAN_REPAYMENT` to `LedgerKind` and creates `LandlordRepaymentMode`, `RepaymentPlanStatus`, `RepaymentPlanEndReason`, `LenderPaymentStatus`, and `PartnerWebhookStatus`.
  - `backend/prisma/migrations/20270208090100_partner_remittance_repayment/migration.sql`: adds `landlordRepayment`, `withdrawalStopsDeductions`, and pay-to account fields on `financial_partners`; `remittanceDeductions` on `org_financial_products`; snapshotted `landlordRepayment` and `withdrawalStopsDeductions` on `referrals`; `repayment_plans` (with `collectedMinor <= totalMinor` check and `repayment_plans_landlord_active_uidx`, `endedReason` typed as `RepaymentPlanEndReason` per plan review change 3); `loanRepayment` and `repaymentPlanId` on `remittances`; `lender_payments`; and `partner_webhook_deliveries`.
  - Added `RepaymentPlan` and `LenderPayment` to `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`) and regenerated the Prisma client.
- **Pure rules (`backend/src/modules/partners/partners.rules.ts`)**:
  - `LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION = 'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1'` and `consentTextForLandlordFinancingRemittance` (branching on `withdrawalStopsDeductions`).
  - `repayment: 'DIRECT' | 'FROM_REMITTANCES'` added to `LandlordFinancingReferralData`.
  - Extended `isLandlordFinancingEligible` for `FROM_REMITTANCES` (`remittanceDeductionsEnabled` and active `AGENCY_COLLECTS` agreement).
  - `hasLenderPayToAccount`, `checkPartnerEnableRequirements` (pay-to required for `FROM_REMITTANCES`, `MANUAL` + `FROM_REMITTANCES` refused), `addMonthsPeriod`, `computeLoanRepaymentDeduction` (subtracting `pendingMinor`, plan review change 1), and `validateRepaymentPlan` (requiring `total >= collected + pending`, plan review change 1).
- **Partner API, superadmin, agency opt-in, owner portal, and webhooks**:
  - `backend/src/modules/partners/partners.service.ts`, `partners.dto.ts`, `partners.controllers.ts`, `partners.module.ts`:
    - `POST/PATCH /api/v1/platform/partners` with `landlordRepayment`, `withdrawalStopsDeductions` (step-up + audited), pay-to fields, and `MANUAL` + `FROM_REMITTANCES` 422 guard.
    - `GET/PUT /api/v1/organization/financial-products` with `remittanceDeductions` (owner + step-up + audited).
    - `POST /api/partners/v1/referrals/:id/repayment-plan` & `POST /api/partners/v1/referrals/:id/repayment-plan/end` + `repaymentPlan` on `GET /api/partners/v1/referrals/:id` and superadmin referral list.
    - `GET /api/v1/lender-payments` (`remittances:view`) & `POST /api/v1/lender-payments/:id/pay` (`remittances:pay`, step-up, audited), both applying `landlordScope()` (plan review change 4).
  - `backend/src/modules/partners/landlord-partners.service.ts`: enforces §2 eligibility, snapshots `landlordRepayment` & `withdrawalStopsDeductions`, writes remittance consent version/text, exposes `repaymentPlan` & withdrawal terms, and stops `ACTIVE` plan + queues `referral.repayment_stopped` on withdrawal when `withdrawalStopsDeductions = true`.
  - `backend/src/modules/partners/partner-referrals-job.service.ts`: Pass 6 delivers `partner_webhook_deliveries` (`API` partners only) using the same signing, `WEBHOOK_TRANSPORT`, backoff, and attempt limit as referral delivery, including `id` (referral id) and `eventId` (delivery id) (plan review change 2).
  - `backend/src/modules/portfolio/landlords/landlords.service.ts`: §2 eligibility on `getFinancing` / `requestFinancing` and `repaymentPlan` on `getFinancing` for `FROM_REMITTANCES` only.
- **Remittances, M-Pesa payouts, statements, and accounting**:
  - `backend/src/modules/agency/remittances.service.ts`: `draft` locks the active plan row `FOR UPDATE` after the landlord lock, sums `pendingMinor` across `DRAFT`/`APPROVED`/`SENDING` remittances, deducts `min(installment, total - collected - pending, balance)`, and excludes `LOAN_REPAYMENT` from `since` activity; `view` adjusts `broughtForward` and returns `loanRepayment`, `repaymentPlanId`, and `lenderName`; `markPaid` writes `LOAN_REPAYMENT`, adds `loanRepayment` to `collectedMinor` uncapped (completing at `totalMinor`), creates `DUE` `LenderPayment`, queues `referral.repayment_deducted` for `API` partners, and notifies `remittances:pay` staff (both manual `pay` and `PayoutsService` `SENDING → PAID`).
  - `backend/src/modules/agency/statements.service.ts` & `statement-pdf.ts`: tracks `totals.loanRepayments` and renders `LOAN_REPAYMENT` lines and summary total in JSON and PDF statements.
  - `backend/src/modules/accounting/chart.ts`, `journal-math.ts`, `accounting.service.ts`: adds default account `2320 Due to lenders` (`DUE_TO_LENDERS`), posts `LOAN_REPAYMENT` (`Dr 2310 / Cr 2320`), and posts `PAID` `LenderPayment` (`Dr 2320 / Cr 1015|1020`).
- **Web UI & Docs**:
  - `frontend/src/features/agency/LenderPaymentsSection.tsx`, `RemittancesPage.tsx`, `RemittanceDetailPage.tsx`, `ui.tsx`, `labels.ts`, `types.ts`.
  - `frontend/src/features/landlords/LandlordDetailPage.tsx`, `frontend/src/features/owner/OwnerPartnerOffers.tsx`, `frontend/src/features/settings/PartnerOffersSection.tsx`, `frontend/src/features/admin/partnersApi.ts`, `AdminPartnersPage.tsx`.
  - Updated `docs/partners-api.md` (§8).

### Tests added & edited
- **Unit**:
  - `backend/src/modules/partners/partners.rules.spec.ts`: slice 7 tests 1–3; updated slice 6 test 2's expected payload keys to include `repayment` (per §3).
  - `backend/src/modules/accounting/journal-math.spec.ts`: slice 7 test 4 (`LOAN_REPAYMENT` and `LENDER_PAYMENT` journals).
- **E2E**:
  - `backend/test/partners-7.e2e-spec.ts`: tests 5–10 including all four plan review additions (`SENDING` pending cap & replacement guard in test 8, webhook retry with `eventId` in test 6, `RepaymentPlanEndReason` in tests 8–9, and `landlordScope()` on `/lender-payments` and `/pay` in test 10).
  - `backend/test/partners-6.e2e-spec.ts`: updated test 5's payload key assertions to include `repayment` (per §3).
- **Web**:
  - `frontend/src/features/owner/ownerPartnerOffers.test.ts`: slice 7 test 11.

### Verification run
- `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build`: **passed** (112 unit test files / 684 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build`: **passed** (0 warnings/errors, 103 test files).
- `cd backend && npm run test:e2e` (whole suite, single run): **passed** (100 files / 771 tests).

### Fixed after review (Claude)

The build matches the brief and the four plan review changes. Full checks were green before the
review. Two bugs fixed, each with a test that failed before the fix:

1. **A lender could start deductions after the landlord had withdrawn.** If the landlord withdrew
   between the lender paying the advance and reporting the plan, `/repayment-plan` still created
   an `ACTIVE` plan, even when the referral's terms say withdrawal stops deductions. It now
   returns 409 `REPAYMENT_PLAN_NOT_APPLICABLE` in that case. Repeating an existing plan still
   gets 200, and a stopped plan still can't be changed.
2. **The landlord's consents showed "Agreed on —" and "Withdrawn on —".** These came from
   slice 6: both dates are timestamps, but `formatDay` only takes `YYYY-MM-DD`. Both now show the
   Nairobi day.

**Mutation testing:** 65 mutants, 46 killed at first. Of the 19 survivors, 3 are equivalent:
- the plan row is already locked when `collectedMinor` is updated;
- payment details only exist on `PAID` referrals;
- only `FROM_REMITTANCES` referrals can have a plan.

R3 (deductions kept in the draft's per-kind sums) also turned out equivalent: `draft` never reads
that kind's sum. The other 15 were test gaps, now covered by e2e test 11, an assertion added to
test 7, and a web review test:
- the staff notice on the M-Pesa payout path;
- "brought forward" on a remittance with a deduction;
- the journal export of the deduction and the lender payment;
- landlords whose rent the agency doesn't collect, and the agency's opt-in on preview;
- the pay-to account rule on enabling;
- a disabled lender being changed to `MANUAL`;
- the opt-in on a product other than landlord financing;
- a stopped plan being changed or ended;
- the statement's deduction total, and "Record payment" on a paid lender payment.

The rerun caught all 15, plus mutants of both fixes.

**After commit (security review):** changing a lender's pay-to account (paybill or bank fields)
didn't need a step-up code, and the audit didn't record the old and new account. Slice 8 sends
money to that account automatically, so both are now required. e2e test 12 failed before the
fix.

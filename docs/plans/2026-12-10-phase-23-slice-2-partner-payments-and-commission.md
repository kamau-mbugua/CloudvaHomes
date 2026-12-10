# Phase 23, slice 2: partner payments and commission

The second slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its
decisions first, especially decision 9, which the owner changed on 2026-12-10. Slice 1's brief
(`docs/plans/2026-12-10-phase-23-slice-1-partners-and-referrals.md`) and its code
(`backend/src/modules/partners/`) are what this slice builds on.

**The feature:** an approved rent advance gets paid.

1. The referral now tells the partner where to pay: the organisation's paybill or bank
   account for the tenant's home, and the tenant's account number.
2. The partner pays there, like any tenant, so KodiHQ records the money as an ordinary
   payment when it arrives (M-Pesa C2B, a bank notification or statement, or staff recording
   it).
3. The partner reports the payment's reference to KodiHQ. KodiHQ links the referral to the
   tenant's payment with that reference, shows it on the tenant's card, and records the
   commission.
4. The superadmin sees commission by partner and month.

**KodiHQ adds no payment method, journal account or money of its own.** The organisation
sees an ordinary payment and never sees the referral.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. Where to pay (`payTo`)

The referral's data (§5 of slice 1) gains `payTo`, a list built from the organisation's
active payment channels that serve the tenant's home (`propertyIds` empty or containing the
home's property). The same channel filter is used when invoices give payment instructions
(`billing/invoices/invoice-issuer.ts`).

- `MPESA_PAYBILL` with a `shortcode`: `{ kind, paybill: shortcode, account: tenant.code }`.
- `BANK_ACCOUNT` with an `accountNumber`:
  `{ kind, bankName, accountNumber, accountName, reference: tenant.code }`.
- **Never `MPESA_TILL`:** a till payment carries no account number, so it can't be matched
  to the tenant. Never `CASH` or `CHEQUE`.

**Eligibility (§5 of slice 1) gains a condition:** `payTo` is not empty. Without somewhere to
pay, no offer is shown.

**The consent screen lists "Where <lender> pays"** with the actual values. Because the data
sent changes, the consent text becomes `RENT_ADVANCE_CONSENT_V2`. It adds "where
<lender> pays your rent (your landlord's paybill or bank account and your account number)".
Consents already given keep V1. Referrals created before this slice have no `payTo`. There
are no real partners yet, so nothing else is done for them.

### 2. The partner reports its payment

**API:** `POST /api/partners/v1/referrals/:id/payment` with:

```json
{ "amount": 2500000, "reference": "SJR4XK2L9P", "paidAt": "2026-12-10", "commission": 37500 }
```

- `amount` in minor units, above zero. It may not exceed the amount due in the referral's
  data (decrypt `payloadEnc`), or the request is 422.
- `reference`: 6 to 40 characters, letters, digits and `-`. Store it upper-cased, as payments
  store references.
- `paidAt`: a date, not in the future and not before the referral's `createdAt` date
  (Nairobi).
- `commission` is optional, in minor units, from 0 to `amount`. When it is missing, commission
  is `amount × revenueShareBps / 10,000`, rounded half up. `commissionSource` records which
  (`REPORTED` or `REVENUE_SHARE`).

**Rules:**

- Allowed only from `APPROVED`. Any other status is 409 `REFERRAL_NOT_APPROVED`, including a
  referral withdrawn before a decision.
- The referral becomes `PAID`. `PAID` is a new `ReferralStatus`, and a final one: the status
  endpoint can't move it, and withdrawing consent afterwards keeps it, as for `APPROVED`. The
  partner is still told (slice 1, plan review change 2).
- Repeating the same report (same amount and reference) is 200 with no change. A different
  amount or reference after a report is 409 `PAYMENT_ALREADY_REPORTED`. Corrections are out of
  scope.
- `PAID` counts as open: add it to `OPEN_REFERRAL_STATUSES` and to the
  `referrals_tenant_invoice_open_uidx` partial index (a new migration), so no second
  referral is made for the same invoice.
- The tenant gets an in-app notice and a push, not an SMS: "<lender> paid KES X to <org>".

**Manual partners:** the superadmin's referral list gains "Record payment", with the same
fields, rules and result. It needs a step-up code and is audited
(`platform.referral.payment`). It is only for `MANUAL` partners.

**Simulated partners:** the job reports a payment on the run after approval, outside
production only. The reference is `SIM-` plus 8 characters, the amount is the amount due,
and there's no commission. Nothing pays it, so it links only if someone records a payment
with that reference. The simulated partner page shows that reference and says so.

### 3. Linking the payment

The referral stores:

- what was reported: `paymentAmount`, `paymentReference`, `paymentPaidAt`,
  `paymentReportedAt`, `commissionAmount` and `commissionSource`;
- the link: `paymentId` (unique, nullable) and `paymentLinkedAt`.

**A payment links when** all of these hold:

- it belongs to the referral's tenant, in the referral's organisation;
- its `reference` equals `paymentReference`;
- its `amount` equals `paymentAmount`;
- it is not a reversal and has not been reversed;
- no other referral links it.

**When linking happens:**

- **On the report.** The partner often reports after the money has arrived.
- **In the job** (`partner-referrals`, every minute), for `PAID` referrals with no `paymentId`.
  The claim works like slice 1's passes (`FOR UPDATE SKIP LOCKED` with a lease).

**Not linked within 3 days of the report:** the superadmin's list shows "Not received" with
how long it has been waiting. Nothing else happens automatically. A mismatch (a wrong
account, a different amount) needs a person.

**Allocation is unchanged.** The payment is allocated as any payment is (oldest due first for
M-Pesa), and linking never re-allocates it. The tenant's card shows the payment, not the
invoice's status.

**A linked payment that is reversed later:** the link stays, and the superadmin's list shows
"Payment reversed". Undoing commission is out of scope.

### 4. Who sees what

- **The tenant's card:**
  - "<lender> paid KES X on <date>" while unlinked;
  - "Paid by <lender>: receipt <number>" once linked.
- **The organisation** sees the payment like any other: its method, its channel, and the
  reference the partner used. Nothing on the payment, receipt, statement, webhook or public
  API says a partner or referral is involved. Add an e2e check.
- **The partner** (`GET /api/partners/v1/referrals/:id`) also sees what it reported, the
  commission, and `received: true | false`. It never sees the payment's receipt number or
  allocation.
- **The superadmin's referral list** gains:
  - the reported amount, reference and date;
  - received or "Not received" with its age, and "Payment reversed";
  - the commission and its source.

### 5. The commission report

**The superadmin's Partners page gains a "Commission" tab:**
`GET platform/partners/commission?from=YYYY-MM&to=YYYY-MM`, `@PlatformAdminOnly()`.

- It shows one row per partner and month, where the month is that of `paymentPaidAt`
  (Nairobi), for `PAID` referrals.
- Each row shows:
  - the referrals paid;
  - the amount reported;
  - the amount received (linked);
  - the commission, split into reported and from the revenue share.
- It has a CSV download (`?format=csv`), built like the existing CSV exports.
- The range is at most 24 months, or the request is 422.

The organisation never sees commission: it is between KodiHQ and the partner. Invoicing
partners stays outside KodiHQ (plan, out of scope).

### 6. Docs

`docs/partners-api.md` gains:
- `payTo`;
- the payment endpoint;
- the new fields on `GET`;
- "pay into the paybill or bank account in `payTo`, with the account number given, then
  report the M-Pesa code or bank reference".

## Out of scope

- **Correcting or undoing a reported payment,** and undoing commission when a linked payment
  is reversed.
- **Linking a payment that landed on another tenant or with another amount:** the superadmin
  sees "Not received" and handles it outside KodiHQ.
- **Choosing which invoice the money pays:** allocation stays as for any payment.
- **Deposit financing, insurance and landlord financing** (slices 3 to 5).
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - every new or changed route with its guard;
   - the status changes, with what moves each one;
   - exactly how a payment is found and linked, and how two job runs or a report racing the
     job can't link one payment to two referrals or one referral twice;
   - how `payTo` is built, and where the consent screen shows it;
   - the web pages and components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.** Tests override `WEBHOOK_TRANSPORT`, and M-Pesa as the
   M-Pesa e2e tests do.
7. Don't touch `hodi_app/` or `mobile/`.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Slice 1:** `backend/src/modules/partners/`:
  - `partners.rules.ts`: eligibility, the payload builder, status changes and the consent
    text;
  - `tenant-partners.service.ts`: one snapshot builder for the preview and "Agree";
  - `partners.service.ts`: the superadmin, the partner API, and `applyPartnerDecision`, which
    updates only from the status it checked;
  - `partner-referrals-job.service.ts`: the job's passes with leases;
  - `backend/test/partners-1.e2e-spec.ts`.
- **Web:**
  - `features/tenant/PartnerOffers.tsx` (the consent screen and the referral card);
  - `features/admin/AdminPartnersPage.tsx` and `partnersApi.ts`;
  - `features/tenant/SimulatedPartnerPage.tsx`.
- **Payments:**
  - `Payment` (`reference`, `amount`, `reversesId`, the `reversedBy` relation);
  - M-Pesa and bank money-in are matched to tenants by account number
    (`mpesa/inbound.service.ts`, `mpesa/matching.ts`, `banks/`);
  - the M-Pesa e2e tests post C2B confirmations (`backend/test/mpesa.e2e-spec.ts`).
- **Payment instructions:** the channel filter and line format in
  `billing/invoices/invoice-issuer.ts`.
- **CSV exports:** follow an existing report's CSV download.

## Tests that must exist

**Unit**
1. `payTo`:
   - a paybill with the tenant's code;
   - a bank account with the reference;
   - a till, cash or cheque is never included;
   - a channel for another property is left out.
2. Eligibility: an empty `payTo` hides the offer.
3. Status changes:
   - `APPROVED` → `PAID` is allowed;
   - `PAID` can't be moved by any decision;
   - a report from any status other than `APPROVED` is refused.
4. Commission:
   - a reported value is used;
   - the revenue share rounds half up;
   - 0 bps gives 0.
5. The link rule: each condition in §3, alone, stops a payment linking.

**E2E** (`partners-2.e2e-spec.ts`)
6. **The referral and consent:**
   - the referral's data includes `payTo` for the home's channels only;
   - the preview lists it;
   - the consent stores V2;
   - a tenant whose home has only a till sees no offer.
7. **Paid before the report:**
   - a C2B payment to the paybill with the tenant's code arrives;
   - then the partner reports it;
   - the report links it, and the tenant's card shows the receipt number.
8. **Reported before the payment:**
   - the report leaves it unlinked, and the card shows "<lender> paid";
   - the payment arrives;
   - the next job run links it;
   - two job runs at once link it once.
9. **The report's rules:**
   - from `SENT`, `DECLINED` or a withdrawn referral: 409 `REFERRAL_NOT_APPROVED`;
   - more than the amount due: 422;
   - a future date: 422;
   - repeating the report: 200;
   - a different reference: 409 `PAYMENT_ALREADY_REPORTED`;
   - another partner's referral: 404;
   - the status endpoint can't move a `PAID` referral.
10. **No link:**
    - a payment with that reference on another tenant, a different amount, or a reversed
      payment is not linked;
    - one payment never links to two referrals;
    - after 3 days the superadmin's list shows "Not received".
11. **Manual partner:** "Record payment" needs a step-up code, is audited, and links like the
    API.
12. **Commission:**
    - reported and revenue-share commissions;
    - the report by partner and month, and its CSV;
    - more than 24 months: 422;
    - a non-superadmin: 403.
13. **The organisation sees an ordinary payment:**
    - the payment, its receipt, the tenant's statement, the `payment.received` webhook and the
      public API's payment carry nothing about the partner or referral;
    - org staff still can't reach referrals.
14. **After payment:**
    - a second referral for the same invoice is refused;
    - withdrawing consent keeps `PAID` and notifies the partner.
15. **Simulated:** after approval, the next run reports a payment with a `SIM-` reference;
    recording a payment with that reference links it.

**Web**
16. The consent screen lists "Where <lender> pays", and the card shows both paid states.
17. The superadmin's referral row shows payment, "Not received" and commission. "Record
    payment" shows only for manual partners. The Commission tab shows its rows.

## Legal / Compliance

- **The consent text changes (V2)** to include where the partner pays. It is still a
  placeholder for Legal's review (plan, owner tasks).
- **The organisation learns nothing new.** A partner's payment looks like any other payment,
  as when a relative pays a tenant's rent.
- **Commission is between KodiHQ and the partner.** Its terms belong in each partner's
  agreement (plan, owner tasks).

## Plan review changes (added at plan review)

The plan matches the brief: two migrations, because Postgres can't use a new enum value in
the transaction that adds it; the unique `paymentId`; the routes and guards; the leased
linking pass; `payTo` built with the invoice filter; and tests 1 to 17. Build it with these
changes:

1. **The slice 1 web fixes are already in** (commit `e208d5c`): `data.fullName`,
   `/partner-offers/preview`, `/partner-offers/referrals`, and the consent text on screen.
   Don't redo them. The e2e helper is `seedTenantWithUnpaidInvoice`, not
   `setupTenantWithInvoice`. Adding a paybill channel there, and expecting V2 in test 7, is
   right. Slice 1's review tests (14 to 18) use the same helper.
2. **Timestamps follow the schema's convention:** plain `DateTime` (`TIMESTAMP(3)`), as every
   other migration. No migration uses `TIMESTAMPTZ`. `paymentPaidAt` is `@db.Date`, like
   `Payment.receivedAt`.
3. **`APPROVED` → `PAID` is a conditional update** (`WHERE status = 'APPROVED'`), as
   `applyPartnerDecision` does since slice 1's review. If it updates nothing, read the
   referral again and decide on what it is now:
   - a report racing an identical report is the 200 no-op;
   - a report racing a different report is the 409;
   - a report racing an expiry is 409 `REFERRAL_NOT_APPROVED`.
4. **Catch the `paymentId` unique violation outside the transaction.** In Postgres, an error
   aborts the transaction, so a catch inside `$transaction` can't carry on. Let the
   transaction fail, catch the violation around it, and leave the referral unlinked. The
   report still answers 200.
5. **The simulated reference uses the last 8 characters of the referral's id.** Ids are UUID
   v7, so the first 8 are the timestamp and repeat for referrals made within about a minute.
   - The simulated payment pass runs **before** the approval pass in each run, as slice 1
     runs its passes, so the payment is reported on the run after approval, never the same
     run.
   - It uses the same report function as the API, so linking, the notice and commission are
     identical.

## Progress

**Built (2026-12-10):**
- **Schema & migrations:**
  - `20270203090000_partner_referral_paid_status`: added `'PAID'` to `ReferralStatus`.
  - `20270203090100_partner_payments_commission`: added `CommissionSource` (`REPORTED`, `REVENUE_SHARE`), payment/commission/link columns on `referrals` (plain `DateTime` / `TIMESTAMP(3)` and `@db.Date` for `paymentPaidAt` per review change 2), unique FK `referrals.paymentId → payments.id`, recreated `referrals_tenant_invoice_open_uidx` including `'PAID'`, and added linking/commission indexes. Applied to `hodi_dev` and `hodi_test`.
- **Backend (`backend/src/modules/partners/`):**
  - `partners.rules.ts`: bumped consent to `RENT_ADVANCE_CONSENT_V2` with `payTo` wording; added `buildPayTo` (active `MPESA_PAYBILL` and `BANK_ACCOUNT` channels serving the home, never `MPESA_TILL`/`CASH`/`CHEQUE`), `hasPayTo` eligibility check, `PAID` in `OPEN_REFERRAL_STATUSES`, `normalizePaymentReference`, `checkPaymentReportStatus`, `computeCommission` (rounded half up), `isPaymentLinkable`, `simulatedPaymentReference` (last 8 hex chars of UUID per review change 5), and `countMonthsInclusive`.
  - `tenant-partners.service.ts`: loads org channels, builds `payTo` in `buildRentAdvanceSnapshot` and `listOffers`, enforces `payTo.length > 0` for eligibility, and exposes `paymentAmount`, `paymentPaidAt`, `paymentLinkedAt`, and `receiptNumber` on tenant referral cards.
  - `partners.service.ts`:
    - Shared `applyPartnerPayment` used by Partner API (`POST /api/partners/v1/referrals/:id/payment`), superadmin `MANUAL` "Record payment" (`POST /api/v1/platform/partners/referrals/:id/payment`, step-up, audited `platform.referral.payment`), and simulated job pass (review change 5). Uses conditional `UPDATE ... WHERE status = 'APPROVED'` with fresh re-read on race (review change 3), sends in-app + push notice `"<lender> paid KES X to <org>"`.
    - `tryLinkReferralPayment`: locks referral (`FOR UPDATE`) and candidate payment (`FOR UPDATE SKIP LOCKED`), verifies all 5 §3 conditions, catches `paymentId` unique violation **outside** `$transaction` (review change 4) and leaves unlinked while report still returns 200.
    - Updated `GET /api/partners/v1/referrals/:id` with `payment`, `commission`, `received` (never receipt number or allocations) and `GET /api/v1/platform/partners/referrals` with payment details, `paymentReceived`, `paymentReversed`, `notReceivedDays` (≥ 3 days), and commission.
    - Added `GET /api/v1/platform/partners/commission?from=YYYY-MM&to=YYYY-MM&format=json|csv` (max 24 months, UTF-8 BOM CSV via `sendCsv`).
  - `partner-referrals-job.service.ts`: runs simulated payment pass **before** approval pass (review change 5) and adds leased `linkPaidReferrals` pass (`FOR UPDATE SKIP LOCKED` on `paymentLinkLockedUntil`).
- **Frontend (`frontend/src/`):**
  - `features/tenant/PartnerOffers.tsx`: added `"Where <lender> pays"` on consent screen and both `PAID` card states (unlinked `"<lender> paid KES X on <date>"` and linked `"Paid by <lender>: receipt <number>"`), leaving slice 1 web fixes from `e208d5c` intact (review change 1).
  - `features/tenant/SimulatedPartnerPage.tsx`: shows deterministic `SIM-<last 8 chars>` payment reference and explains how recording a payment links it.
  - `features/admin/partnersApi.ts` & `features/admin/AdminPartnersPage.tsx`: added payment/commission columns, `"Not received (N days)"`, `"Payment reversed"`, `MANUAL`+`APPROVED`-only `"Record payment"` modal (step-up), and the **"Commission"** tab with month-range picker and CSV download.
- **Docs:** Updated `docs/partners-api.md` with `payTo`, payment instructions, `POST /api/partners/v1/referrals/:id/payment`, and new `GET` fields.
- **Tests:**
  - Unit (tests 1–5): `backend/src/modules/partners/partners.rules.spec.ts`.
  - E2E (tests 6–15): `backend/test/partners-2.e2e-spec.ts`; updated `seedTenantWithUnpaidInvoice` (added paybill channel) and test 7 (`RENT_ADVANCE_CONSENT_V2`) in `backend/test/partners-1.e2e-spec.ts`.
  - Web (tests 16–17): `frontend/src/features/tenant/partnerOffers.test.ts` and `frontend/src/features/admin/partners.test.ts`.

**Checks run:**
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors; 102 test files passed).
- `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors; 112 unit test files / 661 tests passed).
- `cd backend && npm run test:e2e` — 94/95 files passed (729/730 tests; both `partners-1.e2e-spec.ts` 14/14 and `partners-2.e2e-spec.ts` 10/10 passed). One unrelated random 3-digit property-code collision flake occurred in `test/accounting-5.e2e-spec.ts` (test 8); re-running `test/accounting-5.e2e-spec.ts` passed 10/10.

**Not built / deferred:**
- Nothing from slice 2 was skipped. Corrections/undoing reported payments, undoing commission on reversals, deposit financing/insurance/landlord financing, and Flutter remain out of scope.

### Fixed after review (Claude)

- **The linking pass could starve.** It claimed the 50 oldest unlinked PAID referrals by `paymentReportedAt`, and released each lease straight away when no payment matched. So 50 reports whose money never arrives were claimed again on every run, and newer reports never got a turn. Now a referral that doesn't link is stamped with the run's time in `paymentLinkLockedUntil`, and claims order by that column, never-tried first. Every referral is still retried on every run it fits in the batch, but the least recently tried go first. Test 16 (50 older never-matching reports, then a newer one whose payment arrives) failed before the fix.
- **Moved `raceAgainstRowLock` into `test/helpers.ts`.** Slice 1's tests already had it, and test 17 needs it, so it is shared rather than copied.
- **Tests added for gaps mutation testing found.** These were missing tests, not wrong code:
  - test 17 covers:
    - `paidAt` before the referral was created gives 422;
    - commission above the amount gives 422;
    - an expiry that lands while a report waits on the row lock wins, with 409 `REFERRAL_NOT_APPROVED` and nothing recorded;
    - "Record payment" on an API partner gives 422;
    - "Not received" doesn't show at 2 days;
    - a till-only home gets 409 on the preview and on "Agree", not only on the offer list;
    - the simulated payment pass does nothing in production;
  - test 18: an older payment with the same reference for another tenant, or for another amount, doesn't stop the right payment from linking. Without the SQL filters, `LIMIT 1` would pick the wrong row.
- **Mutation testing:** 30 mutants across the rules, the report and link code, the commission report, the job passes and the tenant card. At first 21 were killed and 9 survived: the conditional APPROVED→PAID update, the paid-before-created check, the commission bound, the SQL tenant and amount filters, manual-only recording, the 3-day threshold, `hasPayTo` on the snapshot, and the production guard on simulated payment. After tests 17–18, all 30 are killed.
- Test 13's webhook check only runs when an outbox event exists. It is left as is, because the webhook body is built from the public payment allowlist (`toPublicPayment`), so partner fields can't reach it.

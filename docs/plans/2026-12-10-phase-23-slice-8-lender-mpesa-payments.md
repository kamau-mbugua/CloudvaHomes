# Phase 23, slice 8: paying lenders automatically through M-Pesa

The eighth and last slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its
decisions first, especially 13. Slice 7
(`docs/plans/2026-12-10-phase-23-slice-7-remittance-repayment.md`) deducts advance repayments
from remittances. The agency then pays the lender itself and records it.

This slice adds the other setting from decision 13. When an agency chooses it, KodiHQ sends each
lender payment to the lender's M-Pesa paybill from the agency's own M-Pesa account, as soon as the
remittance it came from is paid. The money moves between the agency's account and the lender's,
never through KodiHQ, as for the M-Pesa payouts to landlords and vendors that already exist.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. The setting

**On the agency** (`OrgFinancialProduct` for `LANDLORD_FINANCING`): add **`lenderPayments`**,
`RECORDED` (the default, as in slice 7) or `MPESA`.

- **Who changes it:** the owner, with a step-up code. It's audited. In Settings → Partner offers
  it's labelled "Pay lenders automatically by M-Pesa", under "Repay advances from remittances",
  and shown only while that is on.
- **Turning it on needs the agency's M-Pesa payout account** (`PayoutAccount`, kind
  `MPESA_B2C`), otherwise 422 `NO_PAYOUT_ACCOUNT`.
  - The form says the account's shortcode must also be approved by Safaricom for
    business-to-business payments. KodiHQ can't check that in advance. If Safaricom refuses a
    payment, it fails and the agency records it by hand.
- **Turning it off** stops new sends only. A payment already being sent finishes as usual.

### 2. Which lender payments are sent

A lender payment is sent automatically when all of these hold:

- the agency's `lenderPayments` is `MPESA` when the remittance becomes `PAID`;
- the lender has an M-Pesa paybill and account (`paybillShortcode` and `paybillAccount`). A
  bank-only lender is always recorded by hand;
- the amount is whole shillings, because M-Pesa sends whole shillings only. A deduction capped
  at a balance with cents isn't;
- the agency still has its M-Pesa payout account.

**When a condition fails:** the lender payment stays `DUE`, as in slice 7. If the setting is
`MPESA`, staff with `remittances:pay` get a notice: "Pay {lender} KES {amount} by hand:
{reason}".

**Timing:** the send starts after the remittance's payment commits, from both places a
remittance becomes paid:
- recording it paid by hand (`RemittancesService.pay`);
- the M-Pesa payout result (`PayoutsService.succeed`), including a person confirming an
  unconfirmed payout.

**Never inside the transaction:** a failed or slow M-Pesa call must never undo or delay the
remittance.

**No separate approval:** the amount was set when the remittance was drafted, and was part of
what was approved and paid. The person recorded as sending it is whoever paid the remittance,
or the person who started its M-Pesa payout.

### 3. Sending

**The Daraja client** gains `b2b(target, request)`: the business-to-business "BusinessPayBill"
request (`/mpesa/b2b/v1/paymentrequest`):
- `CommandID` is `BusinessPayBill`, and both identifier types are `4`;
- `PartyA` is the agency's shortcode, `PartyB` the lender's paybill, and `AccountReference` the
  lender's paybill account;
- the amount is in whole shillings;
- the initiator and security credential are the payout account's;
- the result and timeout URLs are the payout account's existing ones.

Add it to the simulated client too, posting a result the way Safaricom would. Mark the real
request "Confirm the API version and fields with Safaricom before go-live", as the B2C request
is marked.

**Payouts:**
- **`Payout` gains a nullable `lenderPaymentId`** (FK), and a partial unique index allowing one
  open payout per lender payment, as the remittance, deposit and vendor-bill indexes do.
- **A `Payout` sends either to a phone or to a paybill:** `phone` becomes nullable, and new
  nullable `paybill` and `accountReference` columns are added, with a check constraint that
  exactly one of `phone` and `paybill` is set.
  - Every existing read of `phone` must handle null. List each in your plan.
- **Results:** the existing result URL serves B2B results, since payouts are found by
  `originatorConversationId`. `parseB2cResult` also reads the amount from B2B's `Amount`
  parameter. The receipt is the result's `TransactionID`.

**Lender payment states:** `LenderPaymentStatus` gains `SENDING`, giving
`DUE → SENDING → PAID`, or back to `DUE` if the payout fails.
- **Recording by hand** (`/lender-payments/:id/pay`) is refused while `SENDING`: 409
  `LENDER_PAYMENT_SENDING`.
- **Success** marks the lender payment `PAID`:
  - method `MPESA`, reference the receipt, `paidAt` today (Nairobi);
  - `paidById` set from §2;
  - the same `referral.repayment_paid` webhook as slice 7;
  - the same journal entry, Dr "Due to lenders", Cr the M-Pesa money-out account.
- **A failure, a timeout or no answer** follows the existing payout rules:
  - a refusal → `FAILED`, and the lender payment goes back to `DUE`;
  - a lost connection, a timeout, a different amount, or no answer after 30 minutes →
    `UNCERTAIN`;
  - each notifies staff with `remittances:pay`: "M-Pesa payment to {lender} failed" or
    "… unconfirmed", with the reason.
  - **Never resend automatically.**

### 4. What staff can do

All of these need `remittances:pay` and a step-up code, apply `landlordScope()`, and are
audited:

- **`POST /lender-payments/:id/send`** sends a `DUE` lender payment by M-Pesa. Use it to try
  again after a failure, or for payments that were due before the setting was turned on.
  - The §2 conditions apply, except the setting itself.
  - It accepts `Idempotency-Key`, as `/remittances/:id/send` does.
- **`POST /lender-payments/:id/payout/resolve { outcome, receipt?, note }`** settles an
  `UNCERTAIN` payout after checking the M-Pesa statement, as for remittances:
  - "paid" completes it, with the receipt;
  - "not paid" fails it, and the payment goes back to `DUE`.
- **Recording by hand still works for `DUE` payments.**

### 5. What each person sees

- **Agency staff, in Lender payments:**
  - the status Sending, Unconfirmed or Failed, with the M-Pesa reason;
  - the receipt when paid;
  - "Send by M-Pesa" on `DUE` rows when the lender has a paybill;
  - "Confirm payment" on unconfirmed ones;
  - "Record payment" stays.
- **The lender:** the same `referral.repayment_paid` webhook. Nothing new.
- **Landlords:** nothing new.

### 6. Docs

`docs/partners-api.md`: a short note that lenders paid by the agency through M-Pesa receive the
payment to their paybill account with the referral's agency as the sender. Nothing changes in
the API.

## Out of scope

- **Paying lenders by bank automatically.**
- **Checking with Safaricom** whether a shortcode can make B2B payments before the setting is
  turned on.
- **Grouping several lender payments into one M-Pesa payment.**
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations (a new enum value can't be used in the migration that adds it);
   - every new or changed route with its guard;
   - the send path step by step: where it starts after the remittance is paid, the locks, and
     what happens on each Daraja outcome;
   - every place that reads `Payout.phone`, and how each handles null;
   - the web pages and components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.** Tests use a fake Daraja client and override
   `WEBHOOK_TRANSPORT`.
7. Don't touch `hodi_app/` or `mobile/`.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Payouts:** `backend/src/modules/agency/payouts.service.ts` and `payouts.controller.ts`:
  - `setB2c`;
  - `send` for remittances, `sendDepositRefund` and `sendVendorBill`;
  - `dispatchB2c`, `fail`, `succeed`, `handleResult`, `resolve` and `sweep`.
- **Daraja:** `backend/src/modules/mpesa/daraja.client.ts` (the real and simulated `b2c`) and
  `daraja.ts` (`parseB2cResult`).
- **Slice 7:**
  - `LenderPayment`, plus `listLenderPayments` and `payLenderPayment` in `partners.service.ts`;
  - `RemittancesService.markPaid`, `pay` and `notifyLenderPaymentDue`;
  - `backend/test/partners-7.e2e-spec.ts`, whose `FakeDaraja` and M-Pesa payout set-up test 7
    shows.
- **Web:**
  - `frontend/src/features/agency/LenderPaymentsSection.tsx`;
  - `frontend/src/features/settings/PartnerOffersSection.tsx`;
  - `frontend/src/features/banks/PayoutsPage.tsx` (the payout account).

## Tests that must exist

**Unit**
1. **The B2B request body** has the right command and fields. **The result parser** reads a
   B2B result's receipt and `Amount`.
2. **Whether a lender payment can be sent:** each §2 condition, with the reason given.

**E2E** (`partners-8.e2e-spec.ts`)
3. **The setting:**
   - only the owner can change it, with step-up, and it's audited;
   - turning it on without a payout account: 422;
   - it's refused while "Repay advances from remittances" is off.
4. **Automatic send after a remittance is paid by hand:**
   - the lender payment goes `SENDING`, with a `Payout` to the lender's paybill and account
     for the right amount;
   - the simulated result marks it `PAID` with the receipt, the webhook is sent, and the
     journal books it to M-Pesa;
   - the remittance's own payment is unaffected.
5. **Automatic send after an M-Pesa remittance payout succeeds,** including a person confirming
   an unconfirmed one.
6. **Not sent, and the reason given in the notice:**
   - the setting is off, so nothing is sent and there's no notice;
   - a bank-only lender;
   - an amount with cents;
   - no payout account.
7. **Failures:**
   - Safaricom refuses: `FAILED`, the payment is back to `DUE`, and staff are notified;
   - lost connection: `UNCERTAIN`;
   - no answer after 30 minutes: the sweep makes it `UNCERTAIN`;
   - a result with a different amount: `UNCERTAIN`.
8. **Staff actions:**
   - "send" retries a `DUE` payment, with `Idempotency-Key` and step-up;
   - "resolve" settles an unconfirmed one as paid or not paid;
   - recording by hand while `SENDING`: 409;
   - "send" without `remittances:pay`: 403;
   - another agency or out-of-scope staff: 404;
   - two sends at once create one payout.
9. **Existing payouts still work** with `phone` nullable: a landlord remittance and a vendor
   bill through B2C.

**Web**
10. The setting's wording and when it shows. The lender payment statuses, the reason, and which
    buttons show for each.

## Legal / Compliance

- **Safaricom:** the agency's shortcode needs B2B approval. The agency arranges it; KodiHQ
  doesn't.
- **The consent text and agency agreement** are as for slice 7. Who sends the money changes,
  not where it goes.

## Plan review changes (added at plan review)

1. **Don't reset `lenderPayments` when "Repay advances from remittances" is turned off.**
   - Turning that off stops new referrals only. Running plans keep deducting (slice 7), so their
     lender payments must still be sent the way the owner chose.
   - Turning `MPESA` on still needs `remittanceDeductions` on.
   - The web shows the M-Pesa setting while either setting is on, so the owner can always see
     it and turn it off.
2. **Send one notice per lender payment when the remittance is paid:**
   - **`RECORDED`:** slice 7's "Advance repayment … due" notice only;
   - **`MPESA`, but it can't be sent:** the "Pay {lender} … by hand: {reason}" notice only;
   - **`MPESA` and sending:** no notice at that point. The outcome notices (failed,
     unconfirmed) follow.
3. **The step after payment never fails the remittance.** Wrap all of `afterRemittancePaid` in
   a try/catch that logs the error.
   - If the lender payment is still `DUE` after an unexpected error, send the "by hand" notice.
     The reason is "Couldn't start the M-Pesa payment".
   - A payout left `PENDING` becomes `UNCERTAIN` through the sweep, as now.
4. **Put the §2 conditions in one pure function,** `lenderPaymentSendBlocker(...)`.
   - It returns the reason, or `null` when the payment can be sent.
   - Both the automatic send and `/send` use it (`/send` skips the setting).
   - It's unit test 2, one case per condition.
5. **Missing tests.** Keep your extra `payouts_destination_chk` test, and add these from the
   brief:
   - **e2e test 9:** a landlord remittance and a vendor bill still pay through B2C, with `phone`
     set and `paybill` null;
   - **e2e test 5:** a person confirming an unconfirmed M-Pesa remittance payout as paid
     starts the lender payment send;
   - **e2e test 6:**
     - with the setting off, nothing is sent and there's no "by hand" notice;
     - with no payout account, nothing is sent, and the notice gives the reason;
   - **e2e test 8:**
     - two `/send` calls at once create one payout;
     - `/send` and `/payout/resolve` without `remittances:pay` get 403;
     - another agency gets 404.

## Progress

**Built (2026-12-10):**
- **Schema & migrations:**
  - `20270209090000_partner_lender_mpesa_enums`: added `LenderPaymentMode` (`RECORDED`, `MPESA`) and `SENDING` on `LenderPaymentStatus`.
  - `20270209090100_partner_lender_mpesa`: added `OrgFinancialProduct.lenderPayments` (default `RECORDED`), `Payout.lenderPaymentId` (FK + index + partial unique `payouts_one_open_per_lender_payment`), nullable `Payout.phone`, `Payout.paybill` and `Payout.accountReference`, updated `payouts_exactly_one_target_chk` for all four payout targets, and added `payouts_destination_chk` (`phone` XOR `paybill + accountReference`). Applied to both `hodi_dev` and `hodi_test`.
- **Daraja B2B (`backend/src/modules/mpesa/daraja.client.ts`, `daraja.ts`):**
  - Added `B2bRequest`, `buildB2bRequestBody`, `DarajaClient.b2b`, `HttpDarajaClient.b2b` (`/mpesa/b2b/v1/paymentrequest`, `BusinessPayBill`, with go-live verification comment), and `SimulatedDarajaClient.b2b`.
  - Updated `parseB2cResult` to read `params.TransactionAmount ?? params.Amount` while preserving `TransactionReceipt || TransactionID`.
- **Agency setting & lender payment backend:**
  - `backend/src/modules/partners/partners.rules.ts`: added `lenderPaymentSendBlocker(...)` checking all §2 conditions (setting optional for manual `/send`).
  - `backend/src/modules/partners/partners.service.ts` & `partners.dto.ts`: added `lenderPayments` and `hasPayoutAccount` to `GET/PUT /organization/financial-products` (owner-only, step-up, audited, requires `remittanceDeductions` on and an `MPESA_B2C` `PayoutAccount` else 422 `NO_PAYOUT_ACCOUNT`, and never resets `lenderPayments` when `remittanceDeductions` is turned off); added `SENDING` filter and latest `payout` summary to `GET /lender-payments`; `POST /lender-payments/:id/pay` returns `409 LENDER_PAYMENT_SENDING` while `SENDING`.
  - `backend/src/modules/agency/remittances.service.ts`, `payouts.service.ts`, `agency.module.ts`, and `backend/src/modules/partners/partners.controllers.ts`:
    - Wired post-commit `afterRemittancePaid` from both `RemittancesService.pay` and `PayoutsService.succeed` (remittance M-Pesa callback and manual resolve of `UNCERTAIN`), wrapped in `try/catch` so remittance payment never fails and any unexpected error while still `DUE` sends the "by hand" fallback notice.
    - Enforced one notice per lender payment when its remittance is paid (`RECORDED` → due notice only; `MPESA` blocked → "by hand" notice only; `MPESA` sending → none upfront, outcome notices follow).
    - Added `POST /lender-payments/:id/send` (`remittances:pay`, step-up, `Idempotency-Key`, `landlordScope()`, `FOR UPDATE` row lock) and `POST /lender-payments/:id/payout/resolve` (`remittances:pay`, step-up, `landlordScope()`, `ResolvePayoutDto` with `PAID` / `NOT_PAID`).
    - Extended `PayoutsService` `fail`, `succeed`, `handleResult`, and 30-minute `sweep` for lender-payment B2B payouts, queueing `referral.repayment_paid` webhooks for API partners on confirmation.
  - Handled nullable `Payout.phone` in `remittances.service.ts`, `payouts.service.ts`, `vendor-bills.service.ts` (2 sites), `work-orders.service.ts`, and `deposit-settlement.service.ts`.
- **Web & docs:**
  - `frontend/src/features/settings/PartnerOffersSection.tsx`: added "Pay lenders automatically by M-Pesa" with Safaricom B2B approval note, shown whenever `remittanceDeductions` is on or `lenderPayments === 'MPESA'`.
  - `frontend/src/features/agency/LenderPaymentsSection.tsx`: added `Sending` filter, Sending / Unconfirmed / Failed (+ reason) statuses, "Send by M-Pesa" on `DUE` rows when lender has a paybill, and "Confirm payment" resolve sheet (`PAID` / `NOT_PAID`) on `UNCERTAIN` rows.
  - `docs/partners-api.md`: added automatic M-Pesa lender payments note.
- **Tests:**
  - Backend unit: added slice 8 tests 1 (`daraja.spec.ts`) and 2 (`partners.rules.spec.ts`).
  - Backend E2E: added `backend/test/partners-8.e2e-spec.ts` covering tests 3–9 plus all Plan review change 5 cases and `payouts_destination_chk`.
  - Frontend: added slice 8 test 10 in `frontend/src/features/owner/ownerPartnerOffers.test.ts`.

**Notes / differences:**
- Found two extra `Payout.phone` reads during typecheck (`vendor-bills.service.ts:185` and `work-orders.service.ts:573`) and updated both for null safety.
- Fixed an initial bug caught by `partners-7.e2e-spec.ts` test 7: `afterRemittancePaid` now checks `lenderPayments !== 'MPESA'` before decrypting `payoutAccount.secretsEnc`.
- No existing tests were edited.

**Checks run:**
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` (pass), `npm run lint` (0 warnings, 0 errors), `npm run typecheck` (pass), `npm test` (112 files, 686 tests passed), `npm run build` (pass), `npm run test:e2e` (101 files, 780 tests passed).
- `frontend`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck` (pass), `npm test` (103 files passed), `npm run build` (pass).

### Fixed after review (Claude)

The build matched the brief and the five plan review changes. No behaviour bugs were found.
Mutation testing (46 mutants across the payouts, remittances and partners services, the B2B
result parser and both web components) left 19 survivors. Tests were added that fail on 12 of
them. The rest are noted below.

- **Tests added to `backend/test/partners-8.e2e-spec.ts`:**
  - **Test 3:**
    - with a payout account set up, turning `MPESA` on while deductions are off is refused on
      `lenderPayments`. Before, the only such check ran before the account existed, so the
      account error hid it;
    - `lenderPayments` on another product is refused.
  - **Test 7:**
    - a refusal is audited (`lender_payment.payout_failed`);
    - a refusal on a staff `/send` is returned to them (502), and the payment stays `DUE`;
    - a result with a different amount notifies staff.
  - **Test 8:**
    - send, resolve, failure and paid are each audited;
    - an `Idempotency-Key` reused for another lender payment gets 409
      `IDEMPOTENCY_MISMATCH`;
    - resolving without step-up gets 403;
    - an M-Pesa timeout notifies staff.
  - **New test 10:** an unexpected error while starting the send (payout account secrets that
    can't be decrypted). The remittance stays paid, nothing is sent, the payment stays `DUE`,
    and staff get "Pay … by hand: Couldn’t start the M-Pesa payment" (Plan review change 3).
- **Removed `hasPayoutAccount`** from `GET /organization/financial-products` and the web type.
  The brief didn't ask for it, and nothing used it.
- **Survivors left as they are:**
  - **The fallback notice firing when the payment isn't `DUE`** can't be reached from a test.
    It needs an error after the claim commits, and `dispatchB2b` handles its own errors.
  - **The open-payout count inside the claim** is a second guard. An open payout always means
    `SENDING`, and the partial unique index backs it.
  - **The `SENDING` re-check in `payLenderPayment`'s transaction** only matters in a race. The
    check before the transaction covers the serial case.
  - **Who is recorded when a person confirms an unconfirmed payout** (the person confirming, or
    the person who started it). The code records the person confirming. Both fit §2.
  - **The M-Pesa checkbox's `onChange` value** can't be exercised by the static-render web
    tests.

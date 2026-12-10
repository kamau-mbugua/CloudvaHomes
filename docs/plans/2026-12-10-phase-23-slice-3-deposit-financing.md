# Phase 23, slice 3: deposit financing

The third slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its decisions
first. Slices 1 and 2 (`docs/plans/2026-12-10-phase-23-slice-1-partners-and-referrals.md`,
`docs/plans/2026-12-10-phase-23-slice-2-partner-payments-and-commission.md`) and their code
(`backend/src/modules/partners/`) are what this slice builds on.

**The feature:** a new tenant can ask a licensed lender to pay their deposit.

1. When a tenant moves in (by "Make tenant" from an application, or an ordinary move-in), the
   move-in invoice goes out with the deposit on it, as today.
2. In the tenant portal, the move-in invoice shows "Pay your deposit over time?" when the
   organisation has turned deposit financing on.
3. The tenant agrees to share what is listed, and a referral goes to the partner, exactly as
   for rent advance.
4. The partner approves on its own side, pays the deposit into the organisation's paybill or
   bank account with the tenant's account number, and reports the payment. KodiHQ links it as
   in slice 2. The tenant repays the partner, outside KodiHQ.

**This is a second product on slices 1 and 2's machinery, not new machinery.** Consent,
referrals, delivery, the partner API, payment reports, linking and commission work as they
do now. What's new is the product, its eligibility, its data and its consent text.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. The product

- `FinancialProduct` gains `DEPOSIT_FINANCING`.
- It's a loan, so a partner for it needs the same as rent advance before it can be switched
  on (`checkPartnerEnableRequirements`): a CBK licence, the lender's name, cost summary,
  repayment terms, privacy policy and an amount range. Make the CBK rule apply to both loan
  products, not to `RENT_ADVANCE` by name.
- At most one enabled partner per product already holds (the partial unique index).
- Organisations opt in per product, as now (`OrgFinancialProduct`, owner's step-up code,
  audited). Turning deposit financing on or off doesn't touch rent advance.

### 2. Which invoice and how much

The offer is on a **move-in invoice** (`kind = MOVE_IN`) with refundable lines (the deposit),
and **the amount is the deposit still owed:**

- `deposit = sum of the invoice's refundable lines`;
- `depositPaid = min(invoice.amountPaid, deposit)` (refundable lines are paid first, see
  `depositDelta` in `payments/allocation.ts`);
- `amount = min(deposit − depositPaid, invoice balance)`, where the balance is
  `total − creditedAmount − amountPaid`.

**Eligible when all of these hold:**

- the organisation has deposit financing on, and a deposit-financing partner is enabled;
- the invoice is `MOVE_IN`, not `PAID` or `VOID`, and `amount > 0`;
- `amount` is within the partner's minimum and maximum;
- **the move-in invoice is the first of the tenant's open invoices in the ledger's order**
  (`LedgerService.openInvoices`: due date, issue date, number). Payments are spent oldest
  first, so otherwise the partner's money would pay older arrears instead of the deposit. Use
  that method, not a copy of its query;
- the tenancy is `ACTIVE`, and today (Nairobi) is no later than **30 days after the
  tenancy's start date** (`DEPOSIT_FINANCING_WINDOW_DAYS = 30`). A deposit loan is a move-in
  product;
- there's no open referral for the invoice (`OPEN_REFERRAL_STATUSES`, any product);
- `payTo` is not empty.

**Rent advance is unchanged,** including on move-in invoices. So a move-in invoice can show
both offers; the tenant picks one. The existing unique index (one open referral per tenant and
invoice) already stops a second, whatever its product. Once one is chosen, the other offer
hides.

### 3. What the partner receives

A new payload, `DepositFinancingReferralData`, built by one builder used by both the preview
and "Agree" (as slice 1's rent advance builder is):

```json
{
  "fullName": "Amina Ochieng",
  "phone": "+254712000001",
  "email": "amina@example.com",
  "organizationName": "Kilimani Estates",
  "county": "Nairobi",
  "amountDueMinor": 5000000,
  "depositMinor": 5000000,
  "dueDate": "2027-01-01",
  "moveInDate": "2027-01-01",
  "monthlyRentMinor": 2500000,
  "leaseEndDate": "2027-12-31",
  "payTo": [{ "kind": "MPESA_PAYBILL", "paybill": "522522", "account": "T00042" }]
}
```

- `amountDueMinor` is the amount from §2. Keeping that name means slice 2's payment report
  cap and the simulated payment work unchanged. Type the decrypted payload as a union with
  `amountDueMinor` and `payTo` in common, rather than casting to the rent advance type.
- `depositMinor` is the deposit's total; `dueDate` is the move-in invoice's due date;
  `moveInDate` is the tenancy's start date; `leaseEndDate` may be `null`.
- **No payment history.** A new tenant mostly has none, and the plan's decision 6 sends only
  what the product needs.
- **Never the ID number,** even when the tenant came from an application that holds one.
  Partners do their own KYC.

### 4. Consent

- `DEPOSIT_FINANCING_CONSENT_V1`, text from `consentTextForDepositFinancing(lenderName)`:

  > I agree that KodiHQ may share my name, phone number, email address, landlord or agency
  > name, property county, the deposit amount and its due date, my move-in date, monthly rent
  > and lease end date, and where {lender} pays my deposit (my landlord's paybill or bank
  > account and my account number) with {lender} so they can consider my deposit-financing
  > request. KodiHQ doesn't lend money. {lender} decides and sets the terms, and handles my
  > details under its own privacy policy from then on.

- The consent stores `product = DEPOSIT_FINANCING`, the version and the hash, as now.
  Withdrawing works as now.

### 5. Routes

- `GET /tenant/accounts/:id/partner-offers` returns **`offers`**, a list with one entry per
  product the tenant can be offered (replacing the single `offer`). Each entry is as today plus
  `product`, and each eligible invoice has **`amountMinor`** (the amount the referral would
  ask for) in place of `balanceMinor`. Referrals are listed as now, with their `product`.
- `GET .../partner-offers/preview?invoiceId&product` and
  `POST .../partner-offers/referrals { invoiceId, product }`: **`product` is required**
  (`@IsEnum(FinancialProduct)`). Both use that product's partner, eligibility, builder and
  consent text. "Agree" re-checks eligibility in its transaction, as now.
- `GET platform/partners/referrals` gains an optional `product` filter, and each row shows its
  product.
- **No change to the partner API.** The webhook and `GET /api/partners/v1/referrals/:id`
  already carry `product`, and `data` follows it.

### 6. What each person sees

- **Tenant (web portal):**
  - on the move-in invoice, and on the dashboard: **"Pay your deposit over time?"** with
    "{lender} can pay your KES X deposit to {organisation}. You repay {lender} on their
    terms." and the partner's cost summary, repayment terms and licence, as the rent advance
    card shows them;
  - the consent screen lists exactly the §3 fields with their values, including "Where
    {lender} pays";
  - the referral card is the same as rent advance's, with "Deposit financing" as its label.
- **Organisation owner:** Settings → Partner offers lists deposit financing as a second row
  when a partner for it is enabled, with its own switch. Wording: "Deposit financing offers
  turned on for your tenants." / "Deposit financing offers turned off." Staff see nothing
  else, as now: the deposit, when it arrives, is an ordinary payment.
- **Superadmin:**
  - creating a partner lets them pick the product (rent advance or deposit financing; the
    product can't be changed afterwards, as now);
  - the referrals tab shows a product column and filter;
  - the organisation detail page labels `DEPOSIT_FINANCING` as "Deposit financing".
- **Simulated partner:** works for this product as for rent advance.

### 7. Docs

`docs/partners-api.md`: the `DEPOSIT_FINANCING` product, its `data` fields (§3), and that it
is paid and reported exactly like rent advance.

## Out of scope

- **Sending the deposit refund to the partner** at move-out. The refund goes to the tenant,
  as now; the tenant owes the partner.
- **Financing other move-in charges or the first month's rent:** the tenant can use rent
  advance for the rest of the invoice.
- **Offers to applicants before "Make tenant":** the offer is in the tenant portal, so the
  tenant needs portal access, given by staff as today.
- **Insurance and landlord financing** (slices 4 and 5).
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - every new or changed route with its guard;
   - where `RENT_ADVANCE` is assumed today and how each place becomes per-product (rules,
     snapshot builders, consent text and version, payload typing, the job, the manual download,
     the web);
   - exactly how the deposit amount and eligibility are worked out, including the ledger
     order;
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

- **Slices 1 and 2:** `backend/src/modules/partners/`:
  - `partners.rules.ts`: eligibility, `buildPayTo`, the payload builder, the consent text,
    status changes, the payment report checks, commission and the link rule;
  - `tenant-partners.service.ts`: one snapshot builder for the preview and "Agree", and
    `listOffers`;
  - `partners.service.ts`: the superadmin, the partner API, payment reports and linking;
  - `partner-referrals-job.service.ts`: the job's passes;
  - `backend/test/partners-1.e2e-spec.ts`, `backend/test/partners-2.e2e-spec.ts`, and the
    shared `raceAgainstRowLock` in `backend/test/helpers.ts`.
- **Move-in:** `TenanciesService.moveIn` issues the move-in invoice; refundable lines carry
  the deposit (`InvoiceLine.refundable`), and `LedgerService` keeps `Tenancy.depositHeld`.
  "Make tenant" (`POST /applicants/:id/convert`) runs inside `moveIn`
  (`docs/plans/2026-12-01-phase-15-slice-3-applications.md`, `backend/test/applications.e2e-spec.ts`).
- **Payments:** `LedgerService.openInvoices` and `oldestFirst` (`payments/allocation.ts`).
- **Web:**
  - `features/tenant/PartnerOffers.tsx` (offer card, consent screen, referral card), used by
    `TenantDashboard.tsx`, `TenantPortal.tsx` and `TenantMorePages.tsx`;
  - `features/settings/PartnerOffersSection.tsx`;
  - `features/admin/AdminPartnersPage.tsx`, `partnersApi.ts`, `OrganizationDetailPage.tsx`.

## Tests that must exist

**Unit**
1. The deposit amount:
   - nothing paid: the whole deposit;
   - part paid: the rest;
   - paid beyond the deposit: 0;
   - a credit note leaving a balance below the deposit owed: the balance.
2. Eligibility: each condition in §2, alone, hides the offer (not `MOVE_IN`, no refundable
   lines, not first in the ledger's order, `NOTICE` or `ENDED`, day 31 after the start,
   outside the amount range, an open referral, empty `payTo`, the organisation off, no
   partner).
3. A deposit-financing partner can't be enabled without a CBK licence.
4. The payload has exactly the §3 keys, and no ID number.
5. The consent text names the lender and every shared field; the version is
   `DEPOSIT_FINANCING_CONSENT_V1`.

**E2E** (`partners-3.e2e-spec.ts`)
6. **Through "Make tenant":**
   - an approved applicant with an ID number is converted, with a deposit on the move-in
     invoice;
   - with portal access, the tenant sees the deposit offer on the move-in invoice with
     `amountMinor` equal to the deposit;
   - the preview shows exactly the §3 data;
   - "Agree" stores a consent with product `DEPOSIT_FINANCING` and V1;
   - the webhook to the partner has `product: "DEPOSIT_FINANCING"` and exactly the §3 keys,
     with no ID number.
7. **Not offered:**
   - the organisation has rent advance on but deposit financing off: only rent advance;
   - a monthly invoice;
   - the tenant has an older open invoice;
   - the deposit already paid;
   - 31 days after the start;
   - a tenancy on notice.
8. **One open referral per invoice:** after a deposit referral, rent advance on that invoice
   is hidden and "Agree" for it is 409.
9. **Paid and linked:**
   - reporting more than the deposit owed: 422;
   - the partner reports the deposit; a C2B payment of that amount with the tenant's code
     arrives;
   - it links, the tenant's card shows the receipt, and the tenancy's deposit held rises by
     the amount.
10. **Simulated:** a simulated deposit-financing partner approves on the next run and
    reports a `SIM-` payment on the run after.
11. **Organisation:**
    - turning deposit financing on needs an owner's step-up code and is audited;
    - turning it off hides deposit offers but not rent advance;
    - staff can't reach referrals.
12. **Superadmin:** creates a deposit-financing partner; enabling it without a CBK licence is
    422; the referrals list shows and filters by product.

**Web**
13. The tenant's offers render both products with the right wording; the deposit consent
    screen lists the §3 fields; the settings section shows both rows; the superadmin's partner
    form has the product choice.

## Legal / Compliance

- **The consent text (V1) is a placeholder** for Legal's review (plan, owner tasks).
- **Deposit financing is a loan:** it needs a CBK-licensed digital credit provider, like rent
  advance.
- **The organisation learns nothing new:** the deposit arrives as an ordinary payment.
- **For Legal:** whether a financed deposit needs the lender named on the tenancy or its
  refund assigned to the lender. This slice does neither (out of scope).

## Plan review changes (added at plan review)

1. **The deposit snapshot's `amountDueMinor` is the §2 amount** (the deposit still owed), not
   the invoice balance. Slice 1's `expectedAmountDueMinor` check in "Agree", the web's
   `amountMinor`, the payload and slice 2's payment report cap all read it, so they must agree.
2. **Don't change the notifications.** "{lender} answered your request" and "{lender} paid
   KES X to {organisation}" already name no product. Drop that part of the plan.
3. **`organizationName` goes once on each `offers` entry,** not on every eligible invoice.
4. **Make the ledger order an input to the pure rule.** Pass `isFirstOpenInvoice` (worked out
   by the service from `LedgerService.openInvoices`) to `isDepositFinancingEligible`, so unit
   test 2 can switch it alone. In "Agree", read `openInvoices` with the same `tx` that inserts
   the referral.
5. **Test the window's edge:** day 30 after the start is eligible, day 31 isn't, and a start
   date still in the future is eligible. Compare Nairobi date-only values, not timestamps.
6. **In `partners-1` and `partners-2`, change only what the route contract forces:** `product`
   on the preview and "Agree", `offers` instead of `offer`, and `amountMinor` instead of
   `balanceMinor`.

## Progress

**Built (2026-12-10):**
- **Schema & migration (`20270204090000_partner_deposit_financing`):** Added `DEPOSIT_FINANCING` to `enum FinancialProduct`. Applied to `hodi_dev` and `hodi_test` and regenerated Prisma client.
- **Backend (`backend/src/modules/partners/`):**
  - `partners.rules.ts`: added `DEPOSIT_FINANCING_CONSENT_VERSION = 'DEPOSIT_FINANCING_CONSENT_V1'`, `DEPOSIT_FINANCING_WINDOW_DAYS = 30`, `LOAN_PRODUCTS` (CBK licence check now applies to both `RENT_ADVANCE` and `DEPOSIT_FINANCING`), `DepositFinancingReferralData`, `ReferralPayloadData` union, `consentTextForDepositFinancing`, `consentVersionForProduct`, `consentTextForProduct`, `buildDepositFinancingReferralData`, `depositOwedMinor`, and `isDepositFinancingEligible` (taking `isFirstOpenInvoice` and comparing Nairobi date-only `YYYY-MM-DD` values per review changes 4 & 5).
  - `partners.module.ts`: imported `PaymentsModule` to inject `LedgerService`.
  - `tenant-partners.service.ts`: replaced single-product snapshot builder with per-product `buildProductSnapshot(tx, tenant, invoiceId, product)` using `this.ledger.openInvoices(tx, tenant.id)` inside the same transaction (review change 4) and setting `amountDueMinor` to the §2 deposit owed for `DEPOSIT_FINANCING` (review change 1). Updated `listOffers` to return `offers` with `organizationName` once per entry (review change 3) and `amountMinor` per eligible invoice. Kept notifications unchanged (review change 2).
  - `partners.dto.ts` & `partners.controllers.ts`: added required `product` (`@IsEnum(FinancialProduct)`) to preview query & create-referral body, and optional `product` filter on `GET /platform/partners/referrals`.
  - `partners.service.ts` & `partner-referrals-job.service.ts`: replaced `RentAdvanceReferralData` casts with `ReferralPayloadData` union and added `product` filter to `listReferralsForAdmin`.
- **Frontend (`frontend/src/`):**
  - `features/tenant/PartnerOffers.tsx`: consumes `offers` + `amountMinor`, renders `DepositFinancingOfferCard` ("Pay your deposit over time?" with lender, deposit amount, org name, cost, terms, licence), passes `product` to preview and referrals POST, displays §3 deposit fields on the consent screen (no payment history), and labels referral/consent cards per product.
  - `features/settings/PartnerOffersSection.tsx`: renders one row per enabled product with product-specific saved toast wording.
  - `features/admin/partnersApi.ts` & `features/admin/AdminPartnersPage.tsx`: added product selector on partner creation (`Rent advance` / `Deposit financing`, immutable on edit), product column, and product filter on the Referrals tab.
  - `features/admin/OrganizationDetailPage.tsx`: labels `DEPOSIT_FINANCING` as `"Deposit financing"`.
- **Docs:** Updated `docs/partners-api.md` with `DEPOSIT_FINANCING` payload fields and payment/reporting notes.
- **Tests:**
  - Unit (tests 1–5): `backend/src/modules/partners/partners.rules.spec.ts` (including day-30, day-31, and future-start window edges).
  - E2E (tests 6–12): `backend/test/partners-3.e2e-spec.ts`; updated `partners-1.e2e-spec.ts` and `partners-2.e2e-spec.ts` only for the §5 route contract changes (`product`, `offers`, `amountMinor`, per review change 6).
  - Web (test 13): `frontend/src/features/tenant/partnerOffers.test.ts` and `frontend/src/features/admin/partners.test.ts`.

**Checks run:**
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors; 102 test files passed).
- `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings/errors; 112 unit test files / 666 tests passed).
- `cd backend && npm run test:e2e` — passed (**96/96 files, 740/740 tests passed**).

**Not built / deferred:**
- Nothing from slice 3 was skipped. Move-out deposit refund assignment, financing non-deposit move-in charges under deposit financing, pre-conversion applicant offers, insurance/landlord financing, and Flutter remain out of scope.

### Fixed after review (Claude)

- **No code changes.** The build matches the brief and the six plan review changes.
- **The move-in test helper can add a non-refundable fee** (`feeAmount`). Every existing test's move-in invoice held only the deposit, so "deposit owed" and "invoice balance" were the same number, and nothing could tell them apart.
- **Test 13 added**, for the gaps mutation testing found. With a KES 3,000 fee on the move-in invoice:
  - the offer's `amountMinor`, the preview's `amountDueMinor` and `depositMinor`, and "Agree" with `expectedAmountDueMinor` all use the KES 50,000 deposit, not the balance;
  - the preview shows the deposit-financing consent text, and the stored consent's hash matches it;
  - the payment report cap is the deposit (deposit + 1 cent gives 422).

  It also checks that "Agree" re-checks the ledger order: if an older invoice appears after the screen was loaded, "Agree" returns 409 `OFFER_NO_LONGER_AVAILABLE`.
- **Mutation testing:** 25 mutants across the deposit rules, consent selection, the tenant service, the superadmin product filter and the tenant web card. At first 21 were killed and 4 survived:
  - the consent text chosen per product;
  - the snapshot's and the payload's amount (deposit owed vs balance);
  - the ledger-order check in "Agree".

  After test 13, all 25 are killed.

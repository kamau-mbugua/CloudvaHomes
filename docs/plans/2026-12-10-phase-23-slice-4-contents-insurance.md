# Phase 23, slice 4: tenant contents insurance

The fourth slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its decisions
first, including the two the owner made on 2026-12-10 for this slice (slices list and decision
11). Slices 1 to 3 (`docs/plans/2026-12-10-phase-23-slice-1-partners-and-referrals.md`,
`...-slice-2-partner-payments-and-commission.md`, `...-slice-3-deposit-financing.md`) and
their code (`backend/src/modules/partners/`) are what this slice builds on.

**The feature:** a tenant can get contents insurance from a licensed insurer, and the policy
shows on their tenancy.

1. In the tenant portal, "Insure your belongings" shows when the organisation has turned
   contents insurance on.
2. The tenant agrees to share what is listed, and a referral goes to the insurer, as for the
   loan products.
3. The insurer quotes and sells on its own site, and the tenant pays the premium there.
   KodiHQ doesn't take or record the premium payment.
4. The insurer reports the policy it issued. KodiHQ shows it to the tenant, and **on the
   tenancy to the organisation** (owner, 2026-12-10). The consent text says so.

**Rent-guarantee insurance is not in this slice** (owner, 2026-12-10). It is bought by the
landlord and needs the tenant's agreement to the landlord's request, so it gets its own slice.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10, unless marked owner)

### 1. The product

- `FinancialProduct` gains `CONTENTS_INSURANCE`.
- It's insurance, not a loan, so a partner for it can be switched on only with an **IRA
  licence** (`licenceAuthority = IRA`) and number. It needs the insurer's or agent's name, a
  premium summary, a cover summary and a privacy policy. It does **not** need an amount range.
  - Reuse the partner fields: `lenderName` is the insurer's or agent's name, `costSummary` is
    the premium summary, `repaymentTerms` is the cover summary. Don't rename the columns; label
    them by product in the superadmin's form.
  - Add `INSURANCE_PRODUCTS = ['CONTENTS_INSURANCE']` beside `LOAN_PRODUCTS`, and make
    `checkPartnerEnableRequirements` apply the amount rule to loan products only and the IRA rule
    to insurance products.
- Organisations opt in per product, as now.

### 2. A referral for a tenancy, not an invoice

Insurance isn't tied to an invoice, so the referral points at the tenancy:

- `referrals.invoiceId` becomes nullable, and `referrals.tenancyId` (nullable, FK to
  `tenancies`, `ON DELETE RESTRICT`) is added.
- A check constraint: exactly one of the two is set. Loan products set `invoiceId`; insurance
  sets `tenancyId`.
- A partial unique index: one open insurance referral per tenant, tenancy and product
  (`status IN ('PENDING','SENT','APPROVED')`). The existing invoice index stays as it is.
- Every place that reads `invoiceId` on a referral must cope with `null`. List them in your
  plan.

### 3. Eligibility

"Insure your belongings" shows for a tenancy when:

- the organisation has contents insurance on, and a contents insurance partner is enabled;
- the tenancy is `ACTIVE` (an occupancy tenancy, not an ownership one);
- there's no open insurance referral for the tenancy;
- **there's no policy for the tenancy that is not cancelled and covers today + 30 days** (§5).
  So the offer comes back 30 days before cover ends, for renewal
  (`CONTENTS_INSURANCE_RENEWAL_DAYS = 30`).

There's no `payTo` and no amount range: the premium goes to the insurer.

### 4. What the insurer receives

`ContentsInsuranceReferralData`, from one builder used by both the preview and "Agree":

```json
{
  "fullName": "Amina Ochieng",
  "phone": "+254712000001",
  "email": "amina@example.com",
  "organizationName": "Kilimani Estates",
  "propertyName": "Kilimani Heights",
  "location": "Argwings Kodhek Rd",
  "county": "Nairobi",
  "unitNumber": "A1",
  "monthlyRentMinor": 2500000,
  "tenancyStartDate": "2027-01-01"
}
```

- The home's location is what the policy covers, so the property's name, `location`, county
  and the unit number are sent. Monthly rent indicates the home's size.
- **Never the ID number or payment history.** The insurer does its own KYC.
- `location` may be `null`.

### 5. The policy

A new org-scoped model, `InsurancePolicy` (add it to `ORG_SCOPED_MODELS`). It's what the
organisation may see; referrals stay hidden from it.

- `id`, `orgId`, `tenantId`, `tenancyId`, `referralId` (unique), `partnerId`;
- `insurerName`: the partner's `lenderName` when the policy is recorded;
- `policyNumber` (1 to 60 characters, letters, digits, `-` and `/`, stored upper-cased);
- `coverStart`, `coverEnd` (`@db.Date`; the end is after the start and at most 2 years
  later);
- `premiumMinor` (above 0) and `sumInsuredMinor` (optional, above 0);
- `cancelledOn` (`@db.Date`, nullable);
- `createdAt`. Use `TIMESTAMP(3)` and `@db.Date` as in slice 2.

**How it's reported:**

- **API:** `POST /api/partners/v1/referrals/:id/policy` with
  `{ policyNumber, coverStart, coverEnd, premium, sumInsured?, commission? }`, amounts in
  minor units.
  - Allowed only from `APPROVED`. Any other status returns 409 `REFERRAL_NOT_APPROVED`.
  - It moves the referral to a new status, **`ISSUED`**. That's final, like `PAID`: the status
    endpoint can't move it.
  - It creates the policy and records commission: the reported value (0 to the premium), or
    the revenue share of the premium (`computeCommission`).
  - Do it as slice 2 does: a conditional update `WHERE status = 'APPROVED'` with a re-read.
  - Repeating the same report returns 200. A different one returns 409
    `POLICY_ALREADY_REPORTED`.
  - The `/payment` endpoint returns 409 `PAYMENT_NOT_APPLICABLE` for an insurance referral.
- **Cancelling:** `POST /api/partners/v1/referrals/:id/policy/cancel { cancelledOn }`. It sets
  `cancelledOn` once (a repeat returns 200), and `cancelledOn` must fall within the cover.
  Commission isn't changed (out of scope).
- **Manual partners:** the superadmin's "Record policy" and "Cancel policy" need a step-up code
  and are audited (`platform.referral.policy`, `platform.referral.policy_cancel`), like
  "Record payment".
- **Simulated:** on the run after approval, a simulated insurer issues a policy:
  - policy number `SIM-` plus the referral id's last 8 hex characters;
  - cover from today (Nairobi) for one year less a day;
  - premium KES 1,200, commission 0.

  This uses the same report function. Only outside production.
- **The tenant is notified** (in-app and push): "{insurer} issued your contents insurance
  policy {number}".
- `GET /api/partners/v1/referrals/:id` adds `policy` for insurance referrals.

### 6. Consent

`CONTENTS_INSURANCE_CONSENT_V1`, from `consentTextForContentsInsurance(insurerName)`:

> I agree that KodiHQ may share my name, phone number, email address, landlord or agency
> name, my home's property name, location, county and unit number, my monthly rent and my
> tenancy start date with {insurer} so they can offer me contents insurance. If {insurer}
> issues me a policy, KodiHQ will show my landlord or agency the insurer, the policy number
> and the cover dates. KodiHQ doesn't sell insurance. {insurer} decides and sets the terms,
> and handles my details under its own privacy policy from then on.

**Withdrawing consent** works as now (open referrals are withdrawn, and the insurer is told).
**The policy also stops showing to the organisation,** because showing it was part of what the
tenant agreed to. The tenant still sees it. *Claude's call; Legal to confirm.*

### 7. Routes

- **Tenant:** `GET /tenant/accounts/:id/partner-offers` adds, for contents insurance, an
  `offers` entry with `eligibleTenancies: [{ tenancyId, unitLabel, startDate }]` instead of
  `eligibleInvoices`, and lists the tenant's `policies` (`insurerName`, `policyNumber`,
  `coverStart`, `coverEnd`, `premiumMinor`, `sumInsuredMinor`, status `ACTIVE` | `EXPIRED` |
  `CANCELLED`, and `sharedWithOrganization`).
- **Preview and "Agree":**
  - `GET .../partner-offers/preview?product&invoiceId|tenancyId` and
    `POST .../partner-offers/referrals { product, invoiceId? , tenancyId? }`;
  - loan products need `invoiceId`, and insurance needs `tenancyId`, otherwise 422;
  - "Agree" re-checks eligibility in its transaction and locks the tenancy row, as it does the
    invoice.
- **Organisation:** `GET /tenancies/:id` (the tenancy detail) adds `contentsInsurance`: the
  latest policy for the tenancy whose consent isn't withdrawn, with `insurerName`,
  `policyNumber`, `coverStart`, `coverEnd` and status. **No premium, sum insured, commission or
  referral.**
  - It needs the same permission as the tenancy detail.
  - It's not in the tenancy list, the public API, webhooks, statements, exports or the
    accounting sync.
- **Partner API:** `POST .../referrals/:id/policy` and `.../policy/cancel` (§5).
- **Superadmin:**
  - `POST platform/partners/referrals/:id/policy` and `.../policy/cancel` (step-up, manual
    only);
  - the referrals list shows the policy number, its cover and its status for insurance rows.
  - **The commission report includes `ISSUED` referrals:**
    - in the month of the policy's `coverStart`;
    - with their commission in the existing columns;
    - with the amount columns at 0;
    - the "Referrals paid" header becomes "Referrals paid or issued".

### 8. What each person sees

- **Tenant (web portal):**
  - on the dashboard, a card **"Insure your belongings"**: "{insurer} offers contents
    insurance for your home at {property} {unit}.", with the premium summary, cover summary and
    licence;
  - the consent screen lists the §4 fields with their values, and says the landlord will see
    the policy;
  - the referral card is labelled "Contents insurance". After issue, a policy card shows
    "{insurer} · policy {number} · cover {start} to {end}", with "Expired" or "Cancelled" when
    that applies. "Shared with {organisation}" shows while the consent stands.
- **Organisation:**
  - on the tenancy (`features/tenants/TenantDetailPage.tsx`, where the tenancy's details
    show): "Contents insurance: {insurer} · policy {number} · {start} to {end}", with
    "Expired" or "Cancelled" when that applies;
  - Settings → Partner offers shows a third row for contents insurance when a partner for it is
    enabled. Wording: "Contents insurance offers turned on for your tenants." / "Contents
    insurance offers turned off."
- **Superadmin:**
  - the partner form shows "Insurer or agent", "Premium summary" and "What's covered" for an
    insurance partner, and no amount range;
  - "Record policy" and "Cancel policy" show for manual insurance partners only;
  - the organisation detail labels `CONTENTS_INSURANCE` "Contents insurance".

### 9. Docs

`docs/partners-api.md`:
- the `CONTENTS_INSURANCE` product and its `data`;
- the policy and cancel endpoints and the `ISSUED` status;
- that `/payment` doesn't apply to insurance.

## Out of scope

- **Rent-guarantee insurance** (its own slice, per the plan).
- **Recording or collecting premiums,** and undoing commission on cancellation.
- **Claims.**
- **The organisation requiring insurance** of its tenants, or being told when a policy lapses.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations (a new enum value can't be used in the migration that adds it; see slice
     2's two migrations);
   - every new or changed route with its guard;
   - every place that assumes a referral has an `invoiceId`, and what each does with `null`;
   - the status changes, with what moves each one;
   - how the organisation reads the policy and is kept from the referral;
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

- **Slices 1 to 3:** `backend/src/modules/partners/`:
  - `partners.rules.ts`: `LOAN_PRODUCTS`, consent text per product, `checkStatusTransition`,
    `checkPaymentReportStatus` and `computeCommission`;
  - `tenant-partners.service.ts`: `buildProductSnapshot`, `listOffers`, `createReferral` and
    `withdrawConsent`;
  - `partners.service.ts`:
    - the superadmin and partner API;
    - `applyPartnerPayment`, a conditional update with a re-read; follow it for the policy;
    - the commission report;
  - `partner-referrals-job.service.ts`, including the simulated passes;
  - the tests in `backend/test/partners-1.e2e-spec.ts` to `partners-3.e2e-spec.ts`, and
    `raceAgainstRowLock` in `backend/test/helpers.ts`.
- **Tenancy detail:** `TenanciesService.get` (`portfolio/tenancies/tenancies.service.ts`).
- **Web:**
  - `features/tenant/PartnerOffers.tsx`;
  - `features/settings/PartnerOffersSection.tsx`;
  - `features/admin/AdminPartnersPage.tsx`, `partnersApi.ts` and `OrganizationDetailPage.tsx`;
  - `features/tenants/TenantDetailPage.tsx`.

## Tests that must exist

**Unit**
1. **Enabling a partner:**
   - a contents insurance partner needs an IRA licence;
   - it needs no amount range;
   - a loan partner still needs both a CBK licence and an amount range.
2. **Eligibility:** each condition in §3 alone hides the offer, including:
   - a policy covering today + 30 days hides it;
   - a policy ending in 29 days doesn't;
   - a cancelled policy doesn't.
3. The payload has exactly the §4 keys, and no ID number.
4. The consent text names the insurer, every shared field, and that the landlord sees the
   policy; the version is `CONTENTS_INSURANCE_CONSENT_V1`.
5. **The policy report:**
   - only from `APPROVED`;
   - `ISSUED` is final for the status endpoint;
   - the policy number's format;
   - the cover dates (the end after the start, at most 2 years);
   - commission between 0 and the premium.

**E2E** (`partners-4.e2e-spec.ts`)
6. **Offer and consent:**
   - with the product on, a tenant with an active tenancy sees the offer;
   - the preview shows exactly the §4 data;
   - "Agree" stores the product and V1, with a referral on the tenancy and no invoice;
   - the webhook has `product: "CONTENTS_INSURANCE"` and exactly the §4 keys;
   - a second "Agree" for the same tenancy is 409;
   - "Agree" with an `invoiceId` instead of a `tenancyId` is 422, and the reverse for a loan
     product.
7. **Policy issued:**
   - after approval, the insurer reports the policy;
   - the referral is `ISSUED`, the tenant is notified, and the tenant sees the policy card;
   - the organisation's tenancy detail shows the insurer, number and dates, and no premium,
     commission or referral;
   - repeating the report is 200, and a different one is 409;
   - a report from `SENT` is 409;
   - the status endpoint can't move `ISSUED`;
   - `/payment` is 409 `PAYMENT_NOT_APPLICABLE`.
8. **Renewal and cancellation:**
   - while the policy covers today + 30 days, the offer is hidden;
   - with the policy's end moved within 30 days, it shows again;
   - a cancelled policy shows "Cancelled" to both sides, and the offer comes back;
   - `cancelledOn` outside the cover is 422.
9. **Withdrawal:** withdrawing consent after issue hides the policy from the organisation's
   tenancy detail, keeps it for the tenant, and the insurer is told.
10. **The organisation sees nothing else:**
    - the tenancy list, the public API's tenancy, the `tenancy.started` webhook and the
      tenant's statement carry no policy or referral;
    - staff can't reach referrals;
    - another organisation can't read the policy.
11. **Manual and simulated:**
    - "Record policy" and "Cancel policy" need a step-up code, are audited, and work for
      manual partners only;
    - a simulated insurer approves on one run and issues a `SIM-` policy on the next.
12. **Superadmin and commission:**
    - creating an insurance partner, and enabling it without an IRA licence is 422;
    - the referrals list shows the policy;
    - the commission report counts the issued policy in its `coverStart` month, with
      revenue-share commission on the premium, and the CSV has the new header.

**Web**
13. **The tenant's views:**
    - the offer card's wording;
    - the consent screen's fields and the landlord sentence;
    - the policy card's states (active, expired, cancelled, shared or not).
14. **The other views:**
    - the organisation's tenancy line;
    - the settings row;
    - the superadmin's insurance labels with no amount range, and "Record policy" only for
      manual insurance partners.

## Legal / Compliance

- **IRA:** the insurer or agent must hold an IRA licence. **Before switching a partner on,
  Legal must confirm whether KodiHQ's referral and commission for insurance needs KodiHQ
  registered as an insurance intermediary**, or a referral agreement under the insurer's or
  agent's licence. This is an owner task, added to the plan.
- **The consent text (V1) is a placeholder** for Legal's review.
- **The organisation sees the policy** (owner, 2026-12-10). The consent text says so.
  Withdrawing consent hides it from the organisation; Legal to confirm.
- **Google Play:** insurance referrals may need declaring before they reach the app. They
  stay on the web.

## Plan review changes (added at plan review)

1. **Deleting a tenancy.** `TenanciesService.remove` only refuses a tenancy with invoices that
   aren't void. A tenancy without invoices but with an insurance referral or policy would hit
   the new `ON DELETE RESTRICT` and fail with a database error.
   - Check for a referral or policy on the tenancy inside `remove`'s transaction, and refuse
     with 409 `TENANCY_HAS_RECORDS`: "This tenancy has records that can't be deleted. Record a
     move-out instead."
   - The message must not mention a partner, insurance or a referral, because the
     organisation doesn't learn of a referral.
   - Add this to e2e test 10: a tenancy with no invoices and an insurance referral can't be
     deleted, and the response names no partner.
2. **Eligibility counts every policy that isn't cancelled, even one whose consent was
   withdrawn.** The tenant is still insured; withdrawal only hides the policy from the
   organisation. Add this to unit test 2.
3. **`/policy` on a loan referral** returns 409 `POLICY_NOT_APPLICABLE`, as the plan says. Put
   it in the docs and in e2e test 7.
4. **A second cancellation with a different date** returns 409 `POLICY_ALREADY_CANCELLED`. Put
   it in the docs and in e2e test 8.
5. **Notification links:** use `/tenant` when a referral has no invoice, as the plan says. Keep
   `/tenant/invoices/{id}` for loan referrals.

## Progress

**Status:** Complete (2026-12-10). All five plan review changes applied. No `git commit` or `git push` run.

### What was built

- **Schema & migrations:**
  - `backend/prisma/schema.prisma`: added `CONTENTS_INSURANCE` to `FinancialProduct`, `ISSUED` to `ReferralStatus`, made `Referral.invoiceId` nullable, added `Referral.tenancyId`, and added org-scoped `InsurancePolicy` (`insurance_policies`, registered in `ORG_SCOPED_MODELS`).
  - `backend/prisma/migrations/20270205090000_partner_contents_insurance_enums/migration.sql`: enum additions.
  - `backend/prisma/migrations/20270205090100_partner_contents_insurance/migration.sql`: `tenancyId` column + FK (`ON DELETE RESTRICT`), `referrals_subject_xor_chk`, `referrals_tenant_tenancy_open_uidx`, and `insurance_policies` table. Applied to both `hodi_dev` and `hodi_test` (109 migrations total).
- **Backend rules & services:**
  - `backend/src/modules/partners/partners.rules.ts`: `CONTENTS_INSURANCE_CONSENT_V1`, `consentTextForContentsInsurance`, `buildContentsInsuranceReferralData` (exact §4 keys, no ID number or `payTo`), `policyStatusOf`, `hasCoveringPolicy` (ignores consent withdrawal per review change 2), `isContentsInsuranceEligible`, IRA licence + no-amount-range rules in `checkPartnerEnableRequirements`, `normalizePolicyNumber` (1–60 chars, upper-cased), `isValidCoverRange`, `checkPolicyReportStatus`, `simulatedPolicyNumber`, and `simulatedPolicyCoverEnd`.
  - `backend/src/modules/partners/partners.dto.ts`: optional `invoiceId`/`tenancyId` on preview and create referral DTOs; `ReportReferralPolicyDto` and `CancelReferralPolicyDto`.
  - `backend/src/modules/partners/tenant-partners.service.ts`: subject validation (422 on wrong subject), tenancy row lock in "Agree", `eligibleTenancies` and `policies` in `listOffers`, insurance preview/payload builder.
  - `backend/src/modules/partners/partners.service.ts`: `reportPolicyFromPartner`, `cancelPolicyFromPartner`, `recordManualPolicy` (step-up + `platform.referral.policy` audit), `cancelManualPolicy` (step-up + `platform.referral.policy_cancel` audit), `reportSimulatedPolicy`, `applyPartnerPolicy` (conditional `WHERE status = 'APPROVED'` with re-read, `409 POLICY_NOT_APPLICABLE` on loan referrals per review change 3, tenant notification with `actionUrl: '/tenant'` per review change 5), `applyPolicyCancel` (`409 POLICY_ALREADY_CANCELLED` on different date per review change 4), `409 PAYMENT_NOT_APPLICABLE` in `applyPartnerPayment`, `policy` in admin referrals list and partner `GET /referrals/:id`, `ISSUED` policies included in `commissionReport` under `coverStart` month with CSV header `Referrals paid or issued`.
  - `backend/src/modules/partners/partners.controllers.ts`: added `POST /platform/partners/referrals/:id/policy`, `.../policy/cancel`, `POST /api/partners/v1/referrals/:id/policy`, and `.../policy/cancel`.
  - `backend/src/modules/partners/partner-referrals-job.service.ts`: simulated insurance pass issues `SIM-` policy on the run after approval; notification `actionUrl` uses `/tenant` when `invoiceId` is null.
  - `backend/src/modules/portfolio/tenancies/tenancies.service.ts`: `get(id)` returns `contentsInsurance` (insurer, policy number, cover dates, status only — hidden when consent withdrawn); `remove(id)` checks for referrals or policies on the tenancy and refuses with `409 TENANCY_HAS_RECORDS` using a neutral message (review change 1).
- **Frontend:**
  - `frontend/src/features/tenant/PartnerOffers.tsx`: `ContentsInsuranceOfferCard`, `InsurancePolicyCard`, §4 consent view, tenancy-based modal/dashboard wiring.
  - `frontend/src/features/tenants/TenantDetailPage.tsx`: `TenancyContentsInsuranceLine` and `GET /tenancies/:id` lookup under the Tenancies section.
  - `frontend/src/features/settings/PartnerOffersSection.tsx`: third row for `CONTENTS_INSURANCE` with §8 toast wording.
  - `frontend/src/features/admin/partnersApi.ts`, `AdminPartnersPage.tsx`, `OrganizationDetailPage.tsx`: `CONTENTS_INSURANCE` product option, insurance labels (`Insurer or agent`, `Premium summary`, `What's covered`) without amount range, policy column, `Record policy` / `Cancel policy` modals for manual insurance referrals only, `Referrals paid or issued` header, and `Contents insurance` label on organisation detail.
- **Docs:** updated `docs/partners-api.md` with `CONTENTS_INSURANCE` payload, `/policy`, `/policy/cancel`, `ISSUED`, `PAYMENT_NOT_APPLICABLE`, `POLICY_NOT_APPLICABLE`, and `POLICY_ALREADY_CANCELLED`.

### Verification

- **Backend format, typecheck, lint, unit tests, build:** `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build` — passed (112 unit test files, 671 tests, including slice 4 unit tests 1–5 in `partners.rules.spec.ts`).
- **Frontend typecheck, lint, unit tests, build:** `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings, 0 errors; 102 test files including Web tests 13 & 14 in `partnerOffers.test.ts` and `partners.test.ts`).
- **Full backend E2E suite:** `cd backend && npm run test:e2e` — passed (97 files, 748 tests, including all 7 tests in `backend/test/partners-4.e2e-spec.ts`).

### Fixed after review (Claude)

- **The organisation's insurance lines skip ended tenancies.** `TenantDetailPage.tsx` fetched the tenancy detail for every occupancy tenancy, ended ones included, although the plan said active and on-notice ones. It now leaves out `ENDED`. This is a fetch filter with no test: the web tests render statically.
- **`raceAgainstRowLock` (`backend/test/helpers.ts`) can lock an `insurance_policies` row** as well as a referral, so test 13 can race a cancellation.
- **Tests added for gaps mutation testing found.** These were missing tests, not wrong code:
  - a unit review test:
    - a policy whose cover has ended is `EXPIRED`, its last day is still `ACTIVE`, and cancelled wins;
    - a repeat report with another premium is `already_reported`;
  - e2e test 13:
    - "Agree" for insurance with both a `tenancyId` and an `invoiceId` is 422;
    - commission above the premium is 422;
    - a policy whose cover has ended shows "Expired" on the organisation's tenancy;
    - a cancellation that lands while another waits on the policy row keeps its date, and the waiting one gets 409 `POLICY_ALREADY_CANCELLED`.
- **Mutation testing:** 28 mutants across:
  - the insurance rules;
  - the policy report and cancellation;
  - the commission report;
  - the tenancy detail and delete guard;
  - the tenant service;
  - the simulated insurer;
  - the web.

  At first 23 were killed and 5 survived: the expired status, the premium in the repeat check, the conditional cancellation, the commission bound and the subject check. After the new tests, all 28 are killed.
- **Known and left as is:**
  - if a tenant's "Agree" commits while a staff member deletes the same tenancy, the delete can fail with a database error instead of 409. Nothing is lost; the delete is refused either way. Locking the tenancy row at the start of `remove` would close it.
  - Test 7 sends `consentVersion` and `consentTextHash` in "Agree"'s body, which the API ignores. It's harmless and left alone.

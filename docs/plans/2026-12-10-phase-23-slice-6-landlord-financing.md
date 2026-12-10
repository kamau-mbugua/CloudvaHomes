# Phase 23, slice 6: landlord financing for agencies

The sixth slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its decisions
first, especially decision 12. Slices 1 to 5 built the partner machinery
(`backend/src/modules/partners/`). This slice adds the first product whose borrower is a
**landlord**, not a tenant.

**The feature:** a landlord managed by an agency can ask a licensed lender for an advance
against their future rent.

1. The request starts in one of two ways:
   - the landlord opens the offer in the **owner portal**;
   - agency staff send a request to the landlord, who answers in the owner portal.
2. The landlord picks an amount within the lender's range, sees exactly what will be sent, and
   agrees.
3. KodiHQ sends the referral. The lender deals with the landlord, pays them directly, and
   collects repayments itself.
4. The lender reports its decision and payment. The landlord sees both in the owner portal.

**In this slice, the lender collects repayments directly.** Slice 7 adds the option of
deducting repayments from the landlord's remittances (decision 12).

**What's different from slices 1 to 5:**
- the person is a landlord, so referrals, consents and requests can now belong to a landlord
  instead of a tenant;
- only agencies have landlords, so only agencies can turn the product on;
- no money passes through the agency or KodiHQ.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. The product

- `FinancialProduct` gains `LANDLORD_FINANCING`. Add it to `LOAN_PRODUCTS`: a CBK licence and
  an amount range, as for rent advance. Its superadmin label is "Landlord financing".
- **Only `AGENCY` organisations can turn it on.** `PUT /organization/financial-products` returns
  422 for other kinds, and Settings → Partner offers shows the row only to agencies.

### 2. A referral, consent or request can belong to a landlord

- **`PartnerConsent`, `Referral` and `PartnerConsentRequest` gain `landlordId`** (FK to
  `landlords`, `ON DELETE RESTRICT`), and their `tenantId` becomes nullable. A check
  constraint on each requires exactly one of `tenantId` and `landlordId`.
- **Replace `referrals_subject_xor_chk`** with a constraint that allows either:
  - `tenantId` set, with exactly one of `invoiceId` and `tenancyId`; or
  - `landlordId` set, with `invoiceId` and `tenancyId` both null.
- **On `PartnerConsentRequest`,** `tenancyId` becomes nullable: it's set exactly when
  `tenantId` is. Add a partial unique index: one `REQUESTED` request per landlord and product.
- **A partial unique index on `referrals`:** one open referral (`OPEN_REFERRAL_STATUSES`) per
  landlord and product.
- **Audit every existing query and branch that assumes `tenantId`.** List each in your plan
  with what it does for a landlord referral. At least:
  - consent withdrawal and the `referral.consent_withdrawn` webhook;
  - the tenant's "Your consents" and offers lists, which must ignore landlord rows;
  - decision and payment notifications;
  - the simulated partner;
  - payment linking (`linkPaidReferrals`);
  - the superadmin's referral list and detail;
  - the commission report;
  - `getReferralForPartner`;
  - every place that reads `referral.tenant`.
- **Deleting a landlord** with any consent, request or referral is refused with 409
  `LANDLORD_HAS_RECORDS` and a neutral message, as slice 4 did for tenancies.

### 3. When the offer shows

The landlord sees the offer, and agency staff can send a request, when all of these hold:

- the agency has the product on, and a partner for it is enabled;
- the landlord is `ACTIVE` and has owner-portal access (`userId` set);
- the landlord had at least one `PAID` `TO_LANDLORD` remittance in the last 12 months.
  Without one there's no record to share;
- there's no open referral for the landlord and product;
- for a staff request, there's also no `REQUESTED` request for the landlord and product.

The rules go in `isLandlordFinancingEligible` in `partners.rules.ts`.

### 4. The amount

- The landlord enters an amount in whole shillings on the consent screen.
- It must be within the partner's `minAmount` to `maxAmount`, otherwise 422.
- KodiHQ doesn't suggest, cap or score the amount from its own figures (decision 1).

### 5. What the lender receives

`LandlordFinancingReferralData`, from one builder used by both the preview and "Agree":

```json
{
  "fullName": "Wanjiru Holdings Ltd",
  "landlordKind": "COMPANY",
  "phone": "+254712000002",
  "email": "accounts@wanjiru.example",
  "agencyName": "Kilimani Estates",
  "agencyPhone": "+254700000000",
  "agencyEmail": "office@kilimani.example",
  "requestedAmountMinor": 50000000,
  "managedSince": "2025-03-01",
  "properties": 2,
  "units": 18,
  "occupiedUnits": 16,
  "remittances12m": [
    { "period": "2026-11", "netMinor": 41000000 },
    { "period": "2026-10", "netMinor": 39500000 }
  ]
}
```

- **`remittances12m`** lists `PAID` `TO_LANDLORD` remittances whose `period` falls in the
  last 12 months, newest first: period and `net` only.
- **`managedSince`** is the earliest start date among the landlord's agreements, or the date
  the landlord was created if there are none.
- **`occupiedUnits`** counts units with an `ACTIVE` or `NOTICE` occupancy tenancy today.
- **Never sent:**
  - the landlord's ID number, KRA PIN or payout details;
  - any tenant's details;
  - any staff member's details.

  The lender collects its own KYC and payout details from the landlord.
- **There's no `payTo`:** the lender pays the landlord directly.

### 6. Consent

`LANDLORD_FINANCING_CONSENT_V1`, from `consentTextForLandlordFinancing(lenderName, agencyName)`:

> I agree that KodiHQ may share my name, phone number, email address, whether I'm an individual
> or a company, the amount I'm asking for, when {agency} started managing my properties, how
> many properties and units {agency} manages for me and how many are let, and the net amount
> of each rent remittance {agency} paid me over the last 12 months with {lender} so they can
> offer me an advance. KodiHQ doesn't lend money. {lender} handles my details under its own
> privacy policy and sets its own terms.

- If the agency sent the request, the screen adds a line above the text: "{agency} will see
  whether you agree or decline." This isn't part of the stored consent text.
- Withdrawing works as now: it stops further sharing and tells the lender.

### 7. Requests from the agency

- **Reuse `PartnerConsentRequest`** with `landlordId` set, `tenantId` and `tenancyId` null, and
  `CONSENT_REQUEST_DAYS` (14). The statuses and expiry job are unchanged.
- **Who can request:** `landlords:update` and a step-up code. The request is audited
  (`landlord.financing.request`), and is only for landlords in the staff member's agency.
- **Cancelling:** staff cancel a `REQUESTED` request (`landlords:update`, audited as
  `landlord.financing.cancel`).
- **The landlord gets an in-app and push notice:** "{agency} suggests an advance against your
  rent from {lender}". No SMS.
- **"Agree" and "Decline" in the owner portal** lock the request row. They re-check that it's
  still `REQUESTED`, and §3's conditions, using the request's own partner, as slice 5 does.
  Otherwise:
  - a request that's no longer `REQUESTED` returns 409 `REQUEST_NOT_OPEN`;
  - a request whose other conditions no longer hold returns 409 `OFFER_NO_LONGER_AVAILABLE`.
- **A landlord can also start on their own,** without a request. Then nothing is shown to the
  agency at all.

### 8. Decisions and payment

- **The lender answers through the partner API, as now:** `/status` with `APPROVED` and a
  link, `DECLINED` or `EXPIRED`.
- **`/payment` records that the lender paid the landlord:**
  - the amount must not exceed `requestedAmountMinor`, otherwise 422;
  - no `reference` is matched to a payment, and payment linking skips landlord referrals;
  - the referral becomes `PAID`;
  - the simulated partner does the same, once a referral has been approved.
- **`/policy` returns 409, as for any loan product.**
- **Decision and payment notices go to the landlord's user,** in-app with `actionUrl`
  `/owner`, never to the agency's staff: "{lender} answered your advance request" and
  "{lender} paid your advance".
- **Commission:** as for rent advance, from the reported value or the revenue share of the
  paid amount, by the payment date. It shows in the commission report.

### 9. What each person sees

- **Landlord, in the owner portal:**
  - on the overview, per agency, an **"Advance against your rent"** card with the lender, its
    licence, cost summary and repayment terms, and "See offer";
  - requests from the agency appear as **"{agency} suggests an advance from {lender}"**, with
    "Review" and "Decline";
  - the consent screen: the amount field, the §5 fields with their values (the remittance
    list in a short table), and the consent text;
  - the referral's status, with the lender's link when approved;
  - **"Your consents"** in the owner portal: the landlord's consents, with "Withdraw".
- **Agency staff,** on the landlord's page (`features/landlords`):
  - a **"Landlord financing"** line with "Suggest an advance" when available, behind a step-up
    code;
  - then "Waiting for {landlord} (until {date})" with "Cancel request", "{landlord} agreed",
    "{landlord} declined", "The request expired" or "Cancelled";
  - **after agreement, nothing further:** not the lender's decision, the amount, the payment
    or the data sent. A landlord-started referral shows nothing.
  - Settings → Partner offers, for agencies only: "Landlord financing turned on for your
    agency." / "Landlord financing turned off."
- **Superadmin:** the product label everywhere products are shown. The referral detail shows
  the landlord's name in place of the tenant's.

### 10. Routes

- **Owner portal** (`/owner/landlords/:id/...`, run through `OwnerService.as`; 404 if the
  landlord isn't the caller's):
  - `GET partner-offers`: `offers`, `requests`, `referrals`;
  - `GET partner-offers/preview?product=LANDLORD_FINANCING&amount=` (and `&requestId=` when
    answering a request);
  - `POST partner-offers/referrals { product, amount, requestId? }`;
  - `POST partner-offers/requests/:requestId/decline`;
  - `GET partner-consents` and `POST partner-consents/:consentId/withdraw`.

  These write through `OwnerService.as`, which today is read-only (view-only permissions).
  Don't add staff permissions: authorise these routes by the landlord link alone. Say in your
  plan how you'll keep every other owner-portal route read-only.
- **Agency:**
  - `POST /landlords/:id/financing-requests` (`landlords:update`, step-up);
  - `POST /landlords/:id/financing-requests/:requestId/cancel` (`landlords:update`);
  - `GET /landlords/:id/financing` (`landlords:view`) returns `available` and the latest
    agency request (`status`, `requestedAt`, `expiresAt`, `answeredAt`).

### 11. Docs

`docs/partners-api.md`:
- the `LANDLORD_FINANCING` product and its `data` (§5);
- that the borrower is the landlord, and the lender pays and collects directly;
- that `/payment` amounts are capped at the requested amount.

## Out of scope

- **Deducting repayments from remittances.** That's slice 7.
- **Landlords outside agencies,** for example a `LANDLORD` organisation's own owner.
- **SMS** for the request.
- **The Flutter app** (decision 2).

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations (a new enum value can't be used in the migration that adds it), including
     the replaced check constraint;
   - every new or changed route with its guard;
   - how owner-portal writes are authorised, and how the rest stays read-only;
   - every query and branch that assumes `tenantId`, and what it does for a landlord;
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

- **Partners:** `backend/src/modules/partners/`, `backend/test/partners-1` to `partners-5`,
  and `raceAgainstRowLock` in `backend/test/helpers.ts`.
  - Slice 5's `PartnerConsentRequest`, `buildRentGuaranteeSnapshot`, the request routes in
    `TenanciesService`, and the expiry job are the pattern for §7.
- **Owner portal:**
  - `backend/src/modules/agency/owner.service.ts` (`mine`, `as`);
  - `OwnerController` in `agency.controller.ts`;
  - `frontend/src/features/owner/OwnerPortal.tsx`, routed at `/owner` in `App.tsx`.
- **Landlords:** `Landlord` (`userId`, `status`), `Remittance` (`period`, `direction`, `net`,
  `status`), agreements (`agreements.service.ts`), `LandlordsService.remove`
  (`portfolio/landlords/`), and `frontend/src/features/landlords`.
- **Organisation contact:** `Organization.phone` and `.email`, as in slice 5.

## Tests that must exist

**Unit**
1. Eligibility: each condition in §3, alone, hides the offer.
2. The payload has exactly the §5 keys: no ID number, KRA PIN, payout details, tenant or staff
   data, and no `payTo`. `remittances12m` holds only `PAID` `TO_LANDLORD` remittances in the
   window, newest first.
3. The consent text names the agency and the lender and every shared field. The version is
   `LANDLORD_FINANCING_CONSENT_V1`.
4. A landlord-financing partner needs a CBK licence and an amount range.

**E2E** (`partners-6.e2e-spec.ts`)
5. **Landlord starts:**
   - the owner-portal offer shows;
   - the preview shows exactly the §5 data;
   - an amount outside the range is 422;
   - "Agree" stores the consent (product, V1) and a referral with `landlordId` and no
     `tenantId`;
   - the webhook has exactly the §5 keys;
   - the agency's landlord page shows nothing about it.
6. **Agency request:**
   - staff send a request with a step-up code (audited);
   - the landlord is notified and sees it;
   - "Agree" moves it to `AGREED`, and the agency sees "{landlord} agreed" and nothing more;
   - without `landlords:update`: 403;
   - without step-up: refused;
   - a second open request: 409;
   - a landlord without portal access, or without a paid remittance: 409;
   - a non-agency organisation can't turn the product on: 422.
7. **Declining, expiring, cancelling:**
   - "Decline", expiry by the job, and staff cancel each show to the agency;
   - answering a closed request: 409 `REQUEST_NOT_OPEN`;
   - the product turned off, or the partner disabled, after the request: 409
     `OFFER_NO_LONGER_AVAILABLE`;
   - an "Agree" racing a cancellation leaves one outcome only.
8. **The lender's answer and payment:**
   - approved with a link: the landlord sees it and is notified;
   - the payment is reported: `PAID`, the landlord is notified, and the commission is in the
     report;
   - a payment above the requested amount: 422;
   - payment linking leaves landlord referrals alone;
   - no staff member is notified at any step.
9. **Withdrawal:** the landlord withdraws consent in the owner portal, and the lender is told.
10. **Simulated:** a simulated lender approves on one run and reports payment on the next.
11. **Isolation and access:**
    - another user can't use the landlord's owner-portal routes (404);
    - another agency can't read or cancel the request;
    - the landlord's other owner-portal routes are still read-only;
    - a tenant's offers and consents never include landlord rows;
    - a landlord with a referral can't be deleted (409 `LANDLORD_HAS_RECORDS`).

**Web**
12. The owner portal offer card, request card, consent screen fields, referral status and
    consents list. The agency's landlord-page line in each state, and the settings row shown
    only to agencies.

## Legal / Compliance

- **Business lending:** confirm the CBK rules for lending to landlords, individuals and
  companies, and that the lender is licensed for it, before a partner is switched on.
- **Consent the agency suggests:** as in slice 5, a landlord may not feel free to refuse their
  agency. The screen says plainly when the agency will see the answer. Legal must review the
  wording (V1 is a placeholder).
- **Remittance figures** are the agency's records of the landlord's own income, shared only
  with the landlord's consent.
- **Google Play:** web only, as before.

## Plan review changes (added at plan review)

1. **A landlord's referral is open while `PENDING`, `SENT` or `APPROVED`, not `PAID`.**
   - This corrects §2 and §3 of this brief. `OPEN_REFERRAL_STATUSES` includes `PAID`, which
     is right per invoice. Per landlord it would mean a landlord who got one advance could
     never ask again.
   - Use `OPEN_INSURANCE_REFERRAL_STATUSES` (or a new `OPEN_LANDLORD_REFERRAL_STATUSES` with
     the same three) in `isLandlordFinancingEligible`, in "Agree"'s checks, and in
     `referrals_landlord_product_open_uidx`: `WHERE "landlordId" IS NOT NULL AND "status" IN
     ('PENDING', 'SENT', 'APPROVED')`.
   - Add to e2e test 8: once the advance is `PAID`, the offer shows again.
2. **"Agree" on an agency request is serialised like slice 5's.** In one transaction:
   - lock the `partner_consent_requests` row `FOR UPDATE`;
   - re-check `REQUESTED` and §3's conditions, using `request.partnerId`;
   - create the consent and referral;
   - move the request `REQUESTED` → `AGREED` with a conditional update, setting `answeredAt`
     and `referralId`.

   The race in e2e test 7 must cover this path.
3. **`amount` in the API is in minor units,** like every other money field.
   - It must be whole shillings (a multiple of 100) and within `minAmount` to `maxAmount`;
     otherwise 422 on both the preview and "Agree".
   - The owner portal takes whole shillings and converts them.
   - `requestedAmountMinor` in the payload is that value.

## Progress

Completed on 2026-12-10 (no git commit or push).

### What was built
- **Schema & migrations** (applied to `hodi_dev` and `hodi_test`, 113 migrations total):
  - `backend/prisma/migrations/20270207090000_partner_landlord_financing_enums/migration.sql`: adds `LANDLORD_FINANCING` to `FinancialProduct`.
  - `backend/prisma/migrations/20270207090100_partner_landlord_financing/migration.sql`: adds nullable `landlordId` (FK to `landlords`, `ON DELETE RESTRICT`) on `partner_consents`, `referrals`, and `partner_consent_requests`; makes `tenantId` nullable on all three and `tenancyId` nullable on `partner_consent_requests`; adds XOR check constraints on all three (including replaced `referrals_subject_xor_chk`); adds partial unique indexes `referrals_landlord_product_open_uidx` (`status IN ('PENDING', 'SENT', 'APPROVED')`, per plan review change 1) and `partner_consent_requests_landlord_open_uidx` (`status = 'REQUESTED'`).
  - `backend/prisma/schema.prisma` updated and Prisma client regenerated.
- **Pure rules (`backend/src/modules/partners/partners.rules.ts`)**:
  - `LANDLORD_FINANCING` added to `LOAN_PRODUCTS` (requires CBK licence + amount range).
  - `OPEN_LANDLORD_REFERRAL_STATUSES = ['PENDING', 'SENT', 'APPROVED']` (plan review change 1).
  - `LANDLORD_FINANCING_CONSENT_VERSION = 'LANDLORD_FINANCING_CONSENT_V1'`, `consentTextForLandlordFinancing(lenderName, agencyName)`.
  - `isLandlordFinancingEligible`, `isValidLandlordFinancingAmount` (whole shillings multiple of 100 within `[minAmount, maxAmount]`, plan review change 3), and `buildLandlordFinancingReferralData` (exact §5 keys, `remittances12m` filtered to `PAID` `TO_LANDLORD` in window newest first, no ID/KRA/payout/tenant/staff/`payTo`).
  - `isPaymentLinkable` guarded to return `false` when `tenantId` is null.
- **Owner-portal partner endpoints (`backend/src/modules/partners/landlord-partners.service.ts`, `partners.controllers.ts`, `partners.dto.ts`, `partners.module.ts`)**:
  - `GET /api/v1/owner/landlords/:id/partner-offers`
  - `GET /api/v1/owner/landlords/:id/partner-offers/preview` (validates minor-unit `amount` as whole shillings within `[minAmount, maxAmount]`, 422 otherwise)
  - `POST /api/v1/owner/landlords/:id/partner-offers/referrals` (single transaction: locks `partner_consent_requests` row `FOR UPDATE` when `requestId` is passed per plan review change 2, or `landlords` row otherwise; re-checks `REQUESTED` and §3 using `request.partnerId`, creates consent + referral, conditionally transitions `REQUESTED -> AGREED` with `answeredAt` and `referralId`)
  - `POST /api/v1/owner/landlords/:id/partner-offers/requests/:requestId/decline`
  - `GET /api/v1/owner/landlords/:id/partner-consents`
  - `POST /api/v1/owner/landlords/:id/partner-consents/:consentId/withdraw`
  - All run through `OwnerService.as(landlordId, ...)` without adding staff permissions; all other owner-portal routes remain read-only.
- **Partner service & jobs (`partners.service.ts`, `tenant-partners.service.ts`, `partner-referrals-job.service.ts`)**:
  - `getOrgFinancialProducts` / `setOrgFinancialProduct`: restrict `LANDLORD_FINANCING` to `AGENCY` orgs (422 for other kinds).
  - `applyPartnerDecision`, `applyPartnerPayment`, `approveSentSimulated`, `reportApprovedSimulated`: handle landlord referrals, cap `/payment` at `requestedAmountMinor`, skip payment linking, notify `landlord.userId` (`actionUrl: '/owner'`, never staff).
  - `linkPaidReferrals`: filters `r."tenantId" IS NOT NULL`.
  - `listReferralsForAdmin`: skips `notReceivedDays` for `LANDLORD_FINANCING` and shows landlord name when `landlordId` is set.
  - `TenantPartnersService`: excludes `LANDLORD_FINANCING` and ignores landlord rows.
- **Agency landlord endpoints & delete guard (`backend/src/modules/portfolio/landlords/landlords.service.ts`, `landlords.controller.ts`)**:
  - `GET /api/v1/landlords/:id/financing` (`landlords:view`) — returns only `available` and latest agency `request` (never decision/amount/payment or landlord-started referrals).
  - `POST /api/v1/landlords/:id/financing-requests` (`landlords:update`, step-up, audited `landlord.financing.request`, notifies landlord in-app + push with `actionUrl: '/owner'`, no SMS).
  - `POST /api/v1/landlords/:id/financing-requests/:requestId/cancel` (`landlords:update`, row-locked `REQUESTED -> CANCELLED`, audited `landlord.financing.cancel`).
  - `LandlordsService.remove`: checks consents, requests, and referrals inside its transaction and refuses with `409 LANDLORD_HAS_RECORDS`.
- **Web UI**:
  - `frontend/src/features/owner/OwnerPartnerOffers.tsx` + `ownerPartnerRules.ts` mounted in `OwnerPortal.tsx`: offer card, agency request card, consent screen (whole-shillings input converting to minor units, §5 fields + remittance table, optional `"{agency} will see whether you agree or decline."` line), referral status card, and "Your consents" with withdraw.
  - `frontend/src/features/landlords/LandlordDetailPage.tsx`: `LandlordFinancingLine` for all states + step-up suggest & cancel wiring.
  - `frontend/src/features/settings/PartnerOffersSection.tsx` & `OrganizationPage.tsx`: `LANDLORD_FINANCING` row shown only to `AGENCY` organisations with exact saved toasts.
  - `frontend/src/features/admin/partnersApi.ts`, `AdminPartnersPage.tsx`, `OrganizationDetailPage.tsx`: `LANDLORD_FINANCING` ("Landlord financing") support across partner editor, referral filter, and org detail.
- **Docs**: updated `docs/partners-api.md` with `LANDLORD_FINANCING`, its §5 `data` payload, direct disbursement/collection, and `requestedAmountMinor` `/payment` cap.

### Tests added
- **Unit** (`backend/src/modules/partners/partners.rules.spec.ts`): slice 6 tests 1–4.
- **E2E** (`backend/test/partners-6.e2e-spec.ts`): tests 5–11 (including plan review changes 1, 2, and 3: offer returns after `PAID`, Agree vs Cancel race on `partner_consent_requests`, and minor-unit whole-shilling 422 validation).
- **Web** (`frontend/src/features/owner/ownerPartnerOffers.test.ts`): test 12 covering offer card, request card, consent screen & shilling conversion, referral status, consents list, every `LandlordFinancingLine` state, and agency-only Settings row.
- No existing tests were edited.

### Verification run
- `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build`: **passed** (112 unit test files / 680 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build`: **passed** (0 warnings/errors, 103 test files).
- `cd backend && npm run test:e2e` (whole suite, single run): **passed** (99 files / 764 tests).

### Fixed after review (Claude)

- **Request expiry dates showed as "—".** The landlord's request card ("Expires on …") and the agency's "Waiting for {landlord} (until …)" line passed the full `expiresAt` timestamp to `formatDay`, which only takes a `YYYY-MM-DD` day. Both now use `formatDay(todayInNairobi(new Date(expiresAt)))`, as slice 5 does, covered by a web review test with an expiry that falls on the next day in Nairobi.
- **Tests added for gaps mutation testing found.** These were missing tests, not wrong code:
  - e2e test 12:
    - an ended tenancy doesn't count in `occupiedUnits`;
    - `managedSince` is the earliest of two agreements;
    - a declined request can't be previewed, and staff can't cancel it (409 `REQUEST_NOT_OPEN`);
    - a request made with one lender is hidden and refused once another lender replaces it;
    - a landlord with only a cancelled request can't be deleted;
    - the simulated lender's approval notifies the landlord and no one else;
    - a `LANDLORD` organisation isn't offered the product in settings;
  - the web review test also checks the offer card's heading. The old check matched its `aria-label` too.
- **Mutation testing:** 39 mutants across:
  - the rules;
  - the landlord partner service;
  - the partner service and job;
  - the tenant service;
  - the agency landlord service;
  - the web.

  At first 28 were killed and 11 survived. One of them behaves exactly like the real code, so no test can catch it: dropping the consent count from the landlord delete guard. A consent is always created together with its referral, so the referral count already refuses the delete. The other ten, plus two mutants of the date fix, are all killed now.
- **Known and left as is:**
  - **The agency can sometimes infer a landlord-started request.** Per §3, the agency can't send a request while the landlord has an open referral, so its "Suggest an advance" button disappears. If the agency knows every other condition holds, it can infer that the landlord has a financing request open. Closing this would mean letting staff send a request that then fails for the landlord, so it's left as the brief specified.
  - **An agency request stays waiting if the landlord starts on their own.** The agency keeps seeing "Waiting for {landlord}" until it expires or is cancelled, which avoids revealing the landlord's own referral.

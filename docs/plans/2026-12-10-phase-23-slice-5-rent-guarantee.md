# Phase 23, slice 5: landlord rent-guarantee insurance

The fifth slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its decisions
first. Slice 4 (`docs/plans/2026-12-10-phase-23-slice-4-contents-insurance.md`) built insurance
referrals on a tenancy, `InsurancePolicy` and the insurer's policy reports. This slice reuses
them. Slices 1 to 3 built the rest of the machinery (`backend/src/modules/partners/`).

**The feature:** an organisation can insure a tenancy's rent with a licensed insurer, with the
tenant's agreement.

1. On a tenancy, staff choose **"Get rent-guarantee cover"**. KodiHQ asks the tenant.
2. The tenant sees the request in their portal, with exactly what would be sent, and agrees or
   declines.
3. If they agree, a referral goes to the insurer, as in slice 4. The insurer deals with the
   organisation, which is the policyholder and pays the premium outside KodiHQ.
4. The insurer reports its decision and the policy. The organisation sees both on the tenancy;
   the tenant sees the policy.

**What's different from slices 1 to 4:** the organisation asks and is the insurer's customer,
so it sees its own request, the insurer's decision and the policy. It never sees the data sent
or the commission.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. The product

- `FinancialProduct` gains `RENT_GUARANTEE_INSURANCE`. Add it to `INSURANCE_PRODUCTS`: an IRA
  licence, no amount range, the slice 4 labels in the superadmin's form.
- Organisations opt in per product, as now (owner, step-up code).

### 2. The request

A new org-scoped model, **`PartnerConsentRequest`** (add to `ORG_SCOPED_MODELS`):

- `id`, `orgId`, `tenancyId`, `tenantId`, `partnerId`, `product`;
- `requestedById` (the staff user) and `requestedAt`;
- `expiresAt`: 14 days later (`CONSENT_REQUEST_DAYS = 14`);
- `status`: `REQUESTED` | `AGREED` | `DECLINED` | `EXPIRED` | `CANCELLED`;
- `answeredAt`, and `referralId` (unique, set on "Agree");
- a partial unique index: one `REQUESTED` request per tenancy and product.

**Staff can request when:**
- the organisation has the product on, and a partner for it is enabled;
- the tenancy is `ACTIVE` and an occupancy tenancy;
- there's no `REQUESTED` request and no open referral for the tenancy and product;
- there's no policy for the product, not cancelled, covering today + 30 days (as in slice 4).

**Rules for the request:**
- Requesting needs `tenancies:update` and a step-up code. It's audited
  (`tenancy.rent_guarantee.request`), and only for tenancies in the staff member's property
  scope.
- Staff can cancel a `REQUESTED` request (`tenancies:update`, audited).
- The tenant gets an in-app and push notice: "{organisation} asks you to share your rent record
  with {insurer} for rent-guarantee insurance". No SMS.
- **Moving the status:**
  - "Agree" sets `AGREED`, and "Decline" sets `DECLINED`. Both set `answeredAt`.
  - Agreeing creates the consent and the referral in the same transaction, from
    `REQUESTED` only, with a conditional update.
  - The partner job marks `REQUESTED` past `expiresAt` as `EXPIRED`, with a conditional update.
  - A request that isn't `REQUESTED` can't be answered; that returns 409
    `REQUEST_NOT_OPEN`.

### 3. What the insurer receives

`RentGuaranteeReferralData`, from one builder used by both the tenant's preview and "Agree":

```json
{
  "fullName": "Amina Ochieng",
  "phone": "+254712000001",
  "email": "amina@example.com",
  "organizationName": "Kilimani Estates",
  "organizationPhone": "+254700000000",
  "organizationEmail": "office@kilimani.example",
  "propertyName": "Kilimani Heights",
  "location": "Argwings Kodhek Rd",
  "county": "Nairobi",
  "unitNumber": "A1",
  "monthlyRentMinor": 2500000,
  "tenancyStartDate": "2026-01-01",
  "leaseEndDate": "2027-12-31",
  "paymentHistory12m": { "invoices": 12, "paidOnTime": 11, "paidLate": 1, "unpaid": 0 }
}
```

- **The organisation's business phone and email** (`Organization.phone`, `.email`) are how the
  insurer reaches its customer. **Never a staff member's details.**
- The payment history uses the same figures as rent advance (`certificateFigures`, the last 12
  months).
- **Never the tenant's ID number.** The insurer contacts the tenant itself if it needs to check
  anything.

### 4. Consent

`RENT_GUARANTEE_CONSENT_V1`, from `consentTextForRentGuarantee(insurerName, organizationName)`:

> {organisation} has asked to insure the rent for my home with {insurer}. I agree that KodiHQ
> may share my name, phone number, email address, my home's property name, location, county
> and unit number, my monthly rent, my tenancy start and lease end dates, and a summary of my
> rent payments over the last 12 months with {insurer} so they can offer {organisation}
> rent-guarantee insurance. {organisation} will see whether I agree or decline. KodiHQ doesn't
> sell insurance. {insurer} handles my details under its own privacy policy from then on.

- The consent belongs to the tenant, as now.
- **Withdrawing it** stops further sharing and tells the insurer, as now. **The policy stays
  visible to the organisation,** because the organisation is the policyholder. This is unlike
  slice 4.

### 5. Decisions and the policy

- **The insurer answers as in slices 1 and 4:** status `APPROVED` with a link, `DECLINED`,
  `EXPIRED`, then the policy (`/policy`) and its cancellation (`/policy/cancel`). The partner
  API is unchanged, and `/payment` still returns 409 `PAYMENT_NOT_APPLICABLE`.
- **The insurer's link is for the organisation,** the policyholder. Notices of the decision and
  the policy go to the staff member who requested, in-app: "{insurer} answered your
  rent-guarantee request for {property} {unit}" and "{insurer} issued rent-guarantee policy
  {number} for {property} {unit}". The tenant gets the policy notice too.
- **`InsurancePolicy` gains `product`.** Backfill the slice 4 rows as `CONTENTS_INSURANCE`, then
  make it required.
- **Every slice 4 policy query must filter by product:**
  - contents insurance eligibility;
  - the tenancy detail's `contentsInsurance`;
  - the tenant's policies;
  - the commission report.

  Otherwise a rent-guarantee policy would count as contents cover. List each query in your
  plan.
- **Commission:** the reported value or the revenue share of the premium, as in slice 4. It's
  in the commission report under the insurer's own row.
- **Simulated:** as in slice 4. Approve on one run, issue a `SIM-` policy on the next.

### 6. Routes

- **Organisation**, in the tenancies controller:
  - `POST /tenancies/:id/rent-guarantee` (`tenancies:update`, step-up) creates a request. It
    returns 409 `RENT_GUARANTEE_NOT_AVAILABLE` when §2's conditions don't hold.
  - `POST /tenancies/:id/rent-guarantee/:requestId/cancel` (`tenancies:update`).
  - `GET /tenancies/:id` adds **`rentGuarantee`**:
    - `available` (whether staff can request now);
    - `request`: the latest request, with `status`, `requestedAt`, `expiresAt` and
      `answeredAt`;
    - `decision` once the tenant agreed: the referral's `status`, `partnerLink` and
      `partnerMessage`;
    - `policy`: as slice 4's `contentsInsurance`, but not hidden on withdrawal;
    - **never the payload, the consent, the commission or the premium.**
- **Tenant:**
  - `GET .../partner-offers` adds `requests`: open rent-guarantee requests, with the
    organisation, the insurer, the unit and `expiresAt`. Its `policies` include rent-guarantee
    policies, with their `product`.
  - `GET .../partner-offers/preview?product=RENT_GUARANTEE_INSURANCE&requestId=` and
    `POST .../partner-offers/referrals { product, requestId }`. Rent guarantee needs
    `requestId` and no `invoiceId` or `tenancyId`; the other products are unchanged, otherwise
    422.
  - `POST .../partner-offers/requests/:requestId/decline`.
  - "Agree" and "Decline" lock the request row and check it's still `REQUESTED`.
- **Superadmin:** unchanged, apart from the product in the lists, filters and labels.

### 7. What each person sees

- **Organisation**, on the tenancy (`features/tenants/TenantDetailPage.tsx`):
  - a **"Rent guarantee"** line with "Get rent-guarantee cover" when `available`, behind a
    step-up code;
  - then "Waiting for the tenant (until {date})" with "Cancel request", "The tenant declined",
    "The request expired" or "Cancelled";
  - after agreement, "Sent to {insurer}", "{insurer} approved: continue on their site" with the
    link, "{insurer} declined" or "Expired";
  - then the policy line, as in slice 4;
  - Settings → Partner offers shows a row for rent guarantee. Wording: "Rent-guarantee cover
    turned on for your organisation." / "Rent-guarantee cover turned off."
- **Tenant (web portal):**
  - a card **"{organisation} asks to share your rent record"**, with the insurer, its licence,
    and "Review" and "Decline";
  - the consent screen lists the §3 fields with their values;
  - after issue, the policy card reads "Rent guarantee for {organisation}: {insurer} · policy
    {number} · cover {start} to {end}".
- **Superadmin:** the product's label, "Rent guarantee", everywhere products are shown.

### 8. Docs

`docs/partners-api.md`: the `RENT_GUARANTEE_INSURANCE` product and its `data` (§3), and that
the insurer's customer is the organisation (`organizationPhone`, `organizationEmail`).

## Out of scope

- **Claims** under the policy, and arrears reports to the insurer.
- **Agencies' landlords:** for an agency, the policyholder is the agency. How it arranges cover
  for its landlord is between the agency and the insurer. The owner portal doesn't show it.
- **SMS** for the request.
- **Recording premiums,** and undoing commission on cancellation.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations (a new enum value can't be used in the migration that adds it);
   - every new or changed route with its guard;
   - the request's status changes and what moves each one;
   - every slice 4 policy query and how it filters by product;
   - what the organisation can read and how it's kept from the payload, consent and
     commission;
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

- **Slice 4:**
  - `INSURANCE_PRODUCTS`, `isContentsInsuranceEligible` and `hasCoveringPolicy`;
  - `buildInsuranceSnapshot`;
  - `InsurancePolicy`;
  - `applyPartnerPolicy` and `applyPolicyCancel`;
  - the tenancy detail's `contentsInsurance` (`TenanciesService.get`);
  - the delete guard in `TenanciesService.remove`;
  - `backend/test/partners-4.e2e-spec.ts`.
- **Payment history figures:** `certificateFigures`, as the rent advance snapshot uses it.
- **Earlier slices:** `backend/src/modules/partners/`, `backend/test/partners-1` to
  `partners-4`, and `raceAgainstRowLock` in `backend/test/helpers.ts`, which can lock a
  referral or an `insurance_policies` row. Extend it if you need another table.
- **Web:**
  - `features/tenant/PartnerOffers.tsx`;
  - `features/tenants/TenantDetailPage.tsx`;
  - `features/settings/PartnerOffersSection.tsx`;
  - `features/admin/AdminPartnersPage.tsx`, `partnersApi.ts` and `OrganizationDetailPage.tsx`.

## Tests that must exist

**Unit**
1. **Requesting:**
   - each condition in §2, alone, makes the request unavailable;
   - a rent-guarantee policy doesn't hide contents insurance, and the reverse.
2. The payload has exactly the §3 keys: no ID number, and no staff member's details.
3. The consent text names the organisation and the insurer, every shared field, and that the
   organisation sees the answer. The version is `RENT_GUARANTEE_CONSENT_V1`.
4. A rent-guarantee partner needs an IRA licence and no amount range.

**E2E** (`partners-5.e2e-spec.ts`)
5. **Request and agreement:**
   - staff request with a step-up code (audited);
   - the tenant is notified and sees the request;
   - the preview shows exactly the §3 data;
   - "Agree" stores the consent (product, V1) and a referral on the tenancy, and the request is
     `AGREED`;
   - the webhook has exactly the §3 keys, with the organisation's business phone and email and
     no staff details;
   - the organisation's tenancy shows "Sent to {insurer}".
6. **Request rules:**
   - without `tenancies:update`: 403;
   - without step-up: refused;
   - a second request while one is open: 409;
   - with the product off or a tenancy on notice: 409 `RENT_GUARANTEE_NOT_AVAILABLE`;
   - a tenancy outside the staff member's property scope: 404.
7. **Declining, expiring, cancelling:**
   - the tenant declines, and the organisation sees "The tenant declined";
   - a request 15 days old is `EXPIRED` after the job runs;
   - staff cancel an open request;
   - "Agree" or "Decline" on a request that isn't `REQUESTED` returns 409 `REQUEST_NOT_OPEN`;
   - an "Agree" racing a cancellation (`raceAgainstRowLock` on the request row) leaves one
     outcome only.
8. **The insurer's answer and the policy:**
   - approved with a link: the organisation's tenancy shows it, and the requester is notified;
   - the policy is reported: the organisation and the tenant both see it, and the commission is
     in the report;
   - the organisation's tenancy shows no payload, consent, commission or premium;
   - the contents insurance offer is still shown to the tenant (separate products).
9. **Withdrawal:** the tenant withdraws consent after issue. The insurer is told, and the
   policy stays on the organisation's tenancy.
10. **Simulated:** a simulated insurer approves on one run and issues a `SIM-` policy on the
    next.
11. **Isolation:**
    - another organisation can't read or answer the request;
    - another tenant can't see or answer it;
    - a tenancy with a request or referral can't be deleted (409 `TENANCY_HAS_RECORDS`).

**Web**
12. The organisation's rent guarantee line in each state, the tenant's request card and
    consent fields, the policy card's wording, and the settings row.

## Legal / Compliance

- **Consent the landlord asks for:** a tenant may not feel free to say no to their landlord.
  Legal must confirm that consent is the right lawful basis here, and review the wording (V1 is
  a placeholder). The consent screen says plainly that the organisation will see the answer.
- **IRA:** as for slice 4, confirm KodiHQ's position on insurance referrals and commission
  before a partner is switched on.
- **The organisation's business contact** goes to the insurer as its customer. No staff
  member's personal data is sent.
- **Google Play:** web only, as before.

## Plan review changes (added at plan review)

1. **The preview and "Agree" re-check the request, not only its status.** Use the snapshot,
   locked as now.
   - Refuse with 409 `OFFER_NO_LONGER_AVAILABLE` when any of these no longer holds:
     - the organisation has the product on;
     - the request's partner (`request.partnerId`) is still the enabled partner for the
       product;
     - the tenancy is `ACTIVE`.

     Otherwise the tenant would agree to a consent text naming an insurer that's no longer
     switched on.
   - `listOffers` lists only requests that would pass these checks.
   - Add these to e2e test 7: the product turned off, and the partner disabled, after the
     request.
2. **For rent guarantee, the insurer's decision goes to the requester, not the tenant.**
   - `applyPartnerDecision` and the simulated approval in `approveSentSimulated` both send the
     tenant "{lender} answered your request" today. For this product they must not: the tenant
     didn't ask.
   - Only the policy notice goes to both.
   - Notify the requester only while they're still a member of the organisation.
   - Add these to e2e tests 8 and 10.
3. **A withdrawn agreement shows to the organisation.**
   - Withdrawing consent moves a `PENDING` or `SENT` referral to `WITHDRAWN`. The
     organisation's tenancy then shows "The tenant withdrew their agreement".
   - Add it to e2e test 9 for a referral withdrawn before the insurer answers.
4. **`requestedById`:** follow the schema's convention for staff references
   (`createdById` on planned jobs): nullable, `ON DELETE SET NULL`.

## Progress

**Status:** Complete (2026-12-10). All four plan review changes applied. No `git commit` or `git push` run.

### What was built

- **Schema & migrations:**
  - `backend/prisma/schema.prisma`: added `RENT_GUARANTEE_INSURANCE` to `FinancialProduct`, `PartnerConsentRequestStatus` enum, `InsurancePolicy.product` (required), and org-scoped `PartnerConsentRequest` (`partner_consent_requests`, registered in `ORG_SCOPED_MODELS`) with nullable `requestedById` (`ON DELETE SET NULL`, review change 4).
  - `backend/prisma/migrations/20270206090000_partner_rent_guarantee_enums/migration.sql` and `backend/prisma/migrations/20270206090100_partner_rent_guarantee/migration.sql` (backfills existing `insurance_policies` as `CONTENTS_INSURANCE`, adds `partner_consent_requests` with partial unique index `partner_consent_requests_tenancy_open_uidx`). Applied to both `hodi_dev` and `hodi_test` (111 migrations total).
- **Backend rules & services:**
  - `backend/src/modules/partners/partners.rules.ts`: added `RENT_GUARANTEE_INSURANCE` to `INSURANCE_PRODUCTS`, `RENT_GUARANTEE_CONSENT_V1`, `CONSENT_REQUEST_DAYS = 14`, `RentGuaranteeReferralData`, `consentTextForRentGuarantee`, `buildRentGuaranteeReferralData` (exact §3 keys, organisation business phone/email, no ID number or staff details), `isRentGuaranteeAvailable`, and product-filtered `hasCoveringPolicy`.
  - `backend/src/modules/partners/partners.dto.ts`: added optional `requestId` on preview and referral create DTOs.
  - `backend/src/modules/portfolio/tenancies/tenancies.service.ts` & `tenancies.controller.ts`:
    - `POST /tenancies/:id/rent-guarantee` (`tenancies:update`, step-up, property-scoped, audited `tenancy.rent_guarantee.request`, in-app+push notice to tenant).
    - `POST /tenancies/:id/rent-guarantee/:requestId/cancel` (`tenancies:update`, property-scoped, row-locked conditional `WHERE status = 'REQUESTED'`, audited `tenancy.rent_guarantee.cancel`).
    - `GET /tenancies/:id`: `contentsInsurance` filtered by `product: 'CONTENTS_INSURANCE'`; added `rentGuarantee` (`available`, `request`, `decision`, `policy` — policy stays visible after consent withdrawal, and no payload/consent/commission/premium is ever selected or returned).
    - `DELETE /tenancies/:id`: also checks `partnerConsentRequest` count and refuses with neutral `409 TENANCY_HAS_RECORDS`.
  - `backend/src/modules/partners/tenant-partners.service.ts` & `partners.controllers.ts`:
    - `listOffers`: returns open `requests` filtered by org product on, matching enabled partner, and `ACTIVE` occupancy tenancy (review change 1); filters `CONTENTS_INSURANCE` policies by product; includes `product` on returned `policies`.
    - `buildRentGuaranteeSnapshot`: shared by preview and "Agree"; re-checks `REQUESTED` status (`409 REQUEST_NOT_OPEN`), org product on, `request.partnerId` still the enabled partner, and tenancy `ACTIVE` (`409 OFFER_NO_LONGER_AVAILABLE`, review change 1).
    - `createReferral`: locks `partner_consent_requests` row `FOR UPDATE`, creates consent (`RENT_GUARANTEE_CONSENT_V1`) + referral + conditional `REQUESTED -> AGREED` in one transaction.
    - `POST /tenant/accounts/:id/partner-offers/requests/:requestId/decline`: locks row `FOR UPDATE` + conditional `REQUESTED -> DECLINED`.
  - `backend/src/modules/partners/partners.service.ts` & `partner-referrals-job.service.ts`:
    - Sets `product: ref.product` when creating `InsurancePolicy`.
    - Decision notifications for `RENT_GUARANTEE_INSURANCE` (in both `applyPartnerDecision` and `approveSentSimulated`) go to the requester only while still an active org member, never to the tenant; policy notifications go to both (review change 2).
    - `expireConsentRequests` pass marks `REQUESTED` past `expiresAt` as `EXPIRED`.
- **Frontend:**
  - `frontend/src/features/tenants/TenantDetailPage.tsx`: `TenancyRentGuaranteeLine` (all states including `"The tenant withdrew their agreement"`, review change 3) with step-up request and cancel actions.
  - `frontend/src/features/tenant/PartnerOffers.tsx`: `RentGuaranteeRequestCard`, §3 consent view, rent-guarantee wording on `InsurancePolicyCard`, dashboard request/decline wiring.
  - `frontend/src/features/settings/PartnerOffersSection.tsx`: `Rent guarantee` row and §7 toast wording.
  - `frontend/src/features/admin/partnersApi.ts`, `AdminPartnersPage.tsx`, `OrganizationDetailPage.tsx`: `Rent guarantee` label, insurance form fields without amount range, and manual policy actions.
- **Docs:** updated `docs/partners-api.md` with `RENT_GUARANTEE_INSURANCE` payload and customer contact details.

### Verification

- **Backend format, typecheck, lint, unit tests, build:** `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings, 0 errors; 112 unit test files, 676 tests, including slice 5 unit tests 1–4 in `partners.rules.spec.ts`).
- **Frontend typecheck, lint, unit tests, build:** `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 warnings, 0 errors; 102 test files including Web test 12 in `partnerOffers.test.ts` and `partners.test.ts`).
- **Full backend E2E suite:** `cd backend && npm run test:e2e` — passed (98 files, 756 tests, including all 7 tests in `backend/test/partners-5.e2e-spec.ts`).

### Fixed after review (Claude)

- **Tenants no longer see the insurer's link and message for rent guarantee.**
  - Before: the tenant's `GET .../partner-offers` returned the approval `partnerLink` and `partnerMessage`, which are meant for the organisation (the policyholder). The message can carry a premium quote. The tenant's card also said "{insurer} approved: continue on their site".
  - Now: both fields are `null` for `RENT_GUARANTEE_INSURANCE`, and the card reads "{insurer} approved the request".
  - Covered by e2e test 12 and a web review test.
- **Request expiry dates show the Nairobi day.** Both the tenant's request card and the organisation's "Waiting for the tenant (until …)" line cut the UTC timestamp down to its date. A request sent between midnight and 03:00 Nairobi time showed the day before. Both now use `todayInNairobi(new Date(expiresAt))`, covered by two web review tests.
- **The doc comment for `listConsents`** had ended up above `declineConsentRequest`. It's back on `listConsents`, and `declineConsentRequest` has its own.
- **Tests added for gaps mutation testing found.** These were missing tests, not wrong code:
  - the unit payload test now checks values: the organisation's phone and email, not only the keys;
  - e2e test 12:
    - a fresh request survives a job run;
    - "Agree" with both `requestId` and `tenancyId` is 422;
    - a tenancy put on notice after the request hides it, and the preview gets 409 `OFFER_NO_LONGER_AVAILABLE`;
    - staff cancelling a declined request get 409 `REQUEST_NOT_OPEN`;
    - staff can't request again while the agreed referral is open;
    - the contents insurance preview still works on a tenancy with rent-guarantee cover;
    - a request made with one insurer is hidden and refused once a different insurer replaces it.
- **Mutation testing:** 36 mutants across:
  - the rules;
  - the tenant service;
  - the partner service and job;
  - the tenancy service;
  - the web.

  At first 25 were killed and 11 survived. Two of the survivors behave exactly like the real code, so no test can catch them:
  - dropping `status: 'REQUESTED'` from "Agree"'s update: the request row is locked and re-read first;
  - dropping the `AGREED` check on the organisation's `decision`: `referralId` is only ever set with `AGREED`.

  The other nine, plus four mutants of the fixes above, are all killed now.
- **Known and left as is:**
  - A request past `expiresAt` can still be answered until the next job run, which is at most a minute later.
  - One run of the full e2e suite had a flaky failure in `walk-ins.e2e-spec.ts` (phase 27). It passed when run alone, and this slice doesn't touch it.

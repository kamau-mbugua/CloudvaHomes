# Phase 23, slice 1: partners, opt-in, consent and rent-advance referrals

The first slice of Phase 23. Plan: `docs/plans/2026-12-10-phase-23-plan.md`. Read its
decisions first; this brief only adds what slice 1 needs.

**The feature:** the superadmin adds a financial partner. An organisation's owner turns on
"rent advance". A tenant with rent to pay sees "Need more time?" in the web portal, reads the
partner's terms and what would be sent, agrees, and KodiHQ sends the referral. The partner
answers through its own API (or the superadmin records its answer), and the tenant sees it,
with the partner's link to continue. No money moves in this slice. The partner's payment is
slice 2.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. The data

**`FinancialPartner`** is a platform row, not org-scoped:

- name, `product` (`FinancialProduct`: `RENT_ADVANCE` only in this slice; later slices add
  theirs), `connection` (`API`, `MANUAL` or `SIMULATED`), `revenueShareBps`;
- `licenceAuthority` (`CBK` or `IRA`) and `licenceNumber`;
- `privacyPolicyUrl`;
- the terms shown to tenants, as the partner gives them: `lenderName`, `costSummary`,
  `repaymentTerms`;
- `minAmount` and `maxAmount` (minor units);
- for `API`:
  - `endpointUrl`;
  - `signingSecretEnc` (encrypted);
  - `inboundKeyHash` and `inboundKeyPrefix`;
- `enabled` and `enabledAt`.

Rules:

- **At most one enabled partner per product.** Enabling a second one is 409
  `PARTNER_PRODUCT_TAKEN`.
- **Enabling needs:**
  - the licence;
  - for loan products, `CBK` as the authority;
  - the terms fields;
  - the privacy policy URL;
  - for `API`, the endpoint and the secret.
  Otherwise it is 422, listing what's missing.
- `SIMULATED` is refused in production.

**`OrgFinancialProduct`** (org-scoped): `product`, `enabledAt`, `enabledById`. A row means
on; turning it off deletes the row.

**`PartnerConsent`** (org-scoped, because the data is the organisation's):

- `userId`, `tenantId`, `partnerId`, `product`;
- `textVersion` and `textHash`;
- `givenAt`, `ip`, `userAgent`;
- `withdrawnAt`.

**`Referral`** (org-scoped):

- `tenantId`, `partnerId`, `product`, `consentId`, `invoiceId`;
- `status`;
- `payloadEnc`: what was sent, encrypted with `FieldCipher`, context `${orgId}:referral:${id}`;
- `partnerReference`, `partnerLink`, `partnerMessage`;
- delivery: `attempts`, `nextAttemptAt`, `lastError`, `sentAt`;
- `statusAt`, `createdAt`.

**Status:** `PENDING` (waiting to be sent) → `SENT` → `APPROVED`, `DECLINED` or `EXPIRED`.

- `FAILED`: not delivered within 24 hours.
- `WITHDRAWN`: the consent was withdrawn before a decision.

At most one open referral (`PENDING`, `SENT` or `APPROVED`) per tenant and invoice.

### 2. Who sees what

- **The organisation never sees referrals or consents:** a tenant asking for credit is
  private. Slice 2 shows only the partner's payment, like any other payment.
- **The superadmin** sees:
  - partners;
  - each organisation's products, on the organisation's page;
  - referrals, with the tenant's name and phone hidden except when downloading a manual one.
- **The tenant** sees their own referrals and consents.

### 3. The superadmin (web `features/admin`, API `platform/partners`)

`@PlatformAdminOnly()`. The page is "Partners".

- **List, create and edit partners.** Every change is audited.
- **Enable and disable** need a step-up code.
- **`API` partners:**
  - "New signing secret" and "New partner key" each need a step-up code;
  - each is shown once;
  - the key is `kpp_` + 32 random bytes, stored as SHA-256 like phase 25's keys.
- **The partner's endpoint** must pass `assertWebhookUrl`.
- **Referrals:** filter by partner and status, showing status, dates and the partner's
  reference.
  - For `MANUAL` partners, "Download" returns the referral's JSON and marks it `SENT`. It
    needs a step-up code and is audited.
  - "Record outcome" sets `APPROVED` (reference and link), `DECLINED` or `EXPIRED`. It is
    audited.
- **The organisation's page** lists the products it has turned on.

### 4. The organisation (Settings → Organisation)

A "Partner offers" section, visible only when a partner for the product is enabled.

- It explains in two sentences what rent advance is:
  - a licensed partner pays the rent and the tenant repays the partner;
  - the organisation never sees who asks.
- A switch turns it on, using `@OwnerOnly()` and a step-up code. It is audited as
  `org.financial_product.on` / `.off`.
- The routes are `GET` and `PUT organization/financial-products`, beside the existing
  `organization` controller.

### 5. The tenant (web portal)

**"Need more time?"** shows on the tenant's dashboard and on an unpaid invoice when all of
these hold:

- the organisation has `RENT_ADVANCE` on;
- an enabled partner exists;
- the invoice is unpaid, its balance is between the partner's `minAmount` and `maxAmount`,
  and it belongs to an active tenancy;
- the tenant has no open referral for it.

**Opening it shows:**

- the lender's name and licence, `costSummary` and `repaymentTerms`;
- the partner's privacy policy link;
- **what will be sent:**
  - name, phone and email;
  - the organisation's name and the home's county;
  - the amount due and its due date;
  - the monthly rent;
  - the last 12 months' figures: invoices, paid on time, paid late, unpaid.

  Each item shows the tenant's actual values.
- "KodiHQ doesn't lend money. <lender> decides and sets the terms, and handles your details
  under its own privacy policy from then on."

**"Agree and send my details"** records the consent and creates the referral (`PENDING`) in
one transaction. The consent text is versioned in code (`RENT_ADVANCE_CONSENT_V1`), and its
SHA-256 is stored.

**The referral's card** then shows its status:

- "Sent to <lender>";
- "<lender> approved: continue on their site", with a button to `partnerLink`;
- "<lender> declined";
- "Expired";
- "Couldn't reach <lender>. Try again later."

**"Your consents"** on the tenant's profile lists each consent and its status, with
"Withdraw". Withdrawing:
- sets `withdrawnAt`;
- moves an open referral that has no decision to `WITHDRAWN`;
- tells an `API` partner (`referral.consent_withdrawn`).

**Routes:** under `tenant/accounts/:id/partner-offers` and `tenant/accounts/:id/consents`.
Each route checks the account is the caller's, as the existing tenant routes do.

### 6. Sending to an `API` partner

**A job every minute,** `internal/jobs/partner-referrals`, sends due referrals:

- `PENDING` with `nextAttemptAt` passed, and withdrawal notices;
- through `sendWebhook`, with the partner's signing secret in `X-KodiHQ-Signature`
  (`signWebhookPayload`);
- retries use `computeNextAttemptAt`;
- after 24 hours the referral is `FAILED`.

It is added to `infra/vm/cron/crontab` and listed in `infra/gcp/README.md`, as slice 5 of
Phase 24 did.

**The body:**
- `{ "type": "referral.created", "id": <referral id>, "product": "RENT_ADVANCE", "data": {…} }`,
  where `data` holds the fields in §5 only;
- for a withdrawal, `{ "type": "referral.consent_withdrawn", "id": … }`.

A 2xx marks it `SENT`.

**`SIMULATED` partners** need no network call. The job marks the referral `SENT`, and the
next run approves it with a link to `${APP_URL}/simulated-partner/<id>`, a plain page saying
it's a simulation.

### 7. The partner's API (`/api/partners/v1`)

`@Public()`, with its own guard:

- `Authorization: Bearer kpp_…`, matched by hash to an enabled `API` partner;
- 60 requests a minute per partner (`RateLimitBucket`);
- a partner sees only its own referrals: anything else is 404.

**Routes:**

- `GET referrals/:id`: status, reference and dates. Never the tenant's data again: the
  partner already has it.
- `POST referrals/:id/status` with
  `{ status: "APPROVED" | "DECLINED" | "EXPIRED", reference?, link?, message? }`.
  - `link` must be HTTPS, at most 2,048 characters.
  - `message` is at most 280 characters, shown to the tenant as plain text.
  - The change is allowed only from `SENT`, or `APPROVED` → `EXPIRED`.
  - Repeating the same status is 200 with no change.
  - A withdrawn referral is 409 `REFERRAL_WITHDRAWN`.
- **Errors** use KodiHQ's usual shape. These routes are not in the public OpenAPI document of
  phase 25. They get a short `docs/partners-api.md` for partners.

**Notifications:** a decision sends the tenant an in-app notice and a push through
`NotificationsService` ("<lender> answered your request"), not an SMS.

### 8. Configuration and permissions

- No new environment variables. Partners are rows.
- No organisation permissions beyond `@OwnerOnly()` for the switch. Tenant routes use the
  tenant's own access. Superadmin routes use `@PlatformAdminOnly()`.

## Out of scope

- **Any money:** the `PARTNER` payment method, journal account and commission are slice 2.
- **Deposit financing, insurance and landlord financing** (slices 3 to 5).
- **The Flutter app.**
- **Several partners per product,** or the tenant choosing between partners.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - every route with its guard;
   - how a referral moves through each status, and what moves it;
   - how the job claims referrals without two runs sending the same one;
   - how the partner guard finds the partner from the key;
   - the web pages and components you will add or change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.** Tests override `WEBHOOK_TRANSPORT`.
7. Don't touch `hodi_app/` or `mobile/`.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The payment certificate's figures:** `certificateFigures()` in
  `tenant-portal/payment-certificate.ts`.
- **Tenant portal routes:** `tenant-portal.controller.ts` (`tenant/accounts/:id/*`), and the
  web `features/tenant`.
- **Superadmin:** `platform/*` with `@PlatformAdminOnly()`; the web `features/admin`
  (`AdminShell.tsx`, `OrganizationDetailPage.tsx`).
- **Outgoing requests:**
  - `common/http/safe-webhook-request.ts` (`assertWebhookUrl`, `sendWebhook`,
    `WEBHOOK_TRANSPORT`);
  - `webhooks/webhooks.signing.ts`;
  - `webhooks/webhooks.rules.ts` (`computeNextAttemptAt`).
- **Hashed keys:** `api-keys` (phase 25). **Rate limits:** `RateLimitBucket`.
- **Jobs:** `JobsGuard` and `JobTokenVerifier` in the module's providers;
  `infra/vm/cron/crontab`.

## Tests that must exist

**Unit**
1. Eligibility: each condition in §5, alone, hides the offer.
2. The referral's data has exactly the §5 fields, and never an ID number.
3. Status changes: every allowed move, and every refused one.
4. Enabling a partner: each missing requirement in §1 is listed.

**E2E** (`partners-1.e2e-spec.ts`)
5. Superadmin:
   - creates a partner;
   - enabling without a licence is 422;
   - enabling a second `RENT_ADVANCE` partner is 409;
   - the secret and key are shown once, with step-up;
   - every change is audited;
   - a non-superadmin gets 403.
6. Organisation opt-in:
   - only an owner, with a step-up code;
   - the offer is hidden while it's off, and hidden again after turning it off;
   - each switch is audited.
7. Tenant:
   - the offer appears for an unpaid invoice in range;
   - agreeing stores the consent (version, hash, IP and device) and a `PENDING` referral;
   - a second referral for the same invoice is refused;
   - another tenant's account is 404.
8. API partner delivery:
   - the job sends a signed body with only the §5 fields, and a 2xx marks it `SENT`;
   - a failure retries;
   - after 24 hours it is `FAILED`;
   - two job runs at once send it once.
9. Partner API:
   - a wrong key is 401;
   - another partner's referral is 404;
   - `APPROVED` with an HTTPS link shows on the tenant's card and sends the in-app notice;
   - a non-HTTPS link is 422;
   - repeating a status is a no-op;
   - a decision on a withdrawn referral is 409;
   - the rate limit applies.
10. Withdrawal: the referral becomes `WITHDRAWN`, the partner gets the notice, and nothing
    else is sent.
11. Manual partner: download (step-up, audited) marks it `SENT`; recording the outcome
    updates the tenant's card.
12. Isolation:
    - the organisation's staff can't reach referrals or consents through any route;
    - another organisation's tenant sees nothing.
13. `SIMULATED`:
    - refused in production config;
    - outside production, it goes `PENDING` → `SENT` → `APPROVED` over two job runs.

**Web**
14. The offer card, the consent screen listing the actual values, the referral card in each
    status, and "Your consents" with "Withdraw".
15. The superadmin Partners page: secrets shown once, and "Download" only for manual
    partners.

## Legal / Compliance

- **Nothing reaches real people** until the owner tasks in the plan are done:
  - partners signed;
  - the consent wording reviewed by Legal;
  - data-sharing agreements and the privacy notice in place.
- **The consent text is a placeholder for Legal** (`RENT_ADVANCE_CONSENT_V1`). Changing it
  means a new version, and older consents keep the text they were given under.
- **Organisations can't see** who asked for credit.
- **The referral's data is stored encrypted.** It is shown to the superadmin only for manual
  partners, with a step-up code and an audit entry.

## Plan review changes (added at plan review)

The plan matches the brief: the migration and its two partial unique indexes, the routes and
guards, the job's `SKIP LOCKED` claims, and the partner guard. Build it with these changes:

1. **A withdrawal during a send must not be lost.** The job reads a referral as `PENDING`,
   then sends it. If the tenant withdraws in between:
   - the job's "mark `SENT`" must only update `WHERE status = 'PENDING'`;
   - if that updates nothing because the referral is now `WITHDRAWN`, but the partner got it
     (2xx), set `sentAt` and queue the withdrawal notice.

   Add an e2e case: withdraw while the fake transport is mid-send, then check the partner
   gets both the referral and the withdrawal notice.
2. **The partner is told about a withdrawal whenever it has the data,** that is, whenever
   `sentAt` is set, not only for undecided referrals:
   - a `PENDING` referral that was never sent gets no notice;
   - withdrawing after `APPROVED`, `DECLINED` or `EXPIRED` keeps that status but still sends
     the notice, because the partner still holds the data.

   For `MANUAL` partners, the superadmin's referral list shows "Consent withdrawn" with its
   date, so the superadmin can tell the partner.
3. **A partner may answer before KodiHQ has recorded the 2xx.** A partner that decides inside
   the delivery request would get 422. Accept a decision from `PENDING` too for `API`
   partners: the partner can only know the id if it was sent. In that case, set `sentAt` if
   it is empty. Add it to the status-change unit test.
4. **The consent screen and the sent data come from one function.** The preview and the
   stored `payloadEnc` are built by the same builder.
   - On "Agree", build it again inside the transaction and check the invoice is still
     eligible. If it isn't (paid in the meantime, say), refuse with 409
     `OFFER_NO_LONGER_AVAILABLE`.
   - The tenant agrees to the values they saw, so if the amount due changed, refuse with the
     same 409 and let the page reload.
5. **Web file names:** there is no `TenantInvoicePage.tsx` or `TenantProfilePage.tsx` file.
   - Invoices are rendered in `features/tenant/TenantPortal.tsx`.
   - `TenantProfilePage` is a component in `features/tenant/TenantMorePages.tsx`.

   Add the offer card and "Your consents" there. Don't create new page files for them.
6. **The partner API's prefix:** add `api/partners/v1/{*path}` to the `setGlobalPrefix`
   `exclude` list in `app.setup.ts`, as `api/public/v1` is. Keep it out of the public OpenAPI
   document.

## Progress

**Built (2026-12-10):**
- **Schema & migration (`20270202090000_partner_financial_products`):** Added enums `FinancialProduct`, `PartnerConnectionKind`, `PartnerLicenceAuthority`, `ReferralStatus` and tables `financial_partners` (platform-level, partial unique index on `product WHERE enabled = true`), `org_financial_products`, `partner_consents`, and `referrals` (partial unique index on `("tenantId", "invoiceId") WHERE status IN ('PENDING', 'SENT', 'APPROVED')`). Registered `OrgFinancialProduct`, `PartnerConsent`, and `Referral` in `ORG_SCOPED_MODELS`. Applied to `hodi_dev` and `hodi_test`.
- **Backend (`backend/src/modules/partners/`):**
  - `partners.rules.ts`: pure eligibility rules, §5 payload builder (`buildRentAdvanceReferralData`, never includes ID number), status transitions (including `API` partner decisions from `PENDING` per review change 3), enable requirements check, HTTPS URL validation, consent text (`RENT_ADVANCE_CONSENT_V1`) and SHA-256 hash.
  - `partner-api.guard.ts`: `@Public()` partner API guard matching `Authorization: Bearer kpp_...` by SHA-256 hash to an enabled `API` partner with 60 req/min per-partner `RateLimitService.hit`.
  - `partners.service.ts`: superadmin CRUD, step-up enable/disable, one-time signing secret and inbound key rotation, referrals list (with `consentWithdrawnAt` for `MANUAL` partners per review change 2, tenant PII hidden), step-up audited `MANUAL` download + outcome recording, organisation opt-in `GET`/`PUT /api/v1/organization/financial-products` (`@OwnerOnly()`, step-up, audited), and Partner API `GET /api/partners/v1/referrals/:id` and `POST /api/partners/v1/referrals/:id/status` (with in-app + push notification `"<lender> answered your request"`).
  - `tenant-partners.service.ts`: single snapshot builder shared by preview and "Agree" (review change 4), transactional `FOR UPDATE` re-check with `409 OFFER_NO_LONGER_AVAILABLE` on ineligibility or changed amount due, encrypted `payloadEnc` via `FieldCipher`, consent listing, and consent withdrawal (review change 2: notifies `API` partner whenever `sentAt` is set, never for unsent `PENDING`, keeps final status on `APPROVED`/`DECLINED`/`EXPIRED`).
  - `partner-referrals-job.service.ts`: `POST /api/v1/internal/jobs/partner-referrals` (`JobsGuard`) using `FOR UPDATE SKIP LOCKED` across simulated auto-approve, `PENDING` delivery via `sendWebhook` + `signWebhookPayload` (with review change 1 mid-send withdrawal race handling: conditional `WHERE status = 'PENDING'` update and queuing `referral.consent_withdrawn` if withdrawn mid-send), retries via `computeNextAttemptAt`, 24-hour `FAILED` cutoff, and `referral.consent_withdrawn` delivery.
  - Wired `PartnersModule` into `app.module.ts`, excluded `'api/partners/v1/{*path}'` in `app.setup.ts` (review change 6, kept out of public OpenAPI), exposed `financialProducts` on `GET /platform/organizations/:id` (`platform-admin.service.ts`).
- **Infra & docs:** Added `* * * * * /usr/local/bin/job.sh partner-referrals` to `infra/vm/cron/crontab`, documented `hodi-partner-referrals` in `infra/gcp/README.md`, and created `docs/partners-api.md`.
- **Frontend (`frontend/src/`):**
  - Superadmin **Partners** page (`features/admin/AdminPartnersPage.tsx`, `features/admin/partnersApi.ts`, nav entry in `app/navigation.ts` as superadmin-only, route `/admin/partners` in `App.tsx`) with Partners & Referrals tabs, one-time secret/key banner, `MANUAL`-only download, outcome dialog, and "Consent withdrawn" date badge.
  - Organisation detail page (`features/admin/OrganizationDetailPage.tsx`, `features/platform/types.ts`): shows enabled partner offers.
  - Organisation settings (`features/settings/PartnerOffersSection.tsx`, wired into `OrganizationPage.tsx`): hidden when no partner is enabled, two-sentence §4 explanation, owner-only step-up toggle.
  - Tenant portal (`features/tenant/PartnerOffers.tsx`, wired into `TenantDashboard.tsx`, `TenantInvoicePage` in `TenantPortal.tsx`, and `TenantProfilePage` in `TenantMorePages.tsx` per review change 5): "Need more time?" offer card, consent sheet with actual tenant values + disclaimer, referral status cards for all statuses, and "Your consents" with "Withdraw".
  - Simulated partner page (`features/tenant/SimulatedPartnerPage.tsx`, public route `/simulated-partner/:referralId`).
- **Tests:**
  - Unit (tests 1–4): `backend/src/modules/partners/partners.rules.spec.ts`.
  - E2E (tests 5–13 + mid-send withdrawal race, post-decision withdrawal, and changed-amount 409): `backend/test/partners-1.e2e-spec.ts`.
  - Web (tests 14–15): `frontend/src/features/tenant/partnerOffers.test.ts` and `frontend/src/features/admin/partners.test.ts`.

**Checks run:**
- `cd backend && npm run format && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 lint warnings/errors; 112 unit test files / 657 tests passed).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — passed (0 lint warnings/errors; 102 test files passed).
- `cd backend && npm run test:e2e` — passed (94 E2E test files / 715 tests passed).

**Not built / deferred:**
- Nothing from this slice was skipped. Money movement (`PARTNER` payment method, journal account, commission), other financial products, and Flutter remain out of scope for slice 1.

### Fixed after review (Claude)

Full checks before the fixes were green, as reported. The review found these. Each, except the
route paths, has a test that fails without the fix:

- **The tenant web flow called routes that don't exist.** The consent screen fetched
  `partner-offers/rent-advance/preview` and "Agree" posted to `partner-offers/rent-advance`;
  the backend serves `partner-offers/preview` and `partner-offers/referrals`. Both were 404, so
  no tenant could ever agree. The web tests rendered components with fixtures and never called
  the API. Fixed in `PartnerOffers.tsx`.
- **The consent screen showed no name** (it read `data.name`; the backend sends `fullName`)
  **and never showed the consent text** whose hash is stored as what the tenant agreed to. It
  now shows the text, which already ends with the "KodiHQ doesn't lend money…" sentence, so the
  separate `disclaimer` field is removed from the preview. Web test 14 updated.
- **A withdrawal could still be lost (plan review change 1, other side).** The withdrawal read
  the referral, then wrote it. If the job recorded the 2xx in between, the referral became
  `WITHDRAWN` with `sentAt` set and no notice. Withdrawal now uses conditional updates (the
  first locks the undecided rows), so a concurrent send is either seen or sees `WITHDRAWN`.
- **A partner's decision could overwrite a withdrawal.** The decision read `SENT`, then updated
  by id, turning a `WITHDRAWN` that landed meanwhile into `APPROVED`. It now updates only from
  the status it checked, and otherwise decides again on the fresh row (here, 409
  `REFERRAL_WITHDRAWN`).
- **A manual referral could be downloaded after the tenant withdrew consent,** handing out the
  tenant's details anyway. Download is now 409 `REFERRAL_WITHDRAWN` once consent is withdrawn.
- **Editing an enabled partner could remove its licence, terms or endpoint** while it stayed
  enabled. An edit that leaves an enabled partner short of the §1 requirements is now 422 and
  rolled back.
- **A closed organisation's tenants could still use the partner routes.** The account check now
  excludes closed organisations, as the existing tenant routes do.

Tests added to `partners-1.e2e-spec.ts`:
- 14: both races, made deterministic by holding the referral's row lock until the request
  blocks on it;
- 15: withdrawing after an API partner's decision keeps the decision and sends the notice (plan
  review change 2; test 10's title claimed this but didn't test it);
- 16: download after withdrawal, stripping an enabled partner, a closed organisation;
- 17 and 18: gaps the mutation run found:
  - a disabled partner's key;
  - disabling without a step-up code;
  - opting in with no enabled partner;
  - the endpoint URL guard;
  - offers hiding an invoice with an open referral;
  - another partner deciding on a referral;
  - "Agree" after the organisation turned the product off;
  - the simulation pass touching API referrals;
  - simulated partners in production.

**Mutation testing:** 45 mutants across the rules, partner guard, job, both services and the
consent screen. 35 were killed at first; the 10 survivors were all killed by tests 17 and 18.
Every review fix except the route paths is pinned by a mutant that reverts it.

**Checks after the fixes:** backend Prettier, tsc and lint clean, 657 unit tests; full e2e
94 files / 720 tests; frontend tsc and lint clean, 928 tests.

**Left as is:**
- `expectedAmountDueMinor` is optional in the API. The web always sends it.
- Route paths are checked by the e2e tests on the backend side only. The web has no API-level
  tests.

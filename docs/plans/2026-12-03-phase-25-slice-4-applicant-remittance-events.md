# Phase 25, slice 4: applicant and remittance events

The fourth slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §12 (Phase 25). Plan
and decisions: `docs/plans/2026-12-03-phase-25-plan.md`. Slices 1–3 (API keys, the public API,
writes, webhooks) are built.

This slice adds two public resources, **applicants** and **remittances**, and the two webhook
events that carry them: `applicant.created` and `remittance.paid`. Applicants are people who are
not yet tenants, so their public field list is deliberately short (section A).

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change (no migration is expected; say so if you need one);
   - the exact public field list for both shapes, and the select each one uses;
   - **every place an applicant row is created and every place a remittance becomes `PAID`**:
     file, method, the transaction it runs in, and where `emit` goes. Find all of them, not only
     the ones named below;
   - for each emit site, the request context it runs in (a signed-in user, the public site, or
     a Daraja callback with no user) and where its `orgId` comes from;
   - the existing tests you will edit and why. Only the ones listed under rule 7 are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - Existing API keys keep exactly the scopes they have. New keys don't get the two new scopes
     unless an owner ticks them.
   - An organisation with no webhook endpoint for these events sees no change and gets no outbox
     rows.
   - Within `v1` changes are additive only: no existing public field, path or event changes.
   - **Existing tests stay unedited, except these lists, which grow by the new items only:**
     - `EXPECTED_PUBLIC_OPENAPI_PATHS` in `test/public-api.e2e-spec.ts` and
       `test/public-api-writes.e2e-spec.ts` (four new paths), and the path count in test 13's
       title;
     - the LANDLORD events list in `test/webhooks.e2e-spec.ts` test 1 (`applicant.created`
       appended).
8. **Personal data.** Only the fields in section A leave KodiHQ. No ID numbers, income, employer,
   documents, notes, free text or details about third parties.

## What to build

### A. The two public shapes (`public-api.mappers.ts`, `public-api.dto.ts`)

Same pattern as slice 1: an explicit `*_PUBLIC_SELECT`, a `toPublic*` mapper and a DTO class
for the OpenAPI document. Dates that are date-only in the database are `YYYY-MM-DD`; timestamps
are ISO strings; money is integer minor units.

**`PublicApplicant`:**

| Field | Notes |
|---|---|
| `id`, `propertyId`, `unitId`, `vacancyId` | |
| `name`, `phone`, `email` | as captured on the enquiry; `email` may be null |
| `moveInDate` | date-only or null |
| `source` | `ApplicantSource` |
| `status` | `ApplicantStatus` |
| `appliedAt`, `approvedAt`, `convertedAt`, `closedAt` | null until they happen |
| `tenancyId` | set once converted |
| `createdAt`, `updatedAt` | |

Left out on purpose, and a test proves each is absent: `message`, `closeReason`,
`firstName`, `lastName`, the ID number fields (`idNumberEnc`, `idNumberIndex`, `idNumberHint`),
`employer`, `occupation`, `incomeRange`, `currentLandlordName`, `currentLandlordPhone`,
`occupants`, `consentAt`, `screening`, the apply-token fields, `approvedById`, `createdById`,
and notes, documents and viewings.
- `message` and `closeReason` are free text and can hold anything.
- The current landlord's name and phone belong to a third party.
- The rest are the sealed application form.

Adding a field later is an additive change and needs its own review.

**`PublicRemittance`** (agencies only):

| Field | Notes |
|---|---|
| `id`, `number`, `landlordId`, `period` | `period` is `YYYY-MM` |
| `direction` | `TO_LANDLORD` or `FROM_LANDLORD` |
| `collections`, `commission`, `expenses`, `adjustments`, `net` | integer minor units |
| `cutoff` | ISO timestamp |
| `status` | `RemittanceStatus` |
| `approvedAt`, `paidAt` | `paidAt` is date-only |
| `method`, `reference` | null until paid |
| `createdAt`, `updatedAt` | |

Left out: `payoutMasked`, `cancelledReason` (free text), and `draftedById`, `approvedById` and
`paidById`.

### B. Read routes and scopes

- `GET /api/public/v1/applicants` and `GET /api/public/v1/applicants/{id}`:
  - `@RequirePermission('applicants:view')`;
  - LANDLORD and AGENCY only;
  - filters: `status`, `propertyId`, `vacancyId`, `updatedSince`.
- `GET /api/public/v1/remittances` and `GET /api/public/v1/remittances/{id}`:
  - `@RequirePermission('remittances:view')`;
  - AGENCY only;
  - filters: `status`, `landlordId`, `period`, `updatedSince`.
- **All four routes:**
  - cursor pagination as in slice 1;
  - 404 for another organisation's id;
  - the same OpenAPI responses as the other `GET` routes.
- **Scopes (`api-keys.rules.ts`):**
  - `applicants:view` is offered to LANDLORD and AGENCY;
  - `remittances:view` is offered to AGENCY only;
  - HOST gets neither.
  - **Both are opt-in.** They are not in `readApiKeyScopesForKind`, so a key created without
    `scopes` doesn't get them.
- **The scope catalogue** (`apiKeyScopeCatalogueForKind`) gains `defaultOn: boolean` on each
  permission:
  - `true` for slice 1's read scopes;
  - `false` for write scopes and for the two new scopes.

### C. Web (`frontend/src/features/settings/apiKeysRules.ts`)

- `defaultSelectedScopes` leaves out any permission with `defaultOn === false`. A permission
  without the field behaves as today, so the existing tests are unchanged.
- The two new scopes appear unticked when creating a key, with their labels from the catalogue.
- No other web change. The Webhooks screen already reads its event list from the API.

### D. The two events

- **Catalogue (`webhooks.events.ts`):**
  - `applicant.created` ("Applicant received", LANDLORD and AGENCY);
  - `remittance.paid` ("Remittance paid", AGENCY only).
  - Both are appended at the end, so existing lists keep their order.
- **`applicant.created`:** emitted when a **new** `Applicant` row is created.
  - Known sites: `ApplicantsService.submitPublicEnquiry`, in the branch that creates a row, and
    `ApplicantsService.createApplicant`.
  - When a public enquiry reuses an open applicant (same phone and vacancy), nothing is emitted:
    that's an update, not a new applicant.
- **`remittance.paid`:** emitted inside `RemittancesService.markPaid`, after the update and the
  ledger entry, with `orgId: r.orgId`. That one method covers:
  - a manual payment (`pay`);
  - an M-Pesa payout confirmed by Daraja's callback (`PayoutsService.succeed`);
  - a person confirming an unconfirmed payout (`resolve` → `succeed`).

  The callback runs without a signed-in user, so the explicit `orgId` is required.
- `WebhookOutbox.loadPublicObject` gains the two cases, reading through `tx` with the new
  selects, so the payload is the row as committed in that transaction.
- **Docs:** the public OpenAPI description's Webhooks section lists the two new events and the
  two new resources.

## Tests that must exist

New file `backend/test/public-api-applicants-remittances.e2e-spec.ts`, plus unit tests in the
existing specs' style (new `it` blocks only).

1. **Scopes:**
   - the catalogue offers `applicants:view` to LANDLORD and AGENCY and `remittances:view` to
     AGENCY only, both with `defaultOn: false`;
   - HOST is offered neither;
   - a key created without `scopes` has neither;
   - requesting `remittances:view` for a LANDLORD key → `422`;
   - a key without the scope gets `403` on the routes.
2. **Applicants:**
   - list and detail return exactly the section A keys, checked with a sorted key list;
   - an applicant who filled in the full application form (ID number, employer, income, current
     landlord, message, notes, a document) shows none of those values anywhere in the JSON;
   - cursor pagination over three applicants;
   - each filter;
   - another organisation's applicant → `404`.
3. **Remittances:**
   - list and detail return exactly the section A keys;
   - each filter;
   - a LANDLORD organisation's key can't reach them;
   - another agency's remittance → `404`.
4. **`applicant.created`:**
   - one event from a staff create and one from a public enquiry;
   - each payload's `data.object` equals the public `GET` detail for that applicant;
   - a second enquiry from the same phone for the same vacancy emits nothing;
   - an organisation with no subscribed endpoint gets no outbox rows.
5. **`remittance.paid`:**
   - one event from a manual payment and one from an M-Pesa payout success callback (use the
     Daraja B2C fake as `banks-payouts.e2e-spec.ts` does);
   - each payload shows `status: "PAID"`, the method and the reference, and equals the `GET`
     detail;
   - a cancelled remittance and a failed payout emit nothing;
   - a second, retried callback emits nothing more.
6. **Rollback:**
   - if `markPaid` throws after emitting, there is no outbox row and no delivery;
   - the same holds for an applicant create whose transaction fails after the emit.
7. **Docs and lists:**
   - the public OpenAPI document has exactly the previous paths plus the four new ones;
   - the Webhooks section names both new events;
   - `GET /webhook-endpoints/events` returns the LANDLORD list with `applicant.created` last;
   - for AGENCY it returns `applicant.created` then `remittance.paid` last;
   - for HOST it is unchanged.
8. **Web (`apiKeys.test.ts`, new `it` blocks):** `defaultSelectedScopes` leaves out
   `defaultOn: false` scopes and keeps scopes without the field.

## What the owner sees

- Two new boxes when creating or editing an API key: "View enquiries, applicants and viewings"
  (landlords and agencies) and "View remittances" (agencies). They start unticked.
- Two new events to tick on a webhook endpoint: "Applicant received" and, for agencies,
  "Remittance paid".

## Legal / Compliance

- **Applicants are people who are not yet tenants.** Their name, phone and email go to whatever
  system the organisation connects. The organisation is the controller under the Kenya Data
  Protection Act 2019.
- **Ask Legal to confirm:**
  - the field list in section A;
  - whether the enquiry and application privacy notice should say that the organisation may pass
    details to its own connected systems.

  This joins the API terms-of-use review already flagged. The scope is opt-in so no existing
  integration starts receiving applicant data on its own.

## Progress

### What was built

- **Public shapes, DTOs, mappers, service & routes (`backend/src/modules/public-api/`):**
  - Added `PublicApplicantsQueryDto`, `PublicApplicantDto` (17 keys), `PublicApplicantListResponseDto`, `PublicApplicantDetailResponseDto`, `PublicRemittancesQueryDto`, `PublicRemittanceDto` (18 keys, no `currency`), `PublicRemittanceListResponseDto`, and `PublicRemittanceDetailResponseDto` in `public-api.dto.ts`.
  - Added `APPLICANT_PUBLIC_SELECT`, `REMITTANCE_PUBLIC_SELECT`, `toPublicApplicant`, and `toPublicRemittance` in `public-api.mappers.ts`:
    - `PublicApplicant` exact keys (17): `appliedAt`, `approvedAt`, `closedAt`, `convertedAt`, `createdAt`, `email`, `id`, `moveInDate`, `name`, `phone`, `propertyId`, `source`, `status`, `tenancyId`, `unitId`, `updatedAt`, `vacancyId` (`moveInDate` formatted `YYYY-MM-DD | null`; sensitive fields, free-text notes, tokens, documents, and viewings excluded at select/mapper level).
    - `PublicRemittance` exact keys (18): `adjustments`, `approvedAt`, `collections`, `commission`, `createdAt`, `cutoff`, `direction`, `expenses`, `id`, `landlordId`, `method`, `net`, `number`, `paidAt`, `period`, `reference`, `status`, `updatedAt` (`paidAt` formatted `YYYY-MM-DD | null`; five minor-unit `BigInt` fields serialized as JSON numbers; internal payout/step-up/actor fields excluded).
  - Added `listApplicants`, `getApplicant` (`LANDLORD` & `AGENCY`), `listRemittances`, `getRemittance` (`AGENCY` only), and `assertOrgKinds` (`403 PERMISSION_DENIED` via `AppError.forbidden()`) in `public-api.service.ts`.
  - Added `GET /api/public/v1/applicants`, `GET /api/public/v1/applicants/:id`, `GET /api/public/v1/remittances`, and `GET /api/public/v1/remittances/:id` in `public-api.controller.ts` with `@RequirePermission('applicants:view')` and `@RequirePermission('remittances:view')`.
- **Opt-in API key scopes (`backend/src/modules/api-keys/api-keys.rules.ts`, `frontend/`):**
  - Added opt-in `applicants:view` (`LANDLORD`, `AGENCY`) and `remittances:view` (`AGENCY`) to `allowedApiKeyScopesForKind`, left `readApiKeyScopesForKind` unchanged, and added `defaultOn: boolean` (`false` for opt-in read scopes and write scopes, `true` for initial read scopes) in `apiKeyScopeCatalogueForKind`.
  - Added `defaultOn?: boolean` to `PermissionGroup['permissions'][number]` in `frontend/src/lib/auth/types.ts` and updated `defaultSelectedScopes` in `frontend/src/features/settings/apiKeysRules.ts` (`p.access !== 'write' && p.defaultOn !== false`).
- **Webhook events, outbox & emitters (`backend/src/modules/webhooks/`, `applicants.service.ts`, `remittances.service.ts`, `app.setup.ts`):**
  - Appended `applicant.created` (`LANDLORD`, `AGENCY`) and `remittance.paid` (`AGENCY`) to `WEBHOOK_EVENT_DEFINITIONS` in `webhooks.events.ts`.
  - Added `'applicant.created'` and `'remittance.paid'` object loaders in `WebhookOutbox.loadPublicObject` (`webhook-outbox.service.ts`).
  - Emitted `applicant.created` inside `ApplicantsService.submitPublicEnquiry` (only when `!reusedExisting`, with explicit `orgId: site.orgId`) and `ApplicantsService.createApplicant` (`orgId: ctx.orgId`).
  - Emitted `remittance.paid` inside `RemittancesService.markPaid` (`orgId: r.orgId`), covering manual `pay`, Daraja B2C `handleResult -> succeed`, and manual `resolve -> succeed`.
  - Updated the Webhooks guide description in `buildPublicOpenApiDocument` (`backend/src/app.setup.ts`) to mention `applicants` and `remittances`.
- **Tests (`backend/`, `frontend/`):**
  - Created `backend/test/public-api-applicants-remittances.e2e-spec.ts` covering all 7 groups: opt-in scope defaults & rejection, `PublicApplicant` read/filter/cross-org isolation/exact keys & sensitive-field exclusion, `PublicRemittance` read/filter/cross-org isolation/exact keys & sensitive-field exclusion, `applicant.created` webhook emission (staff + public enquiry + deduped repeat enquiry + application form submission + property-scoped key symmetry), `remittance.paid` webhook emission across all 3 callers (`pay`, Daraja B2C callback + duplicate retry idempotency, manual `resolve` of `UNCERTAIN` payout) plus cancelled/failed negative cases, real unstubbed `emit` transaction rollbacks for both `markPaid` and applicant creation, and public/internal OpenAPI path separation (`23` public paths).
  - Updated only the approved existing test lists:
    - `backend/test/public-api.e2e-spec.ts` (`EXPECTED_PUBLIC_OPENAPI_PATHS` +4 paths, Test 13 title `18 paths` → `23 paths`)
    - `backend/test/public-api-writes.e2e-spec.ts` (`EXPECTED_PUBLIC_OPENAPI_PATHS` +4 paths, read scope count `8` → `9`)
    - `backend/test/webhooks.e2e-spec.ts` (`'applicant.created'` appended to `LANDLORD` events list in Test 1)
    - `backend/src/modules/public-api/public-api.spec.ts` (`landlordAllowed` + `'applicants:view'`, explicit `AGENCY` list with `'remittances:view'` and `'applicants:view'`, plus `defaultOn` unit test)
    - `backend/src/modules/webhooks/webhooks.spec.ts` (`'applicant.created'` appended to `LANDLORD`, plus `AGENCY` unit test)
    - `frontend/src/features/settings/apiKeys.test.ts` (added `defaultSelectedScopes` unit test for `defaultOn: false`)

### What wasn't built / suggestions

- Nothing from Slice 4 was omitted; no database migration was needed (`Applicant`, `Remittance`, `OutboxEvent`, and `WebhookDelivery` already hold every required column).
- Per review note, unused `frontend/src/features/settings/webhooksRules.ts` and `webhooks.test.ts` were left untouched for separate cleanup.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `cd backend && npx tsc --noEmit` — passed (0 errors)
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — passed (0 warnings, 0 errors)
- `cd backend && npm run test` — passed (78 files, 434 tests)
- `cd backend && npm run test:e2e` — passed (62 suites, 514 tests, including all 7 groups in `test/public-api-applicants-remittances.e2e-spec.ts`)
- `cd frontend && npx tsc -b` — passed (0 errors)
- `cd frontend && npm run lint` (`oxlint --deny-warnings`) — passed (0 warnings, 0 errors)
- `cd frontend && npm run test` — passed (79 files, 831 tests)

### Fixed after review (Claude)

- **The API keys table changed for every existing key.** `describeApiKeyScopes` compared a
  key's read scopes with every read scope in the catalogue, which now includes
  `applicants:view`. A key made with the default scopes showed eight labels instead of
  "All read scopes (8)". "All read scopes" now means the default-on read scopes, and opt-in
  scopes are always named after it, for example "All read scopes (8), View enquiries,
  applicants and viewings". The personal-data scope is never hidden behind a count. A new `it`
  block in `apiKeys.test.ts` failed before the fix.
- **The ID hint check didn't test the hint.** Test 2 looked for `'5566'` as the hint, but
  `idNumberHint` is the last three digits (`'566'`). The full number was already covered by
  `'33445566'`. A bare four-digit string can also turn up inside a random UUID, so the test
  could fail now and then. The check is now a regex for `566` not next to hex digits or dashes.
- **The failed-payout case could pass without running.** Test 5 now checks that the failure
  callback was processed: the payout is `FAILED` and the remittance is back to `APPROVED`. It
  also checks that the cancelled remittance is `CANCELLED`. Without this, a callback that was
  ignored would still have passed the "emits nothing" check.

**Mutation check:** 23 mutants across the emit sites, scopes, kind checks, filters, mappers,
event catalogue, outbox payload, the web summary and the two test fixes. All killed: 22 by the
e2e and web tests. The default HOST scope mutant is killed by the unit spec.

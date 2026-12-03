# Phase 25, slice 1: API keys and the read-only public API

The first of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §12 (Phase
25). Plan and decisions: `docs/plans/2026-12-03-phase-25-plan.md`.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how the `AuthGuard` change works, step by step, for a public route and for every other
     route, and what changes in `authContext()` / `orgContext()`;
   - how the global prefix and the two OpenAPI documents are set up so public routes live at
     `/api/public/v1` and appear only in the public document;
   - **for each of the nine resources: the exact fields it returns**, which table columns they
     come from, the filters it takes, and which rows it leaves out (archived, deleted, drafts),
     matching what staff see by default in the existing list;
   - the existing tests you will edit and why (none are expected).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ: the docs title, error messages,
   the key prefix.
7. **Compatibility.** Nothing changes for signed-in people. Every existing route, response and
   test behaves as today. **Existing tests stay unedited.**
8. **Security.**
   - Only owners manage keys. Creating, rotating, revoking and changing scopes need a step-up
     code and are audited. The secret and its hash never appear in a response after creation,
     in the audit log or in logs.
   - A key reads only its own organisation and only what its scopes allow. The check is
     `@RequirePermission` on every public route, enforced by the guard, never by hiding data
     in a mapper.
   - Public responses never include field-encrypted data (`*Enc` columns: ID numbers, bank
     details), signatures, upload keys or storage paths, passwords, tokens or secrets.
   - Public routes refuse session tokens; every other route refuses API keys.

## What already exists (read it first; extend it, don't rebuild it)

- **`AuthGuard`** (`backend/src/modules/auth/auth.guard.ts`): `@Public()` routes skip it.
  Otherwise it verifies a session token, loads the membership, fills the request context
  (`common/context/request-context.ts`), then enforces `@RequirePermission`,
  `@RequireAnyPermission`, `@RequireOrg` and the `ORG_SUSPENDED` read-only rule.
- **`authContext()` / `orgContext()`** (`modules/auth/decorators.ts`) throw unless the context
  has `userId` and `sessionId`.
- **Permissions** (`modules/roles/permissions.ts`): `PERMISSION_CATALOGUE`, `ALL_PERMISSIONS`,
  and which keys apply to each organisation kind (stays permissions are HOST only; vacancies and
  applicants are not for HOST).
- **Property scope** (`modules/portfolio/property-scope.ts`): `allowedPropertyIds()` returns
  null (all properties) when `ctx.propertyIds` is null.
- **Rate limits:** `RateLimitService.hit({ key, limit, windowSeconds })` →
  `429 RATE_LIMITED` with `Retry-After`.
- **Hashing and random tokens:** `randomToken()`, `sha256()`, `safeEqualHex()` in
  `modules/auth/crypto.ts`.
- **Step-up:** `requireStepUp()`; the web retries through `StepUpProvider`.
- **Audit:** `AuditService` (`modules/audit/audit.service.ts`); `actorId` defaults to
  `ctx.userId`.
- **OpenAPI:** `buildOpenApiDocument` and `setupDocs` in `backend/src/app.setup.ts`;
  `setGlobalPrefix('api/v1')`. Caddy sends every `/api/*` path to the backend.
- **The existing list services** for each resource: `portfolio/properties`, `portfolio/units`,
  `portfolio/tenants`, `portfolio/tenancies`, `billing/invoices`, `payments`, `vacancies`,
  `stays/bookings`, `maintenance`. Use them to learn which rows staff see by default. Don't
  change them.
- **Settings → Organisation** (`frontend/src/features/settings/OrganizationPage.tsx`) already
  holds sections such as `ApprovalsSection.tsx`.

## What to build

### A. Data

- **`ApiKey`** (`api_keys`), org-scoped (add it to `ORG_SCOPED_MODELS`):
  - `id` (uuid v7), `orgId`, `name` (1–60 characters);
  - `prefix`: the first 12 characters of the key, shown in lists;
  - `secretHash`: SHA-256 hex of the whole key, unique;
  - `scopes String[]`;
  - `createdById` (the owner);
  - `lastUsedAt?`, `revokedAt?`, `revokedById?`, `createdAt`, `updatedAt`;
  - an index on `orgId`.
- One migration. No backfill.

### B. Managing keys (internal API, `/api/v1/api-keys`)

All routes are owner-only: `403 OWNER_ONLY` for anyone else, whatever their permissions.

- `GET /api-keys`: every key of the organisation, revoked ones included, newest first. Returns
  `id, name, prefix, scopes, createdBy { id, name }, createdAt, lastUsedAt, revokedAt`. Never
  the secret or hash.
- `GET /api-keys/scopes`: the scopes this organisation can give, grouped and labelled from
  `PERMISSION_CATALOGUE`. The read scopes are `properties:view`, `units:view`, `tenants:view`,
  `tenancies:view`, `invoices:view`, `payments:view`, `maintenance:view`, plus
  `vacancies:view` (not HOST) and `bookings:view` (HOST only).
- `POST /api-keys` `{ name, scopes? }`:
  - needs step-up;
  - with no `scopes`, the key gets every read scope for the organisation's kind;
  - a scope outside that list → `422`;
  - at most 10 keys that aren't revoked → `409 API_KEY_LIMIT`;
  - the response includes `secret`, the whole key, this once only.
- `PATCH /api-keys/:id` `{ name?, scopes? }`: needs step-up only when the scopes change. A
  revoked key → `409 API_KEY_REVOKED`.
- `POST /api-keys/:id/rotate`: needs step-up. It issues a new secret and returns it once; the
  old secret stops working at once. A revoked key → `409 API_KEY_REVOKED`.
- `DELETE /api-keys/:id`: needs step-up. Sets `revokedAt` and `revokedById`; the row stays.
  Revoking twice returns 204.
- Audit actions: `api_key.create`, `api_key.update`, `api_key.rotate`, `api_key.revoke`, with
  `name`, `prefix` and `scopes` before and after. Never the secret or hash.
- **Key format:** `khq_` + 32 random bytes as base64url.

### C. Signing in with a key

Public controllers carry a new class decorator, `@PublicApi()`. In the existing `AuthGuard`:

- **On a `@PublicApi()` route:**
  1. Read `Authorization: Bearer <key>`. Missing, or not starting with `khq_` →
     `401 API_KEY_REQUIRED`. A session token is refused here.
  2. Rate limit failed attempts per IP: `apikey-fail:ip:<ip>`, 30 a minute, counted only when
     the key is wrong.
  3. Find the key by `sha256(key)`. Not found or revoked → `401 API_KEY_INVALID`, the same
     message for both.
  4. The organisation must not be `CLOSED`, and `createdById` must still have an `ACTIVE` owner
     membership in it. Otherwise → `401 API_KEY_INACTIVE`, with a message saying to create a
     new key.
  5. Rate limit per key: `apikey:<id>`, 120 a minute → `429 RATE_LIMITED` with `Retry-After`.
  6. Fill the context:
     - `userId = createdById`, `sessionId = null`, a new `apiKeyId = key.id`;
     - `orgId` and `orgStatus`;
     - `isOwner = false`, `permissions = new Set(scopes)`, `propertyIds = null`;
     - `activePropertyId = null`, `stepUpVerified = false`.
  7. Set `lastUsedAt = now` only when it is null or more than 60 seconds old: one conditional
     update, not a write on every request.
  8. Continue into the existing permission, org and suspended checks unchanged.
- **On every other route:** a bearer starting with `khq_` → `401 API_KEY_NOT_ALLOWED`, before
  the session token check.
- `authContext()` accepts a context with `apiKeyId` in place of `sessionId`. Nothing reachable
  from a public route may read `sessionId`.

### D. The public API (`/api/public/v1`)

- **Routing:** controllers live in a new `backend/src/modules/public-api/` module, under
  `/api/public/v1`, outside the `api/v1` global prefix.
- **Routes:** a list and a detail route per resource, each with
  `@RequirePermission('<resource>:view')`:

  | Path | Scope | Extra filters |
  |---|---|---|
  | `/properties` | `properties:view` | — |
  | `/units` | `units:view` | `propertyId` |
  | `/tenants` | `tenants:view` | — |
  | `/tenancies` | `tenancies:view` | `unitId`, `tenantId` |
  | `/invoices` | `invoices:view` | `tenancyId` |
  | `/payments` | `payments:view` | `tenantId` |
  | `/vacancies` | `vacancies:view` | — |
  | `/bookings` | `bookings:view` | — |
  | `/maintenance-requests` | `maintenance:view` | `propertyId` |

  Each path has `GET /<path>` and `GET /<path>/:id`.
- **Lists:**
  - take `cursor`, `limit` (1–100, default 50) and `updatedSince` (ISO time). Payments have no
    `updatedAt`, so they take `createdSince` instead;
  - are ordered by `id` ascending;
  - return `{ data: [...], nextCursor: string | null }`;
  - the cursor is the last id, base64url-encoded. A cursor that doesn't decode to a UUID →
    `422`;
  - filters are validated with class-validator DTOs: UUIDs, ISO dates, `limit` range.
- **Detail:** `{ data: {...} }`. Another organisation's id, or a missing id → `404`.
- **Response shapes:** one mapper and one `@ApiProperty` response class per resource, in the
  module. Fields are listed explicitly; no spreading of Prisma rows.
  - Use camelCase.
  - Money is integer minor units, plus `currency: "KES"` where the row has money.
  - Dates are `YYYY-MM-DD`; times are ISO-8601.
  - Related records appear as ids (`propertyId`, `unitId`, `tenantId`), not nested objects.
  - Rule 8 lists what must never appear.
  - Propose the field list per resource in your plan (Rule 3).
- **Queries:** new read queries in the module, using the org-scoped `DB`, applying the same
  default row rules as the staff list. Don't change the existing services.
- **Errors:** the existing `{ error: { code, message, details }, requestId }` format.
- **No CORS** on these routes. They are for servers, not browsers.

### E. The public OpenAPI document and docs page

- `GET /api/public/v1/openapi.json` and a docs page at `/api/public/v1/docs` (Swagger UI), both
  always on, without `ENABLE_DOCS` and without a key.
  - Title "KodiHQ Public API", version `1.0.0`.
  - A bearer security scheme described as an API key.
  - The cursor and error formats described.
  - Every route has its response type and its `401`, `403`, `404`, `422` and `429` responses.
- The public document contains only `/api/public/v1` paths. The internal document
  (`/api/docs`) leaves them out.

### F. Web

- **Settings → Organisation → API keys** (a new section, shown to owners only):
  - The list: name, prefix (`khq_abcd1234…`), scopes, created by, created, last used, and a
    revoked badge.
  - **Create:** name, and scope checkboxes grouped by the labels from `GET /api-keys/scopes`,
    all ticked by default.
  - **Edit:** name and scopes.
  - **Rotate** and **Revoke**, each with a confirmation saying what breaks.
  - Changes go through the existing step-up flow.
  - **After create or rotate:** show the secret once, with a copy button and "You won't see
    this again". Closing the dialog drops it from memory.
  - A link to the docs page (`/api/public/v1/docs`).
- Web tests: grouping and default scopes, and that the section is hidden for non-owners.

### G. Mobile

Nothing.

## Not in this slice (say so in Progress)

- **`POST` routes and `Idempotency-Key`** (slice 2), and audit entries naming a key.
- **Webhooks and the outbox** (slice 3).
- **Bank adapters** (slice 4, on hold).
- **Status and date filters** beyond those listed in D, and nested objects in responses.
- **Key expiry dates** and IP allow-lists.

## Tests that must exist

**Backend e2e: new `backend/test/public-api.e2e-spec.ts`.**

1. **Managing keys:**
   - The owner creates a key: `403 STEP_UP_REQUIRED` without step-up. With it, `201`, the
     `secret` starts with `khq_`, and `prefix` is its first 12 characters.
   - `GET /api-keys` never contains `secret` or `secretHash`.
   - No `scopes` → every read scope for the organisation's kind.
   - `bookings:view` in a LANDLORD organisation → `422`. A write scope such as
     `payments:create` → `422`.
   - The 11th key that isn't revoked → `409 API_KEY_LIMIT`.
   - A manager with `settings:update` → `403 OWNER_ONLY` on every route.
   - The audit log has all four actions, and no audit row contains the secret or its hash.
2. **Signing in:**
   - A valid key → `200` on `/api/public/v1/properties`.
   - No header → `401 API_KEY_REQUIRED`.
   - A wrong `khq_` key → `401 API_KEY_INVALID`.
   - A revoked key → `401 API_KEY_INVALID`.
   - After a rotate: the old secret → `401`, the new one → `200`.
   - A session token on a public route → `401 API_KEY_REQUIRED`.
   - A key on `/api/v1/properties` → `401 API_KEY_NOT_ALLOWED`.
3. **The key's owner leaves:** the creator is demoted from owner → `401 API_KEY_INACTIVE`. Do the
   same when the creator's membership is removed, and when the organisation is closed.
4. **Scopes:**
   - A key without `tenants:view` → `403` on `/tenants` and `/tenants/:id`.
   - After a `PATCH` adding it → `200` on the next request.
5. **Organisation isolation:**
   - Org A's key gets `404` for org B's property, unit, tenant and invoice by id.
   - Lists contain only org A's rows.
6. **Cursor pagination:**
   - 5 units with `limit=2` → three pages, every unit once, in id order, and `nextCursor: null`
     on the last page.
   - A broken cursor → `422`. `limit=0` and `limit=101` → `422`.
7. **Filters:**
   - `units?propertyId=` returns only that property's units.
   - `updatedSince` leaves out rows updated earlier.
   - `payments?createdSince=` works.
   - Rows staff don't see by default (as in your plan) are left out.
8. **Field safety:** for each of the nine resources, the detail response's key set equals the
   expected list exactly. There is no `idNumber`, no `*Enc` field and no storage key.
9. **Rate limits:**
   - Set the key's current `rate_limit_buckets` row to 120, then one request →
     `429 RATE_LIMITED` with `Retry-After`.
   - Do the same for the failed-attempt bucket of the IP.
10. **Last used:**
    - `lastUsedAt` is set after the first request.
    - It isn't rewritten by a second request within 60 seconds: compare the value.
11. **Organisation kind:**
    - A HOST organisation's key reads `/bookings`.
    - `vacancies:view` isn't offered in `GET /api-keys/scopes` there.
12. **Suspended organisation:** `GET` routes still answer `200`.
13. **OpenAPI:**
    - `GET /api/public/v1/openapi.json` answers `200` without a key.
    - Its `paths` keys equal the expected list exactly (18 paths), all under `/api/public/v1`.
    - The internal document has no `/api/public` path.

**Backend unit:** cursor encode and decode (round trip, bad input); scope validation per
organisation kind; key generation (prefix, length, base64url) and hashing.

**Web:** as listed in F.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
```

Mobile is unchanged, so its checks are not needed. Report any check you could not run and why.

## Notes for the owner

- **New: Settings → Organisation → API keys** (owners only). A key lets another system read
  the organisation's properties, units, tenants, tenancies, invoices, payments, vacancies or
  bookings, and maintenance requests. Each key reads only what its scopes allow.
- **Keys are shown once.** Store them like a password. Rotating issues a new secret and stops
  the old one at once. To switch without downtime, create a second key, move the integration,
  then revoke the old one.
- **A key works only while the person who created it is an owner.** If they leave or are
  demoted, create a new key.
- **Each key can make 120 requests a minute.** The docs are at `/api/public/v1/docs` on the API
  address. During a deploy's migration window the API answers `503` for about a minute, so
  partners should retry.
- **Legal:** ask Legal to review API terms of use before offering the API to customers
  (see the plan's Legal / Compliance). No ID numbers or bank details are exposed.

## Progress

### Built in this slice

- **A. Data & org scoping:**
  - Added `model ApiKey` (`api_keys`) in `backend/prisma/schema.prisma` with migration `backend/prisma/migrations/20270104090000_api_keys/migration.sql` (`id`, `orgId`, `name`, `prefix`, `secretHash` unique, `scopes`, `createdById`, `lastUsedAt`, `revokedAt`, `revokedById`, `createdAt`, `updatedAt`, and index on `orgId`).
  - Registered `'ApiKey'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **B. Managing keys (`/api/v1/api-keys`):**
  - Added `backend/src/modules/api-keys/` (`api-keys.rules.ts`, `api-keys.dto.ts`, `api-keys.service.ts`, `api-keys.controller.ts`, `api-keys.module.ts`), protected with `@RequireOrg()` and `@OwnerOnly()` (`403 OWNER_ONLY` for non-owners regardless of permissions).
  - Implemented `GET /api-keys`, `GET /api-keys/scopes` (grouped from `PERMISSION_CATALOGUE` per `OrgKind`: `vacancies:view` excluded on `HOST`, `bookings:view` offered on `HOST` only), `POST /api-keys` (step-up, default all read scopes for kind, `422` on empty/write/unknown/wrong-kind scopes, row-locked `10` active key cap → `409 API_KEY_LIMIT`, `khq_` + 32 random bytes base64url secret returned once), `PATCH /api-keys/:id` (step-up required only when scopes change; `409 API_KEY_REVOKED` when revoked), `POST /api-keys/:id/rotate` (`200`, step-up, `409 API_KEY_REVOKED` when revoked), and `DELETE /api-keys/:id` (`204` idempotent, step-up).
  - Recorded `api_key.create`, `api_key.update`, `api_key.rotate`, and `api_key.revoke` audit entries without secrets or hashes, and added `'secret'` and `'secretHash'` to `REDACTED_KEYS` in `backend/src/modules/audit/audit.service.ts`.
- **C. Key authentication & context:**
  - Added `apiKeyId: string | null` to `RequestContext` (`backend/src/common/context/request-context.ts`).
  - Added `@PublicApi()`, `@OwnerOnly()`, and `sessionContext()` in `backend/src/modules/auth/decorators.ts`; updated `authContext()` and `orgContext()` to accept `apiKeyId` in place of `sessionId`.
  - Switched the five internal session-only callers of `sessionId` to `sessionContext()`:
    1. `backend/src/modules/auth/auth.controller.ts`
    2. `backend/src/modules/auth/auth.service.ts`
    3. `backend/src/modules/agency/owner.service.ts`
    4. `backend/src/modules/tenant-portal/tenant-portal.service.ts`
    5. `backend/src/modules/users/invitations.service.ts`
    (`tsc --noEmit` confirmed no other callers read `sessionId` from `authContext()` or `orgContext()`.)
  - Updated `AuthGuard` (`backend/src/modules/auth/auth.guard.ts`) to authenticate `@PublicApi()` routes exclusively via `khq_` keys (`401 API_KEY_REQUIRED` on missing/session tokens, `apikey-fail:ip:<ip>` 30/min on wrong/revoked keys + `401 API_KEY_INVALID`, `401 API_KEY_INACTIVE` when org is `CLOSED` or creator is no longer an active `OWNER`, `apikey:<id>` 120/min rate limit, conditional `lastUsedAt` update only when null or older than 60s), and to reject `khq_` keys on non-public routes with `401 API_KEY_NOT_ALLOWED`.
- **D. Read-only public API (`/api/public/v1`):**
  - Added `backend/src/modules/public-api/` (`cursor.ts`, `public-api.dto.ts`, `public-api.mappers.ts`, `public-api.service.ts`, `public-api.controller.ts`, `public-api.module.ts`) with list + detail `GET` routes for all nine resources, cursor pagination (`id ASC`, base64url UUID cursor, `limit` 1–100 default 50), `updatedSince` (`createdSince` on `/payments`), resource-specific UUID filters, documented negative `amount` on payment reversals, and no CORS headers on `/api/public/*`. Existing resource services were left untouched.
  - Final exact public response key sets (verified by Test 8 in `backend/test/public-api.e2e-spec.ts`):
    - **`properties` (13 keys):** `code, county, createdAt, floors, id, landlordId, location, mode, name, restrictAmenitiesAfterDays, status, updatedAt, use`
    - **`units` (15 keys):** `categoryId, createdAt, currency, description, featureIds, floor, id, number, propertyId, readiness, rentAmount, sizeSqft, status, unitTypeId, updatedAt`
    - **`tenants` (12 keys):** `code, companyName, createdAt, creditBalance, currency, email, firstName, id, lastName, phone, remindersOff, updatedAt`
    - **`tenancies` (22 keys):** `billingDay, createdAt, currency, depositHeld, endDate, finalBillInvoiceId, id, kind, leaseEndDate, moveOutReason, noticeDays, noticeEndsOn, noticeGivenAt, noticeSource, propertyId, quotaBps, rentAmount, startDate, status, tenantId, unitId, updatedAt`
    - **`invoices` (21 keys):** `amountPaid, balance, createdAt, creditedAmount, currency, dueDate, id, issueDate, kind, lateFeeForId, number, period, propertyId, status, tenancyId, tenantId, total, unitId, updatedAt, voidReason, voidedAt`
    - **`payments` (16 keys):** `amount, channelId, createdAt, currency, id, method, number, paidBy, receivedAt, reference, reversalReason, reversedById, reversesId, tenancyId, tenantId, unallocated`
    - **`vacancies` (18 keys):** `availableFrom, bathrooms, bedrooms, closeReason, closedAt, createdAt, currency, description, features, furnished, id, propertyId, publishedAt, rentAmount, status, title, unitId, updatedAt`
    - **`bookings` (27 keys, `kind = 'STAY'` only — calendar `BLOCK` rows excluded):** `amountPaid, amountRefunded, amountWrittenOff, balanceDueOn, cancelReason, cancelledAt, cancelledBy, checkIn, checkOut, checkedInAt, checkedOutAt, code, createdAt, currency, dueNow, guestId, guests, holdExpiresAt, id, listingId, propertyId, requestExpiresAt, source, status, total, unitId, updatedAt`
    - **`maintenance-requests` (20 keys):** `assignedAt, category, createdAt, description, expenseId, id, number, priority, propertyId, resolutionNote, resolvedAt, status, tenancyId, tenantId, title, unitId, updatedAt, vendorCompletedAt, vendorId, vendorNote`
- **E. Public & internal OpenAPI documents (`backend/src/app.setup.ts`):**
  - Mounted `/api/public/v1/openapi.json` and `/api/public/v1/docs` unconditionally (without `ENABLE_DOCS` or an API key), titled `"KodiHQ Public API"` v`1.0.0`, with `include: [PublicApiModule]` and `autoTagControllers: false` (so each of the 18 operations appears once under its resource tag).
  - Kept `buildOpenApiDocument(app)` built as before and deleted `/api/public/` paths from `doc.paths`.
  - **Internal OpenAPI path counts (`npm run openapi:export`):**
    - Before Phase 25 changes: **`429`** paths.
    - After Phase 25 changes: **`433`** total paths = **`429`** pre-existing internal paths (exact match) + **`4`** new internal key-management paths (`/api/v1/api-keys`, `/api/v1/api-keys/scopes`, `/api/v1/api-keys/{id}`, `/api/v1/api-keys/{id}/rotate`), and **`0`** `/api/public/*` paths.
  - **Browser check with `helmet` headers on:** Started the compiled backend (`dist/main.js`, `ENABLE_DOCS=false`) and opened `http://127.0.0.1:18089/api/public/v1/docs` in Google Chrome (`--headless=new --dump-dom`). Confirmed `200 OK`, `helmet`'s `Content-Security-Policy` header present, `"KodiHQ Public API"` title rendered, all `18` `GET` operation blocks rendered, and `0` CSP or console errors.
- **F & G. Web & Mobile:**
  - Added `frontend/src/features/settings/apiKeysRules.ts`, `frontend/src/features/settings/ApiKeysSection.tsx`, and `frontend/src/features/settings/apiKeys.test.ts`, and mounted `<ApiKeysSection />` on `frontend/src/features/settings/OrganizationPage.tsx` (Details tab, owners only).
  - Mobile: untouched, as specified.
  - Existing tests: **none edited**.

### Not in this slice

- `POST` routes, `Idempotency-Key`, and audit entries naming an API key (slice 2).
- Webhooks and the webhook outbox (slice 3).
- Bank adapters (slice 4, on hold).
- Status/date filters beyond those in §D, and nested objects in public API responses.
- Key expiry dates and IP allow-lists.

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed (`All matched files use Prettier code style!`).
- `cd backend && npx tsc --noEmit` — passed (`0` errors).
- `cd backend && npm run lint` — passed (`0` warnings, `0` errors across `479` files).
- `cd backend && npm run test` — passed (`76` test files, `415` tests, including `src/modules/public-api/public-api.spec.ts`).
- `cd backend && npm run test:e2e` — passed (`59` suites, `483` tests, including `test/public-api.e2e-spec.ts`).
- `cd frontend && npx tsc -b` — passed (`0` errors).
- `cd frontend && npm run lint` — passed (`0` warnings, `0` errors across `455` files).
- `cd frontend && npm run test` — passed (`78` test files, `821` tests, including `src/features/settings/apiKeys.test.ts`).

### Fixed after review (Claude)

- **Settings error messages regressed** (`frontend/src/features/settings/api.ts`). The new
  `OWNER_ONLY` case was inserted under `case 'PERMISSION_DENIED':` and took its `return`, so
  every "your role does not allow this" error on the Settings pages (roles, users, approvals,
  late fees, organisation) said "Only an organisation owner can manage API keys." Restored the
  original message. Added a test in `apiKeys.test.ts` for both codes; it fails without the fix.
- **Step-up on rotate and revoke wasn't tested.** Removing `requireStepUp()` from `rotate` or
  `revoke` left the e2e suite green. Test 1 now asserts `403 STEP_UP_REQUIRED` for both without
  a code, and that the key is unchanged (not revoked, same hash). Both mutants are now caught.
- **Mutation check.** 18 mutations of the guard, key service, public queries and OpenAPI
  filter, all caught by `public-api.e2e-spec.ts`:
  - accepting revoked keys, or keys on internal routes;
  - a non-owner creator, or a closed organisation;
  - no per-key or per-IP rate limit;
  - no `OWNER_ONLY`, or no step-up on create, scope change, rotate or revoke;
  - no 10-key limit;
  - listing `BLOCK` bookings, or public paths left in the internal document;
  - `lastUsedAt` written on every request;
  - ignoring scopes, `updatedSince` or the cursor.

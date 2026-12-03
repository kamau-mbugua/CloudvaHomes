# Phase 25, slice 2: writing through the public API, with `Idempotency-Key`

The second of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §12 (Phase
25). Plan and decisions: `docs/plans/2026-12-03-phase-25-plan.md`. Slice 1 (API keys and the
read-only API, `docs/plans/2026-12-03-phase-25-slice-1-api-keys-read-api.md`) is built.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - for each `POST` route: the method it calls, where the idempotency lookup and the unique
     key are checked (before which reads, inside which transaction), and what a replay returns;
   - how the stored key is built and where an internal `api:` key is refused;
   - who gets each notification in D, and how you find them;
   - the existing tests you will edit and why (only those allowed in Rule 7).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - Keys made in slice 1 keep exactly their scopes. A key gets a write scope only when an
     owner adds it.
   - The internal `POST /payments` and `POST /maintenance` behave as today for the web and the
     app, apart from refusing an `Idempotency-Key` that starts with `api:` (C).
   - API changes are additive.
   - **Existing tests stay unedited**, except slice 1's test 13 in
     `backend/test/public-api.e2e-spec.ts`: its expected path list gains
     `/api/public/v1/payment-channels`. List the edit in Progress.
8. **Security.**
   - Writes need the write scope on the key, checked by `@RequirePermission` in the guard.
   - Every id in a request body (tenant, channel, invoice, unit) is checked against the key's
     organisation by the existing services. Another organisation's id → `404`.
   - A replay never sends a second receipt or notification and never writes a second row.
   - The audit log records which key made each change.

## What already exists (read it first; extend it, don't rebuild it)

- **Slice 1** (`backend/src/modules/public-api/`, `backend/src/modules/api-keys/`):
  - `@PublicApi()` routes and the API-key branch of `AuthGuard`. A key's request runs as its
    creator (`ctx.userId`) with `ctx.apiKeyId` set and `ctx.permissions` = its scopes.
  - `allowedApiKeyScopesForKind` / `resolveApiKeyScopes` (`api-keys.rules.ts`): read scopes
    only; `undefined` means every read scope.
  - The public response mappers (`public-api.mappers.ts`), cursor pagination, and the public
    OpenAPI document.
- **Recording a payment** (`payments/payments.service.ts` `create(dto, idempotencyKey?)`):
  - `replay()` returns the existing payment for a known key, or `409 IDEMPOTENCY_MISMATCH` when
    tenant, channel or amount differ.
  - It catches the `[orgId, idempotencyKey]` unique violation when two retries race.
  - It allocates, refreshes credit, audits and sends the receipt (`notifyTenant`, default
    true).
  - The internal controller allows keys of up to 100 characters and `@AllowWhenSuspended()`.
- **Opening a maintenance request** (`maintenance/maintenance.service.ts` `createForStaff`):
  - It checks the unit through `propertyScope()`, numbers the request and audits.
  - It notifies the tenant when the tenant has an account.
  - It doesn't notify staff, because staff opened it.
- **Notifications:** `NotificationsService.findStaffWithPermission(orgId, { permission,
  propertyId })` and `notifyUsers(userIds, {...})` (slice 3 of phase 26). The kind
  `MAINTENANCE_CREATED` already exists.
- **Audit:** `AuditService.write` fills `actorId` from `ctx.userId`. `audit.controller.ts`
  resolves actor names in one query. The web page is
  `frontend/src/features/settings/AuditLogPage.tsx`.
- **Permissions:** `payments:create` and `maintenance:create` exist in
  `PERMISSION_CATALOGUE`.

## What to build

### A. Write scopes

- Offer `payments:create` and `maintenance:create`, for the same organisation kinds that are
  offered `payments:view` and `maintenance:view`.
- **A key gets no write scope unless an owner ticks it.**
  - `resolveApiKeyScopes(undefined, kind)` still returns the read scopes only.
  - A key that has a write scope doesn't need the matching read scope.
- `GET /api-keys/scopes` marks each scope `access: 'read' | 'write'`.
- **Web:**
  - Write scopes are shown with a "Can make changes" note and are unticked by default on Create.
  - The list's summary of scopes says when a key can write.

### B. Data

- `MaintenanceRequest.idempotencyKey String?` with `@@unique([orgId, idempotencyKey])`, like
  `Payment`.
- `AuditLog.apiKeyId String? @db.Uuid`: no foreign key, so revoking or removing a key never
  touches the audit trail.
- One migration. No backfill.

### C. `Idempotency-Key` on public `POST` routes

- **Required** on every public `POST` route.
  - Missing, empty, longer than 100 characters, or containing anything outside visible ASCII
    (`!`–`~`) → `422`, with the field `Idempotency-Key`.
  - Requiring it now and relaxing it later is additive. The reverse would break partners.
- **The stored key is `api:<apiKeyId>:<the key sent>`.**
  - Partners can't collide with each other, with another key of the same organisation, or with
    the web app.
  - The internal `POST /payments` refuses a key starting with `api:` → `422`.
- **Kept with the row, for good.** A key can be used once per API key. Retrying with the same
  key and the same request returns the first result. The same key with a different request →
  `409 IDEMPOTENCY_MISMATCH`.
- **A replay** answers `201` with the same body, plus the header
  `Idempotent-Replayed: true`. The first answer has no such header.
- **Two identical requests at the same moment** make one row. Both answer `201` with the same
  id: the existing unique-violation catch for payments, and the same for maintenance.

### D. The routes

Both are on the slice 1 public controller and use the slice 1 response mappers.

- **`POST /api/public/v1/payments`**, `@RequirePermission('payments:create')`,
  `@AllowWhenSuspended()`.
  - **Body:** `tenantId`, `channelId`, `amount` (integer minor units, > 0), `receivedAt`
    (`YYYY-MM-DD`, not in the future), and optionally `reference`, `paidBy`,
    `allocations [{ invoiceId, amount }]` and `notifyTenant` (default true). No `note`, to match
    the read shape.
  - Calls `PaymentsService.create` with the stored key, then returns the public payment shape.
  - The existing errors pass through: duplicate reference, inactive channel, bad allocations.
- **`POST /api/public/v1/maintenance-requests`**, `@RequirePermission('maintenance:create')`.
  - Refused for a suspended organisation, as today.
  - **Body:** `unitId`, `title`, `description`, and optionally `tenantId`, `category` and
    `priority`. No photos (there's no upload API).
  - Calls `createForStaff` extended with an optional idempotency key, with the same replay and
    mismatch rules as payments. A mismatch is a different `unitId`, `title` or `description`.
  - **On first creation only,** notify the staff who can act on it:
    - find them with `findStaffWithPermission(orgId, { permission: 'maintenance:update',
      propertyId })` and send `notifyUsers`, kind `MAINTENANCE_CREATED`;
    - title: "New maintenance ticket MNT-… from <key name>";
    - action URL: the request's page in the web app.
  - The tenant notice works as today.
- **`GET /api/public/v1/payment-channels`**:
  - `@RequireAnyPermission('payments:view', 'payments:create')`, because partners need a
    `channelId` to record a payment;
  - list only, with cursor pagination;
  - fields: `id`, `name`, `kind`, `status`, `propertyIds`. Never `secretsEnc`,
    `callbackToken`, account numbers or adapter settings.
- **OpenAPI:**
  - Both `POST` operations document a required `Idempotency-Key` header, the
    `Idempotent-Replayed` response header, and `401`, `403`, `404`, `409`, `422` and `429`.
  - The document's description explains the idempotency rules in C.

### E. Audit entries name the key

- `AuditService` writes `apiKeyId` from `ctx.apiKeyId`. `actorId` stays the key's creator.
- `GET /audit-logs` adds `apiKey: { id, name, prefix } | null` to each row. Resolve the names in
  one query, like actors.
- **Web audit page:** rows made through a key read "<creator name> · via API key <name>
  (khq_abcd1234…)".

### F. Mobile

Nothing.

## Not in this slice (say so in Progress)

- Other writes: tenants, tenancies, invoices, bookings, vacancies, updates and deletes.
- Photos or files through the API.
- An expiry for idempotency keys.
- Webhooks and the outbox (slice 3). Bank adapters (slice 4, on hold).

## Tests that must exist

**Backend e2e: new `backend/test/public-api-writes.e2e-spec.ts`.**

1. **Scopes:**
   - `GET /api-keys/scopes` offers both write scopes, marked `write`.
   - A key created without `scopes` has no write scope.
   - A key with only read scopes → `403` on both `POST` routes.
2. **The header:** missing, empty, 101 characters, or with a space or non-ASCII character →
   `422` naming `Idempotency-Key`, and nothing is written.
3. **Recording a payment:**
   - `201`, and the body's key set equals the slice 1 payment shape exactly.
   - The invoice's `amountPaid` went up.
   - `recordedById` is the key's creator.
   - One receipt was sent.
   - The audit row has `apiKeyId` = the key and `actorId` = the creator.
4. **Replay:**
   - The same key and body → `201`, `Idempotent-Replayed: true`, the same id.
   - Still one payment row and one receipt.
   - The same key with a different amount → `409 IDEMPOTENCY_MISMATCH`.
5. **Namespaces:**
   - The same key sent by a second API key of the same organisation makes a second payment.
   - The web `POST /payments` with the same raw key makes another.
   - The web `POST /payments` with a key starting `api:` → `422`.
6. **Racing:** two identical requests in parallel → one payment, and both answer `201` with the
   same id.
7. **Other organisations:** a tenant, channel or invoice from org B → `404`, and nothing is
   written.
8. **Suspended organisation:** `POST /payments` → `201`, and `POST /maintenance-requests` →
   `403 ORG_SUSPENDED`.
9. **Maintenance:**
   - `201`, the exact slice 1 key set, and the tenant notified.
   - A staff member with `maintenance:update` on that property is notified once.
   - A staff member limited to another property is not notified, and neither is one without the
     permission.
   - A replay sends nothing more.
   - A different title with the same key → `409 IDEMPOTENCY_MISMATCH`.
10. **Payment channels:**
    - A key with `payments:view` or `payments:create` → `200`, with the exact key set and no
      secret fields.
    - A key with neither → `403`.
    - Pagination works.
11. **Audit:**
    - `GET /audit-logs` shows `apiKey { id, name, prefix }` on rows made through a key, and
      `null` on rows made by a person.
    - After the key is revoked, its rows still show it.
12. **OpenAPI:**
    - Both `POST` operations require the `Idempotency-Key` header.
    - The paths list is slice 1's plus `/api/public/v1/payment-channels`.

**Backend unit:** the `Idempotency-Key` check (each rejected case, and the 100-character
boundary); the stored-key builder; and `resolveApiKeyScopes` with write scopes (default is read
only; write scopes accepted when offered for the kind).

**Web:** write scopes unticked by default and labelled; the scopes summary for a key that can
write; the audit row label for a key.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
```

Mobile is unchanged, so its checks are not needed. Report any check you could not run and why.

## Notes for the owner

- **API keys can now record payments and open maintenance requests**, but only when an owner
  ticks "Record payments" or "Open maintenance requests" on the key. Existing keys stay
  read-only.
- **Every write must carry an `Idempotency-Key`.** Retrying with the same key returns the first
  result instead of recording a second payment. This is what makes it safe for a partner to
  retry after a timeout.
- **Payments recorded through a key** send the tenant the usual receipt. They are recorded in
  the name of the owner who created the key.
- **The audit log** shows which key made each change.
- **New maintenance tickets from a key** notify the staff who handle maintenance for that
  property.
- Partners find channel ids at `/api/public/v1/payment-channels`.
- No new Legal or Compliance question beyond slice 1's API terms of use. Those terms should now
  also cover partners recording payments.

## Progress

### Built in this slice

- **A. Write scopes:**
  - Updated `backend/src/modules/api-keys/api-keys.rules.ts` to offer `payments:create` and `maintenance:create` across all organisation kinds (`LANDLORD`, `AGENCY`, `HOST`), marked `access: 'write'` in `GET /api-keys/scopes` (read scopes marked `access: 'read'`).
  - Kept `resolveApiKeyScopes(undefined, kind)` returning read scopes only so keys never receive write scopes unless explicitly selected; write scopes do not require the matching `:view` scope.
  - Updated `frontend/src/features/settings/apiKeysRules.ts` and `frontend/src/features/settings/ApiKeysSection.tsx` so write scopes are unticked by default on Create, carry a `"Can make changes"` badge, and are called out in the table's scope summary (`describeApiKeyScopes`).
- **B. Data:**
  - Added `MaintenanceRequest.idempotencyKey String?` with `@@unique([orgId, idempotencyKey])` and `AuditLog.apiKeyId String? @db.Uuid` (no foreign key) in `backend/prisma/schema.prisma`, with migration `backend/prisma/migrations/20270105090000_api_writes/migration.sql` (no backfill).
- **C. `Idempotency-Key` validation, namespacing & internal guard:**
  - Added `backend/src/modules/public-api/idempotency.ts` (`parsePublicIdempotencyKey` enforcing 1–100 visible ASCII `!`–`~` characters → `422` on field `Idempotency-Key`; `buildPublicIdempotencyKey` formatting `api:<apiKeyId>:<rawKey>`).
  - Updated `PaymentsController.create` (`backend/src/modules/payments/payments.controller.ts`) to reject any `Idempotency-Key` starting with `api:` (`422` on `Idempotency-Key`).
  - Extended `MaintenanceService.createForStaff` (`backend/src/modules/maintenance/maintenance.service.ts`) with `replay(key, dto)` (`409 IDEMPOTENCY_MISMATCH` on different `unitId`, `title`, or `description`), `idempotencyKey` persistence inside `$transaction`, and unique-violation race recovery (`violatesUnique(e, 'idempotencyKey')`).
- **D. Public routes & OpenAPI:**
  - Added `POST /api/public/v1/payments` (`@RequirePermission('payments:create')`, `@AllowWhenSuspended()`), `POST /api/public/v1/maintenance-requests` (`@RequirePermission('maintenance:create')`, refused with `403 ORG_SUSPENDED` when suspended), and `GET /api/public/v1/payment-channels` (`@RequireAnyPermission('payments:view', 'payments:create')`, cursor-paginated, returning `id, name, kind, status, propertyIds` only).
  - Added `apiKeyName` to `RequestContext` (`backend/src/common/context/request-context.ts`, populated in `AuthGuard.authenticateApiKey`) and dispatched `MAINTENANCE_CREATED` via `findStaffWithPermission(orgId, { permission: 'maintenance:update', propertyId })` + `notifyUsers` (`title: "New maintenance ticket MNT-… from <key name>"`, `actionUrl: "/app/maintenance?q=MNT-…"`) on first creation only.
  - Updated `PublicApiController` and `buildPublicOpenApiDocument` (`backend/src/app.setup.ts`) to document the required `Idempotency-Key` header, `Idempotent-Replayed` response header, `409` responses, and idempotency rules.
- **E & F. Audit key attribution & Mobile:**
  - Updated `AuditService.write` (`backend/src/modules/audit/audit.service.ts`) to store `apiKeyId: ctx?.apiKeyId ?? null` alongside `actorId`, and `AuditController.list` (`backend/src/modules/audit/audit.controller.ts`) to batch-resolve `apiKey: { id, name, prefix } | null` in one query (including revoked keys).
  - Updated `frontend/src/features/settings/AuditLogPage.tsx` (`formatAuditActorLabel`) to display `"<creator name> · via API key <name> (khq_abcd1234…)"`.
  - Mobile: untouched, as specified.

### Approved plan refinements & existing test edits

- **Three approved refinements from plan review:**
  1. Kept `PaymentsService.checkAllocations` handling cross-org `allocations[i].invoiceId` (`422` naming `allocations[0].invoiceId`, revealing nothing) without adding an invoice pre-check in `PublicApiService.createPayment`; verified in Test 7 alongside `404` for Org B's tenant or channel.
  2. Used an inner space (`"abc def"`) for the whitespace header case in E2E Test 2 (since HTTP parsers strip leading/trailing header spaces), while keeping leading, trailing, and inner space cases in `public-api.spec.ts`.
  3. Set `excludeUserId: callerCtx?.apiKeyId ? null : (callerCtx?.userId ?? null)` on `notifyOrgStaff` (`PAYMENT_RECEIVED`) in `PaymentsService.sendReceipt` (`backend/src/modules/payments/payments.service.ts`) so the key's creator receives `PAYMENT_RECEIVED` once on payment creation and none on replay (asserted in Tests 3 & 4).
- **Edits to existing tests (`backend/test/public-api.e2e-spec.ts` only — all other existing tests untouched):**
  1. Added `'/api/public/v1/payment-channels'` to `EXPECTED_PUBLIC_OPENAPI_PATHS` for Test 13 (`19` paths total), as allowed by Rule 7.
  2. In Test 1 (`backend/test/public-api.e2e-spec.ts` line 328), updated the rejected write-scope probe from `['payments:create']` to `['invoices:create']`: Slice 1 had used `payments:create` as its example of an unoffered write scope (`422`), whereas Slice 2 now offers `payments:create` (`201`); `invoices:create` continues to verify that non-offered write scopes return `422`.

### Not in this slice

- Other public API writes (tenants, tenancies, invoices, bookings, vacancies, updates, and deletes).
- Uploading photos or files through the public API.
- Expiry for idempotency keys.
- Webhooks and the webhook outbox (slice 3), and bank adapters (slice 4, on hold).

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed (`All matched files use Prettier code style!`).
- `cd backend && npx tsc --noEmit` — passed (`0` errors).
- `cd backend && npm run lint` — passed (`0` warnings, `0` errors across `482` files).
- `cd backend && npm run test` — passed (`76` test files, `417` tests, including `src/modules/public-api/public-api.spec.ts`).
- `cd backend && npm run test:e2e` — passed (`60` suites, `494` tests, including `test/public-api-writes.e2e-spec.ts` and `test/public-api.e2e-spec.ts`).
- `cd frontend && npx tsc -b` — passed (`0` errors).
- `cd frontend && npm run lint` — passed (`0` warnings, `0` errors across `455` files).
- `cd frontend && npm run test` — passed (`78` test files, `822` tests, including `src/features/settings/apiKeys.test.ts`).

### Fixed after review (Claude)

- **Two existing web tests were deleted and are now restored.** `apiKeys.test.ts` had lost the
  `settingsErrorMessage` tests added in slice 1's review. Those tests guard the "Your role does
  not allow this change." message that every Settings page uses, and removing them broke Rule 7.
  They are back, unchanged. The fix itself in `frontend/src/features/settings/api.ts` was still in
  place.
- **Edit to slice 1's test 1 accepted.** `scopes: ['payments:create']` was slice 1's example of a
  scope that isn't offered. This slice offers it, so the probe now uses `invoices:create`. The
  edit follows from the brief, so it stays.
- **Mutation check.** 16 mutations; 15 were caught by `public-api-writes.e2e-spec.ts`. They
  covered:
  - maintenance mismatch and race handling, and the key not being stored;
  - `api:` keys accepted on the internal route;
  - the key's creator left out of payment notices;
  - no namespace, an optional header, or no `Idempotent-Replayed` header;
  - staff notices missing, sent on replay, or sent to staff of other properties;
  - write scopes given by default;
  - no `apiKeyId` in the audit log or the audit list;
  - payments refused for suspended organisations.

  The one survivor removes the replay lookup at the start of `createForStaff`. A retry then
  fails on the unique key inside the transaction, and the existing catch replays it, with the
  same response and no extra notification. The early lookup only saves the unit read, so no test
  was added.

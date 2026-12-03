# Phase 25, slice 3: webhooks

The third slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §12 (Phase 25) and
"Rules that apply to every phase" (the URL safeguards). Plan and decisions:
`docs/plans/2026-12-03-phase-25-plan.md`. Slices 1 and 2 (API keys, the public API, writes) are
built.

This slice builds the webhook machinery and six events whose payloads already exist in the
public API. `applicant.created` and `remittance.paid` need new public shapes and come in slice 4.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - **every place an event is emitted**: file, method, the transaction it runs in, and the
     line after which `emit` is called. Find all of them, not only the ones named below;
   - how the sweep claims deliveries so two sweeps never send the same one, and how long one
     sweep may run;
   - how the URL safeguard works, step by step, from registration to the moment the socket
     connects;
   - the existing tests you will edit and why (none are expected).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ: header names, the user agent, the
   docs and messages.
7. **Compatibility.**
   - An organisation with no webhook endpoint sees no change, and no outbox rows are written
     for it.
   - Emitting never fails or slows the action that caused it beyond one small query. Sending
     happens later, in the sweep.
   - **Existing tests stay unedited.**
8. **Security.**
   - Only owners manage endpoints. Creating, changing the URL, rotating the secret and deleting
     need a step-up code and are audited. The signing secret is never logged, audited or
     returned after create or rotate.
   - Every outgoing request goes through the URL safeguard in E. No other code path may call a
     customer's URL.
   - Payloads contain only the public API shapes from slices 1 and 2, never internal rows.

## What already exists (read it first; extend it, don't rebuild it)

- **Public shapes:** the `*_PUBLIC_SELECT` constants and `toPublic*` mappers in
  `backend/src/modules/public-api/public-api.mappers.ts`.
- **Owner-only management pattern:** `backend/src/modules/api-keys/` (`@OwnerOnly()`,
  `requireStepUp()`, a 10-item limit with a row lock, a secret shown once, redacted audit) and
  `frontend/src/features/settings/ApiKeysSection.tsx`. Webhooks follow the same pattern.
- **Encryption:** `FieldCipher` (`common/crypto/field-cipher.ts`, `encrypt(plaintext, context)`
  and `decrypt`). The signing secret must be readable to sign, so it is encrypted, not hashed.
- **Scheduled jobs:**
  - endpoints under `/api/v1/internal/jobs/*` behind `JobsGuard` (see
    `modules/jobs/jobs.controller.ts`, `stays/jobs/stays-jobs.controller.ts`);
  - the schedule in `infra/vm/cron/crontab`, at most once a minute (`stk-sweep` and
    `broadcast-sweep` run every minute);
  - `infra/gcp/README.md` lists the same schedule.
- **Notifications:** `NotificationsService.notifyUsers(userIds, {...})` for in-app and push,
  and `sendRawEmail` for email.
- **Where the six events happen** (Rule 3 asks you to confirm and complete this list):
  - `payment.received`: `PaymentsService.create` and `PaymentsService.recordAutomatic`
    (M-Pesa and bank money). Payments made from a deposit (`deposit-settlement`,
    `accounts.service.ts`) and reversals are not "received" and don't emit;
  - `invoice.issued`: `InvoiceIssuer.issue(tx, …)`;
  - `tenancy.started`: the `tx.tenancy.create` calls in `tenancies.service.ts`;
  - `tenancy.notice`: every place a tenancy moves to `NOTICE` (`tenancies.service.ts`, three
    places);
  - `booking.confirmed`: every place a booking moves to `CONFIRMED` (`bookings.service.ts`,
    `stay-payments.service.ts`);
  - `maintenance.created`: `MaintenanceService.createForStaff` (staff, and the public API since
    slice 2) and `createForTenant`.

## What to build

### A. Data (one migration)

- **`WebhookEndpoint`** (`webhook_endpoints`), org-scoped:
  - `id`, `orgId`, `url`, `description?` (≤ 120 characters), `events String[]`;
  - `secretEnc Bytes`, `secretPrefix` (the first 12 characters, for display);
  - `status`, an enum: `ACTIVE`, `DISABLED`;
  - `disabledReason?`, an enum: `FAILING`, `OWNER`;
  - `failingSince?`, `lastSuccessAt?`, `createdById`, `createdAt`, `updatedAt`.
- **`OutboxEvent`** (`outbox_events`), org-scoped: `id` (the event id partners see), `orgId`,
  `type`, `payload Json` (the full envelope in C), `createdAt`.
- **`WebhookDelivery`** (`webhook_deliveries`), org-scoped:
  - `id`, `orgId`, `endpointId`, `eventId`;
  - `status`, an enum: `PENDING`, `SUCCEEDED`, `FAILED`;
  - `attempts Int`, `nextAttemptAt?`, `lockedUntil?`;
  - `lastAttemptAt?`, `lastStatusCode?`, `lastError?` (≤ 500 characters),
    `lastResponseExcerpt?` (≤ 1 KB);
  - `createdAt`;
  - an index for the sweep on `(status, nextAttemptAt)`.
- Add the three models to `ORG_SCOPED_MODELS`.

### B. Managing endpoints (internal API, `/api/v1/webhook-endpoints`), owner-only

- `GET /webhook-endpoints`: each endpoint, without its secret, plus its last delivery's status
  and time.
- `GET /webhook-endpoints/events`: the event types this organisation can subscribe to, with
  labels. `booking.confirmed` is HOST only; the others are for every kind.
- `POST /webhook-endpoints` `{ url, events, description? }`:
  - needs step-up;
  - `url` passes registration checks (E1) → otherwise `422` on `url`;
  - `events` is one or more of the offered types → otherwise `422`;
  - at most 10 endpoints per organisation → `409 WEBHOOK_LIMIT`;
  - returns `secret` (`whsec_` + 32 random bytes, base64url) this once.
- `PATCH /webhook-endpoints/:id` `{ url?, events?, description? }`: needs step-up when `url`
  changes.
- `POST /webhook-endpoints/:id/rotate-secret`: needs step-up. The new secret is returned once
  and signs from the next attempt on.
- `POST /webhook-endpoints/:id/enable` (status back to `ACTIVE`, `failingSince` cleared) and
  `POST /webhook-endpoints/:id/disable` (`disabledReason: OWNER`).
- `DELETE /webhook-endpoints/:id`: needs step-up. Removes the endpoint and its deliveries.
- `POST /webhook-endpoints/:id/test`: sends a `ping` event straight away (not through the sweep),
  through E. Returns `{ ok, statusCode, error, durationMs }`. It's logged as a delivery, and
  rate-limited to 10 a minute per endpoint.
- `GET /webhook-endpoints/:id/deliveries?status=&page=&pageSize=`: the delivery log, newest
  first, including the event type and id.
- `POST /webhook-endpoints/:id/deliveries/:deliveryId/resend`: a new delivery of the same event
  (same event id), due now. Endpoint must be `ACTIVE` → otherwise `409 WEBHOOK_DISABLED`.
- Audit: `webhook_endpoint.create`, `.update`, `.rotate_secret`, `.enable`, `.disable`,
  `.delete`, with `url`, `events` and `status`. Never the secret.

### C. Emitting events (the outbox)

- **`WebhookOutbox.emit(tx, { type, entityId })`**, called inside the transaction that makes the
  change, after the row is written:
  1. Find the organisation's `ACTIVE` endpoints subscribed to `type`, one query. None → return.
  2. Load the entity through `tx` with the slice 1 select and mapper, and build the envelope:
     ```json
     { "id": "<outbox event id>", "type": "payment.received", "apiVersion": "v1",
       "createdAt": "<ISO>", "organizationId": "<orgId>", "data": { "object": { … } } }
     ```
  3. Write one `OutboxEvent` and one `PENDING` `WebhookDelivery` per endpoint
     (`nextAttemptAt = now`).
- The payload is a snapshot at the moment of the change.
- If the transaction rolls back, nothing is sent.
- Event types are a const list in one file, used for validation, the events route and the docs.

### D. The sweep (`POST /internal/jobs/webhook-sweep`, every minute)

- **Claim due deliveries atomically:**
  - `PENDING`, `nextAttemptAt <= now`, and not locked (`lockedUntil` null or past);
  - set `lockedUntil = now + 2 minutes`, using `FOR UPDATE SKIP LOCKED` and at most 200 a
    sweep;
  - send at most 10 at a time;
  - stop claiming after 45 seconds, so a sweep ends before the next one starts.
- **A delivery to an endpoint that is no longer `ACTIVE`** becomes `FAILED` ("endpoint
  disabled") without sending.
- **Sending:** decrypt the secret and sign (F). Any 2xx is success: `SUCCEEDED`, and the
  endpoint's `lastSuccessAt = now` and `failingSince = null`.
- **Failure** (another status, a 3xx, a timeout, or a refused address):
  - store the code or error and the response excerpt;
  - set `failingSince` if it was null;
  - schedule the next attempt at 1 minute, 5 minutes, 15 minutes, 1, 3, 6 and 12 hours, and
    24 hours after the delivery was created. After that it is `FAILED`.
- **Switching off:** after a failure, if `failingSince` is 3 days old or more, the endpoint
  becomes `DISABLED` with reason `FAILING`. Its pending deliveries become `FAILED`.
  - Tell each owner once: an in-app and push notice through `notifyUsers`, kind
    `WEBHOOK_DISABLED`, linking to Settings, and an email through `sendRawEmail` to owners who
    have an email address.
  - The message names the URL, the last error and how to switch it back on.
- **Retention:** each sweep deletes up to 1,000 deliveries and outbox events older than
  30 days (events once no delivery references them).
- **Schedule:** add `* * * * * /usr/local/bin/job.sh webhook-sweep` to `infra/vm/cron/crontab`,
  and the same line to `infra/gcp/README.md`.

### E. The URL safeguard (`backend/src/common/http/safe-webhook-request.ts`)

1. **At registration** (`assertWebhookUrl`):
   - `https:` only, on the default port (443);
   - no user name or password in the URL;
   - a host name, not an IP literal;
   - not `localhost`, and not ending in `.local`, `.internal`, `.localhost` or `.home.arpa`;
   - at most 2,048 characters.
2. **When sending** (`sendWebhook`): use `node:https.request` with a custom `lookup`.
   - The lookup resolves every address of the host and refuses the request if **any** of them
     is blocked: loopback, private (RFC 1918, `fc00::/7`), link-local (`169.254/16`,
     `fe80::/10`), carrier-grade NAT (`100.64/10`), `0.0.0.0/8`, multicast, broadcast, reserved,
     documentation ranges, or IPv4-mapped IPv6 forms of any of these. Cloud metadata addresses
     such as `169.254.169.254` and `fd00:ec2::254` are covered by those ranges.
   - The socket connects to the address the lookup checked, so a DNS answer that changes in
     between can't slip through.
   - Use `net.BlockList`; no new dependency.
3. **Each request:**
   - a 10-second total timeout;
   - at most 64 KB of the response is read, then the socket is destroyed;
   - **redirects are not followed**: a 3xx is a failure.
   - No cookies, no `Authorization`, no internal headers. Only `Content-Type:
     application/json`, `User-Agent: KodiHQ-Webhooks/1`, `X-KodiHQ-Event`,
     `X-KodiHQ-Delivery`, `X-KodiHQ-Signature`.
4. **The transport is an injectable class.** The e2e tests replace it with a recording fake,
   like the SMS and Daraja fakes. The real class is covered by unit tests (below).

### F. Signing

- `X-KodiHQ-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the
  endpoint secret>`.
- The body sent is exactly the bytes signed.
- **The public docs** (the OpenAPI description from slice 1) gain a "Webhooks" section:
  - the envelope and the six event types;
  - the headers;
  - how to verify a signature (reject timestamps older than 5 minutes; compare in constant
    time);
  - retries and switching off;
  - that events can arrive more than once or out of order, so partners should de-duplicate on
    `id`.

### G. Web

**Settings → Organisation → Webhooks**, owners only, under API keys:

- the endpoint list: URL, events, status, last delivery;
- create and edit: URL, event checkboxes, description;
- the secret shown once with a copy button, after create and rotate;
- rotate, delete, disable and enable, each with a confirmation;
- "Send test event", showing the result inline;
- a delivery log per endpoint, with a status filter and resend.

Web tests: the URL check messages, event options per organisation kind, and the delivery
status labels.

### H. Mobile

Nothing. A `WEBHOOK_DISABLED` push opens the app's default screen.

## Not in this slice (say so in Progress)

- `applicant.created` and `remittance.paid` (slice 4, with their public shapes).
- Bank adapters (on hold).
- Other event types, per-event filters, ports other than 443, and IP allow-lists.
- Signing with two secrets during a rotation.

## Tests that must exist

**Backend e2e: new `backend/test/webhooks.e2e-spec.ts`** (with the fake transport):

1. **Managing endpoints:**
   - Owner only (`403 OWNER_ONLY` for a manager with every permission).
   - Step-up on create, on a URL change, on rotate and on delete; an events-only `PATCH` needs
     none.
   - The secret starts with `whsec_`, is returned only on create and rotate, and appears in no
     response or audit row afterwards.
   - The 11th endpoint → `409 WEBHOOK_LIMIT`.
   - `booking.confirmed` refused for a LANDLORD organisation.
2. **URL checks at registration → `422`:** `http://`, a port other than 443, user and password
   in the URL, an IPv4 literal, an IPv6 literal, `localhost`, `x.internal` and `x.local`.
3. **No endpoint, no outbox:** with no endpoint, recording a payment writes no `OutboxEvent`.
   With an endpoint subscribed only to `invoice.issued`, recording a payment writes none either.
4. **Each of the six events, end to end:**
   - The action writes one event with the right `type`.
   - Its `data.object` key set equals the slice 1 shape.
   - The sweep sends it once, with a valid signature that the test checks with the secret.
   - Events from deposit payments and reversals are not emitted.
5. **Rollback:** an action that fails after the emit point (force a failure later in the same
   transaction) leaves no event and sends nothing.
6. **Retries:**
   - A 500 leads to the next attempt at +1 minute.
   - Advance time through the schedule (inject the clock or set `nextAttemptAt`): attempts
     follow the listed steps.
   - The delivery is `FAILED` after 24 hours.
   - A 3xx counts as a failure and its `Location` is never fetched.
7. **No double sending:** two sweeps run at the same time send each delivery exactly once.
8. **Switching off:**
   - A failure when `failingSince` is 3 days old → `DISABLED`/`FAILING`, pending deliveries
     `FAILED`.
   - Each owner gets one notice and one email; a manager gets none.
   - New events write no deliveries for it.
   - `enable` restores it.
9. **Log, resend and test:**
   - The delivery log lists attempts with status, code and error.
   - Resend makes a new delivery with the same event id.
   - Resend on a disabled endpoint → `409 WEBHOOK_DISABLED`.
   - `test` returns the fake's result and is limited to 10 a minute.
10. **Organisation isolation:** org A can't see or act on org B's endpoints or deliveries
    (`404`), and org B's events never go to org A's endpoints.
11. **Rotation:** after `rotate-secret`, the next attempt is signed with the new secret and
    fails to verify with the old one.

**Backend unit:**
- `assertWebhookUrl`, case by case.
- The address check: every blocked range, IPv4-mapped IPv6, and a public address allowed.
- The lookup refuses when any resolved address is blocked (stub DNS).
- `sendWebhook` against `https://localhost` and `https://127.0.0.1.nip.io`-style names is
  refused before connecting (stub DNS to `127.0.0.1`).
- Signing: a known secret, timestamp and body give a known header.
- The retry schedule.

**Web:** as listed in G.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
```

Mobile is unchanged, so its checks are not needed. Report any check you could not run and why.

## Notes for the owner

- **New: Settings → Organisation → Webhooks** (owners only). KodiHQ can tell another system the
  moment something happens:
  - a payment received;
  - an invoice issued;
  - a tenancy started, or notice given;
  - a booking confirmed;
  - a maintenance request opened.
- **Each endpoint gets a signing secret, shown once.** The partner uses it to check that a
  message really came from KodiHQ. The docs explain how.
- **Failed deliveries are retried for 24 hours.** If an endpoint keeps failing for 3 days,
  KodiHQ switches it off and emails the owners. They can switch it back on in Settings.
- **Only public HTTPS addresses are accepted.** KodiHQ never calls addresses inside a private
  network.
- **Applicant and remittance events** come in the next slice.
- **Legal:** the API terms of use already flagged should cover webhooks too, since the same
  data leaves KodiHQ.

## Progress

### Built
- **Data & migration (`backend/prisma/migrations/20270106090000_webhooks/migration.sql`, `schema.prisma`, `org-scope.extension.ts`, `audit.service.ts`):**
  - Added `WebhookEndpointStatus` (`ACTIVE`, `DISABLED`), `WebhookDisabledReason` (`FAILING`, `OWNER`), and `WebhookDeliveryStatus` (`PENDING`, `SUCCEEDED`, `FAILED`).
  - Added `WebhookEndpoint` (`webhook_endpoints`), `OutboxEvent` (`outbox_events`), and `WebhookDelivery` (`webhook_deliveries`) with non-unique index `(endpointId, eventId)` (so manual resends create a fresh delivery row while preserving history), sweep index `(status, nextAttemptAt)`, log index `(endpointId, createdAt DESC)`, and retention indexes.
  - Registered `WebhookEndpoint`, `OutboxEvent`, and `WebhookDelivery` in `ORG_SCOPED_MODELS`, and added `'secretEnc'` to `REDACTED_KEYS` in `AuditService`.
- **URL & IP safeguard (`backend/src/common/http/safe-webhook-request.ts`):**
  - `assertWebhookUrl` enforces `https:` only on port `443`, max 2,048 chars, no credentials, domain hostnames only (rejects IPv4/IPv6 literals), and blocks `localhost`, `.local`, `.internal`, `.localhost`, and `.home.arpa`.
  - `isBlockedAddress` uses `net.BlockList` across all special-purpose IPv4/IPv6 ranges (loopback, RFC 1918, `fc00::/7`, link-local & cloud metadata `169.254.169.254` / `fd00:ec2::254`, CGNAT, documentation, multicast, NAT64/6to4/Teredo, reserved/broadcast, plus unwrapped IPv4-mapped/compatible IPv6).
  - `sendWebhook` uses `https.request` (`agent: false`) with a custom `lookup` that checks **every** resolved DNS record before any socket connects and passes the validated IP directly to the socket, enforces a 10s total timeout, caps response reading at 64 KB (keeping a ≤ 1 KB UTF-8 excerpt), never follows redirects (`3xx` fails), and sends only `Content-Type: application/json`, `User-Agent: KodiHQ-Webhooks/1`, `X-KodiHQ-Event`, `X-KodiHQ-Delivery`, and `X-KodiHQ-Signature`. Exposed via injectable `WEBHOOK_TRANSPORT`.
- **Webhooks module, outbox & sweep (`backend/src/modules/webhooks/`):**
  - Single typed event catalogue (`webhooks.events.ts`): `LANDLORD` & `AGENCY` get `payment.received`, `invoice.issued`, `tenancy.started`, `tenancy.notice`, `maintenance.created`; `HOST` gets `booking.confirmed`, `maintenance.created`.
  - Signing (`webhooks.signing.ts`): `whsec_` + 32 random bytes (`base64url`) encrypted via `FieldCipher` (`webhook_endpoints.secret`), `X-KodiHQ-Signature: t=<unix>,v1=<hmac-sha256>` over exact UTF-8 bytes, and constant-time verification helper.
  - Transactional outbox (`WebhookOutbox` in `@Global()` `WebhookOutboxModule`): single indexed query for `ACTIVE` endpoints subscribed to `type` (returns immediately with zero writes when none match); snapshots `data.object` inside `tx` using the Slice 1 `*_PUBLIC_SELECT` and `toPublic*` mappers.
  - Wired all 13 transactional emission sites across `payments.service.ts` (`create`, `recordAutomatic`), `invoice-issuer.ts` (`issue`), `tenancies.service.ts` (`moveIn`, `addOwner`, `transition` into `NOTICE`), `bookings.service.ts` (`createByHost`, `move` to `CONFIRMED`), `stay-payments.service.ts` (`afterPayment` on `HELD` and reconfirmed `EXPIRED` holds), `public-site.service.ts` (`createBooking` instant-book `CONFIRMED`), and `maintenance.service.ts` (`createForStaff`, `createForTenant`).
  - Owner-only `/api/v1/webhook-endpoints` management API: 10-endpoint cap (`409 WEBHOOK_LIMIT` under org row lock), conditional step-up (`create`, `rotate-secret`, `delete`, and `PATCH` only when `url` changes), `enable`/`disable`, synchronous `test` (`ping` event logged with final status and rate-limited to 10/min per endpoint via `RateLimitService`), paginated `deliveries` log, and `resend` creating a new `PENDING` `WebhookDelivery` row (`409 WEBHOOK_DISABLED` if endpoint is disabled).
  - Sweep job (`POST /api/v1/internal/jobs/webhook-sweep` behind `JobsGuard`, plus every-minute schedules in `infra/vm/cron/crontab` and `infra/gcp/README.md`): claims up to 200 due rows via `FOR UPDATE SKIP LOCKED` (`lockedUntil = now + 2m`), concurrency 10, 45s soft deadline, retry schedule `[+1m, +5m, +15m, +1h, +3h, +6h, +12h, +24h]` from `delivery.createdAt`, auto-disables (`FAILING`) after any failed attempt once `failingSince` ≥ 72h (failing pending deliveries and notifying active owners via `notifyUsers` + `sendRawEmail`), and prunes up to 1,000 deliveries and unreferenced events older than 30 days.
- **Public OpenAPI docs (`backend/src/app.setup.ts`):** Added the `### Webhooks` section documenting the envelope, event types, headers, signature verification, retry/auto-disable rules, and deduplicating by `id`.
- **Web UI (`frontend/src/features/settings/WebhooksSection.tsx`, `webhooksRules.ts`, `OrganizationPage.tsx`, `api.ts`):** Owner-only Webhooks panel under API keys with endpoint list, create/edit sheet (omitting unchanged `url` on `PATCH`), one-time secret reveal + copy dialog, rotate/enable/disable/delete confirmations, inline `Send test event` result, and per-endpoint delivery log sheet with status filter and resend.

### Plan Clarifications Applied
1. `resend` creates a **new** `WebhookDelivery` row (`PENDING`, `attempts = 0`, due now) for the same `eventId`, preserving the prior row's history; `(endpointId, eventId)` uses a non-unique index.
2. Auto-disable triggers after **any** failed attempt when `failingSince` ≥ 72 hours (`status = 'DISABLED'`, `disabledReason = 'FAILING'`), without requiring a delivery to have exhausted all 8 retries first.
3. Endpoint limit set to `10` per organisation (`409 WEBHOOK_LIMIT` on the 11th).
4. Step-up required on `create`, `rotate-secret`, `delete`, and `PATCH` only when `url` changes (events/description-only `PATCH`, `enable`, and `disable` require no step-up).
5. `POST /webhook-endpoints/:id/test` sends event type `ping`, stores one `OutboxEvent` and one final `WebhookDelivery` (`SUCCEEDED` or `FAILED`, never swept/retried), and enforces 10/min per endpoint via `RateLimitService`.
6. Enum values match the brief: `WebhookEndpointStatus` (`ACTIVE` | `DISABLED`), `WebhookDeliveryStatus` (`PENDING` | `SUCCEEDED` | `FAILED`).
7. Signing secrets use `whsec_` + 32 random bytes (`base64url`).
8. Unit tests in `safe-webhook-request.spec.ts` make zero external network calls (stubbed DNS lookup + local self-signed HTTPS server reached only via test-only overrides, while verifying the real lookup still refuses `127.0.0.1` before connecting).
9. `HOST` organisations are offered `booking.confirmed` and `maintenance.created`; `LANDLORD` and `AGENCY` organisations are offered the five rental/maintenance events (excluding `booking.confirmed`), as approved in the plan review.

### Intentionally Not in This Slice
- `applicant.created` and `remittance.paid` (deferred to slice 4 with their public API shapes).
- Bank adapters (on hold).
- Additional event types, per-event filters, ports other than 443, IP allow-lists, and dual-secret rotation windows.
- Mobile changes (none needed; `WEBHOOK_DISABLED` push opens the default screen).
- Existing tests edited: **None**.

### Verification Checks Run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- `cd backend && npx tsc --noEmit` — passed (`0` errors).
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — passed (`0` warnings, `0` errors).
- `cd backend && npm run test` — passed (`78` test files, `432` tests, including `safe-webhook-request.spec.ts` and `webhooks.spec.ts`).
- `cd backend && npm run test:e2e` — passed (`61` E2E suites, `505` tests, including all 11 test groups in `test/webhooks.e2e-spec.ts`).
- `cd frontend && npx tsc -b` — passed (`0` errors).
- `cd frontend && npm run lint` (`oxlint --deny-warnings`) — passed (`0` warnings, `0` errors).
- `cd frontend && npm run test` — passed (`79` test files, `830` tests, including `webhooks.test.ts`).

### Fixed after review (Claude)

- **One broken delivery no longer fails the whole sweep.** If `deliverOne` threw (a secret that
  can't be decrypted after a field-key change, or a database error), `Promise.all` rejected, the
  job returned 500 and retention was skipped. The same row was claimed again when its lock ran
  out, so every later sweep could fail the same way. Each delivery now runs in its own
  `try/catch` in `webhook-sweep.service.ts`. The error is logged and the claim is kept, so the
  2-minute lock works as a backoff. New e2e group **7b** gives one of two endpoints a corrupted
  secret. The sweep returns 200, the healthy endpoint is delivered to, and the broken row stays
  `PENDING` with no attempt counted. The test failed (500) before the fix.
- **New e2e group 12** covers three behaviours the suite didn't test:
  - a success clears `failingSince`, `consecutiveFailures` and sets `lastSuccessAt`;
  - a delivery queued before the owner switches the endpoint off is never sent and becomes
    `FAILED` ("endpoint disabled");
  - deliveries and then their events older than 30 days are pruned.
- **Mutation check.** 34 mutations, run against `webhooks.e2e-spec.ts`, plus the two unit specs
  for the URL safeguard. 30 were caught as built. They covered:
  - the claim: `SKIP LOCKED` and the lock check;
  - switching off: the 3-day rule, pending deliveries failed, notices to owners only, in-app and
    email, and `failingSince` kept between failures;
  - the retry schedule from `createdAt` and its 24-hour end;
  - the outbox: active and subscribed endpoints only, and nothing written with no endpoint;
  - step-up: always on create, rotate and delete, and on `PATCH` only when the URL changes;
  - the 10-endpoint limit, the test rate limit, the test being logged, resend on a disabled
    endpoint, and enable clearing `failingSince`;
  - signing over `<t>.<body>`;
  - the payment emit;
  - the URL safeguard: the blocked-address check, https only, no IP literals, port 443 only,
    and IPv4-mapped addresses.

  Of the four that survived:
  - three (sending to a switched-off endpoint, success not clearing `failingSince`, and no
    pruning) are now caught by group 12;
  - the fourth (a 48-hour threshold) is caught by `webhooks.spec.ts`; it only survived the
    e2e-only run.
- **Existing tests:** none were edited or removed. The check run's 505 e2e tests are now 507.

### Security follow-up (Claude)

An automated security review of the pushed commit raised three points. All three applied:

- **Audit entries keep only the URL's origin** (`urlOrigin`, e.g. `https://hooks.example.com`),
  not the full URL. Receivers often put a token in the path or query. The endpoint list is
  owner-only, but the audit log is readable by any role with `audit:view`, which Managers have by
  default. This replaces the brief's "audit with `url`". Test 1 now changes the URL to one with a
  token and checks the token appears nowhere in the audit log.
- **Refused-address errors no longer name the resolved IP.** Both cases now read
  "`<host>` did not resolve to a public address", both when every address is blocked and when
  the lookup returns nothing. The message reaches the delivery log, and the IP would let a
  customer map KodiHQ's internal DNS. The unit spec checks the exact message and that
  `169.254.169.254` is absent. Putting the old message back fails it.
- **The "webhook disabled" email failure is logged with the owner's `userId`**, not their email
  address, matching the rest of the codebase.

Checks after the follow-up: backend 432 unit and 507 e2e, frontend 830; typecheck, lint and
Prettier clean.

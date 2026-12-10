# Phase 24, slice 6: Xero sync

The sixth slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Slices 1–5
are built. Read slice 5 first (`…-slice-5-quickbooks-sync.md`), with its plan review and
review notes: this slice is the same feature for Xero, on the same models and job.

**The feature:** an organisation connects its Xero organisation instead of QuickBooks. KodiHQ
then sends one **manual journal per day** to Xero every night, the same daily summary slice
5 sends to QuickBooks. Mapping, the sync log, "Sync now", "Send again" and disconnecting work
the same way.

An organisation has at most one accounting connection at a time: QuickBooks or Xero.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. One sync engine, two providers

Slice 5's service and client are QuickBooks-only. This slice splits them:

- **A provider-neutral engine:** connecting, token refresh under the row lock, the job,
  leases, months and days, hashing, mapping, the log, disconnect. Slice 5's
  `quickbooks-sync.service.ts` becomes `ledger-sync.service.ts`. `qbo-sync.ts` keeps its
  pure functions and is renamed `ledger-sync.ts`; only QuickBooks-specific helpers stay
  under a QuickBooks name.
- **A `LedgerAdapter` per provider,** which turns the engine's calls into the provider's:
  - `authorizeUrl(state, redirectUri)`;
  - `connect(code, redirectUri)`: exchanges the code, chooses the external organisation,
    and returns the tokens, its id, its name and its home currency;
  - `refresh(refreshToken)` and `revoke(refreshToken)`;
  - `listAccounts(token, tenantId)`: normalised as `{ id, code, name, type, usable,
    unusableReason }`;
  - `createAccount(token, tenantId, { code, name, kodiType, isBankCode })`;
  - `createEntry`, `updateEntry` and `deleteEntry` for a day.

  Errors are the slice 5 kinds (auth, transient, not found, stale, other), normalised by the
  adapter.
- `QuickBooksAdapter` wraps the existing `QuickBooksClient`. `XeroAdapter` wraps a new
  `XeroClient`, which has the same three implementations as slice 5 (HTTP, simulated, and the
  tests' fake).
- **QuickBooks behaviour doesn't change.** Slice 5's tests keep passing, edited only for the
  route move in §6 and renamed imports.

### 2. The schema

- `AccountingProvider` gains `XERO`. `externalTenantId` is the Xero tenant id.
- `AccountingSyncDay.syncToken` becomes nullable (Xero has none).
- `AccountingAccountLink.externalCode String?`: the Xero account code at mapping time, shown
  on the page. Sending uses the code from that run's account list (§4), not this copy.
- The partial unique index already allows one live connection per organisation whatever the
  provider. Connecting Xero while QuickBooks is connected (or the other way round) is 409
  `ACCOUNTING_CONNECTED`, as in slice 5.

### 3. Connecting to Xero (OAuth 2.0)

Same flow as slice 5 §6: a step-up, a single-use state, the web page at
`${APP_URL}/app/accounting/xero`, and a callback route.

- **Authorize:** `https://login.xero.com/identity/connect/authorize` with
  `response_type=code`, `client_id`, `redirect_uri`, `state` and
  `scope=offline_access accounting.manualjournals accounting.settings`.

  Xero's granular scopes are the only ones apps created since 2 March 2026 can ask for.
  `offline_access` is what gives a refresh token.
- **Token:** `POST https://identity.xero.com/connect/token`, with basic auth.
  - Access tokens last 30 minutes. Refresh when less than 5 minutes are left, as slice 5 does.
  - **The refresh token changes on every refresh.** Store the new one every time, under the
    same row lock.
- **Choosing the organisation:** `GET https://api.xero.com/connections` lists every Xero
  organisation this app may reach for the user.
  - Keep the ones whose `authEventId` equals the `authentication_event_id` claim in the new
    access token (a JWT; read the claim, don't verify it).
  - Exactly one must match. If several do (the user ticked more than one organisation on
    Xero's consent screen), remove them (`DELETE /connections/{id}`), revoke the token and
    refuse with 422: "Choose one Xero organisation at a time."
- **Currency:** `GET https://api.xero.com/api.xro/2.0/Organisation` with the
  `xero-tenant-id` header. If `BaseCurrency` isn't KES, revoke and refuse with 422, as in
  slice 5. The company name is the organisation's `Name`.
- **Revoke:** `POST https://identity.xero.com/connect/revocation` with the refresh token.
  That also removes the connection on Xero's side.

### 4. Accounts in Xero

**Xero manual journals can't post to bank accounts or to system accounts** (accounts
receivable, accounts payable, tax and the other `SystemAccount` ones). Archived accounts and
accounts without a code can't be used either, because journal lines name the account by
`AccountCode`.

- **`usable` is false** for:
  - type `BANK`: "Xero doesn't allow journals to bank accounts";
  - any `SystemAccount`: "Xero keeps this account for its own entries";
  - `Status` `ARCHIVED`: "Archived in Xero";
  - no `Code`: "Give it a code in Xero first".

  The select doesn't offer unusable accounts. `PUT …/accounts` refuses them with 422 and that
  reason. Slice 5's A/R and A/P rule becomes the QuickBooks adapter's `usable`.
- **Matching** (on connect and with "Match again"): a usable account whose `Code` equals the
  KodiHQ code, otherwise one whose name equals the KodiHQ name. Same rules as slice 5.
- **Create missing in Xero:** `PUT /Accounts` with `Code` = the KodiHQ code, `Name` = the
  KodiHQ name, and this `Type`:

  | KodiHQ account | Xero `Type` |
  |---|---|
  | ASSET, bank or cash code (as `iifAccountType` decides) | `CURRENT` |
  | ASSET, any other | `CURRENT` |
  | LIABILITY | `CURRLIAB` |
  | EQUITY | `EQUITY` |
  | INCOME | `REVENUE` |
  | EXPENSE | `EXPENSE` |

  **KodiHQ's bank and cash accounts become current-asset clearing accounts in Xero.** Journals
  can't reach a Xero bank account, and a `BANK` account needs a real bank account number. The
  Sync tab says so in one sentence when Xero is connected: "Xero doesn't allow journals to
  bank accounts, so KodiHQ's cash, M-Pesa and bank accounts go to clearing accounts.
  Reconcile them against your bank feeds in Xero."

  A code or name that Xero already has fails for that account, with Xero's message, as in
  slice 5.
- **Each run lists the accounts once.** The code sent for a mapping is that run's code for
  the mapped `AccountID`. A mapped account that is now unusable fails the days that use it:
  "Xero account <name> can't take journals: <reason>."

### 5. Sending a day to Xero

`/api.xro/2.0/ManualJournals`, with the `xero-tenant-id` header:

- **Body:**
  - `Narration`: slice 5's note ("KodiHQ daily summary for DD/MM/YYYY. Changes made here are
    replaced at the next sync.");
  - `Date`: the day;
  - `Status: "POSTED"`;
  - `LineAmountTypes: "NoTax"`: no tax is added to the lines, whatever the accounts' default
    tax rates;
  - `JournalLines`: `{ AccountCode, Description, LineAmount }`. The same gross lines as slice 5:
    a debit is a positive `LineAmount`, a credit a negative one. Two decimals.
- **New day:** `PUT /ManualJournals`. Store `ManualJournalID` as `externalId`.
- **Changed day:** `POST /ManualJournals/{id}` with the full body.
  - If Xero refuses to change it (a validation error naming the journal's status, or the
    journal has been voided or deleted in Xero), void it if it isn't already void, then create
    it again and store the new id.
  - Xero has no `SyncToken`: KodiHQ's version simply replaces what is there.
- **Emptied day:** void it (`POST /ManualJournals/{id}` with `Status: "VOIDED"`). A journal
  that is already void or gone counts as done.
- **Errors:**
  - 400 `ValidationException`: the message is the first `ValidationErrors[].Message`;
  - 401: auth, refresh once and retry once, as in slice 5;
  - 403: an auth error (the connection was removed or the scope is missing). It sets
    `NEEDS_RECONNECT`;
  - 404: not found;
  - 429 and 5xx: transient.
  - A date before Xero's lock date comes back as a validation error and fails that day.

### 6. Routes: provider-neutral, except connect

Slice 5 put everything under `accounting/quickbooks`. Everything that acts on the current
connection moves to `accounting/ledger`. Only connecting is per provider:

| Route | Was |
|---|---|
| `GET accounting/ledger` | `GET accounting/quickbooks`. Now `{ providers: { QUICKBOOKS: { available }, XERO: { available } }, connection, accounts, months, runs }`, where `connection` carries its `provider` |
| `PUT accounting/ledger/settings`, `GET …/external-accounts`, `PUT …/accounts`, `POST …/accounts/match`, `POST …/accounts/create`, `POST …/sync`, `GET …/runs/:id`, `POST …/disconnect` | the same routes under `accounting/quickbooks` |
| `POST accounting/quickbooks/connect`, `POST accounting/quickbooks/callback` | unchanged |
| `POST accounting/xero/connect`, `POST accounting/xero/callback` | new |

Permissions, step-ups and audits are as in slice 5. Audit actions become
`accounting.ledger.*`, with the provider in `after`. The connect and callback audits keep
their provider in the action (`accounting.xero.connect`).

**Configuration:** `XERO_MODE` (`live` | `simulated`, refused as `simulated` in production),
`XERO_CLIENT_ID` and `XERO_CLIENT_SECRET`. Xero has no separate sandbox host; testing uses its
demo company. `XERO` is available like `QUICKBOOKS` in slice 5.

### 7. Two improvements to the engine, for both providers

- **Creates are idempotent.** The key is SHA-256 of `connectionId`, the day and the day's
  hash.
  - Xero: the `Idempotency-Key` header on every create, update and void.
  - QuickBooks: `requestid` on the create.

  A run that dies after the provider saved an entry but before KodiHQ stored its row then gets
  the same entry back instead of a duplicate. This closes the risk noted in slice 5's review.
- **`Retry-After` is honoured.** A transient error carrying `Retry-After` holds the
  connection's lease until then (at most 24 hours) instead of releasing it. The next tick
  doesn't spend calls on a provider that has said to wait. This matters most for Xero, which
  allows 60 calls a minute per organisation and caps calls per day by plan.

### 8. The page

The Sync tab reads `GET accounting/ledger`.

- **Not connected:** "Connect to QuickBooks" and "Connect to Xero", each shown when its
  provider is available, with the "Send from" month select shared.
- **Connected:** as in slice 5, with the provider's name ("QuickBooks Online" or "Xero") in
  the texts. For Xero, show the clearing-account sentence (§4) above the Accounts table.
- **The Accounts select** shows only usable accounts, as `<code> <name>` for Xero.
- **Callback page:** `/app/accounting/xero`, the same as `/app/accounting/quickbooks`, posting
  to `accounting/xero/callback`. Both use one component, given the provider.

## Out of scope

- **Xero tracking categories per property,** and QuickBooks classes.
- **Records one by one** (slice 7, decided later).
- **Xero webhooks** and pulling anything back.
- **Choosing among several Xero organisations in KodiHQ:** the user picks one on Xero's
  screen.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the adapter interface, and which parts of slice 5's service move into the
     QuickBooks adapter;
   - every slice 5 test you will edit and the exact reason (only route paths, imports and
     audit action names may change);
   - the migration;
   - how the tenant is chosen from `/connections`, step by step;
   - the update-then-void-and-create fallback for Xero, with the errors that trigger it;
   - how `Retry-After` reaches the lease;
   - the files you will add, rename or change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Don't call Xero or Intuit.** Every test uses fakes; nothing needs real keys.
7. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Slice 5:**
  - `accounting/quickbooks-sync.service.ts`, `quickbooks.client.ts`, `qbo-sync.ts`;
  - the controllers `quickbooks-sync.controller.ts` and `accounting-sync-jobs.controller.ts`;
  - the e2e `test/accounting-5.e2e-spec.ts` and its `FakeQuickBooksClient`;
  - the web `SyncTab.tsx` and `QuickBooksCallbackPage.tsx`.
- **Encrypted secrets:** `FieldCipher`, as slice 5 uses it.
- **Env modes:** `config/env.ts` (`QUICKBOOKS_MODE`, `DARAJA_MODE`).

## Tests that must exist

**Unit** (`ledger-sync.spec.ts` and a new `xero.spec.ts`)
1. Xero journal body: debits positive, credits negative, two decimals, `NoTax`, `POSTED`, the
   narration; the lines sum to zero.
2. Xero `usable`: bank, system, archived and code-less accounts are unusable, each with its
   reason; others are usable.
3. Xero account type for "Create missing": each row of the §4 table, and bank or cash codes
   become `CURRENT`.
4. Choosing the tenant: one `authEventId` match is chosen; none or several is refused.
5. The idempotency key is stable for the same connection, day and hash, and differs when any
   of them differs.

**E2E** (`accounting-6.e2e-spec.ts`, with a fake `XeroClient`)
6. Connect:
   - the single-use state, as in slice 5;
   - several organisations in one consent → 422, with their connections deleted and the token
     revoked;
   - a USD organisation → 422 and revoked;
   - a KES organisation saved with the tokens encrypted and accounts matched by code, then by
     name.
7. With QuickBooks connected, connecting Xero → 409 `ACCOUNTING_CONNECTED`. After
   disconnecting QuickBooks, Xero connects.
8. A run creates one posted manual journal per day up to yesterday, with the §5 body and an
   idempotency key; a second run sends nothing.
9. A changed day is updated in place. When the fake refuses the update, the old journal is
   voided and a new one created, with the new id stored. An emptied day is voided and its row
   removed. A journal already voided in Xero counts as done.
10. Accounts:
    - a bank or system account is refused by `PUT …/accounts` with its reason;
    - a mapped account archived in Xero fails the days that use it;
    - "Create missing" makes bank and cash codes `CURRENT`, with the KodiHQ codes;
    - a code clash fails only that account.
11. Tokens and errors:
    - a refresh stores the rotated refresh token;
    - a 403 → `NEEDS_RECONNECT`;
    - a 429 with `Retry-After: 120` holds the lease about 2 minutes, and a tick before then
      claims nothing.
12. The provider-neutral routes work for a QuickBooks connection too (one smoke run through
    `accounting/ledger`). Slice 5's suite passes with only the §6 edits.
13. QuickBooks creates send `requestid`, and repeating a create with the same key gives back
    the same entry.
14. Permissions and isolation, as slice 5 test 14, on the Xero routes.

**Web**
15. The Sync tab shows a connect button for each available provider, the Xero
    clearing-account sentence only for Xero, and only usable accounts in the select.

## Legal / Compliance

- **Same as slice 5:** account totals only (no tenant, landlord or guest names); tokens
  encrypted and revoked on disconnect; connecting needs `accounting:manage` and a step-up,
  and is audited.
- **Xero's developer terms and pricing** (owner, before going live; see the plan).

## Plan review changes (added at plan review)

The plan matches the brief: the adapter split, the route move, the migration, choosing the
tenant from `authEventId`, and `Retry-After` reaching the lease. Build it with these changes:

1. **The job must check availability per provider.** `runDue` starts with
   `if (!this.isAvailable()) return`, and that only asks about QuickBooks. With Xero
   configured and QuickBooks not, nothing would ever sync. Claim only connections whose
   provider is available: filter the claim query by the list of available providers, and
   return early only when neither is. Add an e2e case: QuickBooks not configured, Xero
   configured, and a Xero run still happens.
2. **Don't decide the Xero fallback by matching error text.** When `POST
   /ManualJournals/{id}` fails:
   - 404 → create it again;
   - 400 → read the journal (`GET /ManualJournals/{id}`):
     - `VOIDED`, `DELETED` or missing → create it again;
     - `POSTED` → void it, then create it again. If the void is refused too (a lock date, for
       example), fail the day with the **update's** message and keep the row as it was.

   The same goes for an emptied day: a refused void counts as done only if the journal reads
   back as `VOIDED` or `DELETED`, or is missing.
3. **Idempotency keys name the operation.** The key is SHA-256 of the operation (`create`,
   `update` or `void`), the connection, the day and the day's hash, plus the external id for
   `update` and `void`. One key never covers two different requests, and a recreate after a
   void doesn't reuse the void's key.
4. **QuickBooks' `requestid` must be 36 characters or fewer.** Intuit limits it to 50; a
   SHA-256 hex digest is 64. Use the first 36 hex characters of the key.
5. **A 403 means reconnect for Xero only.** The QuickBooks adapter keeps slice 5's behaviour:
   a 403 is an API error that fails the day. For Xero, save `NEEDS_RECONNECT` and `lastError`
   ("Xero refused access. Connect again.") so they stay saved when the run stops, as slice 5
   does for `invalid_grant`.
6. **Slice 5 test edits:** route paths and imports, as listed. `accounting-5` asserts no audit
   action names today, so none need changing.

## Progress

**Completed (2026-12-10):**

- **Schema & migration (`20270201090000_xero_sync`):** Added `XERO` to `AccountingProvider`, made `AccountingSyncDay.syncToken` nullable, and added `AccountingAccountLink.externalCode` in `backend/prisma/schema.prisma`. Applied to both `hodi_dev` and `hodi_test`.
- **Environment config (`backend/src/config/env.ts`):** Added `XERO_MODE` (defaults to `live` in production, `simulated` otherwise; refused as `simulated` in production), `XERO_CLIENT_ID`, and `XERO_CLIENT_SECRET`, with test coverage in `backend/src/config/env.spec.ts`.
- **Pure logic & unit tests (`ledger-sync.ts`, `ledger-sync.spec.ts`, `xero.ts`, `xero.spec.ts`):**
  - Renamed `qbo-sync.ts` → `ledger-sync.ts` and `qbo-sync.spec.ts` → `ledger-sync.spec.ts` (preserving all slice 5 tests including post-review boundary tests).
  - Added `dayIdempotencyKey` (SHA-256 of operation + connectionId + day + hash + optional externalId), `qboRequestId` (first 36 hex chars), and `parseRetryAfterSeconds` (clamped to 1–86,400 s).
  - Implemented `xero.ts` (`buildXeroJournalBody`, `xeroAccountUsability`, `xeroAccountType`, `decodeJwtAuthEventId`, `selectXeroTenant`) and unit tests 1–4 in `xero.spec.ts` + unit test 5 in `ledger-sync.spec.ts`.
- **Adapters & clients (`ledger-adapter.ts`, `quickbooks.client.ts`, `quickbooks.adapter.ts`, `xero.client.ts`, `xero.adapter.ts`):**
  - Added `LedgerAdapter` and normalized `Ledger*Error` classes.
  - Updated `QuickBooksClient` to send `requestid` (36 hex chars) on `createJournalEntry`, parse `Retry-After` on 429/5xx, and deduplicate by `requestId` in `SimulatedQuickBooksClient`.
  - Wrapped `QuickBooksClient` in `QuickBooksAdapter` (keeping slice 5's 403-fails-day behaviour and name+type-only account creation).
  - Built `XeroClient` (`HttpXeroClient` + `SimulatedXeroClient`) and `XeroAdapter`: `authEventId` tenant selection (deleting extra connections and revoking on multi-org), live account usability checks, `CURRENT` clearing accounts for bank/cash codes, `Idempotency-Key` on create/update/void, status-read fallback on 400/404 without error-text matching (preserving the update error message if a fallback void is also refused), and 403 → `LedgerAuthError('forbidden', 'Xero refused access. Connect again.')`.
- **Provider-neutral engine & routes (`ledger-sync.service.ts`, `ledger-sync.controller.ts`, `ledger-sync.dto.ts`, `accounting-sync-jobs.controller.ts`, `accounting.module.ts`):**
  - Moved connection routes to `/api/v1/accounting/ledger/*` and kept `/api/v1/accounting/quickbooks/{connect,callback}` alongside new `/api/v1/accounting/xero/{connect,callback}`.
  - Updated `runDue` to filter claimed connections by available providers (`provider::text = ANY(...)`), returning early only when neither provider is configured.
  - Honoured `Retry-After` by holding `leaseUntil` until the requested wait time (capped at 24 h) while keeping `syncRequestedAt` set.
  - Persisted `NEEDS_RECONNECT` on Xero 403 while preserving slice 5's surviving-401 behaviour.
- **Tests:** Updated `backend/test/accounting-5.e2e-spec.ts` (route paths and imports only; all 10 tests pass unchanged) and added `backend/test/accounting-6.e2e-spec.ts` covering E2E tests 6–14, Xero-only availability in `runDue`, lock-date void refusal keeping the row, and `Retry-After` lease holding.
- **Frontend (`SyncTab.tsx`, `LedgerCallbackPage.tsx`, `AccountingPage.tsx`, `App.tsx`, `types.ts`, `api.ts`, `rules.ts`, `rules.test.ts`):**
  - Updated Sync tab to read `GET /accounting/ledger`, show connect buttons per available provider, display provider-specific copy and the Xero clearing-account sentence (only for Xero), format Xero account select options as `<code> <name>` with unusable accounts excluded, and share `LedgerCallbackPage` across `/app/accounting/quickbooks` and `/app/accounting/xero`.
  - Added web test 15 in `frontend/src/features/accounting/rules.test.ts`.

**Checks run:**
- `backend`: `npm run format`, `npm run typecheck`, `npm run lint` (0 warnings, 0 errors), `npm test` (111 files, 653 tests passed), `npm run build`, and full `npm run test:e2e` (93 files, 705 tests passed, including `accounting-5.e2e-spec.ts` and `accounting-6.e2e-spec.ts`).
- `frontend`: `npm run typecheck`, `npm run lint` (0 warnings, 0 errors), `npm test` (100 files passed), `npm run build`.
- Nothing committed or pushed; `hodi_app/` and `mobile/` untouched.

### Fixed after review (Claude)

- **A recreate could get back the old, voided entry.** When an update was refused (Xero) or
  the entry was gone (QuickBooks 610), the recreate used the day's plain create key. If the day
  had changed back to an earlier version, that key was the one its first create used, so the
  provider would hand back the first entry (by then voided or deleted) instead of making a new
  one. The day stayed pointed at it and, with its hash matching, was never sent again. The
  recreate key now includes the external id of the entry it replaces
  (`ledger-sync.service.ts`); a create for a new day keeps the plain key.
- **Tests added:**
  - unit (`ledger-sync.spec.ts`): `update` and `void` keys differ for the same entry;
  - e2e 15 (`accounting-6.e2e-spec.ts`):
    - a QuickBooks connection is not claimed while QuickBooks isn't configured;
    - a Xero day sent at 2,000, updated to 2,500 and then changed back to 2,000 while the
      update is refused gets a new posted journal, and the first is voided.
    It failed before the fix (`mj-3001` kept).
- **Mutation testing:** 30 mutants on `ledger-sync.ts`, `xero.ts`, `xero.adapter.ts`,
  `quickbooks.adapter.ts` and `ledger-sync.service.ts`, covering:
  - key parts, `Retry-After` parsing and its cap, `requestid` length;
  - journal signs and `NoTax`, each account usability rule, tenant selection;
  - the update and void fallbacks, the claim filter, the lease hold, 403 handling, live
    account checks.
  Two survived at first: the operation in the key and the available-provider claim filter.
  The tests above kill both, plus a mutant that undoes the fix.

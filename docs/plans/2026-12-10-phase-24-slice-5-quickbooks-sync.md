# Phase 24, slice 5: QuickBooks Online sync

The fifth slice of Phase 24. Plan: `docs/plans/2026-12-09-phase-24-plan.md`. Slices 1–4
are built:
- `…-slice-1-chart-and-journal.md`;
- `…-slice-2-agencies-stays-funds.md`;
- `…-slice-3-monthly-export.md`;
- `…-slice-4-period-locking.md`.

Read their decisions and review notes first.

**The feature:** an organisation connects its QuickBooks Online company once. From then on
KodiHQ sends its journal there every night as **one journal entry per day**: the day's
debits and credits summed per account. The accountant never imports a file again.

- **Sending again changes, never duplicates.** Each day's entry keeps its QuickBooks id.
  When a day's journal changes (a late record, a chart remap), the same entry is updated.
- **The organisation maps its accounts once.** Each KodiHQ account is matched to a
  QuickBooks account, automatically where the names or numbers match, or by hand, or by
  creating the missing ones in QuickBooks with one button.
- **A sync log** shows every run, what changed, and what failed and why.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-10)

### 1. A daily summary journal now; records one by one later

The spec offers two modes: records pushed one by one (customers, invoices, payments,
expenses), or one daily summary journal. **This slice builds the daily summary journal
only.**

- It reuses the journal KodiHQ already works out (plan decision 1), the chart mapping, and
  period locking, so QuickBooks and KodiHQ's own journal can't disagree.
- **It carries no tenant or landlord names,** only account totals. Pushing customers and
  invoices would copy every tenant's name into QuickBooks.
- Pushing records one by one would rebuild receivables inside QuickBooks, which then needs a
  customer per tenant and dates that differ from KodiHQ's allocation dates (plan decision 2).
  The plan now lists it as a later slice, to be decided after Xero.

### 2. What a day's entry is

The day's entries are the month journal's entries (`loadMonthRecords` + `buildJournal`, the
same as `GET /accounting/journal`) whose `date` is that day. That includes records booked
late on the 1st (slice 4).

- **Lines:** per account code, one debit line with the sum of the day's debits and one
  credit line with the sum of its credits. A zero sum gives no line. Lines are sorted by
  account code, debit before credit.
- **Line description:** the KodiHQ account name.
- **Entry fields:** `TxnDate` the day; `DocNumber` `KH-YYYY-MM-DD`; `PrivateNote`
  "KodiHQ daily summary for DD/MM/YYYY. Changes made here are replaced at the next sync."
- **Amounts** in shillings with two decimals (`toMajorString`). The lines balance because
  every journal entry does. If a day ever doesn't balance, the day fails with an error and
  nothing is sent.
- **Not sent:** properties (QuickBooks classes are a later slice, plan decision 7) and
  anything about tenants, landlords or guests.
- **Hash:** SHA-256 of a canonical JSON of the day and its lines, with each line's QuickBooks
  account id. A day is sent only when its hash differs from the last one sent, so remapping
  an account resends the days that use it.

A pure function builds this: `dailySummaries(entries) → { day, lines }[]`, in a new
`accounting/qbo-sync.ts`.

### 3. Which days a run sends

- **Sync from:** the organisation chooses a month when it connects. The first day of that
  month is the first day sent. It can be any of the 24 latest months, and defaults to the
  current month. It can be changed later. Moving it later doesn't delete what was sent.
- **Never today:** a run sends days up to yesterday (Nairobi). Today is still changing.
- **Months a run works on:** every month from sync-from to the current month, except:
  - a month that was **sent completely** and is **locked** (its journal can't change, slice
    4);
  - a month that was sent completely and is **more than 12 months old**. "Send this month
    again" on the page covers those.

  "Sent completely" is a per-month row written when every day of the month that the run
  covered went through. A failed day clears it.
- **Days that become empty:** a day that was sent but now has no lines is deleted in
  QuickBooks, and its sync row is removed.

So the work per run stays bounded: at most 13 months once the first sync is done, fewer with
locks.

### 4. Account mapping

A KodiHQ account code maps to one QuickBooks account id. Only the codes that appear in the
journal days being sent need a mapping.

- **Automatic matching** (on connect, and with "Match again"): an active QuickBooks account
  whose `AcctNum` equals the KodiHQ code, otherwise one whose name equals the KodiHQ name
  (case and outer spaces ignored). An existing mapping is never replaced by "Match again".
- **By hand:** a select per KodiHQ account listing the QuickBooks accounts.
- **Create missing in QuickBooks:** creates each unmapped account with the KodiHQ name and
  this type:

  | KodiHQ type | QuickBooks `AccountType` |
  |---|---|
  | ASSET, a bank or cash code (as `iifAccountType` in `journal-export.ts` decides) | `Bank` |
  | ASSET, any other (receivables included) | `Other Current Asset` |
  | LIABILITY | `Other Current Liability` |
  | EQUITY | `Equity` |
  | INCOME | `Income` |
  | EXPENSE | `Expense` |

  A name that already exists in QuickBooks with another type fails for that account, with
  QuickBooks' message.
- **Accounts Receivable and Accounts Payable types can't be chosen:** QuickBooks requires a
  customer or vendor on every journal line posted to them. They are left out of the select
  and refused by the API with 422, with a message saying why. This is the same reason the IIF
  export types receivables as `OCASSET`.
- **A month with an unmapped account fails** each of its days that use one, with "Map these
  accounts first: 1100 Rent receivable, …". Other days still go.

### 5. The connection

```prisma
enum AccountingProvider {
  QUICKBOOKS
}

enum AccountingConnectionStatus {
  CONNECTED
  NEEDS_RECONNECT // a refresh failed: the organisation must connect again
  DISCONNECTED
}

/// Phase 24, slice 5: one row per external company an organisation has connected.
model AccountingConnection {
  id               String                     @id @default(uuid(7)) @db.Uuid
  orgId            String                     @db.Uuid
  provider         AccountingProvider
  externalTenantId String // QuickBooks realmId
  companyName      String
  status           AccountingConnectionStatus
  tokensEnc        Bytes? // FieldCipher JSON { accessToken, refreshToken }; null once disconnected
  accessExpiresAt  DateTime?
  refreshExpiresAt DateTime?
  syncFrom         String // YYYY-MM, the first month sent
  syncRequestedAt  DateTime? // "Sync now", picked up by the job
  leaseUntil       DateTime? // a run in progress
  lastRunAt        DateTime?
  lastError        String?
  connectedById    String                     @db.Uuid
  disconnectedById String?                    @db.Uuid
  disconnectedAt   DateTime?
  createdAt        DateTime                   @default(now())
  updatedAt        DateTime                   @updatedAt

  @@unique([orgId, provider, externalTenantId])
}
```

Also:
- `AccountingAccountLink` (`connectionId`, `code`, `externalId`, `externalName`,
  `@@unique([connectionId, code])`);
- `AccountingSyncDay` (`connectionId`, `day` YYYY-MM-DD, `externalId`, `syncToken`, `hash`,
  `sentAt`, `@@unique([connectionId, day])`);
- `AccountingSyncMonth` (`connectionId`, `period`, `completedAt`,
  `@@unique([connectionId, period])`);
- `AccountingSyncRun` (`connectionId`, `trigger` SCHEDULED | MANUAL, `startedById?`,
  `startedAt`, `finishedAt?`, `created`, `updated`, `deleted`, `failed` counts, `error?`);
- `AccountingSyncEvent` (`runId`, `day`, `action` CREATED | UPDATED | DELETED | FAILED,
  `message?`). Days that didn't change write no event.
- `AccountingConnectAttempt` (`id`, `orgId`, `userId`, `stateHash`, `expiresAt`,
  `usedAt?`), for the OAuth state.

Every new model has `orgId` and goes in `ORG_SCOPED_MODELS`. A partial unique index in the
migration allows only one connection per organisation that isn't `DISCONNECTED`.

**Reconnecting the same company reuses its row,** with its mappings and sent days, so nothing
is sent twice. Connecting a different company while one is connected is refused with 409
`ACCOUNTING_CONNECTED` ("Disconnect <company> first.").

**Tokens:**
- encrypted with `FieldCipher`, context `${orgId}:accounting.${connectionId}.tokens`, like
  `daraja-config.service.ts`. They never appear in an API response, a log or the audit;
- the access token lasts an hour. Refresh it when less than 5 minutes are left;
- **QuickBooks changes the refresh token's value as it is used.** Store the refresh token
  from every refresh response, and `x_refresh_token_expires_in` as `refreshExpiresAt`.
  Refresh under `SELECT … FOR UPDATE` on the connection row, and re-read first: if another
  process has just refreshed, use its token;
- `invalid_grant` on a refresh sets `NEEDS_RECONNECT` and `lastError`, and stops sending;
- a 401 on an API call refreshes once and retries once.

**Home currency must be KES.** On connect, read the company's preferences. If
`CurrencyPrefs.HomeCurrency` isn't KES, revoke the token, store nothing, and refuse with 422
("This QuickBooks company keeps its books in USD. KodiHQ sends shillings.").

**Disconnect:** revoke the refresh token at Intuit (a failure is logged, not shown), clear
`tokensEnc` and the expiry times, and set `DISCONNECTED`. What was sent stays in QuickBooks.

### 6. Connecting (OAuth 2.0)

The web keeps its token in the browser and sends it as a bearer header, so the redirect from
Intuit lands on a **web page**, which hands the code to the API.

1. `POST /accounting/quickbooks/connect` (`accounting:manage`, all properties, step-up),
   body `{ syncFrom }` → creates an `AccountingConnectAttempt` (32 random bytes, stored as a
   SHA-256 hash, 10 minutes) and returns `{ url }`:
   `https://appcenter.intuit.com/connect/oauth2?client_id=…&response_type=code&scope=com.intuit.quickbooks.accounting&redirect_uri=…&state=…`.
2. Intuit sends the browser to `${APP_URL}/app/accounting/quickbooks` with `code`, `state` and
   `realmId`.
3. That web page posts them to `POST /accounting/quickbooks/callback` (`accounting:manage`,
   all properties, no second step-up). The API:
   - finds the attempt by the state's hash. It must be unused, unexpired, and from **this
     user in this organisation**; otherwise 422 "This QuickBooks link has expired. Start
     again.";
   - marks it used before anything else;
   - exchanges the code at
     `https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer` (basic auth with the
     client id and secret);
   - checks the currency, reads the company name, saves the connection, runs the automatic
     matching, and sets `syncRequestedAt` so the first sync starts within minutes;
   - returns the connection. The page then goes to `/app/accounting?tab=sync`.

API calls go to `https://quickbooks.api.intuit.com/v3/company/{realmId}/…`, or the sandbox
host when `QUICKBOOKS_ENVIRONMENT=sandbox`, with `minorversion=75` on every call (Intuit
ignores anything lower since August 2025).

### 7. Sending a day

- **New day:** create the journal entry; store its `Id` and `SyncToken`.
- **Changed day:** update with the stored `Id` and `SyncToken` (a full update, lines
  replaced).
  - **The SyncToken is stale** (someone edited the entry in QuickBooks): read the entry,
    then update again with the new token. KodiHQ's version wins, as the note on the entry
    says.
  - **The entry was deleted in QuickBooks:** create it again and store the new id.
- **Emptied day:** delete with `Id` and `SyncToken`. An entry already gone counts as
  deleted.
- **Any other QuickBooks error** (closed books in QuickBooks, a deleted account, validation)
  fails that day: a `FAILED` event with QuickBooks' message, and the run goes on with the
  next day. A 429 or 5xx stops the run for this connection; the next run continues.

### 8. Runs and the job

- **Job:** `POST /internal/jobs/accounting-sync`, every 5 minutes in `infra/vm/cron/crontab`
  (and the matching entry in `infra/gcp/README.md`), behind `JobsGuard`, like
  `webhook-sweep`. Each tick it picks `CONNECTED` connections where:
  - `syncRequestedAt` is set; or
  - it is after 03:00 Nairobi and `lastRunAt` is before today's 03:00.
- **One run per connection at a time:** claim with a conditional update of `leaseUntil` (10
  minutes), like the webhook sweep. Each connection runs in
  `runWithContext(emptyContext({ orgId }))`.
- **A run stops after 4 minutes** and leaves the rest to the next tick. Unfinished months
  aren't "sent completely", so they are picked up again.
- **"Sync now"** (`POST /accounting/quickbooks/sync`, `accounting:manage`) sets
  `syncRequestedAt`. While a run holds the lease it returns 409 `SYNC_RUNNING`.
- **"Send this month again"** (`POST /accounting/quickbooks/sync`, body `{ period }`) clears
  that month's `AccountingSyncMonth` row and sets `syncRequestedAt`. The month must be on or
  after sync-from and not in the future.

### 9. Routes

All under `accounting/quickbooks`, all properties required (`requireAllProperties()`):

| Route | Permission | Notes |
|---|---|---|
| `GET /` | `accounting:view` | `{ available, connection, accounts, months, runs }`. `available` is false when QuickBooks isn't configured; the page then hides the tab |
| `POST /connect` | `accounting:manage` + step-up | §6 |
| `POST /callback` | `accounting:manage` | §6 |
| `PUT /settings` | `accounting:manage` | `{ syncFrom }` |
| `PUT /accounts` | `accounting:manage` | `{ links: [{ code, externalId \| null }] }` |
| `POST /accounts/match` | `accounting:manage` | automatic matching for unmapped codes |
| `POST /accounts/create` | `accounting:manage` | creates the missing ones (§4) |
| `GET /external-accounts` | `accounting:manage` | QuickBooks accounts for the select, A/R and A/P left out |
| `POST /sync` | `accounting:manage` | §8 |
| `GET /runs/:id` | `accounting:view` | the run's events |
| `POST /disconnect` | `accounting:manage` + step-up | §5 |

Connect, callback, disconnect, sync-from changes, mapping changes and manual syncs are
audited. The audit never holds tokens.

**Configuration** (in `config/env.ts`):
- `QUICKBOOKS_MODE`: `live` | `simulated`, like `DARAJA_MODE`, and refused as `simulated` in
  production;
- `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET`;
- `QUICKBOOKS_ENVIRONMENT`: `sandbox` | `production`.

`available` is true when the mode is `simulated`, or `live` with the id and secret set.

**Client:** an abstract `QuickBooksClient` (authorize URL, exchange, refresh, revoke, company
info and preferences, list and create accounts, create, read, update and delete a journal
entry) with an HTTP implementation and a simulated one, chosen like `DarajaClient` in
`mpesa.module.ts`. The simulated one keeps companies in memory, and its authorize URL points
straight back to `${APP_URL}/app/accounting/quickbooks` with a made-up code, so the whole flow
works locally. Tests supply their own fake.

### 10. The page

A **Sync** tab on the Accounting page (`?tab=sync`), shown when `available`:

- **Not connected:** what it does in two sentences, a "Send from" month select (the 24
  latest months), and "Connect to QuickBooks" (step-up).
- **Connected:** the company name, "Sending from <Month YYYY>" (changeable), the last run
  ("Last sent 10/12/2026 03:04, 3 days changed" or its error), "Sync now", and "Disconnect"
  (step-up, with a confirm saying entries already sent stay in QuickBooks).
- **Needs reconnect:** a warning banner, "QuickBooks needs you to connect again. Nothing is
  being sent.", and "Reconnect".
- **Accounts:** each KodiHQ account in the chart (code, name), with its QuickBooks account in
  a select, "Not mapped" in warning colour when unmapped, "Match again" and "Create missing
  in QuickBooks".
- **Months:** from sync-from to the current month: sent completely or not, and "Send again".
- **Log:** the 20 latest runs (when, trigger, counts, error). A run opens its events.

The callback page `/app/accounting/quickbooks` shows "Connecting to QuickBooks…", posts the
query to the API, then goes to the Sync tab, or shows the API's error with "Back to
Accounting".

Customer-facing text says KodiHQ. Dates are DD/MM/YYYY, money is `KES 1,234.00`.

## Out of scope

- **Xero** (slice 6, on the same models and job).
- **Pushing records one by one** (customers, invoices, payments, expenses).
- **QuickBooks classes per property.**
- **Pulling anything back from QuickBooks,** and Intuit webhooks.
- **Locking KodiHQ's books after a sync.** Slice 4 locks are still by hand.
- **Currencies other than KES.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - how a run gets each month's entries: the function you'll reuse from
     `accounting.service.ts`, and how it avoids loading a month twice;
   - the migration, including the partial unique index;
   - the token refresh, step by step, with the row lock;
   - the job's selection query and the lease claim, with the webhook sweep code it follows;
   - the client interface, and how the simulated client and the tests' fake differ;
   - the files you will add or change;
   - the tests you will add, and any existing test you will edit and why.

   Stop if anything in the code doesn't match this brief. In particular, check:
   - `iifAccountType` can be reused for the bank-or-other decision;
   - `FieldCipher` can encrypt with an org-bound context outside a request;
   - the web can add the `/app/accounting/quickbooks` route without being shown in the
     navigation.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. **Don't call Intuit.** Every test uses the fake; nothing needs real keys.
7. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **The journal:** `accounting/journal-math.ts`, `accounting.service.ts`
  (`loadMonthRecords`, `loadAppliedLockEvents`, `boundaryAt` in `period-lock.ts`) and
  `journal-export.ts` (`journalHash`, `iifAccountType`).
- **Encrypted secrets:** `common/crypto/field-cipher.ts`, used by
  `mpesa/daraja-config.service.ts`.
- **A swappable client with a simulator:** `mpesa/daraja.client.ts` and its provider in
  `mpesa.module.ts`; tests override it as `stays-public.e2e-spec.ts` does.
- **Jobs:** `webhooks/webhooks.controller.ts` (`WebhookJobsController`) and
  `webhook-sweep.service.ts` (leases, `runWithContext`); the schedule in
  `infra/vm/cron/crontab`.
- **Step-up:** `requireStepUp()`; the web uses `stepUp: true`.
- **The page:** `frontend/src/features/accounting/` (tabs in `rules.ts`, the Locks tab as the
  latest example).

## Tests that must exist

**Unit** (`qbo-sync.spec.ts`)
1. `dailySummaries`: entries on three days give three days; lines per account with debit
   and credit sums, sorted, zero sums left out; a day's lines balance.
2. The day hash changes when an amount, a line or a mapped QuickBooks id changes, and not
   when the entries come in a different order.
3. Months a run works on: never-sent months; open months up to 12 back; locked and complete
   months skipped; old complete months skipped; nothing before sync-from; no day after
   yesterday.
4. Account type for "Create missing": each row of the §4 table.
5. Token refresh is due with less than 5 minutes left, and not with more.

**E2E** (`accounting-5.e2e-spec.ts`, with a fake `QuickBooksClient` that records calls)
6. Connect: the attempt's state is single-use; another user's state, an expired one and a
   reused one are refused; a USD company is refused and its token revoked; a KES company is
   saved with the tokens encrypted (not in any response) and accounts matched by number,
   then by name.
7. Connecting a second company while connected → 409 `ACCOUNTING_CONNECTED`; disconnecting
   revokes and clears the tokens; reconnecting the first company reuses its row, mappings and
   sent days, and the next run creates nothing new.
8. A run creates one entry per day with activity up to yesterday, with the §2 fields and
   lines, and none for today; a second run sends nothing.
9. A payment added later for a past day updates that day's entry with its `SyncToken`; a
   record booked late (slice 4) goes to the 1st of the open month; a stale token is re-read
   and overwritten; an entry deleted in QuickBooks is created again.
10. A day that ends up empty is deleted in QuickBooks and its row removed.
11. An unmapped account fails only the days that use it, with the account in the message;
    choosing an A/R account → 422; "Create missing" creates the right types.
12. Refresh: an expired access token is refreshed and the new refresh token stored;
    `invalid_grant` → `NEEDS_RECONNECT` and nothing sent; a 401 refreshes once and retries.
13. The job: picks up "Sync now" and the nightly run, skips a connection whose lease is held,
    and "Sync now" during a run → 409 `SYNC_RUNNING`; a locked, complete month isn't read
    again; "Send again" sends a month again.
14. Permissions: `accounting:view` can read but not change; property-limited staff get 403;
    connect and disconnect need a step-up; another organisation's connection is never seen.

**Web** (`rules.test.ts` or a new test file)
15. The Sync tab's sentences: last run, needs reconnect, months sent; A/R and A/P accounts
    aren't offered.

## Legal / Compliance

- **A daily summary carries account totals only:** no tenant, landlord or guest names, phone
  numbers or ID numbers reach QuickBooks.
- **QuickBooks tokens are encrypted** like other secrets, bound to the organisation, never
  logged, and revoked on disconnect.
- **The organisation is the data controller** of what it sends to its own QuickBooks
  company. Connecting needs `accounting:manage` and a step-up, and is audited.
- **Intuit's production keys need Intuit's app review** (owner, before going live; see the
  plan).

## Plan review changes (added at plan review)

The plan's code checks are right: `iifAccountType` and the bank codes can be shared,
`FieldCipher` works outside a request, and the callback page can be a child route of
`accounting` without a navigation entry. Build with these changes:

1. **Two bugs in the plan:**
   - **`invalid_grant` must be saved before the error is thrown.** Throwing inside
     `$transaction` rolls back the `NEEDS_RECONNECT` update. Return an outcome from the
     transaction, then throw after it has committed. Give that transaction an explicit
     `timeout` (20 seconds), because it holds an HTTP call to Intuit.
   - **A run that stops early must stay due.** If the 4-minute limit, or a 429 or 5xx,
     stops a connection's run with days left, set `syncRequestedAt` (when it is null), so
     the next tick carries on instead of waiting for tomorrow night. The 4-minute limit
     applies **inside** a connection's run, checked between days, and not only between
     connections: a first sync can be hundreds of days.
2. **Lines are gross, as §2 says, not net.** One debit line with the day's debits and one
   credit line with its credits per account. Accounts whose debits and credits cancel still
   send both lines.
3. **Use the brief's names and texts:**
   - `DocNumber` is `KH-YYYY-MM-DD`;
   - `PrivateNote` is the §2 sentence, with no entry count;
   - the routes are the §9 table under `accounting/quickbooks`, all 11 of them, with
     `syncFrom` as the API field (`syncStartMonth` is fine as the column name);
   - the permission is `accounting:view`. There is no `accounting:read`;
   - **connect needs a step-up** as well as disconnect;
   - an invalid, expired, reused or someone else's state is **422** with the §6 message;
   - "Sync now" during a run is **409 `SYNC_RUNNING`**;
   - the sync-from choices are the **24** latest months, not 12.
4. **A run never creates accounts.** Matching by `AcctNum`, then by name, happens on connect
   and on "Match again". Creating happens only on "Create missing in QuickBooks". An
   unmapped account fails the days that use it, with the message in §4. A/R and A/P
   accounts are left out of `GET /external-accounts` and refused by `PUT /accounts` with
   422. Send `AccountType` only and let QuickBooks pick its default sub-type.
5. **The day hash includes each line's mapped QuickBooks account id** (§2), so remapping
   resends the days that use the account.
6. **A day that becomes empty: delete its `AccountingSyncDay` row** (§3); don't add
   `deletedAt`. **The test can't use a void to empty a day:** a void is booked on the day it
   is made (plan decision 3), so the original day keeps its lines. Empty a day by changing a
   synced expense's `incurredOn` to another open day.
7. **Smaller things:**
   - drop the `CONNECT` trigger and the `ACCOUNT_CREATED` action: the first sync after
     connect is the job picking up `syncRequestedAt`, and accounts are created outside runs;
   - **there is no `JobsModule`:** list `JobTokenVerifier` and `JobsGuard` in the accounting
     module's providers, as `expenses.module.ts` does.
8. **The page needs everything in §10:**
   - changing sync-from;
   - the **Accounts** section, with selects, "Not mapped", "Match again" and "Create
     missing in QuickBooks";
   - the **Months** section, with "Send again".
9. **Tests: build the brief's tests 1–15 as they are written,** not a renumbered set. The
   plan leaves out:
   - unit 3: which months a run works on;
   - from 6: another user's state and an expired state; matching by number, then by name;
   - 7: a second company → 409; reconnecting reuses the row, and the next run creates
     nothing;
   - 8: nothing for today;
   - 9: a record booked late going to the 1st;
   - 11: whole (unmapped days, A/R 422, "Create missing" types);
   - 12: a 401 refreshing once and retrying once;
   - 13: the job picking up "Sync now" and the nightly run, skipping a held lease,
     `SYNC_RUNNING`, and "Send again";
   - 14: another organisation's connection never seen.

   Add an e2e case for change 1: a run that stops early is picked up by the next tick (for
   example with a 429 from the fake). The `env.spec.ts` case is fine.

## Progress

**Completed (2026-12-10):**

- **Schema & migration (`20270131090000_quickbooks_sync`):** Added `AccountingProvider`, `AccountingConnectionStatus`, `AccountingSyncTrigger` (`SCHEDULED`, `MANUAL`), `AccountingSyncAction` (`CREATED`, `UPDATED`, `DELETED`, `FAILED`), and the 7 org-scoped models (`AccountingConnection`, `AccountingAccountLink`, `AccountingSyncDay`, `AccountingSyncMonth`, `AccountingSyncRun`, `AccountingSyncEvent`, `AccountingConnectAttempt`) to `backend/prisma/schema.prisma` and `ORG_SCOPED_MODELS`. Included the partial unique index `accounting_connections_org_active_uidx` (`WHERE "status" <> 'DISCONNECTED'`). Applied to both `hodi_dev` and `hodi_test`.
- **Environment config (`backend/src/config/env.ts`):** Added `QUICKBOOKS_MODE` (defaults to `live` in production, `simulated` otherwise; refused as `simulated` in production), `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET`, and `QUICKBOOKS_ENVIRONMENT` (`sandbox` | `production`). Added a production rejection test in `backend/src/config/env.spec.ts`.
- **Pure sync logic (`backend/src/modules/accounting/qbo-sync.ts` & `journal-export.ts`):** Exported `bankAccountCodes` and `iifAccountType` from `journal-export.ts`. Implemented gross daily summary aggregation (`dailySummaries`), balance check, `KH-YYYY-MM-DD` DocNumber, §2 PrivateNote, canonical SHA-256 day hash including mapped QuickBooks account IDs, month selection (`monthsToSync`), day filtering (never today), §4 `qboAccountType` (`AccountType` only), automatic matching (`AcctNum` then name, skipping A/R & A/P), and the 5-minute token refresh check.
- **QuickBooks client (`backend/src/modules/accounting/quickbooks.client.ts`):** Abstract `QuickBooksClient` with `HttpQuickBooksClient` (`minorversion=75`, sandbox/production host, OAuth basic auth, typed error classes) and `SimulatedQuickBooksClient` (in-memory KES company whose authorize URL loops back to `${APP_URL}/app/accounting/quickbooks`).
- **Service, routes & job (`quickbooks-sync.service.ts`, `quickbooks-sync.controller.ts`, `accounting-sync-jobs.controller.ts`, `accounting.module.ts`):**
  - Reused `AccountingService.loadChartAndLocks()` and `loadMonthJournal()` (updated `loadMonthRecords` to read `currentContext()?.orgId` so background job execution works without a user session).
  - Implemented all 11 routes under `/api/v1/accounting/quickbooks` with `accounting:view` / `accounting:manage`, `requireAllProperties()`, step-up on connect and disconnect, and audit logging (no tokens in responses, logs or audit).
  - Token refresh runs under `SELECT ... FOR UPDATE` with a 20 s transaction timeout, returns an outcome on `invalid_grant` so `NEEDS_RECONNECT` commits before throwing, and retries once on HTTP 401.
  - Background job `POST /api/v1/internal/jobs/accounting-sync` (guarded by `JobsGuard` + `JobTokenVerifier` listed directly in `AccountingModule`) claims due connections with `FOR UPDATE SKIP LOCKED` and a 10-minute lease, checks the 4-minute cap between days inside each connection run, and keeps `syncRequestedAt` set when a run stops early (4-minute cap or 429/5xx).
  - Added `accounting-sync` every 5 minutes to `infra/vm/cron/crontab` and `infra/gcp/README.md`.
- **Web (`SyncTab.tsx`, `QuickBooksCallbackPage.tsx`, `AccountingPage.tsx`, `App.tsx`, `types.ts`, `api.ts`, `rules.ts`):** Added the **Sync** tab (shown only when `available`), connect/reconnect flow, sync-from selector (24 latest months), Accounts mapping section (selects excluding A/R & A/P, "Not mapped" badge, "Match again", "Create missing in QuickBooks"), Months section ("Send again"), Sync log with expandable run events, and the `/app/accounting/quickbooks` OAuth callback child route (hidden from navigation).

**Checks run:**
- `backend`: `npm run format`, `npm run typecheck`, `npm run lint` (0 warnings, 0 errors), `npm test` (110 files, 647 tests passed, including `qbo-sync.spec.ts` tests 1–5 and `env.spec.ts`), `npm run build`, and full `npm run test:e2e` (92 files, 696 tests passed, including `accounting-5.e2e-spec.ts` tests 6–14 + early-stop 429 recovery).
- `frontend`: `npm run typecheck`, `npm run lint` (0 warnings, 0 errors), `npm test` (100 files passed, including `rules.test.ts` test 15), `npm run build`.
- Nothing committed or pushed; `hodi_app/` and `mobile/` untouched.

### Fixed after review (Claude)
- **A 401 that survived the retry was never recorded on the connection.** The run treated it like a refused refresh, so it skipped the connection update: `lastError` stayed empty, and a "Sync now" request was never cleared, so the job tried again every 5 minutes. The connection is still `CONNECTED` in that case, so it now gets the same update as any other failed run. A refused refresh has already set `NEEDS_RECONNECT` and is unchanged. New e2e 15.
- **"Create missing in QuickBooks" sent the KodiHQ code as `AcctNum`.** §4 creates accounts by name and type only. A number can clash with one QuickBooks already uses, for example on an A/R account that matching skips, and the create is then refused. `acctNum` is gone from `CreateQuickBooksAccountInput`, the HTTP client and the simulator. E2e 11 now checks no number is sent, and checks the types by name.
- **Reconnecting a disconnected company ignored the month chosen for it** and kept the old sync-from. The attempt's month is now used in every case. E2e 7 checks it.
- Tests added for mutants that survived the build's own tests:
  - unit: the 12-month edge (12 months back is worked on, 13 complete is skipped); the 24-month sync-from window at both ends; a number match winning over a name match;
  - e2e 12: the second refresh uses the refresh token the first one returned (QuickBooks rotates it);
  - e2e 13: a finished run clears the request it served; nothing nightly before 03:00; a nightly run stopped by a 429 stays due, and the next tick sends the day.
- Mutation testing: 40 mutants over `qbo-sync.ts` and the sync service, plus the three fixes undone one at a time. All are killed but one: removing `syncDayByDay.set(...)` after a create changes nothing, because each day comes up once per run.
- Noted, not changed: if QuickBooks saves an entry and the run dies before its `AccountingSyncDay` row is written, the next run creates the day again. QuickBooks' `requestid` parameter would make creates idempotent if that ever shows up in the log.

# Phase 27, slice 6: keeping and deleting the gate log

The sixth slice. Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 6, and the owner's
decision of 2026-12-06: on by default at 12 months). Slices 1–5 are built: passes, walk-ins,
repeating passes, reports and exports, privacy and the Gate settings section.

- **A nightly job deletes old gate records**: gate events, walk-ins, passes and the gate
  notifications that name visitors.
- **Each organisation chooses how long to keep them** in its Gate settings: 12 months by
  default; 6, 18, 24 or 36 months; or keep everything.

Data only began in December 2026, so at the default nothing is deleted before December 2027.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No arrears rule (slice 7), no photos
   (slice 8). Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change (no migration is expected; say so if you need one);
   - **the delete order**, step by step, and why each step can't break a foreign key (see
     "How the records link" below);
   - how the cutoff is worked out from the setting and today's date in Nairobi;
   - **the existing tests you will edit and why.** The slice 5 tests that save the `gate`
     section send three fields and will need the fourth; list each one. Don't edit any other
     existing test.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The nearest pattern: `applicant-purge`** (phase 15).
  - `applicants/applicant-jobs.controller.ts`: `@Public()`, `@UseGuards(JobsGuard)`, and a
    `now` override in the body for tests.
  - `applicant-purge.service.ts`: runs under `withoutOrgScope`, deletes in batches, removes
    the notices that point at what it deletes, and writes an audit row with counts only.
  - Calendar-month helpers: `addCalendarMonthsClamped` (`application-rules.ts`) and
    `nairobiDateIso` (`viewing-times.ts`).
  - Its e2e tests call the job with `JOBS_SHARED_SECRET` (`applications.e2e-spec.ts`).
- **Job schedules:**
  - `infra/vm/cron/crontab` (Nairobi time; `applicant-purge` runs at 01:40);
  - the Cloud Scheduler commands in `infra/gcp/README.md` (see `hodi-account-purge`).
- **Gate settings** (slice 5): `gate/gate-settings.ts` (`readGateSettings`,
  `validateGateSettings`, `storeGateSettings`), `GateSettingsDto` in `organizations.dto.ts`,
  and the Gate section in `frontend/src/features/settings/OrganizationPage.tsx` with its
  checks in `frontend/src/features/gate/gateSettingsRules.ts`.
- **`nairobiDayBounds(day)`** in `gate.service.ts`.
- **Gate notification kinds** that name a visitor: `VISITOR_ARRIVED`, `WALK_IN_AT_GATE`,
  `WALK_IN_DECIDED` and `VISITOR_PASS_BY_OFFICE`.

### How the records link (from `prisma/schema.prisma`)

- `GateEvent.entryEventId`: an EXIT points at its ENTRY (`Restrict`), so an EXIT must go
  before its ENTRY.
- `GateEvent.visitorPassId` and `GateEvent.walkInId` use `Restrict`, so a pass or walk-in can
  go only once no gate event points at it.
- `WalkIn.entryEventId` uses `SetNull`. `WalkInNotice` cascades from `WalkIn`.

## What to build

### A. The setting

Add `logRetentionMonths` to the `gate` section:

| Value | Meaning |
| --- | --- |
| missing or invalid | 12 (the default) |
| 6, 12, 18, 24 or 36 | keep that many calendar months |
| `null` | keep everything |

1. `readGateSettings` returns it, and tells a stored `null` (keep everything) apart from a
   missing or bad value (12).
2. It is saved with the rest of the `gate` section, so all four fields are now required.
   Anything else is `422`, including `"12"`, `7` and `0`.
3. `GET /organization` shows it, and changes to it are audited like the rest of the section.

### B. The nightly job

`POST /internal/jobs/gate-log-purge`. Copy the guard, the `now` override and the controller
shape from `applicant-purge`. Schedule it at **01:50 Nairobi** in `infra/vm/cron/crontab`,
and add a matching `gcloud scheduler` command to `infra/gcp/README.md`.

For each organisation that has any gate records and keeps them for N months (skip `null`):

- **The cutoff day** is today in Nairobi minus N calendar months (`addCalendarMonthsClamped`).
- **The cutoff** is the start of that day in Nairobi (`nairobiDayBounds(cutoffDay).start`).

Delete, in this order:

1. **EXIT events** before the cutoff.
2. **ENTRY events** before the cutoff that have no EXIT left. A visit whose EXIT is after the
   cutoff stays whole until the EXIT is past it too.
3. **Walk-ins** created before the cutoff with no gate events left. Their notices go with
   them.
4. **Passes** whose `validTo` is before the cutoff day, with no gate events left. Cancelled
   passes are included.
5. **Gate notifications** of the four kinds above, in that organisation, created before the
   cutoff.

Rules:

- **Batches of 1,000 rows** per delete, repeated until none are left.
- **Each organisation runs on its own.** If one fails, log it and carry on with the others.
- The response lists, per organisation that had something deleted, its id and the five
  counts.
- **Audit:** one `gate_log.purge` row per organisation that had something deleted (entity
  `organization`), with the counts and the cutoff day only. No names, phones or plates. A run
  that deletes nothing writes no audit row.
- **Nothing else is touched:** other organisations' data, audit rows, SMS logs and anything
  outside the gate tables.

### C. Web

1. **Settings, Gate section:** "Keep gate records for", with the options 6, 12 (default), 18,
   24 and 36 months, and "Keep everything". If the new choice is shorter than the saved one,
   show this before saving: "Records older than {N} months will be deleted tonight." The
   check goes in the tested helper.
2. **Gate reports tab:** one line under the heading: "Gate records are kept for {N} months."
   or "Gate records are kept until you change this in Settings." Read it from
   `/organization` when the user can see settings; otherwise show nothing.

## Tests that must exist

**Unit**

1. `readGateSettings` for `logRetentionMonths`:
   - missing gives 12;
   - `null` gives `null`;
   - each allowed value passes through;
   - `7`, `0`, `"12"` and `48` give 12.
2. `validateGateSettings` rejects a missing `logRetentionMonths`, `7` and `"12"`, and accepts
   `null` and `24`.
3. The cutoff, for "now" given as a Nairobi instant:
   - 12 months back from 2027-12-15 is 2026-12-15;
   - 6 months back from 2027-08-31 is 2027-02-28 (clamped to the end of the month);
   - 00:30 Nairobi on 2027-12-16 (21:30 UTC on the 15th) counts as the 16th, so the cutoff
     day is 2026-12-16;
   - the cutoff instant is that day's 00:00 in Nairobi.
4. Frontend: the retention options and the "shorter than saved" warning.

**E2E** (a new file; call the job with `JOBS_SHARED_SECRET` as `applications.e2e-spec.ts`
does, and set dates on rows directly; don't fake the clock)

5. **Default, 12 months:** with `now` 13 months after some records and 11 months after
   others, run the job:
   - the old pass with its ENTRY and EXIT is deleted;
   - an old walk-in with its notice, ENTRY and EXIT is deleted;
   - an old resident-turned-away walk-in with no events is deleted;
   - old gate notifications are deleted;
   - all the newer records stay;
   - a notification of another kind, just as old, stays.
6. **A visit across the cutoff:** an ENTRY before the cutoff whose EXIT is after it stays, and
   so does its pass.
7. **A pass with recent use:** a repeating pass whose `validTo` is past the cutoff but which
   has an event after the cutoff stays. Only its older events go.
8. **Keep everything:** an organisation set to `null` loses nothing.
9. **Other organisations:** with two organisations set to 6 and 12 months, each loses only
   its own old records, by its own setting.
10. **Audit and response:**
    - one `gate_log.purge` row for each organisation that lost records, with the counts and
      the cutoff day, and nothing that names a visitor;
    - a second run straight away deletes nothing and writes no row.
11. **The route:** `401` without the secret.
12. **Settings:** an Owner saves `logRetentionMonths: 24`, then `null`, and reads each back.
    `7`, `"12"` and a missing field are `422`.

## What the owner sees

- **Gate records are deleted after 12 months by default,** so estates don't keep visitors'
  names and phones forever.
- **Each estate can keep them for 6 to 36 months, or keep everything,** in Settings.
- **The office is warned before shortening it,** and the reports tab says how long records are
  kept.

## Legal / Compliance

- **The 12-month default** is Claude's call, built by the owner's decision of 2026-12-06 and
  confirmed by the owner the same day. Legal can change the default or the allowed values
  later without new code.
- **Not covered by this slice (flag for Legal):**
  - **audit rows keep a walk-in's car plate** (`walk_in.create` and the walk-in entry audit);
  - **SMS logs (`SmsLog`) keep the visitor's phone** and the text sent to them, for every
    organisation's SMS.

  Both need a platform-wide answer on keeping audit rows and SMS logs, not a gate-only one.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes:

1. **Put the cutoff helper in a new file:** `backend/src/modules/gate/gate-log-retention.ts`
   (pure: `gateLogCutoff(now, months)` returns `{ cutoffDay, cutoff }`). Don't put it in
   `gate-settings.ts` or `gate.rules.ts`.
   - Why: the helper needs `nairobiDayBounds` from `gate.service.ts`, and `gate.service.ts`
     already imports both of those files, so either place would make a circular import.
   - The allowed values and the default stay in `gate-settings.ts`.
   - Unit test 3 goes in `gate-log-retention.spec.ts`.
2. **Indexes:** the plan says the existing indexes cover the purge queries. Not quite:
   - `user_notifications` has no index on `orgId` or `kind`, only on `userId`;
   - the `gate_events` indexes give only the `orgId` prefix for an `(orgId, kind, at)` filter.

   That is fine at today's volumes, so **no migration in this slice**. Note it in Progress as a
   possible follow-up.
3. **If an organisation fails part-way,** the rows already deleted stay deleted:
   - still write its `gate_log.purge` row with the counts so far (if any), and list it in the
     response;
   - log the error with the organisation id only, then carry on with the next organisation.
4. **The audit row:**
   - `entity: 'organization'`, `entityId` and `orgId` = the organisation, `actorId: null`;
   - `after` = the five counts plus `cutoffDay`.
5. **"Keep everything" in the web form:**
   - The select needs a string value for it (for example `'all'`), turned into `null` when
     saving and back from `null` when loading. Test that round trip in
     `validateGateSettingsForm`.
   - `isRetentionShortened(saved, next)`:
     - saved keep everything, next any number: warn;
     - saved N, next keep everything: no warning;
     - saved N, next smaller: warn;
     - same or longer: no warning.

     Test all four. The warning names the new number of months.
6. **Frontend tests:** add the new rule tests to `gateSettingsRules.test.ts`, next to the code
   they test, rather than a new `gateRetentionRules.test.ts`. That file is already one you're
   allowed to edit.
7. **The slice 5 bad payloads:** when you add `logRetentionMonths: 12` to each bad payload in
   `gate-privacy-settings.e2e-spec.ts`, each must still fail for its original reason. Add a
   valid value; don't drop the field. The new failure cases for `logRetentionMonths` (missing,
   `7`, `"12"`) go in the new e2e file (test 12), not here.

## Progress

### What was built

- **Gate retention setting (no migration needed)**:
  - Extended `backend/src/modules/gate/gate-settings.ts` with `ALLOWED_LOG_RETENTION_MONTHS = [6, 12, 18, 24, 36]`, `DEFAULT_LOG_RETENTION_MONTHS = 12`, and `logRetentionMonths: number | null` across `GateSettings`, `readGateSettings` (stored `null` → `null`; missing or invalid → `12`), `validateGateSettings` (all 4 fields required, strict types with no coercion), and `storeGateSettings`.
  - Added `logRetentionMonths` to `GateSettingsDto` in `backend/src/modules/organizations/organizations.dto.ts` (automatically exposed via `GET /organization` and audited via `PATCH /organization`).
- **Pure cutoff helper & nightly purge job**:
  - Added `backend/src/modules/gate/gate-log-retention.ts` with `GATE_LOG_NOTICE_KINDS` and `gateLogCutoff(now, retentionMonths)` (using `nairobiNowParts`, `addCalendarMonthsClamped`, and `nairobiDayBounds`, avoiding circular imports with `gate.service.ts`).
  - Added `GateLogPurgeService` (`backend/src/modules/gate/gate-log-purge.service.ts`) and `GateJobsController` (`backend/src/modules/gate/gate-jobs.controller.ts` — `POST /internal/jobs/gate-log-purge` with `JobsGuard` and optional `now` override), registered in `GateModule` with `JobTokenVerifier` and `JobsGuard`.
  - Deletes per organisation in batches of 1,000 in strict FK-safe order (1. old EXITs → 2. old ENTRYs with no EXIT left → 3. old walk-ins with no gate events left, cascading notices → 4. old passes including cancelled with `validTo < cutoffDay` and no gate events left → 5. old gate notifications of the four visitor-naming kinds), skips `logRetentionMonths === null`, isolates per-org errors (logging `orgId` only, still auditing and returning any partial counts deleted before failure), and writes one `gate_log.purge` audit row (`entity: 'organization'`, `entityId` & `orgId` = org, `actorId: null`, `after: { cutoffDay, ...counts }`) only when >0 rows were deleted.
  - Scheduled `gate-log-purge` at `01:50` Nairobi in `infra/vm/cron/crontab` and added the matching `gcloud scheduler` command in `infra/gcp/README.md`.
- **Web frontend**:
  - Updated `frontend/src/features/gate/types.ts` and `gateSettingsRules.ts` (`LOG_RETENTION_OPTIONS`, `LOG_RETENTION_KEEP_ALL = 'all'`, `retentionToSelectValue`, `parseRetentionSelectValue`, `isRetentionShortened`, `retentionShortenWarning`, and `validateGateSettingsForm`).
  - Updated `OrganizationPage.tsx` (`GateSettingsSection` with "Keep gate records for" dropdown and shortening warning `"Records older than {N} months will be deleted tonight."`) and `GateReportsTab.tsx` (retention notice line under heading when caller has `settings:view`).
- **Tests**:
  - Added `backend/src/modules/gate/gate-log-retention.spec.ts` (3 unit test suites covering brief tests 1–3) and `backend/test/gate-log-retention.e2e-spec.ts` (2 E2E suites covering brief tests 5–12).
  - Updated only the three slice-5 gate-settings test files (`gate-privacy-settings.spec.ts`, `gate-privacy-settings.e2e-spec.ts`, and `gateSettingsRules.test.ts`) to include the new 4th required field (`logRetentionMonths`), plus added the retention-options, `'all'` ↔ `null` round-trip, and 4-case `isRetentionShortened` unit tests in `gateSettingsRules.test.ts`. No other existing tests were edited; `hodi_app/` and `mobile/` were untouched.

### What wasn't built / suggestions

- **Follow-up indexes (not migrated in this slice)**: `user_notifications` currently has no index on `(orgId, kind, createdAt)` (only on `userId`), and `gate_events` indexes give only the `orgId` prefix for `(orgId, kind, at)`. Fine at current volumes; consider adding composite indexes in a later migration as gate volume grows.
- Arrears rule (slice 7) and visitor photos (slice 8) were left out of scope per brief.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — **passed**.
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — **passed** (0 warnings, 0 errors).
- `cd backend && npm run typecheck` — **passed**.
- `cd backend && npm test` — **passed** (92/92 test files, 511/511 tests).
- `cd backend && npm run build` — **passed**.
- `cd backend && npm run test:e2e` (full backend E2E suite, all 74 files) — **passed** (74/74 test files, 587/587 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — **passed** (0 warnings/errors, 91/91 test files).

### Fixed after review (Claude)

I checked the build against the brief and the plan review changes. Everything asked for is
built, with no migration. I first reran Antigravity's checks, and they passed: backend 511 unit
and 587 e2e tests (74 files), frontend 882 tests.

**Mutation check:** 11 mutants on `gate-log-purge.service.ts` and `readGateSettings`. Six were
caught. Five survived:

- **Four were serious:** dropping the organisation filter from the exit, entry, walk-in or
  notification deletes. Each would delete **other organisations'** records, and no test
  noticed, because the multi-organisation test (test 9) only used passes.
- **One:** dropping the date cutoff on walk-ins, because test 5 had no newer walk-in without
  events.

The code was right; the tests were too thin. Tests added in `backend/test/gate-log-retention.e2e-spec.ts`:

1. **Test 9:** the 12-month organisation now also has 8-month-old records of every kind:
   - a pass with ENTRY and EXIT;
   - an admitted walk-in still inside (ENTRY, no EXIT);
   - a turned-away walk-in;
   - gate notifications.

   All must survive the 6-month organisation's purge.
2. **Test 5:**
   - a newer turned-away walk-in that must stay;
   - an old cancelled, unused pass that must go (the brief includes cancelled passes);
   - a newer unused pass that must stay. Without it, dropping the pass `validTo` filter went
     unnoticed once the 12-month organisation's pass had events.
   - It now also checks that no old gate notification is left. Before, it only checked that at
     least one was deleted.

With these, all 11 mutants are caught, and the restore was checked by md5.

**Code fix:** both `catch` blocks in `GateLogPurgeService` threw the error away and logged only
the organisation id, so a failed purge could not be diagnosed. They now log `{ err, orgId }`, as
the other jobs do.

**Checked and fine:**
- the delete order and its foreign-key safety;
- the cutoff (Nairobi day, clamped months, 00:00 Nairobi), with strict `IsIn` so `"12"` is
  rejected;
- the stored `null` versus a missing value;
- the audit row (counts and `cutoffDay` only), and no row on a run that deletes nothing;
- partial failure still audits what was deleted;
- the crontab at 01:50 and the matching `gcloud` command;
- the `'all'` ↔ `null` round trip, the shortening warning, and the Reports tab line, shown only
  with `settings:view`.
- Only the three slice 5 test files were edited, as allowed.

All checks passed again after these fixes:
- backend: Prettier, typecheck and lint, 511 unit tests, and the full e2e suite (74 files, 587
  tests);
- frontend: typecheck and lint, and 882 tests.

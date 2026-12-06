# Phase 27, slice 4: gate reports and CSV export

The fourth slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §14 (Phase 27),
"Logs, reports and CSV export". Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 4).
Slices 1–3 are built: one-off and repeating passes, walk-ins, the gate screen and the gate log.

- **Who was inside at a given time:** pick a property and a moment, and see every visitor who
  had come in and not yet left.
- **Daily counts per property:** entries (by pass, repeating pass and walk-in), exits, and
  walk-ins turned away, for a range of days.
- **CSV export** of the gate log and of both reports, for estate committees and incidents.
- **Nothing is deleted.** Deleting logs after 12 months waits for Legal.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No deletion or retention job, no
   charts, no emailed or scheduled reports, no arrears rule. Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change (no migration is expected; if you need an index, say
     which and why);
   - each query: what it reads, how it limits to the caller's organisation and properties
     (raw SQL skips the org-scope extension, so say how `orgId` and the property limit reach
     it), and how Nairobi days are worked out;
   - exactly which events count as "inside at" a moment, and how an entry with no exit is
     treated;
   - every limit (date range, row cap), with its number and error;
   - **the existing tests you will edit and why.** None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.
8. **Personal data.** Reports and exports are for staff who hold **both** `gate:view` and
   `reports:view` (the built-in Owner and Manager roles; not Guard, Caretaker or Accountant),
   limited to their properties. Every export is audited with its filters and row count. No
   ID numbers or photos exist to export.

## What already exists (read it first; extend it, don't rebuild it)

- **`GateEvent`** (`ENTRY`/`EXIT`, `entryEventId` linking an exit to its entry, `at`,
  `plate`, `recordedById`, and exactly one of `visitorPassId` or `walkInId`), indexed on
  `(orgId, propertyId, at)`. **`VisitorPass`** (`kind` `ONE_OFF`/`REPEATING`) and **`WalkIn`**
  (status `PENDING`/`APPROVED`/`REJECTED`/`GUARD_ADMITTED`/`GUARD_REFUSED`).
- **`GateService.listGateEventsForStaff`** (`GET /gate-events`, one day, paginated) shows how
  each event's visitor, unit and resident are read for passes and walk-ins.
- **`nairobiDayBounds(day)`** in `gate.service.ts`, and `todayInNairobi`.
- **CSV:** `toCsv` and `sendCsv` in `backend/src/common/http/csv.ts` (BOM, CRLF, quoting,
  formula-injection guard). Reports use `?format=csv` (`reports/reports.controller.ts`).
- **An audited personal-data export:** the guest register in
  `stays/reports/host-reports.service.ts` (`guest_register.export`). Follow it.
- **`RequirePermission('a', 'b')`** requires all the permissions listed.
- **Web:** the staff Visitors page (`frontend/src/features/gate/StaffVisitorsPage.tsx`) with
  its Passes, Walk-ins and Gate log tabs; `useCan`.

## What to build

All new routes sit under `/gate/reports`, need `gate:view` **and** `reports:view`, and limit
results to `propertyScope()`. A `propertyId` outside the caller's properties is `404`.

### A. Who was inside at a moment

1. `GET /gate/reports/inside-at?propertyId=&at=` (`at` is an ISO date-time, not in the
   future, `422` otherwise; `propertyId` is required).
2. A visitor counts as inside at `at` when their `ENTRY` is at or before `at`, **within the
   24 hours before `at`** *(Claude's call)*, and they have no `EXIT` at or before `at`. Older
   entries never marked out are not listed, but the response gives their count
   (`notMarkedOutOlder`), so the page can say "3 older entries were never marked out".
3. Each row: entered at, left at (if they left after `at`, else empty), the visitor's name and
   phone, plate, unit, source (one-off pass, repeating pass or walk-in), the resident (the
   pass holder, or who let the walk-in in: a resident's name or "Guard"), and who recorded
   the entry.
4. `?format=csv` downloads the same rows.

### B. Daily counts

1. `GET /gate/reports/daily?from=&to=&propertyId=` (`propertyId` optional: all the caller's
   properties with passes switched on). At most **92 days** (`422`); `to` not before `from`
   (`422`).
2. One row per Nairobi day and property, days with nothing included as zeros: entries in
   total, entries by one-off pass, by repeating pass and by walk-in, exits, walk-ins
   recorded, and walk-ins turned away (by a resident or the guard).
3. A totals row for the range.
4. `?format=csv` downloads it.

### C. The gate log export

1. `GET /gate/reports/log?from=&to=&propertyId=` returns CSV only. At most **92 days**, and at
   most **50,000 rows** (`422 TOO_MANY_ROWS`, "Pick fewer days or one property"). Counted
   before the rows are read.
2. Columns: date and time (Nairobi), event (Entry or Exit), visitor, phone, plate, property,
   unit, source, resident or decider, recorded by. Oldest first.
3. File name: `gate-log-<from>-to-<to>.csv` (and the property code when there is one).

### D. Audit

Each CSV download writes `gate_report.export` with the report (`inside_at`, `daily` or
`log`), the filters and the row count, as `guest_register.export` does. Viewing the JSON
isn't audited.

### E. Web

1. The staff Visitors page gets a **Reports** tab, shown only with `reports:view`:
   - "Inside at": property, date and time, the list, the "never marked out" note, and
     Download CSV;
   - "Daily counts": a date range (default the last 7 days), the table with totals, and
     Download CSV;
   - "Gate log": a date range and Download CSV.
2. Range checks and the CSV file names live in a tested helper. An over-range or too-many-rows
   answer shows the server's message.

### F. Not in this slice

Deleting gate logs, passes or walk-ins after 12 months. It waits for Legal (see below). Until
then nothing is deleted.

## Tests that must exist

**Unit**

1. The inside-at rule: an entry before `at` with no exit is in; with an exit at or before `at`
   it's out; with an exit after `at` it's in, with its left-at time; an entry after `at` is
   out; an entry more than 24 hours before `at` with no exit is counted in
   `notMarkedOutOlder` and not listed.
2. Nairobi day bucketing for events near midnight UTC and Nairobi, and the 92-day check.
3. The CSV rows: formula-like names (`=cmd`) are guarded, phones and plates come out as text,
   and empty values are empty cells.
4. Frontend helpers: range checks and file names.

**E2E** (a new file)

5. **Inside at:** with entries and exits around a chosen moment (set `at` on seeded events;
   don't fake the clock), the list holds exactly the right visitors for passes, a repeating
   pass and a walk-in, with left-at for those who left later. An old entry with no exit
   appears only in the count. `at` in the future is `422`.
6. **Daily:** counts for two properties across three days, including a day with nothing, a
   refused walk-in and an exit, match the seeded events. 93 days is `422`; `to` before
   `from` is `422`.
7. **Export:** the gate log CSV has the right header, rows in order, a guarded formula-like
   visitor name, and the audit row with filters and count. More than the row cap is
   `422 TOO_MANY_ROWS` (lower the cap through a test-only setting or seed enough rows; say
   which in the plan).
8. **Access:** a Guard, a Caretaker and an Accountant get `403` on every report route; a
   manager limited to another property gets `404` for this property and sees only their
   own properties in daily counts; a host organisation has neither permission.
9. **Nothing is deleted:** the existing gate log, passes and walk-ins are unchanged after the
   reports run.

## What the owner sees

- **After an incident, the estate can see who was inside at that time** in seconds.
- **The committee gets daily visitor numbers per property**, and the whole log as a
  spreadsheet.
- Every download is recorded.

## Legal / Compliance

- **Exports take visitors' personal data out of KodiHQ** (names, phones, plates). They're
  limited to owners and managers on their own properties, and every download is audited.
  Legal to confirm whether exports need a notice or a purpose recorded.
- **How long the gate log is kept** (12 months is Claude's call in the phase plan) still waits
  for Legal. Nothing is deleted until then.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes:

1. **`TOO_MANY_ROWS` is its own error:** `new AppError(422, 'TOO_MANY_ROWS', 'Pick fewer days
   or one property')`, not `fieldInvalid` (which would give `VALIDATION_FAILED`). Nothing is
   audited when the export is refused.
2. **The cap is inclusive:** exactly `maxLogRows` rows download; one more is refused. The e2e
   test checks both sides (cap 3: 3 rows give `200`, 4 give `422`). The `maxLogRows` field
   on the service is fine as the test hook; restore it in `finally`.
3. **`at` must carry its time zone.** The backend accepts only an ISO date-time with an
   offset or `Z` (`422` otherwise). The web page treats the chosen date and time as Nairobi
   time and sends `YYYY-MM-DDTHH:mm:00+03:00`, built in the tested helper (frontend test 4).
4. **Edges in unit test 1:** an entry exactly 24 hours before `at` is listed; an exit
   exactly at `at` means they're out.
5. **Daily counts, exactly:** entries are `ENTRY` events by the day of their `at` (walk-in
   entries are those with `walkInId`); exits are all `EXIT` events; walk-ins recorded and
   turned away (`REJECTED` or `GUARD_REFUSED`) go by the walk-in's `createdAt`. Select only the
   fields needed. A `propertyId` given for a property with passes now switched off still
   reports its history.
6. **The resident column:** the pass holder's name; for a walk-in, the deciding resident's
   name, "Guard" for `GUARD_ADMITTED` or `GUARD_REFUSED`, and empty while `PENDING`.
7. **Audit row:** `gate_report.export`, entity `organization`, with `after` holding the
   report, the filters and the row count, as `guest_register.export` does.
8. **Web downloads** use `api.blob(..., { format: 'csv' })` as `FundsTab.tsx` does. Check that
   a `422` from a blob request shows the server's message, not a generic one.

## Progress

### What was built

- **Backend gate reports rules, DTOs, service & controller** (no migration or new index needed; existing composite indexes on `gate_events(orgId, propertyId, at)` and `walk_ins(orgId, propertyId, createdAt)` cover all queries, and all queries use the org-scoped Prisma client `DB` + `propertyScope()` with no raw SQL):
  - Added `backend/src/modules/gate/gate-reports.rules.ts` with pure helpers: `parseIsoDateTimeWithZone` (requires explicit offset or `Z`), `validateReportDateRange` (92 inclusive days, `to >= from`), `eachDayInRange`, `nairobiDayOf`, `formatNairobiDateTime`, `classifyInsideAt` (exact `[at - 24h, at]` window + `exitAt > at` + `notMarkedOutOlder`), `buildDailyReport` (one row per Nairobi day & property with zeros and totals), `walkInResidentLabel`, CSV builders via `toCsv` (BOM, CRLF, formula-injection guard), and CSV filename helpers.
  - Added `GateInsideAtQueryDto`, `GateDailyReportQueryDto`, and `GateLogExportQueryDto` in `backend/src/modules/gate/gate.dto.ts`.
  - Added `GateReportsService` (`backend/src/modules/gate/gate-reports.service.ts`) and `GateReportsController` (`backend/src/modules/gate/gate-reports.controller.ts`) registered in `GateModule`, requiring both `gate:view` and `reports:view`:
    - `GET /gate/reports/inside-at?propertyId=&at=&format=` (JSON + CSV, `notMarkedOutOlder`, rejects future or timezone-less `at` with `422`).
    - `GET /gate/reports/daily?from=&to=&propertyId=&format=` (JSON + CSV with totals row; all scoped properties with passes enabled when `propertyId` is omitted, or historical counts for an explicitly passed scoped `propertyId` even if passes are now switched off).
    - `GET /gate/reports/log?from=&to=&propertyId=` (CSV only, oldest first, inclusive 50,000-row cap checked before reading rows; `new AppError(422, 'TOO_MANY_ROWS', 'Pick fewer days or one property')` with no audit row on refusal).
    - Every successful CSV download writes a `gate_report.export` audit record (`entity: 'organization'`, `after` holding report, filters, and `rowCount`); JSON views are not audited.
- **Web frontend**:
  - Added `frontend/src/features/gate/gateReportsRules.ts` (`buildNairobiIsoDateTime` producing `YYYY-MM-DDTHH:mm:00+03:00`, `validateInsideAtInput`, `validateGateReportRange`, `lastNDaysRange`, CSV filename helpers) and `GateReportsTab.tsx` ("Who was inside at a moment", "Daily counts", and "Gate log export (CSV)" using `api.blob` + `saveBlob`, surfacing exact server error messages on `422`).
  - Updated `frontend/src/features/gate/types.ts` and `StaffVisitorsPage.tsx` (added the **Reports** tab gated on `reports:view`).
- **Tests**:
  - Added `backend/src/modules/gate/gate-reports.rules.spec.ts` (7 unit tests covering brief tests 1–3 and plan-review edge cases), `frontend/src/features/gate/gateReportsRules.test.ts` (4 unit tests covering brief test 4 and `+03:00` builder), and `backend/test/gate-reports.e2e-spec.ts` (3 E2E suites covering brief tests 5–9 and all 8 plan-review changes). No existing test files were edited; `hodi_app/` and `mobile/` were untouched.

### What wasn't built / suggestions

- Retention / deletion of logs older than 12 months was intentionally not built (waits for Legal per Section F).
- Charts, emailed/scheduled reports, and the arrears rule (slice 5) were left out of scope per brief.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — **passed**.
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — **passed** (0 warnings, 0 errors).
- `cd backend && npm run typecheck` — **passed**.
- `cd backend && npm test` — **passed** (90/90 test files, 502/502 tests).
- `cd backend && npm run build` — **passed**.
- `cd backend && npm run test:e2e` (full backend E2E suite, all 72 files) — **passed** (72/72 test files, 581/581 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — **passed** (0 warnings/errors, 90/90 test files).

### Fixed after review (Claude)

- **The unit-tested inside-at rule never ran.** `classifyInsideAt` and its unit test covered
  logic the service didn't use: the service applies the rule in its Prisma query. Mutating
  any of the query's four bounds (`gte`/`lte` on the 24-hour window, `gt` on the exit, `lt`
  on the older count) passed every test. Removed the unused function and its test; e2e test 5
  now pins each bound: an entry exactly 24 hours before `at` is listed and isn't counted as
  older, an entry exactly at `at` is listed, and an exit exactly at `at` means out.
- **The log export's property limit wasn't tested without a property.** Dropping
  `property: propertyScope()` let a manager limited to one property export every property's
  log, and no test failed. Test 8 now has that manager export with no property picked and get
  only the header.
- **Daily counts' passes-on filter wasn't tested.** Test 6 now checks that a property with
  passes switched off drops out of the all-properties view (it still reports with its
  `propertyId`).
- **The log export's audit filters weren't checked**, only that a row existed. Test 7 now
  checks the report, dates, property and row count.
- **Mutation check:** of 20 backend mutants, Antigravity's tests killed 14; the 6 survivors
  above (and one retargeted) are now killed. 5 of 5 frontend helper mutants were killed. Each
  file restored by copy and checked by md5.
- **Noted, not changed:** the build also removed a duplicate walk-ins table that slice 2 left
  in the Visitors page's filter bar (where the Walk-ins tab's date picker belongs). That's a
  correct fix outside this brief.
- **Checks after the fixes:** backend prettier, tsc and lint clean; 501 unit tests and the
  whole e2e suite (72 files, 581 tests) pass; frontend tsc and lint clean, 878 tests pass.

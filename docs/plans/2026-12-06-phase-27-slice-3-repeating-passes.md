# Phase 27, slice 3: repeating passes

The third slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §14 (Phase 27),
"Repeating passes for deliveries and staff". Plan: `docs/plans/2026-12-05-phase-27-plan.md`
(slice 3). Slices 1 and 2 are built: one-off passes, the Guard role, the gate screen, walk-ins,
and passes that stop working once their resident leaves.

- **A resident sets up a pass that repeats** for household staff or a regular delivery: the
  days of the week, a time window ("Mon–Fri, 07:00–18:00") and an end date.
- **Staff can set one up for a unit**, on behalf of one of its residents.
- **At the gate it works like any pass:** the guard types the code or scans the QR. On the
  wrong day or outside the hours, the guard sees why and doesn't let them in.
- **Entries are counted per day**, in the database, so two guards can't both let in one more
  than the day allows.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree. The working tree
   may already hold uncommitted review fixes from Claude (slice 2); keep them as they are.
2. **Build only what is listed under "What to build".** No reports, CSV, photos, estate-wide
   passes or arrears rule. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration (including how existing
     `visitor_passes` rows stay one-off passes with no data rewrite);
   - every place that reads `maxEntries`, `entriesUsed`, `validFrom` or `validTo` today, and
     what each does for a repeating pass;
   - how entry is made safe for repeating passes (the lock, the count, the conditions), and
     how one-off entry stays exactly as it is;
   - the order in which verdicts are decided, with the new ones;
   - every rate limit and cap, with its key or query, window and number;
   - **the existing tests you will edit and why.** None are expected. If one must change, say
     exactly which assertion and why before touching it.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.
8. **Personal data** as in slices 1 and 2: the visitor's name and phone are shown only to the
   unit's residents, staff with `gate:view` on the property, and the guard (masked phone, as
   in slice 1). No ID numbers or photos. Every create, cancel, resend, entry and exit is
   audited.

## What already exists (read it first; extend it, don't rebuild it)

- **`VisitorPass`** (`backend/prisma/schema.prisma`): `validFrom`/`validTo` (dates),
  `maxEntries`, `entriesUsed`, `status`, `codeHash`/`codeEnc`, `tokenHash`/`tokenEnc`,
  `resendCount`.
- **`gate.rules.ts`:** `passState` (the single source of a pass's state), `gateVerdict`,
  `validatePassDates`, `visitorPassSmsText`, the limits (`MAX_PASS_ADVANCE_DAYS`,
  `MAX_PASS_SPAN_DAYS`, `MAX_LIVE_PASSES_PER_UNIT`, `MAX_RESIDENT_PASSES_PER_DAY`, ...).
- **`gate.service.ts`:** `createForResident`, `cancelForResident`, `resendForResident`,
  `getPublicPass`, `gateCheck` (with `RESIDENT_LEFT` and the miss limit), `recordEntry` (a raw
  conditioned `UPDATE` on `entriesUsed < maxEntries`, carrying `orgId`), `recordExit`,
  `inside`, the staff lists, `cancelForStaff`, `nairobiDayBounds`, `isCurrentResident`.
- **Permissions:** `gate:view` and `gate:record` (`roles/permissions.ts`). The Guard role has
  both. Phase 18 slice 3 shows how to add a permission to existing roles safely
  (`prisma/migrations/20270109090000_work_order_approval_limits/migration.sql`).
- **Web:** the tenant Visitors page (`frontend/src/features/tenant/TenantVisitorsPage.tsx`),
  the staff Visitors page and gate screen (`frontend/src/features/gate/`), the pass page
  (`VisitorPassPublicPage.tsx`), and the tested helpers in `features/gate/rules.ts`.

## What to build

### A. Data

1. **`VisitorPass.kind`**: a new enum `VisitorPassKind` with `ONE_OFF` (the default) and
   `REPEATING`. Existing rows become `ONE_OFF` through the default.
2. For repeating passes only:
   - `repeatDays Int[]`: ISO weekdays, 1 = Monday to 7 = Sunday, at least one, no repeats;
   - `windowStartMinute Int?` and `windowEndMinute Int?`: minutes after midnight, Nairobi
     time. The window lies within one day (start before end), lasts at least 30 minutes, and
     doesn't cross midnight.
3. **A database check:** a `REPEATING` pass has days and a window; a `ONE_OFF` pass has
   neither.
4. **For a repeating pass, `maxEntries` means entries per day** (1–10, default 1). Entries
   are counted per Nairobi day from its `ENTRY` gate events. `entriesUsed` still goes up on
   every entry, as a lifetime count, but doesn't limit a repeating pass.
5. **Dates:** `validFrom` is today to 30 days ahead, as for one-off passes. `validTo` is at
   most **90 days** after `validFrom` *(Claude's call)*. A one-off pass keeps its 7-day limit.

### B. Creating, cancelling and resending

1. **Residents:** `POST tenant/accounts/:id/visitor-passes` takes an optional `repeat`:
   `{ days: number[], from: "HH:MM", to: "HH:MM" }`. With `repeat`, the pass is `REPEATING`
   and the 90-day limit applies. Without it, nothing changes. Invalid days, times or windows
   are `422` on the right field.
2. **Staff:** a new permission **`gate:manage`** ("Set up repeating passes for units"), given
   to the built-in `OWNER` and `MANAGER` roles by a backfill migration. Not to `ACCOUNTANT`,
   `CARETAKER` or `GUARD`, and never to host organisations.
   - `GET /gate/units/:unitId/residents` (`gate:manage`, property scope and the property
     switch as in slice 1) returns the unit's current residents (`ACTIVE` or `NOTICE`,
     occupancy or ownership): id and full name only.
   - `POST /visitor-passes` (`gate:manage`) with `unitId`, `tenantId` (a current resident of
     that unit, `422` otherwise), the visitor's name and phone, the dates, `maxEntries` and
     `repeat` (required: staff create only repeating passes). The pass belongs to that
     resident: their name is on the SMS, they're told when the visitor arrives, and section
     G of slice 2 applies (the pass stops working if they leave). `createdById` records the
     staff member.
   - The resident sees it in their portal list and can cancel it, like their own passes.
3. **Caps:**
   - at most **10 live repeating passes per unit** (`422 TOO_MANY_REPEATING`), counted inside
     the existing cap of 30 live passes;
   - repeating passes count toward the resident's 10 new passes a day. Staff-created passes
     don't count toward the resident's daily cap (the staff member made them).
4. **SMS:** the visitor's SMS says the days and hours instead of the dates when they fit
   within 160 characters ("Mon–Fri 07:00–18:00 until 31 Mar"), with the same care as slice 1
   and never `undefined`. Resend works as in slice 1.

### C. At the gate

1. **`POST /gate/check`** for a repeating pass, in this order:
   `CANCELLED`, `EXPIRED` (after `validTo`), `NOT_YET` (before `validFrom`), then the new
   **`NOT_TODAY`** (today isn't one of its days), the new **`OUTSIDE_HOURS`** (now is outside
   the window), then `USED_UP` (today's entries are used up), then `VALID`. `RESIDENT_LEFT`
   still replaces only `VALID`. The response includes the schedule ("Mon–Fri, 07:00–18:00")
   so the guard can tell the visitor when to come.
2. **`POST /gate/passes/:id/entry`** for a repeating pass, in one transaction:
   - lock the pass row (`SELECT ... FROM visitor_passes WHERE id = $1 AND "orgId" = $2 FOR
     UPDATE`, raw SQL carrying `orgId`);
   - work out the verdict again at that moment, including today's `ENTRY` count for the pass
     within `nairobiDayBounds(today)` and the residency check;
   - anything but `VALID` is `409` with the verdict as the code (`NOT_TODAY`,
     `OUTSIDE_HOURS`, `USED_UP`, `RESIDENT_LEFT`, ...);
   - write the `ENTRY` event and increase `entriesUsed`.
   **One-off entry stays exactly as it is** (the conditioned update on `entriesUsed`).
3. **Exit is unchanged.** A visitor can leave after the window closes.
4. The pure parts (the weekday and minute in Nairobi for a moment, and the verdict for a
   repeating pass given today's entry count) live in `gate.rules.ts` and are tested there.
   Nairobi is UTC+3 all year.

### D. Views

1. **The resident's list, the staff list and the pass page** show the schedule for repeating
   passes ("Mon–Fri, 07:00–18:00 · until 31 Mar") and today's entries ("1 of 2 today"). Their
   state is `UPCOMING`, `VALID`, `EXPIRED` or `CANCELLED`; a repeating pass isn't `USED_UP` as
   a whole, only for the day.
2. The pass page never shows the visitor's phone (as in slice 1).

### E. Web

1. **Tenant portal:** the new-pass form gets "Repeats on certain days": weekday chips, from
   and to times, an end date up to 90 days ahead, and entries per day.
2. **Staff Visitors page:** "New repeating pass" (only with `gate:manage`): pick the
   property and unit, then one of its residents from `GET /gate/units/:unitId/residents`,
   then the same fields as the tenant form.
3. **Gate screen:** the `NOT_TODAY` and `OUTSIDE_HOURS` result cards show the schedule.
4. The schedule text, the form's checks and the result cards live in tested helpers.

## Tests that must exist

**Unit**

1. The repeating verdict: each day of the week, the window edges (one minute before, at the
   start, one minute before the end, at the end), today's entries reaching the limit, and the
   order (a cancelled pass on the wrong day says `CANCELLED`).
2. Nairobi weekday and minute for moments near midnight UTC and Nairobi.
3. Create checks: days 1–7 only, no repeats, at least one, `from` before `to`, at least 30
   minutes, 90 days for repeating and still 7 for one-off.
4. The SMS for a repeating pass: short and long property names, never `undefined`, at most
   160 characters where the slice 1 text was.
5. Frontend helpers: the schedule text, the form checks and the new result cards.

**E2E** (a new file)

6. **Resident creates a repeating pass** (Mon–Fri, a window around now): the visitor gets an
   SMS with the schedule; the portal and the staff list show the schedule; bad days, times
   and a 91-day span are `422`; the 11th live repeating pass on a unit is
   `422 TOO_MANY_REPEATING`.
7. **At the gate:** on an allowed day inside the window, the check is `VALID` and entry works;
   with `maxEntries` 1 a second entry the same day is `409 USED_UP`; the same pass's entries
   from yesterday don't count today; outside the window the check is `OUTSIDE_HOURS` and entry
   is `409 OUTSIDE_HOURS`; on a day not in the list, `NOT_TODAY`. Exit works after the window.
   (Move time by setting the pass's days and window around the test's own clock, or its past
   `ENTRY` events' `at`; don't fake the system clock.)
8. **Two guards at once** on the last entry of the day: exactly one gets in.
9. **Staff create:** a manager creates a repeating pass for a resident of a unit; the
   resident sees and can cancel it; a tenant who isn't a resident of that unit is `422`; a
   caretaker, an accountant and a guard get `403`; a manager limited to another property gets
   `404`; a host organisation has no `gate:manage`.
10. **Slice 1 and 2 still work:** a one-off pass's entries, the 7-day limit, `RESIDENT_LEFT`
    for a repeating pass whose resident left, and walk-ins.
11. **Audit:** create (resident and staff), cancel, entry and exit of a repeating pass.
12. **Migration:** existing passes read as `ONE_OFF`, and the backfill gives `gate:manage` to
    existing `OWNER` and `MANAGER` roles only.

## What the owner sees

- **The house help and the water delivery don't need a new pass every week.** A resident
  sets the days and hours once, up to three months ahead.
- **The estate office can set one up for a resident.**
- **The guard sees at once when someone comes on the wrong day or at the wrong hour**, and
  each day's entries are counted.

## Legal / Compliance

- **Household staff are regular visitors**, so their name and phone are kept for up to three
  months of passes and in the gate log. Same basis and limits as slice 1 passes. Legal to
  confirm nothing more is needed for people who come often (for example a notice to the
  worker). No photos or ID numbers.
- **Staff creating a pass for a resident:** the resident is the pass holder and can cancel
  it. Legal to confirm the resident needn't approve it first *(Claude's call: no, the estate
  office acts for the resident, as with a phone call today)*.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. Already right: the migration (defaults,
no rewrite), the backfill limited to landlord and agency `OWNER` and `MANAGER` roles, the
reader table, the locked repeating entry with one-off entry untouched, the verdict order, and
no existing test edits.

1. **Scope and switch on the staff routes.** `GET /gate/units/:unitId/residents` and
   `POST /visitor-passes` find the unit through its property with `propertyScope()` and
   require the property's `visitorPassesEnabled`, else `404`, as every slice 1 gate route
   does. The plan only names the permission. Test 9's "a manager limited to another property
   gets `404`" covers both routes, and add one for a property with passes off.
2. **One create path for residents and staff.** Staff create goes through the same code as
   the resident path: the unit-row `FOR UPDATE` lock, the cap of 10 live repeating passes
   and the cap of 30 live passes, the code generation and the SMS. Only the daily cap
   differs (staff-created passes don't count). Don't copy the create logic into a second
   method.
3. **A window may run to midnight.** With a half-open window `[start, end)` and
   `windowEndMinute <= 1439`, the minute 23:59 can never be inside any window, and a test
   run at 23:59 Nairobi couldn't build a window around now. Allow `windowEndMinute` up to
   **1440**, and accept `"24:00"` as `to` in the API. The schedule shows it as "24:00", and
   the web form may offer it as "Midnight". Keep start before end and at least 30 minutes.
4. **The database check also limits the days:** add
   `"repeatDays" <@ ARRAY[1,2,3,4,5,6,7]` to `visitor_passes_kind_schedule_check`.
   Duplicates stay an API check (`422`).
5. **Tests that build a window around now** must pick one that lies within the Nairobi day
   and contains the current minute, including in the first and last half hour of the day
   (for example `start = min(max(0, now - 15), 1410)` and `end = min(1440, start + 60)`,
   which gives at least 30 minutes and contains `now` from 00:00 to 23:59).
   Move "yesterday" by setting past `ENTRY` events' `at`; don't fake the clock.

## Progress

### What was built

- **Schema, migration & permission backfill**:
  - Added `VisitorPassKind` (`ONE_OFF`, `REPEATING`) and `kind`, `repeatDays`, `windowStartMinute`, `windowEndMinute` on `VisitorPass` in `backend/prisma/schema.prisma`.
  - Added migration `backend/prisma/migrations/20270115090000_repeating_visitor_passes/migration.sql` keeping existing `visitor_passes` rows as `ONE_OFF` via defaults (no data rewrite), adding `visitor_passes_kind_schedule_check` (including `"repeatDays" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]`, `windowEndMinute <= 1440`, and `>= 30` min), and backfilling `gate:manage` onto existing built-in `OWNER` and `MANAGER` roles of `LANDLORD` and `AGENCY` organisations only; applied to `hodi_dev` and `hodi_test`.
  - Added `gate:manage` ("Set up repeating passes for units") to `GATE_PERMISSIONS` in `backend/src/modules/roles/permissions.ts` (excluded from `HOST`, `ACCOUNTANT`, `CARETAKER`, and `GUARD`).
- **Gate rules, DTOs, service & controllers**:
  - Extended `backend/src/modules/gate/gate.rules.ts` with `NOT_TODAY` and `OUTSIDE_HOURS` verdicts, `nairobiNowParts` (UTC+3 all year), `repeatingGateVerdict` (exact precedence order), repeating `passState` (never `USED_UP` as a whole), `validateRepeatSchedule` (days 1–7, no duplicates, `00:00–24:00`, >= 30 min), 90-day span for repeating / 7-day for one-off, schedule formatting, and repeating SMS builder within 160 characters.
  - Added `RepeatScheduleDto`, optional `repeat` on `CreateVisitorPassDto`, and `CreateStaffRepeatingPassDto` in `backend/src/modules/gate/gate.dto.ts`.
  - Refactored pass creation in `backend/src/modules/gate/gate.service.ts` into a single shared `createPassInternal` path used by both `createForResident` and `createForStaff` (unit-row `FOR UPDATE` lock, 10-live-repeating `422 TOO_MANY_REPEATING` cap inside 30-live cap, code generation, SMS, 130-day short link for repeating passes; daily cap of 10 applies only to resident-created passes).
  - Added `GET /gate/units/:unitId/residents` and `POST /visitor-passes` in `backend/src/modules/gate/gate.controller.ts` (`gate:manage`, `propertyScope()`, and `visitorPassesEnabled`, else `404`).
  - Updated `gateCheck` and `recordEntry` for repeating passes (row-level `FOR UPDATE` lock carrying `orgId`, today's `ENTRY` count within `nairobiDayBounds(today)`, `repeatingGateVerdict`, residency check, `409` on any non-`VALID` verdict, lifetime `entriesUsed` increment), leaving one-off entry and exit unchanged.
  - Added batched `entriesUsedToday` and `repeat` schedule to resident, staff, public pass, and gate-check views.
- **Web frontend**:
  - Updated `frontend/src/features/gate/types.ts` and `rules.ts` with repeating schedule formatting, form validation (including midnight `24:00` and 90-day span), and `NOT_TODAY` / `OUTSIDE_HOURS` gate result cards.
  - Updated `TenantVisitorsPage.tsx` ("Repeats on certain days" toggle, weekday chips, from/to with Midnight `24:00` option, 90-day end date, entries per day, schedule & today's entries on cards), `StaffVisitorsPage.tsx` ("New repeating pass" sheet gated on `gate:manage` using `GET /gate/units/:unitId/residents` + table display), `GatePage.tsx` (schedule & today's entries on check cards), and `VisitorPassPublicPage.tsx` (schedule & today's entries, no phone).
- **Tests**:
  - Added `backend/src/modules/gate/repeating-pass.rules.spec.ts` (9 tests covering brief unit tests 1–4), `frontend/src/features/gate/repeatingRules.test.ts` (3 tests covering brief unit test 5), and `backend/test/repeating-passes.e2e-spec.ts` (3 suites covering brief E2E tests 6–12 and all 5 plan-review changes). No existing test files were edited; `hodi_app/` and `mobile/` were untouched.

### What wasn't built / suggestions

- Mobile (`mobile/`) and `hodi_app/` were left untouched per brief scope.
- Reports/CSV exports and the arrears rule remain for slices 4 and 5.

### Verification checks run

- `cd backend && npx prisma migrate deploy && npx prisma generate` (applied `20270115090000_repeating_visitor_passes` to `hodi_dev` and `hodi_test`) — **passed**.
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — **passed**.
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — **passed** (0 warnings, 0 errors).
- `cd backend && npm run typecheck` — **passed**.
- `cd backend && npm test` — **passed** (89/89 test files, 495/495 tests).
- `cd backend && npm run build` — **passed**.
- `cd backend && npm run test:e2e` (full backend E2E suite, all files) — **passed** (71/71 test files, 577/577 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — **passed** (0 warnings/errors, 89/89 test files).

### Fixed after review (Claude)

Claude re-ran every check, including the whole e2e suite (71 files, 577 tests), and read the
build against the brief and the 5 plan review changes. All 5 are in: one shared create path
behind the unit-row lock, scope and switch on both staff routes, windows to 24:00, the day
check in the database, and the window helper in the tests. No code was changed; the gaps
were in the tests.

**Mutation check.** 31 mutants on the repeating rules in `gate.rules.ts`, the create and entry
code in `gate.service.ts`, and the migration's backfill. Antigravity's tests killed 24 of
them. Two more were killed by the backfill check below, and two by the new test 13. Three
remain (see "Not killed").

Added to `repeating-passes.e2e-spec.ts`:
- **The backfill itself.** Test 12 only read the roles of an organisation created after the
  migration, so the backfill SQL was never run. The new check strips `gate:manage` from every
  role, adds a custom role, runs the migration's `UPDATE` twice, and expects it exactly once
  on built-in `OWNER` and `MANAGER` roles of landlord and agency organisations, and nowhere
  else (host roles, custom roles, the other built-in roles). It kills both backfill mutants.
- **A new test 13:** a pass staff create for a resident doesn't count toward that resident's
  10 new passes a day, and a repeating pass whose lifetime entries reached `maxEntries` still
  counts toward the unit's 30 live passes. Both mutants were missed before.

**Not killed, and why:**
- staff-created passes skipping the daily cap (`enforceResidentDailyCap: false`): the cap of
  10 live repeating passes per unit stops staff before they could reach 10 for one resident,
  so turning it on changes nothing;
- running the backfill twice without its `NOT (... <@ ...)` guard: the `DISTINCT` already
  keeps it to one copy;
- the unit-row `FOR UPDATE` lock on create: a race that can't be shown by a deterministic
  test, checked by reading the code, as in slice 2. The pass-row lock on entry was killed by
  the two-guard test.

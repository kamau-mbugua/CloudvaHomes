# Phase 27, slice 5: gate privacy and settings

The fifth slice. Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 5, and the owner's
decision of 2026-12-06: build what waits on Legal with safe defaults and settings). Slices
1–4 are built: passes, walk-ins, repeating passes, reports and exports.

- **Guards and caretakers see visitors' phones masked** in the staff lists. Owners and
  managers still see them whole.
- **The gate screen drops walk-ins already turned away.**
- **A privacy notice on the visitor's pass page**, with an optional link to the
  organisation's own policy.
- **A resident is told when the office makes a pass for them.**
- **A Gate section in the organisation's settings:** how long the guard waits before deciding
  a walk-in (default 3 minutes), whether exports ask for a reason (default no), and the
  privacy policy link.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No log deletion (slice 6), no arrears
   rule (slice 7), no photos (slice 8). Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change (no migration is expected; say so if you need one);
   - **every route that returns a visitor's phone**, its permission, and what each caller
     will see after this slice;
   - where the guard's wait is used today (backend and web) and how the setting reaches
     each place;
   - how the settings are read, checked and saved, following an existing reader in
     `organizations.service.ts`;
   - **the existing tests you will edit and why.** Tests that assume a 3-minute wait or a
     full phone for a guard may need it; list each one.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **`maskVisitorPhone`** in `gate.rules.ts` (`••••678`), used only by the guard's pass check.
- **Staff routes that return `visitorPhone` in full** to anyone with `gate:view` (which Guard
  and Caretaker have): `GET /visitor-passes` (`GateService.toStaffView`), `GET /gate-events`,
  and the staff and guard walk-in lists (`walk-ins.service.ts`). Check for others.
- **`ctx.permissions.has(...)`** for permission checks inside a service
  (`payments/accounts.service.ts`).
- **The guard's wait:** `WALK_IN_GUARD_WAIT_MS` and `secondsUntilGuardCanDecide` in
  `walk-in.rules.ts`, used in `walk-ins.service.ts` (the `secondsUntilGuardCanDecide` field
  and the guard's decide route).
- **Organisation settings:** the `Organization.settings` JSON, with a reader per section
  (`readReminders`, `readLateFees`, `readWithholdingTax`, `readResponseTargets`) and the
  update path in `organizations.service.ts`; the web page is
  `frontend/src/features/settings/OrganizationPage.tsx` (`settings:update` to change).
- **The gate screen** (`frontend/src/features/gate/GatePage.tsx`) lists today's walk-ins that
  have no entry yet (`!w.entryEventId`), so turned-away ones stay listed.
- **Staff-made passes** (`POST /visitor-passes`, slice 3): the resident is the holder and can
  cancel, but isn't told.
- **The public pass page** (`VisitorPassPublicPage.tsx`) names the organisation.
- **Gate report exports** (`gate-reports.service.ts`, `gate_report.export` audit).
- **`notifyUser`** with a string `kind` (no migration for a new kind).

## What to build

### A. Masked phones for guards and caretakers

1. Every staff route that returns a visitor's phone returns it **masked** (`maskVisitorPhone`)
   unless the caller holds `gate:manage` or `reports:view`. Same field name, so the web needs
   no new field. Walk-ins with no phone stay empty.
2. The gate reports (slice 4) are unchanged: they already need `reports:view`.
3. The resident's own lists and the public pass page are unchanged.

### B. The gate screen's walk-ins

The gate screen's walk-in list shows only walk-ins still waiting for an answer, or let in and
not yet entered. Turned-away ones (`REJECTED`, `GUARD_REFUSED`) drop off. The staff Walk-ins
tab still shows all of them.

### C. Gate settings

A `gate` section in `Organization.settings`, read through `readGateSettings(settings)` with
defaults for missing or bad values:

| Setting | Default | Allowed |
| --- | --- | --- |
| `walkInGuardWaitMinutes` | 3 | whole minutes, 1–15 |
| `exportReasonRequired` | false | true or false |
| `privacyPolicyUrl` | none | an `https://` URL, at most 300 characters, or none |

1. Saved through the existing organisation update (`settings:update`), checked (`422` per
   field), and audited like the other sections.
2. **The wait** replaces the fixed 3 minutes everywhere: the guard's decide route, the
   `secondsUntilGuardCanDecide` field and anything the web shows. The wait for a walk-in is
   the setting at the time the guard asks, not when it was recorded *(Claude's call: simpler,
   and changes are rare)*.
3. **Export reason:** the three gate report CSV routes accept `reason` (at most 200
   characters), saved in the audit row's `after.reason`. With `exportReasonRequired` on, a
   CSV without a reason is `422` on `reason`. JSON views never need one.

### D. Privacy notice on the pass page

Below the pass, in small text: "*{Organisation} uses your name and phone number only to
manage entry at {property}.*" *(default wording, Claude's call; Legal to review)*, then
"Privacy policy" linking to `privacyPolicyUrl` when it's set (opens in a new tab,
`rel="noopener noreferrer"`). The public pass response carries the link.

### E. Telling the resident about an office-made pass

When staff create a pass (`POST /visitor-passes`), the resident who holds it gets an in-app
notification: kind `VISITOR_PASS_BY_OFFICE`, title "The office made a visitor pass for you",
body "{visitor} · {schedule or dates}. You can cancel it in Visitors.", linking to
`/tenant/visitors`. No SMS. A resident without a portal account gets nothing (as with
`VISITOR_ARRIVED`).

### F. Web

1. **Settings:** a Gate section on the organisation settings page with the three settings,
   their defaults and checks (in a tested helper).
2. **Gate reports tab:** a Reason box by the Download buttons, required when
   `exportReasonRequired` is on; the reason goes with each CSV request.
3. **The resident's pass form** says, under the visitor's details: "Your visitor's name and
   phone are shared with the gate and the estate office."
4. The gate screen's wait countdown follows the server's `secondsUntilGuardCanDecide`.

## Tests that must exist

**Unit**

1. `readGateSettings`: defaults when missing; each bad value (0 and 16 minutes, a fraction,
   `http://`, too long, a non-boolean) falls back to the default; good values pass through.
2. The wait: `secondsUntilGuardCanDecide` with 1, 3 and 15 minutes, at the boundary.
3. The masking choice: a caller with neither permission gets the masked phone; with
   `gate:manage`, or with `reports:view`, the full one; no phone stays empty.
4. Frontend helpers: the settings checks and the reason rule.

**E2E** (a new file)

5. **Masking:** a Guard and a Caretaker get masked phones from `GET /visitor-passes`,
   `GET /gate-events` and both walk-in lists; an Owner and a Manager get them whole; a custom
   role with `gate:view` and `reports:view` gets them whole.
6. **Gate screen:** a refused walk-in and a guard-refused walk-in are missing from the guard's
   list; a pending one and one let in but not entered are there.
7. **Settings:** an Owner saves all three and reads them back; each bad value is `422`; a
   Manager without `settings:update` gets `403`; the change is audited.
8. **The wait:** with the wait set to 1 minute, the guard can decide a walk-in asked 61
   seconds ago (set `askedAt`; don't fake the clock) and not one asked 50 seconds ago; with
   the default, 2 minutes is still too early.
9. **Export reason:** off: a CSV without a reason works and a given reason is in the audit
   row; on: without a reason is `422`, with one works; JSON needs none.
10. **Privacy link:** the public pass response has the link when set and none when not.
11. **Office-made pass:** the resident gets one `VISITOR_PASS_BY_OFFICE` notification; a pass
    the resident makes sends none.

## What the owner sees

- **Guards see only the last three digits of a visitor's phone** in the lists, which is all
  they need at the gate.
- **Each estate can set how long the guard waits** for a resident before deciding a walk-in.
- **Visitors see who uses their details and why**, with a link to the estate's own policy.
- **Residents hear about passes the office made for them.**
- **Estates that want it can ask staff for a reason before every export.**

## Legal / Compliance

- **Default wording of the privacy notice** and the default wait (3 minutes) are Claude's
  calls, by the owner's decision of 2026-12-06 not to wait for Legal. Legal can change the
  wording or defaults later without new code.
- **Masking narrows who sees visitors' phones**, so it needs no review.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. Already right: no migration, the route
table (the guard's gate list and "inside now" carry no phone; cancel responses are masked for
guards), reading the wait at request time everywhere including the conditioned `updateMany`,
and the settings reader shape.

1. **The `gate` section is saved whole**, like `responseTargets` and the other sections: all
   three fields are required in `gate`, and `privacyPolicyUrl: null` clears the link. Wrong
   types are `422`, never coerced (`"5"` for minutes, `"true"` for the switch).
2. **The Reason box is always shown** on the Reports tab, marked required when the setting is
   known to be on. A role that can export but can't see settings learns the rule from the
   server's `422`, which the tab shows. The server's message: "Enter a reason for this
   export."
3. **A blank reason** (spaces only) counts as none; a reason is saved trimmed.
4. **No second filter in `GatePage.tsx`.** The server now drops turned-away walk-ins; one rule
   in one place.
5. **The wait message** reads "1 minute" or "N minutes".
6. **E2E test 8 also checks the field:** with a 1-minute wait and a walk-in asked 50 seconds
   ago, the guard's list shows `secondsUntilGuardCanDecide` 10 (allow ±2 for test time).
7. **The office-made pass notification** describes a repeating pass with
   `formatRepeatSchedule` and a one-off pass with its dates.

## Progress

### What was built

- **Gate settings (`Organization.settings.gate`, no migration needed)**:
  - Added `backend/src/modules/gate/gate-settings.ts` with `DEFAULT_GATE_SETTINGS` (`walkInGuardWaitMinutes: 3`, `exportReasonRequired: false`, `privacyPolicyUrl: null`), `readGateSettings`, `validateGateSettings` (whole-section validation, no coercion of wrong types, `privacyPolicyUrl: null` clears), and `storeGateSettings`.
  - Extended `backend/src/modules/organizations/organizations.dto.ts` (`GateSettingsDto`) and `organizations.service.ts` (`toOrg`, `updateCurrent`) so `GET /organization` exposes `gate` and `PATCH /organization` (`settings:update`) validates, saves, and audits `gate` changes.
- **Masked visitor phones for guards & caretakers**:
  - Added `canSeeFullVisitorPhone` and `formatStaffVisitorPhone` in `backend/src/modules/gate/gate.rules.ts`.
  - Masked `visitorPhone` in `GateService.toStaffView` (`GET /visitor-passes`, `POST /visitor-passes/:id/cancel`), `GateService.listGateEventsForStaff` (`GET /gate-events`), and `WalkInsService.toStaffView` (`GET /walk-ins`) unless the caller holds `gate:manage` or `reports:view`; empty phones stay `null`. Gate reports (requiring `reports:view`), resident lists, and public pages remain unchanged.
- **Gate screen walk-in list & configurable guard wait**:
  - Updated `WalkInsService.listForGate` (`GET /gate/walk-ins`) to return only walk-ins with `entryEventId: null` and `status IN ('PENDING', 'APPROVED', 'GUARD_ADMITTED')`, dropping `REJECTED` and `GUARD_REFUSED` walk-ins at the server (no duplicate client filter in `GatePage.tsx`).
  - Parameterised `secondsUntilGuardCanDecide` and `canGuardDecide` in `backend/src/modules/gate/walk-in.rules.ts` with `waitMinutes` (default 3) and wired `WalkInsService` (`create`, `listForGate`, `guardDecide`) to read `walkInGuardWaitMinutes` from `Organization.settings` at request time, with singular/plural `"Wait 1 minute..."` / `"Wait N minutes..."` error wording.
- **Export reason, pass-page privacy link & office-made pass notification**:
  - Added optional `reason` (`<= 200` chars) on all three gate report query DTOs in `backend/src/modules/gate/gate.dto.ts` and enforced trimmed non-blank `reason` (`422` `"Enter a reason for this export."`) in `GateReportsService` on CSV downloads when `exportReasonRequired` is on, recording `after.reason` in `gate_report.export` audit rows. JSON views never require a reason.
  - Added `privacyPolicyUrl` to `GateService.getPublicPass` response.
  - Added `VISITOR_PASS_BY_OFFICE` in-app notification in `GateService.createForStaff` (no SMS, skipped if resident has no portal user; uses `formatRepeatSchedule` for repeating passes and `formatPassDateRange` for one-off passes).
- **Web frontend**:
  - Added `frontend/src/features/gate/gateSettingsRules.ts` (`validateGateSettingsForm`, `validateExportReason`).
  - Updated `OrganizationPage.tsx` (added Gate settings section for non-host orgs), `GateReportsTab.tsx` (always-shown Reason input, marked required when `exportReasonRequired` is known to be on, passed on all CSV downloads, surfacing server `422` message), `VisitorPassPublicPage.tsx` (privacy notice + optional external Privacy policy link), `TenantVisitorsPage.tsx` (sharing notice under visitor details), `walkInRules.ts` (`"No answer from resident"`), `types.ts`, and `lib/auth/types.ts`.
- **Tests**:
  - Added `backend/src/modules/gate/gate-privacy-settings.spec.ts` (7 unit tests covering brief tests 1–3), `frontend/src/features/gate/gateSettingsRules.test.ts` (2 unit test groups covering brief test 4), and `backend/test/gate-privacy-settings.e2e-spec.ts` (3 E2E suites covering brief tests 5–11 and all 7 plan-review items). No existing test files were edited; `hodi_app/` and `mobile/` were untouched.

### What wasn't built / suggestions

- Log retention/deletion (slice 6), arrears rule (slice 7), and visitor photos (slice 8) were left out of scope per brief.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — **passed**.
- `cd backend && npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — **passed** (0 warnings, 0 errors).
- `cd backend && npm run typecheck` — **passed**.
- `cd backend && npm test` — **passed** (91/91 test files, 508/508 tests).
- `cd backend && npm run build` — **passed**.
- `cd backend && npm run test:e2e` (full backend E2E suite, all 73 files) — **passed** (73/73 test files, 584/584 tests).
- `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` — **passed** (0 warnings/errors, 91/91 test files).

### Fixed after review (Claude)

Checked against the brief and the plan review changes. Everything asked for is built; no
migration. Antigravity's checks were rerun first and passed (backend 508 unit and 584 e2e
tests across 73 files, frontend 880).

1. **The Reports tab showed "Some fields are invalid"** when the server refused an export
   without a reason, because the message sits on the `reason` field, not the top level. Plan
   review change 2 needs staff who can't see settings to learn the rule from it. Added
   `exportErrorMessage` in `gateSettingsRules.ts` (a failing test came first) and used it in
   the three download handlers.
2. **Plan review change 7 was wrong.** Staff can only make repeating passes
   (`CreateStaffRepeatingPassDto` requires `repeat`), so the one-off branch in the
   `VISITOR_PASS_BY_OFFICE` text could never run. Removed it; the notification always gives
   the schedule, and `formatPassDateRange` is private again.
3. **Dead code removed:** `WALK_IN_GUARD_WAIT_MS` (no longer used); a second
   `DEFAULT_WALK_IN_GUARD_WAIT_MINUTES` in `gate-settings.ts` (now imported from
   `walk-in.rules.ts`); a reason length check in `GateReportsService` that the DTO's
   `@MaxLength(200)` already makes unreachable, with its constant; and the unused default for
   `toGateView`'s wait (every caller passes it).
4. **Missing tests**, added as a fourth e2e test after mutation testing:
   - the guard sees a walk-in's gate event with the phone masked, and the owner sees it whole;
   - an entered walk-in leaves the gate screen, and one the guard let in but hasn't entered
     stays;
   - the walk-in create response counts down from the organisation's wait.

**Mutation testing** (each change made in the code, the tests run, the file restored and
checked by md5). 22 mutants on the first build; 17 were killed and 5 survived:
- masking on walk-in gate events;
- the one-off notification dates (unreachable code, removed);
- the gate list's `entryEventId: null` filter;
- `GUARD_ADMITTED` in the gate list;
- the wait in the create response.

The 4 survivors still in the code are killed by the new test, as is a mutant that renames the
notification kind. The frontend `exportErrorMessage` mutant is killed too.

**Checks after the fixes:**
- Backend: Prettier, typecheck and lint clean; 508 unit tests pass.
- Full e2e suite: 585 tests in 73 files pass. The first run had one failure in
  `public-api-applicants-remittances.e2e-spec.ts` (phase 25, no gate code). That file then
  passed three times on its own, and the full suite passed on a second run, so the failure
  looks flaky.
- Frontend: typecheck and lint clean; 881 tests pass.

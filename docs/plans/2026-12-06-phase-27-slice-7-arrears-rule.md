# Phase 27, slice 7: the arrears rule

The seventh slice. Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 7, and the owner's
decision of 2026-12-06: mild, as described). Slices 1–6 are built: passes, walk-ins, repeating
passes, reports and exports, privacy and the Gate settings, and deleting old gate records.

**The rule.** A resident who is behind on their own invoices for a unit can't create new
visitor passes for that unit, if:

- the organisation has switched the rule on (it is off by default), and
- the property has an arrears threshold (`restrictAmenitiesAfterDays`, from phase 16).

**What is not affected:**

- passes already made keep working, and can still be resent or cancelled;
- walk-ins work as before, and the resident can still let them in;
- the office can still make passes for the resident.

**Who sees what:**

- The resident sees neutral wording that the organisation can change.
- The guard and the visitor never see anything about it.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-06)

These make the rule milder than the plan's one-line description. The owner asked for mild.

1. **Off unless the organisation switches it on.** Some estates already set the phase 16
   threshold, only to flag units in the units table. They must not find residents' passes
   paused the day this ships. The switch goes in the organisation's Gate settings, and each
   property's existing threshold decides when it applies. A property with no threshold is
   never affected.
2. **Only the resident's own invoices count,** on the unit the pass is for: their own current
   tenancy there (OCCUPANCY or OWNERSHIP, `ACTIVE` or `NOTICE`). The units table's flag counts
   every current tenancy on the unit, owner and occupant together. Here, a tenant isn't refused
   because the unit's owner hasn't paid a service charge, and the other way round.
3. **"Past the threshold"** means the same as the units table: the oldest unpaid,
   non-void invoice is overdue by **more than** the threshold's days (`unitArrears`,
   `restricted`). Exactly at the threshold is not paused.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No visitor photos (slice 8). Ideas go
   in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change (no migration is expected; say so if you need one);
   - where exactly the check goes, and why it can't affect the office's passes, resending,
     cancelling, walk-ins or the gate screen;
   - how you find the resident's own invoices for the unit;
   - **the existing tests you will edit and why.** The `gate` section gets two more required
     fields, so every existing test that saves or reads back the whole section needs them. List
     each one. Don't edit any other existing test.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The arrears maths:** `portfolio/units/unit-arrears.ts`. `unitArrears(invoices, today, days)`
  gives `restricted`. `UnitsService.arrearsFlags(propertyId)` shows how invoices are picked:
  - current tenancies (`CURRENT` in `units.service.ts`);
  - statuses `ISSUED` and `PARTIALLY_PAID`;
  - `dueDate` formatted as a date-only string.

  **Don't call `arrearsFlags` itself.** It loads every unit in the property and counts every
  tenancy on each. Reuse `unitArrears` with the resident's own invoices.
- **The threshold:** `Property.restrictAmenitiesAfterDays` (`null` = off, 1–365). It can only be
  set on estate and sectional-title properties (`properties.service.ts`), and is edited in
  `frontend/src/features/portfolio/PropertySheet.tsx`.
- **Where residents create passes:** `GateService.createForResident` (`gate/gate.service.ts`).
  It finds the resident's units, picks the unit, and refuses with `VISITOR_PASSES_OFF` when the
  property hasn't switched passes on. Then it calls `createPassInternal`.
  - The office uses `createForStaff`, which must not change.
  - Resend and cancel are `resendForResident` and `cancelForResident`.
- **Gate settings** (slices 5 and 6): `gate/gate-settings.ts`, `GateSettingsDto` in
  `organizations.dto.ts`, the Gate section in `OrganizationPage.tsx`, and its checks in
  `frontend/src/features/gate/gateSettingsRules.ts`. Whole-section save; all fields required;
  wrong types are `422`, never coerced.
- **The resident's Visitors page:** `frontend/src/features/tenant/TenantVisitorsPage.tsx`. It
  already shows the create error's message (`errorMessage(create.error)`).
- **Arrears in e2e tests:** `test/owner-view.e2e-spec.ts` test 8 creates invoices with
  `POST /invoices` (it moves a test clock; this slice should set past due dates instead).

## What to build

### A. The settings

Add two fields to the `gate` section:

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `arrearsPausesNewPasses` | boolean | `false` | Switches the rule on for the whole organisation. |
| `pausedPassesMessage` | string or `null` | `null` | What the resident sees. `null` uses the default wording. Trimmed; blank becomes `null`; at most 200 characters. |

1. `readGateSettings` returns both: a missing or wrong-typed value gives the default.
2. Both are required on save, with the rest of the section. Anything else is `422`, including:
   - `"true"` for the switch;
   - a number for the message;
   - a message over 200 characters after trimming.
3. `GET /organization` shows them, and changes to them are audited like the rest of the
   section.

**The default wording** (Claude's call; Legal to review):

> You can't create new visitor passes for this unit at the moment. Please contact the
> management office. Your visitors can still be let in at the gate.

### B. The check

In `createForResident`, after the `VISITOR_PASSES_OFF` check and before `createPassInternal`:

1. If the switch is off, or the chosen unit's property has no threshold, carry on as today.
2. Otherwise, load the resident's own current tenancies on that unit, and those tenancies'
   `ISSUED` and `PARTIALLY_PAID` invoices on that unit. Run them through
   `unitArrears(invoices, todayInNairobi(), threshold)`.
3. If `restricted`, refuse with **`409`**, code **`NEW_PASSES_PAUSED`**. The message is the
   organisation's `pausedPassesMessage`, or the default wording.
   - The response must not contain an amount, a number of days, or the words "arrears", "rent"
     or "overdue".
   - Nothing is created, no SMS is sent, and it doesn't count towards the resident's daily
     limit.

Nothing else changes:

- `createForStaff`, resend, cancel, walk-ins and their answers, the gate screen, the visitor's
  pass page, and passes already made.

### C. Web

1. **Settings, Gate section:**
   - a checkbox, "Pause new visitor passes for residents behind on payments", with this hint:
     "Uses each property's arrears threshold. Passes already made, walk-ins and passes the
     office makes are not affected.";
   - a text box, "Message residents see", showing the default wording as its placeholder.
     Blank uses the default.

   The checks go in the tested helper (`gateSettingsRules.ts`).
2. **Property form** (`PropertySheet.tsx`): add this sentence to the existing arrears hint: "If
   the Gate setting is on, residents of flagged units can't create new visitor passes."
3. **Resident's Visitors page:** no change is needed. Confirm it shows the `409` message as
   it is, and say so in Progress.

## Tests that must exist

**Unit**

1. `readGateSettings`:
   - a missing or `"true"` switch gives `false`;
   - a missing, blank, non-string or over-200-character message gives `null`;
   - a valid message comes back trimmed.
2. `validateGateSettings`:
   - rejects a missing switch, `"true"`, a missing message, a number for the message, and 201
     characters;
   - accepts `null`, and turns `"  "` into `null` and `"  Call the office  "` into
     `"Call the office"`.
3. The pause decision, as a pure function. Paused only when all of these hold:
   - the switch is on;
   - the threshold is set;
   - the oldest overdue invoice is more than the threshold's days old.

   Not paused at exactly the threshold, with the switch off, or with no threshold. A `VOID` or
   fully paid invoice doesn't count.
4. Frontend: the two new form fields (blank message gives `null`; 201 characters is refused)
   and the default wording placeholder.

**E2E** (a new file; create invoices with `POST /invoices`, then make them overdue with a past
`dueDate`, either in the request or by setting the row directly; don't fake the clock)

5. **Off by default:** with the property threshold at 30 and the resident's invoice 40 days
   overdue, the resident creates a pass (`201`).
6. **On, refused:** with the switch on, the same resident gets `409 NEW_PASSES_PAUSED` with the
   default wording. Check:
   - the body has no amount, no number of days, and none of "arrears", "rent" or "overdue";
   - no pass was created and no SMS was sent.
7. **The threshold edge:** an invoice exactly 30 days overdue is allowed. Paying the 40-day
   invoice in full lets the resident create passes again.
8. **The organisation's wording:** with `pausedPassesMessage` set, the `409` carries it exactly.
9. **Nothing else changes for a paused resident:**
   - a pass they made before the rule was switched on still checks in at the gate, and can be
     resent and cancelled;
   - the gate check-in response says nothing about payments;
   - a walk-in for their unit is recorded, and they can let it in;
   - the office creates a repeating pass for them (`201`).
10. **Only their own invoices:**
    - an occupant isn't paused by the unit owner's overdue service charge on the same unit;
    - a resident with two units is paused on the unit with the overdue invoice, but can create
      a pass for the other.
11. **No threshold:** with the switch on but the property's threshold blank, a resident
    40 days overdue creates a pass.
12. **Settings:** an Owner saves the switch and a message, reads them back, and the change is
    audited. `"true"`, a number for the message, 201 characters and each missing field are
    `422`.

## What the owner sees

- **Off by default.** An estate that wants it switches it on in Settings, Gate, and it then uses
  each property's arrears threshold.
- **Only the resident's new passes are paused,** and only for the unit they're behind on.
  Passes already made, walk-ins and passes the office makes still work.
- **The resident sees a neutral message the estate can change.** The guard and the visitor
  never see anything about payments.

## Legal / Compliance

- **Refusing visitors because of arrears** could be seen as pressure on the tenant. Built mild,
  by the owner's decision of 2026-12-06:
  - off by default, and only where a property already has a threshold;
  - only the resident's own new passes; never walk-ins, existing passes or the office's;
  - neutral wording.

  Legal to review the rule and the default wording. Legal's answer changes the default or the
  wording, not the design.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **Load the organisation's settings by id.** `Organization` is not in `ORG_SCOPED_MODELS`
   (`prisma/org-scope.extension.ts`), so `this.db.organization.findFirst({ select: { settings:
   true } })` returns an arbitrary organisation's settings, not the resident's. Do what
   `walk-ins.service.ts` and `gate-reports.service.ts` do: `const ctx = orgContext();` then
   `this.db.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } })`.
2. **Add `organizations.dto.ts` to the file list.** The global `ValidationPipe` uses
   `whitelist` and `forbidNonWhitelisted`, so without new properties on `GateSettingsDto` every
   save with the two fields is refused. Add:
   - `arrearsPausesNewPasses`: `@IsBoolean()`;
   - `pausedPassesMessage`: `@ValidateIf((o) => o.pausedPassesMessage !== null) @IsString()`,
     with no `@MaxLength` in the DTO. The 200-character limit applies after trimming, in
     `validateGateSettings`. A DTO limit on the raw string would refuse a valid message with
     surrounding spaces.
3. **Pass the real switch to the helper.** Call `shouldPauseNewPasses` with
   `gateSettings.arrearsPausesNewPasses`, not a literal `true`. Skipping the invoice query when
   the switch is off is fine, but the helper must still decide.
4. **E2E test 7 tests the edge itself.** Keep the unit tests, but the e2e file must also show an
   invoice exactly 30 days overdue being allowed (`201`), then paying the 40-day invoice in full
   letting the resident create passes again. A voided invoice is an optional extra.
5. **E2E test 10, first case, is the owner and the occupant.** The unit owner is a different
   tenant with an `OWNERSHIP` tenancy on the same unit and an invoice 40 days overdue. The
   occupant (`OCCUPANCY`, nothing overdue) creates a pass (`201`). "Another resident's tenancy" in
   the plan must be this case, not two occupants.

## Progress

Built on 2026-12-07 with all five plan review changes applied.

### What was built
- **Gate settings (`backend/src/modules/gate/gate-settings.ts`, `backend/src/modules/organizations/organizations.dto.ts`):**
  - Added `arrearsPausesNewPasses` (boolean, default `false`) and `pausedPassesMessage` (trimmed string ≤200 chars or `null`, default `null`), plus `DEFAULT_PAUSED_PASSES_MESSAGE`.
  - `GateSettingsDto` validates `@IsBoolean()` for `arrearsPausesNewPasses` and `@ValidateIf((o) => o.pausedPassesMessage !== null) @IsString()` (with no `@MaxLength`, so the 200-char limit applies after trimming in `validateGateSettings`).
- **Arrears pause check (`backend/src/modules/gate/gate-arrears.ts`, `backend/src/modules/gate/gate.service.ts`):**
  - Pure helper `shouldPauseNewPasses` delegating directly to `unitArrears` (strictly `oldestOverdueDays > restrictAmenitiesAfterDays`; ignores `VOID` and paid/credited invoices).
  - Placed exclusively inside `GateService.createForResident` after `VISITOR_PASSES_OFF` and before `createPassInternal`, so office passes (`createForStaff`), resend, cancel, walk-ins, gate check-in/entry/exit, and public pass pages are unaffected.
  - Loads organisation settings by `orgContext().orgId` (`findUnique`), skips the invoice query when `arrearsPausesNewPasses` is off or `restrictAmenitiesAfterDays` is `null`, queries only the resident's own `ISSUED`/`PARTIALLY_PAID` invoices on `chosenUnit.id` (`tenancyId IN residentUnitTenancyIds` and `unitId = chosenUnit.id`), and passes `gateSettings.arrearsPausesNewPasses` to `shouldPauseNewPasses`.
  - Throws `409 NEW_PASSES_PAUSED` with `pausedPassesMessage ?? DEFAULT_PAUSED_PASSES_MESSAGE` (no amounts, day counts, or payment terms; no pass created, no SMS sent, daily cap untouched).
- **Frontend (`frontend/src/features/gate/types.ts`, `frontend/src/features/gate/gateSettingsRules.ts`, `frontend/src/features/settings/OrganizationPage.tsx`, `frontend/src/features/portfolio/PropertySheet.tsx`):**
  - Added `arrearsPausesNewPasses` and `pausedPassesMessage` to `GateSettings`, `GateSettingsSection` (checkbox + hint + "Message residents see" input with `DEFAULT_PAUSED_PASSES_MESSAGE` placeholder), and `validateGateSettingsForm`.
  - Updated the `restrictAmenitiesAfterDays` hint in `PropertySheet.tsx` with the Gate setting note.
  - Confirmed `frontend/src/features/tenant/TenantVisitorsPage.tsx` already renders `errorMessage(create.error)` in an alert on `409` without needing changes.
- **Tests:**
  - Added backend unit tests 1–3 in `backend/src/modules/gate/gate-arrears.spec.ts`.
  - Added backend E2E tests 5–12 in `backend/test/gate-arrears-rule.e2e-spec.ts` (including the 30-day exact threshold edge + paying the 40-day invoice in full in test 7, and the unit owner `OWNERSHIP` vs occupant `OCCUPANCY` isolation in test 10).
  - Added frontend unit test 4 in `frontend/src/features/gate/gateSettingsRules.test.ts`.
  - Updated the 5 existing whole-section gate settings tests (`gate-privacy-settings.spec.ts`, `gate-log-retention.spec.ts`, `gate-privacy-settings.e2e-spec.ts`, `gate-log-retention.e2e-spec.ts`, `gateSettingsRules.test.ts`) to include the two new fields.

### Checks run
- `backend/`: `prettier --write` on touched files, `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (93 files, 515 tests passed), `npm run build`, `npm run test:e2e` (75 files, 591 tests passed).
- `frontend/`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (91 files passed), `npm run build`.
- No database migration was needed. `hodi_app/` and `mobile/` were not touched; nothing was committed or pushed.

### Fixed after review (Claude)

- **Test 6 failed about one run in nine.** It checked the whole `409` body for "40", but the
  body also carries `requestId`, a random UUID that often contains "40". With a correct build
  and a fixed `x-request-id: req-40-a`, the test failed ("expected ... not to contain '40'").
  It now checks only `error` (code and message); with the same request id it passes.
- **Mutation check** (14 mutants on `gate.service.ts`, `gate-settings.ts`, `gate-arrears.ts`;
  files restored and md5-verified). Killed, among others: dropping the resident's-own-tenancy
  filter, using all their tenancies, loading the organisation with `findFirst`, always using the
  default wording, not trimming or not limiting the message, a blank message not becoming
  `null`, and dropping the invoice status filter. Three survived, none of them a gap:
  - removing `unitId: chosenUnit.id` from the invoice query: each tenancy belongs to one unit,
    so the tenancy filter already limits invoices to that unit;
  - passing `true` instead of the real switch: the invoice list is empty when the switch is
    off, so the helper can't pause;
  - one of my mutants that didn't change behaviour (an extra empty-list check).
- **Checks:** backend Prettier, typecheck and lint pass; 515 unit tests; the whole e2e suite,
  75 files and 591 tests; frontend typecheck and lint; 883 frontend tests. The arrears e2e file
  was run again after the fix (4 of 4).

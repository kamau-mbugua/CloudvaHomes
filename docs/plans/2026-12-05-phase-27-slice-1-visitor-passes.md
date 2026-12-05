# Phase 27, slice 1: pre-registered visitor passes and the gate screen

The first slice. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §14 (Phase 27).
Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 1, and its Decisions).

- **Residents invite visitors.** A tenant or estate owner creates a pass in the web tenant
  portal. The visitor gets an SMS with a 6-digit code and a link to a pass page showing a QR
  code.
- **Guards check visitors in and out.** A new built-in Guard role uses a phone-sized gate
  screen in the web app. The guard types the code or scans the QR code, then records entry
  and exit.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No walk-ins, repeating passes,
   reports, CSV, photos or arrears rule; those are later slices. Ideas go in the Progress
   note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration, including the SQL that creates the
     `GUARD` role and adds the gate permissions to existing roles (A2);
   - how the 6-digit code is made, stored, looked up and kept unique per property (A3);
   - the exact checks and the conditioned update behind recording an entry (D3);
   - every rate limit, with its key, window and number;
   - the QR decoding library you'll add to the frontend, if any, with its licence and size;
   - the existing tests you will edit and why. None are expected.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - Organisations and properties that don't switch visitor passes on see nothing new.
   - Host organisations get no gate permissions and no Guard role.
   - API changes are additive. **Existing tests stay unedited.**
8. **Personal data.** Visitor names, phones and plates are only shown to the resident who
   made the pass, to staff with `gate:view` on that property, and to the guard at the gate.
   No ID numbers are stored. Every create, cancel, entry and exit is audited.

## Plan review changes (added at plan review)

1. **The miss limit must stop guessing, not just count it.** In the plan, `gate:miss` is hit
   only after the lookup returns `NOT_FOUND`. After 10 misses, wrong codes get `429` but a
   correct code still returns `VALID`, so guessing carries on with a yes/no answer.
   - Before the lookup, check the miss bucket **without counting**. Add a read-only method
     to `RateLimitService` (for example `isLimited(rule)`), with a unit test. If the budget
     is spent, refuse **every** check for that guard and property with `429`, correct codes
     included, until the window ends. After a `NOT_FOUND`, count the miss as planned.
   - E2E (test 10): after 10 misses, a valid code at the same property gets `429`.
2. **Every gate route gives `404` for a property that's out of scope or has passes off**:
   check, entry, exit and inside, not only entry. Exit loads the entry's pass and applies the
   same check.
3. **A resident can cancel or resend only passes they created** (`tenantId` matches).
   Another resident's pass on the same unit (an owner and a tenant, say) is `404`.
4. **A blank plate is stored as `null`.** Longer than 15 characters after trimming is `422`.
5. Everything else in the plan is approved as written:
   - the two migrations (the enum value committed before the Guard rows), the backfill SQL,
     and skipping organisations with any role named "guard";
   - `blindIndex` and `encrypt` with a context bound to the organisation and the property,
     and retrying on the unique violation;
   - the raw conditioned update for entry, which carries `orgId` because raw SQL skips the
     org-scope extension, and re-reading the pass for the `409` verdict;
   - the other rate limits and their numbers;
   - `jsqr` as a lazy fallback behind `BarcodeDetector`;
   - `visitorPassesEnabled` on the tenant session's units for the menu (the server's `409`
     stays the authority);
   - the guard's landing on `/gate`, and no edits to existing tests.

## What already exists (read it first; extend it, don't rebuild it)

- **Roles and permissions** (`roles/permissions.ts`, `roles/roles.service.ts`):
  - `PERMISSION_CATALOGUE` and `systemRoleDefaults(kind)` (`OWNER`, `MANAGER`, `ACCOUNTANT`,
    `CARETAKER`), created for each new organisation (`roles.service.ts` ~52);
  - `RENT_ONLY_KEY_SET` keeps permissions away from host organisations;
  - **the landlord/agency `ACCOUNTANT` gets every `:view` permission (`RENT_VIEW_ALL`)**,
    and `MANAGER` gets every rent permission minus a list;
  - `Role.systemKey` is the `SystemRoleKey` enum, unique per organisation, and
    `Role.name` is unique per organisation too;
  - the web mirrors the keys in `frontend/src/lib/auth/types.ts` (`systemKey`);
  - a safe, repeatable permission backfill:
    `prisma/migrations/20270109090000_work_order_approval_limits/migration.sql`.
- **Property scope:** `Membership.propertyIds` (empty means all), `propertyScope()` and
  `allowedPropertyIds()` (`portfolio/property-scope.ts`).
- **Residents and the tenant portal:** a resident is a `Tenant` with a tenancy of kind
  `OCCUPANCY` or `OWNERSHIP` and status `ACTIVE` or `NOTICE`. Tenant routes are
  `tenant/accounts/:id/...` (`tenant-portal.controller.ts`), run through
  `TenantPortalService.as(tenantId, fn)`. Web: `frontend/src/features/tenant/`
  (`tenantMenu.tsx`, `TenantPortal.tsx`).
- **Links without sign-in:** `WorkOrdersService.newToken` (`randomToken()`, a SHA-256 of
  the token and a `FieldCipher` copy with a context string), the public work-order
  controller and its `RateLimitService.hit(...)` rules, and the web `/w/:token` page.
- **Short links:** `notifications/short-links.service.ts` (`shorten()`, the `ShortLinkKind`
  union).
- **Organisation SMS:** `NotificationsService` methods such as
  `sendVendorJob(orgId, phone, text)` send from the organisation's SMS units. **Push and
  in-app** to a tenant's user: `notifyUser({ tenantId, ... })`.
- **QR codes in the web app:** `qrcode` (see `account/TwoFactorSection.tsx`).
- **Dates:** `@db.Date` in Africa/Nairobi, `todayInNairobi()`, `IsDateOnly`, `formatDateOnly`.
- **Arrears** (`Property.restrictAmenitiesAfterDays`, `unit-arrears.ts`) is **not used** in
  this slice.

## What to build

### A. Data, roles and the property switch

1. **`Property.visitorPassesEnabled Boolean @default(false)`.** Staff with
   `properties:update` switch it in the existing property edit (DTO, service, audit and web
   form: "Visitor passes at the gate").
2. **Gate permissions and the Guard role.**
   - New catalogue group "Gate" with `gate:view` ("See visitor passes and the gate log")
     and `gate:record` ("Check visitors in and out at the gate"). Both go in
     `RENT_ONLY_KEY_SET`.
   - Defaults: `OWNER` all; `MANAGER` both; `CARETAKER` both; **`ACCOUNTANT` neither**, so
     take `gate:view` out of the accountant's view-all.
   - New `SystemRoleKey` value `GUARD`, landlord and agency organisations only. The `Guard`
     role ("Checks visitors in and out at the gate. Nothing else.") has `properties:view`,
     `gate:view` and `gate:record` only. New organisations get it with the others.
   - Migration: create the `Guard` role for every existing landlord and agency organisation,
     and add `gate:view` and `gate:record` to their built-in `MANAGER` and `CARETAKER`
     roles. It must be safe to run twice. An organisation that already has a role named
     "Guard" keeps its own role and gets no built-in one, so **no code may assume every
     organisation has a `GUARD` role**. Custom roles aren't touched.
   - The web `systemKey` type gains `'GUARD'`. A guard who signs in lands on the gate
     screen.
3. **`VisitorPass`** (org-scoped, in `ORG_SCOPED_MODELS`):
   - `orgId`, `propertyId`, `unitId`, `tenantId` (the resident), `createdById` (user);
   - `visitorName`, `visitorPhone` (E.164, through the existing phone normaliser);
   - `validFrom`, `validTo` (`@db.Date`), `maxEntries` (1–10), `entriesUsed` (default 0);
   - the code: `codeHash` for lookup (a keyed hash, not plain SHA-256, because 6 digits are
     easy to brute-force from a plain hash) and `codeEnc` (`FieldCipher`) so the resident
     can see it again;
   - the QR token: `tokenHash` and `tokenEnc`, like work orders;
   - `status` `ACTIVE | CANCELLED`, `cancelledAt`, `cancelledById`, timestamps.
   - **A code is never reused at a property:** unique `(propertyId, codeHash)`. Make a new
     random code and retry on a unique violation (up to 5 times).
   - Whether a pass is upcoming, valid, used up or expired comes from the dates and
     `entriesUsed`, in one pure helper used by every view and the gate.
4. **`GateEvent`** (org-scoped): `orgId`, `propertyId`, `visitorPassId`, `kind`
   `ENTRY | EXIT`, `entryEventId` (an exit points to its entry; unique, so one exit per
   entry), `plate?` (trimmed, upper-case, at most 15 characters), `recordedById`, `at`.

### B. Residents (tenant portal)

1. **Routes** under `tenant/accounts/:id/visitor-passes`, through `TenantPortalService.as()`:
   - `GET` the resident's passes (newest first, paginated);
   - `POST` create: `unitId` (needed only when the resident has more than one eligible
     unit), `visitorName` (2–80), `visitorPhone`, `validFrom`, `validTo`, `maxEntries`
     (default 1);
   - `POST /:passId/cancel`, and `POST /:passId/resend` (texts the visitor again).
2. **Rules:**
   - the unit must have an `ACTIVE` or `NOTICE` tenancy of either kind for this resident,
     on a property with visitor passes on. Otherwise `409 VISITOR_PASSES_OFF` or `404`;
   - `validFrom` from today to 30 days ahead; `validTo` on or after `validFrom`, at most
     7 days later; `maxEntries` 1–10. `422` otherwise;
   - at most 10 new passes per resident per day, and 30 live passes per unit (`429` and
     `422`). Resend at most 3 times per pass;
   - only `ACTIVE` passes that haven't expired can be cancelled or resent.
3. **The visitor's SMS**, from the organisation's SMS units, through a new
   `NotificationsService` method:
   "<Resident first name> invited you to <Property>, <date or range>. Gate code 123456.
   Pass: <short link>. <Organisation name>". Keep it within 160 characters for common
   lengths, and never print `undefined`. A failed SMS doesn't undo the pass. The response
   says whether the text went.
4. **Notifying the resident:** when their visitor checks in, the resident gets an in-app and
   push notification ("<Visitor> arrived at <Property>"). No SMS.
5. **Web:** a "Visitors" page in the tenant portal, shown only when one of the resident's
   properties has passes on:
   - the list with each pass's state (upcoming, valid, used up, expired, cancelled) and
     entries used;
   - a create sheet, then cancel, resend, and copy the code and link;
   - the form rules and state labels live in a tested helper.

### C. The pass page (no sign-in)

1. `GET /public/visitor-passes/:token` and the web page `/v/:token`, rate-limited per address
   and per token.
2. While the pass is `ACTIVE` and not expired, it shows: the property name, the unit number,
   the visitor's name, the dates, entries left, the 6-digit code and a QR code. The QR code
   holds `KODIHQ-PASS:<token>`, drawn in the browser with `qrcode`.
3. Cancelled or expired: "This pass is no longer valid" and nothing else.
4. It never shows the resident's name or phone, or the visitor's phone.
5. A new `ShortLinkKind` value for the SMS link.

### D. The gate screen

1. **Who:** members with `gate:record`, on properties in their scope with visitor passes on.
   Another property's pass is `404`, the same as a wrong code.
2. **`POST /gate/check`** with `propertyId` and either `code` or `qrToken`. It returns the
   verdict (`VALID`, `NOT_YET`, `EXPIRED`, `USED_UP`, `CANCELLED`, `NOT_FOUND`) and, for a
   pass that exists, the visitor's name, the unit number, the resident's first name, the
   dates, entries used and allowed, and the visitor's phone masked to its last 3 digits.
   Checking doesn't use an entry.
3. **`POST /gate/passes/:id/entry`** with an optional `plate`. One update conditioned on
   `status = ACTIVE`, today within the dates and `entriesUsed < maxEntries` adds one entry.
   If nothing changes, `409` with the verdict as the code. It writes an `ENTRY` event and
   notifies the resident (B4).
4. **`POST /gate/events/:entryId/exit`** writes the `EXIT` for that entry. A second exit is
   `409 ALREADY_EXITED`.
5. **`GET /gate/inside?propertyId=`** lists entries with no exit, newest first, for the exit
   button.
6. **Rate limits:** checks per guard per minute, and `NOT_FOUND` results per guard per
   property per 10 minutes, so codes can't be guessed. `429` past either.
7. **Web** `/gate`, phone-sized:
   - pick the property if there's more than one (remembered on the device);
   - type the code, or scan the QR code with the camera. Scanning may use the browser's
     `BarcodeDetector` where it exists, with one small decoding library as the fallback.
     Typing always works;
   - a clear result card (green valid, red for everything else, with the reason), "Let in"
     with an optional plate, and the "Inside now" list with "Left" buttons.

### E. Staff

1. `GET /visitor-passes?propertyId=&status=` and `GET /gate-events?propertyId=&date=`
   (`gate:view`, property scope), and `POST /visitor-passes/:id/cancel` (`gate:record`).
2. **Web:** a "Visitors" page for staff with `gate:view`: passes per property, today's gate
   log with entries and exits, and cancel.

## Tests that must exist

**Unit**

1. The pass state helper: upcoming, valid on the first and last day, used up, expired,
   cancelled.
2. The create rules: date window, 7-day range, entries 1–10.
3. The code: always 6 digits with leading zeros kept; the keyed hash differs per property
   or organisation context and isn't a plain SHA-256.
4. The SMS text: single date and range, a long property name, no `undefined`.
5. `systemRoleDefaults`: landlord and agency get `GUARD` with only its three permissions;
   host gets no `GUARD` and no gate permissions; the accountant has no gate permissions.
6. Frontend helpers: the pass form rules, the state labels and the gate result card text.

**E2E** (new files, so existing tests stay unedited)

7. **Property switch and roles.** A new landlord organisation has a Guard role. A guard
   can't list tenants, invoices or maintenance (`403`). With passes off, a resident gets
   `409 VISITOR_PASSES_OFF`.
8. **Residents.**
   - A tenant and an estate owner (`OWNERSHIP`) can each create a pass for their own unit.
     Another unit, or a unit with no live tenancy, is refused.
   - The date rules and `maxEntries` give `422`. The 11th pass in a day gives `429`.
   - The visitor's SMS has the code and the link, and no `undefined`.
   - Cancel and resend work, and the 4th resend is refused.
9. **The pass page.** It shows the code and QR content while valid, and only "no longer
   valid" after cancelling. It never contains the resident's phone or the visitor's phone.
10. **The gate.**
    - Check by code and by QR token gives `VALID` without using an entry.
    - A pass for 2 entries lets in twice, then `409 USED_UP`.
    - Two entries at the same moment on a 1-entry pass: exactly one succeeds.
    - Not yet valid, expired and cancelled passes give their verdicts and can't enter.
    - Exit once; a second exit gives `409 ALREADY_EXITED`. "Inside now" lists only entries
      without an exit.
    - A guard on property A gets `404` for property B's pass, and a code from B is
      `NOT_FOUND` at A.
    - Too many `NOT_FOUND` checks give `429`.
    - The resident gets the "arrived" notification. Entry, exit, create and cancel are
      audited.
11. **Staff.** A property-scoped manager sees only their properties' passes and gate log.
    An accountant gets `403`.

## What the owner sees

- **Gated estates and apartments can switch on visitor passes** for each property.
- **Residents invite visitors from the portal.** The visitor gets a text with a gate code and
  a link to a QR pass.
- **A new Guard role** gets only a gate screen on their phone: check the code or QR, let the
  visitor in, and mark them out.
- **Staff see every pass and today's gate log** for their properties.

## Legal / Compliance

- **Visitor personal data** (name, phone, plate) under the Data Protection Act 2019: shown
  only to the resident, staff with `gate:view` and the guard. No ID numbers are stored.
  Legal to confirm whether the pass page needs a privacy notice link.
- **Nothing is deleted yet.** How long the gate log is kept waits for Legal (slice 4).

## Progress

### What was built

- **Schema & migrations (`20270113090000_visitor_passes_schema`, `20270113090100_visitor_passes_guard_role`)**:
  - Added `GUARD` to `SystemRoleKey`, `Property.visitorPassesEnabled` (`@default(false)`), `VisitorPassStatus` (`ACTIVE | CANCELLED`), `GateEventKind` (`ENTRY | EXIT`), `VisitorPass` (`visitor_passes`, unique `(propertyId, codeHash)` and `tokenHash`), and `GateEvent` (`gate_events`, unique `entryEventId`).
  - Added `VisitorPass` and `GateEvent` to `ORG_SCOPED_MODELS` (`org-scope.extension.ts`).
  - Second repeatable migration inserts the built-in `Guard` role (`properties:view`, `gate:view`, `gate:record`) for existing `LANDLORD`/`AGENCY` orgs without an existing `GUARD` system role or `"guard"` role name, and grants `gate:view` and `gate:record` to existing built-in `MANAGER` and `CARETAKER` roles of `LANDLORD`/`AGENCY` orgs.
- **Roles, property switch, SMS, short links, and rate limiting**:
  - Added `Gate` permission group (`gate:view`, `gate:record`) in `RENT_ONLY_KEY_SET`; excluded `gate:view` from `ACCOUNTANT`; added `GUARD` to `LANDLORD`/`AGENCY` `systemRoleDefaults` (omitted on `HOST`).
  - Wired `visitorPassesEnabled` through `PropertiesDto`, `PropertiesService` (audited), and `PropertySheet.tsx`.
  - Added `'visitor_pass'` to `ShortLinkKind` (`short-links.service.ts`) and `OrgSmsType` (`sms-types.ts`), plus `NotificationsService.sendVisitorPass`.
  - Added read-only `RateLimitService.isLimited` and `assertNotLimited` (+ unit test `rate-limit.service.spec.ts`).
- **Gate module (`backend/src/modules/gate/`) & tenant portal**:
  - Pure rules (`gate.rules.ts`): `passState`, `gateVerdict`, date/entries validation, blank-to-null plate normalization (`<= 15` chars), CSPRNG 6-digit code (`generateGateCode`), org+property-scoped `FieldCipher.blindIndex` & `encrypt`, phone masking, QR prefix parsing, and ≤160-char SMS builder.
  - Resident routes under `tenant/accounts/:id/visitor-passes` (via `TenantPortalService.as()`): list, create (occupancy & ownership tenancies, `409 VISITOR_PASSES_OFF`, 10/day resident cap, 30 live/unit cap, up to 5 code-collision retries, audited), cancel & resend (strictly matching `tenantId` → `404` otherwise, max 3 resends → `429 RESEND_LIMIT`).
  - Public pass route `GET /public/visitor-passes/:token`: per-IP (120/15m) & per-token (60/15m) rate limits; shows 6-digit code & `KODIHQ-PASS:<token>` while active & unexpired, only `"This pass is no longer valid"` once cancelled/expired, and never leaks resident/visitor phones.
  - Gate routes (`POST /gate/check`, `POST /gate/passes/:id/entry`, `POST /gate/events/:entryId/exit`, `GET /gate/inside`): every route enforces `propertyScope()` and `visitorPassesEnabled` (`404` otherwise); `check` checks per-guard limit (60/min) and read-only miss budget (`assertNotLimited`, 10 misses/10m) before lookup so a spent miss budget blocks even valid codes with `429`; `entry` uses a single raw conditioned `UPDATE` carrying `orgId`, writes `GateEvent` + audit, and sends in-app/push `"<Visitor> arrived at <Property>"`; `exit` enforces one exit per entry (`409 ALREADY_EXITED`).
  - Staff routes: `GET /visitor-passes`, `GET /gate-events` (`gate:view`), and `POST /visitor-passes/:id/cancel` (`gate:record`).
  - Added `visitorPassesEnabled` to `tenantOf[].units[]` in `SessionsService`.
- **Frontend**:
  - Added `jsqr` (Apache-2.0, lazy-loaded fallback behind `BarcodeDetector`).
  - Added `frontend/src/features/gate/` (`types.ts`, `rules.ts`, `rules.test.ts`, `VisitorPassPublicPage.tsx` at `/v/:token`, `GatePage.tsx` at `/gate`, `StaffVisitorsPage.tsx` at `/app/visitors`) and `frontend/src/features/tenant/TenantVisitorsPage.tsx` at `/tenant/visitors`.
  - Added `"Visitors"` under `Properties` in `ORG_NAV`, conditional `"Visitors"` in `tenantMenuFor` (only when a resident property has passes on), `'GUARD'` on `Role.systemKey`, and guard-only landing on `/gate` in `homeFor`.
- **Tests**:
  - Added `gate.rules.spec.ts` (7 tests), `gate-roles.spec.ts` (2 tests), `rate-limit.service.spec.ts` (1 test), `frontend/src/features/gate/rules.test.ts` (4 tests), and `backend/test/visitor-passes.e2e-spec.ts` (3 suites covering brief tests 7–11 and all 4 plan-review changes). Zero existing tests were edited.

### What wasn't built / suggestions

- **Out of scope for slice 1** (planned for later slices): walk-in visitors, repeating passes, gate reports/CSV export, visitor photos, and the arrears restriction rule.
- **Suggestion**: Show a privacy notice link on `/v/:token` once Legal confirms the wording.

### Verification checks run

- `backend`:
  - `npx prisma migrate deploy` (both `hodi_dev` and `hodi_test`) & `npx prisma generate` — passed.
  - `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
  - `npm run lint` (`oxlint --type-aware --deny-warnings src/ test/`) — 0 warnings, 0 errors.
  - `npm run typecheck` (`tsc --noEmit -p tsconfig.json`) — passed.
  - `npm test` — 87/87 test files, 482/482 unit tests passed.
  - `npm run build` — passed.
  - `npx vitest run --config ./vitest.config.e2e.ts` on `visitor-passes`, `tenant-portal`, `portfolio`, `stays-hosts`, and `planned-maintenance` — 5/5 files, 29/29 E2E tests passed.
- `frontend`:
  - `npm run typecheck` (`tsc -b`) — passed.
  - `npm run lint` (`oxlint --deny-warnings`) — 0 warnings, 0 errors.
  - `npm test` — 87/87 test files passed.
  - `npm run build` — passed (`jsQR` split into lazy chunk).

### Fixed after review (Claude)

Claude re-ran every check independently, including the full e2e suite, not just the 5 files
above. Then Claude read the build against the brief and the plan-review changes, and
mutation-tested it with 46 mutants against `visitor-passes.e2e-spec.ts` and the four unit
specs. The code matched, so no code changed. 38 were killed, including:
- the miss check before the lookup (plan-review change 1);
- every 404 for out-of-scope properties and properties with passes off (change 2);
- residents changing only their own passes (change 3);
- the blank plate (change 4);
- each condition in the entry update, the daily and resend limits, and the role defaults.

- **Two existing tests updated (a conflict in the brief, not a bug).** The brief said both
  that new organisations get the Guard role and that existing tests stay unedited. Those
  can't both hold, and the full e2e run caught it. Antigravity had only run 5 suites.
  - `access.e2e-spec.ts`: a new organisation now lists 5 roles, not 4.
  - `data-migrations.e2e-spec.ts`: the old maintenance backfill leaves the new `GUARD` role
    with no maintenance permissions (`GUARD: []`).
- **Test gaps, now covered** by a new test in `visitor-passes.e2e-spec.ts` (all these
  mutants survived before):
  - a QR pass from property B is `NOT_FOUND` at property A, even for someone who covers
    both. Dropping the property match on the QR lookup went unnoticed;
  - entry is `404` once the property switches passes off;
  - the 30-live-passes cap per unit, and a used-up pass not counting towards it;
  - a resident whose tenancy has ended can't create passes;
  - the pass page for an expired pass shows only "This pass is no longer valid";
  - staff scoped to one property can't cancel another property's pass.
- **Untested, no change:** retrying on a code collision. The code generator can't be
  stubbed from the e2e suite, and the unique index still refuses a duplicate.
- **Noted, no change:** every landlord and agency organisation now sees a Guard role in
  Roles, even without a gate. That follows the brief. Hiding it until a property switches
  passes on can come later if customers find it confusing.

After the fixes, all six gap mutants were run again and are killed.
`visitor-passes.e2e-spec.ts`: 4/4.

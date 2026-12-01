# Phase 16, slice 1: estate mode, unit owners and who pays

The first of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §3 (Phase
16). Plan: `docs/plans/2026-12-01-phase-16-plan.md`. Read the spike first, because it lists
every place this slice must change:
`docs/plans/2026-12-01-phase-16-spike-billing-owners.md`.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - for **every** place in the spike's leak table, and any other one you find, whether it
     takes `OCCUPYING` (occupancy only), takes both kinds, or rejects ownership, and why;
   - how the invoice run decides which charges go on the owner's invoice and which on the
     occupant's, for each `billTo`, with and without an occupant;
   - how an M-Pesa payment with a unit reference picks the person;
   - what an owner sees and can do in the tenant portal.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Nothing changes for anyone who doesn't use estate mode.**
   - Rental properties and short-stay hosts behave exactly as today.
   - Existing e2e suites pass **unedited**. If one seems to need an edit, stop and say why in
     your reply.
   - API changes are additive only, because the mobile app isn't changed in this slice.
8. **No ownership tenancy may ever count as someone living in a unit**, except in KodiHQ's
   own unit count (decision 4 below).

## Why

Management companies and residents' associations bill **unit owners** for service charges.
KodiHQ only bills tenants. Option 1 from the spike bills an owner through the existing
tenant billing: a `Tenant` record plus a standing tenancy of the new kind `OWNERSHIP`. Every
billing feature then works for owners unchanged. The cost is that every "someone lives here"
read has to ignore ownership tenancies. This slice makes that change everywhere and proves it
with an estate test suite. Funds, budgets and the owner view come in later slices.

## Owner's decisions (from the spike)

1. Option 1, with one shared `OCCUPYING` filter.
2. One current owner per unit. Joint owners share one billing record.
3. Owner-occupiers have two tenancies under the same `Tenant`: `OWNERSHIP` and a rent-free
   `OCCUPANCY`.
4. **KodiHQ pricing:** a unit counts once when anyone is billed for it.
   `PlatformBillingService.occupiedUnits` already counts distinct units with any current
   tenancy. Keep that, and add a comment saying it is on purpose.
5. Owners use the tenant portal. The landlord portal is unchanged.

## What already exists (use it, don't rebuild)

- **Tenancies:**
  - `TenanciesService` (`portfolio/tenancies/tenancies.service.ts`): `moveIn` (unit check at
    about line 271, then the "no overlap with the last tenancy" check), notice, move-out, rent
    changes, renew, lease document;
  - `CURRENT` (`units.service.ts:26`);
  - the partial unique index `tenancies_one_current_per_unit` (migration
    `20261027162943_portfolio`).
- **Billing:**
  - `InvoiceBuilder.monthly` (`billing/invoices/invoice-builder.ts`): the rent line, then
    every active charge of the property, with VARIABLE entries and METERED readings for the
    unit;
  - `InvoiceRunService` (`invoice-run.service.ts:71`, which tenancies are billed);
  - `invoice-issuer.ts`, late fees and reminders.
- **M-Pesa:** `InboundService` account matching (`mpesa/inbound.service.ts`: booking code,
  tenant code, invoice number, property code with unit number at about lines 280–297, then
  phone).
- **Portal:** `tenant-portal.service.ts`, `tenant-accounts.service.ts`,
  `tenancy-visibility.ts`, `payment-certificates.service.ts`.
- **Platform billing:** `platform-billing.service.ts` `occupiedUnits` / `billableUnits`.
- **Web:**
  - `frontend/src/features/portfolio/` (`PropertySheet.tsx`, `UnitDetailPage.tsx`,
    `UnitsTable.tsx`);
  - `features/billing/ChargesPage.tsx`;
  - `features/tenants/` (`TenantsPage.tsx`, `TenantDetailPage.tsx`, `TenancyTable.tsx`,
    `TenancyActions.tsx`);
  - the tenant portal pages.

## What to build

### A. Data (one migration, `20261229090000_estate_owners`)

- New enum `PropertyMode`: `RENTAL`, `ESTATE`, `SECTIONAL`. `Property.mode` defaults to
  `RENTAL`.
- New enum `TenancyKind`: `OCCUPANCY`, `OWNERSHIP`. `Tenancy.kind` defaults to `OCCUPANCY`, so
  every existing row is an occupancy.
- `Tenancy.quotaBps Int?`: the owner's share of the estate in basis points (1–10000),
  ownership only. Stored and shown in this slice; used for apportionment in slice 2.
- New enum `ChargeBillTo`: `OCCUPANT`, `OWNER`, `OCCUPANT_OR_OWNER`. `ChargeType.billTo`
  defaults to `OCCUPANT`, which is today's behaviour.
- **Indexes:**
  - recreate `tenancies_one_current_per_unit` with `AND "kind" = 'OCCUPANCY'`;
  - add `tenancies_one_owner_per_unit`: one `OWNERSHIP` tenancy per unit with status ACTIVE
    or NOTICE.

### B. The shared filter

- Export `OCCUPYING` (`{ kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } }`) and
  `OWNING` (the same with `OWNERSHIP`) next to `CURRENT`.
- **Every** read in the spike's leak table that means "someone lives here" uses `OCCUPYING`,
  including:
  - the two raw SQL queries (`properties.service.ts:216`; platform occupancy reports);
  - relational filters such as `tenancies: { some/none: … }`.
- Reads that mean "this person is billed" take both kinds:
  - the invoice run;
  - statements, arrears;
  - payment allocation, reminders and late fees;
  - `occupiedUnits`.
- In your reply, list each site and which way it goes.
- **Unbilled tenancies on the dashboard** stays occupancy only in this slice, because an owner
  with no owner charges is never billed. Note it in Progress for slice 2.

### C. Estate mode and owners

- **Property mode:**
  - `PATCH /properties/:id` accepts `mode` for landlord and agency organisations (`HOST` →
    422);
  - changing to `RENTAL` while the property has a current owner on any unit → 409
    `PROPERTY_HAS_OWNERS`;
  - audited.
- **Add an owner:** `POST /units/:id/owners` (`tenancies:create`).
  - Body: `{ tenantId? | tenant? (same shape as move-in's new tenant), startDate, billingDay?
    (default 1), quotaBps? }`.
  - Only on `ESTATE` or `SECTIONAL` properties (422 otherwise).
  - A second current owner on the unit → 409 `UNIT_HAS_OWNER`.
  - Creates an `OWNERSHIP` tenancy with `rentAmount` 0 and `depositHeld` 0. No move-in
    invoice, no deposit, no welcome SMS about rent, and no vacancy close.
  - Uses the unit lock (`lockUnit`) like move-in.
  - Creating a new tenant needs `tenants:create`, as in move-in.
  - Audited, with ids and quota only.
- **End ownership** (for example a sale): `POST /tenancies/:id/end-ownership { endDate }`
  (`tenancies:update`).
  - Sets `ENDED` with `endDate`; ownership tenancies only (409 otherwise).
  - The owner's unpaid invoices stay on their account.
  - A new owner can be added from the next day.
- **Edit quota:** `PATCH /tenancies/:id` accepts `quotaBps` on ownership tenancies only.
- **Owner-occupier:** `moveIn` on an owned unit works, because the index now covers occupancy
  only. When the incoming tenant is the unit's current owner, `rentAmount` 0 is allowed and
  the form defaults to 0.
- **Ownership-only rules:** these reject an `OWNERSHIP` tenancy with 409 `OWNERSHIP_TENANCY`,
  for staff and in the portal:
  - notice (and waive);
  - move-out;
  - rent changes;
  - renew;
  - lease document;
  - inspections;
  - deposit transactions and deposit settlement;
  - final bill.

  "Make tenant" for an applicant always creates a new occupancy, so on an owned unit it works
  like any move-in.

### D. Who pays (invoice run)

- `ChargeType.billTo` is set when creating or editing a charge type.
  - `OWNER` and `OCCUPANT_OR_OWNER` are only allowed on `ESTATE` or `SECTIONAL` properties
    (422 otherwise).
  - Charge CSV import takes an optional `billTo` column, default `OCCUPANT`.
- In `InvoiceBuilder.monthly`, for tenancy `t` on unit `u`:
  - **`OCCUPANCY`:** rent line as today, plus charges with `billTo` `OCCUPANT` or
    `OCCUPANT_OR_OWNER`.
  - **`OWNERSHIP`:** **no rent line**, plus charges with `billTo` `OWNER`. Also
    `OCCUPANT_OR_OWNER` charges, but only when `u` has no `OCCUPYING` tenancy on the owner's
    billing date. Never `OCCUPANT` charges.
  - VARIABLE entries and METERED readings follow the same rule, so each entry or reading is
    billed to exactly one person.
  - Put the routing in one pure helper with unit tests.
- **Zero rent line.** A `RENT` line of 0 is left out when the invoice has other lines (the
  owner-occupier's occupancy invoice). With no other lines, today's behaviour is unchanged.
- **Empty ownership invoice.** An ownership tenancy with no lines for the period gets no
  invoice; it is skipped, not issued at 0. Occupancy tenancies behave as today.
- Late fees, reminders, statements, receipts and allocation apply to owner invoices exactly
  as to tenant invoices.

### E. M-Pesa by unit reference

- A payment whose account is a property code and unit number goes to the unit's `OCCUPYING`
  tenancy's tenant if there is one, otherwise to its current owner.
- Tenant code, invoice number and phone matching are unchanged. An owner's own `T…` code
  reaches the owner.

### F. Screens (web)

- **Property sheet:** "Type" (Rental / Estate / Sectional title), for landlord and agency
  organisations.
- **Unit detail (estate properties):** an **Owner** card.
  - It shows the owner, start date and share %.
  - It has "Add owner" (an existing tenant or a new one), "Edit share" and "End ownership"
    (with a date and a confirm step).
  - The units table shows the owner's name on estate properties. Occupied or vacant still
    means occupancy.
- **Charges page:** a "Who pays" select on estate and sectional properties (Tenant, Owner,
  "Tenant, or the owner when empty"), and a column in the list.
- **Tenants:**
  - an "Owners" filter (people with a current ownership);
  - an "Owner" badge on ownership tenancies in tenancy tables;
  - no notice, move-out, rent change, deposit, inspection or lease actions on those rows.
- **Arrears report:** an "Owner" tag on rows for ownership invoices.
- **Tenant portal:**
  - ownership tenancies are labelled **Owner**;
  - their invoices, statements and payments show as today;
  - notice, inspections, lease, deposit and the payment certificate are hidden for them;
  - the payment certificate counts occupancy invoices only.
  - The full owner view is slice 4.

### Not in this slice

- Funds, budgets, apportionment, fund ledger, `Expense.fundId` (slice 2).
- Special levies (slice 3).
- Unit or fund statements, shared documents, owners as a broadcast audience, company owners,
  the arrears flag for amenities (slice 4).
- Mobile app changes. Owners' tenancies must not break the app: the new fields are additive,
  and ownership actions are rejected by the API.
- Anything for short-stay hosts.

## Tests that must exist

**Backend e2e: new `backend/test/estate-owners.e2e-spec.ts` with one estate fixture.**

The fixture is an agency (and a landlord-organisation variant where it matters) with one
`ESTATE` property, three units and one `RENTAL` property:
- unit E1: owned, nobody living there;
- unit E2: owned and let to a tenant;
- unit E3: owner-occupied, so the same `Tenant` has an ownership and a rent-0 occupancy.

1. **Owners:**
   - add an owner to E1 (new tenant) and E2 (existing tenant) with a quota;
   - add on the `RENTAL` property → 422;
   - a second current owner → 409;
   - end ownership, then add a new owner;
   - a `HOST` organisation setting `mode` → 422;
   - switching the estate to `RENTAL` with owners → 409.
2. **Moving in on an owned unit:**
   - a tenant moves into E2;
   - the owner moves into E3 at rent 0;
   - a second occupant on E2 → 409, as today.
3. **Who pays.** Charges are Service charge (`OWNER`), Water metered (`OCCUPANT_OR_OWNER`) and
   Garbage (`OCCUPANT`). After an invoice run:
   - **E1 owner:** service charge and water, no rent line, no garbage.
   - **E2 owner:** service charge only. **E2 tenant:** rent, water and garbage.
   - **E3:** the ownership invoice has service charge; the occupancy invoice has water and
     garbage and no KES 0 rent line.
   - Each meter reading is billed exactly once.
   - An owner on a property with only `OCCUPANT` charges gets no invoice.
   - `OWNER` on the rental property's charge → 422.
4. **Occupancy is never an owner.** With the fixture, E1 counts as **vacant** and E2 and E3
   as let in all of these:
   - the units list and its vacant filter;
   - the property occupancy figures;
   - the dashboard and its action items (move-outs, notices, leases expiring, deposits,
     unbilled);
   - the occupancy report;
   - the vacancy report (`vacantNow`, `daysVacant`);
   - platform occupancy reports.

   Also:
   - publishing a vacancy on E1 is allowed;
   - E1's owner isn't in the tenants list's current filter, and is in the owners filter;
   - "message all tenants" doesn't reach E1's owner.
5. **Ownership-only rules:** on an ownership tenancy, each of these gives 409
   `OWNERSHIP_TENANCY`: notice, move-out, rent change, renew, lease document, inspection,
   deposit and final bill. "Make tenant" for an applicant on E1 creates an occupancy beside
   the owner.
6. **M-Pesa:**
   - the unit reference for E2 → the tenant;
   - for E1 → the owner;
   - the owner's tenant code → the owner;
   - phone matching unchanged.
7. **Owners are billed like tenants:**
   - an overdue owner invoice gets a reminder and a late fee as configured;
   - it appears in arrears tagged as owner;
   - a payment allocates and the statement shows it.
8. **KodiHQ unit count:** `occupiedUnits` counts E1, E2 and E3 once each (3), plus the rental
   property's let units.
9. **Portal:**
   - E1's owner signs in and sees the unit labelled Owner, the invoices, and can pay;
   - notice on the ownership tenancy → 409;
   - the payment certificate leaves out ownership invoices.
10. **Nothing else changed:** every existing e2e suite passes unedited, including the rental,
    billing, M-Pesa, reports, portal and stays suites.

**Backend unit:**

11. The `billTo` routing helper (each kind, with and without an occupant, VARIABLE and
    METERED), the zero-rent-line rule, and the unit-reference picker.

**Web:**

12. The helpers: the "Who pays" labels, the owner badge, and the share % display and check
    (1–100%).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- A property can be set to **Estate** or **Sectional title**. Its units can then have an
  owner, who is billed through the same accounts, paybill codes, reminders and late fees as
  tenants.
- Each charge says **who pays**: the tenant, the owner, or the tenant with the owner paying
  when the unit is empty. A unit with both is never billed twice.
- Owners sign in to the tenant portal and see their units marked **Owner**.
- A unit counts once in KodiHQ's own monthly bill when anyone is billed for it.
- Budgets, funds and fund statements come in slices 2 and 4.

## Progress

### Built

- **Schema & migration (`20261229090000_estate_owners`):**
  - Added `PropertyMode` (`RENTAL`, `ESTATE`, `SECTIONAL`) on `Property.mode` (default `RENTAL`), `TenancyKind` (`OCCUPANCY`, `OWNERSHIP`) on `Tenancy.kind` (default `OCCUPANCY`) plus `Tenancy.quotaBps` (`CHECK ("quotaBps" IS NULL OR ("quotaBps" >= 1 AND "quotaBps" <= 10000))`), and `ChargeBillTo` (`OCCUPANT`, `OWNER`, `OCCUPANT_OR_OWNER`) on `ChargeType.billTo` (default `OCCUPANT`).
  - Recreated `tenancies_one_current_per_unit` with `AND "kind" = 'OCCUPANCY'` and added `tenancies_one_owner_per_unit` (`AND "kind" = 'OWNERSHIP'`).
- **Shared occupancy/ownership filters & leak-table sweep:**
  - Exported `OCCUPYING`, `OWNING`, and `ownershipTenancyError` from `units.service.ts`.
  - Updated every "someone lives here" query (including raw SQL in `properties.service.ts` and `platform-reports.service.ts`, relational filters in `units`, `tenants`, `tenancies`, `vacancies`, `maintenance`, `task-pushes`, `reports`, `sessions`, `broadcasts`, `tenant-accounts`, `tenant-portal`, and `payment-certificates`) to `OCCUPYING` / `kind: 'OCCUPANCY'`.
  - Kept `PlatformBillingService.occupiedUnits` counting distinct units across both tenancy kinds on purpose, with an explicit explanatory comment.
- **Estate mode, unit owners, and ownership guards:**
  - `POST /properties` and `PATCH /properties/:id` accept `mode` for `LANDLORD` and `AGENCY` organisations (`HOST` → `422`), guarded when switching back to `RENTAL` by `409 PROPERTY_HAS_OWNERS` and `409 PROPERTY_HAS_OWNER_CHARGES`, and audited.
  - Added `POST /units/:id/owners` (`tenancies:create`, `tenants:create` when registering a new person, `lockUnit`, `409 UNIT_HAS_OWNER`, `422` on `RENTAL`, audited with IDs and quota only), `POST /tenancies/:id/end-ownership` (`tenancies:update`), and `quotaBps` support on `PATCH /tenancies/:id` for `OWNERSHIP` tenancies.
  - Supported owner-occupiers in `moveIn` (`rentAmount` defaults to `0` and `issueMoveInInvoice` defaults to `false` when the incoming tenant is the unit's current owner).
  - Enforced `409 OWNERSHIP_TENANCY` across notice/withdraw/waive, move-out, rent changes, lease renewal, lease PDF/document, inspections, deposit transactions/settlements, move-in invoice, and final bill (staff and portal).
- **Charge routing (`billTo`) & M-Pesa unit reference:**
  - Added `billTo` on `POST /charge-types` and `PATCH /charge-types/:id` (`422` for `OWNER` / `OCCUPANT_OR_OWNER` on `RENTAL` properties) and optional `billTo` column in charge CSV import.
  - Added pure routing helpers in `owner-billing.ts` (`chargeAppliesToTenancy`, `isDatedOnOrBeforeStart`, `shouldIncludeRentLine`, `shouldSkipMonthlyInvoice`, `pickUnitReferenceTenant`), keeping the changeover cutoff for `METERED` readings and `VARIABLE` entries on `OWNERSHIP` handovers too, omitting `KES 0` rent lines when other lines exist, and skipping empty `OWNERSHIP` monthly invoices.
  - Updated `InboundService` `{propertyCode}-{unitNumber}` matching to pick the unit's `OCCUPYING` tenant first and fall back to its current `OWNING` owner.
- **Web screens & tenant portal:**
  - Property sheet & property detail show "Type" (`Rental` / `Estate` / `Sectional title`).
  - Unit detail renders `OwnerCard` on estate/sectional properties (Add owner, Edit share, End ownership with date + confirm step); `UnitsTable` shows the Owner column on estate/sectional properties; `MoveInSheet` defaults rent to `0` and unticks move-in invoice when moving the unit's owner in.
  - Charges page shows "Who pays" select and column on estate/sectional properties; Tenants page adds the "Owners" filter and `Owner` status badge, hides deposit panels and occupancy row actions on `OWNERSHIP` tenancies; Arrears report tags rows carrying ownership invoices with `Owner`.
  - Tenant portal labels `OWNERSHIP` tenancies `Owner`, displays and pays their invoices/statements as today, and hides notice, inspections, lease documents, deposit cards/statements, maintenance reporting (when the user has no `OCCUPANCY` tenancy), and payment history certificates for ownerships.
- **Tests:**
  - `backend/src/modules/billing/invoices/owner-billing.spec.ts` (unit tests for `billTo` routing across all charge/tenancy kinds with/without occupant, changeover cutoff, zero-rent-line rule, empty ownership skip, and unit-reference picker).
  - `frontend/src/features/portfolio/estate.test.ts` and `frontend/src/features/tenants/actionLayout.test.ts` (unit tests for "Who pays" labels, `Owner` badge, share % display & 0.01%–100% validation, and ownership action layout).
  - `backend/test/estate-owners.e2e-spec.ts` (9 end-to-end tests covering all brief scenarios plus handover-day reading/entry exclusion and `409 PROPERTY_HAS_OWNER_CHARGES`).

### Not built / deferred notes for later slices

- Funds, budgets, quota apportionment, fund ledger, and `Expense.fundId` (slice 2).
- **Dashboard unbilled tenancies (`INVOICE_RUN_PENDING`):** kept `OCCUPYING`-only in slice 1 because an owner on a property with no owner-billed charges legitimately receives no monthly invoice; revisit in slice 2 once estate fund budgets/charges are in place.
- **Maintenance requests by non-resident owners:** `POST /tenant/accounts/:id/requests` and the portal's "Report an issue" button remain restricted to active `OCCUPANCY` tenancies (`409 NO_ACTIVE_TENANCY` for owner-only accounts); revisit in slice 4's dedicated owner view if non-resident owners should raise common-area or vacant-unit tickets.
- Mobile app UI changes (API changes are strictly additive; ownership-inapplicable actions return `409 OWNERSHIP_TENANCY`).

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- `cd backend && npx tsc --noEmit` — passed.
- `cd backend && npm run lint` — passed (`0 warnings, 0 errors` across 432 files).
- `cd backend && npm run test` — passed (`70 test files, 372 tests`).
- `cd backend && npm run test:e2e` — passed (`52 test files, 405 tests`; all 51 existing e2e suites passed completely unedited alongside `estate-owners.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test && npm run build` — passed (`0 warnings, 0 errors`, `74 test files, 791 tests`, production bundle built).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — passed (`201 files formatted (0 changed)`, `0 analysis issues`, `330 tests`).

### Fixed after review (Claude)

1. **Variable charges for ordinary tenants changed.** The builder skipped a VARIABLE entry
   whose `updatedAt` was on or before the tenancy's start day, for **both** kinds. Before this
   slice only meter readings had that rule. So a rental tenant who moved in after the month's
   amount was keyed in (or after it was last edited) was no longer billed for it, which breaks
   rule 7. My go-ahead message asked for the rule on variable entries, and that was wrong:
   an entry is the amount for a period and has no date of its own (`updatedAt` moves on every
   edit). Variable entries are back to today's behaviour for both kinds: whoever is billed for
   the period pays them. The meter-reading cut-off stays for both kinds, so a buyer is still
   not billed the seller's handover reading.
   - Test 3 now expects the buyer to pay the sale month's generator-fuel entry, and still not
     the handover reading.
   - New e2e test 11: a rental tenant moving in on the 5th is billed the month's garbage entry
     keyed in on the 3rd. With the old rule it failed, because the line was missing.

Also noted, not changed:

- **Sale month.** On a sale, the seller's last meter reading (taken on the handover day) is
  billed to no one: the seller's ownership has ended and the buyer starts the next day. There
  is no final bill for ownerships. Staff can raise an ad hoc invoice for now. A closing bill
  on sale belongs in slice 2.
- **Rent on estate units in agencies.** Rent collected from a tenant on an estate unit is
  credited to the property's landlord (the residents' association or developer), and counted
  under that landlord in the rental income tax report. It should go to the unit's owner if
  agencies let estate units for their owners. To decide when planning slice 2.
- **Mobile.** The mobile staff app shows the new tenant status as the plain word "OWNER". It
  doesn't crash.

Checks after the fix: backend (Prettier, `tsc`, lint, 70 unit files with 374 tests, 52 e2e
files with 406 tests), frontend (`tsc -b`, lint, 74 files with 791 tests) and mobile (format,
analyze, 330 tests) all pass. No existing test file was edited.

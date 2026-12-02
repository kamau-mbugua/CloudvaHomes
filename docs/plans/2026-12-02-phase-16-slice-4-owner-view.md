# Phase 16, slice 4: the owner view, shared documents, company owners and the arrears flag

The last of four slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §3 (Phase
16). Plan: `docs/plans/2026-12-01-phase-16-plan.md`.

Slices 1 to 3 are done:
- `docs/plans/2026-12-01-phase-16-slice-1-estate-owners.md` (estate mode, ownership
  tenancies, `ChargeType.billTo`, `OCCUPYING` and `OWNING`, the "Owner" label in the portal);
- `docs/plans/2026-12-01-phase-16-slice-2-funds-budgets.md` (funds, budgets, the fund ledger
  and fund statements);
- `docs/plans/2026-12-01-phase-16-slice-3-special-levies.md` (special levies).

Read all three "Fixed after review" sections. Slice 3's fix 3 matters here: owners' names go
only to callers who may see tenants.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - what an owner sees in the portal that they don't see today, and what they must never
     see (other owners' names, units or amounts);
   - how a unit statement is built from the account's invoices, credit notes and payments;
   - who can read a shared document, and how the file is served;
   - which screens and PDFs show the company name.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Nothing changes for anyone who doesn't use these features.**
   - Rental properties, estates without documents and short-stay hosts behave exactly as
     today. A tenant with no company name reads exactly as today everywhere.
   - Existing e2e suites pass **unedited**.
   - API changes are additive only. New fields are optional or have defaults.
8. **Owners see their own money and the estate's shared money, nothing about other owners.**
   - Fund statements for owners show contributions as monthly totals, never per unit or per
     invoice.
   - A unit statement shows only that unit's invoices and the payments applied to them.

## Why

Owners pay service charges and levies but today can only see their own invoices and an
account-wide statement. They want to know what each unit owes (a seller's lawyer asks for
this), what the estate collected and spent, and to read the AGM minutes and audited
accounts. Management companies are often billed through a company, so owners need a company
name. Phase 27 (visitor passes) will need to know which units are in arrears, off by
default.

## What already exists (use it, don't rebuild)

- **Portal:**
  - `tenant-portal.service.ts`: `as(tenantId, fn)` runs as the account's organisation with a
    fixed permission set; `overview` lists tenancies with `kind` and `quotaBps`.
  - `tenancy-visibility.ts`: ended tenancies stay read-only for 12 months, then are archived
    (unless money is owed).
  - Web: `features/tenant/` (`TenantMorePages.tsx` "Documents" shows an "Owner" card for
    ownership tenancies; `scope.ts` labels homes "(Owner)"; `useHomeScope` picks one home or
    all).
- **Account statement:** `AccountsService.statement` and `forStatementPdf`
  (`payments/accounts.service.ts`), `renderStatementPdf` (`payments/pdfs.ts`), and the
  `buildStatement` running-balance helper.
- **Allocations:** `PaymentAllocation` links a payment to the invoices it paid.
- **Fund statements:** `FundsService.statement` (`funds/funds.service.ts`): opening balance,
  entries with running balance, totals, closing balance. Contribution entries carry the invoice
  and unit; expense entries carry the expense name.
- **Owners:** `OWNING` (`portfolio/units/units.service.ts`), the current ownership tenancy of a
  unit.
- **Files:** `UploadsService` (`files/uploads.service.ts`): `create`, `attach`, `content`,
  `canRead`, `UPLOAD_PERMS`, `sendFile`, and the daily clean-up of unattached uploads. The portal
  already serves a lease document through `TenantPortalService.leaseDocument`.
- **Broadcasts:** `BroadcastsService` (`tenant-portal/broadcasts.service.ts`): recipients are
  the current occupants of the chosen properties; `process` re-reads recipients at send time.
- **Overdue:** `homeStatus` (`tenant-portal/home-status.ts`) and the reports' overdue logic.
- **Permissions:** `properties:view`, `properties:update`, `tenants:view`, `tenancies:view`,
  `invoices:view`, `charges:view`, `messages:send`. **No new permission keys.**

## What to build

### A. Data (one migration, `20270101090000_owner_view`)

- **`Tenant.companyName String?`** (2–120 when set).
- **New enum `EstateDocumentCategory`:** `AGM_MINUTES`, `ACCOUNTS`, `RULES`, `NOTICE`,
  `OTHER`.
- **New `EstateDocument`**, org-scoped: `id`, `orgId`, `propertyId`, `title` (2–120),
  `category`, `uploadId` (unique), `createdById`, timestamps. Only on `ESTATE` or `SECTIONAL`
  properties.
- **New `UploadPurpose` value `ESTATE_DOCUMENT`** (PDF or photo, up to 10 MB), uploaded with
  `properties:update` and read by staff with `properties:view`.
- **`Broadcast.audience`**, a new enum `BroadcastAudience` (`OCCUPANTS`, `OWNERS`,
  `EVERYONE`), default `OCCUPANTS`.
- **`Property.restrictAmenitiesAfterDays Int?`** (null means off; 1–365 when set).
- Add `EstateDocument` to `ORG_SCOPED_MODELS`.

### B. Unit statement

- **One builder** used by staff and the portal: a statement for one tenancy.
  - Lines: that tenancy's invoices (not void), credit notes on them, and each payment's
    allocations to them (dated by the payment's received date, one line per payment with the
    sum of its allocations to this tenancy's invoices; reversals likewise).
  - Same shape and running balance as the account statement (`buildStatement`), plus the
    unit and property. Credit and deposit stay on the account statement only.
  - The balance equals what is owed on that tenancy's invoices.
- **Staff:** `GET /tenancies/:id/statement?from=&to=` and `.../statement/pdf`
  (`tenancies:view` **and** `invoices:view`, property-scoped). Works for any tenancy kind.
- **Portal:** `GET /tenant/accounts/:id/tenancies/:tenancyId/statement` and `.../pdf`, under
  the existing visibility rules (archived → 404 `TENANCY_ARCHIVED`).
- The PDF reuses `renderStatementPdf`'s layout with "Unit statement — {property} {unit}" as
  the title.

### C. Fund statements for owners

- **Portal:** `GET /tenant/accounts/:id/funds` lists the funds of every property where the
  account **currently** owns a unit (`OWNING`): name, kind, status, current balance.
- `GET /tenant/accounts/:id/funds/:fundId/statement?from=&to=` and `.../pdf`. The default
  period is 1 January of this year to today, at most 24 months. 404 unless the account
  currently owns a unit on that fund's property.
- **What an owner sees:**
  - opening and closing balance and the totals, as on the staff statement;
  - contributions as **one line per calendar month** ("Owner contributions — March 2027"),
    reversals netted into their month;
  - expenses itemised: date, the expense's name or memo, amount;
  - adjustments itemised with their memo;
  - **never** unit numbers, invoice numbers, payment numbers or owners' names.
- Build it from `FundsService.statement`'s data in a separate, pure owner-view function, so
  the staff statement is unchanged.

### D. Shared documents

- **Staff:** `GET /estate-documents?propertyId=` (`properties:view`), `POST /estate-documents`
  `{ propertyId, title, category, uploadId }` and `DELETE /estate-documents/:id`
  (`properties:update`), all property-scoped.
  - A rental property → 422; a host → 409.
  - The upload must be an unattached `ESTATE_DOCUMENT` (`UploadsService.attach`).
  - Deleting removes the row; the file follows the usual clean-up.
  - Audited: `estate_document.create`, `.delete`.
- **Portal:** `GET /tenant/accounts/:id/documents` lists the documents of every property where
  the account **currently** owns a unit (title, category, property, date, size, type), and
  `GET .../documents/:documentId/file` streams it with `sendFile`.
  - A former owner, an occupant who isn't an owner, or another organisation's owner gets 404.
- Staff can read the file through the existing `GET /uploads/:id` (`canRead` allows
  `properties:view`).

### E. Owners as a broadcast audience

- `audience` on the broadcast preview and create bodies (optional, default `OCCUPANTS`).
  - `OWNERS`: the current owner of each unit on the chosen properties (`OWNING`).
  - `EVERYONE`: occupants and owners, each person once (an owner-occupier gets one message).
  - `OWNERS` or `EVERYONE` with no `ESTATE` or `SECTIONAL` property chosen → 422.
- `process` sends to the stored audience. The list and detail show it.

### F. Company owners

- `companyName` on tenant create and update (`tenants:create` and `tenants:update`, as today)
  and in every tenant response.
- **One helper** `partyName({ firstName, lastName, companyName })`: the company name when set,
  else "First Last". A second helper gives "Company Ltd (Jane Doe)" for places with room.
- **Show the company name** in:
  - the invoice PDF, receipt PDF, account statement PDF and unit statement PDF ("Billed
    to": company, then "Attn: First Last");
  - the web tenants list and tenant detail header, the estate's owners list, and the levy
    detail's owner column;
  - the portal's account name (`mine`) and profile page.
- Tenant search matches the company name too.
- SMS and email greetings keep the first name. Everything else is unchanged (named in the
  Progress note).

### G. The arrears flag for phase 27

- `restrictAmenitiesAfterDays` is set on the property sheet for `ESTATE` and `SECTIONAL`
  properties only (a rental → 422), under "Arrears", default off.
- A pure helper `unitArrears(invoices, today, days)` returns the overdue amount, the age in
  days of the oldest overdue invoice, and `restricted` (true when the flag is on and that age
  is more than `days`). It uses the unit's current owner's invoices on that unit (ownership
  tenancy) and its occupant's invoices on that unit (occupancy tenancy).
- `UnitsService.arrearsFlags(propertyId)` returns it for every unit. It is **only** shown to
  staff with `invoices:view`: a badge "Over N days in arrears" on the estate's owners list
  when the flag is on. Nothing is restricted yet; phase 27 will read it.
- Never shown to owners, occupants, guards or in any SMS. **The setting's wording goes to
  Legal before it ships** (see Notes for the owner).

### H. Screens (web)

- **Portal:**
  - "Statement": when one home is chosen and it's an ownership, a "This unit" / "My account"
    switch; "This unit" shows the unit statement and its PDF.
  - "Documents": the owner card gains the estate's shared documents (title, category, date,
    open) and a "Fund statements" link.
  - A **"Fund statements"** page (in the menu only for accounts that currently own a unit):
    funds list, period picker, the statement and its PDF.
- **Staff:**
  - Owner's tenancy page: "Unit statement" with PDF.
  - Property page of an estate: a **"Documents"** tab (list, upload with title and category,
    delete with confirmation).
  - Broadcast sheet: "Send to" (Occupants, Owners, Everyone), shown when a chosen property
    is an estate.
  - Tenant form: "Company (optional)".
  - Property sheet: the arrears setting.
- Pure helpers with tests: the owner fund-statement grouping (if done on the web), the
  audience labels, `partyName`, and the document category labels.

### Not in this slice

- Mobile app changes (owners keep the slice 1 view in the app).
- Restricting anything for units in arrears (phase 27).
- Notifying owners when a document is added (staff can send a broadcast).
- Per-owner document visibility, document versions, and documents for occupants.
- Clearance letters, voting and AGM tools.

## Tests that must exist

**Backend e2e: new `backend/test/owner-view.e2e-spec.ts`.**

Reuse the slice 2 fixture shape: an estate with four units, an owner on every unit, one
owner-occupier, an occupant on another unit, a fund with contributions from at least two
units, an expense and an adjustment.

1. **Unit statement:** an owner with two units gets one statement per unit whose balance
   equals that unit's owed invoices; a payment split across both units shows on each with
   only its share; the staff and portal versions match; PDFs are served.
2. **Unit statement access:** another account's tenancy → 404; an archived ownership → 404
   `TENANCY_ARCHIVED`; staff without `invoices:view` → 403; staff limited to another property
   → 404.
3. **Owner fund statement:** monthly contribution lines whose sum matches the staff
   statement's contributions; expenses and adjustments itemised; opening and closing balances
   match the staff statement; the response contains no unit number, invoice number or other
   owner's name (assert on the serialised JSON).
4. **Fund access:** an occupant who isn't an owner, a former owner, and an owner from another
   estate → 404; a period over 24 months → 422.
5. **Documents:** staff upload, list and delete; rental → 422; host → 409; an upload of
   another purpose → 422; a current owner lists and downloads; an occupant, a former owner and
   another organisation's owner → 404; staff without `properties:update` → 403 on create.
6. **Broadcast audiences:** `OWNERS` reaches only owners, `EVERYONE` reaches each person once
   (the owner-occupier once), `OCCUPANTS` is unchanged, and `OWNERS` on a rental-only target →
   422.
7. **Company name:** set on an owner, it is in the data the invoice, receipt and statement
   PDFs are drawn from (the PDFs are compressed, so assert on the renderer's input, not the
   bytes, and that each PDF endpoint answers 200), in the tenants list, and search finds it; a
   tenant without one reads as before.
8. **Arrears flag:** off by default and nothing is flagged; with 30 days, a unit whose oldest
   overdue invoice is 31 days old is flagged and one at 30 days isn't; a rental property →
   422; staff without `invoices:view` don't get the flags.
9. **Nothing else changed:** every existing e2e suite passes unedited.

**Backend unit:**

10. The owner fund-statement grouping (months, reversals netted, nothing identifying),
    `unitArrears`, `partyName`, and the unit-statement payment lines (a payment split across
    two tenancies).

**Web:**

11. The helpers: audience labels, `partyName`, document category labels, and the menu rule
    (fund statements only for current owners).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Owners see a statement per unit, the estate's fund statements (contributions as monthly
  totals, spending itemised) and the documents staff share with all owners.
- Staff can send notices to owners, occupants or everyone on an estate.
- A tenant or owner can carry a company name, shown on invoices, receipts and statements.
- **Legal / Compliance:**
  - the wording of the "restrict amenities for units in arrears" setting (the spec asks for a
    sensitive-wording review before phase 27 uses it);
  - shared documents such as AGM minutes may name people; they are visible to every current
    owner of the estate.

## Progress

### Built

- **Schema, migration & org scope:**
  - Added `Property.restrictAmenitiesAfterDays Int?` (with a SQL `CHECK` constraint `1..365`), `Tenant.companyName String?`, `UploadPurpose.ESTATE_DOCUMENT`, `BroadcastAudience` (`OCCUPANTS | OWNERS | EVERYONE`, default `OCCUPANTS` on `Broadcast.audience`), `EstateDocumentCategory` (`AGM_MINUTES | ACCOUNTS | RULES | NOTICE | OTHER`), and `EstateDocument` (`estate_documents`) in `backend/prisma/schema.prisma` and `backend/prisma/migrations/20270101090000_owner_view/migration.sql`.
  - Registered `'EstateDocument'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Per-unit statements (staff & portal):**
  - Added `buildUnitPaymentEntries` (`backend/src/modules/payments/statement.ts`), `AccountsService.unitStatement` and `AccountsService.forUnitStatementPdf` (`backend/src/modules/payments/accounts.service.ts`), `renderUnitStatementPdf` (`backend/src/modules/payments/pdfs.ts`), staff routes `GET /tenancies/:id/statement` and `GET /tenancies/:id/statement/pdf` (`@RequirePermission('tenancies:view', 'invoices:view')` + property scope), and portal routes `GET /tenant/accounts/:id/tenancies/:tenancyId/statement` and `.../pdf` (enforcing account ownership and `404 TENANCY_ARCHIVED` when archived).
- **Owner fund statements (portal):**
  - Added `toOwnerFundStatement` and `assertFundStatementWindow` (`backend/src/modules/funds/owner-fund-statement.ts`), `renderOwnerFundStatementPdf` (`backend/src/modules/funds/owner-fund-statement-pdf.ts`), and portal routes `GET /tenant/accounts/:id/funds`, `GET /tenant/accounts/:id/funds/:fundId/statement`, and `.../statement/pdf`.
  - Current ownership (`OWNERSHIP` in `ACTIVE | NOTICE`) on the fund's property is required (`404` for pure occupants, former owners, and owners of other estates; `422` for windows > 24 months). Contributions are grouped into one `"Owner contributions — {Month Year}"` line per calendar month (preserving negative months when reversals outweigh receipts), expenses and adjustments remain itemised, opening/closing balances and totals reconcile identically with `FundsService.statement`, and no unit numbers, invoice numbers, payment numbers, or owner names appear in the response or PDF.
- **Shared estate documents (staff & portal):**
  - Added `ESTATE_DOCUMENT` upload handling (`properties:update` to upload, `properties:view` + property scope to read, `UploadsService.estateDocumentFile`), `EstateDocumentsService` / `EstateDocumentsController` (`GET /estate-documents`, `POST /estate-documents`, `DELETE /estate-documents/:id` with upload detachment for cleanup and audit logging; `409` on `HOST`, `422` on `RENTAL` or wrong upload purpose), and portal routes `GET /tenant/accounts/:id/documents` and `GET /tenant/accounts/:id/documents/:documentId/file` (served only to current owners of the document's property).
- **Broadcast audiences:**
  - Extended `PreviewBroadcastDto`, `CreateBroadcastDto`, `broadcastRecipients` (`backend/src/modules/tenant-portal/broadcast-rules.ts`), and `BroadcastsService` with `audience: 'OCCUPANTS' | 'OWNERS' | 'EVERYONE'` (default `OCCUPANTS`), deduplicating recipients by `tenantId` so owner-occupiers and multi-unit owners receive a single message, and rejecting `OWNERS` / `EVERYONE` with `422` when every chosen property is `RENTAL`. Preserved `/broadcasts/preview`'s `{ recipients, withEmail, withPortal }` shape so existing callers and tests see no change.
- **Company owners (`companyName`) & PDF headers:**
  - Added `partyName`, `partyNameWithContact`, and `cleanCompanyName` (`backend/src/modules/portfolio/party-name.ts`), wired `companyName` through tenant create/update/list/detail/search, tenancy/unit/levy owner projections (still gated behind `tenants:view` on levies), `SessionsService` (`tenantOf`), `TenantPortalService.mine` / `overview`, and all four billing/payment PDFs (`renderInvoicePdf`, `renderReceiptPdf`, `renderStatementPdf`, `renderUnitStatementPdf`).
  - When `companyName` is unset (`null`), all four PDFs render identically to before; `"Billed to: {company} ({code})"` (or `${company} (${code})`) and `"Attn: {First Last}"` appear only when `companyName` is set.
  - **Unchanged for `companyName` (by design per §F):** SMS and email greetings (continue using `firstName`), lease agreement PDFs and inspection reports (for occupancy tenancies), payment history certificates, M-Pesa STK / C2B display strings, audit actor names, and mobile app screens.
- **Arrears flag (`restrictAmenitiesAfterDays`):**
  - Added `restrictAmenitiesAfterDays` (`1..365 | null`, `422` on `RENTAL`, cleared if switched to `RENTAL`) on `PropertiesService`, pure helper `unitArrears` (`backend/src/modules/portfolio/units/unit-arrears.ts`), and `UnitsService.arrearsFlags(propertyId)`, attached to estate/sectional units only for staff callers holding both `units:view` and `invoices:view`. Nothing is restricted yet (phase 27 will consume this flag).
- **Web screens & helpers:**
  - Portal: `"This unit"` / `"My account"` statement toggle and PDF download (`TenantPortal.tsx`), `"Fund statements"` page and conditional sidebar entry for current owners (`TenantFundStatementsPage.tsx`, `tenantMenu.tsx`, `TenantSidebar.tsx`, `TenantShell.tsx`, `App.tsx`), shared estate documents list + download + fund-statements link on owner cards (`TenantMorePages.tsx`), and company + `Attn:` display on `My profile`.
  - Staff: `UnitStatementSheet.tsx` from `OwnerCard` and `TenancyActions`, `EstateDocumentsTab.tsx` on estate/sectional `PropertyDetailPage`, broadcast `Audience` selector on `MessagesPage.tsx` when an estate is picked, `Company` field on `TenantSheet.tsx` and `AddOwnerSheet` (`OwnerCard.tsx`), `restrictAmenitiesAfterDays` field on `PropertySheet.tsx`, `"Over N days in arrears"` badge on `UnitsTable.tsx` and `OwnerCard.tsx`, and company display across `TenantsPage`, `TenantDetailPage`, `TenancyTable`, `UnitsTable`, `OwnerCard`, `LeviesSection`, `InvoicesTable`, `InvoiceDetailPage`, `PaymentsTable`, and `PaymentDetailPage`.
- **Tests:**
  - Backend E2E: `backend/test/owner-view.e2e-spec.ts` (8 end-to-end tests covering unit statements & split payments, unit-statement access rules, owner fund statement reconciliation including negative reversal months & zero identifier leakage, fund access rules & 24-month cap, estate documents CRUD/permissions/downloads, broadcast audiences & owner-occupier deduplication, `companyName` search + all 4 PDFs with/without `companyName`, and the arrears flag). All 54 pre-existing E2E suites passed unedited.
  - Backend unit: `backend/src/modules/funds/owner-view-helpers.spec.ts` (6 tests).
  - Web unit: `frontend/src/features/portfolio/estate.test.ts` (+4 describe cases; 18 tests total).

### Not built (out of scope per brief)

- Mobile app changes, restricting amenities/access for units in arrears (phase 27), automatic notifications on document upload, per-owner or occupant document visibility, document versioning, clearance letters, and AGM/voting tools.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/0 errors on 453 files, 73 unit test files / 397 tests passed, 55 E2E test files / 440 tests passed).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/0 errors on 442 files, 74 unit test files / 804 tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (201 files formatted with 0 changes, `flutter analyze` 0 issues, 330 tests passed).

## Fixed after review (Claude)

1. **Broadcast sheet wording for owners.** The field was labelled "Audience" and the count,
   button and confirmation said "N tenants" even when the notice went to owners. The field is
   now "Send to" (as the brief names it). With owners in the audience the sheet says "people"
   and the property list reads "Send to the current owners of" or "…owners and tenants of".
   The occupants-only wording is unchanged. (`frontend/src/features/messages/MessagesPage.tsx`)

### Checked and left as built

- **Owners never see other owners.** The owner fund statement keeps only monthly contribution
  totals, expense names and adjustment memos. Unit, invoice and payment numbers and names are
  dropped, and the e2e test asserts this on the JSON and the PDF. A month that nets to zero is
  left out; the totals and closing balance still match the staff statement.
- **Access.** Funds, fund statements, documents and files need a current ownership
  (`OWNING`) on the property, so occupants, former owners and other estates get 404. Staff read
  documents through `GET /uploads/:id` with `properties:view` and their property scope.
- **Unit statements.** Allocations are netted per payment, so a split payment shows only this
  unit's share and a reversal nets out. The balance is the unit's invoices minus its credit notes
  and allocations.
- **Arrears flag.** Only on estate and sectional units, only for staff with `units:view` and
  `invoices:view`, never in the portal. Overdue means past the due date. A unit is flagged when
  its oldest overdue invoice is more than N days old.
- **Unchanged for everyone else.** All four PDFs draw the old header when there's no company
  name. Broadcasts default to occupants. Existing e2e suites pass unedited.
- **Expense memos reach owners.** Automatic fund-ledger memos are the expense's name, which
  staff write. Staff should avoid putting a person's name in an expense name on an estate
  fund.

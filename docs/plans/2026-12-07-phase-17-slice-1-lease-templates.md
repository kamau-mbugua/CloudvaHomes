# Phase 17, slice 1: lease templates with merge fields

The first slice. Plan: `docs/plans/2026-12-07-phase-17-plan.md`.

**The feature:**

- An owner writes the organisation's own lease clauses as a **template**: a name and a list
  of numbered clauses with **merge fields** such as `{{tenant.name}}` and `{{rent}}`.
- One template can be the organisation's **default**, and staff can choose a template for a
  tenancy.
- The lease PDF, for staff and for the tenant, uses:
  1. the tenancy's template;
  2. otherwise the organisation's default;
  3. otherwise the **built-in clauses**, exactly as today.

Nothing is signed in this slice. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **Nothing changes for an organisation that makes no template.** The built-in clauses,
   including clause 6 "special conditions" from the invoice instructions, stay word for word.
   A template replaces all of them: clause 6 is not added to a template's clauses.
2. **Templates are archived, never deleted,** so a tenancy's choice never points at nothing.
   - An archived template still renders for tenancies that already use it.
   - It can't be chosen again, and it can't be the default.
3. **Merge fields come from a fixed list.** A template with an unknown or broken field can't
   be saved. Values are filled in once and never read as merge fields again: a tenant named
   `{{rent}}` stays `{{rent}}`.
4. **Who can do what:**
   - creating, editing, archiving and setting the default need `settings:update` (owners);
   - choosing a tenancy's template needs `tenancies:update`;
   - reading templates needs `tenancies:view`;
   - landlord and agency organisations only, like tenancies.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No signing, renewals or addenda (slices
   2–5). Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration (including how you keep at most one
     default per organisation);
   - how the merge fields are parsed and filled, and why a filled-in value can't be expanded
     again;
   - how you keep the built-in clauses word for word, and how a test proves it;
   - where the tenancy's template is resolved, and why staff and the tenant always get the
     same clauses;
   - **the existing tests you will edit and why.** None is expected. List any you need to
     change.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The lease PDF:** `portfolio/tenancies/lease-pdf.ts`, `renderLeasePdf`.
  - The clauses are the `clauses` array under "TERMS AND COVENANTS OF TENANCY".
  - Clause 6 is added from `orgInstructions`, which is the organisation's invoice
    instructions.
- **Its data:** `TenanciesService.forLeasePdf(tenancyId)`. It is used by:
  - staff: `GET /tenancies/:id/lease/pdf` (`tenancies:view`);
  - the tenant: `GET /tenant/accounts/:id/tenancies/:tenancyId/lease/pdf`
    (`TenantPortalService`, line ~795).

  Resolve the template once, in or next to `forLeasePdf`, so both routes get the same result.
- **Values:**
  - `money()` in `common/pdf/pdf.ts` formats amounts; the PDF shows them as `KES 30,000.00`;
  - dates in the PDF are `YYYY-MM-DD`;
  - `Organization.noticeDays` is the organisation's notice period (phase 14);
  - the landlord is `property.landlord?.name`, or the organisation's name when there is none.
- **Partial unique indexes** are written as raw SQL in the migration. `Signature`'s "one
  current signature per subject" is an example.
- **The web:**
  - `frontend/src/features/settings/` (`OrganizationPage.tsx` and its sections);
  - `frontend/src/features/tenants/TenancyActions.tsx`, whose "More" menu downloads the lease
    PDF.
- **Reading PDF text in e2e tests:** `extractPdfContent` in `test/owner-view.e2e-spec.ts`. It
  returns lines, and a long clause wraps, so check short distinctive phrases.

## What to build

### A. Data

1. A `LeaseTemplate` model:

   | Field | Notes |
   | --- | --- |
   | `id`, `orgId` | |
   | `name` | 2–80 characters after trimming; unique per organisation, ignoring case, among templates not archived |
   | `clauses` | JSON array of strings: 1–30 clauses, each 1–2,000 characters after trimming, 20,000 in all |
   | `isDefault` | boolean |
   | `archivedAt` | nullable |
   | `createdById`, `updatedById` | |
   | `createdAt`, `updatedAt` | |

   - At most one default per organisation: a partial unique index on `orgId` where
     `isDefault` and `archivedAt IS NULL`.
   - At most 20 templates per organisation that aren't archived.
2. `Tenancy.leaseTemplateId`: nullable, related to `LeaseTemplate` with `onDelete: Restrict`.
   Templates are never deleted.

### B. Merge fields

These are the only fields. Spaces inside the braces are allowed: `{{ rent }}`.

| Field | Value |
| --- | --- |
| `{{tenant.name}}` | first and last name |
| `{{tenant.code}}` | the tenant's account reference |
| `{{unit.number}}` | |
| `{{property.name}}` | |
| `{{landlord.name}}` | the property's landlord, or the organisation's name |
| `{{org.name}}` | |
| `{{rent}}` | `KES 30,000.00` |
| `{{deposit}}` | the deposit held, same format |
| `{{billingDay}}` | a number, 1–28 |
| `{{startDate}}` | `YYYY-MM-DD` |
| `{{leaseEndDate}}` | `YYYY-MM-DD`, or "no fixed end date" |
| `{{noticeDays}}` | the organisation's notice period in days |

- Put parsing and filling in a pure, tested module. Saving a template is `422` naming the
  clause (`clauses[3]`) for:
  - an unknown field, naming the field;
  - `{{` without its `}}`;
  - an empty name inside the braces.
- Fill every field in one pass over the template text. Never fill the result again.

### C. API

1. **Templates:**
   - `GET /lease-templates`, with `?includeArchived=true` to include archived ones;
   - `GET /lease-templates/:id`;
   - `POST /lease-templates`;
   - `PATCH /lease-templates/:id` (name and clauses);
   - `POST /lease-templates/:id/default` (makes it the default and clears any other, in one
     transaction);
   - `POST /lease-templates/:id/archive`.

   Archiving the default is `409 TEMPLATE_IS_DEFAULT`. Changing or making default an archived
   template is `409 TEMPLATE_ARCHIVED`. Every change is audited (`lease_template.*`).
2. **A tenancy's template:** `PUT /tenancies/:id/lease-template` with `{ templateId }` or `{
   templateId: null }` (back to the default):
   - `tenancies:update`, audited;
   - an archived or another organisation's template is `422` on `templateId`.

   `GET /tenancies/:id` shows `leaseTemplate: { id, name } | null`.
3. **Preview:** `GET /tenancies/:id/lease/pdf?templateId=...` renders with that template
   without saving anything (`tenancies:view`; archived templates can be previewed). Without
   `templateId`, the order is: the tenancy's template, the organisation's default, the
   built-in clauses.
4. **The tenant's PDF** follows the same order. It never takes a `templateId`.

### D. Web

1. **Settings, "Lease templates"** (owners edit; others with `tenancies:view` see the list
   read-only):
   - a list with name, clause count, default and archived badges;
   - an editor with:
     - the name;
     - the clauses, which can be added, removed and moved up or down;
     - a list of the merge fields, with a button to insert one at the cursor;
   - "Start from the built-in clauses", which pre-fills a new template with the built-in
     clauses as merge fields;
   - "Make default" and "Archive".

   The checks (limits and unknown fields, with the same messages) go in a tested rules file.
2. **The tenancy** (`TenancyActions.tsx` or the tenancy sheet):
   - a "Lease template" choice: "Organisation default (…)" plus the active templates;
   - "Preview lease PDF" with the selected template.

## Tests that must exist

**Unit**

1. **Merge fields:**
   - every field fills, with and without spaces in the braces;
   - `{{leaseEndDate}}` with no end date gives "no fixed end date";
   - amounts are formatted;
   - an unknown field, an unclosed `{{` and empty braces are errors naming the clause;
   - a value containing `{{rent}}` (a tenant's name) stays as it is.
2. **The built-in clauses:** for a sample tenancy, the rendered clauses equal today's five
   clauses word for word, plus clause 6 when invoice instructions exist and not when they
   don't. Copy today's strings into the test **before** changing `lease-pdf.ts`.
3. **Template checks:** name length, clause count, clause length, total length, empty
   clauses.
4. **Frontend:** the rules file (the same limits, and unknown fields with their message) and
   inserting a field.

**E2E** (a new file)

5. **Templates:** an Owner creates, edits and lists templates, and each change is audited.
   - A Manager can list and read but gets `403` on create, edit, default and archive.
   - `422` for: a short name, a duplicate name (ignoring case), 31 clauses, a 2,001-character
     clause, an unknown field, an unclosed `{{`, and a 21st active template.
6. **Default:**
   - making B the default clears A, so only one is the default;
   - archiving the default is `409`;
   - an archived template can't be edited or made the default (`409`).
7. **The PDF's clauses**, checked with short phrases through `extractPdfContent`:
   - with no templates, the built-in clauses appear;
   - with an organisation default, its clauses appear with fields filled (the tenant's name
     and `KES` rent), and the built-in clauses and clause 6 don't;
   - a tenancy's own template wins over the default;
   - the tenant's portal PDF shows the same clauses as the staff PDF;
   - `?templateId=` previews without changing the tenancy.
8. **A tenancy's template:**
   - `PUT` sets and clears it, and it's audited;
   - an archived template, or another organisation's, is `422`;
   - a Caretaker without `tenancies:update` gets `403`;
   - archiving a template a tenancy uses keeps that tenancy's PDF on it.
9. **Host organisations** can't use the template routes (the same answer as for tenancies).

## What the owner sees

- **Nothing changes until they make a template.** Leases keep today's clauses.
- **Settings, Lease templates:** they can write their own clauses, filling in the tenant,
  unit, rent, deposit, dates and notice period automatically, and make one the default.
- **On a tenancy,** staff can pick another template and preview the lease before printing it.

## Legal / Compliance

- **Template text is the organisation's own responsibility.** The built-in clauses are
  unchanged; Legal may want to review them before e-signing (slices 2–3) goes live.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **One copy of the built-in clauses.** The plan keeps them three times: the exact strings
   in `lease-pdf.ts`, a merge-field version in `lease-templates.rules.ts`, and another in the
   frontend. They would drift apart. Instead:
   - Keep **one** merge-field version, **without numbers** (`RENT & UTILITIES: The Tenant shall
     pay the monthly rent of {{rent}} …`), in `lease-templates.rules.ts`.
   - `builtInLeaseClauses` fills it, numbers it and adds clause 6 when there are invoice
     instructions. Unit test 2 still compares the result with today's strings, copied into the
     test before anything changes.
   - The web gets it from a new `GET /lease-templates/built-in` (`tenancies:view`) for "Start
     from the built-in clauses", instead of its own copy.
2. **Template clauses are stored without numbers; the PDF numbers them.** A clause a user
   types as "1. Rent …" is stored as typed; don't strip anything. But the built-in starting
   point must not carry numbers, or the PDF would print "1. 1. RENT …". Test it: a template
   made from `GET /lease-templates/built-in` renders "1. RENT & UTILITIES" once.
3. **`includeArchived` is a query string.** Without implicit conversion, `?includeArchived=true`
   arrives as the string `"true"`, and `@IsBoolean()` alone refuses it. Use the existing pattern
   (`expenses.dto.ts`, `voided`): `@Transform(({ value }) => value === true || value ===
   'true') @IsBoolean()`. The e2e test lists archived templates with `?includeArchived=true`.
4. **Database uniqueness errors become clear answers, never `500`.**
   - A duplicate name (two saves at once, or a race past the service's own check) hitting
     `lease_templates_org_name_active_idx` is `422` on `name`.
   - Two "make default" calls at once hitting `lease_templates_org_default_idx` are `409`.

   Catch `P2002` for those two indexes only, as `task-pushes.service.ts` does.
5. **The page-break guard applies to template clauses only.** With the built-in clauses, the
   layout stays exactly as today.

## Progress

Built on 2026-12-07 with all five plan review changes applied.

### What was built
- **Schema & migration (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270117090000_lease_templates/migration.sql`, `backend/src/prisma/org-scope.extension.ts`):**
  - Added `LeaseTemplate` model (registered in `ORG_SCOPED_MODELS`) and `Tenancy.leaseTemplateId` (`onDelete: Restrict`).
  - Added raw-SQL partial unique indexes `lease_templates_org_default_idx` (at most one active default per organisation) and `lease_templates_org_name_active_idx` (case-insensitive unique active name per organisation).
  - Applied migration to both `hodi_dev` and `hodi_test` and regenerated Prisma Client.
- **Pure rules & built-in clauses (`backend/src/modules/portfolio/tenancies/lease-templates.rules.ts`):**
  - Single copy of the 5 built-in clauses with merge fields and without leading numbers (`BUILT_IN_LEASE_CLAUSES`).
  - `builtInLeaseClauses` fills, numbers 1–5, and appends clause 6 (`6. SPECIAL CONDITIONS: ...`) when invoice instructions exist.
  - Strict validation of name (2–80 chars), clauses (1–30 clauses, 1–2,000 chars each, 20,000 total), and the 12 fixed merge fields (with spaces allowed inside braces; unknown field, unclosed `{{`, and empty `{{}}` reported on `clauses[i]`).
  - Single-pass `fillMergeFields` so filled-in values containing `{{...}}` are never re-expanded.
- **API (`lease-templates.dto.ts`, `lease-templates.service.ts`, `lease-templates.controller.ts`, `tenancies.service.ts`, `tenancies.controller.ts`, `portfolio.module.ts`):**
  - `GET /lease-templates/built-in`, `GET /lease-templates` (with `@Transform` boolean `includeArchived`), `GET /lease-templates/:id` (`tenancies:view`).
  - `POST /lease-templates`, `PATCH /lease-templates/:id`, `POST /lease-templates/:id/default`, `POST /lease-templates/:id/archive` (`settings:update`), audited (`lease_template.*`). Enforces max 20 active templates, `409 TEMPLATE_IS_DEFAULT`, `409 TEMPLATE_ARCHIVED`, `409 HOST_ORG_NO_TENANCIES`, and catches `P2002` for both partial unique indexes (`422` on `name` for duplicate active name, `409` for concurrent make-default).
  - `PUT /tenancies/:id/lease-template` (`tenancies:update`, audited; rejects archived or other-org templates with `422` on `templateId`); `GET /tenancies/:id` returns `leaseTemplate: { id, name } | null`.
  - `TenanciesService.forLeasePdf(id, { previewTemplateId })` resolves template once (`previewTemplateId` → `tenancy.leaseTemplate` → org active default → built-in), so staff (`GET /tenancies/:id/lease/pdf?templateId=...`) and tenant portal (`GET /tenant/accounts/:id/tenancies/:tenancyId/lease/pdf`) always render identical clauses.
- **PDF (`backend/src/modules/portfolio/tenancies/lease-pdf.ts`):**
  - Uses `builtInLeaseClauses` with the exact existing layout when no template is applied; when template clauses are supplied, renders them without clause 6 and with a page-break guard for long custom templates.
- **Frontend (`frontend/src/features/settings/leaseTemplateRules.ts`, `LeaseTemplatesSection.tsx`, `OrganizationPage.tsx`, `portfolio/types.ts`, `tenants/TenancyActions.tsx`):**
  - Settings → Lease templates section (editable for `settings:update`, read-only for `tenancies:view`, hidden for `HOST` orgs) with list, badges, editor (add/remove/reorder clauses, merge-field insert-at-cursor buttons), *"Start from the built-in clauses"* (fetched from `GET /lease-templates/built-in`), *"Make default"*, and *"Archive"*.
  - Tenancy *"Lease template"* sheet in `TenancyActions.tsx` with *"Organisation default (…)"*, active templates, Save, and *"Preview lease PDF"*.
- **Tests (no existing tests edited):**
  - Backend unit tests 1–3 in `backend/src/modules/portfolio/tenancies/lease-templates.spec.ts` (with today's built-in strings copied in before editing `lease-pdf.ts`).
  - Frontend unit test 4 in `frontend/src/features/settings/leaseTemplateRules.test.ts`.
  - Backend E2E tests 5–9 in `backend/test/lease-templates.e2e-spec.ts` (including `?includeArchived=true`, single numbering `"1. RENT & UTILITIES"` on a template created from `GET /lease-templates/built-in`, and a view-only Caretaker role without `tenancies:update` getting `403`).

### Checks run
- `backend/`: `prettier --write` on touched files, `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (95 files, 528 tests passed), `npm run build`, and full `npm run test:e2e` (**77 files, 601 tests passed**).
- `frontend/`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (92 files passed), `npm run build`.
- Working tree left uncommitted; `hodi_app/` and `mobile/` untouched.

### Fixed after review (Claude)

- **Two test gaps found by the mutation check, both closed in `lease-templates.spec.ts`:**
  - **"Never filled twice" was tested only on `fillMergeFields`.** It wasn't tested on
    `renderTemplateClauses`, the path the lease PDF uses. A double fill there (mutant M1)
    passed every test, and would print a tenant named `{{rent}}` as "KES 30,000.00". The
    re-expansion test now also checks `renderTemplateClauses`.
  - **`{{` followed by another `{{` before any `}}`** (`Pay {{rent and {{deposit}} on time.`)
    wasn't tested. Without the `nextOpen` check (mutant M3), it was still refused, but as
    "Unknown merge field", which is misleading. The validation test now expects the "Unclosed"
    message for it.
- **Mutation check** (25 mutants on `lease-templates.rules.ts`, `tenancies.service.ts`,
  `lease-templates.service.ts` and both controllers; files restored and md5-verified):
  - **all 25 killed** after the two test additions;
  - before them, M1 and M3 survived.

  They included:
  - unknown or unclosed fields allowed;
  - the end-date wording and the landlord fallback;
  - the total-length limit;
  - clause 6 dropped;
  - the tenancy's template or the default ignored;
  - choosing an archived template;
  - "make default" not clearing the old default;
  - archiving the default;
  - the 20-template limit off by one;
  - `includeArchived` ignored, and the preview ignored;
  - host organisations allowed;
  - editing an archived template;
  - each of the five permission checks.
- **Checks:**
  - backend Prettier, typecheck and lint pass; 528 unit tests;
  - the whole e2e suite: 77 files and 601 tests;
  - frontend typecheck and lint; 886 frontend tests.

  Only the unit spec changed after the full run; it passes, 8 of 8.

# Phase 15, slice 1 — Vacancy listings on the public site, and sharing

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §2 Phase 15 (Vacancy
listings and applicants), the items "Vacancy listings on the public site (`/rent`)" and
"Sharing: short link, share text".

Claude reviews the result against this file.

## Phase 15 in slices

1. **This slice.** Landlord and agency organisations get the public site. Staff create a
   vacancy for a vacant or soon-vacant unit, with photos, rent, move-in costs, features and the
   available-from date, and publish it under `/rent`. It closes itself when a tenancy starts.
   Includes the short link and share text.
2. Enquiries with OTP and rate limits, viewing slots and bookings, the caretaker told, and the
   applicant pipeline (`ENQUIRY`, `VIEWING`).
3. The application form with documents, approval, "Make tenant", and deleting applicant data
   after 6 months (Legal to confirm).
4. Waitlist, the embeddable list for the agency's own website, and the reports.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migrations (schema and permission data);
   - how a landlord or agency organisation gets a public site, and exactly which existing
     host-only checks and screens change;
   - what the public `/rent` pages show, and what they must never show;
   - how a vacancy opens, publishes and closes, including when a tenancy starts.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Short-stay hosts must see no change.** Their site, listings and bookings behave as today,
   and their existing tests pass unedited.

## Why

Vacant units lose money every day. Staff advertise them by hand on WhatsApp and property sites.
The short-stays side already gives each host a public site on its own subdomain, with a theme,
legal pages and photo hosting. Landlords and agencies should get the same site, with their
vacancies on it, and a link and text they can share in one tap.

## What already exists (use it, don't rebuild)

- **The public site:**
  - `HostSite` (one per organisation: `slug`, `published`, `businessName`, `about`, logo,
    `contactPhone`, `whatsappPhone`, theme, legal texts) and `HostSiteService`
    (`backend/src/modules/stays/site/host-site.service.ts`). Today it calls `assertHostOrg`
    everywhere (`stays/host-org.ts`).
  - Public routes in `stays/public/public-site.controller.ts` (`GET /public/sites/:slug`, legal
    pages, photos). `renderSiteHtml(host, path)` injects link-preview meta tags into the web app
    for `{slug}.{SITE_DOMAIN}`.
  - The guest site app is `frontend/src/site/` (`GuestSiteApp.tsx` with routes `/`, `/u/:id`,
    `/b/:token` and the legal pages; `HomePage`, `UnitPage`, `theme.ts`, `api.ts`).
  - The settings page is `frontend/src/features/stays/SiteSettingsPage.tsx` (route
    `settings/site`).
- **Permissions:** `site:view` and `site:update` are in the stays-only set
  (`roles/permissions.ts`, `STAYS_PERMISSIONS`). Owners get every permission automatically
  (`auth.guard.ts`). Other system roles store their permissions per organisation, so a new
  permission for existing managers needs a data migration. See
  `20261104170000_backfill_maintenance_permissions` for the pattern.
- **Photos:**
  - `UploadsService` (`files/uploads.service.ts`) with `UploadPurpose`;
  - `publicPhotoContent` / `publicPhotoVariant` serve only published `LISTING_PHOTO` and
    `SITE_LOGO`;
  - `ListingPhoto` shows the ordering pattern.
- **Units and occupancy:** `Unit` (`rentAmount`, `status`, `readiness` from phase 19), tenancies
  (`ACTIVE`, `NOTICE` with `endDate`, `ENDED`). A unit is vacant when it has no `ACTIVE` or
  `NOTICE` tenancy. `Property.location`.
- **Move-in costs:** `MoveInCharge` per property (fixed amount or `rentMonths` × rent,
  `refundable`), and `InvoiceBuilder.moveIn(propertyId, rent)` / `moveInAmount` work them out.
- **Short links:** `ShortLinksService` (`notifications/short-links.service.ts`), with kinds
  `'booking' | 'map' | 'invitation' | 'receipt'`. It reuses a code for the same target.
- **Tenancy creation:** `TenanciesService` (create / move-in).

## What to build

### A. The public site for landlords and agencies

- `HostSite` works for **any** organisation kind. Replace `assertHostOrg` in
  `HostSiteService.get / checkSlug / update / publish` (and wherever else the site itself is
  set up) with a check that allows `HOST`, `LANDLORD` and `AGENCY`.
  - **Stays-only parts stay host-only:** booking rules, check-in and check-out times, house
    rules, and anything about listings or payments for bookings.
  - The site view tells the web which parts apply (`kind`).
- **Permissions:** move `site:view` and `site:update` out of the stays-only set, so landlord and
  agency roles can hold them. Add a new group `vacancies` with `vacancies:view` and
  `vacancies:update`.
  - System role defaults for landlord and agency organisations: **Manager** gets `site:view`,
    `site:update`, `vacancies:view` and `vacancies:update`; **Caretaker** gets
    `vacancies:view`; **Accountant** gets `vacancies:view`. Hosts' roles are unchanged.
  - A data migration adds these to the existing `MANAGER`, `CARETAKER` and `ACCOUNTANT` roles
    of existing landlord and agency organisations, following the backfill pattern.
- **Web settings:** `SiteSettingsPage` is reachable for landlord and agency organisations.
  - It hides the host-only fields (booking rules, check-in and check-out times, house rules).
  - Legal pages: show **Privacy** and **Terms of use**, and hide the booking terms for
    non-hosts.
  - Add the settings menu entry for them, gated by `site:view`.

### B. Vacancies

**Data** (one migration, `20261204090000_vacancies`):

- New enum `VacancyStatus`: `DRAFT`, `PUBLISHED`, `CLOSED`. New enum `VacancyCloseReason`:
  `TENANCY_STARTED`, `WITHDRAWN`.
- New `UploadPurpose` value `VACANCY_PHOTO`.
- New `Vacancy`:
  - `id`, `orgId`, `unitId`, `propertyId`, `status`;
  - `title` (3–100), `description` (up to 3000);
  - `rentAmount` (defaults to the unit's rent), `availableFrom` (date);
  - `bedrooms Int?`, `bathrooms Int?`, `features String[]` (up to 20, each up to 40 characters,
    e.g. "Borehole water", "Parking", "Pets allowed"), `furnished Boolean @default(false)`;
  - `publishedAt?`, `closedAt?`, `closeReason?`, `createdById`, timestamps.
  - Partial unique index: **one open vacancy per unit** (`DRAFT` or `PUBLISHED`).
- New `VacancyPhoto` (`vacancyId`, `uploadId @unique`, `position`, `caption?`), up to 15 per
  vacancy.
- Both are org-scoped (`ORG_SCOPED_MODELS`).

**Staff API** (`vacancies:view` to read, `vacancies:update` to change):

- `GET /vacancies?status=&propertyId=` and `GET /vacancies/:id`. The detail includes the
  move-in costs worked out from the property's active `MoveInCharge` rules at the vacancy's
  rent: each line, and the total due before moving in.
- `POST /vacancies` `{ unitId, … }`.
  - Allowed when the unit is `ACTIVE` and has no `ACTIVE` tenancy, or has a `NOTICE` tenancy.
    In that case `availableFrom` defaults to the day after its `endDate`.
  - Otherwise 409 `UNIT_OCCUPIED`. A second open vacancy for the unit → 409 `VACANCY_OPEN`.
- `PATCH /vacancies/:id` while `DRAFT` or `PUBLISHED`; photos via
  `PUT /vacancies/:id/photos` `{ uploadIds: [...] }` (order = position; attach and release like
  inspection photos).
- `POST /vacancies/:id/publish`:
  - needs a title, rent above 0, `availableFrom`, at least one photo, and a **published** site
    (409 `SITE_NOT_PUBLISHED`, "Publish your public site first, in Settings → Public site");
  - publishing again is a no-op.
- `POST /vacancies/:id/unpublish` (back to `DRAFT`), and `POST /vacancies/:id/withdraw` (closes
  it, `WITHDRAWN`).
- **Closes itself:** when a tenancy is created on the unit (move-in), any open vacancy for the
  unit becomes `CLOSED` with `TENANCY_STARTED`, in the same transaction.
- Every change is audited (`vacancy.create`, `.update`, `.publish`, `.unpublish`, `.withdraw`,
  `.close`).

**Sharing:** `GET /vacancies/:id/share` (published only) →
`{ url, shortUrl, text, whatsappUrl, facebookUrl }`.

- `url` is `https://{slug}.{SITE_DOMAIN}/rent/{id}`. `shortUrl` comes from `ShortLinksService`
  with a new kind `'vacancy'`, 90 days, reused for the same vacancy.
- `text`: "{title}. KES {rent} a month{, n bedrooms} in {location}. Available {date}.
  {shortUrl}". It must be WhatsApp-friendly, with no emoji required.
- `whatsappUrl` is `https://wa.me/?text=…`; `facebookUrl` is the Facebook sharer link with `url`.

### C. Public `/rent` pages

- `GET /public/sites/:slug/rent?propertyId=&bedrooms=&maxRent=` returns the published vacancies
  of a published site, newest first. `GET /public/sites/:slug/rent/:id` returns one, or 404 if
  not published.
  - Fields: title, description, rent, move-in costs (lines and total), available from, bedrooms,
    bathrooms, furnished, features, photos (ids), property name and location, and the site's
    contact phone and WhatsApp.
  - **Never** return tenant data, the unit's current tenancy, staff names or internal ids beyond
    the vacancy id and photo ids.
- `publicPhotoContent` / `publicPhotoVariant` also serve `VACANCY_PHOTO` uploads of
  **published** vacancies.
- Link previews: `renderSiteHtml` injects the vacancy's title, description and cover photo for
  `/rent/{id}`, as it does for `/u/{id}`.
- **Guest site app** (`frontend/src/site/`):
  - new routes `/rent` (a list with simple filters: property, bedrooms, max rent) and
    `/rent/:id` (photo gallery, rent, "Before you move in" costs, available from, features,
    location, and **Call** / **WhatsApp** buttons using the site's numbers);
  - for a landlord or agency site, `/` shows the `/rent` list.
  - A host's site home is unchanged. If a host site somehow has vacancies, they don't appear.
  - Enquiries and viewings come in slice 2. For now, contact is the call and WhatsApp buttons
    (WhatsApp prefilled: "Hi, I'm interested in {title} ({url})").

### D. Staff web

- **Properties → Vacancies** page (`vacancies:view`): list with a status filter, property
  filter and days since opened, plus **New vacancy**, which picks from vacant or on-notice
  units.
- **Vacancy editor:** fields, photo upload and reorder (`VACANCY_PHOTO`), a move-in costs
  preview, **Publish**, **Unpublish** and **Withdraw** (with confirmation), and a **Share** box
  (copy link, copy text, WhatsApp, Facebook) once published.
- **Unit page:** for a vacant or on-notice unit, **Advertise this unit** (opens the open
  vacancy, or starts one).
- Put the labels and share text in a helper with tests.

### Not in this slice

- Enquiry forms, OTP, viewings, applicants, waitlist, conversion, reports (slices 2–4).
- The embeddable list for the agency's own website (slice 4).
- Caretaker vacancy photos from the app (the phase 19 follow-up), unless trivial. Note it in
  Progress.
- Changing anything for short-stay hosts.

## Tests that must exist

**Backend e2e (new `backend/test/vacancies.e2e-spec.ts`):**

1. A landlord organisation sets up and publishes its public site (`site:update`). A host-only
   field (check-in time) is refused or ignored for it.
2. Create a vacancy for a vacant unit: defaults to the unit's rent. For a `NOTICE` unit,
   `availableFrom` = the day after `endDate`. For an occupied unit → 409 `UNIT_OCCUPIED`. A
   second open vacancy → 409 `VACANCY_OPEN`.
3. Publish:
   - without a photo → 422;
   - without a published site → 409 `SITE_NOT_PUBLISHED`;
   - with both → `PUBLISHED`, `publishedAt` set, audited.
4. Public: the list and detail show only published vacancies of that site, with move-in costs
   worked out (e.g. deposit 2 × rent plus a fixed KES 1,000 fee). A draft, a closed vacancy or
   another organisation's vacancy → 404. The response contains no tenant data.
5. A vacancy photo is served publicly while published, and 404 once unpublished. Unattached or
   other organisations' uploads → 404.
6. A tenancy created on the unit closes the open vacancy (`TENANCY_STARTED`); it disappears from
   the public list. Withdraw closes it with `WITHDRAWN`.
7. Share: a short link of kind `vacancy` (the same code on a second call), the text format
   above, and WhatsApp and Facebook URLs. Unpublished → 409.
8. Permissions:
   - a caretaker can view but not change vacancies;
   - a manager of an existing landlord organisation has `vacancies:update` and `site:update`
     after the backfill migration;
   - a host organisation's roles are unchanged;
   - another organisation's vacancy → 404.
9. Link preview: `GET /public/site-html?host={slug}.{domain}&path=/rent/{id}` contains the
   vacancy title and cover image meta tags.
10. **Hosts unchanged:** the existing stays public-site and site-settings e2e suites pass without
    edits.

**Web:**

11. Helper: share text, move-in cost lines and total, and the status labels.
12. Guest site: the `/rent` list filter logic (pure helper test), like `listingFilters.test.ts`.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Landlord and agency organisations get a public site (a subdomain, theme and legal pages), as
  hosts have. It stays off until they publish it.
- Managers of existing landlord and agency organisations gain the site and vacancy permissions
  through a data migration. Caretakers and accountants can view vacancies.
- Contact on a vacancy is call or WhatsApp for now; the enquiry form with OTP comes in slice 2.

## Progress

### Built

- **Migrations:**
  - `backend/prisma/migrations/20261204090000_vacancies/migration.sql` (and `backend/prisma/schema.prisma`): added `VacancyStatus` (`DRAFT`, `PUBLISHED`, `CLOSED`), `VacancyCloseReason` (`TENANCY_STARTED`, `WITHDRAWN`), `UploadPurpose.VACANCY_PHOTO`, `vacancies` (with partial unique index `vacancies_one_open_per_unit` on `"unitId"` where `status IN ('DRAFT', 'PUBLISHED')`), and `vacancy_photos` (`uploadId @unique`, `ON DELETE RESTRICT`). Registered `'Vacancy'` and `'VacancyPhoto'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
  - `backend/prisma/migrations/20261204090100_backfill_vacancy_permissions/migration.sql`: idempotently backfilled `site:view`, `site:update`, `vacancies:view`, and `vacancies:update` onto system `MANAGER` roles and `vacancies:view` onto system `CARETAKER` and `ACCOUNTANT` roles on existing `LANDLORD` and `AGENCY` organisations, leaving `HOST` roles and custom roles untouched.
- **Part A — Public site for landlords and agencies:**
  - Moved `site:view` / `site:update` out of `STAYS_PERMISSIONS` in `backend/src/modules/roles/permissions.ts`, added the `vacancies` group (`vacancies:view`, `vacancies:update`), and excluded `vacancies:*` from every `HOST` system role default (`OWNER`, `MANAGER`, `ACCOUNTANT`, `CARETAKER`) so `HOST` defaults remain unchanged.
  - Updated `HostSiteService` (`backend/src/modules/stays/site/host-site.service.ts`), `getPublicSiteOrgKind` (`backend/src/modules/stays/host-org.ts`), and `backend/src/modules/stays/rules/legal.ts` so `LANDLORD`, `AGENCY`, and `HOST` organisations can read and configure their public site (`kind` included in `GET /host/site` and `GET /public/sites/:slug`), while host-only fields (`checkInTime`, `checkOutTime`, `houseRules`, `rules`, `termsText`) are refused with `422` for non-hosts and booking `terms` is omitted from non-host legal pages (`404` on `/legal/terms`).
  - Updated `SiteSettingsPage.tsx` and `SiteLookAndLegal.tsx` (`frontend/src/features/stays/`) and `navigation.ts` (`Settings → Public site` with `site:view`) so landlords and agencies configure their address, branding, contacts, theme, and **Terms of Use** / **Privacy Policy**, while `HOST` organisations keep all existing booking rules, check-in/out times, house rules, and booking terms unchanged.
- **Part B — Vacancies, unit deletion, move-in auto-close, and sharing:**
  - Built `VacanciesModule`, `VacanciesController`, `VacanciesService`, `vacancies.dto.ts`, and `vacancy-rules.ts` (`backend/src/modules/vacancies/`): `GET /vacancies`, `GET /vacancies/:id` (with `moveInCosts` computed from active `MoveInCharge` rules), `POST /vacancies` (`VACANT` defaults `rentAmount` to `unit.rentAmount`; `NOTICE` defaults `availableFrom` to `endDate + 1 day`; `ACTIVE` tenancy → `409 UNIT_OCCUPIED`; `INACTIVE` unit → `409 UNIT_INACTIVE`; duplicate open vacancy → `409 VACANCY_OPEN`), `PATCH /vacancies/:id`, `PUT /vacancies/:id/photos` (up to 15 `VACANCY_PHOTO` uploads, releasing dropped uploads), `POST /vacancies/:id/publish` (requires title, positive rent, `availableFrom`, ≥1 photo, and a published site or `409 SITE_NOT_PUBLISHED`), `POST /vacancies/:id/unpublish`, `POST /vacancies/:id/withdraw` (`WITHDRAWN`), and `GET /vacancies/:id/share` (published only, reusing a 90-day `'vacancy'` short link in `ShortLinksService`).
  - Hooked `TenanciesService` move-in transaction to close any open vacancy on the unit (`CLOSED`, `TENANCY_STARTED`, `vacancy.close` audit).
  - Refused every `/vacancies` endpoint for `HOST` organisations with `409 HOST_ORG_NO_VACANCIES` (`"Short-stay hosts don't have vacancies"`), even for the `HOST` owner.
  - Updated `UnitsService.remove` (`backend/src/modules/portfolio/units/units.service.ts`) to release photo uploads of a never-tenanted unit's vacancies and delete those vacancies inside the same transaction before deleting the unit.
- **Part C — Public `/rent` API, photo serving, link previews, and guest site:**
  - Added `GET /public/sites/:slug/rent?propertyId=&bedrooms=&maxRent=` (`maxRent` in integer minor units) and `GET /public/sites/:slug/rent/:id` in `PublicSiteController` / `PublicSiteService`, returning published vacancies of published non-host sites with `moveInCosts` and zero tenant, tenancy, staff, or internal ID leakage; kept stays-only public routes (`requireHostSite`) restricted to `HOST` sites.
  - Extended `UploadsController` and `UploadsService` (`publicPhotoContent` / `publicPhotoVariant`) to accept `VACANCY_PHOTO` and serve it publicly only while its vacancy is `PUBLISHED` on a published, non-suspended site.
  - Extended `PublicSiteService.renderSiteHtml` to inject OpenGraph `<title>`, `og:title`, `og:description`, `og:url`, and cover `og:image` (`?w=1024`) for `/rent/{id}`.
  - Added `RentListPage.tsx`, `RentDetailPage.tsx`, `rentFilters.ts` (converting whole-KES max rent input to integer minor units for `GET /public/sites/:slug/rent`), and `rentFilters.test.ts` in `frontend/src/site/`, and wired `/` and `/rent` / `/rent/:vacancyId` in `GuestSiteApp.tsx` for `LANDLORD` and `AGENCY` sites while leaving `HOST` sites completely unchanged.
- **Part D — Staff web:**
  - Added `VacanciesPage.tsx`, `VacancyEditorPage.tsx`, `rules.ts`, `api.ts`, `types.ts`, and `vacancies.test.ts` (`frontend/src/features/vacancies/`), wired under **Properties → Vacancies** (`/app/vacancies`, `vacancies:view`, `LANDLORD`/`AGENCY` only) in `navigation.ts` and `App.tsx`, and added **Advertise this unit** on `UnitDetailPage.tsx` for active `VACANT` and `NOTICE` units.

### Owner Go-Ahead Adjustments Applied

1. **Deleting a never-tenanted unit with a vacancy:** `UnitsService.remove` releases any vacancy photo uploads (`attachedAt: null, createdAt: new Date(0)`) and deletes the unit's vacancies inside the delete transaction before removing the unit; verified in `backend/test/vacancies.e2e-spec.ts` (test 5) that deleting a never-tenanted unit with a published vacancy and photo succeeds (`204`) and the photo then returns `404` publicly.
2. **Short-stay hosts excluded from vacancies:** Excluded `vacancies:*` from all `HOST` system role defaults in `permissions.ts` (verified in `permissions.spec.ts`) and enforced `409 HOST_ORG_NO_VACANCIES` across all `/vacancies` endpoints even for a `HOST` owner (verified in `vacancies.e2e-spec.ts`, test 8).
3. **`maxRent` in minor units:** `GET /public/sites/:slug/rent?maxRent=` accepts integer minor units (cents), and `toRentQuery` in `frontend/src/site/rentFilters.ts` converts whole KES to minor units (`Math.round(kes * 100)`).

### Deferred / Not in This Slice

- Enquiry forms, OTP verification, viewings, applicants, waitlist, conversion, embeddable widget, and vacancy reports remain in Phase 15 slices 2–4.
- Caretaker vacancy photo capture from the Flutter mobile app (the Phase 19 follow-up noted in the brief) was left out of this slice; caretakers currently have read-only `vacancies:view` access, so mobile photo upload should accompany a dedicated caretaker photo workflow if desired in a future slice.

### Checks Run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/0 errors, unit tests: 65 files / 344 tests passed, e2e tests: 48 files / 362 tests passed, including all existing `stays-*.e2e-spec.ts` suites unedited and all 9 cases in `vacancies.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/0 errors, unit tests: 68 files / 767 tests passed, including `vacancies.test.ts`, `rentFilters.test.ts`, and `navigation.test.ts`).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (`dart format` 0 changes, `flutter analyze` 0 issues, 328 tests passed).

### Fixed after review (Claude)

1. **A change racing a move-in could undo the auto-close.** `update`, `savePhotos`, `publish`,
   `unpublish` and `withdraw` read the vacancy before their transaction and never took the unit
   lock that move-in takes. A publish (or unpublish) landing while a tenancy started could set a
   vacancy that move-in had just closed back to `PUBLISHED` (or `DRAFT`), putting an occupied
   unit back on `/rent`. Each now calls `lockForChange` inside its transaction: it takes the same
   `lockUnit` row lock as move-in, re-reads the vacancy and refuses with `VACANCY_CLOSED` if it was
   closed. Publish's checks (tenancy, photos, site) also moved inside that transaction. New e2e
   test 6b holds the unit lock, starts a publish, closes the vacancy as move-in would, and expects
   409 `VACANCY_CLOSED`; without the lock it got 200 and the vacancy came back as `PUBLISHED`.
2. **Hosts saw their menu item renamed.** The settings entry became "Public site" for everyone.
   It now has `hostLabel: 'Booking site'`: `filterNav` and the page title (`labelFor`) show hosts
   the name they had, and landlords and agencies see "Public site". Test in `navigation.test.ts`.

Also noted: `mobile/test/staff/offline_reading_test.dart` failed once under load (it waits a fixed
300 ms of real time for the queue write) and passed 5 of 5 on its own. It existed before this
slice and has nothing to do with it.

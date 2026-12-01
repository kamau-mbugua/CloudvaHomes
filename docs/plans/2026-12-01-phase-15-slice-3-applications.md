# Phase 15, slice 3 — Applications, approval, "Make tenant" and deleting applicant data

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §2 Phase 15 (Vacancy
listings and applicants), the items "Application form, documents and approval" and "'Make
tenant' conversion", and the data rule "Applicant personal data is deleted 6 months after
rejection or withdrawal".

Slices 1 and 2 are done: vacancies and the public `/rent` pages
(`docs/plans/2026-11-30-phase-15-slice-1-vacancy-listings.md`), and enquiries, viewings and
the `ENQUIRY` / `VIEWING` stages (`docs/plans/2026-12-01-phase-15-slice-2-enquiries-viewings.md`).
Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - the application link: how it is made, stored, sent, checked and ended, and what someone
     holding a forwarded or guessed link can and can't do;
   - how applicant documents are uploaded without a staff session, and who can read them
     afterwards;
   - how "Make tenant" stays all-or-nothing (no tenancy without `CONVERTED`, and the other way
     round), and what happens to the vacancy, its viewings and the other applicants;
   - exactly what the deletion job deletes, when, and what it leaves behind.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Short-stay hosts must see no change**, and their existing tests pass unedited.
8. **Personal data rules from slice 2 still hold:** no applicant name, phone, ID number,
   message, employer, income or document detail in audit rows, logs or public responses
   beyond what the applicant themselves typed on the page.

## Why

After a viewing, staff today collect ID copies and payslips over WhatsApp, retype the details
when the tenant moves in, and keep the files forever in personal phones. This slice gives the
applicant one link to apply with their documents, lets staff approve and turn the applicant
into a tenant in one step, and deletes what's no longer needed.

## What already exists (use it, don't rebuild)

- **Applicants (slice 2):** `ApplicantsService` (`backend/src/modules/applicants/`), with
  `Applicant` (status enum already holds `APPLIED`, `APPROVED`, `CONVERTED`), `Viewing`,
  `ApplicantNote`, `closeApplicant`, the property lock (`lockProperty`) and the staff notices
  (`staffRecipientsForProperty`, `notifyUser`). Staff web is in
  `frontend/src/features/applicants/` (`ApplicantDetailDrawer.tsx`).
- **Link tokens:**
  - the vendor job link: `MaintenanceRequest.vendorTokenHash` (SHA-256 to find it) and
    `vendorTokenEnc` (encrypted copy so staff can copy it again);
  - the booking link: `hashAccessToken` (`stays/bookings/booking-link.ts`) and
    `findBookingByToken`.
  - Copy that shape.
- **Uploads without a staff session:** `UploadsService.createForVendor(orgId, uploadedById,
  file)`. The `canRead` checks per purpose, and releasing an upload (`attachedAt: null,
  createdAt: new Date(0)`) so `cleanup` (the `upload-cleanup` job) deletes the file.
- **ID numbers:** `IdNumbers.seal / reveal` (`portfolio/id-numbers.ts`, owner kinds `tenant`,
  `landlord`, `guest`), and the audited reveal endpoint `GET /tenants/:id/id-number`.
- **Moving in:** `TenanciesService.moveIn(dto)` (`CreateTenancyDto` with `tenant:
  CreateTenantDto`: `firstName`, `lastName`, `phone`, `email`, `idNumber`, …). It reuses an
  existing tenant with the same phone (`resolveOrCreateForMoveInInTx`) and issues the move-in
  invoice. Its `onMoveIn` hooks run inside the transaction and may return a post-commit
  callback. The vacancy hook (`VacanciesService.closeOnMoveIn`) closes the vacancy and cancels
  future viewings.
- **Short links:** `ShortLinksService.shorten(url, { kind, orgId, days })`.
- **Scheduled jobs:** `internal/jobs/*` controllers behind `JobsGuard` (e.g.
  `auth/account-jobs.controller.ts`, `account-purge`), scheduled in `infra/vm/cron/crontab`.
- **Guest site app:** `frontend/src/site/GuestSiteApp.tsx` (landlord and agency routes `/`,
  `/rent`, `/rent/:vacancyId`).

## What to build

### A. Data (one migration, `20261215090000_applications`)

- `UploadPurpose` gets `APPLICANT_DOCUMENT`.
- New enum `IncomeRange` (KES a month): `UNDER_20K`, `FROM_20K_TO_50K`, `FROM_50K_TO_100K`,
  `FROM_100K_TO_250K`, `OVER_250K`.
- New enum `ApplicantDocumentKind`: `ID_DOCUMENT`, `PAYSLIP`, `BANK_STATEMENT`, `OTHER`.
- **`Applicant`** gets:
  - the link: `applyTokenHash String? @unique`, `applyTokenEnc Bytes?`, `applyTokenExpiresAt?`,
    `invitedAt?`;
  - the application: `firstName?`, `lastName?`, `idNumberEnc?` / `idNumberIndex?` /
    `idNumberHint?` (sealed with a new `IdOwner` `'applicant'`), `employer?` (up to 120),
    `occupation?` (up to 80), `incomeRange IncomeRange?`, `currentLandlordName?` (up to 80),
    `currentLandlordPhone?` (E.164), `occupants Int?` (1–20), `appliedAt?`, `consentAt?`;
  - the decision: `approvedAt?`, `approvedById?`;
  - the result: `tenancyId? @unique` (set by "Make tenant"), `convertedAt?`;
  - `screening Json?`, empty for now. It holds space for IPRS and CRB checks (spec §15), and
    nothing writes it in this slice.
- New **`ApplicantDocument`**: `id`, `orgId`, `applicantId` (cascade), `uploadId @unique`,
  `kind`, `createdAt`. Up to 6 per applicant. Org-scoped.

### B. Inviting the applicant to apply

- `POST /applicants/:id/invite` (`applicants:update`), for an applicant in `ENQUIRY` or
  `VIEWING` whose vacancy isn't `CLOSED`:
  - makes a new random token (32 bytes, base64url) and stores its hash and an encrypted copy,
    with an expiry 14 days ahead;
  - a second invite replaces the token, so the old link stops working;
  - sends an SMS (type `application_invite`, plain GSM-7 text like slice 2): "{business}:
    please apply for {vacancy title} here: {short link}. The link works for 14 days." The link
    is `https://{slug}.{SITE_DOMAIN}/apply/{token}`, shortened with a new kind `'application'`
    and 14 days;
  - returns `{ link, shortLink, expiresAt }` so staff can also send it themselves;
  - audited `applicant.invite` with ids only.
- `GET /applicants/:id/invite-link` (`applicants:update`) returns the current link while it is
  valid (from the encrypted copy), or 404.

### C. The public application (on the organisation's site)

All of these 404 when the token is unknown or expired, when the applicant is no longer
`ENQUIRY` or `VIEWING`, when the vacancy is `CLOSED`, or when the site isn't a published
landlord or agency site. Rate limits: 60 per IP per minute for reads, 20 per token per hour
and 30 per IP per hour for uploads and submits.

1. `GET /public/applications/:token` returns:
   - `businessName`, the vacancy title, property name and rent, `firstName` if staff know it,
     and the document kinds already uploaded;
   - **not** the phone, the ID number or anything else stored.
2. `POST /public/applications/:token/documents` (multipart `file`, field `kind`):
   - JPEG, PNG, WebP or PDF, up to 10 MB;
   - stored as an `APPLICANT_DOCUMENT` upload for the applicant's organisation (new
     `UploadsService.createForApplicant(orgId, file)`, no staff session) and attached at once
     as an `ApplicantDocument`;
   - the 7th → 422;
   - returns `{ id, kind }`.
   - `DELETE /public/applications/:token/documents/:id` removes one before submitting: it
     deletes the row and releases the upload.
3. `POST /public/applications/:token`:
   - Body: `{ firstName, lastName, email?, idNumber, employer?, occupation?, incomeRange,
     currentLandlordName?, currentLandlordPhone?, occupants, moveInDate?, consent }`.
   - Required: `consent: true` and at least one `ID_DOCUMENT`. Otherwise 422, naming the
     missing field.
   - Saves the fields and seals the ID number. Sets `status = APPLIED`, `appliedAt` and
     `consentAt`, and **ends the token** (clears the hash and the encrypted copy), so the link
     then shows "Application sent".
   - Staff notice (in-app and push, kind `APPLICATION_RECEIVED`, "Application: {vacancy
     title}", body "{first name} · {property}", `actionUrl` `/app/applicants/{id}`) to the same
     recipients as slice 2.
   - Audited `applicant.apply` with ids, status and income range only.
4. **Guest site:** a new route `/apply/:token` (landlord and agency sites only):
   - a single form with the fields above, document upload with the kind chosen per file, a
     consent tick box ("I agree that {business} may use these details and documents to
     consider my application. They are deleted 6 months after a decision if I don't become a
     tenant."), and Submit;
   - states for expired or used links ("This link has expired or the application was already
     sent. Contact {business}.") and "Application sent".

### D. Staff: reviewing, approving and "Make tenant"

- **Applicant detail** (`GET /applicants/:id`) adds the application fields with the ID number
  as its hint only, the documents (id, kind, upload id), and invite state (`invitedAt`, link
  expiry).
  - `GET /applicants/:id/id-number` (`applicants:view`) reveals it, audited
    `applicant.reveal_id`.
- **Documents:** `canRead` for `APPLICANT_DOCUMENT` needs `applicants:view` and the property in
  scope, the same as vacancy photos in slice 1. Served through the existing staff upload
  content route, never through a public route.
- `POST /applicants/:id/approve` (`applicants:update`):
  - only from `APPLIED` (409 `APPLICANT_NOT_APPLIED` otherwise);
  - sets `APPROVED`, `approvedAt` and `approvedById`; audited.
  - No SMS. Staff tell the applicant themselves, as with reject.
  - Several applicants for one vacancy may be approved, so a back-up can be kept.
- `POST /applicants/:id/reject` (slice 2) also works from `APPLIED` and `APPROVED`.
- **`POST /applicants/:id/convert` ("Make tenant")**: needs `applicants:update` **and**
  `tenancies:create`, and the applicant must be `APPROVED` (409 otherwise).
  - Body: `{ startDate, rentAmount?, billingDay?, depositHeld?, leaseEndDate?,
    issueMoveInInvoice? }`. The tenant details come from the application: names, phone, email
    and ID number. `rentAmount` defaults to the vacancy's rent.
  - It calls `TenanciesService.moveIn` for the vacancy's unit with those tenant details.
    `moveIn` keeps all its rules, e.g. `UNIT_OCCUPIED` while the previous tenant hasn't moved
    out, and reuses an existing tenant with that phone.
  - **All or nothing:** marking the applicant `CONVERTED` (with `tenancyId` and `convertedAt`)
    happens **inside the move-in transaction**, through the move-in hook or an equivalent you
    describe in your plan. If the move-in fails, the applicant stays `APPROVED`. A second
    convert → 409.
  - In the same transaction the vacancy closes (as today) and **every other open applicant on
    that vacancy** (`ENQUIRY`, `VIEWING`, `APPLIED`, `APPROVED`) is closed as `REJECTED` with
    reason "The unit has been let", without SMS. Their booked future viewings are already
    cancelled by the vacancy close, which texts them.
  - **Also for any other close:** when a vacancy closes by withdraw, or by a move-in that
    didn't come from an applicant, its open applicants are closed the same way ("No longer
    available" or "The unit has been let"). Then every applicant eventually reaches a closed
    state and the deletion clock starts.
    - This deliberately changes slice 2. Update only the last assertion of
      `applicants.e2e-spec.ts` test 9 ("open applicants keep their statuses") to expect
      `REJECTED` with "The unit has been let", and say so in Progress.
  - Audited `applicant.convert` with ids.
  - Returns the new tenancy.
- The tenancy page shows "From application" linking to the applicant when one exists
  (`applicantId` on the tenancy detail, looked up by `tenancyId`).

### E. Deleting applicant data (new daily job `applicant-purge`)

- New `internal/jobs/applicant-purge` behind `JobsGuard` (`now` in the body for tests only),
  scheduled at 01:40 in `infra/vm/cron/crontab`.
- It deletes these applicants:
  - **`REJECTED` or `WITHDRAWN`** with `closedAt` more than **6 calendar months** ago;
  - **`CONVERTED`** whose tenancy has `ENDED` with `endDate` more than 6 calendar months ago.
    While the tenancy runs, the application stays as the tenant's file.
- For each one, in one transaction:
  - release its `APPLICANT_DOCUMENT` uploads, so the `upload-cleanup` job removes the files
    within a day;
  - delete the applicant (its notes, viewings and documents go with it);
  - delete the staff in-app notices that point at it (`actionUrl` `/app/applicants/{id}`).
- Also delete `APPLICANT_ENQUIRY`, `VIEWING_BOOKED` and `APPLICATION_RECEIVED` in-app notices
  older than 6 calendar months, since their bodies hold first names.
- Up to 500 applicants per run; idempotent; returns `{ applicants, notices }`. Audited once per
  run (`applicant.purge` with counts only, no ids of people).
- One constant, `APPLICANT_RETENTION_MONTHS = 6`, so Legal can change it in one place.
- **Left alone:** the `Tenant` and `Tenancy` made by "Make tenant" (tenant data has its own
  rules), audit rows (which hold no personal data), and SMS logs (a platform-wide question for
  Compliance, noted below).

### F. Staff web

- **Applicant drawer:**
  - **Invite to apply** (shows the link with Copy and the expiry; **Send again** makes a new
    one);
  - the **Application** section (fields, ID hint with **Reveal**, documents that open in a new
    tab, consent time);
  - **Approve**, **Reject** and **Make tenant**. "Make tenant" opens a sheet like
    `MoveInSheet` prefilled from the application and vacancy: start date (the later of today
    and the vacancy's available-from date), rent, deposit, and issue the move-in invoice
    (default on).
  - After converting, link to the new tenancy.
- **Applicants list:** status tabs become Enquiry, Viewing, Applied, Approved and Closed (closed
  includes `CONVERTED`, `REJECTED`, `WITHDRAWN`).
- Put the income range labels, document kind labels, the "Make tenant" defaults and the
  retention date text ("Deleted on {date}" for closed applicants) in the slice 2 helper, with
  tests.

### Not in this slice

- Waitlist, the embeddable list and reports (slice 4).
- IPRS or CRB screening (only the empty `screening` field).
- Lease signing at conversion (phase 17 lease templates aren't built yet).
- SMS on approve or reject.
- Mobile app changes.
- Any change for short-stay hosts.

## Tests that must exist

**Backend e2e (new `backend/test/applications.e2e-spec.ts`):**

1. **Invite:**
   - an `ENQUIRY` applicant gets an SMS with an `application` short link to
     `/apply/{token}`;
   - a second invite makes the first link 404;
   - a closed applicant or closed vacancy → 409;
   - a `HOST` owner → 409 `HOST_ORG_NO_APPLICANTS`.
2. **Public read:** the link shows the business, vacancy and first name, and never the phone or
   anything else stored. An unknown, expired (move `applyTokenExpiresAt` back) or used token →
   404.
3. **Documents:**
   - upload an ID (JPEG) and a payslip (PDF);
   - a 7th file → 422; a `.txt` → 415;
   - delete one before submitting, and its upload is released;
   - a staff member with `applicants:view` on the property can read a document; one on
     another property, an accountant, and the public photo route all → 404.
4. **Submit:**
   - without consent or without an `ID_DOCUMENT` → 422;
   - a full submit sets `APPLIED`, `appliedAt` and `consentAt`, seals the ID number (the
     database holds no plain ID), ends the link (404 after), and tells staff
     (`APPLICATION_RECEIVED`);
   - the audit row has no name, ID number, employer or phone.
5. **Reveal:** `GET /applicants/:id/id-number` returns the number and writes
   `applicant.reveal_id`.
6. **Approve:** only from `APPLIED` (from `ENQUIRY` → 409); two applicants for one vacancy can
   both be approved; reject works from `APPROVED`.
7. **Make tenant:**
   - converting an approved applicant creates the tenant (names, phone, email and ID number
     from the application) and the tenancy at the vacancy's rent, and issues the move-in
     invoice;
   - the applicant is `CONVERTED` with `tenancyId`;
   - the vacancy is `CLOSED`;
   - the other approved and enquiring applicants are `REJECTED` ("The unit has been let") with
     no SMS to them about the rejection;
   - a second convert → 409;
   - without `tenancies:create` → 403.
8. **All or nothing:** converting while the unit still has a `NOTICE` tenancy → 409
   `UNIT_OCCUPIED`. The applicant stays `APPROVED`, and no tenant or tenancy is created.
9. **Closing by withdraw** closes the vacancy's open applicants with "No longer available".
10. **Purge:**
    - with `now` 6 months and a day after closing, a rejected applicant with a document, a note
      and a viewing is gone, with its upload released and its notices deleted;
    - one rejected 5 months ago stays;
    - a converted applicant whose tenancy is still running stays;
    - after the tenancy ends and 6 months pass, it goes;
    - a second run deletes nothing more;
    - the run's audit row holds counts only.
11. **Hosts unchanged:** the existing stays and site e2e suites pass without edits.

**Backend unit:**

12. The 6-calendar-month cut-off (e.g. closed 31 Aug → deletable from 1 Mar), and the purge
    selection rules.

**Web:**

13. The helper: income range and document kind labels, the "Make tenant" defaults (start date
    is the later of today and available-from), and the "Deleted on {date}" text.
14. The guest application page's form check (a pure helper): consent required, at least one ID
    document, `occupants` 1–20, and the landlord phone optional but valid when given.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Applicants get a link by SMS to apply with their ID and payslip. The link works for 14 days
  and once only. Staff approve, then "Make tenant" creates the tenant and tenancy from the
  application and sends the move-in invoice.
- When a unit is let, the other applicants for it are closed automatically, without an SMS.
- **Legal / Compliance:**
  - Confirm the 6-month retention. It is one constant.
  - Confirm that a converted applicant's file (ID copy, payslip) is kept while the tenancy runs
    and deleted 6 months after it ends.
  - Confirm the consent wording on the form.
  - SMS logs keep applicants' phone numbers and message text under the platform's general SMS
    log retention, which this slice doesn't change.

## Progress

### Built

- **Database schema & migration (`20261215090000_applications`):**
  - Extended `UploadPurpose` with `APPLICANT_DOCUMENT`, added `IncomeRange` and `ApplicantDocumentKind` enums, added application-link / application-form / sealed-ID / decision / conversion / `screening` columns and `@@index([status, closedAt])` on `Applicant`, and added `ApplicantDocument` (`applicant_documents`, registered in `ORG_SCOPED_MODELS`).
- **Backend (`backend/src/modules/applicants/`, `files/`, `portfolio/`, `vacancies/`, `notifications/`, `infra/vm/cron/crontab`):**
  - **Invite & link lifecycle:** `POST /applicants/:id/invite` and `GET /applicants/:id/invite-link` (`applicants:update`) minting a 32-byte `base64url` token stored only as SHA-256 (`applyTokenHash`) + encrypted copy (`applyTokenEnc`) with a 14-day expiry, shortened via `ShortLinksService` (`kind: 'application'`, 12–16 chars) and sent by plain GSM-7 `application_invite` SMS; rotating on re-invite so old links immediately 404.
  - **Public application (`PublicApplicationsController`):** `GET /public/applications/:token` (returns `businessName`, `vacancy` `{ title, propertyName, rentAmount }`, `firstName`, and `{ id, kind }[]` documents — zero phone, email, ID number, or internal IDs), `POST /public/applications/:token/documents` (`UploadsService.createForApplicant`, JPEG/PNG/WebP/PDF ≤ 10 MB, max 6 per applicant under `SELECT … FOR UPDATE`), `DELETE /public/applications/:token/documents/:id` (deletes row and releases upload), and `POST /public/applications/:token` (validates `consent: true`, `ID_DOCUMENT`, `occupants` 1–20, and fields; seals ID number under `IdOwner = 'applicant'`; sets `APPLIED`, `appliedAt`, `consentAt`; clears token fields; sends `APPLICATION_RECEIVED` staff notices; writes `applicant.apply` audit with IDs, status, and income range only). Rate-limited at 60/min/IP for reads and 20/hr/token + 30/hr/IP for writes.
  - **Staff review, approval & "Make tenant":** `GET /applicants/:id` includes application fields (ID number as hint/masked only), documents, and invite state; `GET /applicants/:id/id-number` (`applicants:view`, audited `applicant.reveal_id`); `UploadsService.canRead` serves `APPLICANT_DOCUMENT` via `GET /uploads/:id/content` only to staff with `applicants:view` and property in scope; `POST /applicants/:id/approve` (`applicants:update`, from `APPLIED` only, multiple approved back-ups allowed, no SMS); `POST /applicants/:id/convert` (`applicants:update` + `tenancies:create`, from `APPROVED` only) runs atomically inside `TenanciesService.moveIn`'s single transaction (`beforeHooks`), creating/reusing the tenant, creating the tenancy (`applicantId` exposed on tenancy detail), issuing the move-in invoice, marking the applicant `CONVERTED`, closing the vacancy, and closing all other open applicants on that vacancy as `REJECTED` (`"The unit has been let"`) with no rejection SMS.
  - **Closing open applicants on any vacancy close:** `VacanciesService.closeOnMoveIn` and `VacanciesService.withdraw` close remaining open applicants as `REJECTED` (`"The unit has been let"` / `"No longer available"`, no SMS). Updated only the final assertion of `backend/test/applicants.e2e-spec.ts` test 9 accordingly, as instructed in §D. Also updated `UnitsService.remove` to release `APPLICANT_DOCUMENT` uploads when deleting a never-tenanted unit.
  - **Daily retention purge (`POST /internal/jobs/applicant-purge`, `40 1 * * *` in `infra/vm/cron/crontab`):** `APPLICANT_RETENTION_MONTHS = 6` (strict Nairobi calendar-month cut-off: e.g. closed `2026-08-31` → deletable from `2027-03-01`). Deletes up to 500 eligible applicants per run, releases their `APPLICANT_DOCUMENT` uploads, deletes staff notices pointing at them plus `APPLICANT_ENQUIRY` / `VIEWING_BOOKED` / `APPLICATION_RECEIVED` notices older than 6 calendar months, and writes one `applicant.purge` audit row with counts only (`{ applicants, notices }`).
- **Web (`frontend/`):**
  - Guest `/apply/:token` route (`ApplyPage.tsx`, landlord/agency sites only; `HOST` sites unchanged) with single-page application form, per-file document kind upload/remove, exact consent wording, expired/used link state, `"Application sent"` state, and pure validation helper (`applicationRules.ts` + `applicationRules.test.ts`).
  - Staff `ApplicantsPage.tsx` (`Enquiry | Viewing | Applied | Approved | Closed` tabs), `ApplicantDetailDrawer.tsx` (**Invite to apply** with Copy, expiry, and **Send again**; **Application** card with `<RevealId>`, authenticated blob document viewer in a new tab, and consent timestamp; **Approve**, **Reject**, **Make tenant**, converted tenancy link, and `"Deleted on {date}"` retention text), `MakeTenantSheet.tsx` (prefilled with `max(today, availableFrom)`, vacancy rent, and `issueMoveInInvoice` default on), `"From application"` link in `TenancyTable.tsx`, and helper tests in `applicants.test.ts`.

### Owner adjustment applied

- **Third `applicant-purge` rule for deleted tenancies:** when a tenancy created by `"Make tenant"` is later deleted (`TenanciesService.remove`, leaving `status = 'CONVERTED'` and `tenancyId = null` via `ON DELETE SET NULL`), `applicant-purge` deletes that `CONVERTED` applicant once `convertedAt` is more than 6 calendar months ago and releases its `APPLICANT_DOCUMENT` uploads. Covered in both `backend/src/modules/applicants/application-rules.spec.ts` (unit test #12), `frontend/src/features/applicants/applicants.test.ts` (retention date helper), and `backend/test/applications.e2e-spec.ts` (e2e test 10).

### Deferred / out of scope (per brief)

- Waitlist, embeddable vacancy list, and reports (slice 4).
- IPRS / CRB screening integration (`screening` column added and left empty).
- Lease signing at conversion (Phase 17), SMS on approve/reject, mobile app changes, and any changes for short-stay hosts.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/errors, 67/67 unit suites = 355 tests, 50/50 e2e suites = 386 tests including `test/applications.e2e-spec.ts`, `test/applicants.e2e-spec.ts`, `test/vacancies.e2e-spec.ts`, and all unedited `test/stays-*.e2e-spec.ts` suites).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, 70/70 test files = 778 tests including `src/features/applicants/applicants.test.ts` and `src/site/applicationRules.test.ts`).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (0 format diffs, 0 analyzer issues, 330/330 tests).

### Fixed after review (Claude)

1. **"Make tenant" skipped the `tenants:create` check.** `moveIn` took a
   `fromApplicantConversion` flag that turned off its "adding a new tenant needs
   `tenants:create`" rule. A role with `applicants:update` and `tenancies:create` but not
   `tenants:create` could therefore create tenants by converting applicants. The flag is
   removed: converting follows the same rule as any move-in. Test 7 now has a "Leasing Officer"
   role with exactly those two permissions that gets 403, and the applicant stays `APPROVED`;
   with the flag back the same call returned 200 and created the tenant.
2. **Raw enum names in messages applicants see.** "Choose ID_DOCUMENT, PAYSLIP, …" and "Upload at
   least one ID_DOCUMENT …" now read "Choose what this document is: ID, payslip, bank statement
   or other" and "Upload a photo or scan of your national ID or passport before sending".
3. **Public uploads were recorded as uploaded by staff.** `createForApplicant` was given the id
   of the staff member who added the applicant (when there was one), which also let that person
   read the file once it was released. It now records the applicant's id.

Also noted: `mobile/test/staff/offline_inspection_test.dart` failed once in the full run under
load and passed 5 of 5 on its own. Like `offline_reading_test.dart` in slice 1, it existed
before this slice and waits on real time for a file queue; worth making both deterministic.

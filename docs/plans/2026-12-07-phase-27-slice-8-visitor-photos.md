# Phase 27, slice 8: visitor photos

The eighth and last slice. Plan: `docs/plans/2026-12-05-phase-27-plan.md` (slice 8, and the
owner's decision of 2026-12-06: don't wait for Legal; build with safe defaults and settings).
Slices 1–7 are built: passes, walk-ins, repeating passes, reports and exports, privacy and the
Gate settings, deleting old gate records, and the arrears rule.

**The feature.** An organisation can let its guards take a photo of a walk-in visitor:

- It is **off by default**, switched on in the organisation's Gate settings.
- The photo is **optional for each walk-in**: the guard can skip it, for example if the visitor
  asks not to be photographed.
- It is **shown only to**:
  - the resident while they're deciding;
  - staff who can see the gate log for that property.
- It is **deleted after 30 days** by default (a setting: 7, 14, 30, 60 or 90 days).
- **The gate screen shows a short notice** the guard can show the visitor before taking the
  photo.

Pre-registered passes never have photos. Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **One photo per walk-in, at most.** It is taken when the walk-in is recorded. It can't be
   added or changed later.
2. **The resident sees the photo only while they can still answer.** Once the walk-in is
   answered, decided by the guard or closed, the resident's portal and the answer link no
   longer show it. Staff with `gate:view` for the property see it until it is deleted.
3. **The photo never leaves KodiHQ's own screens:** not in the SMS, push, CSV export, gate
   reports, audit rows or e-mail.
4. **Deleted means deleted:** the stored file and its `Upload` row. The walk-in record stays,
   with no photo, until the gate log's own retention (slice 6) removes it. This runs every night,
   even for organisations that keep the gate log for ever, and even after the organisation
   switches photos off.
5. **When photos are off, nothing is stored.** Uploading a walk-in photo is refused. So is
   recording a walk-in with one, including a photo uploaded before the switch went off.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No photos on passes, no face matching,
   no photo editing. Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how the photo gets from the guard's camera to the walk-in, and what stops it being
     stored when photos are off;
   - each route that serves the photo, and exactly who can get it from each;
   - how the nightly deletion works, where it sits in the existing gate purge, and what it does
     when the organisation keeps the gate log for ever (`logRetentionMonths` is `null`);
   - **the existing tests you will edit and why.** The `gate` section gets two more required
     fields, so every existing test that saves or reads back the whole section needs them. List
     each one, including slice 7's (`gate-arrears.spec.ts`, `gate-arrears-rule.e2e-spec.ts`).
     Don't edit any other existing test.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Private files:** `files/uploads.service.ts` and `uploads.controller.ts`.
  - `POST /uploads` (multipart `file` and `purpose`) stores the file and returns its id.
    `UPLOAD_PERMS` says who may upload each purpose. `IMAGE_ONLY_PURPOSES` limits a purpose
    to JPEG, PNG or WebP of at most 5 MB.
  - `attach(tx, id, purpose, field)` marks it used, in the record's transaction (`422
    UPLOAD_INVALID` if it's the wrong purpose or already attached).
  - `GET /uploads/:id/content` serves it after `canRead`. `canRead` has one branch per
    purpose; anything unlisted falls through to the meter check. **Add an explicit branch.**
  - `sendFile` sets `private, no-store` and `nosniff`.
  - `upload-cleanup` (01:20 nightly) deletes files never attached after a day.
  - `ObjectStorage.delete(key)` ignores a missing file.
- **Deleting a file with its record:** `applicants/applicant-purge.service.ts` shows how a
  nightly job deals with a record's uploads. This slice deletes the file and the row directly;
  see "C".
- **Taking a photo in the web app:** `uploads/ui.tsx` and `tenants/InspectionSheet.tsx` use
  `<input type="file" accept="image/*" capture="environment">`. `PrivateFilePreview`
  (`uploads/ui.tsx`) shows a private file to staff.
- **Walk-ins** (slice 2): `gate/walk-ins.service.ts`.
  - `create` records the walk-in in a transaction that locks the unit.
  - There are four views: `toGateView` (guard), `toResidentView` (portal), `toPublicView`
    (the answer link) and `toStaffView` (office).
  - `isResidentAnswerOpen` says whether the resident can still answer.
  - Routes:
    - the guard: `POST /gate/walk-ins` and `GET /gate/walk-ins` (`gate:record`);
    - staff: `GET /walk-ins` (`gate:view`);
    - the resident: `GET /tenant/accounts/:id/walk-ins` plus `approve` and `reject`;
    - the answer link: `GET /public/walk-ins/:token`, plus `approve` and `reject`
      (rate-limited).
- **The gate purge** (slice 6): `gate/gate-log-purge.service.ts`, `POST
  internal/jobs/gate-log-purge`, 01:50 nightly. It currently **skips** organisations with
  `logRetentionMonths: null`. Photo deletion must not.
- **Gate settings** (slices 5–7): `gate/gate-settings.ts`, `GateSettingsDto` in
  `organizations.dto.ts` (`forbidNonWhitelisted`: new fields must be added there), the Gate
  section in `OrganizationPage.tsx`, and `frontend/src/features/gate/gateSettingsRules.ts`.
  Whole-section save; all fields required; wrong types are `422`, never coerced.
- **Frontend:** `gate/GatePage.tsx` (the guard's screen and walk-in form),
  `gate/WalkInAnswerPage.tsx` (the answer link), `tenant/TenantVisitorsPage.tsx` (the
  resident's walk-ins), `gate/StaffVisitorsPage.tsx` (the office).

## What to build

### A. Settings and data

1. Two fields in the `gate` section:

   | Field | Type | Default | Notes |
   | --- | --- | --- | --- |
   | `visitorPhotos` | boolean | `false` | Lets guards take a photo of walk-ins. |
   | `visitorPhotoDays` | 7, 14, 30, 60 or 90 | `30` | Days a photo is kept. |

   - `readGateSettings` gives the default for a missing or wrong value.
   - Both fields are required on save. Anything else is `422`, including `"30"` and `45`.
   - `GET /organization` shows them, and changes are audited like the rest of the section.
2. **Migration:**
   - a new `UploadPurpose` value, `WALK_IN_PHOTO`;
   - `WalkIn.photoUploadId` (`String? @unique @db.Uuid`), related to `Upload` with
     `onDelete: SetNull`;
   - the back relation on `Upload`.

   No other schema change.

### B. Taking and showing the photo

1. **Upload.** `POST /uploads` with purpose `WALK_IN_PHOTO`:
   - needs `gate:record`;
   - images only, at most 5 MB (add it to `IMAGE_ONLY_PURPOSES`);
   - refused with **`409 VISITOR_PHOTOS_OFF`** when the organisation has photos off, before
     anything is stored.
2. **Recording.** `POST /gate/walk-ins` takes an optional `photoUploadId`.
   - When photos are off, a request with one is `409 VISITOR_PHOTOS_OFF`, and nothing is
     created.
   - When photos are on, it is attached in the walk-in's transaction with `attach(...,
     'WALK_IN_PHOTO', 'photoUploadId')`. A wrong, used or other-purpose upload is `422
     UPLOAD_INVALID`, and nothing is created.
   - Without it, everything works as today.
3. **Views.** Every walk-in view gets `hasPhoto: boolean`.
   - `toStaffView` and `toGateView` may also carry `photoUploadId`.
   - The resident and public views carry only `hasPhoto`, and only while
     `isResidentAnswerOpen`; otherwise `false`.
4. **Who can get the photo:**
   - **Staff and guards:** `GET /uploads/:id/content`, through a new `canRead` branch. It needs
     `gate:view` or `gate:record`, and the walk-in's property must be in the caller's
     `propertyScope()`. Otherwise `404`, as for other files.
   - **The resident:** `GET /tenant/accounts/:id/walk-ins/:walkInId/photo` returns it only if
     the walk-in is for the resident's account and still open for their answer. Otherwise
     `404`.
   - **The answer link:** `GET /public/walk-ins/:token/photo` returns it only while the link
     is valid and the walk-in is still open for an answer. It is rate-limited like the link's
     other routes. Otherwise `404`.
   - All three use `sendFile` (no caching).
5. **Nowhere else.** The photo, its id and `hasPhoto` stay out of the SMS, push and in-app
   notices, the CSV export, gate reports and audit rows.

### C. Deleting photos

In the nightly gate purge, for **every** organisation with walk-in photos, whatever its
`logRetentionMonths`:

1. Find walk-ins with a photo whose `createdAt` is more than `visitorPhotoDays` days ago (use
   the organisation's setting, read with `readGateSettings`).
2. For each one:
   - delete the stored file (`ObjectStorage.delete`);
   - then, in one transaction, set `photoUploadId` to `null` and delete the `Upload` row.

   If the file delete fails, log it with the walk-in id and leave that photo for the next
   night. Other photos still go ahead.
3. Do this **before** deleting old walk-ins, so a walk-in is never removed with its photo still
   stored.
4. The existing `gate_log.purge` audit row gets a `photos` count. It is still written only when
   something was deleted, and never with ids, names or keys.
5. A second run the same night deletes nothing more.

Put the cutoff in a pure, tested helper, like `gateLogCutoff`.

### D. Web

1. **Settings, Gate section:**
   - a checkbox, "Let guards take a photo of walk-in visitors", with this hint: "Optional for
     each visitor. Shown only to the resident deciding and to staff who can see the gate log.";
   - a select, "Delete photos after": 7, 14, 30, 60 or 90 days, defaulting to 30.

   The checks go in `gateSettingsRules.ts`.
2. **Gate screen** (`GatePage.tsx`), walk-in form, only when photos are on:
   - a "Take photo" button (camera input). The guard can retake or remove the photo before
     saving.
   - Above it, this notice, for the guard to show the visitor (default wording Claude's call;
     Legal to review):

     > The guard may take a photo of you. It is shown only to the resident you're visiting
     > and the estate's staff, and deleted after {days} days. You can ask not to have a photo
     > taken.

   The gate screen needs to know whether photos are on, and the number of days. Add them to a
   response it already loads, and say which in your plan. Don't add a route that returns the
   whole settings section.
3. **The walk-in card** on the gate screen and in `StaffVisitorsPage.tsx` shows the photo
   (`PrivateFilePreview`) when `hasPhoto`.
4. **Resident:** while they can answer, `TenantVisitorsPage.tsx` and `WalkInAnswerPage.tsx`
   show the photo above the approve and reject buttons. Once answered, it's gone.

## Tests that must exist

**Unit**

1. `readGateSettings` and `validateGateSettings` for the two fields:
   - defaults `false` and `30`;
   - `"true"`, `"30"`, `45` and missing fields are rejected on save, and read as the default.
2. The photo cutoff helper: a photo exactly `days` days old is kept, and one a minute older is
   deleted. Check at least 7 and 90 days.
3. Frontend: the two new form fields, and the notice text with the number of days.

**E2E** (a new file; set `createdAt` directly to age a photo, don't fake the clock)

4. **Off by default:**
   - uploading a `WALK_IN_PHOTO` is `409 VISITOR_PHOTOS_OFF`, and no `Upload` row exists;
   - a photo uploaded while on, then used after switching off, is `409`, and no walk-in is
     created.
5. **On:**
   - a guard uploads a photo and records a walk-in with it; the gate and staff views say
     `hasPhoto: true`;
   - a PDF is `415`;
   - a user without `gate:record` gets `403` on upload;
   - the same upload on a second walk-in is `422 UPLOAD_INVALID`, as is an upload of another
     purpose.
6. **The resident:**
   - while they can answer, the photo route returns the image bytes, and `hasPhoto` is true;
   - after they approve, the route is `404` and `hasPhoto` is `false`;
   - a resident of another unit gets `404`.
7. **The answer link:** the same two cases as test 6, through `/public/walk-ins/:token/photo`.
   After the guard decides, it is also `404`.
8. **Staff:**
   - a manager gets the photo through `/uploads/:id/content`;
   - a guard limited to another property gets `404`;
   - a staff member without `gate:view` or `gate:record` gets `404`.
9. **Nowhere else:** after a walk-in with a photo, none of these contains the upload id or
   `hasPhoto`:
   - the resident's SMS text and in-app notice;
   - the CSV export and the gate log report;
   - the audit row for the walk-in, if there is one.
10. **Deleting:** with two organisations, one at 7 days and one at 90:
    - photos older than their organisation's days are deleted: the file is gone, the `Upload`
      row is gone, `photoUploadId` is `null`, and the walk-in itself stays;
    - newer photos stay;
    - an organisation with `logRetentionMonths: null` still has its old photos deleted;
    - an organisation that switched photos off after taking some still has them deleted;
    - the audit row's `photos` count is right, and a second run deletes nothing.
11. **Settings:** an Owner saves both fields, reads them back, and the change is audited.
    `"true"`, `"30"`, `45` and each missing field are `422`.

## What the owner sees

- **Off by default.** An estate that wants photos switches them on in Settings, Gate, and picks
  how long they're kept (30 days unless changed).
- **The guard can take one photo of a walk-in, or skip it.** The gate screen shows the
  visitor a short notice first.
- **The resident sees the photo while deciding;** the office sees it in the gate log until
  it's deleted. It never goes out by SMS, export or report.

## Legal / Compliance

- **Photos of visitors are personal data** under the Data Protection Act 2019. A photo used
  to identify someone may count as sensitive (biometric) data. Built mild, by the owner's
  decision of 2026-12-06:
  - off by default;
  - optional for each visitor, with a notice before the photo is taken;
  - shown to as few people as possible;
  - deleted after 30 days by default.

  An organisation that switches photos on takes on the notice at its gate. Legal to confirm
  the legal basis, the default period and the notice wording. Legal's answer changes defaults
  or wording, not the design.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **`GET /gate/walk-ins` returns `{ data, meta }` itself.** Using `meta` for the photo
   settings is fine: `maintenance.service.ts` already adds `counts` to its `meta`. But the
   controller must return the object directly, not inside `ok(...)`, which would give
   `{ data: { data, meta } }`. Update the frontend type for that response.
2. **Upload the photo only when the guard saves the walk-in,** not when it is picked. Taking,
   retaking and removing only change the preview on the guard's screen. That way a photo of
   someone who is never recorded is never stored. If the save fails after the upload,
   `upload-cleanup` removes the unattached file; that's acceptable.
3. **No general unchecked reader in `UploadsService`.** Add a narrow
   `walkInPhotoContent(orgId, uploadId)`, like `vendorJobPhotoContent`. It returns only an
   attached `WALK_IN_PHOTO` of that organisation, and `404` otherwise. The resident and
   answer-link routes use it after their own checks.
4. **The answer link loads its photo through the API client,** as a blob URL, like the
   resident's page. Don't write `<img src="/api/v1/...">`: the client's base URL comes from
   `VITE_API_BASE_URL` (`lib/api/client.ts`). Revoke blob URLs when the photo goes away or the
   page closes.
5. **Test the resized-copy exclusion.** In e2e test 8, `GET /uploads/:id/content?w=<a valid
   width>` on a walk-in photo answers with `Cache-Control: private, no-store`, and no resized
   copy is stored. Otherwise the nightly deletion would leave copies behind.
6. **The purge's result and audit keep slice 6's shape:**
   - `organisations` still lists only organisations where something was deleted. Slice 6's
     `toEqual([])` and `toHaveLength(1)` assertions must pass without being edited.
   - The audit row adds `photos`. `cutoffDay` is `null` when the gate log is kept for ever.
7. **The photo step and the log steps don't stop each other.** An unexpected error in the
   photo step for one organisation is logged with the organisation id. That organisation's log
   steps still run, and the same holds the other way round.

## Progress

Built on 2026-12-07 with all seven plan review changes applied.

### What was built
- **Schema & migration (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270116090000_walk_in_photo/migration.sql`):**
  - Added `WALK_IN_PHOTO` to `UploadPurpose`, nullable unique `WalkIn.photoUploadId` (`@db.Uuid`, FK to `uploads(id) ON DELETE SET NULL`), and back-relation `Upload.walkIn`.
  - Applied to both `hodi_dev` and `hodi_test` and regenerated Prisma Client.
- **Gate settings (`backend/src/modules/gate/gate-settings.ts`, `backend/src/modules/organizations/organizations.dto.ts`):**
  - Added `visitorPhotos` (boolean, default `false`) and `visitorPhotoDays` (7 | 14 | 30 | 60 | 90, default `30`) with strict validation (no coercion) in both `GateSettingsDto` and `validateGateSettings`.
- **Upload & read access (`backend/src/modules/files/uploads.controller.ts`, `backend/src/modules/files/uploads.service.ts`):**
  - Allowed `WALK_IN_PHOTO` in `UploadBodyDto`, `UPLOAD_PERMS` (`gate:record`), and `IMAGE_ONLY_PURPOSES` (JPEG/PNG/WebP, ≤ 5 MB, PDF → `415`).
  - Refuses `POST /uploads` for `WALK_IN_PHOTO` with `409 VISITOR_PHOTOS_OFF` when `visitorPhotos` is off before storing anything.
  - Added explicit `WALK_IN_PHOTO` branch in `canRead` (`gate:view` or `gate:record` + `propertyScope()` on the walk-in's property, otherwise `404`).
  - Excluded `WALK_IN_PHOTO` from `contentVariant` so `?w=...` never creates resized copies or caches them (`Cache-Control: private, no-store`).
  - Added narrow `walkInPhotoContent(orgId, uploadId)` returning only an attached `WALK_IN_PHOTO` of that organisation (`404` otherwise).
- **Walk-ins & photo routes (`backend/src/modules/gate/gate.module.ts`, `gate.dto.ts`, `walk-ins.service.ts`, `walk-ins.controller.ts`, `tenant-portal.service.ts`, `tenant-portal.controller.ts`):**
  - `POST /gate/walk-ins` accepts optional `photoUploadId`; refuses with `409 VISITOR_PHOTOS_OFF` when photos are off, or attaches in-transaction via `uploads.attach(tx, ..., 'WALK_IN_PHOTO', 'photoUploadId')` (`422 UPLOAD_INVALID` otherwise).
  - Added `hasPhoto` to all four views (`toGateView` and `toStaffView` also include `photoUploadId`; `toResidentView` and `toPublicView` expose only `hasPhoto`, and only while `isResidentAnswerOpen`).
  - `GET /gate/walk-ins` returns `{ data, meta: { visitorPhotos, visitorPhotoDays } }` directly (not wrapped in `ok()`).
  - Added `GET /tenant/accounts/:id/walk-ins/:walkInId/photo` and `GET /public/walk-ins/:token/photo` (rate-limited), both streaming via `sendFile` only while `isResidentAnswerOpen`, otherwise `404`.
  - Kept photos, upload IDs, and `hasPhoto` out of SMS, push, in-app notices, CSV exports, gate reports, and audit rows.
- **Nightly photo deletion (`backend/src/modules/gate/gate-log-retention.ts`, `gate-log-purge.service.ts`):**
  - Added pure `visitorPhotoCutoff(now, days)` helper.
  - Added Step 0 in `GateLogPurgeService.purgeExpired` before Steps 1–5, running for every organisation even when `logRetentionMonths === null` and even after `visitorPhotos` is switched off. Deletes the stored file via `ObjectStorage.delete`, then sets `photoUploadId = null` and deletes the `Upload` row in one transaction. Storage delete errors are logged with `walkInId` and skipped for the next night; photo and log steps have independent `try/catch` blocks so neither stops the other.
  - Added `photos` to `GateLogPurgeOrgResult` and the `gate_log.purge` audit row (`cutoffDay: null` when `logRetentionMonths === null`); `organisations` lists only organisations where at least one item was deleted.
- **Frontend (`frontend/src/features/uploads/api.ts`, `gate/types.ts`, `gate/gateSettingsRules.ts`, `settings/OrganizationPage.tsx`, `gate/GatePage.tsx`, `gate/StaffVisitorsPage.tsx`, `tenant/TenantVisitorsPage.tsx`, `gate/WalkInAnswerPage.tsx`):**
  - Added `visitorPhotos` checkbox + hint and `visitorPhotoDays` select (7, 14, 30, 60, 90) in Settings → Gate.
  - Updated `GatePage.tsx` to read `{ data, meta }` from `GET /gate/walk-ins`, show the visitor notice and camera input when enabled, preview locally (retake/remove) and upload only when the guard submits, and render `PrivateFilePreview` on walk-in cards.
  - Rendered `PrivateFilePreview` on `StaffVisitorsPage.tsx`, `TenantVisitorsPage.tsx` (while open), and `WalkInAnswerPage.tsx` (while open, loading via the API client blob URL with automatic revocation on close/unmount).
- **Tests:**
  - Added backend unit tests 1–2 in `backend/src/modules/gate/visitor-photos.spec.ts`, frontend unit test 3 in `frontend/src/features/gate/gateSettingsRules.test.ts`, and backend E2E tests 4–11 (including `?w=480` no-variant / `no-store` verification in test 8) in `backend/test/gate-visitor-photos.e2e-spec.ts`.
  - Updated the 7 existing whole-section gate settings test files (`gate-privacy-settings.spec.ts`, `gate-log-retention.spec.ts`, `gate-arrears.spec.ts`, `gate-privacy-settings.e2e-spec.ts`, `gate-log-retention.e2e-spec.ts`, `gate-arrears-rule.e2e-spec.ts`, `gateSettingsRules.test.ts`) to include `visitorPhotos` and `visitorPhotoDays`.

### Checks run
- `backend/`: `prettier --write` on touched files, `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (94 files, 520 tests passed), `npm run build`, and full `npm run test:e2e` (**76 files, 595 tests passed**).
- `frontend/`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck`, `npm test` (91 files passed), `npm run build`.
- Working tree left uncommitted; `hodi_app/` and `mobile/` untouched.

### Fixed after review (Claude)

- **A walk-in could be deleted with its photo still stored.** If deleting a photo's file failed
  (for example, storage briefly unavailable), the same night's step 3 could still delete that
  walk-in once it passed the gate-log cutoff. The file and its attached `Upload` row would then
  stay for ever: `upload-cleanup` only removes unattached files, and nothing would point at
  them. Step 3 now deletes only walk-ins with `photoUploadId: null`, so the walk-in waits until
  its photo is gone. New e2e test: a 200-day-old walk-in at 6 months' retention, with the
  storage delete failing once.
  - The first run keeps the walk-in, the `Upload` row and the file. It failed before the fix
    ("expected null not to be null").
  - The next run deletes all three (`photos: 1`, `walkIns: 1`).
- **Mutation check** (21 mutants on `uploads.service.ts`, `walk-ins.service.ts`,
  `gate-log-purge.service.ts`, `gate-settings.ts`, `gate-log-retention.ts`; files restored and
  md5-verified): **all 21 killed.** They included:
  - the off checks on upload and on recording;
  - `canRead`'s permission and property scope;
  - the resized-copy exclusion and the missing `attach`;
  - `hasPhoto` ignoring "can still answer", in both the resident and the public view;
  - the resident's own-unit and still-open checks, and the answer link's still-open check;
  - the gate screen's `meta`;
  - the purge's photo cutoff, per-organisation days, file delete and `Upload` row delete;
  - log steps running for keep-for-ever organisations;
  - photos missing from the total;
  - skipping organisations with photos switched off;
  - the cutoff helper and reading invalid day values.
- **Checks:**
  - backend Prettier, typecheck and lint pass; 520 unit tests;
  - the whole e2e suite: 76 files and 596 tests, including the new one;
  - frontend typecheck and lint; 884 frontend tests.

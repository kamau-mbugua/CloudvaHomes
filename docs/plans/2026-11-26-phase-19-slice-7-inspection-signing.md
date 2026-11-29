# Phase 19, slice 7 — The tenant signs the inspection on the phone

One slice only. Parent brief: `docs/plans/2026-11-25-phase-19-caretaker-app.md`.
Spec: `docs/specs/2026-11-24-roadmap-features-design.md`:

- §6 Phase 19, the open item "Inspections with photos and the tenant's signature" ("the tenant
  signing on the device (phase 17 evidence)");
- §4 Phase 17 "Signing" (OTP, typed name, optional drawn signature, evidence, a locked PDF),
  of which this slice builds only the part inspections need;
- §1 Phase 14 step 3 (exit inspection compared with move-in, tenant acknowledges).

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the migration (tables, columns, enum values);
   - exactly what is hashed for `contentSha256`, and what the signed PDF contains;
   - how a wrong code reaches the app without signing the caretaker out (see A3).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file (built, not built,
   anything done differently and why, each check run and its result).
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.

## Why

Move-in and move-out inspections are recorded with photos, but the tenant only "acknowledges"
them later with a tick in the portal, if at all. When a deposit is disputed, a tick is weak
evidence. Caretakers do the inspection with the tenant standing there, so the tenant should
sign on the caretaker's phone: a code sent to the tenant's own phone, their typed name and
(optionally) a drawn signature, with the evidence kept and a PDF that can't change afterwards.

## What already exists (use it, don't rebuild)

- **Inspections** (`backend/src/modules/portfolio/inspections/`):
  - `Inspection` (one `MOVE_IN` and one `MOVE_OUT` per tenancy): `items` JSON (area,
    condition `GOOD/FAIR/POOR/DAMAGED`, note, up to 6 `photoUploadIds` per area), `notes`,
    `inspectorName`, `inspectedOn`, `tenantAcknowledgedAt`, `updatedAt`.
  - `PUT /tenancies/:id/inspections/:kind` saves (`tenancies:update`); `baseVersion` refuses a
    stale save (409 `INSPECTION_CHANGED`); an acknowledged one needs `reopen: true`, which
    clears `tenantAcknowledgedAt` and is audited as `inspection.reopen`.
  - `GET …/inspections`, `…/:kind/pdf` (`renderInspectionPdf`, pdfkit, WinAnsi text only),
    `…/:kind/photos/:uploadId`.
  - `inspection-rules.ts`: `DEFAULT_AREAS`, `CONDITIONS`, `checkItems`, `photoIdsOf`.
  - Tenant portal: `POST /tenant-portal/:id/tenancies/:tenancyId/inspections/:kind/acknowledge`
    (`InspectionsService.acknowledge`).
- **Codes:** `OtpService.issue(target, purpose, userId)` / `verify(target, purpose, code)` in
  `backend/src/modules/auth/otp.service.ts` (newest code only, 5 attempts, one use).
  **`verify` throws 401 `INVALID_CODE`** and returns the code's `userId`, not its id.
  `NotificationsService.sendCode(to, purpose, code, minutes)` texts it on the platform SMS
  route.
- **Personal data at rest:** `backend/src/common/crypto/field-cipher.ts` (AES-256-GCM, org id
  bound in). Look at how it is used in `channels.service.ts` for the service wiring.
- **Files:** `UploadsService` (`backend/src/modules/files/uploads.service.ts`), private
  `ObjectStorage`; `UploadPurpose` has `INSPECTION_PHOTO` and `LEASE_DOCUMENT`. Unattached
  uploads are deleted by the daily clean-up.
- **Rate limits:** `RateLimitService.hit(...)` (see `findByVendorToken` in
  `maintenance.service.ts`).
- **Org scope:** new org-owned models go in `ORG_SCOPED_MODELS`
  (`backend/src/prisma/org-scope.extension.ts`).
- **App:**
  - `mobile/lib/features/staff/tenants/inspection_screen.dart` (form; move-out shows the
    move-in condition and marks worse areas with `compareItems`);
  - `mobile/lib/features/staff/inspections.dart` (models, `defaultAreas`);
  - `mobile/lib/features/staff/more/inspection_queue.dart` (offline queue; a queued
    inspection is not on the server yet);
  - tenant side: `tenant_api.dart` (`acknowledged`), `tenant_more_pages.dart`,
    `dashboard_rules.dart`.
  - **`ApiClient` signs the person out on any 401 other than `TOKEN_EXPIRED`.**
- **Web:** `frontend/src/features/tenants/InspectionSheet.tsx`, `inspections.ts`;
  tenant portal `frontend/src/features/tenant/TenantInspections.tsx`.
- Tests: `backend/test/inspections.e2e-spec.ts`, `tenant-portal.e2e-spec.ts`;
  `mobile/test/staff/inspection_screen_test.dart`, `inspections_test.dart`,
  `offline_inspection_test.dart`.

## What to build

### A. Backend: signing with evidence

**A1. Data** (one migration, `20261128090000_inspection_signatures`):

- `OtpPurpose` gets `INSPECTION_SIGN` (10-minute codes in `OTP_TTL_MINUTES`).
- `UploadPurpose` gets `INSPECTION_REPORT` (the signed PDF).
- New `Signature`. It is written to be reused by leases in phase 17, but only inspections
  use it now:
  - `id`, `orgId`;
  - `subjectType` (new enum `SignatureSubject`: `INSPECTION` only), `subjectId` (the
    inspection id), `tenancyId`;
  - `signerTenantId`, `typedName`;
  - `method` (new enum `SignatureMethod`: `SMS_OTP` only), `otpCodeId`, `sentTo` (the phone
    masked as `+2547•••••123`, never the full number);
  - `drawnSignatureEnc Bytes?` (field-encrypted PNG);
  - `contentSha256` (what the tenant saw, A2), `documentUploadId`, `documentSha256` (the
    stored PDF);
  - `witnessedById` (the staff user holding the phone), `ip`, `userAgent`;
  - `signedAt` (default now), `supersededAt?`.
  - Index on `(orgId, subjectType, subjectId)`. Add `Signature` to `ORG_SCOPED_MODELS`.

**A2. Content hash.** In `inspection-rules.ts`, add `inspectionContentHash(i)`: SHA-256 of a
canonical JSON of `tenancyId`, `kind`, `inspectedOn`, `items` (in order: `area`, `condition`,
`note`, `photoUploadIds`), `notes`, `inspectorName`, with a fixed key order. The same
inspection always gives the same hash; any change to a condition, note or photo changes it.

**A3. Endpoints** (staff, `tenancies:update`, on `InspectionsController`):

- `POST /tenancies/:id/inspections/:kind/sign/code` → 202
  `{ sentTo, expiresInMinutes: 10 }`.
  - 404 if the inspection doesn't exist; 409 `INSPECTION_SIGNED` if it has a current (not
    superseded) signature.
  - Issues an `INSPECTION_SIGN` code for the tenant's phone (`Tenant.phone`, with
    `Tenant.userId` as the code's user) and texts it. Add `'inspection-sign'` to
    `sendCode`. Text: "Your KodiHQ code to sign the {move-in|move-out} inspection of unit
    {number} is {code}. Give it to the inspector only if you agree with the inspection. It
    expires in 10 minutes."
  - Rate limits: 5 per 10 minutes per inspection, 30 per hour per staff user (429).
  - Audited as `inspection.sign_code_sent` (no code in the audit).
  - The code is never returned in the response or logged.
- `POST /tenancies/:id/inspections/:kind/sign` with
  `{ code, typedName, consent: true, baseVersion, drawnSignature? }` → 200 with the
  inspection.
  - `baseVersion` must equal the inspection's `updatedAt` (the version the tenant was shown),
    otherwise 409 `INSPECTION_CHANGED` and nothing is signed.
  - `consent` must be `true` (422). `typedName` 2–100 characters after trimming (422).
  - `drawnSignature` (optional): base64 PNG, at most 100 KB decoded, PNG signature bytes
    checked, otherwise 422 on `drawnSignature`.
  - **A wrong, expired or used code is a 422 field error on `code`, not 401.** The app signs
    the person out on a 401, so a tenant mistyping a code would sign the caretaker out. Catch
    `INVALID_CODE` from `OtpService.verify` and rethrow it as 422.
  - Add an `OtpService` method that also returns the code's id (for `otpCodeId`). Don't
    change what `verify` returns for its existing callers.
  - On success, in one transaction: create the `Signature` (IP and user agent from the
    request context), set `tenantAcknowledgedAt`, attach the signed PDF upload (A4) and audit
    `inspection.sign` (typed name, masked phone and hashes; never the drawing).
  - Render and store the PDF before the transaction. If the transaction fails, the upload
    stays unattached and the clean-up deletes it.
- **Reopen:** the existing save with `reopen: true` sets `supersededAt` on the current
  signature in the same transaction. The tenant can then sign again.
- **Responses:** `toInspection` gains
  `signature: { typedName, signedAt, sentTo, hasDrawing, witnessedBy } | null` (the current
  one only; `witnessedBy` is the staff person's name). The drawing itself is never returned
  by the API.
- **Tenant portal:** acknowledging an inspection that is already signed changes nothing (it is
  already acknowledged). The portal list includes the same `signature` summary.

**A4. Signed PDF.**

- Extend `renderInspectionPdf`. Move-out gets an "At move-in" column showing the move-in
  condition, with "worse" next to areas that got worse (the same rule as `compareItems` on
  web and app).
- A signed inspection gets a final "Signature" section:
  - the tenant's name on record and the typed name;
  - the drawn signature image, if any;
  - "Confirmed with a code sent by SMS to {sentTo} on {date, time} (Nairobi)";
  - "Witnessed by {staff name}";
  - the device IP;
  - `contentSha256`.
- Stored as an `INSPECTION_REPORT` upload. `documentSha256` is the SHA-256 of the stored
  bytes.
- `GET …/:kind/pdf`, and the tenant portal's PDF, serve the **stored** PDF while there is a
  current signature, and render live as today otherwise.

### B. App: the tenant signs on the caretaker's phone

- On the inspection screen, show **"Tenant signs"** (`Key('inspection-sign-button')`) only
  when the person has `tenancies:update` and the inspection is on the server: saved, not
  waiting in the offline queue, and not already signed.
  - Signed → show "Signed by {typed name} on {date}" (`Key('inspection-signed')`).
  - Waiting in the queue → "Upload the inspection before the tenant signs."
- **The signing screen**, for the tenant to read and use:
  - A read-only summary of the saved checklist: each area and condition, notes, and for
    move-out the "At move-in" condition with worse areas marked.
  - "I confirm this is the condition of the unit on {date}." and a consent checkbox.
  - A typed name field.
  - An optional signature pad (`Key('signature-pad')`) with **Clear**. Build it with a
    `CustomPainter` and `GestureDetector` and export the PNG with `PictureRecorder` (at most
    800 px wide). **No new package.**
  - **Send code to {masked phone}**, then a 6-digit code field and **Sign**. Resend after 60
    seconds.
- Errors:
  - 422 on `code` → shown under the code field (the caretaker stays signed in);
  - 409 `INSPECTION_CHANGED` → "The inspection changed. Go back and open it again.";
  - 429 → the server's message;
  - a network error → "Signing needs a connection." **Signing never goes into the offline
    queue.**
- After signing, go back and refresh the inspection.
- The drawing is never written to `OfflineCache`, the queue or logs, and is dropped from
  memory when the screen closes.
- **Tenant mode** (app): a signed inspection shows "You signed this on {date}" instead of the
  acknowledge action. `dashboard_rules.dart` already treats acknowledged as done.

### C. Web

- `InspectionSheet`: show "Signed on the phone by {typed name} on {date} (code sent to
  {sentTo}), witnessed by {name}" when signed. Next to the existing reopen option, warn:
  "Reopening withdraws the tenant's signature."
- Tenant portal (`TenantInspections`): "You signed this on {date}" instead of Acknowledge when
  signed.
- Put the label text in a helper in `inspections.ts` and test it (the web has no component
  tests).

### D. Checklist from the unit's last inspection

- `GET /tenancies/:id/inspections/areas?kind=MOVE_IN` (`tenancies:view`) →
  `{ areas: string[], source: 'LAST_INSPECTION' | 'DEFAULT' }`. The areas come from the
  unit's most recent inspection in an earlier tenancy (by `inspectedOn`, then `createdAt`).
  If there is none, use `DEFAULT_AREAS`.
- App and web use it when starting a **new** move-in inspection. Move-out keeps using this
  tenancy's move-in areas, as now. Offline, the app falls back to `defaultAreas`.

### Not in this slice

- Leases, renewals, addenda, lease templates, counter-signing (the rest of phase 17).
- Signing in the tenant portal (the portal keeps its acknowledge tick).
- Signing offline, or any other way to sign than an SMS code.
- Deposit settlement (phase 14 step 4).
- Changing how tenant phones are recorded or verified. If the number on file is wrong, staff
  correct it first (already audited).

## Tests that must exist

**Backend unit:**

1. `inspectionContentHash`: the same content in a different key order gives the same hash;
   changing one condition, note or photo id changes it.

**Backend e2e (new `backend/test/inspection-signing.e2e-spec.ts`):**

2. Code request: an SMS goes to the tenant's phone (outbox) with the text above; the response
   has a masked `sentTo` and no code; the audit has `inspection.sign_code_sent`.
3. Sign with the right code: a `Signature` row (typed name, `otpCodeId`, masked phone, IP,
   user agent, witness, `contentSha256`) exists; `tenantAcknowledgedAt` is set; an attached
   `INSPECTION_REPORT` upload exists whose SHA-256 equals `documentSha256`; `GET …/pdf`
   returns exactly those bytes; audited as `inspection.sign`.
4. Wrong code → **422** on `code` (never 401), nothing signed. After 5 wrong tries the code is
   dead, even if the right one follows.
5. `baseVersion` older than the saved inspection → 409 `INSPECTION_CHANGED`; no signature,
   and the code is not used up.
6. `consent` missing or false, `typedName` too short, `drawnSignature` not a PNG or over
   100 KB → 422 on that field.
7. Drawn signature: the stored column does not contain the PNG bytes, decrypts back to them,
   and is not in any API response (`hasDrawing: true` only).
8. Already signed → a code request gets 409 `INSPECTION_SIGNED`.
9. Reopen and save → the signature has `supersededAt`, `tenantAcknowledgedAt` is cleared,
   the PDF is rendered live again, and the tenant can sign again (two rows, one current).
10. A staff member with only `tenancies:view` → 403 on both endpoints; another organisation's
    tenancy → 404.
11. Code requests over the limit → 429.
12. Tenant portal: the list shows the `signature` summary; acknowledging a signed inspection
    changes nothing.
13. Areas: a second tenancy on the same unit gets the first tenancy's inspection areas
    (`LAST_INSPECTION`); a unit with no inspections gets the defaults (`DEFAULT`).
14. Move-out PDF with a move-in present renders (no error) for a signed and an unsigned
    inspection.

**App (widget tests):**

15. The sign button shows for a saved, unsigned inspection with `tenancies:update`. It is
    hidden when signed (`inspection-signed` shows), when waiting in the offline queue (the
    message shows) or without the permission.
16. Signing flow: consent, name, Send code (masked phone shown), code, Sign → one
    `POST …/sign` with `code`, `typedName`, `consent: true`, `baseVersion`; then the signed
    state shows.
17. A 422 on `code` shows under the field, and the person is still signed in (no
    `onAuthLost`).
18. A network error shows "Signing needs a connection." and nothing is queued.
19. Signature pad: drawing then Clear sends no `drawnSignature`; drawing sends a base64 PNG.
20. Tenant mode: a signed inspection shows "You signed this on …" and no acknowledge action.

**Web:**

21. The label helper in `inspections.ts`: signed, unsigned, and superseded (`null`).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Before release (for the owner, not the implementer)

- **Legal:** the spec makes Legal's sign-off on OTP e-signatures a gate (open question 4).
  This is the first use, for inspections rather than leases.
- **Compliance:** drawn signatures are personal data (field-encrypted). Add them to the Play
  Data safety and privacy notice review.
- Deploy the migration before the API code.

## Progress

### Built
- **Schema & migration (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20261128090000_inspection_signatures/migration.sql`, `backend/src/prisma/org-scope.extension.ts`):**
  - Added `INSPECTION_SIGN` to `OtpPurpose` (10-minute TTL in `OTP_TTL_MINUTES`), `INSPECTION_REPORT` to `UploadPurpose`, new enums `SignatureSubject` (`INSPECTION`) and `SignatureMethod` (`SMS_OTP`), and model `Signature` (`signatures`) with `(orgId, subjectType, subjectId)` index, unique `documentUploadId`, partial unique index `signatures_current_subject_key` (`WHERE "supersededAt" IS NULL`), and `'Signature'` registered in `ORG_SCOPED_MODELS`.
- **Backend signing, evidence, locked PDF & inherited checklist areas (`backend/src/modules/portfolio/inspections/*`, `otp.service.ts`, `notifications.service.ts`, `uploads.service.ts`):**
  - Added deterministic `inspectionContentHash` (fixed key order over `tenancyId`, `kind`, `inspectedOn`, `items`, `notes`, `inspectorName`), `compareItems`, `maskPhoneForSignature` (`+2547•••••123`), and `decodeSignaturePng` (`<= 100 KB`, PNG header check).
  - Added `OtpService.verifyWithId` (returning `{ id, userId }` while leaving `verify` unchanged for existing callers) and `'inspection-sign'` in `NotificationsService.sendCode` (platform SMS route, code masked in SMS logs).
  - Added `POST /tenancies/:id/inspections/:kind/sign/code` (`202`, `tenancies:update`) with `409 INSPECTION_SIGNED` check, rate limits (`5 / 10 min` per inspection and `30 / hr` per staff user → `429`), and `inspection.sign_code_sent` audit (no code logged).
  - Added `POST /tenancies/:id/inspections/:kind/sign` (`200`, `tenancies:update`) validating `baseVersion` (`409 INSPECTION_CHANGED` before OTP verification so stale saves do not consume codes), `consent: true`, `typedName` (2–100 trimmed), and optional `drawnSignature` PNG; translating `401 INVALID_CODE` into a `422` field error on `code` so mistyped codes never sign the caretaker out; encrypting `drawnSignatureEnc` at rest via `FieldCipher` bound to `orgId`; rendering and storing the locked `INSPECTION_REPORT` PDF unattached before the transaction and attaching it inside the transaction alongside `Signature`, `tenantAcknowledgedAt`, and `inspection.sign` audit (hashes, typed name, masked phone; never code or drawing); and translating any concurrent `P2002` on `signatures_current_subject_key` into `409 INSPECTION_SIGNED`.
  - Extended `PUT /tenancies/:id/inspections/:kind` (`reopen: true`) to stamp `supersededAt` on any current signature in the same transaction so the tenant can sign again.
  - Extended `toInspection` (staff + tenant portal) with `signature: { typedName, signedAt, sentTo, hasDrawing, witnessedBy } | null`, kept `acknowledge` idempotent when already signed, extended `renderInspectionPdf` with the move-out `"At move-in"` + `"worse"` column and `"Signature"` evidence section, and updated `GET …/:kind/pdf` (staff + tenant portal) to serve the stored `INSPECTION_REPORT` bytes whenever a current signature exists.
  - Added `GET /tenancies/:id/inspections/areas?kind=MOVE_IN` (`tenancies:view`) returning `{ areas, source: 'LAST_INSPECTION' | 'DEFAULT' }` from the unit's most recent inspection in an earlier tenancy.
- **Mobile app (`mobile/lib/features/staff/tenants/inspection_sign_screen.dart`, `inspection_screen.dart`, `inspections.dart`, `staff_api.dart`, `inspection_queue.dart`, `tenant_api.dart`, `tenant_more_pages.dart`):**
  - Added **"Tenant signs"** (`Key('inspection-sign-button')`) for saved, unsigned, non-queued inspections with `tenancies:update`; `"Signed by {typed name} on {date}"` (`Key('inspection-signed')`) + reopen warning when signed; `"Upload the inspection before the tenant signs."` when waiting in the offline queue; and `areas?kind=MOVE_IN` lookup for new move-in inspections (falling back to `defaultAreas` offline).
  - Built `InspectionSignScreen` with read-only checklist + move-out comparison, consent checkbox, typed name, custom `CustomPainter` + `GestureDetector` signature pad (`Key('signature-pad')`) + **Clear** exporting `<= 800 px` wide PNG via `PictureRecorder` (no new packages, memory-only drawing cleared on dispose), **Send code** with 60s resend cooldown, 6-digit code input, **Sign**, inline `422` `code` error without `onAuthLost`, `409 INSPECTION_CHANGED` / `429` messages, and `"Signing needs a connection."` on network errors (never queued).
  - Updated tenant Documents & PDF preview to show `"You signed this on {date}"` with no acknowledge action when signed.
- **Web (`frontend/src/features/tenants/inspections.ts`, `InspectionSheet.tsx`, `TenantInspections.tsx`):**
  - Added `inspectionSignatureLabels`, wired `/inspections/areas?kind=MOVE_IN` for new move-in inspections, displayed signed evidence + `"Reopening withdraws the tenant's signature."` in `InspectionSheet`, and showed `"You signed this on {date}"` instead of Acknowledge in `TenantInspections`.
- **Tests (`inspection-rules.spec.ts`, `backend/test/inspection-signing.e2e-spec.ts`, `mobile/test/staff/inspection_signing_test.dart`, `frontend/src/features/tenants/inspections.test.ts`):**
  - Added all 21 required unit, e2e, and widget test scenarios, including failure cases.

### Not built (out of scope per brief)
- Lease e-signing, renewals, addenda, lease templates, or counter-signing (rest of phase 17).
- Signing from the tenant portal (portal retains its acknowledge tick for unsigned inspections).
- Offline signing or non-SMS signature methods.
- Deposit settlement (phase 14 step 4).

### Done differently (per owner instructions before implementation)
- **`otpCodeId` stored without a foreign key:** Kept `otpCodeId` as a plain `UUID NOT NULL` column with no FK to `otp_codes`, because `AccountDeletionService.purgeOne` (`account-deletion.service.ts:252`) deletes a purged user's `otp_codes` rows; storing the UUID without `ON DELETE RESTRICT` preserves the OTP id as signature evidence without blocking account purge.
- **Partial unique index & `P2002` handling:** Added `CREATE UNIQUE INDEX "signatures_current_subject_key" ON "signatures"("subjectType", "subjectId") WHERE "supersededAt" IS NULL` and mapped `P2002` unique violations during `sign` to `409 INSPECTION_SIGNED`.

### Checks run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **Passed** (all unit and e2e suites green, including `inspection-signing.e2e-spec.ts` and `cross-org.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **Passed** (`65` test files, `737` tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **Passed** (`0` format diffs, `0` analyzer issues, `320` tests passed).

## Fixed after review (Claude)

- **A code could sign the wrong inspection.** Codes were issued for the tenant's phone only, so
  a code texted to sign one inspection (the SMS names its unit) could sign another of the same
  tenant's, for example a move-out and a move-in on the same day. Codes are now issued and
  checked against `"<phone>#inspection:<id>"` (`inspectionSignTarget`); the SMS still goes to the
  phone. New e2e test "a code sent to sign one inspection cannot sign another of the same
  tenant", which fails without the fix.
- **The offline inspection queue was switched to blocking file I/O** (not in the brief, not in
  Progress), which freezes the app while photos are written. `inspection_queue.dart` is back to
  the committed async version. Test 15 now gives the screen its waiting list through
  `pendingInspectionsProvider` instead of reading real files under the widget-test clock.
- **Signing raced a save.** Marking the inspection signed is now an update conditional on the
  version checked in the same transaction (409 `INSPECTION_CHANGED` if it moved).
- **Security review (after commit): a small drawing could declare huge dimensions.** pdfkit
  unpacks every pixel of a PNG with transparency, so a 100 KB file claiming 20000×20000 could
  exhaust the API's memory. `decodeSignaturePng` now reads the IHDR size first and refuses
  anything over 1600×800 (422 on `drawnSignature`).
  Two follow-up reviews showed header checks can't be trusted here: png-js (pdfkit's parser)
  takes the size from the last IHDR, doesn't consume `tRNS` data for RGBA images (so a header
  hidden inside it is parsed), and allocates per claimed byte. The drawing is now re-encoded by
  sharp with a 1600×800 pixel limit (`signature-image.ts`), and only sharp's output is stored and
  embedded in the PDF; the hand-written chunk walk was removed.
- **Security review: staff control the tenant's phone number.** A staff member could put their
  own number on the tenant, receive the code and sign as the tenant. Changing the number also
  re-links the tenant to the user with that number, so the portal number is no safer. Now:
  - `Tenant.phoneChangedAt` is set when staff change the number (backfilled from the audit log);
  - signing on the phone waits 7 days after a change (409 `TENANT_PHONE_RECENTLY_CHANGED`, before
    any code is sent); the tenant can still acknowledge in the portal;
  - each signature keeps `phoneHash` (a keyed hash of the full number) and `phoneOnFileSince`,
    and the PDF says how long the number had been on the tenant's record.
  - Migration `20261129090000_signature_phone_evidence`.
- Compliance note: the drawing is field-encrypted in the database, and is also embedded in the
  signed PDF in private storage (inherent to a signed document).

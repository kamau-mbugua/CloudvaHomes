# Phase 17, slice 3: counter-signing and the final signed lease

The third slice. Plan: `docs/plans/2026-12-07-phase-17-plan.md`. Slice 1 built lease templates;
slice 2 (`docs/plans/2026-12-07-phase-17-slice-2-lease-signing.md`) built sending a lease and
the tenant signing it.

**The feature:**

1. After the tenant signs, a staff member counter-signs for the landlord or agency. They sign
   in, type their name, tick consent and confirm with a step-up code. They can add a drawing.
2. KodiHQ then makes the final signed lease, which has:
   - the exact pages the tenant signed;
   - a signature page;
   - an audit-trail page.
3. That file becomes the tenancy's lease document and is locked: an upload can't replace it.
4. The tenant is texted and can download it from their link or their portal.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **The final PDF reuses the frozen pages; it doesn't re-render the lease.**
   - It is the stored PDF from slice 2, byte for byte as pages, with two pages added.
   - Re-rendering could differ: the template, the rent or the tenancy may have changed since
     sending.
   - Adding pages to an existing PDF needs a library that pdfkit isn't. Add **`pdf-lib`**
     (MIT, pure JavaScript, no native parts) to the backend for this one job, and state its
     version in your plan.
   - The two new pages are drawn with pdfkit like every other document, then joined with
     `pdf-lib`.
2. **The counter-signature isn't a `Signature` row.** That model is for tenants:
   - `signerTenantId` is required;
   - a subject can have only one current signature.

   The landlord side's evidence goes on the `SignatureRequest` instead:
   - who and when;
   - the typed name;
   - the optional drawing, encrypted;
   - that a step-up code was confirmed;
   - the IP and user agent.
3. **A new status, `COMPLETED`, means both sides signed.** `SIGNED` now means "signed by the
   tenant, waiting for the landlord or agency".
4. **Who may counter-sign:** anyone with `tenancies:update`, after a step-up code
   (`requireStepUp()`). The web client already prompts for the code on
   `403 STEP_UP_REQUIRED`. The person who sent the lease may counter-sign it.
5. **Locked:**
   - once a tenancy's lease document is a final e-signed lease, `POST
     /tenancies/:id/lease-document` is `409 LEASE_E_SIGNED`;
   - sending another lease for signing is `409 LEASE_ALREADY_E_SIGNED`. Renewals (slice 4)
     will add their own kind.
6. **Replacing an earlier upload.** If the tenancy already had an uploaded lease document,
   the final PDF replaces it the way an upload does today: the old file is unattached and
   cleared by the daily clean-up. The audit entry records both ids.
7. **A request waiting for counter-signature blocks another send**
   (`409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN`). Staff can cancel it instead: the tenant
   gets an in-app notice and a text, and the tenant's `Signature` stays as evidence.
8. **Switching e-signing off doesn't stop counter-signing.** Finishing a lease the tenant
   already signed is allowed. (Slice 2 leaves the same question open for unsigned requests:
   the owner hasn't decided, so don't change it.)

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No renewals or addenda (slices 4 and 5),
   and no mobile. Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, the migration, and the `pdf-lib` version;
   - how the final PDF is built: where the frozen bytes come from, how the pages are joined,
     and what each new page shows;
   - how counter-signing checks run, and in what order, including two staff counter-signing
     at once and a cancel racing a counter-sign;
   - how the lock works on upload and on sending;
   - **the existing tests you will edit and why.** Expect only `lease-signing.e2e-spec.ts`,
     for the new statuses. List any others.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Slice 2:** `portfolio/tenancies/lease-signing.service.ts`, `.controller.ts`, `.rules.ts`
  and `.dto.ts`, plus the `SignatureRequest` model:
  - `documentUploadId` and `documentSha256` (the frozen PDF);
  - `tokenEnc`;
  - the conditional `updateMany` status changes;
  - `uploads.signatureRequestPdfContent`;
  - the tenant's `Signature` row (`subjectType: LEASE`, `subjectId`: the request).
- **Step-up:** `requireStepUp()` in `auth/decorators.ts` (used by `payouts.service.ts`).
  The e2e helper is `stepUp(t, session, phone)` in `test/helpers.ts`.
- **The tenancy's lease document:**
  - `TenanciesService.attachLeaseDocument` and `leaseDocument`;
  - `Tenancy.leaseUploadId`;
  - the `LEASE_DOCUMENT` read check in `uploads.service.ts`;
  - the tenant portal's `/tenant/accounts/:id/tenancies/:tenancyId/lease-document`.
- **Drawing a signature into a PDF:** the signature block in
  `inspections/inspection-pdf.ts` (`winAnsi`, `formatNairobiDateTime`, `doc.image(…,
  { fit })`). Decrypt a stored drawing as `inspections.service.ts` does (with
  `signatureDrawingContext`).
- **Generated files:** `UploadsService.storeGenerated` and `attach`.
- **The web:**
  - the signature requests panel in `frontend/src/features/tenants/TenancyActions.tsx`;
  - `frontend/src/features/leases/SignaturePad.tsx`;
  - `LeaseSigningPage.tsx` (`/l/:token`).

## What to build

### A. Data (migration)

1. `SignatureRequestStatus` gets `COMPLETED`.
2. `SignatureRequest` gets:
   - `countersignedAt`, `countersignedById`, `countersignTypedName`,
     `countersignDrawingEnc`, `countersignIp` and `countersignUserAgent`;
   - `finalUploadId` (unique) and `finalSha256`.

### B. Counter-signing

**`POST /tenancies/:id/signature-requests/:rid/countersign`** (`tenancies:update`), with
`{ consent: true, typedName, drawnSignature? }`. It checks, in this order:

1. The request belongs to the tenancy, in scope (`404` otherwise).
2. A step-up code was confirmed (`403 STEP_UP_REQUIRED`).
3. The status is `SIGNED` (`409 SIGNATURE_REQUEST_NOT_SIGNED` for any other).
4. The tenancy is current (`ACTIVE` or `NOTICE`, `OCCUPANCY`), else `409`.
5. Consent is `true`, and `typedName` is 2–100 characters (`422`).
6. A drawing, if any, passes `decodeSignaturePng` and `normalizeSignaturePng` (`422`).

Then it:

1. builds the final PDF (section C) and stores it with `storeGenerated` (`LEASE_DOCUMENT`);
2. in one transaction:
   - claims the request: `SIGNED` to `COMPLETED` with a conditional `updateMany`, giving `409`
     when `count` is 0;
   - attaches the final upload, and sets `finalUploadId`, `finalSha256` and the counter-sign
     fields;
   - sets `tenancy.leaseUploadId` to the final upload, unattaching any earlier one (Decision
     6);
   - writes the audit entry `lease_signing.countersigned`, with the old and new lease
     upload ids;
3. after the transaction:
   - texts the tenant (a new org SMS type `lease_signed`): "{Org} has signed your lease for
     Unit {unit}. Download the signed copy: {link}";
   - gives them an in-app notice if they have portal access.

If the transaction fails, the stored final PDF stays unattached and is cleaned up.

### C. The final PDF (`lease-final-pdf.ts`, a pure function)

**Input:**
- the frozen PDF bytes;
- the tenant's `Signature` (with the decrypted drawing);
- the counter-sign fields (with the decrypted drawing);
- the request's times;
- who sent it;
- the organisation, landlord, property and unit names.

**Output:** the frozen pages, unchanged, then two new pages.

**The signature page** has two blocks:

- **Tenant:**
  - the typed name and the drawing, if any;
  - "Confirmed with a code sent by SMS to {masked phone} on {Nairobi time}";
  - how long that number was on file;
  - the IP.
- **For the landlord or agency:**
  - the typed name and the drawing, if any;
  - "Signed for {landlord, or the organisation if there is none} by {staff full name} on
    {Nairobi time}";
  - "Confirmed with a one-time code".

**The audit-trail page:**

- the request id;
- the frozen document's SHA-256 ("Document signed: SHA-256 …");
- events in time order:
  - sent, by whom;
  - each resend, from the audit log;
  - first opened;
  - signed by the tenant;
  - counter-signed.

  Each event has its Nairobi time and, for the two signatures, the IP and user agent;
- the consent text the tenant agreed to.

**Rules:**
- Text through `winAnsi` like the other PDFs.
- No secrets: never the full phone number, never the token, never the phone hash.

### D. Locks and sending

1. **`attachLeaseDocument`:** `409 LEASE_E_SIGNED` when the tenancy's current
   `leaseUploadId` is any request's `finalUploadId`.
2. **`LeaseSigningService.create`:**
   - `409 LEASE_ALREADY_E_SIGNED` when a `COMPLETED` request exists for the tenancy and kind;
   - `409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN` when a `SIGNED` one does.

   Both are checked after the existing open-request check.
3. **Cancel** now also works on `SIGNED`, with the condition `status IN (SENT, VIEWED, SIGNED)`
   in the `updateMany`. It keeps the `expiresAt` condition only for `SENT` and `VIEWED`.
   - When cancelling a `SIGNED` request, the tenant gets a text ("{Org} cancelled the lease
     you signed for Unit {unit}. Contact them for details.") and an in-app notice.
   - `COMPLETED` can't be cancelled (`409`).

### E. Getting the signed lease

1. **The list** (`GET /tenancies/:id/signature-requests`) adds:
   - `countersignedAt` and the counter-signer's name;
   - `hasFinal`.
2. **`GET /tenancies/:id/signature-requests/:rid/final-pdf`** (`tenancies:view`): the final
   PDF, through a narrow uploads helper like `signatureRequestPdfContent`.
3. **`GET /public/lease-signing/:token/final-pdf`**: the final PDF once `COMPLETED`, else `404`.
   It works after `expiresAt` (the link still opens a closed request), with the same rate
   limits.
4. **The public view** shows `COMPLETED` with "Signed by both sides" and the download.
5. **The tenant portal's existing lease-document route** already serves `leaseUploadId`. Check
   that it does for the final file.

### F. Web

1. **On the tenancy panel:**
   - a `SIGNED` request shows "Counter-sign", which opens a dialog with:
     - the tenant's typed name and when they signed;
     - "Open the lease they signed" (the frozen PDF);
     - consent: "I sign this lease for {landlord or organisation}, and I understand this has
       the same effect as signing on paper";
     - the typed name;
     - the optional `SignaturePad`;
   - a `COMPLETED` request shows "Download signed lease";
   - a `SIGNED` request can also be cancelled, with a confirm that says the tenant will be
     told.
2. **Where the lease document is uploaded:** when it's e-signed, the page says "E-signed lease
   — locked" and hides the upload or replace action.
3. **`/l/:token`:** `SIGNED` says "Waiting for {org} to sign". `COMPLETED` says "Signed by both
   sides" and offers "Download the signed lease".

## Tests that must exist

**Unit**

1. **`lease-final-pdf`:**
   - the output has the frozen page count plus 2;
   - the first pages' content is unchanged (compare each frozen page's content stream, or
     the extracted text, with the input's);
   - the signature and audit pages contain the typed names, the masked phone and the
     document SHA-256;
   - they never contain the full phone number;
   - with no drawings it still builds.
2. **The audit-trail event order:** sent, then the resends, then opened, then tenant signed,
   then counter-signed, given out-of-order input.

**E2E** (extend `test/lease-signing.e2e-spec.ts`, or add `test/lease-countersigning.e2e-spec.ts`)

3. **The happy path:** the tenant signs, then the owner counter-signs after step-up:
   - the status is `COMPLETED`;
   - `tenancy.leaseUploadId` equals `finalUploadId`;
   - `finalSha256` matches the stored bytes;
   - the final PDF has the frozen pages plus 2;
   - the tenant got a text with a link;
   - the audit entry exists;
   - the staff `final-pdf`, public `final-pdf` and tenant portal `lease-document` routes all
     return the same bytes.
4. **Refusals:**
   - no step-up (`403 STEP_UP_REQUIRED`);
   - a Caretaker without `tenancies:update` (`403`);
   - another organisation (`404`);
   - status `SENT` or `VIEWED` (`409`);
   - an `ENDED` tenancy (`409`);
   - consent `false` and a one-character name (`422`);
   - a bad drawing (`422`);
   - counter-signing twice (`409`).
5. **Two counter-signs at once:** one `200` and one `409`, one final file attached, and
   `leaseUploadId` set once.
6. **Cancel races counter-sign:** run them at once. Exactly one wins, and the other gets
   `409`. If cancel wins, `leaseUploadId` is unchanged.
7. **Locks:**
   - after `COMPLETED`, uploading a lease document is `409 LEASE_E_SIGNED`;
   - sending again is `409 LEASE_ALREADY_E_SIGNED`;
   - while `SIGNED`, sending again is `409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN`.
8. **Replacing an upload:** a tenancy with an uploaded lease document is e-signed. The old
   upload is unattached, and `uploads.cleanup` two days ahead deletes it, but not the final.
9. **Cancelling a `SIGNED` request:**
   - the tenant is texted and notified;
   - the tenant's `Signature` row still exists;
   - a new send is allowed afterwards.
10. **The public final PDF:** `404` before `COMPLETED`, and it works after `expiresAt` has
    passed.
11. **Gaps left from slice 2** (from its review):
    - signing after the tenancy ends is `409` on sign;
    - declining a signed request, and resending a signed or cancelled one, are `409`, with
      the status unchanged;
    - the 11th code from one IP within an hour is `429`, across two requests;
    - sending gives the tenant an in-app notice, and signing gives the sender one;
    - the tenant `Signature.phoneHash` equals `cipher.blindIndex(phone,
      'signature:phone:<orgId>')`, and `drawnSignatureEnc` decrypts with
      `signatureDrawingContext(orgId)` to a PNG.
12. **Inspections still work:** the existing inspection signing e2e passes unchanged.

## What the owner sees

- **On a tenancy:** once the tenant signs, the lease waits for a counter-signature. Staff
  press "Counter-sign", type their name and confirm with a code.
- **The final lease** has the signed pages, a signature page and an audit trail. It becomes
  the tenancy's lease document and can't be swapped for an upload. The tenant is texted a
  link to download it.
- **A signed lease the landlord won't counter-sign can be cancelled.** The tenant is told.

## Legal / Compliance

- **The counter-signature:** a signed-in staff member, confirmed with a one-time code,
  signing for the landlord or agency. Legal to confirm that this, and the audit-trail page,
  are enough. Their answer changes wording or what the audit page shows, not the design.
- **The new dependency:** `pdf-lib` is MIT-licensed.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. They override anything above that conflicts.

1. **Both writers of `tenancy.leaseUploadId` compare-and-set.** `Tenancy.leaseUploadId` is a
   bare column with no relation and no row lock, so re-reading it inside the transaction
   isn't enough. Suppose an upload reads the old value, then a counter-sign commits, then the
   upload writes. The tenancy would point at the upload while the final stays attached, and
   the lock is bypassed.
   - **`attachLeaseDocument`:** write with
     `tx.tenancy.updateMany({ where: { id, leaseUploadId: before.leaseUploadId }, … })`.
     When `count` is 0, give `409` (`LEASE_E_SIGNED` if the new value is a final, else
     `TENANCY_CHANGED`).
   - **`countersign`:** read the tenancy's `leaseUploadId` inside the transaction, then set
     the new one with the same conditional `updateMany`, giving `409` on `count` 0.
   - Then `include: INCLUDE` re-reads for the response.
   - Test: run an upload and a counter-sign at once on a tenancy. Afterwards, if
     `leaseUploadId` is the final, the upload must have got `409`.
2. **Cancel decides whether to text the tenant from the row after the update.** It mustn't use
   the row read before it. Suppose the pre-read says `SENT`, then the tenant signs, then
   cancel's `updateMany` matches `SIGNED`. The tenant must still be told.
   - Re-read the request after a successful cancel.
   - Send the "cancelled the lease you signed" text and notice when `signedAt` is set.
3. **The cancel text gets its own SMS type,** `lease_signing_cancelled` (label "Lease signing
   cancelled"), not `lease_signing`. That way the SMS log doesn't show a cancellation as a
   "Lease signing link". Add it to `ORG_TYPES` with `lease_signed`.
4. **`leaseESigned` comes from `INCLUDE`, not from a query per tenancy.**
   - Add `signatureRequests: { where: { status: 'COMPLETED' }, select: { finalUploadId:
     true } }` to `INCLUDE` in `tenancies.service.ts`.
   - In `toTenancy`, set `leaseESigned` when one of them equals `leaseUploadId`.
   - Don't add a query inside `toTenancy`, which every tenancy list uses.
   - Test: `GET /tenancies/:id` gives `leaseESigned: true` after counter-signing, and
     `false` for a tenancy with only an uploaded lease.
5. **`pdf-lib`:**
   - pin `1.17.1` exactly (not `^`);
   - in Progress, give its release date and licence, and list the runtime dependencies it
     installs, as read from `package-lock.json`;
   - only `lease-final-pdf.ts` imports it.
6. **Stop on wrong input.** `buildFinalLeasePdf` throws if the frozen bytes' SHA-256 doesn't
   equal `documentSha256`. The tenant signed that hash, so never build a final from other
   bytes. The service turns this into a `500`, logged with the request id, and attaches
   nothing. Unit test: tampered bytes throw.

## Progress

### Built
- **Dependency (`pdf-lib`)**:
  - Pinned to exact version `1.17.1` in `backend/package.json`.
  - Release date: `2021-11-06` (`2021-11-06T22:29:49.065Z`), licence: `MIT`.
  - Runtime dependencies installed (from `backend/package-lock.json`):
    - `@pdf-lib/standard-fonts@1.0.0` (`MIT`)
    - `@pdf-lib/upng@1.0.1` (`MIT`)
    - `pako@1.0.11` (`MIT AND Zlib`)
    - `tslib@2.8.1` (`0BSD`)
  - Imported only by `backend/src/modules/portfolio/tenancies/lease-final-pdf.ts`.
- **Schema & migration** (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270119090000_lease_countersigning/migration.sql`):
  - Added `COMPLETED` to `SignatureRequestStatus`.
  - Added `countersignedAt`, `countersignedById`, `countersignTypedName`, `countersignDrawingEnc`, `countersignIp`, `countersignUserAgent`, `finalUploadId` (unique FK to `uploads`), and `finalSha256` to `SignatureRequest`.
  - Applied migration to both `hodi_dev` and `hodi_test` and regenerated Prisma Client.
- **Final lease PDF (`backend/src/modules/portfolio/tenancies/lease-final-pdf.ts`)**:
  - Pure `buildFinalLeasePdf(...)` verifies the frozen bytes' SHA-256 against `documentSha256` first (throws `FrozenLeaseHashMismatchError` on mismatch; service logs with `requestId`, attaches nothing, and returns `500`), renders a 2-page `pdfkit` appendix (signature page + chronologically sorted audit-trail page via `sortAuditTrailEvents`), and joins it onto the frozen pages with `pdf-lib` (`useObjectStreams: false`) without re-rendering or altering the frozen pages.
  - All user-supplied text passes through `winAnsi`; never includes full phone numbers, tokens, or phone hashes.
- **Counter-signing, locks & routes**:
  - `POST /tenancies/:id/signature-requests/:rid/countersign` (`tenancies:update`) in `lease-signing.controller.ts` & `lease-signing.service.ts`: enforces exact check order (in-scope `404` → `requireStepUp()` `403` → `SIGNED` `409` → current `OCCUPANCY` tenancy `409` → consent & 2–100 char name `422` → optional PNG drawing `422`), builds & stores the final PDF, claims `SIGNED → COMPLETED` via conditional `updateMany`, attaches the upload, compare-and-sets `tenancy.leaseUploadId` (unattaching any prior upload), audits `lease_signing.countersigned` with old/new upload IDs, then sends org SMS (`lease_signed`) and in-app notice.
  - `GET /tenancies/:id/signature-requests/:rid/final-pdf` (`tenancies:view`) and `GET /public/lease-signing/:token/final-pdf` (`@Public()`, works after `expiresAt`, `404` before `COMPLETED`), both using `uploads.signatureRequestPdfContent`.
  - `TenanciesService.attachLeaseDocument` compare-and-sets `tenancy.leaseUploadId` (`where: { id, leaseUploadId: before.leaseUploadId }`) and refuses e-signed leases with `409 LEASE_E_SIGNED` (or `409 TENANCY_CHANGED` on concurrent change). `INCLUDE` selects `COMPLETED` `signatureRequests.finalUploadId` so `toTenancy` computes `leaseESigned` with no extra query per tenancy.
  - `LeaseSigningService.create` blocks `COMPLETED` (`409 LEASE_ALREADY_E_SIGNED`) and `SIGNED` (`409 SIGNATURE_REQUEST_AWAITING_COUNTERSIGN`).
  - `LeaseSigningService.cancel` allows cancelling `SIGNED` via conditional `updateMany`, re-reads `signedAt` after the update, and when `signedAt` is set sends org SMS (`lease_signing_cancelled`) and in-app notice while leaving the tenant's `Signature` row intact.
  - Added `lease_signed` ("Signed lease ready") and `lease_signing_cancelled` ("Lease signing cancelled") to `OrgSmsType` and `frontend/src/features/admin/smsLog.ts`.
- **Web**:
  - `TenancyActions.tsx`: `LeaseSigningDialog` shows "Counter-sign" (with `CountersignLeaseDialog` reusing `SignaturePad` and automatic `403 STEP_UP_REQUIRED` handling), "Download signed lease" for `COMPLETED`, and cancel confirmation on `SIGNED` warning that the tenant will be told; `SignedLeaseDialog` displays `"E-signed lease — locked"` and hides upload/replace when `tenancy.leaseESigned` is true.
  - `LeaseSigningPage.tsx`: shows `"Waiting for {org} to sign"` on `SIGNED`, and `"Signed by both sides"` + `"Download the signed lease"` on `COMPLETED`.

### Not built / Out of scope
- Renewals (slice 4), addenda (slice 5), and mobile app updates.

### Verification
- **Backend formatting**: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- **Backend lint**: `npm run lint` (`oxlint --type-aware --deny-warnings`) — 0 warnings, 0 errors (574 files).
- **Backend typecheck**: `npm run typecheck` — passed.
- **Backend unit tests**: `npm test` — 97 files, 535 tests passed (including `lease-final-pdf.spec.ts` tests 1, 2, and tampered-bytes check).
- **Backend build**: `npm run build` — passed.
- **Backend E2E tests (full suite)**: `npm run test:e2e` — **79 files, 610 tests passed** (full suite ran, including `lease-countersigning.e2e-spec.ts` covering tests 3–11 plus the upload-vs-countersign race and `leaseESigned` checks, `lease-signing.e2e-spec.ts`, and `inspection-signing.e2e-spec.ts` unchanged for test 12).
- **Frontend lint**: `npm run lint` (`oxlint --deny-warnings`) — 0 warnings, 0 errors (499 files).
- **Frontend typecheck**: `npm run typecheck` — passed.
- **Frontend unit tests**: `npm test` (`TZ=Africa/Nairobi vitest run`) — 94 files, 889 tests passed.
- **Frontend build**: `npm run build` — passed.

### Fixed after review (Claude)

- **Nothing to fix.** The review read the diff against the brief and the 6 plan-review
  changes:
  - both writers of `leaseUploadId` compare-and-set (Postgres re-checks the `WHERE` after
    the row lock);
  - cancel decides on texting from the row after the update;
  - `buildFinalLeasePdf` checks the frozen hash before joining and never re-renders;
  - `leaseESigned` comes from `INCLUDE`;
  - `pdf-lib` is pinned at `1.17.1`.
- **Checks:**
  - backend: Prettier, typecheck, lint and 535 unit tests passed;
  - frontend: typecheck, lint and 890 tests passed;
  - full e2e: 608 of 610 passed, including every lease and inspection test.
- **The 2 e2e failures aren't from this slice.** They are `platform.e2e-spec.ts` ("admins
  manage plans…") and `platform-admin-suite.e2e-spec.ts` ("configures Email SMTP
  settings…"), and both still fail when run alone.
  - The test database's `billing_ref_seq` is never reset by `resetDb`. After many runs it
    passed 99999, so references are now six digits (`H100904`).
  - The tests expect exactly five (`/^H\d{5}$/`); the code (`padStart(5, '0')`) is fine
    past 99999.
  - Slice 2's full run passed with the same tests earlier the same day.
- **Mutation check:** not run. The owner asked to commit before it started.

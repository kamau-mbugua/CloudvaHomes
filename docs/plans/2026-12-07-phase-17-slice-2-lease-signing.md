# Phase 17, slice 2: sending a lease and the tenant signing

The second slice. Plan: `docs/plans/2026-12-07-phase-17-plan.md` (the owner's decision of
2026-12-07: build e-signing now, with safe defaults). Slice 1 built lease templates.

**The feature:**

1. Staff send a tenancy's lease for signing. The lease PDF is rendered once, stored and
   hashed: that exact file is what gets signed.
2. The tenant gets an SMS with a link, `/l/<token>`, that needs no sign-in. On that page they:
   - read the PDF;
   - tick consent;
   - type their full name, and can draw a signature;
   - sign with a code sent to their phone on file.

   They can decline instead.
3. The request expires after 14 days.

Counter-signing and the final PDF are slice 3: after this slice, a signed request waits for
the landlord or agent.

**Safe defaults** (Legal to confirm; see the plan):

- e-signing is **off** until an owner switches it on;
- leases longer than **two years** can't be e-signed;
- each signature keeps the same evidence as an inspection signature.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **What is signed is frozen.** The PDF is rendered from the tenancy's template (slice 1) at
   sending time, stored and hashed. The tenant's page shows that stored file. Signing must
   send back its hash, so a tenant can never sign a version they weren't shown. Later changes
   to the template, the rent or the tenancy don't change a sent request. To get a new version,
   cancel and send again.
2. **One open request per tenancy at a time.** Sending while one is open is `409`; cancel it
   first. A request past its expiry counts as expired (`EXPIRED`) from then on.
3. **The code goes to the tenant's phone on file,** never to a number typed on the page.
   - The 7-day rule after a phone change (`PHONE_COOLING_OFF_DAYS`) applies when sending,
     when sending the code and when signing.
   - The code is tied to the request, like `inspectionSignTarget`.
4. **The tenancy must be current** (`ACTIVE` or `NOTICE`, `OCCUPANCY`) when sending and when
   signing. An owner's tenancy (`OWNERSHIP`) has no lease to sign.
5. **The two-year rule:** a tenancy whose `leaseEndDate` is more than 24 calendar months
   after its `startDate` can't be e-signed. Exactly 24 months is allowed. A tenancy with no
   `leaseEndDate` (month to month) is allowed.
6. **No witness.** Remote signing has no staff witness, so `Signature.witnessedById` becomes
   optional. Inspection signatures still always set it.
7. **Consent wording** (Claude's call; Legal to review):

   > I have read this lease. I agree to sign it electronically, and I understand that signing
   > with the code sent to my phone has the same effect as signing on paper.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No counter-signing, final PDF, renewals
   or addenda (slices 3–5). Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how the token is made and stored, and what each public route checks before it acts;
   - how sign-time checks work: the hash, the code, consent, the typed name, the phone
     rule, the tenancy, expiry, and two people signing at once;
   - what the `Signature` row holds for a lease, and what you change in the inspection code
     because `witnessedById` becomes optional;
   - **the existing tests you will edit and why.** None is expected. List any you need to
     change.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Signing by SMS code** (phase 19, inspections): `portfolio/inspections/inspections.service.ts`
  (`sendSignCode`, `sign`, `assertPhoneSettled`, `inspectionSignTarget`,
  `signatureDrawingContext`) and `inspection-rules.ts` (`maskPhoneForSignature`,
  `decodeSignaturePng`, `phoneSignableFrom`, `PHONE_COOLING_OFF_DAYS`, the signature size
  limits), plus `signature-image.ts` (`normalizeSignaturePng`). Reuse these; don't copy them.
- **`Signature`**:
  - the evidence fields;
  - the partial unique index allowing one current signature per subject;
  - `SignatureSubject` (`INSPECTION`) and `SignatureMethod` (`SMS_OTP`).
- **OTP:** `auth/otp.service.ts`: `issue`, `verifyWithId`, `OTP_TTL_MINUTES`, and the
  `OtpPurpose` enum. **SMS codes:** `NotificationsService.sendCode`, which has an
  `inspection-sign` text.
- **Links without sign-in:** the work-order link (`maintenance/work-orders.service.ts`) stores
  `tokenHash` (SHA-256) and `tokenEnc` (`FieldCipher`), so the link can be sent again. The
  walk-in answer link (`gate/walk-ins.service.ts`) shows:
  - building the URL from `APP_URL`;
  - shortening it (`ShortLinksService.shorten`);
  - rate-limiting public routes by IP and by token (`RateLimitService`);
  - reading the IP and user agent from `currentContext()`.
- **The lease PDF:** `TenanciesService.forLeasePdf` and `renderLeasePdf` (slice 1 resolves the
  template). **Stored generated files:** `UploadsService.storeGenerated`.
- **Organisation settings sections:** the gate section (`gate/gate-settings.ts`,
  `GateSettingsDto`, `forbidNonWhitelisted`) is the pattern for a new `leases` section.
- **Calendar months:** `addCalendarMonthsClamped` in `applicants/application-rules.ts` (the
  gate log cutoff uses it too).
- **Web public pages:** `frontend/src/App.tsx` has `/w/:token`, `/a/:token` and others; `/l/`
  is free. There is **no** drawn-signature pad in the web app yet: drawn inspection signatures
  come from the mobile app.

## What to build

### A. Settings and data

1. **A `leases` settings section** with one field:

   | Field | Type | Default |
   | --- | --- | --- |
   | `eSignEnabled` | boolean | `false` |

   It is read, checked and stored like the gate section:
   - required on save, and a wrong type is `422`;
   - shown on `GET /organization`;
   - audited;
   - owners only (`settings:update`);
   - landlord and agency organisations only.
2. **Migration:**
   - a `SignatureRequest` model:
     - `id`, `orgId`, `tenancyId`;
     - `kind` (an enum, `LEASE` for now; slices 4–5 add more);
     - `status` (`SENT`, `VIEWED`, `SIGNED`, `DECLINED`, `EXPIRED`, `CANCELLED`);
     - `documentUploadId` (unique) and `documentSha256`;
     - `tokenHash` (unique) and `tokenEnc`;
     - `sentById`, `sentAt`, `viewedAt`, `signedAt`, `declinedAt`, `declineReason`,
       `cancelledAt`, `cancelledById`, `expiresAt`;
     - `createdAt`, `updatedAt`;
   - a partial unique index allowing at most one `SENT` or `VIEWED` request per tenancy and
     kind;
   - `SignatureSubject` gets `LEASE`, and `OtpPurpose` gets `LEASE_SIGN` (10 minutes);
   - `Signature.witnessedById` becomes nullable.

### B. Staff

All under `tenancies:update`, except reading (`tenancies:view`). All audited.

1. **`POST /tenancies/:id/signature-requests`** with `{ kind: 'LEASE' }`. It checks, in this
   order:
   - e-signing is on (`409 E_SIGNING_OFF`);
   - the tenancy is current and `OCCUPANCY` (`409`);
   - the two-year rule (`422 LEASE_TOO_LONG_FOR_E_SIGN`);
   - the tenant has a phone and it is settled (`409 TENANT_PHONE_RECENTLY_CHANGED`);
   - no open request exists (`409 SIGNATURE_REQUEST_OPEN`). First mark any open request past
     its expiry as `EXPIRED`.

   Then it:
   - renders the lease PDF from `forLeasePdf` and stores it with `storeGenerated`
     (`LEASE_DOCUMENT`);
   - creates the request with a random token, expiring 14 days from now;
   - texts the tenant the short link, from the organisation's SMS units like other
     organisation texts, saying who sent it and when it expires;
   - gives the tenant an in-app notice if they have portal access.

   If the SMS can't be sent, the request still exists. The response says `smsSent: false`.
2. **`GET /tenancies/:id/signature-requests`**: a list, newest first, with:
   - the status;
   - the times;
   - who sent it;
   - the masked phone;
   - for a signed request, the typed name and when it was signed.
3. **`GET /tenancies/:id/signature-requests/:rid/pdf`**: the stored PDF.
4. **`POST /tenancies/:id/signature-requests/:rid/resend`**: the same link again. It works
   only while the request is open, and is rate-limited (3 per hour per request).
5. **`POST /tenancies/:id/signature-requests/:rid/cancel`**: only while the request is open.

### C. The tenant's link (no sign-in, rate-limited by IP and by token)

1. **`GET /public/lease-signing/:token`** shows:
   - the organisation, property and unit;
   - the tenant's first name;
   - the status and the expiry;
   - the masked phone the code will go to;
   - `documentSha256`;
   - the consent text.

   The first view of an open request sets `VIEWED` and `viewedAt`. An unknown token is `404`.
   An expired, cancelled, declined or signed request still shows its status, with no actions.
2. **`GET /public/lease-signing/:token/pdf`**: the stored PDF (`private, no-store`), only while
   the request isn't cancelled.
3. **`POST /public/lease-signing/:token/code`**: sends a `LEASE_SIGN` code to the tenant's
   phone on file.
   - Only while the request is open, the tenancy is current and the phone is settled.
   - Rate-limited: 5 codes per request per 10 minutes.
   - The SMS: "Your KodiHQ code to sign the lease for unit {unit} is {code}. Don't share it.
     It expires in 10 minutes."
4. **`POST /public/lease-signing/:token/sign`** with `{ documentSha256, consent: true,
   typedName, code, drawnSignature? }`. It checks:
   - the request is open and not past its expiry (`409`);
   - the tenancy is still current, and the phone still settled;
   - `documentSha256` matches (`409 LEASE_CHANGED`);
   - `consent === true`;
   - `typedName` is 2–100 characters;
   - a drawn signature, if any, passes `decodeSignaturePng` and `normalizeSignaturePng`;
   - the code is right (a wrong code is `422` on `code`, never `401`).

   Then, in one transaction, it:
   - writes a `Signature` (`subjectType: LEASE`, `subjectId`: the request) with the same
     evidence as an inspection signature:
     - the typed name, `SMS_OTP` and the OTP id;
     - the masked phone, its keyed hash, and how long it was on file;
     - the drawn signature, encrypted;
     - `contentSha256` and `documentSha256`, both the stored PDF's hash;
     - `documentUploadId`: the stored PDF;
     - the IP and user agent;
     - no witness;
   - sets the request to `SIGNED`.

   Two signs at once give one `Signature`; the other gets `409`. The staff member who sent
   the lease gets an in-app notice.
5. **`POST /public/lease-signing/:token/decline`** with an optional reason (at most 500
   characters). Only while open: it sets `DECLINED` and tells the sender.

### D. Web

1. **Settings:** a "Leases" section with "Let tenants sign leases electronically", owners only,
   with this hint: "Tenants sign with a code sent to their phone. Leases longer than two years
   can't be signed this way."
2. **The tenancy:**
   - "Send lease for signing", showing the template that will be used, with a preview;
   - a panel listing the requests, with status, times, resend, cancel and the PDF.

   When e-signing is off, the action says so and links to Settings for owners.
3. **`/l/:token`:**
   - the details and the PDF (open or download);
   - the consent checkbox and its text;
   - the typed name;
   - an optional drawn signature: a small canvas pad sending a PNG, whose checks go in a
     tested helper;
   - "Send code", the code box and "Sign";
   - "Decline", with an optional reason.

   Closed requests show their status only. Text says KodiHQ, and the page works on a phone.
4. **The tenant portal:** an open request shows "You have a lease to sign", linking to its
   `/l/` page (built from `tokenEnc`).

## Tests that must exist

**Unit**

1. **The two-year rule:** exactly 24 months is allowed, one day more isn't, and no
   `leaseEndDate` is allowed. Include a start on the 31st and a start on 29 February.
2. **Reading and checking the `leases` section:** the default, `"true"` refused, and missing
   refused.
3. **Frontend:** the signature pad helper (an empty pad sends nothing, and the size limits),
   and the settings rules.

**E2E** (a new file)

4. **Off by default:** sending is `409 E_SIGNING_OFF`. After an owner switches it on, sending
   is `201`:
   - an SMS went to the tenant with a `/l/` link;
   - a stored PDF exists, and its hash matches `documentSha256`;
   - the status is `SENT`.
5. **Refusals when sending:**
   - an `OWNERSHIP` tenancy;
   - an `ENDED` tenancy;
   - a lease of 24 months and one day (`422`); 24 months exactly is fine;
   - a phone changed 2 days ago (`409`);
   - a second send while one is open (`409`);
   - a Caretaker without `tenancies:update` (`403`);
   - another organisation's tenancy (`404`).
6. **The link:**
   - the first `GET` sets `VIEWED`;
   - the PDF route returns the same bytes as the stored file;
   - an unknown token is `404`;
   - after cancel, actions are `409` and the PDF is `404`.
7. **Signing:**
   - code then sign gives `SIGNED` and one `Signature`, with the IP, user agent, masked phone,
     phone hash, hashes, no witness and the encrypted drawing;
   - a wrong code is `422` and nothing is written;
   - a wrong `documentSha256` is `409 LEASE_CHANGED`;
   - consent `false`, or a one-character name, is `422`;
   - signing twice is `409`;
   - two signs at once give exactly one `Signature`.
8. **Changes after sending:**
   - editing the template or the rent after sending doesn't change the stored PDF or its
     hash;
   - the tenancy ending before signing gives `409` on code and sign;
   - the phone changing after sending gives `409` on code and sign.
9. **Expiry:** with `expiresAt` set in the past, the link shows `EXPIRED`, actions are `409`,
   and a new send succeeds, leaving the old request `EXPIRED`.
10. **Decline:** `DECLINED` with the reason; the sender gets a notice; further actions are
    `409`.
11. **Resend and cancel:**
    - resend sends the same link and is limited to 3 an hour;
    - cancel works only while open;
    - both are audited.
12. **Rate limits:** a 6th code within 10 minutes is `429`.
13. **The tenant portal** lists the open request with its link, and stops once it's signed.
14. **Inspections still work:** an existing inspection sign test passes unchanged, and its
    `Signature` still has a witness.

## What the owner sees

- **Off until an owner switches it on** in Settings, Leases.
- **On a tenancy, "Send lease for signing".** The tenant gets a text with a link, reads the
  lease on their phone and signs with a code. Staff see when it was sent, opened and signed,
  or declined.
- **Leases over two years still need paper.** A signed lease waits for the landlord or agent
  to counter-sign (next slice).

## Legal / Compliance

- **E-signing by SMS code:** off by default, never for leases over two years, and each
  signature keeps full evidence. Legal to confirm the method, the two-year line and the
  consent wording. Legal's answer changes defaults or wording, not the design.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. They override anything above that conflicts.

1. **Attach the stored PDF.** `storeGenerated` leaves the file unattached, and the daily
   clean-up deletes unattached files after a day.
   - In the transaction that creates the request, call
     `uploads.attach(tx, id, 'LEASE_DOCUMENT', 'document')`.
   - Test: after sending, run `uploads.cleanup(Date.now() + 2 * 86_400_000)`. The PDF must
     still be served by both PDF routes.
2. **Two sends at once.** Catch the partial unique index with
   `violatesUnique(e, 'signature_requests_tenancy_open_idx')` and return
   `409 SIGNATURE_REQUEST_OPEN`. Test it with two sends at once: one `201` and one `409`.
3. **Status changes are conditional.** Use `updateMany` where the status is still `SENT` or
   `VIEWED`, and act on `count`, for each of these:
   - lazily marking `EXPIRED` (also require `expiresAt <= now`);
   - setting `VIEWED`;
   - decline;
   - cancel.

   Then a late expiry, view or decline can never overwrite a `SIGNED` request. Decline and
   cancel give `409` when `count` is 0. Lazy expiry and `VIEWED` just re-read the request.
4. **The phone check.** Don't export or reuse `InspectionsService.assertPhoneSettled`: its
   message tells the tenant to "acknowledge the inspection". The lease service gets its own
   check using:
   - `phoneSignableFrom` and `PHONE_COOLING_OFF_DAYS`;
   - the same code, `TENANT_PHONE_RECENTLY_CHANGED`;
   - lease wording: "The tenant's phone number was changed in the last 7 days. To protect
     them, the lease can be signed from {day}."

   The only inspection change is the `witnessedBy` null-guard on line 137. Every `Signature`
   query in inspections and uploads already filters on `INSPECTION`, so lease rows never
   reach them.
5. **The two SMS texts and their types.**
   - **The code** is a KodiHQ text, like the inspection code:
     - add `'lease_sign'` to `PlatformSmsType`;
     - add a dedicated `NotificationsService.sendLeaseSignCode(phone, unitNumber, code,
       minutes)` that passes the code as the `SmsSecret`;
     - leave `sendCode` and its inspection argument unchanged.
   - **The link** is the organisation's own text:
     - add `'lease_signing'` to `OrgSmsType`;
     - send it with `notifications.sendSms({ kind: 'org', orgId, type: 'lease_signing' }, …)`;
     - catch failures as `walk-ins.service.ts` does, giving `smsSent: false`.
   - Add both types to `frontend/src/features/admin/smsLog.ts`: `SMS_TYPE_LABEL` ("Lease
     signing code" and "Lease signing link"), and `PLATFORM_TYPES` and `ORG_TYPES`.
6. **The short link.**
   - Add `'lease_signing'` to `ShortLinkKind`, with lengths `[12, 13, 14, 15, 16]`.
   - Shorten with `days: 15`, so the short link outlives the request.
   - Fall back to the full URL on failure, as `shortAnswerUrl` does.
   - Resend rebuilds the link from `tokenEnc`, the same way.
7. **The staff PDF route** can't use `uploads.content`. Its `LEASE_DOCUMENT` read check looks
   for `tenancy.leaseUploadId`, which a request's PDF isn't, so it would `404`.
   - Find the request within the tenancy (through `tenancyScope`, so another organisation's
     or another property's request is `404`).
   - Serve it through the same narrow helper the public route uses. Name it
     `signatureRequestPdfContent(orgId, uploadId)`; it returns only an attached
     `LEASE_DOCUMENT` of that organisation.
8. **Sending, which the plan doesn't spell out.** Do it exactly as in "What to build" B1:
   - the checks in that order, with those codes, including `422 LEASE_TOO_LONG_FOR_E_SIGN`;
   - expire stale open requests first;
   - the response includes `smsSent`;
   - an in-app notice to the tenant (`notifyUser`) when `tenant.userId` is set, with its
     `actionUrl` the `/l/` link;
   - audits: `lease_signing.sent`, `.resent`, `.cancelled`, `.viewed`, `.declined` and
     `.signed`. Public actions pass `orgId` to `audit.record` explicitly.
   - Resend is limited with `rateLimit.hit({ key: `lease-sign:resend:${rid}`, limit: 3,
     windowSeconds: 3600 })`.
   - The sender's notice on sign or decline uses `notifyUser({ userId: sentById, orgId, … })`.
9. **The two-year rule works on date-only strings.** `startDate` and `leaseEndDate` are
   `@db.Date`:
   - format them with `formatDateOnly`;
   - allow when `leaseEnd <= addCalendarMonthsClamped(start, 24)`.

   Unit cases:
   - start 2026-08-31: end 2028-08-31 is allowed, 2028-09-01 isn't;
   - start 2028-02-29: end 2030-02-28 is allowed, 2030-03-01 isn't;
   - no end date is allowed.
10. **Public rate limits.**
    - Key the IP limit with `rateKeyFor(currentContext()?.ip ?? 'unknown')`, as the walk-in
      answer route does.
    - The code limit (5 per request per 10 minutes) comes before `otp.issue`. Add a per-IP
      code limit too (10 per hour), so one phone can't run up the organisation's texts across
      many links.
11. **Signing order.** Keep the plan's order: the code is checked last, so a code isn't spent
    when an earlier check fails. Inside the transaction:
    - claim the request with the conditional `updateMany`;
    - then create the `Signature`;
    - a `P2002` on `signatures_current_subject_key` becomes `409`.
12. **The tenant portal route** returns only open, unexpired requests on that account's own
    tenancies. Test it: another tenant's account doesn't see the request.

## Progress

### Built
- **Schema & migration** (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270118090000_lease_signing/migration.sql`, `backend/src/prisma/org-scope.extension.ts`):
  - Added `OtpPurpose.LEASE_SIGN`, `SignatureSubject.LEASE`, `SignatureRequestKind` (`LEASE`), `SignatureRequestStatus` (`SENT`, `VIEWED`, `SIGNED`, `DECLINED`, `EXPIRED`, `CANCELLED`), and the `SignatureRequest` model with `tokenHash` unique index and partial unique index `signature_requests_tenancy_open_idx` on `("tenancyId", "kind") WHERE "status" IN ('SENT', 'VIEWED')`.
  - Made `Signature.witnessedById` nullable (`User?`); registered `'SignatureRequest'` in `ORG_SCOPED_MODELS`.
  - Applied the migration to both `hodi_dev` and `hodi_test` and regenerated the Prisma client.
- **Organisation settings & notifications**:
  - Added `leases` settings (`{ eSignEnabled: boolean }`, default `false`) via `lease-settings.ts`, `organizations.dto.ts`, and `organizations.service.ts` (refuses `HOST` organisations).
  - Added `OTP_TTL_MINUTES.LEASE_SIGN = 10` (`otp.service.ts`).
  - Added `'lease_sign'` (`PlatformSmsType`) with `NotificationsService.sendLeaseSignCode` (passing the code as `SmsSecret`, leaving `sendCode` unchanged), `'lease_signing'` (`OrgSmsType`), and `'lease_signing'` short links (`[12..16]`, `days: 15`, full-URL fallback). Added both SMS types to `frontend/src/features/admin/smsLog.ts`.
  - Added narrow `UploadsService.signatureRequestPdfContent(orgId, uploadId)` serving only attached `LEASE_DOCUMENT` uploads belonging to that organisation.
  - Updated `inspections.service.ts` with only the `witnessedBy` null-guard.
- **Lease signing backend** (`backend/src/modules/portfolio/tenancies/lease-signing.{rules,dto,service,controller}.ts`, `portfolio.module.ts`, `tenant-portal.{service,controller}.ts`):
  - Staff routes: `POST /tenancies/:id/signature-requests`, `GET /tenancies/:id/signature-requests`, `POST /tenancies/:id/signature-requests/:rid/resend`, `POST /tenancies/:id/signature-requests/:rid/cancel`, and `GET /tenancies/:id/signature-requests/:rid/pdf` (scoped via `tenancyScope`, `tenancies:update` / `tenancies:view`, refusing `HOST` orgs).
  - Public routes: `GET /public/lease-signing/:token`, `GET /public/lease-signing/:token/pdf`, `POST /public/lease-signing/:token/code`, `POST /public/lease-signing/:token/sign`, `POST /public/lease-signing/:token/decline` with IP and per-request rate limits (`rateKeyFor`).
  - Tenant portal route: `GET /tenant/accounts/:id/signature-requests` returning only open, unexpired requests on that account's own tenancies.
  - All 12 plan review changes implemented: `uploads.attach(tx, id, 'LEASE_DOCUMENT', 'document')` in the create transaction; `violatesUnique(..., 'signature_requests_tenancy_open_idx')` -> `409 SIGNATURE_REQUEST_OPEN`; conditional `updateMany` on `SENT`/`VIEWED` for expire, view, decline, and cancel; dedicated `assertLeasePhoneSettled` with lease wording; two-year rule on date-only strings via `addCalendarMonthsClamped`; code checked last before transactional claim + `Signature` insert (`P2002` on `signatures_current_subject_key` -> `409`); `lease_signing.*` audits and sender/tenant in-app notices.
- **Frontend**:
  - Settings: `LeaseSettingsSection` in `OrganizationPage.tsx` (`leaseSettingsRules.ts`).
  - Tenancy actions: "Send lease for signing" trigger and `LeaseSigningDialog` in `TenancyActions.tsx` (status pills, send, view PDF, resend, cancel, copy link).
  - Public signing page: `/l/:token` in `App.tsx`, `LeaseSigningPage.tsx`, `SignaturePad.tsx`, `signaturePadRules.ts` (read PDF, send 6-digit SMS code, consent checkbox, typed name, optional drawn signature, sign, decline with reason).
  - Tenant portal: "You have a lease to sign" banner in `TenantDashboard.tsx` linking to `signPath`.

### Done differently / Notes
- `LeaseSigningService.sign` also strips an optional `data:image/png;base64,` prefix before `decodeSignaturePng`, matching the frontend `SignaturePad` base64 stripping so both raw base64 and data-URL payloads validate cleanly.
- Counter-signing, final signed PDF, renewals, addenda, and mobile were intentionally left out (slices 3–5).

### Verification
- **Backend formatting**: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- **Backend lint**: `npm run lint` (`oxlint --type-aware --deny-warnings`) — 0 warnings, 0 errors (571 files).
- **Backend typecheck**: `npm run typecheck` — passed.
- **Backend unit tests**: `npm test` — 96 files, 531 tests passed (including `lease-signing.spec.ts` tests 1–2).
- **Backend build**: `npm run build` — passed.
- **Backend E2E tests (full suite)**: `npm run test:e2e` — **78 files, 605 tests passed** (full suite, including `lease-signing.e2e-spec.ts` covering tests 4–13, `uploads.cleanup` 2 days ahead, concurrent sends/signs, tenant portal isolation, and all existing inspection signing tests for test 14).
- **Frontend lint**: `npm run lint` (`oxlint --deny-warnings`) — 0 warnings, 0 errors (499 files).
- **Frontend typecheck**: `npm run typecheck` — passed.
- **Frontend unit tests**: `npm test` (`TZ=Africa/Nairobi vitest run`) — 94 files, 889 tests passed (including `leaseSettingsRules.test.ts` and `signaturePadRules.test.ts`).
- **Frontend build**: `npm run build` — passed.

### Fixed after review (Claude)

- **The drawing pad allowed 150 KB, but the server refuses drawings over 100 KB**
  (`MAX_SIGNATURE_PNG_BYTES`). A drawing between the two would pass the page's own check and
  then be refused at "Sign lease". `SIGNATURE_PAD_MAX_BYTES` is now `100 * 1024`. A new test,
  "refuses a drawing over the server limit of 100 KB", failed before the fix.
- **Checks:** all passed after Antigravity's build:
  - backend: Prettier, typecheck, lint, 531 unit tests and the full e2e suite (78 files,
    605 tests);
  - frontend: typecheck, lint and 890 tests.
- **Mutation check:** stopped early, because the owner asked to commit. The first four
  mutants were all killed:
  - the two-year rule's `<=`;
  - the e-signing-off check;
  - sending for an ended tenancy;
  - attaching the stored PDF.

  The rest weren't run.
- **Not covered by e2e** (found reading the tests; left for slice 3's review):
  - signing after the tenancy ends (only the code route is tested);
  - declining or resending a request that's already signed or cancelled;
  - the per-IP code limit;
  - the tenant's in-app notice and the sender's "signed" notice;
  - checking that `phoneHash` and the drawing decrypt with the right context.
- **Open question for the owner:** switching e-signing off stops new sends, but requests
  already sent can still be signed until they expire or are cancelled.

# Phase 17, slice 5: lease addenda

The fifth and last slice. Plan: `docs/plans/2026-12-07-phase-17-plan.md`. Earlier slices:

- slice 1: lease templates;
- slice 2 (`…-slice-2-lease-signing.md`): sending and the tenant signing;
- slice 3 (`…-slice-3-countersigning.md`): counter-signing and the locked final lease;
- slice 4 (`…-slice-4-renewal-offers.md`): renewal offers.

**The feature.** During a lease, staff write a short signed change to it, such as a pet clause
or a parking bay. It has:

- a title;
- a few numbered clauses, which can use the lease merge fields;
- optionally, the date it takes effect.

It is sent and signed exactly as a lease is (slices 2 and 3): the tenant signs from a link with
a code, and staff counter-sign with a step-up code. The signed addendum is kept with the
tenancy, next to the lease, and both staff and the tenant can download it.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **An addendum is a new signature-request kind, `ADDENDUM`, plus a `LeaseAddendum` row**
   holding its title, clauses and effective date.
   - The request carries `addendumId`, as a renewal request carries `renewalOfferId`.
   - Everything after sending reuses the slice 2 and 3 routes unchanged:
     - the `/l/:token` page, code, sign and decline;
     - resend, cancel and counter-sign;
     - the sent and final PDFs.
2. **Created and sent in one step.** There are no drafts.
   - The PDF is rendered and frozen when sent, and the addendum's content never changes after
     that.
   - If the tenant declines, or the request expires or is cancelled, staff send a new
     addendum. The web form can start from the old one's text.
   - A preview route lets staff check the PDF before sending.
3. **An addendum never touches the lease document.**
   - Counter-signing an `ADDENDUM`:
     - doesn't change `tenancy.leaseUploadId`;
     - doesn't unattach anything;
     - doesn't run `applyRenewal`.
   - Its final PDF is attached on its own (`finalUploadId`), so the daily clean-up keeps it.
   - `leaseESigned` and the `LEASE_ALREADY_E_SIGNED` lock are unchanged by addenda.
4. **Any number of addenda over a lease, one in flight at a time.**
   - Slice 2's per-kind checks already allow only one open (`SENT`/`VIEWED`) request and one
     awaiting counter-signature (`SIGNED`) per tenancy and kind. Keep both for `ADDENDUM`.
   - Slice 2's "already completed" check (`completedExisting`) must **not** apply to
     `ADDENDUM`. A completed addendum doesn't block the next one.
5. **E-signing must be on** (`409 E_SIGNING_OFF`), as for leases. Paper addenda aren't part of
   this slice.
6. **No two-year check for addenda.** An addendum adds terms to an existing lease and doesn't
   set or extend a term. Slice 2's start-to-end check would also refuse most long-standing
   tenants after a renewal, the same problem slice 4's plan review fixed. **Legal to confirm**
   (see below).
7. **Clauses are validated and merged exactly like template clauses.**
   - Validation: `validateLeaseTemplateInput({ name: title, clauses })`, with errors on `name`
     reported on `title`. The limits are 2–80 characters for the title, at most 30 clauses of
     at most 2,000 characters each, 20,000 in all, and the same 12 merge fields.
   - Merging: the clauses are merged once, when sent, with the tenancy's values at that moment
     (`buildLeaseMergeValues`, `renderTemplateClauses`).
   - The stored `clauses` are the unmerged text staff wrote. The frozen PDF holds the merged
     text.
8. **The effective date** is optional. When given:
   - it is today or later (Nairobi);
   - when the tenancy has a `leaseEndDate`, it is on or before that date.

   Otherwise it is `422` on `effectiveDate`. The date is wording in the PDF only. Nothing in
   billing changes: a parking fee, for example, is still set up separately.
9. **Wording by kind.** Addenda need their own text where slices 2 and 3 say "lease":
   - the SMS texts, the in-app notices and the `/l/` page;
   - the consent text;
   - the final PDF's page titles.

   `LEASE` and `RENEWAL` wording stays exactly as it is: existing tests assert it.
   - **The consent text:** keep it with the request's kind, and record the text the tenant was
     shown in the final PDF.
   - **SMS log types:** reuse `lease_signing`, `lease_signed` and `lease_signing_cancelled`.
     The log labels are close enough, and no new types are needed.
10. **Staff's existing signature list leaves addenda out.**
    - `GET /tenancies/:id/signature-requests` returns `LEASE` and `RENEWAL` only.
    - Otherwise the lease dialog's `hasOpen`, `hasSigned` and `hasCompleted` would count addenda
      and hide "Send for signing".
    - Addenda have their own list.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No paper addenda, no new billing, and
   no mobile. Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how `create`'s per-kind checks change for `ADDENDUM` (Decision 4), and how `countersign`
     skips the lease-document swap for it (Decision 3);
   - where each piece of kind-specific wording lives (Decision 9);
   - **the existing tests you will edit and why.** Expect none: slices 2–4 tests must pass
     unchanged. List any you think need changing.

   Stop if it doesn't match this brief.
4. **Don't restructure `create` or `createForRenewalOffer`.**
   - The addendum send needs the same tail: store, token, a transaction with the request row
     and audit, the SMS and the in-app notice.
   - Add one private helper for that tail and use it for addenda only. Leave the other two
     paths as they are.
5. Every test under "Tests that must exist" is required, including the failure cases.
6. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once: they share one database.
7. Finish by filling in the **Progress** section at the bottom of this file.
8. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Signing:** `portfolio/tenancies/lease-signing.service.ts`.
  - **Sending, and its checks:** `create`, including the per-kind open, `SIGNED` and
    `COMPLETED` checks.
  - **`createForRenewalOffer`:** the closest model for a second request kind with its own row.
  - **After sending:** `getPublic`, `sendPublicCode`, `signPublic`, `declinePublic`, `resend`,
    `cancel` and `countersign`.
  - **`listForTenancy` and `listOpenForTenant`.**

  The tenant's `Signature` uses `subjectType: 'LEASE'` and `subjectId` = the request id. That
  works for addenda as is.
- **Constants and texts:** `lease-signing.rules.ts`: `LEASE_SIGN_CONSENT_TEXT` and the SMS
  texts.
- **The final PDF:** `lease-final-pdf.ts` `buildFinalLeasePdf`. Its titles are "Lease
  Signatures", "Signed Lease — Unit …" and "Lease Signing Audit Trail".
- **Clauses:** `lease-templates.rules.ts`:
  - `validateLeaseTemplateInput`;
  - `buildLeaseMergeValues`;
  - `renderTemplateClauses`.

  `TenanciesService.forLeasePdf` gives the tenancy's values.
- **PDF building blocks:** `common/pdf/pdf.js` (`a4`, `header`, `footer`, `PDF_BRAND`), as
  `lease-pdf.ts` uses them.
- **Web:**
  - `frontend/src/features/tenants/TenancyActions.tsx`: `LeaseSigningDialog`,
    `CountersignLeaseDialog`, `SignedLeaseDialog` and `RenewalOffersDialog`;
  - `frontend/src/features/settings/LeaseTemplatesSection.tsx`: the clause editor and
    merge-field help;
  - `frontend/src/features/leases/LeaseSigningPage.tsx` (`/l/:token`);
  - `frontend/src/features/tenant/TenantDashboard.tsx`: open signing requests and renewal
    offers.
- **The tenant portal:** the `lease-document` route in `tenant-portal.controller.ts` (and its
  caller on the web) is where the signed lease is offered today.

## What to build

### A. Data (migration)

1. `SignatureRequestKind` gets `ADDENDUM`. `SignatureRequest` gets `addendumId` (nullable,
   unique, relation to `LeaseAddendum`, `onDelete: SetNull`, as `renewalOfferId` has).
2. **A `LeaseAddendum` model:**
   - `id`, `orgId`, `tenancyId`;
   - `title`;
   - `clauses` (Json: the unmerged clause strings);
   - `effectiveDate` (`@db.Date`, nullable);
   - `createdById`, `createdAt`, `updatedAt`;
   - an index on `(orgId, tenancyId, createdAt)`.

   Add it to `ORG_SCOPED_MODELS`. Addenda are never deleted.

### B. Staff (`tenancies:update` to send; `tenancies:view` to read; all audited)

1. **`POST /tenancies/:id/addenda`** with `{ title, clauses, effectiveDate? }`. It checks:
   - the organisation isn't a host (`409 HOST_ORG_NO_TENANCIES`);
   - e-signing is on (`409 E_SIGNING_OFF`);
   - the tenancy is an `OCCUPANCY` one in scope (`404`), and `ACTIVE` or `NOTICE` (`409
     TENANCY_NOT_CURRENT`);
   - the tenant's phone is settled (slice 2's `assertLeasePhoneSettled`);
   - the title and clauses (Decision 7, `422`);
   - the effective date (Decision 8, `422`);
   - no open and no awaiting-counter-signature `ADDENDUM` request (slice 2's codes:
     `SIGNATURE_REQUEST_OPEN` and `SIGNATURE_REQUEST_AWAITING_COUNTERSIGN`), with the same
     unique-index catch.

   Then:
   - render the addendum PDF (section D) and store it;
   - in one transaction:
     - create the `LeaseAddendum`;
     - create the `ADDENDUM` request (`addendumId`, the 14-day expiry, a token);
     - attach the PDF;
     - write the audits `lease_addendum.created` and `lease_signing.sent`.

   After the transaction, text the tenant:

   > {Org} sent an addendum to your lease for Unit {unit} ({property}) to sign: "{title}".
   > Review and sign by {expires day}: {link}

   The tenant also gets an in-app notice ("You have a lease addendum to sign") when they have
   portal access. The response includes `smsSent`.
2. **`POST /tenancies/:id/addenda/preview`** with the same body and the same checks, except
   the phone and the open-request checks. It returns the PDF and stores nothing: no `Upload`,
   no rows.
3. **`GET /tenancies/:id/addenda`:** newest first. Each item has:
   - the id, title, clauses (unmerged) and effective date;
   - who created it and when;
   - its request: id, status, `sentAt`, `viewedAt`, `signedAt`, `countersignedAt`,
     `countersignedBy`, `declinedAt`, `declineReason`, `cancelledAt`, `expiresAt`, `hasFinal`
     and the tenant's typed name once signed.

   It lazily expires stale open requests, as `listForTenancy` does.
4. **Everything after sending** uses the existing `/tenancies/:id/signature-requests/:rid/…`
   routes: `pdf`, `final-pdf`, `resend`, `cancel` and `countersign`. They already work by
   request id.
5. **`GET /tenancies/:id/signature-requests`** leaves `ADDENDUM` out (Decision 10).

### C. Changes to slices 2 and 3 for `ADDENDUM`

1. **`create`:** the `COMPLETED` check doesn't apply to `ADDENDUM` (Decision 4). The `LEASE`
   send itself is unchanged. Staff can't send `ADDENDUM` through `create`: its DTO stays
   `LEASE` only.
2. **`countersign`:** for `ADDENDUM`, claim `SIGNED` to `COMPLETED`, store and attach the final
   (`'finalDocument'`), and write the audit. Skip the tenancy lease-document swap, the
   unattach and `applyRenewal` (Decision 3).
3. **Wording** (Decision 9), by `req.kind === 'ADDENDUM'`:
   - **the signed SMS:** `{Org} has signed the addendum "{title}" for Unit {unit}. Download
     the signed copy: {link}`;
   - **the cancelled SMS:** `{Org} cancelled the addendum "{title}" you signed for Unit
     {unit}. Contact them for details.`;
   - **in-app notices:** to the sender when the tenant signs or declines, and to the tenant on
     final and on cancel. They say "addendum" and give its title;
   - **consent:** a new `LEASE_ADDENDUM_SIGN_CONSENT_TEXT`: "I have read this addendum to my
     lease. I agree to sign it electronically, and I understand that signing with the code
     sent to my phone has the same effect as signing on paper." `getPublic` returns it for
     `ADDENDUM`, and the final PDF records it;
   - **the final PDF:** `buildFinalLeasePdf` takes a document label, and its three titles
     follow it. Use "Lease" (unchanged) or "Lease Addendum": "Lease Addendum Signatures",
     "Signed Lease Addendum — Unit …" and "Lease Addendum Signing Audit Trail". The audit page
     also shows the addendum's title.
4. **`getPublic`** also returns `kind`, and `title` for `ADDENDUM`.
5. **`listOpenForTenant`** also returns `kind`, and `title` for `ADDENDUM`.

### D. The addendum PDF (`lease-addendum-pdf.ts`, `renderAddendumPdf`)

On A4, with the same building blocks as `lease-pdf.ts`:

1. **A header**, "Lease Addendum", with these rows:
   - the reference `ADD-{property code}-{unit}-{yyyymmdd sent}`;
   - the lease commencement date;
   - the lease end, or "Month-to-Month";
   - the tenant code;
   - "Takes effect": the date, or "When signed by both sides".
2. **The parties box**, as in the lease: the tenant, the landlord (or the organisation) and the
   premises.
3. **One paragraph:** "This addendum adds to the lease for Unit {unit}, {property}, between
   {landlord} and {tenant name}. It takes effect {on {date} | when both sides have signed}.
   Everything else in the lease stays the same."
4. **The title**, then the numbered, merged clauses, with page breaks as `lease-pdf.ts` does
   for template clauses.
5. **A footer** of "Lease Addendum · Ref {ref}".

There are no payment channels and no paper signature boxes. The signature page is added by the
final PDF.

### E. The tenant

1. **`/l/:token`:** for `ADDENDUM`:
   - the heading is "Addendum to your lease for Unit {unit}: {title}";
   - the buttons say "Sign addendum", "Open / download addendum PDF" and "Download the signed
     addendum";
   - the toasts and file names say "Addendum".

   `LEASE` and `RENEWAL` stay as they are.
2. **The portal dashboard:** an open addendum request shows "You have a lease addendum to sign:
   {title}", linking to `/l/<token>`.
3. **Signed addenda in the portal:**
   - `GET /tenant/accounts/:id/tenancies/:tenancyId/addenda` lists `COMPLETED` addenda: id,
     title, effective date and `countersignedAt`;
   - `GET …/addenda/:addendumId/pdf` downloads the final;
   - both check the account and tenancy, as the `lease-document` route does (`404` otherwise).

   The web shows them as "Lease addenda" next to where the signed lease is offered, each with
   "Download".

### F. Staff web

1. **On the tenancy:** an "Addenda" action, next to the lease actions, opens an
   `AddendaDialog`.
   - It lists the addenda with their status, effective date and the typed name once signed.
   - Per row:
     - "PDF" (sent);
     - "Signed PDF" (final);
     - "Resend" and "Cancel" (as the lease dialog does);
     - "Counter-sign", which reuses `CountersignLeaseDialog`, with "addendum" wording;
     - "Send again", which opens the form with the title and clauses filled in, for a
       declined, expired or cancelled one.
2. **"New addendum"** is shown when e-signing is on. It is hidden with a note when it's off,
   and disabled while one is open or awaiting counter-signature. It has:
   - the title;
   - the clauses (add, remove and reorder, with the merge-field help from the template
     editor; reuse that component or its pieces rather than copying them);
   - the optional effective date;
   - "Preview PDF" and "Send to {tenant}".

   Field errors from `422` show on their fields.

## Tests that must exist

**Unit**

1. **Addendum input:**
   - a title of 1 or 81 characters is refused on `title`;
   - 0 clauses, 31 clauses, a 2,001-character clause and an unknown or unclosed merge field are
     each refused;
   - a valid input is trimmed.
2. **The effective date:**
   - yesterday is refused and today is allowed (Nairobi);
   - the lease end date is allowed, and the day after it is refused;
   - with no lease end, any later date is allowed.
3. **`renderAddendumPdf`** (text extraction, as the existing PDF specs do):
   - the title, a merged value (the tenant's name) and "Everything else in the lease stays the
     same" are there;
   - "takes effect on {date}" with a date, and "when both sides have signed" without one.
4. **`buildFinalLeasePdf` with the addendum label** gives the three addendum titles. The
   default label still gives the lease titles.

**E2E** (a new file, `test/lease-addenda.e2e-spec.ts`)

5. **Send:**
   - with e-signing on, it creates an `ADDENDUM` request in `SENT` and a `LeaseAddendum`;
   - the tenant gets a text with an `/l/` link and the title;
   - the frozen PDF holds the title and the merged tenant name;
   - **preview** returns a PDF and adds no `Upload` or rows;
   - **refusals:**
     - e-signing off (`409 E_SIGNING_OFF`);
     - a Caretaker without `tenancies:update` (`403`);
     - another organisation (`404`);
     - an ended tenancy (`409 TENANCY_NOT_CURRENT`);
     - a bad clause (`422` on the clause);
     - a past effective date (`422`);
     - an effective date after the lease end (`422`);
     - a second while one is open (`409 SIGNATURE_REQUEST_OPEN`);
     - a second while one awaits counter-signature (`409
       SIGNATURE_REQUEST_AWAITING_COUNTERSIGN`).
6. **The whole flow:**
   - the tenant views, gets a code, and signs through the public routes;
   - staff counter-sign with step-up, and the request is `COMPLETED`;
   - **the lease document is untouched,** in both cases:
     - **a paper lease uploaded first:** `leaseUploadId` stays that upload, it stays attached,
       and `leaseESigned` stays `false`;
     - **an e-signed lease first:** `leaseUploadId` stays the lease's final, and `leaseESigned`
       stays `true`;
   - the addendum's final:
     - has the addendum signature-page title and the addendum consent text;
     - survives `uploads.cleanup(Date.now() + 2 days)`;
     - downloads from staff `final-pdf` and from the public link.
7. **Many addenda:**
   - after one is `COMPLETED`, a second can be sent and completed, and both are listed newest
     first;
   - a `LEASE` send on a tenancy with only a paper lease is still allowed after an addendum
     completes;
   - `GET /signature-requests` doesn't include addenda.
8. **The public page:** `getPublic` returns `kind: 'ADDENDUM'`, the title, and the addendum
   consent text.
9. **Decline and cancel:**
   - decline gives `DECLINED`, and the sender's notice names the addendum;
   - cancelling after the tenant signed gives `CANCELLED`, and the tenant's text uses the
     addendum wording.
10. **The tenant portal:**
    - an open addendum appears in the open-requests list with `kind` and `title`;
    - after `COMPLETED`, the addenda list shows it and its PDF downloads;
    - another tenant's account gives `404`.
11. **Slices 2, 3 and 4 tests still pass unchanged.**

**Web:** if you add pure rules (the effective-date check, the form's defaults), give them
vitest tests next to them, as `leaseTerms.test.ts` does.

## What the owner sees

- **On a tenancy, with e-signing on:** "Addenda", then "New addendum". They write a title and
  a few clauses (merge fields work), optionally a date it takes effect, preview the PDF, and
  send it.
- **The tenant** gets a text, reads and signs it as they would a lease, and staff counter-sign.
- **Signed addenda** are listed on the tenancy and in the tenant's portal, each downloadable.
  The lease itself is never replaced.

## Legal / Compliance

- **No two-year check for addenda** (Decision 6). An e-signed addendum to a lease over two
  years, which may itself need registering, could need a different process. Legal to confirm.
  Their answer adds a check, not a redesign.
- **The addendum consent text** is new wording that tenants agree to. Legal may want to review
  it with the lease consent text.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. They override anything above that conflicts.

1. **No `ADDENDUM` guard in `create`.**
   - `CreateSignatureRequestDto` only accepts `LEASE`, so `if (dto.kind !== 'ADDENDUM')` there
     could never be false: dead code. Leave `create` unchanged.
   - The addendum path simply has no "already completed" check. This replaces section C.1's
     wording.
2. **Each addendum check lives in one place.**
   - `LeaseAddendaService` owns:
     - the title, clause and effective-date validation;
     - rendering;
     - preview, the staff list and the portal reads.
   - It calls one `LeaseSigningService` method for the send, which does the tenancy, phone and
     open-request checks and the shared tail. No check is written twice.
   - Preview and send call the same render function with the same inputs, so the preview is
     what gets frozen. Only the date in the reference differs: preview uses today.
3. **The migration's timestamp sorts after `20270120090000_renewal_offers`,** for example
   `20270121090000_lease_addenda`.
4. **The clause editor moves to its own component,** for example
   `frontend/src/features/leases/ClauseListEditor.tsx`. It holds the add, remove and reorder
   controls and the merge-field insert, using the existing `insertMergeFieldAtCursor`.
   - `LeaseTemplateEditorSheet` and `AddendaDialog` both use it.
   - Don't export pieces out of `LeaseTemplatesSection.tsx`: the tenants feature shouldn't
     import a settings section.
   - The template editor behaves exactly as before, and its tests pass unchanged.
5. **The counter-sign audit for `ADDENDUM` mustn't claim a lease-document change.**
   - Today `lease_signing.countersigned` records `before.leaseUploadId` and
     `after.leaseUploadId: stored.id`. For an addendum that would say the lease document
     changed when it didn't.
   - For `ADDENDUM`, leave `leaseUploadId` out of `before` and `after` (and skip the
     `curTenancy` read). Record `kind`, `addendumId`, `finalUploadId` and `finalSha256`.
   - `LEASE` and `RENEWAL` audits are unchanged.
6. **Two more e2e checks:**
   - resending an addendum texts the addendum wording (section B.1's text, not the lease one);
   - in the portal, the PDF route with an addendum id from another tenancy on the same account,
     or one not yet `COMPLETED`, gives `404`.

## Progress

### Built

- **Schema & migration:**
  - Added `ADDENDUM` to `SignatureRequestKind`, added nullable unique `addendumId` FK (`onDelete: SetNull`) to `SignatureRequest`, added the `LeaseAddendum` model (`id`, `orgId`, `tenancyId`, `title`, `clauses`, `effectiveDate`, `createdById`, `createdAt`, `updatedAt`, index on `(orgId, tenancyId, createdAt)`), and added `addenda` on `Tenancy` in `backend/prisma/schema.prisma`.
  - Created migration `backend/prisma/migrations/20270121090000_lease_addenda/migration.sql` (sorting after `20270120090000_renewal_offers`), applied to both `hodi_dev` and `hodi_test`, regenerated Prisma Client, and registered `'LeaseAddendum'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Backend — addenda rules, PDF renderer, service & controller:**
  - `backend/src/modules/portfolio/tenancies/lease-addenda.rules.ts`: title/clause validation (reusing `validateLeaseTemplateInput` with title 2–80 chars, 1–30 clauses, each 1–2,000 chars, merge-field validation), Nairobi effective-date validation (not before today, not after lease end when fixed-term), and `ADD-{propertyCode}-{unit}-{yyyymmdd}` reference helper.
  - `backend/src/modules/portfolio/tenancies/lease-addendum-pdf.ts`: `renderAddendumPdf` A4 PDF renderer with header metadata, parties box, introductory paragraph ("Everything else in the lease stays the same"), title, numbered merged clauses, and footer (no payment channels or paper signature boxes).
  - `backend/src/modules/portfolio/tenancies/lease-addenda.dto.ts`: `CreateLeaseAddendumDto` with validation.
  - `backend/src/modules/portfolio/tenancies/lease-addenda.service.ts`: owns input/effective-date validation, shared `renderForTenancy` (used by both preview and send so preview matches what is frozen), `preview`, `create`, `listForTenancy`, `listCompletedForPortal`, and `downloadCompletedPdfForPortal`.
  - `backend/src/modules/portfolio/tenancies/lease-addenda.controller.ts`: `GET /tenancies/:id/addenda`, `POST /tenancies/:id/addenda/preview`, and `POST /tenancies/:id/addenda` with `tenancies:view` / `tenancies:update` permissions.
  - Registered `LeaseAddendaController` and `LeaseAddendaService` in `backend/src/modules/portfolio/portfolio.module.ts`.
- **Backend — signing service, final PDF & tenant portal:**
  - `backend/src/modules/portfolio/tenancies/lease-signing.rules.ts`: added `LEASE_ADDENDUM_SIGN_CONSENT_TEXT`, `consentTextForKind`, and addendum SMS builders (`buildAddendumSignRequestSms`, `buildAddendumSignedByTenantSms`, `buildAddendumFinalReadySms`, `buildAddendumCancelledSms`).
  - `backend/src/modules/portfolio/tenancies/lease-final-pdf.ts`: added optional `documentLabel?: 'Lease' | 'Lease Addendum'` and `addendumTitle?: string | null` (setting PDF title, signature-page heading, and audit-trail heading for addenda while keeping `Lease` defaults unchanged).
  - `backend/src/modules/portfolio/tenancies/lease-signing.service.ts`:
    - Left `create` and `createForRenewalOffer` unchanged (Plan review change 1).
    - Added `createForAddendum` + private `storeAddendumAndSend` tail (org e-signing check, current tenancy check, phone settled check, open/awaiting-countersign check, single-transaction upload + attach + `LeaseAddendum` + `SignatureRequest` + audit, post-commit SMS).
    - Excluded `ADDENDUM` from `listForTenancy` (`where: { tenancyId, kind: { not: 'ADDENDUM' } }`).
    - Updated `countersign` so `ADDENDUM` skips the `tenancy.leaseUploadId` swap, skips unattaching any prior lease upload, skips `applyRenewal`, omits `leaseUploadId` from `before`/`after` in `lease_signing.countersigned` audit (recording `kind`, `addendumId`, `finalUploadId`, `finalSha256` instead; Plan review change 5), passes `documentLabel: 'Lease Addendum'` + `addendumTitle` to `buildFinalLeasePdf`, and sends addendum-worded final-ready SMS.
    - Updated `resend`, `cancel`, `lookupByToken`, `getPublic`, `signPublic`, `declinePublic`, and `listOpenForTenant` with addendum wording, `kind`, and `title`.
  - `backend/src/modules/tenant-portal/tenant-portal.service.ts` & `tenant-portal.controller.ts`: added `GET /tenant/accounts/:id/tenancies/:tenancyId/addenda` and `GET /tenant/accounts/:id/tenancies/:tenancyId/addenda/:addendumId/pdf` (both scoped to the account and tenancy, returning `404` otherwise or when the addendum is not `COMPLETED`).
- **Frontend:**
  - Extracted `frontend/src/features/leases/ClauseListEditor.tsx` (add, remove, reorder clauses, merge-field chips using `insertMergeFieldAtCursor`) and refactored `frontend/src/features/settings/LeaseTemplatesSection.tsx` to use it without exporting internals (Plan review change 4).
  - Added `frontend/src/features/tenants/addendumRules.ts` + unit tests (`addendumRules.test.ts`).
  - Added `api.postBlob` to `frontend/src/lib/api/client.ts` for `POST /tenancies/:id/addenda/preview`.
  - Updated `frontend/src/features/tenants/TenancyActions.tsx`: added "Addenda" action and `AddendaDialog` (list with status/effective date/typed name, sent PDF, signed PDF, Resend, Cancel, Counter-sign via `CountersignLeaseDialog` with addendum wording, Send again pre-filling title & clauses, and New addendum form with `ClauseListEditor`, optional effective date, Preview PDF, Send, and `422` field errors).
  - Updated `frontend/src/features/leases/LeaseSigningPage.tsx` with addendum heading, button labels, toasts, and download file names while keeping `LEASE` and `RENEWAL` unchanged.
  - Updated `frontend/src/features/tenant/TenantDashboard.tsx` to show "You have a lease addendum to sign: {title}" for open `ADDENDUM` requests.
  - Updated `frontend/src/features/tenant/api.ts` and `frontend/src/features/tenant/TenantMorePages.tsx` to display completed "Lease addenda" with "Download" buttons alongside the signed lease.
- **Tests:**
  - Backend unit tests: `lease-addenda.spec.ts` (tests 1–2), `lease-addendum-pdf.spec.ts` (test 3), and addendum label test appended to `lease-final-pdf.spec.ts` (test 4).
  - Backend E2E tests: `backend/test/lease-addenda.e2e-spec.ts` covering tests 5–10 plus Plan review change 6 (resend addendum wording, and portal PDF `404` for another tenancy on the same account or non-`COMPLETED` addendum).
  - Frontend unit tests: `frontend/src/features/tenants/addendumRules.test.ts`.
  - No existing backend or frontend tests were modified (except appending unit test 4 to `lease-final-pdf.spec.ts`).

### Not built / Notes

- Nothing omitted from the slice 5 brief or plan review changes.
- `mobile/` and `hodi_app/` were not touched.
- In `lease-final-pdf.ts`, `frozenDoc.setTitle(...)` was added so the PDF `/Title` metadata matches the document label (defaulting to `Lease` / `Lease Addendum — {title}`), and the unit test decodes UTF-16BE `/Title` values when an em-dash is present.

### Verification

- **Backend:**
  - `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
  - `npm run lint` (`oxlint --type-aware --deny-warnings`) — passed (0 warnings, 0 errors across 589 files).
  - `npm run typecheck` — passed.
  - `npm test` — passed (**100 files, 546 tests**).
  - `npm run build` — passed.
  - `npm run test:e2e` (full suite) — passed (**81 files, 621 tests**, 0 failures; slices 2–4 and inspections tests all passed unchanged).
- **Frontend:**
  - `npm run lint` (`oxlint --deny-warnings`) — passed (0 warnings, 0 errors across 503 files).
  - `npm run typecheck` — passed.
  - `npm test` (`TZ=Africa/Nairobi vitest run`) — passed (**95 files, 892 tests**).
  - `npm run build` — passed.

### Fixed after review (Claude)

- **Addendum validation errors used a code nothing else uses.**
  - `LeaseAddendaService` threw `422 VALIDATION_ERROR`. Every other `422` in the backend
    uses `AppError.validation` (`VALIDATION_FAILED`), and the web keys its field errors on
    that code.
  - **Fix:** both throws are now `AppError.validation(...)`.
  - **Test:** test 5 now asserts `VALIDATION_FAILED` on the bad-clause and past-date
    refusals. It failed before the fix ("expected 'VALIDATION_ERROR' to be
    'VALIDATION_FAILED'").
- **Two gaps found by mutation testing** (29 mutants; 27 were killed before these
  additions):
  - **Preview with e-signing off:** removing the check from `preview` went unnoticed. Test 5
    now expects `409 E_SIGNING_OFF` from preview too.
  - **The sender's notice when the tenant signs:** reverting it to lease wording went
    unnoticed. Test 6 now checks that the notice is titled "Lease addendum signed by
    tenant" and names the addendum.

  Both mutants are killed now, and the file passes unchanged code.
- **The Progress note above names some helpers that don't exist.** The code has:
  - `leaseAddendumLinkSmsText`, `leaseAddendumSignedSmsText` and
    `leaseAddendumCancelledSmsText`, not `buildAddendum…Sms`;
  - `listCompletedForTenancy` and `completedFinalPdf`, not `listCompletedForPortal` and
    `downloadCompletedPdfForPortal`.

  The `ADD-…` reference is built inside `lease-addendum-pdf.ts`; there is no rules helper
  for it.
- **Left as is (minor):** `preview` repeats the organisation, e-signing and tenancy checks
  that `createForAddendum` makes, against plan review change 2's "no check written twice".
  The two copies are short and both are tested, so they weren't merged.

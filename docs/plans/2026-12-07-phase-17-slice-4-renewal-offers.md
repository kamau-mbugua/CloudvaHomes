# Phase 17, slice 4: renewal offers and reminders

The fourth slice. Plan: `docs/plans/2026-12-07-phase-17-plan.md`. Earlier slices:

- slice 1: lease templates;
- slice 2 (`…-slice-2-lease-signing.md`): sending and the tenant signing;
- slice 3 (`…-slice-3-countersigning.md`): counter-signing and the locked final lease.

**The feature:**

1. **The offer.** From 60 days before a tenancy's lease end, staff send the tenant a renewal
   offer:
   - a new lease end date;
   - optionally, a new rent from a chosen month;
   - optionally, another lease template.
2. **The tenant's answer.** They get a text with a link and answer it there or in their
   portal:
   - **accept:** where e-signing is on, by signing the renewal through slices 2 and 3;
     otherwise with a code to their phone;
   - **decline:** with a way into giving notice;
   - **ask to talk:** staff are told, and the offer stays open.
3. **Reminders.** Unanswered offers are reminded 30 and 14 days before the lease ends.

A **direct renewal** (`POST /tenancies/:id/renew`, `RentChangesService.renew`) stays as it is
for staff who agree terms in person.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-07)

1. **When the new terms take effect.** The new end date, the rent change and the template
   apply only once the renewal is final:
   - **e-signing on:** when the renewal's signature request is `COMPLETED` (counter-signed,
     slice 3);
   - **e-signing off:** when the tenant accepts with a code sent to their phone on file.
     Staff chose the terms by making the offer, so nothing else is needed.

   Until then the tenancy is unchanged.
2. **Terms are checked when the offer is made, and again when they're applied.**
   - The checks:
     - the new end is after the current one;
     - the rent month can still change (`earliestChangePeriod`, as `schedule` checks);
     - no rent change already exists for that month;
     - the tenancy is `ACTIVE`, not under notice.
   - If one fails when the terms are applied (say the month was billed in the meantime), the
     accept or counter-sign is `409`. Nothing changes, and staff withdraw the offer and make a
     new one.
   - Applying runs in the same transaction as the step that finalises it.
3. **Renewals over two years can't be offered** (`422 RENEWAL_TOO_LONG`). The term runs from
   the day after the current lease end to the new end, checked with `isLeaseWithinTwoYears`.
   Offers are electronic, so they follow the same safe default as e-signing.
4. **One offer at a time per tenancy.** Any offer not yet final blocks another (`409
   RENEWAL_OFFER_OPEN`) and blocks a direct renewal (`409 RENEWAL_OFFER_OPEN` on
   `/renew`). Staff withdraw it first.
5. **The offer expires at the current lease end date** (the end of that day, Nairobi time) if
   it hasn't been accepted. Expiry is marked lazily and by the reminder job.
6. **A renewal's signed lease replaces the tenancy's lease document, but keeps the earlier
   e-signed one.**
   - Slice 3's counter-sign unattaches the previous `leaseUploadId`, and the daily clean-up
     deletes unattached files.
   - Clean-up deletes the stored file before the row. A file still referenced by
     `finalUploadId` would lose its bytes and keep its row.
   - So counter-signing must **not** unattach the previous file when it is any request's
     `finalUploadId`. Earlier finals stay downloadable from the staff signature-request list.
7. **The renewal PDF** is the tenancy's lease rendered with the offer's terms:
   - the new lease end;
   - the new rent;
   - the offer's template, if any, else the usual order.

   Above the clauses goes one paragraph: "This renews the lease that ends {current end}. The
   lease now ends {new end}.", plus "The rent is {new rent} from {month}." when there is a new
   rent. The PDF is frozen and hashed like any signature request.
8. **Decline offers a way to give notice.**
   - On the link page, "Give notice to move out" opens the tenant portal's notice page
     (phase 14) when the tenant has portal access. Otherwise it says "Contact {org} to give
     notice."
   - Declining doesn't give notice by itself.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No addenda (slice 5), and no mobile.
   Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, the migration, and the new job;
   - how accept works in both modes, and how the terms are applied in one transaction;
   - how the public routes run in the organisation's context (`runWithContext(emptyContext({
     orgId, userId: offer.sentById }))`, as `applicants.service.ts` does), so audits and
     stored files have an organisation and an uploader;
   - how expiry and the 30- and 14-day reminders each fire once;
   - **the existing tests you will edit and why.** Expect only renew tests, if `/renew` gains
     the open-offer check. List any others.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Renewing and rent changes:** `portfolio/tenancies/rent-changes.service.ts`
  (`renew`, `schedule`, `staying`, `earliest`, `applyDue`), `earliestChangePeriod` and
  `validateRentChange`, plus `TenanciesService.setLeaseEnd`. `RentChange` is unique per
  `(tenancyId, effectivePeriod)`.
- **Signing:** `lease-signing.service.ts`:
  - `create` (rendering, freezing, the token, the SMS);
  - `countersign`;
  - the conditional `updateMany` status changes;
  - `isLeaseWithinTwoYears`.

  `SignatureRequestKind` has `LEASE`. Slice 3's `LEASE_ALREADY_E_SIGNED` lock applies to
  `LEASE` only.
- **The lease PDF:** `TenanciesService.forLeasePdf(id, { previewTemplateId })` and
  `renderLeasePdf`.
- **Notice (phase 14):** the tenant portal's
  `GET`/`POST /tenant/accounts/:id/tenancies/:tenancyId/notice`, and
  `TenanciesService.giveNotice`.
- **Links without sign-in:** the slice 2 token pattern (`tokenHash`, `tokenEnc`,
  `shortLinks`, the IP and token rate limits). `/o/` is free in `frontend/src/App.tsx`.
- **Codes:** `OtpService.issue` and `verifyWithId`, as slice 2's `sendPublicCode` and
  `signPublic` use them (the target is tied to the phone and the record).
- **Scheduled jobs:**
  - `gate/gate-jobs.controller.ts` and `gate-log-purge.service.ts` (a jobs route behind job
    auth);
  - `infra/vm/cron/crontab`. A new line there ships with the deploy.
- **Running as an organisation without a sign-in:** `runWithContext(emptyContext({ orgId }))`
  (`applicants.service.ts`, `public-receipts.controller.ts`).

## What to build

### A. Data (migration)

1. `SignatureRequestKind` gets `RENEWAL`. `SignatureRequest` gets `renewalOfferId` (nullable,
   unique).
2. `OtpPurpose` gets `RENEWAL_ACCEPT` (10 minutes).
3. **A `RenewalOffer` model:**
   - `id`, `orgId`, `tenancyId`;
   - `status`: `SENT`, `VIEWED`, `SIGNING` (accepted, waiting for both signatures),
     `ACCEPTED` (terms applied), `DECLINED`, `WITHDRAWN` or `EXPIRED`;
   - the terms:
     - `currentLeaseEndDate` (`@db.Date`) and `newLeaseEndDate` (`@db.Date`);
     - `newRent` (BigInt, nullable) and `effectivePeriod` (nullable);
     - `leaseTemplateId` (nullable);
     - `message` (nullable, at most 500 characters);
   - the link: `tokenHash` (unique) and `tokenEnc`;
   - the response:
     - `sentById`, `sentAt`, `viewedAt`;
     - `talkRequestedAt`, `talkNote`;
     - `acceptedAt`, `acceptOtpCodeId`, `acceptIp`, `acceptUserAgent`;
     - `declinedAt`, `declineReason`;
     - `withdrawnAt`, `withdrawnById`;
     - `appliedAt`;
   - reminders: `reminded30At` and `reminded14At`;
   - `expiresAt`, `createdAt`, `updatedAt`;
   - a partial unique index allowing at most one offer per tenancy in `SENT`, `VIEWED` or
     `SIGNING`.

### B. Staff (`tenancies:update`; reading is `tenancies:view`; all audited)

1. **`POST /tenancies/:id/renewal-offers`** with `{ newLeaseEndDate, newRent?,
   effectivePeriod?, leaseTemplateId?, message? }`. It checks:
   - the tenancy is an `ACTIVE` `OCCUPANCY` one (`409 UNDER_NOTICE` for `NOTICE`, as
     `staying` says);
   - it has a `leaseEndDate`, and today (Nairobi) is within the 60 days before it and not
     after it (`409 RENEWAL_WINDOW`, with the first day offers open in the message);
   - Decision 2's term checks (`422` on the field);
   - Decision 3 (`422 RENEWAL_TOO_LONG`);
   - `newRent` and `effectivePeriod` are given together (`422`);
   - the template is the organisation's and not archived (`422`);
   - no open offer (Decision 4).

   Then it creates the offer with a random token, expiring per Decision 5, and texts the
   tenant (new org SMS type `renewal_offer`):

   > {Org} offers to renew your lease for Unit {unit} to {new end}{, rent {new rent} from
   > {month}}. Reply by {current end}: {link}

   The tenant also gets an in-app notice if they have portal access. If the SMS fails, the
   response says `smsSent: false`.
2. **`GET /tenancies/:id/renewal-offers`:** newest first, with the status, terms, times, the
   sender and, in `SIGNING`, the linked signature request's id and status.
3. **`POST /tenancies/:id/renewal-offers/:oid/withdraw`:** works in `SENT`, `VIEWED` or
   `SIGNING`.
   - In `SIGNING` it also cancels the linked signature request through slice 3's cancel
     path, unless it is `COMPLETED` (then `409`).
   - The tenant gets an in-app notice.
4. **`POST /tenancies/:id/renew`** (the existing direct renewal) is `409 RENEWAL_OFFER_OPEN`
   while an offer is open.

### C. The tenant's link (`/o/:token`, no sign-in, rate-limited like slice 2)

1. **`GET /public/renewal-offers/:token`** shows:
   - the organisation, property and unit, and the tenant's first name;
   - the current and new end dates, the new rent and month, and the template's name;
   - the staff message, the status and `expiresAt`;
   - `eSign` (whether accepting means signing);
   - for `SIGNING`, the signing path `/l/<token>`, built from the request's `tokenEnc`;
   - the masked phone;
   - `hasPortal`, so the page can offer "Give notice".

   The first view sets `VIEWED`. Closed offers show their status only.
2. **`POST …/:token/accept`.** It checks the offer is open and unexpired, the tenancy is still
   `ACTIVE`, and Decision 2's checks still pass.
   - **E-signing on:**
     - render the renewal PDF (Decision 7);
     - create a `RENEWAL` signature request (kind `RENEWAL`, `renewalOfferId`, `sentById` =
       the offer's sender) through the same code as `create`, with the same freezing, token
       and SMS;
     - set the offer to `SIGNING` with `acceptedAt`;
     - return `{ status: 'SIGNING', signPath: '/l/<token>' }`. The page goes there.
   - **E-signing off:** the body is `{ consent: true, code }`, after `POST …/:token/code`
     sends a `RENEWAL_ACCEPT` code to the phone on file (the slice 2 rate limits and
     phone-settled rule apply). In one transaction:
     - claim the offer (`SENT` or `VIEWED` to `ACCEPTED`, conditionally);
     - store the acceptance evidence (OTP id, IP, user agent);
     - apply the terms (section D);
     - set `appliedAt`.

     A wrong code is `422`.
3. **`POST …/:token/decline`** with an optional reason (at most 500 characters): `DECLINED`.
   The sender gets an in-app notice. The response includes `hasPortal`.
4. **`POST …/:token/talk`** with an optional note (at most 500 characters): sets
   `talkRequestedAt` and `talkNote`. The sender gets an in-app notice and a text to the
   organisation's phone, if it has one. The offer stays open. Asking again within 24 hours
   is a no-op.

### D. Applying the terms (one helper, inside the finalising transaction)

`applyRenewal(tx, offer)`:
1. re-checks Decision 2 against the database inside the transaction;
2. sets `tenancy.leaseEndDate`, and `leaseTemplateId` if the offer has one;
3. creates the `RentChange` when there is a new rent (note "Lease renewal", `createdById` =
   the offer's sender);
4. writes the audit entry `renewal.applied`;
5. sets the offer's `appliedAt`, and `ACCEPTED` when it was `SIGNING`.

It is called from:
- the e-signing-off accept;
- slice 3's `countersign`, when the request is `RENEWAL`, in the same transaction that sets
  `COMPLETED`.

A failing re-check rolls the whole step back with `409`.

Slice 3 changes for `RENEWAL` requests:
- Decision 6's "don't unattach a final";
- the `LEASE_ALREADY_E_SIGNED` lock stays `LEASE`-only, so a renewal can be sent after an
  e-signed lease.

### E. Reminders and expiry (job `renewal-reminders`, daily at 09:05 Nairobi)

**`POST /jobs/renewal-reminders`**, behind job auth. For every organisation:
1. mark open offers past `expiresAt` as `EXPIRED` (conditional `updateMany`);
2. for `SENT` or `VIEWED` offers whose tenancy is still `ACTIVE`:
   - when today is 30 or fewer days before `currentLeaseEndDate` and `reminded30At` is null,
     text the tenant (org SMS `renewal_reminder`) and set `reminded30At`;
   - the same at 14 days with `reminded14At`.

   At most one text per offer per run: if both are due (an offer made late), send only the
   14-day text and set both. Set the field with a conditional update before sending, so a
   second run never texts twice.

   > Reminder: {Org}'s offer to renew your lease for Unit {unit} closes on {current end}:
   > {link}
3. Add the crontab line `5 9 * * * /usr/local/bin/job.sh renewal-reminders`.

### F. Web

1. **On the tenancy:**
   - "Offer renewal" is shown in the window and hidden outside it, with a note saying when it
     opens;
   - a form with the new end date (default: one year after the current end), the new rent and
     month (default: the month after the current end), the template and the message;
   - a panel listing offers with their status, "Talk requested" with the note, "Withdraw",
     and for `SIGNING` the signing status from the signature panel.
2. **`/o/:token`:**
   - the terms and the message;
   - **when e-signing is on:** "Accept and sign", which goes to `/l/…`;
   - **when it's off:** consent ("I accept this renewal"), "Send code", the code box and
     "Accept";
   - "Decline" with a reason, then "Give notice to move out" (a portal link when `hasPortal`,
     else "Contact {org} to give notice");
   - "I'd like to talk first" with a note;
   - closed offers show their status only. Works on a phone; text says KodiHQ.
3. **The tenant portal:** an open offer shows "Your lease renewal offer", linking to
   `/o/<token>`.
4. **The SMS log:** add `renewal_offer` ("Renewal offer"), `renewal_reminder` ("Renewal
   reminder") and `renewal_talk` ("Renewal: tenant asks to talk", if you add that type).

## Tests that must exist

**Unit**

1. **The window:** day 61 before the end is closed, day 60 is open, the end day itself is
   open, and the day after is closed. Use Nairobi dates.
2. **The reminder choice:**
   - at 31 days, none;
   - at 30, the 30-day text;
   - at 14 with the 30-day text already sent, the 14-day text;
   - at 10 with neither sent, only the 14-day text, setting both;
   - after the end, none.
3. **The renewal term rule:** 24 months from the day after the current end is allowed, and one
   day more isn't.

**E2E** (a new file, `test/renewal-offers.e2e-spec.ts`)

4. **Offer:**
   - created in the window;
   - the tenant gets a text with an `/o/` link;
   - refusals:
     - outside the window (`409 RENEWAL_WINDOW`);
     - under notice (`409`);
     - no lease end (`409`);
     - a new end not after the current one (`422`);
     - over two years (`422 RENEWAL_TOO_LONG`);
     - a rent without a month (`422`);
     - an already-billed month (`409` or `422` as `schedule` gives it);
     - an archived template (`422`);
     - a second offer (`409 RENEWAL_OFFER_OPEN`);
     - a Caretaker without `tenancies:update` (`403`);
     - another organisation (`404`);
   - `/renew` while an offer is open is `409`.
5. **Accept with e-signing off:**
   - code, then accept, gives `ACCEPTED`: `leaseEndDate` is the new end, a `RentChange` exists
     for the month, the template is set, and the audit entry exists;
   - a wrong code is `422` and nothing changes;
   - accepting twice is `409`;
   - two accepts at once give one `RentChange`.
6. **Accept with e-signing on:**
   - accept gives `SIGNING` and a `RENEWAL` request whose frozen PDF holds the renewal
     paragraph and the new rent;
   - the tenancy is unchanged until the tenant signs and staff counter-sign;
   - then the offer is `ACCEPTED`, the tenancy has the new end and the `RentChange`, and
     `leaseUploadId` is the renewal's final;
   - the earlier e-signed lease's final is still attached and survives
     `uploads.cleanup(Date.now() + 2 days)`, with its bytes downloadable.
7. **The re-check when applying:** after acceptance (both modes), make the rent month billed
   (or create a clashing `RentChange`). The accept, or the counter-sign, is `409`, and nothing
   changed: the tenancy, the offer status, and no final attached.
8. **Decline and talk:**
   - decline gives `DECLINED`, notifies the sender and returns `hasPortal`;
   - talk sets `talkRequestedAt` and notifies the sender, the offer stays open, and a second
     talk within 24 hours sends nothing more.
9. **Withdraw:** in `SENT` the tenant is notified and the link shows `WITHDRAWN`. In `SIGNING`,
   the linked request is `CANCELLED`. After `COMPLETED` it is `409`.
10. **Expiry and reminders** (run the job route with a fixed date):
    - 30 days before: one text, `reminded30At` set, and a second run sends nothing;
    - 14 days before: one text;
    - an offer made 10 days before: one text only, with both fields set;
    - after the end: `EXPIRED`, and the link's actions are `409`;
    - a `NOTICE` tenancy gets no reminder.
11. **The tenant portal** lists an open offer with its link, and stops once it's accepted.
12. **Slice 2 and 3 tests still pass unchanged.**

## What the owner sees

- **On a tenancy whose lease ends within 60 days:** "Offer renewal", with a new end date,
  optionally a new rent and template, and a message.
- **The tenant** gets a text, and accepts (signing if e-signing is on), declines, or asks to
  talk. Unanswered offers are reminded 30 and 14 days before the lease ends.
- **Accepted renewals change the tenancy by themselves:** the end date, the rent from the
  chosen month and the template. Where e-signing is on, that happens once both sides have
  signed.

## Legal / Compliance

- **Accepting with a code when e-signing is off:** the tenant agrees to new terms, including a
  rent change, with a code to their phone. That is an acceptance of an offer, not a signed
  lease, and a paper renewal may still be wanted. Legal to confirm. Their answer changes
  wording, or whether the e-signing-off path is offered at all, not the design.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes. They override anything above that conflicts.

1. **`createForRenewalOffer` must not use slice 2's two-year check.** `create` measures from
   `tenancy.startDate` to `leaseEndDate`. For a renewal, that refuses every tenant whose
   tenancy began more than two years before the new end, which is most long-standing tenants.
   - The renewal path skips that check. The offer already passed Decision 3's renewal-term
     rule, so re-check that rule instead, with `isRenewalWithinTwoYears`.
   - Every other `create` check still applies: e-signing on, the tenancy current, the phone
     settled, and no open request of that kind.
   - Test: a tenancy that started 3 years ago, renewed for 12 months with e-signing on,
     reaches `SIGNING`.
2. **Sending a `LEASE` after any e-signed final.** Slice 3's `LEASE_ALREADY_E_SIGNED` only
   looks for a `COMPLETED` request of kind `LEASE`. Take a tenancy with a paper lease and an
   e-signed renewal: a new `LEASE` send would be allowed and would replace the renewal as the
   lease document.
   - Make the `LEASE` send `409 LEASE_ALREADY_E_SIGNED` whenever the tenancy's current
     `leaseUploadId` is any request's `finalUploadId` (the same test as `leaseESigned`).
   - Keep the existing `COMPLETED` `LEASE` check too.
   - Test: an uploaded paper lease, then an e-signed renewal, then sending a `LEASE` gives
     `409`.
3. **Each reminder claim is one conditional update.**
   - **The 14-day claim:** `updateMany({ where: { id, status: { in: ['SENT', 'VIEWED'] },
     reminded14At: null }, data: { reminded14At: now, reminded30At: row.reminded30At ?? now } })`.
   - **The 30-day claim:** `where: { …, reminded30At: null }`.
   - Send only when `count` is 1.
   - If the SMS then fails, keep the claim: a missed reminder is better than a double text.
     Log it with the offer id.
4. **The job runs each organisation in its own context:**
   `runWithContext(emptyContext({ orgId: org.id }), …)` per organisation, as
   `expenses.service.ts` `runRecurring` does. Then `this.db`, the audits and the SMS spec all
   carry that organisation. One organisation's failure is logged, and the run moves on.
5. **Money and dates in texts and the renewal paragraph** use the existing formatters, not
   hand-built strings:
   - `smsKes` (`common/money/money.ts`) and `shortPeriodLabel` (`rent-changes.ts`) in SMS
     texts, as `RentChangesService.notify` does;
   - `KES ${money(…)}` in the renewal paragraph, as `lease-pdf.ts` does.

## Progress

### Built
- **Schema & migration** (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270120090000_renewal_offers/migration.sql`, `backend/src/prisma/org-scope.extension.ts`):
  - Added `RENEWAL` to `SignatureRequestKind` and `renewalOfferId` (unique nullable FK) on `SignatureRequest`.
  - Added `RENEWAL_ACCEPT` to `OtpPurpose` (`OTP_TTL_MINUTES.RENEWAL_ACCEPT = 10`).
  - Added `RenewalOfferStatus` (`SENT`, `VIEWED`, `SIGNING`, `ACCEPTED`, `DECLINED`, `WITHDRAWN`, `EXPIRED`) and `RenewalOffer` model with partial unique index `renewal_offers_tenancy_open_idx` on `("tenancyId") WHERE "status" IN ('SENT', 'VIEWED', 'SIGNING')`.
  - Registered `'RenewalOffer'` in `ORG_SCOPED_MODELS`, applied the migration to `hodi_dev` and `hodi_test`, and regenerated Prisma Client.
- **Rules & unit tests** (`renewal-offers.rules.ts`, `renewal-offers.spec.ts`):
  - Pure 60-day Nairobi window check (`checkRenewalWindow`), 2-year renewal term rule from day after current end (`isRenewalWithinTwoYears`), Nairobi end-of-day expiry (`renewalOfferExpiresAt`), reminder chooser (`chooseRenewalReminder`), and formatters using `smsKes`, `shortPeriodLabel`, and `KES ${money(...)}`.
- **Backend services, routes & scheduled job**:
  - `renewal-apply.ts`: shared `applyRenewal(tx, offer, audit, now)` helper that re-checks Decision 2 inside the finalising transaction, updates `tenancy.leaseEndDate` (and `leaseTemplateId` if set), creates the `RentChange`, records `renewal.applied`, and marks `appliedAt` / `ACCEPTED`.
  - `renewal-offers.service.ts` & `renewal-offers.controller.ts`:
    - Staff routes: `POST /tenancies/:id/renewal-offers`, `GET /tenancies/:id/renewal-offers`, `POST /tenancies/:id/renewal-offers/:oid/withdraw`.
    - Public routes (`/public/renewal-offers/:token`, `/code`, `/accept`, `/decline`, `/talk`) with IP/token rate limits, `runWithContext(emptyContext({ orgId, userId: offer.sentById, sessionId: ... }))`, 24-hour talk cooldown, and `hasPortal` on decline.
    - Job route: `POST /internal/jobs/renewal-reminders` (`JobsGuard`) running each organisation in its own `runWithContext(emptyContext({ orgId }))` with isolated error logging, conditional `updateMany` expiry, and single conditional `updateMany` reminder claims (14-day claim also sets `reminded30At` if null).
    - Crontab line added in `infra/vm/cron/crontab`: `5     9  *   *   *    /usr/local/bin/job.sh renewal-reminders`.
  - `lease-signing.service.ts`:
    - Added `createForRenewalOffer` (uses `isRenewalWithinTwoYears` instead of slice 2's `startDate` check, renders the renewal PDF with Decision 7's summary paragraph and new terms, claims `SENT`/`VIEWED → SIGNING`, attaches frozen PDF, creates `RENEWAL` `SignatureRequest`).
    - In `create`: `LEASE` send returns `409 LEASE_ALREADY_E_SIGNED` whenever `tenancy.leaseUploadId` is any request's `finalUploadId` (in addition to `COMPLETED` `LEASE`).
    - In `countersign`: preserves any earlier e-signed final (`finalUploadId`) without unattaching it (Decision 6), and calls `applyRenewal(tx, offer, audit, countersignedAt)` in the same transaction for `RENEWAL` requests.
  - `rent-changes.service.ts`: `renew()` returns `409 RENEWAL_OFFER_OPEN` while an offer is open.
  - `lease-pdf.ts` & `tenancies.service.ts`: added `renewalSummary` paragraph above clauses and renewal overrides on `forLeasePdf`.
  - `tenant-portal.service.ts` & `tenant-portal.controller.ts`: added `GET /tenant/accounts/:id/renewal-offers`.
  - `notifications.service.ts`, `sms-types.ts`, `short-links.service.ts`: added `renewal_accept` (platform OTP via `sendRenewalAcceptCode`), `renewal_offer`, `renewal_reminder`, `renewal_talk` (org SMS), and `'renewal_offer'` short links.
- **Web**:
  - `RenewalOfferPage.tsx` (`/o/:token` in `App.tsx`): terms & message, "Accept and sign" (e-signing on) or consent + SMS code accept (e-signing off), "Decline" with "Give notice to move out" portal link or org contact fallback, "I'd like to talk first" with note, and closed-offer status view.
  - `TenancyActions.tsx`: "Offer renewal" dialog with 60-day window check & note when closed, +1 year & month-after-end defaults, offers list with status, "Talk requested" + note, "Withdraw", and linked signature status in `SIGNING`.
  - `TenantDashboard.tsx`: "Your lease renewal offer" banner linking to `/o/<token>`.
  - `smsLog.ts`: added labels and filter entries for `renewal_accept`, `renewal_offer`, `renewal_reminder`, and `renewal_talk`.

### Not built / Follow-ups
- Addenda (slice 5) and mobile app updates were intentionally left out.
- **Follow-up note**: During the full E2E run, `hodi_test`'s Postgres sequence `billing_ref_seq` crossed `100000` (yielding 6-digit `H100936`), causing pre-existing `^H\d{5}$` regex checks in `platform-admin-suite.e2e-spec.ts` and `platform.e2e-spec.ts` to fail until `ALTER SEQUENCE billing_ref_seq RESTART WITH 1` was run on `hodi_test`. Consider restarting `billing_ref_seq` inside `resetDb` in `test/helpers.ts` in a future maintenance pass.

### Verification
- **Backend formatting**: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
- **Backend lint**: `npm run lint` (`oxlint --type-aware --deny-warnings`) — 0 warnings, 0 errors (581 files).
- **Backend typecheck**: `npm run typecheck` — passed.
- **Backend unit tests**: `npm test` — 98 files, 540 tests passed (including `renewal-offers.spec.ts` tests 1–3 and formatters).
- **Backend build**: `npm run build` — passed.
- **Backend E2E tests (full suite)**: `npm run test:e2e` ran across all **80 files (616 tests)** — 78/80 passed on the initial run (including `renewal-offers.e2e-spec.ts` tests 4–11 + plan review tests, `lease-signing.e2e-spec.ts`, `lease-countersigning.e2e-spec.ts`, `lease-terms.e2e-spec.ts`, and `inspection-signing.e2e-spec.ts` unchanged); after resetting `billing_ref_seq` in `hodi_test`, the 2 sequence-dependent platform E2E files (`platform-admin-suite.e2e-spec.ts` and `platform.e2e-spec.ts`) passed 14/14 as well (all 80 files / 616 tests green).
- **Frontend lint**: `npm run lint` (`oxlint --deny-warnings`) — 0 warnings, 0 errors (500 files).
- **Frontend typecheck**: `npm run typecheck` — passed.
- **Frontend unit tests**: `npm test` (`TZ=Africa/Nairobi vitest run`) — 94 files, 889 tests passed.
- **Frontend build**: `npm run build` — passed.

### Fixed after review (Claude)

- **A withdraw could be overwritten by a counter-sign that had already read the offer.**
  - `countersign` reads the linked offer and checks it is `SIGNING`, but only with a plain
    read. A withdraw committing between that read and `applyRenewal`'s write would be
    overwritten: the offer went to `ACCEPTED` and the terms were applied.
  - Withdraw's later cancel of the request then failed as "closed" and was only logged. Staff
    saw "withdrawn" and the tenant was told so, but the tenancy had been renewed.
  - **Fix:** `applyRenewal` now starts by claiming the offer with
    `updateMany({ where: { id, status: <status it was read with>, appliedAt: null } })`,
    giving `409 RENEWAL_OFFER_CLOSED` when `count` is 0. The old unconditional `update` at
    the end is gone, and `RenewalOfferForApply.status` is typed as `RenewalOfferStatus`.
  - **Test** (`renewal-offers.e2e-spec.ts`): "applyRenewal refuses an offer that is no longer
    in the status it was read with". It failed before the fix: the promise resolved and the
    terms applied.
- **The test database:** Antigravity reset `hodi_test`'s `billing_ref_seq` by hand. That is
  the cause of slice 3's 2 platform-test failures, but it will grow back over time. The
  lasting fix (restart the sequence in `resetDb`) is still open for the owner to decide.

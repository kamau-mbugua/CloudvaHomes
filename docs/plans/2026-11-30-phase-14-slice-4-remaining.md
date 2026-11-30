# Phase 14, slice 4 — The rest of move-out: final bill, landlord notice, notice period, portal after move-out

One slice, five parts. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §1 Phase 14,
the open items:

- "A screen to set a tenancy's own notice period."
- "The landlord is told (agencies)."
- "Final billing: a final meter reading, with the caretaker asked on move-out day."
- "Portal read-only for 12 months after move-out."

Plus a security follow-up on slice 3 (part A). Slices 1–3 (deposit settlement) are done:
`2026-11-29-phase-14-slice-1-…`, `2026-11-30-phase-14-slice-2-…`, `2026-11-30-phase-14-slice-3-…`.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - for part D: exactly which readings a final bill takes, how a reading is kept off the next
     tenant's invoice, and what happens when a meter has no move-out reading;
   - for part E: exactly what a tenant can still see and do after move-out, and after 12 months.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.

## What already exists (use it, don't rebuild)

- **Notice:** `Organization.noticeDays`, `Tenancy.noticeDays` (null = the organisation's).
  `PATCH /tenancies/:id` accepts `noticeDays` (`UpdateTenancyDto`), and `noticeDaysFor()` lives
  in `tenancies.service.ts`. Tenant notice is `tenantNotice` and staff notice is `giveNotice`
  (both notify staff with `TENANCY_NOTICE`). The web tenancy actions are in
  `frontend/src/features/tenants/TenancyActions.tsx` and `actionLayout.ts` (Give notice, Renew
  lease…).
- **Landlords (agencies):** `Landlord` has `phone`, `email` and `userId` (owner-portal account,
  with sign-in by code). Properties have `landlordId` in `AGENCY` organisations. The owner portal
  is at `/owner` on the web. `NotificationsService.notifyUser` sends in-app and push messages,
  and the email templates are in `notifications/email-templates.ts`.
- **Meters:**
  - `MeterReading` is one per meter per `period` (`@@unique([meterId, period])`) and holds
    `previous`, `current`, `readAt` and `invoiceId` (set when billed).
  - `InvoiceBuilder.monthly()` bills a reading where `period` matches and `invoiceId` is null.
    It uses the metered line formula (`meteredAmount`, `toMilli`, the description "… (prev to
    current unit)").
  - `InvoiceIssuer.issue` marks the readings it used. The monthly run only bills `ACTIVE` and
    `NOTICE` tenancies.
  - The caretaker already gets a push on move-out day asking for the final reading (phase 19,
    slice 5).
- **Tenant portal:** `TenantPortalService` (`mine`, `overview` and `as(tenantId)`). Maintenance
  requests already refuse ended tenancies (`createForTenant` requires `ACTIVE` or `NOTICE`).
  The overview separates current tenancies from ended ones.
- **Deposit refund payouts (slice 3):** `resolveRefundDestinationPhone` and
  `phoneSignableFrom` in `deposit-settlement.service.ts`; `Tenant.phoneChangedAt` (set by
  `TenantsService.update` when staff change the phone).
- **Remittance precedent:** `payouts.service.ts` refuses a send when the landlord's payout
  details changed after approval (`PAYOUT_CHANGED`).

## What to build

### A. Security follow-up: the refund number can't be swapped by waiting out the 7 days

Found by review after slice 3. Staff can change a tenant's phone to their own number, wait 7 days,
then send the refund there. The "being sent" SMS then goes to that new number, so the tenant never
hears about it.

1. **Refuse an M-Pesa refund to `TENANT_PHONE` when the phone changed after approval**
   (`tenant.phoneChangedAt > settlement.approvedAt`): 409 `TENANT_PHONE_CHANGED_AFTER_APPROVAL`,
   "The tenant's phone was changed after this refund was approved. Record the refund by hand
   after confirming the number with the tenant."
   - This is in addition to the 7-day rule.
   - The staff view's `refundDestinations` shows this reason.
2. **Tell the old number when staff change a tenant's phone.** In `TenantsService.update`, when
   the phone changes:
   - SMS the **previous** number (org route, new `OrgSmsType` `'tenant_phone_changed'`): "{Org}:
     the phone number on your tenant account was changed to {masked new number}. If you didn't
     ask for this, contact {Org} on {org phone}."
   - Add an in-app notice to the tenant's portal account, if they have one.
   - A failed SMS doesn't fail the update.
   - This protects slice 7 signing as well.

### B. A tenancy's own notice period (web)

- New action **Notice period** in `TenancyActions` for `ACTIVE` and `NOTICE` tenancies, with
  `tenancies:update`. It opens a small dialog: "Notice period (days)", 0–365, empty = "Use the
  organisation's ({n} days)".
- It saves with `PATCH /tenancies/:id` `{ noticeDays }` (null clears it). This is already audited
  through the tenancy update.
- The tenancy detail shows "Notice period: 60 days (this tenancy)" or "30 days (organisation)".
- Put the label text in a helper with a test.
- No backend change beyond what's needed to read the organisation's default on the tenancy
  view, if it isn't there already.

### C. The landlord is told (agencies)

- When notice is given (tenant or staff) or withdrawn, on a property with a `landlordId` in an
  `AGENCY` organisation:
  - **in-app and push** to the landlord's owner-portal account (`landlord.userId`), if they have
    one: title "Notice to vacate · {unit}, {property}", body "{tenant name} plans to move out on
    {date}." (or "… withdrew their notice."), link `/owner`;
  - **an email** to `landlord.email`, if set, with the same text (KodiHQ email template style).
- **No SMS** to landlords for this (it would use the agency's SMS units; it can be added later).
- It never fails the notice. Audit isn't needed (the notice itself is audited).

### D. Final bill (the final meter reading)

**The problem today:**
- The monthly run skips `ENDED` tenancies, so the reading taken at move-out is never billed to
  the leaving tenant.
- That unbilled reading can then land on the **next** tenant's first invoice.

**Data** (migration `20261203090000_final_bills`): `Tenancy.finalBillInvoiceId String? @unique
@db.Uuid` and `Tenancy.finalBillSkippedReason String?`.

**`POST /tenancies/:id/final-bill`** (`invoices:create`), for an `ENDED` tenancy:

- **Readings it takes:** for each `ACTIVE` meter of a `METERED` charge that applies to the unit,
  the unbilled readings (`invoiceId` null) taken between the tenancy's start date and
  **`endDate` + 7 days** (by `readAt`, Nairobi date), in any period.
  - Each becomes a metered line, using the same formula as `monthly()`, with the description
    "Final reading — {charge} ({prev} to {current} {unit})".
  - Issue one `ADHOC` invoice through `InvoiceIssuer` (it marks the readings billed). Store
    `finalBillInvoiceId`.
- **Missing reading:** a metered meter with no such reading → 409 `FINAL_READING_MISSING`, with
  the meters listed. Staff can instead send `{ skip: true, reason }` (reason 10–300 characters).
  That sets `finalBillSkippedReason` and issues nothing (or bills only the meters that have
  readings). It is audited.
- **Nothing to bill** (no metered charges): `finalBillSkippedReason` = "No metered charges", 200.
- **Twice** → 409 `FINAL_BILL_EXISTS`. **Not `ENDED`** → 409 `TENANCY_NOT_ENDED`.
- Audit `tenancy.final_bill` (invoice id, lines, or the skip reason).

**Keeping a reading off the next tenant:** in `InvoiceBuilder.monthly()`, a reading taken
(`readAt`, Nairobi date) **before this tenancy's start date** belongs to a previous occupant.
- Skip it: don't bill it, and don't count it as missing.
- Existing tenancies are unaffected (their readings are after their start).

**Recording the move-out reading:**
- The caretaker records it for the move-out month.
- If that month's reading is already on an invoice (locked), they record it for the next month;
  the final bill takes it by date, not by period.
- **Check that the meter screens (web and app) let you pick the next month.** Report in Progress
  if they don't. Don't change the meter screens in this slice beyond what's needed to pick that
  month.

**Elsewhere:**
- **Dashboard:** new `ActionKind` `FINAL_BILLS_PENDING`: `ENDED` in the last 60 days, the unit
  has a metered charge, and no final bill or skip reason. It links to the tenancy-list filter
  `finalBill=pending`.
- **Web:**
  - a **Final bill** action on `ENDED` tenancies: preview the lines (a `GET
    /tenancies/:id/final-bill/preview` returning the lines and any missing meters), then issue;
    or "Skip, with a reason" when readings are missing;
  - once issued, a link to the invoice.
- **Deposit statement** (`DepositSettlementSection`): when the tenancy has metered charges and no
  final bill or skip yet, show "Issue the final bill first, so its charges can be deducted."
  The final bill then appears in the statement's unpaid-invoice suggestions as it does today.

### E. The tenant portal after move-out

**Up to 12 months after `endDate`**, an ended tenancy stays in the portal **read-only**:
- invoices, statements, payments, documents, inspections and the deposit statement can be seen;
- the tenant can still **pay what they owe** and agree or dispute a deposit statement;
- nothing else can be created (maintenance already refuses; check notice and any other create
  endpoints, and report them in Progress).

**After 12 months** (`endDate` + 12 months, Nairobi):
- the ended tenancy no longer appears in the overview, the tenancy lists or the dashboard;
- `GET` endpoints for that tenancy return 404 `TENANCY_ARCHIVED` ("This home was archived 12
  months after you moved out. Contact {org} for your records.");
- **unless the tenant still owes that organisation money** (account balance > 0): then it
  stays visible and payable.

If, after that, the tenant has no tenancy left that they can see with an organisation, that
account drops out of `mine()` and the account switcher.

**Web and app:**
- an ended home shows the label "Moved out {date} · read only";
- the dashboard's to-do list and "My homes" ignore ended homes, as they do today.

## Tests that must exist

**A.**
1. The tenant's phone changed after approval (`phoneChangedAt` set after `approvedAt`, even more
   than 7 days ago) → `TENANT_PHONE` refund 409 `TENANT_PHONE_CHANGED_AFTER_APPROVAL`; a phone
   changed before approval (and over 7 days ago) → allowed.
2. Staff change a tenant's phone → one SMS to the **old** number with the masked new number,
   and an in-app notice if they have a portal account. Re-saving the same number → no SMS.

**B.**
3. Web helper: the label for an own notice period vs the organisation default. (The API already
   has a test for `noticeDays`; add one if not: setting and clearing it changes the notice
   preview.)

**C.**
4. Agency property with a landlord who has a portal account and an email: tenant gives notice →
   one in-app notice for the landlord user and one email; staff withdraw → the "withdrew"
   notice. A landlord-org (not agency) property → nothing sent to landlords. A landlord without
   a portal account or email → nothing, and no error.

**D.**
5. Final bill: ended tenancy, a water meter with the last billed reading 100 and a move-out
   reading of 112 (taken on `endDate`) → an `ADHOC` invoice with one line (12 units × rate),
   the reading's `invoiceId` set, `finalBillInvoiceId` stored, audited.
6. Missing reading → 409 `FINAL_READING_MISSING` listing the meter. `skip` with a reason → no
   invoice, reason stored, audited. Twice → 409 `FINAL_BILL_EXISTS`. Not ended → 409
   `TENANCY_NOT_ENDED`.
7. **The next tenant isn't billed the old reading:** a new tenancy on the same unit starting the
   day after move-out, with the final bill not yet issued → its monthly invoice has no meter line
   for that reading, and doesn't report it missing. After the final bill, the old tenant has it.
8. A reading taken up to 7 days after `endDate` is included; 8 days after is not.
9. Dashboard `FINAL_BILLS_PENDING` counts an ended tenancy with a metered charge and no final
   bill; the filter lists it; issuing or skipping removes it.

**E.**
10. Ended 3 months ago: the tenant sees the tenancy, its invoices and the deposit statement, and
    can start an M-Pesa payment for an amount owed; maintenance requests are refused.
11. Ended 13 months ago, balance 0 → overview without it, `GET` on its invoices → 404
    `TENANCY_ARCHIVED`, and the account drops out of `mine()` when it was their only tenancy
    there. Same, but the balance is above 0 → still visible and payable.

**Web/app:**
12. The "Moved out {date} · read only" label (web helper test and an app widget test).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- **Landlords are told in-app and by email, not by SMS** (SMS would use the agency's units).
  Say if you want an SMS option.
- **A final bill takes readings up to 7 days after move-out**, and staff can skip it with a
  reason. Say if you want a different window.
- **After 12 months an ended home disappears from the tenant's portal,** unless they still owe
  money.
- **The old-number SMS when staff change a tenant's phone** uses the organisation's SMS units.
  It's the main protection against a swapped number.

## Progress

### Built
- **Part A — Refund number security & old-number SMS:**
  - `DepositSettlementService.refundDestinationsFor` and `resolveRefundDestinationPhone` (called from `PayoutsService.sendDepositRefund` both pre-flight and inside the transaction) refuse `TENANT_PHONE` when `tenant.phoneChangedAt > settlement.approvedAt` (`409 TENANT_PHONE_CHANGED_AFTER_APPROVAL`), even if the change was more than 7 days ago, and surface the exact reason in `refundDestinations`.
  - `TenantsService.update` sends an organisation SMS (`OrgSmsType` `'tenant_phone_changed'`) to the **previous** phone number with the masked new number and organisation contact phone whenever `phone !== before.phone`, plus an in-app `UserNotification` (`TENANT_PHONE_CHANGED`) when the tenant has a portal account (`userId`). Delivery failures are caught and logged so saving never fails; re-saving the same phone sends nothing.
- **Part B — Tenancy's own notice period (web):**
  - Added `orgNoticeDays` to `TenanciesService.get()`, `noticePeriodText` in `frontend/src/features/tenants/leaseTerms.ts`, the `"Notice period: {n} days (this tenancy|organisation)"` display on `UnitDetailPage.tsx`, and the **Notice period** action + sheet in `TenancyActions.tsx` (`tenancies:update`, `ACTIVE`/`NOTICE`, saving `0–365` or `null` via `PATCH /tenancies/:id`).
- **Part C — Landlord is told (agencies):**
  - Added `landlord_tenancy_notice` email template and `NotificationsService.sendLandlordTenancyNotice`. `TenanciesService.giveNotice`, `tenantNotice`, and `withdrawNotice` notify the property's landlord (only when `organization.kind === 'AGENCY'` and `property.landlordId` is set) via in-app + push (`userId`, `actionUrl: '/owner'`) and KodiHQ-styled email (`email`), never SMS, without failing the notice on notification errors.
- **Part D — Final bill (move-out meter reading):**
  - Added migration `20261203090000_final_bills` (`Tenancy.finalBillInvoiceId` unique nullable UUID FK to `invoices`, `Tenancy.finalBillSkippedReason`).
  - Added `FinalBillsService` (`GET /tenancies/:id/final-bill/preview` and `POST /tenancies/:id/final-bill`), issuing an `ADHOC` invoice via `InvoiceIssuer` for unbilled readings (`invoiceId === null`) across any period whose Nairobi `readAt` date is between `startDate` and `endDate + 7 days`, locking `MeterReading.invoiceId`, storing `finalBillInvoiceId`, or storing `finalBillSkippedReason` (`409 FINAL_READING_MISSING` unless skipped with a 10–300 char reason; `'No metered charges'` when none apply; `409 FINAL_BILL_EXISTS` on repeat; `409 TENANCY_NOT_ENDED` when not ended), audited as `tenancy.final_bill`.
  - **Owner go-ahead change #1:** `InvoiceBuilder.monthly` skips unbilled readings taken **on or before** the tenancy's `startDate` (`todayInNairobi(r.readAt) <= formatDateOnly(t.startDate)`), not only strictly before it, so on a same-day move-out / move-in changeover a reading taken that day stays off the incoming tenant's monthly invoice (neither billed nor reported missing) and goes onto the outgoing tenant's final bill.
  - Added dashboard action `FINAL_BILLS_PENDING` (`ENDED` within 60 days, active metered meter on unit, no `finalBillInvoiceId` or `finalBillSkippedReason`), `GET /tenancies?finalBill=pending`, web `FinalBillSheet.tsx` + invoice link in `TenancyActions.tsx` / `UnitDetailPage.tsx`, and the `needsFinalBill` hint in `DepositSettlementSection.tsx` (`"Issue the final bill first, so its charges can be deducted."`).
  - **Meter reading next-month check & updates:** Web `MeterReadingsPage.tsx` previously capped `MonthPicker` at `max={thisMonth}`, blocking next-month entry when the move-out month's reading was already locked on an invoice; updated to `max={shiftPeriod(thisMonth, 1)}`. Mobile `meters_screen.dart` hardcoded `_period = nairobiPeriod()`; added a `'Record move-out reading for {nextMonth}'` button (`Key('reading-next-month')`) on `ReadingScreen` whenever the current month's reading is already billed.
- **Part E — Tenant portal after move-out & 12-month archive:**
  - Added `tenancy-visibility.ts`: ended tenancies stay visible read-only for 12 months after `endDate` (Nairobi), allowing viewing records, agreeing/disputing deposit statements, and paying owed balances (including property-scoped STK channels). After `endDate + 12 months` with `balance <= 0`, tenancies drop from `overview`, `consolidatedOverview`, and `mine()`, and `GET` endpoints return `404 TENANCY_ARCHIVED` (`"This home was archived 12 months after you moved out. Contact {org} for your records."`); when `balance > 0`, they remain visible and payable.
  - **Create-endpoint check:** `POST /tenant/accounts/:id/requests` (`409 NO_ACTIVE_TENANCY`) and `POST /tenant/accounts/:id/tenancies/:tenancyId/notice` (`409 TENANCY_ENDED`) already refused ended tenancies. Added `409 TENANCY_ENDED` to `GET /tenant/accounts/:id/tenancies/:tenancyId/notice` (`noticePreview`) and `409 NO_ACTIVE_TENANCY` to `POST /tenant/accounts/:id/uploads` (`uploadMaintenancePhoto`).
  - **Owner go-ahead change #2:** Updated `SessionsService` to emit `hasArchivedTenancies: true` when a user's tenant tenancies are all archived (`tenantOf` empty) while leaving `organizations`, `activeOrganization`, and `ownerOf` untouched. Updated web (`portals.ts`, `NoOrganizationPage.tsx`) and mobile (`session.dart`, `router.dart`) so a tenant-only user whose homes are all archived still signs in cleanly and sees `"You have no current homes on KodiHQ"`, and ended homes within 12 months show `"Moved out {date} · read only"`.

### Not built / deferred
- Nothing from the slice was skipped.

### Checks run
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — passed (prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/errors, 64 unit test suites / 340 tests passed, 47 e2e suites / 352 tests passed including `test/phase-14-slice-4.e2e-spec.ts`).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — passed (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, 66 suites / 759 tests passed).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — passed (0 formatting changes, `flutter analyze` 0 issues, 328 tests passed).

## Fixed after review (Claude)

- **The final bill and the new-tenant guard divided readings differently.** The guard gives a
  reading taken on or before a tenancy's start day to the tenancy before it. The final bill,
  however, took readings from the tenancy's own start day up to move-out + 7 days, even after a
  new tenant had moved in. Example: old tenant out on the 15th, new tenant in on the 17th,
  reading on the 20th. The guard gave it to the new tenant, the final bill to the old one, and
  whichever ran first took it.
  - The final bill now takes readings **after** the tenancy's start day, up to the earlier of
    move-out + 7 days and the **next tenancy's start day** on the unit. Every reading belongs to
    exactly one tenancy.
  - New e2e case "a reading taken after the next tenant moved in (within the 7-day grace) is the
    new tenant's, not the old final bill's". With the old window, the leaving tenant's final bill
    took KES 2,000 of the new tenant's water.


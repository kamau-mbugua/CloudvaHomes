# Phase 15, slice 2 — Enquiries, viewings and the applicant pipeline

One slice only. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §2 Phase 15 (Vacancy
listings and applicants), the item "Enquiries and viewings, with OTP and rate limits", and the
first two stages of "Applicant pipeline" (`ENQUIRY`, `VIEWING`).

Slice 1 (`docs/plans/2026-11-30-phase-15-slice-1-vacancy-listings.md`) is done: vacancies,
the public `/rent` pages, photos and sharing. Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migrations (schema and permission data);
   - the public enquiry flow step by step: which requests, which rate limits, where the code is
     checked, and what a spammer or a bot can and can't do;
   - how viewing times are worked out from the slots, and how two people can't take the last
     place at the same time;
   - who is told about an enquiry or a viewing, by what (in-app, push, SMS), and what the
     message says;
   - what applicant data is stored, who can see it, and where it must never appear (logs,
     audit, public responses).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ. Money is `BigInt` minor units.
7. **Short-stay hosts must see no change.** Their site, bookings and roles behave as today, and
   their existing tests pass unedited.

## Why

A published vacancy today only offers Call and WhatsApp. Staff lose track of who asked, when
they're coming to view, and who turned up. Caretakers, who show the unit, hear about viewings
late or not at all. This slice records every enquiry, lets people book a viewing time the
organisation offers, tells the right staff, and gives the team one list of applicants.

## What already exists (use it, don't rebuild)

- **Vacancies (slice 1):** `VacanciesService` (`backend/src/modules/vacancies/`), the public
  `/rent` endpoints in `stays/public/public-site.service.ts` (`listRent`, `getRent`,
  `requireSite`), and the guest pages `frontend/src/site/RentListPage.tsx` /
  `RentDetailPage.tsx`. The vacancy closes itself on move-in through
  `TenanciesService.onMoveIn` (`closeOnMoveIn`); `withdraw` closes it by hand.
- **Phone codes:** `OtpService.issue / verify` (`auth/otp.service.ts`) with `OtpPurpose` and
  `OTP_TTL_MINUTES`. The guest booking flow is the pattern to copy: `verifyPhone` →
  `NotificationsService.sendBookingCode` → `verifyGuestBookingOtp` in `createBooking`
  (`public-site.service.ts`).
- **Rate limits:** `RateLimitService.hit({ key, limit, windowSeconds }, …)` (backed by
  `RateLimitBucket`), as used by `verifyPhone` (5 per phone per 10 minutes, 20 per IP per hour)
  and `createBooking` (10 per IP per hour).
- **Telling staff:**
  - `NotificationsService.notifyUser` writes the in-app notice and sends a push to the user's
    devices (`DeviceToken`).
  - `NotificationsService.sendSms({ kind: 'org', orgId, type }, phone, text)` sends from the
    organisation's SMS account.
  - Choosing who to tell: `TaskPushesService.recipientsFor(members, permission, propertyIds)` and
    `canReceive` (`maintenance/task-pushes.service.ts`, `task-pushes.rules.ts`). They pick active
    members who hold a permission and are assigned the property (`Membership.propertyIds`, empty
    = all).
- **Mobile push routing:** `mobileRouteForActionUrl` (`mobile/lib/core/notifications/push_service.dart`).
- **Permissions:** `roles/permissions.ts`. `HOST_PERMISSIONS` already leaves out the vacancy
  keys; the backfill pattern is `20261204090100_backfill_vacancy_permissions`.
- **Property scope:** `propertyScope()` / `allowedPropertyIds()` (`portfolio/property-scope.ts`).
- **Nairobi dates:** `todayInNairobi`, `parseDateOnly`, `formatDateOnly`. All viewing times are
  in Africa/Nairobi (UTC+3, no daylight saving).

## What to build

### A. Data (one migration, `20261208090000_applicants_viewings`)

- `OtpPurpose` gets `RENTAL_ENQUIRY` (`OTP_TTL_MINUTES`: 10).
- **`ViewingSlot`**: a weekly window when a property can be viewed.
  - Fields: `id`, `orgId`, `propertyId`, `weekday` (0 = Sunday … 6), `startTime` and `endTime`
    ("HH:mm", end after start), `slotMinutes` (15, 30, 45 or 60), `capacity` (people per time,
    1–10, default 1), timestamps.
  - Up to 14 per property; windows on the same day must not overlap.
- **`Applicant`**:
  - `id`, `orgId`, `propertyId`, `unitId`, `vacancyId`;
  - `name` (2–80), `phone` (E.164, confirmed by code on the public form), `email?`;
  - `moveInDate?` (date), `message?` (up to 1000);
  - `source`: new enum `ApplicantSource` with `WEBSITE`, `WHATSAPP`, `FACEBOOK`, `WALK_IN`,
    `PHONE`, `REFERRAL`, `OTHER`;
  - `status`: new enum `ApplicantStatus` with all the spec's stages: `ENQUIRY`, `VIEWING`,
    `APPLIED`, `APPROVED`, `CONVERTED`, `REJECTED`, `WITHDRAWN`. Only the first two and the two
    endings are used in this slice;
  - `closedAt?`, `closeReason?` (up to 200), `createdById?` (null when it came from the public
    form), timestamps.
  - Partial unique index: **one open applicant per phone per vacancy** (status not `REJECTED`,
    `WITHDRAWN` or `CONVERTED`).
- **`Viewing`**:
  - `id`, `orgId`, `propertyId`, `vacancyId`, `applicantId`;
  - `startsAt` (timestamptz);
  - `status`: new enum `ViewingStatus` with `BOOKED`, `ATTENDED`, `NO_SHOW`, `CANCELLED`;
  - `cancelReason?`, `bookedById?` (null = booked from the public form), `outcomeById?`,
    timestamps.
  - One `BOOKED` viewing per applicant at a time (partial unique index).
- **`ApplicantNote`**: `id`, `orgId`, `applicantId`, `authorId`, `body` (up to 2000),
  `createdAt`.
- All four are org-scoped (`ORG_SCOPED_MODELS`).

### B. Permissions (second migration, `20261208090100_backfill_applicant_permissions`)

- New group `applicants` with `applicants:view` (see enquiries, applicants and viewings) and
  `applicants:update` (viewing slots, booking and cancelling viewings, outcomes, notes, closing
  applicants).
- **Hosts never get them.** Add them to the keys `HOST_PERMISSIONS` leaves out. Every
  `/applicants`, `/viewings` and `/properties/:id/viewing-slots` endpoint refuses a `HOST`
  organisation with 409 `HOST_ORG_NO_APPLICANTS`, even for the owner.
- Landlord and agency defaults:
  - **Manager** and **Caretaker** get both. The caretaker shows the unit and is limited to their
    assigned properties as usual.
  - **Accountant** gets neither. Applicant details are personal data they don't need; make sure
    `RENT_VIEW_ALL` doesn't hand them `applicants:view`.
- The data migration adds both to the existing `MANAGER` and `CARETAKER` system roles of
  landlord and agency organisations, following the slice 1 backfill.

### C. Viewing times

- `GET /properties/:id/viewing-slots` (`applicants:view`) and `PUT /properties/:id/viewing-slots`
  `{ slots: [...] }` (`applicants:update`) replace the property's whole set. Audited
  (`viewing_slots.update`).
- **Bookable times** for a property are worked out, never stored:
  - every `slotMinutes` step from `startTime` while the viewing still ends by `endTime`, on each
    matching weekday;
  - from 2 hours from now to 14 days ahead, Nairobi time;
  - leaving out times already holding `capacity` `BOOKED` viewings.
- Put this in a pure helper with tests.
- **Taking the last place:** booking locks the property row (`SELECT … FOR UPDATE`) and counts
  `BOOKED` viewings at that `startsAt` inside the same transaction. When the time is full: 409
  `VIEWING_TIME_FULL`, "That time has just been taken. Please pick another."

### D. The public enquiry (on the vacancy page)

All of this works only for a **published** vacancy on a **published** landlord or agency site
(404 otherwise, the same as `getRent`).

1. `GET /public/sites/:slug/rent/:id/viewing-times` returns `{ times: [ISO…] }` for the
   vacancy's property. It's empty when the property has no slots. It carries no personal data.
   Rate limit: the same bucket as `listRent`.
2. `POST /public/sites/:slug/rent/:id/verify` `{ phone }`:
   - sends a `RENTAL_ENQUIRY` code by SMS from the organisation's account (new
     `NotificationsService.sendEnquiryCode`, type `enquiry_otp`): "Your {business} code is
     {code}. It expires in 10 minutes.";
   - rate limits: 5 per phone per 10 minutes and 20 per IP per hour, as in `verifyPhone`;
   - an SMS failure becomes the same plain 502 `DELIVERY_FAILED` message the booking flow uses.
3. `POST /public/sites/:slug/rent/:id/enquiries`:
   - Body: `{ name, phone, code, moveInDate?, message?, viewingAt?, source? }`. `source` is only
     `WEBSITE`, `WHATSAPP` or `FACEBOOK` from the public form; anything else is treated as
     `WEBSITE`.
   - Rate limits:
     - 10 per IP per hour;
     - 3 per phone per organisation per day. On the 4th: 429 with "You've already sent us a few
       enquiries today. We'll be in touch.";
     - checked **before** the code, so wrong codes count too.
   - A wrong or expired code → 422 `INVALID_CODE`.
   - **If the phone already has an open applicant for this vacancy**, use that one: update the
     name, move-in date and message, and add the new message as a note. Don't create a second
     applicant.
   - **With `viewingAt`:**
     - it must be one of the bookable times (422 `VIEWING_TIME_INVALID` otherwise), booked under
       the lock from C;
     - the applicant moves to `VIEWING`;
     - an existing `BOOKED` viewing for that applicant is cancelled first (rebooking).
   - **Without it:** the applicant stays (or starts) in `ENQUIRY`.
   - Response: `{ received: true, viewing: { startsAt } | null }`. No ids, nothing about other
     applicants.
   - Audited (`applicant.enquiry`, `viewing.book`) with ids, status and source only. **Never put
     the phone, name or message in audit rows or logs.**
4. **Confirmation SMS** to the applicant when a viewing is booked, type `viewing_booked`:
   "{business}: your viewing of {vacancy title} is on {Tue 9 Dec, 10:30}. To change it, call
   {contact phone}."
5. **Guest site** (`RentDetailPage.tsx`):
   - an **Enquire** form (name, phone, move-in date, message, and an optional **Pick a viewing
     time** list grouped by day);
   - then the code step, then a thank-you that shows the booked time;
   - the Call and WhatsApp buttons stay.
   - The page reads `?src=whatsapp|facebook` and sends it as `source`.
   - `GET /vacancies/:id/share` (slice 1) changes only in two fields; `url`, `shortUrl` and
     `text` stay exactly as they are:
     - `whatsappUrl` carries the same text but with a short link to `{url}?src=whatsapp`;
     - `facebookUrl` shares `{url}?src=facebook`.
     - Each source link is its own short code, reused on later calls.
   - Update slice 1's share test only where these two fields change.

### E. Telling staff

- **Who:** active members with `applicants:update` assigned to the vacancy's property, using
  `recipientsFor` / `canReceive`. Owners are included the same way they are for maintenance.
- **New enquiry** (no viewing): in-app and push, kind `APPLICANT_ENQUIRY`, "New enquiry:
  {vacancy title}", body "{first name} · {property}", `actionUrl` `/app/applicants/{id}`.
- **Viewing booked or rebooked** (public or staff): in-app and push, kind `VIEWING_BOOKED`,
  "Viewing {Tue 9 Dec, 10:30}: {vacancy title}", `actionUrl` `/app/viewings`.
  - Also an **SMS** (type `viewing_staff`) to each recipient who has a phone and **no**
    registered push device. That way a caretaker without the app still hears about it.
- **Viewing cancelled by staff:** SMS to the applicant (type `viewing_cancelled`): "{business}:
  your viewing on {time} has been cancelled. {reason if given} Call {contact phone} to rebook."
- Telling people is best effort. A failed push or SMS never fails the enquiry or the booking:
  send after the transaction commits.

### F. Staff API

Read with `applicants:view`, change with `applicants:update`, all property-scoped (404 outside
scope):

- `GET /applicants?status=&vacancyId=&propertyId=&q=`: `q` matches name or phone. Each row
  includes the next booked viewing.
- `GET /applicants/:id`: with viewings (newest first) and notes (with author name).
- `POST /applicants`: staff add someone who called or walked in. Body: `{ vacancyId, name,
  phone, source, moveInDate?, message? }`, no code needed. The same "one open applicant per
  phone per vacancy" rule applies, giving 409 `APPLICANT_EXISTS` with the existing id.
- `POST /applicants/:id/notes` `{ body }`.
- `POST /applicants/:id/reject` `{ reason? }` and `POST /applicants/:id/withdraw` `{ reason? }`:
  - set the status, `closedAt` and `closeReason`;
  - cancel any `BOOKED` viewing (no SMS on reject; staff tell the person themselves);
  - give 409 `APPLICANT_CLOSED` if already closed.
  - No SMS on reject is deliberate, so a rejection is never sent by accident.
- `POST /applicants/:id/viewings` `{ startsAt }`:
  - staff book any future time on the hour or half-hour, inside or outside the slots, with no
    capacity check;
  - this replaces an existing `BOOKED` one;
  - the applicant moves to `VIEWING`; SMS and staff notices as in D4 and E.
- `GET /viewings?from=&to=&propertyId=&status=`: the agenda, with applicant name and phone,
  vacancy title, unit number and property.
- `POST /viewings/:id/cancel` `{ reason? }` (SMS to the applicant), `POST /viewings/:id/attended`,
  `POST /viewings/:id/no-show`.
  - An outcome can only be set once the start time has passed (422 `VIEWING_NOT_STARTED`).
  - These only work on a `BOOKED` viewing (409 `VIEWING_NOT_BOOKED`).
- **When the vacancy closes** (move-in or withdraw), in the same transaction:
  - every future `BOOKED` viewing on it is cancelled with reason "The unit has been let" or
    "No longer available";
  - after commit, each of those applicants gets the `viewing_cancelled` SMS;
  - open applicants stay as they are (slice 3 handles conversion and closing).
- Every change is audited (`applicant.create`, `.note`, `.reject`, `.withdraw`, `viewing.book`,
  `.cancel`, `.attended`, `.no_show`), with no phone, name, message or note text in the audit.

### G. Staff web

- **Properties → Applicants** (`applicants:view`, landlord and agency only):
  - the list with status tabs (Enquiry, Viewing, Closed) and vacancy and property filters;
  - **Add applicant**;
  - an applicant drawer with contact (Call, WhatsApp, copy phone), the vacancy, move-in date,
    message, viewings with Cancel / Attended / No-show, notes, **Book viewing** (a date and time
    picker that suggests the bookable times), and **Reject** / **Withdraw** with a confirmation
    and an optional reason.
- **Properties → Viewings** (`applicants:view`): an agenda grouped by day, today first, with a
  property filter and the same row actions.
- **Property page:** a **Viewing times** card (`applicants:view` to see, `applicants:update` to
  edit) to add, change and remove weekly windows, showing a preview of the next bookable times.
- **Vacancy editor:** counts of open enquiries and booked viewings, linking to the filtered
  Applicants list.
- Put the labels (statuses, sources), the "next viewing" text and the viewing-time grouping in
  a helper with tests.

### H. Staff app (Flutter)

- **More → Viewings** (shown with `applicants:view`):
  - today's and the next 7 days' viewings for the user's properties;
  - each with time, applicant name, unit and property, **Call** and **WhatsApp**;
  - **Attended** / **No-show** once the time has passed.
- `mobileRouteForActionUrl` sends `/app/viewings` and `/app/applicants/…` to this screen in staff
  mode.
- Online only. No offline queue for viewings in this slice.

### Not in this slice

- The application form, documents, approval, "Make tenant" and the 6-month deletion (slice 3).
  Applicant data from this slice is covered by slice 3's deletion job; note it in Progress.
- Self-service cancel or rebook links for applicants. They call or WhatsApp.
- Waitlist, the embeddable list and reports (slice 4).
- Any change for short-stay hosts.

## Tests that must exist

**Backend e2e (new `backend/test/applicants.e2e-spec.ts`):**

1. **Viewing slots:**
   - a manager saves weekly windows; overlapping windows or end before start → 422;
   - a caretaker assigned elsewhere gets 404 for this property;
   - a `HOST` owner → 409 `HOST_ORG_NO_APPLICANTS`.
2. **Bookable times** from the public endpoint:
   - only times inside the windows, at least 2 hours ahead and at most 14 days ahead;
   - a full time (capacity reached) is left out;
   - an unpublished vacancy or a host site → 404.
3. **Public enquiry without a viewing:**
   - verify, then submit with the right code → one `ENQUIRY` applicant with source `WEBSITE`;
   - a wrong code → 422;
   - a second enquiry from the same phone updates the same applicant and adds a note;
   - the response holds no ids.
4. **Public enquiry with a viewing:**
   - the applicant moves to `VIEWING` and a `BOOKED` viewing exists;
   - the applicant got the `viewing_booked` SMS;
   - a time not in the bookable list → 422 `VIEWING_TIME_INVALID`.
5. **Last place:** with capacity 1, two enquiries race for the same time. Exactly one gets the
   viewing and the other gets 409 `VIEWING_TIME_FULL`. Run them concurrently.
6. **Rate limits:**
   - the 6th code request for a phone within 10 minutes → 429;
   - the 4th enquiry from a phone to the same organisation in a day → 429, even with a wrong
     code.
7. **Staff told:**
   - a manager and the caretaker assigned to the property get the `APPLICANT_ENQUIRY` and
     `VIEWING_BOOKED` notices;
   - a caretaker assigned to another property and an accountant don't;
   - a recipient with no device token gets the `viewing_staff` SMS, and one with a token doesn't.
8. **Staff actions:**
   - add a walk-in applicant (a duplicate → 409 `APPLICANT_EXISTS`);
   - book a viewing; cancel it (the applicant gets the `viewing_cancelled` SMS);
   - mark attended before the start → 422, and after it → `ATTENDED`;
   - reject an applicant with a booked viewing → `REJECTED`, the viewing is `CANCELLED`, and no
     SMS is sent;
   - acting on a closed applicant → 409.
9. **Vacancy closes:** a tenancy starts on the unit. Future booked viewings become `CANCELLED`
   and those applicants get the SMS; open applicants keep their status.
10. **Permissions and privacy:**
    - an accountant gets 403 on `/applicants`;
    - after the backfill, an existing landlord's manager and caretaker hold both permissions;
    - host roles are unchanged;
    - no audit row from this file's flows contains the applicant's phone, name or message
      (search the audit JSON);
    - another organisation's applicant → 404.
11. **Share sources:** `GET /vacancies/:id/share` gives a WhatsApp link that opens with
    `?src=whatsapp` and a Facebook link with `?src=facebook`. An enquiry sent with
    `source: 'FACEBOOK'` is stored as `FACEBOOK`, and `WALK_IN` from the public form becomes
    `WEBSITE`.
12. **Hosts unchanged:** the existing stays and site e2e suites pass without edits.

**Backend unit:**

13. The bookable-times helper: the steps inside a window; a viewing that would run past
    `endTime` is left out; the 2-hour lead; the 14-day end; capacity; Nairobi days at the UTC
    date line (a 01:00 Nairobi slot is the previous day in UTC).

**Web:**

14. The helper: status and source labels, "next viewing" text, and viewing times grouped by
    day.

**Mobile:**

15. The Viewings screen lists viewings and shows **Attended** / **No-show** only after the start
    time. A push with `actionUrl` `/app/viewings` routes to it.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- People who enquire confirm their phone with a code, sent from the organisation's own SMS
  account. Each enquiry costs one SMS, plus one more when they book a viewing. Staff without
  the app get an SMS for each viewing.
- Managers and caretakers of existing landlord and agency organisations gain the applicant
  permissions through a data migration. Accountants don't see applicants.
- **Compliance:** this stores prospective tenants' names, phones and messages before any
  tenancy exists. The 6-month deletion arrives in slice 3, and the starter privacy text from
  slice 1 already mentions enquiries and viewings. Confirm both before landlords go live.

## Progress

### Built

- **Database schema & migrations:**
  - `backend/prisma/migrations/20261208090000_applicants_viewings/migration.sql` + `backend/prisma/schema.prisma`: added `OtpPurpose.RENTAL_ENQUIRY`, `ApplicantSource`, `ApplicantStatus`, `ViewingStatus`, `viewing_slots`, `applicants` (with partial unique index `applicants_one_open_per_phone_vacancy` on `(vacancy_id, phone) WHERE status IN ('ENQUIRY','VIEWING','APPLIED','APPROVED')`), `viewings` (with partial unique index `viewings_one_booked_per_applicant` on `(applicant_id) WHERE status = 'BOOKED'`), and `applicant_notes`. Registered `ViewingSlot`, `Applicant`, `Viewing`, and `ApplicantNote` in `ORG_SCOPED_MODELS`.
  - `backend/prisma/migrations/20261208090100_backfill_applicant_permissions/migration.sql`: idempotently backfilled `applicants:view` and `applicants:update` onto `MANAGER` and `CARETAKER` system roles of existing `LANDLORD` and `AGENCY` organisations (`HOST` and `ACCOUNTANT` untouched).
- **Backend (`backend/src/modules/applicants/`, `vacancies/`, `stays/public-site*`, `notifications/`, `roles/`, `portfolio/units/`):**
  - Permissions `applicants:view` and `applicants:update` granted to `LANDLORD`/`AGENCY` `OWNER`, `MANAGER`, and `CARETAKER`; excluded from `ACCOUNTANT` and all `HOST` roles; `409 HOST_ORG_NO_APPLICANTS` on host orgs.
  - Weekly property viewing windows (`GET` & `PUT /properties/:id/viewing-slots`) with `:00`/`:30` boundary checks, slot lengths `15 | 30 | 45 | 60`, capacity `1–10`, overlap rejection (`422`), and audit logging (`property.viewing_slots.update`).
  - Nairobi-aware bookable-times calculation (`viewing-times.ts`): steps inside weekly windows fitting before `endTime`, filtered to `[now + 2h, now + 14d]` and remaining capacity.
  - Public rental enquiry & viewing endpoints on `PublicSiteController`: `GET /public/sites/:slug/rent/:id/viewing-times`, `POST /public/sites/:slug/rent/:id/verify` (rate limits `30 / 10m` per IP and `5 / 10m` per phone; 6-digit `RENTAL_ENQUIRY` OTP billed to the organisation's `enquiry_otp` SMS account, returning `{ sent: true }` with `202`), and `POST /public/sites/:slug/rent/:id/enquiries` (rate limits `20 / 1h` per IP and `3 / 24h` per phone+org counted before OTP check; returns `{ received: true, viewingBooked }` with zero internal IDs; deduplicates open applicants per phone+vacancy by updating info and appending a follow-up note; locks the property row `SELECT … FOR UPDATE` before final viewing capacity check).
  - Share link attribution (`GET /vacancies/:id/share` mints `?src=whatsapp` and `?src=facebook` short links; public `WALK_IN` coerced to `WEBSITE`) and vacancy counts (`openEnquiriesCount`, `bookedViewingsCount` on `GET /vacancies/:id`).
  - Staff pipeline & viewing agenda endpoints (`GET/POST /applicants`, `GET /applicants/:id`, `POST /applicants/:id/notes|reject|withdraw|viewings`, `GET /viewings`, `POST /viewings/:id/cancel|attended|no-show`), vacancy close hook cancelling future `BOOKED` viewings in the same transaction with post-commit `viewing_cancelled` SMS, unit deletion cleanup for never-tenanted units (`UnitsService.remove`), staff push/in-app/SMS notifications (`APPLICANT_ENQUIRY`, `VIEWING_BOOKED`, `viewing_staff` SMS only when recipient has zero active device tokens), and zero applicant PII in `audit_logs`.
- **Web (`frontend/`):**
  - Public `RentDetailPage` **Enquire** / **Book a viewing** card with day-grouped bookable time chips, 6-digit SMS code step, `?src=whatsapp|facebook` attribution, and unburned-code retry when a slot becomes full.
  - Staff **Properties → Applicants** (`/app/applicants` + `:applicantId` detail drawer with Call/WhatsApp/Copy, notes, viewing actions, Book viewing picker suggesting bookable slots, Reject/Withdraw with confirmation & optional reason, and Add walk-in sheet), **Properties → Viewings** (`/app/viewings` day-grouped agenda), **Viewing times** card on `PropertyDetailPage`, open-enquiry / booked-viewing count links on `VacancyEditorPage`, and SMS type labels in `smsLog.ts`.
- **Mobile (`mobile/`):**
  - Staff **More → Viewings** (`/staff/more/viewings`, gated by `applicants:view`) listing today + next 7 days grouped by day with Call, WhatsApp, and post-start **Attended** / **No-show** actions, plus `mobileRouteForActionUrl` routing `/app/viewings` and `/app/applicants/…` to `/staff/more/viewings`.

### Owner adjustments applied

1. **Pre-OTP viewing-time check (`POST /public/sites/:slug/rent/:id/enquiries`):** when `viewingAt` is supplied, it is validated against the property's bookable times (`422 VIEWING_TIME_INVALID`) and current capacity (`409 VIEWING_TIME_FULL`) *before* `OtpService.verify` runs so a typo or full slot never burns the 6-digit code (rate limits still count the attempt; the locked `SELECT … FOR UPDATE` capacity check remains inside the transaction for true races). Verified in `backend/test/applicants.e2e-spec.ts` test 4.
2. **Strictly GSM-7 SMS copy:** all four SMS builders (`enquiry_otp`, `viewing_booked`, `viewing_staff`, `viewing_cancelled`) sanitize dynamic fields via `toGsm7Plain` and avoid `—`, `–`, `·`, curly quotes, and `…` so messages never flip to UCS-2 and double the organisation's SMS cost. Verified against `isGsm7` in `backend/src/modules/applicants/viewing-times.spec.ts`.

### Deferred / out of scope (per brief)

- Application form, document uploads, approval, **Make tenant**, and the **6-month applicant data deletion job** belong to Phase 15 slice 3 (applicant records created in this slice are covered by slice 3's deletion job).
- Self-service applicant cancel/rebook links, waitlist, embeddable vacancy list, and reports (slice 4).
- Offline viewing queue on mobile and any changes to short-stay hosts.

### Verification checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (Prettier clean, `tsc` 0 errors, `oxlint` 0 warnings/errors, 66/66 unit suites = 350 tests, 49/49 e2e suites = 374 tests including `test/applicants.e2e-spec.ts`, `test/vacancies.e2e-spec.ts`, and all unedited `test/stays-*.e2e-spec.ts` suites).
- `cd frontend && npx tsc -b && npm run lint && npm run test` — **passed** (`tsc -b` 0 errors, `oxlint` 0 warnings/errors, 69/69 test files = 770 tests including `src/features/applicants/applicants.test.ts`).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (0 format diffs, 0 analyzer issues, 330/330 tests including `test/staff/viewings_screen_test.dart`).

### Fixed after review (Claude)

1. **A viewing could be booked on a vacancy that was closing.** Closing a vacancy (move-in or
   withdraw) cancelled its future viewings without taking the property lock that bookings take,
   and staff booking read the vacancy before taking any lock. A booking that committed while a
   tenant moved in stayed `BOOKED` on a let unit, and the applicant had just been told it was
   on. `cancelFutureViewingsForClosedVacancy` now takes the property lock first, and
   `bookStaffViewing` takes it before re-reading the applicant and vacancy. Whichever commits
   first, the viewing is cancelled or the booking sees the vacancy closed. The lock order is
   always unit, then property, so it can't deadlock. New e2e test 9b holds the property lock,
   starts a move-in, and books a viewing while it waits. It expects the viewing `CANCELLED`;
   without the fix it stayed `BOOKED`.
2. **Cancelling a past viewing texted the applicant.** Staff tidying up a viewing nobody came to
   sent "your viewing on … has been cancelled" for a time already gone. `cancelViewing` now
   texts only when the viewing is still ahead. New e2e test 8b covers both cases; without the
   fix the past cancel sent an SMS.

# Phase 22, slice 1: the pre-arrival form

The first slice of Phase 22. Plan: `docs/plans/2026-12-11-phase-22-plan.md`. Read its
"Already built" and decisions first, especially 1 to 5.

Hosts can ask guests to fill in their arrival details on the guest page before they arrive:
who is staying, their IDs, when they'll arrive and their car. The door code waits for it. Staff
see the details on the booking, and the guest register export uses them. IDs are deleted 90
days after check-out.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-11)

### 1. The settings

**On `HostSite`**, edited in Site settings with `site:update`, and audited as the other site
settings are:

- **`guestRegistration`** (boolean, default `false`): "Guests register before arrival".
  - The help text: "Guests fill in who is staying, their IDs and when they'll arrive, on
    their booking page. The door code shows only once it's done."
- **`guestIdPhotos`** (boolean, default `false`): "Ask for a photo of each ID". Shown only
  while `guestRegistration` is on. Saving it on while registration is off is 422.

Turning registration off doesn't delete forms already filled in. Turning it on applies to every
booking that is still `CONFIRMED`.

### 2. Host-made bookings get a guest page

- A booking made by the host, with a guest, gets `accessTokenHash` set the first time
  `GuestNoticesService.guestLink()` builds its link, if the organisation's site is
  **published**. Today `guestLink()` returns `''` when the hash is missing; it should store
  it instead, from the same `bookingLinkToken()`.
- **Fix in the same place:** `guestLink()` today only checks the site has a slug. It must also
  check the site is published, since `/b/<token>` is a 404 otherwise.
- With no published site, the booking has no guest page, and none of this slice applies to
  it.

### 3. What the form asks

`GuestRegistration` (one per booking: `bookingId` unique, `orgId`, `arrivalTime` "HH:MM",
`carPlate` encrypted (nullable), `rulesAcceptedAt`, `completedAt`, timestamps) and
`GuestRegistrationPerson` (`registrationId`, `position`, `name`, `document`, `nationality`,
`idNumberEnc` / `idNumberHint`, `photoUploadId` unique (nullable)). You may suggest a different
shape in your plan, with the reason.

- **People:** exactly `booking.guests` people. Position 1 is the lead guest, pre-filled with
  the booking guest's name.
- **ID** for each person:
  - `document`: `NATIONAL_ID`, `PASSPORT` or `OTHER`;
  - the number, normalised and encrypted with `IdNumbers` as `Guest.idNumberEnc` is;
  - `nationality`: an ISO 3166 alpha-2 code, defaulting to `KE`.
  - The lead guest's ID is required. The others are optional (children have none), but a
    number needs its document and nationality.
- **Photo** of each ID given, required for every ID when `guestIdPhotos` is on:
  - a new `UploadPurpose` `GUEST_ID`, uploaded through the guest page token like
    `createForApplicant` does;
  - images only (JPEG, PNG, WebP), at most 5 MB;
  - at most `booking.guests` photos attached to one registration.
- **The arrival time** (required) and a **car plate** (optional, up to 12 characters).
- **The house rules:** a required tick, "I agree to the house rules", with the rules shown
  above it (`HostSite.houseRules`). Store when it was ticked. With no house rules, there's no
  tick.

### 4. When the guest can fill it in or change it

- **Shown** on the guest page when the site's `guestRegistration` is on and the booking is
  `CONFIRMED`.
- **Saved** with `PUT /public/bookings/:token/registration`, which replaces the whole form,
  with the same rate limit as the other guest page routes.
  - **Refused** (409 `REGISTRATION_CLOSED`) unless the booking is `CONFIRMED` and today
    (Nairobi) is on or before the check-in day.
  - Replacing it releases photos that are no longer used, so `upload-cleanup` deletes them.
  - The form counts as complete when everything required is there. `completedAt` is set then,
    and cleared if a later save is incomplete.
- **The first completion** sends staff an in-app notice, as `STAY_CANCELLED` is sent: "Arrival
  details in for {code}". Later edits don't.
- **Once checked in, or after the check-in day,** the guest page shows what was given, read
  only, with ID numbers masked.

### 5. The door code waits for it

In `arrivalExtras()`, when `guestRegistration` is on, the booking has a guest page and the form
isn't complete: no door code, and the note "Fill in your arrival details to see the door code."
The other door code rules stay as they are. The house manual isn't held back.

### 6. Texts

- **`CHECKIN_INFO`:** when registration is on and the form isn't complete, it ends with
  " Arrival details: {link}". Nothing else changes in the texts.
- The `CONFIRMED` text already links to the guest page, where the form is.

### 7. What staff see

On the booking detail page (web), for staff with `bookings:view`:

- **The arrival details:** done or not yet, the arrival time, and each person's name,
  document, nationality and masked number. The car plate is shown in full.
- **For staff with `guests:update`:**
  - "Show ID numbers" reveals the numbers (`GET /host/bookings/:id/registration?ids=full`);
  - "View photo" opens each ID photo (`GET /host/bookings/:id/registration/photos/:personId`).
  - Both apply `propertyScope()` and are audited: `guest_registration.view_ids`, and
    `guest_registration.view_photo` with the person's position.
- Without `guests:update`, both are 403.

### 8. The guest register

`GET /host/reports/guest-register` gives one row per registered person when a stay has a
complete registration, else one row for the booking guest as now.

- **New columns:** "Document", "Nationality", "Arrival time" and "Car plate".
- The phone and email stay on the lead guest's row only.
- ID numbers follow the existing masked or full rule. The audit's count stays the number of
  stays.

### 9. Deleting IDs

From the existing 07:00 daily stays job, for registrations whose booking's check-out was 90 or
more days ago (and bookings that ended as `CANCELLED` or `NO_SHOW`, 90 days after their
check-out date):

- clear every person's `idNumberEnc`, `idNumberHint` and `photoUploadId`, and the car plate;
- release the photos so `upload-cleanup` deletes them;
- keep the names and the arrival time;
- audit once per run with counts only (`guest_registration.purge`), as `applicant.purge`
  does.

Put the 90 days in one named constant. Legal may change it.

## Out of scope

- **Self check-in, reviews and rating guests:** slices 2 to 4.
- **Copying the form to the guest's profile** (`Guest.idNumberEnc`): the host's own entry
  stays as it is.
- **Checking IDs against a government register.**
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations;
   - every new or changed route with its guard;
   - where `guestLink()` stores the token, and everywhere that reads `accessTokenHash`;
   - how the form is validated, and which function decides it's complete;
   - the web pages and components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once.
6. **Make no real network calls.**
7. Don't touch `hodi_app/` or `mobile/`.
8. Don't run Prettier on frontend files.
9. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Guest page:** `backend/src/modules/stays/public/public-site.service.ts`
  (`findBookingByToken`, `getBookingByToken`, `arrivalExtras`), `public-site.controller.ts`,
  and `frontend/src/site/BookingPage.tsx`.
- **Links:** `backend/src/modules/stays/bookings/booking-link.ts`, and `guestLink()` in
  `notices/guest-notices.service.ts`.
- **Texts:** `backend/src/modules/stays/rules/messages.ts`.
- **Daily job:** `BookingsService.dailyAll` (07:00), through `jobs/stays-jobs.controller.ts`.
- **IDs:** `backend/src/modules/portfolio/id-numbers.ts`.
- **Uploads from a link:** `UploadsService.createForApplicant` in
  `backend/src/modules/files/uploads.service.ts`, and the purge in
  `backend/src/modules/applicants/applicant-purge.service.ts`.
- **Register:** `backend/src/modules/stays/reports/host-reports.service.ts`.
- **Site settings:** `backend/src/modules/stays/site/` and
  `frontend/src/features/stays/SiteSettingsPage.tsx`.
- **Booking detail:** `frontend/src/features/stays/BookingDetailPage.tsx`.

## Tests that must exist

**Unit**
1. **When the form is complete:** each required part, the lead guest's ID, numbers without a
   document or nationality, photos only when asked for, and the house-rules tick only when
   there are rules.
2. **When the form can be changed:** `CONFIRMED` up to and including the check-in day, and not
   after or in any other status.
3. **The door code note:** registration on and incomplete holds it back; complete, or
   registration off, follows the existing rules.

**E2E** (`backend/test/stays-pre-arrival.e2e-spec.ts`)
4. **Settings:** only with `site:update`, audited; `guestIdPhotos` on while registration is
   off is 422.
5. **Host-made booking links:**
   - with a published site, the `CONFIRMED` text has a link, and the guest page opens with it;
   - with an unpublished site, there's no link.
6. **The form:**
   - saved and complete; staff get one notice, and none on a later edit;
   - an incomplete save clears `completedAt`;
   - ID numbers are stored encrypted;
   - photos: required when asked for, at most one per guest, images only, a replaced photo is
     released;
   - refused after the check-in day, once checked in, and when registration is off;
   - another booking's token can't attach its photos.
7. **Door code:** held back until the form is complete, then shown under the existing rules.
8. **`CHECKIN_INFO`** ends with the link only while the form is incomplete.
9. **Staff view:**
   - masked numbers with `bookings:view`;
   - full numbers and photos only with `guests:update` (403 without), each audited;
   - 404 for another organisation or a property out of scope.
10. **The register:** one row per registered person with the new columns; one row as before
    without a registration; masked or full as now.
11. **Deletion:** after 90 days the numbers, photos and car plate are gone and the photos are
    released; the names stay; a stay at 89 days is untouched; the run is audited with counts
    only.

**Web**
12. **Site settings:** the two settings' wording, and the photo setting shown only while
    registration is on.
13. **The guest page:** the form when it's open, the read-only view, and the door code note.
14. **Booking detail:** the arrival details with masked numbers, and the buttons only with
    `guests:update`.

## Legal / Compliance

- **How long IDs are kept:** 90 days after check-out until Legal confirms it (plan decision
  5).
- **The form's privacy wording:** why IDs are asked for, who sees them and how long they're
  kept. Use this until Legal gives the final text: "{business} asks for these details to keep
  a guest register. Only {business} sees them. ID numbers and photos are deleted 90 days
  after you check out."

## Plan review changes (added at plan review)

1. **Who sees the arrival details follows the booking's guest details** (correcting §7, which
   said `bookings:view`).
   - On `GET /host/bookings/:id`, the registration follows `viewBooking()`'s
     `showGuestContact`: staff with `guests:view`, or anyone with the booking while the stay is
     active today (a caretaker on arrival day). Others get no registration.
   - `GET /host/bookings/:id/registration` with masked numbers needs `guests:view`. Full
     numbers and photos still need `guests:update`.
   - The guest register keeps its existing guard (`guests:view`). Don't change it.
   - Add these cases to e2e test 9.
2. **`GuestRegistrationPerson` carries `orgId`** and goes in `ORG_SCOPED_MODELS`, as
   `ListingPhoto` and `ApplicantDocument` do.
3. **Don't add a published-site check to `getBookingByToken`** or the other existing guest page
   routes. The SPA already stops at an unpublished site. The new registration routes need
   `guestRegistration` on, which is enough. The published check belongs in `guestLink()` only.
4. **The purge goes by check-out date, whatever the status.** That includes bookings left
   `CONFIRMED` or `CHECKED_IN` that nobody closed. Add one such case to e2e test 11.
5. **Cap photo uploads per booking.** Refuse a new `GUEST_ID` upload (422 on `file`, "Save your
   details before adding more photos") when the booking already has `2 × booking.guests`
   unattached `GUEST_ID` uploads from the last 24 hours. Otherwise one guest page link could
   fill storage at 60 uploads a minute. Add it to e2e test 6.
6. **Send the first-completion notice once, even when two saves run at once:** claim it with
   `updateMany({ where: { id, firstCompletedNotifiedAt: null } })` before sending.
7. **Smaller points:**
   - drop `hasGuestPage` from `doorCodeState()`. It is always true where the guest page calls
     it;
   - a save may have fewer people than `booking.guests` (it's then incomplete), but never
     more (422).

## Progress

**Built (2026-12-11):**
- **Schema & migrations:**
  - `20270210090000_stays_pre_arrival_enums`: added `GUEST_ID` to `UploadPurpose` and created `GuestIdDocument` (`NATIONAL_ID`, `PASSPORT`, `OTHER`).
  - `20270210090100_stays_pre_arrival`: added `guestRegistration` and `guestIdPhotos` (with `host_sites_guest_id_photos_chk`) on `host_sites`, created `guest_registrations` and `guest_registration_people` (both carrying `orgId` and registered in `ORG_SCOPED_MODELS`). Applied to both `hodi_dev` and `hodi_test`.
- **Pure rules & SMS (`backend/src/modules/stays/rules/registration.ts`, `messages.ts`):**
  - Added `GUEST_ID_RETENTION_DAYS = 90`, `canEditRegistration`, `validateRegistrationInput` (allowing fewer people than `booking.guests` as incomplete, refusing more with 422), `isRegistrationComplete`, `doorCodeState` (without `hasGuestPage`), `registrationPrivacyNotice`, and `isRegistrationPurgeDue`.
  - Updated `CHECKIN_INFO` in `messages.ts` to append `" Arrival details: {link}"` when `arrivalLink` is set.
- **Backend services & routes:**
  - `HostSiteService` / `UpdateHostSiteDto`: added `guestRegistration` and `guestIdPhotos` (host-only, audited, 422 when `guestIdPhotos` is on while `guestRegistration` is off).
  - `GuestNoticesService.guestLink()`: requires `site.published && site.slug` and `booking.guestId`, lazily stores `accessTokenHash` on host-made bookings; `CHECKIN_INFO` passes `arrivalLink` only while registration is on and incomplete.
  - `UploadsService`: added `createForGuestId` (JPEG/PNG/WebP, ≤ 5 MB, `purpose: 'GUEST_ID'`, `uploadedById: bookingId`) and `guestIdPhotoContent`.
  - `GuestRegistrationService` (`backend/src/modules/stays/bookings/guest-registration.service.ts`):
    - `PUT /public/bookings/:token/registration` and `POST /public/bookings/:token/registration/photos` (60/min IP rate limit, `409 REGISTRATION_CLOSED` when closed, photo upload cap `2 × booking.guests` unattached in 24h, photo ownership check against `booking.id`, replaced photos released, atomic `firstCompletedNotifiedAt` claim so concurrent saves send one staff notice).
    - `PublicSiteService.getBookingByToken` / `arrivalExtras`: returns `registration` and uses `doorCodeState()` to hold back the door code until complete (without adding a published-site check to existing guest page routes).
    - `BookingsService.get` / `BookingsController`: includes `registration` on `GET /host/bookings/:id` following `showGuestContact` (`guests:view` or active today); added `GET /host/bookings/:id/registration` (`guests:view` for masked, `guests:update` + audited `guest_registration.view_ids` for `ids=full`) and `GET /host/bookings/:id/registration/photos/:personId` (`guests:update`, audited `guest_registration.view_photo`).
    - `HostReportsService.guestRegister`: emits one row per registered person for complete registrations with new columns `Document`, `Nationality`, `Arrival time`, `Car plate` (phone/email on lead guest only); keeps `guests:view` guard and `stays` audit count.
    - `BookingsService.dailyAll`: runs `GuestRegistrationService.purgeExpired(today)` across all bookings whose check-out was 90+ days ago regardless of status, clearing ID numbers, photos (releasing uploads), and car plates while keeping names and arrival time, audited once per run (`guest_registration.purge`) with counts only.
- **Frontend (no Prettier run on frontend files):**
  - `frontend/src/features/stays/SiteSettingsPage.tsx`: added `GuestRegistrationSettingsFields` ("Guests register before arrival" + conditional "Ask for a photo of each ID").
  - `frontend/src/site/PreArrivalForm.tsx` & `BookingPage.tsx`: editable pre-arrival form with privacy notice, person rows, optional/required photo upload, arrival time, car plate, and house-rules checkbox; read-only view with masked IDs; door code note display.
  - `frontend/src/features/stays/BookingRegistrationCard.tsx` & `BookingDetailPage.tsx`: arrival details card with masked IDs and `guests:update`-gated "Show ID numbers" and "View photo" buttons.
- **Tests:**
  - Backend unit: `backend/src/modules/stays/rules/registration.spec.ts` (tests 1–3).
  - Backend E2E: `backend/test/stays-pre-arrival.e2e-spec.ts` (tests 4–11 plus all plan review cases).
  - Frontend: `frontend/src/features/stays/preArrival.test.ts` (tests 12–14).
  - No existing tests were edited.

**Checks run:**
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` (pass), `npm run lint` (0 warnings, 0 errors), `npm run typecheck` (pass), `npm test` (113 files, 689 tests passed), `npm run build` (pass), `npm run test:e2e` (102 files, 789 tests passed).
- `frontend`: `npm run lint` (0 warnings, 0 errors), `npm run typecheck` (pass), `npm test` (104 files passed), `npm run build` (pass).

### Fixed after review (Claude)

The build matched the brief and the seven plan review changes. Mutation testing (44 mutants
across the registration rules and service, guest notices, bookings, site settings, the guest
register, the staff routes and the three web components) left 3 survivors. Review found one
behaviour bug, which came from a gap in this brief.

- **Re-saving the form wiped the ID numbers.** The guest page only ever shows a saved number
  masked, so the form sent a blank number for every guest on each later save (say, to change
  the arrival time). Because a save replaces the whole form, that erased every number the guest
  didn't type in again and released those photos. The lead guest's field was also required
  again, so the guest had to retype it. Fixed:
  - each person can send `keepIdNumber: true` instead of a number. The server keeps the number
    saved for the guest in that position, but only if the name is unchanged (ignoring case).
    Otherwise it refuses the save with 422 on `people.{i}.idNumber`, so a number never moves to
    another person. A kept number counts as a number for completeness and for the
    document, nationality and photo checks;
  - the form sends it for each guest with a saved number whose field is left blank, keeps their
    photo, and only requires the lead guest's number when none is saved.
  - Without `keepIdNumber`, a blank number still clears it and releases the photo, as before.
- **Tests added:**
  - **Unit test 1:** the same photo for two people is refused (survivor); a kept number with a
    photo passes, and still needs its document and nationality.
  - **New e2e test 6b:** a complete registration re-saved with kept numbers stays complete
    (same `completedAt`), keeps both numbers (checked in full) and both photos attached; a
    renamed guest with a kept number gets 422; a blank number without `keepIdNumber` clears it
    and releases the photo.
  - **Web test 13:** the section shows the read-only view once it can't be edited (survivor);
    the lead's ID field isn't required when a number is saved, and is when none is.
  - The fix's own 6 mutants were all killed.
- **Survivor left as it is:** refusing a photo "already attached elsewhere" can't be reached.
  A photo belongs to one booking, a booking has one registration, and every way a photo leaves
  a registration (replacement, purge) clears `attachedAt`. The unique `photoUploadId` column
  backs it up.
- **Security note checked:** `getPhotoForStaff` has no permission check of its own, but its only
  route requires `guests:update`, and a mutant weakening that guard was killed.

### Fixed after commit (security review, Claude)

- **Attaching and replacing photos got round the upload cap.** The cap counts unattached
  `GUEST_ID` uploads from the last 24 hours, but a save attaches photos (so they stop counting),
  and replacing one releases it with `createdAt` set to 1970 (so it never counts again). A
  guest link could upload, attach and replace in a loop, piling released files up until
  `upload-cleanup` ran. Uploads are now also limited to `4 × booking.guests` a day per booking
  (`pub:guest-id:{bookingId}` through `RateLimitService`, 429 after that), whatever happens to
  the rows. New e2e test 6c: a one-guest booking that attaches each new photo is refused the
  fifth upload. It failed before the fix.

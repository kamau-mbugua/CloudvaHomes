# Mobile catch-up, slice 4: guest reviews, guest ratings and the pre-arrival form for hosts

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md`. Read the "Plan review changes" and
"Fixed after review" sections of slices 1, 2, 3a and 3b first (`docs/plans/2026-12-15-mobile-catch-up-slice-*.md`).
Slice 3b's "Fixed after review" matters most here: a sheet must take what it needs before
it sends a request, because the user can swipe it away while the request runs.

**What's missing today.** Phase 22 gave hosts three things on the web that the app doesn't
have:
- **Reviews.** On a listing (`HostListingReviewsPanel` in
  `frontend/src/features/stays/ListingEditorPage.tsx`), the host reads guest reviews,
  replies, and reports a review to KodiHQ.
- **Rating the guest.** On a finished booking (`GuestRatingCard.tsx`), the host's team rates
  the guest privately. After a low rating, it offers to mark the guest "do not accept".
- **The pre-arrival form.** On a booking (`BookingRegistrationCard.tsx`), the host sees what
  the guest filled in before arriving: arrival time, car, and each guest's ID, with full ID
  numbers and ID photos for staff allowed to see them.

This slice brings all three to the app's host mode. It doesn't change the backend. Claude
reviews the result against this file.

## Decisions (Claude, 2026-12-15)

### Part A: the booking screen

Both cards go on `BookingDetailScreen` (`mobile/lib/features/host/booking_detail_screen.dart`),
right after the Guest card, Arrival details first.

#### 1. The booking model

Add the registration to `HostBooking` (`host_models.dart`). The server sends `registration`
only when the user may see guest contact details (`bookings.service.ts`, `showGuestContact`).
So the model needs to tell "not sent" apart from "sent as null":
- `hasRegistration`: true when the JSON has a `registration` key, even if its value is null;
- `registration`: a `StaffRegistration`, or null.

`StaffRegistration` holds `completedAt`, `arrivalTime`, `carPlate` and `rulesAcceptedAt`, all
nullable strings, and `people`. Each person has `id`, `name`, `document` (`NATIONAL_ID`,
`PASSPORT`, `OTHER` or null), `nationality`, `idNumber` and `hasPhoto`.

#### 2. Arrival details

The card shows only when `hasRegistration` is true. It matches the web's
`BookingRegistrationCardView`.
- **Title:** "Arrival details".
- **When `registration` is null:** "Not yet filled in."
- **Otherwise:**
  - **A summary line:** "Done" when `completedAt` is set, otherwise "Not yet complete". Then
    " · Arrival {arrivalTime}" and " · Car {carPlate}" when set.
  - **One row per person:** the name, then "{document} · {nationality} · {idNumber}". The
    document is shown as "National ID", "Passport" or "Other". Anything missing shows "—".
    The ID number as sent is masked, for example "•••••5678" (`maskHint`).
- **With `guests:update`:**
  - **"Show ID numbers"** (shows "Loading…" while it runs) calls
    `GET /host/bookings/:id/registration?ids=full` and swaps in that response. The button then
    goes away.
  - **"View photo"** on each person with `hasPhoto` calls
    `GET /host/bookings/:id/registration/photos/:personId` with `ApiClient.bytes`, and shows
    the image full screen, zoomable, with a close button.
  - On an error, show `messageOf(error)` and keep the card as it was. The server audits both
    calls.
- **Privacy:**
  - Full ID numbers and photo bytes live only in the screen's state, in memory.
  - They're never written to disk, cached, logged or shared.
  - They're gone when the screen closes.
  - When the booking reloads after an action, keep the full numbers already shown.

#### 3. Rate this guest

The card shows when the user has `guests:view` and the booking has a guest. It loads
`GET /host/bookings/:id/guest-rating`. It's hidden while loading, on a load error, and when
`canRate` is false, as on the web. The server allows a rating only after a completed stay or
a no-show (`canRateBooking`).

The response is `{canRate, rating: {stars, note, ratedBy: {name}?, updatedAt}?, earlier:
{average, count}?, suggestDoNotAccept?}`.

**What the card shows:**
- **Title:** "Rate this guest".
- **Hint:** "Only your team sees this. The guest never does."
- **With an earlier rating:** "Earlier stays: ★ {average, 1 decimal} from {count} rating(s)",
  with "1 rating" or "{n} ratings".
- **With `guests:update`:**
  - five choices, "★ 1" to "★ 5", with the saved stars chosen at first. With no rating yet,
    none is chosen.
  - **"Note (optional)":** at most 1,000 characters, filled with the saved note. Hint:
    "Private note for your team…".
  - **"Save"** ("Saving…" while saving), disabled until a star is chosen.
  - It sends `PUT /host/bookings/:id/guest-rating` with `{stars, note}`. `note` is the trimmed
    note, or `null` when it's blank: blank clears it, as on the web.
  - **On success:** show "Guest rating saved." and show the saved values from the response.
    When `suggestDoNotAccept` is true, show the offer below.
  - **On failure:** show `messageOf(error)`. The server's 409 `CANNOT_RATE_YET` says "You can
    only rate a guest after a completed stay or a no-show."
- **Without `guests:update`:**
  - "★ {stars} / 5", the note, and "Rated by {name}";
  - or "No rating recorded yet."

**The offer**, after a save of 1 or 2 stars on a guest not already marked. The app's
guest screen calls the `doNotAccept` flag "Review before booking", so use that name here:
- "Mark {guest name} “Review before booking”? Staff won't be able to book them, and their
  bookings on your site will need your approval."
- **"Mark Review before booking"** ("Updating…" while it runs) sends
  `PATCH /host/guests/:guestId` with only `{doNotAccept: true}`. Don't send the guest's notes
  or anything else. On success: "{guest name} marked Review before booking.", hide the offer,
  and reload the booking.
- **"Not now"** hides the offer.

### Part B: reviews on a listing

#### 4. The Reviews card

The card goes on `ListingEditorScreen` (`listing_editor_screen.dart`) for existing listings
only (`!_isNew`), as the last card. It loads `GET /host/listings/:id/reviews` on its own,
separately from the editor's form and save bar. A failed load shows "Couldn't load reviews."
with "Try again".

The response is `{count, average, categories, items}`. Each item has:
- `id`, `bookingId`, `bookingCode`, `guestFirstName`;
- `month` ("2026-11");
- `cleanliness`, `accuracy`, `location`, `value` and `overall`;
- `comment`, `hostReply`;
- `moderationState`: `NONE`, `REPORTED`, `KEPT` or `REMOVED`;
- `reportReason`, `reportedAt`, `decisionNote`.

**What the card shows** (the web's `HostListingReviewsSection`):
- **Title:** "Reviews". Under it, the summary:
  - "No reviews yet" when `count` is 0;
  - otherwise "★ {average, 1 decimal} · {count} review(s)", with "1 review" or "{n} reviews".
    Without an average, just the count.
- **Each review, newest first as sent:**
  - "{guestFirstName} · {month as "Nov 2026", `formatPeriod`} · {bookingCode}". The booking
    code opens `/host/bookings/:bookingId`.
  - "★ {overall, 1 decimal}".
  - "Cleanliness {n}/5 · Accuracy {n}/5 · Location {n}/5 · Value {n}/5".
  - The comment, when there is one.
  - **The moderation line:**
    - `REPORTED`: "Reported to KodiHQ on {Nairobi day of reportedAt}: {reason label}";
    - `KEPT`: "KodiHQ kept this review: {note}", or "KodiHQ kept this review." without a note;
    - `REMOVED`: "Removed by KodiHQ: {note}", or "Removed by KodiHQ.", with the whole review
      faded.
  - **"Your reply"** and the reply, when there is one.
- **With `listings:update`, on a review that isn't removed:**
  - **"Reply"**, or **"Edit reply"** when there is one;
  - **"Report to KodiHQ"**, only when `moderationState` is `NONE`.

#### 5. Replying

"Reply" or "Edit reply" opens a bottom sheet:
- a field filled with the current reply, at most 1,000 characters. Hint: "Write a public
  reply to this review…";
- **"Save reply"** ("Saving…" while saving), disabled when the trimmed text is empty;
- **"Cancel"**.

It sends `PUT /host/reviews/:id/reply` with `{text: trimmed}`.

#### 6. Reporting

"Report to KodiHQ" opens a bottom sheet:
- **The text:** "KodiHQ will check it against the booking site rules. Reviews are only
  removed when they break them."
- **A reason, chosen from these, with the first chosen at first:**
  - `NOT_A_GUEST`: "Not written by a real guest"
  - `OFFENSIVE`: "Abusive, hateful or threatening"
  - `PERSONAL_INFO`: "Shares someone's private information"
  - `UNRELATED`: "Not about the stay, or spam"
  - `OTHER`: "Something else"
- **A note**, at most 500 characters. The hint is "Explain why you are reporting this review
  (required)…" for `OTHER`, and "Optional note for KodiHQ…" otherwise.
- **"Send report"** ("Sending…" while sending), disabled for `OTHER` until the trimmed note
  isn't empty.
- **"Cancel"**.

It sends `POST /host/reviews/:id/report` with `{reason, note}`, where `note` is the trimmed
note or `null`.

#### 7. After a reply or a report

- **On success:** close the sheet, show "Reply saved." or "Reported to KodiHQ.", and reload
  the reviews.
- **On failure:** keep the sheet open and show `messageOf(error)`. On a 404 or 409, also
  reload the reviews. The server's 409s are "Cannot reply to a review removed by KodiHQ." and
  "This review has already been reported."
- As in slice 3b, the sheet takes what it needs to reload and to show the message before it
  sends. The reload and the message happen even when the sheet was swiped away.
- While saving, every button in the sheet is disabled.

### 8. Where the code goes

- **`mobile/lib/features/host/review_rules.dart`** (new, no Flutter imports):
  - `reviewSummary(count, average)`;
  - `reviewReportReasons`, an ordered list of `(value, label)`;
  - `reviewModerationLine(...)`;
  - `reportNoteRequired(reason)`, `reportBody(reason, note)`, `replyBody(text)`;
  - `registrationSummary(...)`, `idDocumentLabel(document)`, `personIdLine(...)`;
  - `earlierRatingsText(average, count)`, `guestRatingBody(stars, note)`.
- **`mobile/lib/features/host/host_reviews_api.dart`** (new):
  - the models: `StaffRegistration`, `StaffRegistrationPerson`, `GuestRatingData`,
    `HostListingReviews`, `HostListingReview`;
  - the calls: registration with full IDs, a person's photo bytes, get and save the guest
    rating, list reviews, reply, report.

  It's live only: no offline cache.
- **`mobile/lib/features/host/booking_review_cards.dart`** (new): the Arrival details and
  Rate this guest cards, and the full-screen photo view.
- **`mobile/lib/features/host/listing_reviews_card.dart`** (new): the Reviews card and its
  two sheets.
- **Existing files:**
  - `host_models.dart`: only `HostBooking`'s new fields;
  - `booking_detail_screen.dart`: place the two cards;
  - `listing_editor_screen.dart`: place the Reviews card.

## Out of scope

- **Reviews in Today or notifications,** and a reviews list across listings.
- **Editing the pre-arrival form,** or sending the guest its link.
- **Platform review moderation** (`/platform/review-reports`). That's KodiHQ staff only.
- **Guests writing reviews.** That's the public booking site.
- **The rating categories breakdown.** The web doesn't show it either.
- New routes.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This slice lifts "don't touch `mobile/`" for:
   - the files these decisions name, and only the parts they name;
   - their tests.

   Don't change other mobile code, the backend or the frontend. No new packages. Don't
   restyle existing widgets.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - the new models and how each field is parsed when missing;
   - how `hasRegistration` is set;
   - the rules' signatures;
   - each request's method, path and body;
   - where the full ID numbers and photo bytes are held, and how they're dropped;
   - how each card and sheet reloads after success, after a 404 or 409, and when its sheet
     was swiped away;
   - the tests you will add, and the existing tests you will edit and why.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **In `mobile/`, run what CI runs:**
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version. Don't upgrade Flutter or any package.
6. `dart format` on the mobile files you change is fine. Don't run Prettier on frontend files.
7. This slice changes no backend code, so the backend e2e suite isn't needed. Say so in
   Progress.
8. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **API:**
  - `backend/src/modules/stays/bookings/bookings.controller.ts`:
    - `GET /host/bookings/:id/registration` (`guests:view`; `?ids=full` needs
      `guests:update`);
    - `GET /host/bookings/:id/registration/photos/:personId` (`guests:update`);
    - `GET` and `PUT /host/bookings/:id/guest-rating` (`guests:view`, `guests:update`).
  - `listings.controller.ts`: `GET /host/listings/:id/reviews` (`listings:view`).
  - `stays/reviews/reviews.controller.ts`: `PUT /host/reviews/:id/reply` and
    `POST /host/reviews/:id/report` (`listings:update`).
  - **DTOs and rules:**
    - `stays/reviews/reviews.dto.ts`: the reply is at most 1,000 characters, the report note
      at most 500, and the rating note at most 1,000;
    - `reviews.service.ts`, `guest-ratings.service.ts`,
      `bookings/guest-registration.service.ts` (`formatForStaff`) and `stays/rules/reviews.ts`.
- **Web:**
  - `frontend/src/features/stays/ListingEditorPage.tsx` (`HostListingReviewsPanel`,
    `HostListingReviewsSection`);
  - `GuestRatingCard.tsx`, `BookingRegistrationCard.tsx`, `BookingDetailPage.tsx` (where they
    sit);
  - `types.ts` (`HostListingReview`, `REVIEW_REPORT_REASON_LABELS`, `StaffRegistrationView`).
- **App:**
  - `features/host/booking_detail_screen.dart` (`hostBookingDetailProvider`, `_reload`,
    `_guestCard`, `DetailCard`), `host_models.dart` (`HostBooking`), `host_api.dart`
    (`updateGuest`);
  - `listing_editor_screen.dart` (`_isNew`, the cards), `guest_detail_screen.dart` (the
    "Review before booking" wording);
  - `core/api/api_client.dart` (`bytes`), `core/api/api_error.dart` (`messageOf`),
    `core/dates.dart` (`formatPeriod`, `formatNairobiDay`);
  - `core/widgets/common.dart` (`StatusChip`, `SectionCard`, `showMessage`);
  - the full-screen `InteractiveViewer` in
    `features/staff/work_orders/work_order_screen.dart`.
- **App tests:**
  - `mobile/test/features/host/booking_detail_test.dart` and `listings_screens_test.dart`;
  - the holdable fake adapter in `mobile/test/owner/owner_repairs_test.dart`, and the
    swiped-away sheet tests at its end.

## Tests that must exist

**Rules** (`mobile/test/features/host/review_rules_test.dart`)

1. `reviewSummary`: 0, 1 and several reviews, with and without an average.
2. **`reviewModerationLine`:**
   - `REPORTED` gives the date and the reason label;
   - `KEPT` and `REMOVED`, each with and without a note;
   - `NONE` gives nothing.
3. **Reports:**
   - `reportNoteRequired` is true only for `OTHER`;
   - `reportBody` trims the note, and a blank note becomes `null`;
   - `replyBody` trims the text.
4. **Registration:**
   - `registrationSummary`: done or not, with and without arrival time and car;
   - `idDocumentLabel`: each document, and null;
   - `personIdLine`: "—" for missing parts.
5. **Ratings:**
   - `earlierRatingsText`: 1 rating and several;
   - `guestRatingBody`: a trimmed note, and `null` for a blank note.

**Booking screen** (`mobile/test/features/host/booking_review_cards_test.dart`)

6. **Arrival details visibility:**
   - no card when the booking has no `registration` key;
   - "Not yet filled in." when it's null;
   - the summary and each person's line when filled in.
7. **Full ID numbers:**
   - "Show ID numbers" and "View photo" show only with `guests:update`;
   - "Show ID numbers" calls `?ids=full`, shows the full numbers, and the button goes;
   - after the booking reloads, the full numbers are still shown.
8. **The ID photo:**
   - "View photo" fetches that person's photo and shows it full screen;
   - closing returns to the booking;
   - a failed fetch shows the error.
9. **Rate this guest visibility:**
   - hidden when `canRate` is false, and without `guests:view`;
   - with `guests:view` alone, the saved rating, its note and "Rated by", or "No rating
     recorded yet.";
   - "Earlier stays: …" when `earlier` is set.
10. **Saving a rating:**
    - "Save" stays disabled until a star is chosen;
    - saving sends `{stars: 4, note: 'trimmed'}`;
    - saving a blank note sends `note: null`;
    - "Guest rating saved." shows.
11. **The offer:**
    - a response with `suggestDoNotAccept` shows it;
    - "Mark Review before booking" sends `PATCH /host/guests/:id` with exactly
      `{doNotAccept: true}`, shows the message and reloads the booking;
    - "Not now" hides it;
    - without `suggestDoNotAccept`, no offer.
12. **Refused rating:** a 409 `CANNOT_RATE_YET` shows the server's message.

**Listing screen** (`mobile/test/features/host/listing_reviews_card_test.dart`)

13. **The card:**
    - it shows only for an existing listing;
    - the summary;
    - each review's line, with the month as "Nov 2026", the stars, the four categories and
      the comment;
    - the booking code opens the booking;
    - a load error shows "Try again", which reloads.
14. **Moderation:**
    - each state's line;
    - a removed review has no buttons;
    - "Report to KodiHQ" shows only for `NONE`;
    - without `listings:update`, no buttons.
15. **Reply:**
    - "Reply" and "Edit reply", the latter filled with the current reply;
    - "Save reply" is disabled when blank;
    - it sends `{text: trimmed}`, shows "Reply saved.", closes the sheet and reloads.
16. **Report:**
    - the default reason;
    - `OTHER` needs a note, and the hint changes;
    - it sends `{reason, note}`, with a blank note as `null`;
    - "Reported to KodiHQ." shows and the reviews reload.
17. **Refused:** a 409 keeps the sheet open, shows the message, and reloads the reviews.
18. **Busy and swiped away:**
    - while a request is held open, the sheet's buttons are disabled;
    - when the sheet is swiped away mid-request, the reviews still reload and the message
      still shows on success;
    - on a 409, there's no exception.

## Plan review changes (added at plan review)

Antigravity's plan matches this brief, with these changes:

1. **After saving a rating, use the PUT response; don't reload the rating.** The server sends
   `suggestDoNotAccept` only in the PUT response. A `GET …/guest-rating` leaves it out, so
   reloading `hostGuestRatingProvider` after a save would hide the offer straight away.
   - Show the saved rating from the response, and keep whether the offer shows in the card's
     own state.
   - Only "Mark Review before booking" or "Not now" hides the offer.
   - The booking reload after "Mark…" must not bring it back.

   Test 11 must check that the offer is still there after the save's response has been
   handled and the screen has settled.
2. **Fill the rating form from the loaded rating once.** Do it when the card first gets data,
   and again only when the saved rating changes (its `updatedAt` or `stars`), as the web's
   `key` does. Otherwise, a booking reload while the host is typing a note would wipe the
   note.
3. **"View photo" can't be tapped twice.** While a person's photo is loading, disable that
   person's "View photo" button, so a second tap can't open two viewers or send two audited
   requests. Test 8 must check the button is disabled while the photo request is held open.

## Progress

### What was built

- **`mobile/lib/features/host/review_rules.dart`** (new, pure Dart): `reviewSummary`, `reviewReportReasons`, `reviewReportReasonLabel`, `reviewModerationLine`, `reportNoteRequired`, `reportBody`, `replyBody`, `registrationSummary`, `idDocumentLabel`, `personIdLine`, `earlierRatingsText`, and `guestRatingBody`.
- **`mobile/lib/features/host/host_reviews_api.dart`** (new, live-only): models (`StaffRegistration`, `StaffRegistrationPerson`, `GuestRatingData`, `HostListingReviews`, `HostListingReview`), Riverpod providers (`hostReviewsApiProvider`, `hostGuestRatingProvider`, `hostListingReviewsProvider`), and `HostReviewsApi` calls (`GET /host/bookings/:id/registration?ids=full`, `GET /host/bookings/:id/registration/photos/:personId` via `ApiClient.bytes`, `GET`/`PUT /host/bookings/:id/guest-rating`, `GET /host/listings/:id/reviews`, `PUT /host/reviews/:id/reply`, `POST /host/reviews/:id/report`).
- **`mobile/lib/features/host/host_models.dart`**: added `hasRegistration` (`j.containsKey('registration')`) and `registration` (`StaffRegistration?`) to `HostBooking`.
- **`mobile/lib/features/host/booking_review_cards.dart`** (new) & **`mobile/lib/features/host/booking_detail_screen.dart`**:
  - `ArrivalDetailsCard` right after the Guest card (shown only when `hasRegistration` is true), with full ID numbers kept in `_BookingDetailScreenState` in memory only (surviving booking reloads, dropped on close), per-person `"View photo"` button disabled while loading, and full-screen zoomable `_IdPhotoViewerScreen` (`InteractiveViewer` + Close button) holding bytes only while open.
  - `RateGuestCard` right after `ArrivalDetailsCard` (gated on `guests:view` and non-empty `guestId`, hidden while loading/on error/`!canRate`), using the `PUT` response directly without reloading `hostGuestRatingProvider` so `suggestDoNotAccept` stays visible, syncing form fields only when the saved rating's `updatedAt` or `stars` changes, and offering `"Mark Review before booking"` (`PATCH /host/guests/:id` with `{doNotAccept: true}`) or `"Not now"`.
- **`mobile/lib/features/host/listing_reviews_card.dart`** (new) & **`mobile/lib/features/host/listing_editor_screen.dart`**:
  - `ListingReviewsCard` at the bottom of `ListingEditorScreen` for existing listings only (`!_isNew`), with summary, per-review rating/categories/comment/moderation line/reply, tappable booking code opening `/host/bookings/:bookingId`, faded removed reviews with no buttons, and inline `"Couldn't load reviews."` + `"Try again"` error state.
  - Reply and Report bottom sheets disabling all buttons while busy and capturing `ProviderContainer` + `ScaffoldMessenger` before sending so reloads and SnackBars still run (and 404/409 still reload without throwing) if the sheet is swiped away mid-request.
- **Tests:** added all 18 required tests across `mobile/test/features/host/review_rules_test.dart` (1–5), `mobile/test/features/host/booking_review_cards_test.dart` (6–12), and `mobile/test/features/host/listing_reviews_card_test.dart` (13–18). No existing tests needed edits.

### Done differently

- Used `async.valueOrNull` in `RateGuestCard` and `ListingReviewsCard` (Riverpod 2's `AsyncError.value` rethrows).
- Used `RadioGroup<String>` + `RadioListTile<String>` in the Report sheet to avoid Flutter 3.41 `RadioListTile.groupValue`/`onChanged` deprecation warnings.

### Checks run

- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (234 files, 0 changed).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (No issues found).
- `flutter test` in `mobile/` (via Dart/Flutter tooling) — passed (`+469: All tests passed!`, including all 18 new tests).
- Backend e2e suite not run: this slice changes no backend code.

### Fixed after review (Claude)

Reviewed against the brief and the three plan review changes. All three are in:
- the rating card keeps the save response and the offer in its own state;
- the form only refills when the saved rating changes;
- "View photo" is disabled while its photo loads.

Each request matches the server's DTOs and permissions. Full ID numbers live only in the
booking screen's state, and photo bytes only in the viewer route. Both sheets take the
container and the messenger before sending. No code changes were needed.

- **Mutation testing.** 73 mutants across the rules, the models, both booking cards, the
  reviews card and its sheets, and the three screens. 62 were caught at first, and 6 of the 9
  survivors are now caught. Three are accepted:
  - **A5:** `null ?? x`, which is the same code;
  - **B20:** the offer's own `guests:update` check. The offer only appears after a save, which
    already needs that permission;
  - **L23:** a removed review's faded look, which is visual only.
- **`listing_reviews_card_test.dart`:**
  - Test 13 now also checks that a new listing never requests reviews. Before, the card was
    off screen, so "no Reviews title" passed even when the card was there.
  - A new test: a refused report (409 `ALREADY_REPORTED`) keeps the sheet open, shows the
    message and reloads the reviews. It also checks the reply's 1,000-character and the
    report note's 500-character limits.
- **`booking_review_cards_test.dart`:** a new test where a failed "Show ID numbers" shows the
  server's message and keeps the button and the masked numbers. It also checks the rating
  note's 1,000-character limit.
- **Checks:** `dart format`, `flutter analyze --fatal-infos --fatal-warnings` and
  `flutter test` (471) pass.

**Correction (Claude, at slice 5 review).** The mutation harness inserted a replacement's line
break as a literal `\n`, so 5 of these mutants didn't compile and were counted as caught.
Rerun fairly: 4 are caught, and R2 had survived. It now has a test: an unknown report reason is
shown as sent. See slice 5's "Fixed after review".

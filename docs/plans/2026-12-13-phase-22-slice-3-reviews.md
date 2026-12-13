# Phase 22, slice 3: reviews

The third slice of Phase 22. Plan: `docs/plans/2026-12-11-phase-22-plan.md`. Read its
"Already built" and decisions first, especially 1, 2, 7 and 8. Slices 1 (the pre-arrival form)
and 2 (self check-in) are built:
`docs/plans/2026-12-11-phase-22-slice-1-pre-arrival-form.md` and
`docs/plans/2026-12-11-phase-22-slice-2-self-check-in.md`.

Hosts can ask guests for a review after their stay. The day after check-out the guest gets a
text linking to their booking page, where they rate the stay and can leave a comment. The
review shows on the listing's page on the host's site at once. The host can reply, and edit the
reply. Hosts can't hide reviews (reporting them to KodiHQ is slice 4).

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-13)

### 1. The setting

**`HostSite.guestReviews`** (boolean, default `false`): "Ask guests for reviews and show them
on the site". Edited in Site settings with `site:update`, host sites only (add it to the
host-only fields, as slices 1 and 2 did), and audited as the other site settings are.

- The help text: "The day after check-out, guests get a text asking how their stay was.
  Reviews show on your listings at once. You can reply, but not hide them."
- **Off** means no request texts, no form on the guest page, and no reviews on the site.
  Reviews already given are kept, and show again if it's turned back on.

### 2. Who can review, and when

One pure function in `backend/src/modules/stays/rules/`, say `reviewWindow()`, decides it for
the guest page, the route and the daily job:

- the setting is on;
- the booking is **`COMPLETED`** (not `NO_SHOW`, `CANCELLED` or anything else);
- today (Nairobi) is **on or before check-out + 14 days**, by the booking's check-out date;
- and it has **no review yet** (one per booking).

### 3. The request text

- **New `guestSms` event `REVIEW_REQUEST`:** "{biz}: thanks for staying at {unit}! How was it?
  Leave a review: {link}". It must fit one SMS with the link whole, as the receipt text does:
  shorten the business name and then the listing title when needed (test it with long ones).
- **Sent by the 07:00 daily job** (`BookingsService.dailyAll`) for each `COMPLETED` booking
  whose check-out date is **1 to 14 days ago**, that has a guest phone, no review and no
  request sent yet, on a site with the setting on. So a stay closed late by the host still
  gets one, within the window.
- **Claim it first** with a new `Booking.reviewRequestedAt`, the way `infoSentAt` is claimed
  for `CHECKIN_INFO` (`updateMany` where it is null), so two runs send one text.
- **No guest page link, no text:** if `guestLink()` gives `''` (an unpublished site), skip the
  booking without claiming it.
- Add `reviewRequests` to `dailyAll`'s result.

### 4. The review

`Review` (one per booking: `bookingId` unique, `orgId`, `listingId`, the four ratings, the
comment, the guest's first name, the stay's month, `hostReply`, `hostRepliedAt`, timestamps).
It carries `orgId` and goes in `ORG_SCOPED_MODELS`. You may suggest a different shape in your
plan, with the reason.

- **Ratings:** `cleanliness`, `accuracy`, `location` and `value`, each a whole number from 1 to
  5 (422 otherwise; a database check as well).
- **Overall:** their average, to one decimal. Keep the rounding in one pure function (say
  `overallRating()`, half up: 4, 4, 5, 4 is 4.3) and use it everywhere.
- **Comment:** optional, at most 2,000 characters, trimmed, shown as plain text.
- **Public name:** the guest's first name (the first word of the booking guest's name, "Guest"
  without one), and the month of check-out. Copy both onto the review when it's given, so
  later edits to the guest don't change it. The full name, phone and booking code are never
  public.
- **It can't be changed** after it's sent.
- **Saved with `POST /public/bookings/:token/review`,** with the guest page rate limit:
  - refused with 409 `REVIEW_CLOSED` outside the window in §2, and 409 `ALREADY_REVIEWED` when
    there is one (also when two arrive at once: the unique `bookingId` decides);
  - audited (`review.create`, entity `booking`, with the overall rating, without the
    comment);
  - staff get an in-app notice after the commit: `STAY_REVIEW`, "New review: {overall}/5 for
    {listing}", the comment's first 100 characters as the body, linking to the listing's page
    in the app (`/app/listings/{id}`).

### 5. The guest page

`GET /public/bookings/:token` gains **`review`**:

- inside the window with no review: `{ canReview: true }`, and the page shows the form: four
  1–5 star rows (Cleanliness, Accuracy, Location, Value), a comment box, and "Send review",
  with "Your review is shown on {business}'s website with your first name." under it;
- once given: `{ canReview: false, given: { …the ratings, overall, comment, hostReply } }`,
  shown read only, with the host's reply when there is one;
- otherwise `null`.

### 6. Reviews on the site

`GET /public/sites/:slug/listings/:id` gains **`reviews`** (null with the setting off):

- `count`;
- `average` and the four category averages, to one decimal, **only from 3 reviews** (null
  below);
- the **20 newest** reviews: first name, month, overall, comment, and the host's reply.

`frontend/src/site/UnitPage.tsx` shows a "Reviews" section: "★ 4.6 · 12 reviews" (or "3
reviews" with no average below 3, or "No reviews yet"), the category averages, and the
reviews. Showing more than 20, and ratings on the home page cards, are out of scope.

### 7. The host's side

- **`GET /host/listings/:id/reviews`** (`listings:view`, `propertyScope()`): every review for
  the listing, newest first, with the booking code, ratings, comment and reply.
- **`PUT /host/reviews/:id/reply`** (`listings:update`, the review's listing in
  `propertyScope()`) with `{ text }`, 1 to 1,000 characters: sets the reply or edits it.
  `hostRepliedAt` is the latest save. Audited `review.reply` with the reply's length, not its
  text. No deleting a reply.
- **The listing page in the app** (`ListingEditorPage.tsx`, existing listings only) gets a
  "Reviews" section: the count and average (from 3), and each review with its ratings,
  comment, booking code (linking to the booking) and reply. "Reply" / "Edit reply" only with
  `listings:update`.
- **Site settings** gets the setting with its help text.
- Nobody can hide or delete a review in this slice.

## Out of scope

- **Reporting a review to KodiHQ and removal by a platform admin:** slice 4.
- **The host rating the guest:** slice 4.
- **More than 20 reviews on the listing page, ratings on the home page cards, and review
  structured data for search engines.**
- **Reviews for bookings that ended before this ships** get no request text, but can still
  review from the guest page inside the window.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migrations;
   - every new or changed route with its guard;
   - how the daily job picks bookings and claims them;
   - the pure functions and where they're used;
   - the web pages and components you will change;
   - the tests you will add.

   Stop if anything in the code doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`)** and say so in Progress. Don't run two e2e
   runs at once. Run it in the day: between midnight and 03:00 Nairobi time some older tests
   fail because the Nairobi date is ahead of UTC.
6. **Make no real network calls.**
7. Don't touch `hodi_app/` or `mobile/`.
8. Don't run Prettier on frontend files.
9. Web tests are `.test.ts` files rendered with `renderToStaticMarkup`, as
   `frontend/src/features/stays/preArrival.test.ts` does (Node environment, no jsdom).
10. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Daily job and the claim pattern:** `BookingsService.dailyAll` (`infoSentAt` for
  `CHECKIN_INFO`) in `backend/src/modules/stays/bookings/bookings.service.ts`.
- **Texts:** `rules/messages.ts` (`guestSms`, `stayReceiptSms` and its one-SMS test in
  `messages.spec.ts`) and `notices/guest-notices.service.ts` (`tell`, `guestLink`).
- **Guest actions from a link:** `public-site.service.ts` (`findBookingByToken`,
  `getBookingByToken`, slice 2's `runGuestSelfCheck`), `public-site.controller.ts`, and
  `frontend/src/site/BookingPage.tsx`.
- **The listing page:** `getListing` in `public-site.service.ts`, and
  `frontend/src/site/UnitPage.tsx`.
- **Host listings:** `backend/src/modules/stays/listings/` and
  `frontend/src/features/stays/ListingEditorPage.tsx`.
- **Site settings:** `backend/src/modules/stays/site/` and
  `frontend/src/features/stays/SiteSettingsPage.tsx`.
- **Org scoping:** `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.

## Tests that must exist

**Unit**
1. **`reviewWindow()`:** the setting off; each status; check-out + 14 days (in) and + 15
   (out); an existing review.
2. **`overallRating()`:** whole and half-up cases, and the listing averages below and from 3
   reviews.
3. **`REVIEW_REQUEST`:** the wording, and one SMS with the link whole for a long business
   name.

**E2E** (`backend/test/stays-reviews.e2e-spec.ts`)
4. **Setting:** off by default; only with `site:update`; audited; refused on an agency site.
5. **The request:**
   - sent once for a stay completed yesterday, with the guest page link; a second run sends
     nothing;
   - not sent with the setting off, for a `NO_SHOW` or `CANCELLED` stay, 15 days after
     check-out, when already reviewed, or with an unpublished site (and that booking isn't
     claimed).
6. **Giving a review:**
   - saved, with the overall rating, first name and month; audited without the comment;
     staff get one notice;
   - shown on the guest page read only afterwards;
   - 409 `REVIEW_CLOSED` before check-out (`CHECKED_IN`), after 14 days and with the setting
     off; 409 `ALREADY_REVIEWED` the second time, and when two arrive at once (one review,
     one notice);
   - 422 for a rating of 0 or 6, a fraction, or a comment over 2,000 characters.
7. **The listing page:** `reviews` null with the setting off; the count with no average for 2
   reviews; the averages from 3; the 20 newest only; no full name, phone or booking code in
   the response.
8. **Replies:** set and edited with `listings:update` (audited, `hostRepliedAt` moves); 403
   without; 404 for another organisation's review or a listing out of scope; 422 for empty or
   over 1,000 characters; the reply shows on the listing page and the guest page.

**Web**
9. **Site settings:** the setting's wording and help text.
10. **The guest page:** the form when `canReview`, the given review with the host's reply,
    and nothing when `review` is null.
11. **The listing page:** "No reviews yet", the count without an average below 3, and the
    average, category averages and a reply from 3.
12. **The app's listing page:** the reviews with "Reply" only with `listings:update`.

## Plan review changes (added at plan review)

1. **The review's foreign keys are `ON DELETE CASCADE`,** as `guest_registrations` does for its
   booking, not `Restrict`. Deleting an organisation cascades to its bookings and listings, and
   a `Restrict` on `reviews` would block that. The app already refuses to delete a listing that
   has bookings, so nothing else changes.
2. **Average with whole numbers, not floats.** Per review the overall is the sum of its four
   ratings over 4, and across reviews it's the sum of all ratings over `4 × count`. Round half
   up in integers, e.g. `tenths = Math.floor((sum * 20 + divisor) / (2 * divisor))` with
   `divisor` 4 or `4 × count` (a category average uses its own sum over `count`), and return
   `tenths / 10`. Floating point can round an exact .x5 the wrong way. Unit test 2 adds a
   multi-review case whose exact average ends in .x5 (e.g. 4.45 = 89 / 20).
3. **The staff notice body is "No comment."** when there's no comment, rather than an empty
   string.
4. **`REVIEW_REQUEST` is text only.** With `TEMPLATE` made partial, `tell()` must skip the email
   cleanly when an event has no template (`email: false`, no error logged). E2e test 5 checks a
   guest with an email address gets the text and no email.
5. **`PUT /host/reviews/:id/reply` calls `assertHostOrg()`** as the other host stays routes
   do, before the `propertyScope()` lookup. Register the new controller in `stays.module.ts`.

## Progress

**Built (2026-12-13):**
- **Schema & migration:** added `HostSite.guestReviews` (`BOOLEAN NOT NULL DEFAULT false`), `Booking.reviewRequestedAt` (`TIMESTAMP(3)`), and `model Review` (`reviews` table, unique `bookingId`, `ON DELETE CASCADE` FKs to `bookings` and `listings`, `CHECK` constraints enforcing ratings 1–5, index on `("orgId", "listingId", "createdAt")`) in `backend/prisma/schema.prisma` and `backend/prisma/migrations/20270212090000_stays_reviews/migration.sql` (applied to `hodi_dev` and `hodi_test`). Added `'Review'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
- **Host site settings:** wired `guestReviews` in `UpdateHostSiteDto` and `HostSiteService` (host-only guard, returned in `toView()`, audited via `auditView()`).
- **Pure rules:**
  - `backend/src/modules/stays/rules/reviews.ts`: `reviewWindow()`, `roundHalfUpTenths()` (integer half-up math `Math.floor((sum * 20 + divisor) / (2 * divisor))`), `overallRating()`, `summarizeReviews()` (averages null below 3, computed from 3+), and `reviewFirstName()`.
  - `backend/src/modules/stays/rules/messages.ts`: added `REVIEW_REQUEST` event fitting one 160-char GSM-7 SMS with `{link}` intact (shortens `biz` first, then `unit` if needed).
- **Daily job & text-only notice:**
  - `backend/src/modules/stays/notices/guest-notices.service.ts`: made `TEMPLATE` partial so `REVIEW_REQUEST` sends SMS only and skips email cleanly (`email: false`, no error logged).
  - `backend/src/modules/stays/bookings/bookings.service.ts`: extended `dailyAll()` to pick `COMPLETED` bookings checked out 1–14 days ago with a guest phone, no review, and `reviewRequestedAt: null` on sites with `guestReviews: true`; checks `guestLink()` before claiming `reviewRequestedAt` (unpublished sites are skipped unclaimed), claims atomically, sends `REVIEW_REQUEST`, and returns `reviewRequests`.
- **Reviews service & routes:**
  - `backend/src/modules/stays/reviews/reviews.dto.ts`, `reviews.service.ts`, `reviews.controller.ts` (registered in `stays.module.ts`):
    - `POST /public/bookings/:token/review` (guest page rate limit, 409 `REVIEW_CLOSED` / `ALREADY_REVIEWED` including concurrent unique conflict, `review.create` audit without comment and `actorId: null`, post-commit `STAY_REVIEW` staff notice with comment snippet or `"No comment."` linking to `/app/listings/{id}`).
    - `GET /public/bookings/:token` gains `review` (`{ canReview: true }`, `{ canReview: false, given }`, or `null`).
    - `GET /public/sites/:slug/listings/:id` gains `reviews` (`null` when off; count, averages from 3, 20 newest items with no PII).
    - `GET /host/listings/:id/reviews` (`listings:view`, `assertHostOrg()`, `propertyScope()`).
    - `PUT /host/reviews/:id/reply` (`listings:update`, `assertHostOrg()`, `propertyScope()`, 1–1,000 trimmed chars, `review.reply` audit with `replyLength` only).
- **Web:**
  - `frontend/src/features/stays/SiteSettingsPage.tsx`: added `GuestReviewsSettingField` with the brief's label and help text.
  - `frontend/src/site/BookingPage.tsx`: added `GuestReviewSection` (four 1–5 star rows, optional comment, `"Send review"`, first-name notice, and read-only given view with host reply).
  - `frontend/src/site/UnitPage.tsx`: added `PublicReviewsSection` (`"No reviews yet"`, count without average below 3, `"★ X.X · N reviews"` + category averages from 3, and review list with host replies).
  - `frontend/src/features/stays/ListingEditorPage.tsx`: added `HostListingReviewsPanel` / `HostListingReviewsSection` for existing listings with booking links and `"Reply"` / `"Edit reply"` gated on `listings:update`.
- **Tests:**
  - Unit 1–2: `backend/src/modules/stays/rules/reviews.spec.ts` (including `89 / 20 = 4.45 -> 4.5`)
  - Unit 3: `backend/src/modules/stays/rules/messages.spec.ts`
  - E2E 4–8: `backend/test/stays-reviews.e2e-spec.ts`
  - Web 9–12: `frontend/src/features/stays/reviews.test.ts` (using `renderToStaticMarkup`)

**Not built / done differently:**
- Nothing omitted; all five plan review changes implemented as specified.

**Checks run:**
- `backend`: `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — passed
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `backend`: `npm run typecheck` — passed
- `backend`: `npm run lint` — passed (0 warnings, 0 errors)
- `backend`: `npm test` — passed (115 files, 699 tests)
- `backend`: `npm run build` — passed
- `backend`: `npm run test:e2e` — passed (104 files, 802 tests; run in the day at 13:09 Nairobi time)
- `frontend`: `npm run typecheck` — passed
- `frontend`: `npm run lint` — passed (0 warnings, 0 errors)
- `frontend`: `npm test` — passed (106 files)
- `frontend`: `npm run build` — passed

### Fixed after review (Claude)

The build matched the brief and the five plan review changes. Review found one behaviour
bug. Mutation testing (31 mutants across the review rules, the reviews service, the daily
request, the email skip, the request text, the site setting and the four web sections) left 5
survivors; tests were added that kill all of them.

- **The review form started at five stars.** Every rating began at 5, so a guest who tapped
  "Send review" without choosing published a 5/5 review they never gave, inflating the host's
  public rating. The ratings now start empty, "Send review" stays disabled until all four are
  picked, and "Rate all four to send your review." says why. Web test 10 checks no star
  starts pressed and the button starts disabled; it failed before the fix.
- **Tests added for the survivors:**
  - **E2e test 5:** a stay that checks out today gets no request until tomorrow; the email
    sender is never called for a review request (the outbox check alone passed even when it
    was called and failed).
  - **E2e test 6:** with the setting turned off, the guest page shows no review section, even
    one the guest already gave.
  - **E2e test 8:** an agency calling the reply route gets 409 `HOST_ONLY` before any lookup.
  - **Unit test 3:** a long business name with a normal listing title shortens only the name.
  - The fix's own 2 mutants and the 5 survivors were re-run and all killed.

# Phase 22, slice 4: the host rates the guest, and reporting reviews

The last slice of Phase 22. Plan: `docs/plans/2026-12-11-phase-22-plan.md`. Read its
"Already built" and decisions first, especially 8, 9 and 10. Slices 1 to 3 are built; read
slice 3 (`docs/plans/2026-12-13-phase-22-slice-3-reviews.md`) closely, as this slice adds to
its reviews.

Two features:

- **Rating guests.** After a completed stay or a no-show, the host gives the guest 1–5 stars
  and a note. This stays inside the organisation and is never shown to the guest. It shows on
  the booking and on the guest's profile. A rating of 1 or 2 offers to mark the guest
  "Do not accept", but never does it on its own.
- **Reporting reviews.** The host can't hide a guest's review, but can report it to KodiHQ
  with a reason. A KodiHQ superadmin then removes it (with a reason the host sees) or keeps
  it. Both decisions are final and audited.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-13)

### 1. Rating a guest

**`GuestRating`** (table `guest_ratings`), one per booking:

- `orgId`, `bookingId` (unique), `guestId`, `stars` (1–5, a database CHECK), `note`
  (optional, up to 1,000 characters), `ratedById` (the user, nullable), `createdAt`,
  `updatedAt`.
- The booking and guest foreign keys are `ON DELETE CASCADE`. `ratedById` is
  `ON DELETE SET NULL`, as `invitedById` is. Add the model to `ORG_SCOPED_MODELS`.

**Rules:**

- **Only `STAY` bookings that are `COMPLETED` or `NO_SHOW`** can be rated. There's no time
  limit.
- **The host can change the rating and note** at any time. Each save is audited as
  `guest.rate`, with the stars and the note's length before and after (never the note).
- **Never public.** No `/public` response includes a rating or anything derived from one.

**Routes**, both calling `assertHostOrg()` and finding the booking through
`propertyScope()`. A booking out of scope, from another organisation, or a block is a 404.

- `GET /host/bookings/:id/guest-rating` with `guests:view`. It returns:
  - `canRate` (the status rule above);
  - `rating`: `{ stars, note, ratedBy: { name } | null, updatedAt }` or `null`;
  - `earlier`: the guest's other rated bookings in this organisation, as
    `{ average, count }`, or `null` when there are none.
- `PUT /host/bookings/:id/guest-rating` with `guests:update`, taking `{ stars, note }`.
  - `stars` is a whole number from 1 to 5. The note is trimmed, an empty note saves as
    `null`, and a note over 1,000 characters is a 422.
  - 409 `CANNOT_RATE_YET` for any other status.
  - It creates or updates the rating, and returns the `GET` shape plus
    `suggestDoNotAccept`: true when `stars` is 1 or 2 and the guest isn't already
    `doNotAccept`.

**The guest profile** (`GET /host/guests/:id`) adds:

- `rating`: `{ average, count }` over all this guest's ratings, or `null`. The average shows
  from one rating, as it's private;
- each stay in `stays[]` gets `rating`: `{ stars, note }` or `null`.

Averages are one decimal, rounded half up in whole numbers, with slice 3's
`roundHalfUpTenths`.

### 2. The host's side of rating

- **On the booking page** (`BookingDetailPage.tsx`), a "Rate this guest" card next to
  `BookingRegistrationCard`, shown with `guests:view`:
  - when `canRate` is false, nothing;
  - five star buttons and a note. No star starts pressed: an existing rating's stars are
    pressed, a new one has none, and Save stays disabled until a star is picked. With only
    `guests:view`, the rating is shown read only;
  - "Earlier stays: ★ 2.5 from 2 ratings" when `earlier` isn't null;
  - the help text: "Only your team sees this. The guest never does."
- **The "Do not accept" offer.** After a save that returns `suggestDoNotAccept`, the card
  shows:

  > Mark {guest name} "Do not accept"? Staff won't be able to book them, and their bookings
  > on your site will need your approval.

  It has two buttons, "Mark Do not accept" and "Not now". The first uses the existing
  `PATCH /host/guests/:id` with `{ doNotAccept: true }` (which already needs
  `guests:update` and is audited). Nothing happens unless the host taps it.
- **On the guest profile** (`GuestDetailPage.tsx`): "Your rating: ★ 2.5 from 2 stays" near
  the standing badge, and each stay's stars and note in the stays list.

### 3. Reporting a review

**Columns on `reviews`:**

- `reportReason` (a new enum `ReviewReportReason`), `reportNote` (up to 500 characters),
  `reportedAt` and `reportedById`;
- `decision` (a new enum `ReviewDecision`: `KEPT` or `REMOVED`), `decisionNote` (up to 500
  characters), `decidedAt` and `decidedById`.

Both user columns are `ON DELETE SET NULL`. Add an index on `reportedAt`.

**The reasons**, with their labels:

| Value | Label |
|---|---|
| `NOT_A_GUEST` | Not written by a real guest |
| `OFFENSIVE` | Abusive, hateful or threatening |
| `PERSONAL_INFO` | Shares someone's private information |
| `UNRELATED` | Not about the stay, or spam |
| `OTHER` | Something else |

**`POST /host/reviews/:id/report`** with `listings:update`, taking `{ reason, note }`:

- `assertHostOrg()`, and the review found through its listing's `propertyScope()` as the
  reply route does (404 otherwise).
- The note is trimmed, up to 500 characters, and required for `OTHER` (422 without).
- **One report per review, ever.** A second report, or two at once, is a 409
  `ALREADY_REPORTED`; claim it with an `updateMany` where `reportedAt` is null, as the daily
  job claims bookings.
- Audited as `review.report` with the reason and the note's length. The review stays on the
  site while it waits.

**The host's reviews list** (slice 3's `HostListingReviewsSection`) shows each review's state:

- no report: a "Report to KodiHQ" button, with `listings:update`. It opens the reasons and
  the note, with the text "KodiHQ will check it against the booking site rules. Reviews are
  only removed when they break them.";
- reported: "Reported to KodiHQ on {date}: {reason label}";
- kept: "KodiHQ kept this review" and the decision note, if any;
- removed: "Removed by KodiHQ: {decision note}". The review stays in the list, greyed, and
  can't be replied to.

### 4. KodiHQ's decision

**A new admin page, "Reported reviews"** (`/admin/reviews`), in the Platform group of
`ADMIN_NAV`, for superadmins only (`SUPERADMIN_ONLY_PATHS`, `RequireSuperAdmin`):

- tabs "To check" (no decision yet, oldest report first) and "Decided" (newest decision
  first), paginated;
- each row: the organisation's name, the listing title, the stars and overall, the comment,
  the guest's first name and month, the host's reply, the report's reason, note, date and the
  reporter's name, and the decision if there is one;
- "Remove" asks for a reason (3–500 characters), which the host and guest see. "Keep" takes
  an optional note.

**Routes** on a new controller with `@PlatformAdminOnly()` (a salesperson gets 403), reading
across organisations with `withoutOrgScope()`:

- `GET /platform/review-reports?status=OPEN|DECIDED` with `PaginationQueryDto`;
- `POST /platform/review-reports/:id/remove` with `{ reason }`;
- `POST /platform/review-reports/:id/keep` with `{ note }`.

**Rules:**

- 404 for an unknown review, 409 `REVIEW_NOT_REPORTED` for a review nobody reported, and 409
  `REVIEW_ALREADY_DECIDED` when it's decided, including two decisions at once (claim with an
  `updateMany` where `decision` is null).
- **Decisions are final** in this slice.
- Audited as `platform.review.remove` / `platform.review.keep`, with `orgId` set to the
  review's organisation so it shows in the host's audit log too. Record the decision and its
  note, never the review's comment.
- The host's staff get a notice (`notifyOrgStaff`, kind `STAY_REVIEW_DECISION`):
  - "KodiHQ removed a review on {listing}" or "KodiHQ kept a review on {listing}";
  - the body is the decision note, or "No note.";
  - the link is `/app/listings/{listingId}`.
- **The admin overview** (`GET /platform/stats` and `OverviewPage.tsx`) adds
  `openReviewReports`, shown to superadmins as a "Reviews to check" card linking to
  `/admin/reviews`.

### 5. What a removed review does

- **The listing page** (`publicListingReviews`) leaves it out of the items, the count and
  every average.
- **The guest page** still shows the guest their review, with "KodiHQ removed this review
  from the site: {decision note}". They still can't review that stay again.
- **The host can't reply to a removed review:** `PUT /host/reviews/:id/reply` is a 409
  `REVIEW_REMOVED`. An earlier reply stays with it, hidden like the review.
- **Reported and kept reviews** show on the site as normal. Nothing about a report is
  public.

A small pure helper, `reviewModerationState(review)` in `rules/reviews.ts`, returns `NONE`,
`REPORTED`, `KEPT` or `REMOVED`. The host list, the admin list and the guest page use it.

## Out of scope

- **Undoing a decision, or reporting a review twice.**
- **KodiHQ removing a review nobody reported** (for example after an email complaint), and
  emailing or texting KodiHQ about new reports.
- **Guests seeing or answering the host's rating,** and sharing ratings between
  organisations.
- **Ratings on the guests list or the booking sheet,** and rating guests in bulk.
- **The Flutter app.**

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
3. **Before writing code**, reply with:
   - the migration;
   - every new or changed route with its guard;
   - how each claim (`ALREADY_REPORTED`, `REVIEW_ALREADY_DECIDED`) works;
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
   `frontend/src/features/stays/reviews.test.ts` does (Node environment, no jsdom).
10. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **Reviews:** `backend/src/modules/stays/reviews/` (`reviews.service.ts`: the public
  summary, `submitForBooking`, `listForListing`, `reply`), `rules/reviews.ts`
  (`roundHalfUpTenths`, `summarizeReviews`), and `backend/test/stays-reviews.e2e-spec.ts`.
- **Review web parts:** `GuestReviewSection` (`frontend/src/site/BookingPage.tsx`),
  `PublicReviewsSection` (`frontend/src/site/UnitPage.tsx`) and `HostListingReviewsSection`
  (`frontend/src/features/stays/ListingEditorPage.tsx`).
- **Booking routes with their own permission:** `GET /host/bookings/:id/registration`
  (`guests:view`) in `bookings.controller.ts`, and `BookingRegistrationCard.tsx` on the
  booking page.
- **Guests:** `backend/src/modules/stays/guests/` (`doNotAccept`, which refuses host-made
  bookings with `GUEST_BLOCKED` and turns site bookings into requests), `GuestDetailPage.tsx`.
- **Platform admin:** `@PlatformAdminOnly()` (`auth/decorators.ts`), a superadmin-only
  controller like `PlatformPartnersController` (`partners/partners.controllers.ts`),
  `withoutOrgScope()`, `GET /platform/stats` (`platform.controller.ts`), and on the web
  `ADMIN_NAV` / `SUPERADMIN_ONLY_PATHS` (`frontend/src/app/navigation.ts`), the `/admin` routes
  in `App.tsx`, and `AdminPartnersPage.tsx`.
- **Audit:** `AuditService.record` takes an `orgId` to write an entry for another
  organisation.

## Tests that must exist

**Unit**
1. **The rating rules:** `COMPLETED` and `NO_SHOW` can be rated and every other status can't;
   the guest average (one rating, and a case ending in .x5); `suggestDoNotAccept` for 1, 2
   and 3 stars, and when the guest is already `doNotAccept`.
2. **`reviewModerationState()`:** each of the four states.

**E2E** (`backend/test/stays-guest-ratings.e2e-spec.ts`)
3. **Rating:**
   - saved and then changed with `guests:update` (audited twice, without the note); `GET`
     with `guests:view` shows it with the rater's name;
   - 403 for `PUT` with only `guests:view`, and for `GET` without it;
   - 409 `CANNOT_RATE_YET` for a `CONFIRMED` and a `CHECKED_IN` booking; a `NO_SHOW` can be
     rated;
   - 404 for another organisation's booking, a booking out of property scope, and a block;
   - 422 for 0, 6 or 2.5 stars and a note over 1,000 characters;
   - an agency gets 409 `HOST_ONLY`.
4. **The offer and the profile:**
   - `suggestDoNotAccept` is true for 2 stars, false for 3, and false for 1 when the guest
     is already `doNotAccept`; saving never changes `doNotAccept`;
   - `earlier` covers only the guest's other bookings;
   - the guest profile shows the average, the count and each stay's rating;
   - the guest page (`GET /public/bookings/:token`) and the listing page contain no rating
     or note.

**E2E** (`backend/test/stays-review-reports.e2e-spec.ts`)
5. **Reporting:**
   - saved with `listings:update` and audited without the note's text; the review still
     shows on the listing page;
   - 403 without the permission; 404 for another organisation's review or a listing out of
     scope;
   - 422 for an unknown reason and for `OTHER` without a note;
   - 409 `ALREADY_REPORTED` the second time and when two arrive at once (one report, one
     audit entry).
6. **Deciding:**
   - remove and keep by a superadmin, each audited under the review's organisation, each
     sending one staff notice with the right title and body;
   - 403 for a salesperson and for an organisation user;
   - 409 `REVIEW_NOT_REPORTED`, and 409 `REVIEW_ALREADY_DECIDED` for a second decision and
     for two at once;
   - 422 for a removal reason under 3 or over 500 characters;
   - the "To check" and "Decided" lists and their order; `openReviewReports` in the stats.
7. **After removal:**
   - the listing page leaves the review out of the items, count and averages (3 reviews with
     one removed show the count of 2 and no average);
   - the guest page shows the review with the removal note;
   - the host list shows the state;
   - a reply to a removed review is a 409 `REVIEW_REMOVED`.

**Web**
8. **The rating card:** nothing when `canRate` is false; no star pressed and Save disabled for
   a new rating; read only with only `guests:view`; "Earlier stays"; the offer's wording when
   `suggestDoNotAccept`.
9. **The guest profile:** the rating summary and a stay's stars and note.
10. **The host's reviews list:** "Report to KodiHQ" only with `listings:update` and no report;
    the reported, kept and removed wording.
11. **The guest page:** a removed review with KodiHQ's note.
12. **The admin page:** the two tabs, a row's report details, and the Remove and Keep
    buttons only on "To check".

## Plan review changes (added at plan review)

1. **Ratings follow the caller's property scope.** `GET /host/guests/:id` already lists only
   the stays in `propertyScope()`. The guest's `rating` summary and the booking card's
   `earlier` must count only bookings in that scope too, so a manager of one property never
   sees ratings, or an average built from them, for a property they can't open. E2e test 4
   adds a manager scoped to one property: their profile and `earlier` leave out a rating from
   the other property.
2. **Two first saves at once don't fail.** `upsert` on a unique `bookingId` can race and throw
   a unique violation. Catch `violatesUnique(err, 'bookingId')` and redo the save once as an
   update, so both requests return 200 and there's one row. E2e test 3 sends two first saves
   at once.
3. **The host's own summary leaves removed reviews out.** `listForListing` builds its count
   and averages with `summarizeReviews(rows)` over every row. Removed reviews stay in the
   list, but the summary must count only the others, so it matches the listing page. E2e
   test 7 checks the host's count and average after a removal.
4. **Send the decision notice as slice 3 sends its notice:** after the transaction commits,
   inside `runWithContext(emptyContext({ orgId: review.orgId }), …)`, with failures logged and
   ignored. Keep the claim's `updateMany` and the audit inside `withoutOrgScope()` together
   with the transaction.

## Progress

**Built (2026-12-13):**
- **Schema & migration:** added `ReviewReportReason` and `ReviewDecision` enums, 8 moderation/decision columns + index on `reviews` (`ON DELETE SET NULL` for `reportedById` and `decidedById`), and `model GuestRating` (`guest_ratings` table, unique `bookingId`, `CHECK ("stars" BETWEEN 1 AND 5)`, `ON DELETE CASCADE` on `bookingId` and `guestId`, `ON DELETE SET NULL` on `ratedById`, index on `("orgId", "guestId")`) in `backend/prisma/schema.prisma` and `backend/prisma/migrations/20270213090000_stays_guest_ratings_and_review_reports/migration.sql` (applied to `hodi_dev` and `hodi_test`). Added `'GuestRating'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
- **Pure rules (`backend/src/modules/stays/rules/reviews.ts`):** added `REVIEW_REPORT_REASONS`, `reviewModerationState()`, `canRateBooking()`, `guestRatingSummary()` (shown from 1 rating using integer `roundHalfUpTenths`), and `shouldSuggestDoNotAccept()`.
- **Guest ratings:**
  - `backend/src/modules/stays/reviews/guest-ratings.service.ts` + routes on `bookings.controller.ts`:
    - `GET /host/bookings/:id/guest-rating` (`guests:view`, `assertHostOrg()`, `propertyScope()`, `STAY` only) returning `{ canRate, rating, earlier }` with `earlier` scoped to `propertyScope()`.
    - `PUT /host/bookings/:id/guest-rating` (`guests:update`, `assertHostOrg()`, `propertyScope()`, 409 `CANNOT_RATE_YET` outside `COMPLETED`/`NO_SHOW`, catches `violatesUnique(err, 'bookingId')` and retries once as an update for concurrent first saves, audited as `guest.rate` with stars & note length only, returns `suggestDoNotAccept` without mutating `doNotAccept`).
  - `backend/src/modules/stays/guests/guests.service.ts`: `GET /host/guests/:id` adds `rating` (average & count over stays in `propertyScope()`) and `rating: { stars, note } | null` on each stay in `stays[]`.
- **Review reports & KodiHQ moderation:**
  - `POST /host/reviews/:id/report` (`listings:update`, `assertHostOrg()`, `propertyScope()`, note ≤ 500 and required for `OTHER`, atomic `updateMany({ where: { id, reportedAt: null } })` → 409 `ALREADY_REPORTED`, audited as `review.report` with reason & note length).
  - `PUT /host/reviews/:id/reply` refuses removed reviews with 409 `REVIEW_REMOVED`.
  - `GET /host/listings/:id/reviews` includes moderation/report/decision fields and excludes removed reviews from `count` and averages (while keeping them in `items[]`).
  - `GET /public/sites/:slug/listings/:id` (`publicListingReviews`) excludes `decision: 'REMOVED'` (matching `decision IS NULL OR decision != 'REMOVED'`) from items, count, and averages, and never exposes report fields.
  - `GET /public/bookings/:token` (`publicBookingReview`) returns `removed` and `removalReason` on `given` when removed.
  - `PlatformReviewReportsController` (`@PlatformAdminOnly()`, registered in `stays.module.ts`): `GET /platform/review-reports?status=OPEN|DECIDED`, `POST /platform/review-reports/:id/remove` (reason 3–500), and `POST /platform/review-reports/:id/keep` (optional note ≤ 500). Claim + org-scoped audit (`platform.review.remove` / `platform.review.keep`, never comment) run in `withoutOrgScope()` transaction; post-commit `STAY_REVIEW_DECISION` staff notice runs in `runWithContext(emptyContext({ orgId }))` with failures logged and ignored.
  - `GET /platform/stats` (`PlatformBillingService.stats()`) adds `openReviewReports` (0 for salespeople, open report count for superadmins).
- **Web:**
  - `frontend/src/features/stays/GuestRatingCard.tsx` + `BookingDetailPage.tsx`: "Rate this guest" card next to `BookingRegistrationCard` (`guests:view`), read-only without `guests:update`, "Earlier stays", help text, and "Do not accept" offer calling `PATCH /host/guests/:id`.
  - `frontend/src/features/stays/GuestDetailPage.tsx` + `ops.ts`: `GuestRatingSummaryLine` near standing badge and `GuestStayRatingCell` in stays table.
  - `frontend/src/features/stays/ListingEditorPage.tsx` + `types.ts`: "Report to KodiHQ" button & form (gated on `listings:update` & no report), reported/kept/removed wording, greyed removed rows with reply disabled.
  - `frontend/src/site/BookingPage.tsx` + `api.ts`: shows KodiHQ removal banner with reason on `GuestReviewSection`.
  - `frontend/src/features/admin/AdminReviewsPage.tsx`, `navigation.ts`, `App.tsx`, `platform/types.ts`, `OverviewPage.tsx`: superadmin-only `/admin/reviews` ("To check" & "Decided" tabs, Remove/Keep actions), `ADMIN_NAV` + `SUPERADMIN_ONLY_PATHS`, and "Reviews to check" card on `OverviewPage`.
- **Tests:**
  - Unit 1–2: extended `backend/src/modules/stays/rules/reviews.spec.ts`
  - E2E 3–4: `backend/test/stays-guest-ratings.e2e-spec.ts`
  - E2E 5–7: `backend/test/stays-review-reports.e2e-spec.ts`
  - Web 8–12: `frontend/src/features/stays/ratingsAndReports.test.ts` (using `renderToStaticMarkup`)

**Not built / done differently:**
- Nothing omitted; all four plan review changes implemented as specified.

**Checks run:**
- `backend`: `npx prisma generate` + `npx prisma migrate deploy` on `hodi_dev` and `hodi_test` — passed
- `backend`: `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed
- `backend`: `npm run typecheck` — passed
- `backend`: `npm run lint` — passed (0 warnings, 0 errors)
- `backend`: `npm test` — passed (115 files, 701 tests)
- `backend`: `npm run build` — passed
- `backend`: `npm run test:e2e` — passed (106 files, 807 tests; run in the day at 14:18 Nairobi time)
- `frontend`: `npm run typecheck` — passed
- `frontend`: `npm run lint` — passed (0 warnings, 0 errors)
- `frontend`: `npm test` — passed (107 files)
- `frontend`: `npm run build` — passed

### Fixed after review (Claude)

The build matched the brief and the four plan review changes. Review found two small web
issues. Mutation testing (47 mutants across the rating and moderation rules, the ratings
service, the guest profile, the report, reply, listing and decision paths, the guards, the
stats, and the web parts) left 8 survivors. Tests were added that kill 6 of them; the other 2
can't be reached.

- **Report and decision dates showed the UTC day.** The host's "Reported to KodiHQ on …" and
  the admin page's report and decision dates cut the date from the ISO time, so anything
  between midnight and 03:00 Nairobi time showed the day before. They now use the existing
  Nairobi helpers (`formatDay(todayInNairobi(…))`). Web tests 10 and 12 use a time of 22:30
  UTC and expect the next day; they failed before the fix.
- **The overview's "Reviews to check" card** used `isPlatformAdmin` directly. It now uses
  `isSuperAdmin()`, as `RequireSuperAdmin` (the guard on `/admin/reviews`) does.
- **Tidy-up:** `HostListingReview.moderationState` is now required, as the API always sends
  it. The host list's fallback that worked it out again was removed, and slice 3's web test
  fixtures got the field.
- **Tests added for the survivors:**
  - **E2e test 3:** the concurrent first saves didn't reliably race, so the retry path was
    never run. The test now inserts the row in an open transaction after the save has looked,
    so the save's insert hits the unique key and must retry as an update. An agency's `PUT`
    gets 409 `HOST_ONLY`.
  - **E2e tests 5 and 7:** a report note and a keep note over 500 characters get 422; a kept
    review stays on the listing page.
  - **Web test 8:** the "Do not accept" offer doesn't show until a save suggests it.
  - **Not reachable:**
    - removing `kind: 'STAY'` from the rating save, because a block has no guest and is
      already a 404;
    - showing Remove and Keep on the "Decided" tab, because a decided review always renders
      its decision first.
  - The 6 survivors with tests and the 3 date-fix mutants were re-run, and all were killed.

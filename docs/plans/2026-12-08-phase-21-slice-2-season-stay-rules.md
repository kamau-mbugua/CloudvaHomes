# Phase 21, slice 2: stay rules per season

The second slice. Plan: `docs/plans/2026-12-08-phase-21-plan.md`. Slice 1 (seasons) is built:
`docs/plans/2026-12-08-phase-21-slice-1-seasons.md`.

**The feature:**

- A season can also set **stay rules**:
  - a **minimum** and a **maximum** number of nights;
  - the **weekdays guests can check in** on, such as "Saturday only" over Christmas.
- A season can now have stay rules and **no price change**.
- A host can let guests book **gap nights**: a stay that exactly fills the gap between two
  bookings can be shorter than the minimum, and can start on any weekday.
- The rules apply on the **public site**: the quote, the booking, the date search and the
  calendar.
- Hosts see them as **problems on their quote** but aren't stopped by them, as with
  `minNights` today.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-08)

1. **The check-in night decides.** The season covering the check-in night sets the stay's
   rules, as on most booking sites. A stay that starts the day before a season gets the
   listing's rules, even if most of its nights are in the season.
2. **A season's stay rules replace the listing's, one at a time:**
   - the minimum is the season's `minNights`, else the listing's `minNights`;
   - the maximum is the season's `maxNights`, else the listing's `maxNights`;
   - check-in days are the season's `checkInDays`, else any day. Listings have no check-in
     days of their own.
3. **Check-in days are numbered 0 to 6, Sunday first,** as `getUTCDay()` and the weekend rule
   in `quoteStay()` use. An empty list means any day. The web shows them Monday first.
4. **A season must change something:** a price (as in slice 1), a stay rule, or both. A
   season with only stay rules doesn't change the price, and its name doesn't appear on the
   night lines.
5. **Gap nights are off by default:** `Listing.fillGapNights`, one switch for the listing,
   all year.
   - A stay is a gap stay when:
     - a booking or block that holds the dates (`BLOCKING`) on the same unit checks out on
       the stay's check-in day;
     - **and** another one checks in on the stay's check-out day.
   - A gap stay skips the minimum and the check-in days. The maximum still applies.
6. **Problems use these words.** A season's name is added only when the rule came from a
   season:

   | Rule | From the listing | From a season |
   | --- | --- | --- |
   | Minimum | `Minimum stay is 3 nights`, unchanged | `Minimum stay is 5 nights (High season)` |
   | Maximum | `Maximum stay is 14 nights`, unchanged | `Maximum stay is 14 nights (High season)` |
   | Check-in day | — | `Check-in is on Saturday only (High season)`; `Check-in is on Friday or Saturday only (…)`; `Check-in is on Monday, Wednesday or Friday only (…)` |

   Days are listed Monday first. A booking on the public site refuses the minimum and maximum
   on `checkOut`, as today, and a check-in day on `checkIn`.
7. **Host bookings aren't blocked.** `createByHost` still ignores stay rules, as it ignores
   `minNights` today. The host's quote shows the problems, and the web's booking sheet now
   displays them as a note. Today it shows none.
8. **The calendar on the public site** stops refusing short stays on its own. The server
   decides, and the quote already shows its problems and blocks "continue".
   - The calendar greys out days where check-in isn't allowed, so a guest doesn't pick a
     check-in that will be refused.
   - The exception is a day that could start a gap stay: the listing has gap nights on, and
     the night before is booked.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".**
   - No last-minute, early-bird or promo codes: those are slices 3 and 4.
   - No check-in days on the listing itself.
   - No mobile.
   - Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration, including the new database check;
   - the pure function that works out a stay's rules and problems: its signature, and how
     gap stays reach it;
   - how the date search (`getAvailableListings`) works once its `minNights` database filter
     moves into code, and which bookings it loads to find gaps;
   - what the availability endpoint returns, and how the calendar uses it;
   - **the existing tests you will edit and why.** Expect these:
     - the slice 1 "neither price nor percentage" test, in `seasons.spec.ts` and
       `seasons.test.ts`: a season with neither and no stay rule is still refused, but the
       message changes;
     - any public-site test that relies on the calendar refusing a short stay on its own.

     List anything else.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once: they share one database.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **Seasons (slice 1):**
  - `SeasonRule` with the check `season_rules_price_or_adjust_chk` (migration
    `20270123090000_listing_seasons`);
  - `stays/rules/seasons.ts` (`seasonCovers`, `applySeasonPrice`, `checkSeasons`);
  - `LISTING_PRICE_INCLUDE` and `listingPriceInput()` in `stays/rules/pricing.ts`;
  - `PUT /host/listings/:id/seasons` in `ListingsService.replaceSeasons()`;
  - on the web, `features/stays/seasons.ts` and `SeasonsSheet.tsx`.
- **Where stay lengths are checked today:**
  - `BookingsService.quote()` turns `minNights` and `maxNights` into `problems`. This serves
    both the host quote and the public quote (`PublicSiteService.quote()`);
  - `PublicSiteService.createBooking()` refuses them with `422` on `checkOut`;
  - `PublicSiteService.getAvailableListings()` filters on `minNights` and `maxNights` in the
    database query (about line 490);
  - `ListingsService` has `assertStayLengths()` for the listing's own minimum and maximum.
- **Bookings that hold dates:** `BLOCKING` in `stays/rules/status.ts` (`HELD`, `REQUESTED`,
  `CONFIRMED`, `CHECKED_IN`). Both kinds count, `STAY` and `BLOCK`, as in the overlap checks.
- **The public calendar:**
  - `PublicSiteService.getAvailability()`, `GET /public/sites/:slug/listings/:id/availability`,
    returns `{ unavailable: string[] }` for a window of up to 366 days;
  - `frontend/src/site/DatePicker.tsx`, whose `minNights` check ignores short stays (line
    ~80);
  - `site/booking.ts` (`isNightDisabled`, `rangeHasUnavailable`) and its tests;
  - `UnitPage.tsx` and `BookPage.tsx` show `quote.problems`, and `BookPage` won't continue
    while `quote.available` is false.
- **The host's booking sheet:** `features/stays/BookingSheet.tsx`. It reads
  `quoteQuery.data.quote` and never shows `problems`.

## What to build

### A. Data (migration `…_season_stay_rules`)

1. `SeasonRule` gains:
   - `minNights Int?`, 1–365;
   - `maxNights Int?`, 1–365;
   - `checkInDays Int[] @default([])`, each 0–6, no repeats.
2. Replace `season_rules_price_or_adjust_chk` with a check that:
   - `nightlyPrice` and `adjustBps` aren't both set;
   - **and** at least one of `nightlyPrice`, `adjustBps`, `minNights`, `maxNights`, or a
     non-empty `checkInDays` is set.
3. `Listing.fillGapNights Boolean @default(false)`, on the create and update DTOs and in the
   listing view. Changes are audited by the existing `listing.update`.

### B. Pure rules

1. **`checkSeasons`** (backend and web, same messages) also checks:
   - `minNights` and `maxNights` are whole numbers from 1 to 365;
   - the season's maximum isn't below its minimum, or below the listing's minimum when the
     season sets none. `checkSeasons` takes the listing's `minNights` for this. Field
     `items[i].maxNights`.
   - `checkInDays` are whole numbers from 0 to 6 with no repeats;
   - **"must change something":** a season with no price change and no stay rule is refused
     on `items[i]` with "Set a price change or a stay rule". Both price and percentage are
     still refused, as in slice 1.
2. **A new `stays/rules/stay-rules.ts`** (with `stay-rules.spec.ts`):
   - **`stayRulesFor(checkIn, listing, seasons)`** gives
     `{ minNights, maxNights, checkInDays, season: string | null }`, following decisions 1–2.
     `season` is the name of the season, when any rule came from one.
   - **`stayProblems(checkIn, checkOut, rules, { gap })`** gives
     `{ field: 'checkIn' | 'checkOut'; message: string }[]`, with the words in decision 6.
     When `gap` is true, the minimum and the check-in day are skipped.
   - **`isGapStay(checkIn, checkOut, bookings)`**: `bookings` is the unit's `{ checkIn,
     checkOut }` rows that hold dates. It's true when one checks out on `checkIn` and another
     checks in on `checkOut`. The caller passes `false` when `fillGapNights` is off.
3. **`quoteStay()`** names a season on a night's line only when that season changes the
   price.

### C. Using the rules

All three places use `stayRulesFor` and `stayProblems`. None of them checks `minNights` or
`maxNights` by hand any more.

1. **`BookingsService.quote()`** adds the problems to `problems`.
   - It loads the unit's bookings that hold dates, from the day before check-in to the day
     after check-out, so the overlap check and the gap check share one query.
2. **`PublicSiteService.createBooking()`** refuses the first problem with `422` on its field.
   - It works out the gap from the same kind of query, before the transaction.
   - The overlap constraint is still the final guard.
3. **`PublicSiteService.getAvailableListings()`:**
   - load the published listings with enough guests, with their seasons;
   - load their units' bookings that hold dates and touch the range, including those that
     end on check-in or start on check-out;
   - keep a listing when its dates are free and `stayProblems` is empty, gap included.
4. **`PublicSiteService.getAvailability()`** also returns:
   - `noCheckIn: string[]`: days in the window where check-in isn't allowed by check-in days;
   - `minNights: Record<string, number>`: only the days whose minimum differs from the
     listing's;
   - `fillGapNights: boolean`.

   The calendar uses `noCheckIn` and `fillGapNights`. `minNights` is there for a hint (E3).

### D. API

`PUT /host/listings/:id/seasons` items gain `minNights?`, `maxNights?` and `checkInDays?`,
checked for type only in the DTO, as in slice 1. The listing view's `seasons` carries them.

### E. Web

1. **`SeasonsSheet.tsx`:**
   - the price choice gains "No price change";
   - each season gets optional "Minimum nights" and "Maximum nights", and check-in day boxes
     (Mon–Sun, none ticked = any day);
   - the editor's summary line shows the rules ("min 5 nights, check-in Sat").
   - `seasons.ts` keeps its checks in step with the backend.
2. **The listing editor:** a "Let guests book gap nights" switch, with the hint: "A stay that
   exactly fills the gap between two bookings can be shorter than the minimum."
3. **The public calendar (`DatePicker.tsx`, `UnitPage.tsx`):**
   - drop the local `minNights` refusal;
   - grey out `noCheckIn` days as check-in days, unless `fillGapNights` is on and the night
     before is in `unavailable`;
   - once a check-in is chosen, show its minimum when `minNights` has it ("Minimum stay from
     20 Dec: 5 nights").

   Put the "can this day be a check-in?" logic in `site/booking.ts`, with tests.
4. **The host booking sheet:** show the quote's `problems` as a note under the quote: "This
   stay breaks the listing's rules: …". It doesn't block saving.

## Tests that must exist

**Unit**

1. **`stayRulesFor`:**
   - no season: the listing's rules, `season: null`;
   - a season with only `minNights` keeps the listing's maximum, and the reverse;
   - the check-in night decides: a stay starting the day before a season gets the listing's
     rules;
   - a season that wraps past the new year applies on `01-02`.
2. **`stayProblems`:**
   - each message in decision 6, word for word, including one, two and three check-in days;
   - a gap stay skips the minimum and the check-in day, but not the maximum.
3. **`isGapStay`:**
   - true for a stay that exactly fills a gap;
   - false when only one side is booked, or when either side is a day off.
4. **`checkSeasons`:** the new fields' ranges, a repeated day, a maximum below the season's
   minimum, a maximum below the listing's minimum, and "must change something". A season
   with only check-in days is allowed.
5. **`quoteStay`:** a season with only stay rules leaves the price and the labels as they
   were.
6. **Frontend:**
   - `seasons.test.ts`: the new checks, and the form to API shape and back;
   - `booking.test.ts`: the check-in day logic, including the gap exception.

**E2E** (new file `test/stays-season-rules.e2e-spec.ts`)

7. **Saving:**
   - seasons with stay rules save and read back;
   - a rules-only season saves;
   - `422` for a maximum below the minimum, `checkInDays: [7]`, and a season that changes
     nothing;
   - the database refuses a row that changes nothing, created directly through Prisma.
8. **Quotes:** with a season of minimum 5 nights and Saturday-only check-in:
   - a 3-night stay starting on a Friday in the season gets both problems, word for word, on
     the host quote and the public quote;
   - the same stay starting the day before the season gets neither.
9. **Public booking:**
   - the same stay is `422`, with the check-in day on `checkIn`;
   - a valid stay books.
10. **Gap nights:** with bookings on each side of a 2-night gap inside the season:
    - with `fillGapNights` off, booking the gap is `422`;
    - turned on, the gap books;
    - a 1-night stay at the start of the gap, which doesn't fill it, is still `422`.
11. **Date search:**
    - a listing whose season refuses the dates isn't in `getAvailableListings`, and appears
      for dates that pass;
    - the gap appears in the search when `fillGapNights` is on.
12. **Availability:** `noCheckIn` and `minNights` for a window across the season, and
    `fillGapNights`.
13. **Host bookings** still save inside a season that refuses them, and the host quote shows
    the problems.

## What the owner sees

- **Seasons can set stay rules,** such as "minimum 5 nights, check in Saturdays" over
  Christmas, with or without a price change.
- **Gap nights:** with the switch on, guests can book the short gaps between bookings that
  the minimum would otherwise leave empty.
- **Guests see why** some dates can't be booked, and can't pick a check-in day that isn't
  allowed.
- **Hosts can still book anything themselves,** and their quote warns them when a stay breaks
  the listing's rules.

## Legal / Compliance

- Nothing new.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **A booking that only touches the dates isn't a clash.**
   - The one query now loads bookings with `checkIn <= checkOut` and `checkOut >= checkIn`,
     so it includes bookings that end on the check-in day or start on the check-out day.
   - In `BookingsService.quote()`, as in the search, "Those dates were just taken" must use
     the strict test: `b.checkIn < checkOut && b.checkOut > checkIn`.
   - Otherwise every gap stay, and every back-to-back stay, would be reported as taken.
   - E2E test 10 also quotes the gap through the public quote and expects `available: true`
     with `fillGapNights` on.
   - Add an e2e check: a stay that starts on the day an existing booking checks out quotes as
     available, with gap nights off.
2. **Public queries stay unscoped and name the organisation.** In `createBooking()`,
   `getAvailableListings()` and `getAvailability()`, the new booking and season queries run
   inside `withoutOrgScope`, as the existing ones do, and filter on `orgId: site.orgId`.
3. **Every way of picking a check-in uses `canCheckInOn`.** In `DatePicker.tsx`, a check-in is
   set on the first click, and again when the guest clicks a day on or before the current
   check-in. Both paths must refuse a day that `canCheckInOn` refuses.
   - Test it in `booking.test.ts` through the same helper the picker calls.
4. **The listing's minimum is a required argument:** `checkSeasons(items, listingMinNights)`,
   in the backend and on the web, so no caller can forget it.
5. **The web types match what the API sends:** `Listing.fillGapNights` is required
   (`boolean`), as `seasons` was made required in slice 1.
6. **Check-in days are saved in order** (0–6 ascending), so `[6, 5]` reads back as `[5, 6]`.
   E2E test 7 checks it.

## Progress

### Built

- **Schema & migration:**
  - Added `fillGapNights Boolean @default(false)` on `Listing`, and `minNights Int?`, `maxNights Int?`, `checkInDays Int[] @default([])` on `SeasonRule` in `backend/prisma/schema.prisma`.
  - Created `backend/prisma/migrations/20270124090000_season_stay_rules/migration.sql` replacing `season_rules_price_or_adjust_chk` with `season_rules_effect_chk` (ensuring `nightlyPrice` and `adjustBps` aren't both set, and at least one price or stay rule is set), deployed to both `hodi_dev` and `hodi_test`, and regenerated Prisma Client.
- **Backend — pure rules & pricing:**
  - Created `backend/src/modules/stays/rules/stay-rules.ts` (`stayRulesFor`, `stayProblems` with exact Decision 6 wording and Monday-first weekday lists, and `isGapStay`).
  - Updated `backend/src/modules/stays/rules/seasons.ts`: `checkSeasons(items, listingMinNights)` with required second argument (Plan review change 4), validating `minNights` (1–365), `maxNights` (1–365 and `>=` season min else listing min), `checkInDays` (0–6 ints, no repeats), and `"Set a price change or a stay rule"`.
  - Updated `backend/src/modules/stays/rules/pricing.ts`: `quoteStay()` only applies and appends a season's name on a night line when the season changes the price.
- **Backend — API, quote, search & availability:**
  - Updated `backend/src/modules/stays/listings/listings.dto.ts` (`fillGapNights` on create/update DTOs; type-only `minNights`, `maxNights`, `checkInDays` on `SeasonRuleItemDto`) and `listings.service.ts` (persists/returns `fillGapNights`, passes `before.minNights` to `checkSeasons`, saves `checkInDays` sorted ascending per Plan review change 6, and returns stay rules in `toListingView().seasons`).
  - Updated `backend/src/modules/stays/bookings/bookings.service.ts` (`quote()`): replaced hand-rolled `minNights`/`maxNights` checks with `stayRulesFor` + `stayProblems`; single `BLOCKING` query with `checkIn <= checkOutDate && checkOut >= checkInDate` feeds both `isGapStay` and strict overlap check (`b.checkIn < checkOutDate && b.checkOut > checkInDate`, Plan review change 1).
  - Updated `backend/src/modules/stays/public/public-site.service.ts`:
    - `createBooking()` runs gap/stay-rule checks inside `withoutOrgScope` scoped by `orgId: site.orgId` (Plan review change 2) and refuses the first problem on its field (`checkIn` or `checkOut`).
    - `getAvailableListings()` moves `minNights`/`maxNights` filtering into code inside `withoutOrgScope` scoped by `orgId: site.orgId`, loading touching `BLOCKING` bookings (`lte`/`gte`) to evaluate overlaps and gap stays.
    - `getAvailability()` returns `{ unavailable, noCheckIn, minNights, fillGapNights }` inside `withoutOrgScope` scoped by `orgId: site.orgId`.
- **Frontend:**
  - Updated `frontend/src/features/stays/types.ts` (`SeasonRule` stay-rule fields; required `Listing.fillGapNights: boolean`, Plan review change 5).
  - Updated `frontend/src/features/stays/seasons.ts` (`checkSeasons(items, listingMinNights)` with required second argument, `'NONE'` price mode, stay-rule validation/conversion, `formatSeasonSummary` with stay rules) and `SeasonsSheet.tsx` ("No price change", optional min/max nights, Mon–Sun check-in checkboxes).
  - Updated `frontend/src/features/stays/ListingEditorPage.tsx` ("Let guests book gap nights" switch + hint) and `BookingSheet.tsx` (non-blocking rule-problem note under the host quote).
  - Updated `frontend/src/site/api.ts`, `booking.ts` (`prevDay`, `formatShortDay`, `canCheckInOn`, `pickDateClick` enforcing `canCheckInOn` on both check-in click paths per Plan review change 3), `DatePicker.tsx` (dropped local `minNights` refusal, greys out `noCheckIn` days except gap starts, shows `"Minimum stay from {day}: {n} nights"`), and `UnitPage.tsx`.
- **Tests:**
  - Backend unit: created `stay-rules.spec.ts` (tests 1–3), updated `seasons.spec.ts` (test 4 + `"Set a price change or a stay rule"` + required `listingMinNights`), appended rules-only test to `pricing.spec.ts` (test 5).
  - Frontend unit: updated `seasons.test.ts` (test 6a) and appended check-in / gap / `pickDateClick` tests to `booking.test.ts` (test 6b + Plan review change 3).
  - Backend E2E: created `backend/test/stays-season-rules.e2e-spec.ts` (tests 7–13, including `[6, 5]` -> `[5, 6]` per Plan review change 6, public quote of gap + touching booking check per Plan review change 1, and DB check constraint test).
  - Existing tests edited:
    - `backend/src/modules/stays/rules/seasons.spec.ts` & `frontend/src/features/stays/seasons.test.ts` (updated for required `listingMinNights` and new `"Set a price change or a stay rule"` message).
    - `backend/test/stays-public.e2e-spec.ts` line 314: updated the strict `toEqual({ unavailable: [...] })` assertion on `getAvailability` to include the new `noCheckIn: []`, `minNights: {}`, and `fillGapNights: false` fields.

### Not built / Notes

- Nothing omitted from the slice 2 brief or plan review changes.
- `hodi_app/` and `mobile/` were not touched.

### Verification

- **Backend:**
  - `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
  - `npm run lint` (`oxlint --type-aware --deny-warnings`) — passed (0 warnings, 0 errors across 599 files).
  - `npm run typecheck` — passed.
  - `npm test` — passed (**103 files, 576 tests**).
  - `npm run build` — passed.
  - `npm run test:e2e` (full suite) — passed (**85 files, 633 tests**, 0 failures).
- **Frontend:**
  - `npm run lint` (`oxlint --deny-warnings`) — passed (0 warnings, 0 errors across 508 files).
  - `npm run typecheck` — passed.
  - `npm test` (`TZ=Africa/Nairobi vitest run`) — passed (**97 files, 901 tests**).
  - `npm run build` — passed.

### Fixed after review (Claude)

- **No bugs found.** The build matches the brief and all six plan review changes. In
  particular, the strict overlap test is used in the quote, the booking and the search, so
  touching bookings aren't clashes.
- **Test gaps, closed:**
  - **A season's name only on the rules it set (decision 6).** If a season set only the
    minimum, a "maximum" problem from the listing could wrongly carry the season's name, and
    no test would notice. Unit tests now check both ways.
  - **Monday first.** Nothing checked that Sunday is listed last. A unit test now expects
    "Check-in is on Saturday or Sunday only (Weekends)".
  - **The gap switch in the quote.** With gap nights off, nothing quoted the gap. If the quote
    ignored the switch, it would wrongly call the gap available. The e2e test now quotes the
    gap with the switch off and expects both of the season's problems.
  - **The listing's minimum passed to `checkSeasons` by the API.** Only the unit tests covered
    this. The e2e test now saves a season whose maximum (1) is below the listing's minimum (2)
    and expects `422` on `items[0].maxNights`.
- **Mutation testing:** 37 mutants.

  | Area | Mutants | Result |
  | --- | --- | --- |
  | Stay rules, season checks and the quote (unit) | 16 | 13 killed; 3 survived (season name per rule ×2, Monday first), killed after the tests above |
  | Calendar and web checks | 7 | all killed, including both check-in paths in the picker and the gap exception |
  | API (e2e) | 14 | 12 killed; 2 survived (gap switch in the quote, the listing minimum argument), killed after the tests above |

  The e2e mutants covered:
  - the strict overlap in the quote and the search;
  - gap stays in the booking and the search;
  - the field of the booking's `422`;
  - `noCheckIn` and `minNights` from availability;
  - sorted check-in days;
  - saving `fillGapNights`;
  - season rules in the quote, the booking and the search.
- **Verification (2026-12-08):**
  - Before the test additions:
    - Backend: Prettier, tsc and lint OK; 576 unit tests; full e2e, 85 files and 633 tests,
      all passed.
    - Frontend: tsc and lint OK; 901 tests.
  - After the test additions: the stay-rules unit tests and the season-rules e2e file pass,
    with Prettier, tsc and lint clean.

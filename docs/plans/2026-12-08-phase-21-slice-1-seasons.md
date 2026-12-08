# Phase 21, slice 1: seasons

The first slice. Plan: `docs/plans/2026-12-08-phase-21-plan.md`.

**The feature:**

- A host gives a listing **seasons**: named date ranges that **repeat every year**, such as
  "High season" from 15 December to 5 January.
- A season changes the price of each night it covers, in one of two ways:
  - a **fixed nightly price**;
  - or the night's normal rate **up or down by a percentage**.
- For each night the price is:
  1. the **special price** for that date, if there is one (always wins, as today);
  2. otherwise the **weekday or weekend rate** (as today), changed by the **season** covering
     the night, if any.
- The quote names the season, or the special price's label, on the night's line, so the
  guest and the host see why a night costs what it does.

It also fixes the web's **special prices** sheet, which can't save today, and gives the three
quote callers one shared way to build the price input.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-08)

1. **A season is a first night and a last night, as month and day** (`MM-DD`), both included.
   - It repeats every year.
   - It can wrap past the new year: `12-15` to `01-05` covers 15 December to 5 January.
   - The same first and last night is a one-night season.
   - **29 February can't be a first or last night,** because it would disappear three years in
     four. A season across it (`02-20` to `03-05`) covers it in leap years.
2. **A season sets exactly one of:**
   - `nightlyPrice`: one price for every night in the season, weekend or not. A host who wants
     weekends to stay dearer uses a percentage.
   - `adjustBps`: a percentage of the night's weekday or weekend rate, in basis points like
     the existing discounts.
     - From −9,000 (−90%) to +30,000 (+300%), and never 0.
     - The result is rounded down to whole shillings, as the discounts are.
3. **Seasons on one listing can't overlap** (`422`), including across the new year, so at
   most one season covers a night.
4. **The 7+ and 28+ night discounts** apply to the nights after seasons and special prices,
   as they do now to the nights after special prices.
5. **Night line labels:**

   | The night's price comes from | Label |
   | --- | --- |
   | nothing special | `Night of 2026-12-24`, unchanged |
   | a season | `Night of 2026-12-24 (High season)` |
   | a special price with a label | `Night of 2026-12-24 (Christmas)` |
   | a special price without a label | `Night of 2026-12-24` |

   Bookings already made keep their frozen lines.
6. **Seasons are saved as a whole,** like special prices: `PUT /host/listings/:id/seasons`.
   - It needs `listings:update`.
   - It's audited as `listing.seasons`, with before and after.
   - Each listing can have at most 20 seasons.
7. **The listing's "from" price on the public site** stays the nightly price. The quote shows
   the real price for the dates chosen.
8. **The special prices fix:** the "to" date is the **last night**, as the API and the quote
   already treat it. The web sheet changes to match:
   - it sends `items`;
   - "To" is labelled "Last night";
   - its checks allow a one-night range;
   - ranges that share a night count as overlapping.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".**
   - No stay rules (min/max nights or check-in days per season), last-minute, early-bird or
     promo codes: those are slices 2–4.
   - No mobile.
   - Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration, including the check that a season
     sets exactly one of `nightlyPrice` and `adjustBps`;
   - how a night is matched to a season, including wrapping past the new year and 29 February;
   - how overlaps are found, including across the new year;
   - the shared price-input builder: its signature, and the three callers that will use it;
   - **the existing tests you will edit and why.** None is expected: with no seasons, every
     quote is the same as today. List any you need to change.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once: they share one database.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The quote:** `backend/src/modules/stays/rules/pricing.ts`.
  - `PriceInput`, `QuoteLine`, `nightsOf()` and `quoteStay()`.
  - The tests are in `pricing.spec.ts`. The phase 21 fields `monthlyDiscountBps`,
    `extraGuestFee` and `guestsIncluded` are optional in `PriceInput`, so the older tests
    didn't change. Do the same for `seasons`.
- **The three callers**, each building `PriceInput` from a listing by hand:
  - `BookingsService.quote()`, about line 143. It serves both the host's
    `POST /host/bookings/quote` and the public `POST /public/sites/:slug/listings/:id/quote`;
  - `BookingsService.createByHost()`, about line 305;
  - `PublicSiteService.createBooking()`, about line 650.

  Each loads `include: { specialPrices: { orderBy: { fromDate: 'asc' } } }`.
- **Special prices:**
  - `ListingsService.replaceSpecialPrices()`, the pattern to copy: check each item, sort,
    check overlaps, then delete and recreate in one transaction, and audit before and after;
  - `ReplaceSpecialPricesDto` and `SpecialPriceItemDto` in `listings.dto.ts`;
  - `toListingView()` and the `INCLUDE` in `listings.service.ts`;
  - `SpecialPrice` is in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
    `SeasonRule` must be added there too.
- **Money:** `parseWholeShillings()` for amounts; `toMinorInputString` on DTO amount fields.
- **The web** (`frontend/src/features/stays/`):
  - `ListingEditorPage.tsx`: the "Special date prices" row (about line 638) and its sheet;
  - `SpecialPricesSheet.tsx`;
  - `money.ts` (`fromMinor`, `toMinorString`);
  - `types.ts` (`Listing`, `SpecialPrice`);
  - the rules-file-plus-test pattern in `stays.test.ts`;
  - the listing editor enters the discounts as whole percents and sends basis points (about
    line 204).
- **E2E setup to copy:**
  - `test/stays-listings.e2e-spec.ts`: a host organisation, a listing, and the special prices
    `PUT`;
  - `test/stays-bookings.e2e-spec.ts`: host quotes and bookings;
  - `test/stays-public.e2e-spec.ts`: the public quote and booking with the guest's code.
- **Roles:** host organisations have Owner, Manager, Accountant and Caretaker. The Caretaker
  has `listings:view` but not `listings:update`.

## What to build

### A. Data

A `SeasonRule` model, migration `…_listing_seasons`:

| Field | Notes |
| --- | --- |
| `id`, `orgId`, `listingId` | `listingId` with `onDelete: Cascade`, like `SpecialPrice` |
| `name` | 1–60 characters after trimming |
| `fromDay` | `MM-DD`, the first night |
| `toDay` | `MM-DD`, the last night; earlier than `fromDay` means the season wraps past 31 December |
| `nightlyPrice` | `BigInt?`, whole shillings, more than 0 |
| `adjustBps` | `Int?`, −9,000 to 30,000, not 0 |
| `createdAt`, `updatedAt` | |

- Add a raw SQL `CHECK` that exactly one of `nightlyPrice` and `adjustBps` is set.
- Add `@@index([listingId])` and the relation `Listing.seasons`.
- Register `SeasonRule` in `ORG_SCOPED_MODELS`.

### B. Pure rules (new `stays/rules/seasons.ts`, with `seasons.spec.ts`)

1. `seasonCovers(season, night)`: `night` is `YYYY-MM-DD`. Compare its `MM-DD` with `fromDay`
   and `toDay`:
   - when `fromDay` ≤ `toDay`, the night is covered if its `MM-DD` is between them;
   - when they wrap, it's covered if its `MM-DD` is on or after `fromDay`, or on or before
     `toDay`.
2. `checkSeasons(items)` returns the first problem as `{ field, message }`, or nothing. The
   service turns that into `422`. It checks:
   - `fromDay` and `toDay` are real `MM-DD` days (`13-01` and `02-30` are refused) and aren't
     `02-29`;
   - the name is 1–60 characters;
   - exactly one of `nightlyPrice` and `adjustBps` is set;
   - `adjustBps` is in range and isn't 0;
   - there are at most 20 seasons;
   - no two seasons share a day, checked over all 366 `MM-DD` days so wrapping is covered.
     The message names both seasons: "High season and Christmas overlap".

### C. The quote (`rules/pricing.ts`)

1. Add `seasons?: { name: string; fromDay: string; toDay: string; nightlyPrice: bigint | null;
   adjustBps: number | null }[]` to `PriceInput`.
2. For each night:
   - **a special price** applies: use its rate. Add its label to the line if it has one.
   - **otherwise:**
     - take the weekday or weekend rate, as today;
     - if a season covers the night, apply it: `nightlyPrice` replaces the rate, and
       `adjustBps` gives `rate × (10,000 + adjustBps) ÷ 10,000`, rounded down to whole
       shillings (100 minor units);
     - name the season on the line.

   Labels follow decision 5. The special price's `label` must be added to the `special` input.
3. Nothing else in `quoteStay()` changes.
4. **One shared input builder.** Add `listingPriceInput(listing, guests)` and a matching
   Prisma `include`: special prices ordered by `fromDate`, seasons ordered by `fromDay`. All
   three callers use them instead of their own copies. The function is pure: it maps the
   loaded row to a `PriceInput`.

### D. API

1. `PUT /host/listings/:id/seasons` with `{ items: [{ name, fromDay, toDay, nightlyPrice?,
   adjustBps? }] }`:
   - it needs `listings:update`, and the organisation must be a host organisation;
   - it replaces every season in one transaction;
   - it's audited as `listing.seasons`, with before and after;
   - `{ items: [] }` clears them;
   - problems from `checkSeasons` are `422` on their field (`items[2].fromDay`, or `items` for
     overlaps and the count);
   - in the DTO, `nightlyPrice` uses `toMinorInputString` like special prices, and `adjustBps`
     is an integer.
2. **The listing view** (`toListingView`, so `GET /host/listings/:id` and the `PUT` replies)
   gets `seasons: [{ id, name, fromDay, toDay, nightlyPrice: string | null, adjustBps: number |
   null }]`, ordered by `fromDay`.

### E. Web

1. **Seasons in the listing editor:**
   - a "Seasons (n)" row under "Special date prices", with a one-line summary of each season
     and a "Manage seasons" button when the user can edit;
   - `SeasonsSheet.tsx`, modelled on `SpecialPricesSheet.tsx`. Each season has:
     - its name;
     - its first night and last night, each picked as a month and a day;
     - how it changes the price: "Fixed nightly price (KES)", "Increase by %" or "Decrease
       by %", and the value. Whole percents only: 1–300 up, 1–90 down. Send basis points.
2. **A tested rules file** (`seasons.ts` with `seasons.test.ts`):
   - the same checks as the backend, with the same messages, including overlaps across the
     new year;
   - turning the form into the API shape and back.
3. **Fix the special prices sheet:**
   - send `{ items }`;
   - label the end "Last night", with a hint: "The last night is included: for 20–26
     December, the guest checks out on the 27th.";
   - allow a one-night range (last night = first night);
   - count ranges that share a night as overlapping;
   - in the listing editor's summary line, show the range with "to" in place of the arrow.

   Move the sheet's checks and payload into a tested rules file (`specialPrices.ts`).

## Tests that must exist

**Unit**

1. **`seasonCovers`:**
   - an ordinary season covers its first night, middle and last night, and not the days
     either side;
   - `12-15` to `01-05` covers `12-31`, `01-01` and `01-05`, and not `12-14` or `01-06`;
   - a one-night season covers only that night;
   - `02-20` to `03-05` covers `2028-02-29`.
2. **`checkSeasons`:**
   - each refusal names its field:
     - `13-01`, `02-30` and `02-29` as a first or last night;
     - an empty name, and a 61-character name;
     - both `nightlyPrice` and `adjustBps`, and neither;
     - an `adjustBps` of 0, −9,001 and 30,001;
     - 21 seasons;
   - overlaps are refused: the same day; one season inside another; two seasons wrapping the
     new year; and a wrapping season against `01-01` to `01-03`;
   - touching seasons (`06-01` to `06-30`, then `07-01` to `07-31`) are allowed.
3. **The quote** (table tests in `pricing.spec.ts`):
   - with `seasons` missing or empty, the quote is the same as today's (the existing tests
     pass unchanged);
   - a fixed-price season replaces both the weekday and the weekend rate;
   - +20% and −15% seasons change the weekday and weekend rates;
   - rounding: 333,300 minor units +15% is 383,200, not 383,295;
   - a special price beats a season on the same night, and its label is on the line;
   - the labels match decision 5;
   - the 7+ night discount is worked out on the nights after the season.
4. **`listingPriceInput`** maps a listing row, including its special prices and seasons.
5. **Frontend:**
   - `seasons.test.ts`: the checks, wrap overlaps, percent to basis points and back, and the
     API shape;
   - `specialPrices.test.ts`: the payload is `{ items }`, a one-night range is allowed, and
     ranges that share a night overlap.

**E2E** (new file `test/stays-seasons.e2e-spec.ts`)

6. **Saving seasons:**
   - an Owner saves two seasons, one wrapping the new year;
   - `GET /host/listings/:id` shows them in `fromDay` order;
   - the audit log has `listing.seasons` with before and after;
   - `{ items: [] }` clears them;
   - a Caretaker gets `403`.
7. **Refusals:** `422` for an overlap across the new year, `02-29`, both price and percent,
   and 21 seasons.
8. **Quotes:** on a listing with a +20% season and a fixed-price season:
   - `POST /host/bookings/quote` shows the season names on the night lines, and the totals
     are right;
   - the public `POST /public/sites/:slug/listings/:id/quote` gives the same lines and total;
   - a special price on a night inside a season wins, and its label shows.
9. **Frozen lines:**
   - a booking made on the public site, and one made by the host, each keep the season's lines
     and total;
   - changing the seasons afterwards doesn't change either booking's `lines` or `total`.
10. **Special prices from the web's shape:** a `PUT` with `items`, holding a one-night range,
    saves. The existing overlap `422` still passes.

## What the owner sees

- **Seasons on each listing:** set a high season once, and it applies every year. It can be a
  fixed nightly price or a percentage up or down.
- **Special prices** still win for one-off dates, and **can now be saved from the web.**
- **Guests and hosts see why a night costs what it does:** the season or special price is
  named on each night of the quote.

## Legal / Compliance

- Nothing new. Prices are shown in full on the quote before the guest books, as today.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **The range checks live in `checkSeasons` only.**
   - The DTO checks types only: `name` is a string, `fromDay` and `toDay` are strings,
     `adjustBps` is an integer (`@IsInt()`), and `nightlyPrice` uses `toMinorInputString`.
   - Don't add `@Min`, `@Max`, `@Length` or `@ArrayMaxSize` for the season rules. If you do,
     some refusals come from class-validator with different messages from the web's.
   - `@ArrayMaxSize(100)`, like special prices, is fine as a guard against huge bodies.
2. **Names are saved trimmed.** `checkSeasons` checks the trimmed name, and `replaceSeasons`
   stores that trimmed name. E2E test 6 saves `"  High season  "` and reads back
   `"High season"`.
3. **Type the shared include.** Write `LISTING_PRICE_INCLUDE` with
   `satisfies Prisma.ListingInclude` (a type-only import), as `INCLUDE` in
   `listings.service.ts` does. Then a renamed relation fails to compile.
4. **The web types match what the API sends.**
   - `Listing.seasons` is required (`seasons: SeasonRule[]`), like `specialPrices`. Every
     listing reply carries it, because every read uses `INCLUDE`.
   - In `SpecialPricesSheet.tsx`, the `PUT` reply is the listing
     (`DataEnvelope<Listing>`), not `SpecialPrice[]`.
5. **Test the database check.** E2E test 7 also creates a `SeasonRule` directly through
   Prisma, with both `nightlyPrice` and `adjustBps` set, and expects it to fail.
   - This proves `season_rules_price_or_adjust_chk` exists in the migration, not only in the
     service.

## Progress

### Built

- **Schema & migration:**
  - Added `SeasonRule` (`id`, `orgId`, `listingId` with `onDelete: Cascade`, `name`, `fromDay`, `toDay`, `nightlyPrice BigInt?`, `adjustBps Int?`, `createdAt`, `updatedAt`, `@@index([listingId])`, `@@map("season_rules")`) and `Listing.seasons` in `backend/prisma/schema.prisma`.
  - Created `backend/prisma/migrations/20270123090000_listing_seasons/migration.sql` with `CONSTRAINT "season_rules_price_or_adjust_chk" CHECK (("nightlyPrice" IS NOT NULL) <> ("adjustBps" IS NOT NULL))`, deployed to both `hodi_dev` and `hodi_test`, and regenerated Prisma Client.
  - Registered `'SeasonRule'` in `ORG_SCOPED_MODELS` (`backend/src/prisma/org-scope.extension.ts`).
- **Backend — pure rules & pricing:**
  - Created `backend/src/modules/stays/rules/seasons.ts` (`seasonCovers`, `applySeasonPrice`, `checkSeasons` checking count ≤ 20, trimmed name 1–60 chars, valid `MM-DD` excluding `02-29`, exclusive `nightlyPrice`/`adjustBps`, `adjustBps` in `[-9000, 30000] \ {0}`, and overlaps across all 366 calendar days including across New Year).
  - Updated `backend/src/modules/stays/rules/pricing.ts`: added `label?: string | null` on `PriceInput['special']`, optional `seasons?: SeasonPriceRule[]` on `PriceInput`, night line labels per Decision 5, `LISTING_PRICE_INCLUDE satisfies Prisma.ListingInclude` (Plan review change 3), and pure `listingPriceInput(listing, guests)`.
- **Backend — API & quote callers:**
  - Added type-only `SeasonRuleItemDto` and `ReplaceSeasonsDto` (`@ArrayMaxSize(100)` body guard; all range checks in `checkSeasons`, Plan review change 1) to `backend/src/modules/stays/listings/listings.dto.ts`.
  - Updated `backend/src/modules/stays/listings/listings.service.ts` (`INCLUDE` + `toListingView()` include `seasons` ordered by `fromDay`, and added `replaceSeasons` saving trimmed names per Plan review change 2, auditing `listing.seasons` with before/after) and `listings.controller.ts` (`PUT /host/listings/:id/seasons` with `listings:update`).
  - Switched all three quote callers (`BookingsService.quote`, `BookingsService.createByHost`, `PublicSiteService.createBooking`) to `LISTING_PRICE_INCLUDE` and `listingPriceInput(listing, guests)`.
- **Frontend:**
  - Updated `frontend/src/features/stays/types.ts` with `SeasonRule` and required `Listing.seasons: SeasonRule[]` (Plan review change 4).
  - Created `frontend/src/features/stays/seasons.ts` and `SeasonsSheet.tsx` (name, month/day pickers, Fixed nightly price / Increase by % / Decrease by %, whole percents 1–300 up / 1–90 down ↔ `adjustBps`).
  - Created `frontend/src/features/stays/specialPrices.ts` and fixed `SpecialPricesSheet.tsx` to send `{ items }`, type the `PUT` reply as `DataEnvelope<Listing>` (Plan review change 4), label the end date "Last night" with the inclusive-night hint, allow one-night ranges, and treat shared nights as overlapping.
  - Updated `frontend/src/features/stays/ListingEditorPage.tsx` to use `to` in the special-prices summary line and added the "Seasons (n)" row with one-line summaries and "Manage seasons".
- **Tests:**
  - Backend unit: `backend/src/modules/stays/rules/seasons.spec.ts` (unit tests 1 & 2) and appended unit tests 3 & 4 to `backend/src/modules/stays/rules/pricing.spec.ts`.
  - Frontend unit: `frontend/src/features/stays/seasons.test.ts` and `frontend/src/features/stays/specialPrices.test.ts` (unit test 5).
  - Backend E2E: `backend/test/stays-seasons.e2e-spec.ts` (tests 6–10, including trimmed name `"  High season  "` -> `"High season"` per Plan review change 2, and direct Prisma `seasonRule.create` with both `nightlyPrice` and `adjustBps` failing the DB check constraint per Plan review change 5).
  - No existing tests were modified.

### Not built / Notes

- Nothing omitted from the slice 1 brief or plan review changes.
- `hodi_app/` and `mobile/` were not touched.

### Verification

- **Backend:**
  - `npx prettier --check "src/**/*.ts" "test/**/*.ts"` — passed.
  - `npm run lint` (`oxlint --type-aware --deny-warnings`) — passed (0 warnings, 0 errors across 596 files).
  - `npm run typecheck` — passed.
  - `npm test` — passed (**102 files, 566 tests**).
  - `npm run build` — passed.
  - `npm run test:e2e` (full suite) — passed (**84 files, 630 tests**, 0 failures).
- **Frontend:**
  - `npm run lint` (`oxlint --deny-warnings`) — passed (0 warnings, 0 errors across 508 files).
  - `npm run typecheck` — passed.
  - `npm test` (`TZ=Africa/Nairobi vitest run`) — passed (**97 files, 899 tests**).
  - `npm run build` — passed.

### Fixed after review (Claude)

- **No bugs found.** The build matches the brief and all five plan review changes.
- **Two test gaps, closed in the backend and on the web:**
  - **29 February:** nothing checked the message for a 29 February first or last night.
    Without the special case, `02-29` is still refused by the "days in February" check, but
    with the general message. The tests now check the message: "29 February cannot be a
    season start or end date".
  - **Whole shillings:** nothing tested that `checkSeasons` refuses a price in cents. The API
    refuses it earlier, in `parseWholeShillings`, but the pure check must stand on its own.
    A test now checks it.
- **Mutation testing:** 32 mutants, plus 1 more after the fix.

  | Area | Mutants | Result |
  | --- | --- | --- |
  | Season rules and quote (unit) | 18 | 16 killed; 2 survived (29 February message, whole shillings), killed after the tests above |
  | Web checks | 5 | 4 killed; 1 survived (29 February message), killed after the test above |
  | API and callers (e2e) | 9 | 8 killed; 1 equivalent |
  | Web whole-shilling check | 1, added after the fix | killed |

  - The **e2e** mutants covered trimming, delete-then-recreate, the audit action, the
    permission, the season-stripped input in each of the three quote callers, and skipping
    `checkSeasons`.
  - The **equivalent** one: removing `SeasonRule` from `ORG_SCOPED_MODELS` changes nothing
    today. Every season is read and written through a listing that is already org-scoped, and
    `orgId` is set explicitly. It stays registered, by convention.
- **Left as is (noted):** two `PUT .../seasons` calls on one listing at the same moment could
  both delete and then both insert, leaving overlapping seasons. Special prices have always
  worked this way. The quote then uses the first season by `fromDay`. Locking the listing row
  would fix both; worth doing if a host ever reports it.
- **Verification (2026-12-08):**
  - Backend: Prettier, tsc and lint OK; 566 unit tests; full e2e, 84 files and 630 tests,
    all passed.
  - Frontend: tsc and lint OK; 899 tests.
  - After the test additions, the season unit tests and web tests pass, with tsc and lint
    clean.

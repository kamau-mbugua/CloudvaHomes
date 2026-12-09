# Phase 21, slice 3: last-minute and early-bird prices

The third slice. Plan: `docs/plans/2026-12-08-phase-21-plan.md`. Slices 1 (seasons) and 2
(stay rules per season) are built:

- `docs/plans/2026-12-08-phase-21-slice-1-seasons.md`;
- `docs/plans/2026-12-08-phase-21-slice-2-season-stay-rules.md`.

**The feature:**

- A host can change a listing's price by **how far ahead the guest books**:
  - **last-minute:** check-in is N days away or fewer, such as "−15% within 3 days";
  - **early-bird:** check-in is M days away or more, such as "−10% from 60 days ahead".
- Each is a percentage up or down. **Both are off by default.**
- It applies to every quote: the public site and the host's own bookings. It shows on the
  quote as its own line.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-08)

1. **"Today" is the Nairobi day when the quote is made.**
   - **Lead days** are the whole days from today to check-in: a check-in today is 0 days
     away, tomorrow is 1.
   - The caller works out today with the helper its file already uses:
     - `nairobiToday()` from `bookings/booking-view.ts` in `bookings.service.ts`;
     - `todayInNairobi()` from `billing/billing-math.ts` in `public-site.service.ts`.

     `quoteStay()` stays pure: today is one of its inputs.
2. **When each applies:**
   - **last-minute** when `0 ≤ lead ≤ lastMinuteDays`;
   - **early-bird** when `lead ≥ earlyBirdDays`;
   - **neither** when check-in is before today. That is a host recording a past stay; the
     public site's handling of past dates isn't changed here.
   - They can never both apply: `earlyBirdDays` must be greater than `lastMinuteDays` when
     both are set.
3. **Ranges.** Each one is off when its two fields are null, and on when both are set. Never
   only one of the two.

   | Field | Range |
   | --- | --- |
   | `lastMinuteDays` | 0 to 30. 0 means same-day check-in only |
   | `earlyBirdDays` | 1 to 365 |
   | `lastMinuteBps`, `earlyBirdBps` | −9000 to 30000, never 0. The same range as a season's `adjustBps`; reuse `MIN_SEASON_ADJUST_BPS` and `MAX_SEASON_ADJUST_BPS` |
4. **Where it sits in the order** (plan decision 2):
   - after the length-of-stay discount;
   - before extra guests and cleaning.

   **The base** is the nights' subtotal minus the length-of-stay discount. The amount is
   `base × bps / 10000`, rounded **toward zero** to whole shillings (100 minor units),
   whether it goes up or down.
   - With BigInt that is `(base * BigInt(bps) / 10000n / 100n) * 100n`.
   - When the amount rounds to 0, there's no line.
5. **New line kinds:** `LAST_MINUTE` and `EARLY_BIRD` (plan decision 3).
   - The labels are:
     - `Last-minute discount (15%)`;
     - `Last-minute increase (20%)`;
     - `Early-bird discount (10%)`;
     - `Early-bird increase (5%)`.
   - The percentage is `|bps| / 100`, with no trailing zeros: 1250 → `12.5%`, 1000 → `10%`.
   - The amount is negative for a discount.
   - The stay reports need no change: like `DISCOUNT`, these lines are part of the room
     price that `nightAllocationsForStay` spreads over the nights.
6. **Old bookings keep their lines** (plan decision 4). Each booking works out its own price
   when it's made, as today:
   - `createBooking()` and `createByHost()` quote again with their own "today";
   - the host's own total still goes on top, as an `ADJUSTMENT` line.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".**
   - No promo codes: that's slice 4.
   - No last-minute or early-bird on seasons.
   - No hint on the public unit page.
   - Nothing in the listings CSV import.
   - No mobile.
   - Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration, including its database check;
   - the pure functions and their signatures, and how `today` gets from each of the three
     callers into `quoteStay()`;
   - how an update that sets only one of a pair (say only `lastMinuteBps`) is checked
     against the listing's saved values;
   - **the existing tests you will edit and why.** Expect these:
     - the `listingPriceInput` test in `pricing.spec.ts`, for the new fields and argument;
     - any listing-view test that compares the whole listing with `toEqual`.

     List anything else.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once: they share one database.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The quote:** `quoteStay()` and `listingPriceInput()` in `stays/rules/pricing.ts`. The
  length-of-stay discount there already rounds down to whole shillings.
- **The three callers,** each `quoteStay(checkIn, checkOut, listingPriceInput(listing, guests))`:
  - `BookingsService.quote()`, about line 186. It serves the host quote and, through
    `PublicSiteService.quote()`, the public quote;
  - `BookingsService.createByHost()`, about line 328;
  - `PublicSiteService.createBooking()`, about line 752.
- **Season percentage limits:** `MIN_SEASON_ADJUST_BPS` and `MAX_SEASON_ADJUST_BPS` in
  `stays/rules/seasons.ts`.
- **Listing price fields:**
  - the DTOs in `listings/listings.dto.ts` (`weeklyDiscountBps` and `monthlyDiscountBps`,
    about lines 158–175 and 350–366);
  - `ListingsService` create (about line 344), update (about line 444), and the view (about
    line 131).
- **The web:**
  - the listing editor's price fields, `ListingEditorPage.tsx` around line 425 (7+ and 28+
    night discounts as whole %);
  - the line kinds in `features/stays/types.ts` line 172;
  - quote lines are shown by label in `BookingSheet.tsx` and `site/UnitPage.tsx`, so new
    kinds show with no change there.
- **Report math:** `stays/rules/report-math.ts` takes out only `CLEANING` and `ADJUSTMENT`
  lines. It stays as it is.

## What to build

### A. Data (migration `…_listing_booking_time`)

1. `Listing` gains `lastMinuteDays Int?`, `lastMinuteBps Int?`, `earlyBirdDays Int?` and
   `earlyBirdBps Int?`.
2. A check `listings_booking_time_chk`:
   - each pair is both null or both set;
   - the ranges in decision 3, with neither percentage 0;
   - `earlyBirdDays > lastMinuteDays` when both are set.

### B. Pure rules

1. **A new `stays/rules/booking-time.ts`** (with `booking-time.spec.ts`):
   - **`leadDays(today, checkIn)`:** whole days, and negative when check-in is before today.
   - **`bookingTimeRule(lead, listing)`:** returns `{ kind: 'LAST_MINUTE' | 'EARLY_BIRD';
     bps: number } | null`, following decision 2.
   - **`checkBookingTime(values)`:** takes the four fields as they will be saved, and returns
     `{ field, message }[]`:
     - `Set both the days and the percentage`, on the field that's missing;
     - each range, on its field;
     - `Early-bird must start after the last-minute days`, on `earlyBirdDays`;
     - `The change can't be 0%`, on the `…Bps` field.
2. **`PriceInput`** gains `today?: string` and the four fields.
   - **`listingPriceInput(listing, today, guests?)`** makes `today` a required argument, so no
     caller can forget it.
   - `ListingForPrice` gains the four fields.
3. **`quoteStay()`**, when `today` is given and a rule applies, adds the line from decisions
   4 and 5. It adds it after the `DISCOUNT` line and before `EXTRA_GUESTS`, and includes it
   in `total`.
   - With no `today`, there is no line, so existing table tests stay as they are.

### C. API

1. The create and update listing DTOs gain the four fields: nullable whole numbers, checked
   for type only, as `weeklyDiscountBps` is.
2. **`ListingsService` create and update** run `checkBookingTime` on the values as they will
   be saved, and refuse `422` on the field.
   - For an update, these are the DTO's fields **merged over the saved listing**. Sending
     only `lastMinuteBps` is checked with the saved `lastMinuteDays`.
   - Sending both of a pair as `null` turns it off.
   - Changes are audited by the existing `listing.update`.
3. **The listing view** carries the four fields.
4. **The three callers** pass today (decision 1) into `listingPriceInput`.

### D. Web

1. **The listing editor**, under the 28+ night discount, gets two rows:
   - **"Last-minute":**
     - "Days before check-in (or fewer)", 0–30;
     - "Price change (%)", a signed whole number such as −15.
   - **"Early-bird":**
     - "Days before check-in (or more)", 1–365;
     - "Price change (%)".
   - Both empty means off. The hint reads: "Changes the price by how far ahead the guest
     books. Leave empty for no change."
2. **A new `features/stays/bookingTime.ts`** (with `bookingTime.test.ts`):
   - the same `checkBookingTime` checks and messages as the backend, run before saving;
   - the form-to-API mapping: whole % × 100 = bps, empty = `null`.
3. **`types.ts`:** the four fields on `Listing`, as required `number | null`, and the two new
   line kinds.

## Tests that must exist

**Unit**

1. **`leadDays`:** today is 0, tomorrow is 1, yesterday is −1, and across a month and a year
   end.
2. **`bookingTimeRule`:**
   - last-minute at `lead = lastMinuteDays` (applies) and one day more (doesn't);
   - `lastMinuteDays: 0` applies on lead 0 only;
   - early-bird at `lead = earlyBirdDays` (applies) and one day less (doesn't);
   - a negative lead gives `null`;
   - both off gives `null`.
3. **`checkBookingTime`:** each message on its field: only one of a pair, each range edge
   (in and out), 0%, and early-bird not after last-minute.
4. **`quoteStay`:**
   - a last-minute discount after a 7+ nights discount: the base is the subtotal minus that
     discount, and the order is `NIGHT…`, `DISCOUNT`, `LAST_MINUTE`, `EXTRA_GUESTS`,
     `CLEANING`;
   - an early-bird increase, rounded toward zero: pick numbers where the raw amount has a
     fraction of a shilling;
   - a discount that also rounds toward zero, not away;
   - each of the four labels word for word, including `12.5%`;
   - no line when the amount rounds to 0;
   - no line with no `today`, or with a check-in before today.
5. **`listingPriceInput`:** maps the four fields and `today`.
6. **Frontend `bookingTime.test.ts`:** the checks with the backend's messages, and the form
   to API shape and back (−15 ↔ −1500, empty ↔ `null`).

**E2E** (new file `test/stays-booking-time.e2e-spec.ts`)

Work out dates from the real Nairobi today, `nairobiToday()`, and keep every stay well away
from a boundary: for example last-minute 3 days with check-ins at today+1 and today+10, and
early-bird 60 days with check-ins at today+90 and today+30. That way a run that crosses
midnight can't flip a result. The exact boundaries are covered by the unit tests. Give the
test listing no weekend price and no seasons, so the amounts don't depend on the weekday.

7. **Saving:**
   - the four fields save and read back on the listing view;
   - `422` on the field for: only one of a pair, `lastMinuteDays: 31`, a `0` percentage, and
     early-bird days not after last-minute days;
   - an update sending only `lastMinuteBps` is checked against the saved days (it saves when
     they are set, and is `422` on `lastMinuteDays` when they aren't);
   - sending a pair as `null` turns it off;
   - the database refuses a half-set pair created directly through Prisma.
8. **Quotes:**
   - with last-minute −15% and early-bird −10%: a check-in at today+1 has the
     `LAST_MINUTE` line with the right amount, on both the host quote and the public quote;
   - a check-in at today+90 has `EARLY_BIRD`;
   - today+10 and today+30 have neither.
9. **Bookings keep the line:**
   - a public booking at today+1 saves the `LAST_MINUTE` line in `Booking.lines`, and its
     total matches the quote;
   - a host booking does the same, and a host total adds the `ADJUSTMENT` on top.
10. **Off by default:** a listing created without the fields quotes as before, with no new
    line.

## What the owner sees

- **Each listing can have a last-minute price and an early-bird price,** each a percentage
  up or down, based on how many days before check-in the guest books.
- **Guests and hosts see it as its own line on the quote,** such as "Last-minute discount
  (15%)".
- **Bookings already made keep their price.**

## Legal / Compliance

- Nothing new. The quote shows every line before the guest pays.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **0 days is a real value, not "off".** `lastMinuteDays: 0` means same-day check-in.
   - Every check tests for `null`, never truthiness:
     - in `checkBookingTime` and `bookingTimeRule`;
     - in `quoteStay()`;
     - in the web mapping.
   - **In the listing editor,** the day fields are strings, as `guestsIncluded` is: `""` is
     `null` and `"0"` is `0`.
     - Don't copy the discount fields' `pct > 0 ? pct * 100 : null` pattern: it would turn
       0 days into "off".
   - **Tests:**
     - `checkBookingTime` accepts `{ lastMinuteDays: 0, lastMinuteBps: -1500 }`;
     - on the web, `"0"` maps to `0` and back;
     - the e2e saves `lastMinuteDays: 0` and reads back `0`, not `null`.
2. **The DTO checks type only:** nullable `@IsInt()`, with no `@Min` or `@Max`. The ranges
   come back from `checkBookingTime` in the brief's words, on the right field.
   - Use the `@ValidateIf((_, v) => v !== null)` pattern that `weeklyDiscountBps` uses.
3. **Opening and saving a listing must not change its percentages.** The API takes any
   basis points in range, so a listing can hold `1250` (12.5%).
   - The editor shows `bps / 100` exactly (`"12.5"`), and the input allows decimals.
   - The mapping is `Math.round(Number(pct) * 100)`, so `1250 → "12.5" → 1250`.
   - Add that round trip to `bookingTime.test.ts`, with `-1500 ↔ "-15"`.

## Progress

**Built**
- **Schema & migration:** Added `lastMinuteDays`, `lastMinuteBps`, `earlyBirdDays`, and `earlyBirdBps` (nullable `Int`) to `Listing` in `backend/prisma/schema.prisma`, with migration `backend/prisma/migrations/20270125090000_listing_booking_time/migration.sql` adding `listings_booking_time_chk` (paired nulls, 0–30 / 1–365 day bounds, −9000..30000 non-zero bps, and `earlyBirdDays > lastMinuteDays` when both set). Applied to `hodi_dev` and `hodi_test` and regenerated Prisma Client.
- **Backend pure rules & pricing:**
  - Added `backend/src/modules/stays/rules/booking-time.ts` (`leadDays`, `bookingTimeRule`, `bookingTimeLabel`, `checkBookingTime`) testing for `null`/`undefined` (never truthiness) so `lastMinuteDays: 0` works as same-day check-in.
  - Updated `backend/src/modules/stays/rules/pricing.ts`: added `'LAST_MINUTE' | 'EARLY_BIRD'` to `QuoteLine['kind']`, added `today` and the four fields to `PriceInput` and `ListingForPrice`, made `today` a required parameter of `listingPriceInput(listing, today, guests?)`, and added the booking-time line in `quoteStay()` after `DISCOUNT` and before `EXTRA_GUESTS`, rounding toward zero to whole shillings and omitting the line when `0n`.
- **Backend API & callers:**
  - Added type-only nullable `@IsInt()` fields (`@ValidateIf((_, v) => v !== null)`, no `@Min`/`@Max`) to `CreateListingDto` and `UpdateListingDto` in `backend/src/modules/stays/listings/listings.dto.ts`.
  - Updated `ListingsService` (`create`, `update` merging DTO over saved listing before `checkBookingTime`, and `toListingView`) in `backend/src/modules/stays/listings/listings.service.ts`.
  - Updated `BookingsService.quote()`, `BookingsService.createByHost()` (`nairobiToday()`), and `PublicSiteService.createBooking()` (`todayInNairobi()`) to pass Nairobi today into `listingPriceInput`.
- **Frontend:**
  - Updated `frontend/src/features/stays/types.ts` with required `number | null` booking-time fields on `Listing` and `'LAST_MINUTE' | 'EARLY_BIRD'` on `QuoteLine['kind']`.
  - Added `frontend/src/features/stays/bookingTime.ts` (`bookingTimeToDraft`, `checkBookingTime`, `parseBookingTimeForm`) keeping day/percent inputs as strings (`""` ↔ `null`, `"0"` ↔ `0`) and preserving decimal percentages (`1250` ↔ `"12.5"` via `Math.round(Number(pct) * 100)`).
  - Updated `frontend/src/features/stays/ListingEditorPage.tsx` with the Last-minute and Early-bird rows and hint under the 28+ night discount.
- **Tests:**
  - Added `backend/src/modules/stays/rules/booking-time.spec.ts` (unit tests 1–3, including `lastMinuteDays: 0`).
  - Updated `backend/src/modules/stays/rules/pricing.spec.ts` (unit tests 4–5 and updated the existing `listingPriceInput` test for the required `today` parameter and four fields).
  - Added `frontend/src/features/stays/bookingTime.test.ts` (unit test 6, including `"0"` ↔ `0`, `1250` ↔ `"12.5"`, `-1500` ↔ `"-15"`, and backend error messages).
  - Added `backend/test/stays-booking-time.e2e-spec.ts` (E2E tests 7–10, including saving/reading back `lastMinuteDays: 0`, partial updates, clearing with `null`, and the direct Prisma `listings_booking_time_chk` failure).

**Not built / done differently**
- Everything in the brief and plan review changes was built as specified. Nothing outside the slice was added.

**Checks run**
- `cd backend && npm run format && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 104 unit test files, 594 tests passed).
- `cd backend && npm run test:e2e`: passed (full suite — 86 E2E test files, 637 tests passed).
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 98 unit test files passed).

### Fixed after review (Claude)

- **The review found no bugs.** The build matches the brief and the three plan review
  changes:
  - 0 days is tested for `null` everywhere;
  - the DTO checks type only;
  - the editor shows and sends decimal percentages exactly.
- **Mutation testing:**
  - 36 mutants: the rules, the quote, the listing service, the three callers and the web
    helper;
  - 31 were killed by the tests as built;
  - two were badly made by my script (a literal `\n` in the replacement), so they proved
    nothing. Remade, both are killed;
  - after the fixes below, all 36 are killed.
- **Three gaps survived. Each is now closed by a test that fails before the fix:**
  1. **Creating a listing wasn't tested.** Taking out `checkBookingTime` in `create()` passed
     every test, because only updates were tried.
     - The new e2e test `7b` creates a listing with `lastMinuteDays: 31` and expects `422`
       with the brief's message on `lastMinuteDays`. Without the check, the database check
       turns it into a `500`.
     - It also creates a listing with `0 / -1250 / 45 / 500` and reads all four values back.
  2. **The web form's decimal round trip** was tested only for early-bird. A last-minute
     percentage rounded to a whole number passed. Now `-1250 ↔ "-12.5"` is tested too.
  3. **The web refusal of a 0% early-bird** wasn't tested. Now it is.
- **One assertion tightened:** the direct Prisma insert in e2e test 7 now expects the error
  to name `listings_booking_time_chk`, so another failure can't pass for it.
- **Not changed:** a quote made just before midnight in Nairobi and a booking made just after
  it can differ by a day of lead time. The booking keeps its own quote, as decision 6 says.

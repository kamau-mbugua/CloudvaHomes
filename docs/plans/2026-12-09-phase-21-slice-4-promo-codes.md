# Phase 21, slice 4: promo codes

The last slice of Phase 21. Plan: `docs/plans/2026-12-08-phase-21-plan.md`. Slices 1–3 are
built:

- `docs/plans/2026-12-08-phase-21-slice-1-seasons.md`;
- `docs/plans/2026-12-08-phase-21-slice-2-season-stay-rules.md`;
- `docs/plans/2026-12-08-phase-21-slice-3-last-minute-early-bird.md`.

**The feature:**

- A host makes **promo codes**, such as `KARIBU10`. Each gives a percentage or a fixed
  amount off, and can have:
  - dates it can be used on;
  - a minimum number of nights;
  - a maximum number of uses;
  - one listing, or all of the organisation's listings.
- A guest enters the code when booking on the **public site**. The quote shows it as its own
  line, or says why it doesn't apply.
- **Each use is a `PromoRedemption`.** The maximum can't be exceeded, even when two guests
  book at once. A booking that is cancelled, declined or expires frees its use.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

1. **A code belongs to an organisation** (plan decision 1).
   - It is saved in capitals and matched without regard to case: ` karibu10 ` finds
     `KARIBU10`.
   - It is 3 to 20 characters, using letters, digits and `-`.
   - It is unique in the organisation: `@@unique([orgId, code])`, and a repeat gets `409`
     "That code already exists".
2. **What it gives:**
   - `PERCENT`: `percentBps` 100 to 9000 (1% to 90%);
   - or `AMOUNT`: `amountOff`, whole shillings, more than 0.

   Never both. A database check backs this up.
3. **What it's taken off:** the **room price**. That is the nights, less the length-of-stay
   discount, plus or minus last-minute or early-bird, plus extra guests. **Cleaning is never
   discounted.**
   - A percentage is rounded toward zero to whole shillings, as in slice 3.
   - A fixed amount is capped at the room price, so the total never drops below the cleaning
     fee.
   - **It is the last step** (plan decision 2): a `PROMO` line after `CLEANING`, with a
     negative amount, and no line when the amount is 0.
   - Labels: `Promo code KARIBU10 (10%)`, or `Promo code KARIBU` for a fixed amount. The
     percentage is written as in slice 3, with no trailing zeros.
4. **Valid dates are the days the code can be used,** not the stay dates.
   - `validFrom` and `validTo` are optional dates, both inclusive. `validTo` can't be before
     `validFrom`.
   - They are compared with the Nairobi day of the quote or booking (`todayInNairobi()`), as
     in slice 3.
5. **When a code doesn't apply,** the first problem in this order is given:

   | Check | Message |
   | --- | --- |
   | No such code in the organisation, paused, or for another listing | `This code isn't valid` |
   | Today is before `validFrom` | `This code isn't valid yet` |
   | Today is after `validTo` | `This code has expired` |
   | Fewer nights than `minNights` | `This code needs a stay of at least 3 nights` (always plural; `minNights` is 2 or more) |
   | Uses in hand ≥ `maxUses` | `This code has been used up` |

   - **The quote prices the stay without the code** and returns the message. The stay is
     still available.
   - **A booking with a code that doesn't apply** is refused with `422` on `promoCode`, with
     the same message. The guest never pays a price they weren't shown.
6. **A use is "in hand"** when its booking's status is anything but `CANCELLED`, `DECLINED`
   or `EXPIRED`.
   - Freeing a use needs no extra code: cancelling, declining and the expiry job all change
     the status, and the count follows.
   - A `NO_SHOW` or `COMPLETED` booking keeps its use.
   - **Edge, accepted:** a hold that expired and is then paid is confirmed again
     (`stay-payments.service.ts`, `expiredHoldPaid`). Its use comes back with it, even if
     that takes the code past its maximum. The guest has paid; we honour it. Note it in
     Progress; don't build around it.
7. **The maximum holds when two guests book at once.** Inside the booking's transaction:
   1. lock the code's row (`SELECT … FOR UPDATE`, as `applicants.service.ts` does);
   2. count the uses in hand;
   3. refuse with `422` if the maximum is reached. This rolls the booking back;
   4. insert the `PromoRedemption`.
8. **Only the public site takes codes.** The host's own quote and `createByHost` don't. The
   host can already set their own total. Codes are applied only on the guest's booking page
   (`BookPage`), not on the unit page.
9. **Managing codes:**
   - `listings:view` to see them, `listings:update` to add, edit, pause or delete. No new
     permission: that would mean changing every organisation's roles.
   - A code that has been used can't be deleted (`409` "This code has been used. Pause it
     instead"). One never used can be.
   - Editing a used code is allowed. Its bookings keep the lines they were made with (plan
     decision 4).
   - Audited as `promo_code.create`, `promo_code.update` and `promo_code.delete`.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".**
   - No codes on host bookings.
   - No codes limited to stay dates.
   - No CSV import or export of codes.
   - No promo reports.
   - No mobile.
   - Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration, with its checks, indexes,
     `onDelete` rules, and the two models added to `ORG_SCOPED_MODELS`;
   - the pure functions and their signatures, and how a code gets from the public quote and
     the public booking into `quoteStay()`;
   - the booking transaction step by step, showing where the lock, the count and the insert
     go;
   - **the existing tests you will edit and why.** Expect at least any public-quote test
     that compares the whole response with `toEqual`, since the response gains `promo`.
     List anything else.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once: they share one database.
6. Finish by filling in the **Progress** section at the bottom of this file.
7. Don't touch `hodi_app/` or `mobile/`. Customer-facing text says KodiHQ.

## What already exists (read it first; extend it, don't rebuild it)

- **The quote:**
  - `quoteStay()` and `listingPriceInput()` in `stays/rules/pricing.ts`;
  - slice 3's `stays/rules/booking-time.ts` for the label's percentage format and the
    rounding.
- **The public quote:**
  - `PublicSiteService.quote()` (about line 598) calls `BookingsService.quoteForApi()` →
    `quote()`;
  - its DTO is `PublicQuoteDto` in `public/public-site.dto.ts`;
  - the response is read by `frontend/src/site/api.ts` (`PublicQuoteResponse`).
- **The public booking:** `PublicSiteService.createBooking()` (about line 721). It quotes,
  checks the stay rules, then inserts the booking in one `$transaction`.
  - Its DTO `PublicCreateBookingDto` **already has a `code` field: the SMS one-time code.**
    The promo field must be called `promoCode`.
- **Statuses:** `stays/rules/status.ts`. Cancels go through `BookingsService.move()`. The
  expiry job `expireAll()` sets `EXPIRED` with `updateMany`.
- **Org scoping:**
  - `ORG_SCOPED_MODELS` in `src/prisma/org-scope.extension.ts`;
  - public reads run in `withoutOrgScope` with an explicit `orgId: site.orgId`, as the
    slice 2 plan review required.
- **The row-lock pattern:** `tx.$queryRaw\`SELECT id FROM "…" WHERE id = ${id}::uuid FOR UPDATE\``
  in `applicants.service.ts`, about line 202.
- **Permissions:** `src/modules/roles/permissions.ts`. The Caretaker has `listings:view` but
  not `listings:update`.
- **Host web:**
  - `ListingsPage.tsx` has a toolbar button that opens `ListingsCsvImportSheet`. The promo
    codes button goes beside it;
  - money helpers are `parseWholeShillings` on the backend, and `frontend/src/lib/money.ts` on the web.
- **Guest web:**
  - `site/BookPage.tsx` quotes in a `useEffect` (about line 48) and books in
    `handleConfirmBooking` (about line 104);
  - quote lines are shown by label, so a `PROMO` line needs no new display code.
- **Report math:** `rules/report-math.ts` spreads every line except `CLEANING` and
  `ADJUSTMENT` over the nights. `PROMO` is a room-price discount, so it stays as it is.

## What to build

### A. Data (migration `…_promo_codes`)

1. **`PromoCode`** (`promo_codes`):
   - `id`, `orgId`;
   - `code` (capitals);
   - `kind` (`PERCENT` | `AMOUNT`), `percentBps Int?`, `amountOff BigInt?`;
   - `listingId String?` (null = all listings), `onDelete: Cascade`;
   - `validFrom @db.Date?`, `validTo @db.Date?`;
   - `minNights Int?` (2–365);
   - `maxUses Int?` (1–100000);
   - `active Boolean @default(true)`;
   - `createdAt`, `updatedAt`.

   `@@unique([orgId, code])`, and an index on `listingId`.
2. **Checks on `promo_codes`:**
   - `PERCENT` has `percentBps` 100–9000 and no `amountOff`;
   - `AMOUNT` has `amountOff > 0` and no `percentBps`;
   - `validTo >= validFrom` when both are set;
   - the ranges of `minNights` and `maxUses`.
3. **`PromoRedemption`** (`promo_redemptions`):
   - `id`, `orgId`;
   - `promoCodeId`, `onDelete: Restrict`;
   - `bookingId` **unique**, `onDelete: Cascade`;
   - `amount BigInt` (the discount, positive);
   - `createdAt`.

   An index on `promoCodeId`.
4. Both models go in `ORG_SCOPED_MODELS`.

### B. Pure rules: a new `stays/rules/promo.ts` (with `promo.spec.ts`)

1. **`normalizePromoCode(raw)`:** trim and capitals.
2. **`checkPromoCode(values)`:** `{ field, message }[]` for the form and the API.
   - The format: "Use 3 to 20 letters, digits or -".
   - Kind and value as in decision 2: "Set a percentage from 1% to 90%" and "Set an amount
     above 0".
   - `validTo` before `validFrom`: "The end date can't be before the start date", on
     `validTo`.
   - `minNights`: "Minimum nights must be from 2 to 365".
   - `maxUses`: "Maximum uses must be from 1 to 100,000".
3. **`promoProblem(promo, { today, nights, listingId, usesInHand })`:** the first message
   from decision 5, or `null`. `promo` is the row, or `null` for an unknown code.
4. **`promoDiscount(roomPrice, promo)`** and **`promoLabel(promo)`**, as in decision 3.
5. **`quoteStay()`:**
   - `PriceInput` gains `promo?: { code; kind; percentBps; amountOff }`;
   - when it is set, the `PROMO` line is added after `CLEANING`, and the total is lowered;
   - the room price is worked out once and shared with this step.

### C. API

1. **A new `stays/promo-codes/` module** (controller, DTO, service), registered in
   `stays.module.ts`:
   - `GET /host/promo-codes` (`listings:view`): every code, with the listing's title (or
     `null`) and `usesInHand`. Newest first.
   - `POST /host/promo-codes` and `PATCH /host/promo-codes/:id` (`listings:update`):
     - `checkPromoCode` on the values as they will be saved. A `PATCH` is checked merged
       over the saved row, as in slice 3;
     - a `listingId` must be one of the organisation's listings (`422` on `listingId`).
   - `DELETE /host/promo-codes/:id` (`listings:update`): `409` once it has any redemption.
2. **The public quote:**
   - `PublicQuoteDto` gains `promoCode?` (string, at most 40 characters);
   - when it is given, the service finds the code (unscoped, `orgId: site.orgId`), counts
     its uses in hand, and runs `promoProblem`;
   - only a code that applies is passed on to `quoteStay`.

   The response gains `promo`:
   - `{ code, applied: true, problem: null }` when it applies;
   - `{ code, applied: false, problem: '…' }` when it doesn't;
   - `null` when no code was sent.

   Pass the promo down through `quoteForApi()` and `quote()` as one optional argument. Host
   callers never pass it.
3. **The public booking:**
   - `PublicCreateBookingDto` gains `promoCode?`. The same lookup and checks run before the
     transaction, and a problem is `422` on `promoCode`;
   - inside the transaction, decision 7. The `PromoRedemption.amount` is the `PROMO` line's
     amount, made positive;
   - the booking's `lines` and `total` include the `PROMO` line, and `dueNow` is worked out
     from that total.

### D. Web

1. **Host: `PromoCodesSheet.tsx`,** opened from a "Promo codes" button on `ListingsPage`:
   - **The list:**
     - the code;
     - the discount ("10% off" or "KES 1,000 off");
     - "All listings" or the listing's title;
     - the dates;
     - "3 of 10 used", or "3 used" with no maximum;
     - "Paused".
   - **Add and edit form:**
     - code;
     - percentage or amount;
     - listing (All, or one);
     - from and to dates;
     - minimum nights;
     - maximum uses;
     - active switch.
   - **Delete** with a confirmation. A `409` is shown as its message.
   - Only users with `listings:update` see Add, Edit and Delete (`useCan`, as `ListingsPage`
     does).
   - **A new `features/stays/promoCodes.ts`** (with `promoCodes.test.ts`):
     - the same `checkPromoCode` checks and messages as the backend;
     - the form-to-API mapping: whole % × 100 = bps, shillings to minor units, empty =
       `null`, code in capitals.
2. **Guest: `BookPage.tsx`:**
   - a "Promo code" field with an "Apply" button under the quote;
   - Apply re-quotes with `promoCode`. The quote shows the `PROMO` line, or `promo.problem`
     under the field;
   - **the booking sends `promoCode` only when the latest quote has it applied.** Clearing
     the field removes it and re-quotes.
   - `site/api.ts`: `promoCode?` on the quote and booking calls, and `promo` on
     `PublicQuoteResponse`.
3. **`types.ts`:** the `PROMO` line kind, and the `PromoCode` view type.

## Tests that must exist

**Unit**

1. **`normalizePromoCode` and `checkPromoCode`:** each message on its field, each range edge
   (in and out), both kinds, and the `validTo` order.
2. **`promoProblem`:**
   - each message in decision 5;
   - the order when several fail (a paused, expired code says "isn't valid");
   - `validFrom` and `validTo` inclusive on the day;
   - a code for another listing;
   - `usesInHand` equal to `maxUses` is used up, one less is fine;
   - no maximum means never used up.
3. **`promoDiscount` and `quoteStay`:**
   - the percentage is taken off the room price, not cleaning, and rounded toward zero;
   - a fixed amount larger than the room price is capped, and the total equals the cleaning
     fee;
   - the `PROMO` line comes after `CLEANING`, with both labels word for word, together with a
     length-of-stay discount, a last-minute line and extra guests;
   - no `promo`: the quote is unchanged.
4. **Frontend `promoCodes.test.ts`:** the checks with the backend's messages, and the form
   to API shape and back.

**E2E** (new file `test/stays-promo-codes.e2e-spec.ts`)

5. **Managing:**
   - create, list (with `usesInHand`), edit and pause a code;
   - `422` on the field for: a bad code format, both percentage and amount, 0%, a `validTo`
     before `validFrom`, and a listing from another organisation;
   - `409` for a repeated code, case ignored;
   - delete a code never used; `409` deleting a used one;
   - a Caretaker can list but gets `403` creating;
   - the database refuses a `PERCENT` row with `amountOff`, created directly through Prisma.
6. **Public quote:**
   - a lower-case code applies and the `PROMO` line is right;
   - each problem in decision 5, word for word, with the stay still available and priced
     without the code;
   - a code from another organisation's site is "This code isn't valid";
   - the host quote has no `promo`.
7. **Public booking:**
   - the booking saves the `PROMO` line, the lowered total and `dueNow`, and one
     `PromoRedemption` with the right amount;
   - a code that doesn't apply is `422` on `promoCode`.
8. **Uses:**
   - with `maxUses: 1`, a second booking is `422` "This code has been used up";
   - after the first booking is cancelled, it books;
   - a `HELD` booking that expires (`expireAll` with a later time) frees its use too.
9. **At the same time:** with `maxUses: 1`, two bookings sent together (`Promise.all`,
   different dates and phones) give exactly one `201` and one `422`, and one redemption.

## What the owner sees

- **Promo codes on the listings page:** a percentage or an amount off, for one listing or
  all, with dates, a minimum stay and a maximum number of uses. They can be paused.
- **Guests enter a code when booking on the site.** They see the discount as its own line
  before paying, or a plain reason why it doesn't apply.
- **Each code shows how often it has been used.** Cancelled, declined and expired bookings
  give their use back.

## Legal / Compliance

- Nothing new. Codes are the organisation's own offers. No personal data is added: a
  redemption links a code to a booking.

## Plan review changes (added at plan review)

Antigravity's plan is approved with these changes.

1. **No `Organization` relation on the new models.** The stays models (`Listing`,
   `SpecialPrice`, `SeasonRule`, `Booking`) keep a plain `orgId` with no relation to
   `Organization`; only `HostSite` has one. Match them:
   - `orgId String @db.Uuid` with no relation and no back-relation on `Organization`;
   - no foreign key to `organizations` in the migration.

   The relations to `Listing`, `PromoCode` and `Booking` stay as planned.
   - `PromoCode.listing` with `Cascade` is safe: a listing with bookings can't be deleted
     (`ListingsService`, "This listing has bookings"), so a used code is never cascaded
     into the `Restrict` on its redemptions.
2. **How values travel through the API:**
   - **`amountOff`:** a string of minor units, read with `parseWholeShillings(…,
     'amountOff')` as prices are, and returned as a string in the view.
   - **`validFrom` and `validTo`:** `YYYY-MM-DD`. A bad date is `422` on its field, and the
     view returns `YYYY-MM-DD`.
   - **`promoCode` on both public DTOs:** `@IsOptional() @IsString() @MaxLength(40)`.
   - **The web form always sends every field,** with `null` for the unused value. That way a
     `PATCH` that switches between percentage and amount clears the other one. The merged
     check would refuse it otherwise.
3. **A promo that rounds to 0 is not used.** The plan skips the `PromoRedemption` when the
   discount is 0, so it never breaks `amount > 0`. Make the quote agree:
   - when `promoDiscount` gives 0, the public quote returns the code as applied with no
     `PROMO` line;
   - the booking takes no use.

   Add a unit test for the 0 case in `quoteStay`.
4. **`RELEASED_BOOKING_STATUSES` is typed `readonly BookingStatus[]`,** like `BLOCKING` in
   `status.ts`, and every uses-in-hand count uses it: the public quote, the booking
   transaction, and the host list.

## Progress

**Built**
- **Schema, migration & org scope:**
  - Added `PromoCodeKind`, `PromoCode` (`promo_codes`), and `PromoRedemption` (`promo_redemptions`) to `backend/prisma/schema.prisma` with plain `orgId String @db.Uuid` (no `Organization` relation, matching the other stays models), `PromoCode.listing` (`onDelete: Cascade`), `PromoRedemption.promoCode` (`onDelete: Restrict`), and `PromoRedemption.booking` (`@unique`, `onDelete: Cascade`).
  - Added migration `backend/prisma/migrations/20270126090000_promo_codes/migration.sql` with `promo_codes_valid_chk`, `promo_redemptions_amount_chk` (`amount > 0`), unique/lookup indexes, and foreign keys (no FK to `organizations`). Applied to `hodi_dev` and `hodi_test` and regenerated Prisma Client.
  - Added `'PromoCode'` and `'PromoRedemption'` to `ORG_SCOPED_MODELS` in `backend/src/prisma/org-scope.extension.ts`.
- **Backend rules & pricing:**
  - Added `backend/src/modules/stays/rules/promo.ts` (`RELEASED_BOOKING_STATUSES: readonly BookingStatus[]`, `normalizePromoCode`, `checkPromoCode`, `promoProblem`, `promoDiscount`, `promoLabel`).
  - Updated `backend/src/modules/stays/rules/pricing.ts` (`'PROMO'` on `QuoteLine['kind']`, `promo?: PromoPriceInput` on `PriceInput`, room-price calculation shared so cleaning is never discounted, `PROMO` line appended after `CLEANING` and omitted when the rounded discount is `0n`).
- **Backend API & public site wiring:**
  - Added `backend/src/modules/stays/promo-codes/` (`promo-codes.dto.ts`, `promo-codes.service.ts`, `promo-codes.controller.ts`) and registered it in `stays.module.ts` (`GET/POST/PATCH/DELETE /host/promo-codes`, `listings:view` / `listings:update`, `amountOff` parsed with `parseWholeShillings`, `validFrom`/`validTo` as `YYYY-MM-DD`, `usesInHand` counted via `RELEASED_BOOKING_STATUSES`, `409` on duplicate code or deleting a used code, audited `promo_code.create/update/delete`).
  - Updated `BookingsService.quote()` and `quoteForApi()` to accept an optional `promo?: PromoPriceInput` argument (never passed by host routes).
  - Updated `PublicQuoteDto` and `PublicCreateBookingDto` with `@IsOptional() @IsString() @MaxLength(40) promoCode?: string`.
  - Updated `PublicSiteService.quote()` (unscoped lookup with `orgId: site.orgId`, `usesInHand` via `RELEASED_BOOKING_STATUSES`, returns `promo: { code, applied, problem } | null`, keeps stay available when code doesn't apply) and `PublicSiteService.createBooking()` (pre-check + inside `$transaction`: `SELECT id FROM "promo_codes" WHERE id = ...::uuid FOR UPDATE`, re-check uses in hand, insert booking with discounted total/`dueNow`/`PROMO` line, insert `PromoRedemption` when `promoOff > 0n`).
- **Frontend:**
  - Updated `frontend/src/features/stays/types.ts` (`'PROMO'` line kind, `PromoCode` interface) and `api.ts` (`staysKeys.promoCodes`).
  - Added `frontend/src/features/stays/promoCodes.ts` (matching backend validation messages, form-to-API mapping always sending every field with `null` for the unused value, whole-shilling `"KES 1,000 off"` and `"3 of 10 used"` formatters) and `PromoCodesSheet.tsx`, wired to a "Promo codes" button on `ListingsPage.tsx`.
  - Updated `frontend/src/site/api.ts` and `frontend/src/site/BookPage.tsx` with the Promo code input and Apply/clear behaviour under the quote, sending `promoCode` on booking only when the latest quote has `quote.promo?.applied`.
- **Tests:**
  - Added `backend/src/modules/stays/rules/promo.spec.ts` (unit tests 1–2) and extended `pricing.spec.ts` (unit test 3, including the 0-discount rounding case).
  - Added `frontend/src/features/stays/promoCodes.test.ts` (unit test 4).
  - Added `backend/test/stays-promo-codes.e2e-spec.ts` (E2E tests 5–9, including concurrent `Promise.all` bookings with `maxUses: 1`, cancel and `HELD` expiry freeing uses, Caretaker RBAC, and direct Prisma DB check refusal).

**Notes & accepted edge cases**
- As noted in Decision 6, if a `HELD` booking expires and is later paid (`stay-payments.service.ts`, `expiredHoldPaid`), its status moves back to `CONFIRMED` and its `PromoRedemption` counts in `usesInHand` again even if that exceeds `maxUses`; the guest paid and we honour it.
- No existing E2E tests needed edits.

**Checks run**
- `cd backend && npm run format && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 105 unit test files passed).
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npm run test:e2e`: passed (full suite — 87 E2E test files, 643 tests passed).
- `cd frontend && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; 99 unit test files, 910 tests passed).

### Fixed after review (Claude)

- **The review found no bugs in the promo logic.** The build matches the brief and the four
  plan review changes:
  - the code's row is locked, re-read and counted again inside the booking transaction;
  - the room price excludes cleaning;
  - a discount of 0 takes no use;
  - the web form sends `null` for the unused value.
- **Removed:** `promoCode` on `PublicBookingCancelDto`. Nothing reads it, and the brief
  didn't ask for it.
- **Mutation testing:** 41 mutants across the promo rules, the quote, the public quote and
  booking, the host API and the web helper.
  - 36 were killed by the tests as built, including taking out the row lock: the
    simultaneous-bookings test then books twice.
  - One is equivalent, so it was left: dropping the check before the transaction. The same
    check runs again inside the transaction, with the same message.
  - Four survived. Each is now closed by a test that fails before the fix:
    1. **A `PATCH` with only some fields** wasn't tested: every edit sent the percentage, so
       dropping the merge with the saved row passed. E2E test 5 now sends only `maxUses`
       and checks that the kind, percentage and paused state are kept.
    2. **The host list's count after a cancel** wasn't checked. E2E test 8 now reads
       `usesInHand` as 1 before the cancel and 0 after.
    3. **A `PATCH` to another organisation's listing** wasn't tested, only a create. E2E test
       5 now expects `422` on `listingId`.
    4. **On the web, a code that starts and ends on the same day** wasn't tested. Now it is.
- **One assertion tightened:** the direct Prisma insert in e2e test 5 now expects the error
  to name `promo_codes_valid_chk`.
- **Organisation scoping is now tested.** An automated security review flagged the host
  service's queries for having no `orgId` filter. That doesn't apply: `PromoCode` and
  `PromoRedemption` are in `ORG_SCOPED_MODELS`, so the org-scope extension adds `orgId` to
  every read, update and delete, as for listings.
  - But taking `PromoCode` out of `ORG_SCOPED_MODELS` passed every test.
  - The new e2e test `5b` checks that another organisation doesn't see the code in its list,
    and gets `404` editing or deleting it. That mutant is now killed.

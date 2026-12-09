# Phase 21, slice 4 second follow-up: close the promo guessing burst gap

A follow-up to `docs/plans/2026-12-09-phase-21-slice-4b-promo-guessing.md`.

**The gap.** Slice 4b checks the promo limit with `isLimited()` before the lookup, and
counts a failure with `hit()` after it.
- A burst of simultaneous guesses from one IP can all pass the check before any of them is
  counted.
- The quote's general limit (120 a minute per IP) caps the burst. So the real limit is about
  120 guesses an hour per IP, not 20.
- During the burst, a valid code still applies while the failures read "Too many codes
  tried", which tells them apart.

An automated security review flagged this after 4b was pushed. The owner chose to close it
(2026-12-09).

**The fix:** count every promo attempt **atomically, before** the lookup. Give the count back
when the code applies, so only failures stay counted.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

1. **`RateLimitService` gains two methods.** `hit`, `isLimited` and `assertNotLimited` stay
   as they are.
   - **`take(rule, now = new Date())`** returns `{ ok: boolean; windowStart: Date }`.
     - It uses the same atomic upsert as `hit` (`INSERT … ON CONFLICT … count + 1 RETURNING
       count`).
     - `ok` is `count <= rule.limit`. It **never throws**.
   - **`refund(rule, windowStart)`** takes one count back from **that** window:
     `UPDATE rate_limit_buckets SET "count" = GREATEST("count" - 1, 0) WHERE "key" = … AND
     "windowStart" = …`.
     - Passing the `windowStart` from `take` means a refund just after the hour turns over
       never takes a count from the new hour.
     - No row is no change.
2. **In `PublicSiteService.quote()`,** for a quote with a promo code:
   1. `const attempt = await this.rateLimit.take(promoLimit)`. The rule is unchanged: 20 an
      hour, per IP, per site;
   2. if `!attempt.ok`: don't look the code up. Return
      `{ code, applied: false, problem: 'Too many codes tried. Try again later.' }` for
      **every** code, valid or not, and price the stay without it;
   3. otherwise look the code up;
   4. if it applies: `await this.rateLimit.refund(promoLimit, attempt.windowStart)`;
   5. if it doesn't apply: keep the count.

   The `isLimited` check, the `hit` after a failure, and the `try`/`catch` for
   `RATE_LIMITED` all go.
3. **Why the burst is now closed:** every attempt gets its own number from the database
   before any lookup. Only the first 20 numbers in the hour are looked up. A burst of 30 gets
   exactly 20 lookups, however the requests overlap.
4. **Refunds can't be used to guess more.** A refund only follows a code that applies, which
   the guesser has already found.
5. **What stays the same:**
   - the message;
   - the rule;
   - the public booking path;
   - the frontend;
   - the existing e2e test 10, which must still pass as it is.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.**
   - Don't change `hit`, `isLimited` or `assertNotLimited`.
   - Don't change other callers of the rate limiter.
3. **Before writing code**, reply with:
   - the two new methods, their SQL, and the new step order in `quote()`;
   - the tests you will add, and any existing test you will edit and why.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **`src/common/rate-limit/rate-limit.service.ts`:**
  - `hit`'s upsert;
  - `windowStartFor()`;
  - the `rate_limit_buckets` table, keyed by `("key", "windowStart")`.
- **The rate limiter's unit tests:** `src/common/rate-limit/rate-limit.service.spec.ts`
  mocks `$queryRaw` and `rateLimitBucket`. Follow it.
- **The 4b code in `PublicSiteService.quote()`,** and e2e test 10 in
  `test/stays-promo-codes.e2e-spec.ts`, with its `X-Forwarded-For` addresses.

## Tests that must exist

**Unit** (`rate-limit.service.spec.ts`)

1. **`take`:**
   - returns `ok: true` when the returned count equals the limit, and `ok: false` at the
     limit plus 1, without throwing;
   - returns the `windowStart` for `now`.
2. **`refund`:** runs against the `windowStart` it is given, not the current window. Check
   the key and window passed to the query.

**E2E** (in `test/stays-promo-codes.e2e-spec.ts`, each with its own fresh `X-Forwarded-For`)

3. **A burst:** 30 quotes with unknown codes sent together (`Promise.all`) from one IP give
   **exactly** 20 "This code isn't valid" and 10 "Too many codes tried. Try again later.".
   All 30 are `200`.
4. **Applied codes give their count back:**
   - from one IP, 19 failed guesses, then 5 quotes with `WELCOME10` (all apply);
   - then one more failed guess still gets "This code isn't valid";
   - the next quote, even with `WELCOME10`, gets "Too many codes tried".
5. **Only failures stay counted:** in test 4, read the IP's `rateLimitBucket` row right after
   the 20th failed guess. Its `count` is exactly 20: the five applied quotes added nothing.
   - Read it before the last, limited quote. That one is counted and not given back.

## Legal / Compliance

- Nothing new.

## Plan review changes (added at plan review)

Antigravity's plan is approved as it is.
- `take` reuses `hit`'s upsert word for word, and never throws.
- `refund` targets the `windowStart` that `take` returned, and never goes below 0.
- The quote counts before the lookup, and gives the count back only for a code that applies.
- The tests match the brief. Test 4 reads the bucket before the last, limited quote.

**Accepted risk:** a test run that crosses the top of the hour splits the counts between two
windows. Then e2e test 3 or 4 could fail once. Each takes a second or two, so this is very
rare. No clock-faking is added for it.

## Progress

**Built**
- **`RateLimitService` (`backend/src/common/rate-limit/rate-limit.service.ts`):**
  - Added `take(rule, now = new Date())` using the same atomic upsert as `hit`, returning `{ ok: count <= rule.limit, windowStart }` without throwing.
  - Added `refund(rule, windowStart)` running `UPDATE rate_limit_buckets SET "count" = GREATEST("count" - 1, 0) WHERE "key" = ... AND "windowStart" = ...` against the exact window returned by `take`.
  - Left `hit`, `isLimited`, and `assertNotLimited` unchanged.
- **`PublicSiteService.quote()` (`backend/src/modules/stays/public/public-site.service.ts`):**
  - Replaced the `isLimited` / `hit` / `try-catch` flow with `take(promoLimit)` before `lookupPromo()`, returning `'Too many codes tried. Try again later.'` without looking up the code when `!attempt.ok`, and calling `refund(promoLimit, attempt.windowStart)` when a code applies.
- **Tests:**
  - Added unit tests for `take` and `refund` in `backend/src/common/rate-limit/rate-limit.service.spec.ts` (tests 1–2).
  - Added E2E tests 11 & 12 in `backend/test/stays-promo-codes.e2e-spec.ts` (30-request `Promise.all` burst yielding exactly 20 invalid and 10 rate-limited, all `200`; 19 failures + 5 applied codes + 20th failure verifying `rateLimitBucket.count === 20` before the 21st quote is limited). Existing test 10 passed unchanged.

**Not built / done differently**
- Built exactly as specified in the brief.

**Checks run**
- `cd backend && npm run format && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; all unit tests passed).
- `cd backend && npm run test:e2e`: passed (full suite — 87 E2E test files, 647 tests passed).

### Reviewed (Claude)

- **The review found nothing to fix.** The build matches the brief:
  - `take` and `refund` are as specified;
  - `hit`, `isLimited` and `assertNotLimited` are unchanged;
  - the 4b check, the count after a failure, and the `catch` are gone.
- **Mutation testing:** 6 mutants, all killed:
  - `take`'s edge `<=` changed to `<`, caught by the unit tests and by e2e;
  - `refund` aimed at the current window;
  - no refund in the quote;
  - a refund with `new Date()` instead of `take`'s window;
  - no `!attempt.ok` gate.

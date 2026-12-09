# Phase 21, slice 4 follow-up: slow down promo code guessing

A small follow-up to slice 4: `docs/plans/2026-12-09-phase-21-slice-4-promo-codes.md`.

**The problem.** The public quote takes a `promoCode`, and its only limit is the general one
shared with ordinary quotes: 120 requests a minute per IP.
- That allows about 7,000 guesses an hour from one IP, against codes hosts choose, such as
  `KARIBU10`.
- The answers ("has expired", "has been used up") confirm that a guessed code exists.

An automated security review flagged this after slice 4 was pushed.

**The fix:** a separate, much stricter limit on **failed** promo lookups in the public quote.
Guests who type a code or two are never affected.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-09)

1. **Only failed lookups count.** A lookup that applies doesn't count. That matters because
   `BookPage` quotes again with the applied code every time the guest changes the dates or
   guests.
2. **The limit is 20 failed lookups an hour, per IP, per site.**
   - The rule is `{ key: \`pub:promo:ip:${ip}:${site.orgId}\`, limit: 20, windowSeconds: 3600 }`.
   - It is checked with `RateLimitService.isLimited()` **before** the lookup, and counted
     with `hit()` **after** a lookup that fails. That is the same "check, then count
     failures" shape sign-in uses.
3. **When the limit is reached, the quote still works.**
   - The code isn't looked up at all, and the stay is priced without it.
   - `promo` comes back as `{ code, applied: false, problem: 'Too many codes tried. Try again later.' }`,
     even for a code that would apply.
   - The quote's own `available` and `problems` don't change. It isn't a `429`: the guest can
     still book without a code.
4. **The specific messages stay** ("has expired", "has been used up", and so on). With 20
   tries an hour they leak very little, and they help honest guests.
5. **The public booking doesn't change.** It is already limited to 10 an hour per IP, and it
   needs a verified phone before the code is checked.
6. **No limit across a whole site.** It would let an attacker lock out every guest's codes
   on that site.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed below.**
   - No change to the booking path.
   - No change to the messages, other than the new one.
   - No change to the frontend: `BookPage` already shows `promo.problem`.
   - Ideas go in the Progress note.
3. **Before writing code**, reply with:
   - the change to `PublicSiteService.quote()`, step by step;
   - the tests you will add, and any existing test you will edit and why.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required.
5. **Run the whole e2e suite (`npm run test:e2e`), not a chosen few files,** and say so in
   Progress. Don't run two e2e runs at once.
6. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- **`RateLimitService`** (`src/common/rate-limit/rate-limit.service.ts`): `hit(...rules)`
  counts and throws `429` once a count goes over the limit, and `isLimited(rule)` is a read-only
  check.
- **`PublicSiteService.quote()`:**
  - it already calls `rateLimit.hit({ key: \`pub:avail:ip:${ip}\`, … })`;
  - the promo lookup is `lookupPromo()`, slice 4.
- **In e2e:**
  - the IP can be set with `.set('X-Forwarded-For', ip)`, as in
    `waitlist-embed-reports.e2e-spec.ts`;
  - `resetDb` clears `rateLimitBucket`.

## Tests that must exist (in `test/stays-promo-codes.e2e-spec.ts`)

Use your own `X-Forwarded-For` addresses, so the other tests' quotes don't count.

1. **20 failed guesses from one IP** (unknown codes) each get "This code isn't valid".
   - The 21st quote from that IP, **with a valid code**, gets "Too many codes tried. Try again
     later.", is priced without the code, and is still `available: true`.
2. **Another IP** on the same site at the same time still applies the valid code.
3. **Applied codes don't count:** 25 quotes with a valid code from one fresh IP all apply.
4. **The limit is per site:** after test 1's IP is limited on one site, the same IP still gets
   a normal answer on the other organisation's site (`otherSlug`).

## Legal / Compliance

- Nothing new. The key holds the IP, as the existing public rate-limit keys do. It expires
  with its window.

## Plan review changes (added at plan review)

Antigravity's plan is approved with one change.

1. **The `catch` around `hit()` catches only the rate limit.**
   - It catches an `AppError` with `code === 'RATE_LIMITED'` and swaps in the "Too many codes
     tried" message.
   - Anything else is rethrown. A database error must not turn into a quote that quietly
     drops the code.

The plan matches the code otherwise:
- `WELCOME10` (this site) and `OTHERORG10` (the other organisation's site) already exist in
  e2e test 6;
- `isLimited` blocks once the count reaches 20, so the 21st quote is the first one refused;
- `trust proxy` is set from `TRUST_PROXY_HOPS`, so `X-Forwarded-For` picks the IP in tests.

## Progress

**Built**
- **`PublicSiteService.quote()` (`backend/src/modules/stays/public/public-site.service.ts`):**
  - Added per-IP, per-site failed promo lookup limit `{ key: \`pub:promo:ip:${ip}:${site.orgId}\`, limit: 20, windowSeconds: 3600 }`.
  - Checks `rateLimit.isLimited(promoLimit)` before `lookupPromo()`; when limited, skips the lookup, prices the stay without the code (`available` and `problems` unchanged), and returns `promo: { code, applied: false, problem: 'Too many codes tried. Try again later.' }`.
  - When a lookup applies, does not call `hit()`.
  - When a lookup fails, calls `rateLimit.hit(promoLimit)` and catches only `AppError` with `code === 'RATE_LIMITED'` (swapping in `'Too many codes tried. Try again later.'`), rethrowing any other error.
- **E2E tests (`backend/test/stays-promo-codes.e2e-spec.ts`):**
  - Added test 10 covering all four required cases (20 failed guesses + 21st blocked even with a valid code, another IP unaffected, 25 applied quotes from a fresh IP all applying, and per-site isolation on `otherSlug`).
  - Set `TRUST_PROXY_HOPS=1` in `beforeAll` (restored in `afterAll`) in `stays-promo-codes.e2e-spec.ts` so Express trusts `X-Forwarded-For` in the test app (defaults to `0` locally).

**Not built / done differently**
- Built exactly as specified in the brief and plan review change. No changes to booking, frontend, or other promo messages.

**Checks run**
- `cd backend && npm run format && npm run lint && npm run typecheck && npm test && npm run build`: passed (0 warnings, 0 errors; all unit tests passed).
- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts"`: passed.
- `cd backend && npm run test:e2e`: passed (full suite — 87 E2E test files, 645 tests passed).

### Reviewed (Claude)

- **The review found nothing to fix.** The build matches the brief and the plan review
  change: only `RATE_LIMITED` is caught, and anything else is rethrown.
  - Setting `TRUST_PROXY_HOPS` for one test file follows `waitlist-embed-reports.e2e-spec.ts`,
    which sets `process.env` the same way.
  - The e2e files run one at a time (`fileParallelism: false`).
- **Mutation testing:** 6 mutants on the new code; 5 were killed:
  - no check before the lookup;
  - no count after a failure;
  - a key without the site;
  - a key without the IP;
  - a limit of 21.
- **Left as it is:** the one survivor is the `catch` for `RATE_LIMITED`.
  - That path is reached only when simultaneous failed guesses pass `isLimited` before any of
    them is counted.
  - A test would need a race that can't be made to happen every time, so it isn't added.
  - Without the `catch`, that one quote would fail with a `429`. The next quote is stopped
    by `isLimited` and answers normally.

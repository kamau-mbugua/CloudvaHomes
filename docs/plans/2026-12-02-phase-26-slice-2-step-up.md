# Phase 26, slice 2: step-up with the authenticator and a 10-minute window

The second of three slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §13 (Phase
26). Plan and decisions: `docs/plans/2026-12-02-phase-26-plan.md`. Slice 1 (authenticator apps,
recovery codes, remembered browsers) is built: `docs/plans/2026-12-02-phase-26-slice-1-authenticator.md`.

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change;
   - how `POST /auth/step-up/verify` decides between an authenticator code and a sent code,
     and how a replayed authenticator code is refused;
   - for each newly protected action, where `requireStepUp()` goes (after which checks, before
     which writes);
   - the existing e2e suites you will edit and the calls in each that need the header;
   - the mobile change.

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Compatibility.**
   - `POST /auth/step-up/request` and `POST /auth/step-up/verify` keep their request and
     response shapes; the mobile app's existing step-up screens keep working unchanged.
   - Someone without an authenticator sees today's step-up dialog (a code is sent at once).
   - API changes are additive only.
   - **Existing e2e suites may be edited only to add an `X-Step-Up` header** (with the existing
     `stepUp` helper in `test/helpers.ts`) to calls that this slice newly protects. No other
     edits to them. List every edited call in Progress.
8. **Security.**
   - Codes and tokens never appear in logs or audit entries.
   - Every code check is rate-limited, constant-time, and wrong codes get the same error
     whatever kind of code was tried.
   - An authenticator code works once: the step is claimed in the database, shared with sign-in
     (`User.totpLastStep`), so a code used to sign in can't also confirm a payout.

## What already exists (use it, don't rebuild)

- **Step-up:** `requireStepUp()` (`auth/decorators.ts`) throws `403 STEP_UP_REQUIRED` unless the
  request carried a valid `X-Step-Up` token (`auth.guard.ts` → `TokensService.isValidStepUp`,
  bound to the user and the session).
  - `AuthService.requestStepUp` sends a `STEP_UP` code to the phone, else the email (5 per 15
    minutes per person); `verifyStepUp` checks it and returns
    `{ stepUpToken, expiresAt }` from `TokensService.signStepUp`.
  - `STEP_UP_TTL_SECONDS` is 5 minutes today (`tokens.service.ts`).
- **Authenticator:** `TwoFactorService.verifyLoginTotp` (`auth/two-factor.service.ts`) checks a
  code and claims `totpLastStep` atomically, returning `matched`, `replayed_or_raced` or
  `no_match`. Reuse it (renaming it is fine).
- **Web:** the API client (`frontend/src/lib/api/client.ts`) answers `403 STEP_UP_REQUIRED` on
  any write by calling `StepUpProvider` (`features/auth/StepUpProvider.tsx`), then retries once
  and reuses the grant until `expiresAt`. So web screens need no change to ask for a code.
- **Mobile:** `session_controller.dart` has `requestStepUp()` and `verifyStepUp(code)`; the
  password and delete-account screens use them. The staff app adds payment channels
  (`staff_api.dart` `createChannel`, `features/staff/more/parity_screens.dart` `_addChannel`).
- **Actions that already ask for step-up:** releasing a payout or deposit refund by M-Pesa and
  resolving them (`agency/payouts.service.ts`), the payout account (`setB2c`/`removeB2c`),
  landlord payout details (`landlord-admin.service.ts`), Daraja settings
  (`mpesa/daraja-config.service.ts`), bank webhooks (`banks.service.ts`), changing a role
  (`roles.service.ts` `update`), inviting, changing and removing team members
  (`users.service.ts`), organisation details (`organizations.service.ts`), the landlord ledger
  adjustment, KodiHQ payment settings and support's account actions.

## What to build

### A. Step-up accepts an authenticator code (backend)

- **New `GET /auth/step-up`** (signed in): what the dialog should offer.
  ```
  { authenticator: boolean,
    codeChannel: 'SMS' | 'EMAIL' | null,   // where /request would send a code; null = no contact
    destinationMasked: string | null }
  ```
  `authenticator` is true when the person has one turned on. Nothing secret is returned.
- **`POST /auth/step-up/request`:** unchanged (always sends a code; `409 NO_CONTACT` without a
  phone or email).
- **`POST /auth/step-up/verify` `{ code }`:** the 6-digit code may be either:
  - an authenticator code, when the person has one: `matched` → grant;
    `replayed_or_raced` → the usual wrong-code error, without trying the sent code;
    `no_match` → check it as a sent code;
  - or the sent `STEP_UP` code, as today.
  - A person with an authenticator and no phone or email can still verify with it.
  - Recovery codes are **not** accepted here (they are for signing in after losing the phone;
    the sent code is the fallback for step-up).
  - **Rate limit:** 10 tries per person per hour (`step-up-verify:user:{id}`), cleared on
    success; over it, the usual `429 RATE_LIMITED`. Use a key prefix that doesn't overlap the
    existing `step-up:user:` request limit.
  - Wrong codes of either kind give exactly the error a wrong sent code gives today.
  - When an authenticator code matched, mark the person's unused `STEP_UP` codes used.
- **The window is 10 minutes:** `STEP_UP_TTL_SECONDS = 10 * 60`. The sent code itself still
  lasts 5 minutes. Nothing else about the token changes (still bound to user and session).

### B. Actions that newly ask for step-up (backend)

Call `requireStepUp()` **after** the checks that decide whether the action is allowed at all
(not found, wrong state, same person, validation) and **before** any write, so that a refused
request still gets its specific error first.

1. **Payment channels** (`payments/channels/channels.service.ts`). Tenants are told on invoices
   and reminders where to pay, so these decide where money goes.
   - **Create:** when the kind is `MPESA_PAYBILL`, `MPESA_TILL` or `BANK_ACCOUNT`, or the body
     has any of `shortcode`, `bankName`, `accountNumber`, `accountName`. Cash and cheque
     channels without those fields don't ask.
   - **Update:** when any of `shortcode`, `bankName`, `accountNumber` or `accountName` is in the
     body **and differs from the stored value** (after the same trimming the service already
     does). Renaming, changing status or properties doesn't ask.
   - **Delete:** unchanged (removing a channel can't send money elsewhere).
2. **Remittances** (`agency/remittances.service.ts`):
   - `approve` (releasing a remittance), after the `DRAFT` and `SAME_PERSON` checks;
   - `pay` (recording a remittance paid by hand), after the `APPROVED` and date checks.

**Not added in this slice (say so in Progress):**
- Creating or deleting a role: a new role gives nobody anything until it's assigned, and
  assigning roles (`users.service.ts`) and changing a role already ask.
- Deposit refunds recorded by hand: they go through approvals in slice 3.
- API keys: phase 25.

### C. Web: the step-up dialog offers the authenticator

`StepUpProvider.tsx`:
- When the dialog opens, call `GET /auth/step-up`.
  - **`authenticator: true`:** don't send a code. Show "Enter the 6-digit code from your
    authenticator app." and the code input. Below it, when `codeChannel` isn't null, a link
    "Send a code by SMS instead" / "Send a code by email instead" that calls
    `/auth/step-up/request` and switches to today's sent-code view (with its resend
    countdown).
  - **`authenticator: false`, or the call fails:** exactly today's behaviour (the code is sent
    at once, once per dialog).
- Verifying is unchanged: `POST /auth/step-up/verify`, the grant reused until `expiresAt`.
- Put the choice in a pure helper (for example `stepUpDialogMode(options)` returning
  `'authenticator' | 'sent-code'`) with tests.
- Don't run Prettier on frontend files.

### D. Mobile: adding a payment channel asks for a code

The staff app's "add channel" would otherwise fail for M-Pesa and bank channels.
- Add a small reusable helper, for example `withStepUp(context, run)` in
  `mobile/lib/core/widgets/`, that runs `run(null)`; on an `ApiError` with code
  `STEP_UP_REQUIRED` it shows a code dialog, then calls `run(token)` once more. Any other error,
  or a cancelled dialog, is passed through unchanged.
  - The dialog sends a code (`session.requestStepUp()`), takes 6 digits and calls
    `session.verifyStepUp(code)`. Its text: "Enter the 6-digit code we sent you, or the code from
    your authenticator app." (verify accepts either).
  - The prompt is injectable so the helper can be tested without a real dialog.
- `StaffApi.createChannel` takes an optional step-up token and sends it as `X-Step-Up`.
- `_addChannel` uses the helper. No other mobile changes.

## Tests that must exist

**Backend e2e: new `backend/test/step-up.e2e-spec.ts`.** Use fake time for the window tests,
as `two-factor.e2e-spec.ts` does.

1. **Options:** without an authenticator → `authenticator: false` with the masked
   destination; with one → `true`; with no phone or email → `codeChannel: null`.
2. **Authenticator code:**
   - verify with it returns a grant, no code was sent (outbox unchanged), and the grant lets a
     protected action through;
   - the same code again → the wrong-code error;
   - a code already used to sign in (slice 1's `password+authenticator`) can't be used for
     step-up in the same 30 seconds.
3. **Sent code still works** for a person with an authenticator (request, then verify).
4. **10-minute window:** `expiresAt` is 10 minutes after verify; the grant works at 9 minutes
   and is refused (`403 STEP_UP_REQUIRED`) at 11.
5. **Bound to the session:** a grant from one session is refused in another session of the
   same person.
6. **Rate limit:** 10 wrong codes in an hour → the next try is `429 RATE_LIMITED` even with a
   right authenticator code; an hour later it works. Wrong authenticator and wrong sent codes
   give the same error.
7. **No contact:** a person with an authenticator and no phone or email verifies with it;
   `request` still answers `409 NO_CONTACT`.
8. **Payment channels:**
   - creating an M-Pesa paybill, a till and a bank account without the header → 403, with it →
     201;
   - creating a cash channel without the header → 201;
   - updating only the name, status or properties without the header → 200;
   - updating the shortcode or account number without the header → 403, with it → 200;
   - "updating" the shortcode to its current value without the header → 200;
   - deleting works as today.
9. **Remittances:**
   - `approve` without the header → 403, with it → 200; by the person who drafted it,
     without the header → still `409 SAME_PERSON`;
   - `pay` without the header → 403, with it → 200; on a draft, without the header → still the
     state error.
10. **The listed actions all ask:** one table-driven test that each of these answers
    `403 STEP_UP_REQUIRED` without the header: payout send, deposit refund send, payout
    account (`setB2c`), landlord payout details, Daraja settings, role update, changing a team
    member's role, payment channel create (paybill), remittance approve and pay.
11. **Mobile unchanged:** `request` then `verify` with the sent code returns the same shape as
    before (`{ stepUpToken, expiresAt }`).
12. **Existing suites:** pass, edited only to add the `X-Step-Up` header where B now asks.

**Web:**

13. The dialog-mode helper: authenticator → `'authenticator'`; no authenticator or no options
    → `'sent-code'`.

**Mobile:**

14. The step-up helper: it runs once without a token; after a `STEP_UP_REQUIRED` it prompts and
    runs once more with the token; a cancelled prompt or any other error is passed through
    unchanged; it never retries twice.

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- People with an authenticator confirm payouts and other sensitive changes with it, without
  waiting for an SMS. One confirmation now covers 10 minutes of changes instead of 5.
- **Adding or changing where tenants pay now asks for a code**: M-Pesa paybills and tills, bank
  accounts. So do approving a remittance and recording one as paid.
- **Older copies of the staff app** can't add an M-Pesa or bank channel until they update
  (they show "Confirm it's you with a one-time code to continue"). Cash channels still work.
- No Legal or Compliance review is expected.

## Progress

### Built

- **Backend step-up with authenticator & 10-minute window** (`backend/src/modules/auth/tokens.service.ts`, `backend/src/modules/auth/two-factor.service.ts`, `backend/src/modules/auth/auth.service.ts`, `backend/src/modules/auth/auth.controller.ts`, `backend/src/common/logging/logger.options.ts`):
  - Increased `STEP_UP_TTL_SECONDS` from `5 * 60` to `10 * 60` (`600`s); sent `STEP_UP` OTP TTL stays 5 minutes, and step-up JWTs remain bound to both `userId` (`sub`) and `sessionId` (`sid`).
  - Added `GET /api/v1/auth/step-up` returning `{ authenticator, codeChannel, destinationMasked }` with no secrets exposed.
  - Renamed `TwoFactorService.verifyLoginTotp` to `verifyTotp` (keeping the atomic `User.totpLastStep` claim unchanged and shared across sign-in and step-up) and updated `AuthService.verifyAdminTwoFactor` and `AuthService.verifyStepUp` to use it.
  - Updated `POST /api/v1/auth/step-up/verify` (`StepUpVerifyDto` request and `{ stepUpToken, expiresAt }` response unchanged):
    - Enforces 10 attempts per user per hour (`step-up-verify:user:{id}`, distinct from `step-up:user:`), cleared on success (`429 RATE_LIMITED` over the limit).
    - Checks TOTP first when the user has an active authenticator (`matched` marks unused `STEP_UP` rows used via `where: { userId: user.id, purpose: 'STEP_UP', usedAt: null }`; `replayed_or_raced` throws `401 INVALID_CODE` immediately without trying the sent OTP; `no_match` falls through to `this.otp.verify(target, 'STEP_UP', code)` without catching/rewriting errors).
    - Works for authenticator users with neither phone nor email (`POST /auth/step-up/request` still returns `409 NO_CONTACT`). Recovery codes are not accepted.
  - Added `'req.headers["x-step-up"]'` and `'*.stepUpToken'` to Pino `REDACT_PATHS`.
- **Newly protected backend actions** (`backend/src/modules/payments/channels/channels.service.ts`, `backend/src/modules/agency/remittances.service.ts`):
  - `ChannelsService.create`: calls `requireStepUp()` after `checkProperties` and before `db.$transaction` when `kind` is `MPESA_PAYBILL`, `MPESA_TILL`, or `BANK_ACCOUNT`, or any of `shortcode`, `bankName`, `accountNumber`, `accountName` is non-empty after `optionalText`. Cash and cheque channels without those fields do not ask.
  - `ChannelsService.update`: calls `requireStepUp()` after `find(id)` and `checkProperties` and before `db.$transaction` when any of `shortcode`, `bankName`, `accountNumber`, `accountName` is present and `optionalText(dto[field]) !== before[field]`. Renaming, status changes, property changes, sending the existing value again, and `remove` do not ask.
  - `RemittancesService.approve`: calls `requireStepUp()` after `find(id)`, `DRAFT`, and `SAME_PERSON` checks and before `db.$transaction`.
  - `RemittancesService.pay`: calls `requireStepUp()` after `find(id)`, `APPROVED`, and future-`paidAt` checks and before `db.$transaction` (`markPaid` itself stays unguarded for async B2C completion webhooks).
- **Web step-up dialog & tests** (`frontend/src/features/auth/stepUpRules.ts`, `frontend/src/features/auth/StepUpProvider.tsx`, `frontend/src/features/auth/stepUp.test.ts` — Prettier not run on frontend files):
  - Added pure `stepUpDialogMode(options)` (`'authenticator' | 'sent-code'`) and `stepUpFallbackLabel(codeChannel)`.
  - Updated `StepUpDialog` to fetch `GET /auth/step-up` once on open: shows the authenticator prompt without sending an SMS/email when `authenticator: true` (with `"Send a code by SMS instead"` / `"Send a code by email instead"` when `codeChannel !== null` to switch to the sent-code view and start the countdown), and falls back to sending a code immediately when `authenticator: false` or when `GET /auth/step-up` fails.
- **Mobile step-up helper & staff channel creation** (`mobile/lib/core/widgets/step_up_prompt.dart`, `mobile/lib/features/staff/staff_api.dart`, `mobile/lib/features/staff/more/parity_screens.dart`, `mobile/lib/core/api/logging_interceptor.dart`, `mobile/test/core/step_up_prompt_test.dart`):
  - Added `withStepUp(context, run, {prompt})` and `StepUpCodeDialog` (requests a sent code on open, displays any `requestStepUp` error such as `NO_CONTACT` while keeping the 6-digit input and Confirm button usable for an authenticator code, retries `run(token)` at most once, and passes through cancelled prompts or non-`STEP_UP_REQUIRED` errors unchanged).
  - Updated `StaffApi.createChannel` to accept optional `stepUpToken` (`X-Step-Up`), wrapped `_addChannel` in `withStepUp` (suppressing an error snackbar when the user cancels the step-up dialog), and redacted `x-step-up` in `LoggingInterceptor`.
- **New E2E suite** (`backend/test/step-up.e2e-spec.ts`):
  - Added 11 E2E tests covering cases 1–11 (including fake-time 9m vs 11m window, cross-session rejection, sign-in → step-up TOTP replay rejection, `userId`-based unused `STEP_UP` cleanup after contact change, 10/hr rate limit + recovery after 1h, uniform `INVALID_CODE` error payloads, no-contact TOTP verification, payment channels matrix, remittances matrix, table-driven check of all 10 listed actions, and mobile request/verify shapes).

### Not added in this slice

- Creating or deleting a role (assigning roles in `users.service.ts` and changing role permissions in `roles.service.ts` `update` already ask for step-up).
- Deposit refunds recorded by hand (covered by maker–checker approvals in Phase 26, slice 3).
- API keys (waiting for Phase 25).
- Maker–checker approvals (`ApprovalRule` / `ApprovalRequest`, Phase 26, slice 3).

### Existing E2E calls edited to add `X-Step-Up` (13 files, 17 calls)

1. `backend/test/agency.e2e-spec.ts`:
   - `POST /remittances/${r.id}/approve` by `abe` (line 353)
   - `POST /remittances/${r.id}/pay` by `abe` (line 357)
2. `backend/test/banks-payouts.e2e-spec.ts`:
   - `POST /payment-channels` (`BANK_ACCOUNT`) in `portfolio()` (line 146)
   - `POST /remittances/${r.id}/approve` by `abe` in `remittance()` (line 431)
3. `backend/test/deposit-refund-payout.e2e-spec.ts`:
   - `POST /remittances/${rem.id}/approve` by `abe` (line 928)
4. `backend/test/estate-owners.e2e-spec.ts`:
   - `POST /payment-channels` (`MPESA_PAYBILL`) in test 6 (line 1163)
   - `POST /payment-channels` (`MPESA_PAYBILL`) in test 9 (line 1322)
5. `backend/test/funds-budgets.e2e-spec.ts`:
   - `POST /payment-channels` (`BANK_ACCOUNT`) in `setUpFourUnitEstate()` (line 247)
6. `backend/test/levies.e2e-spec.ts`:
   - `POST /payment-channels` (`BANK_ACCOUNT`) in `setUpEstate()` (line 274)
7. `backend/test/mpesa.e2e-spec.ts`:
   - `POST /payment-channels` (`MPESA_PAYBILL`) in `setup()` (line 135)
   - `POST /payment-channels` (`MPESA_PAYBILL`) in `'Daraja credentials are write-only...'` (line 215)
8. `backend/test/payments.e2e-spec.ts`:
   - `POST /payment-channels` (`MPESA_PAYBILL`) in `tenantWithInvoices(s)` (line 128)
9. `backend/test/phase-14-slice-4.e2e-spec.ts`:
   - `POST /payment-channels` (`MPESA_PAYBILL`) in `setUpStkChannel(s, step)` (line 175)
10. `backend/test/stays-listings.e2e-spec.ts`:
    - `POST /api/v1/payment-channels` (`MPESA_PAYBILL`) in `'tells the host whether guests can pay...'` (line 294)
11. `backend/test/stays-payments.e2e-spec.ts`:
    - `POST /payment-channels` (`MPESA_PAYBILL`) in `setup()` (line 126)
12. `backend/test/stays-public.e2e-spec.ts`:
    - `POST /payment-channels` (`MPESA_PAYBILL`) in `setupHost()` (line 192)
13. `backend/test/tenant-portal.e2e-spec.ts`:
    - `POST /payment-channels` (`MPESA_PAYBILL`) in `setup()` (line 129)

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e`:
  - `prettier --check`, `tsc --noEmit`, `oxlint --type-aware --deny-warnings` (`0` warnings, `0` errors), and `npm run test` (`74/74` unit suites / `403` tests) — **all passed**.
  - `npm run test:e2e`: **`56/57` suites (`460/461` tests) passed**, including `test/step-up.e2e-spec.ts` (`11/11`), `test/two-factor.e2e-spec.ts`, and all 13 header-updated suites. The 1 failing test is an unrelated calendar date-bomb in untouched `backend/test/stays-ops.e2e-spec.ts:132`, which hardcodes `checkIn: '2026-12-01', checkOut: '2026-12-03'` and then updates `checkIn` to `nairobiToday()` (`'2026-12-03'` today), violating `bookings_dates` (`checkOut > checkIn`). Left untouched per Rule 7.
- `cd frontend && npx tsc -b && npm run lint && npm run test` (plus `npm run build`) — **passed** (`0` warnings/errors across 448 files; `76/76` test suites / `811` tests passed; production Vite + PWA build succeeded).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (`0` files reformatted; `No issues found!`; `333/333` tests passed).

### Fixed after review (Claude)

- **`stays-ops` date bomb (existing test, not this slice).** `stays-ops.e2e-spec.ts` booked fixed
  dates (1–3 December 2026, then 5–7 and 10–12 December) and moved the first check-in to today, so
  from 3 December 2026 check-in equalled check-out and the database refused it. The suite now books
  relative to today (`day(n)`: the first stay ends tomorrow, the next starts in 3 days, the public
  booking in 8). Test-only change; the full e2e run is green again.
- **Reviewed and accepted as built:** the edits to existing suites are header-only, apart from moving
  each `stepUp(...)` call above the channel create and giving `payments.e2e-spec.ts`'s local `post`
  helper a headers argument, both needed to send the header. Mutation checks on the new rules each
  fail the test that should catch them:
  - channel update never asking → test 8;
  - channel update asking when the value is unchanged → test 8;
  - cash create with an account number not asking → test 8;
  - the verify limit raised → test 6;
  - the limit not reset on success → test 6;
  - unused sent codes not marked used after an authenticator code → test 2;
  - remittance `pay` without step-up → tests 9 and 10.
- **Checks after review:** backend Prettier, tsc, lint, unit (403) and e2e (57 files, 461 tests) all
  pass; frontend tsc, lint and tests (811) pass; mobile format, analyze and tests (333) pass.

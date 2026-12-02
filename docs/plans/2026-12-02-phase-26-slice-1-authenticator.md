# Phase 26, slice 1: authenticator apps, recovery codes and remembered devices

The first of three slices. Spec: `docs/specs/2026-11-24-roadmap-features-design.md` §13 (Phase
26). Plan and decisions: `docs/plans/2026-12-02-phase-26-plan.md` (read the Decisions first).

Claude reviews the result against this file.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed under "What to build".** No other features, screens or
   refactors. Ideas go in the Progress note at the bottom.
3. **Before writing code**, reply with:
   - the files you will add or change, and the migration;
   - how a TOTP code is checked (time steps, the window, replay), and where the secret is kept;
   - the sign-in flow for each case: no second step; the SMS or email code (as today); an
     authenticator; a recovery code; a remembered browser;
   - how recovery codes and remembered-device tokens are stored, and when they stop working;
   - what the mobile app sees (it must keep working unchanged).

   Stop if it doesn't match this brief.
4. Every test under "Tests that must exist" is required, including the failure cases.
5. Finish by filling in the **Progress** section at the bottom of this file.
6. Don't touch `hodi_app/`. Customer-facing text says KodiHQ.
7. **Nothing changes for anyone who doesn't turn this on.**
   - Someone without an authenticator signs in exactly as today (no second step, or the SMS or
     email code if their organisation or KodiHQ asks for one).
   - Sign-in with a one-time code (no password) is unchanged for everyone.
   - The mobile app keeps working without any change.
   - Existing e2e suites pass **unedited**.
   - API changes are additive only. New fields are optional or have defaults.
8. **Security.**
   - The TOTP secret, recovery codes and remembered-device tokens never appear in logs, audit
     entries or any response after setup.
   - Every code check is rate-limited and uses constant-time comparison.
   - Wrong-code errors don't say which kind of code was wrong.

## What already exists (use it, don't rebuild)

- **Second code at sign-in:** `AuthService.login` (`backend/src/modules/auth/auth.service.ts`)
  returns `{ requiresTwoFactor, challengeToken, expiresAt, channel, destinationMasked }` when
  KodiHQ staff (`PlatformSettings.requireAdminTwoFactor`) or an organisation's staff
  (`staffNeedSecondCode`, `staff-two-factor.ts`) need one. It sends an `ADMIN_2FA` code by SMS
  or email. `verifyAdminTwoFactor` (`POST /auth/login/2fa`) checks it and starts the session.
- **Tokens:** `TokensService.signAdminTwoFactorChallenge` / `verifyAdminTwoFactorChallenge`
  (15 minutes).
- **Step-up:** `requireStepUp()` (`auth/decorators.ts`); the web's `StepUpProvider` answers
  `403 STEP_UP_REQUIRED`.
- **Crypto:** `FieldCipher` (`common/crypto/field-cipher.ts`, AES-256-GCM with a context string);
  `randomToken`, `sha256`, `hashCode`, `safeEqualHex` (`auth/crypto.ts`).
- **Rate limits:** `RateLimitService.hit` as used in `login` and `verifyAdminTwoFactor`.
- **Sessions:** `SessionsService.start`; the web refresh cookie (`hodi_rt`, httpOnly,
  SameSite=Strict, path `/api/v1/auth`); `describeDevice` (`auth/devices.ts`); "My devices"
  (`/me/sessions`, `frontend/src/features/account/Devices.tsx`); new-device alerts.
- **Web:** `LoginPage.tsx` (the `admin-2fa` step), `AccountPage.tsx`,
  `settings/OrganizationPage.tsx` (the staff two-factor rule).
- **Mobile:** `session_controller.dart` posts `/auth/login` and `/auth/login/2fa` with a 6-digit
  code and reads `channel` and `destinationMasked`.

## What to build

### A. Data (one migration, `20270102090000_authenticator`)

- **`User`:**
  - `totpSecretEnc Bytes?`: the confirmed secret, encrypted with `FieldCipher` using the
    context `user-totp:{userId}`;
  - `twoFactorEnabledAt DateTime?`: when the authenticator was confirmed (null means off);
  - `totpLastStep Int?`: the last accepted time step, so a code can't be used twice;
  - `totpPendingEnc Bytes?` and `totpPendingAt DateTime?`: a secret being set up, valid for 15
    minutes.
- **New `RecoveryCode`:** `id`, `userId`, `codeHash` (unique), `usedAt?`, `createdAt`. Cascade on
  user delete.
- **New `TrustedDevice`:** `id`, `userId`, `tokenHash` (unique), `userAgent?`, `ip?`,
  `createdAt`, `lastUsedAt`, `expiresAt` (30 days), `revokedAt?`. Cascade on user delete.
- **`PlatformSettings.requireAdminTwoFactor`:** the migration runs
  `UPDATE "platform_settings" SET "requireAdminTwoFactor" = true WHERE "id" = 1`.
  - The row was created by an earlier migration, so live and fresh databases both end up on.
  - **Leave the column default `false`.** The e2e suites empty this table, and some code
    upserts the row. A `true` default would turn two-factor on in the middle of unrelated
    suites.
- No new permission keys. These models aren't org-scoped.

### B. TOTP (`backend/src/modules/auth/totp.ts`, pure)

- `newTotpSecret()`: 20 random bytes, base32 (RFC 4648, no padding).
- `totpCode(secretBase32, step)` and `checkTotp(secretBase32, code, nowMs, lastStep)`:
  - RFC 6238 with HMAC-SHA-1, 6 digits, 30-second steps;
  - accepts the current step and one step either side;
  - rejects a step at or before `lastStep`;
  - returns the matched step or null; compares in constant time.
- `otpauthUrl(secret, account, issuer = 'KodiHQ')`: the `otpauth://totp/...` link. The account
  label is the person's email, or their phone if they have no email.
- `newRecoveryCodes()`: 10 codes like `7KQ4-M2XD`, from an alphabet without look-alikes
  (no 0/O, 1/I/L). `normaliseRecoveryCode` ignores case, spaces and the dash.

### C. Setting up and turning off (web account page; `/me` endpoints)

Only for people who are active staff of an organisation or KodiHQ staff. Anyone else → 403
`TWO_FACTOR_NOT_AVAILABLE`.

- `GET /me/two-factor` → `{ available, authenticator: { enabledAt } | null,
  recoveryCodesLeft, required: 'NONE' | 'ORGANISATION' | 'KODIHQ', trustedDevices: [{ id,
  device, createdAt, lastUsedAt, expiresAt }] }`. `device` comes from `describeDevice`.
- `POST /me/two-factor/authenticator` (**step-up**) → `{ secret, otpauthUrl, expiresAt }`. It
  stores the secret as pending (15 minutes) and replaces any earlier pending one. If an
  authenticator is already on → 409 `AUTHENTICATOR_ALREADY_ON`.
- `POST /me/two-factor/authenticator/confirm` `{ code }`:
  - checks the code against the pending secret; a wrong code → 422 on `code`, an expired
    setup → 409 `SETUP_EXPIRED`;
  - moves the secret to `totpSecretEnc`, sets `twoFactorEnabledAt` and `totpLastStep`;
  - replaces any recovery codes with 10 new ones and returns them **once**:
    `{ recoveryCodes: string[] }`.
- `DELETE /me/two-factor/authenticator` (**step-up**): clears the secret, recovery codes and
  remembered devices. Allowed even when an organisation requires two-factor; the SMS or email
  code applies again.
- `POST /me/two-factor/recovery-codes` (**step-up**, authenticator on) → 10 new codes, once. The
  old ones stop working.
- `DELETE /me/trusted-devices/:id` and `DELETE /me/trusted-devices` (all).
- Audit: `two_factor.enable`, `.disable`, `.recovery_codes`, `.trusted_device_revoke`. Never
  log the secret or the codes.
- Changing the password (`POST /me/password`, and a reset) revokes the person's remembered
  devices.

### D. Sign-in

**Who gets a second step after a correct password:**
- KodiHQ staff when `requireAdminTwoFactor` is on;
- organisation staff under the `staffTwoFactor` rule;
- **and anyone with an authenticator turned on.**

**Unless they're on a remembered browser:**
- On the web only, and never for KodiHQ staff.
- The token comes from a new httpOnly cookie `hodi_td` (SameSite=Strict, path
  `/api/v1/auth`, 30 days).
- It must match an unrevoked, unexpired `TrustedDevice` of that user. Then the session starts
  at once and `lastUsedAt` is updated.

**The challenge:**
- **With an authenticator on and `client` = web:**
  - no code is sent;
  - the challenge adds `method: 'AUTHENTICATOR'` and `fallbackAvailable: boolean` (true when
    the person has a phone or email);
  - `channel` and `destinationMasked` still describe where a fallback code would go.
- **Otherwise (no authenticator, or `client` = mobile):**
  - exactly as today: the code is sent, and the challenge adds `method: 'CODE'`;
  - so the app keeps working.
- **`POST /auth/login/2fa/send-code` `{ challengeToken }`:** sends the SMS or email fallback
  code for a web authenticator challenge. It is rate-limited like the existing code requests.

**`POST /auth/login/2fa`:**
- `code` now accepts:
  - a 6-digit code: the sent `ADMIN_2FA` code, or the authenticator code (either is
    accepted);
  - or a recovery code (`XXXX-XXXX`, case and dash ignored). A recovery code is used once,
    and the session's audit entry says so (`method: 'password+recovery'`).
- New optional `rememberDevice: boolean`, web only and not for KodiHQ staff. It creates a
  `TrustedDevice` and sets the `hodi_td` cookie.
- Audit `auth.login` with `method`: `password+2fa` (the sent code, as today),
  `password+authenticator`, `password+recovery` or `password+trusted-device`.
- **Wrong codes:**
  - 5 wrong codes on one challenge end it, and the person must sign in again;
  - the existing per-IP limit stays;
  - the error is the same `INVALID_CODE` whatever kind of code was tried.
- **Recovery codes running low:** when 2 or fewer are left after a recovery-code sign-in, the
  person gets an in-app notice to make new ones.

### E. KodiHQ staff default

- `requireAdminTwoFactor` is turned on by the migration (A). The platform settings screen
  still lets the superadmin turn it off; nothing else changes there.

### F. Screens (web)

- **Account page: a "Two-step sign-in" card** (shown when `available`):
  - **Off:** "Set up an authenticator app". The step-up dialog comes first, then a sheet with
    the QR code (drawn in the browser with `qrcode`), the secret to type in by hand, and a
    6-digit field.
  - **After confirming:** the 10 recovery codes, with "Copy" and "Download (.txt)", and a "I've
    saved these codes" box before closing.
  - **On:** when it was set up, how many recovery codes are left, "Make new recovery codes",
    and "Turn off" (with confirmation).
  - **Remembered browsers:** each with "Forget", plus "Forget all".
  - When `required` isn't `NONE`, a line says who requires it and that the SMS or email code
    is used without an authenticator.
- **Sign-in:**
  - for `method: 'AUTHENTICATOR'`: "Enter the 6-digit code from your authenticator app", and
    "Send a code by SMS/email instead";
  - for either method: a "Use a recovery code" link, which switches to a recovery-code field;
  - "Remember this browser for 30 days" (not shown to KodiHQ staff: the challenge says so with
    `rememberAvailable: boolean`).
- Pure helpers with tests: the recovery-code formatter and normaliser, the "who requires it"
  text, and the download file content.

### Not in this slice

- Step-up with the authenticator and the 10-minute window (slice 2).
- Approvals (slice 3).
- Setting up an authenticator in the mobile app, and asking for it after a one-time-code
  sign-in.
- Passkeys and hardware keys.

## Tests that must exist

**Backend unit:**

1. `totp.ts`:
   - the RFC 6238 Appendix B SHA-1 vectors (6-digit truncation of the 8-digit values);
   - one step either side is accepted, two isn't;
   - a step at or before `lastStep` is rejected;
   - base32 round trip.
2. Recovery codes: 10 unique codes from the alphabet; normalising ignores case, spaces and the
   dash.

**Backend e2e: new `backend/test/two-factor.e2e-spec.ts`.**

3. **Setup:**
   - start needs step-up;
   - a wrong code → 422, and an expired setup → 409 `SETUP_EXPIRED`;
   - confirm returns 10 codes once;
   - `GET /me/two-factor` never returns the secret or codes;
   - a tenant-only user → 403.
4. **Sign-in with an authenticator** (web):
   - no code is sent, and the challenge has `method: 'AUTHENTICATOR'`;
   - a correct authenticator code signs in, and the same code again → `INVALID_CODE`;
   - `send-code` then the sent code also signs in.
5. **Recovery code:** it signs in once, the second use fails, and lowercase without the dash
   works.
6. **Wrong codes:** 5 wrong codes end the challenge; the 6th try with a correct code fails.
7. **Remembered browser:**
   - `rememberDevice` sets `hodi_td`, and the next password sign-in with it skips the second
     step;
   - "Forget" and a password change each stop it working;
   - it isn't offered or honoured for KodiHQ staff;
   - an expired one is ignored.
8. **Mobile unchanged:**
   - with `client: 'mobile'`, a person with an authenticator still gets a sent code
     (`method: 'CODE'`);
   - either that code or an authenticator code signs in;
   - a person without one sees exactly today's response plus `method`.
9. **Turning off:**
   - needs step-up, and clears recovery codes and remembered browsers;
   - the next sign-in follows the organisation's rule again (the SMS or email code, or none).
10. **KodiHQ staff with an authenticator:** with `requireAdminTwoFactor` on, an operator
    with an authenticator gets `method: 'AUTHENTICATOR'` and `rememberAvailable: false`, and a
    `hodi_td` cookie is ignored for them.
11. **One-time-code sign-in is unchanged** for a person with an authenticator.
12. **Nothing else changed:** every existing e2e suite passes unedited.

**Web:**

13. The helpers in F, and the sign-in step's three variants (authenticator, sent code, recovery
    code).

## Checks before handing back

```bash
cd backend  && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e
cd frontend && npx tsc -b && npm run lint && npm run test
cd mobile   && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test
```

Report any check you could not run and why.

## Notes for the owner

- Staff and KodiHQ staff can protect their sign-in with an authenticator app (Google
  Authenticator, Microsoft Authenticator, 1Password and so on). They get 10 one-time recovery
  codes and can have a browser remembered for 30 days.
- **KodiHQ staff will be asked for a second code at sign-in from this release** (on by default,
  as the spec decided). Make sure every operator account has a working email or phone first.
- The web app gets one new dependency, `qrcode` (MIT), to draw the setup QR code in the browser.
- **Key rotation (`JWT_SECRET`):** recovery-code hashes are keyed with `JWT_SECRET` (same HMAC
  scheme as `OtpCode`). Rotating `JWT_SECRET` invalidates all existing recovery codes — affected
  users sign in with the SMS or email fallback code and then make a fresh set of recovery codes.
- **Security:** please look at the recovery codes and remembered browsers before release. No
  Legal or Compliance review is expected.

## Progress

### Built

- **Schema & migration** (`backend/prisma/schema.prisma`, `backend/prisma/migrations/20270102090000_authenticator/migration.sql`):
  - Added `totpSecretEnc`, `twoFactorEnabledAt`, `totpLastStep`, `totpPendingEnc`, and `totpPendingAt` on `User`.
  - Added `RecoveryCode` (`recovery_codes`) and `TrustedDevice` (`trusted_devices`) with `onDelete: Cascade` to `User` (neither added to `ORG_SCOPED_MODELS`).
  - Flipped existing `PlatformSettings` (`id = 1`) `requireAdminTwoFactor` to `true` in the migration while keeping the column default `false` so fresh test truncates do not affect unrelated suites.
- **Pure TOTP & recovery-code helper** (`backend/src/modules/auth/totp.ts`, `backend/src/modules/auth/totp.spec.ts`):
  - RFC 4648 base32 encode/decode, 20-byte random secret (`newTotpSecret`), RFC 6238 HMAC-SHA1 6-digit 30-second TOTP (`totpStep`, `totpCode`, `checkTotp` with ±1 step window, constant-time candidate checks, and `lastStep` replay guard), `otpauthUrl(..., issuer = 'KodiHQ')`, and 10 unambiguous `XXXX-XXXX` recovery codes (`newRecoveryCodes`, `normaliseRecoveryCode`, `isValidNormalisedRecoveryCode`).
- **Two-factor & sign-in backend** (`backend/src/modules/auth/two-factor.service.ts`, `backend/src/modules/auth/auth.service.ts`, `backend/src/modules/auth/auth.controller.ts`, `backend/src/modules/auth/auth.dto.ts`, `backend/src/modules/auth/tokens.service.ts`, `backend/src/modules/auth/account-deletion.service.ts`, `backend/src/modules/identity.module.ts`, `backend/src/common/logging/logger.options.ts`):
  - `GET /api/v1/me/two-factor` (returns `200` with `available: false` for tenant/landlord-only users; never exposes secrets, `otpauthUrl`, recovery codes, or device tokens).
  - `POST /api/v1/me/two-factor/authenticator` (step-up required; `403 TWO_FACTOR_NOT_AVAILABLE` when ineligible; `409 AUTHENTICATOR_ALREADY_ON` if already on; 15-minute `FieldCipher`-encrypted pending secret).
  - `POST /api/v1/me/two-factor/authenticator/confirm` (rate-limited; `409 SETUP_EXPIRED` after 15 minutes; `422` on wrong code; enables TOTP, generates 10 HMAC-hashed recovery codes returned once, audits `two_factor.enable`).
  - `DELETE /api/v1/me/two-factor/authenticator` (always allowed with step-up; clears TOTP columns, deletes recovery codes and trusted devices, audits `two_factor.disable`).
  - `POST /api/v1/me/two-factor/recovery-codes` (step-up required; replaces unused codes with 10 new codes returned once, audits `two_factor.recovery_codes`).
  - `DELETE /api/v1/me/trusted-devices/:id` and `DELETE /api/v1/me/trusted-devices` (clears `hodi_td` cookie on bulk revoke).
  - `POST /api/v1/auth/login` & `POST /api/v1/auth/login/2fa` & `POST /api/v1/auth/login/2fa/send-code`:
    - Web users with an authenticator get `method: 'AUTHENTICATOR'` without pre-sending SMS/email; `send-code` delivers SMS/email on demand (KodiHQ staff follow `PlatformSettings.adminTwoFactorChannel`; organisation staff prefer SMS when a phone exists, else email).
    - Mobile (`client: 'mobile'` in the request body) continues to receive a sent code (`method: 'CODE'`) with the exact existing response shape plus `method`, and `POST /auth/login/2fa` accepts either the sent code or a valid TOTP code.
    - Challenge tokens include a `jti`, enforce a 5-wrong-attempt ceiling, and are strictly single-use once a session is issued.
    - TOTP replay (`step <= totpLastStep` or lost atomic `totpLastStep` update) counts as a wrong attempt and returns uniform `401 INVALID_CODE` (identical code and message across wrong 6-digit, replayed TOTP, wrong recovery, and used recovery codes).
    - Recovery codes are single-use and emit an in-app `RECOVERY_CODES_LOW` notification when `<= 2` unused codes remain.
    - Remembered browsers (`hodi_td`, `httpOnly`, `sameSite: 'strict'`, `path: '/api/v1/auth'`, 30 days) skip the second step on web for non-operator accounts and are invalidated on Forget, Forget all, authenticator disable, password change/reset, account closure/purge, or 30-day expiry.
- **Web UI & tests** (`frontend/package.json`, `frontend/src/lib/auth/types.ts`, `frontend/src/features/auth/authErrors.ts`, `frontend/src/features/account/twoFactorRules.ts`, `frontend/src/features/auth/TwoFactorSignInStep.tsx`, `frontend/src/features/auth/LoginPage.tsx`, `frontend/src/features/account/TwoFactorSection.tsx`, `frontend/src/features/account/AccountPage.tsx`, `frontend/src/features/account/twoFactor.test.ts`):
  - Added `qrcode` + `@types/qrcode` for client-side QR rendering during authenticator setup, manual secret copy, 6-digit confirmation, one-time 10-code sheet with Copy, Download `.txt`, and `"I've saved these codes"` gate, recovery-code regeneration, Turn off, Remembered browsers list (`Forget` / `Forget all`), and `"who requires it"` status copy.
  - Updated `/login` second step for `AUTHENTICATOR`, `CODE` (`POST /auth/login/2fa/send-code`), and `RECOVERY` entry modes plus `"Remember this browser for 30 days"` when `rememberAvailable` is true.
- **Backend E2E suite** (`backend/test/two-factor.e2e-spec.ts`):
  - Added 9 E2E tests covering cases 3–11, single-use challenges, TOTP replay rejection, `send-code` channel routing, uniform `INVALID_CODE` messages, `RECOVERY_CODES_LOW` notifications, remembered browser lifecycle, mobile compatibility, operator `hodi_td` ignore, and passwordless OTP login invariance.

### Not built (out of scope for slice 1)

- Step-up verification with an authenticator code and the 10-minute step-up window (Phase 26, slice 2). The organisation rule for staff (`Organization.staffTwoFactor`) already existed.
- Maker–checker approvals (Phase 26, slice 3).
- Mobile authenticator setup screen or mobile changes (`mobile/` untouched).
- Passkeys / WebAuthn, hardware keys, or per-user recovery email.

### Notes & design details

- **Recovery-code HMAC key (`JWT_SECRET`):** Recovery codes are hashed with `hashCode(env.JWT_SECRET, normalisedCode, 'recovery:' + userId)` (same primitive as `OtpCode`). Rotating `JWT_SECRET` invalidates existing recovery codes; users then sign in with the SMS/email fallback code and generate a new set of recovery codes.

### Checks run

- `cd backend && npx prettier --check "src/**/*.ts" "test/**/*.ts" && npx tsc --noEmit && npm run lint && npm run test && npm run test:e2e` — **passed** (`0` lint warnings/errors; `74/74` unit test suites / `403` tests passed; `56/56` E2E suites / `449` tests passed, with all 55 pre-existing E2E suites unedited).
- `cd frontend && npx tsc -b && npm run lint && npm run test` (plus `npm run build`) — **passed** (`0` lint warnings/errors across 446 files; `75/75` unit test suites / `807` tests passed; production Vite + PWA build succeeded).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test && flutter analyze --fatal-infos && flutter test` — **passed** (`0` files reformatted; `No issues found!`; `330/330` tests passed).

## Fixed after review (Claude)

1. **Second-step codes are now limited per person, not only per address and per challenge.**
   A correct password gives a fresh challenge every time (5 tries each), so someone holding the
   password could keep guessing authenticator codes from many addresses. `POST /auth/login/2fa`
   now also counts tries per person: 20 an hour (`TWO_FACTOR_TRIES_PER_HOUR`), cleared when they
   sign in successfully. Over the limit the answer is the usual `429 RATE_LIMITED`. Test 6b
   (20 wrong codes over 4 challenges with the address counters cleared, then refused even with
   the right code, then let in an hour later) fails without the limit.
2. **Closing the code dialog on the Account card no longer shows an error.** The card checked
   for an error message the API client never produces (the client re-throws the server's
   `STEP_UP_REQUIRED`), so cancelling showed an error toast. Now `stepUpDeclined()` in
   `twoFactorRules.ts` recognises it; covered by a web test that fails with the old check.
3. **Flaky sign-in audit checks in the e2e suite.** Four checks read "the latest `auth.login`
   entry" by `createdAt`, but sign-ins in one test often share a millisecond, so test 7 failed
   intermittently. They now count entries by method (`loginMethodCount`); the suite passed four
   runs in a row.
4. Progress corrected: mobile sends `client: 'mobile'` in the body (not a header), and the
   organisation rule for staff already existed before this phase.

Checked and left as built:
- TOTP matches the RFC 6238 vectors, checks one step either side in constant time, and claims
  the step in the database so a code works once, even across two requests at the same moment.
- Secrets are encrypted per user and never returned after setup; recovery codes and
  remembered-browser tokens are stored only as hashes; logs redact the new fields.
- A challenge ends after 5 tries and is single-use; every kind of wrong code gets the same
  `INVALID_CODE`.
- Remembered browsers are web only, never for KodiHQ staff, tied to the person, and stop working
  on Forget, turning the authenticator off, a password change or reset, account closure, or
  after 30 days.
- The mobile app sends `client: 'mobile'` on sign-in, so it still gets a code by SMS or email
  and needs no change.
- `qrcode` 1.5.4 is MIT and draws the QR code in the browser; the secret goes nowhere else.


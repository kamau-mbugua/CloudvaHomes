import { ApiError, STEP_UP_REQUIRED } from '../../lib/api/client';
import type { AdminTwoFactorChallenge, TwoFactorRequiredBy } from '../../lib/auth/types';

export type TwoFactorEntryMode = 'authenticator' | 'code' | 'recovery';

const RECOVERY_NORMALISED_RE = /^[2-9A-HJ-KM-NP-Z]{8}$/;

/** Strips spaces and dashes and upper-cases a recovery code (`"7kq4 m2xd"` → `"7KQ4M2XD"`). */
export function normaliseRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/** Formats typed recovery-code input as `XXXX-XXXX` (upper-case, up to 8 characters). */
export function formatRecoveryCode(raw: string): string {
  const clean = raw.replace(/[^0-9A-Za-z]/g, '').toUpperCase().slice(0, 8);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

/** True when `raw` normalises to an 8-character code from the unambiguous recovery alphabet. */
export function isRecoveryCodeInput(raw: string): boolean {
  return RECOVERY_NORMALISED_RE.test(normaliseRecoveryCode(raw));
}

/** Groups a base32 TOTP secret into 4-character blocks for manual entry. */
export function formatSecretGroups(secret: string): string {
  const clean = secret.replace(/\s+/g, '').toUpperCase();
  return clean.match(/.{1,4}/g)?.join(' ') ?? clean;
}

/** Plain-English note naming who requires two-step sign-in when `required !== 'NONE'`. */
export function twoFactorRequiredText(required: TwoFactorRequiredBy): string | null {
  if (required === 'KODIHQ') {
    return 'KodiHQ requires two-step sign-in for platform staff. Without an authenticator app, we send a 6-digit code by email or SMS.';
  }
  if (required === 'ORGANISATION') {
    return 'Your organisation requires two-step sign-in. Without an authenticator app, we send a 6-digit code by SMS or email.';
  }
  return null;
}

/** Builds the plain-text `.txt` file content for downloading recovery codes. */
export function buildRecoveryCodesDownloadText(
  codes: readonly string[],
  accountLabel?: string | null,
): string {
  const lines = [
    'KodiHQ — Two-step sign-in recovery codes',
    ...(accountLabel ? [`Account: ${accountLabel}`] : []),
    '',
    'Keep these codes somewhere safe. Each code can be used once to sign in if you cannot reach your authenticator app or phone.',
    '',
    ...codes.map((c, idx) => `${String(idx + 1).padStart(2, ' ')}. ${c}`),
    '',
  ];
  return lines.join('\n');
}

export interface TwoFactorStepViewModel {
  entryMode: TwoFactorEntryMode;
  heading: string;
  lede: string;
  inputKind: 'digits' | 'recovery';
  fieldLabel: string;
  submitLabel: string;
  channelLabel: 'SMS' | 'email';
  showSendFallbackCode: boolean;
  showResendCode: boolean;
  showUseRecoveryCode: boolean;
  backToSixDigitMode: 'authenticator' | 'code' | null;
  showRememberBrowser: boolean;
}

/** Initial entry mode when a `requiresTwoFactor` challenge arrives from `/auth/login`. */
export function initialTwoFactorEntryMode(
  challenge: Pick<AdminTwoFactorChallenge, 'method'>,
): TwoFactorEntryMode {
  return challenge.method === 'AUTHENTICATOR' ? 'authenticator' : 'code';
}

/** Pure descriptor for the three second-step sign-in variants (`authenticator`, `code`, `recovery`). */
export function describeTwoFactorStep(
  challenge: AdminTwoFactorChallenge,
  entryMode: TwoFactorEntryMode,
  opts: { fallbackSent?: boolean } = {},
): TwoFactorStepViewModel {
  const channelLabel = challenge.channel === 'SMS' ? 'SMS' : 'email';
  const defaultDigitMode: 'authenticator' | 'code' =
    challenge.method === 'AUTHENTICATOR' && !opts.fallbackSent ? 'authenticator' : 'code';
  const showRememberBrowser = Boolean(challenge.rememberAvailable);

  if (entryMode === 'recovery') {
    return {
      entryMode: 'recovery',
      heading: 'Use a recovery code',
      lede: 'Enter one of the 8-character recovery codes you saved when you set up your authenticator app. Each code works once.',
      inputKind: 'recovery',
      fieldLabel: 'Recovery code',
      submitLabel: 'Verify & sign in',
      channelLabel,
      showSendFallbackCode: false,
      showResendCode: false,
      showUseRecoveryCode: false,
      backToSixDigitMode: defaultDigitMode,
      showRememberBrowser,
    };
  }

  if (entryMode === 'authenticator') {
    return {
      entryMode: 'authenticator',
      heading: 'Confirm it’s you',
      lede: 'Enter the 6-digit code from your authenticator app.',
      inputKind: 'digits',
      fieldLabel: 'Authenticator code',
      submitLabel: 'Verify & sign in',
      channelLabel,
      showSendFallbackCode: challenge.fallbackAvailable !== false && Boolean(challenge.destinationMasked),
      showResendCode: false,
      showUseRecoveryCode: true,
      backToSixDigitMode: null,
      showRememberBrowser,
    };
  }

  return {
    entryMode: 'code',
    heading: 'Confirm it’s you',
    lede: `Enter the 6-digit verification code sent via ${channelLabel} to ${challenge.destinationMasked}.`,
    inputKind: 'digits',
    fieldLabel: 'Verification code',
    submitLabel: 'Verify & sign in',
    channelLabel,
    showSendFallbackCode: false,
    showResendCode: true,
    showUseRecoveryCode: true,
    backToSixDigitMode:
      challenge.method === 'AUTHENTICATOR' ? 'authenticator' : null,
    showRememberBrowser,
  };
}

/**
 * True when the person closed the code dialog instead of confirming. The API client then
 * re-throws the server's original `STEP_UP_REQUIRED`, so there is nothing to report.
 */
export function stepUpDeclined(err: unknown): boolean {
  return err instanceof ApiError && err.code === STEP_UP_REQUIRED;
}

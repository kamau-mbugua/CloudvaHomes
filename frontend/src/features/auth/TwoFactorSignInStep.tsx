import type { FormEvent } from 'react';
import type { AdminTwoFactorChallenge } from '../../lib/auth/types';
import {
  describeTwoFactorStep,
  formatRecoveryCode,
  type TwoFactorEntryMode,
} from '../account/twoFactorRules';
import { CodeInput } from './CodeInput';

export interface TwoFactorSignInStepProps {
  challenge: AdminTwoFactorChallenge;
  entryMode: TwoFactorEntryMode;
  fallbackSent: boolean;
  code: string;
  recoveryCode: string;
  rememberDevice: boolean;
  error: string | null;
  verifying: boolean;
  sendingCode: boolean;
  onCodeChange: (next: string) => void;
  onRecoveryCodeChange: (next: string) => void;
  onRememberDeviceChange: (checked: boolean) => void;
  onSwitchEntryMode: (mode: TwoFactorEntryMode) => void;
  onSendFallbackCode: () => void;
  onResendCode: () => void;
  onBackToPassword: () => void;
  onSubmit: (event: FormEvent) => void;
}

/**
 * Second-step sign-in form (`POST /auth/login/2fa`) supporting all three variants:
 * - `authenticator`: 6-digit TOTP code + fallback SMS/email trigger + recovery-code switch;
 * - `code`: 6-digit SMS/email code + resend + recovery-code switch;
 * - `recovery`: 8-character `XXXX-XXXX` recovery code + back to 6-digit code;
 * plus `"Remember this browser for 30 days"` when `challenge.rememberAvailable` is true.
 */
export function TwoFactorSignInStep({
  challenge,
  entryMode,
  fallbackSent,
  code,
  recoveryCode,
  rememberDevice,
  error,
  verifying,
  sendingCode,
  onCodeChange,
  onRecoveryCodeChange,
  onRememberDeviceChange,
  onSwitchEntryMode,
  onSendFallbackCode,
  onResendCode,
  onBackToPassword,
  onSubmit,
}: TwoFactorSignInStepProps) {
  const vm = describeTwoFactorStep(challenge, entryMode, { fallbackSent });
  const busy = verifying || sendingCode;

  return (
    <form className="au__form" onSubmit={onSubmit} key="admin-2fa">
      <div className="au__step">
        <h1>{vm.heading}</h1>
        <p className="au__lede">{vm.lede}</p>

        <div className="au__field">
          <div className="au__labelrow">
            <label htmlFor="admin-2fa-code">{vm.fieldLabel}</label>
            <button type="button" className="au__link" onClick={onBackToPassword}>
              Back to sign in
            </button>
          </div>
          {vm.inputKind === 'digits' ? (
            <CodeInput id="admin-2fa-code" value={code} onChange={onCodeChange} autoFocus />
          ) : (
            <input
              id="admin-2fa-code"
              className="au__input code"
              type="text"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              placeholder="XXXX-XXXX"
              autoFocus
              value={recoveryCode}
              onChange={(e) => onRecoveryCodeChange(formatRecoveryCode(e.target.value))}
            />
          )}
        </div>

        {vm.showRememberBrowser ? (
          <label className="fld__check">
            <input
              type="checkbox"
              checked={rememberDevice}
              onChange={(e) => onRememberDeviceChange(e.target.checked)}
              disabled={busy}
            />
            Remember this browser for 30 days
          </label>
        ) : null}
      </div>

      {error ? (
        <p className="au__error" role="alert">
          {error}
        </p>
      ) : null}

      <button className="au__submit" type="submit" disabled={busy}>
        {verifying ? 'Verifying…' : vm.submitLabel}
      </button>

      {vm.showSendFallbackCode ? (
        <p className="au__note">
          <button
            type="button"
            className="au__link"
            disabled={busy}
            onClick={onSendFallbackCode}
          >
            {sendingCode ? 'Sending…' : `Send a code by ${vm.channelLabel} instead`}
          </button>
        </p>
      ) : null}

      {vm.showResendCode ? (
        <p className="au__note">
          <button type="button" className="au__link" disabled={busy} onClick={onResendCode}>
            {sendingCode ? 'Sending…' : 'Resend code'}
          </button>
        </p>
      ) : null}

      {vm.showUseRecoveryCode ? (
        <p className="au__note">
          <button
            type="button"
            className="au__link"
            disabled={busy}
            onClick={() => onSwitchEntryMode('recovery')}
          >
            Use a recovery code
          </button>
        </p>
      ) : null}

      {vm.backToSixDigitMode ? (
        <p className="au__note">
          <button
            type="button"
            className="au__link"
            disabled={busy}
            onClick={() => onSwitchEntryMode(vm.backToSixDigitMode!)}
          >
            {vm.backToSixDigitMode === 'authenticator'
              ? 'Use your authenticator app instead'
              : 'Use a 6-digit verification code instead'}
          </button>
        </p>
      ) : null}
    </form>
  );
}

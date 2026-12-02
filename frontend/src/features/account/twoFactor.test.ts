import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError, STEP_UP_REQUIRED } from '../../lib/api/client';
import type { AdminTwoFactorChallenge } from '../../lib/auth/types';
import { TwoFactorSignInStep } from '../auth/TwoFactorSignInStep';
import {
  buildRecoveryCodesDownloadText,
  describeTwoFactorStep,
  formatRecoveryCode,
  formatSecretGroups,
  initialTwoFactorEntryMode,
  isRecoveryCodeInput,
  normaliseRecoveryCode,
  stepUpDeclined,
  twoFactorRequiredText,
  type TwoFactorEntryMode,
} from './twoFactorRules';

const noop = () => {};

function renderStep(challenge: AdminTwoFactorChallenge, entryMode: TwoFactorEntryMode): string {
  return renderToStaticMarkup(
    createElement(TwoFactorSignInStep, {
      challenge,
      entryMode,
      fallbackSent: false,
      code: '',
      recoveryCode: '',
      rememberDevice: false,
      error: null,
      verifying: false,
      sendingCode: false,
      onCodeChange: noop,
      onRecoveryCodeChange: noop,
      onRememberDeviceChange: noop,
      onSwitchEntryMode: noop,
      onSendFallbackCode: noop,
      onResendCode: noop,
      onBackToPassword: noop,
      onSubmit: noop,
    }),
  );
}

describe('two-factor helpers & sign-in step variants (phase 26, slice 1)', () => {
  it('formats and normalises recovery codes ignoring case, spaces and dashes', () => {
    expect(normaliseRecoveryCode(' 7kq4 - m2xd ')).toBe('7KQ4M2XD');
    expect(normaliseRecoveryCode('7kq4m2xd')).toBe('7KQ4M2XD');

    expect(formatRecoveryCode('7kq4')).toBe('7KQ4');
    expect(formatRecoveryCode('7kq4m2xd')).toBe('7KQ4-M2XD');
    expect(formatRecoveryCode('7kq4-m2xd-extra')).toBe('7KQ4-M2XD');

    expect(isRecoveryCodeInput('7KQ4-M2XD')).toBe(true);
    expect(isRecoveryCodeInput('7kq4 m2xd')).toBe(true);
    expect(isRecoveryCodeInput('0KQ4-M2XD')).toBe(false); // 0 is excluded
    expect(isRecoveryCodeInput('7KQ4')).toBe(false);

    expect(formatSecretGroups('jbswy3dpehpk3pxp')).toBe('JBSW Y3DP EHPK 3PXP');
  });

  it('describes who requires two-step sign-in and builds the recovery-code download file', () => {
    expect(twoFactorRequiredText('NONE')).toBeNull();
    expect(twoFactorRequiredText('ORGANISATION')).toContain('Your organisation requires');
    expect(twoFactorRequiredText('ORGANISATION')).toContain('SMS or email');
    expect(twoFactorRequiredText('KODIHQ')).toContain('KodiHQ requires');
    expect(twoFactorRequiredText('KODIHQ')).toContain('email or SMS');

    const txt = buildRecoveryCodesDownloadText(
      ['7KQ4-M2XD', '9WN3-P8HV'],
      'owner@kodihq.co.ke',
    );
    expect(txt).toContain('KodiHQ — Two-step sign-in recovery codes');
    expect(txt).toContain('Account: owner@kodihq.co.ke');
    expect(txt).toContain(' 1. 7KQ4-M2XD');
    expect(txt).toContain(' 2. 9WN3-P8HV');
  });

  it('renders the three sign-in step variants (authenticator, sent code, recovery code) and honours rememberAvailable', () => {
    const authChallenge: AdminTwoFactorChallenge = {
      requiresTwoFactor: true,
      challengeToken: 'tok-auth',
      expiresAt: '2027-01-02T10:00:00.000Z',
      method: 'AUTHENTICATOR',
      fallbackAvailable: true,
      channel: 'SMS',
      destinationMasked: '+25471••••78',
      rememberAvailable: true,
    };

    const operatorChallenge: AdminTwoFactorChallenge = {
      ...authChallenge,
      channel: 'EMAIL',
      destinationMasked: 'ad••••@kodihq.co.ke',
      rememberAvailable: false,
    };

    const codeChallenge: AdminTwoFactorChallenge = {
      requiresTwoFactor: true,
      challengeToken: 'tok-code',
      expiresAt: '2027-01-02T10:00:00.000Z',
      method: 'CODE',
      channel: 'SMS',
      destinationMasked: '+25471••••78',
      rememberAvailable: true,
    };

    expect(initialTwoFactorEntryMode(authChallenge)).toBe('authenticator');
    expect(initialTwoFactorEntryMode(codeChallenge)).toBe('code');

    // Variant 1: Authenticator app (org staff -> remember checkbox shown)
    const authVm = describeTwoFactorStep(authChallenge, 'authenticator');
    expect(authVm.inputKind).toBe('digits');
    expect(authVm.showSendFallbackCode).toBe(true);
    expect(authVm.showUseRecoveryCode).toBe(true);
    expect(authVm.showRememberBrowser).toBe(true);

    const authHtml = renderStep(authChallenge, 'authenticator');
    expect(authHtml).toContain('Enter the 6-digit code from your authenticator app.');
    expect(authHtml).toContain('Send a code by SMS instead');
    expect(authHtml).toContain('Use a recovery code');
    expect(authHtml).toContain('Remember this browser for 30 days');

    // KodiHQ operator: remember checkbox is hidden
    const operatorHtml = renderStep(operatorChallenge, 'authenticator');
    expect(operatorHtml).not.toContain('Remember this browser for 30 days');
    expect(operatorHtml).toContain('Send a code by email instead');

    // Variant 2: Sent SMS/email code
    const codeHtml = renderStep(codeChallenge, 'code');
    expect(codeHtml).toContain('sent via SMS to +25471••••78');
    expect(codeHtml).toContain('Resend code');
    expect(codeHtml).toContain('Use a recovery code');
    expect(codeHtml).toContain('Remember this browser for 30 days');

    // Variant 3: Recovery code
    const recHtml = renderStep(authChallenge, 'recovery');
    expect(recHtml).toContain('Use a recovery code');
    expect(recHtml).toContain('placeholder="XXXX-XXXX"');
    expect(recHtml).toContain('Use your authenticator app instead');
  });

  it('treats a closed code dialog as declined, but still reports other failures (review fix)', () => {
    expect(stepUpDeclined(new ApiError({ status: 403, code: STEP_UP_REQUIRED, message: 'Confirm it’s you' }))).toBe(true);
    expect(stepUpDeclined(new ApiError({ status: 403, code: 'TWO_FACTOR_NOT_AVAILABLE', message: 'No' }))).toBe(false);
    expect(stepUpDeclined(new Error('Network down'))).toBe(false);
  });
});

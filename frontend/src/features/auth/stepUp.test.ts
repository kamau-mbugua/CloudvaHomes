import { describe, expect, it } from 'vitest';
import { stepUpDialogMode, stepUpFallbackLabel } from './stepUpRules';

describe('stepUpDialogMode & stepUpFallbackLabel', () => {
  it('returns authenticator when the user has an authenticator turned on', () => {
    expect(
      stepUpDialogMode({
        authenticator: true,
        codeChannel: 'SMS',
        destinationMasked: '+25470••••01',
      }),
    ).toBe('authenticator');

    expect(
      stepUpDialogMode({
        authenticator: true,
        codeChannel: null,
        destinationMasked: null,
      }),
    ).toBe('authenticator');
  });

  it('returns sent-code when there is no authenticator or options are unavailable', () => {
    expect(
      stepUpDialogMode({
        authenticator: false,
        codeChannel: 'SMS',
        destinationMasked: '+25470••••01',
      }),
    ).toBe('sent-code');

    expect(
      stepUpDialogMode({
        authenticator: false,
        codeChannel: 'EMAIL',
        destinationMasked: 'ol••••@example.invalid',
      }),
    ).toBe('sent-code');

    expect(stepUpDialogMode(null)).toBe('sent-code');
    expect(stepUpDialogMode(undefined)).toBe('sent-code');
  });

  it('returns the channel-specific fallback link label or null when no contact exists', () => {
    expect(stepUpFallbackLabel('SMS')).toBe('Send a code by SMS instead');
    expect(stepUpFallbackLabel('EMAIL')).toBe('Send a code by email instead');
    expect(stepUpFallbackLabel(null)).toBeNull();
    expect(stepUpFallbackLabel(undefined)).toBeNull();
  });
});

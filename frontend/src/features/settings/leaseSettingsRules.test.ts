import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LEASE_SETTINGS,
  LEASE_E_SIGN_HINT,
  readLeaseSettings,
  validateLeaseSettingsForm,
} from './leaseSettingsRules';

describe('leaseSettingsRules (phase 17 slice 2 frontend unit test 3a)', () => {
  it('defaults to false and validates strict boolean', () => {
    expect(DEFAULT_LEASE_SETTINGS).toEqual({ eSignEnabled: false });
    expect(readLeaseSettings(undefined)).toEqual({ eSignEnabled: false });
    expect(readLeaseSettings({ eSignEnabled: true })).toEqual({ eSignEnabled: true });
    expect(LEASE_E_SIGN_HINT).toContain('two years');

    expect(validateLeaseSettingsForm({ eSignEnabled: true })).toEqual({
      ok: true,
      value: { eSignEnabled: true },
    });
    expect(validateLeaseSettingsForm({ eSignEnabled: false })).toEqual({
      ok: true,
      value: { eSignEnabled: false },
    });
    expect(validateLeaseSettingsForm({ eSignEnabled: 'true' }).ok).toBe(false);
    expect(validateLeaseSettingsForm({ eSignEnabled: undefined }).ok).toBe(false);
  });
});

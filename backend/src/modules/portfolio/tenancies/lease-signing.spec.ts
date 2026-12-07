import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LEASE_SETTINGS,
  readLeaseSettings,
  validateLeaseSettings,
} from './lease-settings.js';
import { isLeaseWithinTwoYears } from './lease-signing.rules.js';

describe('lease signing rules (phase 17, slice 2 unit tests 1–2)', () => {
  describe('two-year rule (test 1)', () => {
    it('allows month-to-month (null end date), exactly 24 calendar months, and refuses 1 day more', () => {
      // Month-to-month
      expect(isLeaseWithinTwoYears('2026-01-01', null)).toBe(true);

      // Start on 31st: 2026-08-31 + 24 months = 2028-08-31
      expect(isLeaseWithinTwoYears('2026-08-31', '2028-08-31')).toBe(true);
      expect(isLeaseWithinTwoYears('2026-08-31', '2028-09-01')).toBe(false);

      // Start on leap day: 2028-02-29 + 24 months = 2030-02-28 (clamped)
      expect(isLeaseWithinTwoYears('2028-02-29', '2030-02-28')).toBe(true);
      expect(isLeaseWithinTwoYears('2028-02-29', '2030-03-01')).toBe(false);
    });
  });

  describe('readLeaseSettings & validateLeaseSettings (test 2)', () => {
    it('defaults missing or invalid eSignEnabled to false', () => {
      expect(readLeaseSettings(null)).toEqual(DEFAULT_LEASE_SETTINGS);
      expect(readLeaseSettings({})).toEqual({ eSignEnabled: false });
      expect(readLeaseSettings({ leases: { eSignEnabled: 'true' } })).toEqual({
        eSignEnabled: false,
      });
      expect(readLeaseSettings({ leases: { eSignEnabled: true } })).toEqual({
        eSignEnabled: true,
      });
    });

    it('accepts booleans and rejects "true" and missing field', () => {
      expect(validateLeaseSettings({ eSignEnabled: true })).toEqual({
        ok: true,
        value: { eSignEnabled: true },
      });
      expect(validateLeaseSettings({ eSignEnabled: false })).toEqual({
        ok: true,
        value: { eSignEnabled: false },
      });
      expect(validateLeaseSettings({ eSignEnabled: 'true' }).ok).toBe(false);
      expect(validateLeaseSettings({}).ok).toBe(false);
      expect(validateLeaseSettings(null).ok).toBe(false);
    });
  });
});

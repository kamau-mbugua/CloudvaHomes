import { describe, expect, it } from 'vitest';
import { gateLogCutoff } from './gate-log-retention.js';
import {
  ALLOWED_LOG_RETENTION_MONTHS,
  readGateSettings,
  validateGateSettings,
} from './gate-settings.js';

describe('gate log retention rules (slice 6 unit tests 1–3)', () => {
  describe('readGateSettings for logRetentionMonths (test 1)', () => {
    it('returns 12 when missing, null when explicitly null, allowed values, and 12 for invalid values', () => {
      expect(readGateSettings({}).logRetentionMonths).toBe(12);
      expect(readGateSettings({ gate: {} }).logRetentionMonths).toBe(12);
      expect(
        readGateSettings({ gate: { logRetentionMonths: null } }).logRetentionMonths,
      ).toBeNull();

      for (const m of ALLOWED_LOG_RETENTION_MONTHS) {
        expect(readGateSettings({ gate: { logRetentionMonths: m } }).logRetentionMonths).toBe(m);
      }

      for (const bad of [7, 0, '12', 48, -6, 12.5, true]) {
        expect(readGateSettings({ gate: { logRetentionMonths: bad } }).logRetentionMonths).toBe(12);
      }
    });
  });

  describe('validateGateSettings for logRetentionMonths (test 2)', () => {
    const base = {
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    };

    it('accepts null and allowed numbers, and rejects missing, 7, and "12"', () => {
      expect(validateGateSettings({ ...base, logRetentionMonths: null })).toEqual({
        ok: true,
        value: { ...base, logRetentionMonths: null },
      });
      expect(validateGateSettings({ ...base, logRetentionMonths: 24 })).toEqual({
        ok: true,
        value: { ...base, logRetentionMonths: 24 },
      });

      for (const bad of [undefined, 7, '12', 0]) {
        const res = validateGateSettings(
          bad === undefined ? { ...base } : { ...base, logRetentionMonths: bad },
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errors.some((e) => e.field === 'gate.logRetentionMonths')).toBe(true);
        }
      }
    });
  });

  describe('gateLogCutoff (test 3)', () => {
    it('computes Nairobi cutoff day and 00:00+03:00 instant, including month-end clamping and UTC midnight', () => {
      // 12 months back from 2027-12-15 -> 2026-12-15
      const r1 = gateLogCutoff(new Date('2027-12-15T10:00:00+03:00'), 12);
      expect(r1.cutoffDay).toBe('2026-12-15');
      expect(r1.cutoff.toISOString()).toBe('2026-12-14T21:00:00.000Z'); // 00:00 Nairobi

      // 6 months back from 2027-08-31 -> 2027-02-28 (clamped)
      const r2 = gateLogCutoff(new Date('2027-08-31T12:00:00+03:00'), 6);
      expect(r2.cutoffDay).toBe('2027-02-28');
      expect(r2.cutoff.toISOString()).toBe('2027-02-27T21:00:00.000Z');

      // 00:30 Nairobi on 2027-12-16 (21:30 UTC on the 15th) counts as 16th -> 2026-12-16
      const r3 = gateLogCutoff(new Date('2027-12-15T21:30:00Z'), 12);
      expect(r3.cutoffDay).toBe('2026-12-16');
      expect(r3.cutoff.toISOString()).toBe('2026-12-15T21:00:00.000Z');
    });
  });
});

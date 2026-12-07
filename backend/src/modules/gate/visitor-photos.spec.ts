import { describe, expect, it } from 'vitest';
import { visitorPhotoCutoff } from './gate-log-retention.js';
import {
  ALLOWED_VISITOR_PHOTO_DAYS,
  readGateSettings,
  validateGateSettings,
} from './gate-settings.js';

describe('visitor photos rules (slice 8 unit tests 1–2)', () => {
  describe('readGateSettings & validateGateSettings (test 1)', () => {
    const base = {
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      logRetentionMonths: 12,
      arrearsPausesNewPasses: false,
      pausedPassesMessage: null,
    };

    it('defaults missing or invalid visitorPhotos to false and visitorPhotoDays to 30', () => {
      expect(readGateSettings({})).toMatchObject({
        visitorPhotos: false,
        visitorPhotoDays: 30,
      });
      expect(
        readGateSettings({ gate: { visitorPhotos: 'true', visitorPhotoDays: '30' } }),
      ).toMatchObject({
        visitorPhotos: false,
        visitorPhotoDays: 30,
      });
      expect(readGateSettings({ gate: { visitorPhotoDays: 45 } }).visitorPhotoDays).toBe(30);

      for (const days of ALLOWED_VISITOR_PHOTO_DAYS) {
        expect(
          readGateSettings({ gate: { visitorPhotos: true, visitorPhotoDays: days } }),
        ).toMatchObject({
          visitorPhotos: true,
          visitorPhotoDays: days,
        });
      }
    });

    it('accepts valid values and rejects "true", "30", 45, and missing fields', () => {
      expect(validateGateSettings({ ...base, visitorPhotos: true, visitorPhotoDays: 14 })).toEqual({
        ok: true,
        value: { ...base, visitorPhotos: true, visitorPhotoDays: 14 },
      });

      const badCases = [
        { ...base, visitorPhotos: 'true', visitorPhotoDays: 30 },
        { ...base, visitorPhotos: true, visitorPhotoDays: '30' },
        { ...base, visitorPhotos: true, visitorPhotoDays: 45 },
        { ...base, visitorPhotoDays: 30 }, // missing visitorPhotos
        { ...base, visitorPhotos: false }, // missing visitorPhotoDays
      ];
      for (const payload of badCases) {
        expect(validateGateSettings(payload).ok).toBe(false);
      }
    });
  });

  describe('visitorPhotoCutoff (test 2)', () => {
    const now = new Date('2026-12-07T01:50:00+03:00');

    it.each([7, 30, 90])(
      'keeps a photo exactly %i days old and marks one a minute older for deletion',
      (days) => {
        const cutoff = visitorPhotoCutoff(now, days);
        const exact = new Date(now.getTime() - days * 86_400_000);
        const oneMinuteOlder = new Date(exact.getTime() - 60_000);

        expect(exact < cutoff).toBe(false);
        expect(oneMinuteOlder < cutoff).toBe(true);
      },
    );
  });
});

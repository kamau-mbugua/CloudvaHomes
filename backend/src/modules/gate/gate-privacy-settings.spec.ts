import { describe, expect, it } from 'vitest';
import { DEFAULT_GATE_SETTINGS, readGateSettings, validateGateSettings } from './gate-settings.js';
import { canSeeFullVisitorPhone, formatStaffVisitorPhone } from './gate.rules.js';
import { canGuardDecide, secondsUntilGuardCanDecide } from './walk-in.rules.js';

describe('gate privacy and settings rules (slice 5 unit tests 1–3)', () => {
  describe('readGateSettings & validateGateSettings (test 1)', () => {
    it('returns defaults when settings or gate section is missing', () => {
      expect(readGateSettings(null)).toEqual(DEFAULT_GATE_SETTINGS);
      expect(readGateSettings(undefined)).toEqual(DEFAULT_GATE_SETTINGS);
      expect(readGateSettings({})).toEqual(DEFAULT_GATE_SETTINGS);
    });

    it('falls back to defaults for each invalid value and passes valid values through', () => {
      expect(
        readGateSettings({
          gate: {
            walkInGuardWaitMinutes: 0,
            exportReasonRequired: 'true',
            privacyPolicyUrl: 'http://example.com/privacy',
          },
        }),
      ).toEqual(DEFAULT_GATE_SETTINGS);

      expect(
        readGateSettings({
          gate: {
            walkInGuardWaitMinutes: 16,
            exportReasonRequired: 1,
            privacyPolicyUrl: `https://example.com/${'a'.repeat(300)}`,
          },
        }),
      ).toEqual(DEFAULT_GATE_SETTINGS);

      expect(
        readGateSettings({
          gate: {
            walkInGuardWaitMinutes: 2.5,
            exportReasonRequired: true,
            privacyPolicyUrl: 'https://estate.co.ke/privacy',
          },
        }),
      ).toEqual({
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      });

      expect(
        readGateSettings({
          gate: {
            walkInGuardWaitMinutes: 10,
            exportReasonRequired: true,
            privacyPolicyUrl: 'https://estate.co.ke/privacy',
            logRetentionMonths: 12,
            arrearsPausesNewPasses: false,
            pausedPassesMessage: null,
            visitorPhotos: false,
            visitorPhotoDays: 30,
          },
        }),
      ).toEqual({
        walkInGuardWaitMinutes: 10,
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      });
    });

    it('strictly validates whole gate payload without coercing strings', () => {
      expect(
        validateGateSettings({
          walkInGuardWaitMinutes: 5,
          exportReasonRequired: true,
          privacyPolicyUrl: 'https://estate.co.ke/privacy',
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        }),
      ).toEqual({
        ok: true,
        value: {
          walkInGuardWaitMinutes: 5,
          exportReasonRequired: true,
          privacyPolicyUrl: 'https://estate.co.ke/privacy',
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      });

      expect(
        validateGateSettings({
          walkInGuardWaitMinutes: 1,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        }),
      ).toEqual({
        ok: true,
        value: {
          walkInGuardWaitMinutes: 1,
          exportReasonRequired: false,
          privacyPolicyUrl: null,
          logRetentionMonths: 12,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: null,
          visitorPhotos: false,
          visitorPhotoDays: 30,
        },
      });

      const bad = validateGateSettings({
        walkInGuardWaitMinutes: '5',
        exportReasonRequired: 'true',
        privacyPolicyUrl: 'http://insecure.example.com',
        logRetentionMonths: 12,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
        visitorPhotos: false,
        visitorPhotoDays: 30,
      });
      expect(bad.ok).toBe(false);
      if (!bad.ok) {
        expect(bad.errors.map((e) => e.field)).toEqual([
          'gate.walkInGuardWaitMinutes',
          'gate.exportReasonRequired',
          'gate.privacyPolicyUrl',
        ]);
      }
    });
  });

  describe('secondsUntilGuardCanDecide & canGuardDecide (test 2)', () => {
    const askedAt = new Date('2026-12-06T10:00:00Z');

    it.each([1, 3, 15])('enforces exact boundary for %i-minute wait', (waitMinutes) => {
      const waitMs = waitMinutes * 60 * 1000;
      const oneSecBefore = new Date(askedAt.getTime() + waitMs - 1000);
      const exact = new Date(askedAt.getTime() + waitMs);
      const oneSecAfter = new Date(askedAt.getTime() + waitMs + 1000);

      expect(
        secondsUntilGuardCanDecide(
          { status: 'PENDING', askedAt, noticeCount: 1 },
          oneSecBefore,
          waitMinutes,
        ),
      ).toBe(1);
      expect(
        canGuardDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, oneSecBefore, waitMinutes),
      ).toBe(false);

      expect(
        secondsUntilGuardCanDecide(
          { status: 'PENDING', askedAt, noticeCount: 1 },
          exact,
          waitMinutes,
        ),
      ).toBe(0);
      expect(
        canGuardDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, exact, waitMinutes),
      ).toBe(true);

      expect(
        secondsUntilGuardCanDecide(
          { status: 'PENDING', askedAt, noticeCount: 1 },
          oneSecAfter,
          waitMinutes,
        ),
      ).toBe(0);
    });
  });

  describe('visitor phone masking choice (test 3)', () => {
    const phone = '+254712345678';

    it('masks phone without gate:manage or reports:view, reveals with either, keeps null empty', () => {
      const guardPerms = new Set(['gate:view', 'gate:record', 'properties:view']);
      const managePerms = new Set(['gate:view', 'gate:manage']);
      const reportsPerms = new Set(['gate:view', 'reports:view']);

      expect(canSeeFullVisitorPhone(guardPerms)).toBe(false);
      expect(formatStaffVisitorPhone(phone, guardPerms)).toBe('••••678');

      expect(canSeeFullVisitorPhone(managePerms)).toBe(true);
      expect(formatStaffVisitorPhone(phone, managePerms)).toBe(phone);

      expect(canSeeFullVisitorPhone(reportsPerms)).toBe(true);
      expect(formatStaffVisitorPhone(phone, reportsPerms)).toBe(phone);

      expect(formatStaffVisitorPhone(null, guardPerms)).toBeNull();
      expect(formatStaffVisitorPhone(null, managePerms)).toBeNull();
    });
  });
});

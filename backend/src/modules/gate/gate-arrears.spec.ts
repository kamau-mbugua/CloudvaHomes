import { describe, expect, it } from 'vitest';
import type { ArrearsInvoiceInput } from '../portfolio/units/unit-arrears.js';
import { shouldPauseNewPasses } from './gate-arrears.js';
import { readGateSettings, validateGateSettings } from './gate-settings.js';

describe('gate arrears rule (slice 7 unit tests 1–3)', () => {
  describe('readGateSettings for arrears rule (test 1)', () => {
    it('defaults missing or invalid switch to false and invalid/blank/over-200 message to null, trimming valid strings', () => {
      expect(readGateSettings({})).toMatchObject({
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
      });
      expect(readGateSettings({ gate: { arrearsPausesNewPasses: 'true' } })).toMatchObject({
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
      });
      expect(readGateSettings({ gate: { arrearsPausesNewPasses: true } })).toMatchObject({
        arrearsPausesNewPasses: true,
        pausedPassesMessage: null,
      });

      for (const badMsg of [undefined, null, '', '   ', 123, true, 'a'.repeat(201)]) {
        expect(
          readGateSettings({ gate: { pausedPassesMessage: badMsg } }).pausedPassesMessage,
        ).toBeNull();
      }

      expect(
        readGateSettings({
          gate: { arrearsPausesNewPasses: true, pausedPassesMessage: '  Call the office  ' },
        }),
      ).toMatchObject({
        arrearsPausesNewPasses: true,
        pausedPassesMessage: 'Call the office',
      });

      // Exactly 200 chars after trimming is accepted
      const msg200 = 'x'.repeat(200);
      expect(
        readGateSettings({ gate: { pausedPassesMessage: `  ${msg200}  ` } }).pausedPassesMessage,
      ).toBe(msg200);
    });
  });

  describe('validateGateSettings for arrears rule (test 2)', () => {
    const base = {
      walkInGuardWaitMinutes: 3,
      exportReasonRequired: false,
      privacyPolicyUrl: null,
      logRetentionMonths: 12,
      visitorPhotos: false,
      visitorPhotoDays: 30,
    };

    it('accepts null, turns whitespace-only into null, and trims valid messages', () => {
      expect(
        validateGateSettings({
          ...base,
          arrearsPausesNewPasses: true,
          pausedPassesMessage: null,
        }),
      ).toEqual({
        ok: true,
        value: { ...base, arrearsPausesNewPasses: true, pausedPassesMessage: null },
      });

      expect(
        validateGateSettings({
          ...base,
          arrearsPausesNewPasses: false,
          pausedPassesMessage: '   ',
        }),
      ).toEqual({
        ok: true,
        value: { ...base, arrearsPausesNewPasses: false, pausedPassesMessage: null },
      });

      expect(
        validateGateSettings({
          ...base,
          arrearsPausesNewPasses: true,
          pausedPassesMessage: '  Call the office  ',
        }),
      ).toEqual({
        ok: true,
        value: { ...base, arrearsPausesNewPasses: true, pausedPassesMessage: 'Call the office' },
      });

      // 200 chars with surrounding spaces passes after trimming
      const msg200 = 'a'.repeat(200);
      expect(
        validateGateSettings({
          ...base,
          arrearsPausesNewPasses: true,
          pausedPassesMessage: `  ${msg200}  `,
        }),
      ).toEqual({
        ok: true,
        value: { ...base, arrearsPausesNewPasses: true, pausedPassesMessage: msg200 },
      });
    });

    it('rejects missing switch, "true", missing message, number message, and 201-character message', () => {
      const missingSwitch = validateGateSettings({ ...base, pausedPassesMessage: null });
      expect(missingSwitch.ok).toBe(false);
      if (!missingSwitch.ok) {
        expect(missingSwitch.errors.some((e) => e.field === 'gate.arrearsPausesNewPasses')).toBe(
          true,
        );
      }

      const stringSwitch = validateGateSettings({
        ...base,
        arrearsPausesNewPasses: 'true',
        pausedPassesMessage: null,
      });
      expect(stringSwitch.ok).toBe(false);
      if (!stringSwitch.ok) {
        expect(stringSwitch.errors.some((e) => e.field === 'gate.arrearsPausesNewPasses')).toBe(
          true,
        );
      }

      const missingMessage = validateGateSettings({ ...base, arrearsPausesNewPasses: false });
      expect(missingMessage.ok).toBe(false);
      if (!missingMessage.ok) {
        expect(missingMessage.errors.some((e) => e.field === 'gate.pausedPassesMessage')).toBe(
          true,
        );
      }

      const numberMessage = validateGateSettings({
        ...base,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: 42,
      });
      expect(numberMessage.ok).toBe(false);
      if (!numberMessage.ok) {
        expect(numberMessage.errors.some((e) => e.field === 'gate.pausedPassesMessage')).toBe(true);
      }

      const tooLongMessage = validateGateSettings({
        ...base,
        arrearsPausesNewPasses: true,
        pausedPassesMessage: 'a'.repeat(201),
      });
      expect(tooLongMessage.ok).toBe(false);
      if (!tooLongMessage.ok) {
        expect(tooLongMessage.errors.some((e) => e.field === 'gate.pausedPassesMessage')).toBe(
          true,
        );
      }
    });
  });

  describe('shouldPauseNewPasses (test 3)', () => {
    const today = '2026-12-06';

    const inv = (
      dueDate: string,
      overrides: Partial<ArrearsInvoiceInput> = {},
    ): ArrearsInvoiceInput => ({
      dueDate,
      total: 100_000n,
      amountPaid: 0n,
      creditedAmount: 0n,
      status: 'ISSUED',
      ...overrides,
    });

    it('pauses only when switch is on, threshold is set, and oldest overdue unpaid invoice > threshold', () => {
      // 31 days overdue vs threshold 30 -> paused
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: true,
          restrictAmenitiesAfterDays: 30,
          invoices: [inv('2026-11-05')],
          today,
        }),
      ).toBe(true);

      // Partially paid invoice 40 days overdue -> still paused
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: true,
          restrictAmenitiesAfterDays: 30,
          invoices: [inv('2026-10-27', { amountPaid: 50_000n, status: 'PARTIALLY_PAID' })],
          today,
        }),
      ).toBe(true);

      // Exactly 30 days overdue (2026-11-06 -> 2026-12-06) -> NOT paused
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: true,
          restrictAmenitiesAfterDays: 30,
          invoices: [inv('2026-11-06')],
          today,
        }),
      ).toBe(false);

      // Switch off -> NOT paused even at 40 days overdue
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: false,
          restrictAmenitiesAfterDays: 30,
          invoices: [inv('2026-10-27')],
          today,
        }),
      ).toBe(false);

      // Threshold null -> NOT paused even at 40 days overdue
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: true,
          restrictAmenitiesAfterDays: null,
          invoices: [inv('2026-10-27')],
          today,
        }),
      ).toBe(false);

      // VOID or fully paid (or credited) invoice -> ignored, NOT paused
      expect(
        shouldPauseNewPasses({
          arrearsPausesNewPasses: true,
          restrictAmenitiesAfterDays: 30,
          invoices: [
            inv('2026-10-01', { status: 'VOID' }),
            inv('2026-10-01', { amountPaid: 100_000n, status: 'PAID' }),
            inv('2026-10-01', { creditedAmount: 100_000n }),
          ],
          today,
        }),
      ).toBe(false);
    });
  });
});

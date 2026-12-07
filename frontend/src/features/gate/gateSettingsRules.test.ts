import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api/client';
import {
  DEFAULT_PAUSED_PASSES_MESSAGE,
  exportErrorMessage,
  isRetentionShortened,
  LOG_RETENTION_KEEP_ALL,
  LOG_RETENTION_OPTIONS,
  retentionShortenWarning,
  retentionToSelectValue,
  validateExportReason,
  validateGateSettingsForm,
} from './gateSettingsRules';

describe('gateSettingsRules (frontend unit test 4)', () => {
  it('validates gate settings form (minutes 1–15, https URL or blank, retention & keep-all round trip)', () => {
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '5',
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
        logRetentionMonths: '24',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 5,
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
        logRetentionMonths: 24,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
      },
    });

    // Blank URL clears to null; 'all' <-> null round trip for Keep everything
    expect(retentionToSelectValue(null)).toBe(LOG_RETENTION_KEEP_ALL);
    expect(retentionToSelectValue(12)).toBe('12');
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '   ',
        logRetentionMonths: retentionToSelectValue(null),
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: null,
        arrearsPausesNewPasses: false,
        pausedPassesMessage: null,
      },
    });

    // Out-of-range or non-integer minutes fail
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '0',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '16',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '2.5',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);

    // Non-https or >300 char URL fails
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: 'http://estate.co.ke/privacy',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: `https://estate.co.ke/${'a'.repeat(300)}`,
        logRetentionMonths: '12',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);

    // Invalid retention choice fails
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '7',
        arrearsPausesNewPasses: false,
        pausedPassesMessage: '',
      }).ok,
    ).toBe(false);
  });

  it('validates arrearsPausesNewPasses and pausedPassesMessage (blank -> null, >200 refused, default wording)', () => {
    expect(DEFAULT_PAUSED_PASSES_MESSAGE).toBe(
      "You can't create new visitor passes for this unit at the moment. Please contact the management office. Your visitors can still be let in at the gate.",
    );

    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: true,
        pausedPassesMessage: '   ',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: true,
        pausedPassesMessage: null,
      },
    });

    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: true,
        pausedPassesMessage: '  Please call the estate office.  ',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
        logRetentionMonths: 12,
        arrearsPausesNewPasses: true,
        pausedPassesMessage: 'Please call the estate office.',
      },
    });

    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
        logRetentionMonths: '12',
        arrearsPausesNewPasses: true,
        pausedPassesMessage: 'a'.repeat(201),
      }).ok,
    ).toBe(false);
  });

  it('lists all retention options and warns only when shortening retention', () => {
    expect(LOG_RETENTION_OPTIONS.map((o) => o.months)).toEqual([6, 12, 18, 24, 36, null]);

    // 1. Saved keep everything -> any number warns
    expect(isRetentionShortened(null, 12)).toBe(true);
    expect(retentionShortenWarning(null, 12)).toBe(
      'Records older than 12 months will be deleted tonight.',
    );

    // 2. Saved N -> keep everything does not warn
    expect(isRetentionShortened(12, null)).toBe(false);
    expect(retentionShortenWarning(12, null)).toBeNull();

    // 3. Saved N -> smaller warns and names the new number
    expect(isRetentionShortened(12, 6)).toBe(true);
    expect(retentionShortenWarning(12, 6)).toBe(
      'Records older than 6 months will be deleted tonight.',
    );

    // 4. Same or longer does not warn
    expect(isRetentionShortened(12, 12)).toBe(false);
    expect(isRetentionShortened(12, 24)).toBe(false);
    expect(isRetentionShortened(null, null)).toBe(false);
    expect(retentionShortenWarning(12, 24)).toBeNull();
  });

  it('validates export reason (blank/spaces, trimmed, required vs optional, max 200)', () => {
    expect(validateExportReason('', false)).toEqual({ ok: true, reason: null });
    expect(validateExportReason('   ', false)).toEqual({ ok: true, reason: null });
    expect(validateExportReason('  Incident review  ', false)).toEqual({
      ok: true,
      reason: 'Incident review',
    });

    expect(validateExportReason('', true)).toEqual({
      ok: false,
      error: 'Enter a reason for this export.',
    });
    expect(validateExportReason('   ', true)).toEqual({
      ok: false,
      error: 'Enter a reason for this export.',
    });
    expect(validateExportReason('Audit', true)).toEqual({ ok: true, reason: 'Audit' });
    expect(validateExportReason('a'.repeat(201), false).ok).toBe(false);
  });

  it('shows the server reason message when an export is refused for a missing reason', () => {
    const refused = new ApiError({
      status: 422,
      code: 'VALIDATION_FAILED',
      message: 'Some fields are invalid',
      details: [{ field: 'reason', message: 'Enter a reason for this export.' }],
    });
    expect(exportErrorMessage(refused)).toBe('Enter a reason for this export.');

    const tooMany = new ApiError({
      status: 422,
      code: 'TOO_MANY_ROWS',
      message: 'Narrow the range.',
    });
    expect(exportErrorMessage(tooMany)).toBe('Narrow the range.');
  });
});

import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api/client';
import {
  exportErrorMessage,
  validateExportReason,
  validateGateSettingsForm,
} from './gateSettingsRules';

describe('gateSettingsRules (frontend unit test 4)', () => {
  it('validates gate settings form (minutes 1–15, https URL or blank)', () => {
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '5',
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 5,
        exportReasonRequired: true,
        privacyPolicyUrl: 'https://estate.co.ke/privacy',
      },
    });

    // Blank URL clears to null
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: '   ',
      }),
    ).toEqual({
      ok: true,
      value: {
        walkInGuardWaitMinutes: 3,
        exportReasonRequired: false,
        privacyPolicyUrl: null,
      },
    });

    // Out-of-range or non-integer minutes fail
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '0',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '16',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '2.5',
        exportReasonRequired: false,
        privacyPolicyUrl: '',
      }).ok,
    ).toBe(false);

    // Non-https or >300 char URL fails
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: 'http://estate.co.ke/privacy',
      }).ok,
    ).toBe(false);
    expect(
      validateGateSettingsForm({
        walkInGuardWaitMinutes: '3',
        exportReasonRequired: false,
        privacyPolicyUrl: `https://estate.co.ke/${'a'.repeat(300)}`,
      }).ok,
    ).toBe(false);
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

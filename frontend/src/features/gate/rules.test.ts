import { describe, expect, it } from 'vitest';
import {
  extractQrToken,
  gateResultCard,
  isGuardOnlyPermissions,
  passStateMeta,
  validateResidentPassForm,
} from './rules';

describe('visitor pass frontend helpers', () => {
  it('returns clear state labels for every pass state', () => {
    expect(passStateMeta('UPCOMING').label).toBe('Upcoming');
    expect(passStateMeta('VALID').label).toBe('Valid');
    expect(passStateMeta('USED_UP').label).toBe('Used up');
    expect(passStateMeta('EXPIRED').label).toBe('Expired');
    expect(passStateMeta('CANCELLED').label).toBe('Cancelled');
  });

  it('maps gate verdicts to green valid vs red invalid cards', () => {
    expect(gateResultCard('VALID').tone).toBe('valid');
    for (const v of ['NOT_YET', 'EXPIRED', 'USED_UP', 'CANCELLED', 'NOT_FOUND'] as const) {
      const card = gateResultCard(v);
      expect(card.tone).toBe('invalid');
      expect(card.heading.length).toBeGreaterThan(0);
    }
    expect(gateResultCard('RESIDENT_LEFT')).toMatchObject({
      tone: 'invalid',
      detail: 'The resident who made this pass no longer lives here.',
    });
  });

  it('validates resident pass form date window, 7-day span, and entries 1–10', () => {
    const today = '2026-12-05';
    const base = {
      visitorName: 'Peter Mwangi',
      visitorPhone: '0712345678',
      validFrom: '2026-12-05',
      validTo: '2026-12-07',
      maxEntries: 2,
      unitId: 'u-1',
      requiresUnitSelection: false,
    };

    expect(validateResidentPassForm(base, today)).toEqual({ ok: true });
    expect(validateResidentPassForm({ ...base, validFrom: '2026-12-04' }, today).ok).toBe(false);
    expect(validateResidentPassForm({ ...base, validFrom: '2027-01-05', validTo: '2027-01-05' }, today).ok).toBe(false);
    expect(validateResidentPassForm({ ...base, validTo: '2026-12-13' }, today).ok).toBe(false);
    expect(validateResidentPassForm({ ...base, maxEntries: 0 }, today).ok).toBe(false);
    expect(validateResidentPassForm({ ...base, maxEntries: 11 }, today).ok).toBe(false);
    expect(validateResidentPassForm({ ...base, unitId: '', requiresUnitSelection: true }, today).ok).toBe(false);
  });

  it('extracts QR tokens and identifies guard-only sessions', () => {
    expect(extractQrToken('KODIHQ-PASS:tok123')).toBe('tok123');
    expect(extractQrToken('tok123')).toBe('tok123');

    expect(isGuardOnlyPermissions(['properties:view', 'gate:view', 'gate:record'])).toBe(true);
    expect(isGuardOnlyPermissions(['properties:view', 'gate:view', 'gate:record', 'tenants:view'])).toBe(false);
    expect(isGuardOnlyPermissions(['properties:view', 'gate:view'])).toBe(false);
  });
});

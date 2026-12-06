import { describe, expect, it } from 'vitest';
import {
  formatRepeatDays,
  formatRepeatSchedule,
  gateResultCard,
  validateRepeatForm,
  validateResidentPassForm,
} from './rules';

describe('repeating pass frontend helpers', () => {
  it('formats weekday ranges and schedule labels', () => {
    expect(formatRepeatDays([1, 2, 3, 4, 5])).toBe('Mon–Fri');
    expect(formatRepeatDays([1, 3, 5])).toBe('Mon, Wed, Fri');
    expect(formatRepeatDays([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
    expect(formatRepeatSchedule([1, 2, 3, 4, 5], '07:00', '18:00')).toBe('Mon–Fri, 07:00–18:00');
    expect(formatRepeatSchedule([6, 7], '08:00', '24:00')).toBe('Sat, Sun, 08:00–24:00');
  });

  it('validates repeating form fields, 90-day span, midnight 24:00, and 30-min window', () => {
    const today = '2026-12-06';
    const base = {
      visitorName: 'Grace Wanjiku',
      visitorPhone: '0712345678',
      validFrom: today,
      validTo: '2027-03-06', // 90 days
      maxEntries: 2,
      unitId: 'u1',
      requiresUnitSelection: false,
      repeat: { days: [1, 2, 3, 4, 5], from: '07:00', to: '18:00' },
    };

    expect(validateResidentPassForm(base, today)).toEqual({ ok: true });
    // 91 days fails
    expect(validateResidentPassForm({ ...base, validTo: '2027-03-07' }, today).ok).toBe(false);
    // One-off still fails past 7 days
    expect(
      validateResidentPassForm({ ...base, repeat: null, validTo: '2026-12-14' }, today).ok,
    ).toBe(false);

    // Midnight 24:00 allowed
    expect(validateRepeatForm({ days: [1], from: '23:30', to: '24:00' })).toEqual({ ok: true });
    // Empty days, <30 min, end <= start fail
    expect(validateRepeatForm({ days: [], from: '07:00', to: '18:00' }).ok).toBe(false);
    expect(validateRepeatForm({ days: [1], from: '07:00', to: '07:20' }).ok).toBe(false);
    expect(validateRepeatForm({ days: [1], from: '18:00', to: '07:00' }).ok).toBe(false);
  });

  it('builds NOT_TODAY and OUTSIDE_HOURS gate result cards with the schedule', () => {
    const notToday = gateResultCard('NOT_TODAY', 'Mon–Fri, 07:00–18:00');
    expect(notToday.tone).toBe('invalid');
    expect(notToday.detail).toContain('Mon–Fri, 07:00–18:00');

    const outside = gateResultCard('OUTSIDE_HOURS', 'Mon–Fri, 07:00–18:00');
    expect(outside.tone).toBe('invalid');
    expect(outside.detail).toContain('Mon–Fri, 07:00–18:00');
  });
});

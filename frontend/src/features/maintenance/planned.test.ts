import { describe, expect, it } from 'vitest';
import {
  formatCadence,
  formatMaintenancePlace,
  validatePlannedJobForm,
} from './planned';

describe('formatMaintenancePlace', () => {
  it('keeps unit formatting for unit-level jobs', () => {
    expect(formatMaintenancePlace('Sunrise Court', { number: 'A4' }, { style: 'table' })).toBe(
      'Sunrise Court · A4',
    );
    expect(formatMaintenancePlace('Sunrise Court', { number: 'A4' }, { style: 'detail' })).toBe(
      'Sunrise Court · Unit A4',
    );
    expect(
      formatMaintenancePlace('Sunrise Court', { number: 'A4', floor: 2 }, { style: 'public', includeFloor: true }),
    ).toBe('Sunrise Court · Unit A4 (Floor 2)');
  });

  it('formats whole-property jobs clearly without undefined', () => {
    expect(formatMaintenancePlace('Sunrise Court', null, { style: 'table' })).toBe(
      'Sunrise Court · Whole property',
    );
    expect(formatMaintenancePlace('Sunrise Court', null, { style: 'detail' })).toBe(
      'Sunrise Court · Whole property',
    );
    expect(formatMaintenancePlace('Sunrise Court', null, { style: 'public', includeFloor: true })).toBe(
      'Sunrise Court (whole property)',
    );
  });
});

describe('formatCadence', () => {
  it('formats singular and plural month cadences', () => {
    expect(formatCadence(1)).toBe('Every month');
    expect(formatCadence(3)).toBe('Every 3 months');
    expect(formatCadence(6)).toBe('Every 6 months');
    expect(formatCadence(12)).toBe('Every 12 months');
  });
});

describe('validatePlannedJobForm', () => {
  const base = {
    mode: 'create' as const,
    propertyId: 'prop-1',
    title: 'Tank cleaning',
    description: 'Clean and disinfect roof water tanks',
    everyMonths: 3,
    startDate: '2026-07-01',
    endDate: '',
    quoteRequired: true,
    agreedAmountShillings: '',
  };

  it('accepts a valid quote-required plan', () => {
    expect(validatePlannedJobForm(base)).toEqual({ ok: true, agreedAmountMinor: null });
  });

  it('requires an agreed amount when quoteRequired is false', () => {
    const missing = validatePlannedJobForm({ ...base, quoteRequired: false, agreedAmountShillings: '' });
    expect(missing.ok).toBe(false);

    const valid = validatePlannedJobForm({ ...base, quoteRequired: false, agreedAmountShillings: '15000' });
    expect(valid).toEqual({ ok: true, agreedAmountMinor: 1_500_000 });
  });

  it('rejects out-of-range cadence and endDate before startDate', () => {
    expect(validatePlannedJobForm({ ...base, everyMonths: 0 }).ok).toBe(false);
    expect(validatePlannedJobForm({ ...base, everyMonths: 13 }).ok).toBe(false);
    expect(validatePlannedJobForm({ ...base, endDate: '2026-06-01' }).ok).toBe(false);
  });
});

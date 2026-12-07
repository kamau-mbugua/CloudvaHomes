import { describe, expect, it } from 'vitest';
import { validateAddendumEffectiveDate, validateAddendumInput } from './lease-addenda.rules.js';

describe('validateAddendumInput (unit test 1)', () => {
  it('rejects title of 1 or 81 characters on title', () => {
    const tooShort = validateAddendumInput({ title: 'A', clauses: ['Clause one.'] });
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) {
      expect(tooShort.errors.some((e) => e.field === 'title')).toBe(true);
    }

    const tooLong = validateAddendumInput({ title: 'x'.repeat(81), clauses: ['Clause one.'] });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.errors.some((e) => e.field === 'title')).toBe(true);
    }
  });

  it('rejects 0 clauses, 31 clauses, 2,001-char clause, and unknown or unclosed merge fields', () => {
    expect(validateAddendumInput({ title: 'Pet Policy', clauses: [] }).ok).toBe(false);
    expect(
      validateAddendumInput({
        title: 'Pet Policy',
        clauses: Array.from({ length: 31 }, (_, i) => `Clause ${i + 1}`),
      }).ok,
    ).toBe(false);
    expect(validateAddendumInput({ title: 'Pet Policy', clauses: ['a'.repeat(2001)] }).ok).toBe(
      false,
    );
    expect(
      validateAddendumInput({ title: 'Pet Policy', clauses: ['Hello {{unknown.field}}'] }).ok,
    ).toBe(false);
    expect(
      validateAddendumInput({ title: 'Pet Policy', clauses: ['Hello {{tenant.name'] }).ok,
    ).toBe(false);
  });

  it('trims a valid input', () => {
    const res = validateAddendumInput({
      title: '  Parking Bay Assignment  ',
      clauses: ['  Bay P12 is assigned to {{tenant.name}} for Unit {{unit.number}}.  '],
    });
    expect(res).toEqual({
      ok: true,
      title: 'Parking Bay Assignment',
      clauses: ['Bay P12 is assigned to {{tenant.name}} for Unit {{unit.number}}.'],
    });
  });
});

describe('validateAddendumEffectiveDate (unit test 2)', () => {
  it('refuses yesterday, allows today, allows lease end date, refuses day after lease end, and allows any later date with no lease end', () => {
    const today = '2026-12-07';

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: '2026-12-06',
        today,
        leaseEndDate: '2027-06-30',
      }).ok,
    ).toBe(false);

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: '2026-12-07',
        today,
        leaseEndDate: '2027-06-30',
      }),
    ).toEqual({ ok: true, effectiveDate: '2026-12-07' });

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: '2027-06-30',
        today,
        leaseEndDate: '2027-06-30',
      }),
    ).toEqual({ ok: true, effectiveDate: '2027-06-30' });

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: '2027-07-01',
        today,
        leaseEndDate: '2027-06-30',
      }).ok,
    ).toBe(false);

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: '2030-01-01',
        today,
        leaseEndDate: null,
      }),
    ).toEqual({ ok: true, effectiveDate: '2030-01-01' });

    expect(
      validateAddendumEffectiveDate({
        effectiveDate: null,
        today,
        leaseEndDate: '2027-06-30',
      }),
    ).toEqual({ ok: true, effectiveDate: null });
  });
});

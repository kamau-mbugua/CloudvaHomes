import { describe, expect, it } from 'vitest';
import { validateAddendumForm } from './addendumRules';

describe('validateAddendumForm', () => {
  const today = '2026-12-07';

  it('remaps title errors and validates clauses and effective date', () => {
    const bad = validateAddendumForm({
      title: 'A',
      clauses: ['Hello {{bad}}'],
      effectiveDate: '2026-12-06',
      today,
      leaseEndDate: '2027-06-30',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.title).toBeTruthy();
      expect(bad.errors['clauses[0]']).toBeTruthy();
      expect(bad.errors.effectiveDate).toContain(today);
    }
  });

  it('rejects effectiveDate after leaseEndDate and allows it on leaseEndDate or with no leaseEndDate', () => {
    const tooLate = validateAddendumForm({
      title: 'Parking Bay',
      clauses: ['Bay P12 assigned to {{tenant.name}}.'],
      effectiveDate: '2027-07-01',
      today,
      leaseEndDate: '2027-06-30',
    });
    expect(tooLate.ok).toBe(false);

    const onEnd = validateAddendumForm({
      title: '  Parking Bay  ',
      clauses: ['  Bay P12 assigned to {{tenant.name}}.  '],
      effectiveDate: '2027-06-30',
      today,
      leaseEndDate: '2027-06-30',
    });
    expect(onEnd).toEqual({
      ok: true,
      value: {
        title: 'Parking Bay',
        clauses: ['Bay P12 assigned to {{tenant.name}}.'],
        effectiveDate: '2027-06-30',
      },
    });

    const noEnd = validateAddendumForm({
      title: 'Pet Policy',
      clauses: ['One cat permitted.'],
      effectiveDate: '2030-01-01',
      today,
      leaseEndDate: null,
    });
    expect(noEnd.ok).toBe(true);
  });
});

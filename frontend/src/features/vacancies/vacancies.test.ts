import { describe, expect, it } from 'vitest';
import {
  addOneDayIso,
  bedroomsPhrase,
  buildShareText,
  daysOpenText,
  formatMoveInCosts,
  vacancyStatusLabel,
} from './rules';

describe('vacancies helpers (phase 15, slice 1)', () => {
  it('formats share text with bedrooms, studio, and omitted bedrooms', () => {
    expect(
      buildShareText({
        title: 'Bright 2BR Apartment',
        rentAmount: 3_500_000,
        bedrooms: 2,
        location: 'Kilimani, Nairobi',
        availableFrom: '2026-12-15',
        shortUrl: 'https://go.kodihq.co.ke/AbCd1234',
      }),
    ).toBe(
      'Bright 2BR Apartment. KES 35,000 a month, 2 bedrooms in Kilimani, Nairobi. Available 15 Dec 2026. https://go.kodihq.co.ke/AbCd1234',
    );

    expect(
      buildShareText({
        title: 'Modern Studio',
        rentAmount: 1_800_000,
        bedrooms: 0,
        location: 'Westlands',
        availableFrom: '2027-01-01',
        shortUrl: 'https://go.kodihq.co.ke/StUd1010',
      }),
    ).toBe(
      'Modern Studio. KES 18,000 a month, studio in Westlands. Available 1 Jan 2027. https://go.kodihq.co.ke/StUd1010',
    );

    expect(bedroomsPhrase(1)).toBe(', 1 bedroom');
    expect(bedroomsPhrase(null)).toBe('');
  });

  it('formats move-in cost lines and total due before moving in', () => {
    const summary = formatMoveInCosts({
      lines: [
        { description: 'Security deposit (2 × monthly rent)', amount: 5_000_000, refundable: true },
        { description: 'Lease agreement fee', amount: 100_000, refundable: false },
      ],
      total: 5_100_000,
    });
    expect(summary.lines).toEqual([
      {
        description: 'Security deposit (2 × monthly rent)',
        amount: 5_000_000,
        amountText: 'KES 50,000.00',
        refundable: true,
      },
      {
        description: 'Lease agreement fee',
        amount: 100_000,
        amountText: 'KES 1,000.00',
        refundable: false,
      },
    ]);
    expect(summary.total).toBe(5_100_000);
    expect(summary.totalText).toBe('KES 51,000.00');
  });

  it('formats status labels, close reasons, days open, and notice endDate + 1 day', () => {
    expect(vacancyStatusLabel('DRAFT')).toBe('Draft');
    expect(vacancyStatusLabel('PUBLISHED')).toBe('Published');
    expect(vacancyStatusLabel('CLOSED', 'TENANCY_STARTED')).toBe('Closed (Tenancy started)');
    expect(vacancyStatusLabel('CLOSED', 'WITHDRAWN')).toBe('Closed (Withdrawn)');

    expect(daysOpenText(0, 'DRAFT')).toBe('Opened today');
    expect(daysOpenText(1, 'PUBLISHED')).toBe('1 day open');
    expect(daysOpenText(9, 'PUBLISHED')).toBe('9 days open');
    expect(daysOpenText(5, 'CLOSED')).toBe('Closed after 5 days');

    expect(addOneDayIso('2026-11-30')).toBe('2026-12-01');
  });
});

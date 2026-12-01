import { describe, expect, it } from 'vitest';
import {
  buildVacancyShare,
  cleanFeatures,
  computeMoveInCosts,
  daysOpenFor,
} from './vacancy-rules.js';

describe('vacancy-rules', () => {
  it('cleans, deduplicates case-insensitively, and enforces limits on features', () => {
    expect(cleanFeatures([' Borehole water ', 'Parking', 'parking', ''])).toEqual([
      'Borehole water',
      'Parking',
    ]);
    expect(() => cleanFeatures(['x'.repeat(41)])).toThrow('Some fields are invalid');
  });

  it('computes days open in Nairobi dates', () => {
    expect(daysOpenFor(new Date('2026-12-01T08:00:00Z'), null, '2026-12-06')).toBe(5);
    expect(
      daysOpenFor(new Date('2026-12-01T08:00:00Z'), new Date('2026-12-04T15:00:00Z'), '2026-12-10'),
    ).toBe(3);
  });

  it('builds share text and social URLs with source-specific short links', () => {
    const share = buildVacancyShare({
      title: '2BR Apartment',
      rentAmount: 3500000n,
      bedrooms: 2,
      location: 'Kilimani',
      availableFrom: '2026-12-15',
      url: 'https://amani.kodihq.co.ke/rent/v-1',
      shortUrl: 'https://go.kodihq.co.ke/AbCd1234',
      whatsappShortUrl: 'https://go.kodihq.co.ke/WaSh5678',
      facebookShortUrl: 'https://go.kodihq.co.ke/FbSh9012',
    });
    expect(share.text).toBe(
      '2BR Apartment. KES 35,000 a month, 2 bedrooms in Kilimani. Available 15 Dec 2026. https://go.kodihq.co.ke/AbCd1234',
    );
    expect(share.whatsappUrl).toContain(encodeURIComponent('https://go.kodihq.co.ke/WaSh5678'));
    expect(share.facebookUrl).toBe(
      `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent('https://go.kodihq.co.ke/FbSh9012')}`,
    );
  });

  it('computes move-in costs from fixed and rent-multiple charges', () => {
    const costs = computeMoveInCosts(
      [
        { name: 'Security deposit', amount: null, rentMonths: 2, refundable: true },
        { name: 'Water deposit', amount: 500000n, rentMonths: null, refundable: true },
      ],
      2500000n,
    );
    expect(costs).toEqual({
      lines: [
        { description: 'Security deposit (2 × monthly rent)', amount: 5000000n, refundable: true },
        { description: 'Water deposit', amount: 500000n, refundable: true },
      ],
      total: 5500000n,
    });
  });
});

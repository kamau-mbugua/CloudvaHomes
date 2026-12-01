import { describe, expect, it } from 'vitest';
import {
  buildEmbedHeightMessage,
  buildEmbedVacancyUrl,
  prefillWaitlistFromRentFilters,
  validateWaitlistForm,
} from './waitlistRules';

describe('waitlistRules', () => {
  it('validates consent, Kenyan mobile number, name, and optional criteria', () => {
    const valid = validateWaitlistForm({
      name: '  Jane Wanjiru ',
      phone: '0712 345 678',
      consent: true,
      propertyId: 'prop-1',
      minBedrooms: 2,
      maxRentKes: 35000,
    });
    expect(valid).toEqual({
      ok: true,
      payload: {
        name: 'Jane Wanjiru',
        phone: '0712 345 678',
        consent: true,
        propertyId: 'prop-1',
        minBedrooms: 2,
        maxRent: 3_500_000,
      },
    });

    // Missing consent -> rejected.
    expect(
      validateWaitlistForm({
        name: 'Jane Wanjiru',
        phone: '0712345678',
        consent: false,
        propertyId: '',
        minBedrooms: null,
        maxRentKes: null,
      }).ok,
    ).toBe(false);

    // Invalid phone -> rejected.
    expect(
      validateWaitlistForm({
        name: 'Jane Wanjiru',
        phone: '12345',
        consent: true,
        propertyId: '',
        minBedrooms: null,
        maxRentKes: null,
      }).ok,
    ).toBe(false);

    // Invalid bedrooms (> 10) or maxRent (<= 0) -> rejected.
    expect(
      validateWaitlistForm({
        name: 'Jane Wanjiru',
        phone: '+254712345678',
        consent: true,
        propertyId: '',
        minBedrooms: 12,
        maxRentKes: null,
      }).ok,
    ).toBe(false);
    expect(
      validateWaitlistForm({
        name: 'Jane Wanjiru',
        phone: '+254712345678',
        consent: true,
        propertyId: '',
        minBedrooms: null,
        maxRentKes: 0,
      }).ok,
    ).toBe(false);
  });

  it('prefills criteria from active /rent filters and builds embed URLs and height messages', () => {
    expect(
      prefillWaitlistFromRentFilters(
        { property: 'Sunrise Courts', bedrooms: 3, maxRentKes: 45000 },
        [
          { id: 'p-1', name: 'Baraka Flats' },
          { id: 'p-2', name: 'Sunrise Courts' },
        ],
      ),
    ).toEqual({
      propertyId: 'p-2',
      minBedrooms: 3,
      maxRentKes: 45000,
    });

    expect(buildEmbedVacancyUrl('https://amani.kodihq.co.ke/', 'vac-1')).toBe(
      'https://amani.kodihq.co.ke/rent/vac-1?src=embed',
    );
    expect(buildEmbedHeightMessage(542.3)).toEqual({
      type: 'kodihq-embed-height',
      height: 543,
    });
  });
});

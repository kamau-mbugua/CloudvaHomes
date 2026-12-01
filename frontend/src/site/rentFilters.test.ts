import { describe, expect, it } from 'vitest';
import type { PublicVacancy } from './api';
import {
  EMPTY_RENT_FILTERS,
  activeRentFilterCount,
  filterVacancies,
  propertiesOf,
  toRentQuery,
  vacancySpecsText,
  vacancyWhatsappLink,
} from './rentFilters';

function makeVacancy(overrides: Partial<PublicVacancy> & { id: string }): PublicVacancy {
  return {
    id: overrides.id,
    title: overrides.title ?? 'Spacious home',
    description: overrides.description ?? null,
    rentAmount: overrides.rentAmount ?? 3500000, // KES 35,000
    moveInCosts: overrides.moveInCosts ?? { lines: [], total: 3500000 },
    availableFrom: overrides.availableFrom ?? '2026-12-01',
    bedrooms: 'bedrooms' in overrides ? (overrides.bedrooms ?? null) : 2,
    bathrooms: 'bathrooms' in overrides ? (overrides.bathrooms ?? null) : 2,
    furnished: overrides.furnished ?? false,
    features: overrides.features ?? [],
    coverUrl: overrides.coverUrl ?? null,
    photos: overrides.photos ?? [],
    property: overrides.property ?? { name: 'Sunrise Courts', location: 'Kilimani' },
    contactPhone: overrides.contactPhone ?? '+254712345678',
    whatsappPhone: overrides.whatsappPhone ?? '+254712345678',
  };
}

describe('toRentQuery', () => {
  it('omits unset filters and converts KES maxRent into integer minor units', () => {
    expect(toRentQuery(EMPTY_RENT_FILTERS)).toEqual({});
    expect(toRentQuery({ property: 'Sunrise Courts', bedrooms: 2, maxRentKes: 45000 })).toEqual({
      bedrooms: 2,
      maxRent: 4500000,
    });
    expect(toRentQuery({ property: '', bedrooms: 0, maxRentKes: null })).toEqual({
      bedrooms: 0,
    });
  });
});

describe('filterVacancies', () => {
  const items: PublicVacancy[] = [
    makeVacancy({
      id: 'v1',
      title: 'Studio in Westlands',
      bedrooms: 0,
      rentAmount: 2200000,
      property: { name: 'Jacaranda Heights', location: 'Westlands' },
    }),
    makeVacancy({
      id: 'v2',
      title: '2BR in Kilimani',
      bedrooms: 2,
      rentAmount: 4500000,
      property: { name: 'Sunrise Courts', location: 'Kilimani' },
    }),
    makeVacancy({
      id: 'v3',
      title: '3BR Penthouse',
      bedrooms: 3,
      rentAmount: 8500000,
      property: { name: 'Sunrise Courts', location: 'Kilimani' },
      furnished: true,
    }),
  ];

  it('filters by property, exact bedrooms (including studio = 0), and maxRent in KES', () => {
    expect(filterVacancies(items, EMPTY_RENT_FILTERS).map((v) => v.id)).toEqual(['v1', 'v2', 'v3']);
    expect(
      filterVacancies(items, { ...EMPTY_RENT_FILTERS, property: 'Sunrise Courts' }).map((v) => v.id),
    ).toEqual(['v2', 'v3']);
    expect(
      filterVacancies(items, { ...EMPTY_RENT_FILTERS, bedrooms: 0 }).map((v) => v.id),
    ).toEqual(['v1']);
    expect(
      filterVacancies(items, { ...EMPTY_RENT_FILTERS, maxRentKes: 45000 }).map((v) => v.id),
    ).toEqual(['v1', 'v2']);
    expect(
      filterVacancies(items, {
        property: 'Sunrise Courts',
        bedrooms: 2,
        maxRentKes: 50000,
      }).map((v) => v.id),
    ).toEqual(['v2']);
  });

  it('extracts sorted unique property names and counts active filters', () => {
    expect(propertiesOf(items)).toEqual(['Jacaranda Heights', 'Sunrise Courts']);
    expect(activeRentFilterCount(EMPTY_RENT_FILTERS)).toBe(0);
    expect(
      activeRentFilterCount({ property: 'Sunrise Courts', bedrooms: 2, maxRentKes: 50000 }),
    ).toBe(3);
  });
});

describe('vacancySpecsText and vacancyWhatsappLink', () => {
  it('formats bedroom, bathroom, and furnished specs cleanly', () => {
    expect(vacancySpecsText({ bedrooms: 0, bathrooms: 1, furnished: true })).toBe(
      'Studio · 1 bath · Furnished',
    );
    expect(vacancySpecsText({ bedrooms: 2, bathrooms: 2, furnished: false })).toBe(
      '2 bedrooms · 2 baths',
    );
    expect(vacancySpecsText({ bedrooms: null, bathrooms: null, furnished: false })).toBe('');
  });

  it('builds the pre-filled WhatsApp enquiry link and returns null when phone is missing', () => {
    const link = vacancyWhatsappLink(
      '+254 712 345 678',
      '2BR in Kilimani',
      'https://amani.kodihq.co.ke/rent/v2',
    );
    expect(link).toBe(
      `https://wa.me/254712345678?text=${encodeURIComponent(
        "Hi, I'm interested in 2BR in Kilimani (https://amani.kodihq.co.ke/rent/v2)",
      )}`,
    );
    expect(vacancyWhatsappLink(null, '2BR', 'https://amani.kodihq.co.ke/rent/v2')).toBeNull();
  });
});

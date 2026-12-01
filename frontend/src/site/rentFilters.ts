import type { PublicVacancy } from './api';
import { digitsOnly } from './booking';

export interface RentFilters {
  /** Exact property name (`''` = all properties). */
  property: string;
  /** Exact bedroom count (`null` = any; `0` = studio). */
  bedrooms: number | null;
  /** Maximum monthly rent in whole KES (`null` = any). */
  maxRentKes: number | null;
}

export const EMPTY_RENT_FILTERS: RentFilters = {
  property: '',
  bedrooms: null,
  maxRentKes: null,
};

/**
 * Builds query parameters for `GET /public/sites/:slug/rent`, converting whole KES
 * into integer minor units (cents) as expected by the API.
 */
export function toRentQuery(f: RentFilters): { bedrooms?: number; maxRent?: number } {
  const out: { bedrooms?: number; maxRent?: number } = {};
  if (f.bedrooms !== null && Number.isInteger(f.bedrooms) && f.bedrooms >= 0) {
    out.bedrooms = f.bedrooms;
  }
  if (f.maxRentKes !== null && Number.isFinite(f.maxRentKes) && f.maxRentKes > 0) {
    out.maxRent = Math.round(f.maxRentKes * 100);
  }
  return out;
}

export function filterVacancies(
  vacancies: readonly PublicVacancy[],
  f: RentFilters,
): PublicVacancy[] {
  const maxMinor =
    f.maxRentKes !== null && Number.isFinite(f.maxRentKes) && f.maxRentKes > 0
      ? Math.round(f.maxRentKes * 100)
      : null;

  return vacancies.filter((v) => {
    if (f.property && v.property.name !== f.property) return false;
    if (f.bedrooms !== null && v.bedrooms !== f.bedrooms) return false;
    if (maxMinor !== null && v.rentAmount > maxMinor) return false;
    return true;
  });
}

export function activeRentFilterCount(f: RentFilters): number {
  return [
    f.property !== '',
    f.bedrooms !== null,
    f.maxRentKes !== null && f.maxRentKes > 0,
  ].filter(Boolean).length;
}

export function propertiesOf(vacancies: readonly PublicVacancy[]): string[] {
  return [...new Set(vacancies.map((v) => v.property.name).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );
}

export function vacancySpecsText(
  v: Pick<PublicVacancy, 'bedrooms' | 'bathrooms' | 'furnished'>,
): string {
  const parts: string[] = [];
  if (v.bedrooms !== null) {
    parts.push(v.bedrooms === 0 ? 'Studio' : `${v.bedrooms} bedroom${v.bedrooms === 1 ? '' : 's'}`);
  }
  if (v.bathrooms !== null) {
    parts.push(`${v.bathrooms} bath${v.bathrooms === 1 ? '' : 's'}`);
  }
  if (v.furnished) {
    parts.push('Furnished');
  }
  return parts.join(' · ');
}

/**
 * Builds the `wa.me` enquiry URL pre-filled with `"Hi, I'm interested in {title} ({url})"`.
 */
export function vacancyWhatsappLink(
  whatsappPhone: string | null | undefined,
  title: string,
  url: string,
): string | null {
  const digits = digitsOnly(whatsappPhone);
  if (!digits) return null;
  const text = `Hi, I'm interested in ${title} (${url})`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

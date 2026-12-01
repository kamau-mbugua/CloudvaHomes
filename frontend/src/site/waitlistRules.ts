import type { RentFilters } from './rentFilters';

const KE_PHONE_DIGITS_RE = /^(?:254|0)?([17]\d{8})$/;

export interface WaitlistFormInput {
  name: string;
  phone: string;
  consent: boolean;
  propertyId: string;
  minBedrooms: number | null;
  maxRentKes: number | null;
}

export interface ValidatedWaitlistPayload {
  name: string;
  phone: string;
  consent: true;
  propertyId?: string;
  minBedrooms?: number;
  maxRent?: number;
}

export function isValidKenyanMobile(raw: string): boolean {
  const cleaned = raw.replace(/[\s()-]/g, '').replace(/^\+/, '');
  return KE_PHONE_DIGITS_RE.test(cleaned);
}

export function validateWaitlistForm(
  input: WaitlistFormInput,
): { ok: true; payload: ValidatedWaitlistPayload } | { ok: false; error: string } {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) {
    return { ok: false, error: 'Enter your name (2 to 80 characters).' };
  }
  const phone = input.phone.trim();
  if (!isValidKenyanMobile(phone)) {
    return { ok: false, error: 'Enter a valid Kenyan mobile number, e.g. 0712 345 678.' };
  }
  if (input.minBedrooms !== null) {
    if (!Number.isInteger(input.minBedrooms) || input.minBedrooms < 0 || input.minBedrooms > 10) {
      return { ok: false, error: 'Bedrooms must be between Studio (0) and 10.' };
    }
  }
  let maxRentMinor: number | undefined;
  if (input.maxRentKes !== null) {
    if (!Number.isFinite(input.maxRentKes) || input.maxRentKes <= 0) {
      return { ok: false, error: 'Enter a maximum monthly rent above zero.' };
    }
    maxRentMinor = Math.round(input.maxRentKes * 100);
  }
  if (!input.consent) {
    return { ok: false, error: 'Tick the consent box so we can send you SMS alerts.' };
  }

  return {
    ok: true,
    payload: {
      name,
      phone,
      consent: true,
      ...(input.propertyId ? { propertyId: input.propertyId } : {}),
      ...(input.minBedrooms !== null ? { minBedrooms: input.minBedrooms } : {}),
      ...(maxRentMinor !== undefined ? { maxRent: maxRentMinor } : {}),
    },
  };
}

export function prefillWaitlistFromRentFilters(
  filters: RentFilters,
  rentProperties: readonly { id: string; name: string }[],
): { propertyId: string; minBedrooms: number | null; maxRentKes: number | null } {
  const matchedProp = filters.property
    ? rentProperties.find((p) => p.name === filters.property)
    : undefined;
  return {
    propertyId: matchedProp?.id ?? '',
    minBedrooms: filters.bedrooms,
    maxRentKes: filters.maxRentKes,
  };
}

export function buildEmbedVacancyUrl(origin: string, vacancyId: string): string {
  return `${origin.replace(/\/$/, '')}/rent/${encodeURIComponent(vacancyId)}?src=embed`;
}

export function buildEmbedHeightMessage(heightPx: number): {
  type: 'kodihq-embed-height';
  height: number;
} {
  const safe = Number.isFinite(heightPx) && heightPx > 0 ? Math.ceil(heightPx) : 120;
  return {
    type: 'kodihq-embed-height',
    height: Math.max(120, safe),
  };
}

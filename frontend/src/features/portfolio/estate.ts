/**
 * Estate and sectional-title helpers (phase 16, slice 1):
 * property modes, "Who pays" (`billTo`) labels, ownership badges, and estate share % math.
 */

export type PropertyMode = 'RENTAL' | 'ESTATE' | 'SECTIONAL';
export type TenancyKind = 'OCCUPANCY' | 'OWNERSHIP';
export type ChargeBillTo = 'OCCUPANT' | 'OWNER' | 'OCCUPANT_OR_OWNER';

export const PROPERTY_MODE_LABELS: Record<PropertyMode, string> = {
  RENTAL: 'Rental',
  ESTATE: 'Estate',
  SECTIONAL: 'Sectional title',
};

export const PROPERTY_MODE_OPTIONS: { value: PropertyMode; label: string }[] = [
  { value: 'RENTAL', label: PROPERTY_MODE_LABELS.RENTAL },
  { value: 'ESTATE', label: PROPERTY_MODE_LABELS.ESTATE },
  { value: 'SECTIONAL', label: PROPERTY_MODE_LABELS.SECTIONAL },
];

export function propertyModeLabel(mode?: PropertyMode | string | null): string {
  if (mode && mode in PROPERTY_MODE_LABELS) {
    return PROPERTY_MODE_LABELS[mode as PropertyMode];
  }
  return PROPERTY_MODE_LABELS.RENTAL;
}

export function isEstatePropertyMode(mode?: PropertyMode | string | null): boolean {
  return mode === 'ESTATE' || mode === 'SECTIONAL';
}

export const CHARGE_BILL_TO_LABELS: Record<ChargeBillTo, string> = {
  OCCUPANT: 'Tenant',
  OWNER: 'Owner',
  OCCUPANT_OR_OWNER: 'Tenant, or the owner when empty',
};

export const CHARGE_BILL_TO_OPTIONS: { value: ChargeBillTo; label: string }[] = [
  { value: 'OCCUPANT', label: CHARGE_BILL_TO_LABELS.OCCUPANT },
  { value: 'OWNER', label: CHARGE_BILL_TO_LABELS.OWNER },
  { value: 'OCCUPANT_OR_OWNER', label: CHARGE_BILL_TO_LABELS.OCCUPANT_OR_OWNER },
];

export function chargeBillToLabel(billTo?: ChargeBillTo | string | null): string {
  if (billTo && billTo in CHARGE_BILL_TO_LABELS) {
    return CHARGE_BILL_TO_LABELS[billTo as ChargeBillTo];
  }
  return CHARGE_BILL_TO_LABELS.OCCUPANT;
}

export function isOwnershipTenancy(tenancy: { kind?: TenancyKind | string | null }): boolean {
  return tenancy.kind === 'OWNERSHIP';
}

export function ownerBadgeFor(
  kind?: TenancyKind | string | null,
): { label: 'Owner'; tone: string } | null {
  return kind === 'OWNERSHIP' ? { label: 'Owner', tone: 'ad__badge--info' } : null;
}

/**
 * Formats basis points (1–10000) as a percentage string without float rounding:
 * 10000 → "100%", 250 → "2.5%", 125 → "1.25%", null → "—".
 */
export function formatQuotaShare(quotaBps?: number | null): string {
  if (quotaBps == null) return '—';
  return `${quotaBpsToInput(quotaBps)}%`;
}

/** Basis points → plain input string without "%": 250 → "2.5", 1000 → "10", null → "". */
export function quotaBpsToInput(quotaBps?: number | null): string {
  if (quotaBps == null || !Number.isInteger(quotaBps)) return '';
  const whole = Math.floor(quotaBps / 100);
  const rem = Math.abs(quotaBps % 100);
  if (rem === 0) return String(whole);
  const frac = String(rem).padStart(2, '0').replace(/0+$/, '');
  return `${whole}.${frac}`;
}

export type ParsedSharePercent =
  | { ok: true; quotaBps: number | null }
  | { ok: false; error: string };

const SHARE_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parses an optional share percentage (0.01%–100%, i.e. 1–10000 bps) using integer arithmetic.
 * Empty input is valid (`quotaBps: null`) when the share is optional.
 */
export function parseSharePercent(input: string): ParsedSharePercent {
  const trimmed = input.trim().replace(/%\s*$/, '').trim();
  if (!trimmed) return { ok: true, quotaBps: null };
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Enter a share between 0.01% and 100%.' };
  }
  if (/^\d+\.\d{3,}$/.test(trimmed)) {
    return { ok: false, error: 'Use at most two decimal places.' };
  }
  const match = SHARE_RE.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Enter a percentage like 2.5 or 10.' };
  }
  const whole = Number(match[1]);
  const frac = Number((match[2] ?? '').padEnd(2, '0'));
  const bps = whole * 100 + frac;
  if (!Number.isSafeInteger(bps) || bps < 1 || bps > 10_000) {
    return { ok: false, error: 'Enter a share above 0% and at most 100%.' };
  }
  return { ok: true, quotaBps: bps };
}

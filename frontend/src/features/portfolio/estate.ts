/**
 * Estate and sectional-title helpers (phase 16):
 * property modes, "Who pays" (`billTo`) labels, ownership badges, estate share % math,
 * fund kinds, budget apportionment bases, billing frequencies, preview rows, and fund balances.
 */

import { formatKES, parseAmount } from '../../lib/money';

export type PropertyMode = 'RENTAL' | 'ESTATE' | 'SECTIONAL';
export type TenancyKind = 'OCCUPANCY' | 'OWNERSHIP';
export type ChargeBillTo = 'OCCUPANT' | 'OWNER' | 'OCCUPANT_OR_OWNER';
export type FundKind = 'OPERATING' | 'SINKING' | 'RESERVE' | 'LEVY';
export type ApportionBasis = 'QUOTA' | 'FLOOR_AREA' | 'EQUAL' | 'UNIT_TYPE';
export type ChargeFrequency = 1 | 3;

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

// ── Funds & budgets (phase 16, slice 2) ──

export const FUND_KIND_LABELS: Record<FundKind, string> = {
  OPERATING: 'Operating',
  SINKING: 'Sinking',
  RESERVE: 'Reserve',
  LEVY: 'Special levy',
};

/** Fund kinds selectable on estate and sectional properties. */
export const ESTATE_FUND_KIND_OPTIONS: { value: FundKind; label: string }[] = [
  { value: 'OPERATING', label: FUND_KIND_LABELS.OPERATING },
  { value: 'SINKING', label: FUND_KIND_LABELS.SINKING },
  { value: 'RESERVE', label: FUND_KIND_LABELS.RESERVE },
  { value: 'LEVY', label: FUND_KIND_LABELS.LEVY },
];

export function fundKindLabel(kind?: FundKind | string | null): string {
  if (kind && kind in FUND_KIND_LABELS) {
    return FUND_KIND_LABELS[kind as FundKind];
  }
  return FUND_KIND_LABELS.OPERATING;
}

export const APPORTION_BASIS_LABELS: Record<ApportionBasis, string> = {
  QUOTA: 'Owner share (%)',
  FLOOR_AREA: 'Floor area (sq ft)',
  EQUAL: 'Equally per unit',
  UNIT_TYPE: 'By unit type',
};

export const APPORTION_BASIS_OPTIONS: { value: ApportionBasis; label: string }[] = [
  { value: 'QUOTA', label: APPORTION_BASIS_LABELS.QUOTA },
  { value: 'FLOOR_AREA', label: APPORTION_BASIS_LABELS.FLOOR_AREA },
  { value: 'EQUAL', label: APPORTION_BASIS_LABELS.EQUAL },
  { value: 'UNIT_TYPE', label: APPORTION_BASIS_LABELS.UNIT_TYPE },
];

export function apportionBasisLabel(basis?: ApportionBasis | string | null): string {
  if (basis && basis in APPORTION_BASIS_LABELS) {
    return APPORTION_BASIS_LABELS[basis as ApportionBasis];
  }
  return APPORTION_BASIS_LABELS.EQUAL;
}

export const CHARGE_FREQUENCY_OPTIONS: { value: ChargeFrequency; label: string }[] = [
  { value: 1, label: 'Monthly' },
  { value: 3, label: 'Quarterly' },
];

/** 1 → "Monthly", 3 → "Quarterly". */
export function chargeFrequencyLabel(everyMonths?: number | null): 'Monthly' | 'Quarterly' {
  return everyMonths === 3 ? 'Quarterly' : 'Monthly';
}

/** Period schedule hint for budget cards and preview tables. */
export function budgetPeriodLabel(everyMonths?: number | null): string {
  return everyMonths === 3 ? 'Quarterly (Jan, Apr, Jul, Oct)' : 'Monthly';
}

export interface FundBalanceDisplay {
  text: string;
  isNegative: boolean;
  className: string;
}

/** Formats a fund's cash balance and flags negative balances in red (`py__neg`). */
export function formatFundBalance(minor: number): FundBalanceDisplay {
  const isNegative = minor < 0;
  return {
    text: formatKES(minor),
    isNegative,
    className: isNegative ? 'num py__neg' : 'num',
  };
}

export interface BudgetPreviewInputRow {
  unitId: string;
  unitNumber: string;
  weight?: number | null;
  shareBps: number | null;
  amount: number;
}

export interface FormattedBudgetPreviewRow {
  unitId: string;
  unitNumber: string;
  shareLabel: string;
  amount: number;
  amountText: string;
}

export interface FormattedBudgetPreview {
  rows: FormattedBudgetPreviewRow[];
  periodTotal: number;
  periodTotalText: string;
  yearlyAmount: number;
  yearlyAmountText: string;
  frequencyLabel: 'Monthly' | 'Quarterly';
}

/** Builds formatted preview rows and totals for the Set Budget preview table. */
export function buildBudgetPreviewDisplay(input: {
  rows: readonly BudgetPreviewInputRow[];
  periodTotal?: number;
  yearlyAmount: number;
  everyMonths: number;
}): FormattedBudgetPreview {
  const rows: FormattedBudgetPreviewRow[] = input.rows.map((r) => ({
    unitId: r.unitId,
    unitNumber: r.unitNumber,
    shareLabel: r.shareBps != null ? formatQuotaShare(r.shareBps) : '—',
    amount: r.amount,
    amountText: formatKES(r.amount),
  }));
  const sum = rows.reduce((acc, r) => acc + r.amount, 0);
  const periodTotal = input.periodTotal ?? sum;
  return {
    rows,
    periodTotal,
    periodTotalText: formatKES(periodTotal),
    yearlyAmount: input.yearlyAmount,
    yearlyAmountText: formatKES(input.yearlyAmount),
    frequencyLabel: chargeFrequencyLabel(input.everyMonths),
  };
}

/** Parses a non-zero signed amount in KES shillings (e.g. "50000" or "-12500.50") to minor units. */
export function parseSignedAmount(
  input: string,
): { ok: true; minor: number } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Enter an amount.' };
  const negative = trimmed.startsWith('-');
  const unsigned = trimmed.replace(/^[+-]\s*/, '');
  const parsed = parseAmount(unsigned);
  if (!parsed.ok) {
    return { ok: false, error: 'Enter a non-zero amount like 50,000 or -12,500.' };
  }
  if (parsed.minor === 0) {
    return { ok: false, error: 'The adjustment amount cannot be zero.' };
  }
  return { ok: true, minor: negative ? -parsed.minor : parsed.minor };
}

// ── Special levies (phase 16, slice 3) ──

export type LevyStatus = 'DRAFT' | 'ISSUED' | 'CANCELLED';

export const LEVY_STATUS_LABELS: Record<LevyStatus, string> = {
  DRAFT: 'Draft',
  ISSUED: 'Issued',
  CANCELLED: 'Cancelled',
};

export function levyStatusBadge(status: LevyStatus): { label: string; tone: string } {
  switch (status) {
    case 'ISSUED':
      return { label: LEVY_STATUS_LABELS.ISSUED, tone: 'ad__badge--ok' };
    case 'CANCELLED':
      return { label: LEVY_STATUS_LABELS.CANCELLED, tone: 'ad__badge--off' };
    case 'DRAFT':
    default:
      return { label: LEVY_STATUS_LABELS.DRAFT, tone: 'ad__badge--info' };
  }
}

/**
 * Splits a unit's minor-unit share across `instalments` (1..24) using integer arithmetic:
 * `floor(share / n)` per instalment, with `share % n` added to instalment 1.
 */
export function splitLevyInstalments(share: number, instalments: number): number[] {
  if (!Number.isInteger(instalments) || instalments < 1) return [];
  const total = Math.max(0, Math.trunc(share));
  const base = Math.floor(total / instalments);
  const rem = total - base * instalments;
  return Array.from({ length: instalments }, (_, i) => (i === 0 ? base + rem : base));
}

/**
 * Computes the `YYYY-MM-DD` schedule for `instalments` starting on `firstIssueOn`:
 * instalment 1 is `firstIssueOn`; subsequent instalments fall monthly on `min(day, 28)`.
 */
export function levyInstalmentDates(firstIssueOn: string, instalments: number): string[] {
  if (!Number.isInteger(instalments) || instalments < 1) return [];
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(firstIssueOn);
  if (!match) return [];
  const baseY = Number(match[1]);
  const baseM = Number(match[2]);
  const cappedDay = Math.min(Number(match[3]), 28);
  const dates: string[] = [firstIssueOn];
  for (let i = 1; i < instalments; i++) {
    const totalMonths = baseY * 12 + (baseM - 1) + i;
    const y = Math.floor(totalMonths / 12);
    const m = (totalMonths % 12) + 1;
    dates.push(
      `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(cappedDay).padStart(2, '0')}`,
    );
  }
  return dates;
}

export interface LevyCollectionDisplay {
  collectedText: string;
  totalText: string;
  percent: number;
  text: string;
}

/** Formats collected-so-far vs total levy (minor units) with integer percentage. */
export function formatLevyCollection(
  collectedMinor: number,
  totalMinor: number,
): LevyCollectionDisplay {
  const collected = Math.max(0, Math.trunc(collectedMinor));
  const total = Math.max(0, Math.trunc(totalMinor));
  const percent = total > 0 ? Math.min(100, Math.floor((collected * 100) / total)) : 0;
  const collectedText = formatKES(collected);
  const totalText = formatKES(total);
  return {
    collectedText,
    totalText,
    percent,
    text: `${collectedText} of ${totalText} (${percent}%)`,
  };
}

// ── Owner view, shared documents, broadcast audiences & company owners (phase 16, slice 4) ──

export interface NamedParty {
  firstName: string;
  lastName: string;
  companyName?: string | null;
}

/** Company name when set, else `"First Last"`. */
export function partyName(p: NamedParty): string {
  const company = p.companyName?.trim();
  if (company) return company;
  return `${p.firstName} ${p.lastName}`.trim();
}

/** `"Company Ltd (First Last)"` when `companyName` is set, else `"First Last"`. */
export function partyNameWithContact(p: NamedParty): string {
  const person = `${p.firstName} ${p.lastName}`.trim();
  const company = p.companyName?.trim();
  if (!company) return person;
  return person ? `${company} (${person})` : company;
}

export type EstateDocumentCategory = 'AGM_MINUTES' | 'ACCOUNTS' | 'RULES' | 'NOTICE' | 'OTHER';

export const ESTATE_DOCUMENT_CATEGORY_LABELS: Record<EstateDocumentCategory, string> = {
  AGM_MINUTES: 'AGM minutes',
  ACCOUNTS: 'Audited accounts',
  RULES: 'Estate rules & by-laws',
  NOTICE: 'Notice',
  OTHER: 'Other',
};

export const ESTATE_DOCUMENT_CATEGORY_OPTIONS: {
  value: EstateDocumentCategory;
  label: string;
}[] = [
  { value: 'AGM_MINUTES', label: ESTATE_DOCUMENT_CATEGORY_LABELS.AGM_MINUTES },
  { value: 'ACCOUNTS', label: ESTATE_DOCUMENT_CATEGORY_LABELS.ACCOUNTS },
  { value: 'RULES', label: ESTATE_DOCUMENT_CATEGORY_LABELS.RULES },
  { value: 'NOTICE', label: ESTATE_DOCUMENT_CATEGORY_LABELS.NOTICE },
  { value: 'OTHER', label: ESTATE_DOCUMENT_CATEGORY_LABELS.OTHER },
];

export function estateDocumentCategoryLabel(
  category?: EstateDocumentCategory | string | null,
): string {
  if (category && category in ESTATE_DOCUMENT_CATEGORY_LABELS) {
    return ESTATE_DOCUMENT_CATEGORY_LABELS[category as EstateDocumentCategory];
  }
  return ESTATE_DOCUMENT_CATEGORY_LABELS.OTHER;
}

export type BroadcastAudience = 'OCCUPANTS' | 'OWNERS' | 'EVERYONE';

export const BROADCAST_AUDIENCE_LABELS: Record<BroadcastAudience, string> = {
  OCCUPANTS: 'Occupants',
  OWNERS: 'Owners',
  EVERYONE: 'Everyone',
};

export const BROADCAST_AUDIENCE_OPTIONS: { value: BroadcastAudience; label: string }[] = [
  { value: 'OCCUPANTS', label: BROADCAST_AUDIENCE_LABELS.OCCUPANTS },
  { value: 'OWNERS', label: BROADCAST_AUDIENCE_LABELS.OWNERS },
  { value: 'EVERYONE', label: BROADCAST_AUDIENCE_LABELS.EVERYONE },
];

export function broadcastAudienceLabel(audience?: BroadcastAudience | string | null): string {
  if (audience && audience in BROADCAST_AUDIENCE_LABELS) {
    return BROADCAST_AUDIENCE_LABELS[audience as BroadcastAudience];
  }
  return BROADCAST_AUDIENCE_LABELS.OCCUPANTS;
}

/**
 * Portal menu rule: "Fund statements" appears only when the signed-in account currently owns
 * at least one unit (`kind === 'OWNERSHIP'` and `status` in `ACTIVE | NOTICE`).
 */
export function hasCurrentOwnership(
  tenancies?: readonly { kind?: TenancyKind | string | null; status?: string | null }[] | null,
): boolean {
  if (!tenancies) return false;
  return tenancies.some(
    (t) => t.kind === 'OWNERSHIP' && (t.status === 'ACTIVE' || t.status === 'NOTICE'),
  );
}

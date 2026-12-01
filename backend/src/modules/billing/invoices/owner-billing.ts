import type { ChargeBillTo, TenancyKind } from '../../../generated/prisma/client.js';

/**
 * Pure routing rules for Phase 16 unit-owner billing:
 * - who pays each recurring charge (`FIXED`, `VARIABLE`, `METERED`);
 * - changeover cut-off for meter readings on or before a tenancy's start day;
 * - omitting a `KES 0` rent line on owner-occupier occupancy invoices that carry utility lines;
 * - skipping empty `OWNERSHIP` monthly invoices;
 * - picking the tenant account for M-Pesa payments referencing `{propertyCode}-{unitNumber}`.
 */

export function chargeAppliesToTenancy(
  billTo: ChargeBillTo,
  tenancyKind: TenancyKind,
  unitHasOccupant: boolean,
): boolean {
  if (tenancyKind === 'OCCUPANCY') {
    return billTo === 'OCCUPANT' || billTo === 'OCCUPANT_OR_OWNER';
  }
  return billTo === 'OWNER' || (billTo === 'OCCUPANT_OR_OWNER' && !unitHasOccupant);
}

/**
 * Meter readings taken on or before a tenancy's start day (Nairobi date) belong to the previous
 * occupant or previous owner, never to the incoming one. Variable entries have no date: they go
 * to whoever is billed for their period.
 */
export function isDatedOnOrBeforeStart(itemDay: string, startDay: string | null): boolean {
  return Boolean(startDay && itemDay <= startDay);
}

/**
 * Ownership tenancies never carry a `RENT` line. Occupancy tenancies carry `RENT` as usual,
 * except a `0` rent line is left out when the invoice has other charge lines (owner-occupier).
 */
export function shouldIncludeRentLine(
  tenancyKind: TenancyKind,
  rentAmount: bigint,
  chargeLineCount: number,
): boolean {
  if (tenancyKind === 'OWNERSHIP') return false;
  if (rentAmount === 0n && chargeLineCount > 0) return false;
  return true;
}

/** An ownership tenancy with no billable lines for the period gets no monthly invoice. */
export function shouldSkipMonthlyInvoice(tenancyKind: TenancyKind, lineCount: number): boolean {
  return tenancyKind === 'OWNERSHIP' && lineCount === 0;
}

/**
 * M-Pesa unit reference (`SC-A4`): routes to the unit's current occupant when let, otherwise
 * to its current unit owner.
 */
export function pickUnitReferenceTenant(
  tenancies: readonly { kind: TenancyKind; tenantId: string }[],
): string | null {
  const occupant = tenancies.find((t) => t.kind === 'OCCUPANCY');
  if (occupant) return occupant.tenantId;
  const owner = tenancies.find((t) => t.kind === 'OWNERSHIP');
  return owner?.tenantId ?? null;
}

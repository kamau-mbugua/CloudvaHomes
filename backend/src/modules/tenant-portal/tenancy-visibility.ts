import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import type { Db } from '../../prisma/prisma.module.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Phase 14, slice 4: up to 12 months after `endDate` (Nairobi), an ended tenancy stays visible
 * in the tenant portal as read-only. After 12 months (`today > endDate + 12 months`) it is
 * archived (`404 TENANCY_ARCHIVED` and omitted from lists/switcher), UNLESS the tenant still
 * owes that organisation money (`accountBalance > 0n`).
 */

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

/** Calendar date 12 months after `endDate` ("YYYY-MM-DD", clamping Feb 29 → Feb 28). */
export function archiveCutoffDay(endDate: Date): string {
  const year = endDate.getUTCFullYear() + 1;
  const month = endDate.getUTCMonth();
  const day = Math.min(endDate.getUTCDate(), daysInUtcMonth(year, month));
  return formatDateOnly(new Date(Date.UTC(year, month, day)));
}

export function isTenancyArchived(
  tenancy: { status: string; endDate: Date | null },
  today: string,
  accountBalance: bigint,
): boolean {
  if (tenancy.status !== 'ENDED' || !tenancy.endDate) return false;
  if (accountBalance > 0n) return false;
  return today > archiveCutoffDay(tenancy.endDate);
}

/**
 * True when a `Tenant` record still has something visible in the tenant portal:
 * - prospect accounts with 0 tenancies remain visible (invited before moving in);
 * - accounts with ≥1 tenancy remain visible while at least one tenancy is not archived.
 */
export function hasVisiblePortalTenancy(
  tenancies: readonly { status: string; endDate: Date | null }[],
  today: string,
  accountBalance: bigint,
): boolean {
  if (tenancies.length === 0) return true;
  return tenancies.some((t) => !isTenancyArchived(t, today, accountBalance));
}

export function tenancyArchivedError(orgName: string): AppError {
  return new AppError(
    404,
    'TENANCY_ARCHIVED',
    `This home was archived 12 months after you moved out. Contact ${orgName} for your records.`,
  );
}

/** Owed per tenant (`invoiced - credited - paid`), matching `TenantsService.balances`. */
export async function tenantAccountBalances(
  client: PrismaService | Db,
  tenantIds: string[],
): Promise<Map<string, bigint>> {
  if (!tenantIds.length) return new Map();
  const db = client as Db;
  const [inv, paid] = await Promise.all([
    db.invoice.groupBy({
      by: ['tenantId'],
      where: { tenantId: { in: tenantIds }, status: { not: 'VOID' } },
      _sum: { total: true, creditedAmount: true },
    }),
    db.payment.groupBy({
      by: ['tenantId'],
      where: { tenantId: { in: tenantIds } },
      _sum: { amount: true },
    }),
  ]);
  const out = new Map<string, bigint>(tenantIds.map((id) => [id, 0n]));
  for (const r of inv) {
    out.set(
      r.tenantId,
      (out.get(r.tenantId) ?? 0n) + (r._sum.total ?? 0n) - (r._sum.creditedAmount ?? 0n),
    );
  }
  for (const r of paid) {
    out.set(r.tenantId, (out.get(r.tenantId) ?? 0n) - (r._sum.amount ?? 0n));
  }
  return out;
}

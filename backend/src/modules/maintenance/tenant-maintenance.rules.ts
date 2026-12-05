import type { WorkOrderStatus } from '../../generated/prisma/client.js';

export type TenantRequestStage =
  'REPORTED' | 'ARRANGED' | 'IN_PROGRESS' | 'CHECKING' | 'RESOLVED' | 'CANCELLED';

export const TENANT_RATING_WINDOW_DAYS = 30;
export const TENANT_RATING_WINDOW_MS = TENANT_RATING_WINDOW_DAYS * 86_400_000;

const CHECKING_WO_STATUSES = new Set<WorkOrderStatus>(['DONE', 'VERIFIED', 'PAID']);
const ARRANGED_WO_STATUSES = new Set<WorkOrderStatus>(['SENT', 'QUOTED', 'APPROVED']);

/**
 * Maps a maintenance request and its work orders to the tenant-facing progress stage.
 * Cancelled work orders count for nothing; checks from the top down so the first match wins.
 */
export function tenantStage(
  request: {
    status: string;
    vendorId: string | null;
    vendorCompletedAt: Date | null;
  },
  workOrders: readonly { status: WorkOrderStatus }[],
): TenantRequestStage {
  if (request.status === 'CANCELLED') return 'CANCELLED';
  if (request.status === 'RESOLVED') return 'RESOLVED';

  const live = workOrders.filter((w) => w.status !== 'CANCELLED');
  const sentOrLater = live.filter((w) => w.status !== 'DRAFT');
  const hasInProgressWo = sentOrLater.some((w) => w.status === 'IN_PROGRESS');
  const hasDoneOrLaterWo = sentOrLater.some((w) => CHECKING_WO_STATUSES.has(w.status));

  if ((hasDoneOrLaterWo && !hasInProgressWo) || request.vendorCompletedAt !== null) {
    return 'CHECKING';
  }
  if (hasInProgressWo || (sentOrLater.length === 0 && request.status === 'IN_PROGRESS')) {
    return 'IN_PROGRESS';
  }
  if (request.vendorId !== null || sentOrLater.some((w) => ARRANGED_WO_STATUSES.has(w.status))) {
    return 'ARRANGED';
  }
  return 'REPORTED';
}

/**
 * Picks the vendor name to show to the tenant once a vendor is assigned or a work order has been
 * sent (never DRAFT or CANCELLED). Returns null before that.
 */
export function tenantVendorName(
  request: { vendor: { name: string } | null },
  workOrders: readonly { status: WorkOrderStatus; createdAt: Date; vendor: { name: string } }[],
): string | null {
  const sent = workOrders
    .filter((w) => w.status !== 'DRAFT' && w.status !== 'CANCELLED')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  if (sent[0]) return sent[0].vendor.name;
  return request.vendor?.name ?? null;
}

/** True when the tenant can still submit their one-time rating (resolved, unrated, within 30 days). */
export function canTenantRate(
  request: {
    status: string;
    resolvedAt: Date | null;
    tenantRating: number | null;
  },
  now: Date,
): boolean {
  if (request.status !== 'RESOLVED') return false;
  if (request.tenantRating !== null) return false;
  if (!request.resolvedAt) return false;
  return now.getTime() - request.resolvedAt.getTime() <= TENANT_RATING_WINDOW_MS;
}

/**
 * Rounds a rating average half up to one decimal place (e.g. 4.25 -> 4.3), or null when count is 0.
 * Uses integer math on `(sum * 10) / count` to avoid binary floating-point edge cases.
 */
export function roundRatingAvg(sum: number, count: number): number | null {
  if (count <= 0) return null;
  const tenths = Math.floor((sum * 20 + count) / (2 * count));
  return tenths / 10;
}

import type { ApprovalRuleKind, RemittanceDirection } from '../../generated/prisma/client.js';

/** Largest minimum threshold accepted: KES 1,000,000,000.00 in integer minor units (cents). */
export const MAX_APPROVAL_MIN_AMOUNT = 100_000_000_000;

export const APPROVAL_RULE_KINDS: readonly ApprovalRuleKind[] = [
  'REMITTANCE',
  'DEPOSIT_REFUND',
  'WORK_ORDER',
  'BOOKS_UNLOCK',
];

/**
 * Whether an approval rule applies to `amount` (minor units).
 * `null` or non-positive amounts count as `0n`, so `minAmount = 0n` covers every item
 * (including deposit statements that refund nothing).
 */
export function approvalRuleApplies(
  rule: { minAmount: bigint } | null | undefined,
  amount: bigint | null | undefined,
): boolean {
  if (!rule) return false;
  const effective = amount !== null && amount !== undefined && amount > 0n ? amount : 0n;
  return effective >= rule.minAmount;
}

/** Remittance rules apply only to money going out (`TO_LANDLORD`) at or above `minAmount`. */
export function remittanceRuleApplies(
  rule: { minAmount: bigint } | null | undefined,
  remittance: { direction: RemittanceDirection; net: bigint },
): boolean {
  if (remittance.direction !== 'TO_LANDLORD') return false;
  return approvalRuleApplies(rule, remittance.net);
}

export type PendingApprovalKind =
  | 'REMITTANCE_APPROVE'
  | 'REMITTANCE_RELEASE'
  | 'DEPOSIT_APPROVE'
  | 'DEPOSIT_RELEASE'
  | 'WORK_ORDER_APPROVE'
  | 'BOOKS_UNLOCK_APPROVE';

export interface PendingApprovalItem {
  kind: PendingApprovalKind;
  id: string;
  title: string;
  amount: bigint;
  requestedBy: { id: string; name: string } | null;
  requestedAt: Date;
  link: string;
}

/** Oldest waiting item first (`requestedAt` ascending, broken deterministically by `id`). */
export function sortPendingApprovals<T extends { id: string; requestedAt: Date }>(
  items: readonly T[],
): T[] {
  return [...items].sort(
    (a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id),
  );
}

export function summarizePendingApprovals(items: readonly { amount: bigint }[]): {
  count: number;
  amount: bigint;
} {
  return {
    count: items.length,
    amount: items.reduce((sum, item) => sum + item.amount, 0n),
  };
}

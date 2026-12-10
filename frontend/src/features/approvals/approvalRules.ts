import type { OrgKind } from '../../lib/auth/types';
import { formatKES, minorToInput, parseAmount } from '../../lib/money';

export type ApprovalRuleKind = 'REMITTANCE' | 'DEPOSIT_REFUND' | 'WORK_ORDER' | 'BOOKS_UNLOCK';

export interface ApprovalRuleSummary {
  kind: ApprovalRuleKind;
  rule: { minAmount: number; updatedAt: string } | null;
  peopleWhoCanApprove: number;
  peopleWhoCanRelease: number;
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
  amount: number;
  requestedBy: { id: string; name: string } | null;
  requestedAt: string;
  link: string;
}

/** KES 1,000,000,000.00 in integer minor units (cents). */
export const MAX_APPROVAL_MIN_AMOUNT = 100_000_000_000;

export const APPROVALS_NAV_PERMISSIONS = [
  'remittances:approve',
  'remittances:pay',
  'payments:refund',
  'work-orders:approve',
  'accounting:manage',
] as const;

export const APPROVAL_RULE_META: Record<
  ApprovalRuleKind,
  { title: string; description: string }
> = {
  REMITTANCE: {
    title: 'Landlord remittances',
    description:
      'When on, the person who approves a payout remittance to a landlord can’t also record it paid.',
  },
  DEPOSIT_REFUND: {
    title: 'Deposit refunds',
    description:
      'When on, the person who sends a deposit statement can’t approve it, and the person who approves it can’t pay out the refund.',
  },
  WORK_ORDER: {
    title: 'Work orders: quotes and agreed amounts from (KES)',
    description:
      'When on, quotes and agreed amounts at or above this amount need a manager or owner to approve.',
  },
  BOOKS_UNLOCK: {
    title: 'Unlocking the books (any)',
    description:
      'When on, unlocking locked accounting months requires a second person with accounting manage permission to approve.',
  },
};

export const PENDING_APPROVAL_STEP: Record<
  PendingApprovalKind,
  { label: string; actionLabel: string; byPrefix: string }
> = {
  REMITTANCE_APPROVE: {
    label: 'Remittance · Approve',
    actionLabel: 'Review & approve',
    byPrefix: 'Drafted by',
  },
  REMITTANCE_RELEASE: {
    label: 'Remittance · Pay',
    actionLabel: 'Open to pay',
    byPrefix: 'Approved by',
  },
  DEPOSIT_APPROVE: {
    label: 'Deposit statement · Approve',
    actionLabel: 'Review & approve',
    byPrefix: 'Sent by',
  },
  DEPOSIT_RELEASE: {
    label: 'Deposit refund · Pay',
    actionLabel: 'Open to refund',
    byPrefix: 'Approved by',
  },
  WORK_ORDER_APPROVE: {
    label: 'Work order · Approve',
    actionLabel: 'Review & approve',
    byPrefix: 'Quoted by',
  },
  BOOKS_UNLOCK_APPROVE: {
    label: 'Unlock books · Approve',
    actionLabel: 'Review & approve',
    byPrefix: 'Asked by',
  },
};

/** Formats the Amount cell on the Approvals page: "—" for items with no amount (e.g. books unlock). */
export function formatPendingApprovalAmount(
  item: Pick<PendingApprovalItem, 'kind' | 'amount'>,
): string {
  if (item.kind === 'BOOKS_UNLOCK_APPROVE') return '—';
  return formatKES(item.amount);
}

/** Which approval rule rows appear in Settings → Organisation: remittances show only for agencies. */
export function visibleApprovalRuleKinds(orgKind: OrgKind | null | undefined): ApprovalRuleKind[] {
  if (orgKind === 'AGENCY') return ['REMITTANCE', 'DEPOSIT_REFUND', 'WORK_ORDER', 'BOOKS_UNLOCK'];
  if (orgKind === 'LANDLORD') return ['DEPOSIT_REFUND', 'WORK_ORDER', 'BOOKS_UNLOCK'];
  if (orgKind === 'HOST') return ['BOOKS_UNLOCK'];
  return [];
}

/** Converts a rule's `minAmount` (minor units) to the text input value (`""` for 0 = every one). */
export function minAmountToInput(minAmount: number | null | undefined): string {
  if (!minAmount || minAmount <= 0) return '';
  return minorToInput(minAmount);
}

export type ParsedApprovalMin =
  | { ok: true; minAmount: number }
  | { ok: false; error: string };

/**
 * Parses the rule form's "for amounts of KES ___ and above" input into minor units.
 * Blank or 0 means `0` (every amount). Maximum is KES 1,000,000,000 (`100_000_000_000` minor units).
 */
export function parseApprovalMinInput(input: string): ParsedApprovalMin {
  const trimmed = input.trim();
  if (!trimmed) return { ok: true, minAmount: 0 };
  const parsed = parseAmount(trimmed);
  if (!parsed.ok) return parsed;
  if (parsed.minor > MAX_APPROVAL_MIN_AMOUNT) {
    return { ok: false, error: 'Enter an amount up to KES 1,000,000,000.' };
  }
  return { ok: true, minAmount: parsed.minor };
}

/** Plain-English summary of a saved rule. */
export function describeApprovalRule(rule: { minAmount: number } | null): string {
  if (!rule) return 'Off — one person with permission can complete the steps.';
  if (rule.minAmount <= 0) return 'On for every amount.';
  return `On for amounts of ${formatKES(rule.minAmount)} and above.`;
}

/** Warning shown when fewer than two active team members can approve or release. */
export function approvalStaffWarning(
  summary: Pick<ApprovalRuleSummary, 'peopleWhoCanApprove' | 'peopleWhoCanRelease'>,
): string | null {
  const { peopleWhoCanApprove: canApprove, peopleWhoCanRelease: canRelease } = summary;
  if (canApprove >= 2 && canRelease >= 2) return null;
  if (canApprove < 2 && canRelease < 2) {
    const a = canApprove === 1 ? '1 person' : `${canApprove} people`;
    const r = canRelease === 1 ? '1 person' : `${canRelease} people`;
    return `Only ${a} can approve and ${r} can pay. Add or grant another team member permission so items don’t get stuck waiting for a second person.`;
  }
  if (canApprove < 2) {
    const a = canApprove === 1 ? '1 person' : `${canApprove} people`;
    return `Only ${a} can approve. Grant another team member permission so items don’t get stuck.`;
  }
  const r = canRelease === 1 ? '1 person' : `${canRelease} people`;
  return `Only ${r} can pay. Grant another team member permission so approved items can be paid out.`;
}

/** Dashboard "Needs attention" copy for `APPROVALS_PENDING`: "N approvals waiting for you (KES X)". */
export function approvalsPendingLabel(count: number, amountMinor = 0): string {
  const noun = count === 1 ? '1 approval' : `${count} approvals`;
  return `${noun} waiting for you (${formatKES(amountMinor)})`;
}

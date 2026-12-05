import { approvalRuleApplies } from '../approvals/approval-rules.math.js';

export interface WorkOrderLimitsInput {
  amount: bigint | null | undefined;
  rule: { minAmount: bigint } | null | undefined;
  landlordLimit: bigint | null | undefined;
}

export interface WorkOrderLimitsResult {
  needsApprover: boolean;
  needsLandlord: boolean;
}

/**
 * Decides which approval limits apply to a work-order amount (minor units).
 * - `needsApprover`: delegates to `approvalRuleApplies(rule, amount)`.
 * - `needsLandlord`: true when `landlordLimit` is set and `amount >= landlordLimit`.
 */
export function workOrderLimits(input: WorkOrderLimitsInput): WorkOrderLimitsResult {
  const needsApprover = approvalRuleApplies(input.rule, input.amount);
  const needsLandlord =
    input.landlordLimit !== null &&
    input.landlordLimit !== undefined &&
    input.amount !== null &&
    input.amount !== undefined &&
    input.amount >= input.landlordLimit;
  return { needsApprover, needsLandlord };
}

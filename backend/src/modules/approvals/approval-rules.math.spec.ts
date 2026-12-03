import {
  approvalRuleApplies,
  remittanceRuleApplies,
  sortPendingApprovals,
  summarizePendingApprovals,
} from './approval-rules.math.js';

describe('approvalRuleApplies', () => {
  it('returns false when no rule is set', () => {
    expect(approvalRuleApplies(null, 0n)).toBe(false);
    expect(approvalRuleApplies(undefined, 10_000_000n)).toBe(false);
  });

  it('compares against minAmount at, just below, and above the threshold', () => {
    const rule = { minAmount: 5_000_000n }; // KES 50,000.00
    expect(approvalRuleApplies(rule, 4_999_999n)).toBe(false);
    expect(approvalRuleApplies(rule, 5_000_000n)).toBe(true);
    expect(approvalRuleApplies(rule, 5_000_001n)).toBe(true);
  });

  it('treats null or zero refund amounts as 0, so minAmount 0 covers every item and minAmount > 0 skips zero refunds', () => {
    const allRule = { minAmount: 0n };
    const thresholdRule = { minAmount: 100n };

    expect(approvalRuleApplies(allRule, 0n)).toBe(true);
    expect(approvalRuleApplies(allRule, null)).toBe(true);
    expect(approvalRuleApplies(allRule, -500n)).toBe(true);

    expect(approvalRuleApplies(thresholdRule, 0n)).toBe(false);
    expect(approvalRuleApplies(thresholdRule, null)).toBe(false);
    expect(approvalRuleApplies(thresholdRule, 100n)).toBe(true);
  });
});

describe('remittanceRuleApplies', () => {
  it('applies only to TO_LANDLORD remittances at or above minAmount', () => {
    const rule = { minAmount: 5_000_000n };
    expect(remittanceRuleApplies(rule, { direction: 'TO_LANDLORD', net: 6_000_000n })).toBe(true);
    expect(remittanceRuleApplies(rule, { direction: 'TO_LANDLORD', net: 5_000_000n })).toBe(true);
    expect(remittanceRuleApplies(rule, { direction: 'TO_LANDLORD', net: 4_000_000n })).toBe(false);
    expect(remittanceRuleApplies(rule, { direction: 'FROM_LANDLORD', net: 6_000_000n })).toBe(
      false,
    );
    expect(remittanceRuleApplies({ minAmount: 0n }, { direction: 'FROM_LANDLORD', net: 0n })).toBe(
      false,
    );
  });
});

describe('sortPendingApprovals and summarizePendingApprovals', () => {
  it('orders items oldest first with deterministic id tie-breaking and sums amounts', () => {
    const items = sortPendingApprovals([
      { id: 'b', requestedAt: new Date('2026-12-03T10:00:00Z'), amount: 2_000n },
      { id: 'c', requestedAt: new Date('2026-12-01T08:00:00Z'), amount: 5_000n },
      { id: 'a', requestedAt: new Date('2026-12-03T10:00:00Z'), amount: 3_000n },
    ]);
    expect(items.map((i) => i.id)).toEqual(['c', 'a', 'b']);
    expect(summarizePendingApprovals(items)).toEqual({ count: 3, amount: 10_000n });
    expect(summarizePendingApprovals([])).toEqual({ count: 0, amount: 0n });
  });
});

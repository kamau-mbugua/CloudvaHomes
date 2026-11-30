import { describe, expect, it } from 'vitest';
import { planApproval, settlementAmounts } from './settlement-math.js';

describe('settlementAmounts', () => {
  it('refunds what is left after the deductions', () => {
    expect(
      settlementAmounts({ depositHeldAtSend: null }, 5_000_000n, [
        { amount: 1_000_000n },
        { amount: 500_000n },
      ]),
    ).toEqual({
      held: 5_000_000n,
      deductionsTotal: 1_500_000n,
      refundDue: 3_500_000n,
      stillOwed: 0n,
    });
  });

  it('shows what is still owed when the deductions are more than the deposit', () => {
    const a = settlementAmounts({ depositHeldAtSend: null }, 1_000_000n, [{ amount: 1_250_000n }]);
    expect([a.refundDue, a.stillOwed]).toEqual([0n, 250_000n]);
  });

  it('uses the frozen deposit once sent, not the live one', () => {
    const a = settlementAmounts({ depositHeldAtSend: 4_000_000n }, 9_999_999n, [
      { amount: 1_000_000n },
    ]);
    expect([a.held, a.refundDue]).toEqual([4_000_000n, 3_000_000n]);
  });

  it('uses the stored refundAmount once approved instead of recomputing from deductions', () => {
    // e.g. KES 1,000 tenant credit reduced what was applied from the deposit, raising the refund.
    const a = settlementAmounts(
      { depositHeldAtSend: 4_000_000n, refundAmount: 3_100_000n },
      3_100_000n,
      [{ amount: 1_000_000n }],
    );
    expect([a.held, a.deductionsTotal, a.refundDue, a.stillOwed]).toEqual([
      4_000_000n,
      1_000_000n,
      3_100_000n,
      0n,
    ]);
  });

  it('uses the stored still-owed figure once approved (credit may have paid part of the charges)', () => {
    const a = settlementAmounts(
      { depositHeldAtSend: 200_000n, refundAmount: 0n, stillOwedAmount: 200_000n },
      0n,
      [{ amount: 500_000n }],
    );
    expect([a.refundDue, a.stillOwed]).toEqual([0n, 200_000n]);
  });

  it('with no deductions refunds the whole deposit', () => {
    const a = settlementAmounts({ depositHeldAtSend: null }, 2_000_000n, []);
    expect([a.deductionsTotal, a.refundDue, a.stillOwed]).toEqual([0n, 2_000_000n, 0n]);
  });
});

describe('1. planApproval', () => {
  it('pays named unpaid invoices first, then the move-out charges invoice, and computes refundAmount', () => {
    const plan = planApproval({
      held: 4_000_000n,
      lines: [
        { kind: 'DAMAGE', reason: 'Cracked tile', amount: 500_000n, invoiceId: null },
        { kind: 'CLEANING', reason: 'Deep clean', amount: 200_000n, invoiceId: null },
        { kind: 'UNPAID_INVOICE', reason: 'Water arrears', amount: 300_000n, invoiceId: 'inv-1' },
      ],
      openBalances: new Map([
        ['inv-1', 300_000n],
        ['chg-1', 700_000n],
      ]),
      chargesInvoice: { id: 'chg-1', openBalance: 700_000n },
    });

    expect(plan.chargeLines).toEqual([
      { description: 'Cracked tile', amount: 500_000n },
      { description: 'Deep clean', amount: 200_000n },
    ]);
    expect(plan.allocations).toEqual([
      { invoiceId: 'inv-1', amount: 300_000n },
      { invoiceId: 'chg-1', amount: 700_000n },
    ]);
    expect(plan.toApply).toBe(1_000_000n);
    expect(plan.refundAmount).toBe(3_000_000n);
    expect(plan.stillOwed).toBe(0n);
  });

  it('handles deductions above the deposit: unpaid invoices get priority and the rest stays owed', () => {
    const plan = planApproval({
      held: 400_000n,
      lines: [
        { kind: 'UNPAID_INVOICE', reason: 'Rent balance', amount: 300_000n, invoiceId: 'inv-1' },
        { kind: 'DAMAGE', reason: 'Broken door', amount: 500_000n, invoiceId: null },
      ],
      openBalances: new Map([
        ['inv-1', 300_000n],
        ['chg-1', 500_000n],
      ]),
      chargesInvoice: { id: 'chg-1', openBalance: 500_000n },
    });

    expect(plan.allocations).toEqual([
      { invoiceId: 'inv-1', amount: 300_000n },
      { invoiceId: 'chg-1', amount: 100_000n },
    ]);
    expect(plan.toApply).toBe(400_000n);
    expect(plan.refundAmount).toBe(0n);
    expect(plan.stillOwed).toBe(400_000n);
  });

  it('caps every allocation against live open balances after credit is applied', () => {
    // KES 1,000 credit already reduced chg-1 from 7,000 to 6,000, and inv-1 from 3,000 to 2,500.
    const plan = planApproval({
      held: 4_000_000n,
      lines: [
        { kind: 'UNPAID_INVOICE', reason: 'Water', amount: 300_000n, invoiceId: 'inv-1' },
        { kind: 'DAMAGE', reason: 'Tile', amount: 700_000n, invoiceId: null },
      ],
      openBalances: new Map([
        ['inv-1', 250_000n],
        ['chg-1', 600_000n],
      ]),
      chargesInvoice: { id: 'chg-1', openBalance: 600_000n },
    });

    expect(plan.allocations).toEqual([
      { invoiceId: 'inv-1', amount: 250_000n },
      { invoiceId: 'chg-1', amount: 600_000n },
    ]);
    expect(plan.toApply).toBe(850_000n);
    expect(plan.refundAmount).toBe(3_150_000n);
    expect(plan.stillOwed).toBe(0n);
  });
});

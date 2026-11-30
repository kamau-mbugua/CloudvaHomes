import { describe, expect, it } from 'vitest';
import { settlementAmounts } from './settlement-math.js';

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

  it('with no deductions refunds the whole deposit', () => {
    const a = settlementAmounts({ depositHeldAtSend: null }, 2_000_000n, []);
    expect([a.deductionsTotal, a.refundDue, a.stillOwed]).toEqual([0n, 2_000_000n, 0n]);
  });
});

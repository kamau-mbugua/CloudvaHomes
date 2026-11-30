/**
 * Deposit settlement amounts (phase 14). Pure, shared by the service and its tests. Minor units.
 */

export const MAX_DEDUCTIONS = 50;

export interface SettlementAmounts {
  /** The deposit the statement is based on: frozen when sent, live before. */
  held: bigint;
  deductionsTotal: bigint;
  /** What goes back to the tenant. */
  refundDue: bigint;
  /** What the tenant still owes when the deductions are more than the deposit. */
  stillOwed: bigint;
}

/**
 * `held` is `depositHeldAtSend` once the statement was sent (what the tenant was shown), and
 * the tenancy's live `depositHeld` while it is a draft.
 */
export function settlementAmounts(
  s: { depositHeldAtSend: bigint | null },
  liveHeld: bigint,
  deductions: readonly { amount: bigint }[],
): SettlementAmounts {
  const held = s.depositHeldAtSend ?? liveHeld;
  const deductionsTotal = deductions.reduce((sum, d) => sum + d.amount, 0n);
  return {
    held,
    deductionsTotal,
    refundDue: held > deductionsTotal ? held - deductionsTotal : 0n,
    stillOwed: deductionsTotal > held ? deductionsTotal - held : 0n,
  };
}

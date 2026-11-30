/**
 * Deposit settlement amounts and approval plan (phase 14). Pure, shared by the service and its
 * tests. Minor units.
 */

export const MAX_DEDUCTIONS = 50;

export interface SettlementAmounts {
  /** The deposit the statement is based on: frozen when sent, live before. */
  held: bigint;
  deductionsTotal: bigint;
  /** What goes back to the tenant (`refundAmount` once approved, `held - deductionsTotal` before). */
  refundDue: bigint;
  /** What the tenant still owes when the deductions are more than the deposit. */
  stillOwed: bigint;
}

/**
 * `held` is `depositHeldAtSend` once the statement was sent (what the tenant was shown), and
 * the tenancy's live `depositHeld` while it is a draft. Once approved, `refundAmount` (= held
 * minus what was actually applied from the deposit) is authoritative for `refundDue`.
 */
export function settlementAmounts(
  s: {
    depositHeldAtSend: bigint | null;
    refundAmount?: bigint | null;
    stillOwedAmount?: bigint | null;
  },
  liveHeld: bigint,
  deductions: readonly { amount: bigint }[],
): SettlementAmounts {
  const held = s.depositHeldAtSend ?? liveHeld;
  const deductionsTotal = deductions.reduce((sum, d) => sum + d.amount, 0n);
  if (s.refundAmount != null) {
    return {
      held,
      deductionsTotal,
      refundDue: s.refundAmount,
      // Stored at approval: tenant credit may have paid part of the charges, so it can be less
      // than deductions minus held. Older rows without it fall back to that difference.
      stillOwed:
        s.stillOwedAmount ??
        (s.refundAmount > 0n ? 0n : deductionsTotal > held ? deductionsTotal - held : 0n),
    };
  }
  return {
    held,
    deductionsTotal,
    refundDue: held > deductionsTotal ? held - deductionsTotal : 0n,
    stillOwed: deductionsTotal > held ? deductionsTotal - held : 0n,
  };
}

export interface ApprovalLineInput {
  kind: 'DAMAGE' | 'CLEANING' | 'UNPAID_INVOICE' | 'OTHER';
  reason: string;
  amount: bigint;
  invoiceId: string | null;
}

export interface ChargeLineSpec {
  description: string;
  amount: bigint;
}

export interface PlannedAllocation {
  invoiceId: string;
  amount: bigint;
}

export interface ApprovalPlan {
  /** Lines to issue on one move-out `ADHOC` charges invoice (`DAMAGE`, `CLEANING`, `OTHER`). */
  chargeLines: ChargeLineSpec[];
  /** Targeted deposit allocations in order: `UNPAID_INVOICE` lines first, then the charges invoice. */
  allocations: PlannedAllocation[];
  /** Sum of `allocations`: the `DEPOSIT` payment amount and `APPLIED` deposit entry magnitude. */
  toApply: bigint;
  /** Actual refund remaining after approval (`held - toApply`). */
  refundAmount: bigint;
  /** Open balance left unpaid across the settlement's invoices after applying the deposit. */
  stillOwed: bigint;
}

/** Move-out charge lines (`DAMAGE`, `CLEANING`, `OTHER`) to bill on one `ADHOC` invoice. */
export function chargeLinesOf(lines: readonly ApprovalLineInput[]): ChargeLineSpec[] {
  return lines
    .filter((l) => l.kind !== 'UNPAID_INVOICE')
    .map((l) => ({ description: l.reason, amount: l.amount }));
}

/**
 * Plans how much of `held` goes onto each named `UNPAID_INVOICE` first and then onto the new
 * charges invoice, capping every allocation against its invoice's live open balance (after any
 * `applyCredit` run when the charges invoice was issued).
 */
export function planApproval(input: {
  held: bigint;
  lines: readonly ApprovalLineInput[];
  openBalances: ReadonlyMap<string, bigint>;
  chargesInvoice: { id: string; openBalance: bigint } | null;
}): ApprovalPlan {
  const chargeLines = chargeLinesOf(input.lines);
  let remainingHeld = input.held > 0n ? input.held : 0n;
  const allocations: PlannedAllocation[] = [];
  let stillOwed = 0n;

  for (const line of input.lines) {
    if (line.kind !== 'UNPAID_INVOICE' || !line.invoiceId) continue;
    const liveOpen = input.openBalances.get(line.invoiceId) ?? 0n;
    const cappedOpen = liveOpen > 0n ? liveOpen : 0n;
    const want = line.amount < cappedOpen ? line.amount : cappedOpen;
    const alloc = remainingHeld < want ? remainingHeld : want;
    if (alloc > 0n) {
      allocations.push({ invoiceId: line.invoiceId, amount: alloc });
      remainingHeld -= alloc;
    }
    stillOwed += want - alloc;
  }

  if (input.chargesInvoice) {
    const want = input.chargesInvoice.openBalance > 0n ? input.chargesInvoice.openBalance : 0n;
    const alloc = remainingHeld < want ? remainingHeld : want;
    if (alloc > 0n) {
      allocations.push({ invoiceId: input.chargesInvoice.id, amount: alloc });
      remainingHeld -= alloc;
    }
    stillOwed += want - alloc;
  }

  const toApply = allocations.reduce((sum, a) => sum + a.amount, 0n);
  return {
    chargeLines,
    allocations,
    toApply,
    refundAmount: (input.held > 0n ? input.held : 0n) - toApply,
    stillOwed,
  };
}

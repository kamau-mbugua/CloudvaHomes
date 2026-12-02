/** Pure statement assembly: sorted entries with a running balance. */

export type EntryType = 'INVOICE' | 'CREDIT_NOTE' | 'PAYMENT' | 'REVERSAL' | 'DEPOSIT_APPLIED';

export interface RawEntry {
  date: string; // YYYY-MM-DD
  type: EntryType;
  reference: string;
  description: string;
  /** + increases what the tenant owes, − reduces it. */
  amount: bigint;
  at: Date; // tie-break within a day
  invoiceId?: string;
  paymentId?: string;
}

const ORDER: Record<EntryType, number> = {
  INVOICE: 0,
  CREDIT_NOTE: 1,
  PAYMENT: 2,
  DEPOSIT_APPLIED: 3,
  REVERSAL: 4,
};

export function buildStatement(all: RawEntry[], from: string, to: string) {
  const sorted = [...all].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      ORDER[a.type] - ORDER[b.type] ||
      a.at.getTime() - b.at.getTime(),
  );
  const opening = sorted.filter((e) => e.date < from).reduce((s, e) => s + e.amount, 0n);
  let balance = opening;
  const entries = sorted
    .filter((e) => e.date >= from && e.date <= to)
    .map((e) => {
      balance += e.amount;
      return {
        date: e.date,
        type: e.type,
        reference: e.reference,
        description: e.description,
        debit: e.amount > 0n ? e.amount : 0n,
        credit: e.amount < 0n ? -e.amount : 0n,
        balance,
        ...(e.invoiceId ? { invoiceId: e.invoiceId } : {}),
        ...(e.paymentId ? { paymentId: e.paymentId } : {}),
      };
    });
  return { openingBalance: opening, closingBalance: balance, entries };
}

export interface UnitPaymentAllocationInput {
  amount: bigint;
  payment: {
    id: string;
    number: string;
    method: 'MPESA_PAYBILL' | 'MPESA_TILL' | 'BANK_ACCOUNT' | 'CASH' | 'CHEQUE' | 'DEPOSIT';
    amount: bigint;
    receivedAt: string; // YYYY-MM-DD
    reference: string | null;
    reversalReason: string | null;
    createdAt: Date;
    reversesNumber?: string | null;
  };
}

const UNIT_METHOD_LABEL = {
  MPESA_PAYBILL: 'M-Pesa',
  MPESA_TILL: 'M-Pesa',
  BANK_ACCOUNT: 'Bank',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  DEPOSIT: 'Deposit',
} as const;

/**
 * Aggregates `PaymentAllocation` rows for one tenancy's invoices into one `RawEntry` per payment
 * (dated by the payment's received date, carrying the sum of its allocations to this tenancy's
 * invoices; reversals likewise).
 */
export function buildUnitPaymentEntries(
  allocations: readonly UnitPaymentAllocationInput[],
): RawEntry[] {
  const byPayment = new Map<
    string,
    { sum: bigint; payment: UnitPaymentAllocationInput['payment'] }
  >();
  for (const a of allocations) {
    const prev = byPayment.get(a.payment.id);
    if (!prev) {
      byPayment.set(a.payment.id, { sum: a.amount, payment: a.payment });
    } else {
      prev.sum += a.amount;
    }
  }

  const entries: RawEntry[] = [];
  for (const { sum, payment: p } of byPayment.values()) {
    if (sum === 0n) continue;
    const isReversal = p.amount < 0n || sum < 0n;
    entries.push({
      date: p.receivedAt,
      type: isReversal ? 'REVERSAL' : p.method === 'DEPOSIT' ? 'DEPOSIT_APPLIED' : 'PAYMENT',
      reference: p.number,
      description: isReversal
        ? `Reversal of ${p.reversesNumber ?? 'payment'}${p.reversalReason ? `: ${p.reversalReason}` : ''}`
        : `${UNIT_METHOD_LABEL[p.method]} payment${p.reference ? ` ${p.reference}` : ''}`,
      amount: -sum,
      at: p.createdAt,
      paymentId: p.id,
    });
  }
  return entries;
}

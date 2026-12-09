import type {
  AccountType,
  ExpenseCategory,
  LineKind,
  PaymentMethod,
  VendorBillPaidMethod,
} from '../../generated/prisma/client.js';
import {
  cashInKeyForPaymentMethod,
  chargePostingKey,
  moneyOutKeyForVendorBillMethod,
  type EffectiveChart,
} from './chart.js';

export type JournalSourceKind =
  | 'INVOICE'
  | 'INVOICE_VOID'
  | 'CREDIT_NOTE'
  | 'PAYMENT'
  | 'ALLOCATION'
  | 'DEPOSIT_OPENING'
  | 'DEPOSIT_REFUND'
  | 'EXPENSE'
  | 'EXPENSE_VOID'
  | 'VENDOR_BILL_PAID';

const SOURCE_ORDER: Record<JournalSourceKind, number> = {
  INVOICE: 0,
  INVOICE_VOID: 1,
  CREDIT_NOTE: 2,
  PAYMENT: 3,
  ALLOCATION: 4,
  DEPOSIT_OPENING: 5,
  DEPOSIT_REFUND: 6,
  EXPENSE: 7,
  EXPENSE_VOID: 8,
  VENDOR_BILL_PAID: 9,
};

export interface JournalInvoiceRecord {
  id: string;
  number: string;
  issueDate: string;
  voidedDate?: string | null;
  propertyId: string;
  isLandlordProperty: boolean;
  lateFeeKeptBy: 'LANDLORD' | 'AGENCY' | null;
  tenantName: string;
  total: bigint;
  lines: {
    kind: LineKind;
    amount: bigint;
    refundable: boolean;
    chargeTypeName: string | null;
  }[];
}

export interface JournalRecords {
  invoices: JournalInvoiceRecord[];
  voidedInvoices: JournalInvoiceRecord[];
  creditNotes: {
    id: string;
    number: string;
    date: string;
    amount: bigint;
    propertyId: string;
    isLandlordProperty: boolean;
    lateFeeKeptBy: 'LANDLORD' | 'AGENCY' | null;
    tenantName: string;
  }[];
  payments: {
    id: string;
    number: string;
    date: string;
    method: PaymentMethod;
    channelId: string | null;
    amount: bigint;
    tenantName: string;
  }[];
  allocations: {
    id: string;
    paymentNumber: string;
    paymentDate: string;
    invoiceNumber: string;
    invoiceIssueDate: string;
    propertyId: string;
    tenantName: string;
    amount: bigint;
  }[];
  deposits: {
    id: string;
    kind: 'OPENING' | 'REFUNDED';
    date: string;
    amount: bigint;
    paidByMpesaPayout: boolean;
    propertyId: string;
    tenantName: string;
    reference: string | null;
  }[];
  expenses: {
    id: string;
    date: string;
    category: ExpenseCategory;
    name: string;
    payee: string | null;
    amount: bigint;
    propertyId: string;
    hasVendorBill: boolean;
    vendorBillNumber: string | null;
  }[];
  voidedExpenses: {
    id: string;
    date: string;
    category: ExpenseCategory;
    name: string;
    payee: string | null;
    amount: bigint;
    propertyId: string;
    hasVendorBill: boolean;
    vendorBillNumber: string | null;
  }[];
  vendorBillsPaid: {
    id: string;
    number: string;
    date: string;
    amount: bigint;
    withholdingAmount: bigint;
    paidMethod: VendorBillPaidMethod;
    propertyId: string;
    expenseName: string;
    vendorName: string;
  }[];
}

export interface JournalLine {
  code: string;
  name: string;
  debit: bigint;
  credit: bigint;
  propertyId: string | null;
}

export interface JournalEntry {
  date: string;
  source: {
    kind: JournalSourceKind;
    id: string;
    number: string;
  };
  memo: string;
  lines: JournalLine[];
}

export interface TrialBalanceRow {
  code: string;
  name: string;
  type: AccountType;
  debit: bigint;
  credit: bigint;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totals: { debit: bigint; credit: bigint };
}

/**
 * Data-only check tying a REFUNDED DepositTransaction to an M-Pesa Payout via the tenancy's
 * unique DepositSettlement: requires both a payoutId and matching reference.
 */
export function isDepositRefundPaidByPayout(
  txReference: string | null,
  settlement: { payoutId: string | null; refundReference: string | null } | null,
): boolean {
  return Boolean(
    settlement &&
    settlement.payoutId !== null &&
    txReference !== null &&
    txReference === settlement.refundReference,
  );
}

interface RawPosting {
  key: string;
  /** Signed amount: positive = debit, negative = credit. */
  signed: bigint;
  propertyId: string | null;
}

function invoiceLineCreditKey(
  inv: Pick<JournalInvoiceRecord, 'isLandlordProperty' | 'lateFeeKeptBy'>,
  line: JournalInvoiceRecord['lines'][number],
): string {
  if (line.refundable) return 'DEPOSITS_HELD';
  if (inv.isLandlordProperty && !(line.kind === 'LATE_FEE' && inv.lateFeeKeptBy === 'AGENCY')) {
    return 'LANDLORD_BILLED';
  }
  switch (line.kind) {
    case 'RENT':
      return 'INCOME_RENT';
    case 'CHARGE':
      return line.chargeTypeName?.trim() ? chargePostingKey(line.chargeTypeName) : 'INCOME_CHARGE';
    case 'MOVE_IN':
      return 'INCOME_MOVE_IN';
    case 'LATE_FEE':
      return 'INCOME_LATE_FEE';
    case 'ADJUSTMENT':
      return 'INCOME_ADJUSTMENT';
  }
}

function finalizeEntry(
  date: string,
  source: JournalEntry['source'],
  memo: string,
  postings: RawPosting[],
  chart: EffectiveChart,
): JournalEntry | null {
  const buckets = new Map<
    string,
    { code: string; name: string; propertyId: string | null; net: bigint }
  >();
  for (const p of postings) {
    if (p.signed === 0n) continue;
    const acc = chart.resolve(p.key);
    const bucketKey = `${acc.code}\0${p.propertyId ?? ''}`;
    const existing = buckets.get(bucketKey);
    if (existing) {
      existing.net += p.signed;
    } else {
      buckets.set(bucketKey, {
        code: acc.code,
        name: acc.name,
        propertyId: p.propertyId,
        net: p.signed,
      });
    }
  }

  const lines: JournalLine[] = [];
  for (const b of buckets.values()) {
    if (b.net === 0n) continue;
    lines.push({
      code: b.code,
      name: b.name,
      debit: b.net > 0n ? b.net : 0n,
      credit: b.net < 0n ? -b.net : 0n,
      propertyId: b.propertyId,
    });
  }
  if (lines.length === 0) return null;

  return { date, source, memo, lines };
}

function expenseMemo(name: string, payee: string | null): string {
  return payee?.trim() ? `${name} · ${payee.trim()}` : name;
}

export function buildJournal(records: JournalRecords, chart: EffectiveChart): JournalEntry[] {
  const entries: JournalEntry[] = [];
  const push = (e: JournalEntry | null) => {
    if (e) entries.push(e);
  };

  for (const inv of records.invoices) {
    const postings: RawPosting[] = [
      { key: 'RECEIVABLES', signed: inv.total, propertyId: inv.propertyId },
      ...inv.lines.map((l) => ({
        key: invoiceLineCreditKey(inv, l),
        signed: -l.amount,
        propertyId: inv.propertyId,
      })),
    ];
    push(
      finalizeEntry(
        inv.issueDate,
        { kind: 'INVOICE', id: inv.id, number: inv.number },
        `${inv.number} · ${inv.tenantName}`,
        postings,
        chart,
      ),
    );
  }

  for (const inv of records.voidedInvoices) {
    if (!inv.voidedDate) continue;
    const postings: RawPosting[] = [
      { key: 'RECEIVABLES', signed: -inv.total, propertyId: inv.propertyId },
      ...inv.lines.map((l) => ({
        key: invoiceLineCreditKey(inv, l),
        signed: l.amount,
        propertyId: inv.propertyId,
      })),
    ];
    push(
      finalizeEntry(
        inv.voidedDate,
        { kind: 'INVOICE_VOID', id: inv.id, number: inv.number },
        `Void ${inv.number} · ${inv.tenantName}`,
        postings,
        chart,
      ),
    );
  }

  for (const cn of records.creditNotes) {
    // Same rule as the invoice's lines: an agency-kept late fee was the agency's own income.
    const debitKey =
      cn.isLandlordProperty && cn.lateFeeKeptBy !== 'AGENCY'
        ? 'LANDLORD_BILLED'
        : 'INCOME_CREDIT_NOTES';
    push(
      finalizeEntry(
        cn.date,
        { kind: 'CREDIT_NOTE', id: cn.id, number: cn.number },
        `${cn.number} · ${cn.tenantName}`,
        [
          { key: debitKey, signed: cn.amount, propertyId: cn.propertyId },
          { key: 'RECEIVABLES', signed: -cn.amount, propertyId: cn.propertyId },
        ],
        chart,
      ),
    );
  }

  for (const pay of records.payments) {
    const debitKey =
      pay.method === 'DEPOSIT'
        ? 'DEPOSITS_HELD'
        : pay.channelId && chart.mappingByKey.has(`CHANNEL:${pay.channelId}`)
          ? `CHANNEL:${pay.channelId}`
          : cashInKeyForPaymentMethod(pay.method);
    push(
      finalizeEntry(
        pay.date,
        { kind: 'PAYMENT', id: pay.id, number: pay.number },
        `${pay.number} · ${pay.tenantName}`,
        [
          { key: debitKey, signed: pay.amount, propertyId: null },
          { key: 'TENANT_CREDIT', signed: -pay.amount, propertyId: null },
        ],
        chart,
      ),
    );
  }

  for (const alloc of records.allocations) {
    const date =
      alloc.paymentDate >= alloc.invoiceIssueDate ? alloc.paymentDate : alloc.invoiceIssueDate;
    push(
      finalizeEntry(
        date,
        { kind: 'ALLOCATION', id: alloc.id, number: alloc.invoiceNumber },
        `${alloc.paymentNumber} → ${alloc.invoiceNumber} · ${alloc.tenantName}`,
        [
          { key: 'TENANT_CREDIT', signed: alloc.amount, propertyId: alloc.propertyId },
          { key: 'RECEIVABLES', signed: -alloc.amount, propertyId: alloc.propertyId },
        ],
        chart,
      ),
    );
  }

  for (const dep of records.deposits) {
    if (dep.kind === 'OPENING') {
      push(
        finalizeEntry(
          dep.date,
          { kind: 'DEPOSIT_OPENING', id: dep.id, number: dep.reference ?? dep.id.slice(0, 8) },
          `Opening deposit · ${dep.tenantName}`,
          [
            { key: 'OPENING_BALANCES', signed: dep.amount, propertyId: dep.propertyId },
            { key: 'DEPOSITS_HELD', signed: -dep.amount, propertyId: dep.propertyId },
          ],
          chart,
        ),
      );
    } else {
      const creditKey = dep.paidByMpesaPayout ? 'MONEY_OUT:MPESA' : 'MONEY_OUT:BANK';
      push(
        finalizeEntry(
          dep.date,
          { kind: 'DEPOSIT_REFUND', id: dep.id, number: dep.reference ?? dep.id.slice(0, 8) },
          `Deposit refund · ${dep.tenantName}`,
          [
            { key: 'DEPOSITS_HELD', signed: dep.amount, propertyId: dep.propertyId },
            { key: creditKey, signed: -dep.amount, propertyId: dep.propertyId },
          ],
          chart,
        ),
      );
    }
  }

  for (const exp of records.expenses) {
    const creditKey = exp.hasVendorBill ? 'ACCOUNTS_PAYABLE' : 'MONEY_OUT:BANK';
    push(
      finalizeEntry(
        exp.date,
        { kind: 'EXPENSE', id: exp.id, number: exp.vendorBillNumber ?? exp.id.slice(0, 8) },
        expenseMemo(exp.name, exp.payee),
        [
          { key: `EXPENSE:${exp.category}`, signed: exp.amount, propertyId: exp.propertyId },
          { key: creditKey, signed: -exp.amount, propertyId: exp.propertyId },
        ],
        chart,
      ),
    );
  }

  for (const exp of records.voidedExpenses) {
    const creditKey = exp.hasVendorBill ? 'ACCOUNTS_PAYABLE' : 'MONEY_OUT:BANK';
    push(
      finalizeEntry(
        exp.date,
        { kind: 'EXPENSE_VOID', id: exp.id, number: exp.vendorBillNumber ?? exp.id.slice(0, 8) },
        `Void ${expenseMemo(exp.name, exp.payee)}`,
        [
          { key: creditKey, signed: exp.amount, propertyId: exp.propertyId },
          { key: `EXPENSE:${exp.category}`, signed: -exp.amount, propertyId: exp.propertyId },
        ],
        chart,
      ),
    );
  }

  for (const vb of records.vendorBillsPaid) {
    const netPaid = vb.amount - vb.withholdingAmount;
    const postings: RawPosting[] = [
      { key: 'ACCOUNTS_PAYABLE', signed: vb.amount, propertyId: vb.propertyId },
      {
        key: moneyOutKeyForVendorBillMethod(vb.paidMethod),
        signed: -netPaid,
        propertyId: vb.propertyId,
      },
    ];
    if (vb.withholdingAmount > 0n) {
      postings.push({
        key: 'WHT_PAYABLE',
        signed: -vb.withholdingAmount,
        propertyId: vb.propertyId,
      });
    }
    push(
      finalizeEntry(
        vb.date,
        { kind: 'VENDOR_BILL_PAID', id: vb.id, number: vb.number },
        `${vb.number} · ${vb.expenseName} · ${vb.vendorName}`,
        postings,
        chart,
      ),
    );
  }

  entries.sort((a, b) => {
    const byDate = a.date.localeCompare(b.date);
    if (byDate !== 0) return byDate;
    const byKind = SOURCE_ORDER[a.source.kind] - SOURCE_ORDER[b.source.kind];
    if (byKind !== 0) return byKind;
    const byNum = a.source.number.localeCompare(b.source.number);
    if (byNum !== 0) return byNum;
    return a.source.id.localeCompare(b.source.id);
  });

  return entries;
}

export function journalTotals(entries: readonly JournalEntry[]): { debit: bigint; credit: bigint } {
  let debit = 0n;
  let credit = 0n;
  for (const e of entries) {
    for (const l of e.lines) {
      debit += l.debit;
      credit += l.credit;
    }
  }
  return { debit, credit };
}

export function buildTrialBalance(
  entries: readonly JournalEntry[],
  chart: EffectiveChart,
): TrialBalance {
  const byCode = new Map<string, TrialBalanceRow>();
  for (const e of entries) {
    for (const l of e.lines) {
      const existing = byCode.get(l.code);
      if (existing) {
        existing.debit += l.debit;
        existing.credit += l.credit;
      } else {
        const acc = chart.accountByCode.get(l.code);
        byCode.set(l.code, {
          code: l.code,
          name: acc?.name ?? l.name,
          type: acc?.type ?? 'ASSET',
          debit: l.debit,
          credit: l.credit,
        });
      }
    }
  }
  const rows = [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
  let debit = 0n;
  let credit = 0n;
  for (const r of rows) {
    debit += r.debit;
    credit += r.credit;
  }
  return { rows, totals: { debit, credit } };
}

import type {
  AccountType,
  ExpenseCategory,
  FundKind,
  LedgerBucket,
  LedgerKind,
  LineKind,
  PaymentMethod,
  PayoutMethod,
  StayPaymentKind,
  VendorBillPaidMethod,
} from '../../generated/prisma/client.js';
import {
  cashInKeyForPaymentMethod,
  chargePostingKey,
  isHeldFundKind,
  moneyOutKeyForRemittanceMethod,
  moneyOutKeyForStayMethod,
  moneyOutKeyForVendorBillMethod,
  type EffectiveChart,
} from './chart.js';
import { formatLateMemo } from './period-lock.js';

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
  | 'VENDOR_BILL_PAID'
  | 'LANDLORD_COLLECTION'
  | 'LANDLORD_COMMISSION'
  | 'LANDLORD_EXPENSE'
  | 'LANDLORD_DEPOSIT'
  | 'LANDLORD_ADJUSTMENT'
  | 'REMITTANCE'
  | 'LANDLORD_LOAN_REPAYMENT'
  | 'LENDER_PAYMENT'
  | 'STAY_PAYMENT'
  | 'STAY_REFUND'
  | 'STAY_PAYMENT_VOID'
  | 'FUND_ADJUSTMENT';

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
  LANDLORD_COLLECTION: 10,
  LANDLORD_COMMISSION: 11,
  LANDLORD_EXPENSE: 12,
  LANDLORD_DEPOSIT: 13,
  LANDLORD_ADJUSTMENT: 14,
  REMITTANCE: 15,
  LANDLORD_LOAN_REPAYMENT: 16,
  LENDER_PAYMENT: 17,
  STAY_PAYMENT: 18,
  STAY_REFUND: 19,
  STAY_PAYMENT_VOID: 20,
  FUND_ADJUSTMENT: 21,
};

export interface JournalInvoiceRecord {
  id: string;
  number: string;
  issueDate: string;
  lateFrom?: string | null;
  voidedDate?: string | null;
  propertyId: string;
  isLandlordProperty: boolean;
  /** Whether the agency holds refundable deposits for this property on this issueDate (default true). */
  holdDeposits?: boolean;
  lateFeeKeptBy: 'LANDLORD' | 'AGENCY' | null;
  tenantName: string;
  total: bigint;
  lines: {
    kind: LineKind;
    amount: bigint;
    refundable: boolean;
    chargeTypeName: string | null;
    fundId?: string | null;
    fundKind?: FundKind | null;
  }[];
}

export interface JournalLandlordEntryRecord {
  id: string;
  bucket?: LedgerBucket;
  kind: LedgerKind;
  occurredAt: string;
  invoiceIssueDate: string | null;
  /** Pre-resolved posting date (when set, overrides occurredAt/invoiceIssueDate). */
  postingDate?: string;
  lateFrom?: string | null;
  amount: bigint;
  propertyId: string | null;
  landlordName: string;
  memo: string | null;
  number: string | null;
  expenseCategory: ExpenseCategory | null;
  remittanceMethod: PayoutMethod | null;
  paidDirectlyToLandlord: boolean;
  paymentMethod: PaymentMethod | null;
  paymentChannelId: string | null;
}

export interface JournalStayPaymentRecord {
  id: string;
  number: string;
  kind: StayPaymentKind;
  date: string;
  lateFrom?: string | null;
  method: PaymentMethod;
  channelId: string | null;
  amount: bigint;
  propertyId: string;
  bookingCode: string;
  guestName: string;
}

export interface JournalFundAdjustmentRecord {
  id: string;
  date: string;
  lateFrom?: string | null;
  fundId: string;
  fundName: string;
  fundKind: FundKind;
  propertyId: string;
  amount: bigint;
  memo: string | null;
}

export interface JournalLenderPaymentRecord {
  id: string;
  date: string;
  lateFrom?: string | null;
  remittanceNumber: string;
  lenderName: string;
  reference: string;
  method: PayoutMethod;
  amount: bigint;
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
    lateFrom?: string | null;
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
    /** Pre-resolved posting date (when set, overrides max(paymentDate, invoiceIssueDate)). */
    postingDate?: string;
    lateFrom?: string | null;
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
    lateFrom?: string | null;
    category: ExpenseCategory;
    name: string;
    payee: string | null;
    amount: bigint;
    propertyId: string;
    hasVendorBill: boolean;
    vendorBillNumber: string | null;
    fundId?: string | null;
    fundKind?: FundKind | null;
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
    fundId?: string | null;
    fundKind?: FundKind | null;
  }[];
  vendorBillsPaid: {
    id: string;
    number: string;
    date: string;
    lateFrom?: string | null;
    amount: bigint;
    withholdingAmount: bigint;
    paidMethod: VendorBillPaidMethod;
    propertyId: string;
    expenseName: string;
    vendorName: string;
  }[];
  landlordEntries?: JournalLandlordEntryRecord[];
  lenderPayments?: JournalLenderPaymentRecord[];
  stayPayments?: JournalStayPaymentRecord[];
  voidedStayPayments?: JournalStayPaymentRecord[];
  fundAdjustments?: JournalFundAdjustmentRecord[];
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
  lateFrom?: string;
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
  inv: Pick<JournalInvoiceRecord, 'isLandlordProperty' | 'holdDeposits' | 'lateFeeKeptBy'>,
  line: JournalInvoiceRecord['lines'][number],
): string {
  if (line.refundable) {
    if (inv.isLandlordProperty && inv.holdDeposits === false) {
      return 'LANDLORD_BILLED';
    }
    return 'DEPOSITS_HELD';
  }
  if (inv.isLandlordProperty && !(line.kind === 'LATE_FEE' && inv.lateFeeKeptBy === 'AGENCY')) {
    return 'LANDLORD_BILLED';
  }
  // Known limit (phase 24 slice 2): sinking/reserve/levy fund accounts are credited on billing
  // while KodiHQ's fund balance counts collections, so they differ by unpaid amounts; credit
  // notes on fund invoices still debit 4950 (INCOME_CREDIT_NOTES).
  if (line.kind === 'CHARGE' && line.fundId && isHeldFundKind(line.fundKind)) {
    return `FUND:${line.fundId}`;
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

function resolveCashInKey(
  method: PaymentMethod,
  channelId: string | null,
  chart: EffectiveChart,
): string {
  if (method === 'DEPOSIT') return 'DEPOSITS_HELD';
  return channelId && chart.mappingByKey.has(`CHANNEL:${channelId}`)
    ? `CHANNEL:${channelId}`
    : cashInKeyForPaymentMethod(method);
}

function finalizeEntry(
  date: string,
  source: JournalEntry['source'],
  memo: string,
  postings: RawPosting[],
  chart: EffectiveChart,
  lateFrom?: string | null,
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

  const finalMemo = formatLateMemo(memo, lateFrom);
  return lateFrom
    ? { date, source, memo: finalMemo, lateFrom, lines }
    : { date, source, memo: finalMemo, lines };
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
        inv.lateFrom,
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
        pay.lateFrom,
      ),
    );
  }

  for (const alloc of records.allocations) {
    const date =
      alloc.postingDate ??
      (alloc.paymentDate >= alloc.invoiceIssueDate ? alloc.paymentDate : alloc.invoiceIssueDate);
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
        alloc.lateFrom,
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
    const debitKey =
      exp.fundId && isHeldFundKind(exp.fundKind) ? `FUND:${exp.fundId}` : `EXPENSE:${exp.category}`;
    const creditKey = exp.hasVendorBill ? 'ACCOUNTS_PAYABLE' : 'MONEY_OUT:BANK';
    push(
      finalizeEntry(
        exp.date,
        { kind: 'EXPENSE', id: exp.id, number: exp.vendorBillNumber ?? exp.id.slice(0, 8) },
        expenseMemo(exp.name, exp.payee),
        [
          { key: debitKey, signed: exp.amount, propertyId: exp.propertyId },
          { key: creditKey, signed: -exp.amount, propertyId: exp.propertyId },
        ],
        chart,
        exp.lateFrom,
      ),
    );
  }

  for (const exp of records.voidedExpenses) {
    const expKey =
      exp.fundId && isHeldFundKind(exp.fundKind) ? `FUND:${exp.fundId}` : `EXPENSE:${exp.category}`;
    const creditKey = exp.hasVendorBill ? 'ACCOUNTS_PAYABLE' : 'MONEY_OUT:BANK';
    push(
      finalizeEntry(
        exp.date,
        { kind: 'EXPENSE_VOID', id: exp.id, number: exp.vendorBillNumber ?? exp.id.slice(0, 8) },
        `Void ${expenseMemo(exp.name, exp.payee)}`,
        [
          { key: creditKey, signed: exp.amount, propertyId: exp.propertyId },
          { key: expKey, signed: -exp.amount, propertyId: exp.propertyId },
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
        vb.lateFrom,
      ),
    );
  }

  for (const le of records.landlordEntries ?? []) {
    if (le.amount === 0n || le.bucket === 'DEPOSIT_HELD') continue;
    const number = le.number ?? le.id.slice(0, 8);
    const memo = le.memo?.trim() ? `${le.landlordName} · ${le.memo.trim()}` : le.landlordName;

    switch (le.kind) {
      case 'COLLECTION': {
        const date =
          le.postingDate ??
          (le.invoiceIssueDate && le.invoiceIssueDate > le.occurredAt
            ? le.invoiceIssueDate
            : le.occurredAt);
        const otherKey =
          le.paidDirectlyToLandlord && le.paymentMethod
            ? resolveCashInKey(le.paymentMethod, le.paymentChannelId, chart)
            : 'LANDLORD_BILLED';
        push(
          finalizeEntry(
            date,
            { kind: 'LANDLORD_COLLECTION', id: le.id, number },
            memo,
            [
              { key: otherKey, signed: le.amount, propertyId: le.propertyId },
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'COMMISSION': {
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'LANDLORD_COMMISSION', id: le.id, number },
            memo,
            [
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
              { key: 'INCOME_COMMISSION', signed: le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'EXPENSE': {
        const expKey = `EXPENSE:${le.expenseCategory ?? 'OTHER'}`;
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'LANDLORD_EXPENSE', id: le.id, number },
            memo,
            [
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
              { key: expKey, signed: le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'DEPOSIT': {
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'LANDLORD_DEPOSIT', id: le.id, number },
            memo,
            [
              { key: 'DEPOSITS_HELD', signed: le.amount, propertyId: le.propertyId },
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'ADJUSTMENT': {
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'LANDLORD_ADJUSTMENT', id: le.id, number },
            memo,
            [
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
              { key: 'LANDLORD_ADJUSTMENTS', signed: le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'REMITTANCE': {
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'REMITTANCE', id: le.id, number },
            memo,
            [
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
              {
                key: moneyOutKeyForRemittanceMethod(le.remittanceMethod ?? 'BANK'),
                signed: le.amount,
                propertyId: le.propertyId,
              },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
      case 'LOAN_REPAYMENT': {
        push(
          finalizeEntry(
            le.postingDate ?? le.occurredAt,
            { kind: 'LANDLORD_LOAN_REPAYMENT', id: le.id, number },
            memo,
            [
              { key: 'LANDLORD_PAYABLE', signed: -le.amount, propertyId: le.propertyId },
              { key: 'DUE_TO_LENDERS', signed: le.amount, propertyId: le.propertyId },
            ],
            chart,
            le.lateFrom,
          ),
        );
        break;
      }
    }
  }

  for (const lp of records.lenderPayments ?? []) {
    const memo = `${lp.remittanceNumber} paid to ${lp.lenderName}, ref ${lp.reference}`;
    push(
      finalizeEntry(
        lp.date,
        { kind: 'LENDER_PAYMENT', id: lp.id, number: lp.remittanceNumber },
        memo,
        [
          { key: 'DUE_TO_LENDERS', signed: lp.amount, propertyId: null },
          {
            key: moneyOutKeyForRemittanceMethod(lp.method),
            signed: -lp.amount,
            propertyId: null,
          },
        ],
        chart,
        lp.lateFrom,
      ),
    );
  }

  for (const sp of records.stayPayments ?? []) {
    const memo = `${sp.number} · ${sp.bookingCode} · ${sp.guestName}`;
    if (sp.kind === 'PAYMENT') {
      const debitKey = resolveCashInKey(sp.method, sp.channelId, chart);
      push(
        finalizeEntry(
          sp.date,
          { kind: 'STAY_PAYMENT', id: sp.id, number: sp.number },
          memo,
          [
            { key: debitKey, signed: sp.amount, propertyId: sp.propertyId },
            { key: 'STAY_INCOME', signed: -sp.amount, propertyId: sp.propertyId },
          ],
          chart,
          sp.lateFrom,
        ),
      );
    } else {
      const creditKey = moneyOutKeyForStayMethod(
        sp.method === 'DEPOSIT' ? 'BANK_ACCOUNT' : sp.method,
      );
      push(
        finalizeEntry(
          sp.date,
          { kind: 'STAY_REFUND', id: sp.id, number: sp.number },
          memo,
          [
            { key: 'STAY_INCOME', signed: sp.amount, propertyId: sp.propertyId },
            { key: creditKey, signed: -sp.amount, propertyId: sp.propertyId },
          ],
          chart,
          sp.lateFrom,
        ),
      );
    }
  }

  for (const sp of records.voidedStayPayments ?? []) {
    const memo = `Void ${sp.number} · ${sp.bookingCode} · ${sp.guestName}`;
    if (sp.kind === 'PAYMENT') {
      const cashKey = resolveCashInKey(sp.method, sp.channelId, chart);
      push(
        finalizeEntry(
          sp.date,
          { kind: 'STAY_PAYMENT_VOID', id: sp.id, number: sp.number },
          memo,
          [
            { key: 'STAY_INCOME', signed: sp.amount, propertyId: sp.propertyId },
            { key: cashKey, signed: -sp.amount, propertyId: sp.propertyId },
          ],
          chart,
        ),
      );
    } else {
      const moneyOutKey = moneyOutKeyForStayMethod(
        sp.method === 'DEPOSIT' ? 'BANK_ACCOUNT' : sp.method,
      );
      push(
        finalizeEntry(
          sp.date,
          { kind: 'STAY_PAYMENT_VOID', id: sp.id, number: sp.number },
          memo,
          [
            { key: moneyOutKey, signed: sp.amount, propertyId: sp.propertyId },
            { key: 'STAY_INCOME', signed: -sp.amount, propertyId: sp.propertyId },
          ],
          chart,
        ),
      );
    }
  }

  for (const adj of records.fundAdjustments ?? []) {
    if (adj.amount === 0n || !isHeldFundKind(adj.fundKind)) continue;
    const memo = adj.memo?.trim()
      ? `${adj.fundName} · ${adj.memo.trim()}`
      : `${adj.fundName} · adjustment`;
    push(
      finalizeEntry(
        adj.date,
        { kind: 'FUND_ADJUSTMENT', id: adj.id, number: adj.id.slice(0, 8) },
        memo,
        [
          { key: 'OPENING_BALANCES', signed: adj.amount, propertyId: adj.propertyId },
          { key: `FUND:${adj.fundId}`, signed: -adj.amount, propertyId: adj.propertyId },
        ],
        chart,
        adj.lateFrom,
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

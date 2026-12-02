import { AppError } from '../../common/errors/app-error.js';
import { periodLabel } from '../billing/invoices/invoice-builder.js';
import type { FundKind, RecordStatus } from '../../generated/prisma/client.js';

export interface StaffFundStatementEntryInput {
  date: string; // YYYY-MM-DD
  kind: 'CONTRIBUTION' | 'EXPENSE' | 'ADJUSTMENT';
  description: string;
  amount: bigint;
  expenseName?: string | null;
  memo?: string | null;
}

export interface StaffFundStatementInput {
  fund: { id: string; name: string; kind: FundKind; status: RecordStatus };
  property: { id: string; code: string; name: string };
  from: string;
  to: string;
  openingBalance: bigint;
  entries: readonly StaffFundStatementEntryInput[];
  totals: {
    contributions: bigint;
    expenses: bigint;
    adjustments: bigint;
  };
  closingBalance: bigint;
}

export interface OwnerFundStatementEntry {
  date: string;
  kind: 'CONTRIBUTION' | 'EXPENSE' | 'ADJUSTMENT';
  description: string;
  amount: bigint;
  balance: bigint;
}

export interface OwnerFundStatement {
  fund: { id: string; name: string; kind: FundKind; status: RecordStatus };
  property: { id: string; code: string; name: string };
  from: string;
  to: string;
  openingBalance: bigint;
  entries: OwnerFundStatementEntry[];
  totals: {
    contributions: bigint;
    expenses: bigint;
    adjustments: bigint;
  };
  closingBalance: bigint;
}

const KIND_ORDER: Record<OwnerFundStatementEntry['kind'], number> = {
  CONTRIBUTION: 0,
  EXPENSE: 1,
  ADJUSTMENT: 2,
};

/**
 * Pure owner-view transformation of `FundsService.statement`:
 * - groups all `CONTRIBUTION` entries by calendar month (`YYYY-MM`) into one line per month
 *   (`"Owner contributions — March 2027"`), netting reversals into their month and preserving
 *   months that net negative (e.g. a reversal of an earlier month's payment);
 * - keeps `EXPENSE` and `ADJUSTMENT` lines itemised with their name/memo;
 * - strips every unit number, invoice number/id, payment number/id, expense id, and owner name;
 * - reconciles identically with the staff statement (`openingBalance`, `closingBalance`, and
 *   `totals`).
 */
export function toOwnerFundStatement(staff: StaffFundStatementInput): OwnerFundStatement {
  const contribByMonth = new Map<string, { amount: bigint; lastDate: string }>();
  const raw: {
    date: string;
    kind: OwnerFundStatementEntry['kind'];
    description: string;
    amount: bigint;
    seq: number;
  }[] = [];

  let seq = 0;
  for (const e of staff.entries) {
    if (e.kind === 'CONTRIBUTION') {
      const ym = e.date.slice(0, 7);
      const prev = contribByMonth.get(ym);
      if (!prev) {
        contribByMonth.set(ym, { amount: e.amount, lastDate: e.date });
      } else {
        prev.amount += e.amount;
        if (e.date > prev.lastDate) prev.lastDate = e.date;
      }
    } else if (e.kind === 'EXPENSE') {
      raw.push({
        date: e.date,
        kind: 'EXPENSE',
        description: e.memo ?? e.expenseName ?? 'Expense',
        amount: e.amount,
        seq: seq++,
      });
    } else {
      raw.push({
        date: e.date,
        kind: 'ADJUSTMENT',
        description: e.memo ?? 'Adjustment',
        amount: e.amount,
        seq: seq++,
      });
    }
  }

  for (const [ym, agg] of contribByMonth) {
    if (agg.amount === 0n) continue;
    raw.push({
      date: agg.lastDate,
      kind: 'CONTRIBUTION',
      description: `Owner contributions — ${periodLabel(ym)}`,
      amount: agg.amount,
      seq: seq++,
    });
  }

  raw.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.seq - b.seq,
  );

  let running = staff.openingBalance;
  const entries: OwnerFundStatementEntry[] = raw.map((r) => {
    running += r.amount;
    return {
      date: r.date,
      kind: r.kind,
      description: r.description,
      amount: r.amount,
      balance: running,
    };
  });

  return {
    fund: { ...staff.fund },
    property: { ...staff.property },
    from: staff.from,
    to: staff.to,
    openingBalance: staff.openingBalance,
    entries,
    totals: {
      contributions: staff.totals.contributions,
      expenses: staff.totals.expenses,
      adjustments: staff.totals.adjustments,
    },
    closingBalance: running,
  };
}

/**
 * Validates an owner fund-statement date range: `from <= to` and at most `maxMonths` (24) months.
 * E.g. `2025-01-01` to `2026-12-31` (24 months) is valid; `2025-01-01` to `2027-01-01` is 422.
 */
export function assertFundStatementWindow(from: string, to: string, maxMonths = 24): void {
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from);
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(to);
  if (!fromMatch) throw AppError.fieldInvalid('from', 'Enter a valid start date (YYYY-MM-DD)');
  if (!toMatch) throw AppError.fieldInvalid('to', 'Enter a valid end date (YYYY-MM-DD)');
  if (from > to) {
    throw AppError.fieldInvalid('from', 'The start date must not be after the end date');
  }
  const fy = Number(fromMatch[1]);
  const fm = Number(fromMatch[2]);
  const fd = Number(fromMatch[3]);
  const ty = Number(toMatch[1]);
  const tm = Number(toMatch[2]);
  const td = Number(toMatch[3]);

  const monthDiff = (ty - fy) * 12 + (tm - fm);
  if (monthDiff > maxMonths || (monthDiff === maxMonths && td >= fd)) {
    throw AppError.fieldInvalid('to', `Choose a period of at most ${maxMonths} months`);
  }
}

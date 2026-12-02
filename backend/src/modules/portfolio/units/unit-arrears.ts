import { parseDateOnly } from '../../../common/dates/date-only.js';

export interface ArrearsInvoiceInput {
  dueDate: string; // YYYY-MM-DD
  total: bigint;
  amountPaid: bigint;
  creditedAmount: bigint;
  status: string;
}

export interface UnitArrearsResult {
  overdueAmount: bigint;
  oldestOverdueDays: number;
  restricted: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Computes a unit's overdue balance, age in days of its oldest overdue invoice, and whether
 * it exceeds the property's `restrictAmenitiesAfterDays` threshold (`null` = off).
 * `restricted` is true only when `days !== null` and `oldestOverdueDays > days`.
 */
export function unitArrears(
  invoices: readonly ArrearsInvoiceInput[],
  today: string,
  days: number | null,
): UnitArrearsResult {
  const todayMs = parseDateOnly(today).getTime();
  let overdueAmount = 0n;
  let oldestOverdueDays = 0;

  for (const inv of invoices) {
    if (inv.status === 'VOID') continue;
    const balance = inv.total - inv.amountPaid - inv.creditedAmount;
    if (balance <= 0n) continue;
    if (inv.dueDate >= today) continue;

    overdueAmount += balance;
    const ageDays = Math.round((todayMs - parseDateOnly(inv.dueDate).getTime()) / DAY_MS);
    if (ageDays > oldestOverdueDays) {
      oldestOverdueDays = ageDays;
    }
  }

  return {
    overdueAmount,
    oldestOverdueDays,
    restricted: days !== null && oldestOverdueDays > days,
  };
}

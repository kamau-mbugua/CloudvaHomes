import type { PeriodLockEventStatus } from '../../generated/prisma/client.js';

export interface LockBoundaryEvent {
  id?: string;
  status: PeriodLockEventStatus;
  throughPeriod: string | null;
  appliedAt: Date | null;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function nextMonthPeriod(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  if (month === 12) return `${String(year + 1).padStart(4, '0')}-01`;
  return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}`;
}

export function prevMonthPeriod(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  if (month === 1) return `${String(year - 1).padStart(4, '0')}-12`;
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

export function nextMonthFirstDay(period: string): string {
  return `${nextMonthPeriod(period)}-01`;
}

/**
 * The locked-through boundary (`YYYY-MM` or `null`) at moment `t`:
 * the `throughPeriod` of the latest `APPLIED` event with `appliedAt <= t`.
 */
export function boundaryAt(events: readonly LockBoundaryEvent[], at: Date): string | null {
  const targetMs = at.getTime();
  let best: LockBoundaryEvent | null = null;
  let bestMs = -Infinity;

  for (const e of events) {
    if (e.status !== 'APPLIED' || e.appliedAt === null) continue;
    const ms = e.appliedAt.getTime();
    if (ms > targetMs) continue;
    if (best === null || ms > bestMs || (ms === bestMs && (e.id ?? '') >= (best.id ?? ''))) {
      best = e;
      bestMs = ms;
    }
  }

  return best ? best.throughPeriod : null;
}

/**
 * Posting date for a record with `naturalDate` (`YYYY-MM-DD`) created at `createdAt`.
 * If the record's natural month was locked at `createdAt`, it is booked on the 1st of the
 * first open month after the boundary; otherwise it keeps `naturalDate`.
 */
export function postingDate(
  naturalDate: string,
  createdAt: Date,
  events: readonly LockBoundaryEvent[],
): string {
  const b = boundaryAt(events, createdAt);
  if (b !== null && naturalDate.slice(0, 7) <= b) {
    return nextMonthFirstDay(b);
  }
  return naturalDate;
}

export function postingDateWithLate(
  naturalDate: string,
  createdAt: Date,
  events: readonly LockBoundaryEvent[],
): { date: string; lateFrom: string | null } {
  const date = postingDate(naturalDate, createdAt, events);
  return { date, lateFrom: date !== naturalDate ? naturalDate : null };
}

/**
 * When records booked late into `period` were made: each span when the books were locked
 * through the month before it (`postingDate` books a locked month's record on the first day
 * after the boundary). Spans are [from, to); `to` is null while the boundary still stands.
 * Querying only these spans keeps a month's late records from growing with the lock history.
 */
export function lateWindows(
  events: readonly LockBoundaryEvent[],
  period: string,
): { from: Date; to: Date | null }[] {
  const prev = prevMonthPeriod(period);
  const applied = events
    .filter((e): e is LockBoundaryEvent & { appliedAt: Date } => {
      return e.status === 'APPLIED' && e.appliedAt !== null;
    })
    .sort(
      (a, b) =>
        a.appliedAt.getTime() - b.appliedAt.getTime() || (a.id ?? '').localeCompare(b.id ?? ''),
    );
  const out: { from: Date; to: Date | null }[] = [];
  applied.forEach((e, i) => {
    if (e.throughPeriod === prev)
      out.push({ from: e.appliedAt, to: applied[i + 1]?.appliedAt ?? null });
  });
  return out;
}

/**
 * Every month after `oldBoundary` up to `newBoundary`, capped to the `maxMonths` (24) latest,
 * returned in ascending `YYYY-MM` order.
 */
export function monthsToRecordForLock(
  oldBoundary: string | null,
  newBoundary: string,
  maxMonths = 24,
): string[] {
  const out: string[] = [];
  let cur = newBoundary;
  while (out.length < maxMonths && (oldBoundary === null || cur > oldBoundary)) {
    out.push(cur);
    cur = prevMonthPeriod(cur);
  }
  return out.reverse();
}

/** `'2025-03'` -> `'March 2025'`. */
export function formatMonthFull(period: string): string {
  const year = period.slice(0, 4);
  const monthIdx = Number(period.slice(5, 7)) - 1;
  const name = MONTH_NAMES[monthIdx] ?? period.slice(5, 7);
  return `${name} ${year}`;
}

/** `'2025-03-14'` -> `'14/03/2025'`. */
export function formatDateDmy(isoDate: string): string {
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;
}

export function formatLateMemo(memo: string, lateFrom: string | null | undefined): string {
  return lateFrom ? `${memo} (dated ${formatDateDmy(lateFrom)}, booked late)` : memo;
}

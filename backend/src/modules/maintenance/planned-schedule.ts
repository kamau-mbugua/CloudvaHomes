import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { dueDates } from '../expenses/schedule.js';
import { workOrderLimits } from './work-order-limits.js';

export interface PlannedRunScheduleInput {
  nextDue: Date | string;
  dayOfMonth: number;
  everyMonths: number;
  endDate: Date | null;
}

export interface PlannedRunScheduleResult {
  /** Latest due date <= today (and <= endDate), or null if nothing is due. */
  plannedFor: string | null;
  /** First scheduled date strictly after today (or past endDate). */
  nextDue: string;
  /** True when nextDue has passed endDate so the schedule should become INACTIVE. */
  deactivate: boolean;
}

/**
 * Computes what a single planned-maintenance run should create for `today`.
 * Unlike recurring expenses, planned maintenance never backfills missed months —
 * if several dates passed while the schedule wasn't run, only the latest due date
 * is created, and `nextDue` moves to the first date strictly after `today`.
 */
export function planNextRun(job: PlannedRunScheduleInput, today: string): PlannedRunScheduleResult {
  const { dates, next } = dueDates(
    {
      ...job,
      nextDue: typeof job.nextDue === 'string' ? parseDateOnly(job.nextDue) : job.nextDue,
    },
    today,
  );
  const plannedFor = dates.length > 0 ? dates[dates.length - 1]! : null;
  const end = job.endDate ? formatDateOnly(job.endDate) : null;
  const deactivate = Boolean(end && next > end);
  return { plannedFor, nextDue: next, deactivate };
}

export type PlannedAutoSendReason = 'AUTO_SEND' | 'READY_TO_SEND' | 'NEEDS_APPROVAL';

export interface PlannedAutoSendInput {
  autoSend: boolean;
  quoteRequired: boolean;
  agreedAmount: bigint | null;
  rule: { minAmount: bigint } | null;
  landlordLimit: bigint | null;
}

export interface PlannedAutoSendDecision {
  send: boolean;
  reason: PlannedAutoSendReason;
}

/**
 * Decides whether a planned run sends the work order straight to the active vendor
 * or leaves it as a DRAFT for staff. Inactive vendors are handled before this helper
 * (the run creates the request only with no work order).
 */
export function decidePlannedAutoSend(input: PlannedAutoSendInput): PlannedAutoSendDecision {
  if (!input.autoSend) {
    return { send: false, reason: 'READY_TO_SEND' };
  }
  if (input.quoteRequired) {
    return { send: true, reason: 'AUTO_SEND' };
  }
  const limits = workOrderLimits({
    amount: input.agreedAmount,
    rule: input.rule,
    landlordLimit: input.landlordLimit,
  });
  if (limits.needsApprover || limits.needsLandlord) {
    return { send: false, reason: 'NEEDS_APPROVAL' };
  }
  return { send: true, reason: 'AUTO_SEND' };
}

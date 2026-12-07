import { addCalendarMonthsClamped } from '../applicants/application-rules.js';
import { nairobiNowParts } from './gate.rules.js';
import { nairobiDayBounds } from './gate.service.js';

export const GATE_LOG_NOTICE_KINDS = [
  'VISITOR_ARRIVED',
  'WALK_IN_AT_GATE',
  'WALK_IN_DECIDED',
  'VISITOR_PASS_BY_OFFICE',
] as const;

/**
 * Computes the Nairobi cutoff day (`YYYY-MM-DD`) and cutoff instant (`00:00:00+03:00` on that day)
 * for purging gate records older than `retentionMonths` calendar months from `now`.
 */
export function gateLogCutoff(
  now: Date,
  retentionMonths: number,
): { cutoffDay: string; cutoff: Date } {
  const today = nairobiNowParts(now).today;
  const cutoffDay = addCalendarMonthsClamped(today, -retentionMonths);
  const cutoff = nairobiDayBounds(cutoffDay).start;
  return { cutoffDay, cutoff };
}

/**
 * Computes the cutoff instant for deleting walk-in visitor photos older than `days` days.
 * A photo with `createdAt < cutoff` is deleted; one with `createdAt >= cutoff` (including
 * exactly `days` days old) is kept.
 */
export function visitorPhotoCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

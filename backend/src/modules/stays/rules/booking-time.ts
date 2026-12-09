import { parseDateOnly } from '../../../common/dates/date-only.js';
import { MAX_SEASON_ADJUST_BPS, MIN_SEASON_ADJUST_BPS } from './seasons.js';

export const MIN_LAST_MINUTE_DAYS = 0;
export const MAX_LAST_MINUTE_DAYS = 30;
export const MIN_EARLY_BIRD_DAYS = 1;
export const MAX_EARLY_BIRD_DAYS = 365;

const DAY_MS = 86_400_000;

export interface BookingTimeFields {
  lastMinuteDays: number | null;
  lastMinuteBps: number | null;
  earlyBirdDays: number | null;
  earlyBirdBps: number | null;
}

export interface BookingTimeRule {
  kind: 'LAST_MINUTE' | 'EARLY_BIRD';
  bps: number;
}

export interface BookingTimeError {
  field: keyof BookingTimeFields;
  message: string;
}

/** Whole calendar days from `today` to `checkIn`; negative when `checkIn` is before `today`. */
export function leadDays(today: string, checkIn: string): number {
  const start = parseDateOnly(today).getTime();
  const end = parseDateOnly(checkIn).getTime();
  return Math.round((end - start) / DAY_MS);
}

/** Picks the matching booking-time rule (last-minute or early-bird) for a stay's lead days. */
export function bookingTimeRule(
  lead: number,
  listing: Partial<BookingTimeFields>,
): BookingTimeRule | null {
  if (lead < 0) return null;
  if (
    listing.lastMinuteDays !== null &&
    listing.lastMinuteDays !== undefined &&
    listing.lastMinuteBps !== null &&
    listing.lastMinuteBps !== undefined &&
    lead <= listing.lastMinuteDays
  ) {
    return { kind: 'LAST_MINUTE', bps: listing.lastMinuteBps };
  }
  if (
    listing.earlyBirdDays !== null &&
    listing.earlyBirdDays !== undefined &&
    listing.earlyBirdBps !== null &&
    listing.earlyBirdBps !== undefined &&
    lead >= listing.earlyBirdDays
  ) {
    return { kind: 'EARLY_BIRD', bps: listing.earlyBirdBps };
  }
  return null;
}

/** Human-readable quote line label, e.g. `Last-minute discount (15%)` or `Early-bird increase (12.5%)`. */
export function bookingTimeLabel(rule: BookingTimeRule): string {
  const prefix = rule.kind === 'LAST_MINUTE' ? 'Last-minute' : 'Early-bird';
  const direction = rule.bps < 0 ? 'discount' : 'increase';
  const pct = Math.abs(rule.bps) / 100;
  return `${prefix} ${direction} (${pct}%)`;
}

/** Validates the four booking-time fields as they will be saved. */
export function checkBookingTime(values: BookingTimeFields): BookingTimeError[] {
  const errors: BookingTimeError[] = [];

  const hasLmDays = values.lastMinuteDays !== null && values.lastMinuteDays !== undefined;
  const hasLmBps = values.lastMinuteBps !== null && values.lastMinuteBps !== undefined;
  if (hasLmDays !== hasLmBps) {
    errors.push({
      field: hasLmDays ? 'lastMinuteBps' : 'lastMinuteDays',
      message: 'Set both the days and the percentage',
    });
  }
  if (hasLmDays) {
    const days = values.lastMinuteDays!;
    if (!Number.isInteger(days) || days < MIN_LAST_MINUTE_DAYS || days > MAX_LAST_MINUTE_DAYS) {
      errors.push({
        field: 'lastMinuteDays',
        message: `Last-minute days must be between ${MIN_LAST_MINUTE_DAYS} and ${MAX_LAST_MINUTE_DAYS}`,
      });
    }
  }
  if (hasLmBps) {
    const bps = values.lastMinuteBps!;
    if (bps === 0) {
      errors.push({ field: 'lastMinuteBps', message: "The change can't be 0%" });
    } else if (
      !Number.isInteger(bps) ||
      bps < MIN_SEASON_ADJUST_BPS ||
      bps > MAX_SEASON_ADJUST_BPS
    ) {
      errors.push({
        field: 'lastMinuteBps',
        message: 'Price change must be between -90% and +300%',
      });
    }
  }

  const hasEbDays = values.earlyBirdDays !== null && values.earlyBirdDays !== undefined;
  const hasEbBps = values.earlyBirdBps !== null && values.earlyBirdBps !== undefined;
  if (hasEbDays !== hasEbBps) {
    errors.push({
      field: hasEbDays ? 'earlyBirdBps' : 'earlyBirdDays',
      message: 'Set both the days and the percentage',
    });
  }
  if (hasEbDays) {
    const days = values.earlyBirdDays!;
    if (!Number.isInteger(days) || days < MIN_EARLY_BIRD_DAYS || days > MAX_EARLY_BIRD_DAYS) {
      errors.push({
        field: 'earlyBirdDays',
        message: `Early-bird days must be between ${MIN_EARLY_BIRD_DAYS} and ${MAX_EARLY_BIRD_DAYS}`,
      });
    }
  }
  if (hasEbBps) {
    const bps = values.earlyBirdBps!;
    if (bps === 0) {
      errors.push({ field: 'earlyBirdBps', message: "The change can't be 0%" });
    } else if (
      !Number.isInteger(bps) ||
      bps < MIN_SEASON_ADJUST_BPS ||
      bps > MAX_SEASON_ADJUST_BPS
    ) {
      errors.push({
        field: 'earlyBirdBps',
        message: 'Price change must be between -90% and +300%',
      });
    }
  }

  if (
    hasLmDays &&
    hasEbDays &&
    Number.isInteger(values.lastMinuteDays) &&
    Number.isInteger(values.earlyBirdDays) &&
    values.earlyBirdDays! <= values.lastMinuteDays!
  ) {
    errors.push({
      field: 'earlyBirdDays',
      message: 'Early-bird must start after the last-minute days',
    });
  }

  return errors;
}

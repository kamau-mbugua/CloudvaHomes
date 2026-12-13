import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import type { BookingStatus } from '../../../generated/prisma/client.js';
import { addDays } from '../../billing/billing-math.js';

export const REVIEW_WINDOW_DAYS = 14;
export const MIN_REVIEWS_FOR_AVERAGE = 3;

export interface ReviewWindowInput {
  guestReviews: boolean;
  status: BookingStatus;
  /** Today in Africa/Nairobi as YYYY-MM-DD. */
  today: string;
  /** Booking check-out date as YYYY-MM-DD. */
  checkOut: string;
  hasReview: boolean;
}

export interface ReviewRatings {
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
}

export interface ReviewCategoryAverages {
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
}

export interface ReviewSummary {
  count: number;
  average: number | null;
  categories: ReviewCategoryAverages | null;
}

/**
 * Pure rule for whether a guest can leave a review (Phase 22, slice 3).
 * Used by the guest page, POST /public/bookings/:token/review, and the daily request job.
 */
export function reviewWindow(input: ReviewWindowInput): boolean {
  if (!input.guestReviews) return false;
  if (input.status !== 'COMPLETED') return false;
  if (input.hasReview) return false;
  const deadline = formatDateOnly(addDays(parseDateOnly(input.checkOut), REVIEW_WINDOW_DAYS));
  return input.today <= deadline;
}

/**
 * Integer half-up rounding to 1 decimal place: tenths = floor((sum * 20 + divisor) / (2 * divisor)).
 * Avoids floating-point rounding drift on exact .x5 fractions (e.g. 89 / 20 = 4.45 -> 4.5).
 */
export function roundHalfUpTenths(sum: number, divisor: number): number {
  const tenths = Math.floor((sum * 20 + divisor) / (2 * divisor));
  return tenths / 10;
}

/** Overall rating for a single review (mean of its four ratings, half-up to 1 decimal). */
export function overallRating(r: ReviewRatings): number {
  return roundHalfUpTenths(r.cleanliness + r.accuracy + r.location + r.value, 4);
}

/**
 * Summarizes a listing's reviews. Averages are only shown from 3 reviews (null below).
 * Computed with integer arithmetic so exact .x5 averages round half up.
 */
export function summarizeReviews(rows: ReadonlyArray<ReviewRatings>): ReviewSummary {
  const count = rows.length;
  if (count < MIN_REVIEWS_FOR_AVERAGE) {
    return { count, average: null, categories: null };
  }
  let cleanliness = 0;
  let accuracy = 0;
  let location = 0;
  let value = 0;
  for (const r of rows) {
    cleanliness += r.cleanliness;
    accuracy += r.accuracy;
    location += r.location;
    value += r.value;
  }
  const total = cleanliness + accuracy + location + value;
  return {
    count,
    average: roundHalfUpTenths(total, 4 * count),
    categories: {
      cleanliness: roundHalfUpTenths(cleanliness, count),
      accuracy: roundHalfUpTenths(accuracy, count),
      location: roundHalfUpTenths(location, count),
      value: roundHalfUpTenths(value, count),
    },
  };
}

/** Public guest display name: first word of the booking guest's name, or "Guest". */
export function reviewFirstName(fullName: string | null | undefined): string {
  const first = fullName?.trim().split(/\s+/)[0];
  return first || 'Guest';
}

export const REVIEW_REPORT_REASONS = [
  'NOT_A_GUEST',
  'OFFENSIVE',
  'PERSONAL_INFO',
  'UNRELATED',
  'OTHER',
] as const;

export type ReviewReportReasonValue = (typeof REVIEW_REPORT_REASONS)[number];

export type ReviewModerationState = 'NONE' | 'REPORTED' | 'KEPT' | 'REMOVED';

/** Current moderation state of a review (Phase 22, slice 4). */
export function reviewModerationState(review: {
  reportedAt: Date | string | null;
  decision: 'KEPT' | 'REMOVED' | null;
}): ReviewModerationState {
  if (review.decision === 'REMOVED') return 'REMOVED';
  if (review.decision === 'KEPT') return 'KEPT';
  if (review.reportedAt !== null) return 'REPORTED';
  return 'NONE';
}

/** Whether a host can rate the guest on a STAY booking (only COMPLETED or NO_SHOW). */
export function canRateBooking(status: BookingStatus): boolean {
  return status === 'COMPLETED' || status === 'NO_SHOW';
}

/** Private guest rating summary (shown from 1 rating; half-up integer rounding to 1 decimal). */
export function guestRatingSummary(
  starsList: ReadonlyArray<number>,
): { average: number; count: number } | null {
  const count = starsList.length;
  if (count === 0) return null;
  let sum = 0;
  for (const s of starsList) sum += s;
  return {
    average: roundHalfUpTenths(sum, count),
    count,
  };
}

/** Whether saving a guest rating should offer marking the guest "Do not accept". */
export function shouldSuggestDoNotAccept(stars: number, alreadyDoNotAccept: boolean): boolean {
  return stars <= 2 && !alreadyDoNotAccept;
}

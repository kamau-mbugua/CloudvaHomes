import { describe, expect, it } from 'vitest';
import {
  canRateBooking,
  guestRatingSummary,
  overallRating,
  reviewFirstName,
  reviewModerationState,
  reviewWindow,
  roundHalfUpTenths,
  shouldSuggestDoNotAccept,
  summarizeReviews,
  type ReviewWindowInput,
} from './reviews.js';

const baseWindow: ReviewWindowInput = {
  guestReviews: true,
  status: 'COMPLETED',
  today: '2026-12-13',
  checkOut: '2026-12-10',
  hasReview: false,
};

describe('Phase 22, slice 3 — reviews rules (unit tests 1 & 2)', () => {
  // Unit test 1: reviewWindow()
  it('1. reviewWindow checks setting, status, 14-day window, and existing review', () => {
    // Setting off -> false
    expect(reviewWindow({ ...baseWindow, guestReviews: false })).toBe(false);

    // Every booking status: only COMPLETED is allowed
    for (const status of [
      'REQUESTED',
      'HELD',
      'CONFIRMED',
      'CHECKED_IN',
      'CANCELLED',
      'EXPIRED',
      'NO_SHOW',
    ] as const) {
      expect(reviewWindow({ ...baseWindow, status }), status).toBe(false);
    }
    expect(reviewWindow({ ...baseWindow, status: 'COMPLETED' })).toBe(true);

    // Check-out + 14 days is in; check-out + 15 days is out
    expect(reviewWindow({ ...baseWindow, checkOut: '2026-12-01', today: '2026-12-15' })).toBe(true);
    expect(reviewWindow({ ...baseWindow, checkOut: '2026-12-01', today: '2026-12-16' })).toBe(
      false,
    );

    // Existing review -> false
    expect(reviewWindow({ ...baseWindow, hasReview: true })).toBe(false);
  });

  // Unit test 2: overallRating() and summarizeReviews()
  it('2. overallRating and summarizeReviews round half-up with integer math and hide averages below 3', () => {
    // Whole and half-up single-review cases
    expect(overallRating({ cleanliness: 5, accuracy: 5, location: 5, value: 5 })).toBe(5);
    expect(overallRating({ cleanliness: 4, accuracy: 4, location: 5, value: 4 })).toBe(4.3); // 17/4 = 4.25 -> 4.3
    expect(overallRating({ cleanliness: 4, accuracy: 5, location: 5, value: 5 })).toBe(4.8); // 19/4 = 4.75 -> 4.8
    expect(overallRating({ cleanliness: 4, accuracy: 4, location: 4, value: 3 })).toBe(3.8); // 15/4 = 3.75 -> 3.8

    // Exact .x5 multi-review case: 89 / 20 = 4.45 -> 4.5 (plan review change 2)
    expect(roundHalfUpTenths(89, 20)).toBe(4.5);

    // Below 3 reviews -> count only, null average and categories
    expect(summarizeReviews([])).toEqual({ count: 0, average: null, categories: null });
    expect(
      summarizeReviews([
        { cleanliness: 5, accuracy: 5, location: 5, value: 5 },
        { cleanliness: 4, accuracy: 4, location: 4, value: 4 },
      ]),
    ).toEqual({ count: 2, average: null, categories: null });

    // From 3 reviews -> averages shown
    expect(
      summarizeReviews([
        { cleanliness: 5, accuracy: 4, location: 5, value: 4 },
        { cleanliness: 4, accuracy: 4, location: 5, value: 4 },
        { cleanliness: 5, accuracy: 5, location: 4, value: 5 },
      ]),
    ).toEqual({
      count: 3,
      // total = 18 + 17 + 19 = 54, divisor = 12 -> 54/12 = 4.5
      average: 4.5,
      categories: {
        cleanliness: 4.7, // 14/3 = 4.666 -> 4.7
        accuracy: 4.3, // 13/3 = 4.333 -> 4.3
        location: 4.7, // 14/3 = 4.666 -> 4.7
        value: 4.3, // 13/3 = 4.333 -> 4.3
      },
    });

    // 5 reviews summing to 89 -> 89 / 20 = 4.45 -> 4.5
    expect(
      summarizeReviews([
        { cleanliness: 5, accuracy: 4, location: 5, value: 4 }, // 18
        { cleanliness: 5, accuracy: 4, location: 5, value: 4 }, // 18
        { cleanliness: 5, accuracy: 4, location: 5, value: 4 }, // 18
        { cleanliness: 5, accuracy: 4, location: 5, value: 4 }, // 18
        { cleanliness: 4, accuracy: 4, location: 5, value: 4 }, // 17 -> sum 89
      ]),
    ).toEqual({
      count: 5,
      average: 4.5,
      categories: {
        cleanliness: 4.8,
        accuracy: 4,
        location: 5,
        value: 4,
      },
    });
  });

  it('extracts first name or falls back to Guest', () => {
    expect(reviewFirstName('Amina Wanjiru')).toBe('Amina');
    expect(reviewFirstName('  Kamau  ')).toBe('Kamau');
    expect(reviewFirstName('')).toBe('Guest');
    expect(reviewFirstName(null)).toBe('Guest');
  });
});

describe('Phase 22, slice 4 — guest rating rules & reviewModerationState (unit tests 1 & 2)', () => {
  // Unit test 1: rating rules
  it('1. canRateBooking, guestRatingSummary, and shouldSuggestDoNotAccept', () => {
    expect(canRateBooking('COMPLETED')).toBe(true);
    expect(canRateBooking('NO_SHOW')).toBe(true);
    for (const status of [
      'REQUESTED',
      'HELD',
      'CONFIRMED',
      'CHECKED_IN',
      'CANCELLED',
      'EXPIRED',
    ] as const) {
      expect(canRateBooking(status), status).toBe(false);
    }

    // Empty -> null; 1 rating -> shown from 1; exact .x5 -> half-up
    expect(guestRatingSummary([])).toBeNull();
    expect(guestRatingSummary([4])).toEqual({ average: 4, count: 1 });
    expect(guestRatingSummary([2, 3])).toEqual({ average: 2.5, count: 2 });
    // 4 ratings summing to 15 -> 3.75 -> 3.8
    expect(guestRatingSummary([4, 4, 4, 3])).toEqual({ average: 3.8, count: 4 });
    // 20 ratings summing to 89 -> 4.45 -> 4.5
    expect(
      guestRatingSummary([5, 5, 5, 5, 5, 5, 5, 5, 5, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]),
    ).toEqual({ average: 4.5, count: 20 });

    // suggestDoNotAccept
    expect(shouldSuggestDoNotAccept(1, false)).toBe(true);
    expect(shouldSuggestDoNotAccept(2, false)).toBe(true);
    expect(shouldSuggestDoNotAccept(3, false)).toBe(false);
    expect(shouldSuggestDoNotAccept(1, true)).toBe(false);
    expect(shouldSuggestDoNotAccept(2, true)).toBe(false);
  });

  // Unit test 2: reviewModerationState
  it('2. reviewModerationState returns NONE, REPORTED, KEPT, or REMOVED', () => {
    expect(reviewModerationState({ reportedAt: null, decision: null })).toBe('NONE');
    expect(reviewModerationState({ reportedAt: new Date(), decision: null })).toBe('REPORTED');
    expect(reviewModerationState({ reportedAt: new Date(), decision: 'KEPT' })).toBe('KEPT');
    expect(reviewModerationState({ reportedAt: new Date(), decision: 'REMOVED' })).toBe('REMOVED');
  });
});

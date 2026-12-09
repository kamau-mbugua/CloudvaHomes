import { describe, expect, it } from 'vitest';
import { bookingTimeLabel, bookingTimeRule, checkBookingTime, leadDays } from './booking-time.js';

describe('leadDays (unit test 1)', () => {
  it('returns 0 for today, 1 for tomorrow, -1 for yesterday', () => {
    expect(leadDays('2026-07-10', '2026-07-10')).toBe(0);
    expect(leadDays('2026-07-10', '2026-07-11')).toBe(1);
    expect(leadDays('2026-07-10', '2026-07-09')).toBe(-1);
  });

  it('counts accurately across a month end and a year end', () => {
    expect(leadDays('2026-01-30', '2026-02-02')).toBe(3);
    expect(leadDays('2026-12-30', '2027-01-03')).toBe(4);
    expect(leadDays('2024-02-28', '2024-03-01')).toBe(2);
  });
});

describe('bookingTimeRule (unit test 2)', () => {
  const both = {
    lastMinuteDays: 3,
    lastMinuteBps: -1500,
    earlyBirdDays: 60,
    earlyBirdBps: -1000,
  };

  it('applies last-minute at lead = lastMinuteDays and not one day more', () => {
    expect(bookingTimeRule(3, both)).toEqual({ kind: 'LAST_MINUTE', bps: -1500 });
    expect(bookingTimeRule(0, both)).toEqual({ kind: 'LAST_MINUTE', bps: -1500 });
    expect(bookingTimeRule(4, both)).toBeNull();
  });

  it('applies lastMinuteDays: 0 on lead 0 only', () => {
    const sameDay = {
      lastMinuteDays: 0,
      lastMinuteBps: -1500,
      earlyBirdDays: null,
      earlyBirdBps: null,
    };
    expect(bookingTimeRule(0, sameDay)).toEqual({ kind: 'LAST_MINUTE', bps: -1500 });
    expect(bookingTimeRule(1, sameDay)).toBeNull();
    expect(bookingTimeRule(-1, sameDay)).toBeNull();
  });

  it('applies early-bird at lead = earlyBirdDays and not one day less', () => {
    expect(bookingTimeRule(60, both)).toEqual({ kind: 'EARLY_BIRD', bps: -1000 });
    expect(bookingTimeRule(90, both)).toEqual({ kind: 'EARLY_BIRD', bps: -1000 });
    expect(bookingTimeRule(59, both)).toBeNull();
  });

  it('returns null for negative lead or when both rules are off', () => {
    expect(bookingTimeRule(-1, both)).toBeNull();
    expect(bookingTimeRule(-10, both)).toBeNull();
    expect(
      bookingTimeRule(2, {
        lastMinuteDays: null,
        lastMinuteBps: null,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toBeNull();
  });
});

describe('bookingTimeLabel', () => {
  it('formats all four label shapes without trailing zeros', () => {
    expect(bookingTimeLabel({ kind: 'LAST_MINUTE', bps: -1500 })).toBe(
      'Last-minute discount (15%)',
    );
    expect(bookingTimeLabel({ kind: 'LAST_MINUTE', bps: 2000 })).toBe('Last-minute increase (20%)');
    expect(bookingTimeLabel({ kind: 'EARLY_BIRD', bps: -1250 })).toBe(
      'Early-bird discount (12.5%)',
    );
    expect(bookingTimeLabel({ kind: 'EARLY_BIRD', bps: 500 })).toBe('Early-bird increase (5%)');
  });
});

describe('checkBookingTime (unit test 3)', () => {
  const empty = {
    lastMinuteDays: null,
    lastMinuteBps: null,
    earlyBirdDays: null,
    earlyBirdBps: null,
  };

  it('accepts all null, valid edges, and lastMinuteDays: 0', () => {
    expect(checkBookingTime(empty)).toEqual([]);
    expect(
      checkBookingTime({
        lastMinuteDays: 0,
        lastMinuteBps: -1500,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([]);
    expect(
      checkBookingTime({
        lastMinuteDays: 0,
        lastMinuteBps: -9000,
        earlyBirdDays: 1,
        earlyBirdBps: 30000,
      }),
    ).toEqual([]);
    expect(
      checkBookingTime({
        lastMinuteDays: 30,
        lastMinuteBps: 1,
        earlyBirdDays: 365,
        earlyBirdBps: -1,
      }),
    ).toEqual([]);
  });

  it('reports missing half of each pair on the missing field', () => {
    expect(checkBookingTime({ ...empty, lastMinuteDays: 3 })).toEqual([
      { field: 'lastMinuteBps', message: 'Set both the days and the percentage' },
    ]);
    expect(checkBookingTime({ ...empty, lastMinuteDays: 0 })).toEqual([
      { field: 'lastMinuteBps', message: 'Set both the days and the percentage' },
    ]);
    expect(checkBookingTime({ ...empty, lastMinuteBps: -1500 })).toEqual([
      { field: 'lastMinuteDays', message: 'Set both the days and the percentage' },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdDays: 60 })).toEqual([
      { field: 'earlyBirdBps', message: 'Set both the days and the percentage' },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdBps: -1000 })).toEqual([
      { field: 'earlyBirdDays', message: 'Set both the days and the percentage' },
    ]);
  });

  it('checks range edges for days and percentages', () => {
    expect(checkBookingTime({ ...empty, lastMinuteDays: -1, lastMinuteBps: -1000 })).toEqual([
      { field: 'lastMinuteDays', message: 'Last-minute days must be between 0 and 30' },
    ]);
    expect(checkBookingTime({ ...empty, lastMinuteDays: 31, lastMinuteBps: -1000 })).toEqual([
      { field: 'lastMinuteDays', message: 'Last-minute days must be between 0 and 30' },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdDays: 0, earlyBirdBps: -1000 })).toEqual([
      { field: 'earlyBirdDays', message: 'Early-bird days must be between 1 and 365' },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdDays: 366, earlyBirdBps: -1000 })).toEqual([
      { field: 'earlyBirdDays', message: 'Early-bird days must be between 1 and 365' },
    ]);
    expect(checkBookingTime({ ...empty, lastMinuteDays: 3, lastMinuteBps: -9001 })).toEqual([
      { field: 'lastMinuteBps', message: 'Price change must be between -90% and +300%' },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdDays: 60, earlyBirdBps: 30001 })).toEqual([
      { field: 'earlyBirdBps', message: 'Price change must be between -90% and +300%' },
    ]);
  });

  it('refuses 0% change on either field', () => {
    expect(checkBookingTime({ ...empty, lastMinuteDays: 3, lastMinuteBps: 0 })).toEqual([
      { field: 'lastMinuteBps', message: "The change can't be 0%" },
    ]);
    expect(checkBookingTime({ ...empty, earlyBirdDays: 60, earlyBirdBps: 0 })).toEqual([
      { field: 'earlyBirdBps', message: "The change can't be 0%" },
    ]);
  });

  it('refuses early-bird days not strictly after last-minute days', () => {
    expect(
      checkBookingTime({
        lastMinuteDays: 10,
        lastMinuteBps: -1500,
        earlyBirdDays: 10,
        earlyBirdBps: -1000,
      }),
    ).toEqual([
      { field: 'earlyBirdDays', message: 'Early-bird must start after the last-minute days' },
    ]);
    expect(
      checkBookingTime({
        lastMinuteDays: 10,
        lastMinuteBps: -1500,
        earlyBirdDays: 5,
        earlyBirdBps: -1000,
      }),
    ).toEqual([
      { field: 'earlyBirdDays', message: 'Early-bird must start after the last-minute days' },
    ]);
  });
});

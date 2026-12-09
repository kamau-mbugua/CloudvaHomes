import { describe, expect, it } from 'vitest';
import {
  bookingTimeToDraft,
  checkBookingTime,
  parseBookingTimeForm,
} from './bookingTime';

describe('bookingTime helper (unit test 6)', () => {
  it('maps API shape to form draft and back, preserving 0 days and decimal percentages', () => {
    const draft = bookingTimeToDraft({
      lastMinuteDays: 0,
      lastMinuteBps: -1500,
      earlyBirdDays: 60,
      earlyBirdBps: 1250,
    });
    expect(draft).toEqual({
      lastMinuteDays: '0',
      lastMinutePct: '-15',
      earlyBirdDays: '60',
      earlyBirdPct: '12.5',
    });

    const parsed = parseBookingTimeForm(draft);
    expect(parsed).toEqual({
      ok: true,
      values: {
        lastMinuteDays: 0,
        lastMinuteBps: -1500,
        earlyBirdDays: 60,
        earlyBirdBps: 1250,
      },
    });
  });

  it('keeps a decimal last-minute percentage through the form', () => {
    const draft = bookingTimeToDraft({
      lastMinuteDays: 2,
      lastMinuteBps: -1250,
      earlyBirdDays: null,
      earlyBirdBps: null,
    });
    expect(draft.lastMinutePct).toBe('-12.5');
    expect(parseBookingTimeForm(draft)).toEqual({
      ok: true,
      values: { lastMinuteDays: 2, lastMinuteBps: -1250, earlyBirdDays: null, earlyBirdBps: null },
    });
  });

  it('refuses a 0% early-bird change', () => {
    expect(
      checkBookingTime({
        lastMinuteDays: null,
        lastMinuteBps: null,
        earlyBirdDays: 60,
        earlyBirdBps: 0,
      }),
    ).toEqual([{ field: 'earlyBirdBps', message: "The change can't be 0%" }]);
  });

  it('maps empty strings to null and null back to empty strings', () => {
    const draft = bookingTimeToDraft({
      lastMinuteDays: null,
      lastMinuteBps: null,
      earlyBirdDays: null,
      earlyBirdBps: null,
    });
    expect(draft).toEqual({
      lastMinuteDays: '',
      lastMinutePct: '',
      earlyBirdDays: '',
      earlyBirdPct: '',
    });

    expect(parseBookingTimeForm(draft)).toEqual({
      ok: true,
      values: {
        lastMinuteDays: null,
        lastMinuteBps: null,
        earlyBirdDays: null,
        earlyBirdBps: null,
      },
    });
  });

  it('uses the same validation messages as the backend', () => {
    expect(
      checkBookingTime({
        lastMinuteDays: 3,
        lastMinuteBps: null,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([{ field: 'lastMinuteBps', message: 'Set both the days and the percentage' }]);

    expect(
      checkBookingTime({
        lastMinuteDays: 0,
        lastMinuteBps: null,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([{ field: 'lastMinuteBps', message: 'Set both the days and the percentage' }]);

    expect(
      checkBookingTime({
        lastMinuteDays: 31,
        lastMinuteBps: -1500,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([{ field: 'lastMinuteDays', message: 'Last-minute days must be between 0 and 30' }]);

    expect(
      checkBookingTime({
        lastMinuteDays: null,
        lastMinuteBps: null,
        earlyBirdDays: 0,
        earlyBirdBps: -1000,
      }),
    ).toEqual([{ field: 'earlyBirdDays', message: 'Early-bird days must be between 1 and 365' }]);

    expect(
      checkBookingTime({
        lastMinuteDays: 3,
        lastMinuteBps: 0,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([{ field: 'lastMinuteBps', message: "The change can't be 0%" }]);

    expect(
      checkBookingTime({
        lastMinuteDays: 3,
        lastMinuteBps: -9001,
        earlyBirdDays: null,
        earlyBirdBps: null,
      }),
    ).toEqual([
      { field: 'lastMinuteBps', message: 'Price change must be between -90% and +300%' },
    ]);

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
  });
});

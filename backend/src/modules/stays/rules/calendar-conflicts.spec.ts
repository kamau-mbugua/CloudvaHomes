import { describe, expect, it } from 'vitest';
import {
  conflictStep,
  formatConflictRange,
  formatConflictSms,
  isEchoConflict,
} from './calendar-conflicts.js';

describe('calendar-conflicts rules', () => {
  it('1. conflictStep covers clear, keep, and flag outcomes', () => {
    expect(
      conflictStep({ previousBookingId: null, datesChanged: false, foundBookingId: null }),
    ).toBe('clear');
    expect(
      conflictStep({ previousBookingId: 'b-1', datesChanged: false, foundBookingId: null }),
    ).toBe('clear');

    // Same stay, unchanged dates -> keep (preserves dismissal, no new alert).
    expect(
      conflictStep({ previousBookingId: 'b-1', datesChanged: false, foundBookingId: 'b-1' }),
    ).toBe('keep');

    // First conflict -> flag.
    expect(
      conflictStep({ previousBookingId: null, datesChanged: false, foundBookingId: 'b-1' }),
    ).toBe('flag');

    // Same stay with changed dates -> flag (re-alerts, clears dismissal).
    expect(
      conflictStep({ previousBookingId: 'b-1', datesChanged: true, foundBookingId: 'b-1' }),
    ).toBe('flag');

    // Different stay with unchanged dates -> flag.
    expect(
      conflictStep({ previousBookingId: 'b-1', datesChanged: false, foundBookingId: 'b-2' }),
    ).toBe('flag');
  });

  it('2. formatConflictSms produces exact GSM-7 text and cleans non-GSM names', () => {
    expect(
      formatConflictSms({
        orgName: 'Kilimani Stays',
        listingTitle: 'Sunlit Studio',
        channel: 'AIRBNB',
        checkIn: '2027-01-12',
        checkOut: '2027-01-15',
        bookingCode: 'B00042',
      }),
    ).toBe(
      'Kilimani Stays: possible double booking at Sunlit Studio. Airbnb has 12 Jan-15 Jan, overlapping booking B00042. Check it in KodiHQ.',
    );

    // Smart quotes, non-GSM accents, en-dash, emoji cleaned via toGsm7Plain.
    expect(
      formatConflictSms({
        orgName: 'Kōdi “Nairobi”',
        listingTitle: 'Diani – Villa 🌴',
        channel: 'BOOKING_COM',
        checkIn: '2027-02-01',
        checkOut: '2027-02-04',
        bookingCode: 'B00099',
      }),
    ).toBe(
      'Kodi "Nairobi": possible double booking at Diani - Villa. Booking.com has 1 Feb-4 Feb, overlapping booking B00099. Check it in KodiHQ.',
    );
  });

  it('detects echo conflicts and formats in-app ranges', () => {
    const stay = { checkIn: '2027-01-10', checkOut: '2027-01-15' };
    // Exact same dates or completely inside -> echo (skip SMS).
    expect(isEchoConflict({ checkIn: '2027-01-10', checkOut: '2027-01-15' }, stay)).toBe(true);
    expect(isEchoConflict({ checkIn: '2027-01-11', checkOut: '2027-01-14' }, stay)).toBe(true);
    // Partial overlap or wider -> not an echo (send SMS).
    expect(isEchoConflict({ checkIn: '2027-01-12', checkOut: '2027-01-16' }, stay)).toBe(false);
    expect(isEchoConflict({ checkIn: '2027-01-09', checkOut: '2027-01-12' }, stay)).toBe(false);
    expect(isEchoConflict({ checkIn: '2027-01-09', checkOut: '2027-01-16' }, stay)).toBe(false);

    expect(formatConflictRange('2027-01-12', '2027-01-15')).toBe('12 Jan–15 Jan');
  });
});

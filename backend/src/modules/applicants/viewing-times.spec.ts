import { describe, expect, it } from 'vitest';
import { isGsm7 } from '../tenant-portal/broadcast-rules.js';
import {
  computeBookableTimes,
  enquiryOtpSmsText,
  formatViewingTimeNairobi,
  nairobiInstant,
  parseStaffViewingTime,
  validateViewingSlots,
  viewingBookedSmsText,
  viewingCancelledSmsText,
  viewingStaffSmsText,
} from './viewing-times.js';

describe('viewing-times helper (phase 15, slice 2)', () => {
  it('steps inside a window and omits a viewing that would run past endTime', () => {
    // Now = Mon 2026-12-07 06:00 Nairobi (03:00Z).
    // Slot on Tue 2026-12-08 (weekday = 2), 10:00 to 11:15 with 30-min steps:
    // 10:00-10:30 and 10:30-11:00 fit; 11:00-11:30 runs past 11:15 so it is left out.
    const now = nairobiInstant('2026-12-07', 6 * 60);
    const times = computeBookableTimes(
      [{ weekday: 2, startTime: '10:00', endTime: '11:15', slotMinutes: 30, capacity: 1 }],
      [],
      now,
    );
    const firstDay = times.filter((t) => t < nairobiInstant('2026-12-10', 0));
    expect(firstDay.map((t) => formatViewingTimeNairobi(t))).toEqual([
      'Tue 8 Dec, 10:00',
      'Tue 8 Dec, 10:30',
    ]);
  });

  it('enforces the 2-hour minimum lead time and 14-day maximum horizon', () => {
    // Now = Tue 2026-12-08 09:00 Nairobi -> min is Tue 11:00 Nairobi, max is Tue 2026-12-22 09:00 Nairobi.
    const now = nairobiInstant('2026-12-08', 9 * 60);
    const times = computeBookableTimes(
      [{ weekday: 2, startTime: '08:00', endTime: '12:00', slotMinutes: 60, capacity: 1 }],
      [],
      now,
    );
    const labels = times.map((t) => formatViewingTimeNairobi(t));
    // On Tue 8 Dec: 08:00, 09:00, 10:00 are < 11:00 (< 2h ahead); 11:00 is exactly +2h so included!
    expect(labels).toContain('Tue 8 Dec, 11:00');
    expect(labels).not.toContain('Tue 8 Dec, 10:00');
    // Next week Tue 15 Dec: all 4 included.
    expect(labels).toContain('Tue 15 Dec, 08:00');
    expect(labels).toContain('Tue 15 Dec, 11:00');
    // Tue 22 Dec (+14d): 08:00 and 09:00 are <= +14d (09:00), 10:00 is > +14d so excluded!
    expect(labels).toContain('Tue 22 Dec, 08:00');
    expect(labels).toContain('Tue 22 Dec, 09:00');
    expect(labels).not.toContain('Tue 22 Dec, 10:00');
  });

  it('excludes slots whose booked count reaches capacity, while keeping partially filled slots', () => {
    const now = nairobiInstant('2026-12-07', 8 * 60);
    const t10 = nairobiInstant('2026-12-08', 10 * 60);
    const t11 = nairobiInstant('2026-12-08', 11 * 60);
    const times = computeBookableTimes(
      [{ weekday: 2, startTime: '10:00', endTime: '12:00', slotMinutes: 60, capacity: 2 }],
      // t10 has 2 booked (full), t11 has 1 booked (1 space left).
      [t10, t10, t11],
      now,
    ).filter((t) => t < nairobiInstant('2026-12-10', 0));

    expect(times.map((t) => t.toISOString())).toEqual([t11.toISOString()]);
  });

  it('evaluates weekdays in Africa/Nairobi across the UTC date line (01:00 Nairobi = previous UTC day)', () => {
    // Now = Mon 2026-12-07 20:00 Nairobi (17:00Z).
    // Slot on Tue (weekday = 2) 01:00-02:00 Nairobi.
    // Tue 2026-12-08 01:00 Nairobi is 2026-12-07T22:00:00.000Z (Monday in UTC, Tuesday in Nairobi!).
    const now = nairobiInstant('2026-12-07', 20 * 60);
    const times = computeBookableTimes(
      [{ weekday: 2, startTime: '01:00', endTime: '02:00', slotMinutes: 60, capacity: 1 }],
      [],
      now,
    );
    expect(times[0]!.toISOString()).toBe('2026-12-07T22:00:00.000Z');
    expect(formatViewingTimeNairobi(times[0]!)).toBe('Tue 8 Dec, 01:00');
  });

  it('validates weekly slot overlaps, end-before-start, and staff half-hour alignment', () => {
    expect(() =>
      validateViewingSlots([
        { weekday: 3, startTime: '14:00', endTime: '12:00', slotMinutes: 30, capacity: 1 },
      ]),
    ).toThrow('Some fields are invalid');

    expect(() =>
      validateViewingSlots([
        { weekday: 3, startTime: '09:00', endTime: '11:00', slotMinutes: 30, capacity: 1 },
        { weekday: 3, startTime: '10:30', endTime: '12:00', slotMinutes: 30, capacity: 1 },
      ]),
    ).toThrow('Some fields are invalid');

    const now = new Date('2026-12-07T08:00:00.000Z');
    expect(parseStaffViewingTime('2026-12-07T09:30:00.000Z', now).toISOString()).toBe(
      '2026-12-07T09:30:00.000Z',
    );
    expect(() => parseStaffViewingTime('2026-12-07T09:15:00.000Z', now)).toThrow(
      'Some fields are invalid',
    );
  });

  it('produces strictly GSM-7 characters across all four SMS builders (even with unicode punctuation in inputs)', () => {
    const startsAt = nairobiInstant('2026-12-09', 10 * 60 + 30);

    const otpSms = enquiryOtpSmsText('Amani’s Homes — Kilimani', '482910', 10);
    const bookedSms = viewingBookedSmsText({
      businessName: 'Amani’s Homes',
      vacancyTitle: 'Unit B2 — “Garden” Flat',
      startsAt,
      contactPhone: '+254712345678',
    });
    const staffSms = viewingStaffSmsText({
      businessName: 'Amani’s Homes',
      vacancyTitle: 'Unit B2 · Garden Flat',
      propertyName: 'Sunrise — Courts',
      unitNumber: 'B2',
      startsAt,
      firstName: 'Wanjiku',
      applicantPhone: '+254722111222',
    });
    const cancelledWithReason = viewingCancelledSmsText({
      businessName: 'Amani’s Homes',
      startsAt,
      reason: 'Caretaker delayed — burst pipe…',
      contactPhone: '+254712345678',
    });
    const cancelledNoReason = viewingCancelledSmsText({
      businessName: 'Amani Homes',
      startsAt,
      reason: null,
      contactPhone: '+254712345678',
    });

    for (const msg of [otpSms, bookedSms, staffSms, cancelledWithReason, cancelledNoReason]) {
      expect(isGsm7(msg)).toBe(true);
      expect(msg).not.toMatch(/[—–‘’“”…·]/);
    }

    expect(otpSms).toBe("Your Amani's Homes - Kilimani code is 482910. It expires in 10 minutes.");
    expect(bookedSms).toBe(
      'Amani\'s Homes: your viewing of Unit B2 - "Garden" Flat is on Wed 9 Dec, 10:30. To change it, call +254712345678.',
    );
    expect(cancelledNoReason).toBe(
      'Amani Homes: your viewing on Wed 9 Dec, 10:30 has been cancelled. Call +254712345678 to rebook.',
    );
  });
});

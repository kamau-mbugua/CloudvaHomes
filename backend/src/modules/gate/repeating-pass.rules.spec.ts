import { describe, expect, it } from 'vitest';
import {
  formatMinute,
  formatRepeatDays,
  formatRepeatSchedule,
  nairobiNowParts,
  passState,
  repeatingGateVerdict,
  validatePassDates,
  validateRepeatSchedule,
  visitorPassSmsText,
} from './gate.rules.js';

describe('repeating pass rules', () => {
  describe('nairobiNowParts (UTC+3 all year)', () => {
    it('computes Nairobi date, ISO weekday, and minute across UTC and Nairobi midnight', () => {
      // 2026-12-06 is Sunday (ISO 7); 20:59 UTC = 23:59 Nairobi Sunday
      expect(nairobiNowParts(new Date('2026-12-06T20:59:00Z'))).toEqual({
        today: '2026-12-06',
        weekday: 7,
        minuteOfDay: 23 * 60 + 59,
      });

      // 21:00 UTC Sunday = 00:00 Nairobi Monday (ISO 1)
      expect(nairobiNowParts(new Date('2026-12-06T21:00:00Z'))).toEqual({
        today: '2026-12-07',
        weekday: 1,
        minuteOfDay: 0,
      });

      // 23:59 UTC Monday = 02:59 Nairobi Tuesday (ISO 2)
      expect(nairobiNowParts(new Date('2026-12-07T23:59:00Z'))).toEqual({
        today: '2026-12-08',
        weekday: 2,
        minuteOfDay: 2 * 60 + 59,
      });

      // 00:00 UTC Tuesday = 03:00 Nairobi Tuesday (ISO 2)
      expect(nairobiNowParts(new Date('2026-12-08T00:00:00Z'))).toEqual({
        today: '2026-12-08',
        weekday: 2,
        minuteOfDay: 3 * 60,
      });
    });
  });

  describe('repeatingGateVerdict & passState', () => {
    // 2026-12-07 Mon .. 2026-12-13 Sun
    const base = {
      kind: 'REPEATING' as const,
      status: 'ACTIVE' as const,
      validFrom: '2026-12-07',
      validTo: '2026-12-31',
      entriesUsed: 10, // lifetime count > maxEntries, must NOT limit repeating pass
      maxEntries: 2,
      repeatDays: [1, 2, 3, 4, 5],
      windowStartMinute: 7 * 60, // 07:00
      windowEndMinute: 18 * 60, // 18:00
    };

    it('checks every day of the week 1..7', () => {
      for (let day = 1; day <= 7; day++) {
        // 2026-12-07 is Mon (1), ..., 2026-12-13 is Sun (7)
        const dateStr = `2026-12-${String(6 + day).padStart(2, '0')}`;
        const moment = new Date(`${dateStr}T10:00:00+03:00`);
        const expected = day <= 5 ? 'VALID' : 'NOT_TODAY';
        expect(repeatingGateVerdict(base, moment, 0)).toBe(expected);
      }
    });

    it('enforces half-open window [start, end) at exact minute edges and midnight 24:00', () => {
      // 1 min before start (06:59) -> OUTSIDE_HOURS
      expect(repeatingGateVerdict(base, new Date('2026-12-07T06:59:00+03:00'), 0)).toBe(
        'OUTSIDE_HOURS',
      );
      // at start (07:00) -> VALID
      expect(repeatingGateVerdict(base, new Date('2026-12-07T07:00:00+03:00'), 0)).toBe('VALID');
      // 1 min before end (17:59) -> VALID
      expect(repeatingGateVerdict(base, new Date('2026-12-07T17:59:00+03:00'), 0)).toBe('VALID');
      // at end (18:00) -> OUTSIDE_HOURS
      expect(repeatingGateVerdict(base, new Date('2026-12-07T18:00:00+03:00'), 0)).toBe(
        'OUTSIDE_HOURS',
      );

      // Midnight end (24:00 = 1440) allows 23:59
      const latePass = { ...base, windowStartMinute: 23 * 60, windowEndMinute: 1440 };
      expect(repeatingGateVerdict(latePass, new Date('2026-12-07T23:59:00+03:00'), 0)).toBe(
        'VALID',
      );
      expect(repeatingGateVerdict(latePass, new Date('2026-12-07T22:59:00+03:00'), 0)).toBe(
        'OUTSIDE_HOURS',
      );
    });

    it('checks today entries against maxEntries and never marks repeating passState as USED_UP', () => {
      const moment = new Date('2026-12-07T10:00:00+03:00');
      expect(repeatingGateVerdict(base, moment, 0)).toBe('VALID');
      expect(repeatingGateVerdict(base, moment, 1)).toBe('VALID');
      expect(repeatingGateVerdict(base, moment, 2)).toBe('USED_UP');
      // Lifetime entriesUsed (10) >= maxEntries (2), but passState stays VALID
      expect(passState(base, '2026-12-07')).toBe('VALID');
    });

    it('enforces verdict precedence order', () => {
      const sundayOutside = new Date('2026-12-13T05:00:00+03:00');
      const beforeStart = new Date('2026-12-06T05:00:00+03:00');
      const afterEnd = new Date('2027-01-01T05:00:00+03:00');

      // CANCELLED wins over EXPIRED, NOT_YET, NOT_TODAY, OUTSIDE_HOURS, USED_UP
      expect(repeatingGateVerdict({ ...base, status: 'CANCELLED' }, afterEnd, 99)).toBe(
        'CANCELLED',
      );
      expect(repeatingGateVerdict({ ...base, status: 'CANCELLED' }, sundayOutside, 99)).toBe(
        'CANCELLED',
      );

      // EXPIRED wins over NOT_TODAY / OUTSIDE_HOURS / USED_UP
      expect(repeatingGateVerdict(base, afterEnd, 99)).toBe('EXPIRED');

      // NOT_YET wins over NOT_TODAY / OUTSIDE_HOURS / USED_UP
      expect(repeatingGateVerdict(base, beforeStart, 99)).toBe('NOT_YET');

      // NOT_TODAY wins over OUTSIDE_HOURS and USED_UP
      expect(repeatingGateVerdict(base, sundayOutside, 99)).toBe('NOT_TODAY');

      // OUTSIDE_HOURS wins over USED_UP
      expect(repeatingGateVerdict(base, new Date('2026-12-07T06:00:00+03:00'), 99)).toBe(
        'OUTSIDE_HOURS',
      );
    });
  });

  describe('create validation: schedule & dates', () => {
    it('validates repeat days, times, midnight 24:00, and 30-minute minimum', () => {
      expect(validateRepeatSchedule({ days: [5, 1, 3], from: '07:00', to: '18:00' })).toEqual({
        ok: true,
        days: [1, 3, 5],
        windowStartMinute: 420,
        windowEndMinute: 1080,
      });

      // Midnight end allowed
      expect(validateRepeatSchedule({ days: [1], from: '23:30', to: '24:00' })).toEqual({
        ok: true,
        days: [1],
        windowStartMinute: 1410,
        windowEndMinute: 1440,
      });

      // Empty days
      expect(validateRepeatSchedule({ days: [], from: '07:00', to: '18:00' })).toMatchObject({
        ok: false,
        field: 'repeat.days',
      });
      // Out of range days
      expect(validateRepeatSchedule({ days: [0, 1], from: '07:00', to: '18:00' })).toMatchObject({
        ok: false,
        field: 'repeat.days',
      });
      expect(validateRepeatSchedule({ days: [8], from: '07:00', to: '18:00' })).toMatchObject({
        ok: false,
        field: 'repeat.days',
      });
      // Duplicate days
      expect(validateRepeatSchedule({ days: [1, 1], from: '07:00', to: '18:00' })).toMatchObject({
        ok: false,
        field: 'repeat.days',
      });
      // Bad from / 24:00 not allowed on from
      expect(validateRepeatSchedule({ days: [1], from: '24:00', to: '24:00' })).toMatchObject({
        ok: false,
        field: 'repeat.from',
      });
      expect(validateRepeatSchedule({ days: [1], from: '7:00', to: '18:00' })).toMatchObject({
        ok: false,
        field: 'repeat.from',
      });
      // Crosses midnight / to <= from
      expect(validateRepeatSchedule({ days: [1], from: '22:00', to: '06:00' })).toMatchObject({
        ok: false,
        field: 'repeat.to',
      });
      expect(validateRepeatSchedule({ days: [1], from: '10:00', to: '10:00' })).toMatchObject({
        ok: false,
        field: 'repeat.to',
      });
      // Less than 30 minutes
      expect(validateRepeatSchedule({ days: [1], from: '10:00', to: '10:29' })).toMatchObject({
        ok: false,
        field: 'repeat.to',
      });
      expect(validateRepeatSchedule({ days: [1], from: '10:00', to: '10:30' }).ok).toBe(true);
    });

    it('allows 90-day span for repeating passes and keeps 7-day span for one-off passes', () => {
      const today = '2026-12-06';
      // 90 days after 2026-12-06 is 2027-03-06
      expect(validatePassDates(today, '2027-03-06', today, 'REPEATING')).toBeNull();
      // 91 days -> error
      expect(validatePassDates(today, '2027-03-07', today, 'REPEATING')?.field).toBe('validTo');
      // One-off still max 7 days
      expect(validatePassDates(today, '2026-12-13', today, 'ONE_OFF')).toBeNull();
      expect(validatePassDates(today, '2026-12-14', today, 'ONE_OFF')?.field).toBe('validTo');
    });
  });

  describe('schedule formatting & repeating SMS', () => {
    it('formats day ranges, single days, every day, and 24:00 cleanly', () => {
      expect(formatRepeatDays([1, 2, 3, 4, 5])).toBe('Mon–Fri');
      expect(formatRepeatDays([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
      expect(formatRepeatDays([1, 3, 5])).toBe('Mon, Wed, Fri');
      expect(formatRepeatDays([1, 2, 6, 7])).toBe('Mon, Tue, Sat, Sun');
      expect(formatMinute(1440)).toBe('24:00');
      expect(formatRepeatSchedule([1, 2, 3, 4, 5], 420, 1080)).toBe('Mon–Fri, 07:00–18:00');
    });

    it('builds repeating SMS within 160 chars for short and long property names, never undefined', () => {
      const shortSms = visitorPassSmsText({
        residentFirstName: 'Amina',
        propertyName: 'Sunrise Court',
        validFrom: '2026-12-06',
        validTo: '2027-03-05',
        code: '042918',
        link: 'https://go.kodihq.co.ke/ab12cd',
        organizationName: 'Acme Homes',
        repeat: { days: [1, 2, 3, 4, 5], windowStartMinute: 420, windowEndMinute: 1080 },
      });
      expect(shortSms).toContain('Mon–Fri 07:00–18:00 until 5 Mar');
      expect(shortSms).toContain('042918');
      expect(shortSms).not.toContain('undefined');
      expect(shortSms.length).toBeLessThanOrEqual(160);

      const longSms = visitorPassSmsText({
        residentFirstName: 'Bartholomew',
        propertyName: 'The Grand Kilimani Executive Residences & Suites Phase IV',
        validFrom: '2026-12-06',
        validTo: '2027-03-05',
        code: '991204',
        link: 'https://go.kodihq.co.ke/xy98zt',
        organizationName: 'Prime Property Managers Ltd',
        repeat: { days: [1, 2, 3, 4, 5], windowStartMinute: 420, windowEndMinute: 1080 },
      });
      expect(longSms).toContain('991204');
      expect(longSms).not.toContain('undefined');
      expect(longSms.length).toBeLessThanOrEqual(160);
    });
  });
});

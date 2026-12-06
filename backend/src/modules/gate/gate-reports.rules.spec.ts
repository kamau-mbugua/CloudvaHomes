import { describe, expect, it } from 'vitest';
import {
  buildDailyReport,
  dailyReportToCsv,
  eachDayInRange,
  gateLogFilename,
  gateLogToCsv,
  insideAtToCsv,
  nairobiDayOf,
  parseIsoDateTimeWithZone,
  validateReportDateRange,
  walkInResidentLabel,
} from './gate-reports.rules.js';

describe('gate report rules', () => {
  describe('Nairobi day bucketing, timezone parsing, and 92-day range check (test 2)', () => {
    it('buckets events near midnight UTC and Nairobi into the right Nairobi day', () => {
      // 20:59:59 UTC = 23:59:59 Nairobi (same day)
      expect(nairobiDayOf(new Date('2026-12-06T20:59:59Z'))).toBe('2026-12-06');
      // 21:00:00 UTC = 00:00:00 Nairobi (next day)
      expect(nairobiDayOf(new Date('2026-12-06T21:00:00Z'))).toBe('2026-12-07');
      // 23:59:59 UTC = 02:59:59 Nairobi (next day)
      expect(nairobiDayOf(new Date('2026-12-06T23:59:59Z'))).toBe('2026-12-07');
      // 00:00:00 UTC = 03:00:00 Nairobi (same day)
      expect(nairobiDayOf(new Date('2026-12-07T00:00:00Z'))).toBe('2026-12-07');
    });

    it('enforces 92 inclusive days and to >= from', () => {
      // 2026-01-01 to 2026-04-02 = 31 + 28 + 31 + 2 = 92 days inclusive
      expect(validateReportDateRange('2026-01-01', '2026-04-02')).toBeNull();
      // 93 days inclusive -> error
      expect(validateReportDateRange('2026-01-01', '2026-04-03')?.field).toBe('to');
      // to before from -> error
      expect(validateReportDateRange('2026-03-10', '2026-03-09')?.field).toBe('to');
      // single day -> ok
      expect(validateReportDateRange('2026-03-10', '2026-03-10')).toBeNull();
    });

    it('requires explicit timezone offset or Z on ISO date-time strings', () => {
      expect(parseIsoDateTimeWithZone('2026-12-06T14:00:00+03:00')).toBeInstanceOf(Date);
      expect(parseIsoDateTimeWithZone('2026-12-06T11:00:00Z')).toBeInstanceOf(Date);
      expect(parseIsoDateTimeWithZone('2026-12-06T14:00:00')).toBeNull();
      expect(parseIsoDateTimeWithZone('2026-02-30T14:00:00+03:00')).toBeNull();
      expect(parseIsoDateTimeWithZone('not-a-date')).toBeNull();
    });

    it('aggregates daily counts with zeros for empty days and totals', () => {
      const days = eachDayInRange('2026-12-05', '2026-12-06');
      const props = [{ id: 'p1', code: 'SUN', name: 'Sunrise' }];
      const { rows, totals } = buildDailyReport(
        days,
        props,
        [
          {
            propertyId: 'p1',
            kind: 'ENTRY',
            at: new Date('2026-12-05T21:05:00Z'), // 00:05 Nairobi on Dec 6!
            passKind: 'ONE_OFF',
            walkInId: null,
          },
          {
            propertyId: 'p1',
            kind: 'ENTRY',
            at: new Date('2026-12-06T08:00:00+03:00'),
            passKind: 'REPEATING',
            walkInId: null,
          },
          {
            propertyId: 'p1',
            kind: 'ENTRY',
            at: new Date('2026-12-06T09:00:00+03:00'),
            passKind: null,
            walkInId: 'w1',
          },
          {
            propertyId: 'p1',
            kind: 'EXIT',
            at: new Date('2026-12-06T10:00:00+03:00'),
            passKind: null,
            walkInId: 'w1',
          },
        ],
        [
          {
            propertyId: 'p1',
            status: 'APPROVED',
            createdAt: new Date('2026-12-06T08:55:00+03:00'),
          },
          {
            propertyId: 'p1',
            status: 'GUARD_REFUSED',
            createdAt: new Date('2026-12-06T09:30:00+03:00'),
          },
        ],
      );

      expect(rows[0]).toMatchObject({ date: '2026-12-05', entriesTotal: 0, exits: 0 });
      expect(rows[1]).toMatchObject({
        date: '2026-12-06',
        entriesTotal: 3,
        entriesOneOff: 1,
        entriesRepeating: 1,
        entriesWalkIn: 1,
        exits: 1,
        walkInsRecorded: 2,
        walkInsRefused: 1,
      });
      expect(totals).toEqual({
        entriesTotal: 3,
        entriesOneOff: 1,
        entriesRepeating: 1,
        entriesWalkIn: 1,
        exits: 1,
        walkInsRecorded: 2,
        walkInsRefused: 1,
      });
    });
  });

  describe('CSV formatting, formula-injection guard, and resident labels (test 3)', () => {
    it('guards formula-like names, keeps phones/plates as text, and leaves empty cells blank', () => {
      const csv = gateLogToCsv([
        {
          at: new Date('2026-12-06T10:15:00+03:00'),
          kind: 'ENTRY',
          visitorName: '=cmd|"/C calc"!A0',
          visitorPhone: '+254712345678',
          plate: 'KDA 123A',
          propertyName: 'Sunrise Court',
          unitNumber: 'A1',
          source: 'ONE_OFF_PASS',
          residentName: 'Amina Hassan',
          recordedByName: 'Gate Guard',
        },
        {
          at: new Date('2026-12-06T11:00:00+03:00'),
          kind: 'EXIT',
          visitorName: 'Plain Guest',
          visitorPhone: null,
          plate: null,
          propertyName: 'Sunrise Court',
          unitNumber: 'A1',
          source: 'WALK_IN',
          residentName: '',
          recordedByName: 'Gate Guard',
        },
      ]);

      expect(csv.startsWith('\uFEFF')).toBe(true);
      const lines = csv
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(lines[0]).toBe(
        'Date and time (Nairobi),Event,Visitor,Phone,Plate,Property,Unit,Source,Resident or decider,Recorded by',
      );
      // Formula-like name prefixed with apostrophe and quoted because of inner quotes
      expect(lines[1]).toContain(`"'=cmd|""/C calc""!A0"`);
      // Phone starting with '+' is guarded as text
      expect(lines[1]).toContain(`'+254712345678`);
      expect(lines[1]).toContain(',KDA 123A,');
      // Empty phone, plate, and resident produce empty cells
      expect(lines[2]).toBe(
        '2026-12-06 11:00:00,Exit,Plain Guest,,,Sunrise Court,A1,Walk-in,,Gate Guard',
      );
    });

    it('formats inside-at CSV, daily CSV, filenames, and walk-in resident labels', () => {
      const insideCsv = insideAtToCsv([
        {
          entryId: 'e1',
          enteredAt: new Date('2026-12-06T09:00:00+03:00'),
          leftAt: null,
          visitorName: '=SUM(A1)',
          visitorPhone: null,
          plate: null,
          unitNumber: 'B2',
          source: 'REPEATING_PASS',
          residentName: 'David Ochieng',
          recordedByName: 'Guard One',
        },
      ]);
      expect(insideCsv).toContain("'=SUM(A1)");
      expect(insideCsv).toContain('2026-12-06 09:00:00,,');

      const dailyCsv = dailyReportToCsv([], {
        entriesTotal: 0,
        entriesOneOff: 0,
        entriesRepeating: 0,
        entriesWalkIn: 0,
        exits: 0,
        walkInsRecorded: 0,
        walkInsRefused: 0,
      });
      expect(dailyCsv).toContain('Total,,0,0,0,0,0,0,0');

      expect(gateLogFilename('2026-12-01', '2026-12-06')).toBe(
        'gate-log-2026-12-01-to-2026-12-06.csv',
      );
      expect(gateLogFilename('2026-12-01', '2026-12-06', 'SUN-01')).toBe(
        'gate-log-sun-01-2026-12-01-to-2026-12-06.csv',
      );

      expect(
        walkInResidentLabel({
          status: 'APPROVED',
          decidedByTenant: { firstName: 'Amina', lastName: 'Hassan' },
        }),
      ).toBe('Amina Hassan');
      expect(walkInResidentLabel({ status: 'GUARD_ADMITTED', decidedByTenant: null })).toBe(
        'Guard',
      );
      expect(walkInResidentLabel({ status: 'GUARD_REFUSED', decidedByTenant: null })).toBe('Guard');
      expect(walkInResidentLabel({ status: 'PENDING', decidedByTenant: null })).toBe('');
    });
  });
});

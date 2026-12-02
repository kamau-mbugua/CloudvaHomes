import { describe, expect, it } from 'vitest';
import {
  apportionLevy,
  instalmentDates,
  levyLineDescription,
  splitInstalments,
} from './levy-math.js';

describe('levy-math', () => {
  describe('splitInstalments', () => {
    it('returns [share] for a single instalment', () => {
      expect(splitInstalments(100_000n, 1)).toEqual([100_000n]);
      expect(splitInstalments(0n, 1)).toEqual([0n]);
    });

    it('puts the remainder on instalment 1 and sums to share across 2..24 instalments', () => {
      // 100_000 / 3 = 33_333 rem 1 -> [33_334, 33_333, 33_333]
      expect(splitInstalments(100_000n, 3)).toEqual([33_334n, 33_333n, 33_333n]);

      // 100_004 / 6 = 16_667 rem 2 -> [16_669, 16_667, ...]
      const six = splitInstalments(100_004n, 6);
      expect(six[0]).toBe(16_669n);
      expect(six.slice(1)).toEqual([16_667n, 16_667n, 16_667n, 16_667n, 16_667n]);
      expect(six.reduce((s, x) => s + x, 0n)).toBe(100_004n);

      // 24 instalments with remainder 23
      const twentyFour = splitInstalments(2_423n, 24);
      expect(twentyFour).toHaveLength(24);
      expect(twentyFour[0]).toBe(123n);
      expect(twentyFour[23]).toBe(100n);
      expect(twentyFour.reduce((s, x) => s + x, 0n)).toBe(2_423n);

      // Small share (< n cents): all on instalment 1, 0n on later instalments
      const tiny = splitInstalments(2n, 4);
      expect(tiny).toEqual([2n, 0n, 0n, 0n]);
    });

    it('rejects out-of-range instalment counts and negative shares', () => {
      expect(() => splitInstalments(10_000n, 0)).toThrow(RangeError);
      expect(() => splitInstalments(10_000n, 25)).toThrow(RangeError);
      expect(() => splitInstalments(-1n, 2)).toThrow(RangeError);
    });
  });

  describe('instalmentDates', () => {
    it('returns [firstIssueOn] for 1 instalment', () => {
      expect(instalmentDates('2026-10-31', 1)).toEqual(['2026-10-31']);
    });

    it('advances monthly across year-end and caps repeat days at the 28th', () => {
      expect(instalmentDates('2026-11-15', 4)).toEqual([
        '2026-11-15',
        '2026-12-15',
        '2027-01-15',
        '2027-02-15',
      ]);

      // Starts on the 31st -> instalment 1 is 31st, subsequent ones fall on the 28th
      expect(instalmentDates('2026-12-31', 4)).toEqual([
        '2026-12-31',
        '2027-01-28',
        '2027-02-28',
        '2027-03-28',
      ]);

      // Starts on the 30th -> subsequent months fall on the 28th
      expect(instalmentDates('2026-01-30', 3)).toEqual(['2026-01-30', '2026-02-28', '2026-03-28']);
    });
  });

  describe('levyLineDescription', () => {
    it('omits instalment suffix for 1-instalment levies and formats k of n otherwise', () => {
      expect(levyLineDescription('Roof Replacement', 1, 1)).toBe('Roof Replacement');
      expect(levyLineDescription('Roof Replacement', 1, 3)).toBe(
        'Roof Replacement — instalment 1 of 3',
      );
      expect(levyLineDescription('Roof Replacement', 3, 3)).toBe(
        'Roof Replacement — instalment 3 of 3',
      );
    });
  });

  describe('apportionLevy', () => {
    const units = [
      {
        id: 'u1',
        number: 'E1',
        sizeSqft: 2000,
        unitTypeId: '3br',
        unitTypeName: '3 Bedroom',
        hasCurrentOwner: true,
        ownerQuotaBps: 4000,
      },
      {
        id: 'u2',
        number: 'E2',
        sizeSqft: 1500,
        unitTypeId: '3br',
        unitTypeName: '3 Bedroom',
        hasCurrentOwner: true,
        ownerQuotaBps: 3000,
      },
      {
        id: 'u3',
        number: 'E3',
        sizeSqft: 1100,
        unitTypeId: '2br',
        unitTypeName: '2 Bedroom',
        hasCurrentOwner: true,
        ownerQuotaBps: 2000,
      },
      {
        id: 'u4',
        number: 'E4',
        sizeSqft: 800,
        unitTypeId: '2br',
        unitTypeName: '2 Bedroom',
        hasCurrentOwner: true,
        ownerQuotaBps: 1000,
      },
    ];

    it('splits an uneven total across all 4 bases and 3 instalments with zero cent drift', () => {
      for (const basis of ['QUOTA', 'FLOOR_AREA', 'EQUAL'] as const) {
        const res = apportionLevy({
          basis,
          total: 100_003n,
          instalments: 3,
          firstIssueOn: '2026-06-10',
          units,
        });
        expect(res.ok).toBe(true);
        if (!res.ok) continue;
        expect(res.total).toBe(100_003n);
        expect(res.rows.reduce((s, r) => s + r.share, 0n)).toBe(100_003n);
        for (const r of res.rows) {
          expect(r.instalments).toHaveLength(3);
          expect(r.instalments.reduce((s, x) => s + x, 0n)).toBe(r.share);
          expect(r.instalments[1]).toBe(r.instalments[2]);
          expect(r.instalments[0]! >= r.instalments[1]!).toBe(true);
        }
        expect(res.instalmentTotals.reduce((s, x) => s + x, 0n)).toBe(100_003n);
      }

      const byType = apportionLevy({
        basis: 'UNIT_TYPE',
        unitTypeAmounts: { '3br': 50_001n, '2br': 30_002n },
        instalments: 3,
        firstIssueOn: '2026-06-10',
        units,
      });
      expect(byType.ok).toBe(true);
      if (byType.ok) {
        // 2 * 50_001 + 2 * 30_002 = 160_006
        expect(byType.total).toBe(160_006n);
        expect(byType.rows.reduce((s, r) => s + r.share, 0n)).toBe(160_006n);
        expect(byType.instalmentTotals.reduce((s, x) => s + x, 0n)).toBe(160_006n);
      }
    });
  });
});

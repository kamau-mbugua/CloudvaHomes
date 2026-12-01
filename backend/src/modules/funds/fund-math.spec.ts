import { waterfall, type WaterfallLine } from '../agency/agency-math.js';
import {
  apportionBudget,
  budgetStartPeriod,
  effectiveUnitAmount,
  isScheduledPeriod,
  nextPeriod,
  type ApportionUnit,
} from './fund-math.js';

const units: ApportionUnit[] = [
  {
    id: 'u1',
    number: 'E1',
    sizeSqft: 2000,
    unitTypeId: 'type-3br',
    hasCurrentOwner: true,
    ownerQuotaBps: 4000,
  },
  {
    id: 'u2',
    number: 'E2',
    sizeSqft: 1500,
    unitTypeId: 'type-3br',
    hasCurrentOwner: true,
    ownerQuotaBps: 3000,
  },
  {
    id: 'u3',
    number: 'E3',
    sizeSqft: 1000,
    unitTypeId: 'type-2br',
    hasCurrentOwner: true,
    ownerQuotaBps: 2000,
  },
  {
    id: 'u4',
    number: 'E4',
    sizeSqft: 500,
    unitTypeId: 'type-2br',
    hasCurrentOwner: true,
    ownerQuotaBps: 1000,
  },
];

describe('apportionBudget', () => {
  it('splits by QUOTA with largest-remainder rounding so rows sum to periodTotal', () => {
    // Yearly 100,000n cents -> monthly periodTotal = (100000 * 1 + 6) / 12 = 8,333n cents.
    // Shares 40/30/20/10% of 8,333n:
    // E1: 3333.2 -> floor 3333, rem 2000
    // E2: 2499.9 -> floor 2499, rem 9000 (+1 -> 2500)
    // E3: 1666.6 -> floor 1666, rem 6000 (+1 -> 1667)
    // E4:  833.3 -> floor  833, rem 3000
    // Sum = 3333 + 2500 + 1667 + 833 = 8333n!
    const res = apportionBudget({
      basis: 'QUOTA',
      everyMonths: 1,
      yearlyAmount: 100_000n,
      units,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.periodTotal).toBe(8_333n);
    expect(res.rows.map((r) => [r.unitNumber, r.amount])).toEqual([
      ['E1', 3_333n],
      ['E2', 2_500n],
      ['E3', 1_667n],
      ['E4', 833n],
    ]);
    expect(res.rows.reduce((s, r) => s + r.amount, 0n)).toBe(res.periodTotal);
  });

  it('scales QUOTA shares proportionally when owner quotas do not add up to 100%', () => {
    // Quotas: 200 bps (2%) + 300 bps (3%) = 500 bps total -> scaled to 40% and 60%.
    const twoUnits: ApportionUnit[] = [
      { ...units[0]!, ownerQuotaBps: 200 },
      { ...units[1]!, ownerQuotaBps: 300 },
    ];
    const res = apportionBudget({
      basis: 'QUOTA',
      everyMonths: 1,
      yearlyAmount: 120_000n, // 10,000n / month
      units: twoUnits,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.periodTotal).toBe(10_000n);
    expect(res.rows.map((r) => [r.unitNumber, r.shareBps, r.amount])).toEqual([
      ['E1', 4000, 4_000n],
      ['E2', 6000, 6_000n],
    ]);
  });

  it('rejects QUOTA when a unit has no owner or missing quota, naming the offending units', () => {
    const missing = apportionBudget({
      basis: 'QUOTA',
      everyMonths: 1,
      yearlyAmount: 120_000n,
      units: [
        units[0]!,
        { ...units[1]!, hasCurrentOwner: false, ownerQuotaBps: null },
        { ...units[2]!, ownerQuotaBps: null },
      ],
    });
    expect(missing).toMatchObject({
      ok: false,
      field: 'basis',
      missingUnits: ['E2', 'E3'],
    });
    if (!missing.ok) {
      expect(missing.message).toContain('E2');
      expect(missing.message).toContain('E3');
    }
  });

  it('splits by FLOOR_AREA and rejects units missing sizeSqft', () => {
    // Floor areas 2000, 1500, 1000, 500 = 5000 sqft total.
    // Quarterly (everyMonths = 3) of 100,004n yearly -> periodTotal = (100004 * 3 + 6) / 12 = 25,001n.
    const ok = apportionBudget({
      basis: 'FLOOR_AREA',
      everyMonths: 3,
      yearlyAmount: 100_004n,
      units,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.periodTotal).toBe(25_001n);
      expect(ok.rows.reduce((s, r) => s + r.amount, 0n)).toBe(25_001n);
    }

    const bad = apportionBudget({
      basis: 'FLOOR_AREA',
      everyMonths: 1,
      yearlyAmount: 120_000n,
      units: [units[0]!, { ...units[3]!, sizeSqft: null }],
    });
    expect(bad).toMatchObject({ ok: false, field: 'basis', missingUnits: ['E4'] });
  });

  it('splits EQUAL across active units and breaks ties deterministically by unit order', () => {
    // 100n monthly across 3 units -> 34n, 33n, 33n.
    const res = apportionBudget({
      basis: 'EQUAL',
      everyMonths: 1,
      yearlyAmount: 1_200n,
      units: units.slice(0, 3),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.rows.map((r) => r.amount)).toEqual([34n, 33n, 33n]);

    // 1_204n yearly -> monthly periodTotal = 100n; 1_210n yearly -> (1210 + 6)/12 = 101n -> 34n, 34n, 33n
    const uneven = apportionBudget({
      basis: 'EQUAL',
      everyMonths: 1,
      yearlyAmount: 1_210n,
      units: units.slice(0, 3),
    });
    expect(uneven.ok).toBe(true);
    if (uneven.ok) {
      expect(uneven.periodTotal).toBe(101n);
      expect(uneven.rows.map((r) => [r.unitNumber, r.amount])).toEqual([
        ['E1', 34n],
        ['E2', 34n],
        ['E3', 33n],
      ]);
    }
  });

  it('computes UNIT_TYPE per-unit amounts and derives the yearly budget total', () => {
    const monthly = apportionBudget({
      basis: 'UNIT_TYPE',
      everyMonths: 1,
      unitTypeAmounts: { 'type-3br': 800_000n, 'type-2br': 500_000n },
      units,
    });
    expect(monthly.ok).toBe(true);
    if (monthly.ok) {
      expect(monthly.periodTotal).toBe(2_600_000n); // 2 * 800k + 2 * 500k
      expect(monthly.yearlyAmount).toBe(31_200_000n); // * 12
    }

    const quarterly = apportionBudget({
      basis: 'UNIT_TYPE',
      everyMonths: 3,
      unitTypeAmounts: { 'type-3br': 800_000n, 'type-2br': 500_000n },
      units,
    });
    expect(quarterly.ok).toBe(true);
    if (quarterly.ok) {
      expect(quarterly.periodTotal).toBe(2_600_000n);
      expect(quarterly.yearlyAmount).toBe(10_400_000n); // * 4
    }

    const missingType = apportionBudget({
      basis: 'UNIT_TYPE',
      everyMonths: 1,
      unitTypeAmounts: { 'type-3br': 800_000n },
      units,
    });
    expect(missingType).toMatchObject({
      ok: false,
      field: 'unitTypeAmounts',
      missingUnits: ['E3', 'E4'],
    });
  });
});

describe('period & quarterly rules', () => {
  it('computes nextPeriod and budgetStartPeriod across year boundaries', () => {
    expect(nextPeriod('2026-05')).toBe('2026-06');
    expect(nextPeriod('2026-12')).toBe('2027-01');

    // Saving next year's budget in November 2026 -> starts 2027-01
    expect(budgetStartPeriod('2026-11', 2027)).toBe('2027-01');
    // Saving current year's budget in May 2026 -> starts 2026-06
    expect(budgetStartPeriod('2026-05', 2026)).toBe('2026-06');
    // Saving 2026's budget during December 2026 -> no future 2026 months remain
    expect(budgetStartPeriod('2026-12', 2026)).toBeNull();
  });

  it('bills quarterly charges only in January, April, July and October', () => {
    const months = [
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ];
    expect(months.filter((m) => isScheduledPeriod(m, 3))).toEqual([
      '2026-01',
      '2026-04',
      '2026-07',
      '2026-10',
    ]);
    expect(months.every((m) => isScheduledPeriod(m, 1))).toBe(true);
  });

  it('picks the latest fromPeriod <= period within the same year and stops at year end', () => {
    const rows = [
      { unitId: 'u1', fromPeriod: '2026-01', amount: 500_000n },
      { unitId: 'u1', fromPeriod: '2026-06', amount: 650_000n },
    ];
    expect(effectiveUnitAmount(rows, 'u1', '2026-01')).toBe(500_000n);
    expect(effectiveUnitAmount(rows, 'u1', '2026-05')).toBe(500_000n);
    expect(effectiveUnitAmount(rows, 'u1', '2026-06')).toBe(650_000n);
    expect(effectiveUnitAmount(rows, 'u1', '2026-12')).toBe(650_000n);
    // Stops at end of 2026 until 2027 has its own row:
    expect(effectiveUnitAmount(rows, 'u1', '2027-01')).toBeNull();
    // Unit without a row gets nothing:
    expect(effectiveUnitAmount(rows, 'u-new', '2026-07')).toBeNull();
  });
});

describe('waterfall with chargeTypeId', () => {
  it('carries chargeTypeId on portions while keeping exact amounts and reversals', () => {
    const lines: WaterfallLine[] = [
      { kind: 'CHARGE', refundable: false, amount: 10_000n, position: 0, chargeTypeId: 'ct-op' },
      { kind: 'CHARGE', refundable: false, amount: 5_000n, position: 1, chargeTypeId: null },
      { kind: 'CHARGE', refundable: false, amount: 8_000n, position: 2, chargeTypeId: 'ct-sink' },
    ];
    expect(waterfall(lines, 0n, 12_000n)).toEqual([
      { kind: 'CHARGE', refundable: false, amount: 10_000n, chargeTypeId: 'ct-op' },
      { kind: 'CHARGE', refundable: false, amount: 2_000n, chargeTypeId: null },
    ]);
    expect(waterfall(lines, 12_000n, 23_000n)).toEqual([
      { kind: 'CHARGE', refundable: false, amount: 3_000n, chargeTypeId: null },
      { kind: 'CHARGE', refundable: false, amount: 8_000n, chargeTypeId: 'ct-sink' },
    ]);
    // Reversal mirrors negatively:
    expect(waterfall(lines, 23_000n, 0n)).toEqual([
      { kind: 'CHARGE', refundable: false, amount: -10_000n, chargeTypeId: 'ct-op' },
      { kind: 'CHARGE', refundable: false, amount: -5_000n, chargeTypeId: null },
      { kind: 'CHARGE', refundable: false, amount: -8_000n, chargeTypeId: 'ct-sink' },
    ]);
  });
});

/** Pure estate fund budget apportionment and period scheduling rules (BigInt cents). */

export type Basis = 'QUOTA' | 'FLOOR_AREA' | 'EQUAL' | 'UNIT_TYPE';

export interface ApportionUnit {
  id: string;
  number: string;
  sizeSqft: number | null;
  unitTypeId: string | null;
  unitTypeName?: string | null;
  hasCurrentOwner: boolean;
  ownerQuotaBps: number | null;
}

export interface ApportionRow {
  unitId: string;
  unitNumber: string;
  weight: bigint | null;
  shareBps: number | null;
  amount: bigint;
}

export type ApportionResult =
  | {
      ok: true;
      yearlyAmount: bigint;
      periodTotal: bigint;
      everyMonths: 1 | 3;
      rows: ApportionRow[];
    }
  | {
      ok: false;
      field: string;
      message: string;
      missingUnits?: string[];
    };

export interface ApportionInput {
  basis: Basis;
  everyMonths: 1 | 3;
  yearlyAmount?: bigint | null;
  unitTypeAmounts?: Record<string, bigint> | null;
  units: readonly ApportionUnit[];
}

function compareUnits(a: ApportionUnit, b: ApportionUnit): number {
  if (a.number !== b.number) return a.number < b.number ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Splits a yearly budget (or per-unit-type period amounts) across a property's active units for
 * one billing period. Uses exact BigInt arithmetic and the largest-remainder method so the unit
 * amounts always sum to `periodTotal` to the cent.
 */
export function apportionBudget(input: ApportionInput): ApportionResult {
  const { basis, everyMonths } = input;
  if (everyMonths !== 1 && everyMonths !== 3) {
    return { ok: false, field: 'everyMonths', message: 'everyMonths must be 1 or 3.' };
  }
  if (!input.units.length) {
    return {
      ok: false,
      field: 'units',
      message: 'This property has no active units to split a budget across.',
    };
  }

  const ordered = [...input.units].sort(compareUnits);

  if (basis === 'UNIT_TYPE') {
    if (input.yearlyAmount !== undefined && input.yearlyAmount !== null) {
      return {
        ok: false,
        field: 'amount',
        message: 'Do not send a yearly amount when basis is UNIT_TYPE; send unitTypeAmounts.',
      };
    }
    const map = input.unitTypeAmounts;
    if (!map || Object.keys(map).length === 0) {
      return {
        ok: false,
        field: 'unitTypeAmounts',
        message: 'Enter a per-period amount for each unit type on this property.',
      };
    }
    const untyped = ordered.filter((u) => !u.unitTypeId).map((u) => u.number);
    if (untyped.length > 0) {
      return {
        ok: false,
        field: 'unitTypeAmounts',
        message: `Every active unit needs a unit type: missing on ${untyped.join(', ')}.`,
        missingUnits: untyped,
      };
    }
    const missingAmount = ordered
      .filter((u) => {
        const v = map[u.unitTypeId!];
        return v === undefined || v <= 0n;
      })
      .map((u) => u.number);
    if (missingAmount.length > 0) {
      return {
        ok: false,
        field: 'unitTypeAmounts',
        message: `Missing or zero unit-type amount for units: ${missingAmount.join(', ')}.`,
        missingUnits: missingAmount,
      };
    }

    const rows: ApportionRow[] = ordered.map((u) => ({
      unitId: u.id,
      unitNumber: u.number,
      weight: null,
      shareBps: null,
      amount: map[u.unitTypeId!]!,
    }));
    const periodTotal = rows.reduce((s, r) => s + r.amount, 0n);
    const periodsPerYear = BigInt(12 / everyMonths);
    return {
      ok: true,
      yearlyAmount: periodTotal * periodsPerYear,
      periodTotal,
      everyMonths,
      rows,
    };
  }

  if (input.unitTypeAmounts !== undefined && input.unitTypeAmounts !== null) {
    return {
      ok: false,
      field: 'unitTypeAmounts',
      message: 'unitTypeAmounts is only valid when basis is UNIT_TYPE.',
    };
  }
  const yearlyAmount = input.yearlyAmount;
  if (yearlyAmount === undefined || yearlyAmount === null || yearlyAmount <= 0n) {
    return {
      ok: false,
      field: 'amount',
      message: 'Budget amount must be greater than zero.',
    };
  }

  let weights: bigint[];
  if (basis === 'QUOTA') {
    const missing = ordered
      .filter((u) => !u.hasCurrentOwner || !u.ownerQuotaBps || u.ownerQuotaBps <= 0)
      .map((u) => u.number);
    if (missing.length > 0) {
      return {
        ok: false,
        field: 'basis',
        message: `Every active unit needs a current owner with a share (quota): missing on ${missing.join(', ')}.`,
        missingUnits: missing,
      };
    }
    weights = ordered.map((u) => BigInt(u.ownerQuotaBps!));
  } else if (basis === 'FLOOR_AREA') {
    const missing = ordered.filter((u) => !u.sizeSqft || u.sizeSqft <= 0).map((u) => u.number);
    if (missing.length > 0) {
      return {
        ok: false,
        field: 'basis',
        message: `Every active unit needs a floor area (sizeSqft): missing on ${missing.join(', ')}.`,
        missingUnits: missing,
      };
    }
    weights = ordered.map((u) => BigInt(u.sizeSqft!));
  } else {
    weights = ordered.map(() => 1n);
  }

  // Round half-up: (yearlyAmount * everyMonths) / 12
  const periodTotal = (yearlyAmount * BigInt(everyMonths) + 6n) / 12n;
  const totalWeight = weights.reduce((s, w) => s + w, 0n);

  const floors = weights.map((w) => (periodTotal * w) / totalWeight);
  const remainders = weights.map((w) => (periodTotal * w) % totalWeight);
  const leftover = Number(periodTotal - floors.reduce((s, f) => s + f, 0n));

  const indices = ordered.map((_, idx) => idx);
  indices.sort((a, b) => {
    const ra = remainders[a]!;
    const rb = remainders[b]!;
    if (rb !== ra) return rb > ra ? 1 : -1;
    const wa = weights[a]!;
    const wb = weights[b]!;
    if (wb !== wa) return wb > wa ? 1 : -1;
    return a - b;
  });

  const amounts = [...floors];
  for (let i = 0; i < leftover; i++) {
    const idx = indices[i]!;
    amounts[idx] = amounts[idx]! + 1n;
  }

  const rows: ApportionRow[] = ordered.map((u, idx) => {
    const w = weights[idx]!;
    const shareBps = Number((w * 10000n + totalWeight / 2n) / totalWeight);
    return {
      unitId: u.id,
      unitNumber: u.number,
      weight: basis === 'EQUAL' ? null : w,
      shareBps,
      amount: amounts[idx]!,
    };
  });

  return {
    ok: true,
    yearlyAmount,
    periodTotal,
    everyMonths,
    rows,
  };
}

/** "2026-12" -> "2027-01" */
export function nextPeriod(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  if (month === 12) return `${year + 1}-01`;
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

/**
 * The period from which a saved budget's per-unit amounts take effect: the later of next month
 * and January of the budget year. Returns null if the budget year has no future months left
 * (for example, saving 2026's budget during December 2026).
 */
export function budgetStartPeriod(todayPeriod: string, budgetYear: number): string | null {
  const next = nextPeriod(todayPeriod);
  const jan = `${budgetYear}-01`;
  const dec = `${budgetYear}-12`;
  const start = next > jan ? next : jan;
  return start <= dec ? start : null;
}

/** Monthly charges bill every month; quarterly charges bill in Jan, Apr, Jul and Oct. */
export function isScheduledPeriod(period: string, everyMonths: number): boolean {
  if (everyMonths === 1) return true;
  if (everyMonths === 3) {
    const month = Number(period.slice(5, 7));
    return month === 1 || month === 4 || month === 7 || month === 10;
  }
  return false;
}

/**
 * Picks a unit's effective per-period amount for `period`: the latest `ChargeUnitAmount` row in
 * the same calendar year as `period` with `fromPeriod <= period`. Returns null if the unit has
 * no row for that year up to `period` (for example, a unit added after the budget was saved, or
 * a new year with no budget yet).
 */
export function effectiveUnitAmount(
  rows: readonly { unitId: string; fromPeriod: string; amount: bigint }[],
  unitId: string,
  period: string,
): bigint | null {
  const yearPrefix = period.slice(0, 4);
  let best: { fromPeriod: string; amount: bigint } | null = null;
  for (const r of rows) {
    if (r.unitId !== unitId) continue;
    if (r.fromPeriod.slice(0, 4) !== yearPrefix) continue;
    if (r.fromPeriod > period) continue;
    if (!best || r.fromPeriod > best.fromPeriod) {
      best = r;
    }
  }
  return best ? best.amount : null;
}

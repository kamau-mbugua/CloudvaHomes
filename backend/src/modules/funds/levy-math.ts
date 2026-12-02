import { addMonths } from '../expenses/schedule.js';
import { apportionBudget, type ApportionUnit, type Basis } from './fund-math.js';

/**
 * Pure special-levy math (phase 16, slice 3):
 * - splits a levy total across active units via `apportionBudget` unchanged;
 * - splits each unit's share into `1..24` monthly instalments with any remainder on instalment 1;
 * - computes monthly instalment dates with the repeat day capped at 28.
 */

export interface LevyUnitSplitRow {
  unitId: string;
  unitNumber: string;
  weight: bigint | null;
  shareBps: number | null;
  share: bigint;
  instalments: bigint[];
}

export type LevySplitResult =
  | {
      ok: true;
      total: bigint;
      dates: string[];
      instalmentTotals: bigint[];
      rows: LevyUnitSplitRow[];
    }
  | {
      ok: false;
      field: string;
      message: string;
      missingUnits?: string[];
    };

/**
 * Splits a unit's share across `instalments` (1..24): `floor(share / n)` on each, with the
 * remainder `share % n` added to the first instalment so the parts sum to `share` to the cent.
 */
export function splitInstalments(share: bigint, instalments: number): bigint[] {
  if (!Number.isInteger(instalments) || instalments < 1 || instalments > 24) {
    throw new RangeError(`instalments must be an integer between 1 and 24, got ${instalments}`);
  }
  if (share < 0n) {
    throw new RangeError(`share cannot be negative: ${share}`);
  }
  const n = BigInt(instalments);
  const base = share / n;
  const rem = share % n;
  const out: bigint[] = [base + rem];
  for (let i = 1; i < instalments; i++) {
    out.push(base);
  }
  return out;
}

/**
 * Instalment 1 is issued on `firstIssueOn`; each later instalment is one month after the one
 * before, on the same day of the month capped at 28 (reusing `addMonths`).
 */
export function instalmentDates(firstIssueOn: string, instalments: number): string[] {
  if (!Number.isInteger(instalments) || instalments < 1 || instalments > 24) {
    throw new RangeError(`instalments must be an integer between 1 and 24, got ${instalments}`);
  }
  const day = Math.min(Number(firstIssueOn.slice(8, 10)), 28);
  const dates: string[] = [firstIssueOn];
  for (let i = 1; i < instalments; i++) {
    dates.push(addMonths(firstIssueOn, i, day));
  }
  return dates;
}

/** Invoice line text: "{name}" for a single payment, "{name} — instalment k of n" otherwise. */
export function levyLineDescription(
  levyName: string,
  instalmentNumber: number,
  totalInstalments: number,
): string {
  if (totalInstalments === 1) return levyName;
  return `${levyName} — instalment ${instalmentNumber} of ${totalInstalments}`;
}

export function apportionLevy(input: {
  basis: Basis;
  total?: bigint | null;
  unitTypeAmounts?: Record<string, bigint> | null;
  instalments: number;
  firstIssueOn: string;
  units: readonly ApportionUnit[];
}): LevySplitResult {
  if (!Number.isInteger(input.instalments) || input.instalments < 1 || input.instalments > 24) {
    return {
      ok: false,
      field: 'instalments',
      message: 'Instalments must be between 1 and 24.',
    };
  }

  // Reuse `apportionBudget` unchanged: with `everyMonths = 1` and `yearlyAmount = total * 12n`,
  // `periodTotal` equals `total` to the cent (and for UNIT_TYPE, `periodTotal` is the sum of
  // each active unit's type amount).
  const apportioned = apportionBudget({
    basis: input.basis,
    everyMonths: 1,
    yearlyAmount:
      input.total !== undefined && input.total !== null ? input.total * 12n : input.total,
    unitTypeAmounts: input.unitTypeAmounts,
    units: input.units,
  });

  if (!apportioned.ok) {
    const field = apportioned.field === 'amount' ? 'total' : apportioned.field;
    const message =
      apportioned.field === 'amount'
        ? apportioned.message
            .replace('yearly amount', 'total')
            .replace('Budget amount', 'Levy total')
        : apportioned.message;
    return {
      ok: false,
      field,
      message,
      ...(apportioned.missingUnits ? { missingUnits: apportioned.missingUnits } : {}),
    };
  }

  const dates = instalmentDates(input.firstIssueOn, input.instalments);
  const rows: LevyUnitSplitRow[] = apportioned.rows.map((r) => ({
    unitId: r.unitId,
    unitNumber: r.unitNumber,
    weight: r.weight,
    shareBps: r.shareBps,
    share: r.amount,
    instalments: splitInstalments(r.amount, input.instalments),
  }));

  const instalmentTotals: bigint[] = Array.from({ length: input.instalments }, (_, idx) =>
    rows.reduce((sum, r) => sum + r.instalments[idx]!, 0n),
  );

  return {
    ok: true,
    total: apportioned.periodTotal,
    dates,
    instalmentTotals,
    rows,
  };
}

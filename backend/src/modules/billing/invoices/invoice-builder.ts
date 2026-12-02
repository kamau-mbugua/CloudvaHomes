import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly } from '../../../common/dates/date-only.js';
import { effectiveUnitAmount, isScheduledPeriod } from '../../funds/fund-math.js';
import { rentForPeriod } from '../../portfolio/tenancies/rent-changes.js';
import type { LineKind, TenancyKind } from '../../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import {
  billingDate,
  fromMilli,
  meteredAmount,
  moveInAmount,
  todayInNairobi,
  toMilli,
} from '../billing-math.js';
import {
  chargeAppliesToTenancy,
  isDatedOnOrBeforeStart,
  shouldIncludeRentLine,
} from './owner-billing.js';

export interface DraftLine {
  kind: LineKind;
  description: string;
  quantity: string; // exact 3-dp decimal
  unitAmount: bigint;
  amount: bigint;
  refundable?: boolean;
  chargeTypeId?: string;
  moveInChargeId?: string;
  meterReadingId?: string;
  chargeEntryId?: string;
}

export interface MonthlyDraft {
  lines: DraftLine[];
  missingReadings: { meterId: string; serialNo: string; chargeName: string }[];
}

export interface BillableTenancy {
  id: string;
  unitId: string;
  kind?: TenancyKind;
  rentAmount: bigint;
  unit: { propertyId: string };
  /** Start date: meter readings on or before this day belong to the previous tenant or owner. */
  startDate?: Date;
  /** Scheduled, not-yet-applied rent changes (phase 13). */
  rentChanges?: { effectivePeriod: string; newRent: bigint }[];
  /** Move-out date and billing day: a month billed after move-out is rent in lieu only. */
  endDate?: Date | null;
  billingDay?: number;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-10" → "October 2026" */
export function periodLabel(period: string): string {
  const [y, m] = period.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

const one = (
  kind: LineKind,
  description: string,
  amount: bigint,
  extra: Partial<DraftLine> = {},
): DraftLine => ({
  kind,
  description,
  quantity: '1.000',
  unitAmount: amount,
  amount,
  ...extra,
});

/**
 * Works out what an invoice should contain. Reads only — the run, the preview and move-in
 * all use it, and only the issuer writes. Pass the transaction when the result will be
 * issued, so the inputs read are the ones locked.
 */
@Injectable()
export class InvoiceBuilder {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Rent plus every active charge of the property that applies to the unit: fixed amounts,
   * this month's variable entry, and this month's meter reading. Inputs already on an
   * invoice are skipped; meters without a reading are reported, not guessed.
   */
  async monthly(
    t: BillableTenancy,
    period: string,
    client: Db | Tx = this.db,
  ): Promise<MonthlyDraft> {
    const kind: TenancyKind = t.kind ?? 'OCCUPANCY';
    const label = periodLabel(period);
    const rent = rentForPeriod(t.rentAmount, t.rentChanges ?? [], period);
    // Billed after the tenant moved out: short notice (phase 14), so rent in lieu and nothing
    // else (no service charges or meter readings for a unit they've left).
    if (
      kind === 'OCCUPANCY' &&
      t.endDate &&
      t.billingDay &&
      billingDate(period, t.billingDay) > t.endDate
    ) {
      return {
        lines: [one('RENT', `Rent in lieu of notice — ${label}`, rent)],
        missingReadings: [],
      };
    }

    let unitHasOccupant = true;
    if (kind === 'OWNERSHIP') {
      const billDay = billingDate(period, t.billingDay ?? 1);
      const occupying = await client.tenancy.count({
        where: {
          unitId: t.unitId,
          kind: 'OCCUPANCY',
          status: { in: ['ACTIVE', 'NOTICE'] },
          startDate: { lte: billDay },
          OR: [{ endDate: null }, { endDate: { gte: billDay } }],
        },
      });
      unitHasOccupant = occupying > 0;
    }

    const chargeLines: DraftLine[] = [];
    const missingReadings: MonthlyDraft['missingReadings'] = [];
    const startDay = t.startDate ? formatDateOnly(t.startDate) : null;
    const periodYear = Number(period.slice(0, 4));

    const charges = await client.chargeType.findMany({
      where: { propertyId: t.unit.propertyId, status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      include: {
        levy: { select: { id: true } },
        budgets: { select: { id: true, year: true, everyMonths: true } },
        unitAmounts: {
          where: {
            unitId: t.unitId,
            fromPeriod: { gte: `${periodYear}-01`, lte: period },
          },
          select: { unitId: true, fromPeriod: true, amount: true },
        },
        entries: { where: { unitId: t.unitId, period, invoiceId: null } },
        meters: {
          where: { unitId: t.unitId, status: 'ACTIVE' },
          include: { readings: { where: { period, invoiceId: null } } },
        },
      },
    });
    for (const c of charges) {
      if (c.levy) continue;
      if (c.unitIds.length && !c.unitIds.includes(t.unitId)) continue;
      if (!chargeAppliesToTenancy(c.billTo, kind, unitHasOccupant)) continue;

      const isBudgetDriven = c.budgets.length > 0 || (c.kind === 'FIXED' && c.amount === null);
      if (isBudgetDriven) {
        if (c.kind !== 'FIXED') continue;
        // Budget-driven charges reuse one ChargeType across years: use the frequency of the
        // budget for this period's year (and bill nothing in a year without a budget).
        const yearBudget = c.budgets.find((b) => b.year === periodYear);
        if (!yearBudget) continue;
        if (!isScheduledPeriod(period, yearBudget.everyMonths)) continue;
        const unitAmt = effectiveUnitAmount(c.unitAmounts, t.unitId, period);
        if (unitAmt === null || unitAmt <= 0n) continue;
        chargeLines.push(one('CHARGE', `${c.name} — ${label}`, unitAmt, { chargeTypeId: c.id }));
        continue;
      }

      if (!isScheduledPeriod(period, c.everyMonths)) continue;

      if (c.kind === 'FIXED' && c.amount !== null) {
        chargeLines.push(one('CHARGE', `${c.name} — ${label}`, c.amount, { chargeTypeId: c.id }));
      } else if (c.kind === 'VARIABLE') {
        const e = c.entries[0];
        // An entry is the amount for the period, with no date of its own: whoever is billed
        // for the period pays it (no start-day cut-off, unlike meter readings).
        if (e) {
          chargeLines.push(
            one('CHARGE', `${c.name} — ${label}`, e.amount, {
              chargeTypeId: c.id,
              chargeEntryId: e.id,
            }),
          );
        }
      } else if (c.kind === 'METERED') {
        for (const m of c.meters) {
          const r = m.readings[0];
          if (!r) {
            // Already billed this month (locked) is not "missing"; only an absent reading is.
            const billed = await client.meterReading.count({ where: { meterId: m.id, period } });
            if (!billed)
              missingReadings.push({ meterId: m.id, serialNo: m.serialNo, chargeName: c.name });
            continue;
          }
          // A reading taken on or before this tenancy's start day belongs to the previous
          // occupant or previous owner (including a same-day changeover): don't bill it here.
          if (isDatedOnOrBeforeStart(todayInNairobi(r.readAt), startDay)) {
            continue;
          }
          const used = toMilli(r.current.toFixed(3)) - toMilli(r.previous.toFixed(3));
          const rate = c.unitRate ?? 0n;
          const unit = c.unitLabel ? ` ${c.unitLabel}` : '';
          // Plain "to", not an arrow: the PDF's built-in font has no arrow glyph.
          chargeLines.push({
            kind: 'CHARGE',
            description: `${c.name} — ${label} (${r.previous.toFixed(3)} to ${r.current.toFixed(3)}${unit})`,
            quantity: fromMilli(used),
            unitAmount: rate,
            amount: meteredAmount(used, rate),
            chargeTypeId: c.id,
            meterReadingId: r.id,
          });
        }
      }
    }
    const lines: DraftLine[] = shouldIncludeRentLine(kind, rent, chargeLines.length)
      ? [one('RENT', `Rent — ${label}`, rent), ...chargeLines]
      : chargeLines;
    return { lines, missingReadings };
  }

  /** The property's active move-in charges for a rent. Empty when it has none. */
  async moveIn(propertyId: string, rent: bigint, client: Db | Tx = this.db): Promise<DraftLine[]> {
    const charges = await client.moveInCharge.findMany({
      where: { propertyId, status: 'ACTIVE' },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    return charges.map((c) =>
      c.rentMonths
        ? {
            kind: 'MOVE_IN' as const,
            description: `${c.name} (${c.rentMonths} × monthly rent)`,
            quantity: `${c.rentMonths}.000`,
            unitAmount: rent,
            amount: moveInAmount(c, rent),
            refundable: c.refundable,
            moveInChargeId: c.id,
          }
        : one('MOVE_IN', c.name, moveInAmount(c, rent), {
            refundable: c.refundable,
            moveInChargeId: c.id,
          }),
    );
  }
}

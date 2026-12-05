import { Inject, Injectable } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toCsv } from '../../common/http/csv.js';
import { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { orgContext } from '../auth/decorators.js';
import { addDays, isDueForRun, periodOf, todayInNairobi } from '../billing/billing-math.js';
import {
  allowedPropertyIds,
  propertyScope,
  tenancyScope,
  unitScope,
} from '../portfolio/property-scope.js';
import {
  isOverdue,
  overdueWhere,
  readResponseTargets,
  type ResponseHours,
} from '../maintenance/sla.js';
import { summarizePendingApprovals } from '../approvals/approval-rules.math.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { addDaysIso } from '../applicants/application-rules.js';
import {
  ageBucket,
  BUCKETS,
  type Bucket,
  buildActionItems,
  isoDay,
  lastMonths,
  monthBounds,
  mriDue,
  mriDueDate,
  ratio,
  rentShare,
} from './report-math.js';
import {
  computeAverage,
  computeMedian,
  computeVacancyFunnelAndSources,
  countDaysVacant,
  isVacancyOpenInPeriod,
  mergeSourceCounts,
  spanDaysBetween,
  sumFunnels,
  vacancyDaysOpenInReport,
  vacancyDaysToLet,
} from './vacancy-report-math.js';

const CATEGORIES = [
  'REPAIRS',
  'UTILITIES',
  'SECURITY',
  'CLEANING',
  'SALARIES',
  'TAXES',
  'INSURANCE',
  'MANAGEMENT',
  'OTHER',
] as const;
const ZERO_BUCKETS = (): Record<Bucket, bigint> => ({
  current: 0n,
  d1_30: 0n,
  d31_60: 0n,
  d61_90: 0n,
  d90plus: 0n,
});

/**
 * Read-only figures. Raw SQL is not org-scoped by the extension, so every query here filters
 * by orgId and — for property-limited staff — by property explicitly (`scope`).
 * Money basis: invoiced by issue date; collected = money applied to invoices, by the date it
 * was received (reversals subtract on theirs); expenses by date incurred, voided ones excluded.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalsService,
  ) {}

  private org() {
    return orgContext().orgId;
  }

  private async loadResponseHours(): Promise<ResponseHours> {
    const org = await this.db.organization.findUnique({
      where: { id: this.org() },
      select: { settings: true },
    });
    return readResponseTargets(org?.settings).hours;
  }

  /** `AND <col> = ANY(...)` for property-limited callers, and for an optional property filter. */
  private scope(column: Prisma.Sql, propertyId?: string): Prisma.Sql {
    const ids = allowedPropertyIds();
    const parts: Prisma.Sql[] = [];
    if (ids) parts.push(Prisma.sql`AND ${column} = ANY(${[...ids]}::uuid[])`);
    if (propertyId) parts.push(Prisma.sql`AND ${column} = ${propertyId}::uuid`);
    return parts.length ? Prisma.join(parts, ' ') : Prisma.empty;
  }

  private async properties(propertyId?: string) {
    const rows = await this.db.property.findMany({
      where: { AND: [propertyScope(), propertyId ? { id: propertyId } : {}] },
      select: { id: true, code: true, name: true },
      orderBy: { name: 'asc' },
    });
    if (propertyId && !rows.length) throw AppError.notFound('Property');
    return rows;
  }

  // ── Monthly series (dashboard trend) ──

  private async invoicedByMonth(from: Date, to: Date, propertyId?: string) {
    const rows = await this.db.$queryRaw<{ m: string; v: bigint }[]>`
      SELECT to_char(i."issueDate", 'YYYY-MM') AS m, sum(i."total")::bigint AS v
        FROM "invoices" i
       WHERE i."orgId" = ${this.org()}::uuid AND i."status" <> 'VOID'
         AND i."issueDate" BETWEEN ${from} AND ${to} ${this.scope(Prisma.sql`i."propertyId"`, propertyId)}
       GROUP BY 1`;
    return new Map(rows.map((r) => [r.m, BigInt(r.v)]));
  }

  private async collectedByMonth(from: Date, to: Date, propertyId?: string) {
    const rows = await this.db.$queryRaw<{ m: string; v: bigint }[]>`
      SELECT to_char(p."receivedAt", 'YYYY-MM') AS m, sum(a."amount")::bigint AS v
        FROM "payment_allocations" a
        JOIN "payments" p ON p."id" = a."paymentId"
        JOIN "invoices" i ON i."id" = a."invoiceId"
       WHERE a."orgId" = ${this.org()}::uuid
         AND p."receivedAt" BETWEEN ${from} AND ${to} ${this.scope(Prisma.sql`i."propertyId"`, propertyId)}
       GROUP BY 1`;
    return new Map(rows.map((r) => [r.m, BigInt(r.v)]));
  }

  private async expensesByMonth(from: Date, to: Date, propertyId?: string) {
    const rows = await this.db.$queryRaw<{ m: string; v: bigint }[]>`
      SELECT to_char(e."incurredOn", 'YYYY-MM') AS m, sum(e."amount")::bigint AS v
        FROM "expenses" e
       WHERE e."orgId" = ${this.org()}::uuid AND e."voidedAt" IS NULL
         AND e."incurredOn" BETWEEN ${from} AND ${to} ${this.scope(Prisma.sql`e."propertyId"`, propertyId)}
       GROUP BY 1`;
    return new Map(rows.map((r) => [r.m, BigInt(r.v)]));
  }

  // ── Today (phase 19: caretaker task list, no money figures) ──

  async today(propertyId?: string) {
    const today = todayInNairobi();
    const period = periodOf(today);
    const day = parseDateOnly(today);
    const props = await this.properties(propertyId);
    const propIds = props.map((p) => p.id);
    const perms = currentContext()?.permissions;
    const now = new Date();
    const priorityRank: Record<string, number> = {
      URGENT: 0,
      HIGH: 1,
      MEDIUM: 2,
      LOW: 3,
    };

    const [unreadMeters, moveIns, moveOuts, openRepairs] = await Promise.all([
      perms?.has('meters:view') && propIds.length
        ? this.db.meter
            .findMany({
              where: {
                AND: [
                  { unit: unitScope() },
                  { unit: { propertyId: { in: propIds }, status: 'ACTIVE' } },
                  { status: 'ACTIVE' },
                  { readings: { none: { period } } },
                ],
              },
              include: {
                unit: {
                  select: {
                    id: true,
                    number: true,
                    property: { select: { id: true, code: true, name: true } },
                  },
                },
                chargeType: { select: { id: true, name: true, unitLabel: true } },
              },
            })
            .then((rows) =>
              rows
                .sort(
                  (a, b) =>
                    a.unit.property.name.localeCompare(b.unit.property.name) ||
                    a.unit.number.localeCompare(b.unit.number, undefined, { numeric: true }) ||
                    a.serialNo.localeCompare(b.serialNo),
                )
                .map((m) => ({
                  id: m.id,
                  serialNo: m.serialNo,
                  unit: { id: m.unit.id, number: m.unit.number },
                  property: m.unit.property,
                  chargeType: m.chargeType,
                })),
            )
        : Promise.resolve([]),
      perms?.has('tenancies:view') && propIds.length
        ? this.db.tenancy
            .findMany({
              where: {
                AND: [
                  tenancyScope(),
                  { unit: { propertyId: { in: propIds } } },
                  { kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
                  { startDate: { gte: addDays(day, -14), lte: addDays(day, 7) } },
                  { inspections: { none: { kind: 'MOVE_IN' } } },
                ],
              },
              include: {
                unit: {
                  select: {
                    id: true,
                    number: true,
                    property: { select: { id: true, code: true, name: true } },
                  },
                },
                tenant: {
                  select: {
                    id: true,
                    code: true,
                    firstName: true,
                    lastName: true,
                    phone: true,
                  },
                },
              },
              orderBy: { startDate: 'asc' },
            })
            .then((rows) =>
              rows.map((t) => ({
                tenancyId: t.id,
                startDate: isoDay(t.startDate),
                unit: { id: t.unit.id, number: t.unit.number },
                property: t.unit.property,
                tenant: t.tenant,
              })),
            )
        : Promise.resolve([]),
      perms?.has('tenancies:view') && propIds.length
        ? this.db.tenancy
            .findMany({
              where: {
                AND: [
                  tenancyScope(),
                  { unit: { propertyId: { in: propIds } } },
                  { kind: 'OCCUPANCY', status: 'NOTICE' },
                  { endDate: { lte: addDays(day, 7) } },
                ],
              },
              include: {
                unit: {
                  select: {
                    id: true,
                    number: true,
                    property: { select: { id: true, code: true, name: true } },
                  },
                },
                tenant: {
                  select: {
                    id: true,
                    code: true,
                    firstName: true,
                    lastName: true,
                    phone: true,
                  },
                },
                inspections: { where: { kind: 'MOVE_OUT' }, select: { id: true } },
              },
              orderBy: { endDate: 'asc' },
            })
            .then((rows) =>
              rows.map((t) => ({
                tenancyId: t.id,
                endDate: t.endDate ? isoDay(t.endDate) : today,
                hasMoveOutInspection: t.inspections.length > 0,
                unit: { id: t.unit.id, number: t.unit.number },
                property: t.unit.property,
                tenant: t.tenant,
              })),
            )
        : Promise.resolve([]),
      perms?.has('maintenance:view') && propIds.length
        ? Promise.all([
            this.loadResponseHours(),
            this.db.maintenanceRequest.findMany({
              where: {
                AND: [
                  { property: propertyScope() },
                  { propertyId: { in: propIds } },
                  { status: { in: ['OPEN', 'IN_PROGRESS'] } },
                ],
              },
              include: {
                property: { select: { id: true, code: true, name: true } },
                unit: { select: { id: true, number: true } },
                vendor: { select: { id: true, name: true, phone: true } },
              },
            }),
          ]).then(([responseHours, rows]) =>
            rows
              .map((r) => ({
                id: r.id,
                number: r.number,
                title: r.title,
                category: r.category,
                priority: r.priority,
                status: r.status,
                overdue: isOverdue(r, now, responseHours),
                unit: r.unit,
                property: r.property,
                vendor: r.vendor,
                createdAt: r.createdAt,
              }))
              .sort(
                (a, b) =>
                  Number(b.overdue) - Number(a.overdue) ||
                  (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9) ||
                  a.createdAt.getTime() - b.createdAt.getTime(),
              ),
          )
        : Promise.resolve([]),
    ]);

    return {
      asOf: today,
      period,
      propertyId: propertyId ?? currentContext()?.activePropertyId ?? null,
      unreadMeters,
      moveIns,
      moveOuts,
      openRepairs,
    };
  }

  // ── Dashboard ──

  async dashboard(period = periodOf(todayInNairobi()), propertyId?: string) {
    const today = todayInNairobi();
    const months = lastMonths(period, 12);
    const from = monthBounds(months[0]!).start;
    const { start, end } = monthBounds(period);
    const [invoiced, collected, expenses] = await Promise.all([
      this.invoicedByMonth(from, end, propertyId),
      this.collectedByMonth(from, end, propertyId),
      this.expensesByMonth(from, end, propertyId),
    ]);
    const paidOnMonth = await this.db.$queryRaw<{ v: bigint | null }[]>`
      SELECT sum(a."amount")::bigint AS v
        FROM "payment_allocations" a JOIN "invoices" i ON i."id" = a."invoiceId"
       WHERE a."orgId" = ${this.org()}::uuid AND i."status" <> 'VOID'
         AND i."issueDate" BETWEEN ${start} AND ${end} ${this.scope(Prisma.sql`i."propertyId"`, propertyId)}`;
    const [arrears, occupancy, pnl] = await Promise.all([
      this.arrears({ propertyId }),
      this.occupancy({ propertyId }),
      this.propertyPnl({ from: period, to: period, propertyId }),
    ]);
    const overdue = arrears.rows
      .map((r) => ({
        tenant: r.tenant,
        overdue: r.total - r.current,
        oldestDueDate: r.oldestDueDate,
      }))
      .filter((r) => r.overdue > 0n)
      .sort((a, b) => (b.overdue > a.overdue ? 1 : b.overdue < a.overdue ? -1 : 0))
      .slice(0, 5);
    const canReconcile = !!currentContext()?.permissions.has('reconciliation:view');
    const inv = invoiced.get(period) ?? 0n;
    const col = collected.get(period) ?? 0n;
    const exp = expenses.get(period) ?? 0n;
    const byProperty = occupancy.rows.map((occ) => {
      const p = pnl.rows.find((r) => r.property.id === occ.property.id);
      return {
        property: occ.property,
        units: occ.units,
        occupied: occ.occupied,
        notice: occ.notice,
        vacant: occ.vacant,
        rate: occ.rate,
        invoiced: p?.invoiced.total ?? 0n,
        collected: p?.collected ?? 0n,
        expenses: p?.expenses.total ?? 0n,
        net: p?.net ?? 0n,
      };
    });
    return {
      period,
      propertyId: propertyId ?? currentContext()?.activePropertyId ?? null,
      invoiced: inv,
      collected: col,
      collectionRate: ratio(paidOnMonth[0]?.v ?? 0n, inv),
      arrears: arrears.totals.total - arrears.totals.current,
      expenses: exp,
      net: col - exp,
      occupancy: occupancy.totals,
      byProperty,
      unmatchedMpesa: canReconcile
        ? await this.db.inboundTransaction.count({ where: { matchStatus: 'UNMATCHED' } })
        : null,
      topOverdue: overdue,
      actions: await this.actionItems(today, propertyId, arrears),
      trend: months.map((m) => ({
        period: m,
        invoiced: invoiced.get(m) ?? 0n,
        collected: collected.get(m) ?? 0n,
        expenses: expenses.get(m) ?? 0n,
      })),
      asOf: today,
    };
  }

  /**
   * The "Needs attention" list. Always about today, whatever month the dashboard shows.
   * Counts the caller may not see (reconciliation, remittances) are left at zero, so they
   * drop out of the list.
   */
  private async actionItems(
    today: string,
    propertyId: string | undefined,
    arrears: Awaited<ReturnType<ReportsService['arrears']>>,
  ) {
    const perms = currentContext()?.permissions;
    const period = periodOf(today);
    const day = parseDateOnly(today);
    const inProperty = propertyId ? { unit: { propertyId } } : {};
    // Same rule as the invoice run (InvoiceRunService.candidates) for occupancy tenancies.
    // Ownership tenancies stay out in slice 1 because an owner with no owner charges gets no invoice.
    const unbilled = await this.db.tenancy.findMany({
      where: {
        AND: [
          tenancyScope(),
          inProperty,
          { kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
          { startDate: { lte: day } },
          { invoices: { none: { period, kind: 'MONTHLY', status: { not: 'VOID' } } } },
        ],
      },
      select: { status: true, billingDay: true, startDate: true, endDate: true },
    });
    // Phase 14: this week's move-outs (or ones not yet recorded), then the following week.
    const moveOuts = await this.db.tenancy.count({
      where: {
        AND: [
          tenancyScope(),
          inProperty,
          { kind: 'OCCUPANCY', status: 'NOTICE' },
          { endDate: { lte: addDays(day, 7) } },
        ],
      },
    });
    const noticeEnding = await this.db.tenancy.count({
      where: {
        AND: [
          tenancyScope(),
          inProperty,
          { kind: 'OCCUPANCY', status: 'NOTICE' },
          { endDate: { gt: addDays(day, 7), lte: addDays(day, 14) } },
        ],
      },
    });
    // Phase 18: maintenance jobs past their response time.
    const lateJobs = perms?.has('maintenance:view')
      ? await this.db.maintenanceRequest.count({
          where: {
            AND: [
              { property: propertyScope() },
              propertyId ? { propertyId } : {},
              overdueWhere(new Date(), await this.loadResponseHours()),
            ],
          },
        })
      : 0;
    // Ended tenancies whose deposit hasn't been refunded or used yet.
    const deposits = perms?.has('tenancies:view')
      ? await this.db.tenancy.aggregate({
          where: {
            AND: [
              tenancyScope(),
              inProperty,
              { kind: 'OCCUPANCY', status: 'ENDED' },
              { depositHeld: { gt: 0n } },
            ],
          },
          _count: { _all: true },
          _sum: { depositHeld: true },
        })
      : null;
    // Phase 14: deposit statements the tenant disputed, waiting for staff.
    const depositDisputes = perms?.has('tenancies:view')
      ? await this.db.depositSettlement.count({
          where: {
            status: 'DISPUTED',
            tenancy: { AND: [tenancyScope(), inProperty, { kind: 'OCCUPANCY' }] },
          },
        })
      : 0;
    const finalBillsOccupancy = perms?.has('tenancies:view')
      ? await this.db.tenancy.count({
          where: {
            AND: [
              tenancyScope(),
              inProperty,
              { kind: 'OCCUPANCY', status: 'ENDED' },
              { endDate: { gte: addDays(day, -60) } },
              { finalBillInvoiceId: null },
              { finalBillSkippedReason: null },
              {
                unit: {
                  meters: {
                    some: {
                      status: 'ACTIVE',
                      chargeType: {
                        status: 'ACTIVE',
                        kind: 'METERED',
                        billTo: { in: ['OCCUPANT', 'OCCUPANT_OR_OWNER'] },
                      },
                    },
                  },
                },
              },
            ],
          },
        })
      : 0;
    const finalBillsOwners = perms?.has('tenancies:view')
      ? await this.db.tenancy
          .findMany({
            where: {
              AND: [
                tenancyScope(),
                inProperty,
                { kind: 'OWNERSHIP', status: 'ENDED' },
                { endDate: { gte: addDays(day, -60) } },
                { finalBillInvoiceId: null },
                { finalBillSkippedReason: null },
                {
                  unit: {
                    meters: {
                      some: {
                        status: 'ACTIVE',
                        chargeType: {
                          status: 'ACTIVE',
                          kind: 'METERED',
                          billTo: { in: ['OWNER', 'OCCUPANT_OR_OWNER'] },
                        },
                      },
                    },
                  },
                },
              ],
            },
            select: {
              endDate: true,
              unit: {
                select: {
                  meters: {
                    where: { status: 'ACTIVE' },
                    select: {
                      chargeType: { select: { status: true, kind: true, billTo: true } },
                    },
                  },
                  tenancies: {
                    where: { kind: 'OCCUPANCY' },
                    select: { status: true, startDate: true, endDate: true },
                  },
                },
              },
            },
          })
          .then(
            (rows) =>
              rows.filter((t) => {
                if (!t.endDate) return false;
                const end = t.endDate;
                const hadOccupant = t.unit.tenancies.some(
                  (occ) =>
                    occ.startDate <= end &&
                    ((occ.status !== 'ENDED' && occ.endDate === null) ||
                      (occ.endDate !== null && occ.endDate >= end)),
                );
                return t.unit.meters.some((m) => {
                  const ct = m.chargeType;
                  if (ct.status !== 'ACTIVE' || ct.kind !== 'METERED') return false;
                  if (ct.billTo === 'OWNER') return true;
                  return ct.billTo === 'OCCUPANT_OR_OWNER' && !hadOccupant;
                });
              }).length,
          )
      : 0;
    const finalBillsPending = finalBillsOccupancy + finalBillsOwners;
    const unmatched = perms?.has('reconciliation:view')
      ? await this.db.inboundTransaction.count({ where: { matchStatus: 'UNMATCHED' } })
      : 0;
    const approvalsPending = summarizePendingApprovals(
      await this.approvals.collectPendingForCaller({ propertyId }),
    );
    const leasesExpiring = perms?.has('tenancies:view')
      ? await this.db.tenancy.count({
          where: {
            AND: [
              tenancyScope(),
              inProperty,
              { kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
              { leaseEndDate: { lte: addDays(day, 60) } },
            ],
          },
        })
      : 0;
    const currentYear = Number(today.slice(0, 4));
    const isDecember = Number(today.slice(5, 7)) === 12;
    const missingBudgetFunds =
      isDecember && perms?.has('charges:view')
        ? await this.db.fund.findMany({
            where: {
              status: 'ACTIVE',
              property: {
                AND: [
                  propertyScope(),
                  propertyId ? { id: propertyId } : {},
                  { status: 'ACTIVE', mode: { in: ['ESTATE', 'SECTIONAL'] } },
                ],
              },
              AND: [
                { budgets: { some: { year: currentYear } } },
                { budgets: { none: { year: currentYear + 1 } } },
              ],
            },
            orderBy: [{ property: { name: 'asc' } }, { name: 'asc' }],
            select: { id: true, propertyId: true },
          })
        : [];
    const overdue = arrears.rows.filter((r) => r.total - r.current > 0n);
    return buildActionItems({
      uninvoicedTenancies: unbilled.filter((t) => isDueForRun(t, today)).length,
      unmatchedInbound: unmatched,
      overdueTenants: overdue.length,
      overdueAmount: arrears.totals.total - arrears.totals.current,
      moveOutsIn7Days: moveOuts,
      noticeEndingIn14Days: noticeEnding,
      finalBillsPending,
      depositRefundsPending: deposits?._count._all ?? 0,
      depositRefundsAmount: deposits?._sum.depositHeld ?? 0n,
      approvalsPending,
      depositDisputes,
      lateJobs,
      leasesExpiringIn60Days: leasesExpiring,
      fundsMissingNextBudget: missingBudgetFunds.length
        ? {
            count: missingBudgetFunds.length,
            propertyId: missingBudgetFunds[0]!.propertyId,
            fundId: missingBudgetFunds[0]!.id,
          }
        : undefined,
    });
  }

  // ── Profit and loss per property ──

  async propertyPnl(q: { from: string; to: string; propertyId?: string }) {
    if (q.from > q.to)
      throw AppError.fieldInvalid('from', 'The first month must be before the last');
    const start = monthBounds(q.from).start;
    const end = monthBounds(q.to).end;
    const props = await this.properties(q.propertyId);
    const [lines, collected, spent] = await Promise.all([
      this.db.$queryRaw<{ p: string; kind: string; v: bigint }[]>`
        SELECT i."propertyId" AS p, l."kind" AS kind, sum(l."amount")::bigint AS v
          FROM "invoice_lines" l JOIN "invoices" i ON i."id" = l."invoiceId"
         WHERE i."orgId" = ${this.org()}::uuid AND i."status" <> 'VOID'
           AND i."issueDate" BETWEEN ${start} AND ${end} ${this.scope(Prisma.sql`i."propertyId"`, q.propertyId)}
         GROUP BY 1, 2`,
      this.db.$queryRaw<{ p: string; v: bigint }[]>`
        SELECT i."propertyId" AS p, sum(a."amount")::bigint AS v
          FROM "payment_allocations" a
          JOIN "payments" pm ON pm."id" = a."paymentId"
          JOIN "invoices" i ON i."id" = a."invoiceId"
         WHERE a."orgId" = ${this.org()}::uuid
           AND pm."receivedAt" BETWEEN ${start} AND ${end} ${this.scope(Prisma.sql`i."propertyId"`, q.propertyId)}
         GROUP BY 1`,
      this.db.$queryRaw<{ p: string; c: string; v: bigint }[]>`
        SELECT e."propertyId" AS p, e."category"::text AS c, sum(e."amount")::bigint AS v
          FROM "expenses" e
         WHERE e."orgId" = ${this.org()}::uuid AND e."voidedAt" IS NULL
           AND e."incurredOn" BETWEEN ${start} AND ${end} ${this.scope(Prisma.sql`e."propertyId"`, q.propertyId)}
         GROUP BY 1, 2`,
    ]);
    const blank = () => ({
      invoiced: { rent: 0n, charges: 0n, moveIn: 0n, other: 0n, total: 0n },
      collected: 0n,
      expenses: Object.fromEntries([...CATEGORIES.map((c) => [c, 0n]), ['total', 0n]]) as Record<
        string,
        bigint
      >,
      net: 0n,
    });
    const byProp = new Map(props.map((p) => [p.id, blank()]));
    const key = {
      RENT: 'rent',
      CHARGE: 'charges',
      MOVE_IN: 'moveIn',
      ADJUSTMENT: 'other',
    } as const;
    for (const l of lines) {
      const r = byProp.get(l.p);
      if (!r) continue;
      const k = key[l.kind as keyof typeof key] ?? 'other';
      r.invoiced[k] += BigInt(l.v);
      r.invoiced.total += BigInt(l.v);
    }
    for (const c of collected) {
      const r = byProp.get(c.p);
      if (r) r.collected += BigInt(c.v);
    }
    for (const e of spent) {
      const r = byProp.get(e.p);
      if (!r) continue;
      r.expenses[e.c] = (r.expenses[e.c] ?? 0n) + BigInt(e.v);
      r.expenses.total = (r.expenses.total ?? 0n) + BigInt(e.v);
    }
    const totals = blank();
    const rows = props.map((p) => {
      const r = byProp.get(p.id)!;
      r.net = r.collected - (r.expenses.total ?? 0n);
      for (const k of Object.keys(totals.invoiced) as (keyof typeof totals.invoiced)[])
        totals.invoiced[k] += r.invoiced[k];
      for (const k of Object.keys(totals.expenses))
        totals.expenses[k] = (totals.expenses[k] ?? 0n) + (r.expenses[k] ?? 0n);
      totals.collected += r.collected;
      totals.net += r.net;
      return { property: p, ...r };
    });
    return { from: q.from, to: q.to, rows, totals };
  }

  // ── Arrears ageing ──

  async arrears(q: { propertyId?: string }) {
    const today = todayInNairobi();
    if (q.propertyId) await this.properties(q.propertyId);
    const ids = allowedPropertyIds();
    const invoices = await this.db.invoice.findMany({
      where: {
        status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
        ...(q.propertyId
          ? { propertyId: q.propertyId }
          : ids
            ? { propertyId: { in: [...ids] } }
            : {}),
      },
      select: {
        tenantId: true,
        dueDate: true,
        total: true,
        amountPaid: true,
        creditedAmount: true,
        tenancy: {
          select: {
            kind: true,
            tenant: {
              select: {
                id: true,
                code: true,
                firstName: true,
                lastName: true,
                phone: true,
                creditBalance: true,
                tenancies: {
                  where: { status: { in: ['ACTIVE', 'NOTICE'] } },
                  select: {
                    kind: true,
                    unit: { select: { number: true, property: { select: { name: true } } } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });
    const byTenant = new Map<
      string,
      {
        tenant: (typeof invoices)[number]['tenancy']['tenant'];
        b: Record<Bucket, bigint>;
        oldest: string;
        isOwner: boolean;
      }
    >();
    for (const i of invoices) {
      const balance = i.total - i.amountPaid - i.creditedAmount;
      if (balance <= 0n) continue;
      const due = formatDateOnly(i.dueDate);
      const row = byTenant.get(i.tenantId) ?? {
        tenant: i.tenancy.tenant,
        b: ZERO_BUCKETS(),
        oldest: due,
        isOwner: false,
      };
      row.b[ageBucket(due, today)] += balance;
      if (due < row.oldest) row.oldest = due;
      if (i.tenancy.kind === 'OWNERSHIP') row.isOwner = true;
      byTenant.set(i.tenantId, row);
    }
    const totals = { ...ZERO_BUCKETS(), total: 0n, credit: 0n };
    const rows = [...byTenant.values()]
      .map(({ tenant, b, oldest, isOwner }) => {
        const total = BUCKETS.reduce((s, k) => s + b[k], 0n);
        for (const k of BUCKETS) totals[k] += b[k];
        totals.total += total;
        totals.credit += tenant.creditBalance;
        return {
          tenant: {
            id: tenant.id,
            code: tenant.code,
            firstName: tenant.firstName,
            lastName: tenant.lastName,
            phone: tenant.phone,
          },
          isOwner,
          units: [
            ...new Set(tenant.tenancies.map((t) => `${t.unit.number} · ${t.unit.property.name}`)),
          ],
          ...b,
          total,
          credit: tenant.creditBalance,
          oldestDueDate: oldest,
        };
      })
      .sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
    return { asOf: today, rows, totals };
  }

  // ── Occupancy ──

  async occupancy(q: { propertyId?: string }) {
    const props = await this.properties(q.propertyId);
    const ids = props.map((p) => p.id);
    const units = ids.length
      ? await this.db.unit.findMany({
          where: { propertyId: { in: ids } },
          select: {
            id: true,
            number: true,
            propertyId: true,
            status: true,
            createdAt: true,
            tenancies: {
              where: { kind: 'OCCUPANCY' },
              select: { status: true, endDate: true },
              orderBy: { endDate: 'desc' },
            },
          },
          orderBy: { number: 'asc' },
        })
      : [];
    const blank = () => ({ units: 0, occupied: 0, notice: 0, vacant: 0, unavailable: 0 });
    const byProp = new Map(
      ids.map((id) => [
        id,
        { ...blank(), vacantUnits: [] as { id: string; number: string; vacantSince: string }[] },
      ]),
    );
    for (const u of units) {
      const r = byProp.get(u.propertyId)!;
      r.units++;
      const current = u.tenancies.find((t) => t.status !== 'ENDED');
      if (current?.status === 'ACTIVE') r.occupied++;
      else if (current?.status === 'NOTICE') r.notice++;
      else if (u.status === 'INACTIVE') r.unavailable++;
      else {
        r.vacant++;
        const lastOut = u.tenancies.find((t) => t.endDate)?.endDate;
        r.vacantUnits.push({
          id: u.id,
          number: u.number,
          vacantSince: formatDateOnly(lastOut ?? u.createdAt),
        });
      }
    }
    const rate = (r: ReturnType<typeof blank>) =>
      ratio(r.occupied + r.notice, r.units - r.unavailable);
    const totals = blank();
    const rows = props.map((p) => {
      const r = byProp.get(p.id)!;
      for (const k of Object.keys(totals) as (keyof ReturnType<typeof blank>)[]) totals[k] += r[k];
      return { property: p, ...r, rate: rate(r) };
    });
    return { rows, totals: { ...totals, rate: rate(totals) } };
  }

  // ── CSV ──

  pnlCsv(r: Awaited<ReturnType<ReportsService['propertyPnl']>>): string {
    const header = [
      'Property',
      'Rent invoiced',
      'Charges invoiced',
      'Move-in invoiced',
      'Other invoiced',
      'Total invoiced',
      'Collected',
      ...CATEGORIES.map((c) => `Expenses: ${c.toLowerCase()}`),
      'Total expenses',
      'Net (collected − expenses)',
    ];
    const line = (name: string, x: (typeof r.rows)[number] | (typeof r)['totals']) => [
      name,
      x.invoiced.rent,
      x.invoiced.charges,
      x.invoiced.moveIn,
      x.invoiced.other,
      x.invoiced.total,
      x.collected,
      ...CATEGORIES.map((c) => x.expenses[c] ?? 0n),
      x.expenses.total ?? 0n,
      x.net,
    ];
    return toCsv(header, [
      ...r.rows.map((x) => line(`${x.property.name} (${x.property.code})`, x)),
      line('Total', r.totals),
    ]);
  }

  // ── Rental income tax (MRI, phase 13) ──

  /**
   * Residential rent received in `period` (cash basis: payment allocations by the day the
   * money came in, reversals netted), per landlord in an agency or for the organisation
   * itself, with the tax at the platform rate. An estimate — the page says so.
   */
  async rentalIncomeTax(q: { period: string; landlordId?: string }) {
    const { start, end } = monthBounds(q.period);
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: this.org() },
      select: { name: true, kraPin: true },
    });
    const settings = await this.db.platformSettings.upsert({
      where: { id: 1 },
      create: { id: 1 },
      update: {},
      select: { mriRateBps: true },
    });
    const byLandlord = q.landlordId
      ? Prisma.sql`AND pr."landlordId" = ${q.landlordId}::uuid`
      : Prisma.empty;
    const rows = await this.db.$queryRaw<
      { landlordId: string | null; total: bigint; allocated: bigint; rent: bigint }[]
    >`
      SELECT pr."landlordId" AS "landlordId", i."total" AS total,
             sum(a."amount")::bigint AS allocated,
             (SELECT coalesce(sum(l."amount"), 0) FROM "invoice_lines" l
               WHERE l."invoiceId" = i."id" AND l."kind" = 'RENT' AND NOT l."refundable")::bigint AS rent
        FROM "payment_allocations" a
        JOIN "payments" p ON p."id" = a."paymentId"
        JOIN "invoices" i ON i."id" = a."invoiceId"
        JOIN "properties" pr ON pr."id" = i."propertyId"
       WHERE a."orgId" = ${this.org()}::uuid
         AND p."receivedAt" BETWEEN ${start} AND ${end}
         AND pr."use" = 'RESIDENTIAL' ${byLandlord} ${this.scope(Prisma.sql`i."propertyId"`)}
       GROUP BY i."id", i."total", pr."landlordId"`;
    const gross = new Map<string | null, bigint>();
    for (const r of rows) {
      const share = rentShare(BigInt(r.allocated), BigInt(r.rent), BigInt(r.total));
      gross.set(r.landlordId, (gross.get(r.landlordId) ?? 0n) + share);
    }
    const ids = [...gross.keys()].filter((k): k is string => k !== null);
    const landlords = ids.length
      ? await this.db.landlord.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, kraPin: true },
        })
      : [];
    const named = new Map(landlords.map((l) => [l.id, l]));
    const rateBps = settings.mriRateBps;
    const dueDate = mriDueDate(q.period);
    const out = [...gross.entries()]
      .map(([landlordId, grossRentReceived]) => {
        const l = landlordId ? named.get(landlordId) : null;
        return {
          landlordId,
          landlordName: l?.name ?? org.name,
          kraPin: landlordId ? (l?.kraPin ?? null) : org.kraPin,
          grossRentReceived,
          rateBps,
          taxDue: mriDue(grossRentReceived, rateBps),
          dueDate,
        };
      })
      .sort((a, b) => a.landlordName.localeCompare(b.landlordName));
    const totalGross = out.reduce((s, r) => s + r.grossRentReceived, 0n);
    return {
      period: q.period,
      rateBps,
      dueDate,
      rows: out,
      totals: {
        grossRentReceived: totalGross,
        taxDue: out.reduce((s, r) => s + r.taxDue, 0n),
      },
    };
  }

  rentalIncomeTaxCsv(r: Awaited<ReturnType<ReportsService['rentalIncomeTax']>>): string {
    return toCsv(
      ['Landlord', 'KRA PIN', 'Gross rent received (KES)', 'Rate', 'Tax due (KES)', 'Due date'],
      r.rows.map((x) => [
        x.landlordName,
        x.kraPin ?? '',
        x.grossRentReceived, // bigint cents → exact KES (toCsv)
        `${(x.rateBps / 100).toFixed(2)}%`,
        x.taxDue,
        x.dueDate,
      ]),
    );
  }

  // ── Withholding tax on paid vendor bills (phase 18, slice 4) ──

  async withholdingTax(period: string) {
    const { start, end } = monthBounds(period);
    const bills = await this.db.vendorBill.findMany({
      where: {
        status: 'PAID',
        paidOn: { gte: start, lte: end },
        withholdingAmount: { gt: 0n },
        property: propertyScope(),
      },
      include: {
        vendor: { select: { id: true, name: true, kraPin: true } },
        property: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ paidOn: 'asc' }, { number: 'asc' }],
    });

    const rows = bills.map((b) => ({
      id: b.id,
      number: b.number,
      paidOn: b.paidOn ? formatDateOnly(b.paidOn) : null,
      vendorId: b.vendor.id,
      vendorName: b.vendor.name,
      kraPin: b.vendor.kraPin,
      propertyId: b.property.id,
      propertyName: b.property.name,
      gross: b.amount,
      rateBps: b.withholdingRateBps ?? 0,
      withheld: b.withholdingAmount,
      net: b.amount - b.withholdingAmount,
      paidMethod: b.paidMethod,
      paidReference: b.paidReference,
    }));

    return {
      period,
      rows,
      totals: {
        gross: rows.reduce((s, r) => s + r.gross, 0n),
        withheld: rows.reduce((s, r) => s + r.withheld, 0n),
        net: rows.reduce((s, r) => s + r.net, 0n),
      },
    };
  }

  withholdingTaxCsv(r: Awaited<ReturnType<ReportsService['withholdingTax']>>): string {
    return toCsv(
      [
        'Bill number',
        'Paid date',
        'Vendor',
        'KRA PIN',
        'Property',
        'Gross (KES)',
        'Rate',
        'Withheld (KES)',
        'Net (KES)',
        'Method',
        'Reference',
      ],
      r.rows.map((x) => [
        x.number,
        x.paidOn ?? '',
        x.vendorName,
        x.kraPin ?? '',
        x.propertyName,
        x.gross,
        `${(x.rateBps / 100).toFixed(2)}%`,
        x.withheld,
        x.net,
        x.paidMethod ?? '',
        x.paidReference ?? '',
      ]),
    );
  }

  arrearsCsv(r: Awaited<ReturnType<ReportsService['arrears']>>): string {
    return toCsv(
      [
        'Tenant',
        'Code',
        'Phone',
        'Units',
        'Not yet due',
        '1–30 days',
        '31–60 days',
        '61–90 days',
        'Over 90 days',
        'Total owed',
        'Credit',
      ],
      [
        ...r.rows.map((x) => [
          `${x.tenant.firstName} ${x.tenant.lastName}`,
          x.tenant.code,
          x.tenant.phone,
          x.units.join('; '),
          x.current,
          x.d1_30,
          x.d31_60,
          x.d61_90,
          x.d90plus,
          x.total,
          x.credit,
        ]),
        [
          'Total',
          '',
          '',
          '',
          r.totals.current,
          r.totals.d1_30,
          r.totals.d31_60,
          r.totals.d61_90,
          r.totals.d90plus,
          r.totals.total,
          r.totals.credit,
        ],
      ],
    );
  }

  occupancyCsv(r: Awaited<ReturnType<ReportsService['occupancy']>>): string {
    const pct = (v: number | null) => (v === null ? '' : `${(v * 100).toFixed(1)}%`);
    return toCsv(
      [
        'Property',
        'Units',
        'Occupied',
        'On notice',
        'Vacant',
        'Unavailable',
        'Occupancy',
        'Vacant units',
      ],
      [
        ...r.rows.map((x) => [
          `${x.property.name} (${x.property.code})`,
          x.units,
          x.occupied,
          x.notice,
          x.vacant,
          x.unavailable,
          pct(x.rate),
          x.vacantUnits.map((u) => `${u.number} (since ${u.vacantSince})`).join('; '),
        ]),
        [
          'Total',
          r.totals.units,
          r.totals.occupied,
          r.totals.notice,
          r.totals.vacant,
          r.totals.unavailable,
          pct(r.totals.rate),
          '',
        ],
      ],
    );
  }

  // ── Vacancy report (phase 15 slice 4) ──

  async vacancies(q: { from?: string; to?: string; propertyId?: string } = {}) {
    const org = await this.db.organization.findUnique({
      where: { id: this.org() },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have vacancies", 'HOST_ORG_NO_VACANCIES');
    }

    const today = todayInNairobi();
    const to = q.to ?? today;
    const from = q.from ?? addDaysIso(to, -89);

    const span = spanDaysBetween(from, to);
    if (span < 0) {
      throw AppError.fieldInvalid('from', 'Start date must be on or before end date');
    }
    if (span > 366) {
      throw AppError.fieldInvalid('to', 'Date range cannot exceed 366 days');
    }

    const props = await this.properties(q.propertyId);
    const propIds = props.map((p) => p.id);
    const propMap = new Map(props.map((p) => [p.id, p]));

    if (propIds.length === 0) {
      const zeroFunnel = sumFunnels([]);
      return {
        from,
        to,
        units: [],
        vacancies: [],
        sources: {},
        totals: {
          units: 0,
          averageDaysVacant: 0,
          vacancies: 0,
          medianDaysToLet: null as number | null,
          funnel: zeroFunnel,
          sources: {},
        },
      };
    }

    const [units, vacancyRows] = await Promise.all([
      this.db.unit.findMany({
        where: { AND: [unitScope(), { propertyId: { in: propIds } }] },
        select: {
          id: true,
          number: true,
          propertyId: true,
          status: true,
          createdAt: true,
          tenancies: {
            where: { kind: 'OCCUPANCY' },
            select: {
              id: true,
              status: true,
              startDate: true,
              endDate: true,
              createdAt: true,
            },
            orderBy: [{ createdAt: 'asc' }],
          },
        },
        orderBy: [{ property: { name: 'asc' } }, { number: 'asc' }],
      }),
      this.db.vacancy.findMany({
        where: { AND: [{ property: propertyScope() }, { propertyId: { in: propIds } }] },
        select: {
          id: true,
          unitId: true,
          propertyId: true,
          title: true,
          status: true,
          createdAt: true,
          closedAt: true,
          closeReason: true,
          purgedCounts: true,
          unit: { select: { id: true, number: true } },
          applicants: {
            select: {
              source: true,
              status: true,
              appliedAt: true,
              approvedAt: true,
              tenancy: { select: { startDate: true } },
              viewings: { select: { status: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
      }),
    ]);

    const tenanciesByUnit = new Map(units.map((u) => [u.id, u.tenancies]));

    const unitItems = units.map((u) => {
      const unitCreatedDay = todayInNairobi(u.createdAt);
      const daysVacant = countDaysVacant({
        from,
        to,
        unitCreatedDay,
        tenancies: u.tenancies.map((t) => ({
          startDate: formatDateOnly(t.startDate),
          endDate: t.endDate ? formatDateOnly(t.endDate) : null,
        })),
      });
      const hasCurrentTenancy = u.tenancies.some(
        (t) => t.status === 'ACTIVE' || t.status === 'NOTICE',
      );
      const vacantNow = u.status === 'ACTIVE' && !hasCurrentTenancy;

      return {
        unit: { id: u.id, number: u.number },
        property: propMap.get(u.propertyId)!,
        status: u.status,
        daysVacant,
        vacantNow,
      };
    });

    const filteredVacancies = vacancyRows.filter((v) => {
      const openedDay = todayInNairobi(v.createdAt);
      const closedDay = v.closedAt ? todayInNairobi(v.closedAt) : null;
      return isVacancyOpenInPeriod(openedDay, closedDay, from, to);
    });

    const sourceMaps: Record<string, number>[] = [];

    const vacancyItems = filteredVacancies.map((v) => {
      const openedDay = todayInNairobi(v.createdAt);
      const closedDay = v.closedAt ? todayInNairobi(v.closedAt) : null;
      const daysOpen = vacancyDaysOpenInReport(openedDay, closedDay, to);

      let tenancyStartDay: string | null = null;
      if (v.closeReason === 'TENANCY_STARTED') {
        const convertedWithTenancy = v.applicants.find((a) => a.tenancy?.startDate);
        if (convertedWithTenancy?.tenancy?.startDate) {
          tenancyStartDay = formatDateOnly(convertedWithTenancy.tenancy.startDate);
        } else {
          const unitTenancies = tenanciesByUnit.get(v.unitId) ?? [];
          const closedMs = v.closedAt?.getTime() ?? null;
          const byCloseMoment =
            closedMs !== null
              ? unitTenancies
                  .filter(
                    (t) =>
                      t.createdAt.getTime() >= v.createdAt.getTime() - 5_000 &&
                      t.createdAt.getTime() <= closedMs + 60_000,
                  )
                  .sort(
                    (a, b) =>
                      Math.abs(a.createdAt.getTime() - closedMs) -
                      Math.abs(b.createdAt.getTime() - closedMs),
                  )[0]
              : undefined;
          const fallbackByStart = unitTenancies.find(
            (t) => formatDateOnly(t.startDate) >= openedDay,
          );
          const matchedTenancy = byCloseMoment ?? fallbackByStart;
          if (matchedTenancy) {
            tenancyStartDay = formatDateOnly(matchedTenancy.startDate);
          }
        }
      }

      const daysToLet = vacancyDaysToLet(openedDay, v.closeReason, tenancyStartDay);
      const { funnel, sources } = computeVacancyFunnelAndSources(v.applicants, v.purgedCounts);
      sourceMaps.push(sources);

      return {
        id: v.id,
        unit: v.unit,
        property: propMap.get(v.propertyId)!,
        title: v.title,
        status: v.status,
        opened: openedDay,
        closed: closedDay,
        closeReason: v.closeReason,
        daysOpen,
        daysToLet,
        funnel,
      };
    });

    const totalFunnel = sumFunnels(vacancyItems.map((v) => v.funnel));
    const totalSources = mergeSourceCounts(sourceMaps);
    const daysToLetValues = vacancyItems
      .map((v) => v.daysToLet)
      .filter((d): d is number => d !== null);

    return {
      from,
      to,
      units: unitItems,
      vacancies: vacancyItems,
      sources: totalSources,
      totals: {
        units: unitItems.length,
        averageDaysVacant: computeAverage(unitItems.map((u) => u.daysVacant)),
        vacancies: vacancyItems.length,
        medianDaysToLet: computeMedian(daysToLetValues),
        funnel: totalFunnel,
        sources: totalSources,
      },
    };
  }

  vacancyUnitsCsv(r: Awaited<ReturnType<ReportsService['vacancies']>>): string {
    return toCsv(
      ['Property', 'Unit', 'Status', 'Days vacant', 'Vacant now'],
      [
        ...r.units.map((u) => [
          `${u.property.name} (${u.property.code})`,
          u.unit.number,
          u.status,
          u.daysVacant,
          u.vacantNow ? 'Yes' : 'No',
        ]),
        ['Average / Total', `${r.totals.units} units`, '', r.totals.averageDaysVacant, ''],
      ],
    );
  }

  vacanciesCsv(r: Awaited<ReturnType<ReportsService['vacancies']>>): string {
    return toCsv(
      [
        'Property',
        'Unit',
        'Title',
        'Status',
        'Opened',
        'Closed',
        'Close reason',
        'Days open',
        'Days to let',
        'Enquiries',
        'Viewings booked',
        'Viewings attended',
        'Applied',
        'Approved',
        'Converted',
      ],
      [
        ...r.vacancies.map((v) => [
          `${v.property.name} (${v.property.code})`,
          v.unit.number,
          v.title,
          v.status,
          v.opened,
          v.closed ?? '',
          v.closeReason ?? '',
          v.daysOpen,
          v.daysToLet ?? '',
          v.funnel.enquiries,
          v.funnel.viewingsBooked,
          v.funnel.viewingsAttended,
          v.funnel.applied,
          v.funnel.approved,
          v.funnel.converted,
        ]),
        [
          'Total',
          '',
          `${r.totals.vacancies} vacancies`,
          '',
          '',
          '',
          '',
          '',
          r.totals.medianDaysToLet ?? '',
          r.totals.funnel.enquiries,
          r.totals.funnel.viewingsBooked,
          r.totals.funnel.viewingsAttended,
          r.totals.funnel.applied,
          r.totals.funnel.approved,
          r.totals.funnel.converted,
        ],
      ],
    );
  }
}

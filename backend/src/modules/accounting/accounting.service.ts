import { Inject, Injectable, Logger } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context.js';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { covers } from '../agency/agency-math.js';
import { PAID_DIRECTLY_TO_LANDLORD_MEMO } from '../agency/landlord-ledger.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { PERIOD, periodOf, todayInNairobi } from '../billing/billing-math.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { requireAllProperties } from '../portfolio/property-scope.js';
import { monthBounds } from '../reports/report-math.js';
import {
  buildEffectiveChart,
  HELD_FUND_KINDS,
  validateAndDiffChart,
  type EffectiveChart,
  type OrgChartContext,
} from './chart.js';
import {
  buildJournal,
  buildTrialBalance,
  isDepositRefundPaidByPayout,
  journalTotals,
  type JournalInvoiceRecord,
  type JournalLandlordEntryRecord,
  type JournalRecords,
} from './journal-math.js';
import {
  buildJournalExport,
  journalHash,
  type BuiltExportFile,
  type ExportPropertyInfo,
} from './journal-export.js';
import {
  boundaryAt,
  formatMonthFull,
  lateWindows,
  monthsToRecordForLock,
  postingDate,
  postingDateWithLate,
  type LockBoundaryEvent,
} from './period-lock.js';
import type {
  ExportJournalQueryDto,
  LockPeriodDto,
  PutChartDto,
  UnlockPeriodDto,
} from './accounting.dto.js';

function assertValidPeriod(period: string): string {
  const trimmed = period.trim();
  if (!PERIOD.test(trimmed)) {
    throw AppError.fieldInvalid('period', 'Period must be YYYY-MM');
  }
  const currentPeriod = periodOf(todayInNairobi());
  if (trimmed > currentPeriod) {
    throw AppError.fieldInvalid('period', 'Period cannot be in the future');
  }
  return trimmed;
}

@Injectable()
export class AccountingService {
  private readonly log = new Logger(AccountingService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private async loadAppliedLockEvents() {
    return this.db.periodLockEvent.findMany({
      where: { status: 'APPLIED' },
      select: {
        id: true,
        kind: true,
        status: true,
        throughPeriod: true,
        requestedById: true,
        appliedAt: true,
      },
      orderBy: [{ appliedAt: 'asc' }, { id: 'asc' }],
    });
  }

  private async lockStatusForPeriod(
    period: string,
    currentJournalHash: string,
    appliedEvents: readonly {
      id: string;
      kind: 'LOCK' | 'UNLOCK';
      status: 'APPLIED' | 'PENDING' | 'REJECTED';
      throughPeriod: string | null;
      requestedById: string;
      appliedAt: Date | null;
    }[],
  ) {
    const currentBoundary = boundaryAt(appliedEvents, new Date());
    if (currentBoundary === null || period > currentBoundary) return null;

    // Most recent APPLIED LOCK event that covers this period
    let latestLock: (typeof appliedEvents)[number] | null = null;
    for (const e of appliedEvents) {
      if (
        e.kind === 'LOCK' &&
        e.appliedAt !== null &&
        e.throughPeriod !== null &&
        e.throughPeriod >= period
      ) {
        if (
          !latestLock ||
          e.appliedAt.getTime() > latestLock.appliedAt!.getTime() ||
          (e.appliedAt.getTime() === latestLock.appliedAt!.getTime() && e.id >= latestLock.id)
        ) {
          latestLock = e;
        }
      }
    }
    if (!latestLock || !latestLock.appliedAt) return null;

    const [monthRow, locker] = await Promise.all([
      this.db.periodLockMonth.findUnique({
        where: { eventId_period: { eventId: latestLock.id, period } },
        select: { journalHash: true },
      }),
      this.db.user.findUnique({
        where: { id: latestLock.requestedById },
        select: { id: true, firstName: true, lastName: true },
      }),
    ]);

    return {
      locked: true as const,
      lockedAt: latestLock.appliedAt.toISOString(),
      lockedBy: {
        id: latestLock.requestedById,
        name: locker ? `${locker.firstName} ${locker.lastName}`.trim() : '',
      },
      changedSinceLocked: monthRow ? monthRow.journalHash !== currentJournalHash : null,
    };
  }

  private async loadOrgChartContext(): Promise<OrgChartContext> {
    const [channels, chargeTypes, funds] = await Promise.all([
      this.db.paymentChannel.findMany({
        select: { id: true, name: true, shortcode: true, kind: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.chargeType.findMany({
        select: { name: true },
        orderBy: [{ name: 'asc' }],
      }),
      this.db.fund.findMany({
        where: { kind: { in: [...HELD_FUND_KINDS] } },
        select: {
          id: true,
          name: true,
          kind: true,
          property: { select: { name: true } },
        },
        orderBy: [{ property: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
      }),
    ]);

    return {
      channels: channels.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.shortcode && !c.name.includes(c.shortcode) ? `${c.name} (${c.shortcode})` : c.name,
      })),
      chargeNames: chargeTypes.map((c) => c.name),
      funds: funds.map((f) => ({
        id: f.id,
        name: f.name,
        kind: f.kind,
        propertyName: f.property.name,
      })),
    };
  }

  private async loadEffectiveChart(): Promise<EffectiveChart> {
    const [orgCtx, storedAccounts, storedMappings] = await Promise.all([
      this.loadOrgChartContext(),
      this.db.chartAccount.findMany({
        select: { code: true, name: true, type: true },
        orderBy: { code: 'asc' },
      }),
      this.db.accountMapping.findMany({
        select: { key: true, code: true },
        orderBy: { key: 'asc' },
      }),
    ]);
    return buildEffectiveChart(storedAccounts, storedMappings, orgCtx);
  }

  // The journal and the chart cover the whole organisation (payments carry no property, so a
  // per-property journal wouldn't balance): staff limited to some properties are refused.
  async loadChartAndLocks(): Promise<{
    chart: EffectiveChart;
    appliedEvents: readonly LockBoundaryEvent[];
  }> {
    const [chart, appliedEvents] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadAppliedLockEvents(),
    ]);
    return { chart, appliedEvents };
  }

  async loadMonthJournal(
    period: string,
    chart: EffectiveChart,
    appliedEvents: readonly LockBoundaryEvent[],
  ) {
    const records = await this.loadMonthRecords(period, appliedEvents);
    return buildJournal(records, chart);
  }

  async getChart() {
    requireAllProperties();
    const chart = await this.loadEffectiveChart();
    return {
      accounts: chart.accounts,
      mappings: chart.mappings,
    };
  }

  async putChart(dto: PutChartDto) {
    requireAllProperties();
    const ctx = orgContext();
    const orgCtx = await this.loadOrgChartContext();
    const checked = validateAndDiffChart(dto, orgCtx);
    if (!checked.ok) {
      throw AppError.validation(checked.errors);
    }

    await this.db.$transaction(async (tx) => {
      const [beforeAccounts, beforeMappings] = await Promise.all([
        tx.chartAccount.findMany({
          select: { code: true, name: true, type: true },
          orderBy: { code: 'asc' },
        }),
        tx.accountMapping.findMany({
          select: { key: true, code: true },
          orderBy: { key: 'asc' },
        }),
      ]);

      await tx.chartAccount.deleteMany({});
      if (checked.accountsToStore.length > 0) {
        await tx.chartAccount.createMany({
          data: checked.accountsToStore.map((a) => ({
            orgId: ctx.orgId,
            code: a.code,
            name: a.name,
            type: a.type,
          })),
        });
      }

      await tx.accountMapping.deleteMany({});
      if (checked.mappingsToStore.length > 0) {
        await tx.accountMapping.createMany({
          data: checked.mappingsToStore.map((m) => ({
            orgId: ctx.orgId,
            key: m.key,
            code: m.code,
          })),
        });
      }

      await this.audit.record(
        {
          action: 'accounting.chart',
          entity: 'organization',
          entityId: ctx.orgId,
          before: {
            accounts: beforeAccounts.map((a) => ({
              accountCode: a.code,
              name: a.name,
              type: a.type,
            })),
            mappings: beforeMappings.map((m) => ({ key: m.key, accountCode: m.code })),
          },
          after: {
            accounts: checked.accountsToStore.map((a) => ({
              accountCode: a.code,
              name: a.name,
              type: a.type,
            })),
            mappings: checked.mappingsToStore.map((m) => ({ key: m.key, accountCode: m.code })),
          },
        },
        tx,
      );
    });

    return this.getChart();
  }

  private async loadMonthRecords(
    period: string,
    preloadedLockEvents?: readonly LockBoundaryEvent[],
  ): Promise<JournalRecords> {
    const orgId = currentContext()?.orgId;
    if (!orgId) throw AppError.unauthenticated();
    const [org, lockEvents] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: { kind: true },
      }),
      preloadedLockEvents ? Promise.resolve(preloadedLockEvents) : this.loadAppliedLockEvents(),
    ]);
    const isAgency = org.kind === 'AGENCY';

    // Records booked late into this month were made while the books were locked through the
    // month before it. With no such span there is nothing late to load, and the queries are
    // the same as with no locks.
    const windows = lateWindows(lockEvents, period);
    const late = windows.length > 0;
    const createdInWindows = windows.map((w) => ({
      createdAt: w.to ? { gte: w.from, lt: w.to } : { gte: w.from },
    }));
    const paidInWindows = windows.map((w) => ({
      paidAt: w.to ? { gte: w.from, lt: w.to } : { gte: w.from },
    }));

    // monthBounds returns inclusive [start, end] date-only bounds for YYYY-MM.
    const { start: fromDate, end: toDate } = monthBounds(period);
    const fromDateStr = formatDateOnly(fromDate);
    const toDateStr = formatDateOnly(toDate);
    const nextMonthStart = new Date(toDate.getTime() + 86_400_000);
    const fromTs = new Date(`${fromDateStr}T00:00:00+03:00`);
    const toTsExclusive = new Date(`${formatDateOnly(nextMonthStart)}T00:00:00+03:00`);
    const inMonth = (d: string) => d >= fromDateStr && d <= toDateStr;

    const [
      properties,
      chargeTypes,
      funds,
      agreementsRaw,
      issuedInvoicesRaw,
      voidedInvoices,
      creditNotes,
      paymentsRaw,
      allocationsRaw,
      depositTxs,
      expensesRaw,
      voidedExpenses,
      vendorBillsPaidRaw,
      stayPaymentsRaw,
      voidedStayPayments,
      fundAdjustmentsRaw,
    ] = await Promise.all([
      this.db.property.findMany({ select: { id: true, landlordId: true } }),
      this.db.chargeType.findMany({ select: { id: true, name: true, fundId: true } }),
      this.db.fund.findMany({ select: { id: true, kind: true } }),
      isAgency
        ? this.db.managementAgreement.findMany({
            select: {
              landlordId: true,
              startDate: true,
              endDate: true,
              propertyIds: true,
              holdDeposits: true,
            },
            orderBy: { startDate: 'desc' },
          })
        : Promise.resolve([]),
      this.db.invoice.findMany({
        where: late
          ? {
              OR: [
                { issueDate: { gte: fromDate, lte: toDate } },
                { issueDate: { lt: fromDate }, OR: createdInWindows },
              ],
            }
          : { issueDate: { gte: fromDate, lte: toDate } },
        include: { lines: { orderBy: { position: 'asc' } } },
      }),
      this.db.invoice.findMany({
        where: { voidedAt: { gte: fromTs, lt: toTsExclusive } },
        include: { lines: { orderBy: { position: 'asc' } } },
      }),
      this.db.creditNote.findMany({
        where: { createdAt: { gte: fromTs, lt: toTsExclusive } },
        include: {
          invoice: { select: { propertyId: true, tenantId: true, lateFeeKeptBy: true } },
        },
      }),
      this.db.payment.findMany({
        where: late
          ? {
              OR: [
                { receivedAt: { gte: fromDate, lte: toDate } },
                { receivedAt: { lt: fromDate }, OR: createdInWindows },
              ],
            }
          : { receivedAt: { gte: fromDate, lte: toDate } },
      }),
      this.db.paymentAllocation.findMany({
        where: {
          OR: [
            {
              payment: { receivedAt: { gte: fromDate, lte: toDate } },
              invoice: { issueDate: { lte: toDate } },
            },
            {
              invoice: { issueDate: { gte: fromDate, lte: toDate } },
              payment: { receivedAt: { lte: toDate } },
            },
            // An allocation is late here if it, its payment or its invoice was booked late
            // here (its date is the later of theirs).
            ...(late
              ? [
                  {
                    payment: { receivedAt: { lte: toDate } },
                    invoice: { issueDate: { lte: toDate } },
                    OR: [
                      ...createdInWindows,
                      { payment: { OR: createdInWindows } },
                      { invoice: { OR: createdInWindows } },
                    ],
                  },
                ]
              : []),
          ],
        },
        include: {
          payment: { select: { number: true, receivedAt: true, createdAt: true } },
          invoice: {
            select: {
              number: true,
              issueDate: true,
              createdAt: true,
              propertyId: true,
              tenantId: true,
            },
          },
        },
      }),
      this.db.depositTransaction.findMany({
        where: {
          kind: { in: ['OPENING', 'REFUNDED'] },
          createdAt: { gte: fromTs, lt: toTsExclusive },
        },
        include: {
          tenancy: {
            select: {
              tenantId: true,
              unit: { select: { propertyId: true } },
              depositSettlement: { select: { payoutId: true, refundReference: true } },
            },
          },
        },
      }),
      this.db.expense.findMany({
        where: late
          ? {
              OR: [
                { incurredOn: { gte: fromDate, lte: toDate } },
                { incurredOn: { lt: fromDate }, OR: createdInWindows },
              ],
            }
          : { incurredOn: { gte: fromDate, lte: toDate } },
        include: { vendorBill: { select: { id: true, number: true } } },
      }),
      this.db.expense.findMany({
        where: { voidedAt: { gte: fromTs, lt: toTsExclusive } },
        include: { vendorBill: { select: { id: true, number: true } } },
      }),
      this.db.vendorBill.findMany({
        where: late
          ? {
              status: 'PAID',
              OR: [
                { paidOn: { gte: fromDate, lte: toDate } },
                { paidOn: { lt: fromDate }, OR: paidInWindows },
              ],
            }
          : { status: 'PAID', paidOn: { gte: fromDate, lte: toDate } },
        include: {
          vendor: { select: { name: true } },
          expense: { select: { name: true } },
        },
      }),
      this.db.stayPayment.findMany({
        where: late
          ? {
              OR: [
                { receivedAt: { gte: fromTs, lt: toTsExclusive } },
                { receivedAt: { lt: fromTs }, OR: createdInWindows },
              ],
            }
          : { receivedAt: { gte: fromTs, lt: toTsExclusive } },
        include: {
          booking: {
            select: {
              code: true,
              propertyId: true,
              guest: { select: { name: true } },
            },
          },
        },
      }),
      this.db.stayPayment.findMany({
        where: { voidedAt: { gte: fromTs, lt: toTsExclusive } },
        include: {
          booking: {
            select: {
              code: true,
              propertyId: true,
              guest: { select: { name: true } },
            },
          },
        },
      }),
      this.db.fundLedgerEntry.findMany({
        where: late
          ? {
              kind: 'ADJUSTMENT',
              fund: { kind: { in: [...HELD_FUND_KINDS] } },
              OR: [
                { occurredAt: { gte: fromDate, lte: toDate } },
                { occurredAt: { lt: fromDate }, OR: createdInWindows },
              ],
            }
          : {
              kind: 'ADJUSTMENT',
              occurredAt: { gte: fromDate, lte: toDate },
              fund: { kind: { in: [...HELD_FUND_KINDS] } },
            },
        include: {
          fund: { select: { id: true, name: true, kind: true, propertyId: true } },
        },
      }),
    ]);

    // Filter each §2 source by its posting date
    const issuedInvoices = issuedInvoicesRaw.flatMap((inv) => {
      const natural = formatDateOnly(inv.issueDate);
      const posted = postingDateWithLate(natural, inv.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ inv, natural, posted }] : [];
    });

    const payments = paymentsRaw.flatMap((p) => {
      const natural = formatDateOnly(p.receivedAt);
      const posted = postingDateWithLate(natural, p.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ p, posted }] : [];
    });

    const allocations = allocationsRaw.flatMap((a) => {
      const payNatural = formatDateOnly(a.payment.receivedAt);
      const invNatural = formatDateOnly(a.invoice.issueDate);
      const payPost = postingDate(payNatural, a.payment.createdAt, lockEvents);
      const invPost = postingDate(invNatural, a.invoice.createdAt, lockEvents);
      const allocNatural = payPost >= invPost ? payPost : invPost;
      const allocPost = postingDate(allocNatural, a.createdAt, lockEvents);
      if (!inMonth(allocPost)) return [];
      const rawNatural = payNatural >= invNatural ? payNatural : invNatural;
      const lateFrom = allocPost !== rawNatural ? rawNatural : null;
      return [{ a, postingDate: allocPost, lateFrom }];
    });

    const expenses = expensesRaw.flatMap((e) => {
      const natural = formatDateOnly(e.incurredOn);
      const posted = postingDateWithLate(natural, e.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ e, posted }] : [];
    });

    const vendorBillsPaid = vendorBillsPaidRaw.flatMap((vb) => {
      if (vb.paidOn === null || vb.paidMethod === null) return [];
      const natural = formatDateOnly(vb.paidOn);
      const posted = postingDateWithLate(natural, vb.paidAt ?? vb.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ vb, posted }] : [];
    });

    const stayPayments = stayPaymentsRaw.flatMap((sp) => {
      const natural = todayInNairobi(sp.receivedAt);
      const posted = postingDateWithLate(natural, sp.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ sp, posted }] : [];
    });

    const fundAdjustments = fundAdjustmentsRaw.flatMap((adj) => {
      const natural = formatDateOnly(adj.occurredAt);
      const posted = postingDateWithLate(natural, adj.createdAt, lockEvents);
      return inMonth(posted.date) ? [{ adj, posted }] : [];
    });

    const allocPostById = new Map(
      allocations.map((x) => [x.a.id, { postingDate: x.postingDate, lateFrom: x.lateFrom }]),
    );
    const keptAllocationIds = allocations.map((x) => x.a.id);
    const keptIssuedInvoiceIds = issuedInvoices.map((x) => x.inv.id);

    const landlordEntriesRaw = isAgency
      ? await this.db.landlordLedgerEntry.findMany({
          where: {
            bucket: 'PAYABLE',
            OR: [
              ...(keptAllocationIds.length > 0
                ? [{ allocationId: { in: keptAllocationIds } }]
                : []),
              { allocationId: null, occurredAt: { gte: fromDate, lte: toDate } },
              ...(late
                ? [{ allocationId: null, occurredAt: { lt: fromDate }, OR: createdInWindows }]
                : []),
              ...(keptIssuedInvoiceIds.length > 0
                ? [
                    {
                      allocationId: null,
                      kind: 'COLLECTION' as const,
                      invoiceId: { in: keptIssuedInvoiceIds },
                      occurredAt: { lte: toDate },
                    },
                  ]
                : []),
            ],
          },
          include: { landlord: { select: { name: true } } },
        })
      : [];

    const leInvoiceIds = new Set<string>();
    const lePaymentIds = new Set<string>();
    const leExpenseIds = new Set<string>();
    const leRemittanceIds = new Set<string>();
    for (const le of landlordEntriesRaw) {
      if (le.invoiceId) leInvoiceIds.add(le.invoiceId);
      if (le.paymentId) lePaymentIds.add(le.paymentId);
      if (le.expenseId) leExpenseIds.add(le.expenseId);
      if (le.remittanceId) leRemittanceIds.add(le.remittanceId);
    }

    const tenantIds = new Set<string>();
    for (const { inv } of issuedInvoices) tenantIds.add(inv.tenantId);
    for (const inv of voidedInvoices) tenantIds.add(inv.tenantId);
    for (const cn of creditNotes) tenantIds.add(cn.invoice.tenantId);
    for (const { p } of payments) tenantIds.add(p.tenantId);
    for (const { a } of allocations) tenantIds.add(a.invoice.tenantId);
    for (const d of depositTxs) tenantIds.add(d.tenancy.tenantId);

    const [tenants, leInvoices, lePayments, leExpenses, leRemittances] = await Promise.all([
      tenantIds.size > 0
        ? this.db.tenant.findMany({
            where: { id: { in: [...tenantIds] } },
            select: { id: true, firstName: true, lastName: true },
          })
        : Promise.resolve([]),
      leInvoiceIds.size > 0
        ? this.db.invoice.findMany({
            where: { id: { in: [...leInvoiceIds] } },
            select: { id: true, number: true, issueDate: true, createdAt: true },
          })
        : Promise.resolve([]),
      lePaymentIds.size > 0
        ? this.db.payment.findMany({
            where: { id: { in: [...lePaymentIds] } },
            select: { id: true, number: true, method: true, channelId: true },
          })
        : Promise.resolve([]),
      leExpenseIds.size > 0
        ? this.db.expense.findMany({
            where: { id: { in: [...leExpenseIds] } },
            select: { id: true, category: true },
          })
        : Promise.resolve([]),
      leRemittanceIds.size > 0
        ? this.db.remittance.findMany({
            where: { id: { in: [...leRemittanceIds] } },
            select: { id: true, number: true, method: true },
          })
        : Promise.resolve([]),
    ]);

    const tenantNameById = new Map(
      tenants.map((t) => [t.id, `${t.firstName} ${t.lastName}`.trim()]),
    );
    const landlordByProperty = new Map(properties.map((p) => [p.id, p.landlordId]));
    const chargeById = new Map(chargeTypes.map((c) => [c.id, c]));
    const fundKindById = new Map(funds.map((f) => [f.id, f.kind]));
    const agreements = agreementsRaw.map((a) => ({
      landlordId: a.landlordId,
      startDate: formatDateOnly(a.startDate),
      endDate: a.endDate ? formatDateOnly(a.endDate) : null,
      propertyIds: a.propertyIds,
      holdDeposits: a.holdDeposits,
    }));

    const leInvoiceById = new Map(leInvoices.map((i) => [i.id, i]));
    const lePaymentById = new Map(lePayments.map((p) => [p.id, p]));
    const leExpenseById = new Map(leExpenses.map((e) => [e.id, e]));
    const leRemittanceById = new Map(leRemittances.map((r) => [r.id, r]));

    const isLandlordProp = (propertyId: string) =>
      isAgency && (landlordByProperty.get(propertyId) ?? null) !== null;

    const holdDepositsFor = (propertyId: string, issueDate: string): boolean => {
      if (!isAgency) return true;
      const landlordId = landlordByProperty.get(propertyId) ?? null;
      if (!landlordId) return true;
      const match = agreements.find(
        (a) => a.landlordId === landlordId && covers(a, propertyId, issueDate),
      );
      return match ? match.holdDeposits : true;
    };

    const mapInvoice = (
      inv: (typeof issuedInvoicesRaw)[number],
      postDate: string,
      naturalIssueDate: string,
      lateFrom: string | null,
    ): JournalInvoiceRecord => ({
      id: inv.id,
      number: inv.number,
      issueDate: postDate,
      lateFrom,
      voidedDate: inv.voidedAt ? todayInNairobi(inv.voidedAt) : null,
      propertyId: inv.propertyId,
      isLandlordProperty: isLandlordProp(inv.propertyId),
      holdDeposits: holdDepositsFor(inv.propertyId, naturalIssueDate),
      lateFeeKeptBy: inv.lateFeeKeptBy,
      tenantName: tenantNameById.get(inv.tenantId) ?? '',
      total: inv.total,
      lines: inv.lines.map((l) => {
        const ct = l.chargeTypeId ? chargeById.get(l.chargeTypeId) : undefined;
        const fundId = ct?.fundId ?? null;
        return {
          kind: l.kind,
          amount: l.amount,
          refundable: l.refundable,
          chargeTypeName: ct?.name ?? null,
          fundId,
          fundKind: fundId ? (fundKindById.get(fundId) ?? null) : null,
        };
      }),
    });

    const landlordEntries: JournalLandlordEntryRecord[] = [];
    for (const le of landlordEntriesRaw) {
      const occurredAt = formatDateOnly(le.occurredAt);
      const inv = le.invoiceId ? leInvoiceById.get(le.invoiceId) : undefined;
      const invoiceIssueDate = inv ? formatDateOnly(inv.issueDate) : null;

      let resolvedPostingDate: string;
      let resolvedLateFrom: string | null;

      if (le.allocationId) {
        const allocInfo = allocPostById.get(le.allocationId);
        if (!allocInfo) continue;
        resolvedPostingDate = allocInfo.postingDate;
        resolvedLateFrom = allocInfo.lateFrom;
      } else {
        let natural = occurredAt;
        if (le.kind === 'COLLECTION' && inv) {
          const invPost = postingDate(formatDateOnly(inv.issueDate), inv.createdAt, lockEvents);
          if (invPost > natural) natural = invPost;
        }
        const posted = postingDateWithLate(natural, le.createdAt, lockEvents);
        if (!inMonth(posted.date)) continue;
        resolvedPostingDate = posted.date;
        const rawNatural =
          le.kind === 'COLLECTION' && invoiceIssueDate && invoiceIssueDate > occurredAt
            ? invoiceIssueDate
            : occurredAt;
        resolvedLateFrom = posted.date !== rawNatural ? rawNatural : null;
      }

      const pay = le.paymentId ? lePaymentById.get(le.paymentId) : undefined;
      const exp = le.expenseId ? leExpenseById.get(le.expenseId) : undefined;
      const rem = le.remittanceId ? leRemittanceById.get(le.remittanceId) : undefined;
      const number =
        le.kind === 'REMITTANCE' || le.kind === 'LOAN_REPAYMENT'
          ? (rem?.number ?? null)
          : le.kind === 'EXPENSE'
            ? null
            : (inv?.number ?? pay?.number ?? null);

      landlordEntries.push({
        id: le.id,
        bucket: le.bucket,
        kind: le.kind,
        occurredAt,
        invoiceIssueDate,
        postingDate: resolvedPostingDate,
        lateFrom: resolvedLateFrom,
        amount: le.amount,
        propertyId: le.propertyId,
        landlordName: le.landlord.name,
        memo: le.memo,
        number,
        expenseCategory: exp?.category ?? null,
        remittanceMethod: rem?.method ?? null,
        // There is no dedicated column marking the offsetting entry written by LANDLORD_COLLECTS;
        // LandlordLedgerService writes fixed system text PAID_DIRECTLY_TO_LANDLORD_MEMO on a
        // COLLECTION entry, so we match that shared constant here.
        paidDirectlyToLandlord:
          le.kind === 'COLLECTION' &&
          le.memo === PAID_DIRECTLY_TO_LANDLORD_MEMO &&
          pay !== undefined,
        paymentMethod: pay?.method ?? null,
        paymentChannelId: pay?.channelId ?? null,
      });
    }

    const lenderPaymentsRaw = await this.db.lenderPayment.findMany({
      where: {
        status: 'PAID',
        paidAt: { not: null },
        method: { not: null },
        ...(late
          ? {
              OR: [
                { paidAt: { gte: fromDate, lte: toDate } },
                { paidAt: { lt: fromDate }, OR: createdInWindows },
              ],
            }
          : { paidAt: { gte: fromDate, lte: toDate } }),
      },
      include: {
        partner: { select: { name: true, lenderName: true } },
        remittance: { select: { number: true } },
      },
    });
    const lenderPayments = lenderPaymentsRaw
      .map((lp) => {
        const natural = formatDateOnly(lp.paidAt!);
        const posted = postingDateWithLate(natural, lp.updatedAt, lockEvents);
        return { lp, posted };
      })
      .filter(({ posted }) => inMonth(posted.date))
      .map(({ lp, posted }) => ({
        id: lp.id,
        date: posted.date,
        lateFrom: posted.lateFrom,
        remittanceNumber: lp.remittance.number,
        lenderName: lp.partner.lenderName || lp.partner.name,
        reference: lp.reference ?? '',
        method: lp.method!,
        amount: lp.amountMinor,
      }));

    return {
      invoices: issuedInvoices.map(({ inv, natural, posted }) =>
        mapInvoice(inv, posted.date, natural, posted.lateFrom),
      ),
      voidedInvoices: voidedInvoices.map((inv) => {
        const natural = formatDateOnly(inv.issueDate);
        return mapInvoice(inv, natural, natural, null);
      }),
      creditNotes: creditNotes.map((cn) => ({
        id: cn.id,
        number: cn.number,
        date: todayInNairobi(cn.createdAt),
        amount: cn.amount,
        propertyId: cn.invoice.propertyId,
        isLandlordProperty: isLandlordProp(cn.invoice.propertyId),
        lateFeeKeptBy: cn.invoice.lateFeeKeptBy,
        tenantName: tenantNameById.get(cn.invoice.tenantId) ?? '',
      })),
      payments: payments.map(({ p, posted }) => ({
        id: p.id,
        number: p.number,
        date: posted.date,
        lateFrom: posted.lateFrom,
        method: p.method,
        channelId: p.channelId,
        amount: p.amount,
        tenantName: tenantNameById.get(p.tenantId) ?? '',
      })),
      allocations: allocations.map(({ a, postingDate: postDate, lateFrom }) => ({
        id: a.id,
        paymentNumber: a.payment.number,
        paymentDate: formatDateOnly(a.payment.receivedAt),
        invoiceNumber: a.invoice.number,
        invoiceIssueDate: formatDateOnly(a.invoice.issueDate),
        postingDate: postDate,
        lateFrom,
        propertyId: a.invoice.propertyId,
        tenantName: tenantNameById.get(a.invoice.tenantId) ?? '',
        amount: a.amount,
      })),
      deposits: depositTxs.map((tx) => ({
        id: tx.id,
        kind: tx.kind as 'OPENING' | 'REFUNDED',
        date: todayInNairobi(tx.createdAt),
        amount: tx.amount < 0n ? -tx.amount : tx.amount,
        paidByMpesaPayout:
          tx.kind === 'REFUNDED' &&
          isDepositRefundPaidByPayout(tx.reference, tx.tenancy.depositSettlement),
        propertyId: tx.tenancy.unit.propertyId,
        tenantName: tenantNameById.get(tx.tenancy.tenantId) ?? '',
        reference: tx.reference,
      })),
      expenses: expenses.map(({ e, posted }) => ({
        id: e.id,
        date: posted.date,
        lateFrom: posted.lateFrom,
        category: e.category,
        name: e.name,
        payee: e.payee,
        amount: e.amount,
        propertyId: e.propertyId,
        hasVendorBill: e.vendorBill !== null,
        vendorBillNumber: e.vendorBill?.number ?? null,
        fundId: e.fundId,
        fundKind: e.fundId ? (fundKindById.get(e.fundId) ?? null) : null,
      })),
      voidedExpenses: voidedExpenses.map((e) => ({
        id: e.id,
        date: todayInNairobi(e.voidedAt!),
        category: e.category,
        name: e.name,
        payee: e.payee,
        amount: e.amount,
        propertyId: e.propertyId,
        hasVendorBill: e.vendorBill !== null,
        vendorBillNumber: e.vendorBill?.number ?? null,
        fundId: e.fundId,
        fundKind: e.fundId ? (fundKindById.get(e.fundId) ?? null) : null,
      })),
      vendorBillsPaid: vendorBillsPaid.map(({ vb, posted }) => ({
        id: vb.id,
        number: vb.number,
        date: posted.date,
        lateFrom: posted.lateFrom,
        amount: vb.amount,
        withholdingAmount: vb.withholdingAmount,
        paidMethod: vb.paidMethod!,
        propertyId: vb.propertyId,
        expenseName: vb.expense.name,
        vendorName: vb.vendor.name,
      })),
      landlordEntries,
      lenderPayments,
      stayPayments: stayPayments.map(({ sp, posted }) => ({
        id: sp.id,
        number: sp.number,
        kind: sp.kind,
        date: posted.date,
        lateFrom: posted.lateFrom,
        method: sp.method,
        channelId: sp.channelId,
        amount: sp.amount,
        propertyId: sp.booking.propertyId,
        bookingCode: sp.booking.code,
        guestName: sp.booking.guest?.name ?? '',
      })),
      voidedStayPayments: voidedStayPayments.map((sp) => ({
        id: sp.id,
        number: sp.number,
        kind: sp.kind,
        date: todayInNairobi(sp.voidedAt!),
        method: sp.method,
        channelId: sp.channelId,
        amount: sp.amount,
        propertyId: sp.booking.propertyId,
        bookingCode: sp.booking.code,
        guestName: sp.booking.guest?.name ?? '',
      })),
      fundAdjustments: fundAdjustments.map(({ adj, posted }) => ({
        id: adj.id,
        date: posted.date,
        lateFrom: posted.lateFrom,
        fundId: adj.fund.id,
        fundName: adj.fund.name,
        fundKind: adj.fund.kind,
        propertyId: adj.fund.propertyId,
        amount: adj.amount,
        memo: adj.memo,
      })),
    };
  }

  async getJournal(rawPeriod: string) {
    requireAllProperties();
    const period = assertValidPeriod(rawPeriod);
    const [chart, appliedEvents] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadAppliedLockEvents(),
    ]);
    const records = await this.loadMonthRecords(period, appliedEvents);
    const entries = buildJournal(records, chart);
    const lock = await this.lockStatusForPeriod(period, journalHash(entries), appliedEvents);
    return {
      period,
      entries,
      totals: journalTotals(entries),
      lock,
    };
  }

  async getTrialBalance(rawPeriod: string) {
    requireAllProperties();
    const period = assertValidPeriod(rawPeriod);
    const [chart, appliedEvents] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadAppliedLockEvents(),
    ]);
    const records = await this.loadMonthRecords(period, appliedEvents);
    const entries = buildJournal(records, chart);
    const tb = buildTrialBalance(entries, chart);
    const lock = await this.lockStatusForPeriod(period, journalHash(entries), appliedEvents);
    return {
      period,
      rows: tb.rows,
      totals: tb.totals,
      lock,
    };
  }

  async exportJournal(q: ExportJournalQueryDto): Promise<BuiltExportFile> {
    requireAllProperties();
    const period = assertValidPeriod(q.period);

    if (q.format === 'pastel' && q.pastelPeriod === undefined) {
      throw AppError.fieldInvalid(
        'pastelPeriod',
        'Pastel period (1–13) is required for Sage Pastel.',
      );
    }
    if (q.format !== 'pastel' && q.pastelPeriod !== undefined) {
      throw AppError.fieldInvalid('pastelPeriod', 'Pastel period is only used for Sage Pastel.');
    }
    if (q.format !== 'iif' && q.dateOrder !== undefined) {
      throw AppError.fieldInvalid(
        'dateOrder',
        'Date order is only used for QuickBooks Desktop (IIF).',
      );
    }

    // 1. Build the journal as getJournal does
    const [chart, records] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadMonthRecords(period),
    ]);
    const entries = buildJournal(records, chart);
    if (entries.length === 0) {
      throw AppError.fieldInvalid('period', 'There are no journal entries in this month.');
    }
    const trialBalance = buildTrialBalance(entries, chart);
    const totals = journalTotals(entries);

    // Load properties named in the month's lines (archived ones included)
    const propertyIds = new Set<string>();
    for (const e of entries) {
      for (const l of e.lines) {
        if (l.propertyId) propertyIds.add(l.propertyId);
      }
    }
    const properties =
      propertyIds.size > 0
        ? await this.db.property.findMany({
            where: { id: { in: [...propertyIds] } },
            select: { id: true, code: true, name: true },
          })
        : [];
    const propertiesById = new Map<string, ExportPropertyInfo>(properties.map((p) => [p.id, p]));

    // 2. Build the file (throws 422 before writing any JournalExport row if Pastel/IIF refuses)
    const file = buildJournalExport(
      { period, entries, trialBalance, chart, propertiesById },
      {
        format: q.format,
        pastelPeriod: q.pastelPeriod,
        dateOrder: q.dateOrder,
      },
    );

    // 3. Record the JournalExport row
    const ctx = orgContext();
    await this.db.journalExport.create({
      data: {
        orgId: ctx.orgId,
        period,
        format: file.format,
        actorId: ctx.userId,
        journalHash: journalHash(entries),
        fileHash: file.fileHash,
        entryCount: entries.length,
        totalDebit: totals.debit,
      },
    });

    // 4. Return the file for the controller to send
    return file;
  }

  async listExports(rawPeriod: string) {
    requireAllProperties();
    const period = assertValidPeriod(rawPeriod);
    const [chart, records, rows] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadMonthRecords(period),
      this.db.journalExport.findMany({
        where: { period },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
      }),
    ]);

    const entries = buildJournal(records, chart);
    const currentHash = journalHash(entries);

    const actorIds = [...new Set(rows.map((r) => r.actorId))];
    const actors =
      actorIds.length > 0
        ? await this.db.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, firstName: true, lastName: true },
          })
        : [];
    const actorNameById = new Map(actors.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));

    return {
      period,
      currentHash,
      exports: rows.map((r) => ({
        id: r.id,
        format: r.format,
        createdAt: r.createdAt.toISOString(),
        actor: { id: r.actorId, name: actorNameById.get(r.actorId) ?? '' },
        entryCount: r.entryCount,
        totalDebit: r.totalDebit,
        journalHash: r.journalHash,
        fileHash: r.fileHash,
        changedSince: r.journalHash !== currentHash,
      })),
    };
  }

  async listLocks() {
    requireAllProperties();
    const [appliedEvents, eventsRaw] = await Promise.all([
      this.loadAppliedLockEvents(),
      this.db.periodLockEvent.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
      }),
    ]);

    const userIds = new Set<string>();
    for (const e of eventsRaw) {
      userIds.add(e.requestedById);
      if (e.decidedById) userIds.add(e.decidedById);
    }
    const users =
      userIds.size > 0
        ? await this.db.user.findMany({
            where: { id: { in: [...userIds] } },
            select: { id: true, firstName: true, lastName: true },
          })
        : [];
    const nameById = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
    const person = (id: string | null) => (id ? { id, name: nameById.get(id) ?? '' } : null);

    const mapEvent = (e: (typeof eventsRaw)[number]) => ({
      id: e.id,
      kind: e.kind,
      throughPeriod: e.throughPeriod,
      status: e.status,
      reason: e.reason,
      requestedBy: person(e.requestedById)!,
      decidedBy: person(e.decidedById),
      decidedAt: e.decidedAt ? e.decidedAt.toISOString() : null,
      appliedAt: e.appliedAt ? e.appliedAt.toISOString() : null,
      createdAt: e.createdAt.toISOString(),
    });

    const events = eventsRaw.map(mapEvent);
    const pending = events.find((e) => e.status === 'PENDING' && e.kind === 'UNLOCK') ?? null;

    return {
      throughPeriod: boundaryAt(appliedEvents, new Date()),
      pending,
      events,
    };
  }

  async lock(dto: LockPeriodDto) {
    requireAllProperties();
    const ctx = orgContext();
    const throughPeriod = dto.throughPeriod.trim();
    if (!PERIOD.test(throughPeriod)) {
      throw AppError.fieldInvalid('throughPeriod', 'Period must be YYYY-MM');
    }
    const currentPeriod = periodOf(todayInNairobi());
    if (throughPeriod >= currentPeriod) {
      throw AppError.fieldInvalid('throughPeriod', 'Only months that have ended can be locked.');
    }

    // The month journals are built before the transaction: up to 24 of them could outlast its
    // timeout while holding the organisation row. The boundary is checked again inside.
    const appliedEvents = await this.loadAppliedLockEvents();
    const currentBoundary = boundaryAt(appliedEvents, new Date());
    if (currentBoundary !== null && throughPeriod <= currentBoundary) {
      throw AppError.fieldInvalid(
        'throughPeriod',
        `Choose a month after ${formatMonthFull(currentBoundary)}.`,
      );
    }

    const monthsToRecord = monthsToRecordForLock(currentBoundary, throughPeriod, 24);
    const chart = await this.loadEffectiveChart();
    const snapshots: {
      period: string;
      journalHash: string;
      entryCount: number;
      totalDebit: bigint;
    }[] = [];
    for (const m of monthsToRecord) {
      const records = await this.loadMonthRecords(m, appliedEvents);
      const entries = buildJournal(records, chart);
      const totals = journalTotals(entries);
      snapshots.push({
        period: m,
        journalHash: journalHash(entries),
        entryCount: entries.length,
        totalDebit: totals.debit,
      });
    }

    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ctx.orgId}::uuid FOR UPDATE`;

      // Applied events are never removed, so a different count means the boundary moved.
      const applied = await tx.periodLockEvent.count({ where: { status: 'APPLIED' } });
      if (applied !== appliedEvents.length) {
        throw AppError.conflict(
          'The books were locked or unlocked while you were working. Reload and try again.',
          'LOCK_BOUNDARY_MOVED',
        );
      }

      const now = new Date();
      const created = await tx.periodLockEvent.create({
        data: {
          orgId: ctx.orgId,
          kind: 'LOCK',
          throughPeriod,
          status: 'APPLIED',
          reason: null,
          requestedById: ctx.userId,
          appliedAt: now,
          months: {
            create: snapshots.map((s) => ({
              orgId: ctx.orgId,
              period: s.period,
              journalHash: s.journalHash,
              entryCount: s.entryCount,
              totalDebit: s.totalDebit,
            })),
          },
        },
      });

      await this.audit.record(
        {
          action: 'accounting.books_lock',
          entity: 'period_lock_event',
          entityId: created.id,
          before: { throughPeriod: currentBoundary },
          after: { throughPeriod, monthsRecorded: snapshots.length },
        },
        tx,
      );
    });

    return this.listLocks();
  }

  async unlock(dto: UnlockPeriodDto) {
    requireAllProperties();
    const ctx = orgContext();
    const target = dto.throughPeriod === null ? null : dto.throughPeriod.trim();
    if (target !== null && !PERIOD.test(target)) {
      throw AppError.fieldInvalid('throughPeriod', 'Period must be YYYY-MM or null');
    }
    const reason = dto.reason.trim();
    if (reason.length < 3 || reason.length > 500) {
      throw AppError.fieldInvalid('reason', 'Reason must be 3 to 500 characters.');
    }

    const rule = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId: ctx.orgId, kind: 'BOOKS_UNLOCK' } },
    });
    const needsApproval = rule !== null;
    if (!needsApproval) {
      requireStepUp();
    }

    let pendingId: string | null = null;
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ctx.orgId}::uuid FOR UPDATE`;

      const appliedEvents = await tx.periodLockEvent.findMany({
        where: { status: 'APPLIED' },
        select: { id: true, status: true, throughPeriod: true, appliedAt: true },
        orderBy: [{ appliedAt: 'asc' }, { id: 'asc' }],
      });
      const currentBoundary = boundaryAt(appliedEvents, new Date());
      if (currentBoundary === null) {
        throw AppError.fieldInvalid('throughPeriod', 'No months are currently locked.');
      }
      if (target !== null && target >= currentBoundary) {
        throw AppError.fieldInvalid(
          'throughPeriod',
          `Choose a month earlier than ${formatMonthFull(currentBoundary)}, or unlock everything.`,
        );
      }

      if (needsApproval) {
        const existingPending = await tx.periodLockEvent.findFirst({
          where: { status: 'PENDING', kind: 'UNLOCK' },
          select: { id: true },
        });
        if (existingPending) {
          throw AppError.conflict(
            'An unlock request is already waiting for approval.',
            'UNLOCK_PENDING',
          );
        }
        const created = await tx.periodLockEvent.create({
          data: {
            orgId: ctx.orgId,
            kind: 'UNLOCK',
            throughPeriod: target,
            status: 'PENDING',
            reason,
            requestedById: ctx.userId,
          },
        });
        pendingId = created.id;
        await this.audit.record(
          {
            action: 'accounting.books_unlock_request',
            entity: 'period_lock_event',
            entityId: created.id,
            before: { throughPeriod: currentBoundary },
            after: { throughPeriod: target, reason },
          },
          tx,
        );
      } else {
        const now = new Date();
        const created = await tx.periodLockEvent.create({
          data: {
            orgId: ctx.orgId,
            kind: 'UNLOCK',
            throughPeriod: target,
            status: 'APPLIED',
            reason,
            requestedById: ctx.userId,
            appliedAt: now,
          },
        });
        await this.audit.record(
          {
            action: 'accounting.books_unlock',
            entity: 'period_lock_event',
            entityId: created.id,
            before: { throughPeriod: currentBoundary },
            after: { throughPeriod: target, reason },
          },
          tx,
        );
      }
    });

    if (pendingId) {
      try {
        const recipients = await this.notifications.findStaffWithPermission(ctx.orgId, {
          permission: 'accounting:manage',
          requireAllProperties: true,
          excludeUserId: ctx.userId,
        });
        const label = target ? `to ${formatMonthFull(target)}` : '(all months)';
        await this.notifications.notifyUsers(recipients, {
          orgId: ctx.orgId,
          kind: 'APPROVALS_PENDING',
          title: `Unlock books ${label}`,
          body: reason,
          actionUrl: '/app/accounting?tab=locks',
        });
      } catch (err) {
        this.log.warn({ err, eventId: pendingId }, 'Books unlock request notification failed');
      }
    }

    return this.listLocks();
  }

  async approveUnlock(id: string) {
    requireAllProperties();
    const ctx = orgContext();
    const existing = await this.db.periodLockEvent.findFirst({ where: { id } });
    if (!existing) throw AppError.notFound('Unlock request');
    if (existing.kind !== 'UNLOCK' || existing.status !== 'PENDING') {
      throw AppError.conflict('Only a pending unlock request can be approved.', 'UNLOCK_STATE');
    }
    if (existing.requestedById === ctx.userId) {
      throw AppError.conflict(
        'Someone other than the person who asked must approve it',
        'SAME_PERSON',
      );
    }
    requireStepUp();

    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ctx.orgId}::uuid FOR UPDATE`;

      const live = await tx.periodLockEvent.findFirst({ where: { id } });
      if (!live || live.kind !== 'UNLOCK' || live.status !== 'PENDING') {
        throw AppError.conflict('This unlock request has already been decided.', 'UNLOCK_STATE');
      }

      const appliedEvents = await tx.periodLockEvent.findMany({
        where: { status: 'APPLIED' },
        select: { id: true, status: true, throughPeriod: true, appliedAt: true },
        orderBy: [{ appliedAt: 'asc' }, { id: 'asc' }],
      });
      const currentBoundary = boundaryAt(appliedEvents, new Date());
      if (
        currentBoundary === null ||
        (live.throughPeriod !== null && live.throughPeriod >= currentBoundary)
      ) {
        throw AppError.conflict(
          'The lock boundary has already moved past this request.',
          'LOCK_BOUNDARY_MOVED',
        );
      }

      const now = new Date();
      await tx.periodLockEvent.update({
        where: { id: live.id },
        data: {
          status: 'APPLIED',
          decidedById: ctx.userId,
          decidedAt: now,
          appliedAt: now,
        },
      });

      await this.audit.record(
        {
          action: 'accounting.books_unlock_approve',
          entity: 'period_lock_event',
          entityId: live.id,
          before: { throughPeriod: currentBoundary, status: 'PENDING' },
          after: { throughPeriod: live.throughPeriod, status: 'APPLIED' },
        },
        tx,
      );
    });

    return this.listLocks();
  }

  async rejectUnlock(id: string) {
    requireAllProperties();
    const ctx = orgContext();

    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "organizations" WHERE "id" = ${ctx.orgId}::uuid FOR UPDATE`;

      const live = await tx.periodLockEvent.findFirst({ where: { id } });
      if (!live) throw AppError.notFound('Unlock request');
      if (live.kind !== 'UNLOCK' || live.status !== 'PENDING') {
        throw AppError.conflict('Only a pending unlock request can be rejected.', 'UNLOCK_STATE');
      }

      await tx.periodLockEvent.update({
        where: { id: live.id },
        data: {
          status: 'REJECTED',
          decidedById: ctx.userId,
          decidedAt: new Date(),
        },
      });

      await this.audit.record(
        {
          action: 'accounting.books_unlock_reject',
          entity: 'period_lock_event',
          entityId: live.id,
          before: { status: 'PENDING' },
          after: { status: 'REJECTED' },
        },
        tx,
      );
    });

    return this.listLocks();
  }
}

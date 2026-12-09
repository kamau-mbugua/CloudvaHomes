import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { covers } from '../agency/agency-math.js';
import { PAID_DIRECTLY_TO_LANDLORD_MEMO } from '../agency/landlord-ledger.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { PERIOD, periodOf, todayInNairobi } from '../billing/billing-math.js';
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
import type { ExportJournalQueryDto, PutChartDto } from './accounting.dto.js';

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
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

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

  private async loadMonthRecords(period: string): Promise<JournalRecords> {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { kind: true },
    });
    const isAgency = org.kind === 'AGENCY';

    // monthBounds returns inclusive [start, end] date-only bounds for YYYY-MM.
    const { start: fromDate, end: toDate } = monthBounds(period);
    const fromDateStr = formatDateOnly(fromDate);
    const toDateStr = formatDateOnly(toDate);
    const nextMonthStart = new Date(toDate.getTime() + 86_400_000);
    const fromTs = new Date(`${fromDateStr}T00:00:00+03:00`);
    const toTsExclusive = new Date(`${formatDateOnly(nextMonthStart)}T00:00:00+03:00`);

    // Known limit (phase 24 slice 1): expenses are edited in place, so a past month's journal
    // can change after the event. Period locking (slice 4) closes this.
    const [
      properties,
      chargeTypes,
      funds,
      agreementsRaw,
      issuedInvoices,
      voidedInvoices,
      creditNotes,
      payments,
      allocations,
      depositTxs,
      expenses,
      voidedExpenses,
      vendorBillsPaid,
      stayPayments,
      voidedStayPayments,
      fundAdjustments,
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
        where: { issueDate: { gte: fromDate, lte: toDate } },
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
        where: { receivedAt: { gte: fromDate, lte: toDate } },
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
          ],
        },
        include: {
          payment: { select: { number: true, receivedAt: true } },
          invoice: { select: { number: true, issueDate: true, propertyId: true, tenantId: true } },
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
        where: { incurredOn: { gte: fromDate, lte: toDate } },
        include: { vendorBill: { select: { id: true, number: true } } },
      }),
      this.db.expense.findMany({
        where: { voidedAt: { gte: fromTs, lt: toTsExclusive } },
        include: { vendorBill: { select: { id: true, number: true } } },
      }),
      this.db.vendorBill.findMany({
        where: { status: 'PAID', paidOn: { gte: fromDate, lte: toDate } },
        include: {
          vendor: { select: { name: true } },
          expense: { select: { name: true } },
        },
      }),
      this.db.stayPayment.findMany({
        where: { receivedAt: { gte: fromTs, lt: toTsExclusive } },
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
        where: {
          kind: 'ADJUSTMENT',
          occurredAt: { gte: fromDate, lte: toDate },
          fund: { kind: { in: [...HELD_FUND_KINDS] } },
        },
        include: {
          fund: { select: { id: true, name: true, kind: true, propertyId: true } },
        },
      }),
    ]);

    const issuedInvoiceIds = issuedInvoices.map((i) => i.id);
    const landlordEntriesRaw = isAgency
      ? await this.db.landlordLedgerEntry.findMany({
          where: {
            bucket: 'PAYABLE',
            OR: [
              { occurredAt: { gte: fromDate, lte: toDate } },
              ...(issuedInvoiceIds.length > 0
                ? [
                    {
                      kind: 'COLLECTION' as const,
                      invoiceId: { in: issuedInvoiceIds },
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
    for (const inv of issuedInvoices) tenantIds.add(inv.tenantId);
    for (const inv of voidedInvoices) tenantIds.add(inv.tenantId);
    for (const cn of creditNotes) tenantIds.add(cn.invoice.tenantId);
    for (const p of payments) tenantIds.add(p.tenantId);
    for (const a of allocations) tenantIds.add(a.invoice.tenantId);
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
            select: { id: true, number: true, issueDate: true },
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

    const mapInvoice = (inv: (typeof issuedInvoices)[number]): JournalInvoiceRecord => {
      const issueDate = formatDateOnly(inv.issueDate);
      return {
        id: inv.id,
        number: inv.number,
        issueDate,
        voidedDate: inv.voidedAt ? todayInNairobi(inv.voidedAt) : null,
        propertyId: inv.propertyId,
        isLandlordProperty: isLandlordProp(inv.propertyId),
        holdDeposits: holdDepositsFor(inv.propertyId, issueDate),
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
      };
    };

    const landlordEntries: JournalLandlordEntryRecord[] = [];
    for (const le of landlordEntriesRaw) {
      const occurredAt = formatDateOnly(le.occurredAt);
      const inv = le.invoiceId ? leInvoiceById.get(le.invoiceId) : undefined;
      const invoiceIssueDate = inv ? formatDateOnly(inv.issueDate) : null;
      if (le.kind === 'COLLECTION' && invoiceIssueDate) {
        const postDate = invoiceIssueDate > occurredAt ? invoiceIssueDate : occurredAt;
        if (postDate < fromDateStr || postDate > toDateStr) continue;
      }
      const pay = le.paymentId ? lePaymentById.get(le.paymentId) : undefined;
      const exp = le.expenseId ? leExpenseById.get(le.expenseId) : undefined;
      const rem = le.remittanceId ? leRemittanceById.get(le.remittanceId) : undefined;
      const number =
        le.kind === 'REMITTANCE'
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

    return {
      invoices: issuedInvoices.map(mapInvoice),
      voidedInvoices: voidedInvoices.map(mapInvoice),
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
      payments: payments.map((p) => ({
        id: p.id,
        number: p.number,
        date: formatDateOnly(p.receivedAt),
        method: p.method,
        channelId: p.channelId,
        amount: p.amount,
        tenantName: tenantNameById.get(p.tenantId) ?? '',
      })),
      allocations: allocations.map((a) => ({
        id: a.id,
        paymentNumber: a.payment.number,
        paymentDate: formatDateOnly(a.payment.receivedAt),
        invoiceNumber: a.invoice.number,
        invoiceIssueDate: formatDateOnly(a.invoice.issueDate),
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
      expenses: expenses.map((e) => ({
        id: e.id,
        date: formatDateOnly(e.incurredOn),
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
      vendorBillsPaid: vendorBillsPaid
        .filter((vb) => vb.paidOn !== null && vb.paidMethod !== null)
        .map((vb) => ({
          id: vb.id,
          number: vb.number,
          date: formatDateOnly(vb.paidOn!),
          amount: vb.amount,
          withholdingAmount: vb.withholdingAmount,
          paidMethod: vb.paidMethod!,
          propertyId: vb.propertyId,
          expenseName: vb.expense.name,
          vendorName: vb.vendor.name,
        })),
      landlordEntries,
      stayPayments: stayPayments.map((sp) => ({
        id: sp.id,
        number: sp.number,
        kind: sp.kind,
        date: todayInNairobi(sp.receivedAt),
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
      fundAdjustments: fundAdjustments.map((adj) => ({
        id: adj.id,
        date: formatDateOnly(adj.occurredAt),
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
    const [chart, records] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadMonthRecords(period),
    ]);
    const entries = buildJournal(records, chart);
    return {
      period,
      entries,
      totals: journalTotals(entries),
    };
  }

  async getTrialBalance(rawPeriod: string) {
    requireAllProperties();
    const period = assertValidPeriod(rawPeriod);
    const [chart, records] = await Promise.all([
      this.loadEffectiveChart(),
      this.loadMonthRecords(period),
    ]);
    const entries = buildJournal(records, chart);
    const tb = buildTrialBalance(entries, chart);
    return {
      period,
      rows: tb.rows,
      totals: tb.totals,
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
}

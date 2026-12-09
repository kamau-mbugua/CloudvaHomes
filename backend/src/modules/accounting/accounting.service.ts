import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { PERIOD, periodOf, todayInNairobi } from '../billing/billing-math.js';
import { requireAllProperties } from '../portfolio/property-scope.js';
import { monthBounds } from '../reports/report-math.js';
import {
  buildEffectiveChart,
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
  type JournalRecords,
} from './journal-math.js';
import type { PutChartDto } from './accounting.dto.js';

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
    const [channels, chargeTypes] = await Promise.all([
      this.db.paymentChannel.findMany({
        select: { id: true, name: true, shortcode: true, kind: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.chargeType.findMany({
        select: { name: true },
        orderBy: [{ name: 'asc' }],
      }),
    ]);

    return {
      channels: channels.map((c) => ({
        id: c.id,
        kind: c.kind,
        label: c.shortcode && !c.name.includes(c.shortcode) ? `${c.name} (${c.shortcode})` : c.name,
      })),
      chargeNames: chargeTypes.map((c) => c.name),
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
    const nextMonthStart = new Date(toDate.getTime() + 86_400_000);
    const fromTs = new Date(`${formatDateOnly(fromDate)}T00:00:00+03:00`);
    const toTsExclusive = new Date(`${formatDateOnly(nextMonthStart)}T00:00:00+03:00`);

    // Known limit (phase 24 slice 1): expenses are edited in place, so a past month's journal
    // can change after the event. Period locking (slice 4) closes this.
    const [
      properties,
      chargeTypes,
      issuedInvoices,
      voidedInvoices,
      creditNotes,
      payments,
      allocations,
      depositTxs,
      expenses,
      voidedExpenses,
      vendorBillsPaid,
    ] = await Promise.all([
      this.db.property.findMany({ select: { id: true, landlordId: true } }),
      this.db.chargeType.findMany({ select: { id: true, name: true } }),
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
    ]);

    const tenantIds = new Set<string>();
    for (const inv of issuedInvoices) tenantIds.add(inv.tenantId);
    for (const inv of voidedInvoices) tenantIds.add(inv.tenantId);
    for (const cn of creditNotes) tenantIds.add(cn.invoice.tenantId);
    for (const p of payments) tenantIds.add(p.tenantId);
    for (const a of allocations) tenantIds.add(a.invoice.tenantId);
    for (const d of depositTxs) tenantIds.add(d.tenancy.tenantId);

    const tenants =
      tenantIds.size > 0
        ? await this.db.tenant.findMany({
            where: { id: { in: [...tenantIds] } },
            select: { id: true, firstName: true, lastName: true },
          })
        : [];
    const tenantNameById = new Map(
      tenants.map((t) => [t.id, `${t.firstName} ${t.lastName}`.trim()]),
    );
    const landlordByProperty = new Map(properties.map((p) => [p.id, p.landlordId]));
    const chargeNameById = new Map(chargeTypes.map((c) => [c.id, c.name]));

    const isLandlordProp = (propertyId: string) =>
      isAgency && (landlordByProperty.get(propertyId) ?? null) !== null;

    const mapInvoice = (inv: (typeof issuedInvoices)[number]): JournalInvoiceRecord => ({
      id: inv.id,
      number: inv.number,
      issueDate: formatDateOnly(inv.issueDate),
      voidedDate: inv.voidedAt ? todayInNairobi(inv.voidedAt) : null,
      propertyId: inv.propertyId,
      isLandlordProperty: isLandlordProp(inv.propertyId),
      lateFeeKeptBy: inv.lateFeeKeptBy,
      tenantName: tenantNameById.get(inv.tenantId) ?? '',
      total: inv.total,
      lines: inv.lines.map((l) => ({
        kind: l.kind,
        amount: l.amount,
        refundable: l.refundable,
        chargeTypeName: l.chargeTypeId ? (chargeNameById.get(l.chargeTypeId) ?? null) : null,
      })),
    });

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
}

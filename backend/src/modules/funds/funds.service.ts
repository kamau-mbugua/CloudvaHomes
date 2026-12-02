import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, isDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toCsv } from '../../common/http/csv.js';
import { Prisma, type Fund, type FundBudget } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { PERIOD, periodOf, todayInNairobi } from '../billing/billing-math.js';
import { PropertiesService } from '../portfolio/properties/properties.service.js';
import { assignedPropertyScope } from '../portfolio/property-scope.js';
import { OWNING } from '../portfolio/units/units.service.js';
import { monthBounds } from '../reports/report-math.js';
import { FundLedgerService } from './fund-ledger.service.js';
import { apportionBudget, budgetStartPeriod, type ApportionUnit } from './fund-math.js';
import type {
  CreateFundDto,
  FundAdjustmentDto,
  FundStatementQueryDto,
  ListFundsQueryDto,
  PreviewBudgetDto,
  SaveBudgetDto,
  UpdateFundDto,
} from './funds.dto.js';

function parseUnitTypeAmounts(
  raw: Record<string, number> | undefined,
): Record<string, bigint> | null {
  if (raw === undefined) return null;
  const out: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1_000_000_000_000) {
      throw new AppError(422, 'VALIDATION_FAILED', `Invalid unit-type amount for ${k}`, [
        { field: 'unitTypeAmounts', message: `Invalid unit-type amount for ${k}` },
      ]);
    }
    out[k] = BigInt(v);
  }
  return out;
}

function serializeUnitTypeAmounts(map: Record<string, bigint>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(map)) out[k] = Number(v);
  return out;
}

function viewBudget(b: FundBudget) {
  return {
    id: b.id,
    fundId: b.fundId,
    year: b.year,
    amount: b.amount,
    basis: b.basis,
    everyMonths: b.everyMonths,
    unitTypeAmounts: (b.unitTypeAmounts as Record<string, number> | null) ?? null,
    chargeTypeId: b.chargeTypeId,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

function parseBound(raw: string, which: 'start' | 'end', field: string): Date {
  const t = raw.trim();
  if (PERIOD.test(t)) {
    return which === 'start' ? monthBounds(t).start : monthBounds(t).end;
  }
  if (isDateOnly(t)) {
    return parseDateOnly(t);
  }
  throw new AppError(422, 'VALIDATION_FAILED', `${field} must be YYYY-MM-DD or YYYY-MM`, [
    { field, message: `${field} must be YYYY-MM-DD or YYYY-MM` },
  ]);
}

@Injectable()
export class FundsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly properties: PropertiesService,
    private readonly ledger: FundLedgerService,
  ) {}

  private async assertNotHost(): Promise<void> {
    const org = await this.db.organization.findUnique({
      where: { id: orgContext().orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have estate funds", 'HOST_ORG_NO_FUNDS');
    }
  }

  private async findFund(id: string): Promise<Fund & { budgets: FundBudget[] }> {
    await this.assertNotHost();
    const f = await this.db.fund.findFirst({
      where: { id, property: assignedPropertyScope() },
      include: { budgets: { orderBy: { year: 'asc' } } },
    });
    if (!f) throw AppError.notFound('Fund');
    return f;
  }

  private async viewFunds(rows: (Fund & { budgets: FundBudget[] })[]) {
    const bal = await this.ledger.balances(rows.map((r) => r.id));
    return rows.map((f) => ({
      id: f.id,
      propertyId: f.propertyId,
      name: f.name,
      kind: f.kind,
      status: f.status,
      balance: bal.get(f.id) ?? 0n,
      budgets: f.budgets.map(viewBudget),
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    }));
  }

  async list(q: ListFundsQueryDto) {
    await this.assertNotHost();
    const rows = await this.db.fund.findMany({
      where: {
        property: assignedPropertyScope(),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      include: { budgets: { orderBy: { year: 'asc' } } },
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
    });
    return this.viewFunds(rows);
  }

  async create(dto: CreateFundDto) {
    await this.assertNotHost();
    const property = await this.properties.find(dto.propertyId);
    if (property.mode === 'RENTAL') {
      const msg = 'Funds can only be created on estate or sectional properties.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'propertyId', message: msg }]);
    }
    const { orgId } = orgContext();
    try {
      const created = await this.db.$transaction(async (tx) => {
        const f = await tx.fund.create({
          data: {
            orgId,
            propertyId: property.id,
            name: dto.name.trim(),
            kind: dto.kind,
          },
          include: { budgets: { orderBy: { year: 'asc' } } },
        });
        await this.audit.record(
          {
            action: 'fund.create',
            entity: 'fund',
            entityId: f.id,
            after: { propertyId: f.propertyId, name: f.name, kind: f.kind, status: f.status },
          },
          tx,
        );
        return f;
      });
      return (await this.viewFunds([created]))[0]!;
    } catch (e) {
      if (violatesUnique(e, 'name')) {
        throw AppError.conflict(
          'Another fund on this property already uses that name',
          'NAME_TAKEN',
        );
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateFundDto) {
    const before = await this.findFund(id);
    const nextStatus = dto.archive ? 'INACTIVE' : dto.status;
    const currentYear = Number(todayInNairobi().slice(0, 4));

    try {
      const updated = await this.db.$transaction(async (tx) => {
        if (nextStatus === 'INACTIVE' && before.status === 'ACTIVE') {
          const budgetCount = await tx.fundBudget.count({
            where: { fundId: id, year: { gte: currentYear } },
          });
          const activeChargeCount = await tx.chargeType.count({
            where: { fundId: id, status: 'ACTIVE' },
          });
          const openLevyCount = await tx.levy.count({
            where: {
              fundId: id,
              OR: [
                { status: 'DRAFT' },
                { status: 'ISSUED', charges: { some: { invoiceId: null } } },
              ],
            },
          });
          if (budgetCount > 0 || activeChargeCount > 0 || openLevyCount > 0) {
            throw AppError.conflict(
              'This fund is referenced by a current budget, an active charge type, or an open special levy.',
              'FUND_IN_USE',
            );
          }
        }
        const f = await tx.fund.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          },
          include: { budgets: { orderBy: { year: 'asc' } } },
        });
        await this.audit.record(
          {
            action: 'fund.update',
            entity: 'fund',
            entityId: id,
            before: { name: before.name, status: before.status },
            after: { name: f.name, status: f.status },
          },
          tx,
        );
        return f;
      });
      return (await this.viewFunds([updated]))[0]!;
    } catch (e) {
      if (violatesUnique(e, 'name')) {
        throw AppError.conflict(
          'Another fund on this property already uses that name',
          'NAME_TAKEN',
        );
      }
      throw e;
    }
  }

  private async loadApportionUnits(propertyId: string): Promise<ApportionUnit[]> {
    const units = await this.db.unit.findMany({
      where: { propertyId, status: 'ACTIVE' },
      include: {
        unitType: { select: { id: true, name: true } },
        tenancies: {
          where: { ...OWNING },
          select: { id: true, quotaBps: true },
          take: 1,
        },
      },
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
    });
    return units.map((u) => {
      const owner = u.tenancies[0];
      return {
        id: u.id,
        number: u.number,
        sizeSqft: u.sizeSqft,
        unitTypeId: u.unitTypeId,
        unitTypeName: u.unitType?.name ?? null,
        hasCurrentOwner: Boolean(owner),
        ownerQuotaBps: owner?.quotaBps ?? null,
      };
    });
  }

  async previewBudget(id: string, dto: PreviewBudgetDto) {
    const fund = await this.findFund(id);
    const everyMonths = dto.everyMonths ?? 1;
    const unitTypeAmounts = parseUnitTypeAmounts(dto.unitTypeAmounts);
    const units = await this.loadApportionUnits(fund.propertyId);
    const res = apportionBudget({
      basis: dto.basis,
      everyMonths,
      yearlyAmount: dto.amount !== undefined ? BigInt(dto.amount) : null,
      unitTypeAmounts,
      units,
    });
    if (!res.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', res.message, [
        { field: res.field, message: res.message },
      ]);
    }
    const todayPeriod = periodOf(todayInNairobi());
    const targetYear = dto.year ?? Number(todayPeriod.slice(0, 4));
    return {
      fundId: fund.id,
      basis: dto.basis,
      everyMonths,
      yearlyAmount: res.yearlyAmount,
      periodTotal: res.periodTotal,
      fromPeriod: budgetStartPeriod(todayPeriod, targetYear),
      rows: res.rows,
    };
  }

  async saveBudget(id: string, year: number, dto: SaveBudgetDto) {
    const fund = await this.findFund(id);
    if (fund.status !== 'ACTIVE') {
      throw AppError.conflict('Archived funds cannot have budgets saved on them.', 'FUND_ARCHIVED');
    }
    const today = todayInNairobi();
    const currentYear = Number(today.slice(0, 4));
    if (!Number.isInteger(year) || year < currentYear || year > currentYear + 5) {
      const msg = `Budget year must be between ${currentYear} and ${currentYear + 5}.`;
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'year', message: msg }]);
    }

    const everyMonths = dto.everyMonths ?? 1;
    const unitTypeAmounts = parseUnitTypeAmounts(dto.unitTypeAmounts);
    const units = await this.loadApportionUnits(fund.propertyId);
    const res = apportionBudget({
      basis: dto.basis,
      everyMonths,
      yearlyAmount: dto.amount !== undefined ? BigInt(dto.amount) : null,
      unitTypeAmounts,
      units,
    });
    if (!res.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', res.message, [
        { field: res.field, message: res.message },
      ]);
    }

    const ctx = orgContext();
    const fromPeriod = budgetStartPeriod(periodOf(today), year);

    try {
      const saved = await this.db.$transaction(async (tx) => {
        const existingBudget = await tx.fundBudget.findFirst({
          where: { fundId: fund.id },
          select: { chargeTypeId: true },
        });

        let chargeTypeId: string;
        if (existingBudget) {
          chargeTypeId = existingBudget.chargeTypeId;
          // Reuse one ChargeType per fund across years. Do NOT overwrite ChargeType.everyMonths
          // with a future year's frequency; InvoiceBuilder reads FundBudget.everyMonths for the
          // period's year so current-year billing stays untouched.
          await tx.chargeType.update({
            where: { id: chargeTypeId },
            data: {
              status: 'ACTIVE',
              ...(dto.billTo ? { billTo: dto.billTo } : {}),
              ...(year === currentYear ? { everyMonths } : {}),
            },
          });
        } else {
          const charge = await tx.chargeType.create({
            data: {
              orgId: ctx.orgId,
              propertyId: fund.propertyId,
              name: dto.chargeName?.trim() || `${fund.name} contribution`,
              kind: 'FIXED',
              amount: null,
              billTo: dto.billTo ?? 'OWNER',
              fundId: fund.id,
              everyMonths,
              unitIds: [],
              status: 'ACTIVE',
            },
          });
          chargeTypeId = charge.id;
        }

        const storedUnitTypes =
          dto.basis === 'UNIT_TYPE' && unitTypeAmounts
            ? serializeUnitTypeAmounts(unitTypeAmounts)
            : Prisma.DbNull;

        const budget = await tx.fundBudget.upsert({
          where: { fundId_year: { fundId: fund.id, year } },
          create: {
            orgId: ctx.orgId,
            fundId: fund.id,
            year,
            amount: res.yearlyAmount,
            basis: dto.basis,
            everyMonths,
            unitTypeAmounts: storedUnitTypes,
            chargeTypeId,
            createdById: ctx.userId,
          },
          update: {
            amount: res.yearlyAmount,
            basis: dto.basis,
            everyMonths,
            unitTypeAmounts: storedUnitTypes,
            chargeTypeId,
            createdById: ctx.userId,
          },
        });

        if (fromPeriod !== null) {
          await tx.chargeUnitAmount.deleteMany({
            where: { chargeTypeId, fromPeriod },
          });
          await tx.chargeUnitAmount.createMany({
            data: res.rows.map((r) => ({
              orgId: ctx.orgId,
              chargeTypeId,
              unitId: r.unitId,
              fromPeriod,
              amount: r.amount,
              budgetId: budget.id,
            })),
          });
        }

        await this.audit.record(
          {
            action: 'fund.budget_save',
            entity: 'fund',
            entityId: fund.id,
            after: {
              year,
              basis: dto.basis,
              total: res.yearlyAmount,
              unitCount: res.rows.length,
            },
          },
          tx,
        );

        return budget;
      });

      return {
        ...viewBudget(saved),
        periodTotal: res.periodTotal,
        fromPeriod,
        rows: res.rows,
      };
    } catch (e) {
      if (violatesUnique(e, 'name')) {
        throw AppError.conflict(
          'Another charge on this property already uses that name. Pass a custom chargeName.',
          'NAME_TAKEN',
        );
      }
      throw e;
    }
  }

  async adjust(id: string, dto: FundAdjustmentDto) {
    const fund = await this.findFund(id);
    if (fund.status !== 'ACTIVE') {
      throw AppError.conflict('Archived funds cannot be adjusted.', 'FUND_ARCHIVED');
    }
    const memo = dto.memo.trim();
    if (!memo) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Memo is required', [
        { field: 'memo', message: 'Memo is required' },
      ]);
    }
    if (dto.amount === 0) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Adjustment amount cannot be zero', [
        { field: 'amount', message: 'Adjustment amount cannot be zero' },
      ]);
    }
    const occurredAt = dto.date ?? todayInNairobi();
    const amount = BigInt(dto.amount);
    const ctx = orgContext();

    await this.db.$transaction(async (tx) => {
      await this.ledger.write(tx, {
        orgId: ctx.orgId,
        fundId: fund.id,
        kind: 'ADJUSTMENT',
        amount,
        occurredAt,
        memo,
        userId: ctx.userId,
      });
      await this.audit.record(
        {
          action: 'fund.adjust',
          entity: 'fund',
          entityId: fund.id,
          after: { amount, date: occurredAt, memo },
        },
        tx,
      );
    });

    const bal = await this.ledger.balances([fund.id]);
    return {
      fundId: fund.id,
      amount,
      date: occurredAt,
      memo,
      balance: bal.get(fund.id) ?? 0n,
    };
  }

  async statement(id: string, q: FundStatementQueryDto) {
    const fund = await this.findFund(id);
    const property = await this.db.property.findUniqueOrThrow({
      where: { id: fund.propertyId },
      select: { id: true, code: true, name: true },
    });

    const today = parseDateOnly(todayInNairobi());
    let start: Date;
    let end: Date;

    if (q.from) {
      start = parseBound(q.from, 'start', 'from');
    } else {
      const earliest = await this.db.fundLedgerEntry.findFirst({
        where: { fundId: fund.id },
        orderBy: { occurredAt: 'asc' },
        select: { occurredAt: true },
      });
      start = earliest ? earliest.occurredAt : today;
    }

    if (q.to) {
      end = parseBound(q.to, 'end', 'to');
    } else {
      const latest = await this.db.fundLedgerEntry.findFirst({
        where: { fundId: fund.id },
        orderBy: { occurredAt: 'desc' },
        select: { occurredAt: true },
      });
      end = latest && latest.occurredAt > today ? latest.occurredAt : today;
    }

    if (start > end) {
      const msg = 'The start date must not be after the end date.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'from', message: msg }]);
    }

    const [openAgg, rawEntries] = await Promise.all([
      this.db.fundLedgerEntry.aggregate({
        where: { fundId: fund.id, occurredAt: { lt: start } },
        _sum: { amount: true },
      }),
      this.db.fundLedgerEntry.findMany({
        where: { fundId: fund.id, occurredAt: { gte: start, lte: end } },
        orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        include: {
          invoice: {
            select: {
              id: true,
              number: true,
              tenancy: { select: { unit: { select: { id: true, number: true } } } },
            },
          },
          payment: { select: { id: true, number: true } },
          expense: { select: { id: true, name: true, category: true } },
        },
      }),
    ]);

    const openingBalance = openAgg._sum.amount ?? 0n;
    let running = openingBalance;
    let contributions = 0n;
    let expenses = 0n;
    let adjustments = 0n;

    const entries = rawEntries.map((e) => {
      running += e.amount;
      if (e.kind === 'CONTRIBUTION') contributions += e.amount;
      else if (e.kind === 'EXPENSE') expenses += e.amount;
      else adjustments += e.amount;

      const unitNumber = e.invoice?.tenancy.unit.number ?? null;
      const invoiceNumber = e.invoice?.number ?? null;
      const paymentNumber = e.payment?.number ?? null;
      const expenseName = e.expense?.name ?? null;

      let description: string;
      if (e.kind === 'CONTRIBUTION') {
        const invPart = invoiceNumber ? `Invoice ${invoiceNumber}` : 'Invoice';
        const unitPart = unitNumber ? ` (Unit ${unitNumber})` : '';
        description = e.amount < 0n ? `Reversal — ${invPart}${unitPart}` : `${invPart}${unitPart}`;
      } else if (e.kind === 'EXPENSE') {
        description = e.memo ?? expenseName ?? 'Expense';
      } else {
        description = e.memo ?? 'Adjustment';
      }

      return {
        id: e.id,
        date: formatDateOnly(e.occurredAt),
        kind: e.kind,
        description,
        amount: e.amount,
        balance: running,
        invoiceId: e.invoiceId,
        invoiceNumber,
        unitNumber,
        paymentId: e.paymentId,
        paymentNumber,
        expenseId: e.expenseId,
        expenseName,
        memo: e.memo,
        createdAt: e.createdAt,
      };
    });

    return {
      fund: { id: fund.id, name: fund.name, kind: fund.kind, status: fund.status },
      property,
      from: formatDateOnly(start),
      to: formatDateOnly(end),
      openingBalance,
      entries,
      totals: {
        contributions,
        expenses,
        adjustments,
      },
      closingBalance: running,
    };
  }

  statementCsv(s: Awaited<ReturnType<FundsService['statement']>>): string {
    return toCsv(
      ['Date', 'Type', 'Description', 'Amount (KES)', 'Balance (KES)'],
      [
        [s.from, 'OPENING', 'Opening balance', null, s.openingBalance],
        ...s.entries.map((e) => [e.date, e.kind, e.description, e.amount, e.balance]),
        [s.to, 'CLOSING', 'Closing balance', null, s.closingBalance],
      ],
    );
  }
}

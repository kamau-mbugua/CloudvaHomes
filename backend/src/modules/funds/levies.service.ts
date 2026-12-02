import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  currentContext,
  emptyContext,
  runWithContext,
} from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { Prisma } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { periodOf, todayInNairobi } from '../billing/billing-math.js';
import { InvoiceIssuer } from '../billing/invoices/invoice-issuer.js';
import { optionalText } from '../portfolio/fields.js';
import { PropertiesService } from '../portfolio/properties/properties.service.js';
import { assignedPropertyScope } from '../portfolio/property-scope.js';
import { OWNING } from '../portfolio/units/units.service.js';
import type { ApportionUnit } from './fund-math.js';
import { apportionLevy, levyLineDescription } from './levy-math.js';
import type {
  CancelLevyDto,
  CreateLevyDto,
  ListLeviesQueryDto,
  PreviewLevyDto,
  UpdateLevyDto,
} from './levies.dto.js';

function parseUnitTypeAmounts(
  raw: Record<string, number> | null | undefined,
): Record<string, bigint> | null {
  if (raw === undefined || raw === null) return null;
  const out: Record<string, bigint> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1_000_000_000_000) {
      const msg = `Invalid unit-type amount for ${k}`;
      throw new AppError(422, 'VALIDATION_FAILED', msg, [
        { field: 'unitTypeAmounts', message: msg },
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

const LIST_INCLUDE = {
  fund: { select: { id: true, name: true, kind: true, status: true } },
  charges: {
    select: {
      id: true,
      unitId: true,
      amount: true,
      invoiceId: true,
      instalment: { select: { issueOn: true } },
      invoice: {
        select: { id: true, total: true, amountPaid: true, creditedAmount: true, status: true },
      },
    },
  },
} satisfies Prisma.LevyInclude;

type LevyListRow = Prisma.LevyGetPayload<{ include: typeof LIST_INCLUDE }>;

@Injectable()
export class LeviesService {
  private readonly log = new Logger(LeviesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly properties: PropertiesService,
    private readonly issuer: InvoiceIssuer,
  ) {}

  private async assertNotHost(): Promise<void> {
    const org = await this.db.organization.findUnique({
      where: { id: orgContext().orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have special levies", 'HOST_ORG_NO_LEVIES');
    }
  }

  private async checkPropertyAndFund(propertyId: string, fundId: string) {
    const property = await this.properties.find(propertyId);
    if (property.mode === 'RENTAL') {
      const msg = 'Special levies can only be created on estate or sectional properties.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'propertyId', message: msg }]);
    }
    const fund = await this.db.fund.findFirst({
      where: { id: fundId, propertyId },
      select: { id: true, name: true, status: true },
    });
    if (!fund) {
      const msg = 'Fund does not belong to that property.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'fundId', message: msg }]);
    }
    if (fund.status !== 'ACTIVE') {
      const msg = 'Fund is archived.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'fundId', message: msg }]);
    }
    return { property, fund };
  }

  private assertNotInPast(firstIssueOn: string, today: string) {
    if (firstIssueOn < today) {
      const msg = 'First issue date cannot be before today.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'firstIssueOn', message: msg }]);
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

  private viewSummary(
    l: LevyListRow,
    ownedUnitIds: Set<string>,
    ownerCount: number,
    today: string,
  ) {
    let billedAmount = 0n;
    let collectedAmount = 0n;
    let billedChargesCount = 0;
    let waitingOwnerCount = 0;

    for (const c of l.charges) {
      if (c.invoiceId && c.invoice) {
        billedChargesCount += 1;
        if (c.invoice.status !== 'VOID') {
          billedAmount += c.invoice.total;
          collectedAmount += c.invoice.amountPaid;
        }
      } else if (
        l.status === 'ISSUED' &&
        formatDateOnly(c.instalment.issueOn) <= today &&
        !ownedUnitIds.has(c.unitId)
      ) {
        waitingOwnerCount += 1;
      }
    }

    return {
      id: l.id,
      propertyId: l.propertyId,
      fundId: l.fundId,
      fund: { id: l.fund.id, name: l.fund.name, kind: l.fund.kind },
      name: l.name,
      reason: l.reason,
      total: l.total,
      basis: l.basis,
      unitTypeAmounts: (l.unitTypeAmounts as Record<string, number> | null) ?? null,
      instalments: l.instalments,
      firstIssueOn: formatDateOnly(l.firstIssueOn),
      chargeTypeId: l.chargeTypeId,
      status: l.status,
      issuedAt: l.issuedAt,
      cancelledAt: l.cancelledAt,
      cancelReason: l.cancelReason,
      ownerCount,
      billedAmount,
      collectedAmount,
      billedChargesCount,
      totalChargesCount: l.charges.length,
      waitingOwnerCount,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    };
  }

  async list(q: ListLeviesQueryDto) {
    await this.assertNotHost();
    const today = todayInNairobi();
    const rows = await this.db.levy.findMany({
      where: {
        property: assignedPropertyScope(),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      include: LIST_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
    });

    const propertyIds = [...new Set(rows.map((r) => r.propertyId))];
    const owners = propertyIds.length
      ? await this.db.tenancy.findMany({
          where: { unit: { propertyId: { in: propertyIds }, status: 'ACTIVE' }, ...OWNING },
          select: { unitId: true, unit: { select: { propertyId: true } } },
        })
      : [];
    const ownedUnitIds = new Set(owners.map((o) => o.unitId));
    const ownerCountByProperty = new Map<string, number>();
    for (const o of owners) {
      ownerCountByProperty.set(
        o.unit.propertyId,
        (ownerCountByProperty.get(o.unit.propertyId) ?? 0) + 1,
      );
    }

    return rows.map((r) =>
      this.viewSummary(r, ownedUnitIds, ownerCountByProperty.get(r.propertyId) ?? 0, today),
    );
  }

  async get(id: string) {
    await this.assertNotHost();
    const today = todayInNairobi();
    const levy = await this.db.levy.findFirst({
      where: { id, property: assignedPropertyScope() },
      include: {
        fund: { select: { id: true, name: true, kind: true, status: true } },
        instalmentRows: { orderBy: { number: 'asc' } },
        charges: {
          include: {
            unit: { select: { id: true, number: true } },
            instalment: { select: { id: true, number: true, issueOn: true } },
            invoice: {
              select: {
                id: true,
                number: true,
                total: true,
                amountPaid: true,
                creditedAmount: true,
                status: true,
              },
            },
          },
          orderBy: [{ unit: { number: 'asc' } }, { instalment: { number: 'asc' } }],
        },
      },
    });
    if (!levy) throw AppError.notFound('Levy');

    const currentOwners = await this.db.tenancy.findMany({
      where: { unit: { propertyId: levy.propertyId, status: 'ACTIVE' }, ...OWNING },
      select: {
        id: true,
        unitId: true,
        quotaBps: true,
        tenant: {
          select: { id: true, code: true, firstName: true, lastName: true, companyName: true },
        },
      },
    });
    const ownerByUnit = new Map(currentOwners.map((o) => [o.unitId, o]));
    const ownedUnitIds = new Set(currentOwners.map((o) => o.unitId));
    // Owners' names and codes are tenant records: only callers who can view tenants see them.
    const seeOwners = orgContext().permissions.has('tenants:view');

    const summary = this.viewSummary(levy, ownedUnitIds, currentOwners.length, today);

    const schedule = levy.instalmentRows.map((inst) => {
      const instCharges = levy.charges.filter((c) => c.instalmentId === inst.id);
      const issueOn = formatDateOnly(inst.issueOn);
      const billedCount = instCharges.filter((c) => c.invoiceId !== null).length;
      const waitingOwnerCount =
        levy.status === 'ISSUED' && issueOn <= today
          ? instCharges.filter((c) => c.invoiceId === null && !ownedUnitIds.has(c.unitId)).length
          : 0;
      const totalAmount = instCharges.reduce((s, c) => s + c.amount, 0n);
      return {
        id: inst.id,
        number: inst.number,
        issueOn,
        totalAmount,
        unitCount: instCharges.length,
        billedCount,
        waitingOwnerCount,
      };
    });

    const unitMap = new Map<
      string,
      {
        unitId: string;
        unitNumber: string;
        hasOwner: boolean;
        owner: {
          tenancyId: string;
          tenantId: string;
          code: string;
          firstName: string;
          lastName: string;
          companyName: string | null;
        } | null;
        share: bigint;
        billed: bigint;
        paid: bigint;
        outstanding: bigint;
        waitingOwnerCount: number;
        charges: {
          id: string;
          instalmentNumber: number;
          issueOn: string;
          amount: bigint;
          invoiceId: string | null;
          invoiceNumber: string | null;
          invoiceStatus: string | null;
          billedAt: Date | null;
          waitingForOwner: boolean;
        }[];
      }
    >();

    for (const c of levy.charges) {
      let u = unitMap.get(c.unitId);
      if (!u) {
        const own = ownerByUnit.get(c.unitId);
        u = {
          unitId: c.unitId,
          unitNumber: c.unit.number,
          hasOwner: Boolean(own),
          owner:
            own && seeOwners
              ? {
                  tenancyId: own.id,
                  tenantId: own.tenant.id,
                  code: own.tenant.code,
                  firstName: own.tenant.firstName,
                  lastName: own.tenant.lastName,
                  companyName: own.tenant.companyName,
                }
              : null,
          share: 0n,
          billed: 0n,
          paid: 0n,
          outstanding: 0n,
          waitingOwnerCount: 0,
          charges: [],
        };
        unitMap.set(c.unitId, u);
      }
      const issueOn = formatDateOnly(c.instalment.issueOn);
      const waitingForOwner =
        levy.status === 'ISSUED' &&
        c.invoiceId === null &&
        issueOn <= today &&
        !ownedUnitIds.has(c.unitId);

      u.share += c.amount;
      if (c.invoice && c.invoice.status !== 'VOID') {
        u.billed += c.invoice.total;
        u.paid += c.invoice.amountPaid;
        const bal = c.invoice.total - c.invoice.amountPaid - c.invoice.creditedAmount;
        if (bal > 0n) u.outstanding += bal;
      }
      if (waitingForOwner) u.waitingOwnerCount += 1;

      u.charges.push({
        id: c.id,
        instalmentNumber: c.instalment.number,
        issueOn,
        amount: c.amount,
        invoiceId: c.invoiceId,
        invoiceNumber: c.invoice?.number ?? null,
        invoiceStatus: c.invoice?.status ?? null,
        billedAt: c.billedAt,
        waitingForOwner,
      });
    }

    const units = [...unitMap.values()].sort((a, b) =>
      a.unitNumber < b.unitNumber ? -1 : a.unitNumber > b.unitNumber ? 1 : 0,
    );

    return {
      ...summary,
      schedule,
      units,
    };
  }

  async preview(dto: PreviewLevyDto) {
    await this.assertNotHost();
    const today = todayInNairobi();
    this.assertNotInPast(dto.firstIssueOn, today);
    await this.checkPropertyAndFund(dto.propertyId, dto.fundId);

    const unitTypeAmounts = parseUnitTypeAmounts(dto.unitTypeAmounts);
    const units = await this.loadApportionUnits(dto.propertyId);
    const split = apportionLevy({
      basis: dto.basis,
      total: dto.total !== undefined ? BigInt(dto.total) : null,
      unitTypeAmounts,
      instalments: dto.instalments,
      firstIssueOn: dto.firstIssueOn,
      units,
    });
    if (!split.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', split.message, [
        { field: split.field, message: split.message },
      ]);
    }

    return {
      propertyId: dto.propertyId,
      fundId: dto.fundId,
      name: dto.name.trim(),
      basis: dto.basis,
      instalments: dto.instalments,
      firstIssueOn: dto.firstIssueOn,
      total: split.total,
      dates: split.dates,
      instalmentTotals: split.instalmentTotals,
      rows: split.rows,
    };
  }

  async create(dto: CreateLevyDto) {
    await this.assertNotHost();
    const today = todayInNairobi();
    this.assertNotInPast(dto.firstIssueOn, today);
    await this.checkPropertyAndFund(dto.propertyId, dto.fundId);

    const unitTypeAmounts = parseUnitTypeAmounts(dto.unitTypeAmounts);
    const units = await this.loadApportionUnits(dto.propertyId);
    const split = apportionLevy({
      basis: dto.basis,
      total: dto.total !== undefined ? BigInt(dto.total) : null,
      unitTypeAmounts,
      instalments: dto.instalments,
      firstIssueOn: dto.firstIssueOn,
      units,
    });
    if (!split.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', split.message, [
        { field: split.field, message: split.message },
      ]);
    }

    const ctx = orgContext();
    const storedUnitTypes =
      dto.basis === 'UNIT_TYPE' && unitTypeAmounts
        ? serializeUnitTypeAmounts(unitTypeAmounts)
        : Prisma.DbNull;

    const id = await this.db.$transaction(async (tx) => {
      const created = await tx.levy.create({
        data: {
          orgId: ctx.orgId,
          propertyId: dto.propertyId,
          fundId: dto.fundId,
          name: dto.name.trim(),
          reason: optionalText(dto.reason) ?? null,
          total: split.total,
          basis: dto.basis,
          unitTypeAmounts: storedUnitTypes,
          instalments: dto.instalments,
          firstIssueOn: parseDateOnly(dto.firstIssueOn),
          status: 'DRAFT',
          createdById: ctx.userId,
        },
      });
      await this.audit.record(
        {
          action: 'levy.create',
          entity: 'levy',
          entityId: created.id,
          after: {
            propertyId: created.propertyId,
            fundId: created.fundId,
            name: created.name,
            total: created.total,
            basis: created.basis,
            instalments: created.instalments,
            firstIssueOn: dto.firstIssueOn,
            status: created.status,
          },
        },
        tx,
      );
      return created.id;
    });

    return this.get(id);
  }

  async update(id: string, dto: UpdateLevyDto) {
    await this.assertNotHost();
    const before = await this.db.levy.findFirst({
      where: { id, property: assignedPropertyScope() },
    });
    if (!before) throw AppError.notFound('Levy');
    if (before.status !== 'DRAFT') {
      throw AppError.conflict('Only draft levies can be edited.', 'LEVY_NOT_DRAFT');
    }

    const today = todayInNairobi();
    const nextFundId = dto.fundId ?? before.fundId;
    const nextName = dto.name !== undefined ? dto.name.trim() : before.name;
    const nextReason =
      dto.reason !== undefined ? (optionalText(dto.reason ?? undefined) ?? null) : before.reason;
    const nextBasis = dto.basis ?? before.basis;
    const nextInstalments = dto.instalments ?? before.instalments;
    const nextFirstIssueOn = dto.firstIssueOn ?? formatDateOnly(before.firstIssueOn);

    this.assertNotInPast(nextFirstIssueOn, today);
    await this.checkPropertyAndFund(before.propertyId, nextFundId);

    const rawUnitTypes =
      dto.unitTypeAmounts !== undefined
        ? dto.unitTypeAmounts
        : nextBasis === 'UNIT_TYPE'
          ? (before.unitTypeAmounts as Record<string, number> | null)
          : null;
    const unitTypeAmounts = parseUnitTypeAmounts(rawUnitTypes);

    const candidateTotal =
      nextBasis === 'UNIT_TYPE'
        ? dto.total !== undefined
          ? BigInt(dto.total)
          : null
        : dto.total !== undefined
          ? BigInt(dto.total)
          : before.total;

    const units = await this.loadApportionUnits(before.propertyId);
    const split = apportionLevy({
      basis: nextBasis,
      total: candidateTotal,
      unitTypeAmounts,
      instalments: nextInstalments,
      firstIssueOn: nextFirstIssueOn,
      units,
    });
    if (!split.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', split.message, [
        { field: split.field, message: split.message },
      ]);
    }

    const storedUnitTypes =
      nextBasis === 'UNIT_TYPE' && unitTypeAmounts
        ? serializeUnitTypeAmounts(unitTypeAmounts)
        : Prisma.DbNull;

    await this.db.$transaction(async (tx) => {
      const { count } = await tx.levy.updateMany({
        where: { id: before.id, status: 'DRAFT' },
        data: {
          fundId: nextFundId,
          name: nextName,
          reason: nextReason,
          total: split.total,
          basis: nextBasis,
          unitTypeAmounts: storedUnitTypes,
          instalments: nextInstalments,
          firstIssueOn: parseDateOnly(nextFirstIssueOn),
        },
      });
      if (!count) {
        throw AppError.conflict('Only draft levies can be edited.', 'LEVY_NOT_DRAFT');
      }
      await this.audit.record(
        {
          action: 'levy.update',
          entity: 'levy',
          entityId: before.id,
          before: {
            fundId: before.fundId,
            name: before.name,
            total: before.total,
            basis: before.basis,
            instalments: before.instalments,
            firstIssueOn: formatDateOnly(before.firstIssueOn),
          },
          after: {
            fundId: nextFundId,
            name: nextName,
            total: split.total,
            basis: nextBasis,
            instalments: nextInstalments,
            firstIssueOn: nextFirstIssueOn,
          },
        },
        tx,
      );
    });

    return this.get(before.id);
  }

  async remove(id: string) {
    await this.assertNotHost();
    const before = await this.db.levy.findFirst({
      where: { id, property: assignedPropertyScope() },
    });
    if (!before) throw AppError.notFound('Levy');
    if (before.status !== 'DRAFT') {
      throw AppError.conflict('Only draft levies can be deleted.', 'LEVY_NOT_DRAFT');
    }

    await this.db.$transaction(async (tx) => {
      const { count } = await tx.levy.deleteMany({
        where: { id: before.id, status: 'DRAFT' },
      });
      if (!count) {
        throw AppError.conflict('Only draft levies can be deleted.', 'LEVY_NOT_DRAFT');
      }
      await this.audit.record(
        {
          action: 'levy.delete',
          entity: 'levy',
          entityId: before.id,
          before: {
            propertyId: before.propertyId,
            fundId: before.fundId,
            name: before.name,
            total: before.total,
            basis: before.basis,
            instalments: before.instalments,
          },
        },
        tx,
      );
    });
  }

  async issue(id: string) {
    await this.assertNotHost();
    const levy = await this.db.levy.findFirst({
      where: { id, property: assignedPropertyScope() },
    });
    if (!levy) throw AppError.notFound('Levy');
    if (levy.status !== 'DRAFT') {
      throw AppError.conflict(
        'This levy has already been issued or cancelled.',
        'LEVY_ALREADY_ISSUED',
      );
    }

    await this.checkPropertyAndFund(levy.propertyId, levy.fundId);
    const unitTypeAmounts = parseUnitTypeAmounts(
      (levy.unitTypeAmounts as Record<string, number> | null) ?? null,
    );
    const units = await this.loadApportionUnits(levy.propertyId);
    const firstIssueOn = formatDateOnly(levy.firstIssueOn);
    const split = apportionLevy({
      basis: levy.basis,
      total: levy.basis === 'UNIT_TYPE' ? null : levy.total,
      unitTypeAmounts,
      instalments: levy.instalments,
      firstIssueOn,
      units,
    });
    if (!split.ok) {
      throw new AppError(422, 'VALIDATION_FAILED', split.message, [
        { field: split.field, message: split.message },
      ]);
    }

    const ctx = orgContext();
    const today = todayInNairobi();

    // Step 1: Claim DRAFT -> ISSUED, create the levy's ChargeType, and persist LevyInstalment +
    // LevyCharge rows in one transaction, then commit before billing individual invoices.
    try {
      await this.db.$transaction(async (tx) => {
        const claimed = await tx.levy.updateMany({
          where: { id: levy.id, status: 'DRAFT' },
          data: {
            status: 'ISSUED',
            total: split.total,
            issuedAt: new Date(),
            issuedById: ctx.userId,
          },
        });
        if (!claimed.count) {
          throw AppError.conflict(
            'This levy has already been issued or cancelled.',
            'LEVY_ALREADY_ISSUED',
          );
        }

        const charge = await tx.chargeType.create({
          data: {
            orgId: ctx.orgId,
            propertyId: levy.propertyId,
            name: levy.name,
            kind: 'FIXED',
            amount: null,
            billTo: 'OWNER',
            fundId: levy.fundId,
            everyMonths: 1,
            unitIds: [],
            status: 'ACTIVE',
          },
        });

        await tx.levy.update({
          where: { id: levy.id },
          data: { chargeTypeId: charge.id },
        });

        const instalmentRows = await tx.levyInstalment.createManyAndReturn({
          data: split.dates.map((dateStr, idx) => ({
            orgId: ctx.orgId,
            levyId: levy.id,
            number: idx + 1,
            issueOn: parseDateOnly(dateStr),
          })),
        });
        const byNumber = new Map(instalmentRows.map((r) => [r.number, r.id]));

        const chargeRows: Prisma.LevyChargeCreateManyInput[] = [];
        for (const unitRow of split.rows) {
          for (let i = 0; i < split.dates.length; i++) {
            const amount = unitRow.instalments[i]!;
            if (amount <= 0n) continue;
            chargeRows.push({
              orgId: ctx.orgId,
              levyId: levy.id,
              instalmentId: byNumber.get(i + 1)!,
              unitId: unitRow.unitId,
              amount,
            });
          }
        }
        if (chargeRows.length) {
          await tx.levyCharge.createMany({ data: chargeRows });
        }

        await this.audit.record(
          {
            action: 'levy.issue',
            entity: 'levy',
            entityId: levy.id,
            after: {
              total: split.total,
              basis: levy.basis,
              instalments: levy.instalments,
              unitCount: split.rows.length,
            },
          },
          tx,
        );
      });
    } catch (e) {
      if (violatesUnique(e, 'name')) {
        throw AppError.conflict(
          'Another charge on this property already uses that name.',
          'NAME_TAKEN',
        );
      }
      throw e;
    }

    // Step 2: Bill due instalments (issueOn <= today), one independent transaction per row.
    const { billed } = await this.billDue(today, { levyId: levy.id, userId: ctx.userId });
    const detail = await this.get(levy.id);
    return { ...detail, billedCount: billed };
  }

  async cancel(id: string, dto: CancelLevyDto) {
    await this.assertNotHost();
    const levy = await this.db.levy.findFirst({
      where: { id, property: assignedPropertyScope() },
    });
    if (!levy) throw AppError.notFound('Levy');

    const reason = dto.reason.trim();
    if (!reason) {
      const msg = 'Cancellation reason is required.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'reason', message: msg }]);
    }
    if (levy.status !== 'ISSUED') {
      throw AppError.conflict('Only an issued levy can be cancelled.', 'LEVY_NOT_ISSUED');
    }

    const ctx = orgContext();
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.levy.updateMany({
        where: { id: levy.id, status: 'ISSUED' },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledById: ctx.userId,
          cancelReason: reason,
        },
      });
      if (!count) {
        throw AppError.conflict('Only an issued levy can be cancelled.', 'LEVY_NOT_ISSUED');
      }
      // Deactivate the levy's charge type so cancelling unlocks archiving the fund.
      if (levy.chargeTypeId) {
        await tx.chargeType.update({
          where: { id: levy.chargeTypeId },
          data: { status: 'INACTIVE' },
        });
      }
      await this.audit.record(
        {
          action: 'levy.cancel',
          entity: 'levy',
          entityId: levy.id,
          after: { reason },
        },
        tx,
      );
    });

    return this.get(levy.id);
  }

  /**
   * Bills every unbilled `LevyCharge` of `ISSUED` levies whose instalment `issueOn <= today`
   * within the active organisation. Each row runs in its own transaction and locks its row so
   * concurrent or repeated runs never double-bill.
   */
  async billDue(
    today = todayInNairobi(),
    opts: { levyId?: string; userId?: string | null } = {},
  ): Promise<{ billed: number }> {
    const orgId = currentContext()?.orgId ?? orgContext().orgId;
    const candidates = await this.db.levyCharge.findMany({
      where: {
        invoiceId: null,
        ...(opts.levyId ? { levyId: opts.levyId } : {}),
        instalment: { issueOn: { lte: parseDateOnly(today) } },
        levy: { status: 'ISSUED' },
      },
      include: {
        instalment: { select: { id: true, number: true, issueOn: true } },
        levy: { select: { id: true, name: true, instalments: true, chargeTypeId: true } },
      },
      orderBy: [
        { instalment: { issueOn: 'asc' } },
        { instalment: { number: 'asc' } },
        { unitId: 'asc' },
      ],
    });

    let billed = 0;
    for (const c of candidates) {
      if (!c.levy.chargeTypeId) continue;
      try {
        const didBill = await this.db.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<{ invoiceId: string | null; status: string }[]>`
            SELECT lc."invoiceId", l."status"
              FROM "levy_charges" lc
              JOIN "levies" l ON l."id" = lc."levyId"
             WHERE lc."id" = ${c.id}::uuid AND lc."orgId" = ${orgId}::uuid
             FOR UPDATE OF lc`;
          const row = locked[0];
          if (!row || row.invoiceId !== null || row.status !== 'ISSUED') {
            return false;
          }

          const owner = await tx.tenancy.findFirst({
            where: { unitId: c.unitId, ...OWNING },
            include: { unit: { select: { propertyId: true } } },
          });
          // No current owner on the unit: keep unbilled until an owner is recorded.
          if (!owner) return false;

          const invoiceId = await this.issuer.issue(tx, {
            orgId,
            tenancy: owner,
            kind: 'ADHOC',
            period: periodOf(today),
            issueDate: parseDateOnly(today),
            lines: [
              {
                kind: 'CHARGE',
                description: levyLineDescription(
                  c.levy.name,
                  c.instalment.number,
                  c.levy.instalments,
                ),
                quantity: '1.000',
                unitAmount: c.amount,
                amount: c.amount,
                chargeTypeId: c.levy.chargeTypeId!,
              },
            ],
            createdById: opts.userId ?? null,
          });

          const stamped = await tx.levyCharge.updateMany({
            where: { id: c.id, invoiceId: null },
            data: { invoiceId, billedAt: new Date() },
          });
          if (stamped.count !== 1) {
            throw AppError.conflict('Levy instalment was billed concurrently.', 'CONFLICT');
          }

          // Once the last LevyCharge of a levy is billed, mark its ChargeType INACTIVE so the
          // fund is not permanently blocked from being archived later.
          const remainingUnbilled = await tx.levyCharge.count({
            where: { levyId: c.levyId, invoiceId: null },
          });
          if (remainingUnbilled === 0) {
            await tx.chargeType.update({
              where: { id: c.levy.chargeTypeId! },
              data: { status: 'INACTIVE' },
            });
          }

          return true;
        });
        if (didBill) billed += 1;
      } catch (err) {
        this.log.error(
          { err, orgId, levyId: c.levyId, levyChargeId: c.id },
          'Failed to bill levy instalment row',
        );
      }
    }

    return { billed };
  }

  /** Scheduled daily job across all open organisations. */
  async billDueAll(date?: string) {
    const today = date ?? todayInNairobi();
    if (date && date > todayInNairobi()) {
      throw AppError.fieldInvalid('date', 'The run date cannot be in the future');
    }
    const orgs = await this.prisma.organization.findMany({
      where: { status: { not: 'CLOSED' } },
      select: { id: true },
    });
    let billed = 0;
    for (const o of orgs) {
      try {
        const res = await runWithContext(emptyContext({ orgId: o.id }), () => this.billDue(today));
        billed += res.billed;
      } catch (err) {
        this.log.error({ err, orgId: o.id }, 'Levy instalment job failed for an organisation');
      }
    }
    return { organizations: orgs.length, billed };
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { tenancyScope } from '../../portfolio/property-scope.js';
import { ownershipTenancyError } from '../../portfolio/units/units.service.js';
import {
  addDays,
  fromMilli,
  meteredAmount,
  periodOf,
  todayInNairobi,
  toMilli,
} from '../billing-math.js';
import type { DraftLine } from './invoice-builder.js';
import { InvoiceIssuer } from './invoice-issuer.js';
import type { IssueFinalBillDto } from './invoices.dto.js';
import { InvoicesService } from './invoices.service.js';

export interface MissingFinalMeter {
  meterId: string;
  serialNo: string;
  chargeName: string;
}

export interface FinalBillDraft {
  hasMeteredCharges: boolean;
  lines: DraftLine[];
  total: bigint;
  missingMeters: MissingFinalMeter[];
}

const FINAL_READING_GRACE_DAYS = 7;
const NO_METERED_CHARGES_REASON = 'No metered charges';

/**
 * Final metered bill after move-out (phase 14, slice 4): bills unbilled readings taken between
 * `startDate` and `endDate + 7 days` (Nairobi) across any period, or records a skip reason.
 */
@Injectable()
export class FinalBillsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly issuer: InvoiceIssuer,
    private readonly invoices: InvoicesService,
  ) {}

  private async findTenancy(tenancyId: string, client: Db | Tx = this.db) {
    const t = await client.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        unit: { select: { id: true, number: true, propertyId: true } },
        finalBillInvoice: { select: { id: true, number: true } },
      },
    });
    if (!t) throw AppError.notFound('Tenancy');
    if (t.kind === 'OWNERSHIP' && t.status !== 'ENDED') throw ownershipTenancyError();
    return t;
  }

  private async buildDraft(
    t: {
      id: string;
      kind: 'OCCUPANCY' | 'OWNERSHIP';
      unitId: string;
      startDate: Date;
      endDate: Date | null;
      unit: { propertyId: string };
    },
    client: Db | Tx = this.db,
  ): Promise<FinalBillDraft> {
    let billToFilter: ('OCCUPANT' | 'OWNER' | 'OCCUPANT_OR_OWNER')[];
    const startDay = formatDateOnly(t.startDate);
    let latestDay: string;

    if (t.kind === 'OWNERSHIP') {
      const endDate = t.endDate ?? parseDateOnly(todayInNairobi());
      const occupyingOnEndDate = await client.tenancy.count({
        where: {
          unitId: t.unitId,
          kind: 'OCCUPANCY',
          startDate: { lte: endDate },
          OR: [
            { status: { in: ['ACTIVE', 'NOTICE'] }, endDate: null },
            { endDate: { gte: endDate } },
          ],
        },
      });
      billToFilter = occupyingOnEndDate > 0 ? ['OWNER'] : ['OWNER', 'OCCUPANT_OR_OWNER'];
      // The same dividing line as a move-out: the buyer's invoices skip readings on or before
      // the buyer's start day, so those belong to the seller. The seller's readings run up to
      // the end date + 7 days, but never past the next owner's start day.
      const graceEnd = formatDateOnly(addDays(endDate, FINAL_READING_GRACE_DAYS));
      const nextOwner = await client.tenancy.findFirst({
        where: {
          unitId: t.unitId,
          kind: 'OWNERSHIP',
          id: { not: t.id },
          startDate: { gt: t.startDate },
        },
        orderBy: { startDate: 'asc' },
        select: { startDate: true },
      });
      const nextOwnerStartDay = nextOwner ? formatDateOnly(nextOwner.startDate) : null;
      latestDay = nextOwnerStartDay && nextOwnerStartDay < graceEnd ? nextOwnerStartDay : graceEnd;
    } else {
      billToFilter = ['OCCUPANT', 'OCCUPANT_OR_OWNER'];
      // The same dividing line as InvoiceBuilder.monthly(): a reading taken on or before a
      // tenancy's start day belongs to the tenancy before it. So this tenancy's readings are those
      // after its own start day, up to move-out + 7 days, but never past the next tenancy's start
      // day on the unit (from then on they belong to the next tenant). Every reading belongs to
      // exactly one tenancy.
      const graceEnd = t.endDate
        ? formatDateOnly(addDays(t.endDate, FINAL_READING_GRACE_DAYS))
        : todayInNairobi();
      const next = await client.tenancy.findFirst({
        where: {
          unitId: t.unitId,
          kind: 'OCCUPANCY',
          id: { not: t.id },
          startDate: { gt: t.startDate },
        },
        orderBy: { startDate: 'asc' },
        select: { startDate: true },
      });
      const nextStartDay = next ? formatDateOnly(next.startDate) : null;
      latestDay = nextStartDay && nextStartDay < graceEnd ? nextStartDay : graceEnd;
    }

    const charges = await client.chargeType.findMany({
      where: {
        propertyId: t.unit.propertyId,
        status: 'ACTIVE',
        kind: 'METERED',
        billTo: { in: billToFilter },
      },
      orderBy: { name: 'asc' },
      include: {
        meters: {
          where: { unitId: t.unitId, status: 'ACTIVE' },
          orderBy: { serialNo: 'asc' },
          include: {
            readings: {
              where: { invoiceId: null },
              orderBy: [{ period: 'asc' }, { readAt: 'asc' }],
            },
          },
        },
      },
    });

    let meterCount = 0;
    const lines: DraftLine[] = [];
    const missingMeters: MissingFinalMeter[] = [];

    for (const c of charges) {
      if (c.unitIds.length && !c.unitIds.includes(t.unitId)) continue;
      for (const m of c.meters) {
        meterCount += 1;
        const inWindow = m.readings.filter((r) => {
          const day = todayInNairobi(r.readAt);
          return day > startDay && day <= latestDay;
        });
        if (inWindow.length === 0) {
          missingMeters.push({ meterId: m.id, serialNo: m.serialNo, chargeName: c.name });
          continue;
        }
        const rate = c.unitRate ?? 0n;
        const unit = c.unitLabel ? ` ${c.unitLabel}` : '';
        for (const r of inWindow) {
          const used = toMilli(r.current.toFixed(3)) - toMilli(r.previous.toFixed(3));
          lines.push({
            kind: 'CHARGE',
            description: `Final reading — ${c.name} (${r.previous.toFixed(3)} to ${r.current.toFixed(3)}${unit})`,
            quantity: fromMilli(used),
            unitAmount: rate,
            amount: meteredAmount(used, rate),
            chargeTypeId: c.id,
            meterReadingId: r.id,
          });
        }
      }
    }

    return {
      hasMeteredCharges: meterCount > 0,
      lines,
      total: lines.reduce((sum, l) => sum + l.amount, 0n),
      missingMeters,
    };
  }

  async preview(tenancyId: string) {
    const t = await this.findTenancy(tenancyId);
    const draft = await this.buildDraft(t);
    return {
      tenancyId: t.id,
      status: t.status,
      finalBillInvoiceId: t.finalBillInvoiceId,
      finalBillInvoiceNumber: t.finalBillInvoice?.number ?? null,
      finalBillSkippedReason: t.finalBillSkippedReason,
      hasMeteredCharges: draft.hasMeteredCharges,
      lines: draft.lines.map((l) => ({
        kind: l.kind,
        description: l.description,
        quantity: l.quantity,
        unitAmount: l.unitAmount,
        amount: l.amount,
      })),
      total: draft.total,
      missingMeters: draft.missingMeters,
    };
  }

  async issue(tenancyId: string, dto: IssueFinalBillDto) {
    const ctx = orgContext();
    const initial = await this.findTenancy(tenancyId);
    if (initial.status !== 'ENDED') {
      throw AppError.conflict(
        'Move the tenant out before issuing the final bill.',
        'TENANCY_NOT_ENDED',
      );
    }
    if (initial.finalBillInvoiceId !== null || initial.finalBillSkippedReason !== null) {
      throw AppError.conflict(
        'The final bill for this tenancy has already been issued or skipped.',
        'FINAL_BILL_EXISTS',
      );
    }

    const skip = Boolean(dto.skip);
    let skipReason: string | null = null;
    if (skip) {
      const trimmed = dto.reason?.trim() ?? '';
      if (trimmed.length < 10 || trimmed.length > 300) {
        throw AppError.fieldInvalid(
          'reason',
          'Explain why you are skipping the final meter reading (10 to 300 characters).',
        );
      }
      skipReason = trimmed;
    }

    const { invoiceId, savedSkipReason } = await this.db.$transaction(async (tx) => {
      const t = await this.findTenancy(tenancyId, tx);
      if (t.status !== 'ENDED' || !t.endDate) {
        throw AppError.conflict(
          'Move the tenant out before issuing the final bill.',
          'TENANCY_NOT_ENDED',
        );
      }
      if (t.finalBillInvoiceId !== null || t.finalBillSkippedReason !== null) {
        throw AppError.conflict(
          'The final bill for this tenancy has already been issued or skipped.',
          'FINAL_BILL_EXISTS',
        );
      }

      const draft = await this.buildDraft(t, tx);

      if (!draft.hasMeteredCharges) {
        const { count } = await tx.tenancy.updateMany({
          where: { id: t.id, finalBillInvoiceId: null, finalBillSkippedReason: null },
          data: { finalBillSkippedReason: NO_METERED_CHARGES_REASON },
        });
        if (!count) {
          throw AppError.conflict(
            'The final bill for this tenancy has already been issued or skipped.',
            'FINAL_BILL_EXISTS',
          );
        }
        await this.audit.record(
          {
            action: 'tenancy.final_bill',
            entity: 'tenancy',
            entityId: t.id,
            after: { skippedReason: NO_METERED_CHARGES_REASON },
          },
          tx,
        );
        return { invoiceId: null, savedSkipReason: NO_METERED_CHARGES_REASON };
      }

      if (draft.missingMeters.length > 0 && !skip) {
        const names = draft.missingMeters.map((m) => `${m.chargeName} (${m.serialNo})`).join(', ');
        throw new AppError(
          409,
          'FINAL_READING_MISSING',
          `Record the final meter reading first: ${names}.`,
          draft.missingMeters.map((m) => ({
            field: m.meterId,
            message: `${m.chargeName} (${m.serialNo})`,
          })),
        );
      }

      let issuedInvoiceId: string | null = null;
      if (draft.lines.length > 0) {
        const today = todayInNairobi();
        issuedInvoiceId = await this.issuer.issue(tx, {
          orgId: ctx.orgId,
          tenancy: {
            id: t.id,
            tenantId: t.tenantId,
            unitId: t.unitId,
            unit: { propertyId: t.unit.propertyId },
          },
          kind: 'ADHOC',
          period: periodOf(today),
          issueDate: parseDateOnly(today),
          lines: draft.lines,
          createdById: ctx.userId,
        });
      }

      const finalReason = skip ? skipReason : null;
      const { count } = await tx.tenancy.updateMany({
        where: { id: t.id, finalBillInvoiceId: null, finalBillSkippedReason: null },
        data: {
          finalBillInvoiceId: issuedInvoiceId,
          finalBillSkippedReason: finalReason,
        },
      });
      if (!count) {
        throw AppError.conflict(
          'The final bill for this tenancy has already been issued or skipped.',
          'FINAL_BILL_EXISTS',
        );
      }

      await this.audit.record(
        {
          action: 'tenancy.final_bill',
          entity: 'tenancy',
          entityId: t.id,
          after: {
            ...(issuedInvoiceId ? { invoiceId: issuedInvoiceId } : {}),
            ...(draft.lines.length > 0
              ? {
                  lines: draft.lines.map((l) => ({
                    description: l.description,
                    quantity: l.quantity,
                    unitAmount: l.unitAmount,
                    amount: l.amount,
                  })),
                }
              : {}),
            ...(finalReason ? { skippedReason: finalReason } : {}),
          },
        },
        tx,
      );

      return { invoiceId: issuedInvoiceId, savedSkipReason: finalReason };
    });

    const invoice = invoiceId ? await this.invoices.get(invoiceId) : null;
    return {
      tenancyId,
      finalBillInvoiceId: invoiceId,
      finalBillInvoiceNumber: invoice?.number ?? null,
      finalBillSkippedReason: savedSkipReason,
      invoice,
    };
  }
}

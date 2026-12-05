import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectPinoLogger, type PinoLogger } from 'nestjs-pino';
import { emptyContext, runWithContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { pageMeta, toSkipTake } from '../../common/http/pagination.js';
import { violatesUnique } from '../../prisma/errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { firstDue } from '../expenses/schedule.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { nextCode } from '../portfolio/codes.js';
import { optionalText } from '../portfolio/fields.js';
import { propertyScope } from '../portfolio/property-scope.js';
import { WebhookOutbox } from '../webhooks/webhook-outbox.service.js';
import { maintenancePlace } from './place.js';
import type {
  CreatePlannedJobDto,
  ListPlannedJobsQueryDto,
  UpdatePlannedJobDto,
} from './planned-jobs.dto.js';
import { planNextRun } from './planned-schedule.js';
import { WorkOrdersService } from './work-orders.service.js';

const INCLUDE = {
  property: { select: { id: true, code: true, name: true } },
  unit: { select: { id: true, number: true } },
  vendor: { select: { id: true, name: true, phone: true, active: true } },
  requests: {
    orderBy: [{ createdAt: 'desc' as const }],
    take: 1,
    select: { id: true, number: true, status: true, plannedFor: true },
  },
  _count: { select: { requests: true } },
} satisfies Prisma.PlannedJobInclude;

type PlannedJobRow = Prisma.PlannedJobGetPayload<{ include: typeof INCLUDE }>;

export interface PlannedRunSummary {
  created: number;
  skipped: number;
  sent: number;
  drafted: number;
}

function view(row: PlannedJobRow) {
  const last = row.requests[0] ?? null;
  return {
    id: row.id,
    property: row.property,
    unit: row.unit,
    title: row.title,
    description: row.description,
    category: row.category,
    priority: row.priority,
    vendor: row.vendor,
    instructions: row.instructions,
    quoteRequired: row.quoteRequired,
    agreedAmount: row.agreedAmount,
    autoSend: row.autoSend,
    everyMonths: row.everyMonths,
    dayOfMonth: row.dayOfMonth,
    nextDue: formatDateOnly(row.nextDue),
    endDate: row.endDate ? formatDateOnly(row.endDate) : null,
    status: row.status,
    requestsCount: row._count.requests,
    lastRequest: last
      ? {
          id: last.id,
          number: last.number,
          status: last.status,
          plannedFor: last.plannedFor ? formatDateOnly(last.plannedFor) : null,
        }
      : null,
    createdById: row.createdById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class PlannedJobsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly workOrders: WorkOrdersService,
    @InjectPinoLogger(PlannedJobsService.name) private readonly log: PinoLogger,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  async list(q: ListPlannedJobsQueryDto) {
    const where: Prisma.PlannedJobWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.plannedJob.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ status: 'asc' }, { nextDue: 'asc' }, { createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.plannedJob.count({ where }),
    ]);
    return {
      data: rows.map(view),
      meta: pageMeta(total, q),
    };
  }

  async get(id: string) {
    return view(await this.find(id));
  }

  async create(dto: CreatePlannedJobDto) {
    const ctx = orgContext();
    const property = await this.db.property.findFirst({
      where: { AND: [{ id: dto.propertyId }, propertyScope()] },
      select: { id: true },
    });
    if (!property) throw AppError.notFound('Property');

    let unitId: string | null = null;
    if (dto.unitId) {
      const unit = await this.db.unit.findFirst({
        where: { id: dto.unitId, propertyId: property.id },
        select: { id: true },
      });
      if (!unit) {
        throw AppError.fieldInvalid('unitId', 'Unit does not belong to this property');
      }
      unitId = unit.id;
    }

    let vendorId: string | null = null;
    if (dto.vendorId) {
      const vendor = await this.db.vendor.findFirst({
        where: { id: dto.vendorId },
        select: { id: true, active: true },
      });
      if (!vendor) throw AppError.notFound('Vendor');
      if (!vendor.active) {
        throw AppError.fieldInvalid('vendorId', 'This vendor is archived');
      }
      vendorId = vendor.id;
    }

    const quoteRequired = dto.quoteRequired ?? true;
    if (quoteRequired && dto.agreedAmount !== undefined && dto.agreedAmount !== null) {
      throw AppError.fieldInvalid('agreedAmount', 'Leave out agreedAmount when asking for a quote');
    }
    if (!quoteRequired && (dto.agreedAmount === undefined || dto.agreedAmount === null)) {
      throw AppError.fieldInvalid('agreedAmount', 'Enter the agreed amount, or ask for a quote');
    }
    const agreedAmount = quoteRequired ? null : BigInt(dto.agreedAmount!);

    const { dayOfMonth, nextDue } = firstDue(dto.startDate);
    if (dto.endDate && dto.endDate < nextDue) {
      throw AppError.fieldInvalid('endDate', 'End date must be on or after the first due date');
    }

    const row = await this.db.$transaction(async (tx) => {
      const created = await tx.plannedJob.create({
        data: {
          orgId: ctx.orgId,
          propertyId: property.id,
          unitId,
          title: dto.title.trim(),
          description: dto.description.trim(),
          category: dto.category ?? 'OTHER',
          priority: dto.priority ?? 'MEDIUM',
          vendorId,
          instructions: optionalText(dto.instructions ?? undefined) ?? null,
          quoteRequired,
          agreedAmount,
          autoSend: dto.autoSend ?? false,
          everyMonths: dto.everyMonths,
          dayOfMonth,
          nextDue: parseDateOnly(nextDue),
          endDate: dto.endDate ? parseDateOnly(dto.endDate) : null,
          createdById: ctx.userId,
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'planned_job.create',
          entity: 'planned_job',
          entityId: created.id,
          after: view(created),
        },
        tx,
      );
      return created;
    });
    return view(row);
  }

  async update(id: string, dto: UpdatePlannedJobDto) {
    const before = await this.find(id);

    let unitId: string | null | undefined;
    if (dto.unitId !== undefined) {
      if (dto.unitId === null) {
        unitId = null;
      } else {
        const unit = await this.db.unit.findFirst({
          where: { id: dto.unitId, propertyId: before.propertyId },
          select: { id: true },
        });
        if (!unit) {
          throw AppError.fieldInvalid('unitId', 'Unit does not belong to this property');
        }
        unitId = unit.id;
      }
    }

    let vendorId: string | null | undefined;
    if (dto.vendorId !== undefined) {
      if (dto.vendorId === null) {
        vendorId = null;
      } else {
        const vendor = await this.db.vendor.findFirst({
          where: { id: dto.vendorId },
          select: { id: true, active: true },
        });
        if (!vendor) throw AppError.notFound('Vendor');
        if (!vendor.active) {
          throw AppError.fieldInvalid('vendorId', 'This vendor is archived');
        }
        vendorId = vendor.id;
      }
    }

    const nextQuoteRequired = dto.quoteRequired ?? before.quoteRequired;
    if (nextQuoteRequired && dto.agreedAmount !== undefined && dto.agreedAmount !== null) {
      throw AppError.fieldInvalid('agreedAmount', 'Leave out agreedAmount when asking for a quote');
    }
    let nextAgreedAmount: bigint | null;
    if (nextQuoteRequired) {
      nextAgreedAmount = null;
    } else {
      nextAgreedAmount =
        dto.agreedAmount !== undefined
          ? dto.agreedAmount === null
            ? null
            : BigInt(dto.agreedAmount)
          : before.agreedAmount;
      if (nextAgreedAmount === null) {
        throw AppError.fieldInvalid('agreedAmount', 'Enter the agreed amount, or ask for a quote');
      }
    }

    let nextDuePatch: { nextDue: Date; dayOfMonth: number } | undefined;
    if (dto.nextDue !== undefined) {
      const parsed = firstDue(dto.nextDue);
      nextDuePatch = { nextDue: parseDateOnly(parsed.nextDue), dayOfMonth: parsed.dayOfMonth };
    }

    const effectiveNextDue = nextDuePatch
      ? formatDateOnly(nextDuePatch.nextDue)
      : formatDateOnly(before.nextDue);
    const effectiveEndDate =
      dto.endDate !== undefined
        ? dto.endDate
        : before.endDate
          ? formatDateOnly(before.endDate)
          : null;
    if (effectiveEndDate && effectiveEndDate < effectiveNextDue) {
      throw AppError.fieldInvalid('endDate', 'End date must be on or after the next due date');
    }

    const row = await this.db.$transaction(async (tx) => {
      const updated = await tx.plannedJob.update({
        where: { id },
        data: {
          ...(unitId !== undefined ? { unitId } : {}),
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
          ...(dto.category !== undefined ? { category: dto.category } : {}),
          ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
          ...(vendorId !== undefined ? { vendorId } : {}),
          ...(dto.instructions !== undefined
            ? { instructions: optionalText(dto.instructions ?? undefined) ?? null }
            : {}),
          quoteRequired: nextQuoteRequired,
          agreedAmount: nextAgreedAmount,
          ...(dto.autoSend !== undefined ? { autoSend: dto.autoSend } : {}),
          ...(dto.everyMonths !== undefined ? { everyMonths: dto.everyMonths } : {}),
          ...nextDuePatch,
          ...(dto.endDate !== undefined
            ? { endDate: dto.endDate ? parseDateOnly(dto.endDate) : null }
            : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'planned_job.update',
          entity: 'planned_job',
          entityId: id,
          before: view(before),
          after: view(updated),
        },
        tx,
      );
      return updated;
    });
    return view(row);
  }

  async remove(id: string) {
    const before = await this.find(id);
    if (await this.db.maintenanceRequest.count({ where: { plannedJobId: id } })) {
      throw AppError.conflict(
        'Maintenance requests were already created from this plan. Pause it instead.',
        'IN_USE',
      );
    }
    await this.db.$transaction(async (tx) => {
      await tx.plannedJob.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'planned_job.delete',
          entity: 'planned_job',
          entityId: id,
          before: view(before),
        },
        tx,
      );
    });
  }

  /**
   * Runs every active planned job due on or before `today` for the active organisation.
   * Idempotent via @@unique([plannedJobId, plannedFor]).
   */
  async run(today = todayInNairobi()): Promise<PlannedRunSummary> {
    const due = await this.db.plannedJob.findMany({
      where: {
        status: 'ACTIVE',
        nextDue: { lte: parseDateOnly(today) },
        property: propertyScope(),
      },
      include: {
        property: { select: { id: true, name: true } },
        unit: { select: { id: true, number: true } },
        vendor: { select: { id: true, name: true, phone: true, active: true } },
      },
      orderBy: [{ nextDue: 'asc' }, { id: 'asc' }],
    });

    const summary: PlannedRunSummary = { created: 0, skipped: 0, sent: 0, drafted: 0 };
    const year = today.slice(0, 4);
    const now = new Date();

    for (const job of due) {
      const plan = planNextRun(job, today);
      const place = maintenancePlace(job.property.name, job.unit?.number);
      const advanceData = {
        nextDue: parseDateOnly(plan.nextDue),
        ...(plan.deactivate ? { status: 'INACTIVE' as const } : {}),
      };

      if (!plan.plannedFor) {
        await this.db.plannedJob.update({ where: { id: job.id }, data: advanceData });
        continue;
      }

      const openPrev = await this.db.maintenanceRequest.findFirst({
        where: {
          plannedJobId: job.id,
          status: { in: ['OPEN', 'IN_PROGRESS'] },
        },
        orderBy: [{ createdAt: 'desc' }],
        select: { id: true, number: true },
      });

      if (openPrev) {
        await this.db.plannedJob.update({ where: { id: job.id }, data: advanceData });
        await this.notifyPropertyStaff(job.orgId, job.propertyId, {
          title: 'Planned job skipped',
          body: `${job.title} at ${place} wasn't created because the last one (${openPrev.number}) is still open.`,
        });
        summary.skipped++;
        continue;
      }

      const hasVendor = Boolean(job.vendorId && job.vendor);
      const vendorInactive = hasVendor && !job.vendor!.active;
      const activeVendor = hasVendor && job.vendor!.active ? job.vendor! : null;

      let woResult: Awaited<ReturnType<WorkOrdersService['createForPlannedRunInTx']>> | null = null;
      let createdNow = false;
      try {
        await this.db.$transaction(async (tx) => {
          const number = await nextCode(tx, job.orgId, `maintenance:${year}`, `MNT-${year}-`, 6);
          const createdReq = await tx.maintenanceRequest.create({
            data: {
              orgId: job.orgId,
              propertyId: job.propertyId,
              unitId: job.unitId,
              tenancyId: null,
              tenantId: null,
              plannedJobId: job.id,
              plannedFor: parseDateOnly(plan.plannedFor!),
              number,
              category: job.category,
              priority: job.priority,
              status: 'OPEN',
              title: job.title,
              description: `Planned: ${job.description}`,
              photoUploadIds: [],
              createdById: null,
            },
          });

          await this.audit.record(
            {
              action: 'maintenance_request.create',
              entity: 'maintenance_request',
              entityId: createdReq.id,
              after: {
                number: createdReq.number,
                propertyId: createdReq.propertyId,
                unitId: createdReq.unitId,
                plannedJobId: createdReq.plannedJobId,
                plannedFor: plan.plannedFor,
                category: createdReq.category,
                priority: createdReq.priority,
                status: createdReq.status,
                title: createdReq.title,
              },
            },
            tx,
          );

          await this.outbox?.emit(tx, {
            orgId: job.orgId,
            type: 'maintenance.created',
            entityId: createdReq.id,
          });

          await tx.plannedJob.update({ where: { id: job.id }, data: advanceData });

          if (activeVendor) {
            woResult = await this.workOrders.createForPlannedRunInTx(tx, {
              orgId: job.orgId,
              maintenanceRequestId: createdReq.id,
              propertyId: job.propertyId,
              vendorId: activeVendor.id,
              instructions: job.instructions,
              quoteRequired: job.quoteRequired,
              agreedAmount: job.agreedAmount,
              autoSend: job.autoSend,
              year,
              now,
            });
          }
        });
        createdNow = true;
      } catch (e) {
        if (violatesUnique(e, 'plannedJobId')) {
          // Already created for this (plannedJobId, plannedFor): treat it as done and move on.
          await this.db.plannedJob.update({ where: { id: job.id }, data: advanceData });
          continue;
        }
        throw e;
      }

      if (!createdNow) continue;
      summary.created++;

      if (vendorInactive) {
        await this.notifyPropertyStaff(job.orgId, job.propertyId, {
          title: 'Planned job created without work order',
          body: `${job.title} at ${place} was created without a work order because ${job.vendor!.name} is no longer active.`,
        });
      } else if (woResult !== null) {
        const wo = woResult as Awaited<ReturnType<WorkOrdersService['createForPlannedRunInTx']>>;
        if (wo.decision.send && wo.token && activeVendor) {
          summary.sent++;
          await this.workOrders.sendPlannedWorkOrderSms(job.orgId, {
            number: wo.number,
            title: job.title,
            priority: job.priority,
            propertyName: job.property.name,
            unitNumber: job.unit?.number ?? null,
            vendorPhone: activeVendor.phone,
            token: wo.token,
          });
        } else {
          summary.drafted++;
          const body =
            wo.decision.reason === 'NEEDS_APPROVAL'
              ? `${job.title} at ${place} needs approval before it can be sent`
              : `${job.title} at ${place} is ready to send`;
          await this.notifyPropertyStaff(job.orgId, job.propertyId, {
            title:
              wo.decision.reason === 'NEEDS_APPROVAL'
                ? 'Planned work order needs approval'
                : 'Planned work order ready to send',
            body,
          });
        }
      }
    }

    return summary;
  }

  /** Scheduled nightly run across every open organisation. */
  async runAll(today = todayInNairobi()) {
    const orgs = await this.prisma.organization.findMany({
      where: { status: { not: 'CLOSED' } },
      select: { id: true },
    });
    const totals = { organizations: orgs.length, created: 0, skipped: 0, sent: 0, drafted: 0 };
    for (const o of orgs) {
      try {
        const res = await runWithContext(emptyContext({ orgId: o.id }), () => this.run(today));
        totals.created += res.created;
        totals.skipped += res.skipped;
        totals.sent += res.sent;
        totals.drafted += res.drafted;
      } catch (e) {
        this.log.error(
          { err: e, orgId: o.id },
          'Planned maintenance run failed for an organisation',
        );
      }
    }
    return totals;
  }

  private async notifyPropertyStaff(
    orgId: string,
    propertyId: string,
    n: { title: string; body: string },
  ) {
    const userIds = await this.notifications.findStaffWithPermission(orgId, {
      permission: 'maintenance:update',
      propertyId,
    });
    await this.notifications.notifyUsers(userIds, {
      orgId,
      kind: 'MAINTENANCE_UPDATE',
      title: n.title,
      body: n.body,
      actionUrl: '/maintenance',
    });
  }

  private async find(id: string): Promise<PlannedJobRow> {
    const row = await this.db.plannedJob.findFirst({
      where: { id, property: propertyScope() },
      include: INCLUDE,
    });
    if (!row) throw AppError.notFound('Planned job');
    return row;
  }
}

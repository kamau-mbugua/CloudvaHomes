import { Inject, Injectable, Optional } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { type PaginationQueryDto, pageMeta, toSkipTake } from '../../common/http/pagination.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { MaintenanceRequest, Prisma, WorkOrderStatus } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { orgContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { UploadsService } from '../files/uploads.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { nextCode } from '../portfolio/codes.js';
import { optionalText } from '../portfolio/fields.js';
import {
  isOverdue,
  overdueWhere,
  readResponseTargets,
  type ResponseHours,
  type ResponseTargetsSetting,
  targetAt,
} from './sla.js';
import {
  canTenantRate,
  TENANT_RATING_WINDOW_MS,
  tenantStage,
  tenantVendorName,
} from './tenant-maintenance.rules.js';
import { canReceive } from './task-pushes.rules.js';
import { VendorsService } from './vendors.service.js';
import { propertyScope } from '../portfolio/property-scope.js';
import { WebhookOutbox } from '../webhooks/webhook-outbox.service.js';
import {
  lockMaintenanceRequestRow,
  WORK_ORDER_FINAL_STATUSES,
  WORK_ORDER_NON_FINAL_STATUSES,
  WORK_ORDER_OPEN_SENT_STATUSES,
} from './work-orders.service.js';
import type {
  ConvertMaintenanceToExpenseDto,
  CreateMaintenanceRequestDto,
  CreateTenantMaintenanceRequestDto,
  ListMaintenanceQueryDto,
  RateMaintenanceRequestDto,
  UpdateMaintenanceRequestDto,
  VendorCompleteJobDto,
} from './maintenance.dto.js';
import {
  maintenanceExpenseSuffix,
  maintenanceLatePlace,
  maintenancePlace,
  maintenancePlaceLabel,
} from './place.js';

/** Photos a vendor can add to a job through their link. */
const MAX_VENDOR_PHOTOS = 10;

const INCLUDE = {
  property: { select: { id: true, code: true, name: true } },
  unit: { select: { id: true, number: true, floor: true } },
  tenant: {
    select: {
      id: true,
      code: true,
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
      userId: true,
    },
  },
  expense: {
    select: {
      id: true,
      name: true,
      amount: true,
      incurredOn: true,
      voidedAt: true,
    },
  },
  vendor: { select: { id: true, name: true, phone: true } },
  plannedJob: { select: { id: true, title: true } },
  workOrders: {
    select: {
      status: true,
      createdAt: true,
      vendor: { select: { name: true } },
      bills: { where: { status: { not: 'VOID' } }, select: { id: true } },
    },
  },
} as const;

const FINAL_WORK_ORDER_SET = new Set<WorkOrderStatus>(WORK_ORDER_FINAL_STATUSES);

type MaintenanceRow = MaintenanceRequest & {
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string; floor: number } | null;
  tenant: {
    id: string;
    code: string;
    firstName: string;
    lastName: string;
    phone: string;
    email: string | null;
    userId: string | null;
  } | null;
  expense: {
    id: string;
    name: string;
    amount: bigint;
    incurredOn: Date;
    voidedAt: Date | null;
  } | null;
  vendor: { id: string; name: string; phone: string } | null;
  plannedJob: { id: string; title: string } | null;
  workOrders: {
    status: WorkOrderStatus;
    createdAt: Date;
    vendor: { name: string };
    bills: { id: string }[];
  }[];
};

function snapshot(m: MaintenanceRequest) {
  return {
    number: m.number,
    propertyId: m.propertyId,
    unitId: m.unitId,
    tenancyId: m.tenancyId,
    tenantId: m.tenantId,
    category: m.category,
    priority: m.priority,
    status: m.status,
    title: m.title,
    description: m.description,
    photoUploadIds: m.photoUploadIds,
    resolutionNote: m.resolutionNote,
    expenseId: m.expenseId,
  };
}

@Injectable()
export class MaintenanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
    private readonly expenses: ExpensesService,
    private readonly notifications: NotificationsService,
    private readonly vendors: VendorsService,
    private readonly cipher: FieldCipher,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  private vendorUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/r/${token}`;
  }

  /** A new vendor link: the hash finds it, the encrypted copy lets staff copy it again. */
  private newVendorToken(orgId: string) {
    const token = randomToken();
    return {
      token,
      data: {
        vendorTokenHash: sha256(token),
        vendorTokenEnc: this.cipher.encrypt(token, `${orgId}:maintenance.vendorToken`),
      },
    };
  }

  private openVendorToken(row: { orgId: string; vendorTokenEnc: Uint8Array | null }) {
    return row.vendorTokenEnc
      ? this.cipher.decrypt(row.vendorTokenEnc, `${row.orgId}:maintenance.vendorToken`)
      : null;
  }

  /** The vendor's job link, made on first use. Only for a job with a vendor on it. */
  async getVendorLink(id: string) {
    const row = await this.find(id);
    if (!row.vendorId) throw AppError.conflict('Assign a vendor first', 'NO_VENDOR');
    const token =
      this.openVendorToken(row) ??
      (await this.setVendorToken(row, 'maintenance.vendor_link_create'));
    return { url: this.vendorUrl(token) };
  }

  /** A new vendor link; the old one stops working. */
  async rotateVendorLink(id: string) {
    const row = await this.find(id);
    if (!row.vendorId) throw AppError.conflict('Assign a vendor first', 'NO_VENDOR');
    const token = await this.setVendorToken(row, 'maintenance.vendor_link_rotate');
    return { url: this.vendorUrl(token) };
  }

  private async setVendorToken(row: { id: string; orgId: string }, action: string) {
    const { token, data } = this.newVendorToken(row.orgId);
    await this.db.$transaction(async (tx) => {
      await tx.maintenanceRequest.update({ where: { id: row.id }, data });
      await this.audit.record({ action, entity: 'maintenance_request', entityId: row.id }, tx);
    });
    return token;
  }

  /**
   * Phase 18: send the job to a vendor (or take it back). Assigning starts an open job and by
   * default texts the vendor the job, their link and the organisation's number for access —
   * not the tenant's. A different vendor gets a new link (the previous vendor's stops
   * working); taking the vendor off removes it. Audited.
   */
  async assign(id: string, vendorId: string | null, notify = true) {
    const before = await this.find(id);
    if (before.status === 'RESOLVED' || before.status === 'CANCELLED') {
      throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
    }
    const vendor = vendorId ? await this.vendors.find(vendorId) : null;
    if (vendor && !vendor.active)
      throw AppError.fieldInvalid('vendorId', 'This vendor is archived');
    const kept = vendor && vendor.id === before.vendorId ? this.openVendorToken(before) : null;
    const fresh = vendor && !kept ? this.newVendorToken(before.orgId) : null;
    const token = kept ?? fresh?.token ?? null;
    await this.db.$transaction(async (tx) => {
      let currentStatus: string = before.status;
      if (vendor) {
        const locked = await lockMaintenanceRequestRow(tx, id);
        if (locked.status === 'RESOLVED' || locked.status === 'CANCELLED') {
          throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
        }
        const openWorkOrders = await tx.workOrder.count({
          where: {
            maintenanceRequestId: id,
            status: { in: [...WORK_ORDER_NON_FINAL_STATUSES] },
          },
        });
        if (openWorkOrders > 0) {
          throw AppError.conflict('This job has an open work order', 'WORK_ORDER_OPEN');
        }
        currentStatus = locked.status;
      }
      await tx.maintenanceRequest.update({
        where: { id },
        data: {
          vendorId: vendor?.id ?? null,
          assignedAt: vendor ? new Date() : null,
          ...(fresh ? fresh.data : vendor ? {} : { vendorTokenHash: null, vendorTokenEnc: null }),
          ...(vendor && currentStatus === 'OPEN' ? { status: 'IN_PROGRESS' } : {}),
        },
      });
      await this.audit.record(
        {
          action: vendor ? 'maintenance.assign' : 'maintenance.unassign',
          entity: 'maintenance_request',
          entityId: id,
          before: { vendorId: before.vendorId, status: before.status },
          after: { vendorId: vendor?.id ?? null },
        },
        tx,
      );
    });
    let notified = false;
    if (vendor && token && notify) {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: before.orgId },
        select: { name: true, phone: true },
      });
      const text =
        `${org.name}: job ${before.number} — ${before.title} (${before.priority.toLowerCase()}) at ` +
        `${maintenancePlace(before.property.name, before.unit?.number)}. Details: ${this.vendorUrl(token)} ` +
        `Access: call ${org.phone}.`;
      try {
        await this.notifications.sendVendorJob(before.orgId, vendor.phone, text);
        notified = true;
      } catch {
        notified = false;
      }
    }
    return { ...(await this.get(id)), vendorNotified: notified };
  }

  private async loadTargets(orgId: string): Promise<ResponseTargetsSetting> {
    const org = await this.db.organization.findUnique({
      where: { id: orgId },
      select: { settings: true },
    });
    return readResponseTargets(org?.settings);
  }

  private view(rows: MaintenanceRow[], hours: Readonly<ResponseHours>) {
    const perms = currentContext()?.permissions ?? new Set<string>();
    const canUpdate = perms.has('maintenance:update');
    const canCreateExpense = perms.has('expenses:create');
    const now = new Date();

    return rows.map((r) => {
      const activeExpense = r.expense && !r.expense.voidedAt ? r.expense : null;
      const isTerminal = r.status === 'RESOLVED' || r.status === 'CANCELLED';
      return {
        id: r.id,
        number: r.number,
        code: r.number,
        category: r.category,
        priority: r.priority,
        status: r.status,
        title: r.title,
        description: r.description,
        photoUploadIds: r.photoUploadIds,
        vendorNote: r.vendorNote,
        vendorPhotoUploadIds: r.vendorPhotoUploadIds,
        vendorCompletedAt: r.vendorCompletedAt,
        hasVendorLink: Boolean(r.vendorTokenHash),
        resolutionNote: r.resolutionNote,
        resolvedById: r.resolvedById,
        resolvedAt: r.resolvedAt,
        tenantRating:
          r.tenantRating !== null
            ? {
                stars: r.tenantRating,
                comment: r.tenantRatingComment,
                ratedAt: r.tenantRatedAt,
              }
            : null,
        createdById: r.createdById,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        property: r.property,
        unit: r.unit,
        tenant: r.tenant
          ? {
              id: r.tenant.id,
              code: r.tenant.code,
              name: `${r.tenant.firstName} ${r.tenant.lastName}`,
              firstName: r.tenant.firstName,
              lastName: r.tenant.lastName,
              phone: r.tenant.phone,
              email: r.tenant.email,
            }
          : null,
        expense: activeExpense
          ? {
              id: activeExpense.id,
              name: activeExpense.name,
              amount: activeExpense.amount,
              incurredOn: formatDateOnly(activeExpense.incurredOn),
            }
          : null,
        vendor: r.vendor,
        assignedAt: r.assignedAt,
        plannedJob: r.plannedJob ? { id: r.plannedJob.id, title: r.plannedJob.title } : null,
        plannedFor: r.plannedFor ? formatDateOnly(r.plannedFor) : null,
        workOrders: {
          total: r.workOrders.length,
          open: r.workOrders.filter((w) => !FINAL_WORK_ORDER_SET.has(w.status)).length,
        },
        overdue: isOverdue(r, now, hours),
        canResolve: canUpdate && !isTerminal,
        canCancel: canUpdate && !isTerminal,
        canConvertToExpense:
          canCreateExpense &&
          !activeExpense &&
          !r.workOrders.some((w) => w.bills.length > 0) &&
          r.status !== 'CANCELLED',
      };
    });
  }

  private tenantView(rows: MaintenanceRow[], targets: ResponseTargetsSetting, now = new Date()) {
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      description: r.description,
      category: r.category,
      priority: r.priority,
      status: r.status,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt,
      resolutionNote: r.resolutionNote,
      property: { id: r.property.id, name: r.property.name },
      unit: r.unit ? { id: r.unit.id, number: r.unit.number } : null,
      photoUploadIds: r.photoUploadIds,
      stage: tenantStage(r, r.workOrders),
      vendorName: tenantVendorName(r, r.workOrders),
      targetAt: targets.showToTenants ? targetAt(r, targets.hours) : null,
      late: targets.showToTenants ? isOverdue(r, now, targets.hours) : null,
      rating:
        r.tenantRating !== null
          ? {
              stars: r.tenantRating,
              comment: r.tenantRatingComment,
              ratedAt: r.tenantRatedAt,
            }
          : null,
      canRate: canTenantRate(r, now),
    }));
  }

  private where(
    q: ListMaintenanceQueryDto,
    now: Date,
    hours: Readonly<ResponseHours>,
  ): Prisma.MaintenanceRequestWhereInput {
    const term = q.q?.trim();
    return {
      AND: [
        { property: propertyScope() },
        q.propertyId ? { propertyId: q.propertyId } : {},
        q.unitId ? { unitId: q.unitId } : {},
        q.tenantId ? { tenantId: q.tenantId } : {},
        q.status ? { status: q.status } : {},
        q.priority ? { priority: q.priority } : {},
        q.category ? { category: q.category } : {},
        q.vendorId ? { vendorId: q.vendorId } : {},
        q.late ? overdueWhere(now, hours) : {},
        term
          ? {
              OR: [
                { number: { contains: term, mode: 'insensitive' } },
                { title: { contains: term, mode: 'insensitive' } },
                { description: { contains: term, mode: 'insensitive' } },
                { unit: { number: { contains: term, mode: 'insensitive' } } },
                { tenant: { firstName: { contains: term, mode: 'insensitive' } } },
                { tenant: { lastName: { contains: term, mode: 'insensitive' } } },
              ],
            }
          : {},
      ],
    };
  }

  async list(q: ListMaintenanceQueryDto) {
    const { orgId } = orgContext();
    const targets = await this.loadTargets(orgId);
    const now = new Date();
    const where = this.where(q, now, targets.hours);
    const scopeWhere: Prisma.MaintenanceRequestWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
    };
    const [rows, total, open, inProgress, resolved, urgentOpen] = await Promise.all([
      this.db.maintenanceRequest.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.maintenanceRequest.count({ where }),
      this.db.maintenanceRequest.count({ where: { ...scopeWhere, status: 'OPEN' } }),
      this.db.maintenanceRequest.count({ where: { ...scopeWhere, status: 'IN_PROGRESS' } }),
      this.db.maintenanceRequest.count({ where: { ...scopeWhere, status: 'RESOLVED' } }),
      this.db.maintenanceRequest.count({
        where: {
          ...scopeWhere,
          status: { in: ['OPEN', 'IN_PROGRESS'] },
          priority: 'URGENT',
        },
      }),
    ]);
    return {
      data: this.view(rows, targets.hours),
      meta: {
        ...pageMeta(total, q),
        counts: { open, inProgress, resolved, urgentOpen },
      },
    };
  }

  async get(id: string) {
    const row = await this.find(id);
    const targets = await this.loadTargets(row.orgId);
    return this.view([row], targets.hours)[0]!;
  }

  private async replay(key: string, dto: CreateMaintenanceRequestDto) {
    const existing = await this.db.maintenanceRequest.findFirst({
      where: { idempotencyKey: key },
      include: INCLUDE,
    });
    if (!existing) return null;
    const targetMatches = dto.unitId
      ? existing.unitId === dto.unitId
      : existing.unitId === null && existing.propertyId === dto.propertyId;
    if (
      !targetMatches ||
      existing.title !== dto.title.trim() ||
      existing.description !== dto.description.trim()
    ) {
      throw AppError.conflict(
        'This Idempotency-Key was already used for a different maintenance request',
        'IDEMPOTENCY_MISMATCH',
      );
    }
    const targets = await this.loadTargets(existing.orgId);
    return { ...this.view([existing], targets.hours)[0]!, replayed: true as const };
  }

  async createForStaff(dto: CreateMaintenanceRequestDto, idempotencyKey?: string) {
    const ctx = orgContext();
    const hasUnit = Boolean(dto.unitId);
    const hasProperty = Boolean(dto.propertyId);
    if (hasUnit === hasProperty) {
      throw AppError.fieldInvalid(
        hasUnit ? 'propertyId' : 'unitId',
        'Send either unitId or propertyId, not both',
      );
    }
    if (idempotencyKey) {
      const replayed = await this.replay(idempotencyKey, dto);
      if (replayed) return replayed;
    }

    let propertyId: string;
    let unitId: string | null = null;
    let tenancyId: string | null = null;
    let tenantId: string | null = null;

    if (dto.unitId) {
      const unit = await this.db.unit.findFirst({
        where: { id: dto.unitId, property: propertyScope() },
        include: {
          property: { select: { id: true, code: true, name: true } },
          tenancies: {
            where: { kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
            orderBy: { startDate: 'desc' },
            take: 1,
            select: { id: true, tenantId: true },
          },
        },
      });
      if (!unit) throw AppError.notFound('Unit');

      const activeTenancy = unit.tenancies[0];
      propertyId = unit.property.id;
      unitId = unit.id;
      tenancyId = activeTenancy?.id ?? null;
      tenantId = dto.tenantId ?? activeTenancy?.tenantId ?? null;
      if (dto.tenantId) {
        const tenant = await this.db.tenant.findFirst({
          where: { id: dto.tenantId },
          select: { id: true },
        });
        if (!tenant) throw AppError.notFound('Tenant');
        tenantId = tenant.id;
      }
    } else {
      const property = await this.db.property.findFirst({
        where: { AND: [{ id: dto.propertyId! }, propertyScope()] },
        select: { id: true },
      });
      if (!property) throw AppError.notFound('Property');
      propertyId = property.id;
    }

    const photoIds = [...new Set(dto.photoUploadIds ?? [])];
    const year = todayInNairobi().slice(0, 4);

    let row: MaintenanceRow;
    try {
      row = await this.db.$transaction(async (tx) => {
        for (const uploadId of photoIds) {
          await this.uploads.attach(tx, uploadId, 'MAINTENANCE_PHOTO', 'photoUploadIds');
        }
        const number = await nextCode(tx, ctx.orgId, `maintenance:${year}`, `MNT-${year}-`, 6);
        const created = await tx.maintenanceRequest.create({
          data: {
            orgId: ctx.orgId,
            propertyId,
            unitId,
            tenancyId,
            tenantId,
            number,
            category: dto.category ?? 'OTHER',
            priority: dto.priority ?? 'MEDIUM',
            status: 'OPEN',
            title: dto.title.trim(),
            description: dto.description.trim(),
            photoUploadIds: photoIds,
            createdById: ctx.userId,
            idempotencyKey: idempotencyKey ?? null,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'maintenance_request.create',
            entity: 'maintenance_request',
            entityId: created.id,
            after: snapshot(created),
          },
          tx,
        );
        await this.outbox?.emit(tx, {
          orgId: ctx.orgId,
          type: 'maintenance.created',
          entityId: created.id,
        });
        return created;
      });
    } catch (e) {
      if (idempotencyKey && violatesUnique(e, 'idempotencyKey')) {
        const replayed = await this.replay(idempotencyKey, dto);
        if (replayed) return replayed;
      }
      throw e;
    }

    if (row.tenant?.userId && row.tenant.userId !== ctx.userId) {
      await this.notifications.notifyUser({
        userId: row.tenant.userId,
        orgId: ctx.orgId,
        tenantId: row.tenant.id,
        kind: 'MAINTENANCE_CREATED',
        title: `Maintenance ticket ${row.number} opened`,
        body: `${row.title} (${maintenancePlaceLabel(row.property.name, row.unit?.number)})`,
        actionUrl: '/tenant',
      });
    }

    const targets = await this.loadTargets(ctx.orgId);
    const view = this.view([row], targets.hours)[0]!;
    return idempotencyKey !== undefined ? { ...view, replayed: false as const } : view;
  }

  async listForTenant(tenantId: string, q: PaginationQueryDto) {
    const { orgId } = orgContext();
    const where: Prisma.MaintenanceRequestWhereInput = { tenantId };
    const [targets, rows, total] = await Promise.all([
      this.loadTargets(orgId),
      this.db.maintenanceRequest.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.maintenanceRequest.count({ where }),
    ]);
    return {
      data: this.tenantView(rows, targets),
      meta: pageMeta(total, q),
    };
  }

  async createForTenant(tenantId: string, dto: CreateTenantMaintenanceRequestDto) {
    const ctx = orgContext();
    const activeTenancies = await this.db.tenancy.findMany({
      where: {
        tenantId,
        kind: 'OCCUPANCY',
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      include: {
        unit: {
          include: {
            property: { select: { id: true, code: true, name: true } },
          },
        },
      },
      orderBy: { startDate: 'desc' },
    });

    if (!activeTenancies.length) {
      throw AppError.conflict(
        'You need an active unit tenancy to submit a maintenance request.',
        'NO_ACTIVE_TENANCY',
      );
    }

    const chosen = dto.unitId
      ? activeTenancies.find((t) => t.unitId === dto.unitId)
      : activeTenancies[0];
    if (!chosen) throw AppError.notFound('Unit');

    const photoIds = [...new Set(dto.photoUploadIds ?? [])];
    const year = todayInNairobi().slice(0, 4);

    const row = await this.db.$transaction(async (tx) => {
      for (const uploadId of photoIds) {
        await this.uploads.attach(tx, uploadId, 'MAINTENANCE_PHOTO', 'photoUploadIds');
      }
      const number = await nextCode(tx, ctx.orgId, `maintenance:${year}`, `MNT-${year}-`, 6);
      const created = await tx.maintenanceRequest.create({
        data: {
          orgId: ctx.orgId,
          propertyId: chosen.unit.property.id,
          unitId: chosen.unit.id,
          tenancyId: chosen.id,
          tenantId,
          number,
          category: dto.category ?? 'OTHER',
          priority: dto.priority ?? 'MEDIUM',
          status: 'OPEN',
          title: dto.title.trim(),
          description: dto.description.trim(),
          photoUploadIds: photoIds,
          createdById: ctx.userId,
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'maintenance_request.create_tenant',
          entity: 'maintenance_request',
          entityId: created.id,
          after: snapshot(created),
        },
        tx,
      );
      await this.outbox?.emit(tx, {
        orgId: ctx.orgId,
        type: 'maintenance.created',
        entityId: created.id,
      });
      return created;
    });

    await this.notifications.notifyOrgStaff(ctx.orgId, {
      kind: 'MAINTENANCE_CREATED',
      title: `New maintenance request ${row.number}`,
      body: `${row.title} — ${maintenanceLatePlace(row.property.name, row.unit?.number)}`,
      actionUrl: '/maintenance',
      excludeUserId: ctx.userId,
    });

    const targets = await this.loadTargets(ctx.orgId);
    return this.tenantView([row], targets)[0]!;
  }

  /** Tenant rates a resolved maintenance request once, within 30 days of resolution. */
  async rateForTenant(tenantId: string, requestId: string, dto: RateMaintenanceRequestDto) {
    const ctx = orgContext();
    const row = await this.db.maintenanceRequest.findFirst({
      where: { id: requestId, tenantId },
      include: INCLUDE,
    });
    if (!row) throw AppError.notFound('Maintenance request');
    if (row.status !== 'RESOLVED') {
      throw AppError.conflict('Only a resolved repair can be rated.', 'NOT_RESOLVED');
    }
    const now = new Date();
    if (!row.resolvedAt || now.getTime() - row.resolvedAt.getTime() > TENANT_RATING_WINDOW_MS) {
      throw AppError.conflict('Ratings close 30 days after a repair is resolved.', 'RATING_CLOSED');
    }
    const comment = optionalText(dto.comment) ?? null;

    await this.db.$transaction(async (tx) => {
      const { count } = await tx.maintenanceRequest.updateMany({
        where: { id: row.id, tenantId, status: 'RESOLVED', tenantRating: null },
        data: {
          tenantRating: dto.stars,
          tenantRatingComment: comment,
          tenantRatedAt: now,
        },
      });
      if (!count) {
        throw AppError.conflict('This repair has already been rated.', 'ALREADY_RATED');
      }
      await this.audit.record(
        {
          action: 'maintenance.tenant_rating',
          entity: 'maintenance_request',
          entityId: row.id,
          after: {
            number: row.number,
            stars: dto.stars,
            hasComment: Boolean(comment),
          },
        },
        tx,
      );
    });

    if (dto.stars <= 2) {
      const members = await withoutOrgScope(() =>
        this.db.membership.findMany({
          where: { orgId: ctx.orgId, status: 'ACTIVE' },
          select: {
            userId: true,
            status: true,
            propertyIds: true,
            role: { select: { systemKey: true, permissions: true } },
          },
        }),
      );
      for (const m of members) {
        if (!canReceive(m, 'maintenance:update', row.propertyId)) continue;
        await this.notifications.notifyUser({
          userId: m.userId,
          orgId: ctx.orgId,
          kind: 'MAINTENANCE_UPDATE',
          title: 'Low repair rating',
          body: `${row.number} was rated ${dto.stars}/5 by the tenant`,
          actionUrl: '/app/maintenance',
        });
      }
    }

    const [updated, targets] = await Promise.all([
      this.db.maintenanceRequest.findUniqueOrThrow({ where: { id: row.id }, include: INCLUDE }),
      this.loadTargets(ctx.orgId),
    ]);
    return this.tenantView([updated], targets, now)[0]!;
  }

  async update(id: string, dto: UpdateMaintenanceRequestDto) {
    const ctx = orgContext();
    const before = await this.find(id);
    const nextPhotoIds =
      dto.photoUploadIds !== undefined ? [...new Set(dto.photoUploadIds)] : undefined;
    const addedPhotos = nextPhotoIds
      ? nextPhotoIds.filter((x) => !before.photoUploadIds.includes(x))
      : [];

    const statusChangedToResolved = dto.status === 'RESOLVED' && before.status !== 'RESOLVED';
    const statusChangedToCancelled = dto.status === 'CANCELLED' && before.status !== 'CANCELLED';

    const row = await this.db.$transaction(async (tx) => {
      const now = new Date();
      if (statusChangedToResolved || statusChangedToCancelled) {
        await lockMaintenanceRequestRow(tx, id);
      }

      if (statusChangedToResolved) {
        const sentOpenCount = await tx.workOrder.count({
          where: {
            maintenanceRequestId: id,
            status: { in: [...WORK_ORDER_OPEN_SENT_STATUSES] },
          },
        });
        if (sentOpenCount > 0) {
          throw AppError.conflict('Verify or cancel its work orders first', 'WORK_ORDERS_OPEN');
        }

        const drafts = await tx.workOrder.findMany({
          where: { maintenanceRequestId: id, status: 'DRAFT' },
          select: { id: true, number: true, vendorId: true, status: true },
        });
        const draftReason = 'The maintenance request was resolved';
        for (const draft of drafts) {
          const { count } = await tx.workOrder.updateMany({
            where: { id: draft.id, status: 'DRAFT' },
            data: {
              status: 'CANCELLED',
              cancelledAt: now,
              cancelledById: ctx.userId,
              cancelReason: draftReason,
            },
          });
          if (count > 0) {
            await tx.workOrderUpdate.create({
              data: {
                orgId: ctx.orgId,
                workOrderId: draft.id,
                actor: 'STAFF',
                userId: ctx.userId,
                fromStatus: 'DRAFT',
                toStatus: 'CANCELLED',
                note: draftReason,
              },
            });
            await this.audit.record(
              {
                action: 'work_order.cancel',
                entity: 'work_order',
                entityId: draft.id,
                before: { number: draft.number, vendorId: draft.vendorId, status: 'DRAFT' },
                after: {
                  number: draft.number,
                  vendorId: draft.vendorId,
                  status: 'CANCELLED',
                  cancelReason: draftReason,
                },
              },
              tx,
            );
          }
        }
      }

      if (statusChangedToCancelled) {
        const openOrders = await tx.workOrder.findMany({
          where: {
            maintenanceRequestId: id,
            status: { in: [...WORK_ORDER_NON_FINAL_STATUSES] },
          },
          select: { id: true, number: true, vendorId: true, status: true },
        });
        const cancelReason = 'The maintenance request was cancelled';
        for (const wo of openOrders) {
          const { count } = await tx.workOrder.updateMany({
            where: { id: wo.id, status: wo.status },
            data: {
              status: 'CANCELLED',
              cancelledAt: now,
              cancelledById: ctx.userId,
              cancelReason,
            },
          });
          if (count > 0) {
            await tx.workOrderUpdate.create({
              data: {
                orgId: ctx.orgId,
                workOrderId: wo.id,
                actor: 'STAFF',
                userId: ctx.userId,
                fromStatus: wo.status,
                toStatus: 'CANCELLED',
                note: cancelReason,
              },
            });
            await this.audit.record(
              {
                action: 'work_order.cancel',
                entity: 'work_order',
                entityId: wo.id,
                before: { number: wo.number, vendorId: wo.vendorId, status: wo.status },
                after: {
                  number: wo.number,
                  vendorId: wo.vendorId,
                  status: 'CANCELLED',
                  cancelReason,
                },
              },
              tx,
            );
          }
        }
      }

      for (const uploadId of addedPhotos) {
        await this.uploads.attach(tx, uploadId, 'MAINTENANCE_PHOTO', 'photoUploadIds');
      }
      const updated = await tx.maintenanceRequest.update({
        where: { id },
        data: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
          ...(dto.category !== undefined ? { category: dto.category } : {}),
          ...(dto.resolutionNote !== undefined
            ? { resolutionNote: optionalText(dto.resolutionNote) ?? null }
            : {}),
          ...(nextPhotoIds !== undefined ? { photoUploadIds: nextPhotoIds } : {}),
          ...(statusChangedToResolved ? { resolvedById: ctx.userId, resolvedAt: now } : {}),
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'maintenance_request.update',
          entity: 'maintenance_request',
          entityId: id,
          before: snapshot(before),
          after: snapshot(updated),
        },
        tx,
      );
      return updated;
    });

    if (
      row.tenant?.userId &&
      (dto.status !== undefined || dto.resolutionNote !== undefined) &&
      (row.status !== before.status || row.resolutionNote !== before.resolutionNote)
    ) {
      const statusLabel = row.status.replace('_', ' ').toLowerCase();
      await this.notifications.notifyUser({
        userId: row.tenant.userId,
        orgId: ctx.orgId,
        tenantId: row.tenant.id,
        kind: 'MAINTENANCE_UPDATE',
        title: `Request ${row.number} is now ${statusLabel}`,
        body: row.resolutionNote ? `${row.title} — ${row.resolutionNote}` : row.title,
        actionUrl: '/tenant',
      });
    }

    const targets = await this.loadTargets(ctx.orgId);
    return this.view([row], targets.hours)[0]!;
  }

  async convertToExpense(id: string, dto: ConvertMaintenanceToExpenseDto) {
    const ctx = orgContext();
    const before = await this.find(id);
    if (before.status === 'CANCELLED') {
      throw AppError.conflict(
        'Cancelled maintenance requests cannot be converted into expenses',
        'MAINTENANCE_CANCELLED',
      );
    }
    if (before.expense && !before.expense.voidedAt) {
      throw AppError.conflict(
        'An expense has already been recorded for this maintenance request',
        'ALREADY_CONVERTED',
      );
    }

    const expenseInput = {
      propertyId: before.propertyId,
      category: 'REPAIRS' as const,
      name:
        dto.name?.trim() ||
        `${before.number}: ${before.title} ${maintenanceExpenseSuffix(before.unit?.number)}`.slice(
          0,
          160,
        ),
      payee: dto.payee,
      reference: dto.reference ?? before.number,
      amount: BigInt(dto.amount),
      incurredOn: dto.incurredOn ?? todayInNairobi(),
      receiptUploadId: dto.receiptUploadId,
    };
    await this.expenses.validateCreate(expenseInput);

    const row = await this.db.$transaction(async (tx) => {
      const locked = await lockMaintenanceRequestRow(tx, id);
      if (locked.status === 'CANCELLED') {
        throw AppError.conflict(
          'Cancelled maintenance requests cannot be converted into expenses',
          'MAINTENANCE_CANCELLED',
        );
      }

      const liveReq = await tx.maintenanceRequest.findUniqueOrThrow({
        where: { id },
        select: { expenseId: true, expense: { select: { voidedAt: true } } },
      });
      if (liveReq.expense && !liveReq.expense.voidedAt) {
        throw AppError.conflict(
          'An expense has already been recorded for this maintenance request',
          'ALREADY_CONVERTED',
        );
      }

      const liveBillCount = await tx.vendorBill.count({
        where: {
          status: { not: 'VOID' },
          workOrder: { maintenanceRequestId: id },
        },
      });
      if (liveBillCount > 0) {
        throw AppError.conflict(
          'This job is already billed through a work order',
          'WORK_ORDER_BILLED',
        );
      }

      const expense = await this.expenses.createInTx(tx, {
        orgId: ctx.orgId,
        propertyId: expenseInput.propertyId,
        category: expenseInput.category,
        name: expenseInput.name,
        payee: expenseInput.payee,
        reference: expenseInput.reference,
        amount: expenseInput.amount,
        incurredOn: expenseInput.incurredOn,
        receiptUploadId: expenseInput.receiptUploadId ?? null,
        createdById: ctx.userId,
      });

      const updated = await tx.maintenanceRequest.update({
        where: { id },
        data: {
          expenseId: expense.id,
          ...(locked.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}),
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'maintenance_request.convert_to_expense',
          entity: 'maintenance_request',
          entityId: id,
          before: snapshot(before),
          after: snapshot(updated),
        },
        tx,
      );
      return updated;
    });

    const targets = await this.loadTargets(ctx.orgId);
    return this.view([row], targets.hours)[0]!;
  }

  async photoContent(id: string, uploadId: string) {
    const req = await this.find(id);
    if (!req.photoUploadIds.includes(uploadId) && !req.vendorPhotoUploadIds.includes(uploadId)) {
      throw AppError.notFound('Photo');
    }
    return this.uploads.content(uploadId);
  }

  // ── Public vendor repair link (/api/v1/public/vendor-jobs/:token) ──

  /**
   * The job behind a vendor link. Rate-limited per address (and per link for writes) since it
   * needs no sign-in. A link works while a vendor is on the job and for 7 days after it closes.
   */
  private async findByVendorToken(token: string, use: 'view' | 'photo' | 'write' = 'view') {
    // One normalised token for both the per-link limits and the lookup, so " token" and
    // "token " can't each get their own allowance for the same job.
    const clean = token?.trim() ?? '';
    const ip = currentContext()?.ip ?? 'unknown';
    await this.rateLimit.hit(
      { key: `vendor-job:ip:${ip}`, limit: 300, windowSeconds: 3600 },
      ...(use === 'photo'
        ? [{ key: `vendor-job:photo:${sha256(clean)}`, limit: 30, windowSeconds: 3600 }]
        : use === 'write'
          ? [{ key: `vendor-job:write:${sha256(clean)}`, limit: 20, windowSeconds: 3600 }]
          : []),
    );
    if (clean.length < 16 || clean.length > 128) throw AppError.notFound('Job');
    return withoutOrgScope(async () => {
      const row = await this.db.maintenanceRequest.findUnique({
        where: { vendorTokenHash: sha256(clean) },
        include: {
          property: { select: { name: true, location: true } },
          unit: { select: { number: true, floor: true } },
          vendor: { select: { name: true } },
        },
      });
      if (!row || !row.vendorId) throw AppError.notFound('Job');
      const closedLongAgo =
        (row.status === 'RESOLVED' || row.status === 'CANCELLED') &&
        (row.resolvedAt ?? row.updatedAt).getTime() < Date.now() - 7 * 24 * 3_600_000;
      if (closedLongAgo) throw AppError.notFound('Job');
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: row.orgId },
        select: { name: true, phone: true },
      });
      return { row, org };
    });
  }

  private toPublicVendorJob(
    row: {
      number: string;
      title: string;
      description: string;
      category: string;
      priority: string;
      status: string;
      photoUploadIds: string[];
      vendorNote: string | null;
      vendorPhotoUploadIds: string[];
      vendorCompletedAt: Date | null;
      property: { name: string; location: string | null };
      unit: { number: string; floor: number } | null;
      vendor: { name: string } | null;
    },
    org: { name: string; phone: string },
  ) {
    return {
      number: row.number,
      title: row.title,
      description: row.description,
      category: row.category,
      priority: row.priority,
      status: row.status,
      property: { name: row.property.name, location: row.property.location },
      unit: row.unit ? { number: row.unit.number, floor: row.unit.floor } : null,
      organization: { name: org.name, phone: org.phone },
      vendor: row.vendor ? { name: row.vendor.name } : null,
      photoUploadIds: row.photoUploadIds,
      vendorNote: row.vendorNote,
      vendorPhotoUploadIds: row.vendorPhotoUploadIds,
      vendorCompletedAt: row.vendorCompletedAt,
    };
  }

  async getPublicJob(token: string) {
    const { row, org } = await this.findByVendorToken(token);
    return this.toPublicVendorJob(row, org);
  }

  async publicJobPhotoContent(token: string, uploadId: string) {
    const { row } = await this.findByVendorToken(token);
    const allowed = [...row.photoUploadIds, ...row.vendorPhotoUploadIds];
    return this.uploads.vendorJobPhotoContent(row.orgId, uploadId, allowed);
  }

  async uploadPublicJobPhoto(token: string, file: { buffer: Buffer; size: number } | undefined) {
    const { row } = await this.findByVendorToken(token, 'photo');
    if (row.status === 'RESOLVED' || row.status === 'CANCELLED') {
      throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
    }
    if (row.vendorPhotoUploadIds.length >= MAX_VENDOR_PHOTOS) {
      throw AppError.fieldInvalid('file', `At most ${MAX_VENDOR_PHOTOS} completion photos`);
    }
    const upload = await this.uploads.createForVendor(
      row.orgId,
      row.vendorId ?? row.createdById ?? row.id,
      file,
    );
    // Attached to the job straight away, so a vendor who closes the page before sending the
    // report doesn't lose the photo. The cap is checked in the same statement that adds the
    // photo, so parallel uploads can't go past it; a refused photo stays unattached and the
    // daily upload clean-up deletes it.
    const added = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const count = await tx.$executeRaw`
          UPDATE "maintenance_requests"
          SET "vendorPhotoUploadIds" = array_append("vendorPhotoUploadIds", ${upload.id}::uuid),
              "updatedAt" = now()
          WHERE "id" = ${row.id}::uuid
            AND cardinality("vendorPhotoUploadIds") < ${MAX_VENDOR_PHOTOS}`;
        if (count === 0) return false;
        await tx.upload.update({ where: { id: upload.id }, data: { attachedAt: new Date() } });
        return true;
      }),
    );
    if (!added) {
      throw AppError.fieldInvalid('file', `At most ${MAX_VENDOR_PHOTOS} completion photos`);
    }
    return upload;
  }

  async completePublicJob(token: string, dto: VendorCompleteJobDto) {
    const { row, org } = await this.findByVendorToken(token, 'write');
    if (row.status === 'RESOLVED' || row.status === 'CANCELLED') {
      throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
    }

    // Photos are attached to the job when they are uploaded through this link, so the report
    // may only name those. Any other ID (say, another job's photo not yet saved) is refused.
    const incomingIds = [...new Set(dto.photoUploadIds ?? [])];
    if (incomingIds.some((id) => !row.vendorPhotoUploadIds.includes(id))) {
      throw new AppError(
        422,
        'UPLOAD_INVALID',
        'That photo can’t be attached here. Upload it again.',
        [
          {
            field: 'photoUploadIds',
            message: 'That photo can’t be attached here. Upload it again.',
          },
        ],
      );
    }
    const nextNote = dto.note !== undefined ? (optionalText(dto.note) ?? null) : row.vendorNote;

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await this.audit.record(
          {
            orgId: row.orgId,
            action: 'maintenance.vendor_report',
            entity: 'maintenance_request',
            entityId: row.id,
            after: {
              vendorId: row.vendorId,
              note: nextNote,
              photos: row.vendorPhotoUploadIds.length,
            },
          },
          tx,
        );
        return tx.maintenanceRequest.update({
          where: { id: row.id },
          data: {
            vendorNote: nextNote,
            vendorCompletedAt: new Date(),
            ...(row.status === 'OPEN' ? { status: 'IN_PROGRESS' } : {}),
          },
          include: {
            property: { select: { name: true, location: true } },
            unit: { select: { number: true, floor: true } },
            vendor: { select: { name: true } },
          },
        });
      }),
    );

    const vendorName = updated.vendor?.name ?? 'Vendor';
    await this.notifications.notifyOrgStaff(row.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Vendor marked ${updated.number} done`,
      body: `${vendorName} reported work complete on ${updated.title} (${maintenancePlaceLabel(updated.property.name, updated.unit?.number)}).`,
      actionUrl: '/maintenance',
    });

    return this.toPublicVendorJob(updated, org);
  }

  private async find(id: string): Promise<MaintenanceRow> {
    const row = await this.db.maintenanceRequest.findFirst({
      where: { id, property: propertyScope() },
      include: INCLUDE,
    });
    if (!row) throw AppError.notFound('Maintenance request');
    return row;
  }
}

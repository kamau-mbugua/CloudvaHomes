import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { OrgKind } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { orgContext } from '../auth/decorators.js';
import { MaintenanceService } from '../maintenance/maintenance.service.js';
import { maintenancePlaceLabel } from '../maintenance/place.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { buildPublicIdempotencyKey } from './idempotency.js';
import {
  PUBLIC_DEFAULT_LIMIT,
  type PublicApplicantsQueryDto,
  type PublicCreateMaintenanceRequestDto,
  type PublicCreatePaymentDto,
  type PublicCursorQueryDto,
  type PublicInvoicesQueryDto,
  type PublicMaintenanceQueryDto,
  type PublicPaymentsQueryDto,
  type PublicRemittancesQueryDto,
  type PublicTenanciesQueryDto,
  type PublicUnitsQueryDto,
  type PublicUpdatedListQueryDto,
} from './public-api.dto.js';
import {
  APPLICANT_PUBLIC_SELECT,
  BOOKING_PUBLIC_SELECT,
  INVOICE_PUBLIC_SELECT,
  MAINTENANCE_PUBLIC_SELECT,
  PAYMENT_CHANNEL_PUBLIC_SELECT,
  PAYMENT_PUBLIC_SELECT,
  PROPERTY_PUBLIC_SELECT,
  REMITTANCE_PUBLIC_SELECT,
  TENANCY_PUBLIC_SELECT,
  TENANT_PUBLIC_SELECT,
  toPublicApplicant,
  toPublicBooking,
  toPublicInvoice,
  toPublicMaintenanceRequest,
  toPublicPayment,
  toPublicPaymentChannel,
  toPublicProperty,
  toPublicRemittance,
  toPublicTenancy,
  toPublicTenant,
  toPublicUnit,
  toPublicVacancy,
  UNIT_PUBLIC_SELECT,
  VACANCY_PUBLIC_SELECT,
} from './public-api.mappers.js';

export interface CursorPage<T> {
  data: T[];
  nextCursor: string | null;
}

function parseIsoTimestamp(raw: string, field: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.fieldInvalid(field, `${field} must be a valid ISO-8601 timestamp`);
  }
  return parsed;
}

function paginateRows<R extends { id: string }, T>(
  rows: R[],
  limit: number,
  map: (row: R) => T,
): CursorPage<T> {
  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  return {
    data: slice.map(map),
    nextCursor: hasMore && last ? encodeCursor(last.id) : null,
  };
}

function requireApiKeyContext() {
  const ctx = orgContext();
  if (!ctx.apiKeyId) {
    throw AppError.unauthenticated('API_KEY_REQUIRED', 'Use a KodiHQ API key');
  }
  return ctx as typeof ctx & { apiKeyId: string };
}

@Injectable()
export class PublicApiService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly payments: PaymentsService,
    private readonly maintenance: MaintenanceService,
    private readonly notifications: NotificationsService,
  ) {}

  async listProperties(q: PublicUpdatedListQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.property.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
      },
      select: PROPERTY_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicProperty);
  }

  async getProperty(id: string) {
    orgContext();
    const row = await this.db.property.findFirst({
      where: { id },
      select: PROPERTY_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Property');
    return toPublicProperty(row);
  }

  async listUnits(q: PublicUnitsQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.unit.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      },
      select: UNIT_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicUnit);
  }

  async getUnit(id: string) {
    orgContext();
    const row = await this.db.unit.findFirst({
      where: { id },
      select: UNIT_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Unit');
    return toPublicUnit(row);
  }

  async listTenants(q: PublicUpdatedListQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.tenant.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
      },
      select: TENANT_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicTenant);
  }

  async getTenant(id: string) {
    orgContext();
    const row = await this.db.tenant.findFirst({
      where: { id },
      select: TENANT_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Tenant');
    return toPublicTenant(row);
  }

  async listTenancies(q: PublicTenanciesQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.tenancy.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.unitId ? { unitId: q.unitId } : {}),
        ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      },
      select: TENANCY_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicTenancy);
  }

  async getTenancy(id: string) {
    orgContext();
    const row = await this.db.tenancy.findFirst({
      where: { id },
      select: TENANCY_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Tenancy');
    return toPublicTenancy(row);
  }

  async listInvoices(q: PublicInvoicesQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.invoice.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.tenancyId ? { tenancyId: q.tenancyId } : {}),
      },
      select: INVOICE_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicInvoice);
  }

  async getInvoice(id: string) {
    orgContext();
    const row = await this.db.invoice.findFirst({
      where: { id },
      select: INVOICE_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Invoice');
    return toPublicInvoice(row);
  }

  async listPayments(q: PublicPaymentsQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const createdSince =
      q.createdSince !== undefined ? parseIsoTimestamp(q.createdSince, 'createdSince') : undefined;

    const rows = await this.db.payment.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(createdSince ? { createdAt: { gte: createdSince } } : {}),
        ...(q.tenantId ? { tenantId: q.tenantId } : {}),
      },
      select: PAYMENT_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicPayment);
  }

  async getPayment(id: string) {
    orgContext();
    const row = await this.db.payment.findFirst({
      where: { id },
      select: PAYMENT_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Payment');
    return toPublicPayment(row);
  }

  async createPayment(dto: PublicCreatePaymentDto, rawIdempotencyKey: string | undefined) {
    const ctx = requireApiKeyContext();
    const storedKey = buildPublicIdempotencyKey(ctx.apiKeyId, rawIdempotencyKey);
    const created = await this.payments.create(dto, storedKey);
    return {
      data: await this.getPayment(created.id),
      replayed: Boolean(created.replayed),
    };
  }

  async listPaymentChannels(q: PublicCursorQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;

    const rows = await this.db.paymentChannel.findMany({
      where: afterId ? { id: { gt: afterId } } : undefined,
      select: PAYMENT_CHANNEL_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicPaymentChannel);
  }

  async listVacancies(q: PublicUpdatedListQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.vacancy.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
      },
      select: VACANCY_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicVacancy);
  }

  async getVacancy(id: string) {
    orgContext();
    const row = await this.db.vacancy.findFirst({
      where: { id },
      select: VACANCY_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Vacancy');
    return toPublicVacancy(row);
  }

  async listBookings(q: PublicUpdatedListQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    // Staff bookings list leaves out calendar date blocks (`kind: 'BLOCK'`).
    const rows = await this.db.booking.findMany({
      where: {
        kind: 'STAY',
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
      },
      select: BOOKING_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicBooking);
  }

  async getBooking(id: string) {
    orgContext();
    const row = await this.db.booking.findFirst({
      where: { id, kind: 'STAY' },
      select: BOOKING_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Booking');
    return toPublicBooking(row);
  }

  async listMaintenanceRequests(q: PublicMaintenanceQueryDto) {
    orgContext();
    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.maintenanceRequest.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      },
      select: MAINTENANCE_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicMaintenanceRequest);
  }

  async getMaintenanceRequest(id: string) {
    orgContext();
    const row = await this.db.maintenanceRequest.findFirst({
      where: { id },
      select: MAINTENANCE_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Maintenance request');
    return toPublicMaintenanceRequest(row);
  }

  async createMaintenanceRequest(
    dto: PublicCreateMaintenanceRequestDto,
    rawIdempotencyKey: string | undefined,
  ) {
    const ctx = requireApiKeyContext();
    const storedKey = buildPublicIdempotencyKey(ctx.apiKeyId, rawIdempotencyKey);
    const created = await this.maintenance.createForStaff(dto, storedKey);
    const replayed = Boolean('replayed' in created && created.replayed);

    if (!replayed) {
      const staffIds = await this.notifications.findStaffWithPermission(ctx.orgId, {
        permission: 'maintenance:update',
        propertyId: created.property.id,
      });
      await this.notifications.notifyUsers(staffIds, {
        orgId: ctx.orgId,
        kind: 'MAINTENANCE_CREATED',
        title: `New maintenance ticket ${created.number} from ${ctx.apiKeyName ?? 'API key'}`,
        body: `${created.title} (${maintenancePlaceLabel(created.property.name, created.unit?.number)})`,
        actionUrl: `/app/maintenance?q=${encodeURIComponent(created.number)}`,
      });
    }

    return {
      data: await this.getMaintenanceRequest(created.id),
      replayed,
    };
  }

  private async assertOrgKinds(orgId: string, allowed: readonly OrgKind[]): Promise<void> {
    const org = await this.db.organization.findUnique({
      where: { id: orgId },
      select: { kind: true },
    });
    if (!org || !allowed.includes(org.kind)) {
      throw AppError.forbidden();
    }
  }

  async listApplicants(q: PublicApplicantsQueryDto) {
    const { orgId } = orgContext();
    await this.assertOrgKinds(orgId, ['LANDLORD', 'AGENCY']);

    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.applicant.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.vacancyId ? { vacancyId: q.vacancyId } : {}),
      },
      select: APPLICANT_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicApplicant);
  }

  async getApplicant(id: string) {
    const { orgId } = orgContext();
    await this.assertOrgKinds(orgId, ['LANDLORD', 'AGENCY']);

    const row = await this.db.applicant.findFirst({
      where: { id },
      select: APPLICANT_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Applicant');
    return toPublicApplicant(row);
  }

  async listRemittances(q: PublicRemittancesQueryDto) {
    const { orgId } = orgContext();
    await this.assertOrgKinds(orgId, ['AGENCY']);

    const limit = q.limit ?? PUBLIC_DEFAULT_LIMIT;
    const afterId = q.cursor !== undefined ? decodeCursor(q.cursor) : undefined;
    const updatedSince =
      q.updatedSince !== undefined ? parseIsoTimestamp(q.updatedSince, 'updatedSince') : undefined;

    const rows = await this.db.remittance.findMany({
      where: {
        ...(afterId ? { id: { gt: afterId } } : {}),
        ...(updatedSince ? { updatedAt: { gte: updatedSince } } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.landlordId ? { landlordId: q.landlordId } : {}),
        ...(q.period ? { period: q.period } : {}),
      },
      select: REMITTANCE_PUBLIC_SELECT,
      orderBy: { id: 'asc' },
      take: limit + 1,
    });
    return paginateRows(rows, limit, toPublicRemittance);
  }

  async getRemittance(id: string) {
    const { orgId } = orgContext();
    await this.assertOrgKinds(orgId, ['AGENCY']);

    const row = await this.db.remittance.findFirst({
      where: { id },
      select: REMITTANCE_PUBLIC_SELECT,
    });
    if (!row) throw AppError.notFound('Remittance');
    return toPublicRemittance(row);
  }
}

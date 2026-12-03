import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { orgContext } from '../auth/decorators.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import {
  PUBLIC_DEFAULT_LIMIT,
  type PublicInvoicesQueryDto,
  type PublicMaintenanceQueryDto,
  type PublicPaymentsQueryDto,
  type PublicTenanciesQueryDto,
  type PublicUnitsQueryDto,
  type PublicUpdatedListQueryDto,
} from './public-api.dto.js';
import {
  BOOKING_PUBLIC_SELECT,
  INVOICE_PUBLIC_SELECT,
  MAINTENANCE_PUBLIC_SELECT,
  PAYMENT_PUBLIC_SELECT,
  PROPERTY_PUBLIC_SELECT,
  TENANCY_PUBLIC_SELECT,
  TENANT_PUBLIC_SELECT,
  toPublicBooking,
  toPublicInvoice,
  toPublicMaintenanceRequest,
  toPublicPayment,
  toPublicProperty,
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

@Injectable()
export class PublicApiService {
  constructor(@Inject(DB) private readonly db: Db) {}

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
}

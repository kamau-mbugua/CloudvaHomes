import { Inject, Injectable, Logger } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import { Prisma, type Vendor } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import type { PayoutDto } from '../agency/agency.dto.js';
import { payoutHint } from '../agency/landlord-admin.service.js';
import { AuditService } from '../audit/audit.service.js';
import { normalizeEmail, normalizePhone } from '../auth/identifiers.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { requiredPhone } from '../portfolio/fields.js';
import { allowedPropertyIds } from '../portfolio/property-scope.js';
import type { CreateVendorDto, ListVendorsQueryDto, UpdateVendorDto } from './maintenance.dto.js';
import { roundRatingAvg } from './tenant-maintenance.rules.js';

export interface VendorRatingsSummary {
  staff: { average: number | null; count: number };
  tenant: { average: number | null; count: number };
}

const EMPTY_RATINGS: VendorRatingsSummary = {
  staff: { average: null, count: 0 },
  tenant: { average: null, count: 0 },
};

export function toVendor(
  v: Vendor & { _count?: { jobs: number } },
  ratings: VendorRatingsSummary = EMPTY_RATINGS,
) {
  return {
    id: v.id,
    name: v.name,
    phone: v.phone,
    email: v.email,
    trades: v.trades,
    propertyIds: v.propertyIds,
    notes: v.notes,
    kraPin: v.kraPin,
    payout: v.payoutMethod
      ? { method: v.payoutMethod, masked: v.payoutHint, updatedAt: v.payoutUpdatedAt }
      : null,
    ratings,
    active: v.active,
    openJobs: v._count?.jobs,
    createdAt: v.createdAt,
  };
}

/** The organisation's vendors (phase 18): who maintenance jobs can be sent to. */
@Injectable()
export class VendorsService {
  private readonly log = new Logger(VendorsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly cipher: FieldCipher,
    private readonly notifications: NotificationsService,
  ) {}

  private async loadRatings(
    orgId: string,
    vendorIds: readonly string[],
  ): Promise<Map<string, VendorRatingsSummary>> {
    const out = new Map<string, VendorRatingsSummary>();
    if (!vendorIds.length) return out;
    for (const id of vendorIds) {
      out.set(id, {
        staff: { average: null, count: 0 },
        tenant: { average: null, count: 0 },
      });
    }

    const [staffRows, tenantRows] = await Promise.all([
      this.db.$queryRaw<{ vendorId: string; sum: bigint; count: bigint }[]>`
        SELECT "vendorId", SUM("vendorRating")::bigint AS "sum", COUNT("vendorRating")::bigint AS "count"
        FROM "work_orders"
        WHERE "orgId" = ${orgId}::uuid
          AND "vendorId" = ANY(${[...vendorIds]}::uuid[])
          AND "vendorRating" IS NOT NULL
        GROUP BY "vendorId"
      `,
      this.db.$queryRaw<{ vendorId: string; sum: bigint; count: bigint }[]>`
        WITH pairs AS (
          SELECT mr."vendorId" AS "vendorId", mr."id" AS "requestId", mr."tenantRating" AS "rating"
          FROM "maintenance_requests" mr
          WHERE mr."orgId" = ${orgId}::uuid
            AND mr."vendorId" = ANY(${[...vendorIds]}::uuid[])
            AND mr."tenantRating" IS NOT NULL
          UNION
          SELECT wo."vendorId" AS "vendorId", mr."id" AS "requestId", mr."tenantRating" AS "rating"
          FROM "work_orders" wo
          JOIN "maintenance_requests" mr ON mr."id" = wo."maintenanceRequestId"
          WHERE wo."orgId" = ${orgId}::uuid
            AND wo."vendorId" = ANY(${[...vendorIds]}::uuid[])
            AND wo."status" IN ('VERIFIED', 'PAID')
            AND mr."tenantRating" IS NOT NULL
        )
        SELECT "vendorId", SUM("rating")::bigint AS "sum", COUNT("rating")::bigint AS "count"
        FROM pairs
        GROUP BY "vendorId"
      `,
    ]);

    for (const r of staffRows) {
      const entry = out.get(r.vendorId);
      if (!entry) continue;
      const count = Number(r.count);
      entry.staff = { average: roundRatingAvg(Number(r.sum), count), count };
    }
    for (const r of tenantRows) {
      const entry = out.get(r.vendorId);
      if (!entry) continue;
      const count = Number(r.count);
      entry.tenant = { average: roundRatingAvg(Number(r.sum), count), count };
    }
    return out;
  }

  private async validatePropertyIds(rawIds: string[]): Promise<string[]> {
    if (allowedPropertyIds() !== null) {
      throw AppError.forbidden(
        'SERVICE_AREA_SCOPE',
        'Only staff with access to all properties can change a vendor’s service area.',
      );
    }
    const ids = [...new Set(rawIds)];
    if (!ids.length) return [];
    const found = await this.db.property.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw AppError.fieldInvalid('propertyIds', 'One or more selected properties were not found');
    }
    return ids;
  }

  async list(q: ListVendorsQueryDto) {
    const { orgId } = orgContext();
    const term = q.q?.trim();
    const andClauses: Prisma.VendorWhereInput[] = [];
    if (q.active !== 'all') andClauses.push({ active: q.active !== 'false' });
    if (q.trade) andClauses.push({ trades: { has: q.trade } });
    if (q.propertyId) {
      andClauses.push({
        OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: q.propertyId } }],
      });
    }
    if (term) {
      andClauses.push({
        OR: [{ name: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }],
      });
    }
    const where: Prisma.VendorWhereInput = andClauses.length ? { AND: andClauses } : {};
    const [rows, total] = await Promise.all([
      this.db.vendor.findMany({
        where,
        orderBy: { name: 'asc' },
        include: {
          _count: { select: { jobs: { where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } } } },
        },
        ...toSkipTake(q),
      }),
      this.db.vendor.count({ where }),
    ]);
    const ratings = await this.loadRatings(
      orgId,
      rows.map((r) => r.id),
    );
    return paginated(
      rows.map((r) => toVendor(r, ratings.get(r.id))),
      total,
      q,
    );
  }

  async get(id: string) {
    const { orgId } = orgContext();
    const row = await this.db.vendor.findFirst({
      where: { id },
      include: {
        _count: { select: { jobs: { where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } } } },
      },
    });
    if (!row) throw AppError.notFound('Vendor');
    const ratings = await this.loadRatings(orgId, [row.id]);
    return toVendor(row, ratings.get(row.id));
  }

  async create(dto: CreateVendorDto) {
    const { orgId } = orgContext();
    const data = this.fields(dto);
    const propertyIds =
      dto.propertyIds !== undefined ? await this.validatePropertyIds(dto.propertyIds) : [];
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.vendor.create({
          data: {
            orgId,
            name: data.name!,
            phone: data.phone!,
            email: data.email ?? null,
            trades: data.trades ?? [],
            propertyIds,
            notes: data.notes ?? null,
            kraPin: data.kraPin ?? null,
          },
        });
        await this.audit.record(
          { action: 'vendor.create', entity: 'vendor', entityId: row.id, after: toVendor(row) },
          tx,
        );
        return toVendor(row);
      });
    } catch (e) {
      throw this.conflict(e);
    }
  }

  async update(id: string, dto: UpdateVendorDto) {
    const { orgId } = orgContext();
    const before = await this.find(id);
    const data = this.fields(dto);
    const propertyIds =
      dto.propertyIds !== undefined ? await this.validatePropertyIds(dto.propertyIds) : undefined;
    try {
      const updated = await this.db.$transaction(async (tx) => {
        const row = await tx.vendor.update({
          where: { id },
          data: {
            ...data,
            ...(propertyIds !== undefined ? { propertyIds } : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });
        await this.audit.record(
          {
            action: 'vendor.update',
            entity: 'vendor',
            entityId: id,
            before: toVendor(before),
            after: toVendor(row),
          },
          tx,
        );
        return row;
      });
      const ratings = await this.loadRatings(orgId, [updated.id]);
      return toVendor(updated, ratings.get(updated.id));
    } catch (e) {
      throw this.conflict(e);
    }
  }

  async find(id: string): Promise<Vendor> {
    const v = await this.db.vendor.findFirst({ where: { id } });
    if (!v) throw AppError.notFound('Vendor');
    return v;
  }

  /** Returns full decrypted payout details for someone about to pay the vendor. Audited. */
  async getPayout(id: string) {
    const v = await this.find(id);
    if (!v.payoutMethod || !v.payoutEnc) {
      return null;
    }
    const raw = this.cipher.decrypt(v.payoutEnc, `${v.orgId}:vendor.${v.id}.payout`);
    const details = JSON.parse(raw) as Record<string, string>;
    await this.audit.record({
      action: 'vendor.payout_view',
      entity: 'vendor',
      entityId: v.id,
      after: { method: v.payoutMethod, masked: v.payoutHint },
    });
    return {
      ...details,
      method: v.payoutMethod,
      masked: v.payoutHint,
      updatedAt: v.payoutUpdatedAt,
    };
  }

  private async notifyPayoutChanged(
    orgId: string,
    vendor: { id: string; name: string; phone: string },
    hint: string | null,
  ) {
    const [org, owners] = await Promise.all([
      this.db.organization.findUnique({
        where: { id: orgId },
        select: { name: true, phone: true },
      }),
      withoutOrgScope(() =>
        this.db.membership.findMany({
          where: { orgId, status: 'ACTIVE', role: { systemKey: 'OWNER' } },
          select: { userId: true },
        }),
      ),
    ]);
    const orgName = org?.name ?? 'KodiHQ';
    const orgPhone = org?.phone ?? '';
    const smsText = hint
      ? `${orgName} changed where you are paid for jobs to ${hint}. If you didn't ask for this, call ${orgPhone}.`
      : `${orgName} removed your payout details for jobs. If you didn't ask for this, call ${orgPhone}.`;

    try {
      await this.notifications.sendVendorJob(orgId, vendor.phone, smsText);
    } catch (err) {
      this.log.warn({ err, vendorId: vendor.id }, 'Failed to SMS vendor about payout change');
    }

    const noticeBody = hint
      ? `Payout details for ${vendor.name} were changed to ${hint}.`
      : `Payout details for ${vendor.name} were removed.`;
    for (const o of owners) {
      try {
        await this.notifications.notifyUser({
          userId: o.userId,
          orgId,
          kind: 'MAINTENANCE_UPDATE',
          title: 'Vendor payout details changed',
          body: noticeBody,
          actionUrl: '/app/vendors',
        });
      } catch (err) {
        this.log.warn({ err, userId: o.userId }, 'Failed to notify owner of vendor payout change');
      }
    }
  }

  async setPayout(id: string, dto: PayoutDto) {
    requireStepUp();
    const ctx = orgContext();
    const v = await this.find(id);
    const details: Record<string, string> = { method: dto.method };
    let phone: string | undefined;
    if (dto.method === 'BANK') {
      for (const f of ['bankName', 'accountName', 'accountNumber'] as const) {
        if (!dto[f]?.trim()) throw AppError.fieldInvalid(f, 'Required for bank payouts');
      }
      Object.assign(details, {
        bankName: dto.bankName!.trim(),
        branch: dto.branch?.trim() ?? '',
        accountName: dto.accountName!.trim(),
        accountNumber: dto.accountNumber!.replace(/\s/g, ''),
      });
    } else if (dto.method === 'MPESA') {
      phone = requiredPhone('phone', dto.phone ?? '');
      details.phone = phone;
    } else {
      if (!dto.payeeName?.trim()) {
        throw AppError.fieldInvalid('payeeName', 'Who should cheques be made out to?');
      }
      details.payeeName = dto.payeeName.trim();
    }
    const hint = payoutHint(dto, phone);
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.vendor.update({
        where: { id: v.id },
        data: {
          payoutMethod: dto.method,
          payoutEnc: this.cipher.encrypt(
            JSON.stringify(details),
            `${v.orgId}:vendor.${v.id}.payout`,
          ),
          payoutHint: hint,
          payoutUpdatedAt: new Date(),
          payoutUpdatedById: ctx.userId,
        },
      });
      await this.audit.record(
        {
          action: 'vendor.payout_set',
          entity: 'vendor',
          entityId: v.id,
          before: { method: v.payoutMethod, masked: v.payoutHint },
          after: { method: dto.method, masked: hint },
        },
        tx,
      );
      return row;
    });
    await this.notifyPayoutChanged(ctx.orgId, v, hint);
    const ratings = await this.loadRatings(ctx.orgId, [updated.id]);
    return toVendor(updated, ratings.get(updated.id));
  }

  async removePayout(id: string) {
    requireStepUp();
    const ctx = orgContext();
    const v = await this.find(id);
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.vendor.update({
        where: { id: v.id },
        data: {
          payoutMethod: null,
          payoutEnc: null,
          payoutHint: null,
          payoutUpdatedAt: new Date(),
          payoutUpdatedById: ctx.userId,
        },
      });
      await this.audit.record(
        {
          action: 'vendor.payout_remove',
          entity: 'vendor',
          entityId: v.id,
          before: { method: v.payoutMethod, masked: v.payoutHint },
        },
        tx,
      );
      return row;
    });
    await this.notifyPayoutChanged(ctx.orgId, v, null);
    const ratings = await this.loadRatings(ctx.orgId, [updated.id]);
    return toVendor(updated, ratings.get(updated.id));
  }

  private fields(dto: Partial<CreateVendorDto>) {
    const out: Partial<Pick<Vendor, 'name' | 'phone' | 'email' | 'trades' | 'notes' | 'kraPin'>> =
      {};
    if (dto.name !== undefined) out.name = dto.name.trim();
    if (dto.phone !== undefined) {
      const phone = normalizePhone(dto.phone);
      if (!phone)
        throw AppError.fieldInvalid('phone', 'Enter a valid phone number, e.g. 0712 345 678');
      out.phone = phone;
    }
    if (dto.email !== undefined) {
      const raw = dto.email?.trim() ?? '';
      out.email = raw ? normalizeEmail(raw) : null;
      if (raw && !out.email) throw AppError.fieldInvalid('email', 'Enter a valid email address');
    }
    if (dto.trades !== undefined) out.trades = [...new Set(dto.trades)];
    if (dto.notes !== undefined) out.notes = dto.notes?.trim() || null;
    if (dto.kraPin !== undefined) {
      const raw = dto.kraPin?.trim() ?? '';
      out.kraPin = raw ? raw.toUpperCase() : null;
    }
    return out;
  }

  private conflict(e: unknown) {
    return violatesUnique(e, 'phone')
      ? AppError.fieldInvalid('phone', 'You already have a vendor with this phone number')
      : e;
  }
}

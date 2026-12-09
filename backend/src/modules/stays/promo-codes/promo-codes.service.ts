import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { assertHostOrg } from '../host-org.js';
import { parseWholeShillings } from '../listings/listings.service.js';
import { checkPromoCode, normalizePromoCode, RELEASED_BOOKING_STATUSES } from '../rules/promo.js';
import type { CreatePromoCodeDto, UpdatePromoCodeDto } from './promo-codes.dto.js';

const INCLUDE = {
  listing: { select: { id: true, title: true } },
} satisfies Prisma.PromoCodeInclude;

type PromoCodeRow = Prisma.PromoCodeGetPayload<{ include: typeof INCLUDE }>;

function parseOptionalDate(raw: string | null | undefined, field: string): Date | null {
  if (raw === null || raw === undefined) return null;
  try {
    return parseDateOnly(raw);
  } catch {
    throw AppError.fieldInvalid(field, 'Enter a valid date (YYYY-MM-DD)');
  }
}

function toPromoCodeView(row: PromoCodeRow, usesInHand: number) {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    percentBps: row.percentBps,
    amountOff: row.amountOff !== null ? row.amountOff.toString() : null,
    listingId: row.listingId,
    listingTitle: row.listing?.title ?? null,
    validFrom: row.validFrom !== null ? formatDateOnly(row.validFrom) : null,
    validTo: row.validTo !== null ? formatDateOnly(row.validTo) : null,
    minNights: row.minNights,
    maxUses: row.maxUses,
    active: row.active,
    usesInHand,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class PromoCodesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async countUsesInHand(promoCodeIds: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (promoCodeIds.length === 0) return counts;
    const rows = await this.db.promoRedemption.groupBy({
      by: ['promoCodeId'],
      where: {
        promoCodeId: { in: promoCodeIds },
        booking: { status: { notIn: [...RELEASED_BOOKING_STATUSES] } },
      },
      _count: { _all: true },
    });
    for (const r of rows) {
      counts.set(r.promoCodeId, r._count._all);
    }
    return counts;
  }

  private async assertListingInOrg(orgId: string, listingId: string | null): Promise<void> {
    if (listingId === null) return;
    const listing = await this.db.listing.findFirst({
      where: { id: listingId, orgId },
      select: { id: true },
    });
    if (!listing) {
      throw AppError.fieldInvalid('listingId', 'Choose a listing');
    }
  }

  async list() {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const rows = await this.db.promoCode.findMany({
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const uses = await this.countUsesInHand(rows.map((r) => r.id));
    return rows.map((r) => toPromoCodeView(r, uses.get(r.id) ?? 0));
  }

  async create(dto: CreatePromoCodeDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const code = normalizePromoCode(dto.code);
    const amountOff =
      dto.amountOff !== undefined && dto.amountOff !== null
        ? parseWholeShillings(dto.amountOff, 'amountOff', { allowZero: true })
        : null;
    const percentBps = dto.percentBps ?? null;
    const validFromDate = parseOptionalDate(dto.validFrom, 'validFrom');
    const validToDate = parseOptionalDate(dto.validTo, 'validTo');
    const validFrom = validFromDate ? formatDateOnly(validFromDate) : null;
    const validTo = validToDate ? formatDateOnly(validToDate) : null;
    const minNights = dto.minNights ?? null;
    const maxUses = dto.maxUses ?? null;
    const listingId = dto.listingId ?? null;

    const errors = checkPromoCode({
      code,
      kind: dto.kind,
      percentBps,
      amountOff,
      validFrom,
      validTo,
      minNights,
      maxUses,
    });
    if (errors.length > 0) {
      throw AppError.validation(errors);
    }

    await this.assertListingInOrg(ctx.orgId, listingId);

    try {
      const created = await this.db.$transaction(async (tx) => {
        const row = await tx.promoCode.create({
          data: {
            orgId: ctx.orgId,
            code,
            kind: dto.kind,
            percentBps,
            amountOff,
            listingId,
            validFrom: validFromDate,
            validTo: validToDate,
            minNights,
            maxUses,
            active: dto.active ?? true,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'promo_code.create',
            entity: 'promo_code',
            entityId: row.id,
            after: toPromoCodeView(row, 0),
          },
          tx,
        );
        return row;
      });
      return toPromoCodeView(created, 0);
    } catch (e) {
      if (violatesUnique(e, 'code')) {
        throw AppError.conflict('That code already exists', 'PROMO_CODE_TAKEN');
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdatePromoCodeDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const before = await this.db.promoCode.findFirst({ where: { id }, include: INCLUDE });
    if (!before) throw AppError.notFound('Promo code');

    const code = dto.code !== undefined ? normalizePromoCode(dto.code) : before.code;
    const kind = dto.kind ?? before.kind;
    const percentBps = dto.percentBps !== undefined ? dto.percentBps : before.percentBps;
    const amountOff =
      dto.amountOff !== undefined
        ? dto.amountOff === null
          ? null
          : parseWholeShillings(dto.amountOff, 'amountOff', { allowZero: true })
        : before.amountOff;
    const validFromDate =
      dto.validFrom !== undefined
        ? parseOptionalDate(dto.validFrom, 'validFrom')
        : before.validFrom;
    const validToDate =
      dto.validTo !== undefined ? parseOptionalDate(dto.validTo, 'validTo') : before.validTo;
    const validFrom = validFromDate ? formatDateOnly(validFromDate) : null;
    const validTo = validToDate ? formatDateOnly(validToDate) : null;
    const minNights = dto.minNights !== undefined ? dto.minNights : before.minNights;
    const maxUses = dto.maxUses !== undefined ? dto.maxUses : before.maxUses;
    const listingId = dto.listingId !== undefined ? dto.listingId : before.listingId;
    const active = dto.active !== undefined ? dto.active : before.active;

    const errors = checkPromoCode({
      code,
      kind,
      percentBps,
      amountOff,
      validFrom,
      validTo,
      minNights,
      maxUses,
    });
    if (errors.length > 0) {
      throw AppError.validation(errors);
    }

    if (dto.listingId !== undefined) {
      await this.assertListingInOrg(ctx.orgId, listingId);
    }

    const usesMap = await this.countUsesInHand([id]);
    const usesInHand = usesMap.get(id) ?? 0;

    try {
      const updated = await this.db.$transaction(async (tx) => {
        const row = await tx.promoCode.update({
          where: { id },
          data: {
            code,
            kind,
            percentBps,
            amountOff,
            listingId,
            validFrom: validFromDate,
            validTo: validToDate,
            minNights,
            maxUses,
            active,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'promo_code.update',
            entity: 'promo_code',
            entityId: row.id,
            before: toPromoCodeView(before, usesInHand),
            after: toPromoCodeView(row, usesInHand),
          },
          tx,
        );
        return row;
      });
      return toPromoCodeView(updated, usesInHand);
    } catch (e) {
      if (violatesUnique(e, 'code')) {
        throw AppError.conflict('That code already exists', 'PROMO_CODE_TAKEN');
      }
      throw e;
    }
  }

  async remove(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const before = await this.db.promoCode.findFirst({ where: { id }, include: INCLUDE });
    if (!before) throw AppError.notFound('Promo code');

    const redemptions = await this.db.promoRedemption.count({ where: { promoCodeId: id } });
    if (redemptions > 0) {
      throw AppError.conflict('This code has been used. Pause it instead', 'PROMO_CODE_USED');
    }

    await this.db.$transaction(async (tx) => {
      await tx.promoCode.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'promo_code.delete',
          entity: 'promo_code',
          entityId: id,
          before: toPromoCodeView(before, 0),
        },
        tx,
      );
    });
    return { deleted: true };
  }
}

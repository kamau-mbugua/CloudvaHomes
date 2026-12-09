import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { paginated } from '../../../common/http/response.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { UploadsService } from '../../files/uploads.service.js';
import { randomToken } from '../../auth/crypto.js';
import { ENV } from '../../../config/config.module.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import type { Env } from '../../../config/env.js';
import { MAX_MINOR } from '../../portfolio/money.dto.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { assertHostOrg } from '../host-org.js';
import { rulesProblem, type StayRules } from '../rules/terms.js';
import { locationView } from '../rules/location.js';
import { checkBookingTime } from '../rules/booking-time.js';
import { checkSeasons } from '../rules/seasons.js';
import type {
  ListingLocationDto,
  CreateListingDto,
  ListListingsQueryDto,
  ReorderPhotosDto,
  ReplaceSeasonsDto,
  ReplaceSpecialPricesDto,
  UpdateListingDto,
} from './listings.dto.js';

export const MAX_LISTING_PHOTOS = 20;

const INCLUDE = {
  unit: { select: { id: true, number: true, floor: true } },
  property: { select: { id: true, code: true, name: true, location: true, county: true } },
  photos: { orderBy: { position: 'asc' as const } },
  specialPrices: { orderBy: { fromDate: 'asc' as const } },
  seasons: { orderBy: { fromDay: 'asc' as const } },
} satisfies Prisma.ListingInclude;

type ListingRow = Prisma.ListingGetPayload<{ include: typeof INCLUDE }>;

export function parseWholeShillings(
  raw: string,
  field: string,
  opts: { allowZero?: boolean } = {},
): bigint {
  const s = (raw ?? '').trim();
  if (!/^\d+$/.test(s)) {
    throw AppError.fieldInvalid(field, 'Use whole shillings');
  }
  const v = BigInt(s);
  if (v > BigInt(MAX_MINOR)) {
    throw AppError.fieldInvalid(field, 'Amount is too large');
  }
  if (v % 100n !== 0n) {
    throw AppError.fieldInvalid(field, 'Use whole shillings');
  }
  if (!opts.allowZero && v <= 0n) {
    throw AppError.fieldInvalid(field, 'Price must be greater than zero');
  }
  return v;
}

function toPhotoView(p: {
  id: string;
  uploadId: string;
  position: number;
  caption: string | null;
}) {
  return {
    id: p.id,
    uploadId: p.uploadId,
    position: p.position,
    caption: p.caption,
    url: `/api/v1/public/photos/${p.uploadId}`,
  };
}

/** The four location columns from the editor's choice (null clears them). */
function locationData(loc: ListingLocationDto | null | undefined) {
  if (!loc) return { address: null, lat: null, lng: null, placeId: null };
  return {
    address: loc.address.trim(),
    lat: loc.lat,
    lng: loc.lng,
    placeId: loc.placeId?.trim() || null,
  };
}

/** The longest stay can't be shorter than the shortest. */
function assertStayLengths(minNights: number, maxNights: number | null): void {
  if (maxNights !== null && maxNights < minNights) {
    throw AppError.fieldInvalid(
      'maxNights',
      `The longest stay can't be shorter than the shortest (${minNights} nights)`,
    );
  }
}

/** Phase 22: a listing's door code in clear, or null. */
export function openAccessCode(
  cipher: FieldCipher,
  enc: Uint8Array | null,
  orgId: string,
): string | null {
  return enc ? cipher.decrypt(enc, `${orgId}:listing.accessCode`) : null;
}

export function toListingView(l: ListingRow) {
  const photos = l.photos.map(toPhotoView);
  const cover = photos[0] ?? null;
  return {
    id: l.id,
    unitId: l.unitId,
    propertyId: l.propertyId,
    unit: l.unit,
    property: l.property,
    title: l.title,
    description: l.description,
    area: l.area,
    location: locationView(l),
    bedrooms: l.bedrooms,
    bathrooms: l.bathrooms,
    maxGuests: l.maxGuests,
    amenities: l.amenities,
    nightlyPrice: l.nightlyPrice.toString(),
    weekendPrice: l.weekendPrice !== null ? l.weekendPrice.toString() : null,
    cleaningFee: l.cleaningFee.toString(),
    weeklyDiscountBps: l.weeklyDiscountBps,
    monthlyDiscountBps: l.monthlyDiscountBps,
    lastMinuteDays: l.lastMinuteDays,
    lastMinuteBps: l.lastMinuteBps,
    earlyBirdDays: l.earlyBirdDays,
    earlyBirdBps: l.earlyBirdBps,
    extraGuestFee: l.extraGuestFee.toString(),
    guestsIncluded: l.guestsIncluded,
    minNights: l.minNights,
    maxNights: l.maxNights,
    fillGapNights: l.fillGapNights,
    checkInFrom: l.checkInFrom,
    checkOutBy: l.checkOutBy,
    checkInInstructions: l.checkInInstructions,
    houseManual: l.houseManual,
    /** The code itself is never in the view (or the audit log): see `accessCode()`. */
    hasAccessCode: l.accessCodeEnc !== null,
    rulesOverride: (l.rulesOverride as unknown as StayRules | null) ?? null,
    published: l.published,
    coverPhotoId: cover?.id ?? null,
    coverUploadId: cover?.uploadId ?? null,
    coverUrl: cover?.url ?? null,
    photos,
    specialPrices: l.specialPrices.map((sp) => ({
      id: sp.id,
      fromDate: formatDateOnly(sp.fromDate),
      toDate: formatDateOnly(sp.toDate),
      nightlyPrice: sp.nightlyPrice.toString(),
      label: sp.label,
    })),
    seasons: l.seasons.map((s) => ({
      id: s.id,
      name: s.name,
      fromDay: s.fromDay,
      toDay: s.toDay,
      nightlyPrice: s.nightlyPrice !== null ? s.nightlyPrice.toString() : null,
      adjustBps: s.adjustBps,
      minNights: s.minNights,
      maxNights: s.maxNights,
      checkInDays: s.checkInDays,
    })),
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
  };
}

@Injectable()
export class ListingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
    @Inject(ENV) private readonly env: Env,
    private readonly cipher: FieldCipher,
  ) {}

  /** Phase 22: the door code, for the host (audited). */
  async accessCode(id: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    const row = await this.findScoped(id);
    await this.audit.record({
      action: 'listing.access_code_view',
      entity: 'listing',
      entityId: id,
    });
    return { accessCode: openAccessCode(this.cipher, row.accessCodeEnc, orgId) };
  }

  private sealAccessCode(raw: string | null | undefined, orgId: string) {
    const code = raw?.trim();
    return code ? this.cipher.encrypt(code, `${orgId}:listing.accessCode`) : null;
  }

  /** The listing's calendar export URL (phase 20), made on first request. */
  async icalLink(id: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    const row = await this.findScoped(id);
    const token = row.icalToken ?? (await this.setIcalToken(id, 'listing.ical_create'));
    return { url: this.icalUrl(id, token) };
  }

  /** A new secret: the old link stops working (e.g. it was shared by mistake). */
  async rotateIcal(id: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    await this.findScoped(id);
    return { url: this.icalUrl(id, await this.setIcalToken(id, 'listing.ical_rotate')) };
  }

  private async setIcalToken(id: string, action: string): Promise<string> {
    const token = randomToken();
    await this.db.$transaction(async (tx) => {
      await tx.listing.update({ where: { id }, data: { icalToken: token } });
      await this.audit.record({ action, entity: 'listing', entityId: id }, tx);
    });
    return token;
  }

  private icalUrl(id: string, token: string): string {
    const base = (this.env.PUBLIC_API_URL ?? this.env.APP_URL).replace(/\/$/, '');
    return `${base}/api/v1/public/ical/${id}/${token}.ics`;
  }

  private async findScoped(id: string): Promise<ListingRow> {
    const row = await this.db.listing.findFirst({
      where: { id, property: propertyScope() },
      include: INCLUDE,
    });
    if (!row) throw AppError.notFound('Listing');
    return row;
  }

  async mapsConfig(): Promise<{ key: string | null }> {
    const s = await this.db.platformSettings.findUnique({
      where: { id: 1 },
      select: { googleMapsKey: true },
    });
    return { key: s?.googleMapsKey ?? null };
  }

  async list(q: ListListingsQueryDto) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    const where: Prisma.ListingWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.published !== undefined ? { published: q.published } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.listing.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.listing.count({ where }),
    ]);
    return paginated(rows.map(toListingView), total, q);
  }

  async get(id: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    return toListingView(await this.findScoped(id));
  }

  async create(dto: CreateListingDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    assertStayLengths(dto.minNights ?? 1, dto.maxNights ?? null);

    const prop = await this.db.property.findFirst({
      where: { AND: [{ id: dto.propertyId }, propertyScope()] },
      select: { id: true },
    });
    if (!prop) throw AppError.fieldInvalid('propertyId', 'Choose a property');

    const nightlyPrice = parseWholeShillings(dto.nightlyPrice, 'nightlyPrice');
    const weekendPrice =
      dto.weekendPrice !== undefined && dto.weekendPrice !== null
        ? parseWholeShillings(dto.weekendPrice, 'weekendPrice')
        : null;
    const cleaningFee =
      dto.cleaningFee !== undefined
        ? parseWholeShillings(dto.cleaningFee, 'cleaningFee', { allowZero: true })
        : 0n;

    if (dto.rulesOverride !== undefined && dto.rulesOverride !== null) {
      const problem = rulesProblem(dto.rulesOverride);
      if (problem) throw AppError.fieldInvalid('rulesOverride', problem);
    }

    const bookingTimeErrors = checkBookingTime({
      lastMinuteDays: dto.lastMinuteDays ?? null,
      lastMinuteBps: dto.lastMinuteBps ?? null,
      earlyBirdDays: dto.earlyBirdDays ?? null,
      earlyBirdBps: dto.earlyBirdBps ?? null,
    });
    if (bookingTimeErrors.length > 0) {
      throw AppError.validation(bookingTimeErrors);
    }

    const amenities = (dto.amenities ?? []).map((a) => a.trim()).filter(Boolean);

    try {
      const created = await this.db.$transaction(async (tx) => {
        // A unit with this number may already exist (e.g. from the portfolio CSV import):
        // turn it into a listing instead of failing; a unit gets at most one listing.
        const number = dto.unitNumber.trim();
        const existing = await tx.unit.findFirst({
          where: { orgId: ctx.orgId, propertyId: dto.propertyId, number },
          select: { id: true, listing: { select: { id: true } } },
        });
        if (existing?.listing) {
          throw AppError.conflict(
            `Unit ${number} in that property already has a listing`,
            'UNIT_ALREADY_LISTED',
          );
        }
        const unit =
          existing ??
          (await tx.unit.create({
            data: {
              orgId: ctx.orgId,
              propertyId: dto.propertyId,
              number,
              rentAmount: 0n,
            },
          }));
        const row = await tx.listing.create({
          data: {
            orgId: ctx.orgId,
            unitId: unit.id,
            propertyId: dto.propertyId,
            title: dto.title.trim(),
            description: dto.description?.trim() || null,
            area: dto.area?.trim() || null,
            ...locationData(dto.location),
            bedrooms: dto.bedrooms ?? 1,
            bathrooms: dto.bathrooms ?? 1,
            maxGuests: dto.maxGuests ?? 2,
            amenities,
            nightlyPrice,
            weekendPrice,
            cleaningFee,
            weeklyDiscountBps: dto.weeklyDiscountBps ?? null,
            monthlyDiscountBps: dto.monthlyDiscountBps ?? null,
            lastMinuteDays: dto.lastMinuteDays ?? null,
            lastMinuteBps: dto.lastMinuteBps ?? null,
            earlyBirdDays: dto.earlyBirdDays ?? null,
            earlyBirdBps: dto.earlyBirdBps ?? null,
            extraGuestFee:
              dto.extraGuestFee !== undefined
                ? parseWholeShillings(dto.extraGuestFee, 'extraGuestFee', { allowZero: true })
                : 0n,
            guestsIncluded: dto.guestsIncluded ?? null,
            minNights: dto.minNights ?? 1,
            maxNights: dto.maxNights ?? null,
            fillGapNights: dto.fillGapNights ?? false,
            checkInFrom: dto.checkInFrom ?? null,
            checkOutBy: dto.checkOutBy ?? null,
            checkInInstructions: dto.checkInInstructions?.trim() || null,
            houseManual: dto.houseManual?.trim() || null,
            accessCodeEnc: this.sealAccessCode(dto.accessCode, ctx.orgId),
            ...(dto.rulesOverride !== undefined && dto.rulesOverride !== null
              ? { rulesOverride: dto.rulesOverride as unknown as Prisma.InputJsonValue }
              : {}),
            published: dto.published ?? false,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'listing.create',
            entity: 'listing',
            entityId: row.id,
            after: toListingView(row),
          },
          tx,
        );
        return row;
      });
      return toListingView(created);
    } catch (e) {
      if (violatesUnique(e, 'number')) {
        throw AppError.conflict(
          'A unit with this number already exists in that property',
          'UNIT_NUMBER_TAKEN',
        );
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateListingDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const before = await this.findScoped(id);
    assertStayLengths(
      dto.minNights ?? before.minNights,
      dto.maxNights !== undefined ? dto.maxNights : before.maxNights,
    );

    const nightlyPrice =
      dto.nightlyPrice !== undefined
        ? parseWholeShillings(dto.nightlyPrice, 'nightlyPrice')
        : undefined;
    const weekendPrice =
      dto.weekendPrice !== undefined
        ? dto.weekendPrice === null
          ? null
          : parseWholeShillings(dto.weekendPrice, 'weekendPrice')
        : undefined;
    const cleaningFee =
      dto.cleaningFee !== undefined
        ? parseWholeShillings(dto.cleaningFee, 'cleaningFee', { allowZero: true })
        : undefined;

    if (dto.rulesOverride !== undefined && dto.rulesOverride !== null) {
      const problem = rulesProblem(dto.rulesOverride);
      if (problem) throw AppError.fieldInvalid('rulesOverride', problem);
    }

    const bookingTimeErrors = checkBookingTime({
      lastMinuteDays: dto.lastMinuteDays !== undefined ? dto.lastMinuteDays : before.lastMinuteDays,
      lastMinuteBps: dto.lastMinuteBps !== undefined ? dto.lastMinuteBps : before.lastMinuteBps,
      earlyBirdDays: dto.earlyBirdDays !== undefined ? dto.earlyBirdDays : before.earlyBirdDays,
      earlyBirdBps: dto.earlyBirdBps !== undefined ? dto.earlyBirdBps : before.earlyBirdBps,
    });
    if (bookingTimeErrors.length > 0) {
      throw AppError.validation(bookingTimeErrors);
    }

    try {
      const updated = await this.db.$transaction(async (tx) => {
        if (dto.unitNumber !== undefined) {
          await tx.unit.update({
            where: { id: before.unitId },
            data: { number: dto.unitNumber.trim() },
          });
        }
        const row = await tx.listing.update({
          where: { id },
          data: {
            ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
            ...(dto.description !== undefined
              ? { description: dto.description?.trim() || null }
              : {}),
            ...(dto.area !== undefined ? { area: dto.area?.trim() || null } : {}),
            ...(dto.location !== undefined ? locationData(dto.location) : {}),
            ...(dto.bedrooms !== undefined ? { bedrooms: dto.bedrooms } : {}),
            ...(dto.bathrooms !== undefined ? { bathrooms: dto.bathrooms } : {}),
            ...(dto.maxGuests !== undefined ? { maxGuests: dto.maxGuests } : {}),
            ...(dto.amenities !== undefined
              ? { amenities: dto.amenities.map((a) => a.trim()).filter(Boolean) }
              : {}),
            ...(nightlyPrice !== undefined ? { nightlyPrice } : {}),
            ...(weekendPrice !== undefined ? { weekendPrice } : {}),
            ...(cleaningFee !== undefined ? { cleaningFee } : {}),
            ...(dto.weeklyDiscountBps !== undefined
              ? { weeklyDiscountBps: dto.weeklyDiscountBps }
              : {}),
            ...(dto.monthlyDiscountBps !== undefined
              ? { monthlyDiscountBps: dto.monthlyDiscountBps }
              : {}),
            ...(dto.lastMinuteDays !== undefined ? { lastMinuteDays: dto.lastMinuteDays } : {}),
            ...(dto.lastMinuteBps !== undefined ? { lastMinuteBps: dto.lastMinuteBps } : {}),
            ...(dto.earlyBirdDays !== undefined ? { earlyBirdDays: dto.earlyBirdDays } : {}),
            ...(dto.earlyBirdBps !== undefined ? { earlyBirdBps: dto.earlyBirdBps } : {}),
            ...(dto.extraGuestFee !== undefined
              ? {
                  extraGuestFee: parseWholeShillings(dto.extraGuestFee, 'extraGuestFee', {
                    allowZero: true,
                  }),
                }
              : {}),
            ...(dto.guestsIncluded !== undefined ? { guestsIncluded: dto.guestsIncluded } : {}),
            ...(dto.minNights !== undefined ? { minNights: dto.minNights } : {}),
            ...(dto.maxNights !== undefined ? { maxNights: dto.maxNights } : {}),
            ...(dto.fillGapNights !== undefined ? { fillGapNights: dto.fillGapNights } : {}),
            ...(dto.checkInFrom !== undefined ? { checkInFrom: dto.checkInFrom } : {}),
            ...(dto.checkOutBy !== undefined ? { checkOutBy: dto.checkOutBy } : {}),
            ...(dto.checkInInstructions !== undefined
              ? { checkInInstructions: dto.checkInInstructions?.trim() || null }
              : {}),
            ...(dto.houseManual !== undefined
              ? { houseManual: dto.houseManual?.trim() || null }
              : {}),
            ...(dto.accessCode !== undefined
              ? { accessCodeEnc: this.sealAccessCode(dto.accessCode, before.orgId) }
              : {}),
            ...(dto.rulesOverride !== undefined
              ? {
                  rulesOverride:
                    dto.rulesOverride === null
                      ? Prisma.DbNull
                      : (dto.rulesOverride as unknown as Prisma.InputJsonValue),
                }
              : {}),
            ...(dto.published !== undefined ? { published: dto.published } : {}),
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'listing.update',
            entity: 'listing',
            entityId: id,
            before: toListingView(before),
            after: toListingView(row),
          },
          tx,
        );
        return row;
      });
      return toListingView(updated);
    } catch (e) {
      if (violatesUnique(e, 'number')) {
        throw AppError.conflict(
          'A unit with this number already exists in that property',
          'UNIT_NUMBER_TAKEN',
        );
      }
      throw e;
    }
  }

  async remove(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const before = await this.findScoped(id);

    const bookingsCount = await this.db.booking.count({ where: { listingId: id } });
    if (bookingsCount > 0) {
      throw AppError.conflict(
        'This listing has bookings. Unpublish it instead of deleting.',
        'LISTING_HAS_BOOKINGS',
      );
    }

    await this.db.$transaction(async (tx) => {
      const uploadIds = before.photos.map((p) => p.uploadId);
      if (uploadIds.length > 0) {
        await tx.upload.updateMany({
          where: { id: { in: uploadIds } },
          data: { attachedAt: null, createdAt: new Date(0) },
        });
      }
      await tx.listing.delete({ where: { id } });
      await tx.unit.delete({ where: { id: before.unitId } });
      await this.audit.record(
        {
          action: 'listing.delete',
          entity: 'listing',
          entityId: id,
          before: toListingView(before),
        },
        tx,
      );
    });
  }

  async addPhoto(id: string, file: { buffer: Buffer; size: number } | undefined) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const listing = await this.findScoped(id);
    if (listing.photos.length >= MAX_LISTING_PHOTOS) {
      throw AppError.fieldInvalid(
        'file',
        `A listing can have at most ${MAX_LISTING_PHOTOS} photos`,
      );
    }

    const uploaded = await this.uploads.create('LISTING_PHOTO', file);
    const nextPos =
      listing.photos.length === 0 ? 0 : Math.max(...listing.photos.map((p) => p.position)) + 1;

    const photo = await this.db.$transaction(async (tx) => {
      await this.uploads.attach(tx, uploaded.id, 'LISTING_PHOTO', 'file');
      const created = await tx.listingPhoto.create({
        data: {
          orgId: ctx.orgId,
          listingId: id,
          uploadId: uploaded.id,
          position: nextPos,
        },
      });
      await this.audit.record(
        {
          action: 'listing.photo_add',
          entity: 'listing',
          entityId: id,
          after: { photoId: created.id, uploadId: uploaded.id, position: nextPos },
        },
        tx,
      );
      return created;
    });
    return toPhotoView(photo);
  }

  async reorderPhotos(id: string, dto: ReorderPhotosDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const listing = await this.findScoped(id);

    const existingIds = listing.photos.map((p) => p.id);
    const uniqueProvided = new Set(dto.photoIds);
    if (
      dto.photoIds.length !== existingIds.length ||
      uniqueProvided.size !== existingIds.length ||
      !existingIds.every((pid) => uniqueProvided.has(pid))
    ) {
      throw AppError.fieldInvalid('photoIds', 'Provide all photo IDs for this listing once');
    }

    const updated = await this.db.$transaction(async (tx) => {
      for (const [idx, photoId] of dto.photoIds.entries()) {
        await tx.listingPhoto.update({
          where: { id: photoId },
          data: { position: idx },
        });
      }
      const after = await tx.listing.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action: 'listing.photos_reorder',
          entity: 'listing',
          entityId: id,
          before: { photoIds: existingIds },
          after: { photoIds: dto.photoIds },
        },
        tx,
      );
      return after;
    });
    return toListingView(updated);
  }

  async deletePhoto(id: string, photoId: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const listing = await this.findScoped(id);
    const target = listing.photos.find((p) => p.id === photoId);
    if (!target) throw AppError.notFound('Photo');

    const updated = await this.db.$transaction(async (tx) => {
      await tx.listingPhoto.delete({ where: { id: photoId } });
      await tx.upload.updateMany({
        where: { id: target.uploadId },
        data: { attachedAt: null, createdAt: new Date(0) },
      });
      const remaining = listing.photos.filter((p) => p.id !== photoId);
      for (const [idx, p] of remaining.entries()) {
        if (p.position !== idx) {
          await tx.listingPhoto.update({ where: { id: p.id }, data: { position: idx } });
        }
      }
      const after = await tx.listing.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action: 'listing.photo_delete',
          entity: 'listing',
          entityId: id,
          before: { photoId, uploadId: target.uploadId },
        },
        tx,
      );
      return after;
    });
    return toListingView(updated);
  }

  async replaceSpecialPrices(id: string, dto: ReplaceSpecialPricesDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const before = await this.findScoped(id);

    const parsed = dto.items.map((item, idx) => {
      if (item.fromDate > item.toDate) {
        throw AppError.fieldInvalid(
          `items[${idx}].toDate`,
          'End date must be on or after start date',
        );
      }
      return {
        fromDateStr: item.fromDate,
        toDateStr: item.toDate,
        fromDate: parseDateOnly(item.fromDate),
        toDate: parseDateOnly(item.toDate),
        nightlyPrice: parseWholeShillings(item.nightlyPrice, `items[${idx}].nightlyPrice`),
        label: item.label?.trim() || null,
      };
    });

    const sorted = [...parsed].sort((a, b) => a.fromDateStr.localeCompare(b.fromDateStr));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.fromDateStr <= sorted[i - 1]!.toDateStr) {
        throw AppError.fieldInvalid('items', 'Special price date ranges cannot overlap');
      }
    }

    const updated = await this.db.$transaction(async (tx) => {
      await tx.specialPrice.deleteMany({ where: { listingId: id } });
      for (const sp of sorted) {
        await tx.specialPrice.create({
          data: {
            orgId: ctx.orgId,
            listingId: id,
            fromDate: sp.fromDate,
            toDate: sp.toDate,
            nightlyPrice: sp.nightlyPrice,
            label: sp.label,
          },
        });
      }
      const after = await tx.listing.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action: 'listing.special_prices',
          entity: 'listing',
          entityId: id,
          before: { specialPrices: toListingView(before).specialPrices },
          after: { specialPrices: toListingView(after).specialPrices },
        },
        tx,
      );
      return after;
    });
    return toListingView(updated);
  }

  async replaceSeasons(id: string, dto: ReplaceSeasonsDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const before = await this.findScoped(id);

    const parsed = dto.items.map((item, idx) => {
      const hasPrice = item.nightlyPrice !== undefined && item.nightlyPrice !== null;
      const nightlyPrice = hasPrice
        ? parseWholeShillings(item.nightlyPrice!, `items[${idx}].nightlyPrice`)
        : null;
      const adjustBps =
        item.adjustBps !== undefined && item.adjustBps !== null ? item.adjustBps : null;
      const minNights =
        item.minNights !== undefined && item.minNights !== null ? item.minNights : null;
      const maxNights =
        item.maxNights !== undefined && item.maxNights !== null ? item.maxNights : null;
      const checkInDays = item.checkInDays ? [...item.checkInDays] : [];
      return {
        name: item.name.trim(),
        fromDay: item.fromDay,
        toDay: item.toDay,
        nightlyPrice,
        adjustBps,
        minNights,
        maxNights,
        checkInDays,
      };
    });

    const problem = checkSeasons(parsed, before.minNights);
    if (problem) {
      throw AppError.fieldInvalid(problem.field, problem.message);
    }

    const sorted = [...parsed]
      .map((s) => ({ ...s, checkInDays: [...s.checkInDays].sort((a, b) => a - b) }))
      .sort((a, b) => a.fromDay.localeCompare(b.fromDay));

    const updated = await this.db.$transaction(async (tx) => {
      await tx.seasonRule.deleteMany({ where: { listingId: id } });
      for (const s of sorted) {
        await tx.seasonRule.create({
          data: {
            orgId: ctx.orgId,
            listingId: id,
            name: s.name,
            fromDay: s.fromDay,
            toDay: s.toDay,
            nightlyPrice: s.nightlyPrice,
            adjustBps: s.adjustBps,
            minNights: s.minNights,
            maxNights: s.maxNights,
            checkInDays: s.checkInDays,
          },
        });
      }
      const after = await tx.listing.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action: 'listing.seasons',
          entity: 'listing',
          entityId: id,
          before: { seasons: toListingView(before).seasons },
          after: { seasons: toListingView(after).seasons },
        },
        tx,
      );
      return after;
    });
    return toListingView(updated);
  }
}

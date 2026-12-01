import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError, type ErrorDetail } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { ApplicantsService } from '../applicants/applicants.service.js';
import { WaitlistService } from '../applicants/waitlist.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { addDays, todayInNairobi } from '../billing/billing-math.js';
import { InvoiceBuilder } from '../billing/invoices/invoice-builder.js';
import { UploadsService } from '../files/uploads.service.js';
import { ShortLinksService } from '../notifications/short-links.service.js';
import { propertyScope, unitScope } from '../portfolio/property-scope.js';
import { TenanciesService } from '../portfolio/tenancies/tenancies.service.js';
import { OCCUPYING, lockUnit } from '../portfolio/units/units.service.js';
import type {
  CreateVacancyDto,
  ListVacanciesQueryDto,
  PublishVacancyDto,
  SaveVacancyPhotosDto,
  UpdateVacancyDto,
} from './vacancies.dto.js';
import { buildVacancyShare, cleanFeatures, daysOpenFor } from './vacancy-rules.js';

const INCLUDE = {
  unit: { select: { id: true, number: true, status: true, rentAmount: true } },
  property: { select: { id: true, code: true, name: true, location: true } },
  photos: { orderBy: { position: 'asc' } },
} satisfies Prisma.VacancyInclude;

type VacancyRow = Prisma.VacancyGetPayload<{ include: typeof INCLUDE }>;

const OPEN_VACANCY_INDEX = 'vacancies_one_open_per_unit';
const SHARE_LINK_DAYS = 90;

const hostNoVacancies = () =>
  AppError.conflict("Short-stay hosts don't have vacancies", 'HOST_ORG_NO_VACANCIES');
const unitOccupied = () => AppError.conflict('Someone already lives in this unit', 'UNIT_OCCUPIED');
const vacancyOpen = () =>
  AppError.conflict('This unit already has an open vacancy', 'VACANCY_OPEN');
const vacancyClosed = () =>
  AppError.conflict('This vacancy is closed and can no longer be changed', 'VACANCY_CLOSED');
const siteNotPublished = () =>
  AppError.conflict(
    'Publish your public site first, in Settings → Public site',
    'SITE_NOT_PUBLISHED',
  );

function snapshot(v: VacancyRow) {
  return {
    unitId: v.unitId,
    unitNumber: v.unit.number,
    propertyId: v.propertyId,
    propertyCode: v.property.code,
    status: v.status,
    title: v.title,
    rentAmount: v.rentAmount,
    availableFrom: formatDateOnly(v.availableFrom),
    bedrooms: v.bedrooms,
    bathrooms: v.bathrooms,
    features: v.features,
    furnished: v.furnished,
    photoUploadIds: v.photos.map((p) => p.uploadId),
    publishedAt: v.publishedAt,
    closedAt: v.closedAt,
    closeReason: v.closeReason,
  };
}

function toListItem(v: VacancyRow, todayIso: string) {
  return {
    id: v.id,
    status: v.status,
    title: v.title,
    description: v.description,
    rentAmount: v.rentAmount,
    availableFrom: formatDateOnly(v.availableFrom),
    bedrooms: v.bedrooms,
    bathrooms: v.bathrooms,
    features: v.features,
    furnished: v.furnished,
    publishedAt: v.publishedAt,
    closedAt: v.closedAt,
    closeReason: v.closeReason,
    daysOpen: daysOpenFor(v.createdAt, v.closedAt, todayIso),
    coverUploadId: v.photos[0]?.uploadId ?? null,
    unit: { id: v.unit.id, number: v.unit.number },
    property: v.property,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

function cleanTitle(raw: string): string {
  const t = raw.trim();
  if (t.length < 3 || t.length > 100) {
    throw AppError.fieldInvalid('title', 'Enter a title between 3 and 100 characters');
  }
  return t;
}

@Injectable()
export class VacanciesService implements OnModuleInit {
  private readonly log = new Logger(VacanciesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
    private readonly builder: InvoiceBuilder,
    private readonly shortLinks: ShortLinksService,
    private readonly tenancies: TenanciesService,
    private readonly applicants: ApplicantsService,
    private readonly waitlist: WaitlistService,
  ) {}

  onModuleInit(): void {
    this.tenancies.onMoveIn(async (tx, tenancy) => {
      return this.closeOnMoveIn(tx, tenancy.unitId, tenancy.id);
    });
  }

  private async closeOnMoveIn(
    tx: Tx,
    unitId: string,
    tenancyId: string,
  ): Promise<(() => Promise<void>) | void> {
    const open = await tx.vacancy.findFirst({
      where: { unitId, status: { in: ['DRAFT', 'PUBLISHED'] } },
      include: INCLUDE,
    });
    if (!open) return;
    const now = new Date();
    const closed = await tx.vacancy.update({
      where: { id: open.id },
      data: {
        status: 'CLOSED',
        closedAt: now,
        closeReason: 'TENANCY_STARTED',
      },
      include: INCLUDE,
    });
    const cancelledNotices = await this.applicants.cancelFutureViewingsForClosedVacancy(
      tx,
      open.id,
      'The unit has been let',
    );
    await this.applicants.closeOpenApplicantsForClosedVacancy(tx, open.id, 'The unit has been let');
    await this.audit.record(
      {
        action: 'vacancy.close',
        entity: 'vacancy',
        entityId: open.id,
        before: snapshot(open),
        after: { ...snapshot(closed), tenancyId },
      },
      tx,
    );
    if (cancelledNotices.length === 0) return;
    return async () => {
      await this.applicants.sendViewingCancelledNotices(cancelledNotices);
    };
  }

  private async assertNotHostOrg(): Promise<void> {
    const { orgId } = orgContext();
    const org = await this.db.organization.findUnique({
      where: { id: orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') throw hostNoVacancies();
  }

  private async find(id: string, client: Db | Tx = this.db): Promise<VacancyRow> {
    const row = await client.vacancy.findFirst({
      where: { AND: [{ id }, { property: propertyScope() }] },
      include: INCLUDE,
    });
    if (!row) throw AppError.notFound('Vacancy');
    return row;
  }

  /**
   * Locks the unit (the same lock move-in takes) and re-reads the vacancy inside the change's
   * transaction, so a tenancy starting at the same moment can't have its auto-close undone.
   */
  private async lockForChange(tx: Tx, id: string): Promise<VacancyRow> {
    const unitId = (await this.find(id, tx)).unitId;
    await lockUnit(tx, unitId);
    const fresh = await this.find(id, tx);
    if (fresh.status === 'CLOSED') throw vacancyClosed();
    return fresh;
  }

  private async moveInCostsFor(propertyId: string, rentAmount: bigint) {
    const lines = await this.builder.moveIn(propertyId, rentAmount);
    return {
      lines: lines.map((l) => ({
        description: l.description,
        amount: l.amount,
        refundable: Boolean(l.refundable),
      })),
      total: lines.reduce((sum, l) => sum + l.amount, 0n),
    };
  }

  private async toDetail(v: VacancyRow) {
    const todayIso = todayInNairobi();
    const [moveInCosts, openEnquiriesCount, bookedViewingsCount] = await Promise.all([
      this.moveInCostsFor(v.propertyId, v.rentAmount),
      this.db.applicant.count({
        where: {
          vacancyId: v.id,
          status: { notIn: ['REJECTED', 'WITHDRAWN', 'CONVERTED'] },
        },
      }),
      this.db.viewing.count({
        where: {
          vacancyId: v.id,
          status: 'BOOKED',
        },
      }),
    ]);
    return {
      ...toListItem(v, todayIso),
      photos: v.photos.map((p) => ({
        id: p.uploadId,
        uploadId: p.uploadId,
        position: p.position,
        caption: p.caption,
      })),
      moveInCosts,
      openEnquiriesCount,
      bookedViewingsCount,
    };
  }

  async list(q: ListVacanciesQueryDto) {
    await this.assertNotHostOrg();
    const where: Prisma.VacancyWhereInput = {
      AND: [
        { property: propertyScope() },
        q.status ? { status: q.status } : {},
        q.propertyId ? { propertyId: q.propertyId } : {},
        q.unitId ? { unitId: q.unitId } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.vacancy.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.vacancy.count({ where }),
    ]);
    const todayIso = todayInNairobi();
    return paginated(
      rows.map((r) => toListItem(r, todayIso)),
      total,
      q,
    );
  }

  async get(id: string) {
    await this.assertNotHostOrg();
    return this.toDetail(await this.find(id));
  }

  async create(dto: CreateVacancyDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const title = cleanTitle(dto.title);
    const features = cleanFeatures(dto.features);
    const description = dto.description?.trim() || null;

    const unit = await this.db.unit.findFirst({
      where: { AND: [{ id: dto.unitId }, unitScope()] },
      select: { id: true, propertyId: true, rentAmount: true, status: true },
    });
    if (!unit) throw AppError.notFound('Unit');
    if (unit.status !== 'ACTIVE') {
      throw AppError.conflict('This unit is marked unavailable', 'UNIT_INACTIVE');
    }

    try {
      const created = await this.db.$transaction(async (tx) => {
        await lockUnit(tx, unit.id);

        const currentTenancy = await tx.tenancy.findFirst({
          where: { unitId: unit.id, ...OCCUPYING },
          select: { status: true, endDate: true },
        });
        if (currentTenancy?.status === 'ACTIVE') {
          throw unitOccupied();
        }

        const existingOpen = await tx.vacancy.count({
          where: { unitId: unit.id, status: { in: ['DRAFT', 'PUBLISHED'] } },
        });
        if (existingOpen > 0) {
          throw vacancyOpen();
        }

        const defaultAvailableFrom =
          currentTenancy?.status === 'NOTICE' && currentTenancy.endDate
            ? formatDateOnly(addDays(currentTenancy.endDate, 1))
            : todayInNairobi();
        const availableFrom = parseDateOnly(dto.availableFrom ?? defaultAvailableFrom);
        const rentAmount = dto.rentAmount !== undefined ? BigInt(dto.rentAmount) : unit.rentAmount;

        const row = await tx.vacancy.create({
          data: {
            orgId: ctx.orgId,
            unitId: unit.id,
            propertyId: unit.propertyId,
            status: 'DRAFT',
            title,
            description,
            rentAmount,
            availableFrom,
            bedrooms: dto.bedrooms ?? null,
            bathrooms: dto.bathrooms ?? null,
            features,
            furnished: dto.furnished ?? false,
            createdById: ctx.userId,
          },
          include: INCLUDE,
        });

        await this.audit.record(
          {
            action: 'vacancy.create',
            entity: 'vacancy',
            entityId: row.id,
            after: snapshot(row),
          },
          tx,
        );
        return row;
      });
      return this.toDetail(created);
    } catch (e) {
      if (violatesUnique(e, OPEN_VACANCY_INDEX)) throw vacancyOpen();
      throw e;
    }
  }

  async update(id: string, dto: UpdateVacancyDto) {
    await this.assertNotHostOrg();
    const title = dto.title !== undefined ? cleanTitle(dto.title) : undefined;
    const features = dto.features !== undefined ? cleanFeatures(dto.features) : undefined;
    const rentAmount = dto.rentAmount !== undefined ? BigInt(dto.rentAmount) : undefined;

    const updated = await this.db.$transaction(async (tx) => {
      const before = await this.lockForChange(tx, id);
      if (before.status === 'PUBLISHED' && rentAmount !== undefined && rentAmount <= 0n) {
        throw AppError.fieldInvalid(
          'rentAmount',
          'A published vacancy must have a rent amount above zero',
        );
      }
      const row = await tx.vacancy.update({
        where: { id },
        data: {
          ...(title !== undefined ? { title } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() || null }
            : {}),
          ...(rentAmount !== undefined ? { rentAmount } : {}),
          ...(dto.availableFrom !== undefined
            ? { availableFrom: parseDateOnly(dto.availableFrom) }
            : {}),
          ...(dto.bedrooms !== undefined ? { bedrooms: dto.bedrooms } : {}),
          ...(dto.bathrooms !== undefined ? { bathrooms: dto.bathrooms } : {}),
          ...(features !== undefined ? { features } : {}),
          ...(dto.furnished !== undefined ? { furnished: dto.furnished } : {}),
        },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'vacancy.update',
          entity: 'vacancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(row),
        },
        tx,
      );
      return row;
    });

    return this.toDetail(updated);
  }

  async savePhotos(id: string, dto: SaveVacancyPhotosDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const unique = new Set(dto.uploadIds);
    if (unique.size !== dto.uploadIds.length) {
      throw AppError.fieldInvalid('uploadIds', 'Each photo can only be listed once');
    }

    const updated = await this.db.$transaction(async (tx) => {
      const before = await this.lockForChange(tx, id);
      if (before.status === 'PUBLISHED' && dto.uploadIds.length === 0) {
        throw AppError.fieldInvalid(
          'uploadIds',
          'A published vacancy needs at least one photo. Unpublish it first.',
        );
      }
      const existingByUpload = new Map(before.photos.map((p) => [p.uploadId, p]));
      const alreadyIds = new Set(existingByUpload.keys());
      const dropped = [...alreadyIds].filter((uid) => !unique.has(uid));

      for (const uid of dto.uploadIds) {
        if (!alreadyIds.has(uid)) {
          await this.uploads.attach(tx, uid, 'VACANCY_PHOTO', 'uploadIds');
        }
      }

      await tx.vacancyPhoto.deleteMany({ where: { vacancyId: id } });

      if (dropped.length > 0) {
        await tx.upload.updateMany({
          where: { id: { in: dropped } },
          data: { attachedAt: null, createdAt: new Date(0) },
        });
      }

      for (const [idx, uid] of dto.uploadIds.entries()) {
        const rawCaption =
          dto.captions && uid in dto.captions
            ? dto.captions[uid]
            : (existingByUpload.get(uid)?.caption ?? null);
        const caption =
          typeof rawCaption === 'string' ? rawCaption.trim().slice(0, 200) || null : null;
        await tx.vacancyPhoto.create({
          data: {
            orgId: ctx.orgId,
            vacancyId: id,
            uploadId: uid,
            position: idx,
            caption,
          },
        });
      }

      const after = await tx.vacancy.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action: 'vacancy.update',
          entity: 'vacancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(after),
        },
        tx,
      );
      return after;
    });

    return this.toDetail(updated);
  }

  async waitlistMatches(id: string): Promise<{ count: number }> {
    await this.assertNotHostOrg();
    const v = await this.find(id);
    if (v.status === 'CLOSED') return { count: 0 };
    const count = await this.waitlist.countMatchesForVacancy({
      id: v.id,
      orgId: v.orgId,
      propertyId: v.propertyId,
      bedrooms: v.bedrooms,
      rentAmount: v.rentAmount,
    });
    return { count };
  }

  async publish(id: string, dto?: PublishVacancyDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const notifyWaitlist = dto?.notifyWaitlist ?? true;
    const { updated, wasPublished, siteSlug, businessName } = await this.db.$transaction(
      async (tx) => {
        const before = await this.lockForChange(tx, id);
        if (before.status === 'PUBLISHED') {
          return {
            updated: before,
            wasPublished: true,
            siteSlug: null as string | null,
            businessName: '',
          };
        }

        if (before.unit.status !== 'ACTIVE') {
          throw AppError.conflict('This unit is marked unavailable', 'UNIT_INACTIVE');
        }
        const activeTenancy = await tx.tenancy.count({
          where: { unitId: before.unitId, kind: 'OCCUPANCY', status: 'ACTIVE' },
        });
        if (activeTenancy > 0) throw unitOccupied();

        const errors: ErrorDetail[] = [];
        if (before.title.trim().length < 3 || before.title.trim().length > 100) {
          errors.push({ field: 'title', message: 'Enter a title between 3 and 100 characters' });
        }
        if (before.rentAmount <= 0n) {
          errors.push({
            field: 'rentAmount',
            message: 'Set a monthly rent above zero before publishing',
          });
        }
        if (!before.availableFrom) {
          errors.push({
            field: 'availableFrom',
            message: 'Choose when the unit is available from',
          });
        }
        if (before.photos.length === 0) {
          errors.push({ field: 'photos', message: 'Add at least one photo before publishing' });
        }
        if (errors.length > 0) throw AppError.validation(errors);

        const [site, org] = await Promise.all([
          tx.hostSite.findUnique({
            where: { orgId: ctx.orgId },
            select: { published: true, slug: true, businessName: true },
          }),
          tx.organization.findUnique({
            where: { id: ctx.orgId },
            select: { name: true },
          }),
        ]);
        if (!site || !site.published || !site.slug) {
          throw siteNotPublished();
        }

        const row = await tx.vacancy.update({
          where: { id },
          data: { status: 'PUBLISHED', publishedAt: new Date() },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'vacancy.publish',
            entity: 'vacancy',
            entityId: id,
            before: snapshot(before),
            after: snapshot(row),
          },
          tx,
        );
        return {
          updated: row,
          wasPublished: false,
          siteSlug: site.slug,
          businessName: site.businessName?.trim() || org?.name || 'KodiHQ',
        };
      },
    );

    if (!wasPublished && notifyWaitlist && siteSlug) {
      // The vacancy is already published: a failure while texting the waitlist is logged and
      // must not turn the publish into an error (a retry would find it published and text no one).
      try {
        await this.waitlist.notifyMatchesForPublishedVacancy({
          id: updated.id,
          orgId: updated.orgId,
          propertyId: updated.propertyId,
          title: updated.title,
          bedrooms: updated.bedrooms,
          rentAmount: updated.rentAmount,
          siteSlug,
          businessName,
        });
      } catch (err) {
        this.log.error(
          { err: err instanceof Error ? err.message : 'unknown', vacancyId: updated.id },
          'Waitlist texting after publish failed',
        );
      }
    }

    return this.toDetail(updated);
  }

  async unpublish(id: string) {
    await this.assertNotHostOrg();
    const updated = await this.db.$transaction(async (tx) => {
      const before = await this.lockForChange(tx, id);
      if (before.status === 'DRAFT') return before;
      const row = await tx.vacancy.update({
        where: { id },
        data: { status: 'DRAFT' },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'vacancy.unpublish',
          entity: 'vacancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(row),
        },
        tx,
      );
      return row;
    });

    return this.toDetail(updated);
  }

  async withdraw(id: string) {
    await this.assertNotHostOrg();
    const { updated, cancelledNotices } = await this.db.$transaction(async (tx) => {
      const before = await this.lockForChange(tx, id);
      const row = await tx.vacancy.update({
        where: { id },
        data: {
          status: 'CLOSED',
          closedAt: new Date(),
          closeReason: 'WITHDRAWN',
        },
        include: INCLUDE,
      });
      const notices = await this.applicants.cancelFutureViewingsForClosedVacancy(
        tx,
        id,
        'No longer available',
      );
      await this.applicants.closeOpenApplicantsForClosedVacancy(tx, id, 'No longer available');
      await this.audit.record(
        {
          action: 'vacancy.withdraw',
          entity: 'vacancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(row),
        },
        tx,
      );
      return { updated: row, cancelledNotices: notices };
    });

    if (cancelledNotices.length > 0) {
      await this.applicants.sendViewingCancelledNotices(cancelledNotices);
    }

    return this.toDetail(updated);
  }

  async share(id: string) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const v = await this.find(id);
    if (v.status !== 'PUBLISHED') {
      throw AppError.conflict('Publish this vacancy before sharing it', 'VACANCY_NOT_PUBLISHED');
    }
    const site = await this.db.hostSite.findUnique({
      where: { orgId: ctx.orgId },
      select: { published: true, slug: true },
    });
    if (!site || !site.published || !site.slug) {
      throw siteNotPublished();
    }

    const url = `https://${site.slug}.${this.env.SITE_DOMAIN}/rent/${v.id}`;
    const opts = { kind: 'vacancy' as const, orgId: ctx.orgId, days: SHARE_LINK_DAYS };
    const [shortUrl, whatsappShortUrl, facebookShortUrl] = await Promise.all([
      this.shortLinks.shorten(url, opts),
      this.shortLinks.shorten(`${url}?src=whatsapp`, opts),
      this.shortLinks.shorten(`${url}?src=facebook`, opts),
    ]);
    const location = v.property.location?.trim() || v.property.name;

    return buildVacancyShare({
      title: v.title,
      rentAmount: v.rentAmount,
      bedrooms: v.bedrooms,
      location,
      availableFrom: formatDateOnly(v.availableFrom),
      url,
      shortUrl,
      whatsappShortUrl,
      facebookShortUrl,
    });
  }
}

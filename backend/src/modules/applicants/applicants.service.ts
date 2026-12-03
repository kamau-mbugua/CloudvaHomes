import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError, type ErrorDetail } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type {
  ApplicantDocumentKind,
  ApplicantSource,
  ApplicantStatus,
  IncomeRange,
  OrgStatus,
  Prisma,
} from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { normalizeEmail, normalizePhone } from '../auth/identifiers.js';
import { OTP_TTL_MINUTES, OtpService } from '../auth/otp.service.js';
import { UploadsService } from '../files/uploads.service.js';
import { WebhookOutbox } from '../webhooks/webhook-outbox.service.js';
import { recipientsFor } from '../maintenance/task-pushes.rules.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../notifications/short-links.service.js';
import { IdNumbers } from '../portfolio/id-numbers.js';
import { assignedPropertyScope } from '../portfolio/property-scope.js';
import { TenanciesService } from '../portfolio/tenancies/tenancies.service.js';
import type {
  BookStaffViewingDto,
  CancelViewingDto,
  CloseApplicantDto,
  ConvertApplicantDto,
  CreateApplicantDto,
  CreateApplicantNoteDto,
  ListApplicantsQueryDto,
  ListViewingsQueryDto,
  SaveViewingSlotsDto,
  SubmitPublicApplicationDto,
} from './applicants.dto.js';
import {
  APPLICANT_DOCUMENT_KINDS,
  applicationInviteSmsText,
  applicationLinkUrl,
  APPLY_TOKEN_TTL_DAYS,
  APPLY_TOKEN_TTL_MS,
  decryptApplyToken,
  encryptApplyToken,
  generateApplyToken,
  hashApplyToken,
  INCOME_RANGES,
  MAX_APPLICANT_DOCUMENTS,
} from './application-rules.js';
import {
  computeBookableTimes,
  enquiryOtpSmsText,
  firstNameOf,
  formatViewingTimeNairobi,
  MAX_AHEAD_MS,
  MIN_LEAD_MS,
  offeredSlotTimes,
  parseStaffViewingTime,
  validateViewingSlots,
  viewingBookedSmsText,
  viewingCancelledSmsText,
  viewingStaffSmsText,
} from './viewing-times.js';

const CLOSED_STATUSES: readonly ApplicantStatus[] = ['REJECTED', 'WITHDRAWN', 'CONVERTED'];
const INVITABLE_STATUSES: readonly ApplicantStatus[] = ['ENQUIRY', 'VIEWING'];
const EXCLUDED_ORG_STATUSES: OrgStatus[] = ['CLOSED', 'SUSPENDED'];
const OPEN_APPLICANT_INDEX = 'applicants_one_open_per_phone_vacancy';
const PUBLIC_SOURCES = new Set<string>(['WEBSITE', 'WHATSAPP', 'FACEBOOK', 'WAITLIST', 'EMBED']);

const hostNoApplicants = () =>
  new AppError(409, 'HOST_ORG_NO_APPLICANTS', "Short-stay hosts don't have applicants");
const applicantClosed = () =>
  AppError.conflict('This applicant is already closed', 'APPLICANT_CLOSED');
const vacancyClosed = () => AppError.conflict('This vacancy is closed', 'VACANCY_CLOSED');
const siteNotPublished = () =>
  AppError.conflict(
    'Set up and publish your public site before sending application links',
    'SITE_NOT_PUBLISHED',
  );
const viewingNotBooked = () =>
  AppError.conflict('Only a booked viewing can be changed', 'VIEWING_NOT_BOOKED');
const viewingTimeInvalid = () =>
  new AppError(422, 'VIEWING_TIME_INVALID', 'That viewing time is not available');
const viewingTimeFull = () =>
  new AppError(409, 'VIEWING_TIME_FULL', 'That time has just been taken. Please pick another.');

function isClosedStatus(status: ApplicantStatus): boolean {
  return CLOSED_STATUSES.includes(status);
}

function cleanName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw AppError.fieldInvalid('name', 'Enter a name between 2 and 80 characters');
  }
  return trimmed;
}

function cleanMessage(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 1000) {
    throw AppError.fieldInvalid('message', 'Message must be 1,000 characters or fewer');
  }
  return trimmed;
}

function parseRangeBound(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    parseDateOnly(trimmed);
    return new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+03:00`);
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw AppError.fieldInvalid(endOfDay ? 'to' : 'from', 'Enter a valid date or ISO timestamp');
  }
  return d;
}

function splitFallbackName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: 'Tenant', lastName: 'Applicant' };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: '-' };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(' ') };
}

export interface PublicEnquiryInput {
  name: string;
  phone: string;
  code: string;
  moveInDate?: string;
  message?: string;
  viewingAt?: string;
  source?: string;
}

export interface CancelledViewingNotice {
  orgId: string;
  applicantPhone: string;
  startsAt: Date;
  reason: string;
  businessName: string;
  contactPhone: string;
}

@Injectable()
export class ApplicantsService {
  private readonly logger = new Logger(ApplicantsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly ids: IdNumbers,
    private readonly uploads: UploadsService,
    private readonly shortLinks: ShortLinksService,
    private readonly tenancies: TenanciesService,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  private async assertNotHostOrg(): Promise<void> {
    const { orgId } = orgContext();
    const org = await this.db.organization.findUnique({
      where: { id: orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') throw hostNoApplicants();
  }

  private async findScopedProperty(propertyId: string) {
    const prop = await this.db.property.findFirst({
      where: { AND: [{ id: propertyId }, assignedPropertyScope()] },
      select: { id: true, name: true },
    });
    if (!prop) throw AppError.notFound('Property');
    return prop;
  }

  private async lockProperty(tx: Tx, propertyId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM "properties" WHERE id = ${propertyId}::uuid FOR UPDATE`;
  }

  private async lockApplicant(tx: Tx, applicantId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM "applicants" WHERE id = ${applicantId}::uuid FOR UPDATE`;
  }

  private async orgSiteBrand(
    orgId: string,
  ): Promise<{ businessName: string; contactPhone: string }> {
    const org = await withoutOrgScope(() =>
      this.prisma.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: {
          name: true,
          phone: true,
          hostSite: { select: { businessName: true, contactPhone: true } },
        },
      }),
    );
    return {
      businessName: org.hostSite?.businessName?.trim() || org.name,
      contactPhone: org.hostSite?.contactPhone?.trim() || org.phone,
    };
  }

  // ───────────────────────────── Viewing Slots (Staff) ─────────────────────────────

  private async computeSlotsView(propertyId: string) {
    const now = new Date();
    const [slots, booked] = await Promise.all([
      this.db.viewingSlot.findMany({
        where: { propertyId },
        orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
      }),
      this.db.viewing.findMany({
        where: {
          propertyId,
          status: 'BOOKED',
          startsAt: {
            gte: new Date(now.getTime() + MIN_LEAD_MS),
            lte: new Date(now.getTime() + MAX_AHEAD_MS),
          },
        },
        select: { startsAt: true },
      }),
    ]);

    const nextTimes = computeBookableTimes(
      slots,
      booked.map((b) => b.startsAt),
      now,
    ).map((d) => d.toISOString());

    return {
      slots: slots.map((s) => ({
        id: s.id,
        weekday: s.weekday,
        startTime: s.startTime,
        endTime: s.endTime,
        slotMinutes: s.slotMinutes,
        capacity: s.capacity,
      })),
      nextTimes,
    };
  }

  async getViewingSlots(propertyId: string) {
    await this.assertNotHostOrg();
    await this.findScopedProperty(propertyId);
    return this.computeSlotsView(propertyId);
  }

  async saveViewingSlots(propertyId: string, dto: SaveViewingSlotsDto) {
    await this.assertNotHostOrg();
    await this.findScopedProperty(propertyId);
    const { orgId } = orgContext();
    const cleaned = validateViewingSlots(
      dto.slots.map((s) => ({
        weekday: s.weekday,
        startTime: s.startTime,
        endTime: s.endTime,
        slotMinutes: s.slotMinutes,
        capacity: s.capacity ?? 1,
      })),
    );

    await this.db.$transaction(async (tx) => {
      await tx.viewingSlot.deleteMany({ where: { propertyId } });
      for (const s of cleaned) {
        await tx.viewingSlot.create({
          data: {
            orgId,
            propertyId,
            weekday: s.weekday,
            startTime: s.startTime,
            endTime: s.endTime,
            slotMinutes: s.slotMinutes,
            capacity: s.capacity,
          },
        });
      }
      await this.audit.record(
        {
          action: 'viewing_slots.update',
          entity: 'property',
          entityId: propertyId,
          after: { count: cleaned.length, slots: cleaned },
        },
        tx,
      );
    });

    return this.computeSlotsView(propertyId);
  }

  // ───────────────────────────── Public Enquiry & Viewing Booking ─────────────────────────────

  private async resolvePublicVacancy(slug: string, vacancyId: string) {
    const cleanSlug = slug.trim().toLowerCase();
    const site = await withoutOrgScope(() =>
      this.prisma.hostSite.findUnique({
        where: { slug: cleanSlug },
        include: {
          organization: { select: { id: true, name: true, phone: true, kind: true, status: true } },
        },
      }),
    );
    if (
      !site ||
      !site.published ||
      site.organization.kind === 'HOST' ||
      site.organization.status === 'SUSPENDED' ||
      site.organization.status === 'CLOSED'
    ) {
      throw AppError.notFound('Vacancy');
    }

    const vacancy = await withoutOrgScope(() =>
      this.prisma.vacancy.findFirst({
        where: { id: vacancyId, orgId: site.orgId, status: 'PUBLISHED' },
        select: {
          id: true,
          orgId: true,
          propertyId: true,
          unitId: true,
          title: true,
          property: { select: { id: true, name: true } },
          unit: { select: { id: true, number: true } },
        },
      }),
    );
    if (!vacancy) throw AppError.notFound('Vacancy');

    return {
      site,
      vacancy,
      businessName: site.businessName?.trim() || site.organization.name,
      contactPhone: site.contactPhone?.trim() || site.organization.phone,
    };
  }

  async getPublicViewingTimes(slug: string, vacancyId: string, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const { vacancy } = await this.resolvePublicVacancy(slug, vacancyId);
    const now = new Date();

    const [slots, booked] = await withoutOrgScope(() =>
      Promise.all([
        this.prisma.viewingSlot.findMany({
          where: { propertyId: vacancy.propertyId },
          orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
        }),
        this.prisma.viewing.findMany({
          where: {
            propertyId: vacancy.propertyId,
            status: 'BOOKED',
            startsAt: {
              gte: new Date(now.getTime() + MIN_LEAD_MS),
              lte: new Date(now.getTime() + MAX_AHEAD_MS),
            },
          },
          select: { startsAt: true },
        }),
      ]),
    );

    const times = computeBookableTimes(
      slots,
      booked.map((b) => b.startsAt),
      now,
    ).map((d) => d.toISOString());

    return { times };
  }

  async verifyPublicEnquiryPhone(slug: string, vacancyId: string, rawPhone: string, ip: string) {
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }

    await this.rateLimit.hit(
      { key: `pub:enq:verify:phone:${phone}`, limit: 5, windowSeconds: 10 * 60 },
      { key: `pub:enq:verify:ip:${ip}`, limit: 20, windowSeconds: 3600 },
    );

    const { site, businessName } = await this.resolvePublicVacancy(slug, vacancyId);
    const code = await this.otp.issue(phone, 'RENTAL_ENQUIRY', null);
    const smsText = enquiryOtpSmsText(businessName, code, OTP_TTL_MINUTES.RENTAL_ENQUIRY);
    await this.notifications.sendEnquiryCode(site.orgId, phone, code, smsText);

    return { sent: true };
  }

  async submitPublicEnquiry(
    slug: string,
    vacancyId: string,
    input: PublicEnquiryInput,
    ip: string,
  ) {
    const name = cleanName(input.name);
    const phone = normalizePhone(input.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }
    const moveInDate = input.moveInDate ? parseDateOnly(input.moveInDate) : undefined;
    const message = cleanMessage(input.message);
    const source: ApplicantSource =
      input.source && PUBLIC_SOURCES.has(input.source)
        ? (input.source as ApplicantSource)
        : 'WEBSITE';

    let requestedViewingAt: Date | null = null;
    if (input.viewingAt !== undefined && input.viewingAt !== null && input.viewingAt !== '') {
      requestedViewingAt = new Date(input.viewingAt);
      if (Number.isNaN(requestedViewingAt.getTime())) {
        throw viewingTimeInvalid();
      }
    }

    const { site, vacancy, businessName, contactPhone } = await this.resolvePublicVacancy(
      slug,
      vacancyId,
    );

    await this.rateLimit.hit({ key: `pub:enq:submit:ip:${ip}`, limit: 10, windowSeconds: 3600 });
    try {
      await this.rateLimit.hit({
        key: `pub:enq:submit:org:${site.orgId}:phone:${phone}`,
        limit: 3,
        windowSeconds: 86400,
      });
    } catch (e) {
      if (e instanceof AppError && e.status === 429) {
        throw new AppError(
          429,
          'RATE_LIMITED',
          "You've already sent us a few enquiries today. We'll be in touch.",
          e.details,
        );
      }
      throw e;
    }

    const now = new Date();
    if (requestedViewingAt) {
      const slots = await withoutOrgScope(() =>
        this.prisma.viewingSlot.findMany({ where: { propertyId: vacancy.propertyId } }),
      );
      const offered = offeredSlotTimes(slots, now);
      const slotEntry = offered.get(requestedViewingAt.getTime());
      if (!slotEntry) {
        throw viewingTimeInvalid();
      }

      const existingOpen = await withoutOrgScope(() =>
        this.prisma.applicant.findFirst({
          where: {
            vacancyId: vacancy.id,
            phone,
            status: { notIn: [...CLOSED_STATUSES] },
          },
          select: { id: true },
        }),
      );

      const bookedAtTime = await withoutOrgScope(() =>
        this.prisma.viewing.count({
          where: {
            propertyId: vacancy.propertyId,
            startsAt: requestedViewingAt,
            status: 'BOOKED',
            ...(existingOpen ? { applicantId: { not: existingOpen.id } } : {}),
          },
        }),
      );
      if (bookedAtTime >= slotEntry.capacity) {
        throw viewingTimeFull();
      }
    }

    try {
      await this.otp.verify(phone, 'RENTAL_ENQUIRY', input.code.trim());
    } catch (e) {
      if (e instanceof AppError && e.code === 'INVALID_CODE') {
        throw new AppError(422, 'INVALID_CODE', 'That code is wrong or has expired');
      }
      throw e;
    }

    const committed = await runWithContext(emptyContext({ orgId: site.orgId }), () =>
      this.db.$transaction(async (tx) => {
        if (requestedViewingAt) {
          await this.lockProperty(tx, vacancy.propertyId);
        }

        const freshVacancy = await tx.vacancy.findFirst({
          where: { id: vacancy.id, status: 'PUBLISHED' },
          select: { id: true },
        });
        if (!freshVacancy) throw AppError.notFound('Vacancy');

        let applicant = await tx.applicant.findFirst({
          where: {
            vacancyId: vacancy.id,
            phone,
            status: { notIn: [...CLOSED_STATUSES] },
          },
        });

        let reusedExisting = false;
        if (applicant) {
          reusedExisting = true;
          applicant = await tx.applicant.update({
            where: { id: applicant.id },
            data: {
              name,
              ...(moveInDate !== undefined ? { moveInDate } : {}),
              ...(message !== null ? { message } : {}),
              ...(requestedViewingAt && applicant.status === 'ENQUIRY'
                ? { status: 'VIEWING' }
                : {}),
            },
          });
          if (message) {
            await tx.applicantNote.create({
              data: {
                orgId: site.orgId,
                applicantId: applicant.id,
                authorId: null,
                body: message,
              },
            });
          }
        } else {
          applicant = await tx.applicant.create({
            data: {
              orgId: site.orgId,
              propertyId: vacancy.propertyId,
              unitId: vacancy.unitId,
              vacancyId: vacancy.id,
              name,
              phone,
              moveInDate: moveInDate ?? null,
              message,
              source,
              status: requestedViewingAt ? 'VIEWING' : 'ENQUIRY',
              createdById: null,
            },
          });
        }

        let bookedViewing: { id: string; startsAt: Date } | null = null;
        if (requestedViewingAt) {
          await tx.viewing.updateMany({
            where: { applicantId: applicant.id, status: 'BOOKED' },
            data: { status: 'CANCELLED', cancelReason: 'Rebooked' },
          });

          const slots = await tx.viewingSlot.findMany({
            where: { propertyId: vacancy.propertyId },
          });
          const slotEntry = offeredSlotTimes(slots, now).get(requestedViewingAt.getTime());
          if (!slotEntry) {
            throw viewingTimeInvalid();
          }

          const bookedCount = await tx.viewing.count({
            where: {
              propertyId: vacancy.propertyId,
              startsAt: requestedViewingAt,
              status: 'BOOKED',
            },
          });
          if (bookedCount >= slotEntry.capacity) {
            throw viewingTimeFull();
          }

          const createdViewing = await tx.viewing.create({
            data: {
              orgId: site.orgId,
              propertyId: vacancy.propertyId,
              vacancyId: vacancy.id,
              applicantId: applicant.id,
              startsAt: requestedViewingAt,
              status: 'BOOKED',
              bookedById: null,
            },
          });
          bookedViewing = { id: createdViewing.id, startsAt: createdViewing.startsAt };

          await this.audit.record(
            {
              action: 'viewing.book',
              entity: 'viewing',
              entityId: createdViewing.id,
              after: {
                applicantId: applicant.id,
                vacancyId: vacancy.id,
                propertyId: vacancy.propertyId,
                startsAt: createdViewing.startsAt.toISOString(),
                status: 'BOOKED',
                source,
              },
            },
            tx,
          );
        }

        await this.audit.record(
          {
            action: 'applicant.enquiry',
            entity: 'applicant',
            entityId: applicant.id,
            after: {
              vacancyId: vacancy.id,
              propertyId: vacancy.propertyId,
              unitId: vacancy.unitId,
              status: applicant.status,
              source,
              reusedExisting,
            },
          },
          tx,
        );
        if (!reusedExisting) {
          await this.outbox?.emit(tx, {
            orgId: site.orgId,
            type: 'applicant.created',
            entityId: applicant.id,
          });
        }

        return { applicantId: applicant.id, bookedViewing };
      }),
    );

    const firstName = firstNameOf(name);
    if (committed.bookedViewing) {
      await this.sendViewingBookedAlerts({
        orgId: site.orgId,
        propertyId: vacancy.propertyId,
        propertyName: vacancy.property.name,
        unitNumber: vacancy.unit.number,
        vacancyTitle: vacancy.title,
        startsAt: committed.bookedViewing.startsAt,
        applicantFirstName: firstName,
        applicantPhone: phone,
        businessName,
        contactPhone,
      });
    } else {
      await this.sendNewEnquiryStaffAlert({
        orgId: site.orgId,
        propertyId: vacancy.propertyId,
        propertyName: vacancy.property.name,
        vacancyTitle: vacancy.title,
        applicantId: committed.applicantId,
        applicantFirstName: firstName,
      });
    }

    return {
      received: true,
      viewing: committed.bookedViewing
        ? { startsAt: committed.bookedViewing.startsAt.toISOString() }
        : null,
    };
  }

  // ───────────────────────────── Application Invite & Public Application (Slice 3) ─────────────────────────────

  async inviteApplicant(applicantId: string) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const initial = await this.findScopedApplicant(applicantId);

    if (isClosedStatus(initial.status)) throw applicantClosed();
    if (!INVITABLE_STATUSES.includes(initial.status)) {
      throw AppError.conflict(
        'This applicant has already submitted an application',
        'APPLICANT_ALREADY_APPLIED',
      );
    }
    if (initial.vacancy.status === 'CLOSED') throw vacancyClosed();

    const site = await this.db.hostSite.findUnique({
      where: { orgId: ctx.orgId },
      select: { published: true, slug: true, businessName: true },
    });
    if (!site || !site.published || !site.slug) {
      throw siteNotPublished();
    }

    const token = generateApplyToken();
    const applyTokenHash = hashApplyToken(token);
    const applyTokenEnc = encryptApplyToken(this.cipher, ctx.orgId, token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + APPLY_TOKEN_TTL_MS);

    const link = applicationLinkUrl(site.slug, this.env.SITE_DOMAIN, token);
    const shortLink = await this.shortLinks.shorten(link, {
      kind: 'application',
      orgId: ctx.orgId,
      days: APPLY_TOKEN_TTL_DAYS,
    });

    const target = await this.db.$transaction(async (tx) => {
      const fresh = await this.findScopedApplicant(applicantId, tx);
      if (isClosedStatus(fresh.status)) throw applicantClosed();
      if (!INVITABLE_STATUSES.includes(fresh.status)) {
        throw AppError.conflict(
          'This applicant has already submitted an application',
          'APPLICANT_ALREADY_APPLIED',
        );
      }
      if (fresh.vacancy.status === 'CLOSED') throw vacancyClosed();

      await tx.applicant.update({
        where: { id: applicantId },
        data: {
          applyTokenHash,
          applyTokenEnc,
          applyTokenExpiresAt: expiresAt,
          invitedAt: now,
        },
      });

      await this.audit.record(
        {
          action: 'applicant.invite',
          entity: 'applicant',
          entityId: applicantId,
          after: {
            vacancyId: fresh.vacancy.id,
            propertyId: fresh.property.id,
            expiresAt: expiresAt.toISOString(),
          },
        },
        tx,
      );

      return { phone: fresh.phone, vacancyTitle: fresh.vacancy.title };
    });

    const brand = await this.orgSiteBrand(ctx.orgId);
    try {
      const smsText = applicationInviteSmsText({
        businessName: brand.businessName,
        vacancyTitle: target.vacancyTitle,
        shortLink,
      });
      await this.notifications.sendSms(
        { kind: 'org', orgId: ctx.orgId, type: 'application_invite' },
        target.phone,
        smsText,
      );
    } catch (err) {
      this.logger.warn({ err, orgId: ctx.orgId }, 'Could not send application_invite SMS');
    }

    return { link, shortLink, expiresAt: expiresAt.toISOString() };
  }

  async getApplicantInviteLink(applicantId: string) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const row = await this.findScopedApplicant(applicantId);

    if (
      !INVITABLE_STATUSES.includes(row.status) ||
      row.vacancy.status === 'CLOSED' ||
      !row.applyTokenEnc ||
      !row.applyTokenExpiresAt ||
      row.applyTokenExpiresAt.getTime() <= Date.now()
    ) {
      throw AppError.notFound('Application link');
    }

    const site = await this.db.hostSite.findUnique({
      where: { orgId: ctx.orgId },
      select: { published: true, slug: true },
    });
    if (!site || !site.published || !site.slug) {
      throw AppError.notFound('Application link');
    }

    const token = decryptApplyToken(this.cipher, ctx.orgId, row.applyTokenEnc);
    if (!token) throw AppError.notFound('Application link');

    const link = applicationLinkUrl(site.slug, this.env.SITE_DOMAIN, token);
    const remainingDays = Math.max(
      1,
      Math.ceil((row.applyTokenExpiresAt.getTime() - Date.now()) / 86_400_000),
    );
    const shortLink = await this.shortLinks.shorten(link, {
      kind: 'application',
      orgId: ctx.orgId,
      days: remainingDays,
    });

    return {
      link,
      shortLink,
      expiresAt: row.applyTokenExpiresAt.toISOString(),
    };
  }

  private async resolvePublicApplication(rawToken: string) {
    const clean = rawToken?.trim() ?? '';
    if (clean.length < 16 || clean.length > 128) {
      throw AppError.notFound('Application');
    }
    const tokenHash = hashApplyToken(clean);

    const row = await withoutOrgScope(() =>
      this.prisma.applicant.findUnique({
        where: { applyTokenHash: tokenHash },
        include: {
          vacancy: {
            select: {
              id: true,
              title: true,
              status: true,
              rentAmount: true,
              property: {
                select: {
                  id: true,
                  name: true,
                  organization: {
                    select: {
                      id: true,
                      name: true,
                      kind: true,
                      status: true,
                      hostSite: {
                        select: {
                          slug: true,
                          published: true,
                          businessName: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          documents: {
            orderBy: [{ createdAt: 'asc' }],
            select: { id: true, kind: true, uploadId: true },
          },
        },
      }),
    );

    if (!row || !row.applyTokenExpiresAt || row.applyTokenExpiresAt.getTime() <= Date.now()) {
      throw AppError.notFound('Application');
    }
    if (!INVITABLE_STATUSES.includes(row.status) || row.vacancy.status === 'CLOSED') {
      throw AppError.notFound('Application');
    }

    const org = row.vacancy.property.organization;
    if (
      org.kind === 'HOST' ||
      org.status === 'SUSPENDED' ||
      org.status === 'CLOSED' ||
      !org.hostSite?.published ||
      !org.hostSite.slug
    ) {
      throw AppError.notFound('Application');
    }

    const knownFirst =
      row.firstName?.trim() || (row.name.trim() ? row.name.trim().split(/\s+/)[0]! : null);

    return {
      tokenHash,
      row,
      businessName: org.hostSite.businessName?.trim() || org.name,
      firstName: knownFirst,
    };
  }

  private async hitPublicApplicationWriteLimits(rawToken: string, ip: string): Promise<void> {
    const clean = rawToken?.trim() ?? '';
    const tokenKey =
      clean.length <= 128 ? hashApplyToken(clean) : hashApplyToken(clean.slice(0, 128));
    await this.rateLimit.hit(
      { key: `pub:app:write:tok:${tokenKey}`, limit: 20, windowSeconds: 3600 },
      { key: `pub:app:write:ip:${rateKeyFor(ip)}`, limit: 30, windowSeconds: 3600 },
    );
  }

  async getPublicApplication(rawToken: string, ip: string) {
    await this.rateLimit.hit({
      key: `pub:app:read:ip:${rateKeyFor(ip)}`,
      limit: 60,
      windowSeconds: 60,
    });
    const { row, businessName, firstName } = await this.resolvePublicApplication(rawToken);
    return {
      businessName,
      vacancy: {
        title: row.vacancy.title,
        propertyName: row.vacancy.property.name,
        rentAmount: row.vacancy.rentAmount,
      },
      firstName,
      documents: row.documents.map((d) => ({ id: d.id, kind: d.kind })),
    };
  }

  async uploadPublicApplicationDocument(
    rawToken: string,
    rawKind: string | undefined,
    file: { buffer: Buffer; size: number } | undefined,
    ip: string,
  ) {
    await this.hitPublicApplicationWriteLimits(rawToken, ip);
    const { tokenHash, row } = await this.resolvePublicApplication(rawToken);

    if (
      !rawKind ||
      !APPLICANT_DOCUMENT_KINDS.includes(rawKind as (typeof APPLICANT_DOCUMENT_KINDS)[number])
    ) {
      throw AppError.fieldInvalid(
        'kind',
        'Choose what this document is: ID, payslip, bank statement or other',
      );
    }
    const kind = rawKind as ApplicantDocumentKind;

    if (row.documents.length >= MAX_APPLICANT_DOCUMENTS) {
      throw AppError.fieldInvalid('file', `Attach at most ${MAX_APPLICANT_DOCUMENTS} documents`);
    }

    const upload = await this.uploads.createForApplicant(
      row.orgId,
      row.id, // the applicant uploaded it, not the staff member who added them
      file,
    );

    const outcome = await runWithContext(emptyContext({ orgId: row.orgId }), () =>
      this.db.$transaction(async (tx) => {
        await this.lockApplicant(tx, row.id);
        const fresh = await tx.applicant.findUnique({
          where: { id: row.id },
          include: { vacancy: { select: { status: true } } },
        });
        if (
          !fresh ||
          fresh.applyTokenHash !== tokenHash ||
          !fresh.applyTokenExpiresAt ||
          fresh.applyTokenExpiresAt.getTime() <= Date.now() ||
          !INVITABLE_STATUSES.includes(fresh.status) ||
          fresh.vacancy.status === 'CLOSED'
        ) {
          await tx.upload.update({
            where: { id: upload.id },
            data: { attachedAt: null, createdAt: new Date(0) },
          });
          return { state: 'gone' as const };
        }

        const currentCount = await tx.applicantDocument.count({
          where: { applicantId: row.id },
        });
        if (currentCount >= MAX_APPLICANT_DOCUMENTS) {
          await tx.upload.update({
            where: { id: upload.id },
            data: { attachedAt: null, createdAt: new Date(0) },
          });
          return { state: 'full' as const };
        }

        await tx.upload.update({
          where: { id: upload.id },
          data: { attachedAt: new Date() },
        });
        const created = await tx.applicantDocument.create({
          data: {
            orgId: row.orgId,
            applicantId: row.id,
            uploadId: upload.id,
            kind,
          },
        });
        return { state: 'ok' as const, doc: { id: created.id, kind: created.kind } };
      }),
    );

    if (outcome.state === 'gone') throw AppError.notFound('Application');
    if (outcome.state === 'full') {
      throw AppError.fieldInvalid('file', `Attach at most ${MAX_APPLICANT_DOCUMENTS} documents`);
    }
    return outcome.doc;
  }

  async deletePublicApplicationDocument(rawToken: string, docId: string, ip: string) {
    await this.hitPublicApplicationWriteLimits(rawToken, ip);
    const { tokenHash, row } = await this.resolvePublicApplication(rawToken);

    await runWithContext(emptyContext({ orgId: row.orgId }), () =>
      this.db.$transaction(async (tx) => {
        await this.lockApplicant(tx, row.id);
        const fresh = await tx.applicant.findUnique({
          where: { id: row.id },
          include: { vacancy: { select: { status: true } } },
        });
        if (
          !fresh ||
          fresh.applyTokenHash !== tokenHash ||
          !fresh.applyTokenExpiresAt ||
          fresh.applyTokenExpiresAt.getTime() <= Date.now() ||
          !INVITABLE_STATUSES.includes(fresh.status) ||
          fresh.vacancy.status === 'CLOSED'
        ) {
          throw AppError.notFound('Application');
        }

        const doc = await tx.applicantDocument.findFirst({
          where: { id: docId, applicantId: row.id },
        });
        if (!doc) throw AppError.notFound('Document');

        await tx.applicantDocument.delete({ where: { id: doc.id } });
        await tx.upload.update({
          where: { id: doc.uploadId },
          data: { attachedAt: null, createdAt: new Date(0) },
        });
      }),
    );
  }

  async submitPublicApplication(rawToken: string, dto: SubmitPublicApplicationDto, ip: string) {
    await this.hitPublicApplicationWriteLimits(rawToken, ip);
    const { tokenHash, row } = await this.resolvePublicApplication(rawToken);

    const errors: ErrorDetail[] = [];

    const firstName = dto.firstName?.trim() ?? '';
    if (!firstName || firstName.length > 80) {
      errors.push({ field: 'firstName', message: 'Enter your first name (up to 80 characters)' });
    }

    const lastName = dto.lastName?.trim() ?? '';
    if (!lastName || lastName.length > 80) {
      errors.push({ field: 'lastName', message: 'Enter your last name (up to 80 characters)' });
    }

    let email: string | null | undefined;
    if (dto.email !== undefined) {
      const trimmedEmail = dto.email.trim();
      if (!trimmedEmail) {
        email = null;
      } else {
        const normEmail = normalizeEmail(trimmedEmail);
        if (!normEmail || normEmail.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
          errors.push({ field: 'email', message: 'Enter a valid email address' });
        } else {
          email = normEmail;
        }
      }
    }

    const idNumber = this.ids.normalize(dto.idNumber);
    if (!idNumber || idNumber.length < 4 || idNumber.length > 32) {
      errors.push({ field: 'idNumber', message: 'Enter your national ID or passport number' });
    }

    let employer: string | null = null;
    if (dto.employer !== undefined && dto.employer.trim() !== '') {
      employer = dto.employer.trim();
      if (employer.length > 120) {
        errors.push({ field: 'employer', message: 'Employer must be 120 characters or fewer' });
      }
    }

    let occupation: string | null = null;
    if (dto.occupation !== undefined && dto.occupation.trim() !== '') {
      occupation = dto.occupation.trim();
      if (occupation.length > 80) {
        errors.push({ field: 'occupation', message: 'Occupation must be 80 characters or fewer' });
      }
    }

    if (
      !dto.incomeRange ||
      !INCOME_RANGES.includes(dto.incomeRange as (typeof INCOME_RANGES)[number])
    ) {
      errors.push({ field: 'incomeRange', message: 'Choose your monthly income range' });
    }
    const incomeRange = dto.incomeRange as IncomeRange;

    let currentLandlordName: string | null = null;
    if (dto.currentLandlordName !== undefined && dto.currentLandlordName.trim() !== '') {
      currentLandlordName = dto.currentLandlordName.trim();
      if (currentLandlordName.length > 80) {
        errors.push({
          field: 'currentLandlordName',
          message: 'Current landlord name must be 80 characters or fewer',
        });
      }
    }

    let currentLandlordPhone: string | null = null;
    if (dto.currentLandlordPhone !== undefined && dto.currentLandlordPhone.trim() !== '') {
      const normPhone = normalizePhone(dto.currentLandlordPhone);
      if (!normPhone) {
        errors.push({
          field: 'currentLandlordPhone',
          message: 'Enter a valid phone number for your current landlord',
        });
      } else {
        currentLandlordPhone = normPhone;
      }
    }

    const occupants = dto.occupants;
    if (
      occupants === undefined ||
      !Number.isInteger(occupants) ||
      occupants < 1 ||
      occupants > 20
    ) {
      errors.push({ field: 'occupants', message: 'Occupants must be between 1 and 20' });
    }

    let moveInDate: Date | undefined;
    if (dto.moveInDate !== undefined && dto.moveInDate.trim() !== '') {
      try {
        moveInDate = parseDateOnly(dto.moveInDate.trim());
      } catch {
        errors.push({ field: 'moveInDate', message: 'Enter a valid move-in date (YYYY-MM-DD)' });
      }
    }

    if (dto.consent !== true) {
      errors.push({
        field: 'consent',
        message: 'Confirm your consent before sending your application',
      });
    }

    const hasIdDocument = row.documents.some((d) => d.kind === 'ID_DOCUMENT');
    if (!hasIdDocument) {
      errors.push({
        field: 'idDocument',
        message: 'Upload a photo or scan of your national ID or passport before sending',
      });
    }

    if (errors.length > 0) throw AppError.validation(errors);

    const now = new Date();
    const sealedId = this.ids.seal(idNumber!, row.orgId, 'applicant');

    await runWithContext(emptyContext({ orgId: row.orgId }), () =>
      this.db.$transaction(async (tx) => {
        await this.lockApplicant(tx, row.id);
        const fresh = await tx.applicant.findUnique({
          where: { id: row.id },
          include: {
            vacancy: { select: { status: true } },
            documents: { select: { kind: true } },
          },
        });
        if (
          !fresh ||
          fresh.applyTokenHash !== tokenHash ||
          !fresh.applyTokenExpiresAt ||
          fresh.applyTokenExpiresAt.getTime() <= Date.now() ||
          !INVITABLE_STATUSES.includes(fresh.status) ||
          fresh.vacancy.status === 'CLOSED'
        ) {
          throw AppError.notFound('Application');
        }
        if (!fresh.documents.some((d) => d.kind === 'ID_DOCUMENT')) {
          throw AppError.fieldInvalid(
            'idDocument',
            'Upload a photo or scan of your national ID or passport before sending',
          );
        }

        await tx.applicant.update({
          where: { id: row.id },
          data: {
            name: `${firstName} ${lastName}`.trim(),
            firstName,
            lastName,
            ...(email !== undefined ? { email } : {}),
            ...sealedId,
            employer,
            occupation,
            incomeRange,
            currentLandlordName,
            currentLandlordPhone,
            occupants: occupants!,
            ...(moveInDate !== undefined ? { moveInDate } : {}),
            status: 'APPLIED',
            appliedAt: now,
            consentAt: now,
            applyTokenHash: null,
            applyTokenEnc: null,
            applyTokenExpiresAt: null,
          },
        });

        await this.audit.record(
          {
            action: 'applicant.apply',
            entity: 'applicant',
            entityId: row.id,
            after: {
              vacancyId: row.vacancy.id,
              propertyId: row.propertyId,
              status: 'APPLIED',
              incomeRange,
            },
          },
          tx,
        );
      }),
    );

    await this.sendApplicationReceivedStaffAlert({
      orgId: row.orgId,
      propertyId: row.propertyId,
      propertyName: row.vacancy.property.name,
      vacancyTitle: row.vacancy.title,
      applicantId: row.id,
      applicantFirstName: firstName,
    });

    return { submitted: true };
  }

  // ───────────────────────────── Staff Notifications ─────────────────────────────

  private async staffRecipientsForProperty(orgId: string, propertyId: string) {
    const memberships = await withoutOrgScope(() =>
      this.prisma.membership.findMany({
        where: {
          orgId,
          status: 'ACTIVE',
          user: { status: 'ACTIVE', deletedAt: null },
          organization: { status: { notIn: EXCLUDED_ORG_STATUSES } },
        },
        select: {
          userId: true,
          status: true,
          propertyIds: true,
          role: { select: { systemKey: true, permissions: true } },
          user: { select: { id: true, phone: true } },
        },
      }),
    );

    const recipientUserIds = recipientsFor(memberships, 'applicants:update', [propertyId]);
    if (recipientUserIds.length === 0) return [];

    const tokens = await withoutOrgScope(() =>
      this.prisma.deviceToken.findMany({
        where: { userId: { in: recipientUserIds } },
        select: { userId: true },
      }),
    );
    const hasDevice = new Set(tokens.map((t) => t.userId));
    const phoneByUser = new Map(memberships.map((m) => [m.userId, m.user.phone]));

    return recipientUserIds.map((userId) => ({
      userId,
      phone: phoneByUser.get(userId) ?? null,
      hasPushDevice: hasDevice.has(userId),
    }));
  }

  private async sendNewEnquiryStaffAlert(p: {
    orgId: string;
    propertyId: string;
    propertyName: string;
    vacancyTitle: string;
    applicantId: string;
    applicantFirstName: string;
  }): Promise<void> {
    try {
      const recipients = await this.staffRecipientsForProperty(p.orgId, p.propertyId);
      for (const r of recipients) {
        await this.notifications.notifyUser({
          userId: r.userId,
          orgId: p.orgId,
          kind: 'APPLICANT_ENQUIRY',
          title: `New enquiry: ${p.vacancyTitle}`,
          body: `${p.applicantFirstName} · ${p.propertyName}`,
          actionUrl: `/app/applicants/${p.applicantId}`,
        });
      }
    } catch (err) {
      this.logger.warn({ err, orgId: p.orgId }, 'Could not send APPLICANT_ENQUIRY staff alerts');
    }
  }

  private async sendApplicationReceivedStaffAlert(p: {
    orgId: string;
    propertyId: string;
    propertyName: string;
    vacancyTitle: string;
    applicantId: string;
    applicantFirstName: string;
  }): Promise<void> {
    try {
      const recipients = await this.staffRecipientsForProperty(p.orgId, p.propertyId);
      for (const r of recipients) {
        await this.notifications.notifyUser({
          userId: r.userId,
          orgId: p.orgId,
          kind: 'APPLICATION_RECEIVED',
          title: `Application: ${p.vacancyTitle}`,
          body: `${p.applicantFirstName} · ${p.propertyName}`,
          actionUrl: `/app/applicants/${p.applicantId}`,
        });
      }
    } catch (err) {
      this.logger.warn({ err, orgId: p.orgId }, 'Could not send APPLICATION_RECEIVED staff alerts');
    }
  }

  private async sendViewingBookedAlerts(p: {
    orgId: string;
    propertyId: string;
    propertyName: string;
    unitNumber: string;
    vacancyTitle: string;
    startsAt: Date;
    applicantFirstName: string;
    applicantPhone: string;
    businessName: string;
    contactPhone: string;
  }): Promise<void> {
    try {
      const text = viewingBookedSmsText({
        businessName: p.businessName,
        vacancyTitle: p.vacancyTitle,
        startsAt: p.startsAt,
        contactPhone: p.contactPhone,
      });
      await this.notifications.sendSms(
        { kind: 'org', orgId: p.orgId, type: 'viewing_booked' },
        p.applicantPhone,
        text,
      );
    } catch (err) {
      this.logger.warn({ err, orgId: p.orgId }, 'Could not send viewing_booked SMS');
    }

    try {
      const recipients = await this.staffRecipientsForProperty(p.orgId, p.propertyId);
      const timeLabel = formatViewingTimeNairobi(p.startsAt);
      const staffSms = viewingStaffSmsText({
        businessName: p.businessName,
        vacancyTitle: p.vacancyTitle,
        propertyName: p.propertyName,
        unitNumber: p.unitNumber,
        startsAt: p.startsAt,
        firstName: p.applicantFirstName,
        applicantPhone: p.applicantPhone,
      });

      for (const r of recipients) {
        await this.notifications.notifyUser({
          userId: r.userId,
          orgId: p.orgId,
          kind: 'VIEWING_BOOKED',
          title: `Viewing ${timeLabel}: ${p.vacancyTitle}`,
          body: `${p.applicantFirstName} · ${p.propertyName} Unit ${p.unitNumber}`,
          actionUrl: '/app/viewings',
        });

        if (r.phone && !r.hasPushDevice) {
          try {
            await this.notifications.sendSms(
              { kind: 'org', orgId: p.orgId, type: 'viewing_staff' },
              r.phone,
              staffSms,
            );
          } catch (err) {
            this.logger.warn({ err, orgId: p.orgId }, 'Could not send viewing_staff SMS');
          }
        }
      }
    } catch (err) {
      this.logger.warn({ err, orgId: p.orgId }, 'Could not send VIEWING_BOOKED staff alerts');
    }
  }

  async sendViewingCancelledNotices(notices: readonly CancelledViewingNotice[]): Promise<void> {
    for (const n of notices) {
      try {
        const text = viewingCancelledSmsText({
          businessName: n.businessName,
          startsAt: n.startsAt,
          reason: n.reason,
          contactPhone: n.contactPhone,
        });
        await this.notifications.sendSms(
          { kind: 'org', orgId: n.orgId, type: 'viewing_cancelled' },
          n.applicantPhone,
          text,
        );
      } catch (err) {
        this.logger.warn({ err, orgId: n.orgId }, 'Could not send viewing_cancelled SMS');
      }
    }
  }

  /**
   * Called inside the same transaction when a vacancy closes (move-in or withdraw):
   * cancels every future BOOKED viewing on it and returns the post-commit SMS list.
   */
  async cancelFutureViewingsForClosedVacancy(
    tx: Tx,
    vacancyId: string,
    reason: 'The unit has been let' | 'No longer available',
  ): Promise<CancelledViewingNotice[]> {
    const closing = await tx.vacancy.findUnique({
      where: { id: vacancyId },
      select: { propertyId: true },
    });
    if (closing) await this.lockProperty(tx, closing.propertyId);
    const now = new Date();
    const futureBooked = await tx.viewing.findMany({
      where: {
        vacancyId,
        status: 'BOOKED',
        startsAt: { gt: now },
      },
      include: {
        applicant: { select: { id: true, phone: true } },
      },
    });
    if (futureBooked.length === 0) return [];

    const orgId = futureBooked[0]!.orgId;
    const brand = await this.orgSiteBrand(orgId);
    const notices: CancelledViewingNotice[] = [];

    for (const v of futureBooked) {
      await tx.viewing.update({
        where: { id: v.id },
        data: { status: 'CANCELLED', cancelReason: reason },
      });
      await this.audit.record(
        {
          action: 'viewing.cancel',
          entity: 'viewing',
          entityId: v.id,
          before: { status: 'BOOKED', startsAt: v.startsAt.toISOString() },
          after: {
            applicantId: v.applicantId,
            vacancyId,
            propertyId: v.propertyId,
            status: 'CANCELLED',
            startsAt: v.startsAt.toISOString(),
          },
        },
        tx,
      );
      notices.push({
        orgId: v.orgId,
        applicantPhone: v.applicant.phone,
        startsAt: v.startsAt,
        reason,
        businessName: brand.businessName,
        contactPhone: brand.contactPhone,
      });
    }

    return notices;
  }

  /**
   * Called inside the same transaction when a vacancy closes (move-in or withdraw):
   * closes every remaining open applicant (`ENQUIRY`, `VIEWING`, `APPLIED`, `APPROVED`) as
   * `REJECTED` with `reason`, without sending any rejection SMS.
   */
  async closeOpenApplicantsForClosedVacancy(
    tx: Tx,
    vacancyId: string,
    reason: 'The unit has been let' | 'No longer available',
  ): Promise<void> {
    const now = new Date();
    const openApplicants = await tx.applicant.findMany({
      where: {
        vacancyId,
        status: { notIn: [...CLOSED_STATUSES] },
      },
      select: {
        id: true,
        propertyId: true,
        status: true,
        viewings: {
          where: { status: 'BOOKED' },
          select: { id: true, startsAt: true },
        },
      },
    });

    for (const open of openApplicants) {
      for (const v of open.viewings) {
        await tx.viewing.update({
          where: { id: v.id },
          data: { status: 'CANCELLED', cancelReason: reason },
        });
        await this.audit.record(
          {
            action: 'viewing.cancel',
            entity: 'viewing',
            entityId: v.id,
            before: { status: 'BOOKED', startsAt: v.startsAt.toISOString() },
            after: {
              applicantId: open.id,
              vacancyId,
              propertyId: open.propertyId,
              status: 'CANCELLED',
              startsAt: v.startsAt.toISOString(),
            },
          },
          tx,
        );
      }

      await tx.applicant.update({
        where: { id: open.id },
        data: {
          status: 'REJECTED',
          closedAt: now,
          closeReason: reason,
          applyTokenHash: null,
          applyTokenEnc: null,
          applyTokenExpiresAt: null,
        },
      });

      await this.audit.record(
        {
          action: 'applicant.reject',
          entity: 'applicant',
          entityId: open.id,
          before: { status: open.status },
          after: {
            vacancyId,
            propertyId: open.propertyId,
            status: 'REJECTED',
          },
        },
        tx,
      );
    }
  }

  // ───────────────────────────── Staff Applicants & Viewings API ─────────────────────────────

  private async findScopedApplicant(id: string, client: Db | Tx = this.db) {
    const row = await client.applicant.findFirst({
      where: { AND: [{ id }, { property: assignedPropertyScope() }] },
      include: {
        vacancy: {
          select: {
            id: true,
            title: true,
            status: true,
            rentAmount: true,
            bedrooms: true,
            availableFrom: true,
          },
        },
        unit: { select: { id: true, number: true } },
        property: { select: { id: true, name: true } },
        approvedBy: { select: { id: true, firstName: true, lastName: true } },
        tenancy: { select: { id: true, status: true, endDate: true } },
        documents: {
          orderBy: [{ createdAt: 'asc' }],
          select: { id: true, kind: true, uploadId: true, createdAt: true },
        },
        viewings: { orderBy: [{ startsAt: 'desc' }] },
        notes: {
          orderBy: [{ createdAt: 'desc' }],
          include: {
            author: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!row) throw AppError.notFound('Applicant');
    return row;
  }

  private toApplicantDetail(row: Awaited<ReturnType<ApplicantsService['findScopedApplicant']>>) {
    const bookedViewings = row.viewings
      .filter((v) => v.status === 'BOOKED')
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const next = bookedViewings[0] ?? null;

    const inviteValid =
      INVITABLE_STATUSES.includes(row.status) &&
      row.vacancy.status !== 'CLOSED' &&
      Boolean(row.applyTokenExpiresAt && row.applyTokenExpiresAt.getTime() > Date.now());

    return {
      id: row.id,
      name: row.name,
      phone: row.phone,
      email: row.email,
      moveInDate: row.moveInDate ? formatDateOnly(row.moveInDate) : null,
      message: row.message,
      source: row.source,
      status: row.status,
      // Invite state
      invitedAt: row.invitedAt ? row.invitedAt.toISOString() : null,
      applyTokenExpiresAt:
        inviteValid && row.applyTokenExpiresAt ? row.applyTokenExpiresAt.toISOString() : null,
      // Application fields (ID as hint/masked only; plain ID requires GET /applicants/:id/id-number)
      firstName: row.firstName,
      lastName: row.lastName,
      idNumberHint: row.idNumberHint,
      idNumberMasked: this.ids.masked(row.idNumberHint),
      employer: row.employer,
      occupation: row.occupation,
      incomeRange: row.incomeRange,
      currentLandlordName: row.currentLandlordName,
      currentLandlordPhone: row.currentLandlordPhone,
      occupants: row.occupants,
      appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
      consentAt: row.consentAt ? row.consentAt.toISOString() : null,
      // Decision & conversion
      approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
      approvedBy: row.approvedBy
        ? {
            id: row.approvedBy.id,
            firstName: row.approvedBy.firstName,
            lastName: row.approvedBy.lastName,
            name: `${row.approvedBy.firstName} ${row.approvedBy.lastName}`.trim(),
          }
        : null,
      tenancyId: row.tenancyId,
      tenancyEndDate: row.tenancy?.endDate ? formatDateOnly(row.tenancy.endDate) : null,
      tenancyStatus: row.tenancy?.status ?? null,
      convertedAt: row.convertedAt ? row.convertedAt.toISOString() : null,
      closedAt: row.closedAt ? row.closedAt.toISOString() : null,
      closeReason: row.closeReason,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      vacancy: {
        id: row.vacancy.id,
        title: row.vacancy.title,
        status: row.vacancy.status,
        rentAmount: row.vacancy.rentAmount,
        bedrooms: row.vacancy.bedrooms,
        availableFrom: formatDateOnly(row.vacancy.availableFrom),
      },
      unit: row.unit,
      property: row.property,
      documents: row.documents.map((d) => ({
        id: d.id,
        kind: d.kind,
        uploadId: d.uploadId,
        createdAt: d.createdAt.toISOString(),
      })),
      nextViewing: next
        ? { id: next.id, startsAt: next.startsAt.toISOString(), status: next.status }
        : null,
      viewings: row.viewings.map((v) => ({
        id: v.id,
        startsAt: v.startsAt.toISOString(),
        status: v.status,
        cancelReason: v.cancelReason,
        createdAt: v.createdAt.toISOString(),
      })),
      notes: row.notes.map((n) => ({
        id: n.id,
        body: n.body,
        createdAt: n.createdAt.toISOString(),
        author: n.author
          ? {
              id: n.author.id,
              firstName: n.author.firstName,
              lastName: n.author.lastName,
              name: `${n.author.firstName} ${n.author.lastName}`.trim(),
            }
          : null,
      })),
    };
  }

  async listApplicants(q: ListApplicantsQueryDto) {
    await this.assertNotHostOrg();
    const term = q.q?.trim();
    const normalizedPhoneTerm = term ? normalizePhone(term) : null;

    const statusFilter: Prisma.ApplicantWhereInput =
      q.status === 'CLOSED'
        ? { status: { in: [...CLOSED_STATUSES] } }
        : q.status
          ? { status: q.status }
          : {};

    const where: Prisma.ApplicantWhereInput = {
      AND: [
        { property: assignedPropertyScope() },
        statusFilter,
        q.vacancyId ? { vacancyId: q.vacancyId } : {},
        q.propertyId ? { propertyId: q.propertyId } : {},
        term
          ? {
              OR: [
                { name: { contains: term, mode: 'insensitive' } },
                { phone: { contains: term } },
                ...(normalizedPhoneTerm ? [{ phone: normalizedPhoneTerm }] : []),
              ],
            }
          : {},
      ],
    };

    const [rows, total] = await Promise.all([
      this.db.applicant.findMany({
        where,
        include: {
          vacancy: { select: { id: true, title: true, status: true } },
          unit: { select: { id: true, number: true } },
          property: { select: { id: true, name: true } },
          viewings: {
            where: { status: 'BOOKED' },
            orderBy: [{ startsAt: 'asc' }],
            take: 1,
          },
        },
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.applicant.count({ where }),
    ]);

    const items = rows.map((r) => {
      const next = r.viewings[0] ?? null;
      return {
        id: r.id,
        name: r.name,
        phone: r.phone,
        email: r.email,
        moveInDate: r.moveInDate ? formatDateOnly(r.moveInDate) : null,
        message: r.message,
        source: r.source,
        status: r.status,
        tenancyId: r.tenancyId,
        convertedAt: r.convertedAt ? r.convertedAt.toISOString() : null,
        closedAt: r.closedAt ? r.closedAt.toISOString() : null,
        closeReason: r.closeReason,
        createdAt: r.createdAt.toISOString(),
        vacancy: r.vacancy,
        unit: r.unit,
        property: r.property,
        nextViewing: next
          ? { id: next.id, startsAt: next.startsAt.toISOString(), status: next.status }
          : null,
      };
    });

    return paginated(items, total, q);
  }

  async getApplicant(id: string) {
    await this.assertNotHostOrg();
    return this.toApplicantDetail(await this.findScopedApplicant(id));
  }

  async revealApplicantIdNumber(id: string) {
    await this.assertNotHostOrg();
    const { orgId } = orgContext();
    const row = await this.findScopedApplicant(id);
    await this.audit.record({ action: 'applicant.reveal_id', entity: 'applicant', entityId: id });
    return { idNumber: this.ids.reveal(row.idNumberEnc, orgId, 'applicant') };
  }

  async approveApplicant(id: string) {
    await this.assertNotHostOrg();
    const ctx = orgContext();

    await this.db.$transaction(async (tx) => {
      const before = await this.findScopedApplicant(id, tx);
      if (before.status !== 'APPLIED') {
        throw AppError.conflict(
          'Only a submitted application can be approved',
          'APPLICANT_NOT_APPLIED',
        );
      }
      if (before.vacancy.status === 'CLOSED') throw vacancyClosed();

      await tx.applicant.update({
        where: { id },
        data: {
          status: 'APPROVED',
          approvedAt: new Date(),
          approvedById: ctx.userId,
        },
      });

      await this.audit.record(
        {
          action: 'applicant.approve',
          entity: 'applicant',
          entityId: id,
          before: { status: before.status },
          after: {
            vacancyId: before.vacancy.id,
            propertyId: before.property.id,
            status: 'APPROVED',
          },
        },
        tx,
      );
    });

    return this.getApplicant(id);
  }

  async convertApplicantToTenant(id: string, dto: ConvertApplicantDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const applicant = await this.findScopedApplicant(id);

    if (applicant.status !== 'APPROVED') {
      throw AppError.conflict(
        'Only an approved applicant can be converted into a tenant',
        'APPLICANT_NOT_APPROVED',
      );
    }

    const fallback = splitFallbackName(applicant.name);
    const firstName = applicant.firstName?.trim() || fallback.firstName;
    const lastName = applicant.lastName?.trim() || fallback.lastName;
    const idNumber = this.ids.reveal(applicant.idNumberEnc, ctx.orgId, 'applicant') ?? undefined;
    const rentAmount =
      dto.rentAmount !== undefined ? dto.rentAmount : Number(applicant.vacancy.rentAmount);

    return this.tenancies.moveIn(
      {
        unitId: applicant.unit.id,
        tenant: {
          firstName,
          lastName,
          phone: applicant.phone,
          ...(applicant.email ? { email: applicant.email } : {}),
          ...(idNumber ? { idNumber } : {}),
        },
        startDate: dto.startDate,
        rentAmount,
        ...(dto.billingDay !== undefined ? { billingDay: dto.billingDay } : {}),
        ...(dto.depositHeld !== undefined ? { depositHeld: dto.depositHeld } : {}),
        ...(dto.leaseEndDate !== undefined ? { leaseEndDate: dto.leaseEndDate } : {}),
        ...(dto.issueMoveInInvoice !== undefined
          ? { issueMoveInInvoice: dto.issueMoveInInvoice }
          : {}),
      },
      {
        beforeHooks: async (tx, moved) => {
          const now = new Date();
          const { count } = await tx.applicant.updateMany({
            where: { id, status: 'APPROVED' },
            data: {
              status: 'CONVERTED',
              tenancyId: moved.id,
              convertedAt: now,
              applyTokenHash: null,
              applyTokenEnc: null,
              applyTokenExpiresAt: null,
            },
          });
          if (!count) {
            throw AppError.conflict(
              'Only an approved applicant can be converted into a tenant',
              'APPLICANT_NOT_APPROVED',
            );
          }

          await tx.viewing.updateMany({
            where: { applicantId: id, status: 'BOOKED' },
            data: { status: 'CANCELLED', cancelReason: null },
          });

          await this.audit.record(
            {
              action: 'applicant.convert',
              entity: 'applicant',
              entityId: id,
              before: { status: 'APPROVED' },
              after: {
                vacancyId: applicant.vacancy.id,
                propertyId: applicant.property.id,
                unitId: applicant.unit.id,
                tenancyId: moved.id,
                tenantId: moved.tenantId,
                status: 'CONVERTED',
              },
            },
            tx,
          );
        },
      },
    );
  }

  async createApplicant(dto: CreateApplicantDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const name = cleanName(dto.name);
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }
    const email = dto.email?.trim().toLowerCase() || null;
    const moveInDate = dto.moveInDate ? parseDateOnly(dto.moveInDate) : null;
    const message = cleanMessage(dto.message);

    const vacancy = await this.db.vacancy.findFirst({
      where: { AND: [{ id: dto.vacancyId }, { property: assignedPropertyScope() }] },
      select: { id: true, propertyId: true, unitId: true, status: true },
    });
    if (!vacancy) throw AppError.notFound('Vacancy');
    if (vacancy.status === 'CLOSED') {
      throw vacancyClosed();
    }

    const existingOpen = await this.db.applicant.findFirst({
      where: {
        vacancyId: vacancy.id,
        phone,
        status: { notIn: [...CLOSED_STATUSES] },
      },
      select: { id: true },
    });
    if (existingOpen) {
      throw new AppError(
        409,
        'APPLICANT_EXISTS',
        'This person already has an open applicant record for this vacancy',
        [{ field: 'applicantId', message: existingOpen.id }],
      );
    }

    try {
      const createdId = await this.db.$transaction(async (tx) => {
        const created = await tx.applicant.create({
          data: {
            orgId: ctx.orgId,
            propertyId: vacancy.propertyId,
            unitId: vacancy.unitId,
            vacancyId: vacancy.id,
            name,
            phone,
            email,
            moveInDate,
            message,
            source: dto.source,
            status: 'ENQUIRY',
            createdById: ctx.userId,
          },
        });
        await this.audit.record(
          {
            action: 'applicant.create',
            entity: 'applicant',
            entityId: created.id,
            after: {
              vacancyId: vacancy.id,
              propertyId: vacancy.propertyId,
              unitId: vacancy.unitId,
              status: created.status,
              source: created.source,
            },
          },
          tx,
        );
        await this.outbox?.emit(tx, {
          orgId: ctx.orgId,
          type: 'applicant.created',
          entityId: created.id,
        });
        return created.id;
      });
      return this.getApplicant(createdId);
    } catch (e) {
      if (violatesUnique(e, OPEN_APPLICANT_INDEX)) {
        const dup = await this.db.applicant.findFirst({
          where: {
            vacancyId: vacancy.id,
            phone,
            status: { notIn: [...CLOSED_STATUSES] },
          },
          select: { id: true },
        });
        throw new AppError(
          409,
          'APPLICANT_EXISTS',
          'This person already has an open applicant record for this vacancy',
          dup ? [{ field: 'applicantId', message: dup.id }] : undefined,
        );
      }
      throw e;
    }
  }

  async addNote(applicantId: string, dto: CreateApplicantNoteDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const body = dto.body.trim();
    if (!body || body.length > 2000) {
      throw AppError.fieldInvalid('body', 'Enter a note of up to 2,000 characters');
    }

    await this.db.$transaction(async (tx) => {
      const applicant = await this.findScopedApplicant(applicantId, tx);
      if (isClosedStatus(applicant.status)) throw applicantClosed();

      const note = await tx.applicantNote.create({
        data: {
          orgId: ctx.orgId,
          applicantId,
          authorId: ctx.userId,
          body,
        },
      });
      await this.audit.record(
        {
          action: 'applicant.note',
          entity: 'applicant',
          entityId: applicantId,
          after: { noteId: note.id },
        },
        tx,
      );
    });

    return this.getApplicant(applicantId);
  }

  async closeApplicant(
    applicantId: string,
    targetStatus: 'REJECTED' | 'WITHDRAWN',
    dto: CloseApplicantDto,
  ) {
    await this.assertNotHostOrg();
    const closeReason = dto.reason?.trim() || null;

    await this.db.$transaction(async (tx) => {
      const before = await this.findScopedApplicant(applicantId, tx);
      if (isClosedStatus(before.status)) throw applicantClosed();

      const now = new Date();
      const bookedViewings = before.viewings.filter((v) => v.status === 'BOOKED');
      for (const v of bookedViewings) {
        await tx.viewing.update({
          where: { id: v.id },
          data: { status: 'CANCELLED', cancelReason: null },
        });
        await this.audit.record(
          {
            action: 'viewing.cancel',
            entity: 'viewing',
            entityId: v.id,
            before: { status: 'BOOKED', startsAt: v.startsAt.toISOString() },
            after: {
              applicantId,
              vacancyId: before.vacancy.id,
              propertyId: before.property.id,
              status: 'CANCELLED',
              startsAt: v.startsAt.toISOString(),
            },
          },
          tx,
        );
      }

      await tx.applicant.update({
        where: { id: applicantId },
        data: {
          status: targetStatus,
          closedAt: now,
          closeReason,
          applyTokenHash: null,
          applyTokenEnc: null,
          applyTokenExpiresAt: null,
        },
      });

      await this.audit.record(
        {
          action: targetStatus === 'REJECTED' ? 'applicant.reject' : 'applicant.withdraw',
          entity: 'applicant',
          entityId: applicantId,
          before: { status: before.status },
          after: {
            vacancyId: before.vacancy.id,
            propertyId: before.property.id,
            status: targetStatus,
          },
        },
        tx,
      );
    });

    return this.getApplicant(applicantId);
  }

  async bookStaffViewing(applicantId: string, dto: BookStaffViewingDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const startsAt = parseStaffViewingTime(dto.startsAt, new Date());

    const alertData = await this.db.$transaction(async (tx) => {
      await this.lockProperty(tx, (await this.findScopedApplicant(applicantId, tx)).property.id);
      const applicant = await this.findScopedApplicant(applicantId, tx);
      if (isClosedStatus(applicant.status)) throw applicantClosed();
      if (applicant.vacancy.status === 'CLOSED') {
        throw vacancyClosed();
      }

      await tx.viewing.updateMany({
        where: { applicantId, status: 'BOOKED' },
        data: { status: 'CANCELLED', cancelReason: 'Rebooked' },
      });

      const viewing = await tx.viewing.create({
        data: {
          orgId: ctx.orgId,
          propertyId: applicant.property.id,
          vacancyId: applicant.vacancy.id,
          applicantId,
          startsAt,
          status: 'BOOKED',
          bookedById: ctx.userId,
        },
      });

      if (applicant.status === 'ENQUIRY') {
        await tx.applicant.update({
          where: { id: applicantId },
          data: { status: 'VIEWING' },
        });
      }

      await this.audit.record(
        {
          action: 'viewing.book',
          entity: 'viewing',
          entityId: viewing.id,
          after: {
            applicantId,
            vacancyId: applicant.vacancy.id,
            propertyId: applicant.property.id,
            startsAt: viewing.startsAt.toISOString(),
            status: 'BOOKED',
          },
        },
        tx,
      );

      return {
        orgId: ctx.orgId,
        propertyId: applicant.property.id,
        propertyName: applicant.property.name,
        unitNumber: applicant.unit.number,
        vacancyTitle: applicant.vacancy.title,
        applicantFirstName: firstNameOf(applicant.name),
        applicantPhone: applicant.phone,
      };
    });

    const brand = await this.orgSiteBrand(alertData.orgId);
    await this.sendViewingBookedAlerts({
      ...alertData,
      startsAt,
      businessName: brand.businessName,
      contactPhone: brand.contactPhone,
    });

    return this.getApplicant(applicantId);
  }

  async listViewings(q: ListViewingsQueryDto) {
    await this.assertNotHostOrg();
    const fromDate = parseRangeBound(q.from, false);
    const toDate = parseRangeBound(q.to, true);

    const where: Prisma.ViewingWhereInput = {
      AND: [
        { property: assignedPropertyScope() },
        q.propertyId ? { propertyId: q.propertyId } : {},
        q.status ? { status: q.status } : {},
        fromDate || toDate
          ? {
              startsAt: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lte: toDate } : {}),
              },
            }
          : {},
      ],
    };

    const pageWithDefaults = {
      page: q.page ?? 1,
      pageSize: q.pageSize ?? 100,
    };

    const [rows, total] = await Promise.all([
      this.db.viewing.findMany({
        where,
        include: {
          applicant: { select: { id: true, name: true, phone: true, status: true } },
          vacancy: {
            select: {
              id: true,
              title: true,
              unit: { select: { id: true, number: true } },
            },
          },
          property: { select: { id: true, name: true } },
        },
        orderBy: [{ startsAt: 'asc' }],
        ...toSkipTake(pageWithDefaults),
      }),
      this.db.viewing.count({ where }),
    ]);

    const items = rows.map((r) => ({
      id: r.id,
      startsAt: r.startsAt.toISOString(),
      status: r.status,
      cancelReason: r.cancelReason,
      applicant: r.applicant,
      vacancy: { id: r.vacancy.id, title: r.vacancy.title },
      unit: r.vacancy.unit,
      property: r.property,
    }));

    return paginated(items, total, pageWithDefaults);
  }

  private async findScopedViewing(id: string, client: Db | Tx = this.db) {
    const row = await client.viewing.findFirst({
      where: { AND: [{ id }, { property: assignedPropertyScope() }] },
      include: {
        applicant: { select: { id: true, name: true, phone: true, status: true } },
        vacancy: {
          select: {
            id: true,
            title: true,
            unit: { select: { id: true, number: true } },
          },
        },
        property: { select: { id: true, name: true } },
      },
    });
    if (!row) throw AppError.notFound('Viewing');
    return row;
  }

  private toViewingItem(r: Awaited<ReturnType<ApplicantsService['findScopedViewing']>>) {
    return {
      id: r.id,
      startsAt: r.startsAt.toISOString(),
      status: r.status,
      cancelReason: r.cancelReason,
      applicant: r.applicant,
      vacancy: { id: r.vacancy.id, title: r.vacancy.title },
      unit: r.vacancy.unit,
      property: r.property,
    };
  }

  async cancelViewing(id: string, dto: CancelViewingDto) {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const cancelReason = dto.reason?.trim() || null;

    const cancelled = await this.db.$transaction(async (tx) => {
      const before = await this.findScopedViewing(id, tx);
      if (before.status !== 'BOOKED') throw viewingNotBooked();

      const updated = await tx.viewing.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelReason,
          outcomeById: ctx.userId,
        },
        include: {
          applicant: { select: { id: true, name: true, phone: true, status: true } },
          vacancy: {
            select: {
              id: true,
              title: true,
              unit: { select: { id: true, number: true } },
            },
          },
          property: { select: { id: true, name: true } },
        },
      });

      await this.audit.record(
        {
          action: 'viewing.cancel',
          entity: 'viewing',
          entityId: id,
          before: { status: 'BOOKED', startsAt: before.startsAt.toISOString() },
          after: {
            applicantId: before.applicantId,
            vacancyId: before.vacancyId,
            propertyId: before.propertyId,
            status: 'CANCELLED',
            startsAt: before.startsAt.toISOString(),
          },
        },
        tx,
      );

      return updated;
    });

    if (cancelled.startsAt.getTime() <= Date.now()) return this.toViewingItem(cancelled);
    const brand = await this.orgSiteBrand(ctx.orgId);
    await this.sendViewingCancelledNotices([
      {
        orgId: ctx.orgId,
        applicantPhone: cancelled.applicant.phone,
        startsAt: cancelled.startsAt,
        reason: cancelReason ?? '',
        businessName: brand.businessName,
        contactPhone: brand.contactPhone,
      },
    ]);

    return this.toViewingItem(cancelled);
  }

  async markViewingOutcome(id: string, outcome: 'ATTENDED' | 'NO_SHOW') {
    await this.assertNotHostOrg();
    const ctx = orgContext();
    const now = new Date();

    const updated = await this.db.$transaction(async (tx) => {
      const before = await this.findScopedViewing(id, tx);
      if (before.status !== 'BOOKED') throw viewingNotBooked();
      if (before.startsAt.getTime() > now.getTime()) {
        throw new AppError(
          422,
          'VIEWING_NOT_STARTED',
          'You can only record an outcome once the viewing time has started',
        );
      }

      const row = await tx.viewing.update({
        where: { id },
        data: {
          status: outcome,
          outcomeById: ctx.userId,
        },
        include: {
          applicant: { select: { id: true, name: true, phone: true, status: true } },
          vacancy: {
            select: {
              id: true,
              title: true,
              unit: { select: { id: true, number: true } },
            },
          },
          property: { select: { id: true, name: true } },
        },
      });

      await this.audit.record(
        {
          action: outcome === 'ATTENDED' ? 'viewing.attended' : 'viewing.no_show',
          entity: 'viewing',
          entityId: id,
          before: { status: 'BOOKED', startsAt: before.startsAt.toISOString() },
          after: {
            applicantId: before.applicantId,
            vacancyId: before.vacancyId,
            propertyId: before.propertyId,
            status: outcome,
            startsAt: before.startsAt.toISOString(),
          },
        },
        tx,
      );

      return row;
    });

    return this.toViewingItem(updated);
  }
}

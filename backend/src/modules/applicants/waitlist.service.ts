import { Inject, Injectable, Logger } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { ApplicantSource, OrgStatus, Prisma } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { normalizePhone } from '../auth/identifiers.js';
import { OTP_TTL_MINUTES, OtpService } from '../auth/otp.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../notifications/short-links.service.js';
import { assignedPropertyScope } from '../portfolio/property-scope.js';
import { enquiryOtpSmsText } from './viewing-times.js';
import type {
  CreateStaffWaitlistDto,
  ListWaitlistQueryDto,
  PublicJoinWaitlistDto,
} from './waitlist.dto.js';
import {
  decryptWaitlistToken,
  doesWaitlistEntryMatch,
  encryptWaitlistToken,
  generateWaitlistToken,
  hashWaitlistToken,
  isWithinWaitlistCooldown,
  WAITLIST_COOLDOWN_MS,
  WAITLIST_PUBLISH_SMS_CAP,
  WAITLIST_TTL_DAYS,
  WAITLIST_TTL_MS,
  waitlistJoinedSmsText,
  waitlistMatchSmsText,
  waitlistStopUrl,
} from './waitlist-rules.js';

const EXCLUDED_ORG_STATUSES: OrgStatus[] = ['CLOSED', 'SUSPENDED'];
const ACTIVE_WAITLIST_INDEX = 'waitlist_entries_one_active_per_phone_org';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;

const hostNoApplicants = () =>
  new AppError(409, 'HOST_ORG_NO_APPLICANTS', "Short-stay hosts don't have applicants");
const waitlistExists = () =>
  AppError.conflict('This phone number is already on your active waitlist', 'WAITLIST_EXISTS');

function cleanName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw AppError.fieldInvalid('name', 'Enter a name between 2 and 80 characters');
  }
  return trimmed;
}

function cleanMinBedrooms(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (!Number.isInteger(raw) || raw < 0 || raw > 10) {
    throw AppError.fieldInvalid('minBedrooms', 'Bedrooms must be between 0 and 10');
  }
  return raw;
}

function cleanMaxRent(raw: number | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  if (!Number.isInteger(raw) || raw <= 0) {
    throw AppError.fieldInvalid('maxRent', 'Maximum rent must be above zero');
  }
  return BigInt(raw);
}

const STAFF_INCLUDE = {
  property: { select: { id: true, code: true, name: true } },
} satisfies Prisma.WaitlistEntryInclude;

type StaffEntryRow = Prisma.WaitlistEntryGetPayload<{ include: typeof STAFF_INCLUDE }>;

function toStaffItem(row: StaffEntryRow) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    propertyId: row.propertyId,
    property: row.property,
    minBedrooms: row.minBedrooms,
    maxRent: row.maxRent,
    status: row.status,
    source: row.source,
    consentAt: row.consentAt,
    expiresAt: row.expiresAt,
    lastNotifiedAt: row.lastNotifiedAt,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class WaitlistService {
  private readonly log = new Logger(WaitlistService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    private readonly shortLinks: ShortLinksService,
  ) {}

  private async assertNotHostOrg(): Promise<{ orgId: string; businessName: string }> {
    const { orgId } = orgContext();
    const [org, site] = await Promise.all([
      this.db.organization.findUnique({
        where: { id: orgId },
        select: { kind: true, name: true },
      }),
      this.db.hostSite.findUnique({
        where: { orgId },
        select: { businessName: true },
      }),
    ]);
    if (org?.kind === 'HOST') throw hostNoApplicants();
    return {
      orgId,
      businessName: site?.businessName?.trim() || org?.name || 'KodiHQ',
    };
  }

  private staffScopeWhere(): Prisma.WaitlistEntryWhereInput {
    const assigned = currentContext()?.propertyIds ?? null;
    if (!assigned) return {};
    return {
      OR: [{ propertyId: null }, { propertyId: { in: [...assigned] } }],
    };
  }

  private async resolvePublicRentalSite(slug: string) {
    const clean = slug.trim().toLowerCase();
    return withoutOrgScope(async () => {
      const site = await this.prisma.hostSite.findFirst({
        where: {
          slug: clean,
          published: true,
          organization: {
            status: { notIn: EXCLUDED_ORG_STATUSES },
          },
        },
        include: {
          organization: { select: { id: true, name: true, kind: true } },
        },
      });
      if (!site || site.organization.kind === 'HOST') {
        throw AppError.notFound('Site');
      }
      return {
        orgId: site.orgId,
        businessName: site.businessName?.trim() || site.organization.name,
      };
    });
  }

  private async sendJoinedSmsBestEffort(p: {
    orgId: string;
    phone: string;
    businessName: string;
    token: string;
  }): Promise<void> {
    try {
      const stopUrl = waitlistStopUrl(this.env.APP_URL, p.token);
      const stopShortLink = await this.shortLinks.shortenOrKeep(stopUrl, {
        kind: 'waitlist',
        orgId: p.orgId,
        days: WAITLIST_TTL_DAYS,
      });
      const text = waitlistJoinedSmsText({
        businessName: p.businessName,
        stopShortLink,
      });
      await this.notifications.sendSms(
        { kind: 'org', orgId: p.orgId, type: 'waitlist_joined' },
        p.phone,
        text,
      );
    } catch (err) {
      this.log.warn(
        { err: err instanceof Error ? err.message : 'unknown', orgId: p.orgId },
        'Waitlist confirmation SMS failed',
      );
    }
  }

  // ───────────────────────────── Public Waitlist ─────────────────────────────

  async verifyPublicPhone(slug: string, rawPhone: string, ip: string) {
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }

    const ipKey = rateKeyFor(ip);
    await this.rateLimit.hit(
      { key: `pub:verify:phone:${phone}`, limit: 5, windowSeconds: 10 * 60 },
      { key: `pub:verify:ip:${ipKey}`, limit: 20, windowSeconds: 3600 },
    );

    const site = await this.resolvePublicRentalSite(slug);
    const code = await this.otp.issue(phone, 'RENTAL_ENQUIRY', null);
    const smsText = enquiryOtpSmsText(site.businessName, code, OTP_TTL_MINUTES.RENTAL_ENQUIRY);
    await this.notifications.sendEnquiryCode(site.orgId, phone, code, smsText);

    return { sent: true };
  }

  async joinPublic(slug: string, dto: PublicJoinWaitlistDto, ip: string) {
    const site = await this.resolvePublicRentalSite(slug);

    if (dto.consent !== true) {
      throw AppError.fieldInvalid('consent', 'Please agree to receive SMS notifications');
    }
    const name = cleanName(dto.name);
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }
    const minBedrooms = cleanMinBedrooms(dto.minBedrooms);
    const maxRent = cleanMaxRent(dto.maxRent);

    const ipKey = rateKeyFor(ip);
    await this.rateLimit.hit(
      { key: `pub:waitlist:ip:${ipKey}`, limit: 10, windowSeconds: 3600 },
      { key: `pub:waitlist:phone:${site.orgId}:${phone}`, limit: 3, windowSeconds: 86_400 },
    );

    try {
      await this.otp.verify(phone, 'RENTAL_ENQUIRY', dto.code.trim());
    } catch (e) {
      if (e instanceof AppError && e.code === 'INVALID_CODE') {
        throw new AppError(422, 'INVALID_CODE', 'That code is wrong or has expired');
      }
      throw e;
    }

    let propertyId: string | null = null;
    const rawProp = dto.propertyId?.trim() || null;
    if (rawProp && UUID_RE.test(rawProp)) {
      const validProp = await withoutOrgScope(() =>
        this.prisma.property.findFirst({
          where: {
            id: rawProp,
            orgId: site.orgId,
            vacancies: { some: { publishedAt: { not: null } } },
          },
          select: { id: true },
        }),
      );
      if (validProp) propertyId = validProp.id;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + WAITLIST_TTL_MS);

    const { entry, token } = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const existing = await tx.waitlistEntry.findFirst({
          where: { orgId: site.orgId, phone, status: 'ACTIVE' },
        });

        let saved;
        let activeToken: string;
        if (existing) {
          activeToken = decryptWaitlistToken(this.cipher, site.orgId, existing.removeTokenEnc);
          saved = await tx.waitlistEntry.update({
            where: { id: existing.id },
            data: {
              name,
              propertyId,
              minBedrooms,
              maxRent,
              consentAt: now,
              expiresAt,
            },
          });
        } else {
          activeToken = generateWaitlistToken();
          saved = await tx.waitlistEntry.create({
            data: {
              orgId: site.orgId,
              name,
              phone,
              propertyId,
              minBedrooms,
              maxRent,
              status: 'ACTIVE',
              source: 'WEBSITE',
              consentAt: now,
              expiresAt,
              removeTokenHash: hashWaitlistToken(activeToken),
              removeTokenEnc: encryptWaitlistToken(this.cipher, site.orgId, activeToken),
            },
          });
        }

        await this.audit.record(
          {
            action: 'waitlist.join',
            entity: 'waitlist_entry',
            entityId: saved.id,
            actorId: null,
            orgId: site.orgId,
            after: {
              propertyId: saved.propertyId,
              minBedrooms: saved.minBedrooms,
              maxRent: saved.maxRent,
              source: saved.source,
              updated: Boolean(existing),
            },
          },
          tx,
        );

        return { entry: saved, token: activeToken };
      }),
    );

    await this.sendJoinedSmsBestEffort({
      orgId: site.orgId,
      phone,
      businessName: site.businessName,
      token,
    });

    return {
      joined: true,
      expiresAt: entry.expiresAt.toISOString(),
    };
  }

  /**
   * Public stop endpoint (`POST /public/waitlist/:token/stop`):
   * Checks ONLY the token (never the site or organisation status), so someone can always opt out
   * even if the site was unpublished, renamed, or suspended. Unknown or already-used tokens get
   * the exact same reply.
   */
  async stopByToken(rawToken: string, ip: string) {
    await this.rateLimit.hit({
      key: `pub:waitlist-stop:ip:${rateKeyFor(ip)}`,
      limit: 60,
      windowSeconds: 60,
    });

    const reply = { stopped: true, message: "You're off the list." };
    const trimmed = rawToken?.trim() ?? '';
    if (!TOKEN_RE.test(trimmed)) return reply;

    const hash = hashWaitlistToken(trimmed);
    await withoutOrgScope(async () => {
      const entry = await this.prisma.waitlistEntry.findUnique({
        where: { removeTokenHash: hash },
        select: { id: true, orgId: true, status: true },
      });
      if (!entry || entry.status === 'REMOVED') return;

      await this.db.$transaction(async (tx) => {
        const fresh = await tx.waitlistEntry.findUnique({
          where: { id: entry.id },
          select: { id: true, status: true },
        });
        if (!fresh || fresh.status === 'REMOVED') return;

        await tx.waitlistEntry.update({
          where: { id: entry.id },
          data: { status: 'REMOVED' },
        });
        await this.audit.record(
          {
            action: 'waitlist.stop',
            entity: 'waitlist_entry',
            entityId: entry.id,
            actorId: null,
            orgId: entry.orgId,
            after: { status: 'REMOVED' },
          },
          tx,
        );
      });
    });

    return reply;
  }

  // ───────────────────────────── Staff Waitlist ─────────────────────────────

  async list(q: ListWaitlistQueryDto) {
    await this.assertNotHostOrg();
    const assigned = currentContext()?.propertyIds ?? null;

    if (q.propertyId && assigned && !assigned.includes(q.propertyId)) {
      return paginated([], 0, q);
    }

    const where: Prisma.WaitlistEntryWhereInput = {
      AND: [
        this.staffScopeWhere(),
        q.status ? { status: q.status } : { status: 'ACTIVE' },
        q.propertyId ? { propertyId: q.propertyId } : {},
      ],
    };

    const [rows, total] = await Promise.all([
      this.db.waitlistEntry.findMany({
        where,
        include: STAFF_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.waitlistEntry.count({ where }),
    ]);

    return paginated(rows.map(toStaffItem), total, q);
  }

  async addByStaff(dto: CreateStaffWaitlistDto) {
    const { orgId, businessName } = await this.assertNotHostOrg();
    const ctx = orgContext();

    if (dto.theyAsked !== true) {
      throw AppError.fieldInvalid(
        'theyAsked',
        'Confirm that this person asked to be told when a home is free',
      );
    }
    const name = cleanName(dto.name);
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }
    const minBedrooms = cleanMinBedrooms(dto.minBedrooms);
    const maxRent = cleanMaxRent(dto.maxRent);

    let propertyId: string | null = null;
    if (dto.propertyId) {
      const prop = await this.db.property.findFirst({
        where: { AND: [{ id: dto.propertyId }, assignedPropertyScope()] },
        select: { id: true },
      });
      if (!prop) throw AppError.notFound('Property');
      propertyId = prop.id;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + WAITLIST_TTL_MS);
    const token = generateWaitlistToken();

    let created: StaffEntryRow;
    try {
      created = await this.db.$transaction(async (tx) => {
        const existing = await tx.waitlistEntry.findFirst({
          where: { phone, status: 'ACTIVE' },
          select: { id: true },
        });
        if (existing) throw waitlistExists();

        const row = await tx.waitlistEntry.create({
          data: {
            orgId,
            name,
            phone,
            propertyId,
            minBedrooms,
            maxRent,
            status: 'ACTIVE',
            source: dto.source as ApplicantSource,
            consentAt: now,
            expiresAt,
            removeTokenHash: hashWaitlistToken(token),
            removeTokenEnc: encryptWaitlistToken(this.cipher, orgId, token),
            createdById: ctx.userId,
          },
          include: STAFF_INCLUDE,
        });

        await this.audit.record(
          {
            action: 'waitlist.add',
            entity: 'waitlist_entry',
            entityId: row.id,
            after: {
              propertyId: row.propertyId,
              minBedrooms: row.minBedrooms,
              maxRent: row.maxRent,
              source: row.source,
            },
          },
          tx,
        );
        return row;
      });
    } catch (e) {
      if (violatesUnique(e, ACTIVE_WAITLIST_INDEX)) throw waitlistExists();
      throw e;
    }

    await this.sendJoinedSmsBestEffort({
      orgId,
      phone,
      businessName,
      token,
    });

    return toStaffItem(created);
  }

  async removeByStaff(id: string) {
    await this.assertNotHostOrg();
    const entry = await this.db.waitlistEntry.findFirst({
      where: { AND: [{ id }, this.staffScopeWhere()] },
      include: STAFF_INCLUDE,
    });
    if (!entry) throw AppError.notFound('Waitlist entry');

    if (entry.status === 'REMOVED') return toStaffItem(entry);

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.waitlistEntry.update({
        where: { id: entry.id },
        data: { status: 'REMOVED' },
        include: STAFF_INCLUDE,
      });
      await this.audit.record(
        {
          action: 'waitlist.remove',
          entity: 'waitlist_entry',
          entityId: row.id,
          before: { status: entry.status },
          after: { status: row.status },
        },
        tx,
      );
      return row;
    });

    return toStaffItem(updated);
  }

  // ───────────────────────────── Matching & Texting on Publish ─────────────────────────────

  /**
   * Count of waitlist entries that would receive an SMS if `vacancy` were published right now
   * (active, unexpired, not yet noticed for this vacancy, not within 3-day cooldown, capped at 300).
   */
  async countMatchesForVacancy(
    vacancy: {
      id: string;
      orgId: string;
      propertyId: string;
      bedrooms: number | null;
      rentAmount: bigint;
    },
    now = new Date(),
  ): Promise<number> {
    const candidates = await this.db.waitlistEntry.findMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { gt: now },
        OR: [{ propertyId: null }, { propertyId: vacancy.propertyId }],
        notices: { none: { vacancyId: vacancy.id } },
      },
      select: {
        id: true,
        status: true,
        expiresAt: true,
        propertyId: true,
        minBedrooms: true,
        maxRent: true,
        lastNotifiedAt: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    let eligible = 0;
    for (const c of candidates) {
      if (!doesWaitlistEntryMatch(c, vacancy, now)) continue;
      if (isWithinWaitlistCooldown(c.lastNotifiedAt, now)) continue;
      eligible++;
      if (eligible >= WAITLIST_PUBLISH_SMS_CAP) break;
    }
    return eligible;
  }

  /**
   * Runs after a vacancy publish commits (`notifyWaitlist !== false`):
   * - matches active, unexpired entries without an existing `WaitlistNotice` for `vacancy.id`;
   * - entries within the 3-day `lastNotifiedAt` cooldown are skipped for SMS and recorded in
   *   `WaitlistNotice` so they are not texted later for this vacancy;
   * - oldest up to 300 eligible entries get a `WaitlistNotice`, `lastNotifiedAt = now`, and
   *   one `waitlist_match` SMS with a `?src=waitlist` vacancy link and their permanent stop link.
   */
  async notifyMatchesForPublishedVacancy(
    vacancy: {
      id: string;
      orgId: string;
      propertyId: string;
      title: string;
      bedrooms: number | null;
      rentAmount: bigint;
      siteSlug: string;
      businessName: string;
    },
    now = new Date(),
  ): Promise<{ sent: number; skippedCooldown: number }> {
    const candidates = await withoutOrgScope(() =>
      this.prisma.waitlistEntry.findMany({
        where: {
          orgId: vacancy.orgId,
          status: 'ACTIVE',
          expiresAt: { gt: now },
          OR: [{ propertyId: null }, { propertyId: vacancy.propertyId }],
          notices: { none: { vacancyId: vacancy.id } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );

    const matched = candidates.filter((c) => doesWaitlistEntryMatch(c, vacancy, now));
    if (matched.length === 0) {
      return { sent: 0, skippedCooldown: 0 };
    }

    const cooldownSkipped: typeof matched = [];
    const eligible: typeof matched = [];
    for (const entry of matched) {
      if (isWithinWaitlistCooldown(entry.lastNotifiedAt, now)) {
        cooldownSkipped.push(entry);
      } else if (eligible.length < WAITLIST_PUBLISH_SMS_CAP) {
        eligible.push(entry);
      }
    }

    const toSend: { id: string; phone: string; token: string }[] = [];
    let skippedCooldown = 0;
    const cooldownCutoff = new Date(now.getTime() - WAITLIST_COOLDOWN_MS);

    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        // One notifier per vacancy at a time. A second run for the same vacancy (a quick
        // unpublish and publish) waits here, then sees the first run's notices below.
        await tx.$queryRaw`SELECT 1 FROM "vacancies" WHERE "id" = ${vacancy.id}::uuid FOR UPDATE`;
        const noticed = new Set(
          (
            await tx.waitlistNotice.findMany({
              where: { vacancyId: vacancy.id },
              select: { entryId: true },
            })
          ).map((n) => n.entryId),
        );

        const skippedIds = cooldownSkipped.filter((e) => !noticed.has(e.id)).map((e) => e.id);
        const sentIds: string[] = [];
        for (const entry of eligible) {
          if (noticed.has(entry.id)) continue;
          // Claims the entry only if it is still active and outside its 3 days. Another
          // vacancy's run that texted it a moment ago holds the row until it commits, and
          // then this update matches nothing.
          const { count } = await tx.waitlistEntry.updateMany({
            where: {
              id: entry.id,
              status: 'ACTIVE',
              expiresAt: { gt: now },
              OR: [{ lastNotifiedAt: null }, { lastNotifiedAt: { lte: cooldownCutoff } }],
            },
            data: { lastNotifiedAt: now },
          });
          if (count === 0) {
            skippedIds.push(entry.id);
            continue;
          }
          sentIds.push(entry.id);
          toSend.push({
            id: entry.id,
            phone: entry.phone,
            token: decryptWaitlistToken(this.cipher, vacancy.orgId, entry.removeTokenEnc),
          });
        }

        const noticeIds = [...sentIds, ...skippedIds];
        if (noticeIds.length > 0) {
          await tx.waitlistNotice.createMany({
            data: noticeIds.map((entryId) => ({
              orgId: vacancy.orgId,
              entryId,
              vacancyId: vacancy.id,
              sentAt: now,
            })),
            skipDuplicates: true,
          });
        }
        skippedCooldown = skippedIds.length;

        await this.audit.record(
          {
            action: 'waitlist.notify',
            entity: 'vacancy',
            entityId: vacancy.id,
            orgId: vacancy.orgId,
            after: {
              vacancyId: vacancy.id,
              sent: toSend.length,
              skippedCooldown,
            },
          },
          tx,
        );
      }),
    );

    if (toSend.length > 0) {
      const vacancyTarget = `https://${vacancy.siteSlug}.${this.env.SITE_DOMAIN}/rent/${vacancy.id}?src=waitlist`;
      const vacancyShortLink = await this.shortLinks.shortenOrKeep(vacancyTarget, {
        kind: 'vacancy',
        orgId: vacancy.orgId,
        days: WAITLIST_TTL_DAYS,
      });

      for (const recipient of toSend) {
        try {
          const stopUrl = waitlistStopUrl(this.env.APP_URL, recipient.token);
          const stopShortLink = await this.shortLinks.shortenOrKeep(stopUrl, {
            kind: 'waitlist',
            orgId: vacancy.orgId,
            days: WAITLIST_TTL_DAYS,
          });
          const text = waitlistMatchSmsText({
            businessName: vacancy.businessName,
            vacancyTitle: vacancy.title,
            rentAmount: vacancy.rentAmount,
            vacancyShortLink,
            stopShortLink,
          });
          await this.notifications.sendSms(
            { kind: 'org', orgId: vacancy.orgId, type: 'waitlist_match' },
            recipient.phone,
            text,
          );
        } catch (err) {
          this.log.warn(
            { err: err instanceof Error ? err.message : 'unknown', vacancyId: vacancy.id },
            'Waitlist match SMS failed',
          );
        }
      }
    }

    return { sent: toSend.length, skippedCooldown };
  }
}

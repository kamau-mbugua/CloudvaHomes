import { Inject, Injectable } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { type PaginationQueryDto, pageMeta, toSkipTake } from '../../common/http/pagination.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { orgContext } from '../auth/decorators.js';
import { normalizePhone } from '../auth/identifiers.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { UploadsService } from '../files/uploads.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../notifications/short-links.service.js';
import { propertyScope } from '../portfolio/property-scope.js';
import type {
  CreateWalkInDto,
  DecideWalkInDto,
  GateEntryDto,
  ListWalkInsQueryDto,
} from './gate.dto.js';
import { formatStaffVisitorPhone, normalizePlate } from './gate.rules.js';
import { isCurrentResident, nairobiDayBounds } from './gate.service.js';
import { readGateSettings } from './gate-settings.js';
import {
  canGuardDecide,
  isResidentAnswerOpen,
  isWalkInClosed,
  MAX_PENDING_WALK_INS_PER_UNIT,
  MAX_WALK_IN_REASON_LENGTH,
  MAX_WALK_IN_RESIDENTS,
  secondsUntilGuardCanDecide,
  WALK_IN_ANSWER_WINDOW_MS,
  walkInDecisionChannel,
  walkInSmsText,
  walkInStatusLabel,
  walkInTokenContext,
} from './walk-in.rules.js';

const WALK_IN_INCLUDE = {
  property: { select: { id: true, code: true, name: true, visitorPassesEnabled: true } },
  unit: { select: { id: true, number: true } },
  recordedBy: { select: { id: true, firstName: true, lastName: true } },
  decidedByTenant: { select: { id: true, firstName: true, lastName: true } },
  decidedByUser: { select: { id: true, firstName: true, lastName: true } },
  _count: { select: { notices: true } },
} satisfies Prisma.WalkInInclude;

type WalkInRow = Prisma.WalkInGetPayload<{ include: typeof WALK_IN_INCLUDE }>;

@Injectable()
export class WalkInsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    private readonly shortLinks: ShortLinksService,
    private readonly uploads: UploadsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private answerUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/a/${token}`;
  }

  private async shortAnswerUrl(orgId: string, token: string): Promise<string> {
    const full = this.answerUrl(token);
    try {
      return await this.shortLinks.shorten(full, { kind: 'walk_in', orgId, days: 2 });
    } catch {
      return full;
    }
  }

  private async requireGateProperty(propertyId: string) {
    const property = await this.db.property.findFirst({
      where: { AND: [{ id: propertyId }, propertyScope()] },
      select: { id: true, name: true, visitorPassesEnabled: true },
    });
    if (!property || !property.visitorPassesEnabled) {
      throw AppError.notFound('Property');
    }
    return property;
  }

  private async getGateSettings(orgId: string) {
    const org = await withoutOrgScope(() =>
      this.db.organization.findUnique({ where: { id: orgId }, select: { settings: true } }),
    );
    return readGateSettings(org?.settings);
  }

  private async getGuardWaitMinutes(orgId: string): Promise<number> {
    return (await this.getGateSettings(orgId)).walkInGuardWaitMinutes;
  }

  private toGateView(row: WalkInRow, now: Date, waitMinutes: number) {
    const noticeCount = row._count.notices;
    const secondsLeft = secondsUntilGuardCanDecide(
      { status: row.status, askedAt: row.askedAt, noticeCount },
      now,
      waitMinutes,
    );
    const decidedBy =
      row.status === 'PENDING'
        ? null
        : row.status === 'GUARD_ADMITTED' || row.status === 'GUARD_REFUSED'
          ? 'Guard'
          : (row.decidedByTenant?.firstName ?? 'Resident');
    return {
      id: row.id,
      propertyId: row.propertyId,
      unit: row.unit,
      visitorName: row.visitorName,
      plate: row.plate,
      reason: row.reason,
      status: row.status,
      statusLabel: walkInStatusLabel({
        status: row.status,
        askedAt: row.askedAt,
        decidedByFirstName: row.decidedByTenant?.firstName,
        now,
      }),
      decidedBy,
      decidedAt: row.decidedAt,
      askedAt: row.askedAt,
      entryEventId: row.entryEventId,
      noticesSent: noticeCount,
      secondsUntilGuardCanDecide: secondsLeft,
      canGuardDecide: canGuardDecide(
        { status: row.status, askedAt: row.askedAt, noticeCount },
        now,
        waitMinutes,
      ),
      canEnter:
        (row.status === 'APPROVED' || row.status === 'GUARD_ADMITTED') && row.entryEventId === null,
      hasPhoto: Boolean(row.photoUploadId),
      photoUploadId: row.photoUploadId,
      createdAt: row.createdAt,
    };
  }

  private toResidentView(row: WalkInRow, now = new Date()) {
    const closed = isWalkInClosed(row.status, row.askedAt, now);
    const canAnswer = isResidentAnswerOpen(row.status, row.askedAt, now);
    return {
      id: row.id,
      property: { id: row.property.id, name: row.property.name },
      unit: row.unit,
      visitorName: row.visitorName,
      visitorPhone: row.visitorPhone,
      plate: row.plate,
      reason: row.reason,
      status: row.status,
      closed,
      canAnswer,
      hasPhoto: canAnswer && Boolean(row.photoUploadId),
      statusLabel: walkInStatusLabel({
        status: row.status,
        askedAt: row.askedAt,
        decidedByFirstName: row.decidedByTenant?.firstName,
        now,
      }),
      decidedAt: row.decidedAt,
      askedAt: row.askedAt,
      createdAt: row.createdAt,
    };
  }

  private toStaffView(row: WalkInRow, now = new Date()) {
    const permissions = orgContext().permissions;
    const channel = walkInDecisionChannel(row);
    const decidedByName = row.decidedByTenant
      ? `${row.decidedByTenant.firstName} ${row.decidedByTenant.lastName}`.trim()
      : row.decidedByUser
        ? `${row.decidedByUser.firstName} ${row.decidedByUser.lastName}`.trim()
        : null;
    return {
      id: row.id,
      property: { id: row.property.id, code: row.property.code, name: row.property.name },
      unit: row.unit,
      visitorName: row.visitorName,
      visitorPhone: formatStaffVisitorPhone(row.visitorPhone, permissions),
      plate: row.plate,
      reason: row.reason,
      status: row.status,
      closed: isWalkInClosed(row.status, row.askedAt, now),
      statusLabel: walkInStatusLabel({
        status: row.status,
        askedAt: row.askedAt,
        decidedByFirstName: row.decidedByTenant?.firstName,
        now,
      }),
      decisionChannel: channel,
      decidedByName,
      decidedAt: row.decidedAt,
      askedAt: row.askedAt,
      entryEventId: row.entryEventId,
      hasPhoto: Boolean(row.photoUploadId),
      photoUploadId: row.photoUploadId,
      recordedBy: {
        id: row.recordedBy.id,
        name: `${row.recordedBy.firstName} ${row.recordedBy.lastName}`.trim(),
      },
      createdAt: row.createdAt,
    };
  }

  // ── B. Guard: units list & recording a walk-in ──

  async listGateUnits(propertyId: string) {
    await this.requireGateProperty(propertyId);
    const units = await this.db.unit.findMany({
      where: { propertyId, status: 'ACTIVE' },
      select: {
        id: true,
        number: true,
        tenancies: {
          where: {
            kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
            status: { in: ['ACTIVE', 'NOTICE'] },
          },
          select: { id: true },
          take: 1,
        },
      },
      orderBy: [{ number: 'asc' }],
    });

    // No resident names or phones ever leave this route.
    return units.map((u) => ({
      id: u.id,
      number: u.number,
      hasResidents: u.tenancies.length > 0,
    }));
  }

  async create(dto: CreateWalkInDto) {
    const ctx = orgContext();
    const property = await this.requireGateProperty(dto.propertyId);

    const visitorName = dto.visitorName.trim();
    if (visitorName.length < 2 || visitorName.length > 80) {
      throw AppError.fieldInvalid('visitorName', 'Visitor name must be 2–80 characters');
    }

    let visitorPhone: string | null = null;
    if (dto.visitorPhone !== undefined && dto.visitorPhone !== null && dto.visitorPhone.trim()) {
      const normalized = normalizePhone(dto.visitorPhone);
      if (!normalized) {
        throw AppError.fieldInvalid('visitorPhone', 'Enter a valid Kenyan phone number');
      }
      visitorPhone = normalized;
    }

    const plateCheck = normalizePlate(dto.plate);
    if (!plateCheck.ok) {
      throw AppError.fieldInvalid('plate', plateCheck.message);
    }

    let reason: string | null = null;
    if (dto.reason !== undefined && dto.reason !== null) {
      const trimmed = dto.reason.trim();
      if (trimmed.length > MAX_WALK_IN_REASON_LENGTH) {
        throw AppError.fieldInvalid(
          'reason',
          `Reason must be at most ${MAX_WALK_IN_REASON_LENGTH} characters`,
        );
      }
      reason = trimmed || null;
    }

    const photoUploadId = dto.photoUploadId ?? null;
    if (photoUploadId) {
      const gateSettings = await this.getGateSettings(ctx.orgId);
      if (!gateSettings.visitorPhotos) {
        throw AppError.conflict(
          'Visitor photos are switched off for this organisation.',
          'VISITOR_PHOTOS_OFF',
        );
      }
    }

    const unit = await this.db.unit.findFirst({
      where: { id: dto.unitId, propertyId: property.id },
      select: { id: true, number: true },
    });
    if (!unit) {
      throw AppError.fieldInvalid('unitId', 'Unit does not belong to this property');
    }

    // Per-guard per-property rate limit: 20 walk-ins per 10 minutes
    await this.rateLimit.hit({
      key: `gate:walkin:${ctx.userId}:${property.id}`,
      limit: 20,
      windowSeconds: 600,
    });

    const now = new Date();
    const thirtyMinAgo = new Date(now.getTime() - WALK_IN_ANSWER_WINDOW_MS);

    // Lock the unit row before counting recent PENDING walk-ins and creating (Plan review #1 & #2).
    const { walkIn, noticesToSend } = await this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "units" WHERE "id" = ${unit.id}::uuid AND "orgId" = ${ctx.orgId}::uuid FOR UPDATE`;
      if (locked.length === 0) {
        throw AppError.fieldInvalid('unitId', 'Unit does not belong to this property');
      }

      const pendingCount = await tx.walkIn.count({
        where: {
          unitId: unit.id,
          status: 'PENDING',
          askedAt: { gte: thirtyMinAgo },
        },
      });
      if (pendingCount >= MAX_PENDING_WALK_INS_PER_UNIT) {
        throw AppError.conflict(
          'This unit already has 3 pending walk-in requests. Wait for an answer first.',
          'TOO_MANY_PENDING',
        );
      }

      const tenancies = await tx.tenancy.findMany({
        where: {
          unitId: unit.id,
          kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
          status: { in: ['ACTIVE', 'NOTICE'] },
        },
        select: {
          tenant: { select: { id: true, firstName: true, phone: true, userId: true } },
        },
        orderBy: [{ createdAt: 'asc' }],
      });

      const seen = new Set<string>();
      const residents: { id: string; firstName: string; phone: string; userId: string | null }[] =
        [];
      for (const t of tenancies) {
        if (!seen.has(t.tenant.id)) {
          seen.add(t.tenant.id);
          residents.push(t.tenant);
          if (residents.length >= MAX_WALK_IN_RESIDENTS) break;
        }
      }

      if (photoUploadId) {
        await this.uploads.attach(tx, photoUploadId, 'WALK_IN_PHOTO', 'photoUploadId');
      }

      const created = await tx.walkIn.create({
        data: {
          orgId: ctx.orgId,
          propertyId: property.id,
          unitId: unit.id,
          recordedById: ctx.userId,
          visitorName,
          visitorPhone,
          plate: plateCheck.plate,
          reason,
          photoUploadId,
          status: 'PENDING',
          askedAt: now,
        },
      });

      const notices: {
        noticeId: string;
        tenantId: string;
        phone: string;
        userId: string | null;
        token: string;
      }[] = [];

      for (const r of residents) {
        const token = randomToken();
        const tokenHash = sha256(token);
        const tokenEnc = this.cipher.encrypt(token, walkInTokenContext(ctx.orgId));
        const notice = await tx.walkInNotice.create({
          data: {
            orgId: ctx.orgId,
            walkInId: created.id,
            tenantId: r.id,
            tokenHash,
            tokenEnc,
          },
        });
        notices.push({
          noticeId: notice.id,
          tenantId: r.id,
          phone: r.phone,
          userId: r.userId,
          token,
        });
      }

      await this.audit.record(
        {
          action: 'walk_in.create',
          entity: 'walk_in',
          entityId: created.id,
          after: {
            propertyId: property.id,
            unitId: unit.id,
            plate: plateCheck.plate,
            noticesCount: notices.length,
          },
        },
        tx,
      );

      const full = await tx.walkIn.findUniqueOrThrow({
        where: { id: created.id },
        include: WALK_IN_INCLUDE,
      });
      return { walkIn: full, noticesToSend: notices };
    });

    // Post-commit notifications (in-app/push + SMS with per-resident short answer link)
    if (noticesToSend.length > 0) {
      const org = await withoutOrgScope(() =>
        this.db.organization.findUniqueOrThrow({
          where: { id: ctx.orgId },
          select: { name: true },
        }),
      );

      for (const n of noticesToSend) {
        if (n.userId) {
          await this.notifications.notifyUser({
            userId: n.userId,
            orgId: ctx.orgId,
            tenantId: n.tenantId,
            kind: 'WALK_IN_AT_GATE',
            title: 'Visitor at the gate',
            body: `${visitorName} is at the gate for Unit ${unit.number}. Let them in?`,
            actionUrl: '/tenant/visitors',
          });
        }
        try {
          const link = await this.shortAnswerUrl(ctx.orgId, n.token);
          const text = walkInSmsText({
            organizationName: org.name,
            visitorName,
            propertyName: property.name,
            unitNumber: unit.number,
            link,
          });
          await this.notifications.sendWalkInNotice(ctx.orgId, n.phone, text);
          await this.db.walkInNotice.update({
            where: { id: n.noticeId },
            data: { smsSent: true },
          });
        } catch {
          // Failed SMS doesn't undo the walk-in; smsSent remains false.
        }
      }
    }

    const waitMinutes = await this.getGuardWaitMinutes(ctx.orgId);
    return this.toGateView(walkIn, now, waitMinutes);
  }

  // ── C. Residents answer (portal + public SMS link) ──

  async listForResident(tenantId: string, q: PaginationQueryDto) {
    // Only walk-ins for units where the resident currently lives (Plan review #5), and only
    // from the Nairobi day their tenancy started, so a new resident never sees the visitors
    // of whoever lived there before.
    const liveTenancies = await this.db.tenancy.findMany({
      where: {
        tenantId,
        kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      select: { unitId: true, startDate: true },
    });
    if (liveTenancies.length === 0) {
      return { data: [], meta: pageMeta(0, q) };
    }

    const where: Prisma.WalkInWhereInput = {
      OR: liveTenancies.map((t) => ({
        unitId: t.unitId,
        createdAt: { gte: nairobiDayBounds(formatDateOnly(t.startDate)).start },
      })),
    };
    const [rows, total] = await Promise.all([
      this.db.walkIn.findMany({
        where,
        include: WALK_IN_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.walkIn.count({ where }),
    ]);

    const now = new Date();
    return {
      data: rows.map((r) => this.toResidentView(r, now)),
      meta: pageMeta(total, q),
    };
  }

  async answerForResident(tenantId: string, walkInId: string, approve: boolean) {
    const ctx = orgContext();
    const walkIn = await this.db.walkIn.findFirst({
      where: { id: walkInId },
      include: WALK_IN_INCLUDE,
    });
    if (!walkIn) throw AppError.notFound('Walk-in');

    if (!(await isCurrentResident(this.db, tenantId, walkIn.unitId))) {
      throw AppError.notFound('Walk-in');
    }

    const updated = await this.applyResidentAnswer({
      orgId: walkIn.orgId,
      walkInId: walkIn.id,
      tenantId,
      userId: ctx.userId,
      approve,
    });
    return this.toResidentView(updated);
  }

  async getResidentWalkInPhoto(tenantId: string, walkInId: string) {
    const walkIn = await this.db.walkIn.findFirst({
      where: { id: walkInId },
      select: {
        id: true,
        orgId: true,
        unitId: true,
        status: true,
        askedAt: true,
        photoUploadId: true,
      },
    });
    if (!walkIn || !walkIn.photoUploadId) throw AppError.notFound('Photo');
    if (!(await isCurrentResident(this.db, tenantId, walkIn.unitId))) {
      throw AppError.notFound('Photo');
    }
    if (!isResidentAnswerOpen(walkIn.status, walkIn.askedAt, new Date())) {
      throw AppError.notFound('Photo');
    }
    return this.uploads.walkInPhotoContent(walkIn.orgId, walkIn.photoUploadId);
  }

  private async lookupPublicNotice(token: string) {
    const clean = token?.trim() ?? '';
    const hash = sha256(clean);
    const ip = rateKeyFor(currentContext()?.ip ?? 'unknown');

    await this.rateLimit.hit(
      { key: `walkin-link:ip:${ip}`, limit: 120, windowSeconds: 900 },
      { key: `walkin-link:token:${hash}`, limit: 60, windowSeconds: 900 },
    );

    if (clean.length < 16 || clean.length > 128) {
      throw AppError.notFound('Walk-in request');
    }

    return withoutOrgScope(async () => {
      const notice = await this.db.walkInNotice.findUnique({
        where: { tokenHash: hash },
        include: {
          walkIn: { include: WALK_IN_INCLUDE },
        },
      });
      if (!notice) throw AppError.notFound('Walk-in request');

      // Plan review #5 & G.2: if this resident has since moved out, GET and POST return 404.
      if (!(await isCurrentResident(this.db, notice.tenantId, notice.walkIn.unitId))) {
        throw AppError.notFound('Walk-in request');
      }
      return notice;
    });
  }

  private toPublicView(row: WalkInRow, now = new Date()) {
    const closed = isWalkInClosed(row.status, row.askedAt, now);
    const canAnswer = isResidentAnswerOpen(row.status, row.askedAt, now);
    // Never includes visitorPhone or photoUploadId.
    return {
      id: row.id,
      propertyName: row.property.name,
      unitNumber: row.unit.number,
      visitorName: row.visitorName,
      plate: row.plate,
      reason: row.reason,
      status: row.status,
      closed,
      canAnswer,
      hasPhoto: canAnswer && Boolean(row.photoUploadId),
      statusLabel: walkInStatusLabel({
        status: row.status,
        askedAt: row.askedAt,
        decidedByFirstName: row.decidedByTenant?.firstName,
        now,
      }),
      decidedAt: row.decidedAt,
      askedAt: row.askedAt,
    };
  }

  async getPublicWalkIn(token: string) {
    const notice = await this.lookupPublicNotice(token);
    return this.toPublicView(notice.walkIn);
  }

  async getPublicWalkInPhoto(token: string) {
    const notice = await this.lookupPublicNotice(token);
    const walkIn = notice.walkIn;
    if (!walkIn.photoUploadId || !isResidentAnswerOpen(walkIn.status, walkIn.askedAt, new Date())) {
      throw AppError.notFound('Photo');
    }
    return this.uploads.walkInPhotoContent(walkIn.orgId, walkIn.photoUploadId);
  }

  async answerPublicWalkIn(token: string, approve: boolean) {
    const notice = await this.lookupPublicNotice(token);
    const updated = await withoutOrgScope(() =>
      this.applyResidentAnswer({
        orgId: notice.orgId,
        walkInId: notice.walkInId,
        tenantId: notice.tenantId,
        userId: null,
        approve,
      }),
    );
    return this.toPublicView(updated);
  }

  private async applyResidentAnswer(input: {
    orgId: string;
    walkInId: string;
    tenantId: string;
    userId: string | null;
    approve: boolean;
  }): Promise<WalkInRow> {
    const now = new Date();
    const thirtyMinAgo = new Date(now.getTime() - WALK_IN_ANSWER_WINDOW_MS);
    const nextStatus = input.approve ? 'APPROVED' : 'REJECTED';

    return this.db.$transaction(async (tx) => {
      const { count } = await tx.walkIn.updateMany({
        where: {
          id: input.walkInId,
          status: 'PENDING',
          askedAt: { gte: thirtyMinAgo },
        },
        data: {
          status: nextStatus,
          decidedByTenantId: input.tenantId,
          decidedByUserId: input.userId,
          decidedAt: now,
        },
      });

      if (count === 0) {
        const fresh = await tx.walkIn.findUnique({
          where: { id: input.walkInId },
          include: WALK_IN_INCLUDE,
        });
        if (!fresh) throw AppError.notFound('Walk-in');
        if (fresh.status !== 'PENDING') {
          const label = walkInStatusLabel({
            status: fresh.status,
            askedAt: fresh.askedAt,
            decidedByFirstName: fresh.decidedByTenant?.firstName,
            now,
          });
          throw AppError.conflict(`Already decided (${label}).`, fresh.status);
        }
        throw AppError.conflict('This request has closed.', 'WALK_IN_CLOSED');
      }

      await this.audit.record(
        {
          action: 'walk_in.answer',
          entity: 'walk_in',
          entityId: input.walkInId,
          orgId: input.orgId,
          actorId: input.userId,
          before: { status: 'PENDING' },
          after: {
            status: nextStatus,
            decidedByTenantId: input.tenantId,
            channel: input.userId ? 'PORTAL' : 'SMS_LINK',
          },
        },
        tx,
      );

      return tx.walkIn.findUniqueOrThrow({
        where: { id: input.walkInId },
        include: WALK_IN_INCLUDE,
      });
    });
  }

  // ── D. Guard: list today's walk-ins, decide, and record entry ──

  async listForGate(propertyId: string) {
    const ctx = orgContext();
    await this.requireGateProperty(propertyId);
    const { start, end } = nairobiDayBounds(todayInNairobi());
    const [rows, gateSettings] = await Promise.all([
      this.db.walkIn.findMany({
        where: {
          propertyId,
          createdAt: { gte: start, lt: end },
          entryEventId: null,
          status: { in: ['PENDING', 'APPROVED', 'GUARD_ADMITTED'] },
        },
        include: WALK_IN_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        take: 200,
      }),
      this.getGateSettings(ctx.orgId),
    ]);
    const now = new Date();
    return {
      data: rows.map((r) => this.toGateView(r, now, gateSettings.walkInGuardWaitMinutes)),
      meta: {
        visitorPhotos: gateSettings.visitorPhotos,
        visitorPhotoDays: gateSettings.visitorPhotoDays,
      },
    };
  }

  async guardDecide(walkInId: string, dto: DecideWalkInDto) {
    const ctx = orgContext();
    const walkIn = await this.db.walkIn.findFirst({
      where: { id: walkInId, property: propertyScope() },
      include: WALK_IN_INCLUDE,
    });
    if (!walkIn || !walkIn.property.visitorPassesEnabled) {
      throw AppError.notFound('Walk-in');
    }

    const waitMinutes = await this.getGuardWaitMinutes(ctx.orgId);
    const now = new Date();
    const waitCutoff = new Date(now.getTime() - waitMinutes * 60 * 1000);
    // Plan review #3: "empty unit" is settled once at create time (0 WalkInNotice rows).
    const noNotices = walkIn._count.notices === 0;
    const nextStatus = dto.admit ? 'GUARD_ADMITTED' : 'GUARD_REFUSED';

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.walkIn.updateMany({
        where: {
          id: walkInId,
          status: 'PENDING',
          ...(noNotices ? {} : { askedAt: { lte: waitCutoff } }),
        },
        data: {
          status: nextStatus,
          decidedByUserId: ctx.userId,
          decidedByTenantId: null,
          decidedAt: now,
        },
      });

      if (count === 0) {
        const fresh = await tx.walkIn.findUnique({
          where: { id: walkInId },
          include: WALK_IN_INCLUDE,
        });
        if (!fresh) throw AppError.notFound('Walk-in');
        if (fresh.status !== 'PENDING') {
          throw AppError.conflict('This walk-in has already been decided.', fresh.status);
        }
        throw AppError.conflict(
          `Wait ${waitMinutes} ${waitMinutes === 1 ? 'minute' : 'minutes'} for the resident to answer before deciding.`,
          'TOO_EARLY',
        );
      }

      await this.audit.record(
        {
          action: 'walk_in.decide',
          entity: 'walk_in',
          entityId: walkInId,
          before: { status: 'PENDING' },
          after: { status: nextStatus, decidedByUserId: ctx.userId },
        },
        tx,
      );

      return tx.walkIn.findUniqueOrThrow({
        where: { id: walkInId },
        include: WALK_IN_INCLUDE,
      });
    });

    // Notify current residents in-app (no SMS) of the guard's decision
    const tenancies = await this.db.tenancy.findMany({
      where: {
        unitId: walkIn.unitId,
        kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      select: { tenant: { select: { id: true, userId: true } } },
    });
    const notified = new Set<string>();
    const actionWord = dto.admit ? 'let in' : 'turned away';
    for (const t of tenancies) {
      if (t.tenant.userId && !notified.has(t.tenant.userId)) {
        notified.add(t.tenant.userId);
        await this.notifications.notifyUser({
          userId: t.tenant.userId,
          orgId: ctx.orgId,
          tenantId: t.tenant.id,
          kind: 'WALK_IN_DECIDED',
          title: 'Gate update',
          body: `The guard ${actionWord} ${walkIn.visitorName} at ${walkIn.property.name} (Unit ${walkIn.unit.number}).`,
          actionUrl: '/tenant/visitors',
        });
      }
    }

    return this.toGateView(updated, now, waitMinutes);
  }

  async recordEntry(walkInId: string, dto: GateEntryDto) {
    const ctx = orgContext();
    const plateCheck = normalizePlate(dto.plate);
    if (!plateCheck.ok) {
      throw AppError.fieldInvalid('plate', plateCheck.message);
    }

    const walkIn = await this.db.walkIn.findFirst({
      where: { id: walkInId, property: propertyScope() },
      include: WALK_IN_INCLUDE,
    });
    if (!walkIn || !walkIn.property.visitorPassesEnabled) {
      throw AppError.notFound('Walk-in');
    }

    const now = new Date();
    const { start: dayStart, end: dayEnd } = nairobiDayBounds(todayInNairobi());
    const finalPlate = dto.plate !== undefined ? plateCheck.plate : walkIn.plate;

    const event = await this.db.$transaction(async (tx) => {
      const createdEvent = await tx.gateEvent.create({
        data: {
          orgId: ctx.orgId,
          propertyId: walkIn.propertyId,
          visitorPassId: null,
          walkInId: walkIn.id,
          kind: 'ENTRY',
          plate: finalPlate,
          recordedById: ctx.userId,
          at: now,
        },
      });

      // Plan review #4: entry only on the walk-in's own Nairobi day, once (entryEventId IS NULL).
      const { count } = await tx.walkIn.updateMany({
        where: {
          id: walkInId,
          status: { in: ['APPROVED', 'GUARD_ADMITTED'] },
          entryEventId: null,
          createdAt: { gte: dayStart, lt: dayEnd },
        },
        data: {
          entryEventId: createdEvent.id,
          ...(dto.plate !== undefined ? { plate: plateCheck.plate } : {}),
        },
      });

      if (count === 0) {
        // Throwing rolls back createdEvent in the same transaction.
        const fresh = await tx.walkIn.findUnique({ where: { id: walkInId } });
        if (!fresh) throw AppError.notFound('Walk-in');
        if (fresh.entryEventId !== null) {
          throw AppError.conflict('This visitor has already entered.', 'ALREADY_ENTERED');
        }
        if (fresh.status !== 'APPROVED' && fresh.status !== 'GUARD_ADMITTED') {
          throw AppError.conflict('This walk-in is not approved for entry.', fresh.status);
        }
        throw AppError.conflict(
          'This walk-in request is from another day and has closed.',
          'WALK_IN_CLOSED',
        );
      }

      await this.audit.record(
        {
          action: 'gate_event.entry',
          entity: 'gate_event',
          entityId: createdEvent.id,
          after: {
            walkInId: walkIn.id,
            propertyId: walkIn.propertyId,
            plate: finalPlate,
          },
        },
        tx,
      );

      return createdEvent;
    });

    return {
      id: event.id,
      walkInId: walkIn.id,
      propertyId: walkIn.propertyId,
      kind: 'ENTRY' as const,
      plate: event.plate,
      at: event.at,
    };
  }

  // ── E. Staff walk-ins log ──

  async listForStaff(q: ListWalkInsQueryDto) {
    const dateRange = q.date ? nairobiDayBounds(q.date) : null;
    const where: Prisma.WalkInWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(dateRange ? { createdAt: { gte: dateRange.start, lt: dateRange.end } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.db.walkIn.findMany({
        where,
        include: WALK_IN_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.walkIn.count({ where }),
    ]);

    const now = new Date();
    return {
      data: rows.map((r) => this.toStaffView(r, now)),
      meta: pageMeta(total, q),
    };
  }
}

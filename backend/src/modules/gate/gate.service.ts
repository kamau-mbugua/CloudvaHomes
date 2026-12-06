import { Inject, Injectable } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { type PaginationQueryDto, pageMeta, toSkipTake } from '../../common/http/pagination.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { orgContext } from '../auth/decorators.js';
import { normalizePhone } from '../auth/identifiers.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../notifications/short-links.service.js';
import { propertyScope } from '../portfolio/property-scope.js';
import type {
  CreateVisitorPassDto,
  GateCheckDto,
  GateEntryDto,
  ListGateEventsQueryDto,
  ListVisitorPassesQueryDto,
} from './gate.dto.js';
import {
  gateCodeContext,
  gateTokenContext,
  gateVerdict,
  generateGateCode,
  maskVisitorPhone,
  MAX_LIVE_PASSES_PER_UNIT,
  MAX_PASS_RESENDS,
  MAX_RESIDENT_PASSES_PER_DAY,
  normalizePlate,
  parseQrToken,
  passState,
  QR_PREFIX,
  validateMaxEntries,
  validatePassDates,
  visitorPassSmsText,
} from './gate.rules.js';

const PASS_INCLUDE = {
  property: { select: { id: true, code: true, name: true, visitorPassesEnabled: true } },
  unit: { select: { id: true, number: true } },
  tenant: { select: { id: true, firstName: true, lastName: true, userId: true } },
} satisfies Prisma.VisitorPassInclude;

type PassRow = Prisma.VisitorPassGetPayload<{ include: typeof PASS_INCLUDE }>;

/** Start & end UTC timestamps for a YYYY-MM-DD day in Africa/Nairobi (UTC+3). */
export function nairobiDayBounds(day: string): { start: Date; end: Date } {
  const start = new Date(`${day}T00:00:00+03:00`);
  const end = new Date(start.getTime() + 86_400_000);
  return { start, end };
}

/** True when `tenantId` currently holds an ACTIVE or NOTICE occupancy/ownership on `unitId`. */
export async function isCurrentResident(
  client: Db | Tx,
  tenantId: string,
  unitId: string,
): Promise<boolean> {
  const count = await client.tenancy.count({
    where: {
      tenantId,
      unitId,
      kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
      status: { in: ['ACTIVE', 'NOTICE'] },
    },
  });
  return count > 0;
}

@Injectable()
export class GateService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    private readonly shortLinks: ShortLinksService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private passUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/v/${token}`;
  }

  private async shortPassUrl(orgId: string, token: string): Promise<string> {
    const full = this.passUrl(token);
    try {
      return await this.shortLinks.shorten(full, { kind: 'visitor_pass', orgId, days: 45 });
    } catch {
      return full;
    }
  }

  private decryptCode(row: { orgId: string; propertyId: string; codeEnc: Uint8Array }): string {
    return this.cipher.decrypt(row.codeEnc, gateCodeContext(row.orgId, row.propertyId));
  }

  private decryptToken(row: { orgId: string; tokenEnc: Uint8Array }): string {
    return this.cipher.decrypt(row.tokenEnc, gateTokenContext(row.orgId));
  }

  private toResidentView(row: PassRow, today: string) {
    const code = this.decryptCode(row);
    const token = this.decryptToken(row);
    const state = passState(row, today);
    const canManage = row.status === 'ACTIVE' && state !== 'EXPIRED';
    return {
      id: row.id,
      property: { id: row.property.id, name: row.property.name },
      unit: row.unit,
      visitorName: row.visitorName,
      visitorPhone: row.visitorPhone,
      validFrom: formatDateOnly(row.validFrom),
      validTo: formatDateOnly(row.validTo),
      maxEntries: row.maxEntries,
      entriesUsed: row.entriesUsed,
      entriesLeft: Math.max(0, row.maxEntries - row.entriesUsed),
      resendCount: row.resendCount,
      status: row.status,
      state,
      code,
      passUrl: this.passUrl(token),
      canCancel: canManage,
      canResend: canManage && row.resendCount < MAX_PASS_RESENDS,
      cancelledAt: row.cancelledAt,
      createdAt: row.createdAt,
    };
  }

  private toStaffView(row: PassRow, today: string) {
    const state = passState(row, today);
    return {
      id: row.id,
      property: { id: row.property.id, code: row.property.code, name: row.property.name },
      unit: row.unit,
      resident: {
        id: row.tenant.id,
        name: `${row.tenant.firstName} ${row.tenant.lastName}`.trim(),
      },
      visitorName: row.visitorName,
      visitorPhone: row.visitorPhone,
      validFrom: formatDateOnly(row.validFrom),
      validTo: formatDateOnly(row.validTo),
      maxEntries: row.maxEntries,
      entriesUsed: row.entriesUsed,
      entriesLeft: Math.max(0, row.maxEntries - row.entriesUsed),
      status: row.status,
      state,
      canCancel: row.status === 'ACTIVE' && state !== 'EXPIRED',
      cancelledAt: row.cancelledAt,
      createdAt: row.createdAt,
    };
  }

  // ── B. Resident operations (called inside TenantPortalService.as()) ──

  async listForResident(tenantId: string, q: PaginationQueryDto) {
    const today = todayInNairobi();
    const where: Prisma.VisitorPassWhereInput = { tenantId };
    const [rows, total] = await Promise.all([
      this.db.visitorPass.findMany({
        where,
        include: PASS_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.visitorPass.count({ where }),
    ]);
    return {
      data: rows.map((r) => this.toResidentView(r, today)),
      meta: pageMeta(total, q),
    };
  }

  async createForResident(tenantId: string, dto: CreateVisitorPassDto) {
    const ctx = orgContext();
    const today = todayInNairobi();

    const dateErr = validatePassDates(dto.validFrom, dto.validTo, today);
    if (dateErr) throw AppError.fieldInvalid(dateErr.field, dateErr.message);

    const maxEntries = dto.maxEntries ?? 1;
    const entriesErr = validateMaxEntries(maxEntries);
    if (entriesErr) throw AppError.fieldInvalid(entriesErr.field, entriesErr.message);

    const visitorPhone = normalizePhone(dto.visitorPhone);
    if (!visitorPhone) {
      throw AppError.fieldInvalid('visitorPhone', 'Enter a valid Kenyan phone number');
    }

    const visitorName = dto.visitorName.trim();
    if (visitorName.length < 2 || visitorName.length > 80) {
      throw AppError.fieldInvalid('visitorName', 'Visitor name must be 2–80 characters');
    }

    // Resolve resident's live tenancies (OCCUPANCY or OWNERSHIP, ACTIVE or NOTICE)
    const tenancies = await this.db.tenancy.findMany({
      where: {
        tenantId,
        kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      select: {
        unitId: true,
        unit: {
          select: {
            id: true,
            number: true,
            property: {
              select: { id: true, name: true, visitorPassesEnabled: true },
            },
          },
        },
      },
    });

    const byUnit = new Map(tenancies.map((t) => [t.unitId, t.unit]));
    const units = [...byUnit.values()];
    if (units.length === 0) {
      throw AppError.notFound('Unit');
    }

    let chosenUnit: (typeof units)[number] | undefined;
    if (dto.unitId) {
      chosenUnit = byUnit.get(dto.unitId);
      if (!chosenUnit) throw AppError.notFound('Unit');
    } else if (units.length === 1) {
      chosenUnit = units[0];
    } else {
      throw AppError.fieldInvalid('unitId', 'Select which unit this visitor is coming to');
    }

    if (!chosenUnit.property.visitorPassesEnabled) {
      throw AppError.conflict(
        'Visitor passes are not switched on for this property.',
        'VISITOR_PASSES_OFF',
      );
    }

    // Limits: 10 new passes per resident per Nairobi day (429), 30 live passes per unit (422)
    const { start: dayStart, end: dayEnd } = nairobiDayBounds(today);
    const [todayCount, liveUnitCount] = await Promise.all([
      this.db.visitorPass.count({
        where: { tenantId, createdAt: { gte: dayStart, lt: dayEnd } },
      }),
      this.db.visitorPass.count({
        where: {
          unitId: chosenUnit.id,
          status: 'ACTIVE',
          validTo: { gte: parseDateOnly(today) },
        },
      }),
    ]);

    if (todayCount >= MAX_RESIDENT_PASSES_PER_DAY) {
      const retryAfter = Math.max(1, Math.ceil((dayEnd.getTime() - Date.now()) / 1000));
      throw AppError.rateLimited(retryAfter);
    }

    // Refine live count by excluding used-up passes
    if (liveUnitCount >= MAX_LIVE_PASSES_PER_UNIT) {
      const activeUnitPasses = await this.db.visitorPass.findMany({
        where: {
          unitId: chosenUnit.id,
          status: 'ACTIVE',
          validTo: { gte: parseDateOnly(today) },
        },
        select: { entriesUsed: true, maxEntries: true },
      });
      const stillLive = activeUnitPasses.filter((p) => p.entriesUsed < p.maxEntries).length;
      if (stillLive >= MAX_LIVE_PASSES_PER_UNIT) {
        throw new AppError(
          422,
          'PASS_LIMIT_REACHED',
          `A unit can have at most ${MAX_LIVE_PASSES_PER_UNIT} active visitor passes at a time.`,
        );
      }
    }

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, gateTokenContext(ctx.orgId));

    let created: PassRow | null = null;
    let code = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      code = generateGateCode();
      const codeCtx = gateCodeContext(ctx.orgId, chosenUnit.property.id);
      const codeHash = this.cipher.blindIndex(code, codeCtx);
      const codeEnc = this.cipher.encrypt(code, codeCtx);

      try {
        created = await this.db.$transaction(async (tx) => {
          const row = await tx.visitorPass.create({
            data: {
              orgId: ctx.orgId,
              propertyId: chosenUnit.property.id,
              unitId: chosenUnit.id,
              tenantId,
              createdById: ctx.userId,
              visitorName,
              visitorPhone,
              validFrom: parseDateOnly(dto.validFrom),
              validTo: parseDateOnly(dto.validTo),
              maxEntries,
              codeHash,
              codeEnc,
              tokenHash,
              tokenEnc,
            },
            include: PASS_INCLUDE,
          });
          await this.audit.record(
            {
              action: 'visitor_pass.create',
              entity: 'visitor_pass',
              entityId: row.id,
              after: {
                propertyId: row.propertyId,
                unitId: row.unitId,
                tenantId: row.tenantId,
                validFrom: dto.validFrom,
                validTo: dto.validTo,
                maxEntries: row.maxEntries,
              },
            },
            tx,
          );
          return row;
        });
        break;
      } catch (e) {
        if (violatesUnique(e, 'codeHash') || violatesUnique(e, 'propertyId')) {
          continue;
        }
        throw e;
      }
    }

    if (!created) {
      throw AppError.conflict(
        'Could not generate a unique gate code. Please try again.',
        'CODE_COLLISION',
      );
    }

    const smsSent = await this.sendPassSmsSafely(created, code, token);
    return { ...this.toResidentView(created, today), smsSent };
  }

  async cancelForResident(tenantId: string, passId: string) {
    const ctx = orgContext();
    const today = todayInNairobi();
    const row = await this.db.visitorPass.findFirst({
      where: { id: passId, tenantId },
      include: PASS_INCLUDE,
    });
    if (!row) throw AppError.notFound('Visitor pass');

    const state = passState(row, today);
    if (row.status !== 'ACTIVE' || state === 'EXPIRED') {
      throw AppError.conflict('This pass can no longer be cancelled.', state);
    }

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.visitorPass.updateMany({
        where: { id: passId, tenantId, status: 'ACTIVE' },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: ctx.userId },
      });
      if (!count) throw AppError.conflict('This pass is already cancelled.', 'CANCELLED');

      await this.audit.record(
        {
          action: 'visitor_pass.cancel',
          entity: 'visitor_pass',
          entityId: passId,
          before: { status: 'ACTIVE' },
          after: { status: 'CANCELLED' },
        },
        tx,
      );
      return tx.visitorPass.findUniqueOrThrow({ where: { id: passId }, include: PASS_INCLUDE });
    });

    return this.toResidentView(updated, today);
  }

  async resendForResident(tenantId: string, passId: string) {
    const today = todayInNairobi();
    const row = await this.db.visitorPass.findFirst({
      where: { id: passId, tenantId },
      include: PASS_INCLUDE,
    });
    if (!row) throw AppError.notFound('Visitor pass');

    const state = passState(row, today);
    if (row.status !== 'ACTIVE' || state === 'EXPIRED') {
      throw AppError.conflict('This pass is no longer active.', state);
    }

    if (!(await isCurrentResident(this.db, row.tenantId, row.unitId))) {
      throw AppError.conflict(
        'The resident who made this pass no longer lives here.',
        'RESIDENT_LEFT',
      );
    }

    const { count } = await this.db.visitorPass.updateMany({
      where: { id: passId, tenantId, status: 'ACTIVE', resendCount: { lt: MAX_PASS_RESENDS } },
      data: { resendCount: { increment: 1 } },
    });
    if (!count) {
      throw new AppError(
        429,
        'RESEND_LIMIT',
        `A visitor pass can be resent at most ${MAX_PASS_RESENDS} times.`,
      );
    }

    const code = this.decryptCode(row);
    const token = this.decryptToken(row);
    const smsSent = await this.sendPassSmsSafely(row, code, token);
    const updated = await this.db.visitorPass.findUniqueOrThrow({
      where: { id: passId },
      include: PASS_INCLUDE,
    });
    return { ...this.toResidentView(updated, today), smsSent };
  }

  private async sendPassSmsSafely(row: PassRow, code: string, token: string): Promise<boolean> {
    try {
      const org = await withoutOrgScope(() =>
        this.db.organization.findUniqueOrThrow({
          where: { id: row.orgId },
          select: { name: true },
        }),
      );
      const link = await this.shortPassUrl(row.orgId, token);
      const text = visitorPassSmsText({
        residentFirstName: row.tenant.firstName,
        propertyName: row.property.name,
        validFrom: formatDateOnly(row.validFrom),
        validTo: formatDateOnly(row.validTo),
        code,
        link,
        organizationName: org.name,
      });
      await this.notifications.sendVisitorPass(row.orgId, row.visitorPhone, text);
      return true;
    } catch {
      return false;
    }
  }

  // ── C. Public pass page (no sign-in) ──

  async getPublicPass(token: string) {
    const clean = token?.trim() ?? '';
    const hash = sha256(clean);
    const ip = rateKeyFor(currentContext()?.ip ?? 'unknown');

    await this.rateLimit.hit(
      { key: `visitor-pass:ip:${ip}`, limit: 120, windowSeconds: 900 },
      { key: `visitor-pass:token:${hash}`, limit: 60, windowSeconds: 900 },
    );

    if (clean.length < 16 || clean.length > 128) {
      throw AppError.notFound('Visitor pass');
    }

    return withoutOrgScope(async () => {
      const row = await this.db.visitorPass.findUnique({
        where: { tokenHash: hash },
        include: {
          property: { select: { name: true } },
          unit: { select: { number: true } },
        },
      });
      if (!row) throw AppError.notFound('Visitor pass');

      const today = todayInNairobi();
      const state = passState(row, today);
      if (state === 'CANCELLED' || state === 'EXPIRED') {
        return {
          valid: false as const,
          message: 'This pass is no longer valid',
        };
      }
      if (!(await isCurrentResident(this.db, row.tenantId, row.unitId))) {
        return {
          valid: false as const,
          message: 'This pass is no longer valid',
        };
      }

      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: row.orgId },
        select: { name: true },
      });

      const code = this.decryptCode(row);
      return {
        valid: true as const,
        state,
        propertyName: row.property.name,
        unitNumber: row.unit.number,
        visitorName: row.visitorName,
        validFrom: formatDateOnly(row.validFrom),
        validTo: formatDateOnly(row.validTo),
        entriesLeft: Math.max(0, row.maxEntries - row.entriesUsed),
        entriesUsed: row.entriesUsed,
        maxEntries: row.maxEntries,
        code,
        qrContent: `${QR_PREFIX}${clean}`,
        organizationName: org.name,
      };
    });
  }

  // ── D. Gate screen (guards & staff with gate:record) ──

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

  async gateCheck(dto: GateCheckDto) {
    const ctx = orgContext();
    await this.requireGateProperty(dto.propertyId);

    const hasCode = Boolean(dto.code?.trim());
    const hasQr = Boolean(dto.qrToken?.trim());
    if (hasCode === hasQr) {
      throw AppError.fieldInvalid(
        hasCode ? 'qrToken' : 'code',
        'Send either code or qrToken, not both',
      );
    }

    const missRule = {
      key: `gate:miss:${ctx.userId}:${dto.propertyId}`,
      limit: 10,
      windowSeconds: 600,
    };

    // Per-guard check rate limit (60/min) AND read-only miss check BEFORE lookup so a spent
    // miss budget blocks even valid codes until the window ends.
    await this.rateLimit.hit({
      key: `gate:check:user:${ctx.userId}`,
      limit: 60,
      windowSeconds: 60,
    });
    await this.rateLimit.assertNotLimited(missRule);

    let pass: PassRow | null = null;
    if (hasCode) {
      const code = dto.code!.trim();
      if (/^\d{6}$/.test(code)) {
        const codeHash = this.cipher.blindIndex(code, gateCodeContext(ctx.orgId, dto.propertyId));
        pass = await this.db.visitorPass.findUnique({
          where: { propertyId_codeHash: { propertyId: dto.propertyId, codeHash } },
          include: PASS_INCLUDE,
        });
      }
    } else {
      const token = parseQrToken(dto.qrToken!);
      if (token.length >= 16 && token.length <= 128) {
        const tokenHash = sha256(token);
        const found = await this.db.visitorPass.findUnique({
          where: { tokenHash },
          include: PASS_INCLUDE,
        });
        if (found && found.propertyId === dto.propertyId) {
          pass = found;
        }
      }
    }

    if (!pass) {
      await this.rateLimit.hit(missRule);
      return { verdict: 'NOT_FOUND' as const, pass: null };
    }

    const today = todayInNairobi();
    const baseVerdict = gateVerdict(pass, today);
    const verdict =
      baseVerdict === 'VALID' && !(await isCurrentResident(this.db, pass.tenantId, pass.unitId))
        ? ('RESIDENT_LEFT' as const)
        : baseVerdict;
    return {
      verdict,
      pass: {
        id: pass.id,
        visitorName: pass.visitorName,
        visitorPhoneMasked: maskVisitorPhone(pass.visitorPhone),
        unitNumber: pass.unit.number,
        residentFirstName: pass.tenant.firstName,
        validFrom: formatDateOnly(pass.validFrom),
        validTo: formatDateOnly(pass.validTo),
        entriesUsed: pass.entriesUsed,
        maxEntries: pass.maxEntries,
        entriesLeft: Math.max(0, pass.maxEntries - pass.entriesUsed),
      },
    };
  }

  async recordEntry(passId: string, dto: GateEntryDto) {
    const ctx = orgContext();
    const plateCheck = normalizePlate(dto.plate);
    if (!plateCheck.ok) {
      throw AppError.fieldInvalid('plate', plateCheck.message);
    }

    const scoped = await this.db.visitorPass.findFirst({
      where: { id: passId, property: propertyScope() },
      include: PASS_INCLUDE,
    });
    if (!scoped || !scoped.property.visitorPassesEnabled) {
      throw AppError.notFound('Visitor pass');
    }

    const today = todayInNairobi();
    const now = new Date();

    const event = await this.db.$transaction(async (tx) => {
      // Check current residency inside the entry transaction (RESIDENT_LEFT only replaces VALID).
      const current = await tx.visitorPass.findUnique({ where: { id: passId } });
      if (!current) throw AppError.notFound('Visitor pass');
      const preVerdict = gateVerdict(current, today);
      if (
        preVerdict === 'VALID' &&
        !(await isCurrentResident(tx, current.tenantId, current.unitId))
      ) {
        throw AppError.conflict(
          'The resident who made this pass no longer lives here.',
          'RESIDENT_LEFT',
        );
      }

      // Raw conditioned UPDATE carries orgId explicitly (raw SQL bypasses org-scope extension).
      const updatedRows = await tx.$queryRaw<
        { id: string; entriesUsed: number; maxEntries: number }[]
      >`
        UPDATE "visitor_passes"
           SET "entriesUsed" = "entriesUsed" + 1,
               "updatedAt" = NOW()
         WHERE "id" = ${passId}::uuid
           AND "orgId" = ${ctx.orgId}::uuid
           AND "propertyId" = ${scoped.propertyId}::uuid
           AND "status" = 'ACTIVE'
           AND "validFrom" <= ${today}::date
           AND "validTo" >= ${today}::date
           AND "entriesUsed" < "maxEntries"
        RETURNING "id", "entriesUsed", "maxEntries"`;

      if (updatedRows.length === 0) {
        const fresh = await tx.visitorPass.findUnique({ where: { id: passId } });
        if (!fresh) throw AppError.notFound('Visitor pass');
        const verdict = gateVerdict(fresh, today);
        throw AppError.conflict('This visitor pass cannot be used for entry.', verdict);
      }

      const createdEvent = await tx.gateEvent.create({
        data: {
          orgId: ctx.orgId,
          propertyId: scoped.propertyId,
          visitorPassId: passId,
          kind: 'ENTRY',
          plate: plateCheck.plate,
          recordedById: ctx.userId,
          at: now,
        },
      });

      await this.audit.record(
        {
          action: 'gate_event.entry',
          entity: 'gate_event',
          entityId: createdEvent.id,
          after: {
            visitorPassId: passId,
            propertyId: scoped.propertyId,
            plate: plateCheck.plate,
            entriesUsed: updatedRows[0]!.entriesUsed,
          },
        },
        tx,
      );

      return { event: createdEvent, entriesUsed: updatedRows[0]!.entriesUsed };
    });

    if (scoped.tenant.userId) {
      await this.notifications.notifyUser({
        userId: scoped.tenant.userId,
        orgId: ctx.orgId,
        tenantId: scoped.tenant.id,
        kind: 'VISITOR_ARRIVED',
        title: 'Visitor arrived',
        body: `${scoped.visitorName} arrived at ${scoped.property.name}`,
        actionUrl: '/tenant/visitors',
      });
    }

    return {
      id: event.event.id,
      visitorPassId: passId,
      propertyId: scoped.propertyId,
      kind: 'ENTRY' as const,
      plate: event.event.plate,
      at: event.event.at,
      entriesUsed: event.entriesUsed,
      maxEntries: scoped.maxEntries,
    };
  }

  async recordExit(entryId: string) {
    const ctx = orgContext();
    const entry = await this.db.gateEvent.findFirst({
      where: {
        id: entryId,
        kind: 'ENTRY',
        property: propertyScope(),
      },
      include: {
        property: { select: { id: true, visitorPassesEnabled: true } },
      },
    });
    if (!entry || !entry.property.visitorPassesEnabled) {
      throw AppError.notFound('Gate entry');
    }

    const now = new Date();
    try {
      const exitEvent = await this.db.$transaction(async (tx) => {
        const created = await tx.gateEvent.create({
          data: {
            orgId: ctx.orgId,
            propertyId: entry.propertyId,
            visitorPassId: entry.visitorPassId,
            walkInId: entry.walkInId,
            kind: 'EXIT',
            entryEventId: entry.id,
            plate: entry.plate,
            recordedById: ctx.userId,
            at: now,
          },
        });
        await this.audit.record(
          {
            action: 'gate_event.exit',
            entity: 'gate_event',
            entityId: created.id,
            after: {
              entryEventId: entry.id,
              visitorPassId: entry.visitorPassId,
              walkInId: entry.walkInId,
              propertyId: entry.propertyId,
            },
          },
          tx,
        );
        return created;
      });

      return {
        id: exitEvent.id,
        entryEventId: entry.id,
        visitorPassId: exitEvent.visitorPassId,
        walkInId: exitEvent.walkInId,
        propertyId: exitEvent.propertyId,
        kind: 'EXIT' as const,
        at: exitEvent.at,
      };
    } catch (e) {
      if (violatesUnique(e, 'entryEventId')) {
        throw AppError.conflict('This visitor has already left.', 'ALREADY_EXITED');
      }
      throw e;
    }
  }

  async inside(propertyId: string) {
    await this.requireGateProperty(propertyId);
    const rows = await this.db.gateEvent.findMany({
      where: {
        propertyId,
        kind: 'ENTRY',
        exitEvent: { is: null },
      },
      include: {
        visitorPass: {
          select: {
            id: true,
            visitorName: true,
            unit: { select: { number: true } },
            tenant: { select: { firstName: true } },
          },
        },
        walkIn: {
          select: {
            id: true,
            visitorName: true,
            unit: { select: { number: true } },
            decidedByTenant: { select: { firstName: true } },
          },
        },
      },
      orderBy: [{ at: 'desc' }],
      take: 200,
    });

    return rows.map((e) => {
      if (e.walkIn) {
        return {
          entryId: e.id,
          source: 'WALK_IN' as const,
          visitorPassId: null,
          walkInId: e.walkIn.id,
          visitorName: e.walkIn.visitorName,
          unitNumber: e.walkIn.unit.number,
          residentFirstName: e.walkIn.decidedByTenant?.firstName ?? null,
          plate: e.plate,
          enteredAt: e.at,
        };
      }
      return {
        entryId: e.id,
        source: 'PASS' as const,
        visitorPassId: e.visitorPassId,
        walkInId: null,
        visitorName: e.visitorPass!.visitorName,
        unitNumber: e.visitorPass!.unit.number,
        residentFirstName: e.visitorPass!.tenant.firstName,
        plate: e.plate,
        enteredAt: e.at,
      };
    });
  }

  // ── E. Staff views & cancel ──

  async listPassesForStaff(q: ListVisitorPassesQueryDto) {
    const today = todayInNairobi();
    const where: Prisma.VisitorPassWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.visitorPass.findMany({
        where,
        include: PASS_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.visitorPass.count({ where }),
    ]);
    return {
      data: rows.map((r) => this.toStaffView(r, today)),
      meta: pageMeta(total, q),
    };
  }

  async listGateEventsForStaff(q: ListGateEventsQueryDto) {
    const dateRange = q.date ? nairobiDayBounds(q.date) : null;
    const where: Prisma.GateEventWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      ...(dateRange ? { at: { gte: dateRange.start, lt: dateRange.end } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.gateEvent.findMany({
        where,
        include: {
          property: { select: { id: true, code: true, name: true } },
          visitorPass: {
            select: {
              id: true,
              visitorName: true,
              visitorPhone: true,
              unit: { select: { id: true, number: true } },
              tenant: { select: { id: true, firstName: true, lastName: true } },
            },
          },
          walkIn: {
            select: {
              id: true,
              visitorName: true,
              visitorPhone: true,
              status: true,
              unit: { select: { id: true, number: true } },
              decidedByTenant: { select: { id: true, firstName: true, lastName: true } },
            },
          },
          recordedBy: { select: { id: true, firstName: true, lastName: true } },
        },
        orderBy: [{ at: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.gateEvent.count({ where }),
    ]);

    return {
      data: rows.map((e) => {
        if (e.walkIn) {
          const decider = e.walkIn.decidedByTenant
            ? `${e.walkIn.decidedByTenant.firstName} ${e.walkIn.decidedByTenant.lastName}`.trim()
            : e.walkIn.status === 'GUARD_ADMITTED'
              ? 'Guard'
              : null;
          return {
            id: e.id,
            source: 'WALK_IN' as const,
            kind: e.kind,
            entryEventId: e.entryEventId,
            plate: e.plate,
            at: e.at,
            property: e.property,
            unit: e.walkIn.unit,
            visitorPassId: null,
            walkInId: e.walkIn.id,
            visitorName: e.walkIn.visitorName,
            visitorPhone: e.walkIn.visitorPhone,
            residentName: decider,
            recordedBy: {
              id: e.recordedBy.id,
              name: `${e.recordedBy.firstName} ${e.recordedBy.lastName}`.trim(),
            },
          };
        }
        return {
          id: e.id,
          source: 'PASS' as const,
          kind: e.kind,
          entryEventId: e.entryEventId,
          plate: e.plate,
          at: e.at,
          property: e.property,
          unit: e.visitorPass!.unit,
          visitorPassId: e.visitorPassId,
          walkInId: null,
          visitorName: e.visitorPass!.visitorName,
          visitorPhone: e.visitorPass!.visitorPhone,
          residentName:
            `${e.visitorPass!.tenant.firstName} ${e.visitorPass!.tenant.lastName}`.trim(),
          recordedBy: {
            id: e.recordedBy.id,
            name: `${e.recordedBy.firstName} ${e.recordedBy.lastName}`.trim(),
          },
        };
      }),
      meta: pageMeta(total, q),
    };
  }

  async cancelForStaff(passId: string) {
    const ctx = orgContext();
    const today = todayInNairobi();
    const row = await this.db.visitorPass.findFirst({
      where: { id: passId, property: propertyScope() },
      include: PASS_INCLUDE,
    });
    if (!row) throw AppError.notFound('Visitor pass');

    const state = passState(row, today);
    if (row.status !== 'ACTIVE' || state === 'EXPIRED') {
      throw AppError.conflict('This pass can no longer be cancelled.', state);
    }

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.visitorPass.updateMany({
        where: { id: passId, status: 'ACTIVE' },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: ctx.userId },
      });
      if (!count) throw AppError.conflict('This pass is already cancelled.', 'CANCELLED');

      await this.audit.record(
        {
          action: 'visitor_pass.cancel',
          entity: 'visitor_pass',
          entityId: passId,
          before: { status: 'ACTIVE' },
          after: { status: 'CANCELLED' },
        },
        tx,
      );
      return tx.visitorPass.findUniqueOrThrow({ where: { id: passId }, include: PASS_INCLUDE });
    });

    return this.toStaffView(updated, today);
  }
}

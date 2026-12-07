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
  CreateStaffRepeatingPassDto,
  CreateVisitorPassDto,
  GateCheckDto,
  GateEntryDto,
  ListGateEventsQueryDto,
  ListVisitorPassesQueryDto,
  RepeatScheduleDto,
} from './gate.dto.js';
import {
  formatMinute,
  formatRepeatSchedule,
  formatStaffVisitorPhone,
  gateCodeContext,
  gateTokenContext,
  gateVerdict,
  generateGateCode,
  maskVisitorPhone,
  MAX_LIVE_PASSES_PER_UNIT,
  MAX_LIVE_REPEATING_PASSES_PER_UNIT,
  MAX_PASS_RESENDS,
  MAX_RESIDENT_PASSES_PER_DAY,
  nairobiNowParts,
  normalizePlate,
  parseQrToken,
  passState,
  QR_PREFIX,
  repeatingGateVerdict,
  validateMaxEntries,
  validatePassDates,
  validateRepeatSchedule,
  visitorPassSmsText,
} from './gate.rules.js';

import { shouldPauseNewPasses } from './gate-arrears.js';
import { DEFAULT_PAUSED_PASSES_MESSAGE, readGateSettings } from './gate-settings.js';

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

  private async shortPassUrl(
    orgId: string,
    token: string,
    kind: 'ONE_OFF' | 'REPEATING',
  ): Promise<string> {
    const full = this.passUrl(token);
    const days = kind === 'REPEATING' ? 130 : 45;
    try {
      return await this.shortLinks.shorten(full, { kind: 'visitor_pass', orgId, days });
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

  private repeatView(row: {
    kind: 'ONE_OFF' | 'REPEATING';
    repeatDays: number[];
    windowStartMinute: number | null;
    windowEndMinute: number | null;
  }) {
    if (
      row.kind !== 'REPEATING' ||
      row.windowStartMinute === null ||
      row.windowEndMinute === null
    ) {
      return null;
    }
    return {
      days: row.repeatDays,
      from: formatMinute(row.windowStartMinute),
      to: formatMinute(row.windowEndMinute),
      label: formatRepeatSchedule(row.repeatDays, row.windowStartMinute, row.windowEndMinute),
    };
  }

  private async entriesTodayMap(
    passIds: string[],
    today: string,
    client: Db | Tx = this.db,
  ): Promise<Map<string, number>> {
    if (passIds.length === 0) return new Map();
    const { start, end } = nairobiDayBounds(today);
    const grouped = await client.gateEvent.groupBy({
      by: ['visitorPassId'],
      where: {
        visitorPassId: { in: passIds },
        kind: 'ENTRY',
        at: { gte: start, lt: end },
      },
      _count: { _all: true },
    });
    const map = new Map<string, number>();
    for (const g of grouped) {
      if (g.visitorPassId) map.set(g.visitorPassId, g._count._all);
    }
    return map;
  }

  private toResidentView(row: PassRow, today: string, entriesUsedToday = 0) {
    const code = this.decryptCode(row);
    const token = this.decryptToken(row);
    const state = passState(row, today);
    const canManage = row.status === 'ACTIVE' && state !== 'EXPIRED';
    const isRepeating = row.kind === 'REPEATING';
    return {
      id: row.id,
      kind: row.kind,
      repeat: this.repeatView(row),
      property: { id: row.property.id, name: row.property.name },
      unit: row.unit,
      visitorName: row.visitorName,
      visitorPhone: row.visitorPhone,
      validFrom: formatDateOnly(row.validFrom),
      validTo: formatDateOnly(row.validTo),
      maxEntries: row.maxEntries,
      entriesUsed: row.entriesUsed,
      entriesUsedToday: isRepeating ? entriesUsedToday : null,
      entriesLeft: Math.max(0, row.maxEntries - (isRepeating ? entriesUsedToday : row.entriesUsed)),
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

  private toStaffView(row: PassRow, today: string, entriesUsedToday = 0) {
    const state = passState(row, today);
    const isRepeating = row.kind === 'REPEATING';
    const permissions = orgContext().permissions;
    return {
      id: row.id,
      kind: row.kind,
      repeat: this.repeatView(row),
      property: { id: row.property.id, code: row.property.code, name: row.property.name },
      unit: row.unit,
      resident: {
        id: row.tenant.id,
        name: `${row.tenant.firstName} ${row.tenant.lastName}`.trim(),
      },
      visitorName: row.visitorName,
      visitorPhone: formatStaffVisitorPhone(row.visitorPhone, permissions),
      validFrom: formatDateOnly(row.validFrom),
      validTo: formatDateOnly(row.validTo),
      maxEntries: row.maxEntries,
      entriesUsed: row.entriesUsed,
      entriesUsedToday: isRepeating ? entriesUsedToday : null,
      entriesLeft: Math.max(0, row.maxEntries - (isRepeating ? entriesUsedToday : row.entriesUsed)),
      status: row.status,
      state,
      canCancel: row.status === 'ACTIVE' && state !== 'EXPIRED',
      cancelledAt: row.cancelledAt,
      createdAt: row.createdAt,
    };
  }

  // ── B. Resident & staff pass creation (shared create path) ──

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
    const repeatingIds = rows.filter((r) => r.kind === 'REPEATING').map((r) => r.id);
    const todayMap = await this.entriesTodayMap(repeatingIds, today);
    return {
      data: rows.map((r) => this.toResidentView(r, today, todayMap.get(r.id) ?? 0)),
      meta: pageMeta(total, q),
    };
  }

  private async createPassInternal(input: {
    unit: { id: string; property: { id: string; name: string } };
    tenantId: string;
    visitorName: string;
    visitorPhone: string;
    validFrom: string;
    validTo: string;
    maxEntries?: number;
    repeat?: RepeatScheduleDto;
    enforceResidentDailyCap: boolean;
    createdByStaff: boolean;
  }): Promise<{ row: PassRow; smsSent: boolean; today: string }> {
    const ctx = orgContext();
    const today = todayInNairobi();
    const kind: 'ONE_OFF' | 'REPEATING' = input.repeat ? 'REPEATING' : 'ONE_OFF';

    let repeatDays: number[] = [];
    let windowStartMinute: number | null = null;
    let windowEndMinute: number | null = null;
    if (input.repeat) {
      const repErr = validateRepeatSchedule(input.repeat);
      if (!repErr.ok) throw AppError.fieldInvalid(repErr.field, repErr.message);
      repeatDays = repErr.days;
      windowStartMinute = repErr.windowStartMinute;
      windowEndMinute = repErr.windowEndMinute;
    }

    const dateErr = validatePassDates(input.validFrom, input.validTo, today, kind);
    if (dateErr) throw AppError.fieldInvalid(dateErr.field, dateErr.message);

    const maxEntries = input.maxEntries ?? 1;
    const entriesErr = validateMaxEntries(maxEntries);
    if (entriesErr) throw AppError.fieldInvalid(entriesErr.field, entriesErr.message);

    const visitorPhone = normalizePhone(input.visitorPhone);
    if (!visitorPhone) {
      throw AppError.fieldInvalid('visitorPhone', 'Enter a valid Kenyan phone number');
    }

    const visitorName = input.visitorName.trim();
    if (visitorName.length < 2 || visitorName.length > 80) {
      throw AppError.fieldInvalid('visitorName', 'Visitor name must be 2–80 characters');
    }

    // Resident daily cap: 10 new passes per resident per Nairobi day (staff-created passes excluded).
    if (input.enforceResidentDailyCap) {
      const { start: dayStart, end: dayEnd } = nairobiDayBounds(today);
      const todayCount = await this.db.visitorPass.count({
        where: {
          tenantId: input.tenantId,
          createdById: ctx.userId,
          createdAt: { gte: dayStart, lt: dayEnd },
        },
      });
      if (todayCount >= MAX_RESIDENT_PASSES_PER_DAY) {
        const retryAfter = Math.max(1, Math.ceil((dayEnd.getTime() - Date.now()) / 1000));
        throw AppError.rateLimited(retryAfter);
      }
    }

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, gateTokenContext(ctx.orgId));

    let created: PassRow | null = null;
    let code = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      code = generateGateCode();
      const codeCtx = gateCodeContext(ctx.orgId, input.unit.property.id);
      const codeHash = this.cipher.blindIndex(code, codeCtx);
      const codeEnc = this.cipher.encrypt(code, codeCtx);

      try {
        created = await this.db.$transaction(async (tx) => {
          // Lock the unit row so concurrent creates cannot bypass the 10-repeating / 30-live caps.
          await tx.$queryRaw<{ id: string }[]>`
            SELECT "id"
              FROM "units"
             WHERE "id" = ${input.unit.id}::uuid
               AND "orgId" = ${ctx.orgId}::uuid
               FOR UPDATE`;

          const activeUnitPasses = await tx.visitorPass.findMany({
            where: {
              unitId: input.unit.id,
              status: 'ACTIVE',
              validTo: { gte: parseDateOnly(today) },
            },
            select: { kind: true, entriesUsed: true, maxEntries: true },
          });

          if (kind === 'REPEATING') {
            const liveRepeating = activeUnitPasses.filter((p) => p.kind === 'REPEATING').length;
            if (liveRepeating >= MAX_LIVE_REPEATING_PASSES_PER_UNIT) {
              throw new AppError(
                422,
                'TOO_MANY_REPEATING',
                `A unit can have at most ${MAX_LIVE_REPEATING_PASSES_PER_UNIT} active repeating passes at a time.`,
              );
            }
          }

          const liveTotal = activeUnitPasses.filter(
            (p) => p.kind === 'REPEATING' || p.entriesUsed < p.maxEntries,
          ).length;
          if (liveTotal >= MAX_LIVE_PASSES_PER_UNIT) {
            throw new AppError(
              422,
              'PASS_LIMIT_REACHED',
              `A unit can have at most ${MAX_LIVE_PASSES_PER_UNIT} active visitor passes at a time.`,
            );
          }

          const row = await tx.visitorPass.create({
            data: {
              orgId: ctx.orgId,
              propertyId: input.unit.property.id,
              unitId: input.unit.id,
              tenantId: input.tenantId,
              createdById: ctx.userId,
              visitorName,
              visitorPhone,
              kind,
              repeatDays,
              windowStartMinute,
              windowEndMinute,
              validFrom: parseDateOnly(input.validFrom),
              validTo: parseDateOnly(input.validTo),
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
                kind: row.kind,
                repeatDays: row.repeatDays,
                windowStartMinute: row.windowStartMinute,
                windowEndMinute: row.windowEndMinute,
                validFrom: input.validFrom,
                validTo: input.validTo,
                maxEntries: row.maxEntries,
                createdByStaff: input.createdByStaff,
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
    return { row: created, smsSent, today };
  }

  async createForResident(tenantId: string, dto: CreateVisitorPassDto) {
    // Resolve resident's live tenancies (OCCUPANCY or OWNERSHIP, ACTIVE or NOTICE)
    const tenancies = await this.db.tenancy.findMany({
      where: {
        tenantId,
        kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      select: {
        id: true,
        unitId: true,
        unit: {
          select: {
            id: true,
            number: true,
            property: {
              select: {
                id: true,
                name: true,
                visitorPassesEnabled: true,
                restrictAmenitiesAfterDays: true,
              },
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

    const threshold = chosenUnit.property.restrictAmenitiesAfterDays;
    if (threshold !== null) {
      const ctx = orgContext();
      const org = await this.db.organization.findUnique({
        where: { id: ctx.orgId },
        select: { settings: true },
      });
      const gateSettings = readGateSettings(org?.settings);
      const invoices = gateSettings.arrearsPausesNewPasses
        ? (
            await this.db.invoice.findMany({
              where: {
                tenancyId: {
                  in: tenancies.filter((t) => t.unitId === chosenUnit.id).map((t) => t.id),
                },
                unitId: chosenUnit.id,
                status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
              },
              select: {
                dueDate: true,
                total: true,
                amountPaid: true,
                creditedAmount: true,
                status: true,
              },
            })
          ).map((inv) => ({
            dueDate: formatDateOnly(inv.dueDate),
            total: inv.total,
            amountPaid: inv.amountPaid,
            creditedAmount: inv.creditedAmount,
            status: inv.status,
          }))
        : [];

      if (
        shouldPauseNewPasses({
          arrearsPausesNewPasses: gateSettings.arrearsPausesNewPasses,
          restrictAmenitiesAfterDays: threshold,
          invoices,
          today: todayInNairobi(),
        })
      ) {
        throw AppError.conflict(
          gateSettings.pausedPassesMessage ?? DEFAULT_PAUSED_PASSES_MESSAGE,
          'NEW_PASSES_PAUSED',
        );
      }
    }

    const { row, smsSent, today } = await this.createPassInternal({
      unit: chosenUnit,
      tenantId,
      visitorName: dto.visitorName,
      visitorPhone: dto.visitorPhone,
      validFrom: dto.validFrom,
      validTo: dto.validTo,
      maxEntries: dto.maxEntries,
      repeat: dto.repeat,
      enforceResidentDailyCap: true,
      createdByStaff: false,
    });

    return { ...this.toResidentView(row, today, 0), smsSent };
  }

  async listUnitResidentsForStaff(unitId: string) {
    const unit = await this.db.unit.findFirst({
      where: { id: unitId, property: propertyScope() },
      select: {
        id: true,
        property: { select: { id: true, visitorPassesEnabled: true } },
      },
    });
    if (!unit || !unit.property.visitorPassesEnabled) {
      throw AppError.notFound('Unit');
    }

    const tenancies = await this.db.tenancy.findMany({
      where: {
        unitId: unit.id,
        kind: { in: ['OCCUPANCY', 'OWNERSHIP'] },
        status: { in: ['ACTIVE', 'NOTICE'] },
      },
      select: {
        tenant: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    const byId = new Map<string, string>();
    for (const t of tenancies) {
      if (!byId.has(t.tenant.id)) {
        byId.set(t.tenant.id, `${t.tenant.firstName} ${t.tenant.lastName}`.trim());
      }
    }

    return [...byId.entries()]
      .map(([id, fullName]) => ({ id, fullName }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async createForStaff(dto: CreateStaffRepeatingPassDto) {
    const unit = await this.db.unit.findFirst({
      where: { id: dto.unitId, property: propertyScope() },
      select: {
        id: true,
        number: true,
        property: { select: { id: true, name: true, visitorPassesEnabled: true } },
      },
    });
    if (!unit || !unit.property.visitorPassesEnabled) {
      throw AppError.notFound('Unit');
    }

    if (!(await isCurrentResident(this.db, dto.tenantId, unit.id))) {
      throw AppError.fieldInvalid('tenantId', 'Select a current resident of this unit');
    }

    const { row, smsSent, today } = await this.createPassInternal({
      unit,
      tenantId: dto.tenantId,
      visitorName: dto.visitorName,
      visitorPhone: dto.visitorPhone,
      validFrom: dto.validFrom,
      validTo: dto.validTo,
      maxEntries: dto.maxEntries,
      repeat: dto.repeat,
      enforceResidentDailyCap: false,
      createdByStaff: true,
    });

    if (row.tenant.userId) {
      // Staff can only make repeating passes (CreateStaffRepeatingPassDto), so there is always a schedule.
      const schedule = formatRepeatSchedule(
        row.repeatDays,
        row.windowStartMinute!,
        row.windowEndMinute!,
      );
      await this.notifications.notifyUser({
        userId: row.tenant.userId,
        orgId: row.orgId,
        tenantId: row.tenant.id,
        kind: 'VISITOR_PASS_BY_OFFICE',
        title: 'The office made a visitor pass for you',
        body: `${row.visitorName} · ${schedule}. You can cancel it in Visitors.`,
        actionUrl: '/tenant/visitors',
      });
    }

    return { ...this.toStaffView(row, today, 0), smsSent };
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

    const todayCount =
      updated.kind === 'REPEATING'
        ? ((await this.entriesTodayMap([updated.id], today)).get(updated.id) ?? 0)
        : 0;
    return this.toResidentView(updated, today, todayCount);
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
    const todayCount =
      updated.kind === 'REPEATING'
        ? ((await this.entriesTodayMap([updated.id], today)).get(updated.id) ?? 0)
        : 0;
    return { ...this.toResidentView(updated, today, todayCount), smsSent };
  }

  private async sendPassSmsSafely(row: PassRow, code: string, token: string): Promise<boolean> {
    try {
      const org = await withoutOrgScope(() =>
        this.db.organization.findUniqueOrThrow({
          where: { id: row.orgId },
          select: { name: true },
        }),
      );
      const link = await this.shortPassUrl(row.orgId, token, row.kind);
      const text = visitorPassSmsText({
        residentFirstName: row.tenant.firstName,
        propertyName: row.property.name,
        validFrom: formatDateOnly(row.validFrom),
        validTo: formatDateOnly(row.validTo),
        code,
        link,
        organizationName: org.name,
        repeat:
          row.kind === 'REPEATING' && row.windowStartMinute !== null && row.windowEndMinute !== null
            ? {
                days: row.repeatDays,
                windowStartMinute: row.windowStartMinute,
                windowEndMinute: row.windowEndMinute,
              }
            : null,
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

      const [org, todayMap] = await Promise.all([
        this.db.organization.findUniqueOrThrow({
          where: { id: row.orgId },
          select: { name: true, settings: true },
        }),
        row.kind === 'REPEATING'
          ? this.entriesTodayMap([row.id], today)
          : Promise.resolve(new Map<string, number>()),
      ]);

      const gateSettings = readGateSettings(org.settings);
      const isRepeating = row.kind === 'REPEATING';
      const entriesUsedToday = isRepeating ? (todayMap.get(row.id) ?? 0) : null;
      const code = this.decryptCode(row);
      return {
        valid: true as const,
        kind: row.kind,
        repeat: this.repeatView(row),
        state,
        propertyName: row.property.name,
        unitNumber: row.unit.number,
        visitorName: row.visitorName,
        validFrom: formatDateOnly(row.validFrom),
        validTo: formatDateOnly(row.validTo),
        entriesLeft: Math.max(
          0,
          row.maxEntries - (isRepeating ? (entriesUsedToday ?? 0) : row.entriesUsed),
        ),
        entriesUsed: row.entriesUsed,
        entriesUsedToday,
        maxEntries: row.maxEntries,
        code,
        qrContent: `${QR_PREFIX}${clean}`,
        organizationName: org.name,
        privacyPolicyUrl: gateSettings.privacyPolicyUrl,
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

    const now = new Date();
    const { today } = nairobiNowParts(now);
    const isRepeating = pass.kind === 'REPEATING';
    const entriesUsedToday = isRepeating
      ? ((await this.entriesTodayMap([pass.id], today)).get(pass.id) ?? 0)
      : null;

    const baseVerdict = isRepeating
      ? repeatingGateVerdict(
          {
            ...pass,
            repeatDays: pass.repeatDays,
            windowStartMinute: pass.windowStartMinute!,
            windowEndMinute: pass.windowEndMinute!,
          },
          now,
          entriesUsedToday ?? 0,
        )
      : gateVerdict(pass, today);

    const verdict =
      baseVerdict === 'VALID' && !(await isCurrentResident(this.db, pass.tenantId, pass.unitId))
        ? ('RESIDENT_LEFT' as const)
        : baseVerdict;
    return {
      verdict,
      pass: {
        id: pass.id,
        kind: pass.kind,
        repeat: this.repeatView(pass),
        visitorName: pass.visitorName,
        visitorPhoneMasked: maskVisitorPhone(pass.visitorPhone),
        unitNumber: pass.unit.number,
        residentFirstName: pass.tenant.firstName,
        validFrom: formatDateOnly(pass.validFrom),
        validTo: formatDateOnly(pass.validTo),
        entriesUsed: pass.entriesUsed,
        entriesUsedToday,
        maxEntries: pass.maxEntries,
        entriesLeft: Math.max(
          0,
          pass.maxEntries - (isRepeating ? (entriesUsedToday ?? 0) : pass.entriesUsed),
        ),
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

    const now = new Date();
    const { today } = nairobiNowParts(now);

    const event =
      scoped.kind === 'REPEATING'
        ? await this.db.$transaction(async (tx) => {
            // Lock the pass row so concurrent guards checking the last entry of the day serialise.
            const locked = await tx.$queryRaw<{ id: string }[]>`
              SELECT "id"
                FROM "visitor_passes"
               WHERE "id" = ${passId}::uuid
                 AND "orgId" = ${ctx.orgId}::uuid
                 AND "propertyId" = ${scoped.propertyId}::uuid
                 FOR UPDATE`;
            if (locked.length === 0) throw AppError.notFound('Visitor pass');

            const fresh = await tx.visitorPass.findUnique({ where: { id: passId } });
            if (!fresh) throw AppError.notFound('Visitor pass');

            const { start: dayStart, end: dayEnd } = nairobiDayBounds(today);
            const entriesToday = await tx.gateEvent.count({
              where: {
                visitorPassId: passId,
                kind: 'ENTRY',
                at: { gte: dayStart, lt: dayEnd },
              },
            });

            const baseVerdict = repeatingGateVerdict(
              {
                ...fresh,
                repeatDays: fresh.repeatDays,
                windowStartMinute: fresh.windowStartMinute!,
                windowEndMinute: fresh.windowEndMinute!,
              },
              now,
              entriesToday,
            );
            if (
              baseVerdict === 'VALID' &&
              !(await isCurrentResident(tx, fresh.tenantId, fresh.unitId))
            ) {
              throw AppError.conflict(
                'The resident who made this pass no longer lives here.',
                'RESIDENT_LEFT',
              );
            }
            if (baseVerdict !== 'VALID') {
              throw AppError.conflict('This visitor pass cannot be used for entry.', baseVerdict);
            }

            const updated = await tx.visitorPass.update({
              where: { id: passId },
              data: { entriesUsed: { increment: 1 } },
              select: { entriesUsed: true },
            });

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
                  entriesUsed: updated.entriesUsed,
                  entriesUsedToday: entriesToday + 1,
                },
              },
              tx,
            );

            return {
              event: createdEvent,
              entriesUsed: updated.entriesUsed,
              entriesUsedToday: entriesToday + 1,
            };
          })
        : await this.db.$transaction(async (tx) => {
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

            return {
              event: createdEvent,
              entriesUsed: updatedRows[0]!.entriesUsed,
              entriesUsedToday: null as number | null,
            };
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
      entriesUsedToday: event.entriesUsedToday,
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
    const repeatingIds = rows.filter((r) => r.kind === 'REPEATING').map((r) => r.id);
    const todayMap = await this.entriesTodayMap(repeatingIds, today);
    return {
      data: rows.map((r) => this.toStaffView(r, today, todayMap.get(r.id) ?? 0)),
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

    const permissions = orgContext().permissions;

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
            visitorPhone: formatStaffVisitorPhone(e.walkIn.visitorPhone, permissions),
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
          visitorPhone: formatStaffVisitorPhone(e.visitorPass!.visitorPhone, permissions),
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

    const todayCount =
      updated.kind === 'REPEATING'
        ? ((await this.entriesTodayMap([updated.id], today)).get(updated.id) ?? 0)
        : 0;
    return this.toStaffView(updated, today, todayCount);
  }
}

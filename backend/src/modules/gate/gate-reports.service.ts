import { Inject, Injectable } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { AppError } from '../../common/errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { propertyScope } from '../portfolio/property-scope.js';
import type {
  GateDailyReportQueryDto,
  GateInsideAtQueryDto,
  GateLogExportQueryDto,
} from './gate.dto.js';
import {
  buildDailyReport,
  dailyReportFilename,
  dailyReportToCsv,
  DEFAULT_GATE_LOG_MAX_ROWS,
  eachDayInRange,
  gateLogFilename,
  gateLogToCsv,
  INSIDE_AT_LOOKBACK_MS,
  insideAtFilename,
  insideAtToCsv,
  nairobiDayOf,
  parseIsoDateTimeWithZone,
  validateReportDateRange,
  walkInResidentLabel,
  type GateLogCsvRow,
  type GateReportSource,
  type InsideAtRowView,
} from './gate-reports.rules.js';
import { readGateSettings } from './gate-settings.js';
import { nairobiDayBounds } from './gate.service.js';

@Injectable()
export class GateReportsService {
  /** Maximum rows for `GET /gate/reports/log`; tests may temporarily lower and restore it. */
  maxLogRows = DEFAULT_GATE_LOG_MAX_ROWS;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async requireScopedProperty(propertyId: string) {
    const property = await this.db.property.findFirst({
      where: { AND: [{ id: propertyId }, propertyScope()] },
      select: { id: true, code: true, name: true },
    });
    if (!property) throw AppError.notFound('Property');
    return property;
  }

  private async resolveExportReason(rawReason?: string): Promise<string | null> {
    const ctx = orgContext();
    const trimmed = typeof rawReason === 'string' ? rawReason.trim() : '';
    const org = await withoutOrgScope(() =>
      this.db.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } }),
    );
    const { exportReasonRequired } = readGateSettings(org?.settings);
    if (exportReasonRequired && !trimmed) {
      throw AppError.fieldInvalid('reason', 'Enter a reason for this export.');
    }
    return trimmed || null;
  }

  private async recordExportAudit(
    report: 'inside_at' | 'daily' | 'log',
    filters: Record<string, string | null>,
    rowCount: number,
    reason: string | null,
  ) {
    const ctx = orgContext();
    await this.audit.record({
      action: 'gate_report.export',
      entity: 'organization',
      entityId: ctx.orgId,
      after: { report, ...filters, rowCount, ...(reason ? { reason } : {}) },
    });
  }

  // ── A. Who was inside at a moment ──

  async insideAt(q: GateInsideAtQueryDto) {
    const property = await this.requireScopedProperty(q.propertyId);
    const atDate = parseIsoDateTimeWithZone(q.at);
    if (!atDate) {
      throw AppError.fieldInvalid(
        'at',
        'Enter an ISO date-time with timezone offset or Z (e.g. 2026-12-06T14:00:00+03:00)',
      );
    }
    if (atDate.getTime() > Date.now()) {
      throw AppError.fieldInvalid('at', 'Date and time cannot be in the future');
    }

    // Listed: an ENTRY in [at - 24h, at] with no EXIT at or before `at`. Older ENTRYs never
    // marked out are only counted. The e2e spec pins each boundary.
    const windowStart = new Date(atDate.getTime() - INSIDE_AT_LOOKBACK_MS);

    const [entries, notMarkedOutOlder] = await Promise.all([
      this.db.gateEvent.findMany({
        where: {
          propertyId: property.id,
          kind: 'ENTRY',
          at: { gte: windowStart, lte: atDate },
          OR: [{ exitEvent: { is: null } }, { exitEvent: { is: { at: { gt: atDate } } } }],
        },
        select: {
          id: true,
          at: true,
          plate: true,
          exitEvent: { select: { at: true } },
          visitorPass: {
            select: {
              kind: true,
              visitorName: true,
              visitorPhone: true,
              unit: { select: { number: true } },
              tenant: { select: { firstName: true, lastName: true } },
            },
          },
          walkIn: {
            select: {
              visitorName: true,
              visitorPhone: true,
              status: true,
              unit: { select: { number: true } },
              decidedByTenant: { select: { firstName: true, lastName: true } },
            },
          },
          recordedBy: { select: { firstName: true, lastName: true } },
        },
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
      }),
      this.db.gateEvent.count({
        where: {
          propertyId: property.id,
          kind: 'ENTRY',
          at: { lt: windowStart },
          exitEvent: { is: null },
        },
      }),
    ]);

    const rows: InsideAtRowView[] = entries.map((e) => {
      const recordedByName = `${e.recordedBy.firstName} ${e.recordedBy.lastName}`.trim();
      if (e.walkIn) {
        return {
          entryId: e.id,
          enteredAt: e.at,
          leftAt: e.exitEvent?.at ?? null,
          visitorName: e.walkIn.visitorName,
          visitorPhone: e.walkIn.visitorPhone,
          plate: e.plate,
          unitNumber: e.walkIn.unit.number,
          source: 'WALK_IN' as GateReportSource,
          residentName: walkInResidentLabel(e.walkIn),
          recordedByName,
        };
      }
      const pass = e.visitorPass!;
      return {
        entryId: e.id,
        enteredAt: e.at,
        leftAt: e.exitEvent?.at ?? null,
        visitorName: pass.visitorName,
        visitorPhone: pass.visitorPhone,
        plate: e.plate,
        unitNumber: pass.unit.number,
        source: pass.kind === 'REPEATING' ? 'REPEATING_PASS' : 'ONE_OFF_PASS',
        residentName: `${pass.tenant.firstName} ${pass.tenant.lastName}`.trim(),
        recordedByName,
      };
    });

    return {
      property,
      at: atDate.toISOString(),
      atDay: nairobiDayOf(atDate),
      rows,
      notMarkedOutOlder,
    };
  }

  async insideAtCsv(q: GateInsideAtQueryDto) {
    const reason = await this.resolveExportReason(q.reason);
    const result = await this.insideAt(q);
    const csv = insideAtToCsv(result.rows);
    await this.recordExportAudit(
      'inside_at',
      { propertyId: result.property.id, at: result.at },
      result.rows.length,
      reason,
    );
    return {
      filename: insideAtFilename(result.atDay, result.property.code),
      csv,
    };
  }

  // ── B. Daily counts ──

  async daily(q: GateDailyReportQueryDto) {
    const rangeErr = validateReportDateRange(q.from, q.to);
    if (rangeErr) throw AppError.fieldInvalid(rangeErr.field, rangeErr.message);

    let properties: { id: string; code: string; name: string }[];
    let singlePropertyCode: string | null = null;
    if (q.propertyId) {
      const p = await this.requireScopedProperty(q.propertyId);
      properties = [p];
      singlePropertyCode = p.code;
    } else {
      properties = await this.db.property.findMany({
        where: { AND: [propertyScope(), { visitorPassesEnabled: true }] },
        select: { id: true, code: true, name: true },
        orderBy: [{ name: 'asc' }],
      });
    }

    const days = eachDayInRange(q.from, q.to);
    if (properties.length === 0) {
      const empty = buildDailyReport(days, [], [], []);
      return { from: q.from, to: q.to, propertyCode: singlePropertyCode, ...empty };
    }

    const propertyIds = properties.map((p) => p.id);
    const rangeStart = nairobiDayBounds(q.from).start;
    const rangeEnd = nairobiDayBounds(q.to).end;

    const [events, walkIns] = await Promise.all([
      this.db.gateEvent.findMany({
        where: {
          propertyId: { in: propertyIds },
          at: { gte: rangeStart, lt: rangeEnd },
        },
        select: {
          propertyId: true,
          kind: true,
          at: true,
          walkInId: true,
          visitorPass: { select: { kind: true } },
        },
      }),
      this.db.walkIn.findMany({
        where: {
          propertyId: { in: propertyIds },
          createdAt: { gte: rangeStart, lt: rangeEnd },
        },
        select: {
          propertyId: true,
          status: true,
          createdAt: true,
        },
      }),
    ]);

    const built = buildDailyReport(
      days,
      properties,
      events.map((e) => ({
        propertyId: e.propertyId,
        kind: e.kind,
        at: e.at,
        passKind: e.visitorPass?.kind ?? null,
        walkInId: e.walkInId,
      })),
      walkIns,
    );

    return {
      from: q.from,
      to: q.to,
      propertyCode: singlePropertyCode,
      rows: built.rows,
      totals: built.totals,
    };
  }

  async dailyCsv(q: GateDailyReportQueryDto) {
    const reason = await this.resolveExportReason(q.reason);
    const result = await this.daily(q);
    const csv = dailyReportToCsv(result.rows, result.totals);
    await this.recordExportAudit(
      'daily',
      { from: q.from, to: q.to, propertyId: q.propertyId ?? null },
      result.rows.length,
      reason,
    );
    return {
      filename: dailyReportFilename(q.from, q.to, result.propertyCode),
      csv,
    };
  }

  // ── C. Gate log CSV export ──

  async exportLog(q: GateLogExportQueryDto) {
    const rangeErr = validateReportDateRange(q.from, q.to);
    if (rangeErr) throw AppError.fieldInvalid(rangeErr.field, rangeErr.message);

    let propertyCode: string | null = null;
    if (q.propertyId) {
      const prop = await this.requireScopedProperty(q.propertyId);
      propertyCode = prop.code;
    }

    const reason = await this.resolveExportReason(q.reason);

    const rangeStart = nairobiDayBounds(q.from).start;
    const rangeEnd = nairobiDayBounds(q.to).end;

    const where: Prisma.GateEventWhereInput = {
      property: propertyScope(),
      ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      at: { gte: rangeStart, lt: rangeEnd },
    };

    // Count BEFORE reading rows; cap is inclusive (maxLogRows allowed, maxLogRows + 1 refused).
    const total = await this.db.gateEvent.count({ where });
    if (total > this.maxLogRows) {
      throw new AppError(422, 'TOO_MANY_ROWS', 'Pick fewer days or one property');
    }

    const events = await this.db.gateEvent.findMany({
      where,
      select: {
        at: true,
        kind: true,
        plate: true,
        property: { select: { name: true } },
        visitorPass: {
          select: {
            kind: true,
            visitorName: true,
            visitorPhone: true,
            unit: { select: { number: true } },
            tenant: { select: { firstName: true, lastName: true } },
          },
        },
        walkIn: {
          select: {
            visitorName: true,
            visitorPhone: true,
            status: true,
            unit: { select: { number: true } },
            decidedByTenant: { select: { firstName: true, lastName: true } },
          },
        },
        recordedBy: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });

    const rows: GateLogCsvRow[] = events.map((e) => {
      const recordedByName = `${e.recordedBy.firstName} ${e.recordedBy.lastName}`.trim();
      if (e.walkIn) {
        return {
          at: e.at,
          kind: e.kind,
          visitorName: e.walkIn.visitorName,
          visitorPhone: e.walkIn.visitorPhone,
          plate: e.plate,
          propertyName: e.property.name,
          unitNumber: e.walkIn.unit.number,
          source: 'WALK_IN',
          residentName: walkInResidentLabel(e.walkIn),
          recordedByName,
        };
      }
      const pass = e.visitorPass!;
      return {
        at: e.at,
        kind: e.kind,
        visitorName: pass.visitorName,
        visitorPhone: pass.visitorPhone,
        plate: e.plate,
        propertyName: e.property.name,
        unitNumber: pass.unit.number,
        source: pass.kind === 'REPEATING' ? 'REPEATING_PASS' : 'ONE_OFF_PASS',
        residentName: `${pass.tenant.firstName} ${pass.tenant.lastName}`.trim(),
        recordedByName,
      };
    });

    const csv = gateLogToCsv(rows);
    await this.recordExportAudit(
      'log',
      { from: q.from, to: q.to, propertyId: q.propertyId ?? null },
      rows.length,
      reason,
    );

    return {
      filename: gateLogFilename(q.from, q.to, propertyCode),
      csv,
    };
  }
}

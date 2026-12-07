import { Injectable, Logger } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { parseDateOnly } from '../../common/dates/date-only.js';
import { ObjectStorage } from '../../common/storage/object-storage.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { GATE_LOG_NOTICE_KINDS, gateLogCutoff, visitorPhotoCutoff } from './gate-log-retention.js';
import { readGateSettings } from './gate-settings.js';

const PURGE_BATCH_SIZE = 1000;

export interface GateLogPurgeOrgResult {
  orgId: string;
  cutoffDay: string | null;
  photos: number;
  exitEvents: number;
  entryEvents: number;
  walkIns: number;
  passes: number;
  notifications: number;
}

@Injectable()
export class GateLogPurgeService {
  private readonly logger = new Logger(GateLogPurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: ObjectStorage,
  ) {}

  private async deleteInBatches(
    findBatchIds: () => Promise<{ id: string }[]>,
    deleteIds: (ids: string[]) => Promise<{ count: number }>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await findBatchIds();
      if (batch.length === 0) break;
      const { count } = await deleteIds(batch.map((r) => r.id));
      total += count;
      if (batch.length < PURGE_BATCH_SIZE || count === 0) break;
    }
    return total;
  }

  /**
   * Daily 01:50 Nairobi (`gate-log-purge`):
   * Deletes old gate records (EXITs, ENTRYs with no remaining EXIT, walk-ins with no remaining
   * events, passes with validTo before cutoff day and no remaining events, and gate notifications)
   * per organisation according to its `gate.logRetentionMonths` setting.
   */
  async purgeExpired(now = new Date()): Promise<{ organisations: GateLogPurgeOrgResult[] }> {
    const organisations: GateLogPurgeOrgResult[] = [];

    await withoutOrgScope(async () => {
      // Find all organisations that currently have any gate records.
      const [eventOrgs, walkInOrgs, passOrgs, noticeOrgs] = await Promise.all([
        this.prisma.gateEvent.findMany({ distinct: ['orgId'], select: { orgId: true } }),
        this.prisma.walkIn.findMany({ distinct: ['orgId'], select: { orgId: true } }),
        this.prisma.visitorPass.findMany({ distinct: ['orgId'], select: { orgId: true } }),
        this.prisma.userNotification.findMany({
          where: { orgId: { not: null }, kind: { in: [...GATE_LOG_NOTICE_KINDS] } },
          distinct: ['orgId'],
          select: { orgId: true },
        }),
      ]);

      const orgIdSet = new Set<string>();
      for (const r of eventOrgs) orgIdSet.add(r.orgId);
      for (const r of walkInOrgs) orgIdSet.add(r.orgId);
      for (const r of passOrgs) orgIdSet.add(r.orgId);
      for (const r of noticeOrgs) {
        if (r.orgId) orgIdSet.add(r.orgId);
      }

      if (orgIdSet.size === 0) return;

      const orgs = await this.prisma.organization.findMany({
        where: { id: { in: [...orgIdSet] } },
        select: { id: true, settings: true },
        orderBy: [{ id: 'asc' }],
      });

      for (const org of orgs) {
        const { logRetentionMonths, visitorPhotoDays } = readGateSettings(org.settings);
        const logBounds =
          logRetentionMonths === null ? null : gateLogCutoff(now, logRetentionMonths);
        const cutoffDay = logBounds ? logBounds.cutoffDay : null;

        const counts = {
          photos: 0,
          exitEvents: 0,
          entryEvents: 0,
          walkIns: 0,
          passes: 0,
          notifications: 0,
        };

        // 0. Expired walk-in visitor photos — always runs, even when logRetentionMonths is null
        //    and even after visitorPhotos has been switched off. Runs before deleting old walk-ins
        //    so a walk-in is never removed with its stored photo left behind.
        try {
          const photoCutoff = visitorPhotoCutoff(now, visitorPhotoDays);
          const failedWalkInIds: string[] = [];
          for (;;) {
            const batch = await this.prisma.walkIn.findMany({
              where: {
                orgId: org.id,
                photoUploadId: { not: null },
                createdAt: { lt: photoCutoff },
                ...(failedWalkInIds.length > 0 ? { id: { notIn: failedWalkInIds } } : {}),
              },
              select: {
                id: true,
                photoUpload: { select: { id: true, key: true } },
              },
              take: PURGE_BATCH_SIZE,
            });
            if (batch.length === 0) break;

            for (const row of batch) {
              if (!row.photoUpload) continue;
              try {
                await this.storage.delete(row.photoUpload.key);
              } catch (err) {
                failedWalkInIds.push(row.id);
                this.logger.error(
                  { err, orgId: org.id, walkInId: row.id },
                  'Failed to delete walk-in photo from storage; leaving for next run',
                );
                continue;
              }
              await this.prisma.$transaction(async (tx) => {
                await tx.walkIn.update({
                  where: { id: row.id },
                  data: { photoUploadId: null },
                });
                await tx.upload.deleteMany({ where: { id: row.photoUpload!.id } });
              });
              counts.photos += 1;
            }
            if (batch.length < PURGE_BATCH_SIZE) break;
          }
        } catch (err) {
          this.logger.error({ err, orgId: org.id }, 'Walk-in photo purge failed for organisation');
        }

        if (logBounds) {
          const { cutoff } = logBounds;
          const cutoffDateOnly = parseDateOnly(logBounds.cutoffDay);

          try {
            // 1. EXIT events before cutoff (removes Restrict refs to ENTRY events).
            counts.exitEvents = await this.deleteInBatches(
              () =>
                this.prisma.gateEvent.findMany({
                  where: { orgId: org.id, kind: 'EXIT', at: { lt: cutoff } },
                  select: { id: true },
                  take: PURGE_BATCH_SIZE,
                }),
              (ids) => this.prisma.gateEvent.deleteMany({ where: { id: { in: ids } } }),
            );

            // 2. ENTRY events before cutoff with no EXIT left (WalkIn.entryEventId is SetNull).
            counts.entryEvents = await this.deleteInBatches(
              () =>
                this.prisma.gateEvent.findMany({
                  where: {
                    orgId: org.id,
                    kind: 'ENTRY',
                    at: { lt: cutoff },
                    exitEvent: { is: null },
                  },
                  select: { id: true },
                  take: PURGE_BATCH_SIZE,
                }),
              (ids) => this.prisma.gateEvent.deleteMany({ where: { id: { in: ids } } }),
            );

            // 3. Walk-ins created before cutoff with no gate events and no photo left (notices
            //    cascade). A photo whose file couldn't be deleted keeps its walk-in until it is.
            counts.walkIns = await this.deleteInBatches(
              () =>
                this.prisma.walkIn.findMany({
                  where: {
                    orgId: org.id,
                    photoUploadId: null,
                    createdAt: { lt: cutoff },
                    gateEvents: { none: {} },
                  },
                  select: { id: true },
                  take: PURGE_BATCH_SIZE,
                }),
              (ids) => this.prisma.walkIn.deleteMany({ where: { id: { in: ids } } }),
            );

            // 4. Passes (including cancelled) whose validTo is before cutoffDay with no gate events left.
            counts.passes = await this.deleteInBatches(
              () =>
                this.prisma.visitorPass.findMany({
                  where: {
                    orgId: org.id,
                    validTo: { lt: cutoffDateOnly },
                    gateEvents: { none: {} },
                  },
                  select: { id: true },
                  take: PURGE_BATCH_SIZE,
                }),
              (ids) => this.prisma.visitorPass.deleteMany({ where: { id: { in: ids } } }),
            );

            // 5. Gate notifications of the four visitor-naming kinds created before cutoff.
            counts.notifications = await this.deleteInBatches(
              () =>
                this.prisma.userNotification.findMany({
                  where: {
                    orgId: org.id,
                    kind: { in: [...GATE_LOG_NOTICE_KINDS] },
                    createdAt: { lt: cutoff },
                  },
                  select: { id: true },
                  take: PURGE_BATCH_SIZE,
                }),
              (ids) => this.prisma.userNotification.deleteMany({ where: { id: { in: ids } } }),
            );
          } catch (err) {
            this.logger.error({ err, orgId: org.id }, 'Gate log purge failed for organisation');
          }
        }

        const totalDeleted =
          counts.photos +
          counts.exitEvents +
          counts.entryEvents +
          counts.walkIns +
          counts.passes +
          counts.notifications;

        if (totalDeleted > 0) {
          try {
            await this.audit.record({
              action: 'gate_log.purge',
              entity: 'organization',
              entityId: org.id,
              orgId: org.id,
              actorId: null,
              after: {
                cutoffDay,
                ...counts,
              },
            });
          } catch (err) {
            this.logger.error(
              { err, orgId: org.id },
              'Failed to audit gate log purge for organisation',
            );
          }
          organisations.push({
            orgId: org.id,
            cutoffDay,
            ...counts,
          });
        }
      }
    });

    return { organisations };
  }
}

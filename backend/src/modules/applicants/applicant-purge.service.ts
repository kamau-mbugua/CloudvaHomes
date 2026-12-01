import { Injectable } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import {
  APPLICANT_NOTICE_KINDS,
  APPLICANT_RETENTION_MONTHS,
  isNoticePastRetention,
  retentionSqlUpperBound,
  shouldPurgeApplicant,
} from './application-rules.js';

const PURGE_BATCH = 500;

@Injectable()
export class ApplicantPurgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Daily 01:40 Nairobi (`applicant-purge`):
   * - deletes `REJECTED` / `WITHDRAWN` applicants whose `closedAt` is > 6 calendar months ago;
   * - deletes `CONVERTED` applicants whose tenancy has `ENDED` with `endDate` > 6 calendar months ago;
   * - deletes `CONVERTED` applicants whose tenancy was deleted (`tenancyId` null) with `convertedAt`
   *   > 6 calendar months ago;
   * - releases their `APPLICANT_DOCUMENT` uploads so `upload-cleanup` deletes the stored files;
   * - deletes staff in-app notices pointing at purged applicants, plus `APPLICANT_ENQUIRY`,
   *   `VIEWING_BOOKED`, and `APPLICATION_RECEIVED` notices older than 6 calendar months.
   *
   * Audited once per run (`applicant.purge`) with counts only (zero applicant IDs or PII).
   */
  async purgeExpired(now = new Date()): Promise<{ applicants: number; notices: number }> {
    const sqlBound = retentionSqlUpperBound(now, APPLICANT_RETENTION_MONTHS);
    let deletedApplicants = 0;
    let deletedNotices = 0;

    await withoutOrgScope(async () => {
      const candidates = await this.prisma.applicant.findMany({
        where: {
          OR: [
            {
              status: { in: ['REJECTED', 'WITHDRAWN'] },
              closedAt: { not: null, lte: sqlBound },
            },
            {
              status: 'CONVERTED',
              tenancyId: null,
              convertedAt: { not: null, lte: sqlBound },
            },
            {
              status: 'CONVERTED',
              tenancy: {
                is: {
                  status: 'ENDED',
                  endDate: { not: null, lte: sqlBound },
                },
              },
            },
          ],
        },
        select: {
          id: true,
          status: true,
          closedAt: true,
          convertedAt: true,
          tenancyId: true,
          tenancy: { select: { status: true, endDate: true } },
        },
        orderBy: [{ createdAt: 'asc' }],
        take: PURGE_BATCH * 2,
      });

      const due = candidates
        .filter((c) => shouldPurgeApplicant(c, now, APPLICANT_RETENTION_MONTHS))
        .slice(0, PURGE_BATCH);

      for (const item of due) {
        const res = await this.prisma.$transaction(async (tx) => {
          const exists = await tx.applicant.findUnique({
            where: { id: item.id },
            select: { id: true },
          });
          if (!exists) return { purged: false, notices: 0 };

          const docs = await tx.applicantDocument.findMany({
            where: { applicantId: item.id },
            select: { uploadId: true },
          });
          if (docs.length > 0) {
            await tx.upload.updateMany({
              where: { id: { in: docs.map((d) => d.uploadId) } },
              data: { attachedAt: null, createdAt: new Date(0) },
            });
          }

          await tx.applicant.delete({ where: { id: item.id } });
          const { count } = await tx.userNotification.deleteMany({
            where: { actionUrl: `/app/applicants/${item.id}` },
          });
          return { purged: true, notices: count };
        });

        if (res.purged) {
          deletedApplicants += 1;
          deletedNotices += res.notices;
        }
      }

      const oldNotices = await this.prisma.userNotification.findMany({
        where: {
          kind: { in: [...APPLICANT_NOTICE_KINDS] },
          createdAt: { lte: sqlBound },
        },
        select: { id: true, createdAt: true },
      });

      const staleNoticeIds = oldNotices
        .filter((n) => isNoticePastRetention(n.createdAt, now, APPLICANT_RETENTION_MONTHS))
        .map((n) => n.id);

      if (staleNoticeIds.length > 0) {
        const { count } = await this.prisma.userNotification.deleteMany({
          where: { id: { in: staleNoticeIds } },
        });
        deletedNotices += count;
      }

      await this.audit.record({
        action: 'applicant.purge',
        entity: 'applicant',
        entityId: null,
        actorId: null,
        orgId: null,
        after: { applicants: deletedApplicants, notices: deletedNotices },
      });
    });

    return { applicants: deletedApplicants, notices: deletedNotices };
  }
}

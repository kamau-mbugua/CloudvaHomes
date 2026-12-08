import { Inject, Injectable } from '@nestjs/common';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { todayInNairobi } from '../../billing/billing-math.js';
import { UploadsService } from '../../files/uploads.service.js';
import { tenancyScope } from '../property-scope.js';
import { ownershipTenancyError } from '../units/units.service.js';
import type { AttachAddendumSignedCopyDto, CreateLeaseAddendumDto } from './lease-addenda.dto.js';
import { validateAddendumEffectiveDate, validateAddendumInput } from './lease-addenda.rules.js';
import { renderAddendumPdf } from './lease-addendum-pdf.js';
import { readLeaseSettings } from './lease-settings.js';
import { LeaseSigningService } from './lease-signing.service.js';
import { buildLeaseMergeValues, renderTemplateClauses } from './lease-templates.rules.js';
import { TenanciesService } from './tenancies.service.js';

@Injectable()
export class LeaseAddendaService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly tenancies: TenanciesService,
    private readonly leaseSigning: LeaseSigningService,
    private readonly uploads: UploadsService,
    private readonly audit: AuditService,
  ) {}

  private validateInputOrThrow(dto: CreateLeaseAddendumDto): { title: string; clauses: string[] } {
    const checked = validateAddendumInput({ title: dto.title, clauses: dto.clauses });
    if (!checked.ok) {
      throw AppError.validation(checked.errors);
    }
    return { title: checked.title, clauses: checked.clauses };
  }

  private validateEffectiveDateOrThrow(
    effectiveDate: string | null | undefined,
    today: string,
    leaseEndDate: string | null,
  ): string | null {
    const checked = validateAddendumEffectiveDate({ effectiveDate, today, leaseEndDate });
    if (!checked.ok) {
      throw AppError.validation([checked.error]);
    }
    return checked.effectiveDate;
  }

  /** Shared renderer used by both preview and create so preview matches the frozen PDF. */
  private async renderForTenancy(
    tenancyId: string,
    input: {
      title: string;
      clauses: string[];
      effectiveDate: string | null;
      sentDay: string;
      paperSignatures?: boolean;
    },
  ): Promise<Buffer> {
    const leaseData = await this.tenancies.forLeasePdf(tenancyId);
    const t = leaseData.tenancy;
    const mergeValues = buildLeaseMergeValues({
      orgName: leaseData.org.name,
      noticeDays: leaseData.noticeDays ?? 30,
      landlordName: t.unit.property.landlordName,
      propertyName: t.unit.property.name,
      unitNumber: t.unit.number,
      tenantFirstName: t.tenant.firstName,
      tenantLastName: t.tenant.lastName,
      tenantCode: t.tenant.code,
      rentAmount: t.rentAmount,
      depositHeld: t.depositHeld,
      billingDay: t.billingDay,
      startDate: t.startDate,
      leaseEndDate: t.endDate,
    });
    const mergedClauses = renderTemplateClauses(input.clauses, mergeValues);

    return renderAddendumPdf({
      org: leaseData.org,
      tenancy: {
        startDate: t.startDate,
        leaseEndDate: t.endDate,
        unit: {
          number: t.unit.number,
          floor: t.unit.floor,
          unitType: t.unit.unitType,
          property: {
            code: t.unit.property.code,
            name: t.unit.property.name,
            county: t.unit.property.county,
            area: t.unit.property.area,
            landlordName: t.unit.property.landlordName,
          },
        },
        tenant: {
          code: t.tenant.code,
          firstName: t.tenant.firstName,
          lastName: t.tenant.lastName,
          phone: t.tenant.phone,
          email: t.tenant.email,
          kraPin: t.tenant.kraPin,
          idNumberHint: t.tenant.idNumberHint,
        },
      },
      sentDay: input.sentDay,
      title: input.title,
      clauses: mergedClauses,
      effectiveDate: input.effectiveDate,
      paperSignatures: input.paperSignatures,
    });
  }

  private async userSummary(userId: string) {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, firstName: true, lastName: true },
    });
    return u ? { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() } : { id: userId, name: '' };
  }

  // ── Staff routes ──

  async create(tenancyId: string, dto: CreateLeaseAddendumDto) {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { kind: true, settings: true },
    });
    if (org.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }

    if (readLeaseSettings(org.settings).eSignEnabled) {
      return this.leaseSigning.createForAddendum(tenancyId, {
        validateAndRender: async ({ tenancy, now }) => {
          const { title, clauses } = this.validateInputOrThrow(dto);
          const today = todayInNairobi(now);
          const leaseEndDay = formatDateOnlyOrNull(tenancy.leaseEndDate);
          const effectiveDate = this.validateEffectiveDateOrThrow(
            dto.effectiveDate,
            today,
            leaseEndDay,
          );
          const pdfBytes = await this.renderForTenancy(tenancy.id, {
            title,
            clauses,
            effectiveDate,
            sentDay: today,
          });
          return { title, clauses, effectiveDate, pdfBytes };
        },
      });
    }

    // E-signing is off -> create a paper addendum (frozen PDF with signature boxes, no SMS, no in-flight limit)
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true, status: true, leaseEndDate: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE' && tenancy.status !== 'NOTICE') {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can have a lease addendum.',
        'TENANCY_NOT_CURRENT',
      );
    }

    const { title, clauses } = this.validateInputOrThrow(dto);
    const now = new Date();
    const today = todayInNairobi(now);
    const effectiveDate = this.validateEffectiveDateOrThrow(
      dto.effectiveDate,
      today,
      formatDateOnlyOrNull(tenancy.leaseEndDate),
    );
    const pdfBytes = await this.renderForTenancy(tenancy.id, {
      title,
      clauses,
      effectiveDate,
      sentDay: today,
      paperSignatures: true,
    });
    const stored = await this.uploads.storeGenerated('LEASE_DOCUMENT', 'application/pdf', pdfBytes);

    const addendum = await this.db.$transaction(async (tx) => {
      await this.uploads.attach(tx, stored.id, 'LEASE_DOCUMENT', 'document');
      const row = await tx.leaseAddendum.create({
        data: {
          orgId: ctx.orgId,
          tenancyId: tenancy.id,
          title,
          clauses,
          effectiveDate: effectiveDate ? parseDateOnly(effectiveDate) : null,
          createdById: ctx.userId,
          documentUploadId: stored.id,
        },
      });
      await this.audit.record(
        {
          action: 'lease_addendum.created',
          entity: 'lease_addendum',
          entityId: row.id,
          after: {
            tenancyId: tenancy.id,
            mode: 'PAPER',
            title,
            effectiveDate,
            clauseCount: clauses.length,
            documentUploadId: stored.id,
          },
        },
        tx,
      );
      return row;
    });

    const createdBy = await this.userSummary(ctx.userId);
    return {
      id: addendum.id,
      tenancyId: tenancy.id,
      mode: 'PAPER' as const,
      title: addendum.title,
      clauses,
      effectiveDate,
      createdBy,
      createdAt: addendum.createdAt,
      hasDocument: true,
      hasSignedCopy: false,
      signedUploadedAt: null,
      signedUploadedBy: null,
      withdrawnAt: null,
      withdrawnBy: null,
      request: null,
    };
  }

  async preview(tenancyId: string, dto: CreateLeaseAddendumDto): Promise<Buffer> {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { kind: true, settings: true },
    });
    if (org.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }

    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true, status: true, leaseEndDate: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE' && tenancy.status !== 'NOTICE') {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can have a lease addendum.',
        'TENANCY_NOT_CURRENT',
      );
    }

    const { title, clauses } = this.validateInputOrThrow(dto);
    const today = todayInNairobi();
    const effectiveDate = this.validateEffectiveDateOrThrow(
      dto.effectiveDate,
      today,
      formatDateOnlyOrNull(tenancy.leaseEndDate),
    );
    const eSignEnabled = readLeaseSettings(org.settings).eSignEnabled;
    return this.renderForTenancy(tenancy.id, {
      title,
      clauses,
      effectiveDate,
      sentDay: today,
      paperSignatures: !eSignEnabled,
    });
  }

  async listForTenancy(tenancyId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const now = new Date();
    // Lazily expire any stale open ADDENDUM requests on this tenancy
    await this.db.signatureRequest.updateMany({
      where: {
        tenancyId: tenancy.id,
        kind: 'ADDENDUM',
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    const rows = await this.db.leaseAddendum.findMany({
      where: { tenancyId: tenancy.id },
      include: {
        signatureRequest: true,
      },
      orderBy: [{ createdAt: 'desc' }],
    });
    if (rows.length === 0) return [];

    const userIds = [
      ...new Set(
        rows.flatMap((r) => {
          const ids = [r.createdById];
          if (r.signatureRequest?.countersignedById) {
            ids.push(r.signatureRequest.countersignedById);
          }
          if (r.signedUploadedById) ids.push(r.signedUploadedById);
          if (r.withdrawnById) ids.push(r.withdrawnById);
          return ids;
        }),
      ),
    ];
    const reqIds = rows
      .map((r) => r.signatureRequest?.id)
      .filter((id): id is string => Boolean(id));

    const [users, sigs] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true },
      }),
      reqIds.length > 0
        ? this.db.signature.findMany({
            where: {
              subjectType: 'LEASE',
              subjectId: { in: reqIds },
              supersededAt: null,
            },
            select: { subjectId: true, typedName: true, signedAt: true },
          })
        : Promise.resolve([]),
    ]);

    const userMap = new Map(
      users.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }]),
    );
    const sigMap = new Map(sigs.map((s) => [s.subjectId, s]));

    return rows.map((r) => {
      const req = r.signatureRequest;
      const sig = req ? sigMap.get(req.id) : undefined;
      return {
        id: r.id,
        tenancyId: r.tenancyId,
        mode: (req ? 'E_SIGN' : 'PAPER') as 'E_SIGN' | 'PAPER',
        title: r.title,
        clauses: Array.isArray(r.clauses)
          ? r.clauses.filter((c): c is string => typeof c === 'string')
          : [],
        effectiveDate: formatDateOnlyOrNull(r.effectiveDate),
        createdBy: userMap.get(r.createdById) ?? { id: r.createdById, name: '' },
        createdAt: r.createdAt,
        hasDocument: Boolean(r.documentUploadId),
        hasSignedCopy: Boolean(r.signedUploadId),
        signedUploadedAt: r.signedUploadedAt,
        signedUploadedBy: r.signedUploadedById
          ? (userMap.get(r.signedUploadedById) ?? { id: r.signedUploadedById, name: '' })
          : null,
        withdrawnAt: r.withdrawnAt,
        withdrawnBy: r.withdrawnById
          ? (userMap.get(r.withdrawnById) ?? { id: r.withdrawnById, name: '' })
          : null,
        request: req
          ? {
              id: req.id,
              status: req.status,
              sentAt: req.sentAt,
              viewedAt: req.viewedAt,
              signedAt: req.signedAt,
              countersignedAt: req.countersignedAt,
              countersignedBy: req.countersignedById
                ? (userMap.get(req.countersignedById) ?? { id: req.countersignedById, name: '' })
                : null,
              declinedAt: req.declinedAt,
              declineReason: req.declineReason,
              cancelledAt: req.cancelledAt,
              expiresAt: req.expiresAt,
              hasFinal: Boolean(req.finalUploadId),
              signature: sig ? { typedName: sig.typedName, signedAt: sig.signedAt } : null,
            }
          : null,
      };
    });
  }

  async paperPdf(tenancyId: string, addendumId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const row = await this.db.leaseAddendum.findFirst({
      where: { id: addendumId, tenancyId: tenancy.id },
      include: { signatureRequest: { select: { id: true } } },
    });
    if (!row || row.signatureRequest || !row.documentUploadId) {
      throw AppError.notFound('Lease addendum PDF');
    }
    return this.uploads.signatureRequestPdfContent(row.orgId, row.documentUploadId);
  }

  async attachSignedCopy(tenancyId: string, addendumId: string, dto: AttachAddendumSignedCopyDto) {
    const ctx = orgContext();
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true, status: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE' && tenancy.status !== 'NOTICE') {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can take a signed addendum copy.',
        'TENANCY_NOT_CURRENT',
      );
    }

    const before = await this.db.leaseAddendum.findFirst({
      where: { id: addendumId, tenancyId: tenancy.id },
      include: { signatureRequest: { select: { id: true } } },
    });
    if (!before) throw AppError.notFound('Lease addendum');
    if (before.signatureRequest) {
      throw AppError.conflict(
        'Only a paper addendum can take an uploaded signed copy.',
        'ADDENDUM_NOT_PAPER',
      );
    }
    if (before.withdrawnAt) {
      throw AppError.conflict(
        'This addendum has been withdrawn and cannot take a signed copy.',
        'ADDENDUM_WITHDRAWN',
      );
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      const claimed = await tx.leaseAddendum.updateMany({
        where: {
          id: before.id,
          tenancyId: tenancy.id,
          withdrawnAt: null,
          signedUploadId: before.signedUploadId,
        },
        data: {
          signedUploadId: dto.uploadId,
          signedUploadedAt: now,
          signedUploadedById: ctx.userId,
        },
      });
      if (claimed.count === 0) {
        const cur = await tx.leaseAddendum.findUnique({
          where: { id: before.id },
          select: { withdrawnAt: true },
        });
        if (cur?.withdrawnAt) {
          throw AppError.conflict(
            'This addendum has been withdrawn and cannot take a signed copy.',
            'ADDENDUM_WITHDRAWN',
          );
        }
        throw AppError.conflict(
          'This addendum changed while uploading the signed copy. Try again.',
          'ADDENDUM_CHANGED',
        );
      }

      await this.uploads.attach(tx, dto.uploadId, 'LEASE_DOCUMENT', 'uploadId');
      if (before.signedUploadId && before.signedUploadId !== dto.uploadId) {
        await tx.upload.updateMany({
          where: { id: before.signedUploadId },
          data: { attachedAt: null },
        });
      }

      await this.audit.record(
        {
          action: 'lease_addendum.signed_copy_uploaded',
          entity: 'lease_addendum',
          entityId: before.id,
          before: { signedUploadId: before.signedUploadId },
          after: {
            tenancyId: tenancy.id,
            signedUploadId: dto.uploadId,
            signedUploadedAt: now,
          },
        },
        tx,
      );
    });

    const signedUploadedBy = await this.userSummary(ctx.userId);
    return {
      id: before.id,
      tenancyId: tenancy.id,
      mode: 'PAPER' as const,
      hasSignedCopy: true,
      signedUploadedAt: now,
      signedUploadedBy,
    };
  }

  async signedCopy(tenancyId: string, addendumId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const row = await this.db.leaseAddendum.findFirst({
      where: { id: addendumId, tenancyId: tenancy.id },
      include: { signatureRequest: { select: { id: true } } },
    });
    if (!row || row.signatureRequest || !row.signedUploadId) {
      throw AppError.notFound('Signed addendum copy');
    }
    return this.uploads.signatureRequestPdfContent(row.orgId, row.signedUploadId);
  }

  async withdraw(tenancyId: string, addendumId: string) {
    const ctx = orgContext();
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const before = await this.db.leaseAddendum.findFirst({
      where: { id: addendumId, tenancyId: tenancy.id },
      include: { signatureRequest: { select: { id: true } } },
    });
    if (!before) throw AppError.notFound('Lease addendum');
    if (before.signatureRequest) {
      throw AppError.conflict(
        'Only a paper addendum can be withdrawn. Cancel the signing request instead.',
        'ADDENDUM_NOT_PAPER',
      );
    }
    if (before.signedUploadId) {
      throw AppError.conflict(
        'This addendum already has a signed copy and cannot be withdrawn.',
        'ADDENDUM_SIGNED_COPY_EXISTS',
      );
    }
    if (before.withdrawnAt) {
      throw AppError.conflict('This addendum has already been withdrawn.', 'ADDENDUM_WITHDRAWN');
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      const claimed = await tx.leaseAddendum.updateMany({
        where: {
          id: before.id,
          tenancyId: tenancy.id,
          signedUploadId: null,
          withdrawnAt: null,
        },
        data: {
          withdrawnAt: now,
          withdrawnById: ctx.userId,
        },
      });
      if (claimed.count === 0) {
        const cur = await tx.leaseAddendum.findUnique({
          where: { id: before.id },
          select: { signedUploadId: true },
        });
        if (cur?.signedUploadId) {
          throw AppError.conflict(
            'This addendum already has a signed copy and cannot be withdrawn.',
            'ADDENDUM_SIGNED_COPY_EXISTS',
          );
        }
        throw AppError.conflict('This addendum has already been withdrawn.', 'ADDENDUM_WITHDRAWN');
      }

      await this.audit.record(
        {
          action: 'lease_addendum.withdrawn',
          entity: 'lease_addendum',
          entityId: before.id,
          after: {
            tenancyId: tenancy.id,
            withdrawnAt: now,
          },
        },
        tx,
      );
    });

    const withdrawnBy = await this.userSummary(ctx.userId);
    return {
      id: before.id,
      tenancyId: tenancy.id,
      mode: 'PAPER' as const,
      withdrawnAt: now,
      withdrawnBy,
    };
  }

  // ── Tenant portal helpers (called inside TenantPortalService.as + ownTenancy) ──

  async listCompletedForTenancy(tenancyId: string) {
    const rows = await this.db.leaseAddendum.findMany({
      where: {
        tenancyId,
        OR: [
          {
            signatureRequest: {
              status: 'COMPLETED',
              finalUploadId: { not: null },
            },
          },
          {
            signatureRequest: { is: null },
            signedUploadId: { not: null },
            withdrawnAt: null,
          },
        ],
      },
      include: {
        signatureRequest: {
          select: { countersignedAt: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    return rows.map((r) => ({
      id: r.id,
      mode: (r.signatureRequest ? 'E_SIGN' : 'PAPER') as 'E_SIGN' | 'PAPER',
      title: r.title,
      effectiveDate: r.effectiveDate ? formatDateOnly(r.effectiveDate) : null,
      countersignedAt: r.signatureRequest?.countersignedAt ?? null,
      signedUploadedAt: r.signatureRequest ? null : r.signedUploadedAt,
    }));
  }

  async completedFinalPdf(tenancyId: string, addendumId: string) {
    const row = await this.db.leaseAddendum.findFirst({
      where: {
        id: addendumId,
        tenancyId,
        OR: [
          {
            signatureRequest: {
              status: 'COMPLETED',
              finalUploadId: { not: null },
            },
          },
          {
            signatureRequest: { is: null },
            signedUploadId: { not: null },
            withdrawnAt: null,
          },
        ],
      },
      include: {
        signatureRequest: {
          select: { orgId: true, finalUploadId: true },
        },
      },
    });
    const uploadId = row?.signatureRequest?.finalUploadId ?? row?.signedUploadId;
    if (!row || !uploadId) {
      throw AppError.notFound('Lease addendum');
    }
    return this.uploads.signatureRequestPdfContent(row.orgId, uploadId);
  }
}

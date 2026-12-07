import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, formatDateOnlyOrNull } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { orgContext } from '../../auth/decorators.js';
import { todayInNairobi } from '../../billing/billing-math.js';
import { UploadsService } from '../../files/uploads.service.js';
import { tenancyScope } from '../property-scope.js';
import { ownershipTenancyError } from '../units/units.service.js';
import { validateAddendumEffectiveDate, validateAddendumInput } from './lease-addenda.rules.js';
import { renderAddendumPdf } from './lease-addendum-pdf.js';
import type { CreateLeaseAddendumDto } from './lease-addenda.dto.js';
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

  /** Shared renderer used by both preview and send so preview matches the frozen PDF. */
  private async renderForTenancy(
    tenancyId: string,
    input: { title: string; clauses: string[]; effectiveDate: string | null; sentDay: string },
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
    });
  }

  // ── Staff routes ──

  async create(tenancyId: string, dto: CreateLeaseAddendumDto) {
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

  async preview(tenancyId: string, dto: CreateLeaseAddendumDto): Promise<Buffer> {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { kind: true, settings: true },
    });
    if (org.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }
    if (!readLeaseSettings(org.settings).eSignEnabled) {
      throw AppError.conflict(
        'Electronic lease signing is switched off for this organisation.',
        'E_SIGNING_OFF',
      );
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
    return this.renderForTenancy(tenancy.id, {
      title,
      clauses,
      effectiveDate,
      sentDay: today,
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
        title: r.title,
        clauses: Array.isArray(r.clauses)
          ? r.clauses.filter((c): c is string => typeof c === 'string')
          : [],
        effectiveDate: formatDateOnlyOrNull(r.effectiveDate),
        createdBy: userMap.get(r.createdById) ?? { id: r.createdById, name: '' },
        createdAt: r.createdAt,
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

  // ── Tenant portal helpers (called inside TenantPortalService.as + ownTenancy) ──

  async listCompletedForTenancy(tenancyId: string) {
    const rows = await this.db.leaseAddendum.findMany({
      where: {
        tenancyId,
        signatureRequest: {
          status: 'COMPLETED',
          finalUploadId: { not: null },
        },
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
      title: r.title,
      effectiveDate: r.effectiveDate ? formatDateOnly(r.effectiveDate) : null,
      countersignedAt: r.signatureRequest?.countersignedAt ?? null,
    }));
  }

  async completedFinalPdf(tenancyId: string, addendumId: string) {
    const row = await this.db.leaseAddendum.findFirst({
      where: {
        id: addendumId,
        tenancyId,
        signatureRequest: {
          status: 'COMPLETED',
          finalUploadId: { not: null },
        },
      },
      include: {
        signatureRequest: {
          select: { orgId: true, finalUploadId: true },
        },
      },
    });
    if (!row?.signatureRequest?.finalUploadId) {
      throw AppError.notFound('Lease addendum');
    }
    return this.uploads.signatureRequestPdfContent(
      row.signatureRequest.orgId,
      row.signatureRequest.finalUploadId,
    );
  }
}

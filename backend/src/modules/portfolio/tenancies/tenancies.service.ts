import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { paginated } from '../../../common/http/response.js';
import type { Prisma, TenancyStatus } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext, requireStepUp } from '../../auth/decorators.js';
import { UploadsService } from '../../files/uploads.service.js';
import { formatKesMinor, NotificationsService } from '../../notifications/notifications.service.js';
import { readOrgDocumentInstructions } from '../../../common/pdf/pdf.js';
// Pure date helpers only — no billing module dependency.
import { addDays, noticeTerms, todayInNairobi } from '../../billing/billing-math.js';
import {
  CONSENT_REQUEST_DAYS,
  OPEN_INSURANCE_REFERRAL_STATUSES,
  isRentGuaranteeAvailable,
  policyStatusOf,
} from '../../partners/partners.rules.js';
import { normalizePhone } from '../../auth/identifiers.js';
import { tenancyScope } from '../property-scope.js';
import { mapTenantConflict, TenantsService } from '../tenants/tenants.service.js';
import { WebhookOutbox } from '../../webhooks/webhook-outbox.service.js';
import {
  lockUnit,
  OCCUPYING,
  OWNING,
  ownershipTenancyError,
  UnitsService,
} from '../units/units.service.js';
import type { LeasePdfInput } from './lease-pdf.js';
import { buildLeaseMergeValues, renderTemplateClauses } from './lease-templates.rules.js';
import type {
  AddUnitOwnerDto,
  AttachLeaseDocumentDto,
  CreateTenancyDto,
  EndOwnershipDto,
  ListTenanciesQueryDto,
  MoveOutDto,
  NoticeDto,
  UpdateTenancyDto,
} from './tenancies.dto.js';

const INCLUDE = {
  tenant: {
    select: {
      id: true,
      code: true,
      firstName: true,
      lastName: true,
      companyName: true,
      phone: true,
      organization: { select: { noticeDays: true } },
    },
  },
  unit: {
    select: { id: true, number: true, property: { select: { id: true, code: true, name: true } } },
  },
  rentChanges: {
    where: { appliedAt: null },
    orderBy: { effectivePeriod: 'asc' },
    select: { id: true, effectivePeriod: true, newRent: true, note: true, createdAt: true },
  },
  finalBillInvoice: { select: { id: true, number: true } },
  applicant: { select: { id: true } },
  leaseTemplate: { select: { id: true, name: true } },
  signatureRequests: {
    where: { status: 'COMPLETED' },
    select: { finalUploadId: true },
  },
} satisfies Prisma.TenancyInclude;

type TenancyRow = Prisma.TenancyGetPayload<{ include: typeof INCLUDE }>;

/** Rent is billed on the move-in day of the month, capped at 28 so every month has it. */
export function defaultBillingDay(start: Date): number {
  return Math.min(start.getUTCDate(), 28);
}

function toTenancy(t: TenancyRow) {
  const { organization, ...tenant } = t.tenant;
  return {
    id: t.id,
    kind: t.kind,
    quotaBps: t.quotaBps,
    status: t.status,
    rentAmount: t.rentAmount,
    billingDay: t.billingDay,
    startDate: formatDateOnly(t.startDate),
    endDate: formatDateOnlyOrNull(t.endDate),
    leaseEndDate: formatDateOnlyOrNull(t.leaseEndDate),
    /** Scheduled rent changes not applied yet, earliest first (phase 13). */
    rentChanges: t.rentChanges,
    noticeGivenAt: t.noticeGivenAt,
    /** Phase 14: who gave notice, this tenancy's own minimum, rent in lieu, forwarding number. */
    noticeSource: t.noticeSource,
    noticeDays: t.noticeDays,
    orgNoticeDays: organization.noticeDays,
    noticeEndsOn: formatDateOnlyOrNull(t.noticeEndsOn),
    forwardingPhone: t.forwardingPhone,
    depositHeld: t.depositHeld,
    moveOutReason: t.moveOutReason,
    hasSignedLease: Boolean(t.leaseUploadId),
    leaseESigned: Boolean(
      t.leaseUploadId && t.signatureRequests.some((r) => r.finalUploadId === t.leaseUploadId),
    ),
    leaseTemplate: t.leaseTemplate ? { id: t.leaseTemplate.id, name: t.leaseTemplate.name } : null,
    finalBillInvoiceId: t.finalBillInvoiceId,
    finalBillInvoiceNumber: t.finalBillInvoice?.number ?? null,
    finalBillSkippedReason: t.finalBillSkippedReason,
    applicantId: t.applicant?.id ?? null,
    tenant,
    unit: t.unit,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function snapshot(t: TenancyRow) {
  return {
    tenantId: t.tenantId,
    tenantCode: t.tenant.code,
    unitId: t.unitId,
    unitNumber: t.unit.number,
    propertyCode: t.unit.property.code,
    kind: t.kind,
    quotaBps: t.quotaBps,
    status: t.status,
    rentAmount: t.rentAmount,
    billingDay: t.billingDay,
    startDate: formatDateOnly(t.startDate),
    endDate: formatDateOnlyOrNull(t.endDate),
    leaseEndDate: formatDateOnlyOrNull(t.leaseEndDate),
    depositHeld: t.depositHeld,
    moveOutReason: t.moveOutReason,
    noticeSource: t.noticeSource,
    noticeDays: t.noticeDays,
    noticeEndsOn: formatDateOnlyOrNull(t.noticeEndsOn),
  };
}

const unitOccupied = () => AppError.conflict('Someone already lives in this unit', 'UNIT_OCCUPIED');
const tenancyEnded = () =>
  AppError.conflict('This tenancy has ended and can no longer change', 'TENANCY_ENDED');

export interface MovedInTenancy {
  id: string;
  tenantId: string;
  unitId: string;
  rentAmount: bigint;
  startDate: Date;
  unit: { propertyId: string };
}

/**
 * Runs inside the move-in transaction (billing issues the move-in invoice here; vacancies
 * auto-close here and can return a post-commit callback for best-effort SMS notices).
 */
export type MoveInHook = (
  tx: Tx,
  tenancy: MovedInTenancy,
  wanted: boolean | undefined,
) => Promise<(() => Promise<void>) | void>;

/**
 * Who lives where, and when (design §5.1): move-in, notice, move-out. One current
 * (ACTIVE/NOTICE) tenancy per unit, enforced by a row lock here and a partial unique index.
 */
@Injectable()
export class TenanciesService {
  private readonly logger = new Logger(TenanciesService.name);
  private readonly moveInHooks: MoveInHook[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly units: UnitsService,
    private readonly tenants: TenantsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly uploads?: UploadsService,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  /** Lets later modules join the move-in transaction without portfolio depending on them. */
  onMoveIn(hook: MoveInHook): void {
    this.moveInHooks.push(hook);
  }

  private async pendingOwnerFinalBillIds(since: Date, propertyId?: string): Promise<string[]> {
    const candidates = await this.db.tenancy.findMany({
      where: {
        AND: [
          tenancyScope(),
          propertyId ? { unit: { propertyId } } : {},
          { kind: 'OWNERSHIP', status: 'ENDED', endDate: { gte: since } },
          { finalBillInvoiceId: null, finalBillSkippedReason: null },
          {
            unit: {
              meters: {
                some: {
                  status: 'ACTIVE',
                  chargeType: {
                    status: 'ACTIVE',
                    kind: 'METERED',
                    billTo: { in: ['OWNER', 'OCCUPANT_OR_OWNER'] },
                  },
                },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        endDate: true,
        unit: {
          select: {
            meters: {
              where: { status: 'ACTIVE' },
              select: {
                chargeType: { select: { status: true, kind: true, billTo: true } },
              },
            },
            tenancies: {
              where: { kind: 'OCCUPANCY' },
              select: { status: true, startDate: true, endDate: true },
            },
          },
        },
      },
    });
    return candidates
      .filter((t) => {
        if (!t.endDate) return false;
        const end = t.endDate;
        const hadOccupant = t.unit.tenancies.some(
          (occ) =>
            occ.startDate <= end &&
            ((occ.status !== 'ENDED' && occ.endDate === null) ||
              (occ.endDate !== null && occ.endDate >= end)),
        );
        return t.unit.meters.some((m) => {
          const ct = m.chargeType;
          if (ct.status !== 'ACTIVE' || ct.kind !== 'METERED') return false;
          if (ct.billTo === 'OWNER') return true;
          return ct.billTo === 'OCCUPANT_OR_OWNER' && !hadOccupant;
        });
      })
      .map((t) => t.id);
  }

  async list(q: ListTenanciesQueryDto) {
    const term = q.q?.trim();
    const finalBillSince = addDays(parseDateOnly(todayInNairobi()), -60);
    const pendingOwnerIds =
      q.finalBill === 'pending'
        ? await this.pendingOwnerFinalBillIds(finalBillSince, q.propertyId)
        : [];
    const where: Prisma.TenancyWhereInput = {
      AND: [
        tenancyScope(),
        q.status ? { status: q.status } : {},
        q.propertyId ? { unit: { propertyId: q.propertyId } } : {},
        q.unitId ? { unitId: q.unitId } : {},
        q.tenantId ? { tenantId: q.tenantId } : {},
        q.leaving !== undefined
          ? {
              kind: 'OCCUPANCY',
              status: 'NOTICE',
              endDate: { lte: addDays(parseDateOnly(todayInNairobi()), q.leaving) },
            }
          : {},
        q.depositHeld ? { kind: 'OCCUPANCY', status: 'ENDED', depositHeld: { gt: 0n } } : {},
        q.depositDispute ? { kind: 'OCCUPANCY', depositSettlement: { status: 'DISPUTED' } } : {},
        q.depositToApprove
          ? { kind: 'OCCUPANCY', status: 'ENDED', depositSettlement: { status: 'AGREED' } }
          : {},
        q.finalBill === 'pending'
          ? {
              OR: [
                {
                  kind: 'OCCUPANCY',
                  status: 'ENDED',
                  endDate: { gte: finalBillSince },
                  finalBillInvoiceId: null,
                  finalBillSkippedReason: null,
                  unit: {
                    meters: {
                      some: {
                        status: 'ACTIVE',
                        chargeType: {
                          status: 'ACTIVE',
                          kind: 'METERED',
                          billTo: { in: ['OCCUPANT', 'OCCUPANT_OR_OWNER'] },
                        },
                      },
                    },
                  },
                },
                ...(pendingOwnerIds.length > 0 ? [{ id: { in: pendingOwnerIds } }] : []),
              ],
            }
          : {},
        q.expiring
          ? {
              ...OCCUPYING,
              leaseEndDate: { lte: addDays(parseDateOnly(todayInNairobi()), q.expiring) },
            }
          : {},
        term
          ? {
              OR: [
                { unit: { number: { contains: term, mode: 'insensitive' } } },
                {
                  tenant: {
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                      { code: { contains: term, mode: 'insensitive' } },
                      { phone: { contains: term.replace(/\s/g, '') } },
                    ],
                  },
                },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.tenancy.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.tenancy.count({ where }),
    ]);
    return paginated(rows.map(toTenancy), total, q);
  }

  async get(id: string) {
    const row = await this.find(id);
    const today = todayInNairobi();

    // Phase 23, slice 4 & 5:
    // - contentsInsurance: latest CONTENTS_INSURANCE policy whose consent stands.
    // - rentGuarantee: availability, latest request, insurer decision (once agreed),
    //   and latest RENT_GUARANTEE_INSURANCE policy (stays visible even if consent withdrawn).
    // Never select or return payload, consent, commission, premium, sumInsured, or partnerId.
    const [
      contentsPolicy,
      rgOrgProduct,
      rgPartner,
      rgLatestRequest,
      rgOpenReqCount,
      rgOpenRefCount,
      rgPolicies,
    ] = await Promise.all([
      this.db.insurancePolicy.findFirst({
        where: {
          tenancyId: id,
          product: 'CONTENTS_INSURANCE',
          referral: { consent: { withdrawnAt: null } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          insurerName: true,
          policyNumber: true,
          coverStart: true,
          coverEnd: true,
          cancelledOn: true,
        },
      }),
      this.db.orgFinancialProduct.findFirst({
        where: { product: 'RENT_GUARANTEE_INSURANCE' },
        select: { id: true },
      }),
      this.db.financialPartner.findFirst({
        where: { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
        select: { id: true, name: true, lenderName: true },
      }),
      this.db.partnerConsentRequest.findFirst({
        where: { tenancyId: id, product: 'RENT_GUARANTEE_INSURANCE' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          status: true,
          requestedAt: true,
          expiresAt: true,
          answeredAt: true,
          partner: { select: { name: true, lenderName: true } },
          referral: {
            select: {
              status: true,
              partnerLink: true,
              partnerMessage: true,
            },
          },
        },
      }),
      this.db.partnerConsentRequest.count({
        where: { tenancyId: id, product: 'RENT_GUARANTEE_INSURANCE', status: 'REQUESTED' },
      }),
      this.db.referral.count({
        where: {
          tenancyId: id,
          product: 'RENT_GUARANTEE_INSURANCE',
          status: { in: [...OPEN_INSURANCE_REFERRAL_STATUSES] },
        },
      }),
      this.db.insurancePolicy.findMany({
        where: { tenancyId: id, product: 'RENT_GUARANTEE_INSURANCE' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          insurerName: true,
          policyNumber: true,
          coverStart: true,
          coverEnd: true,
          cancelledOn: true,
        },
      }),
    ]);

    const formatOrgPolicy = (p: {
      insurerName: string;
      policyNumber: string;
      coverStart: Date;
      coverEnd: Date;
      cancelledOn: Date | null;
    }) => {
      const coverStart = formatDateOnly(p.coverStart);
      const coverEnd = formatDateOnly(p.coverEnd);
      const cancelledOn = p.cancelledOn ? formatDateOnly(p.cancelledOn) : null;
      return {
        insurerName: p.insurerName,
        policyNumber: p.policyNumber,
        coverStart,
        coverEnd,
        status: policyStatusOf({ coverEnd, cancelledOn }, today),
      };
    };

    const contentsInsurance = contentsPolicy ? formatOrgPolicy(contentsPolicy) : null;

    const rgPolicyInputs = rgPolicies.map((p) => ({
      product: 'RENT_GUARANTEE_INSURANCE' as const,
      coverEnd: formatDateOnly(p.coverEnd),
      cancelledOn: p.cancelledOn ? formatDateOnly(p.cancelledOn) : null,
    }));

    const available = isRentGuaranteeAvailable({
      orgProductEnabled: Boolean(rgOrgProduct),
      partnerEnabled: Boolean(rgPartner),
      tenancyStatus: row.status,
      tenancyKind: row.kind,
      hasOpenRequest: rgOpenReqCount > 0,
      hasOpenReferral: rgOpenRefCount > 0,
      policies: rgPolicyInputs,
      today,
    });

    const latestRgPolicy = rgPolicies[0] ? formatOrgPolicy(rgPolicies[0]) : null;
    const rentGuarantee = {
      available,
      request: rgLatestRequest
        ? {
            id: rgLatestRequest.id,
            status: rgLatestRequest.status,
            insurerName: rgLatestRequest.partner.lenderName || rgLatestRequest.partner.name,
            requestedAt: rgLatestRequest.requestedAt.toISOString(),
            expiresAt: rgLatestRequest.expiresAt.toISOString(),
            answeredAt: rgLatestRequest.answeredAt
              ? rgLatestRequest.answeredAt.toISOString()
              : null,
          }
        : null,
      decision:
        rgLatestRequest?.status === 'AGREED' && rgLatestRequest.referral
          ? {
              status: rgLatestRequest.referral.status,
              partnerLink: rgLatestRequest.referral.partnerLink,
              partnerMessage: rgLatestRequest.referral.partnerMessage,
            }
          : null,
      policy: latestRgPolicy,
    };

    return { ...toTenancy(row), contentsInsurance, rentGuarantee };
  }

  /**
   * Phase 23, slice 5 (§2): staff request tenant consent for rent-guarantee cover on a tenancy.
   * Requires tenancies:update, step-up code, property scope, and is audited.
   */
  async requestRentGuarantee(id: string) {
    requireStepUp();
    const ctx = orgContext();
    const row = await this.find(id);
    const today = todayInNairobi();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONSENT_REQUEST_DAYS * 86_400_000);

    let created: {
      id: string;
      status: string;
      requestedAt: Date;
      expiresAt: Date;
      answeredAt: Date | null;
      insurerName: string;
    };

    try {
      created = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "tenancies" WHERE id = ${id}::uuid FOR UPDATE`;

        const [liveTenancy, orgProduct, partner, openReqCount, openRefCount, rgPolicies] =
          await Promise.all([
            tx.tenancy.findUnique({
              where: { id },
              select: { status: true, kind: true },
            }),
            tx.orgFinancialProduct.findFirst({
              where: { product: 'RENT_GUARANTEE_INSURANCE' },
              select: { id: true },
            }),
            tx.financialPartner.findFirst({
              where: { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
              select: { id: true, name: true, lenderName: true },
            }),
            tx.partnerConsentRequest.count({
              where: { tenancyId: id, product: 'RENT_GUARANTEE_INSURANCE', status: 'REQUESTED' },
            }),
            tx.referral.count({
              where: {
                tenancyId: id,
                product: 'RENT_GUARANTEE_INSURANCE',
                status: { in: [...OPEN_INSURANCE_REFERRAL_STATUSES] },
              },
            }),
            tx.insurancePolicy.findMany({
              where: { tenancyId: id, product: 'RENT_GUARANTEE_INSURANCE' },
              select: { coverEnd: true, cancelledOn: true },
            }),
          ]);

        const ok =
          liveTenancy &&
          partner &&
          isRentGuaranteeAvailable({
            orgProductEnabled: Boolean(orgProduct),
            partnerEnabled: true,
            tenancyStatus: liveTenancy.status,
            tenancyKind: liveTenancy.kind,
            hasOpenRequest: openReqCount > 0,
            hasOpenReferral: openRefCount > 0,
            policies: rgPolicies.map((p) => ({
              product: 'RENT_GUARANTEE_INSURANCE' as const,
              coverEnd: formatDateOnly(p.coverEnd),
              cancelledOn: p.cancelledOn ? formatDateOnly(p.cancelledOn) : null,
            })),
            today,
          });

        if (!ok) {
          throw AppError.conflict(
            'Rent-guarantee cover is not available for this tenancy right now.',
            'RENT_GUARANTEE_NOT_AVAILABLE',
          );
        }

        const reqRow = await tx.partnerConsentRequest.create({
          data: {
            orgId: ctx.orgId,
            tenancyId: id,
            tenantId: row.tenantId,
            partnerId: partner.id,
            product: 'RENT_GUARANTEE_INSURANCE',
            requestedById: ctx.userId,
            requestedAt: now,
            expiresAt,
            status: 'REQUESTED',
          },
        });

        await this.audit.record(
          {
            action: 'tenancy.rent_guarantee.request',
            entity: 'tenancy',
            entityId: id,
            after: {
              requestId: reqRow.id,
              product: 'RENT_GUARANTEE_INSURANCE',
              expiresAt: expiresAt.toISOString(),
            },
          },
          tx,
        );

        return {
          id: reqRow.id,
          status: reqRow.status,
          requestedAt: reqRow.requestedAt,
          expiresAt: reqRow.expiresAt,
          answeredAt: reqRow.answeredAt,
          insurerName: partner.lenderName || partner.name,
        };
      });
    } catch (err) {
      if (violatesUnique(err, 'partner_consent_requests_tenancy_open_uidx')) {
        throw AppError.conflict(
          'A rent-guarantee request is already open for this tenancy.',
          'RENT_GUARANTEE_NOT_AVAILABLE',
        );
      }
      throw err;
    }

    // Notify tenant in-app + push (never SMS, §2).
    const [tenantUser, org] = await Promise.all([
      this.db.tenant.findUnique({
        where: { id: row.tenantId },
        select: { userId: true },
      }),
      this.db.organization.findUnique({
        where: { id: ctx.orgId },
        select: { name: true },
      }),
    ]);
    if (tenantUser?.userId && this.notifications) {
      const orgName = org?.name ?? 'Your landlord';
      await this.notifications.notifyUser({
        userId: tenantUser.userId,
        orgId: ctx.orgId,
        tenantId: row.tenantId,
        kind: 'PARTNER_CONSENT_REQUEST',
        title: `${orgName} asks you to share your rent record with ${created.insurerName} for rent-guarantee insurance`,
        body: 'Open your portal to review what will be shared and agree or decline.',
        actionUrl: '/tenant',
      });
    }

    return {
      id: created.id,
      status: created.status,
      insurerName: created.insurerName,
      requestedAt: created.requestedAt.toISOString(),
      expiresAt: created.expiresAt.toISOString(),
      answeredAt: created.answeredAt ? created.answeredAt.toISOString() : null,
    };
  }

  /**
   * Phase 23, slice 5 (§2): staff cancel an open REQUESTED rent-guarantee consent request.
   */
  async cancelRentGuaranteeRequest(id: string, requestId: string) {
    await this.find(id);
    const now = new Date();

    const result = await this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status::text AS status
        FROM "partner_consent_requests"
        WHERE id = ${requestId}::uuid AND "tenancyId" = ${id}::uuid
        FOR UPDATE
      `;
      if (!locked[0]) {
        throw AppError.notFound('Consent request');
      }

      const changed = await tx.partnerConsentRequest.updateMany({
        where: { id: requestId, tenancyId: id, status: 'REQUESTED' },
        data: { status: 'CANCELLED', answeredAt: now },
      });
      if (changed.count === 0) {
        throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
      }

      await this.audit.record(
        {
          action: 'tenancy.rent_guarantee.cancel',
          entity: 'tenancy',
          entityId: id,
          after: { requestId, status: 'CANCELLED' },
        },
        tx,
      );

      const updated = await tx.partnerConsentRequest.findUniqueOrThrow({
        where: { id: requestId },
        select: {
          id: true,
          status: true,
          requestedAt: true,
          expiresAt: true,
          answeredAt: true,
          partner: { select: { name: true, lenderName: true } },
        },
      });
      return updated;
    });

    return {
      id: result.id,
      status: result.status,
      insurerName: result.partner.lenderName || result.partner.name,
      requestedAt: result.requestedAt.toISOString(),
      expiresAt: result.expiresAt.toISOString(),
      answeredAt: result.answeredAt ? result.answeredAt.toISOString() : null,
    };
  }

  async moveIn(
    dto: CreateTenancyDto,
    opts?: {
      /** Runs inside the move-in transaction before the move-in hooks (applicant conversion). */
      beforeHooks?: (tx: Tx, tenancy: MovedInTenancy) => Promise<void>;
    },
  ) {
    const ctx = orgContext();
    const org = await this.db.organization.findUnique({
      where: { id: ctx.orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }
    if (!!dto.tenantId === !!dto.tenant) {
      throw AppError.fieldInvalid('tenantId', 'Choose an existing tenant or add a new one');
    }
    if (dto.tenant && !ctx.permissions.has('tenants:create')) throw AppError.forbidden();
    const unit = await this.units.find(dto.unitId);
    if (unit.status !== 'ACTIVE') {
      throw AppError.conflict('This unit is marked unavailable', 'UNIT_INACTIVE');
    }
    if (dto.tenantId) await this.tenants.find(dto.tenantId);
    const start = parseDateOnly(dto.startDate);

    try {
      let wasBrandNewPerson = false;
      const afterCommit: (() => Promise<void>)[] = [];
      const id = await this.db.$transaction(async (tx) => {
        await lockUnit(tx, unit.id);
        const current = await tx.tenancy.count({
          where: { unitId: unit.id, ...OCCUPYING },
        });
        if (current) throw unitOccupied();
        // History must not overlap: the new tenant can't move in before the last one left.
        const last = await tx.tenancy.findFirst({
          where: { unitId: unit.id, kind: 'OCCUPANCY', status: 'ENDED', endDate: { gt: start } },
          orderBy: { endDate: 'desc' },
          select: { endDate: true },
        });
        if (last?.endDate) {
          throw AppError.fieldInvalid(
            'startDate',
            `The previous tenant moved out on ${formatDateOnly(last.endDate)}; start on or after that day`,
          );
        }
        let tenantId: string;
        if (dto.tenantId) {
          tenantId = dto.tenantId;
          wasBrandNewPerson = false;
        } else {
          const resolved = await this.tenants.resolveOrCreateForMoveInInTx(tx, dto.tenant!);
          tenantId = resolved.tenantId;
          wasBrandNewPerson = resolved.wasBrandNewPerson;
        }
        const currentOwner = await tx.tenancy.findFirst({
          where: { unitId: unit.id, ...OWNING },
          select: { tenantId: true },
        });
        const isOwnerOccupier = currentOwner?.tenantId === tenantId;
        const rentAmount =
          dto.rentAmount !== undefined
            ? BigInt(dto.rentAmount)
            : isOwnerOccupier
              ? 0n
              : unit.rentAmount;
        const created = await tx.tenancy.create({
          data: {
            orgId: ctx.orgId,
            tenantId,
            unitId: unit.id,
            kind: 'OCCUPANCY',
            rentAmount,
            billingDay: dto.billingDay ?? defaultBillingDay(start),
            startDate: start,
            leaseEndDate: dto.leaseEndDate ? leaseEnd(dto.leaseEndDate, start) : null,
            depositHeld: BigInt(dto.depositHeld ?? 0),
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'tenancy.move_in',
            entity: 'tenancy',
            entityId: created.id,
            after: snapshot(created),
          },
          tx,
        );
        if (created.depositHeld > 0n) {
          // Opening entry of the deposit ledger (phase 4): held before KodiHQ.
          await tx.depositTransaction.create({
            data: {
              orgId: ctx.orgId,
              tenancyId: created.id,
              kind: 'OPENING',
              amount: created.depositHeld,
              note: 'Deposit held before KodiHQ',
              createdById: ctx.userId,
            },
          });
        }
        const moved = { ...created, unit: { propertyId: unit.propertyId } };
        if (opts?.beforeHooks) {
          await opts.beforeHooks(tx, moved);
        }
        // When an owner moves into their own unit, skip the tenant move-in invoice by default.
        const wantedMoveInInvoice =
          dto.issueMoveInInvoice !== undefined
            ? dto.issueMoveInInvoice
            : isOwnerOccupier
              ? false
              : undefined;
        for (const hook of this.moveInHooks) {
          const post = await hook(tx, moved, wantedMoveInInvoice);
          if (post) afterCommit.push(post);
        }
        await this.outbox?.emit(tx, {
          orgId: ctx.orgId,
          type: 'tenancy.started',
          entityId: created.id,
        });
        return created.id;
      });
      for (const post of afterCommit) {
        await post();
      }
      const result = await this.get(id);
      await this.notifyTenantMoveIn(ctx.orgId, result, unit.propertyId, wasBrandNewPerson);
      return result;
    } catch (e) {
      if (violatesUnique(e, 'tenancies_one_current_per_unit')) throw unitOccupied();
      throw mapTenantConflict(e);
    }
  }

  private async notifyTenantMoveIn(
    orgId: string,
    tenancy: ReturnType<typeof toTenancy>,
    propertyId: string,
    wasBrandNewPerson: boolean,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const [tenantRecord, org, activeTenancies, channels] = await Promise.all([
        this.db.tenant.findUnique({
          where: { id: tenancy.tenant.id },
          select: {
            userId: true,
            email: true,
            phone: true,
            firstName: true,
            lastName: true,
            code: true,
          },
        }),
        this.db.organization.findUnique({
          where: { id: orgId },
          select: { name: true },
        }),
        this.db.tenancy.findMany({
          where: { tenantId: tenancy.tenant.id, ...OCCUPYING },
          select: {
            unit: {
              select: {
                number: true,
                property: { select: { name: true } },
              },
            },
          },
          orderBy: [{ startDate: 'asc' }],
        }),
        this.db.paymentChannel.findMany({
          where: {
            orgId,
            status: 'ACTIVE',
            kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT'] },
            OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: propertyId } }],
          },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

      if (!tenantRecord) return;
      const orgName = org?.name ?? 'KodiHQ';

      if (tenantRecord.userId) {
        await this.notifications.notifyUser({
          userId: tenantRecord.userId,
          orgId,
          tenantId: tenancy.tenant.id,
          kind: 'UNIT_ASSIGNED',
          title: `Assigned to ${tenancy.unit.property.name} · Unit ${tenancy.unit.number}`,
          body: `Your tenancy with ${orgName} starts ${tenancy.startDate} (Rent KES ${formatKesMinor(tenancy.rentAmount)}).`,
          actionUrl: '/tenant',
        });
      }

      if (!tenantRecord.email) return;

      // 1. Send Welcome Email ONLY if this tenant/user did not previously exist on KodiHQ
      if (wasBrandNewPerson) {
        await this.notifications.sendTenantWelcome(
          { email: tenantRecord.email, phone: tenantRecord.phone },
          {
            firstName: tenantRecord.firstName,
            lastName: tenantRecord.lastName,
            organizationName: orgName,
            tenantCode: tenantRecord.code,
          },
        );
      }

      // 2. Group all occupied units across properties for the summary
      const unitsByProp = new Map<string, string[]>();
      for (const t of activeTenancies) {
        const pName = t.unit.property.name;
        const list = unitsByProp.get(pName) ?? [];
        if (!list.includes(t.unit.number)) list.push(t.unit.number);
        unitsByProp.set(pName, list);
      }
      const occupiedUnitsSummary =
        unitsByProp.size > 0
          ? [...unitsByProp.entries()]
              .map(([pName, nums]) => `${pName} (${nums.join(', ')})`)
              .join('; ')
          : `${tenancy.unit.property.name} (${tenancy.unit.number})`;

      // 3. Build payment instructions for the unit's property
      const payLines: string[] = [];
      for (const c of channels) {
        if (c.kind === 'MPESA_PAYBILL' && c.shortcode) {
          payLines.push(`M-Pesa Paybill ${c.shortcode}, Account ${tenantRecord.code}`);
        } else if (c.kind === 'MPESA_TILL' && c.shortcode) {
          payLines.push(`M-Pesa Buy Goods Till ${c.shortcode}`);
        } else if (c.kind === 'BANK_ACCOUNT' && c.accountNumber) {
          payLines.push(
            `${c.bankName || c.name} Acc ${c.accountNumber}${c.accountName ? ` (${c.accountName})` : ''}, Ref ${tenantRecord.code}`,
          );
        }
      }
      const paymentInstructions =
        payLines.length > 0
          ? `Pay via ${payLines.join(' or ')}.`
          : `Use your tenant account code ${tenantRecord.code} when paying rent.`;

      // 4. Send House / Unit Assigned Email
      await this.notifications.sendTenantUnitAssigned(
        { email: tenantRecord.email, phone: tenantRecord.phone },
        {
          firstName: tenantRecord.firstName,
          lastName: tenantRecord.lastName,
          organizationName: orgName,
          tenantCode: tenantRecord.code,
          propertyName: tenancy.unit.property.name,
          propertyCode: tenancy.unit.property.code,
          unitNumber: tenancy.unit.number,
          rentKes: formatKesMinor(tenancy.rentAmount),
          startDate: tenancy.startDate,
          billingDay: tenancy.billingDay,
          depositHeldKes: formatKesMinor(tenancy.depositHeld),
          occupiedUnitsSummary,
          paymentInstructions,
        },
      );
    } catch (err) {
      this.logger.warn(
        { err, tenancyId: tenancy.id },
        'Could not send tenant unit assignment email',
      );
    }
  }

  /** Add a unit owner on an ESTATE or SECTIONAL property (`POST /units/:id/owners`). */
  async addOwner(unitId: string, dto: AddUnitOwnerDto) {
    const ctx = orgContext();
    const org = await this.db.organization.findUnique({
      where: { id: ctx.orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }
    if (!!dto.tenantId === !!dto.tenant) {
      throw AppError.fieldInvalid('tenantId', 'Choose an existing person or add a new one');
    }
    if (dto.tenant && !ctx.permissions.has('tenants:create')) throw AppError.forbidden();
    const unit = await this.units.find(unitId);
    if (unit.property.mode === 'RENTAL') {
      throw AppError.fieldInvalid(
        'unitId',
        'Unit owners can only be added on estate or sectional-title properties',
      );
    }
    if (dto.tenantId) await this.tenants.find(dto.tenantId);
    const start = parseDateOnly(dto.startDate);
    const unitHasOwner = () =>
      AppError.conflict('This unit already has a current owner', 'UNIT_HAS_OWNER');

    try {
      const id = await this.db.$transaction(async (tx) => {
        await lockUnit(tx, unit.id);
        const existingOwner = await tx.tenancy.count({
          where: { unitId: unit.id, ...OWNING },
        });
        if (existingOwner > 0) throw unitHasOwner();

        const lastOwner = await tx.tenancy.findFirst({
          where: { unitId: unit.id, kind: 'OWNERSHIP', status: 'ENDED', endDate: { gte: start } },
          orderBy: { endDate: 'desc' },
          select: { endDate: true },
        });
        if (lastOwner?.endDate) {
          throw AppError.fieldInvalid(
            'startDate',
            `The previous ownership ended on ${formatDateOnly(lastOwner.endDate)}; start from the next day`,
          );
        }

        let tenantId: string;
        if (dto.tenantId) {
          tenantId = dto.tenantId;
        } else {
          const resolved = await this.tenants.resolveOrCreateForMoveInInTx(tx, dto.tenant!);
          tenantId = resolved.tenantId;
        }

        const created = await tx.tenancy.create({
          data: {
            orgId: ctx.orgId,
            tenantId,
            unitId: unit.id,
            kind: 'OWNERSHIP',
            quotaBps: dto.quotaBps ?? null,
            rentAmount: 0n,
            depositHeld: 0n,
            billingDay: dto.billingDay ?? 1,
            startDate: start,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'tenancy.add_owner',
            entity: 'tenancy',
            entityId: created.id,
            after: {
              tenantId: created.tenantId,
              unitId: created.unitId,
              quotaBps: created.quotaBps,
            },
          },
          tx,
        );
        await this.outbox?.emit(tx, {
          orgId: ctx.orgId,
          type: 'tenancy.started',
          entityId: created.id,
        });
        return created.id;
      });
      return this.get(id);
    } catch (e) {
      if (violatesUnique(e, 'tenancies_one_owner_per_unit')) throw unitHasOwner();
      throw mapTenantConflict(e);
    }
  }

  /** End a unit ownership (for example a sale); unpaid invoices stay on the owner's account. */
  async endOwnership(id: string, dto: EndOwnershipDto) {
    const end = parseDateOnly(dto.endDate);
    return this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.end_ownership', (t) => {
      if (t.kind !== 'OWNERSHIP') {
        throw AppError.conflict(
          'Use move-out to end a residential tenancy',
          'NOT_OWNERSHIP_TENANCY',
        );
      }
      if (end < t.startDate) {
        throw AppError.fieldInvalid('endDate', 'The end date can’t be before the start date');
      }
      return { status: 'ENDED', endDate: end };
    });
  }

  async update(id: string, dto: UpdateTenancyDto) {
    return this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.update', (t) => {
      if (t.kind === 'OWNERSHIP') {
        if (
          dto.rentAmount !== undefined ||
          dto.leaseEndDate !== undefined ||
          dto.noticeDays !== undefined
        ) {
          throw ownershipTenancyError();
        }
        return {
          ...(dto.billingDay !== undefined ? { billingDay: dto.billingDay } : {}),
          ...(dto.quotaBps !== undefined ? { quotaBps: dto.quotaBps } : {}),
        };
      }
      if (dto.quotaBps !== undefined) {
        throw AppError.fieldInvalid('quotaBps', 'Only unit ownerships have an estate share');
      }
      return {
        ...(dto.rentAmount !== undefined ? { rentAmount: BigInt(dto.rentAmount) } : {}),
        ...(dto.billingDay !== undefined ? { billingDay: dto.billingDay } : {}),
        ...(dto.leaseEndDate !== undefined
          ? { leaseEndDate: dto.leaseEndDate ? leaseEnd(dto.leaseEndDate, t.startDate) : null }
          : {}),
        ...(dto.noticeDays !== undefined ? { noticeDays: dto.noticeDays } : {}),
      };
    });
  }

  /** Renewal: a later lease end (rent changes are scheduled separately, by the caller). */
  async setLeaseEnd(id: string, leaseEndDate: string) {
    return this.transition(
      id,
      ['ACTIVE', 'NOTICE'],
      'tenancy.renew',
      (t) => ({
        leaseEndDate: leaseEnd(leaseEndDate, t.startDate),
      }),
      true,
    );
  }

  async giveNotice(id: string, dto: NoticeDto) {
    const end = parseDateOnly(dto.endDate);
    const updated = await this.transition(
      id,
      ['ACTIVE', 'NOTICE'],
      'tenancy.notice',
      (t) => {
        assertNotBefore(end, t.startDate);
        return {
          status: 'NOTICE',
          endDate: end,
          noticeGivenAt: t.noticeGivenAt ?? new Date(),
          noticeSource: t.noticeSource ?? 'STAFF',
        };
      },
      true,
    );
    await this.notifyLandlordNotice(orgContext().orgId, updated, 'given');
    return updated;
  }

  async withdrawNotice(id: string) {
    const updated = await this.transition(
      id,
      ['NOTICE'],
      'tenancy.notice_withdraw',
      () => ({
        status: 'ACTIVE',
        endDate: null,
        noticeGivenAt: null,
        noticeSource: null,
        noticeEndsOn: null,
        forwardingPhone: null,
      }),
      true,
    );
    await this.notifyLandlordNotice(orgContext().orgId, updated, 'withdrawn');
    return updated;
  }

  /**
   * Phase 14: what giving notice now, to move out on `moveOutDate`, means — the minimum notice,
   * the earliest move-out it allows, and the rent in lieu for an earlier date.
   */
  async noticePreview(id: string, moveOutDate: string) {
    const t = await this.find(id);
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();
    const days = await this.noticeDaysFor(t);
    const today = parseDateOnly(todayInNairobi());
    const terms = noticeTerms({
      givenOn: today,
      noticeDays: days,
      moveOut: parseDateOnly(moveOutDate),
      billingDay: t.billingDay,
      rent: t.rentAmount,
    });
    return {
      noticeDays: days,
      earliestMoveOut: formatDateOnly(terms.earliest),
      shortNotice: terms.shortNotice,
      noticeEndsOn: formatDateOnlyOrNull(terms.noticeEndsOn),
      rentInLieu: terms.rentInLieu,
    };
  }

  /**
   * The tenant gives notice in the portal (phase 14). Short notice is allowed: rent runs to the
   * end of the notice period (rent in lieu) unless staff waive it. Staff are told.
   */
  async tenantNotice(
    id: string,
    dto: { moveOutDate: string; reason?: string; forwardingPhone?: string },
  ) {
    const before = await this.find(id);
    if (before.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (before.status === 'NOTICE') {
      throw AppError.conflict(
        'You’ve already given notice. To change the date, contact your landlord or agent.',
        'NOTICE_ALREADY_GIVEN',
      );
    }
    if (before.status === 'ENDED') throw tenancyEnded();
    const today = parseDateOnly(todayInNairobi());
    const moveOut = parseDateOnly(dto.moveOutDate);
    if (moveOut < today) {
      throw AppError.fieldInvalid('moveOutDate', 'Choose today or a later date');
    }
    assertNotBefore(moveOut, before.startDate);
    let forwardingPhone: string | null = null;
    if (dto.forwardingPhone?.trim()) {
      forwardingPhone = normalizePhone(dto.forwardingPhone);
      if (!forwardingPhone) {
        throw AppError.fieldInvalid(
          'forwardingPhone',
          'Enter a valid phone number, e.g. 0712 345 678',
        );
      }
    }
    const days = await this.noticeDaysFor(before);
    const terms = noticeTerms({
      givenOn: today,
      noticeDays: days,
      moveOut,
      billingDay: before.billingDay,
      rent: before.rentAmount,
    });
    const updated = await this.transition(id, ['ACTIVE'], 'tenancy.notice', () => ({
      status: 'NOTICE',
      endDate: moveOut,
      noticeGivenAt: new Date(),
      noticeSource: 'TENANT',
      noticeEndsOn: terms.noticeEndsOn,
      forwardingPhone,
      moveOutReason: dto.reason?.trim() || null,
    }));
    const name = `${before.tenant.firstName} ${before.tenant.lastName}`.trim();
    const where = `${before.unit.number}, ${before.unit.property.name}`;
    await this.notifications
      ?.notifyOrgStaff(before.orgId, {
        kind: 'TENANCY_NOTICE',
        title: `Notice to vacate · ${where}`,
        body:
          `${name} plans to move out on ${formatDateOnly(moveOut)}.` +
          (terms.shortNotice
            ? ` That's short notice: rent is due until ${formatDateOnly(terms.earliest)} unless you waive it.`
            : ''),
        actionUrl: '/app/tenancies?status=NOTICE',
      })
      .catch(() => undefined);
    await this.notifyLandlordNotice(before.orgId, updated, 'given');
    return updated;
  }

  /**
   * Agency landlord notice (phase 14): when notice is given or withdrawn on a property with a
   * landlord in an `AGENCY` organisation, notify the landlord's owner-portal account (in-app +
   * push) and send an email if set. No SMS. Never fails the notice.
   */
  private async notifyLandlordNotice(
    orgId: string,
    tenancy: ReturnType<typeof toTenancy>,
    event: 'given' | 'withdrawn',
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const [org, property] = await Promise.all([
        this.db.organization.findUnique({
          where: { id: orgId },
          select: { name: true, kind: true },
        }),
        this.db.property.findFirst({
          where: { id: tenancy.unit.property.id },
          select: {
            name: true,
            landlord: { select: { id: true, userId: true, email: true } },
          },
        }),
      ]);
      if (!org || org.kind !== 'AGENCY' || !property?.landlord) return;
      const landlord = property.landlord;
      if (!landlord.userId && !landlord.email) return;

      const tenantName = `${tenancy.tenant.firstName} ${tenancy.tenant.lastName}`.trim();
      const title = `Notice to vacate · ${tenancy.unit.number}, ${tenancy.unit.property.name}`;
      const body =
        event === 'given'
          ? `${tenantName} plans to move out on ${tenancy.endDate ?? ''}.`
          : `${tenantName} withdrew their notice.`;

      if (landlord.userId) {
        await this.notifications
          .notifyUser({
            userId: landlord.userId,
            orgId,
            kind: 'TENANCY_NOTICE',
            title,
            body,
            actionUrl: '/owner',
          })
          .catch((err) =>
            this.logger.warn({ err, landlordId: landlord.id }, 'Landlord portal notice failed'),
          );
      }
      if (landlord.email) {
        await this.notifications
          .sendLandlordTenancyNotice(landlord.email, {
            organizationName: org.name,
            title,
            body,
          })
          .catch((err) =>
            this.logger.warn({ err, landlordId: landlord.id }, 'Landlord notice email failed'),
          );
      }
    } catch (err) {
      this.logger.warn({ err, tenancyId: tenancy.id }, 'Could not notify landlord of notice');
    }
  }

  /** Staff let a tenant off the rent in lieu of short notice (phase 14). Audited. */
  async waiveShortNotice(id: string) {
    const t = await this.find(id);
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (!t.noticeEndsOn) {
      throw AppError.conflict('There’s no short-notice rent to waive', 'NO_SHORT_NOTICE');
    }
    return this.transition(id, ['NOTICE', 'ENDED'], 'tenancy.notice_waive', () => ({
      noticeEndsOn: null,
    }));
  }

  private async noticeDaysFor(t: { noticeDays: number | null; orgId: string }) {
    if (t.noticeDays !== null) return t.noticeDays;
    const org = await this.db.organization.findUnique({
      where: { id: t.orgId },
      select: { noticeDays: true },
    });
    return org?.noticeDays ?? 30;
  }

  async moveOut(id: string, dto: MoveOutDto) {
    const end = parseDateOnly(dto.endDate);
    return this.transition(
      id,
      ['ACTIVE', 'NOTICE'],
      'tenancy.move_out',
      (t) => {
        assertNotBefore(end, t.startDate);
        return { status: 'ENDED', endDate: end, moveOutReason: dto.reason?.trim() || null };
      },
      true,
    );
  }

  /** For records entered by mistake: only while nothing (still valid) has been invoiced. */
  async remove(id: string) {
    const t = await this.find(id);
    await this.db.$transaction(async (tx) => {
      if (await tx.invoice.count({ where: { tenancyId: id, status: { not: 'VOID' } } })) {
        throw AppError.conflict(
          'This tenancy has invoices. Void them first, or record a move-out instead.',
          'TENANCY_INVOICED',
        );
      }
      // Plan review change 1 (Phase 23 slice 4 & 5): refuse deleting a tenancy with partner requests,
      // referrals, or policies without naming a partner, insurance or referral.
      const [reqCount, refCount, polCount] = await Promise.all([
        tx.partnerConsentRequest.count({ where: { tenancyId: id } }),
        tx.referral.count({ where: { tenancyId: id } }),
        tx.insurancePolicy.count({ where: { tenancyId: id } }),
      ]);
      if (reqCount > 0 || refCount > 0 || polCount > 0) {
        throw AppError.conflict(
          "This tenancy has records that can't be deleted. Record a move-out instead.",
          'TENANCY_HAS_RECORDS',
        );
      }
      await tx.tenancy.delete({ where: { id } });
      await this.audit.record(
        { action: 'tenancy.delete', entity: 'tenancy', entityId: id, before: snapshot(t) },
        tx,
      );
    });
  }

  private async find(id: string): Promise<TenancyRow> {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id }, tenancyScope()] },
      include: INCLUDE,
    });
    if (!t) throw AppError.notFound('Tenancy');
    return t;
  }

  /**
   * Applies a change only if the tenancy is still in one of `from` when the write lands (a
   * conditional update), so two people ending the same tenancy can't both succeed.
   */
  private async transition(
    id: string,
    from: TenancyStatus[],
    action: string,
    change: (t: TenancyRow) => Prisma.TenancyUpdateManyMutationInput,
    occupancyOnly = false,
  ) {
    const before = await this.find(id);
    if (occupancyOnly && before.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (!from.includes(before.status)) {
      throw before.status === 'ENDED'
        ? tenancyEnded()
        : AppError.conflict('This tenancy is not under notice', 'NOT_UNDER_NOTICE');
    }
    const data = change(before);
    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.tenancy.updateMany({
        where: { id, status: { in: from } },
        data,
      });
      if (!count) throw AppError.conflict('Someone else just changed this tenancy', 'CONFLICT');
      const after = await tx.tenancy.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action,
          entity: 'tenancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(after),
        },
        tx,
      );
      if (before.status !== 'NOTICE' && after.status === 'NOTICE') {
        await this.outbox?.emit(tx, {
          orgId: after.orgId,
          type: 'tenancy.notice',
          entityId: after.id,
        });
      }
      return after;
    });
    return toTenancy(updated);
  }

  async setLeaseTemplate(id: string, templateId: string | null) {
    const before = await this.find(id);
    if (before.kind === 'OWNERSHIP') throw ownershipTenancyError();

    let nextTemplate: { id: string; name: string } | null = null;
    if (templateId !== null) {
      const found = await this.db.leaseTemplate.findUnique({
        where: { id: templateId },
        select: { id: true, name: true, archivedAt: true },
      });
      if (!found || found.archivedAt !== null) {
        throw AppError.fieldInvalid(
          'templateId',
          'Choose an active lease template from this organisation',
        );
      }
      nextTemplate = { id: found.id, name: found.name };
    }

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.tenancy.update({
        where: { id: before.id },
        data: { leaseTemplateId: nextTemplate ? nextTemplate.id : null },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'tenancy.lease_template',
          entity: 'tenancy',
          entityId: row.id,
          before: { leaseTemplateId: before.leaseTemplateId },
          after: { leaseTemplateId: row.leaseTemplateId },
        },
        tx,
      );
      return row;
    });
    return toTenancy(updated);
  }

  async forLeasePdf(
    id: string,
    opts?: {
      previewTemplateId?: string;
      leaseEndDate?: string;
      rentAmount?: bigint;
      renewalSummary?: string;
    },
  ): Promise<LeasePdfInput> {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id }, tenancyScope()] },
      include: {
        unit: {
          include: {
            unitType: { select: { name: true } },
            property: {
              include: {
                landlord: { select: { name: true } },
              },
            },
          },
        },
        tenant: true,
        leaseTemplate: { select: { id: true, clauses: true } },
      },
    });
    if (!t) throw AppError.notFound('Tenancy');
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const [org, channels] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: orgContext().orgId },
        select: {
          name: true,
          phone: true,
          email: true,
          kraPin: true,
          noticeDays: true,
          settings: true,
        },
      }),
      this.db.paymentChannel.findMany({
        where: {
          status: 'ACTIVE',
          kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT'] },
          OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: t.unit.propertyId } }],
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    // Resolve template clauses once:
    // 1. previewTemplateId (staff preview only; archived allowed)
    // 2. tenancy's assigned template (archived still renders)
    // 3. organisation's active default template
    // 4. undefined -> built-in clauses in renderLeasePdf
    let rawTemplateClauses: string[] | null = null;
    if (opts?.previewTemplateId) {
      const preview = await this.db.leaseTemplate.findUnique({
        where: { id: opts.previewTemplateId },
        select: { clauses: true },
      });
      if (!preview) throw AppError.notFound('Lease template');
      rawTemplateClauses = Array.isArray(preview.clauses)
        ? preview.clauses.filter((c): c is string => typeof c === 'string')
        : [];
    } else if (t.leaseTemplate) {
      rawTemplateClauses = Array.isArray(t.leaseTemplate.clauses)
        ? t.leaseTemplate.clauses.filter((c): c is string => typeof c === 'string')
        : [];
    } else {
      const orgDefault = await this.db.leaseTemplate.findFirst({
        where: { isDefault: true, archivedAt: null },
        select: { clauses: true },
      });
      if (orgDefault) {
        rawTemplateClauses = Array.isArray(orgDefault.clauses)
          ? orgDefault.clauses.filter((c): c is string => typeof c === 'string')
          : [];
      }
    }

    const startDate = formatDateOnly(t.startDate);
    const effectiveRent = opts?.rentAmount ?? t.rentAmount;
    const leaseEndDate = opts?.leaseEndDate ?? formatDateOnlyOrNull(t.leaseEndDate);
    const pdfEndDate = opts?.leaseEndDate ?? formatDateOnlyOrNull(t.endDate ?? t.leaseEndDate);

    const clauses = rawTemplateClauses
      ? renderTemplateClauses(
          rawTemplateClauses,
          buildLeaseMergeValues({
            orgName: org.name,
            noticeDays: org.noticeDays,
            landlordName: t.unit.property.landlord?.name ?? null,
            propertyName: t.unit.property.name,
            unitNumber: t.unit.number,
            tenantFirstName: t.tenant.firstName,
            tenantLastName: t.tenant.lastName,
            tenantCode: t.tenant.code,
            rentAmount: effectiveRent,
            depositHeld: t.depositHeld,
            billingDay: t.billingDay,
            startDate,
            leaseEndDate,
          }),
        )
      : undefined;

    const docInstructions = readOrgDocumentInstructions(org.settings);
    return {
      org: {
        name: org.name,
        phone: org.phone,
        email: org.email,
        kraPin: org.kraPin,
      },
      noticeDays: org.noticeDays,
      tenancy: {
        id: t.id,
        status: t.status,
        rentAmount: effectiveRent,
        billingDay: t.billingDay,
        depositHeld: t.depositHeld,
        startDate,
        // The PDF's "Expiry / End": the move-out date if known, else the lease end (phase 13).
        endDate: pdfEndDate,
        unit: {
          id: t.unit.id,
          number: t.unit.number,
          floor: t.unit.floor,
          unitType: t.unit.unitType?.name ?? null,
          property: {
            id: t.unit.property.id,
            code: t.unit.property.code,
            name: t.unit.property.name,
            county: t.unit.property.county,
            area: t.unit.property.location,
            landlordName: t.unit.property.landlord?.name ?? null,
          },
        },
        tenant: {
          id: t.tenant.id,
          code: t.tenant.code,
          firstName: t.tenant.firstName,
          lastName: t.tenant.lastName,
          phone: t.tenant.phone,
          email: t.tenant.email,
          kraPin: t.tenant.kraPin,
          idNumberHint: t.tenant.idNumberHint,
        },
      },
      channels: channels.map((c) => ({
        kind: c.kind,
        name: c.name,
        shortcode: c.shortcode,
        bankName: c.bankName,
        accountNumber: c.accountNumber,
        accountName: c.accountName,
      })),
      orgInstructions: docInstructions.invoiceInstructions,
      ...(clauses ? { clauses } : {}),
      ...(opts?.renewalSummary ? { renewalSummary: opts.renewalSummary } : {}),
    };
  }

  async attachLeaseDocument(id: string, dto: AttachLeaseDocumentDto) {
    if (!this.uploads) throw AppError.notFound('File storage');
    const before = await this.find(id);
    if (before.kind === 'OWNERSHIP') throw ownershipTenancyError();
    const uploads = this.uploads;
    return this.db.$transaction(async (tx) => {
      if (before.leaseUploadId) {
        const locked = await tx.signatureRequest.findFirst({
          where: { finalUploadId: before.leaseUploadId },
          select: { id: true },
        });
        if (locked) {
          throw AppError.conflict(
            'This tenancy has an e-signed lease document that cannot be replaced.',
            'LEASE_E_SIGNED',
          );
        }
      }

      const claimed = await tx.tenancy.updateMany({
        where: { id, leaseUploadId: before.leaseUploadId },
        data: { leaseUploadId: dto.uploadId },
      });
      if (claimed.count === 0) {
        const current = await tx.tenancy.findUnique({
          where: { id },
          select: { leaseUploadId: true },
        });
        if (current?.leaseUploadId) {
          const lockedNow = await tx.signatureRequest.findFirst({
            where: { finalUploadId: current.leaseUploadId },
            select: { id: true },
          });
          if (lockedNow) {
            throw AppError.conflict(
              'This tenancy has an e-signed lease document that cannot be replaced.',
              'LEASE_E_SIGNED',
            );
          }
        }
        throw AppError.conflict(
          'This tenancy changed while uploading the lease document. Try again.',
          'TENANCY_CHANGED',
        );
      }

      await uploads.attach(tx, dto.uploadId, 'LEASE_DOCUMENT', 'uploadId');
      if (before.leaseUploadId && before.leaseUploadId !== dto.uploadId) {
        await tx.upload.updateMany({
          where: { id: before.leaseUploadId },
          data: { attachedAt: null },
        });
      }

      const after = await tx.tenancy.findUniqueOrThrow({
        where: { id },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'tenancy.attach_lease',
          entity: 'tenancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(after),
        },
        tx,
      );
      return toTenancy(after);
    });
  }

  async leaseDocument(id: string) {
    if (!this.uploads) throw AppError.notFound('File storage');
    const t = await this.find(id);
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (!t.leaseUploadId) throw AppError.notFound('Signed lease document');
    return this.uploads.content(t.leaseUploadId);
  }
}

function leaseEnd(value: string, start: Date): Date {
  const end = parseDateOnly(value);
  if (end <= start) {
    throw AppError.fieldInvalid('leaseEndDate', 'The lease must end after the move-in date');
  }
  return end;
}

function assertNotBefore(end: Date, start: Date) {
  if (end < start) {
    throw AppError.fieldInvalid('endDate', 'The move-out date can’t be before the move-in date');
  }
}

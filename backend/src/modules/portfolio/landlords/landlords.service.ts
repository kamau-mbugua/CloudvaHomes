import { Inject, Injectable, Optional } from '@nestjs/common';
import { parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { paginated } from '../../../common/http/response.js';
import type { Landlord, Prisma } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext, requireStepUp } from '../../auth/decorators.js';
import { todayInNairobi } from '../../billing/billing-math.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import {
  CONSENT_REQUEST_DAYS,
  OPEN_LANDLORD_REFERRAL_STATUSES,
  isLandlordFinancingEligible,
} from '../../partners/partners.rules.js';
import { lastMonths } from '../../tenant-portal/tenant-insights.js';
import { nextCode } from '../codes.js';
import { optionalEmail, requireAgency, requiredPhone, upper } from '../fields.js';
import { IdNumbers } from '../id-numbers.js';
import { landlordScope } from '../property-scope.js';
import type {
  CreateLandlordDto,
  ListLandlordsQueryDto,
  UpdateLandlordDto,
} from './landlords.dto.js';

type LandlordRow = Landlord & { _count: { properties: number } };

const WITH_COUNT = { _count: { select: { properties: true } } } as const;

/** Audit snapshot: everything except the ciphertext (the hint shows whether an ID is set). */
function snapshot(l: Landlord) {
  return {
    code: l.code,
    name: l.name,
    kind: l.kind,
    phone: l.phone,
    email: l.email,
    kraPin: l.kraPin,
    idNumberHint: l.idNumberHint,
    status: l.status,
  };
}

/** Clients of an agency (design §5.3). Every endpoint answers 403 AGENCY_ONLY for landlords. */
@Injectable()
export class LandlordsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ids: IdNumbers,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private toLandlord(l: LandlordRow) {
    return {
      id: l.id,
      code: l.code,
      name: l.name,
      kind: l.kind,
      phone: l.phone,
      email: l.email,
      kraPin: l.kraPin,
      idNumberMasked: this.ids.masked(l.idNumberHint),
      status: l.status,
      propertyCount: l._count.properties,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt,
    };
  }

  async list(q: ListLandlordsQueryDto) {
    await requireAgency(this.db);
    const term = q.q?.trim();
    const where: Prisma.LandlordWhereInput = {
      AND: [
        landlordScope(),
        q.status ? { status: q.status } : {},
        term
          ? {
              OR: [
                { name: { contains: term, mode: 'insensitive' } },
                { code: { contains: term, mode: 'insensitive' } },
                { email: { contains: term, mode: 'insensitive' } },
                { phone: { contains: term.replace(/\s/g, '') } },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.landlord.findMany({
        where,
        include: WITH_COUNT,
        orderBy: { name: 'asc' },
        ...toSkipTake(q),
      }),
      this.db.landlord.count({ where }),
    ]);
    return paginated(
      rows.map((r) => this.toLandlord(r)),
      total,
      q,
    );
  }

  async get(id: string) {
    await requireAgency(this.db);
    return this.toLandlord(await this.find(id));
  }

  async revealIdNumber(id: string) {
    await requireAgency(this.db);
    const { orgId } = orgContext();
    const l = await this.find(id);
    await this.audit.record({ action: 'landlord.reveal_id', entity: 'landlord', entityId: id });
    return { idNumber: this.ids.reveal(l.idNumberEnc, orgId, 'landlord') };
  }

  async create(dto: CreateLandlordDto) {
    await requireAgency(this.db);
    const { orgId } = orgContext();
    const idNumber = this.ids.normalize(dto.idNumber);
    const data = {
      name: dto.name.trim(),
      kind: dto.kind,
      phone: requiredPhone('phone', dto.phone),
      email: optionalEmail('email', dto.email) ?? null,
      kraPin: upper(dto.kraPin) ?? null,
      ...this.ids.seal(idNumber, orgId, 'landlord'),
    };
    const row = await this.write(async (tx) => {
      const created = await tx.landlord.create({
        data: { ...data, orgId, code: await nextCode(tx, orgId, 'landlord', 'L', 4) },
        include: WITH_COUNT,
      });
      await this.audit.record(
        {
          action: 'landlord.create',
          entity: 'landlord',
          entityId: created.id,
          after: snapshot(created),
        },
        tx,
      );
      return created;
    });
    return this.toLandlord(row);
  }

  async update(id: string, dto: UpdateLandlordDto) {
    await requireAgency(this.db);
    const { orgId } = orgContext();
    const before = await this.find(id);
    const data: Prisma.LandlordUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.kind !== undefined ? { kind: dto.kind } : {}),
      ...(dto.phone !== undefined ? { phone: requiredPhone('phone', dto.phone) } : {}),
      ...(dto.email !== undefined ? { email: optionalEmail('email', dto.email) } : {}),
      ...(dto.kraPin !== undefined ? { kraPin: upper(dto.kraPin) } : {}),
      ...(dto.idNumber !== undefined
        ? this.ids.seal(this.ids.normalize(dto.idNumber), orgId, 'landlord')
        : {}),
      ...(dto.status !== undefined ? { status: dto.status } : {}),
    };
    const row = await this.write(async (tx) => {
      const updated = await tx.landlord.update({ where: { id }, data, include: WITH_COUNT });
      await this.audit.record(
        {
          action: 'landlord.update',
          entity: 'landlord',
          entityId: id,
          before: snapshot(before),
          after: snapshot(updated),
        },
        tx,
      );
      return updated;
    });
    return this.toLandlord(row);
  }

  async remove(id: string) {
    await requireAgency(this.db);
    const l = await this.find(id);
    if (l._count.properties > 0) {
      throw AppError.conflict(
        'This landlord still has properties. Move or delete them first, or mark the landlord inactive.',
        'LANDLORD_HAS_PROPERTIES',
      );
    }
    await this.db.$transaction(async (tx) => {
      const [consentCount, reqCount, refCount] = await Promise.all([
        tx.partnerConsent.count({ where: { landlordId: id } }),
        tx.partnerConsentRequest.count({ where: { landlordId: id } }),
        tx.referral.count({ where: { landlordId: id } }),
      ]);
      if (consentCount > 0 || reqCount > 0 || refCount > 0) {
        throw AppError.conflict(
          "This landlord has records that can't be deleted. Mark them inactive instead.",
          'LANDLORD_HAS_RECORDS',
        );
      }
      await tx.landlord.delete({ where: { id } });
      await this.audit.record(
        { action: 'landlord.delete', entity: 'landlord', entityId: id, before: snapshot(l) },
        tx,
      );
    });
  }

  /**
   * Phase 23, slice 6 (§7, §9, §10): agency view of landlord financing on the landlord's page.
   * Returns only whether a new request is available and the latest agency request's status.
   * Never exposes the lender's decision, amount, payment, or landlord-started referrals.
   */
  async getFinancing(id: string) {
    await requireAgency(this.db);
    const l = await this.find(id);
    const today = todayInNairobi();
    const todayDate = parseDateOnly(today);
    const windowPeriods = lastMonths(today, 12);

    const [
      orgProduct,
      partner,
      paidRemittances12m,
      agencyCollectsCount,
      openRefCount,
      openReqCount,
      latestRequest,
      repaymentPlan,
    ] = await Promise.all([
      this.db.orgFinancialProduct.findFirst({
        where: { product: 'LANDLORD_FINANCING' },
        select: { id: true, remittanceDeductions: true },
      }),
      this.db.financialPartner.findFirst({
        where: { product: 'LANDLORD_FINANCING', enabled: true },
        select: { id: true, landlordRepayment: true },
      }),
      this.db.remittance.count({
        where: {
          landlordId: id,
          direction: 'TO_LANDLORD',
          status: 'PAID',
          period: { in: windowPeriods },
        },
      }),
      this.db.managementAgreement.count({
        where: {
          landlordId: id,
          collection: 'AGENCY_COLLECTS',
          startDate: { lte: todayDate },
          OR: [{ endDate: null }, { endDate: { gte: todayDate } }],
        },
      }),
      this.db.referral.count({
        where: {
          landlordId: id,
          product: 'LANDLORD_FINANCING',
          status: { in: [...OPEN_LANDLORD_REFERRAL_STATUSES] },
        },
      }),
      this.db.partnerConsentRequest.count({
        where: {
          landlordId: id,
          product: 'LANDLORD_FINANCING',
          status: 'REQUESTED',
        },
      }),
      this.db.partnerConsentRequest.findFirst({
        where: { landlordId: id, product: 'LANDLORD_FINANCING' },
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          status: true,
          requestedAt: true,
          expiresAt: true,
          answeredAt: true,
          partner: { select: { name: true, lenderName: true } },
        },
      }),
      this.db.repaymentPlan.findFirst({
        where: { landlordId: id, referral: { landlordRepayment: 'FROM_REMITTANCES' } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          installmentMinor: true,
          totalMinor: true,
          collectedMinor: true,
          startPeriod: true,
          status: true,
          partner: { select: { name: true, lenderName: true } },
        },
      }),
    ]);

    const available = isLandlordFinancingEligible({
      orgKind: 'AGENCY',
      orgProductEnabled: Boolean(orgProduct),
      partnerEnabled: Boolean(partner),
      landlordStatus: l.status,
      hasPortalAccess: Boolean(l.userId),
      hasPaidRemittance12m: paidRemittances12m > 0,
      hasOpenReferral: openRefCount > 0,
      hasOpenRequest: openReqCount > 0,
      forStaffRequest: true,
      landlordRepayment: partner?.landlordRepayment,
      remittanceDeductionsEnabled: Boolean(orgProduct?.remittanceDeductions),
      hasAgencyCollectsAgreement: agencyCollectsCount > 0,
    });

    return {
      available,
      request: latestRequest
        ? {
            id: latestRequest.id,
            status: latestRequest.status,
            lenderName: latestRequest.partner.lenderName || latestRequest.partner.name,
            requestedAt: latestRequest.requestedAt.toISOString(),
            expiresAt: latestRequest.expiresAt.toISOString(),
            answeredAt: latestRequest.answeredAt ? latestRequest.answeredAt.toISOString() : null,
          }
        : null,
      ...(repaymentPlan
        ? {
            repaymentPlan: {
              id: repaymentPlan.id,
              lenderName: repaymentPlan.partner.lenderName || repaymentPlan.partner.name,
              installmentMinor: Number(repaymentPlan.installmentMinor),
              totalMinor: Number(repaymentPlan.totalMinor),
              collectedMinor: Number(repaymentPlan.collectedMinor),
              remainingMinor: Number(repaymentPlan.totalMinor - repaymentPlan.collectedMinor),
              startPeriod: repaymentPlan.startPeriod,
              status: repaymentPlan.status,
            },
          }
        : {}),
    };
  }

  /**
   * Phase 23, slice 6 (§7): agency staff suggest a rent advance to a landlord.
   * Requires landlords:update, step-up code, agency org, and is audited.
   */
  async requestFinancing(id: string) {
    requireStepUp();
    await requireAgency(this.db);
    const ctx = orgContext();
    await this.find(id);
    const today = todayInNairobi();
    const todayDate = parseDateOnly(today);
    const windowPeriods = lastMonths(today, 12);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONSENT_REQUEST_DAYS * 86_400_000);

    let created: {
      id: string;
      status: string;
      requestedAt: Date;
      expiresAt: Date;
      answeredAt: Date | null;
      lenderName: string;
      userId: string | null;
    };

    try {
      created = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "landlords" WHERE id = ${id}::uuid FOR UPDATE`;

        const [
          liveLandlord,
          orgProduct,
          partner,
          paidRemittances12m,
          agencyCollectsCount,
          openRefCount,
          openReqCount,
        ] = await Promise.all([
          tx.landlord.findUnique({
            where: { id },
            select: { status: true, userId: true },
          }),
          tx.orgFinancialProduct.findFirst({
            where: { product: 'LANDLORD_FINANCING' },
            select: { id: true, remittanceDeductions: true },
          }),
          tx.financialPartner.findFirst({
            where: { product: 'LANDLORD_FINANCING', enabled: true },
            select: { id: true, name: true, lenderName: true, landlordRepayment: true },
          }),
          tx.remittance.count({
            where: {
              landlordId: id,
              direction: 'TO_LANDLORD',
              status: 'PAID',
              period: { in: windowPeriods },
            },
          }),
          tx.managementAgreement.count({
            where: {
              landlordId: id,
              collection: 'AGENCY_COLLECTS',
              startDate: { lte: todayDate },
              OR: [{ endDate: null }, { endDate: { gte: todayDate } }],
            },
          }),
          tx.referral.count({
            where: {
              landlordId: id,
              product: 'LANDLORD_FINANCING',
              status: { in: [...OPEN_LANDLORD_REFERRAL_STATUSES] },
            },
          }),
          tx.partnerConsentRequest.count({
            where: {
              landlordId: id,
              product: 'LANDLORD_FINANCING',
              status: 'REQUESTED',
            },
          }),
        ]);

        const ok =
          liveLandlord &&
          partner &&
          isLandlordFinancingEligible({
            orgKind: 'AGENCY',
            orgProductEnabled: Boolean(orgProduct),
            partnerEnabled: true,
            landlordStatus: liveLandlord.status,
            hasPortalAccess: Boolean(liveLandlord.userId),
            hasPaidRemittance12m: paidRemittances12m > 0,
            hasOpenReferral: openRefCount > 0,
            hasOpenRequest: openReqCount > 0,
            forStaffRequest: true,
            landlordRepayment: partner.landlordRepayment,
            remittanceDeductionsEnabled: Boolean(orgProduct?.remittanceDeductions),
            hasAgencyCollectsAgreement: agencyCollectsCount > 0,
          });

        if (!ok) {
          throw AppError.conflict(
            'Landlord financing is not available for this landlord right now.',
            'LANDLORD_FINANCING_NOT_AVAILABLE',
          );
        }

        const reqRow = await tx.partnerConsentRequest.create({
          data: {
            orgId: ctx.orgId,
            landlordId: id,
            tenantId: null,
            tenancyId: null,
            partnerId: partner.id,
            product: 'LANDLORD_FINANCING',
            requestedById: ctx.userId,
            requestedAt: now,
            expiresAt,
            status: 'REQUESTED',
          },
        });

        await this.audit.record(
          {
            action: 'landlord.financing.request',
            entity: 'landlord',
            entityId: id,
            after: {
              requestId: reqRow.id,
              product: 'LANDLORD_FINANCING',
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
          lenderName: partner.lenderName || partner.name,
          userId: liveLandlord.userId,
        };
      });
    } catch (err) {
      if (violatesUnique(err, 'partner_consent_requests_landlord_open_uidx')) {
        throw AppError.conflict(
          'A financing request is already open for this landlord.',
          'LANDLORD_FINANCING_NOT_AVAILABLE',
        );
      }
      throw err;
    }

    // Notify landlord in-app + push (never SMS, §7).
    if (created.userId && this.notifications) {
      const org = await this.db.organization.findUnique({
        where: { id: ctx.orgId },
        select: { name: true },
      });
      const agencyName = org?.name ?? 'Your agency';
      await this.notifications.notifyUser({
        userId: created.userId,
        orgId: ctx.orgId,
        kind: 'PARTNER_CONSENT_REQUEST',
        title: `${agencyName} suggests an advance against your rent from ${created.lenderName}`,
        body: 'Open your owner portal to review what will be shared and agree or decline.',
        actionUrl: '/owner',
      });
    }

    return {
      id: created.id,
      status: created.status,
      lenderName: created.lenderName,
      requestedAt: created.requestedAt.toISOString(),
      expiresAt: created.expiresAt.toISOString(),
      answeredAt: created.answeredAt ? created.answeredAt.toISOString() : null,
    };
  }

  /**
   * Phase 23, slice 6 (§7): agency staff cancel an open REQUESTED financing request.
   */
  async cancelFinancingRequest(id: string, requestId: string) {
    await requireAgency(this.db);
    await this.find(id);
    const now = new Date();

    const result = await this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
        SELECT id, status::text AS status
        FROM "partner_consent_requests"
        WHERE id = ${requestId}::uuid AND "landlordId" = ${id}::uuid
        FOR UPDATE
      `;
      if (!locked[0]) {
        throw AppError.notFound('Consent request');
      }

      const changed = await tx.partnerConsentRequest.updateMany({
        where: { id: requestId, landlordId: id, status: 'REQUESTED' },
        data: { status: 'CANCELLED', answeredAt: now },
      });
      if (changed.count === 0) {
        throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
      }

      await this.audit.record(
        {
          action: 'landlord.financing.cancel',
          entity: 'landlord',
          entityId: id,
          after: { requestId, status: 'CANCELLED' },
        },
        tx,
      );

      return tx.partnerConsentRequest.findUniqueOrThrow({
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
    });

    return {
      id: result.id,
      status: result.status,
      lenderName: result.partner.lenderName || result.partner.name,
      requestedAt: result.requestedAt.toISOString(),
      expiresAt: result.expiresAt.toISOString(),
      answeredAt: result.answeredAt ? result.answeredAt.toISOString() : null,
    };
  }

  private async find(id: string): Promise<LandlordRow> {
    const l = await this.db.landlord.findFirst({
      where: { AND: [{ id }, landlordScope()] },
      include: WITH_COUNT,
    });
    if (!l) throw AppError.notFound('Landlord');
    return l;
  }

  /** Runs a write; a duplicate ID number (blind index) becomes 409 ID_NUMBER_TAKEN. */
  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.db.$transaction(fn);
    } catch (e) {
      if (violatesUnique(e, 'idNumberIndex')) {
        throw AppError.conflict('Another landlord has this ID number', 'ID_NUMBER_TAKEN');
      }
      throw e;
    }
  }
}

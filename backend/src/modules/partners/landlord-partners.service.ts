import { Inject, Injectable } from '@nestjs/common';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { OwnerService } from '../agency/owner.service.js';
import { sessionContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { lastMonths } from '../tenant-portal/tenant-insights.js';
import type { CreateOwnerReferralDto, PreviewOwnerPartnerOfferQueryDto } from './partners.dto.js';
import {
  OPEN_LANDLORD_REFERRAL_STATUSES,
  buildLandlordFinancingReferralData,
  consentTextForProduct,
  consentTextHash,
  consentVersionForProduct,
  isLandlordFinancingEligible,
  isValidLandlordFinancingAmount,
  type LandlordFinancingReferralData,
} from './partners.rules.js';
import { referralPayloadContext } from './partners.service.js';

@Injectable()
export class LandlordPartnersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly owner: OwnerService,
  ) {}

  private async loadSnapshot(
    tx: Db,
    landlordId: string,
    amountMinor: bigint,
    requestId?: string,
  ): Promise<{
    partner: {
      id: string;
      name: string;
      lenderName: string;
      licenceAuthority: string | null;
      licenceNumber: string | null;
      costSummary: string | null;
      repaymentTerms: string | null;
      privacyPolicyUrl: string | null;
      minAmount: bigint;
      maxAmount: bigint;
    };
    agencyName: string;
    data: LandlordFinancingReferralData;
  }> {
    let requiredPartnerId: string | null = null;
    if (requestId) {
      const req = await tx.partnerConsentRequest.findFirst({
        where: { id: requestId, landlordId, product: 'LANDLORD_FINANCING' },
        select: { id: true, status: true, partnerId: true },
      });
      if (!req) throw AppError.notFound('Consent request');
      if (req.status !== 'REQUESTED') {
        throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
      }
      requiredPartnerId = req.partnerId;
    }

    const today = todayInNairobi();
    const windowPeriods = lastMonths(today, 12);

    const [landlord, orgProduct, partner, openReferral, agreements, properties, remittances] =
      await Promise.all([
        tx.landlord.findUnique({
          where: { id: landlordId },
          select: {
            id: true,
            orgId: true,
            name: true,
            kind: true,
            phone: true,
            email: true,
            status: true,
            userId: true,
            createdAt: true,
            organization: { select: { name: true, kind: true, phone: true, email: true } },
          },
        }),
        tx.orgFinancialProduct.findFirst({
          where: { product: 'LANDLORD_FINANCING' },
          select: { id: true },
        }),
        this.prisma.financialPartner.findFirst({
          where: { product: 'LANDLORD_FINANCING', enabled: true },
        }),
        tx.referral.findFirst({
          where: {
            landlordId,
            product: 'LANDLORD_FINANCING',
            status: { in: [...OPEN_LANDLORD_REFERRAL_STATUSES] },
          },
          select: { id: true },
        }),
        tx.managementAgreement.findMany({
          where: { landlordId },
          select: { startDate: true },
          orderBy: { startDate: 'asc' },
          take: 1,
        }),
        tx.property.findMany({
          where: { landlordId },
          select: {
            id: true,
            units: {
              select: {
                id: true,
                tenancies: {
                  where: { kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
                  select: { id: true },
                  take: 1,
                },
              },
            },
          },
        }),
        tx.remittance.findMany({
          where: {
            landlordId,
            status: 'PAID',
            direction: 'TO_LANDLORD',
            period: { in: windowPeriods },
          },
          select: { period: true, direction: true, status: true, net: true },
        }),
      ]);

    if (!landlord) throw AppError.notFound('Landlord');

    const partnerMatches = Boolean(
      partner && (requiredPartnerId === null || partner.id === requiredPartnerId),
    );

    const eligible =
      partnerMatches &&
      isLandlordFinancingEligible({
        orgKind: landlord.organization.kind,
        orgProductEnabled: Boolean(orgProduct),
        partnerEnabled: Boolean(partner?.enabled),
        landlordStatus: landlord.status,
        hasPortalAccess: Boolean(landlord.userId),
        hasPaidRemittance12m: remittances.length > 0,
        hasOpenReferral: Boolean(openReferral),
      });

    if (!eligible || !partner) {
      throw AppError.conflict(
        'This financing offer is no longer available.',
        'OFFER_NO_LONGER_AVAILABLE',
      );
    }

    if (!isValidLandlordFinancingAmount(amountMinor, partner.minAmount, partner.maxAmount)) {
      throw AppError.fieldInvalid(
        'amount',
        'Amount must be in whole shillings within the lender range.',
      );
    }

    const totalUnits = properties.reduce((sum, p) => sum + p.units.length, 0);
    const occupiedUnits = properties.reduce(
      (sum, p) => sum + p.units.filter((u) => u.tenancies.length > 0).length,
      0,
    );
    const managedSince = agreements[0]?.startDate
      ? formatDateOnly(agreements[0].startDate)
      : formatDateOnly(landlord.createdAt);

    const data = buildLandlordFinancingReferralData({
      name: landlord.name,
      landlordKind: landlord.kind,
      phone: landlord.phone,
      email: landlord.email,
      agencyName: landlord.organization.name,
      agencyPhone: landlord.organization.phone,
      agencyEmail: landlord.organization.email,
      requestedAmountMinor: amountMinor,
      managedSince,
      properties: properties.length,
      units: totalUnits,
      occupiedUnits,
      windowPeriods,
      remittances,
    });

    return {
      partner: {
        id: partner.id,
        name: partner.name,
        lenderName: partner.lenderName || partner.name,
        licenceAuthority: partner.licenceAuthority,
        licenceNumber: partner.licenceNumber,
        costSummary: partner.costSummary,
        repaymentTerms: partner.repaymentTerms,
        privacyPolicyUrl: partner.privacyPolicyUrl,
        minAmount: partner.minAmount,
        maxAmount: partner.maxAmount,
      },
      agencyName: landlord.organization.name,
      data,
    };
  }

  async listOffers(landlordId: string) {
    return this.owner.as(landlordId, async () => {
      const today = todayInNairobi();
      const windowPeriods = lastMonths(today, 12);

      const [
        landlord,
        orgProduct,
        partner,
        openReferralCount,
        paidRemittanceCount,
        requests,
        referrals,
      ] = await Promise.all([
        this.db.landlord.findUnique({
          where: { id: landlordId },
          select: {
            status: true,
            userId: true,
            organization: { select: { name: true, kind: true } },
          },
        }),
        this.db.orgFinancialProduct.findFirst({
          where: { product: 'LANDLORD_FINANCING' },
          select: { id: true },
        }),
        this.prisma.financialPartner.findFirst({
          where: { product: 'LANDLORD_FINANCING', enabled: true },
        }),
        this.db.referral.count({
          where: {
            landlordId,
            product: 'LANDLORD_FINANCING',
            status: { in: [...OPEN_LANDLORD_REFERRAL_STATUSES] },
          },
        }),
        this.db.remittance.count({
          where: {
            landlordId,
            status: 'PAID',
            direction: 'TO_LANDLORD',
            period: { in: windowPeriods },
          },
        }),
        this.db.partnerConsentRequest.findMany({
          where: { landlordId, product: 'LANDLORD_FINANCING', status: 'REQUESTED' },
          include: { partner: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        this.db.referral.findMany({
          where: { landlordId, product: 'LANDLORD_FINANCING' },
          include: { partner: { select: { id: true, name: true, lenderName: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      ]);

      if (!landlord) throw AppError.notFound('Landlord');

      const eligible = isLandlordFinancingEligible({
        orgKind: landlord.organization.kind,
        orgProductEnabled: Boolean(orgProduct),
        partnerEnabled: Boolean(partner?.enabled),
        landlordStatus: landlord.status,
        hasPortalAccess: Boolean(landlord.userId),
        hasPaidRemittance12m: paidRemittanceCount > 0,
        hasOpenReferral: openReferralCount > 0,
      });

      const offers =
        eligible && partner
          ? [
              {
                product: 'LANDLORD_FINANCING' as const,
                agencyName: landlord.organization.name,
                lenderName: partner.lenderName || partner.name,
                licenceAuthority: partner.licenceAuthority,
                licenceNumber: partner.licenceNumber,
                costSummary: partner.costSummary,
                repaymentTerms: partner.repaymentTerms,
                privacyPolicyUrl: partner.privacyPolicyUrl,
                minAmount: Number(partner.minAmount),
                maxAmount: Number(partner.maxAmount),
              },
            ]
          : [];

      const filteredRequests =
        eligible && partner
          ? requests
              .filter((r) => r.partnerId === partner.id)
              .map((r) => ({
                id: r.id,
                product: r.product,
                agencyName: landlord.organization.name,
                lenderName: r.partner.lenderName || r.partner.name,
                licenceAuthority: r.partner.licenceAuthority,
                licenceNumber: r.partner.licenceNumber,
                costSummary: r.partner.costSummary,
                repaymentTerms: r.partner.repaymentTerms,
                privacyPolicyUrl: r.partner.privacyPolicyUrl,
                minAmount: Number(r.partner.minAmount),
                maxAmount: Number(r.partner.maxAmount),
                requestedAt: r.requestedAt.toISOString(),
                expiresAt: r.expiresAt.toISOString(),
              }))
          : [];

      return {
        offers,
        requests: filteredRequests,
        referrals: referrals.map((r) => ({
          id: r.id,
          product: r.product,
          lenderName: r.partner.lenderName || r.partner.name,
          status: r.status,
          partnerReference: r.partnerReference,
          partnerLink: r.partnerLink,
          partnerMessage: r.partnerMessage,
          paymentAmount: r.paymentAmount !== null ? Number(r.paymentAmount) : null,
          paymentPaidAt: r.paymentPaidAt ? formatDateOnly(r.paymentPaidAt) : null,
          statusAt: r.statusAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  async previewOffer(landlordId: string, q: PreviewOwnerPartnerOfferQueryDto) {
    if (q.product !== 'LANDLORD_FINANCING') {
      throw AppError.fieldInvalid(
        'product',
        'Only LANDLORD_FINANCING is available in the owner portal.',
      );
    }
    return this.owner.as(landlordId, async () => {
      const snap = await this.loadSnapshot(this.db, landlordId, BigInt(q.amount), q.requestId);
      const consentText = consentTextForProduct(
        'LANDLORD_FINANCING',
        snap.partner.lenderName,
        snap.agencyName,
      );
      return {
        product: 'LANDLORD_FINANCING' as const,
        requestId: q.requestId ?? null,
        showAgencySeesAnswer: Boolean(q.requestId),
        agencyName: snap.agencyName,
        partner: {
          lenderName: snap.partner.lenderName,
          licenceAuthority: snap.partner.licenceAuthority,
          licenceNumber: snap.partner.licenceNumber,
          costSummary: snap.partner.costSummary,
          repaymentTerms: snap.partner.repaymentTerms,
          privacyPolicyUrl: snap.partner.privacyPolicyUrl,
          minAmount: Number(snap.partner.minAmount),
          maxAmount: Number(snap.partner.maxAmount),
        },
        consent: {
          version: consentVersionForProduct('LANDLORD_FINANCING'),
          text: consentText,
        },
        data: snap.data,
      };
    });
  }

  async createReferral(
    landlordId: string,
    dto: CreateOwnerReferralDto,
    meta: { ip: string | null; userAgent: string | null },
  ) {
    if (dto.product !== 'LANDLORD_FINANCING') {
      throw AppError.fieldInvalid(
        'product',
        'Only LANDLORD_FINANCING is available in the owner portal.',
      );
    }
    return this.owner.as(landlordId, async () => {
      const ctx = sessionContext();
      const amountMinor = BigInt(dto.amount);

      try {
        const created = await this.db.$transaction(async (tx) => {
          // Plan review change 2: lock the request row FOR UPDATE when answering an agency request,
          // or lock the landlord row FOR UPDATE when starting directly.
          if (dto.requestId) {
            await tx.$executeRaw`
              SELECT id FROM "partner_consent_requests"
              WHERE id = ${dto.requestId}::uuid AND "landlordId" = ${landlordId}::uuid
              FOR UPDATE
            `;
          } else {
            await tx.$executeRaw`
              SELECT id FROM "landlords" WHERE id = ${landlordId}::uuid FOR UPDATE
            `;
          }

          const snap = await this.loadSnapshot(
            tx as unknown as Db,
            landlordId,
            amountMinor,
            dto.requestId,
          );

          const landlordRow = await tx.landlord.findUniqueOrThrow({
            where: { id: landlordId },
            select: { orgId: true },
          });

          const consentText = consentTextForProduct(
            'LANDLORD_FINANCING',
            snap.partner.lenderName,
            snap.agencyName,
          );
          const consent = await tx.partnerConsent.create({
            data: {
              orgId: landlordRow.orgId,
              userId: ctx.userId,
              tenantId: null,
              landlordId,
              partnerId: snap.partner.id,
              product: 'LANDLORD_FINANCING',
              textVersion: consentVersionForProduct('LANDLORD_FINANCING'),
              textHash: consentTextHash(consentText),
              ip: meta.ip,
              userAgent: meta.userAgent?.slice(0, 500) ?? null,
            },
          });

          const now = new Date();
          const ref = await tx.referral.create({
            data: {
              orgId: landlordRow.orgId,
              tenantId: null,
              landlordId,
              partnerId: snap.partner.id,
              product: 'LANDLORD_FINANCING',
              consentId: consent.id,
              invoiceId: null,
              tenancyId: null,
              status: 'PENDING',
              payloadEnc: Uint8Array.from(Buffer.alloc(0)),
              nextAttemptAt: now,
              statusAt: now,
            },
          });

          const payloadEnc = Uint8Array.from(
            this.cipher.encrypt(
              JSON.stringify(snap.data),
              referralPayloadContext(landlordRow.orgId, ref.id),
            ),
          );

          const saved = await tx.referral.update({
            where: { id: ref.id },
            data: { payloadEnc },
          });

          if (dto.requestId) {
            const changed = await tx.partnerConsentRequest.updateMany({
              where: { id: dto.requestId, landlordId, status: 'REQUESTED' },
              data: { status: 'AGREED', answeredAt: now, referralId: saved.id },
            });
            if (changed.count === 0) {
              throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
            }
          }

          return { referral: saved, lenderName: snap.partner.lenderName };
        });

        return {
          id: created.referral.id,
          product: created.referral.product,
          landlordId: created.referral.landlordId,
          lenderName: created.lenderName,
          status: created.referral.status,
          statusAt: created.referral.statusAt.toISOString(),
          createdAt: created.referral.createdAt.toISOString(),
        };
      } catch (err) {
        if (violatesUnique(err, 'referrals_landlord_product_open_uidx')) {
          throw AppError.conflict(
            'You already have an open financing request with this lender.',
            'OFFER_NO_LONGER_AVAILABLE',
          );
        }
        throw err;
      }
    });
  }

  async declineConsentRequest(landlordId: string, requestId: string) {
    return this.owner.as(landlordId, async () => {
      const now = new Date();
      await this.db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
          SELECT id, status::text AS status
          FROM "partner_consent_requests"
          WHERE id = ${requestId}::uuid AND "landlordId" = ${landlordId}::uuid
          FOR UPDATE
        `;
        if (!locked[0]) throw AppError.notFound('Consent request');
        const changed = await tx.partnerConsentRequest.updateMany({
          where: { id: requestId, landlordId, status: 'REQUESTED' },
          data: { status: 'DECLINED', answeredAt: now },
        });
        if (changed.count === 0) {
          throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
        }
      });
      return { id: requestId, status: 'DECLINED', answeredAt: now.toISOString() };
    });
  }

  async listConsents(landlordId: string) {
    return this.owner.as(landlordId, async () => {
      const rows = await this.db.partnerConsent.findMany({
        where: { landlordId },
        include: { partner: { select: { name: true, lenderName: true } } },
        orderBy: [{ givenAt: 'desc' }, { id: 'desc' }],
      });
      return rows.map((c) => ({
        id: c.id,
        product: c.product,
        lenderName: c.partner.lenderName || c.partner.name,
        textVersion: c.textVersion,
        givenAt: c.givenAt.toISOString(),
        withdrawnAt: c.withdrawnAt ? c.withdrawnAt.toISOString() : null,
      }));
    });
  }

  async withdrawConsent(landlordId: string, consentId: string) {
    return this.owner.as(landlordId, async () => {
      const existing = await this.db.partnerConsent.findFirst({
        where: { id: consentId, landlordId },
      });
      if (!existing) throw AppError.notFound('Consent');

      if (existing.withdrawnAt) {
        return {
          id: existing.id,
          withdrawnAt: existing.withdrawnAt.toISOString(),
        };
      }

      const now = new Date();
      await this.db.$transaction(async (tx) => {
        await tx.partnerConsent.update({
          where: { id: consentId },
          data: { withdrawnAt: now },
        });

        // Unsent PENDING referrals become WITHDRAWN without sending a notice.
        await tx.referral.updateMany({
          where: { consentId, status: 'PENDING', sentAt: null },
          data: { status: 'WITHDRAWN', statusAt: now, nextAttemptAt: null, lockedUntil: null },
        });

        // Sent PENDING/SENT referrals become WITHDRAWN and queue a withdrawal notice.
        await tx.referral.updateMany({
          where: { consentId, status: { in: ['PENDING', 'SENT'] }, sentAt: { not: null } },
          data: {
            status: 'WITHDRAWN',
            statusAt: now,
            nextAttemptAt: null,
            lockedUntil: null,
            withdrawalNoticeStatus: 'PENDING',
            withdrawalNoticeNextAttemptAt: now,
          },
        });

        // Already decided/paid referrals keep their status, but queue a withdrawal notice if sent.
        await tx.referral.updateMany({
          where: {
            consentId,
            sentAt: { not: null },
            status: { notIn: ['PENDING', 'SENT', 'WITHDRAWN'] },
            withdrawalNoticeStatus: null,
          },
          data: {
            withdrawalNoticeStatus: 'PENDING',
            withdrawalNoticeNextAttemptAt: now,
          },
        });
      });

      return { id: consentId, withdrawnAt: now.toISOString() };
    });
  }
}

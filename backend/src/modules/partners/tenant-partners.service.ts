import { Inject, Injectable } from '@nestjs/common';
import {
  currentContext,
  runWithContext,
  withoutOrgScope,
} from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { sessionContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { certificateFigures } from '../tenant-portal/payment-certificate.js';
import { lastMonths } from '../tenant-portal/tenant-insights.js';
import type { CreateTenantReferralDto } from './partners.dto.js';
import {
  OPEN_REFERRAL_STATUSES,
  RENT_ADVANCE_CONSENT_VERSION,
  buildPayTo,
  buildRentAdvanceReferralData,
  consentTextForRentAdvance,
  consentTextHash,
  isRentAdvanceEligible,
  type RentAdvanceReferralData,
} from './partners.rules.js';
import { referralPayloadContext } from './partners.service.js';

interface OwnedTenant {
  id: string;
  orgId: string;
  code: string;
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
}

@Injectable()
export class TenantPartnersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
  ) {}

  /** Resolves a tenant account owned by the signed-in human user; 404 otherwise. */
  private async asTenant<T>(
    accountId: string,
    fn: (tenant: OwnedTenant) => Promise<T>,
  ): Promise<T> {
    const ctx = sessionContext();
    const tenant = await withoutOrgScope(() =>
      this.prisma.tenant.findFirst({
        where: { id: accountId, userId: ctx.userId, organization: { status: { not: 'CLOSED' } } },
        select: {
          id: true,
          orgId: true,
          code: true,
          firstName: true,
          lastName: true,
          phone: true,
          email: true,
        },
      }),
    );
    if (!tenant) throw AppError.notFound('Tenant account');

    return runWithContext({ ...currentContext()!, orgId: tenant.orgId }, () => fn(tenant));
  }

  /**
   * Computes the 12-month payment history figures and builds the exact §5 referral payload
   * for a specific tenant and invoice. Used by BOTH preview and Agree (Plan review change 4).
   */
  private async buildRentAdvanceSnapshot(
    tx: Db,
    tenant: OwnedTenant,
    invoiceId: string,
  ): Promise<{
    eligible: boolean;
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
    } | null;
    data: RentAdvanceReferralData | null;
    amountDueMinor: bigint;
  }> {
    const [partner, orgProduct, invoice, openReferral, org] = await Promise.all([
      this.prisma.financialPartner.findFirst({
        where: { product: 'RENT_ADVANCE', enabled: true },
      }),
      tx.orgFinancialProduct.findUnique({
        where: { orgId_product: { orgId: tenant.orgId, product: 'RENT_ADVANCE' } },
      }),
      tx.invoice.findFirst({
        where: { id: invoiceId, tenantId: tenant.id },
        select: {
          id: true,
          propertyId: true,
          status: true,
          total: true,
          creditedAmount: true,
          amountPaid: true,
          dueDate: true,
          tenancy: {
            select: {
              status: true,
              rentAmount: true,
              unit: { select: { property: { select: { county: true } } } },
            },
          },
        },
      }),
      tx.referral.findFirst({
        where: {
          tenantId: tenant.id,
          invoiceId,
          status: { in: [...OPEN_REFERRAL_STATUSES] },
        },
        select: { id: true },
      }),
      tx.organization.findUniqueOrThrow({
        where: { id: tenant.orgId },
        select: { name: true },
      }),
    ]);

    if (!invoice) {
      throw AppError.notFound('Invoice');
    }

    const channels = await tx.paymentChannel.findMany({
      where: {
        status: 'ACTIVE',
        kind: { in: ['MPESA_PAYBILL', 'BANK_ACCOUNT'] },
        OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: invoice.propertyId } }],
      },
      select: {
        kind: true,
        name: true,
        shortcode: true,
        bankName: true,
        accountNumber: true,
        accountName: true,
        propertyIds: true,
        status: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const payTo = buildPayTo(channels, invoice.propertyId, tenant.code);

    const balanceMinor = invoice.total - invoice.creditedAmount - invoice.amountPaid;
    const eligible = Boolean(
      partner &&
      isRentAdvanceEligible({
        orgProductEnabled: Boolean(orgProduct),
        partnerEnabled: partner.enabled,
        invoiceStatus: invoice.status,
        balanceMinor,
        minAmount: partner.minAmount,
        maxAmount: partner.maxAmount,
        tenancyStatus: invoice.tenancy.status,
        hasOpenReferral: Boolean(openReferral),
        hasPayTo: payTo.length > 0,
      }),
    );

    if (!partner) {
      return { eligible: false, partner: null, data: null, amountDueMinor: balanceMinor };
    }

    const today = todayInNairobi();
    const fromDate = parseDateOnly(`${lastMonths(today, 12)[0]}-01`);
    const toDate = parseDateOnly(today);

    const historyInvoices = await tx.invoice.findMany({
      where: {
        tenantId: tenant.id,
        tenancy: { kind: 'OCCUPANCY' },
        status: { not: 'VOID' },
        dueDate: { gte: fromDate, lte: toDate },
      },
      select: {
        dueDate: true,
        total: true,
        creditedAmount: true,
        allocations: { select: { amount: true, payment: { select: { receivedAt: true } } } },
      },
    });

    const figures = certificateFigures(
      historyInvoices.map((i) => ({
        dueDate: i.dueDate,
        net: i.total - i.creditedAmount,
        allocations: i.allocations.map((a) => ({
          amount: a.amount,
          receivedAt: a.payment.receivedAt,
        })),
      })),
    );

    const data = buildRentAdvanceReferralData({
      firstName: tenant.firstName,
      lastName: tenant.lastName,
      phone: tenant.phone,
      email: tenant.email,
      organizationName: org.name,
      county: invoice.tenancy.unit.property.county ?? null,
      amountDueMinor: balanceMinor > 0n ? balanceMinor : 0n,
      dueDate: formatDateOnly(invoice.dueDate),
      monthlyRentMinor: invoice.tenancy.rentAmount,
      figures,
      payTo,
    });

    return {
      eligible,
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
      data,
      amountDueMinor: balanceMinor,
    };
  }

  /** Lists eligible rent-advance offers (by invoiceId) and all of the tenant's referrals. */
  async listOffers(accountId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const [partner, orgProduct, invoices, referrals, channels] = await Promise.all([
        this.prisma.financialPartner.findFirst({
          where: { product: 'RENT_ADVANCE', enabled: true },
        }),
        this.db.orgFinancialProduct.findUnique({
          where: { orgId_product: { orgId: tenant.orgId, product: 'RENT_ADVANCE' } },
        }),
        this.db.invoice.findMany({
          where: {
            tenantId: tenant.id,
            status: { notIn: ['PAID', 'VOID'] },
          },
          select: {
            id: true,
            propertyId: true,
            number: true,
            period: true,
            status: true,
            total: true,
            creditedAmount: true,
            amountPaid: true,
            dueDate: true,
            tenancy: { select: { status: true } },
          },
          orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        }),
        this.db.referral.findMany({
          where: { tenantId: tenant.id },
          include: {
            partner: { select: { id: true, name: true, lenderName: true } },
            payment: { select: { number: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        this.db.paymentChannel.findMany({
          where: {
            status: 'ACTIVE',
            kind: { in: ['MPESA_PAYBILL', 'BANK_ACCOUNT'] },
          },
          select: {
            kind: true,
            name: true,
            shortcode: true,
            bankName: true,
            accountNumber: true,
            accountName: true,
            propertyIds: true,
            status: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

      const openInvoiceIds = new Set(
        referrals.filter((r) => OPEN_REFERRAL_STATUSES.includes(r.status)).map((r) => r.invoiceId),
      );

      const eligibleInvoices: {
        invoiceId: string;
        invoiceNumber: string;
        period: string;
        dueDate: string;
        balanceMinor: number;
      }[] = [];

      if (partner && orgProduct) {
        for (const inv of invoices) {
          const balance = inv.total - inv.creditedAmount - inv.amountPaid;
          const payTo = buildPayTo(channels, inv.propertyId, tenant.code);
          if (
            isRentAdvanceEligible({
              orgProductEnabled: true,
              partnerEnabled: true,
              invoiceStatus: inv.status,
              balanceMinor: balance,
              minAmount: partner.minAmount,
              maxAmount: partner.maxAmount,
              tenancyStatus: inv.tenancy.status,
              hasOpenReferral: openInvoiceIds.has(inv.id),
              hasPayTo: payTo.length > 0,
            })
          ) {
            eligibleInvoices.push({
              invoiceId: inv.id,
              invoiceNumber: inv.number,
              period: inv.period,
              dueDate: formatDateOnly(inv.dueDate),
              balanceMinor: Number(balance),
            });
          }
        }
      }

      return {
        offer:
          partner && orgProduct
            ? {
                product: 'RENT_ADVANCE' as const,
                lenderName: partner.lenderName || partner.name,
                licenceAuthority: partner.licenceAuthority,
                licenceNumber: partner.licenceNumber,
                costSummary: partner.costSummary,
                repaymentTerms: partner.repaymentTerms,
                privacyPolicyUrl: partner.privacyPolicyUrl,
                minAmount: Number(partner.minAmount),
                maxAmount: Number(partner.maxAmount),
                eligibleInvoices,
              }
            : null,
        referrals: referrals.map((r) => ({
          id: r.id,
          invoiceId: r.invoiceId,
          product: r.product,
          lenderName: r.partner.lenderName || r.partner.name,
          status: r.status,
          partnerReference: r.partnerReference,
          partnerLink: r.partnerLink,
          partnerMessage: r.partnerMessage,
          paymentAmount: r.paymentAmount !== null ? Number(r.paymentAmount) : null,
          paymentPaidAt: r.paymentPaidAt ? formatDateOnly(r.paymentPaidAt) : null,
          paymentLinkedAt: r.paymentLinkedAt ? r.paymentLinkedAt.toISOString() : null,
          receiptNumber: r.payment?.number ?? null,
          statusAt: r.statusAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  /** Returns partner terms, consent text/version, and actual tenant values to be sent (§5). */
  async previewOffer(accountId: string, invoiceId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const snap = await this.buildRentAdvanceSnapshot(this.db, tenant, invoiceId);
      if (!snap.eligible || !snap.partner || !snap.data) {
        throw AppError.conflict(
          'This rent-advance offer is no longer available for this invoice.',
          'OFFER_NO_LONGER_AVAILABLE',
        );
      }

      const consentText = consentTextForRentAdvance(snap.partner.lenderName);
      return {
        invoiceId,
        product: 'RENT_ADVANCE' as const,
        partner: {
          lenderName: snap.partner.lenderName,
          licenceAuthority: snap.partner.licenceAuthority,
          licenceNumber: snap.partner.licenceNumber,
          costSummary: snap.partner.costSummary,
          repaymentTerms: snap.partner.repaymentTerms,
          privacyPolicyUrl: snap.partner.privacyPolicyUrl,
        },
        consent: {
          version: RENT_ADVANCE_CONSENT_VERSION,
          text: consentText,
        },
        data: snap.data,
      };
    });
  }

  /**
   * Records consent and creates a PENDING referral in one transaction (§5 + Plan review change 4).
   * Rebuilds the snapshot inside the transaction; if no longer eligible or amountDue changed -> 409 OFFER_NO_LONGER_AVAILABLE.
   */
  async createReferral(
    accountId: string,
    dto: CreateTenantReferralDto,
    meta: { ip: string | null; userAgent: string | null },
  ) {
    return this.asTenant(accountId, async (tenant) => {
      const ctx = sessionContext();

      try {
        const created = await this.db.$transaction(async (tx) => {
          // Lock the invoice row to prevent concurrent payment / duplicate referral races.
          await tx.$executeRaw`
            SELECT id FROM "invoices" WHERE id = ${dto.invoiceId}::uuid AND "orgId" = ${tenant.orgId}::uuid FOR UPDATE
          `;

          const snap = await this.buildRentAdvanceSnapshot(
            tx as unknown as Db,
            tenant,
            dto.invoiceId,
          );
          if (!snap.eligible || !snap.partner || !snap.data) {
            throw AppError.conflict(
              'This rent-advance offer is no longer available for this invoice.',
              'OFFER_NO_LONGER_AVAILABLE',
            );
          }

          if (
            dto.expectedAmountDueMinor !== undefined &&
            BigInt(dto.expectedAmountDueMinor) !== snap.amountDueMinor
          ) {
            throw AppError.conflict(
              'The amount due on this invoice has changed. Review the updated details and try again.',
              'OFFER_NO_LONGER_AVAILABLE',
            );
          }

          const consentText = consentTextForRentAdvance(snap.partner.lenderName);
          const consent = await tx.partnerConsent.create({
            data: {
              orgId: tenant.orgId,
              userId: ctx.userId,
              tenantId: tenant.id,
              partnerId: snap.partner.id,
              product: 'RENT_ADVANCE',
              textVersion: RENT_ADVANCE_CONSENT_VERSION,
              textHash: consentTextHash(consentText),
              ip: meta.ip,
              userAgent: meta.userAgent?.slice(0, 500) ?? null,
            },
          });

          const now = new Date();
          // Create referral with placeholder bytes then encrypt with its generated UUID context.
          const ref = await tx.referral.create({
            data: {
              orgId: tenant.orgId,
              tenantId: tenant.id,
              partnerId: snap.partner.id,
              product: 'RENT_ADVANCE',
              consentId: consent.id,
              invoiceId: dto.invoiceId,
              status: 'PENDING',
              payloadEnc: Uint8Array.from(Buffer.alloc(0)),
              nextAttemptAt: now,
              statusAt: now,
            },
          });

          const payloadEnc = Uint8Array.from(
            this.cipher.encrypt(
              JSON.stringify(snap.data),
              referralPayloadContext(tenant.orgId, ref.id),
            ),
          );

          const saved = await tx.referral.update({
            where: { id: ref.id },
            data: { payloadEnc },
          });

          return {
            referral: saved,
            lenderName: snap.partner.lenderName,
            consentId: consent.id,
          };
        });

        return {
          id: created.referral.id,
          consentId: created.consentId,
          invoiceId: created.referral.invoiceId,
          product: created.referral.product,
          lenderName: created.lenderName,
          status: created.referral.status,
          statusAt: created.referral.statusAt.toISOString(),
          createdAt: created.referral.createdAt.toISOString(),
        };
      } catch (err) {
        if (
          violatesUnique(err, 'referrals_tenant_invoice_open_uidx') ||
          violatesUnique(err, 'invoiceId')
        ) {
          throw AppError.conflict(
            'You already have an active request for this invoice.',
            'OFFER_NO_LONGER_AVAILABLE',
          );
        }
        throw err;
      }
    });
  }

  /** Lists the tenant's consents ("Your consents" on profile, §5). */
  async listConsents(accountId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const rows = await this.db.partnerConsent.findMany({
        where: { tenantId: tenant.id },
        include: {
          partner: { select: { id: true, name: true, lenderName: true } },
        },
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

  /**
   * Withdraws a consent (§5 + Plan review change 2):
   * - sets withdrawnAt;
   * - moves any open undecided referral (PENDING | SENT) to WITHDRAWN;
   * - queues `referral.consent_withdrawn` for API partners whenever `sentAt` is set
   *   (including after APPROVED/DECLINED/EXPIRED, which keep their status), and NEVER
   *   for an unsent PENDING referral.
   */
  async withdrawConsent(accountId: string, consentId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const consent = await this.db.partnerConsent.findFirst({
        where: { id: consentId, tenantId: tenant.id },
        include: { partner: { select: { id: true, connection: true } } },
      });
      if (!consent) throw AppError.notFound('Consent');

      if (consent.withdrawnAt) {
        return {
          id: consent.id,
          withdrawnAt: consent.withdrawnAt.toISOString(),
        };
      }

      const now = new Date();
      await this.db.$transaction(async (tx) => {
        await tx.partnerConsent.update({
          where: { id: consent.id },
          data: { withdrawnAt: now },
        });

        // Conditional updates, not read-then-write: the first locks the undecided rows, so a send
        // the job records meanwhile is either seen here (sentAt set) or sees WITHDRAWN itself.
        await tx.referral.updateMany({
          where: { consentId: consent.id, status: { in: ['PENDING', 'SENT'] } },
          data: { status: 'WITHDRAWN', statusAt: now, nextAttemptAt: null },
        });
        if (consent.partner.connection === 'API') {
          await tx.referral.updateMany({
            where: { consentId: consent.id, sentAt: { not: null }, withdrawalNoticeStatus: null },
            data: { withdrawalNoticeStatus: 'PENDING', withdrawalNoticeNextAttemptAt: now },
          });
        }
      });

      return {
        id: consent.id,
        withdrawnAt: now.toISOString(),
      };
    });
  }
}

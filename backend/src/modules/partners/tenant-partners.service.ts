import { Inject, Injectable } from '@nestjs/common';
import {
  currentContext,
  runWithContext,
  withoutOrgScope,
} from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import type { FinancialProduct } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { sessionContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { LedgerService } from '../payments/ledger.service.js';
import { certificateFigures } from '../tenant-portal/payment-certificate.js';
import { lastMonths } from '../tenant-portal/tenant-insights.js';
import type { CreateTenantReferralDto } from './partners.dto.js';
import {
  OPEN_INSURANCE_REFERRAL_STATUSES,
  OPEN_REFERRAL_STATUSES,
  buildContentsInsuranceReferralData,
  buildDepositFinancingReferralData,
  buildPayTo,
  buildRentAdvanceReferralData,
  buildRentGuaranteeReferralData,
  consentTextForProduct,
  consentTextHash,
  consentVersionForProduct,
  depositOwedMinor,
  isContentsInsuranceEligible,
  isDepositFinancingEligible,
  isInsuranceProduct,
  isRentAdvanceEligible,
  policyStatusOf,
  type ReferralPayloadData,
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
    private readonly ledger: LedgerService,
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
   * Computes eligibility and builds the exact referral payload for `product` on `invoiceId`.
   * Shared by BOTH preview and Agree (Plan review change 4 of slice 1; Plan review changes 1 & 4 of slice 3).
   */
  private async buildProductSnapshot(
    tx: Db,
    tenant: OwnedTenant,
    invoiceId: string,
    product: FinancialProduct,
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
    data: ReferralPayloadData | null;
    amountDueMinor: bigint;
  }> {
    const [partner, orgProduct, invoice, openReferral, org] = await Promise.all([
      this.prisma.financialPartner.findFirst({
        where: { product, enabled: true },
      }),
      tx.orgFinancialProduct.findUnique({
        where: { orgId_product: { orgId: tenant.orgId, product } },
      }),
      tx.invoice.findFirst({
        where: { id: invoiceId, tenantId: tenant.id },
        select: {
          id: true,
          kind: true,
          propertyId: true,
          status: true,
          total: true,
          creditedAmount: true,
          amountPaid: true,
          dueDate: true,
          lines: {
            where: { refundable: true },
            select: { amount: true },
          },
          tenancy: {
            select: {
              status: true,
              rentAmount: true,
              startDate: true,
              leaseEndDate: true,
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
    const today = todayInNairobi();

    if (product === 'DEPOSIT_FINANCING') {
      const open = await this.ledger.openInvoices(tx, tenant.id);
      const isFirstOpenInvoice = open.length > 0 && open[0]!.id === invoice.id;
      const depositTotal = invoice.lines.reduce((sum, l) => sum + l.amount, 0n);
      const depositOwed = depositOwedMinor(depositTotal, invoice.amountPaid, balanceMinor);
      const eligible = Boolean(
        partner &&
        isDepositFinancingEligible({
          orgProductEnabled: Boolean(orgProduct),
          partnerEnabled: partner.enabled,
          invoiceKind: invoice.kind,
          invoiceStatus: invoice.status,
          depositOwedMinor: depositOwed,
          minAmount: partner.minAmount,
          maxAmount: partner.maxAmount,
          isFirstOpenInvoice,
          tenancyStatus: invoice.tenancy.status,
          tenancyStartDate: formatDateOnly(invoice.tenancy.startDate),
          today,
          hasOpenReferral: Boolean(openReferral),
          hasPayTo: payTo.length > 0,
        }),
      );

      if (!partner) {
        return { eligible: false, partner: null, data: null, amountDueMinor: depositOwed };
      }

      const data = buildDepositFinancingReferralData({
        firstName: tenant.firstName,
        lastName: tenant.lastName,
        phone: tenant.phone,
        email: tenant.email,
        organizationName: org.name,
        county: invoice.tenancy.unit.property.county ?? null,
        amountDueMinor: depositOwed,
        depositMinor: depositTotal,
        dueDate: formatDateOnly(invoice.dueDate),
        moveInDate: formatDateOnly(invoice.tenancy.startDate),
        monthlyRentMinor: invoice.tenancy.rentAmount,
        leaseEndDate: invoice.tenancy.leaseEndDate
          ? formatDateOnly(invoice.tenancy.leaseEndDate)
          : null,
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
        amountDueMinor: depositOwed,
      };
    }

    // RENT_ADVANCE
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

  private validateSubject(
    product: FinancialProduct,
    invoiceId?: string,
    tenancyId?: string,
    requestId?: string,
  ): void {
    if (product === 'LANDLORD_FINANCING') {
      throw AppError.fieldInvalid(
        'product',
        'Landlord financing is only available in the owner portal.',
      );
    }
    if (product === 'RENT_GUARANTEE_INSURANCE') {
      if (!requestId || invoiceId || tenancyId) {
        throw AppError.fieldInvalid(
          'requestId',
          'Rent-guarantee insurance requires requestId and must not include invoiceId or tenancyId.',
        );
      }
      return;
    }
    if (product === 'CONTENTS_INSURANCE') {
      if (!tenancyId || invoiceId || requestId) {
        throw AppError.fieldInvalid(
          'tenancyId',
          'Contents insurance requires tenancyId and must not include invoiceId or requestId.',
        );
      }
      return;
    }
    if (!invoiceId || tenancyId || requestId) {
      throw AppError.fieldInvalid(
        'invoiceId',
        'Loan products require invoiceId and must not include tenancyId or requestId.',
      );
    }
  }

  private async buildInsuranceSnapshot(
    tx: Db,
    tenant: OwnedTenant,
    tenancyId: string,
    product: FinancialProduct,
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
    } | null;
    data: ReferralPayloadData | null;
  }> {
    const [partner, orgProduct, tenancy, openReferral, policies, org] = await Promise.all([
      this.prisma.financialPartner.findFirst({
        where: { product, enabled: true },
      }),
      tx.orgFinancialProduct.findUnique({
        where: { orgId_product: { orgId: tenant.orgId, product } },
      }),
      tx.tenancy.findFirst({
        where: { id: tenancyId, tenantId: tenant.id },
        select: {
          id: true,
          status: true,
          kind: true,
          rentAmount: true,
          startDate: true,
          unit: {
            select: {
              number: true,
              property: { select: { name: true, location: true, county: true } },
            },
          },
        },
      }),
      tx.referral.findFirst({
        where: {
          tenantId: tenant.id,
          tenancyId,
          product,
          status: { in: [...OPEN_INSURANCE_REFERRAL_STATUSES] },
        },
        select: { id: true },
      }),
      // Plan review change 2 (slice 4) + §5 (slice 5): count every non-cancelled policy for THIS product.
      tx.insurancePolicy.findMany({
        where: { tenancyId, product },
        select: { coverEnd: true, cancelledOn: true, product: true },
      }),
      tx.organization.findUniqueOrThrow({
        where: { id: tenant.orgId },
        select: { name: true },
      }),
    ]);

    if (!tenancy) {
      throw AppError.notFound('Tenancy');
    }

    const today = todayInNairobi();
    const eligible = Boolean(
      partner &&
      isContentsInsuranceEligible({
        orgProductEnabled: Boolean(orgProduct),
        partnerEnabled: partner.enabled,
        tenancyStatus: tenancy.status,
        tenancyKind: tenancy.kind,
        hasOpenReferral: Boolean(openReferral),
        policies: policies.map((p) => ({
          coverEnd: formatDateOnly(p.coverEnd),
          cancelledOn: p.cancelledOn ? formatDateOnly(p.cancelledOn) : null,
        })),
        today,
      }),
    );

    if (!partner) {
      return { eligible: false, partner: null, data: null };
    }

    const data = buildContentsInsuranceReferralData({
      firstName: tenant.firstName,
      lastName: tenant.lastName,
      phone: tenant.phone,
      email: tenant.email,
      organizationName: org.name,
      propertyName: tenancy.unit.property.name,
      location: tenancy.unit.property.location ?? null,
      county: tenancy.unit.property.county ?? null,
      unitNumber: tenancy.unit.number,
      monthlyRentMinor: tenancy.rentAmount,
      tenancyStartDate: formatDateOnly(tenancy.startDate),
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
      },
      data,
    };
  }

  /**
   * Shared by preview and Agree for RENT_GUARANTEE_INSURANCE (§3 + Plan review change 1).
   * Re-checks REQUESTED status, org product on, request.partnerId still the enabled partner,
   * and tenancy ACTIVE.
   */
  private async buildRentGuaranteeSnapshot(tx: Db, tenant: OwnedTenant, requestId: string) {
    const request = await tx.partnerConsentRequest.findFirst({
      where: {
        id: requestId,
        tenantId: tenant.id,
        product: 'RENT_GUARANTEE_INSURANCE',
      },
      include: {
        partner: true,
        tenancy: {
          select: {
            id: true,
            status: true,
            kind: true,
            rentAmount: true,
            startDate: true,
            leaseEndDate: true,
            unit: {
              select: {
                number: true,
                property: { select: { name: true, location: true, county: true } },
              },
            },
          },
        },
      },
    });
    if (!request) {
      throw AppError.notFound('Consent request');
    }
    if (request.status !== 'REQUESTED') {
      throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
    }

    const [orgProduct, enabledPartner, org] = await Promise.all([
      tx.orgFinancialProduct.findUnique({
        where: { orgId_product: { orgId: tenant.orgId, product: 'RENT_GUARANTEE_INSURANCE' } },
      }),
      this.prisma.financialPartner.findFirst({
        where: { product: 'RENT_GUARANTEE_INSURANCE', enabled: true },
      }),
      tx.organization.findUniqueOrThrow({
        where: { id: tenant.orgId },
        select: { name: true, phone: true, email: true },
      }),
    ]);

    const tenancy = request.tenancy;
    if (
      !orgProduct ||
      !enabledPartner ||
      enabledPartner.id !== request.partnerId ||
      !tenancy ||
      tenancy.status !== 'ACTIVE' ||
      tenancy.kind !== 'OCCUPANCY'
    ) {
      throw AppError.conflict(
        'This rent-guarantee offer is no longer available.',
        'OFFER_NO_LONGER_AVAILABLE',
      );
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

    const data = buildRentGuaranteeReferralData({
      firstName: tenant.firstName,
      lastName: tenant.lastName,
      phone: tenant.phone,
      email: tenant.email,
      organizationName: org.name,
      organizationPhone: org.phone,
      organizationEmail: org.email,
      propertyName: tenancy.unit.property.name,
      location: tenancy.unit.property.location ?? null,
      county: tenancy.unit.property.county ?? null,
      unitNumber: tenancy.unit.number,
      monthlyRentMinor: tenancy.rentAmount,
      tenancyStartDate: formatDateOnly(tenancy.startDate),
      leaseEndDate: tenancy.leaseEndDate ? formatDateOnly(tenancy.leaseEndDate) : null,
      figures,
    });

    return {
      request,
      orgName: org.name,
      partner: {
        id: request.partner.id,
        name: request.partner.name,
        lenderName: request.partner.lenderName || request.partner.name,
        licenceAuthority: request.partner.licenceAuthority,
        licenceNumber: request.partner.licenceNumber,
        costSummary: request.partner.costSummary,
        repaymentTerms: request.partner.repaymentTerms,
        privacyPolicyUrl: request.partner.privacyPolicyUrl,
      },
      data,
    };
  }

  /** Lists eligible partner offers per product, open rent-guarantee requests, referrals, and issued policies (§6/§7). */
  async listOffers(accountId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const [
        partners,
        orgProducts,
        org,
        invoices,
        tenancies,
        openInOrder,
        referrals,
        policies,
        channels,
        consentRequests,
      ] = await Promise.all([
        this.prisma.financialPartner.findMany({
          where: { enabled: true },
        }),
        this.db.orgFinancialProduct.findMany({
          select: { product: true },
        }),
        this.db.organization.findUniqueOrThrow({
          where: { id: tenant.orgId },
          select: { name: true },
        }),
        this.db.invoice.findMany({
          where: {
            tenantId: tenant.id,
            status: { notIn: ['PAID', 'VOID'] },
          },
          select: {
            id: true,
            kind: true,
            propertyId: true,
            number: true,
            period: true,
            status: true,
            total: true,
            creditedAmount: true,
            amountPaid: true,
            dueDate: true,
            lines: {
              where: { refundable: true },
              select: { amount: true },
            },
            tenancy: { select: { status: true, startDate: true } },
          },
          orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        }),
        this.db.tenancy.findMany({
          where: { tenantId: tenant.id, status: 'ACTIVE', kind: 'OCCUPANCY' },
          select: {
            id: true,
            status: true,
            kind: true,
            startDate: true,
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
          orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
        }),
        this.ledger.openInvoices(this.db, tenant.id),
        this.db.referral.findMany({
          where: { tenantId: tenant.id },
          include: {
            partner: { select: { id: true, name: true, lenderName: true } },
            payment: { select: { number: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        this.db.insurancePolicy.findMany({
          where: { tenantId: tenant.id },
          include: {
            referral: { select: { consent: { select: { withdrawnAt: true } } } },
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
        this.db.partnerConsentRequest.findMany({
          where: {
            tenantId: tenant.id,
            status: 'REQUESTED',
            product: 'RENT_GUARANTEE_INSURANCE',
          },
          include: {
            partner: true,
            tenancy: {
              select: {
                id: true,
                status: true,
                kind: true,
                unit: { select: { number: true, property: { select: { name: true } } } },
              },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      ]);

      const enabledByOrg = new Set(orgProducts.map((p) => p.product));
      const enabledPartnerByProduct = new Map(partners.map((p) => [p.product, p]));
      const openInvoiceIds = new Set(
        referrals
          .filter((r) => r.invoiceId !== null && OPEN_REFERRAL_STATUSES.includes(r.status))
          .map((r) => r.invoiceId!),
      );
      const openInsuranceTenancyKeys = new Set(
        referrals
          .filter(
            (r) => r.tenancyId !== null && OPEN_INSURANCE_REFERRAL_STATUSES.includes(r.status),
          )
          .map((r) => `${r.product}:${r.tenancyId}`),
      );
      const policiesByProductTenancy = new Map<
        string,
        { product: FinancialProduct; coverEnd: string; cancelledOn: string | null }[]
      >();
      for (const p of policies) {
        const key = `${p.product}:${p.tenancyId}`;
        const list = policiesByProductTenancy.get(key) ?? [];
        list.push({
          product: p.product,
          coverEnd: formatDateOnly(p.coverEnd),
          cancelledOn: p.cancelledOn ? formatDateOnly(p.cancelledOn) : null,
        });
        policiesByProductTenancy.set(key, list);
      }

      const firstOpenInvoiceId = openInOrder[0]?.id ?? null;
      const today = todayInNairobi();

      // Rent guarantee is requested by staff (returned in `requests`), and landlord financing is in the owner portal.
      const offers = partners
        .filter(
          (p) =>
            enabledByOrg.has(p.product) &&
            p.product !== 'RENT_GUARANTEE_INSURANCE' &&
            p.product !== 'LANDLORD_FINANCING',
        )
        .map((partner) => {
          if (partner.product === 'CONTENTS_INSURANCE') {
            const eligibleTenancies: {
              tenancyId: string;
              unitLabel: string;
              startDate: string;
            }[] = [];

            for (const ten of tenancies) {
              if (
                isContentsInsuranceEligible({
                  orgProductEnabled: true,
                  partnerEnabled: true,
                  tenancyStatus: ten.status,
                  tenancyKind: ten.kind,
                  hasOpenReferral: openInsuranceTenancyKeys.has(`${partner.product}:${ten.id}`),
                  policies: policiesByProductTenancy.get(`${partner.product}:${ten.id}`) ?? [],
                  today,
                })
              ) {
                eligibleTenancies.push({
                  tenancyId: ten.id,
                  unitLabel: `${ten.unit.property.name} ${ten.unit.number}`,
                  startDate: formatDateOnly(ten.startDate),
                });
              }
            }

            return {
              product: partner.product,
              organizationName: org.name,
              lenderName: partner.lenderName || partner.name,
              licenceAuthority: partner.licenceAuthority,
              licenceNumber: partner.licenceNumber,
              costSummary: partner.costSummary,
              repaymentTerms: partner.repaymentTerms,
              privacyPolicyUrl: partner.privacyPolicyUrl,
              eligibleTenancies,
            };
          }

          const eligibleInvoices: {
            invoiceId: string;
            invoiceNumber: string;
            period: string;
            dueDate: string;
            amountMinor: number;
          }[] = [];

          for (const inv of invoices) {
            const balance = inv.total - inv.creditedAmount - inv.amountPaid;
            const payTo = buildPayTo(channels, inv.propertyId, tenant.code);

            if (partner.product === 'DEPOSIT_FINANCING') {
              const depositTotal = inv.lines.reduce((sum, l) => sum + l.amount, 0n);
              const depositOwed = depositOwedMinor(depositTotal, inv.amountPaid, balance);
              if (
                isDepositFinancingEligible({
                  orgProductEnabled: true,
                  partnerEnabled: true,
                  invoiceKind: inv.kind,
                  invoiceStatus: inv.status,
                  depositOwedMinor: depositOwed,
                  minAmount: partner.minAmount,
                  maxAmount: partner.maxAmount,
                  isFirstOpenInvoice: firstOpenInvoiceId === inv.id,
                  tenancyStatus: inv.tenancy.status,
                  tenancyStartDate: formatDateOnly(inv.tenancy.startDate),
                  today,
                  hasOpenReferral: openInvoiceIds.has(inv.id),
                  hasPayTo: payTo.length > 0,
                })
              ) {
                eligibleInvoices.push({
                  invoiceId: inv.id,
                  invoiceNumber: inv.number,
                  period: inv.period,
                  dueDate: formatDateOnly(inv.dueDate),
                  amountMinor: Number(depositOwed),
                });
              }
            } else if (partner.product === 'RENT_ADVANCE') {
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
                  amountMinor: Number(balance),
                });
              }
            }
          }

          return {
            product: partner.product,
            organizationName: org.name,
            lenderName: partner.lenderName || partner.name,
            licenceAuthority: partner.licenceAuthority,
            licenceNumber: partner.licenceNumber,
            costSummary: partner.costSummary,
            repaymentTerms: partner.repaymentTerms,
            privacyPolicyUrl: partner.privacyPolicyUrl,
            minAmount: Number(partner.minAmount),
            maxAmount: Number(partner.maxAmount),
            eligibleInvoices,
          };
        });

      // Plan review change 1: list only rent-guarantee requests whose org product is on,
      // whose partner is still the enabled partner, and whose tenancy is ACTIVE.
      const enabledRgPartner = enabledPartnerByProduct.get('RENT_GUARANTEE_INSURANCE');
      const requests = consentRequests
        .filter(
          (req) =>
            enabledByOrg.has('RENT_GUARANTEE_INSURANCE') &&
            enabledRgPartner?.id === req.partnerId &&
            req.tenancy != null &&
            req.tenancy.status === 'ACTIVE' &&
            req.tenancy.kind === 'OCCUPANCY',
        )
        .map((req) => ({
          id: req.id,
          product: req.product,
          organizationName: org.name,
          insurerName: req.partner.lenderName || req.partner.name,
          licenceAuthority: req.partner.licenceAuthority,
          licenceNumber: req.partner.licenceNumber,
          costSummary: req.partner.costSummary,
          repaymentTerms: req.partner.repaymentTerms,
          privacyPolicyUrl: req.partner.privacyPolicyUrl,
          tenancyId: req.tenancyId,
          unitLabel: `${req.tenancy!.unit.property.name} ${req.tenancy!.unit.number}`,
          requestedAt: req.requestedAt.toISOString(),
          expiresAt: req.expiresAt.toISOString(),
        }));

      return {
        offers,
        requests,
        referrals: referrals.map((r) => ({
          id: r.id,
          invoiceId: r.invoiceId,
          tenancyId: r.tenancyId,
          product: r.product,
          lenderName: r.partner.lenderName || r.partner.name,
          status: r.status,
          partnerReference: r.partnerReference,
          // A rent-guarantee insurer's link and message are for the organisation, the policyholder.
          partnerLink: r.product === 'RENT_GUARANTEE_INSURANCE' ? null : r.partnerLink,
          partnerMessage: r.product === 'RENT_GUARANTEE_INSURANCE' ? null : r.partnerMessage,
          paymentAmount: r.paymentAmount !== null ? Number(r.paymentAmount) : null,
          paymentPaidAt: r.paymentPaidAt ? formatDateOnly(r.paymentPaidAt) : null,
          paymentLinkedAt: r.paymentLinkedAt ? r.paymentLinkedAt.toISOString() : null,
          receiptNumber: r.payment?.number ?? null,
          statusAt: r.statusAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
        })),
        policies: policies.map((p) => {
          const coverStart = formatDateOnly(p.coverStart);
          const coverEnd = formatDateOnly(p.coverEnd);
          const cancelledOn = p.cancelledOn ? formatDateOnly(p.cancelledOn) : null;
          return {
            id: p.id,
            product: p.product,
            tenancyId: p.tenancyId,
            organizationName: org.name,
            insurerName: p.insurerName,
            policyNumber: p.policyNumber,
            coverStart,
            coverEnd,
            premiumMinor: Number(p.premiumMinor),
            sumInsuredMinor: p.sumInsuredMinor !== null ? Number(p.sumInsuredMinor) : null,
            cancelledOn,
            status: policyStatusOf({ coverEnd, cancelledOn }, today),
            sharedWithOrganization: p.referral.consent.withdrawnAt === null,
          };
        }),
      };
    });
  }

  /** Returns partner terms, consent text/version, and actual tenant values to be sent (§6/§7). */
  async previewOffer(
    accountId: string,
    product: FinancialProduct,
    subject: { invoiceId?: string; tenancyId?: string; requestId?: string },
  ) {
    this.validateSubject(product, subject.invoiceId, subject.tenancyId, subject.requestId);
    return this.asTenant(accountId, async (tenant) => {
      if (product === 'LANDLORD_FINANCING') {
        throw AppError.fieldInvalid(
          'product',
          'Landlord financing is only available in the owner portal.',
        );
      }
      if (product === 'RENT_GUARANTEE_INSURANCE') {
        const snap = await this.buildRentGuaranteeSnapshot(this.db, tenant, subject.requestId!);
        const consentText = consentTextForProduct(product, snap.partner.lenderName, snap.orgName);
        return {
          requestId: subject.requestId!,
          tenancyId: snap.request.tenancyId,
          product,
          partner: {
            lenderName: snap.partner.lenderName,
            licenceAuthority: snap.partner.licenceAuthority,
            licenceNumber: snap.partner.licenceNumber,
            costSummary: snap.partner.costSummary,
            repaymentTerms: snap.partner.repaymentTerms,
            privacyPolicyUrl: snap.partner.privacyPolicyUrl,
          },
          consent: {
            version: consentVersionForProduct(product),
            text: consentText,
          },
          data: snap.data,
        };
      }

      if (isInsuranceProduct(product)) {
        const snap = await this.buildInsuranceSnapshot(
          this.db,
          tenant,
          subject.tenancyId!,
          product,
        );
        if (!snap.eligible || !snap.partner || !snap.data) {
          throw AppError.conflict(
            'This partner offer is no longer available for this tenancy.',
            'OFFER_NO_LONGER_AVAILABLE',
          );
        }
        const consentText = consentTextForProduct(product, snap.partner.lenderName);
        return {
          tenancyId: subject.tenancyId!,
          product,
          partner: {
            lenderName: snap.partner.lenderName,
            licenceAuthority: snap.partner.licenceAuthority,
            licenceNumber: snap.partner.licenceNumber,
            costSummary: snap.partner.costSummary,
            repaymentTerms: snap.partner.repaymentTerms,
            privacyPolicyUrl: snap.partner.privacyPolicyUrl,
          },
          consent: {
            version: consentVersionForProduct(product),
            text: consentText,
          },
          data: snap.data,
        };
      }

      const snap = await this.buildProductSnapshot(this.db, tenant, subject.invoiceId!, product);
      if (!snap.eligible || !snap.partner || !snap.data) {
        throw AppError.conflict(
          'This partner offer is no longer available for this invoice.',
          'OFFER_NO_LONGER_AVAILABLE',
        );
      }

      const consentText = consentTextForProduct(product, snap.partner.lenderName);
      return {
        invoiceId: subject.invoiceId!,
        product,
        partner: {
          lenderName: snap.partner.lenderName,
          licenceAuthority: snap.partner.licenceAuthority,
          licenceNumber: snap.partner.licenceNumber,
          costSummary: snap.partner.costSummary,
          repaymentTerms: snap.partner.repaymentTerms,
          privacyPolicyUrl: snap.partner.privacyPolicyUrl,
        },
        consent: {
          version: consentVersionForProduct(product),
          text: consentText,
        },
        data: snap.data,
      };
    });
  }

  /**
   * Records consent and creates a PENDING referral in one transaction (§7).
   */
  async createReferral(
    accountId: string,
    dto: CreateTenantReferralDto,
    meta: { ip: string | null; userAgent: string | null },
  ) {
    this.validateSubject(dto.product, dto.invoiceId, dto.tenancyId, dto.requestId);
    return this.asTenant(accountId, async (tenant) => {
      const ctx = sessionContext();

      try {
        const created = await this.db.$transaction(async (tx) => {
          let partner: { id: string; lenderName: string };
          let data: ReferralPayloadData;
          let orgNameForConsent: string | undefined;
          let resolvedTenancyId: string | null = null;

          if (dto.product === 'RENT_GUARANTEE_INSURANCE') {
            // Lock the request row to serialize against cancel / decline / expiry.
            await tx.$executeRaw`
              SELECT id FROM "partner_consent_requests"
              WHERE id = ${dto.requestId!}::uuid AND "tenantId" = ${tenant.id}::uuid
              FOR UPDATE
            `;
            const snap = await this.buildRentGuaranteeSnapshot(
              tx as unknown as Db,
              tenant,
              dto.requestId!,
            );
            partner = snap.partner;
            data = snap.data;
            orgNameForConsent = snap.orgName;
            resolvedTenancyId = snap.request.tenancyId;
          } else if (isInsuranceProduct(dto.product)) {
            // Lock the tenancy row to prevent concurrent duplicate insurance referrals.
            await tx.$executeRaw`
              SELECT id FROM "tenancies" WHERE id = ${dto.tenancyId!}::uuid AND "orgId" = ${tenant.orgId}::uuid FOR UPDATE
            `;
            const snap = await this.buildInsuranceSnapshot(
              tx as unknown as Db,
              tenant,
              dto.tenancyId!,
              dto.product,
            );
            if (!snap.eligible || !snap.partner || !snap.data) {
              throw AppError.conflict(
                'This partner offer is no longer available for this tenancy.',
                'OFFER_NO_LONGER_AVAILABLE',
              );
            }
            partner = snap.partner;
            data = snap.data;
            resolvedTenancyId = dto.tenancyId!;
          } else {
            // Lock the invoice row to prevent concurrent payment / duplicate referral races.
            await tx.$executeRaw`
              SELECT id FROM "invoices" WHERE id = ${dto.invoiceId!}::uuid AND "orgId" = ${tenant.orgId}::uuid FOR UPDATE
            `;
            const snap = await this.buildProductSnapshot(
              tx as unknown as Db,
              tenant,
              dto.invoiceId!,
              dto.product,
            );
            if (!snap.eligible || !snap.partner || !snap.data) {
              throw AppError.conflict(
                'This partner offer is no longer available for this invoice.',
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
            partner = snap.partner;
            data = snap.data;
          }

          const consentText = consentTextForProduct(
            dto.product,
            partner.lenderName,
            orgNameForConsent,
          );
          const consent = await tx.partnerConsent.create({
            data: {
              orgId: tenant.orgId,
              userId: ctx.userId,
              tenantId: tenant.id,
              partnerId: partner.id,
              product: dto.product,
              textVersion: consentVersionForProduct(dto.product),
              textHash: consentTextHash(consentText),
              ip: meta.ip,
              userAgent: meta.userAgent?.slice(0, 500) ?? null,
            },
          });

          const now = new Date();
          const ref = await tx.referral.create({
            data: {
              orgId: tenant.orgId,
              tenantId: tenant.id,
              partnerId: partner.id,
              product: dto.product,
              consentId: consent.id,
              invoiceId: isInsuranceProduct(dto.product) ? null : dto.invoiceId!,
              tenancyId: isInsuranceProduct(dto.product) ? resolvedTenancyId : null,
              status: 'PENDING',
              payloadEnc: Uint8Array.from(Buffer.alloc(0)),
              nextAttemptAt: now,
              statusAt: now,
            },
          });

          const payloadEnc = Uint8Array.from(
            this.cipher.encrypt(JSON.stringify(data), referralPayloadContext(tenant.orgId, ref.id)),
          );

          const saved = await tx.referral.update({
            where: { id: ref.id },
            data: { payloadEnc },
          });

          if (dto.product === 'RENT_GUARANTEE_INSURANCE') {
            const changed = await tx.partnerConsentRequest.updateMany({
              where: { id: dto.requestId!, tenantId: tenant.id, status: 'REQUESTED' },
              data: { status: 'AGREED', answeredAt: now, referralId: saved.id },
            });
            if (changed.count === 0) {
              throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
            }
          }

          return {
            referral: saved,
            lenderName: partner.lenderName,
            consentId: consent.id,
          };
        });

        return {
          id: created.referral.id,
          consentId: created.consentId,
          invoiceId: created.referral.invoiceId,
          tenancyId: created.referral.tenancyId,
          product: created.referral.product,
          lenderName: created.lenderName,
          status: created.referral.status,
          statusAt: created.referral.statusAt.toISOString(),
          createdAt: created.referral.createdAt.toISOString(),
        };
      } catch (err) {
        if (
          violatesUnique(err, 'referrals_tenant_invoice_open_uidx') ||
          violatesUnique(err, 'referrals_tenant_tenancy_open_uidx') ||
          violatesUnique(err, 'invoiceId')
        ) {
          throw AppError.conflict(
            'You already have an active request for this item.',
            'OFFER_NO_LONGER_AVAILABLE',
          );
        }
        throw err;
      }
    });
  }

  /** The tenant declines an open rent-guarantee request (§6). */
  async declineConsentRequest(accountId: string, requestId: string) {
    return this.asTenant(accountId, async (tenant) => {
      const now = new Date();
      await this.db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
          SELECT id, status::text AS status
          FROM "partner_consent_requests"
          WHERE id = ${requestId}::uuid AND "tenantId" = ${tenant.id}::uuid
          FOR UPDATE
        `;
        if (!locked[0]) {
          throw AppError.notFound('Consent request');
        }
        const changed = await tx.partnerConsentRequest.updateMany({
          where: { id: requestId, tenantId: tenant.id, status: 'REQUESTED' },
          data: { status: 'DECLINED', answeredAt: now },
        });
        if (changed.count === 0) {
          throw AppError.conflict('This request is no longer open.', 'REQUEST_NOT_OPEN');
        }
      });

      return { id: requestId, status: 'DECLINED', answeredAt: now.toISOString() };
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
   * Withdraws a consent (§5 + Plan review change 2 of slice 1):
   * - sets withdrawnAt;
   * - moves any open undecided referral (PENDING | SENT) to WITHDRAWN;
   * - queues `referral.consent_withdrawn` for API partners whenever `sentAt` is set
   *   (including after APPROVED/PAID/DECLINED/EXPIRED, which keep their status), and NEVER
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

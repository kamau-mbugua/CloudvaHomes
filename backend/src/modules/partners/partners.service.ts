import { Inject, Injectable } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toCsv } from '../../common/http/csv.js';
import { assertWebhookUrl } from '../../common/http/safe-webhook-request.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type {
  CommissionSource,
  FinancialPartner,
  FinancialProduct,
  ReferralStatus,
} from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { formatKesMinor, NotificationsService } from '../notifications/notifications.service.js';
import { requireAgency } from '../portfolio/fields.js';
import { landlordScope } from '../portfolio/property-scope.js';
import type {
  CancelReferralPolicyDto,
  CommissionReportQueryDto,
  CreatePartnerDto,
  EndRepaymentPlanDto,
  ListLenderPaymentsQueryDto,
  ListReferralsQueryDto,
  PayLenderPaymentDto,
  PutOrgFinancialProductDto,
  RecordReferralOutcomeDto,
  ReportReferralPaymentDto,
  ReportReferralPolicyDto,
  ReportRepaymentPlanDto,
  UpdatePartnerDto,
} from './partners.dto.js';
import {
  MAX_COMMISSION_REPORT_MONTHS,
  NOT_RECEIVED_THRESHOLD_DAYS,
  checkPartnerEnableRequirements,
  checkPaymentReportStatus,
  checkPolicyReportStatus,
  checkStatusTransition,
  computeCommission,
  countMonthsInclusive,
  generatePartnerInboundKey,
  generatePartnerSigningSecret,
  isInsuranceProduct,
  isPaymentLinkable,
  isValidCoverRange,
  isValidHttpsUrl,
  normalizePaymentReference,
  normalizePolicyNumber,
  policyStatusOf,
  validateRepaymentPlan,
  type InsurancePolicyStatus,
  type ReferralPayloadData,
} from './partners.rules.js';

export function partnerSigningContext(partnerId: string): string {
  return `platform:partner:${partnerId}:signing`;
}

export function referralPayloadContext(orgId: string, referralId: string): string {
  return `${orgId}:referral:${referralId}`;
}

export interface ReferralDecisionView {
  id: string;
  status: ReferralStatus;
  reference: string | null;
  link: string | null;
  message: string | null;
  sentAt: string | null;
  statusAt: string;
}

export interface ReferralPaymentReportView {
  id: string;
  status: ReferralStatus;
  payment: {
    amount: number;
    reference: string;
    paidAt: string;
    reportedAt: string;
  };
  commission: {
    amount: number;
    source: CommissionSource;
  };
  received: boolean;
  statusAt: string;
}

export interface ReferralPolicyReportView {
  id: string;
  status: ReferralStatus;
  policy: {
    policyNumber: string;
    coverStart: string;
    coverEnd: string;
    premium: number;
    sumInsured: number | null;
    cancelledOn: string | null;
    status: InsurancePolicyStatus;
    reportedAt: string;
  };
  commission: {
    amount: number;
    source: CommissionSource;
  };
  statusAt: string;
}

export interface CommissionReportRow {
  partnerId: string;
  partnerName: string;
  month: string;
  referralsPaid: number;
  amountReported: number;
  amountReceived: number;
  commissionReported: number;
  commissionRevenueShare: number;
  commissionTotal: number;
}

export interface CommissionReport {
  from: string;
  to: string;
  rows: CommissionReportRow[];
  totals: {
    referralsPaid: number;
    amountReported: number;
    amountReceived: number;
    commissionReported: number;
    commissionRevenueShare: number;
    commissionTotal: number;
  };
}

/** Where agencies pay a lender's advance repayments: changing them needs step-up (slice 7). */
const PAY_TO_FIELDS = [
  'paybillShortcode',
  'paybillAccount',
  'bankName',
  'bankAccountNumber',
  'bankAccountName',
] as const;

@Injectable()
export class PartnersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private formatPartner(p: FinancialPartner) {
    return {
      id: p.id,
      name: p.name,
      product: p.product,
      connection: p.connection,
      revenueShareBps: p.revenueShareBps,
      licenceAuthority: p.licenceAuthority,
      licenceNumber: p.licenceNumber,
      privacyPolicyUrl: p.privacyPolicyUrl,
      lenderName: p.lenderName,
      costSummary: p.costSummary,
      repaymentTerms: p.repaymentTerms,
      minAmount: Number(p.minAmount),
      maxAmount: Number(p.maxAmount),
      endpointUrl: p.endpointUrl,
      hasSigningSecret: Boolean(p.signingSecretEnc),
      inboundKeyPrefix: p.inboundKeyPrefix,
      landlordRepayment: p.landlordRepayment,
      withdrawalStopsDeductions: p.withdrawalStopsDeductions,
      paybillShortcode: p.paybillShortcode,
      paybillAccount: p.paybillAccount,
      bankName: p.bankName,
      bankAccountNumber: p.bankAccountNumber,
      bankAccountName: p.bankAccountName,
      enabled: p.enabled,
      enabledAt: p.enabledAt ? p.enabledAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  private assertConnectionAllowed(connection: string) {
    if (connection === 'SIMULATED' && this.env.NODE_ENV === 'production') {
      throw AppError.fieldInvalid('connection', 'Simulated partners cannot be used in production.');
    }
  }

  private cleanEndpointUrl(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = assertWebhookUrl(trimmed);
    return parsed.toString();
  }

  // -------------------------------------------------------------------------
  // Superadmin partner management (/api/v1/platform/partners)
  // -------------------------------------------------------------------------

  async listPartners() {
    const rows = await this.prisma.financialPartner.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((p) => this.formatPartner(p));
  }

  async createPartner(dto: CreatePartnerDto) {
    this.assertConnectionAllowed(dto.connection);
    const landlordRepayment =
      dto.product === 'LANDLORD_FINANCING' ? (dto.landlordRepayment ?? 'DIRECT') : 'DIRECT';
    const withdrawalStopsDeductions =
      dto.product === 'LANDLORD_FINANCING' ? (dto.withdrawalStopsDeductions ?? true) : true;
    if (dto.connection === 'MANUAL' && landlordRepayment === 'FROM_REMITTANCES') {
      throw AppError.fieldInvalid(
        'landlordRepayment',
        'Manual partners cannot use repayment from remittances.',
      );
    }
    const endpointUrl = this.cleanEndpointUrl(dto.endpointUrl);
    const minAmount = BigInt(dto.minAmount ?? 0);
    const maxAmount = BigInt(dto.maxAmount ?? 0);

    const created = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const row = await tx.financialPartner.create({
          data: {
            name: dto.name.trim(),
            product: dto.product,
            connection: dto.connection,
            revenueShareBps: dto.revenueShareBps ?? 0,
            licenceAuthority: dto.licenceAuthority ?? null,
            licenceNumber: dto.licenceNumber?.trim() || null,
            privacyPolicyUrl: dto.privacyPolicyUrl?.trim() || null,
            lenderName: dto.lenderName?.trim() || null,
            costSummary: dto.costSummary?.trim() || null,
            repaymentTerms: dto.repaymentTerms?.trim() || null,
            minAmount,
            maxAmount,
            endpointUrl,
            landlordRepayment,
            withdrawalStopsDeductions,
            paybillShortcode: dto.paybillShortcode?.trim() || null,
            paybillAccount: dto.paybillAccount?.trim() || null,
            bankName: dto.bankName?.trim() || null,
            bankAccountNumber: dto.bankAccountNumber?.trim() || null,
            bankAccountName: dto.bankAccountName?.trim() || null,
            enabled: false,
          },
        });
        await this.audit.record(
          {
            action: 'platform.partner.create',
            entity: 'financial_partner',
            entityId: row.id,
            after: {
              name: row.name,
              product: row.product,
              connection: row.connection,
              licenceAuthority: row.licenceAuthority,
              licenceNumber: row.licenceNumber,
              landlordRepayment: row.landlordRepayment,
              withdrawalStopsDeductions: row.withdrawalStopsDeductions,
            },
          },
          tx,
        );
        return row;
      }),
    );

    return this.formatPartner(created);
  }

  async updatePartner(id: string, dto: UpdatePartnerDto) {
    const existing = await this.prisma.financialPartner.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Financial partner');

    if (dto.connection !== undefined) {
      this.assertConnectionAllowed(dto.connection);
    }

    const nextConnection = dto.connection ?? existing.connection;
    const nextLandlordRepayment =
      dto.landlordRepayment !== undefined ? dto.landlordRepayment : existing.landlordRepayment;
    const nextWithdrawalStops =
      dto.withdrawalStopsDeductions !== undefined
        ? dto.withdrawalStopsDeductions
        : existing.withdrawalStopsDeductions;

    const payToChanged = PAY_TO_FIELDS.some(
      (f) => dto[f] !== undefined && (dto[f]?.trim() || null) !== existing[f],
    );
    if (
      payToChanged ||
      (dto.landlordRepayment !== undefined &&
        dto.landlordRepayment !== existing.landlordRepayment) ||
      (dto.withdrawalStopsDeductions !== undefined &&
        dto.withdrawalStopsDeductions !== existing.withdrawalStopsDeductions)
    ) {
      requireStepUp();
    }

    if (existing.product !== 'LANDLORD_FINANCING' && nextLandlordRepayment === 'FROM_REMITTANCES') {
      throw AppError.fieldInvalid(
        'landlordRepayment',
        'Repayment from remittances is only available for landlord financing.',
      );
    }
    if (nextConnection === 'MANUAL' && nextLandlordRepayment === 'FROM_REMITTANCES') {
      throw AppError.fieldInvalid(
        'landlordRepayment',
        'Manual partners cannot use repayment from remittances.',
      );
    }

    const endpointUrl =
      dto.endpointUrl !== undefined ? this.cleanEndpointUrl(dto.endpointUrl) : existing.endpointUrl;

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const row = await tx.financialPartner.update({
          where: { id },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.connection !== undefined ? { connection: dto.connection } : {}),
            ...(dto.revenueShareBps !== undefined ? { revenueShareBps: dto.revenueShareBps } : {}),
            ...(dto.licenceAuthority !== undefined
              ? { licenceAuthority: dto.licenceAuthority }
              : {}),
            ...(dto.licenceNumber !== undefined
              ? { licenceNumber: dto.licenceNumber?.trim() || null }
              : {}),
            ...(dto.privacyPolicyUrl !== undefined
              ? { privacyPolicyUrl: dto.privacyPolicyUrl?.trim() || null }
              : {}),
            ...(dto.lenderName !== undefined ? { lenderName: dto.lenderName?.trim() || null } : {}),
            ...(dto.costSummary !== undefined
              ? { costSummary: dto.costSummary?.trim() || null }
              : {}),
            ...(dto.repaymentTerms !== undefined
              ? { repaymentTerms: dto.repaymentTerms?.trim() || null }
              : {}),
            ...(dto.minAmount !== undefined ? { minAmount: BigInt(dto.minAmount) } : {}),
            ...(dto.maxAmount !== undefined ? { maxAmount: BigInt(dto.maxAmount) } : {}),
            ...(dto.landlordRepayment !== undefined
              ? { landlordRepayment: nextLandlordRepayment }
              : {}),
            ...(dto.withdrawalStopsDeductions !== undefined
              ? { withdrawalStopsDeductions: nextWithdrawalStops }
              : {}),
            ...(dto.paybillShortcode !== undefined
              ? { paybillShortcode: dto.paybillShortcode?.trim() || null }
              : {}),
            ...(dto.paybillAccount !== undefined
              ? { paybillAccount: dto.paybillAccount?.trim() || null }
              : {}),
            ...(dto.bankName !== undefined ? { bankName: dto.bankName?.trim() || null } : {}),
            ...(dto.bankAccountNumber !== undefined
              ? { bankAccountNumber: dto.bankAccountNumber?.trim() || null }
              : {}),
            ...(dto.bankAccountName !== undefined
              ? { bankAccountName: dto.bankAccountName?.trim() || null }
              : {}),
            endpointUrl,
          },
        });
        // An enabled partner must keep meeting what enabling it required (rolls the edit back).
        if (row.enabled) {
          const issues = checkPartnerEnableRequirements({
            ...row,
            hasSigningSecret: Boolean(row.signingSecretEnc),
          });
          if (issues.length > 0) throw AppError.validation(issues);
        }
        await this.audit.record(
          {
            action: 'platform.partner.update',
            entity: 'financial_partner',
            entityId: row.id,
            before: {
              name: existing.name,
              connection: existing.connection,
              licenceNumber: existing.licenceNumber,
              endpointUrl: existing.endpointUrl,
              landlordRepayment: existing.landlordRepayment,
              withdrawalStopsDeductions: existing.withdrawalStopsDeductions,
              ...Object.fromEntries(PAY_TO_FIELDS.map((f) => [f, existing[f]])),
            },
            after: {
              name: row.name,
              connection: row.connection,
              licenceNumber: row.licenceNumber,
              endpointUrl: row.endpointUrl,
              landlordRepayment: row.landlordRepayment,
              withdrawalStopsDeductions: row.withdrawalStopsDeductions,
              ...Object.fromEntries(PAY_TO_FIELDS.map((f) => [f, row[f]])),
            },
          },
          tx,
        );
        return row;
      }),
    );

    return this.formatPartner(updated);
  }

  async enablePartner(id: string) {
    requireStepUp();
    const existing = await this.prisma.financialPartner.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Financial partner');
    this.assertConnectionAllowed(existing.connection);

    const issues = checkPartnerEnableRequirements({
      product: existing.product,
      connection: existing.connection,
      licenceAuthority: existing.licenceAuthority,
      licenceNumber: existing.licenceNumber,
      privacyPolicyUrl: existing.privacyPolicyUrl,
      lenderName: existing.lenderName,
      costSummary: existing.costSummary,
      repaymentTerms: existing.repaymentTerms,
      minAmount: existing.minAmount,
      maxAmount: existing.maxAmount,
      endpointUrl: existing.endpointUrl,
      hasSigningSecret: Boolean(existing.signingSecretEnc),
      landlordRepayment: existing.landlordRepayment,
      paybillShortcode: existing.paybillShortcode,
      paybillAccount: existing.paybillAccount,
      bankName: existing.bankName,
      bankAccountNumber: existing.bankAccountNumber,
      bankAccountName: existing.bankAccountName,
    });
    if (issues.length > 0) {
      throw AppError.validation(issues);
    }

    const conflict = await this.prisma.financialPartner.findFirst({
      where: { product: existing.product, enabled: true, id: { not: existing.id } },
    });
    if (conflict) {
      throw AppError.conflict(
        `Another partner (${conflict.name}) is already enabled for ${existing.product}. Disable it first.`,
        'PARTNER_PRODUCT_TAKEN',
      );
    }

    const now = new Date();
    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const row = await tx.financialPartner.update({
          where: { id },
          data: { enabled: true, enabledAt: now },
        });
        await this.audit.record(
          {
            action: 'platform.partner.enable',
            entity: 'financial_partner',
            entityId: row.id,
            after: { product: row.product, enabled: true },
          },
          tx,
        );
        return row;
      }),
    );

    return this.formatPartner(updated);
  }

  async disablePartner(id: string) {
    requireStepUp();
    const existing = await this.prisma.financialPartner.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Financial partner');

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const row = await tx.financialPartner.update({
          where: { id },
          data: { enabled: false },
        });
        await this.audit.record(
          {
            action: 'platform.partner.disable',
            entity: 'financial_partner',
            entityId: row.id,
            after: { product: row.product, enabled: false },
          },
          tx,
        );
        return row;
      }),
    );

    return this.formatPartner(updated);
  }

  async rotateSigningSecret(id: string) {
    requireStepUp();
    const existing = await this.prisma.financialPartner.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Financial partner');
    if (existing.connection !== 'API') {
      throw AppError.fieldInvalid('connection', 'Signing secrets are only for API partners');
    }

    const secret = generatePartnerSigningSecret();
    const enc = Uint8Array.from(this.cipher.encrypt(secret, partnerSigningContext(existing.id)));

    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await tx.financialPartner.update({
          where: { id },
          data: { signingSecretEnc: enc },
        });
        await this.audit.record(
          {
            action: 'platform.partner.signing_secret',
            entity: 'financial_partner',
            entityId: id,
            after: { rotated: true },
          },
          tx,
        );
      }),
    );

    return { signingSecret: secret };
  }

  async rotateInboundKey(id: string) {
    requireStepUp();
    const existing = await this.prisma.financialPartner.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound('Financial partner');
    if (existing.connection !== 'API') {
      throw AppError.fieldInvalid('connection', 'Partner keys are only for API partners');
    }

    const key = generatePartnerInboundKey();
    await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        await tx.financialPartner.update({
          where: { id },
          data: {
            inboundKeyHash: key.hash,
            inboundKeyPrefix: key.prefix,
          },
        });
        await this.audit.record(
          {
            action: 'platform.partner.inbound_key',
            entity: 'financial_partner',
            entityId: id,
            after: { prefix: key.prefix },
          },
          tx,
        );
      }),
    );

    return { apiKey: key.raw, prefix: key.prefix };
  }

  // -------------------------------------------------------------------------
  // Superadmin referrals list, manual download, manual outcome
  // -------------------------------------------------------------------------

  async listReferralsForAdmin(q: ListReferralsQueryDto) {
    return withoutOrgScope(async () => {
      const now = new Date();
      const rows = await this.prisma.referral.findMany({
        where: {
          ...(q.partnerId ? { partnerId: q.partnerId } : {}),
          ...(q.product ? { product: q.product } : {}),
          ...(q.status ? { status: q.status } : {}),
        },
        include: {
          partner: { select: { id: true, name: true, connection: true } },
          consent: { select: { withdrawnAt: true } },
          payment: {
            select: {
              id: true,
              reversedBy: { select: { id: true } },
            },
          },
          insurancePolicy: true,
          repaymentPlan: {
            include: {
              lenderPayments: {
                include: { remittance: { select: { number: true, period: true } } },
                orderBy: { createdAt: 'desc' },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });

      const todayStr = todayInNairobi(now);

      // Tenant name and phone are deliberately hidden in the list (§2).
      return rows.map((r) => {
        const paymentReceived = r.paymentId !== null;
        const paymentReversed = Boolean(r.payment?.reversedBy);
        let notReceivedDays: number | null = null;
        if (
          r.status === 'PAID' &&
          !paymentReceived &&
          r.paymentReportedAt &&
          r.product !== 'LANDLORD_FINANCING'
        ) {
          const ageDays = Math.floor((now.getTime() - r.paymentReportedAt.getTime()) / 86_400_000);
          if (ageDays >= NOT_RECEIVED_THRESHOLD_DAYS) {
            notReceivedDays = ageDays;
          }
        }
        return {
          id: r.id,
          partnerId: r.partnerId,
          partnerName: r.partner.name,
          partnerConnection: r.partner.connection,
          product: r.product,
          status: r.status,
          partnerReference: r.partnerReference,
          partnerLink: r.partnerLink,
          partnerMessage: r.partnerMessage,
          attempts: r.attempts,
          lastError: r.lastError,
          sentAt: r.sentAt ? r.sentAt.toISOString() : null,
          statusAt: r.statusAt.toISOString(),
          createdAt: r.createdAt.toISOString(),
          // Plan review change 2 (slice 1): surface consent withdrawal date so superadmin can tell MANUAL partners.
          consentWithdrawnAt: r.consent.withdrawnAt ? r.consent.withdrawnAt.toISOString() : null,
          paymentAmount: r.paymentAmount !== null ? Number(r.paymentAmount) : null,
          paymentReference: r.paymentReference,
          paymentPaidAt: r.paymentPaidAt ? formatDateOnly(r.paymentPaidAt) : null,
          paymentReportedAt: r.paymentReportedAt ? r.paymentReportedAt.toISOString() : null,
          paymentLinkedAt: r.paymentLinkedAt ? r.paymentLinkedAt.toISOString() : null,
          paymentReceived,
          paymentReversed,
          notReceivedDays,
          commissionAmount: r.commissionAmount !== null ? Number(r.commissionAmount) : null,
          commissionSource: r.commissionSource,
          landlordRepayment: r.landlordRepayment,
          withdrawalStopsDeductions: r.withdrawalStopsDeductions,
          repaymentPlan: r.repaymentPlan
            ? {
                id: r.repaymentPlan.id,
                installmentMinor: Number(r.repaymentPlan.installmentMinor),
                totalMinor: Number(r.repaymentPlan.totalMinor),
                collectedMinor: Number(r.repaymentPlan.collectedMinor),
                remainingMinor: Number(r.repaymentPlan.totalMinor - r.repaymentPlan.collectedMinor),
                startPeriod: r.repaymentPlan.startPeriod,
                status: r.repaymentPlan.status,
                endedAt: r.repaymentPlan.endedAt ? r.repaymentPlan.endedAt.toISOString() : null,
                endedReason: r.repaymentPlan.endedReason,
                lenderPayments: r.repaymentPlan.lenderPayments.map((lp) => ({
                  id: lp.id,
                  remittanceNumber: lp.remittance.number,
                  period: lp.remittance.period,
                  amountMinor: Number(lp.amountMinor),
                  status: lp.status,
                  method: lp.method,
                  reference: lp.reference,
                  paidAt: lp.paidAt ? formatDateOnly(lp.paidAt) : null,
                })),
              }
            : null,
          policy: r.insurancePolicy
            ? {
                policyNumber: r.insurancePolicy.policyNumber,
                coverStart: formatDateOnly(r.insurancePolicy.coverStart),
                coverEnd: formatDateOnly(r.insurancePolicy.coverEnd),
                cancelledOn: r.insurancePolicy.cancelledOn
                  ? formatDateOnly(r.insurancePolicy.cancelledOn)
                  : null,
                status: policyStatusOf(
                  {
                    coverEnd: formatDateOnly(r.insurancePolicy.coverEnd),
                    cancelledOn: r.insurancePolicy.cancelledOn
                      ? formatDateOnly(r.insurancePolicy.cancelledOn)
                      : null,
                  },
                  todayStr,
                ),
              }
            : null,
        };
      });
    });
  }

  async downloadManualReferral(referralId: string) {
    requireStepUp();
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true, consent: { select: { withdrawnAt: true } } },
      });
      if (!ref) throw AppError.notFound('Referral');
      if (ref.partner.connection !== 'MANUAL') {
        throw AppError.fieldInvalid(
          'referralId',
          'Download is only available for manual partners.',
        );
      }
      if (ref.consent.withdrawnAt) {
        throw AppError.conflict(
          'The tenant has withdrawn consent for this referral.',
          'REFERRAL_WITHDRAWN',
        );
      }

      const raw = this.cipher.decrypt(
        Buffer.from(ref.payloadEnc),
        referralPayloadContext(ref.orgId, ref.id),
      );
      const data = JSON.parse(raw) as ReferralPayloadData;
      const now = new Date();

      await this.db.$transaction(async (tx) => {
        // Mark PENDING -> SENT only when still PENDING (respects withdrawal).
        await tx.referral.updateMany({
          where: { id: ref.id, status: 'PENDING' },
          data: { status: 'SENT', sentAt: now, statusAt: now },
        });
        await this.audit.record(
          {
            action: 'platform.referral.download',
            entity: 'referral',
            entityId: ref.id,
            after: { partnerId: ref.partnerId, product: ref.product },
          },
          tx,
        );
      });

      return {
        id: ref.id,
        product: ref.product,
        createdAt: ref.createdAt.toISOString(),
        data,
      };
    });
  }

  async recordManualOutcome(referralId: string, dto: RecordReferralOutcomeDto) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      return this.applyPartnerDecision(ref, dto, {
        allowFromPending: false,
        auditAction: 'platform.referral.outcome',
      });
    });
  }

  async recordManualPayment(referralId: string, dto: ReportReferralPaymentDto) {
    requireStepUp();
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true },
      });
      if (!ref) throw AppError.notFound('Referral');
      if (ref.partner.connection !== 'MANUAL') {
        throw AppError.fieldInvalid(
          'referralId',
          'Recording payment is only available for manual partners.',
        );
      }

      return this.applyPartnerPayment(ref, dto, {
        auditAction: 'platform.referral.payment',
        now: new Date(),
      });
    });
  }

  /** Used by the background job for SIMULATED partners (Plan review change 5). */
  async reportSimulatedPayment(referralId: string, dto: ReportReferralPaymentDto, now: Date) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true },
      });
      if (!ref) return null;

      return this.applyPartnerPayment(ref, dto, {
        auditAction: null,
        now,
      });
    });
  }

  async recordManualPolicy(referralId: string, dto: ReportReferralPolicyDto) {
    requireStepUp();
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true, insurancePolicy: true },
      });
      if (!ref) throw AppError.notFound('Referral');
      if (ref.partner.connection !== 'MANUAL') {
        throw AppError.fieldInvalid(
          'referralId',
          'Recording a policy is only available for manual partners.',
        );
      }

      return this.applyPartnerPolicy(ref, dto, {
        auditAction: 'platform.referral.policy',
        now: new Date(),
      });
    });
  }

  async cancelManualPolicy(referralId: string, dto: CancelReferralPolicyDto) {
    requireStepUp();
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true, insurancePolicy: true },
      });
      if (!ref) throw AppError.notFound('Referral');
      if (ref.partner.connection !== 'MANUAL') {
        throw AppError.fieldInvalid(
          'referralId',
          'Cancelling a policy is only available for manual partners.',
        );
      }

      return this.applyPolicyCancel(ref, dto, {
        auditAction: 'platform.referral.policy_cancel',
        now: new Date(),
      });
    });
  }

  /** Used by the background job for SIMULATED insurance partners. */
  async reportSimulatedPolicy(referralId: string, dto: ReportReferralPolicyDto, now: Date) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findUnique({
        where: { id: referralId },
        include: { partner: true, insurancePolicy: true },
      });
      if (!ref) return null;

      return this.applyPartnerPolicy(ref, dto, {
        auditAction: null,
        now,
      });
    });
  }

  // -------------------------------------------------------------------------
  // Partner API (/api/partners/v1)
  // -------------------------------------------------------------------------

  async getReferralForPartner(partner: FinancialPartner, referralId: string) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
        include: { insurancePolicy: true, repaymentPlan: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      const todayStr = todayInNairobi(new Date());

      // Never return tenant data, receipt number, or allocations (§7 of slice 1 + §4 of slice 2).
      return {
        id: ref.id,
        product: ref.product,
        status: ref.status,
        reference: ref.partnerReference,
        link: ref.partnerLink,
        message: ref.partnerMessage,
        sentAt: ref.sentAt ? ref.sentAt.toISOString() : null,
        statusAt: ref.statusAt.toISOString(),
        createdAt: ref.createdAt.toISOString(),
        payment:
          ref.paymentReportedAt && ref.paymentAmount !== null && ref.paymentReference
            ? {
                amount: Number(ref.paymentAmount),
                reference: ref.paymentReference,
                paidAt: ref.paymentPaidAt ? formatDateOnly(ref.paymentPaidAt) : null,
                reportedAt: ref.paymentReportedAt.toISOString(),
              }
            : null,
        policy: ref.insurancePolicy
          ? {
              policyNumber: ref.insurancePolicy.policyNumber,
              coverStart: formatDateOnly(ref.insurancePolicy.coverStart),
              coverEnd: formatDateOnly(ref.insurancePolicy.coverEnd),
              premium: Number(ref.insurancePolicy.premiumMinor),
              sumInsured:
                ref.insurancePolicy.sumInsuredMinor !== null
                  ? Number(ref.insurancePolicy.sumInsuredMinor)
                  : null,
              cancelledOn: ref.insurancePolicy.cancelledOn
                ? formatDateOnly(ref.insurancePolicy.cancelledOn)
                : null,
              status: policyStatusOf(
                {
                  coverEnd: formatDateOnly(ref.insurancePolicy.coverEnd),
                  cancelledOn: ref.insurancePolicy.cancelledOn
                    ? formatDateOnly(ref.insurancePolicy.cancelledOn)
                    : null,
                },
                todayStr,
              ),
            }
          : null,
        commission:
          ref.commissionAmount !== null && ref.commissionSource
            ? {
                amount: Number(ref.commissionAmount),
                source: ref.commissionSource,
              }
            : null,
        repaymentPlan: ref.repaymentPlan
          ? {
              installmentMinor: Number(ref.repaymentPlan.installmentMinor),
              totalMinor: Number(ref.repaymentPlan.totalMinor),
              collectedMinor: Number(ref.repaymentPlan.collectedMinor),
              remainingMinor: Number(
                ref.repaymentPlan.totalMinor - ref.repaymentPlan.collectedMinor,
              ),
              startPeriod: ref.repaymentPlan.startPeriod,
              status: ref.repaymentPlan.status,
              endedAt: ref.repaymentPlan.endedAt ? ref.repaymentPlan.endedAt.toISOString() : null,
              endedReason: ref.repaymentPlan.endedReason,
            }
          : null,
        received: ref.paymentId !== null,
      };
    });
  }

  /**
   * Phase 23, slice 7 (§4 + Plan review change 1): lender reports or replaces an ACTIVE
   * repayment plan on a PAID FROM_REMITTANCES LANDLORD_FINANCING referral.
   */
  async reportRepaymentPlanFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: ReportRepaymentPlanDto,
  ) {
    return withoutOrgScope(async () => {
      const installmentMinor = BigInt(dto.installment);
      const totalMinor = BigInt(dto.total);

      const saved = await this.db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "referrals"
          WHERE id = ${referralId}::uuid AND "partnerId" = ${partner.id}::uuid
          FOR UPDATE
        `;
        if (!locked[0]) throw AppError.notFound('Referral');

        const ref = await tx.referral.findUniqueOrThrow({
          where: { id: referralId },
          include: { repaymentPlan: true, consent: { select: { withdrawnAt: true } } },
        });

        if (
          ref.product !== 'LANDLORD_FINANCING' ||
          ref.status !== 'PAID' ||
          ref.landlordRepayment !== 'FROM_REMITTANCES' ||
          !ref.landlordId ||
          ref.paymentAmount === null ||
          !ref.paymentPaidAt ||
          // A landlord whose withdrawal stops deductions can't be put on them afterwards.
          (!ref.repaymentPlan && ref.consent.withdrawnAt !== null && ref.withdrawalStopsDeductions)
        ) {
          throw AppError.conflict(
            'A repayment plan can only be reported on a paid remittance-repaid landlord advance.',
            'REPAYMENT_PLAN_NOT_APPLICABLE',
          );
        }

        const existing = ref.repaymentPlan;
        if (existing) {
          await tx.$queryRaw`
            SELECT id FROM "repayment_plans" WHERE id = ${existing.id}::uuid FOR UPDATE
          `;
          const live = await tx.repaymentPlan.findUniqueOrThrow({ where: { id: existing.id } });
          if (
            live.installmentMinor === installmentMinor &&
            live.totalMinor === totalMinor &&
            live.startPeriod === dto.startPeriod
          ) {
            return live;
          }
          if (live.status !== 'ACTIVE') {
            throw AppError.conflict(
              'Only an active repayment plan can be updated.',
              'REPAYMENT_PLAN_NOT_ACTIVE',
            );
          }

          // Plan review change 1: include deductions already scheduled on open remittances.
          const pendingAgg = await tx.remittance.aggregate({
            where: {
              repaymentPlanId: live.id,
              status: { in: ['DRAFT', 'APPROVED', 'SENDING'] },
            },
            _sum: { loanRepayment: true },
          });
          const pendingMinor = pendingAgg._sum.loanRepayment ?? 0n;

          const issues = validateRepaymentPlan({
            installmentMinor,
            totalMinor,
            startPeriod: dto.startPeriod,
            paidAmountMinor: ref.paymentAmount,
            paidAtDate: formatDateOnly(ref.paymentPaidAt),
            collectedMinor: live.collectedMinor,
            pendingMinor,
          });
          if (issues.length > 0) throw AppError.validation(issues);

          const updated = await tx.repaymentPlan.update({
            where: { id: live.id },
            data: { installmentMinor, totalMinor, startPeriod: dto.startPeriod },
          });
          await this.audit.record(
            {
              action: 'partner.repayment_plan.report',
              entity: 'repayment_plan',
              entityId: updated.id,
              orgId: ref.orgId,
              before: {
                installmentMinor: Number(live.installmentMinor),
                totalMinor: Number(live.totalMinor),
                startPeriod: live.startPeriod,
              },
              after: {
                installmentMinor: Number(updated.installmentMinor),
                totalMinor: Number(updated.totalMinor),
                startPeriod: updated.startPeriod,
              },
            },
            tx,
          );
          return updated;
        }

        const issues = validateRepaymentPlan({
          installmentMinor,
          totalMinor,
          startPeriod: dto.startPeriod,
          paidAmountMinor: ref.paymentAmount,
          paidAtDate: formatDateOnly(ref.paymentPaidAt),
        });
        if (issues.length > 0) throw AppError.validation(issues);

        let created;
        try {
          created = await tx.repaymentPlan.create({
            data: {
              orgId: ref.orgId,
              referralId: ref.id,
              landlordId: ref.landlordId,
              partnerId: partner.id,
              installmentMinor,
              totalMinor,
              startPeriod: dto.startPeriod,
              status: 'ACTIVE',
            },
          });
        } catch (err) {
          if (violatesUnique(err, 'repayment_plans_landlord_active_uidx')) {
            throw AppError.conflict(
              'This landlord already has an active repayment plan.',
              'REPAYMENT_PLAN_ALREADY_ACTIVE',
            );
          }
          throw err;
        }

        await this.audit.record(
          {
            action: 'partner.repayment_plan.report',
            entity: 'repayment_plan',
            entityId: created.id,
            orgId: ref.orgId,
            after: {
              referralId: ref.id,
              installmentMinor: Number(created.installmentMinor),
              totalMinor: Number(created.totalMinor),
              startPeriod: created.startPeriod,
            },
          },
          tx,
        );
        return created;
      });

      return {
        id: saved.id,
        installmentMinor: Number(saved.installmentMinor),
        totalMinor: Number(saved.totalMinor),
        collectedMinor: Number(saved.collectedMinor),
        remainingMinor: Number(saved.totalMinor - saved.collectedMinor),
        startPeriod: saved.startPeriod,
        status: saved.status,
        endedAt: saved.endedAt ? saved.endedAt.toISOString() : null,
        endedReason: saved.endedReason,
      };
    });
  }

  /**
   * Phase 23, slice 7 (§4 + Plan review change 3): lender ends an active repayment plan.
   */
  async endRepaymentPlanFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: EndRepaymentPlanDto,
  ) {
    return withoutOrgScope(async () => {
      const saved = await this.db.$transaction(async (tx) => {
        const ref = await tx.referral.findFirst({
          where: { id: referralId, partnerId: partner.id },
          include: { repaymentPlan: true },
        });
        if (!ref) throw AppError.notFound('Referral');
        if (!ref.repaymentPlan) {
          throw AppError.conflict(
            'This referral does not have a repayment plan.',
            'REPAYMENT_PLAN_NOT_APPLICABLE',
          );
        }
        const planId = ref.repaymentPlan.id;
        await tx.$queryRaw`SELECT id FROM "repayment_plans" WHERE id = ${planId}::uuid FOR UPDATE`;
        const live = await tx.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });

        if (live.status === 'ENDED') {
          return live;
        }
        const now = new Date();
        const changed = await tx.repaymentPlan.updateMany({
          where: { id: planId, status: 'ACTIVE' },
          data: { status: 'ENDED', endedAt: now, endedReason: dto.reason },
        });
        if (changed.count === 0) {
          throw AppError.conflict(
            'Only an active repayment plan can be ended.',
            'REPAYMENT_PLAN_NOT_ACTIVE',
          );
        }
        await this.audit.record(
          {
            action: 'partner.repayment_plan.end',
            entity: 'repayment_plan',
            entityId: planId,
            orgId: ref.orgId,
            after: { status: 'ENDED', endedReason: dto.reason },
          },
          tx,
        );
        return tx.repaymentPlan.findUniqueOrThrow({ where: { id: planId } });
      });

      return {
        id: saved.id,
        installmentMinor: Number(saved.installmentMinor),
        totalMinor: Number(saved.totalMinor),
        collectedMinor: Number(saved.collectedMinor),
        remainingMinor: Number(saved.totalMinor - saved.collectedMinor),
        startPeriod: saved.startPeriod,
        status: saved.status,
        endedAt: saved.endedAt ? saved.endedAt.toISOString() : null,
        endedReason: saved.endedReason,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Agency lender payments (/api/v1/lender-payments) — Plan review change 4
  // -------------------------------------------------------------------------

  async listLenderPayments(q: ListLenderPaymentsQueryDto) {
    await requireAgency(this.db);
    const rows = await this.db.lenderPayment.findMany({
      where: {
        landlord: landlordScope(),
        ...(q.status ? { status: q.status } : {}),
        ...(q.landlordId ? { landlordId: q.landlordId } : {}),
      },
      include: {
        landlord: { select: { id: true, code: true, name: true } },
        remittance: { select: { id: true, number: true, period: true } },
        partner: {
          select: {
            id: true,
            name: true,
            lenderName: true,
            paybillShortcode: true,
            paybillAccount: true,
            bankName: true,
            bankAccountNumber: true,
            bankAccountName: true,
          },
        },
        repaymentPlan: {
          select: {
            referral: { select: { partnerReference: true } },
          },
        },
        payouts: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });

    return rows.map((lp) => {
      const latestPayout = lp.payouts[0];
      return {
        id: lp.id,
        status: lp.status,
        amountMinor: Number(lp.amountMinor),
        lenderName: lp.partner.lenderName || lp.partner.name,
        partnerReference: lp.repaymentPlan.referral.partnerReference,
        payTo: {
          paybillShortcode: lp.partner.paybillShortcode,
          paybillAccount: lp.partner.paybillAccount,
          bankName: lp.partner.bankName,
          bankAccountNumber: lp.partner.bankAccountNumber,
          bankAccountName: lp.partner.bankAccountName,
        },
        landlord: lp.landlord,
        remittance: lp.remittance,
        method: lp.method,
        reference: lp.reference,
        paidAt: lp.paidAt ? formatDateOnly(lp.paidAt) : null,
        payout: latestPayout
          ? {
              id: latestPayout.id,
              state: latestPayout.state,
              paybill: latestPayout.paybill,
              accountReference: latestPayout.accountReference,
              receipt: latestPayout.receipt,
              resultDesc: latestPayout.resultDesc,
              resolvedNote: latestPayout.resolvedNote,
              createdAt: latestPayout.createdAt.toISOString(),
              completedAt: latestPayout.completedAt ? latestPayout.completedAt.toISOString() : null,
            }
          : null,
        createdAt: lp.createdAt.toISOString(),
      };
    });
  }

  async payLenderPayment(id: string, dto: PayLenderPaymentDto) {
    await requireAgency(this.db);
    const ctx = orgContext();
    const paidAt = dto.paidAt ?? todayInNairobi();
    if (paidAt > todayInNairobi()) {
      throw AppError.fieldInvalid('paidAt', 'The date can’t be in the future');
    }
    requireStepUp();

    const lp = await this.db.lenderPayment.findFirst({
      where: { id, landlord: landlordScope() },
      include: {
        partner: { select: { id: true, connection: true, name: true, lenderName: true } },
        repaymentPlan: { select: { referralId: true } },
        remittance: { select: { number: true, period: true } },
      },
    });
    if (!lp) throw AppError.notFound('Lender payment');
    if (lp.status === 'SENDING') {
      throw AppError.conflict(
        'An M-Pesa payment is already in progress for this lender payment.',
        'LENDER_PAYMENT_SENDING',
      );
    }

    const reference = dto.reference.trim();
    const updated = await this.db.$transaction(async (tx) => {
      const changed = await tx.lenderPayment.updateMany({
        where: { id, status: 'DUE' },
        data: {
          status: 'PAID',
          method: dto.method,
          reference,
          paidAt: parseDateOnly(paidAt),
          paidById: ctx.userId,
        },
      });
      if (changed.count === 0) {
        const fresh = await tx.lenderPayment.findUnique({
          where: { id },
          select: { status: true },
        });
        if (fresh?.status === 'SENDING') {
          throw AppError.conflict(
            'An M-Pesa payment is already in progress for this lender payment.',
            'LENDER_PAYMENT_SENDING',
          );
        }
        throw AppError.conflict(
          'This lender payment has already been recorded as paid.',
          'LENDER_PAYMENT_NOT_DUE',
        );
      }

      await this.audit.record(
        {
          action: 'lender_payment.pay',
          entity: 'lender_payment',
          entityId: id,
          after: {
            remittanceNumber: lp.remittance.number,
            amountMinor: Number(lp.amountMinor),
            method: dto.method,
            reference,
            paidAt,
          },
        },
        tx,
      );

      // Plan review change 2: only API partners get partner_webhook_deliveries rows.
      if (lp.partner.connection === 'API') {
        await tx.partnerWebhookDelivery.create({
          data: {
            partnerId: lp.partner.id,
            referralId: lp.repaymentPlan.referralId,
            eventType: 'referral.repayment_paid',
            payload: {
              type: 'referral.repayment_paid',
              id: lp.repaymentPlan.referralId,
              amountMinor: Number(lp.amountMinor),
              reference,
              paidAt,
            },
          },
        });
      }

      return tx.lenderPayment.findUniqueOrThrow({ where: { id } });
    });

    return {
      id: updated.id,
      status: updated.status,
      amountMinor: Number(updated.amountMinor),
      method: updated.method,
      reference: updated.reference,
      paidAt: updated.paidAt ? formatDateOnly(updated.paidAt) : null,
    };
  }

  async reportPolicyFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: ReportReferralPolicyDto,
  ) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
        include: { partner: true, insurancePolicy: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      return this.applyPartnerPolicy(ref, dto, {
        auditAction: null,
        now: new Date(),
      });
    });
  }

  async cancelPolicyFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: CancelReferralPolicyDto,
  ) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
        include: { partner: true, insurancePolicy: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      return this.applyPolicyCancel(ref, dto, {
        auditAction: null,
        now: new Date(),
      });
    });
  }

  async reportPaymentFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: ReportReferralPaymentDto,
  ) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
        include: { partner: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      return this.applyPartnerPayment(ref, dto, {
        auditAction: null,
        now: new Date(),
      });
    });
  }

  private async applyPartnerPayment(
    ref: {
      id: string;
      orgId: string;
      tenantId: string | null;
      landlordId: string | null;
      partnerId: string;
      product: FinancialProduct;
      invoiceId: string | null;
      status: ReferralStatus;
      payloadEnc: Uint8Array;
      paymentAmount: bigint | null;
      paymentReference: string | null;
      paymentPaidAt: Date | null;
      paymentReportedAt: Date | null;
      commissionAmount: bigint | null;
      commissionSource: CommissionSource | null;
      paymentId: string | null;
      statusAt: Date;
      createdAt: Date;
      partner: FinancialPartner;
    },
    dto: ReportReferralPaymentDto,
    opts: { auditAction: string | null; now: Date },
  ): Promise<ReferralPaymentReportView> {
    if (isInsuranceProduct(ref.product)) {
      throw AppError.conflict(
        'Payment reporting does not apply to insurance referrals.',
        'PAYMENT_NOT_APPLICABLE',
      );
    }

    const normalizedRef = normalizePaymentReference(dto.reference);
    if (!normalizedRef) {
      throw AppError.fieldInvalid(
        'reference',
        'Reference must be 6 to 40 characters using letters, digits, and hyphens.',
      );
    }

    let paidAtDate: Date;
    try {
      paidAtDate = parseDateOnly(dto.paidAt);
    } catch {
      throw AppError.fieldInvalid('paidAt', 'paidAt must be a valid YYYY-MM-DD date.');
    }
    if (formatDateOnly(paidAtDate) !== dto.paidAt) {
      throw AppError.fieldInvalid('paidAt', 'paidAt must be a valid YYYY-MM-DD date.');
    }

    const todayStr = todayInNairobi(opts.now);
    if (dto.paidAt > todayStr) {
      throw AppError.fieldInvalid('paidAt', 'paidAt cannot be in the future.');
    }
    const createdDayStr = todayInNairobi(ref.createdAt);
    if (dto.paidAt < createdDayStr) {
      throw AppError.fieldInvalid('paidAt', 'paidAt cannot be before the referral was created.');
    }

    const amountMinor = BigInt(dto.amount);
    if (amountMinor <= 0n) {
      throw AppError.fieldInvalid('amount', 'Amount must be greater than zero.');
    }

    const payloadJson = this.cipher.decrypt(
      Buffer.from(ref.payloadEnc),
      referralPayloadContext(ref.orgId, ref.id),
    );
    const payload = JSON.parse(payloadJson) as ReferralPayloadData;
    const maxAmountDue =
      'requestedAmountMinor' in payload
        ? BigInt(payload.requestedAmountMinor)
        : 'amountDueMinor' in payload
          ? BigInt(payload.amountDueMinor)
          : null;
    if (maxAmountDue === null) {
      throw AppError.conflict(
        'Payment reporting does not apply to insurance referrals.',
        'PAYMENT_NOT_APPLICABLE',
      );
    }
    if (amountMinor > maxAmountDue) {
      throw AppError.fieldInvalid(
        'amount',
        'Reported amount cannot exceed the amount due on the referral.',
      );
    }

    let reportedCommission: bigint | null = null;
    if (dto.commission !== undefined) {
      reportedCommission = BigInt(dto.commission);
      if (reportedCommission < 0n || reportedCommission > amountMinor) {
        throw AppError.fieldInvalid(
          'commission',
          'Commission must be between 0 and the reported amount.',
        );
      }
    }

    const statusCheck = checkPaymentReportStatus(
      ref.status,
      { amount: ref.paymentAmount, reference: ref.paymentReference },
      { amount: amountMinor, reference: normalizedRef },
    );

    if (statusCheck.kind === 'noop') {
      return {
        id: ref.id,
        status: ref.status,
        payment: {
          amount: Number(ref.paymentAmount!),
          reference: ref.paymentReference!,
          paidAt: formatDateOnly(ref.paymentPaidAt!),
          reportedAt: ref.paymentReportedAt!.toISOString(),
        },
        commission: {
          amount: Number(ref.commissionAmount ?? 0n),
          source: ref.commissionSource ?? 'REVENUE_SHARE',
        },
        received: ref.paymentId !== null,
        statusAt: ref.statusAt.toISOString(),
      };
    }

    if (statusCheck.kind === 'already_reported') {
      throw AppError.conflict(
        'A payment has already been reported for this referral.',
        'PAYMENT_ALREADY_REPORTED',
      );
    }

    if (statusCheck.kind === 'not_approved') {
      throw AppError.conflict(
        'Payment can only be reported for an approved referral.',
        'REFERRAL_NOT_APPROVED',
      );
    }

    const commission = computeCommission(
      amountMinor,
      ref.partner.revenueShareBps,
      reportedCommission,
    );

    // Plan review change 3: conditional update WHERE status = 'APPROVED'.
    const updated = await this.db.$transaction(async (tx) => {
      const changed = await tx.referral.updateMany({
        where: { id: ref.id, status: 'APPROVED' },
        data: {
          status: 'PAID',
          statusAt: opts.now,
          paymentAmount: amountMinor,
          paymentReference: normalizedRef,
          paymentPaidAt: paidAtDate,
          paymentReportedAt: opts.now,
          commissionAmount: commission.amount,
          commissionSource: commission.source,
          lockedUntil: null,
        },
      });
      if (changed.count === 0) return null;

      const next = await tx.referral.findUniqueOrThrow({ where: { id: ref.id } });
      if (opts.auditAction) {
        await this.audit.record(
          {
            action: opts.auditAction,
            entity: 'referral',
            entityId: ref.id,
            before: { status: ref.status },
            after: {
              status: next.status,
              paymentAmount: Number(amountMinor),
              paymentReference: normalizedRef,
              paymentPaidAt: dto.paidAt,
              commissionAmount: Number(commission.amount),
              commissionSource: commission.source,
            },
          },
          tx,
        );
      }
      return next;
    });

    if (!updated) {
      // Referral changed concurrently: re-read and decide on the fresh row.
      const fresh = await this.prisma.referral.findUniqueOrThrow({
        where: { id: ref.id },
        include: { partner: true },
      });
      return this.applyPartnerPayment(fresh, dto, opts);
    }

    // Attempt immediate payment link for tenant referrals only (landlord advances are paid directly).
    const linked = ref.tenantId ? await this.tryLinkReferralPayment(ref.id, opts.now) : false;

    const lender = ref.partner.lenderName || ref.partner.name;
    if (ref.landlordId) {
      const landlord = await this.prisma.landlord.findUnique({
        where: { id: ref.landlordId },
        select: { userId: true },
      });
      if (landlord?.userId) {
        await this.notifications.notifyUser({
          userId: landlord.userId,
          orgId: ref.orgId,
          kind: 'PARTNER_REFERRAL_PAYMENT',
          title: `${lender} paid your advance`,
          body: `${lender} reported a payment of KES ${formatKesMinor(amountMinor)} (ref ${normalizedRef}).`,
          actionUrl: '/owner',
        });
      }
    } else if (ref.tenantId) {
      // Send in-app + push notice (not SMS): "<lender> paid KES X to <org>" (§2).
      const [tenant, org] = await Promise.all([
        this.prisma.tenant.findUnique({
          where: { id: ref.tenantId },
          select: { userId: true },
        }),
        this.prisma.organization.findUnique({
          where: { id: ref.orgId },
          select: { name: true },
        }),
      ]);
      if (tenant?.userId) {
        const orgName =
          org?.name ?? ('organizationName' in payload ? payload.organizationName : 'your landlord');
        await this.notifications.notifyUser({
          userId: tenant.userId,
          orgId: ref.orgId,
          tenantId: ref.tenantId,
          kind: 'PARTNER_REFERRAL_PAYMENT',
          title: `${lender} paid KES ${formatKesMinor(amountMinor)} to ${orgName}`,
          body: `Reference ${normalizedRef}. Open your portal to view your receipt once matched.`,
          actionUrl: ref.invoiceId ? `/tenant/invoices/${ref.invoiceId}` : '/tenant',
        });
      }
    }

    return {
      id: updated.id,
      status: updated.status,
      payment: {
        amount: Number(amountMinor),
        reference: normalizedRef,
        paidAt: dto.paidAt,
        reportedAt: opts.now.toISOString(),
      },
      commission: {
        amount: Number(commission.amount),
        source: commission.source,
      },
      received: linked,
      statusAt: updated.statusAt.toISOString(),
    };
  }

  private async applyPartnerPolicy(
    ref: {
      id: string;
      orgId: string;
      tenantId: string | null;
      tenancyId: string | null;
      partnerId: string;
      product: FinancialProduct;
      status: ReferralStatus;
      commissionAmount: bigint | null;
      commissionSource: CommissionSource | null;
      statusAt: Date;
      partner: FinancialPartner;
      insurancePolicy: {
        id: string;
        policyNumber: string;
        coverStart: Date;
        coverEnd: Date;
        premiumMinor: bigint;
        sumInsuredMinor: bigint | null;
        cancelledOn: Date | null;
        createdAt: Date;
      } | null;
    },
    dto: ReportReferralPolicyDto,
    opts: { auditAction: string | null; now: Date },
  ): Promise<ReferralPolicyReportView> {
    if (!isInsuranceProduct(ref.product)) {
      throw AppError.conflict(
        'Policy reporting only applies to insurance referrals.',
        'POLICY_NOT_APPLICABLE',
      );
    }

    const normalizedPolicyNumber = normalizePolicyNumber(dto.policyNumber);
    if (!normalizedPolicyNumber) {
      throw AppError.fieldInvalid(
        'policyNumber',
        'Policy number must be 1 to 60 characters using letters, digits, hyphens, or slashes.',
      );
    }

    let coverStartDate: Date;
    try {
      coverStartDate = parseDateOnly(dto.coverStart);
    } catch {
      throw AppError.fieldInvalid('coverStart', 'coverStart must be a valid YYYY-MM-DD date.');
    }
    if (formatDateOnly(coverStartDate) !== dto.coverStart) {
      throw AppError.fieldInvalid('coverStart', 'coverStart must be a valid YYYY-MM-DD date.');
    }

    let coverEndDate: Date;
    try {
      coverEndDate = parseDateOnly(dto.coverEnd);
    } catch {
      throw AppError.fieldInvalid('coverEnd', 'coverEnd must be a valid YYYY-MM-DD date.');
    }
    if (formatDateOnly(coverEndDate) !== dto.coverEnd) {
      throw AppError.fieldInvalid('coverEnd', 'coverEnd must be a valid YYYY-MM-DD date.');
    }

    if (!isValidCoverRange(dto.coverStart, dto.coverEnd)) {
      throw AppError.fieldInvalid(
        'coverEnd',
        'coverEnd must be after coverStart and at most 2 years later.',
      );
    }

    const premiumMinor = BigInt(dto.premium);
    if (premiumMinor <= 0n) {
      throw AppError.fieldInvalid('premium', 'Premium must be greater than zero.');
    }

    let sumInsuredMinor: bigint | null = null;
    if (dto.sumInsured !== undefined && dto.sumInsured !== null) {
      sumInsuredMinor = BigInt(dto.sumInsured);
      if (sumInsuredMinor <= 0n) {
        throw AppError.fieldInvalid('sumInsured', 'Sum insured must be greater than zero.');
      }
    }

    let reportedCommission: bigint | null = null;
    if (dto.commission !== undefined) {
      reportedCommission = BigInt(dto.commission);
      if (reportedCommission < 0n || reportedCommission > premiumMinor) {
        throw AppError.fieldInvalid(
          'commission',
          'Commission must be between 0 and the reported premium.',
        );
      }
    }

    const existing = ref.insurancePolicy;
    const statusCheck = checkPolicyReportStatus(
      ref.status,
      existing
        ? {
            policyNumber: existing.policyNumber,
            coverStart: formatDateOnly(existing.coverStart),
            coverEnd: formatDateOnly(existing.coverEnd),
            premiumMinor: existing.premiumMinor,
            sumInsuredMinor: existing.sumInsuredMinor,
          }
        : null,
      {
        policyNumber: normalizedPolicyNumber,
        coverStart: dto.coverStart,
        coverEnd: dto.coverEnd,
        premiumMinor,
        sumInsuredMinor,
      },
    );

    const todayStr = todayInNairobi(opts.now);

    if (statusCheck.kind === 'noop' && existing) {
      return {
        id: ref.id,
        status: ref.status,
        policy: {
          policyNumber: existing.policyNumber,
          coverStart: formatDateOnly(existing.coverStart),
          coverEnd: formatDateOnly(existing.coverEnd),
          premium: Number(existing.premiumMinor),
          sumInsured: existing.sumInsuredMinor !== null ? Number(existing.sumInsuredMinor) : null,
          cancelledOn: existing.cancelledOn ? formatDateOnly(existing.cancelledOn) : null,
          status: policyStatusOf(
            {
              coverEnd: formatDateOnly(existing.coverEnd),
              cancelledOn: existing.cancelledOn ? formatDateOnly(existing.cancelledOn) : null,
            },
            todayStr,
          ),
          reportedAt: existing.createdAt.toISOString(),
        },
        commission: {
          amount: Number(ref.commissionAmount ?? 0n),
          source: ref.commissionSource ?? 'REVENUE_SHARE',
        },
        statusAt: ref.statusAt.toISOString(),
      };
    }

    if (statusCheck.kind === 'already_reported') {
      throw AppError.conflict(
        'A policy has already been reported for this referral.',
        'POLICY_ALREADY_REPORTED',
      );
    }

    if (statusCheck.kind === 'not_approved') {
      throw AppError.conflict(
        'A policy can only be reported for an approved referral.',
        'REFERRAL_NOT_APPROVED',
      );
    }

    const commission = computeCommission(
      premiumMinor,
      ref.partner.revenueShareBps,
      reportedCommission,
    );
    const insurerName = ref.partner.lenderName || ref.partner.name;

    const updated = await this.db.$transaction(async (tx) => {
      const changed = await tx.referral.updateMany({
        where: { id: ref.id, status: 'APPROVED' },
        data: {
          status: 'ISSUED',
          statusAt: opts.now,
          commissionAmount: commission.amount,
          commissionSource: commission.source,
          lockedUntil: null,
        },
      });
      if (changed.count === 0) return null;

      const policy = await tx.insurancePolicy.create({
        data: {
          orgId: ref.orgId,
          tenancyId: ref.tenancyId!,
          tenantId: ref.tenantId!,
          partnerId: ref.partnerId,
          referralId: ref.id,
          product: ref.product,
          insurerName,
          policyNumber: normalizedPolicyNumber,
          coverStart: coverStartDate,
          coverEnd: coverEndDate,
          premiumMinor,
          sumInsuredMinor,
        },
      });
      const next = await tx.referral.findUniqueOrThrow({ where: { id: ref.id } });

      if (opts.auditAction) {
        await this.audit.record(
          {
            action: opts.auditAction,
            entity: 'referral',
            entityId: ref.id,
            before: { status: ref.status },
            after: {
              status: next.status,
              policyNumber: policy.policyNumber,
              coverStart: dto.coverStart,
              coverEnd: dto.coverEnd,
              premium: Number(premiumMinor),
              sumInsured: sumInsuredMinor !== null ? Number(sumInsuredMinor) : null,
              commissionAmount: Number(commission.amount),
              commissionSource: commission.source,
            },
          },
          tx,
        );
      }

      return { next, policy };
    });

    if (!updated) {
      const fresh = await this.prisma.referral.findUniqueOrThrow({
        where: { id: ref.id },
        include: { partner: true, insurancePolicy: true },
      });
      return this.applyPartnerPolicy(fresh, dto, opts);
    }

    const tenant = ref.tenantId
      ? await this.prisma.tenant.findUnique({
          where: { id: ref.tenantId },
          select: { userId: true },
        })
      : null;
    if (tenant?.userId && ref.tenantId) {
      await this.notifications.notifyUser({
        userId: tenant.userId,
        orgId: ref.orgId,
        tenantId: ref.tenantId,
        kind: 'PARTNER_REFERRAL_POLICY',
        title:
          ref.product === 'RENT_GUARANTEE_INSURANCE'
            ? `${insurerName} issued rent-guarantee policy ${normalizedPolicyNumber}`
            : `${insurerName} issued your contents insurance policy ${normalizedPolicyNumber}`,
        body: `Cover runs ${dto.coverStart} to ${dto.coverEnd}. Open your portal to view your policy.`,
        actionUrl: '/tenant',
      });
    }

    if (ref.product === 'RENT_GUARANTEE_INSURANCE' && ref.tenantId) {
      await this.notifyRentGuaranteeRequester(ref.id, ref.orgId, ref.tenantId, {
        kind: 'PARTNER_REFERRAL_POLICY',
        title: (where) =>
          `${insurerName} issued rent-guarantee policy ${normalizedPolicyNumber} for ${where}`,
        body: `Cover runs ${dto.coverStart} to ${dto.coverEnd}.`,
      });
    }

    return {
      id: updated.next.id,
      status: updated.next.status,
      policy: {
        policyNumber: updated.policy.policyNumber,
        coverStart: dto.coverStart,
        coverEnd: dto.coverEnd,
        premium: Number(updated.policy.premiumMinor),
        sumInsured:
          updated.policy.sumInsuredMinor !== null ? Number(updated.policy.sumInsuredMinor) : null,
        cancelledOn: null,
        status: policyStatusOf({ coverEnd: dto.coverEnd, cancelledOn: null }, todayStr),
        reportedAt: updated.policy.createdAt.toISOString(),
      },
      commission: {
        amount: Number(commission.amount),
        source: commission.source,
      },
      statusAt: updated.next.statusAt.toISOString(),
    };
  }

  private async applyPolicyCancel(
    ref: {
      id: string;
      product: FinancialProduct;
      status: ReferralStatus;
      commissionAmount: bigint | null;
      commissionSource: CommissionSource | null;
      statusAt: Date;
      insurancePolicy: {
        id: string;
        policyNumber: string;
        coverStart: Date;
        coverEnd: Date;
        premiumMinor: bigint;
        sumInsuredMinor: bigint | null;
        cancelledOn: Date | null;
        createdAt: Date;
      } | null;
    },
    dto: CancelReferralPolicyDto,
    opts: { auditAction: string | null; now: Date },
  ): Promise<ReferralPolicyReportView> {
    if (!isInsuranceProduct(ref.product)) {
      throw AppError.conflict(
        'Policy cancellation only applies to insurance referrals.',
        'POLICY_NOT_APPLICABLE',
      );
    }

    const existing = ref.insurancePolicy;
    if (!existing) {
      throw AppError.conflict(
        'No policy has been issued for this referral yet.',
        'POLICY_NOT_ISSUED',
      );
    }

    let cancelledOnDate: Date;
    try {
      cancelledOnDate = parseDateOnly(dto.cancelledOn);
    } catch {
      throw AppError.fieldInvalid('cancelledOn', 'cancelledOn must be a valid YYYY-MM-DD date.');
    }
    if (formatDateOnly(cancelledOnDate) !== dto.cancelledOn) {
      throw AppError.fieldInvalid('cancelledOn', 'cancelledOn must be a valid YYYY-MM-DD date.');
    }

    const coverStartStr = formatDateOnly(existing.coverStart);
    const coverEndStr = formatDateOnly(existing.coverEnd);
    if (dto.cancelledOn < coverStartStr || dto.cancelledOn > coverEndStr) {
      throw AppError.fieldInvalid(
        'cancelledOn',
        'Cancellation date must be within the policy cover dates.',
      );
    }

    if (existing.cancelledOn !== null) {
      const existingStr = formatDateOnly(existing.cancelledOn);
      if (existingStr === dto.cancelledOn) {
        return {
          id: ref.id,
          status: ref.status,
          policy: {
            policyNumber: existing.policyNumber,
            coverStart: coverStartStr,
            coverEnd: coverEndStr,
            premium: Number(existing.premiumMinor),
            sumInsured: existing.sumInsuredMinor !== null ? Number(existing.sumInsuredMinor) : null,
            cancelledOn: existingStr,
            status: 'CANCELLED',
            reportedAt: existing.createdAt.toISOString(),
          },
          commission: {
            amount: Number(ref.commissionAmount ?? 0n),
            source: ref.commissionSource ?? 'REVENUE_SHARE',
          },
          statusAt: ref.statusAt.toISOString(),
        };
      }
      throw AppError.conflict(
        'This policy has already been cancelled on a different date.',
        'POLICY_ALREADY_CANCELLED',
      );
    }

    const updated = await this.db.$transaction(async (tx) => {
      const changed = await tx.insurancePolicy.updateMany({
        where: { id: existing.id, cancelledOn: null },
        data: { cancelledOn: cancelledOnDate },
      });
      if (changed.count === 0) return null;

      if (opts.auditAction) {
        await this.audit.record(
          {
            action: opts.auditAction,
            entity: 'referral',
            entityId: ref.id,
            before: { cancelledOn: null },
            after: {
              policyNumber: existing.policyNumber,
              cancelledOn: dto.cancelledOn,
            },
          },
          tx,
        );
      }
      return true;
    });

    if (!updated) {
      const fresh = await this.prisma.referral.findUniqueOrThrow({
        where: { id: ref.id },
        include: { insurancePolicy: true },
      });
      return this.applyPolicyCancel(fresh, dto, opts);
    }

    return {
      id: ref.id,
      status: ref.status,
      policy: {
        policyNumber: existing.policyNumber,
        coverStart: coverStartStr,
        coverEnd: coverEndStr,
        premium: Number(existing.premiumMinor),
        sumInsured: existing.sumInsuredMinor !== null ? Number(existing.sumInsuredMinor) : null,
        cancelledOn: dto.cancelledOn,
        status: 'CANCELLED',
        reportedAt: existing.createdAt.toISOString(),
      },
      commission: {
        amount: Number(ref.commissionAmount ?? 0n),
        source: ref.commissionSource ?? 'REVENUE_SHARE',
      },
      statusAt: ref.statusAt.toISOString(),
    };
  }

  /**
   * Atomically links a PAID referral to its matching tenant Payment (§3).
   * Plan review change 4: unique violation on paymentId is caught OUTSIDE $transaction
   * so Postgres never aborts a surrounding transaction; returns false (unlinked).
   */
  async tryLinkReferralPayment(referralId: string, now = new Date()): Promise<boolean> {
    try {
      return await withoutOrgScope(() =>
        this.prisma.$transaction(async (tx) => {
          const lockedRows = await tx.$queryRaw<
            {
              id: string;
              orgId: string;
              tenantId: string | null;
              status: string;
              paymentId: string | null;
              paymentReference: string | null;
              paymentAmount: bigint | null;
            }[]
          >`
            SELECT id, "orgId", "tenantId", status::text AS status, "paymentId", "paymentReference", "paymentAmount"
            FROM "referrals"
            WHERE id = ${referralId}::uuid
            FOR UPDATE
          `;
          const ref = lockedRows[0];
          if (!ref || ref.status !== 'PAID' || ref.paymentId !== null || !ref.tenantId) {
            return ref?.paymentId !== null && ref?.paymentId !== undefined;
          }
          if (!ref.paymentReference || ref.paymentAmount === null || ref.paymentAmount <= 0n) {
            return false;
          }

          const candidates = await tx.$queryRaw<
            {
              id: string;
              orgId: string;
              tenantId: string;
              reference: string | null;
              amount: bigint;
              reversesId: string | null;
              isReversed: boolean;
              linkedReferralId: string | null;
            }[]
          >`
            SELECT
              p.id,
              p."orgId",
              p."tenantId",
              p.reference,
              p.amount,
              p."reversesId",
              EXISTS (SELECT 1 FROM "payments" rev WHERE rev."reversesId" = p.id) AS "isReversed",
              (SELECT r2.id FROM "referrals" r2 WHERE r2."paymentId" = p.id LIMIT 1) AS "linkedReferralId"
            FROM "payments" p
            WHERE p."orgId" = ${ref.orgId}::uuid
              AND p."tenantId" = ${ref.tenantId}::uuid
              AND UPPER(TRIM(p.reference)) = ${ref.paymentReference}
              AND p.amount = ${ref.paymentAmount}
              AND p."reversesId" IS NULL
              AND NOT EXISTS (SELECT 1 FROM "payments" rev WHERE rev."reversesId" = p.id)
              AND NOT EXISTS (SELECT 1 FROM "referrals" r2 WHERE r2."paymentId" = p.id)
            ORDER BY p."createdAt" ASC, p.id ASC
            LIMIT 1
            FOR UPDATE OF p SKIP LOCKED
          `;

          const candidate = candidates[0];
          if (!candidate || !isPaymentLinkable(ref, candidate)) {
            return false;
          }

          const updated = await tx.referral.updateMany({
            where: { id: ref.id, status: 'PAID', paymentId: null },
            data: {
              paymentId: candidate.id,
              paymentLinkedAt: now,
              paymentLinkLockedUntil: null,
            },
          });
          return updated.count === 1;
        }),
      );
    } catch (err) {
      if (violatesUnique(err, 'paymentId') || violatesUnique(err, 'referrals_paymentId_key')) {
        return false;
      }
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Superadmin commission report (GET /platform/partners/commission)
  // -------------------------------------------------------------------------

  async commissionReport(q: CommissionReportQueryDto): Promise<CommissionReport> {
    const monthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!monthRe.test(q.from)) {
      throw AppError.fieldInvalid('from', 'from must be a valid YYYY-MM month.');
    }
    if (!monthRe.test(q.to)) {
      throw AppError.fieldInvalid('to', 'to must be a valid YYYY-MM month.');
    }
    const months = countMonthsInclusive(q.from, q.to);
    if (months < 1) {
      throw AppError.fieldInvalid('to', 'to must be on or after from.');
    }
    if (months > MAX_COMMISSION_REPORT_MONTHS) {
      throw AppError.fieldInvalid(
        'to',
        `Range cannot exceed ${MAX_COMMISSION_REPORT_MONTHS} months.`,
      );
    }

    const fromDate = parseDateOnly(`${q.from}-01`);
    const [toY, toM] = q.to.split('-').map(Number);
    const lastDay = new Date(Date.UTC(toY!, toM!, 0)).getUTCDate();
    const toDate = parseDateOnly(`${q.to}-${String(lastDay).padStart(2, '0')}`);

    const [paidReferrals, issuedReferrals] = await withoutOrgScope(() =>
      Promise.all([
        this.prisma.referral.findMany({
          where: {
            status: 'PAID',
            paymentPaidAt: { gte: fromDate, lte: toDate },
          },
          select: {
            partnerId: true,
            paymentPaidAt: true,
            paymentAmount: true,
            paymentId: true,
            commissionAmount: true,
            commissionSource: true,
            partner: { select: { name: true } },
          },
        }),
        this.prisma.referral.findMany({
          where: {
            status: 'ISSUED',
            insurancePolicy: {
              is: {
                coverStart: { gte: fromDate, lte: toDate },
              },
            },
          },
          select: {
            partnerId: true,
            commissionAmount: true,
            commissionSource: true,
            partner: { select: { name: true } },
            insurancePolicy: { select: { coverStart: true } },
          },
        }),
      ]),
    );

    const grouped = new Map<
      string,
      {
        partnerId: string;
        partnerName: string;
        month: string;
        referralsPaid: number;
        amountReported: bigint;
        amountReceived: bigint;
        commissionReported: bigint;
        commissionRevenueShare: bigint;
      }
    >();

    const getBucket = (partnerId: string, partnerName: string, month: string) => {
      const key = `${partnerId}:${month}`;
      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = {
          partnerId,
          partnerName,
          month,
          referralsPaid: 0,
          amountReported: 0n,
          amountReceived: 0n,
          commissionReported: 0n,
          commissionRevenueShare: 0n,
        };
        grouped.set(key, bucket);
      }
      return bucket;
    };

    for (const r of paidReferrals) {
      if (!r.paymentPaidAt) continue;
      const month = formatDateOnly(r.paymentPaidAt).slice(0, 7);
      const bucket = getBucket(r.partnerId, r.partner.name, month);
      const amt = r.paymentAmount ?? 0n;
      const comm = r.commissionAmount ?? 0n;
      bucket.referralsPaid += 1;
      bucket.amountReported += amt;
      if (r.paymentId !== null) bucket.amountReceived += amt;
      if (r.commissionSource === 'REPORTED') bucket.commissionReported += comm;
      else bucket.commissionRevenueShare += comm;
    }

    for (const r of issuedReferrals) {
      if (!r.insurancePolicy?.coverStart) continue;
      const month = formatDateOnly(r.insurancePolicy.coverStart).slice(0, 7);
      const bucket = getBucket(r.partnerId, r.partner.name, month);
      const comm = r.commissionAmount ?? 0n;
      bucket.referralsPaid += 1;
      if (r.commissionSource === 'REPORTED') bucket.commissionReported += comm;
      else bucket.commissionRevenueShare += comm;
    }

    const rows: CommissionReportRow[] = [...grouped.values()]
      .sort((a, b) => b.month.localeCompare(a.month) || a.partnerName.localeCompare(b.partnerName))
      .map((b) => ({
        partnerId: b.partnerId,
        partnerName: b.partnerName,
        month: b.month,
        referralsPaid: b.referralsPaid,
        amountReported: Number(b.amountReported),
        amountReceived: Number(b.amountReceived),
        commissionReported: Number(b.commissionReported),
        commissionRevenueShare: Number(b.commissionRevenueShare),
        commissionTotal: Number(b.commissionReported + b.commissionRevenueShare),
      }));

    const totals = rows.reduce(
      (acc, r) => ({
        referralsPaid: acc.referralsPaid + r.referralsPaid,
        amountReported: acc.amountReported + r.amountReported,
        amountReceived: acc.amountReceived + r.amountReceived,
        commissionReported: acc.commissionReported + r.commissionReported,
        commissionRevenueShare: acc.commissionRevenueShare + r.commissionRevenueShare,
        commissionTotal: acc.commissionTotal + r.commissionTotal,
      }),
      {
        referralsPaid: 0,
        amountReported: 0,
        amountReceived: 0,
        commissionReported: 0,
        commissionRevenueShare: 0,
        commissionTotal: 0,
      },
    );

    return { from: q.from, to: q.to, rows, totals };
  }

  commissionReportCsv(report: CommissionReport): string {
    return toCsv(
      [
        'Month',
        'Partner',
        'Referrals paid or issued',
        'Amount reported (KES)',
        'Amount received (KES)',
        'Commission reported (KES)',
        'Commission revenue share (KES)',
        'Commission total (KES)',
      ],
      report.rows.map((r) => [
        r.month,
        r.partnerName,
        r.referralsPaid,
        BigInt(r.amountReported),
        BigInt(r.amountReceived),
        BigInt(r.commissionReported),
        BigInt(r.commissionRevenueShare),
        BigInt(r.commissionTotal),
      ]),
    );
  }

  async updateReferralStatusFromPartner(
    partner: FinancialPartner,
    referralId: string,
    dto: RecordReferralOutcomeDto,
  ) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
        include: { partner: true },
      });
      if (!ref) throw AppError.notFound('Referral');

      // Plan review change 3: API partner may decide before KodiHQ records the 2xx (from PENDING).
      return this.applyPartnerDecision(ref, dto, {
        allowFromPending: true,
        auditAction: null,
      });
    });
  }

  private async applyPartnerDecision(
    ref: {
      id: string;
      orgId: string;
      tenantId: string | null;
      landlordId: string | null;
      partnerId: string;
      invoiceId: string | null;
      product: FinancialProduct;
      status: ReferralStatus;
      partnerReference: string | null;
      partnerLink: string | null;
      partnerMessage: string | null;
      sentAt: Date | null;
      statusAt: Date;
      createdAt: Date;
      partner: FinancialPartner;
    },
    dto: RecordReferralOutcomeDto,
    opts: { allowFromPending: boolean; auditAction: string | null },
  ): Promise<ReferralDecisionView> {
    if (dto.link !== undefined && dto.link.trim() !== '') {
      if (!isValidHttpsUrl(dto.link)) {
        throw AppError.fieldInvalid(
          'link',
          'Link must be a valid HTTPS URL (max 2,048 characters)',
        );
      }
    }

    const check = checkStatusTransition(ref.status, dto.status, {
      allowFromPending: opts.allowFromPending,
    });

    if (check.kind === 'noop') {
      return {
        id: ref.id,
        status: ref.status,
        reference: ref.partnerReference,
        link: ref.partnerLink,
        message: ref.partnerMessage,
        sentAt: ref.sentAt ? ref.sentAt.toISOString() : null,
        statusAt: ref.statusAt.toISOString(),
      };
    }

    if (check.kind === 'withdrawn') {
      throw AppError.conflict(
        'The tenant has withdrawn consent for this referral.',
        'REFERRAL_WITHDRAWN',
      );
    }

    if (check.kind === 'invalid') {
      throw AppError.fieldInvalid('status', check.message);
    }

    const now = new Date();
    const updated = await this.db.$transaction(async (tx) => {
      // Only from the status checked above: a withdrawal landing meanwhile must not be overwritten.
      const changed = await tx.referral.updateMany({
        where: { id: ref.id, status: ref.status },
        data: {
          status: dto.status,
          statusAt: now,
          ...(ref.sentAt === null ? { sentAt: now } : {}),
          ...(dto.reference !== undefined
            ? { partnerReference: dto.reference.trim() || null }
            : {}),
          ...(dto.link !== undefined ? { partnerLink: dto.link.trim() || null } : {}),
          ...(dto.message !== undefined ? { partnerMessage: dto.message.trim() || null } : {}),
          lockedUntil: null,
        },
      });
      if (changed.count === 0) return null;
      const next = await tx.referral.findUniqueOrThrow({ where: { id: ref.id } });
      if (opts.auditAction) {
        await this.audit.record(
          {
            action: opts.auditAction,
            entity: 'referral',
            entityId: ref.id,
            before: { status: ref.status },
            after: {
              status: next.status,
              partnerReference: next.partnerReference,
            },
          },
          tx,
        );
      }
      return next;
    });
    if (!updated) {
      // The referral changed since it was read: decide again on what it is now.
      const fresh = await this.prisma.referral.findUniqueOrThrow({
        where: { id: ref.id },
        include: { partner: true },
      });
      return this.applyPartnerDecision(fresh, dto, opts);
    }

    // Notify recipient in-app + push (never SMS).
    const lender = ref.partner.lenderName || ref.partner.name;
    if (ref.landlordId) {
      const landlord = await this.prisma.landlord.findUnique({
        where: { id: ref.landlordId },
        select: { userId: true },
      });
      if (landlord?.userId) {
        await this.notifications.notifyUser({
          userId: landlord.userId,
          orgId: ref.orgId,
          kind: 'PARTNER_REFERRAL_DECISION',
          title: `${lender} answered your advance request`,
          body:
            dto.status === 'APPROVED'
              ? `${lender} approved your advance request. Open your owner portal to continue.`
              : dto.status === 'DECLINED'
                ? `${lender} declined your advance request.`
                : `Your advance request with ${lender} has expired.`,
          actionUrl: '/owner',
        });
      }
    } else if (ref.product === 'RENT_GUARANTEE_INSURANCE' && ref.tenantId) {
      await this.notifyRentGuaranteeRequester(ref.id, ref.orgId, ref.tenantId, {
        kind: 'PARTNER_REFERRAL_DECISION',
        title: (where) => `${lender} answered your rent-guarantee request for ${where}`,
        body:
          dto.status === 'APPROVED'
            ? `${lender} approved the rent-guarantee request. Open the tenancy to continue.`
            : dto.status === 'DECLINED'
              ? `${lender} declined the rent-guarantee request.`
              : `The rent-guarantee request with ${lender} has expired.`,
      });
    } else if (ref.tenantId) {
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: ref.tenantId },
        select: { userId: true },
      });
      if (tenant?.userId) {
        await this.notifications.notifyUser({
          userId: tenant.userId,
          orgId: ref.orgId,
          tenantId: ref.tenantId,
          kind: 'PARTNER_REFERRAL_DECISION',
          title: `${lender} answered your request`,
          body:
            dto.status === 'APPROVED'
              ? `${lender} approved your rent-advance request. Open your portal to continue.`
              : dto.status === 'DECLINED'
                ? `${lender} declined your rent-advance request.`
                : `Your rent-advance request with ${lender} has expired.`,
          actionUrl: ref.invoiceId ? `/tenant/invoices/${ref.invoiceId}` : '/tenant',
        });
      }
    }

    return {
      id: updated.id,
      status: updated.status,
      reference: updated.partnerReference,
      link: updated.partnerLink,
      message: updated.partnerMessage,
      sentAt: updated.sentAt ? updated.sentAt.toISOString() : null,
      statusAt: updated.statusAt.toISOString(),
    };
  }

  /**
   * Notifies the staff member who requested rent-guarantee cover, only while they are still
   * an active member of the organisation (Plan review change 2).
   */
  async notifyRentGuaranteeRequester(
    referralId: string,
    orgId: string,
    tenantId: string,
    msg: { kind: string; title: (where: string) => string; body: string },
  ): Promise<void> {
    const req = await withoutOrgScope(() =>
      this.prisma.partnerConsentRequest.findUnique({
        where: { referralId },
        select: {
          requestedById: true,
          tenancy: {
            select: {
              unit: { select: { number: true, property: { select: { name: true } } } },
            },
          },
        },
      }),
    );
    if (!req?.requestedById || !req.tenancy) return;

    const activeMember = await this.prisma.membership.findFirst({
      where: { orgId, userId: req.requestedById, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!activeMember) return;

    const where = `${req.tenancy.unit.property.name} ${req.tenancy.unit.number}`;
    await this.notifications.notifyUser({
      userId: req.requestedById,
      orgId,
      kind: msg.kind,
      title: msg.title(where),
      body: msg.body,
      actionUrl: `/app/tenants/${tenantId}`,
    });
  }

  // -------------------------------------------------------------------------
  // Organisation opt-in (/api/v1/organization/financial-products)
  // -------------------------------------------------------------------------

  async getOrgFinancialProducts() {
    const ctx = orgContext();
    const [org, enabledPartners, orgProducts] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { kind: true },
      }),
      this.prisma.financialPartner.findMany({
        where: { enabled: true },
        select: { product: true, lenderName: true, name: true, landlordRepayment: true },
      }),
      this.db.orgFinancialProduct.findMany({
        select: {
          product: true,
          enabledAt: true,
          remittanceDeductions: true,
          lenderPayments: true,
        },
      }),
    ]);

    const enabledByOrg = new Map(orgProducts.map((p) => [p.product, p]));
    return enabledPartners
      .filter((partner) => partner.product !== 'LANDLORD_FINANCING' || org.kind === 'AGENCY')
      .map((partner) => {
        const row = enabledByOrg.get(partner.product);
        return {
          product: partner.product,
          partnerName: partner.lenderName || partner.name,
          enabled: Boolean(row),
          enabledAt: row?.enabledAt.toISOString() ?? null,
          ...(partner.product === 'LANDLORD_FINANCING'
            ? {
                landlordRepayment: partner.landlordRepayment,
                remittanceDeductions: row?.remittanceDeductions ?? false,
                lenderPayments: row?.lenderPayments ?? 'RECORDED',
              }
            : {}),
        };
      });
  }

  async setOrgFinancialProduct(dto: PutOrgFinancialProductDto) {
    requireStepUp();
    const ctx = orgContext();

    if (dto.remittanceDeductions !== undefined && dto.product !== 'LANDLORD_FINANCING') {
      throw AppError.fieldInvalid(
        'remittanceDeductions',
        'Remittance deductions only apply to landlord financing.',
      );
    }
    if (dto.lenderPayments !== undefined && dto.product !== 'LANDLORD_FINANCING') {
      throw AppError.fieldInvalid(
        'lenderPayments',
        'Automatic M-Pesa lender payments only apply to landlord financing.',
      );
    }

    if (dto.product === 'LANDLORD_FINANCING') {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { kind: true },
      });
      if (org.kind !== 'AGENCY') {
        throw AppError.fieldInvalid(
          'product',
          'Landlord financing is only available for letting agencies.',
        );
      }
    }

    if (dto.enabled) {
      const activePartner = await this.prisma.financialPartner.findFirst({
        where: { product: dto.product, enabled: true },
        select: { id: true },
      });
      if (!activePartner) {
        throw AppError.fieldInvalid('product', 'No partner is currently enabled for this product.');
      }

      if (dto.product === 'LANDLORD_FINANCING' && dto.lenderPayments === 'MPESA') {
        const existing = await this.db.orgFinancialProduct.findUnique({
          where: { orgId_product: { orgId: ctx.orgId, product: 'LANDLORD_FINANCING' } },
          select: { remittanceDeductions: true },
        });
        const deductionsOn = dto.remittanceDeductions ?? existing?.remittanceDeductions ?? false;
        if (!deductionsOn) {
          throw AppError.fieldInvalid(
            'lenderPayments',
            'Turn on "Repay advances from remittances" before turning on automatic M-Pesa lender payments.',
          );
        }
        const payoutAccount = await this.db.payoutAccount.findFirst({
          where: { kind: 'MPESA_B2C' },
          select: { id: true },
        });
        if (!payoutAccount) {
          throw new AppError(
            422,
            'NO_PAYOUT_ACCOUNT',
            'Set up an M-Pesa payout account before turning on automatic M-Pesa lender payments.',
          );
        }
      }
    }

    await this.db.$transaction(async (tx) => {
      if (dto.enabled) {
        await tx.orgFinancialProduct.upsert({
          where: { orgId_product: { orgId: ctx.orgId, product: dto.product } },
          create: {
            orgId: ctx.orgId,
            product: dto.product,
            enabledById: ctx.userId,
            remittanceDeductions:
              dto.product === 'LANDLORD_FINANCING' ? (dto.remittanceDeductions ?? false) : false,
            lenderPayments:
              dto.product === 'LANDLORD_FINANCING'
                ? (dto.lenderPayments ?? 'RECORDED')
                : 'RECORDED',
          },
          update: {
            enabledById: ctx.userId,
            ...(dto.product === 'LANDLORD_FINANCING' && dto.remittanceDeductions !== undefined
              ? { remittanceDeductions: dto.remittanceDeductions }
              : {}),
            // Plan review change 1: never reset lenderPayments when remittanceDeductions is turned off.
            ...(dto.product === 'LANDLORD_FINANCING' && dto.lenderPayments !== undefined
              ? { lenderPayments: dto.lenderPayments }
              : {}),
          },
        });
      } else {
        await tx.orgFinancialProduct.deleteMany({
          where: { product: dto.product },
        });
      }

      await this.audit.record(
        {
          action: dto.enabled ? 'org.financial_product.on' : 'org.financial_product.off',
          entity: 'organization',
          entityId: ctx.orgId,
          after: {
            product: dto.product,
            enabled: dto.enabled,
            ...(dto.product === 'LANDLORD_FINANCING' && dto.remittanceDeductions !== undefined
              ? { remittanceDeductions: dto.remittanceDeductions }
              : {}),
            ...(dto.product === 'LANDLORD_FINANCING' && dto.lenderPayments !== undefined
              ? { lenderPayments: dto.lenderPayments }
              : {}),
          },
        },
        tx,
      );
    });

    return this.getOrgFinancialProducts();
  }
}

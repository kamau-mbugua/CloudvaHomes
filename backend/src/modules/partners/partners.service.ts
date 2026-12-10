import { Inject, Injectable } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { assertWebhookUrl } from '../../common/http/safe-webhook-request.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type {
  FinancialPartner,
  FinancialProduct,
  ReferralStatus,
} from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreatePartnerDto,
  ListReferralsQueryDto,
  PutOrgFinancialProductDto,
  RecordReferralOutcomeDto,
  UpdatePartnerDto,
} from './partners.dto.js';
import {
  checkPartnerEnableRequirements,
  checkStatusTransition,
  generatePartnerInboundKey,
  generatePartnerSigningSecret,
  isValidHttpsUrl,
  type RentAdvanceReferralData,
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
            },
            after: {
              name: row.name,
              connection: row.connection,
              licenceNumber: row.licenceNumber,
              endpointUrl: row.endpointUrl,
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
      const rows = await this.prisma.referral.findMany({
        where: {
          ...(q.partnerId ? { partnerId: q.partnerId } : {}),
          ...(q.status ? { status: q.status } : {}),
        },
        include: {
          partner: { select: { id: true, name: true, connection: true } },
          consent: { select: { withdrawnAt: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });

      // Tenant name and phone are deliberately hidden in the list (§2).
      return rows.map((r) => ({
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
        // Plan review change 2: surface consent withdrawal date so superadmin can tell MANUAL partners.
        consentWithdrawnAt: r.consent.withdrawnAt ? r.consent.withdrawnAt.toISOString() : null,
      }));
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
      const data = JSON.parse(raw) as RentAdvanceReferralData;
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

  // -------------------------------------------------------------------------
  // Partner API (/api/partners/v1)
  // -------------------------------------------------------------------------

  async getReferralForPartner(partner: FinancialPartner, referralId: string) {
    return withoutOrgScope(async () => {
      const ref = await this.prisma.referral.findFirst({
        where: { id: referralId, partnerId: partner.id },
      });
      if (!ref) throw AppError.notFound('Referral');

      // Never return tenant data again: the partner already received it (§7).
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
      };
    });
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
      tenantId: string;
      partnerId: string;
      invoiceId: string;
      product: FinancialProduct;
      status: 'PENDING' | 'SENT' | 'APPROVED' | 'DECLINED' | 'EXPIRED' | 'FAILED' | 'WITHDRAWN';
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

    // Notify tenant in-app + push (never SMS, §7).
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: ref.tenantId },
      select: { userId: true },
    });
    if (tenant?.userId) {
      const lender = ref.partner.lenderName || ref.partner.name;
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
        actionUrl: `/tenant/invoices/${ref.invoiceId}`,
      });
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

  // -------------------------------------------------------------------------
  // Organisation opt-in (/api/v1/organization/financial-products)
  // -------------------------------------------------------------------------

  async getOrgFinancialProducts() {
    orgContext();
    const [enabledPartners, orgProducts] = await Promise.all([
      this.prisma.financialPartner.findMany({
        where: { enabled: true },
        select: { product: true, lenderName: true, name: true },
      }),
      this.db.orgFinancialProduct.findMany({
        select: { product: true, enabledAt: true },
      }),
    ]);

    const enabledByOrg = new Map(orgProducts.map((p) => [p.product, p.enabledAt]));
    return enabledPartners.map((partner) => ({
      product: partner.product,
      partnerName: partner.lenderName || partner.name,
      enabled: enabledByOrg.has(partner.product),
      enabledAt: enabledByOrg.get(partner.product)?.toISOString() ?? null,
    }));
  }

  async setOrgFinancialProduct(dto: PutOrgFinancialProductDto) {
    requireStepUp();
    const ctx = orgContext();

    if (dto.enabled) {
      const activePartner = await this.prisma.financialPartner.findFirst({
        where: { product: dto.product, enabled: true },
        select: { id: true },
      });
      if (!activePartner) {
        throw AppError.fieldInvalid('product', 'No partner is currently enabled for this product.');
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
          },
          update: {
            enabledById: ctx.userId,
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
          after: { product: dto.product, enabled: dto.enabled },
        },
        tx,
      );
    });

    return this.getOrgFinancialProducts();
  }
}

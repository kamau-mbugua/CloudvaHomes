import { Inject, Injectable, Logger } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { randomToken, sha256 } from '../../auth/crypto.js';
import { orgContext, requireStepUp } from '../../auth/decorators.js';
import { OTP_TTL_MINUTES, OtpService } from '../../auth/otp.service.js';
import { UploadsService } from '../../files/uploads.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../../notifications/short-links.service.js';
import {
  decodeSignaturePng,
  maskPhoneForSignature,
  MAX_SIGNATURE_HEIGHT,
  MAX_SIGNATURE_WIDTH,
  PHONE_COOLING_OFF_DAYS,
  phoneSignableFrom,
} from '../inspections/inspection-rules.js';
import { signatureDrawingContext } from '../inspections/inspections.service.js';
import { normalizeSignaturePng } from '../inspections/signature-image.js';
import { tenancyScope } from '../property-scope.js';
import { ownershipTenancyError } from '../units/units.service.js';
import { buildFinalLeasePdf, FrozenLeaseHashMismatchError } from './lease-final-pdf.js';
import { renderLeasePdf } from './lease-pdf.js';
import { readLeaseSettings } from './lease-settings.js';
import type {
  CountersignLeaseRequestDto,
  CreateSignatureRequestDto,
  DeclineLeaseRequestDto,
  SignLeaseRequestDto,
} from './lease-signing.dto.js';
import {
  consentTextForKind,
  isLeaseWithinTwoYears,
  LEASE_SIGN_DECLINE_REASON_MAX,
  LEASE_SIGN_EXPIRY_DAYS,
  LEASE_SIGN_SHORT_LINK_DAYS,
  leaseAddendumCancelledSmsText,
  leaseAddendumLinkSmsText,
  leaseAddendumSignedSmsText,
  leaseSignedSmsText,
  leaseSigningCancelledSmsText,
  leaseSigningLinkSmsText,
  leaseSigningTokenContext,
  leaseSignTarget,
} from './lease-signing.rules.js';
import { applyRenewal } from './renewal-apply.js';
import { isRenewalWithinTwoYears, renewalSummaryParagraph } from './renewal-offers.rules.js';
import { TenanciesService } from './tenancies.service.js';

const OPEN_REQUEST_UNIQUE_IDX = 'signature_requests_tenancy_open_idx';
const CURRENT_SIG_UNIQUE_IDX = 'signatures_current_subject_key';
const DAY_MS = 86_400_000;

@Injectable()
export class LeaseSigningService {
  private readonly logger = new Logger(LeaseSigningService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly tenancies: TenanciesService,
    private readonly uploads: UploadsService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly shortLinks: ShortLinksService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private signUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/l/${token}`;
  }

  private async shortSignUrl(orgId: string, token: string): Promise<string> {
    const full = this.signUrl(token);
    try {
      return await this.shortLinks.shorten(full, {
        kind: 'lease_signing',
        orgId,
        days: LEASE_SIGN_SHORT_LINK_DAYS,
      });
    } catch {
      return full;
    }
  }

  private assertLeasePhoneSettled(
    tenant: { phone: string | null; phoneChangedAt: Date | null },
    now = new Date(),
  ): string {
    const phone = tenant.phone?.trim();
    if (!phone) {
      throw AppError.conflict('The tenant has no phone number on file.', 'TENANT_NO_PHONE');
    }
    const signableFrom = phoneSignableFrom(tenant.phoneChangedAt, now);
    if (signableFrom) {
      throw AppError.conflict(
        `The tenant's phone number was changed in the last ${PHONE_COOLING_OFF_DAYS} days. To protect them, the lease can be signed from ${formatDateOnly(signableFrom)}.`,
        'TENANT_PHONE_RECENTLY_CHANGED',
      );
    }
    return phone;
  }

  private async assertESigningNotPaused(orgId: string, useWithoutOrgScope = false): Promise<void> {
    const org = useWithoutOrgScope
      ? await withoutOrgScope(() =>
          this.prisma.organization.findUniqueOrThrow({
            where: { id: orgId },
            select: { name: true, settings: true },
          }),
        )
      : await this.db.organization.findUniqueOrThrow({
          where: { id: orgId },
          select: { name: true, settings: true },
        });
    if (!readLeaseSettings(org.settings).eSignEnabled) {
      throw AppError.conflict(
        `${org.name} has paused electronic signing. Contact them to continue.`,
        'E_SIGNING_PAUSED',
      );
    }
  }

  private async sendOrgSmsSafely(
    orgId: string,
    type: 'lease_signing' | 'lease_signed' | 'lease_signing_cancelled',
    phone: string,
    text: string,
  ): Promise<boolean> {
    try {
      await this.notifications.sendSms({ kind: 'org', orgId, type }, phone, text);
      return true;
    } catch (err) {
      this.logger.warn({ err, orgId, type }, 'Could not send lease signing SMS');
      return false;
    }
  }

  // ── B. Staff routes ──

  async create(tenancyId: string, dto: CreateSignatureRequestDto) {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { id: true, name: true, kind: true, settings: true },
    });
    if (org.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }

    // 1. E-signing enabled
    if (!readLeaseSettings(org.settings).eSignEnabled) {
      throw AppError.conflict(
        'Electronic lease signing is switched off for this organisation.',
        'E_SIGNING_OFF',
      );
    }

    // 2. Tenancy exists in scope, is OCCUPANCY and current (ACTIVE or NOTICE)
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            userId: true,
            phoneChangedAt: true,
            createdAt: true,
          },
        },
        unit: {
          select: {
            id: true,
            number: true,
            property: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE' && tenancy.status !== 'NOTICE') {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can be sent for signing.',
        'TENANCY_NOT_CURRENT',
      );
    }

    // 3. Two-year rule (date-only strings)
    const startDay = formatDateOnly(tenancy.startDate);
    const leaseEndDay = formatDateOnlyOrNull(tenancy.leaseEndDate);
    if (!isLeaseWithinTwoYears(startDay, leaseEndDay)) {
      throw new AppError(
        422,
        'LEASE_TOO_LONG_FOR_E_SIGN',
        'Leases longer than two years cannot be signed electronically.',
      );
    }

    // 4. Tenant has a settled phone
    const now = new Date();
    const phone = this.assertLeasePhoneSettled(tenancy.tenant, now);

    // 5. Expire any stale open requests first, then check none open
    await this.db.signatureRequest.updateMany({
      where: {
        tenancyId: tenancy.id,
        kind: dto.kind,
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });
    const openExisting = await this.db.signatureRequest.findFirst({
      where: { tenancyId: tenancy.id, kind: dto.kind, status: { in: ['SENT', 'VIEWED'] } },
      select: { id: true },
    });
    if (openExisting) {
      throw AppError.conflict(
        'An open signature request already exists for this tenancy. Cancel it first.',
        'SIGNATURE_REQUEST_OPEN',
      );
    }

    // 6. Block if already e-signed (COMPLETED) or awaiting counter-signature (SIGNED)
    if (dto.kind === 'LEASE' && tenancy.leaseUploadId) {
      const currentIsFinal = await this.db.signatureRequest.findFirst({
        where: { finalUploadId: tenancy.leaseUploadId },
        select: { id: true },
      });
      if (currentIsFinal) {
        throw AppError.conflict(
          'This tenancy already has a completed e-signed lease.',
          'LEASE_ALREADY_E_SIGNED',
        );
      }
    }
    const completedExisting = await this.db.signatureRequest.findFirst({
      where: { tenancyId: tenancy.id, kind: dto.kind, status: 'COMPLETED' },
      select: { id: true },
    });
    if (completedExisting) {
      throw AppError.conflict(
        'This tenancy already has a completed e-signed lease.',
        'LEASE_ALREADY_E_SIGNED',
      );
    }
    const awaitingCountersign = await this.db.signatureRequest.findFirst({
      where: { tenancyId: tenancy.id, kind: dto.kind, status: 'SIGNED' },
      select: { id: true },
    });
    if (awaitingCountersign) {
      throw AppError.conflict(
        'A signed lease is waiting for counter-signature. Counter-sign or cancel it first.',
        'SIGNATURE_REQUEST_AWAITING_COUNTERSIGN',
      );
    }

    // Render and freeze the PDF from slice 1's template resolution
    const pdfInput = await this.tenancies.forLeasePdf(tenancy.id);
    const pdfBytes = await renderLeasePdf(pdfInput);
    const stored = await this.uploads.storeGenerated('LEASE_DOCUMENT', 'application/pdf', pdfBytes);

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, leaseSigningTokenContext(ctx.orgId));
    const expiresAt = new Date(now.getTime() + LEASE_SIGN_EXPIRY_DAYS * DAY_MS);

    let created;
    try {
      created = await this.db.$transaction(async (tx) => {
        await this.uploads.attach(tx, stored.id, 'LEASE_DOCUMENT', 'document');
        const row = await tx.signatureRequest.create({
          data: {
            orgId: ctx.orgId,
            tenancyId: tenancy.id,
            kind: dto.kind,
            status: 'SENT',
            documentUploadId: stored.id,
            documentSha256: stored.sha256,
            tokenHash,
            tokenEnc,
            sentById: ctx.userId,
            sentAt: now,
            expiresAt,
          },
        });
        await this.audit.record(
          {
            action: 'lease_signing.sent',
            entity: 'signature_request',
            entityId: row.id,
            after: {
              tenancyId: tenancy.id,
              kind: row.kind,
              documentSha256: row.documentSha256,
              sentTo: maskPhoneForSignature(phone),
              expiresAt: row.expiresAt,
            },
          },
          tx,
        );
        return row;
      });
    } catch (e) {
      if (violatesUnique(e, OPEN_REQUEST_UNIQUE_IDX)) {
        throw AppError.conflict(
          'An open signature request already exists for this tenancy. Cancel it first.',
          'SIGNATURE_REQUEST_OPEN',
        );
      }
      throw e;
    }

    const shortUrl = await this.shortSignUrl(ctx.orgId, token);
    const smsText = leaseSigningLinkSmsText({
      orgName: org.name,
      unitNumber: tenancy.unit.number,
      propertyName: tenancy.unit.property.name,
      url: shortUrl,
      expiresDay: formatDateOnly(expiresAt),
    });
    const smsSent = await this.sendOrgSmsSafely(ctx.orgId, 'lease_signing', phone, smsText);

    if (tenancy.tenant.userId) {
      try {
        await this.notifications.notifyUser({
          userId: tenancy.tenant.userId,
          orgId: ctx.orgId,
          kind: 'LEASE_SIGNING_REQUEST',
          title: 'You have a lease to sign',
          body: `${org.name} sent your lease for Unit ${tenancy.unit.number} (${tenancy.unit.property.name}). Sign by ${formatDateOnly(expiresAt)}.`,
          actionUrl: `/l/${token}`,
        });
      } catch (err) {
        this.logger.warn({ err, requestId: created.id }, 'Could not notify tenant in-app');
      }
    }

    const sender = await this.prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { id: true, firstName: true, lastName: true },
    });

    return {
      id: created.id,
      tenancyId: created.tenancyId,
      kind: created.kind,
      status: created.status,
      documentSha256: created.documentSha256,
      sentAt: created.sentAt,
      viewedAt: created.viewedAt,
      signedAt: created.signedAt,
      countersignedAt: null,
      countersignedBy: null,
      hasFinal: false,
      declinedAt: created.declinedAt,
      declineReason: created.declineReason,
      cancelledAt: created.cancelledAt,
      expiresAt: created.expiresAt,
      sentBy: sender
        ? { id: sender.id, name: `${sender.firstName} ${sender.lastName}`.trim() }
        : { id: ctx.userId, name: '' },
      sentTo: maskPhoneForSignature(phone),
      signature: null,
      smsSent,
    };
  }

  /**
   * Creates a `RENEWAL` signature request from an accepted renewal offer when e-signing is on.
   * Must be called inside `runWithContext(emptyContext({ orgId, userId: offer.sentById, ... }))`.
   * Uses `isRenewalWithinTwoYears` (from day after current end) instead of slice 2's startDate check.
   */
  async createForRenewalOffer(offer: {
    id: string;
    orgId: string;
    tenancyId: string;
    currentLeaseEndDate: Date;
    newLeaseEndDate: Date;
    newRent: bigint | null;
    effectivePeriod: string | null;
    leaseTemplateId: string | null;
    sentById: string;
  }) {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { id: true, name: true, kind: true, settings: true },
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

    const tenancy = await this.db.tenancy.findUnique({
      where: { id: offer.tenancyId },
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            userId: true,
            phoneChangedAt: true,
            createdAt: true,
          },
        },
        unit: {
          select: {
            id: true,
            number: true,
            property: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE') {
      throw AppError.conflict(
        'Only an active tenancy can accept a renewal offer.',
        'TENANCY_NOT_ACTIVE',
      );
    }

    const currentEndDay = formatDateOnly(offer.currentLeaseEndDate);
    const newEndDay = formatDateOnly(offer.newLeaseEndDate);
    if (!isRenewalWithinTwoYears(currentEndDay, newEndDay)) {
      throw new AppError(
        422,
        'RENEWAL_TOO_LONG',
        'Renewals longer than two years cannot be signed electronically.',
      );
    }

    const now = new Date();
    const phone = this.assertLeasePhoneSettled(tenancy.tenant, now);

    // Expire any stale open RENEWAL requests first, then check none open/awaiting countersign
    await this.db.signatureRequest.updateMany({
      where: {
        tenancyId: tenancy.id,
        kind: 'RENEWAL',
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });
    const openRenewalReq = await this.db.signatureRequest.findFirst({
      where: {
        tenancyId: tenancy.id,
        kind: 'RENEWAL',
        status: { in: ['SENT', 'VIEWED'] },
      },
      select: { id: true },
    });
    if (openRenewalReq) {
      throw AppError.conflict(
        'An open renewal signature request already exists for this tenancy.',
        'SIGNATURE_REQUEST_OPEN',
      );
    }

    const renewalSummary = renewalSummaryParagraph({
      currentLeaseEndDate: currentEndDay,
      newLeaseEndDate: newEndDay,
      newRent: offer.newRent,
      effectivePeriod: offer.effectivePeriod,
    });
    const pdfInput = await this.tenancies.forLeasePdf(tenancy.id, {
      ...(offer.leaseTemplateId ? { previewTemplateId: offer.leaseTemplateId } : {}),
      leaseEndDate: newEndDay,
      ...(offer.newRent !== null ? { rentAmount: offer.newRent } : {}),
      renewalSummary,
    });
    const pdfBytes = await renderLeasePdf(pdfInput);
    const stored = await this.uploads.storeGenerated('LEASE_DOCUMENT', 'application/pdf', pdfBytes);

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, leaseSigningTokenContext(ctx.orgId));
    const expiresAt = new Date(now.getTime() + LEASE_SIGN_EXPIRY_DAYS * DAY_MS);

    let created;
    try {
      created = await this.db.$transaction(async (tx) => {
        const claimed = await tx.renewalOffer.updateMany({
          where: {
            id: offer.id,
            status: { in: ['SENT', 'VIEWED'] },
            expiresAt: { gt: now },
          },
          data: { status: 'SIGNING', acceptedAt: now },
        });
        if (claimed.count === 0) {
          throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
        }

        await this.uploads.attach(tx, stored.id, 'LEASE_DOCUMENT', 'document');
        const row = await tx.signatureRequest.create({
          data: {
            orgId: ctx.orgId,
            tenancyId: tenancy.id,
            kind: 'RENEWAL',
            renewalOfferId: offer.id,
            status: 'SENT',
            documentUploadId: stored.id,
            documentSha256: stored.sha256,
            tokenHash,
            tokenEnc,
            sentById: offer.sentById,
            sentAt: now,
            expiresAt,
          },
        });
        await this.audit.record(
          {
            action: 'lease_signing.sent',
            entity: 'signature_request',
            entityId: row.id,
            orgId: ctx.orgId,
            actorId: null,
            after: {
              tenancyId: tenancy.id,
              kind: row.kind,
              renewalOfferId: offer.id,
              documentSha256: row.documentSha256,
              sentTo: maskPhoneForSignature(phone),
              expiresAt: row.expiresAt,
            },
          },
          tx,
        );
        return row;
      });
    } catch (e) {
      if (violatesUnique(e, OPEN_REQUEST_UNIQUE_IDX)) {
        throw AppError.conflict(
          'An open renewal signature request already exists for this tenancy.',
          'SIGNATURE_REQUEST_OPEN',
        );
      }
      throw e;
    }

    const shortUrl = await this.shortSignUrl(ctx.orgId, token);
    const smsText = leaseSigningLinkSmsText({
      orgName: org.name,
      unitNumber: tenancy.unit.number,
      propertyName: tenancy.unit.property.name,
      url: shortUrl,
      expiresDay: formatDateOnly(expiresAt),
    });
    const smsSent = await this.sendOrgSmsSafely(ctx.orgId, 'lease_signing', phone, smsText);

    if (tenancy.tenant.userId) {
      try {
        await this.notifications.notifyUser({
          userId: tenancy.tenant.userId,
          orgId: ctx.orgId,
          kind: 'LEASE_SIGNING_REQUEST',
          title: 'Sign your lease renewal',
          body: `${org.name} prepared your lease renewal for Unit ${tenancy.unit.number} (${tenancy.unit.property.name}). Sign by ${formatDateOnly(expiresAt)}.`,
          actionUrl: `/l/${token}`,
        });
      } catch (err) {
        this.logger.warn({ err, requestId: created.id }, 'Could not notify tenant in-app');
      }
    }

    return {
      requestId: created.id,
      token,
      signPath: `/l/${token}`,
      smsSent,
    };
  }

  /**
   * Creates and sends an `ADDENDUM` signature request + `LeaseAddendum` row in one step.
   * Performs the org, e-signing, tenancy, phone and per-kind in-flight checks once, then delegates
   * to `storeAddendumAndSend` (private send-tail helper used by addenda only).
   */
  async createForAddendum(
    tenancyId: string,
    opts: {
      validateAndRender: (args: {
        tenancy: { id: string; leaseEndDate: Date | null };
        now: Date;
      }) => Promise<{
        title: string;
        clauses: string[];
        effectiveDate: string | null;
        pdfBytes: Buffer;
      }>;
    },
  ) {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { id: true, name: true, kind: true, settings: true },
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
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            userId: true,
            phoneChangedAt: true,
          },
        },
        unit: {
          select: {
            number: true,
            property: { select: { name: true } },
          },
        },
      },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status !== 'ACTIVE' && tenancy.status !== 'NOTICE') {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can have a lease addendum.',
        'TENANCY_NOT_CURRENT',
      );
    }

    const now = new Date();
    const phone = this.assertLeasePhoneSettled(tenancy.tenant, now);

    // Validate title, clauses, effectiveDate and render the PDF (same function as preview)
    const rendered = await opts.validateAndRender({ tenancy, now });

    // Expire stale open ADDENDUM requests, then block if one is open or awaiting counter-signature.
    // Completed addenda never block the next one (Decision 4).
    await this.db.signatureRequest.updateMany({
      where: {
        tenancyId: tenancy.id,
        kind: 'ADDENDUM',
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });
    const openAddendum = await this.db.signatureRequest.findFirst({
      where: {
        tenancyId: tenancy.id,
        kind: 'ADDENDUM',
        status: { in: ['SENT', 'VIEWED'] },
      },
      select: { id: true },
    });
    if (openAddendum) {
      throw AppError.conflict(
        'An open addendum signature request already exists for this tenancy. Cancel it first.',
        'SIGNATURE_REQUEST_OPEN',
      );
    }
    const awaitingAddendum = await this.db.signatureRequest.findFirst({
      where: {
        tenancyId: tenancy.id,
        kind: 'ADDENDUM',
        status: 'SIGNED',
      },
      select: { id: true },
    });
    if (awaitingAddendum) {
      throw AppError.conflict(
        'A signed addendum is waiting for counter-signature. Counter-sign or cancel it first.',
        'SIGNATURE_REQUEST_AWAITING_COUNTERSIGN',
      );
    }

    return this.storeAddendumAndSend({
      org,
      tenancy,
      phone,
      now,
      userId: ctx.userId,
      ...rendered,
    });
  }

  /** Private send tail used by addenda only (store PDF, token, tx, SMS, in-app notice). */
  private async storeAddendumAndSend(args: {
    org: { id: string; name: string };
    tenancy: {
      id: string;
      tenant: { id: string; userId: string | null };
      unit: { number: string; property: { name: string } };
    };
    phone: string;
    now: Date;
    userId: string;
    title: string;
    clauses: string[];
    effectiveDate: string | null;
    pdfBytes: Buffer;
  }) {
    const { org, tenancy, phone, now, userId, title, clauses, effectiveDate, pdfBytes } = args;
    const stored = await this.uploads.storeGenerated('LEASE_DOCUMENT', 'application/pdf', pdfBytes);

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, leaseSigningTokenContext(org.id));
    const expiresAt = new Date(now.getTime() + LEASE_SIGN_EXPIRY_DAYS * DAY_MS);

    let result;
    try {
      result = await this.db.$transaction(async (tx) => {
        await this.uploads.attach(tx, stored.id, 'LEASE_DOCUMENT', 'document');
        const addendum = await tx.leaseAddendum.create({
          data: {
            orgId: org.id,
            tenancyId: tenancy.id,
            title,
            clauses,
            effectiveDate: effectiveDate ? parseDateOnly(effectiveDate) : null,
            createdById: userId,
          },
        });
        const request = await tx.signatureRequest.create({
          data: {
            orgId: org.id,
            tenancyId: tenancy.id,
            kind: 'ADDENDUM',
            addendumId: addendum.id,
            status: 'SENT',
            documentUploadId: stored.id,
            documentSha256: stored.sha256,
            tokenHash,
            tokenEnc,
            sentById: userId,
            sentAt: now,
            expiresAt,
          },
        });
        await this.audit.record(
          {
            action: 'lease_addendum.created',
            entity: 'lease_addendum',
            entityId: addendum.id,
            after: {
              tenancyId: tenancy.id,
              title,
              effectiveDate,
              clauseCount: clauses.length,
              signatureRequestId: request.id,
            },
          },
          tx,
        );
        await this.audit.record(
          {
            action: 'lease_signing.sent',
            entity: 'signature_request',
            entityId: request.id,
            after: {
              tenancyId: tenancy.id,
              kind: request.kind,
              addendumId: addendum.id,
              title,
              documentSha256: request.documentSha256,
              sentTo: maskPhoneForSignature(phone),
              expiresAt: request.expiresAt,
            },
          },
          tx,
        );
        return { addendum, request };
      });
    } catch (e) {
      if (violatesUnique(e, OPEN_REQUEST_UNIQUE_IDX)) {
        throw AppError.conflict(
          'An open addendum signature request already exists for this tenancy. Cancel it first.',
          'SIGNATURE_REQUEST_OPEN',
        );
      }
      throw e;
    }

    const shortUrl = await this.shortSignUrl(org.id, token);
    const smsText = leaseAddendumLinkSmsText({
      orgName: org.name,
      unitNumber: tenancy.unit.number,
      propertyName: tenancy.unit.property.name,
      title,
      url: shortUrl,
      expiresDay: formatDateOnly(expiresAt),
    });
    const smsSent = await this.sendOrgSmsSafely(org.id, 'lease_signing', phone, smsText);

    if (tenancy.tenant.userId) {
      try {
        await this.notifications.notifyUser({
          userId: tenancy.tenant.userId,
          orgId: org.id,
          kind: 'LEASE_SIGNING_REQUEST',
          title: 'You have a lease addendum to sign',
          body: `${org.name} sent an addendum to your lease for Unit ${tenancy.unit.number} (${tenancy.unit.property.name}): "${title}". Sign by ${formatDateOnly(expiresAt)}.`,
          actionUrl: `/l/${token}`,
        });
      } catch (err) {
        this.logger.warn(
          { err, requestId: result.request.id },
          'Could not notify tenant in-app of addendum',
        );
      }
    }

    const sender = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, firstName: true, lastName: true },
    });

    return {
      id: result.addendum.id,
      tenancyId: tenancy.id,
      mode: 'E_SIGN' as const,
      title: result.addendum.title,
      clauses,
      effectiveDate,
      createdBy: sender
        ? { id: sender.id, name: `${sender.firstName} ${sender.lastName}`.trim() }
        : { id: userId, name: '' },
      createdAt: result.addendum.createdAt,
      hasDocument: false,
      hasSignedCopy: false,
      signedUploadedAt: null,
      signedUploadedBy: null,
      withdrawnAt: null,
      withdrawnBy: null,
      request: {
        id: result.request.id,
        status: result.request.status,
        sentAt: result.request.sentAt,
        viewedAt: null,
        signedAt: null,
        countersignedAt: null,
        countersignedBy: null,
        declinedAt: null,
        declineReason: null,
        cancelledAt: null,
        expiresAt: result.request.expiresAt,
        hasFinal: false,
        signature: null,
      },
      smsSent,
    };
  }

  async listForTenancy(tenancyId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: { select: { phone: true } },
        unit: {
          select: {
            property: { select: { landlord: { select: { name: true } } } },
          },
        },
      },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const now = new Date();
    // Lazily expire any stale open requests on this tenancy
    await this.db.signatureRequest.updateMany({
      where: {
        tenancyId: tenancy.id,
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    const rows = await this.db.signatureRequest.findMany({
      where: { tenancyId: tenancy.id, kind: { not: 'ADDENDUM' } },
      orderBy: [{ createdAt: 'desc' }],
    });
    if (rows.length === 0) return [];

    const userIds = [
      ...new Set(
        rows.flatMap((r) =>
          r.countersignedById ? [r.sentById, r.countersignedById] : [r.sentById],
        ),
      ),
    ];
    const [users, sigs] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.db.signature.findMany({
        where: {
          subjectType: 'LEASE',
          subjectId: { in: rows.map((r) => r.id) },
          supersededAt: null,
        },
        select: { subjectId: true, typedName: true, sentTo: true, signedAt: true },
      }),
    ]);

    const userMap = new Map(
      users.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }]),
    );
    const sigMap = new Map(sigs.map((s) => [s.subjectId, s]));
    const fallbackSentTo = tenancy.tenant.phone ? maskPhoneForSignature(tenancy.tenant.phone) : '';
    const landlordName = tenancy.unit.property.landlord?.name ?? null;

    return rows.map((r) => {
      const sig = sigMap.get(r.id);
      return {
        id: r.id,
        tenancyId: r.tenancyId,
        kind: r.kind,
        status: r.status,
        documentSha256: r.documentSha256,
        sentAt: r.sentAt,
        viewedAt: r.viewedAt,
        signedAt: r.signedAt,
        countersignedAt: r.countersignedAt,
        countersignedBy: r.countersignedById
          ? (userMap.get(r.countersignedById) ?? { id: r.countersignedById, name: '' })
          : null,
        hasFinal: Boolean(r.finalUploadId),
        landlordName,
        declinedAt: r.declinedAt,
        declineReason: r.declineReason,
        cancelledAt: r.cancelledAt,
        expiresAt: r.expiresAt,
        sentBy: userMap.get(r.sentById) ?? { id: r.sentById, name: '' },
        sentTo: sig?.sentTo ?? fallbackSentTo,
        signature: sig ? { typedName: sig.typedName, signedAt: sig.signedAt } : null,
      };
    });
  }

  async staffPdf(tenancyId: string, requestId: string) {
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      select: { id: true, orgId: true, documentUploadId: true },
    });
    if (!req) throw AppError.notFound('Signature request');
    return this.uploads.signatureRequestPdfContent(req.orgId, req.documentUploadId);
  }

  async staffFinalPdf(tenancyId: string, requestId: string) {
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      select: { id: true, orgId: true, status: true, finalUploadId: true },
    });
    if (!req || req.status !== 'COMPLETED' || !req.finalUploadId) {
      throw AppError.notFound('Signed lease document');
    }
    return this.uploads.signatureRequestPdfContent(req.orgId, req.finalUploadId);
  }

  async resend(tenancyId: string, requestId: string) {
    const ctx = orgContext();
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      include: {
        addendum: { select: { title: true } },
        tenancy: {
          include: {
            tenant: { select: { id: true, phone: true, phoneChangedAt: true } },
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
        },
      },
    });
    if (!req) throw AppError.notFound('Signature request');

    const now = new Date();
    if ((req.status === 'SENT' || req.status === 'VIEWED') && req.expiresAt <= now) {
      await this.db.signatureRequest.updateMany({
        where: { id: req.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
        data: { status: 'EXPIRED' },
      });
      throw AppError.conflict('This signature request has expired.', 'SIGNATURE_REQUEST_EXPIRED');
    }
    if (req.status !== 'SENT' && req.status !== 'VIEWED') {
      throw AppError.conflict(
        'Only an open signature request can be resent.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }

    await this.assertESigningNotPaused(ctx.orgId);

    await this.rateLimit.hit({
      key: `lease-sign:resend:${req.id}`,
      limit: 3,
      windowSeconds: 3600,
    });

    const phone = this.assertLeasePhoneSettled(req.tenancy.tenant, now);
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { name: true },
    });

    const token = this.cipher.decrypt(req.tokenEnc, leaseSigningTokenContext(ctx.orgId));
    const shortUrl = await this.shortSignUrl(ctx.orgId, token);
    const smsText =
      req.kind === 'ADDENDUM'
        ? leaseAddendumLinkSmsText({
            orgName: org.name,
            unitNumber: req.tenancy.unit.number,
            propertyName: req.tenancy.unit.property.name,
            title: req.addendum?.title ?? 'Lease Addendum',
            url: shortUrl,
            expiresDay: formatDateOnly(req.expiresAt),
          })
        : leaseSigningLinkSmsText({
            orgName: org.name,
            unitNumber: req.tenancy.unit.number,
            propertyName: req.tenancy.unit.property.name,
            url: shortUrl,
            expiresDay: formatDateOnly(req.expiresAt),
          });
    const smsSent = await this.sendOrgSmsSafely(ctx.orgId, 'lease_signing', phone, smsText);

    await this.audit.record({
      action: 'lease_signing.resent',
      entity: 'signature_request',
      entityId: req.id,
      after: { tenancyId: req.tenancyId, smsSent, sentTo: maskPhoneForSignature(phone) },
    });

    return { id: req.id, smsSent };
  }

  async cancel(tenancyId: string, requestId: string) {
    const ctx = orgContext();
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      include: {
        addendum: { select: { title: true } },
        tenancy: {
          include: {
            tenant: { select: { id: true, phone: true, userId: true } },
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
        },
      },
    });
    if (!req) throw AppError.notFound('Signature request');

    const now = new Date();
    const { count } = await this.db.signatureRequest.updateMany({
      where: {
        id: req.id,
        OR: [{ status: { in: ['SENT', 'VIEWED'] }, expiresAt: { gt: now } }, { status: 'SIGNED' }],
      },
      data: {
        status: 'CANCELLED',
        cancelledAt: now,
        cancelledById: ctx.userId,
      },
    });
    if (count === 0) {
      await this.db.signatureRequest.updateMany({
        where: { id: req.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
        data: { status: 'EXPIRED' },
      });
      throw AppError.conflict(
        'Only an open or awaiting counter-signature request can be cancelled.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }

    // Re-read after the update so we know whether the tenant had signed even in a sign-then-cancel race
    const updated = await this.db.signatureRequest.findUnique({
      where: { id: req.id },
      select: { signedAt: true },
    });
    const wasSigned = Boolean(updated?.signedAt);

    await this.audit.record({
      action: 'lease_signing.cancelled',
      entity: 'signature_request',
      entityId: req.id,
      before: { status: wasSigned ? 'SIGNED' : req.status },
      after: { status: 'CANCELLED', cancelledAt: now, wasSigned },
    });

    if (wasSigned) {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { name: true },
      });
      const isAddendum = req.kind === 'ADDENDUM';
      const addendumTitle = req.addendum?.title ?? 'Lease Addendum';
      const phone = req.tenancy.tenant.phone?.trim();
      if (phone) {
        await this.sendOrgSmsSafely(
          ctx.orgId,
          'lease_signing_cancelled',
          phone,
          isAddendum
            ? leaseAddendumCancelledSmsText({
                orgName: org.name,
                unitNumber: req.tenancy.unit.number,
                title: addendumTitle,
              })
            : leaseSigningCancelledSmsText({
                orgName: org.name,
                unitNumber: req.tenancy.unit.number,
              }),
        );
      }
      if (req.tenancy.tenant.userId) {
        try {
          await this.notifications.notifyUser({
            userId: req.tenancy.tenant.userId,
            orgId: ctx.orgId,
            kind: 'LEASE_SIGNING_CANCELLED',
            title: isAddendum ? 'Signed addendum cancelled' : 'Signed lease cancelled',
            body: isAddendum
              ? `${org.name} cancelled the addendum "${addendumTitle}" you signed for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}). Contact them for details.`
              : `${org.name} cancelled the lease you signed for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}). Contact them for details.`,
            actionUrl: '/tenant',
          });
        } catch (err) {
          this.logger.warn({ err, requestId: req.id }, 'Could not notify tenant of cancellation');
        }
      }
    }

    return { id: req.id, status: 'CANCELLED' as const, cancelledAt: now };
  }

  async countersign(tenancyId: string, requestId: string, dto: CountersignLeaseRequestDto) {
    const ctx = orgContext();

    // 1. Request belongs to tenancy, in scope (404 otherwise)
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      include: {
        addendum: { select: { title: true } },
        tenancy: {
          include: {
            tenant: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                phone: true,
                userId: true,
              },
            },
            unit: {
              select: {
                number: true,
                property: {
                  select: {
                    name: true,
                    landlord: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!req) throw AppError.notFound('Signature request');

    // 2. Step-up code confirmed (403 STEP_UP_REQUIRED)
    requireStepUp();

    // 3. Status must be SIGNED (409 SIGNATURE_REQUEST_NOT_SIGNED)
    if (req.status !== 'SIGNED') {
      throw AppError.conflict(
        'Only a lease signed by the tenant can be counter-signed.',
        'SIGNATURE_REQUEST_NOT_SIGNED',
      );
    }

    // 4. Tenancy is current (ACTIVE or NOTICE, OCCUPANCY)
    if (
      req.tenancy.kind !== 'OCCUPANCY' ||
      (req.tenancy.status !== 'ACTIVE' && req.tenancy.status !== 'NOTICE')
    ) {
      throw AppError.conflict(
        'Only an active or on-notice tenancy can be counter-signed.',
        'TENANCY_NOT_CURRENT',
      );
    }

    // 4b. E-signing not paused (after step-up, status, and tenancy-current checks)
    await this.assertESigningNotPaused(ctx.orgId);

    // 5. Consent and typed name (422)
    if (dto.consent !== true) {
      throw AppError.fieldInvalid('consent', 'Tick the consent box before counter-signing.');
    }
    const typedName = dto.typedName.trim();
    if (typedName.length < 2 || typedName.length > 100) {
      throw AppError.fieldInvalid('typedName', 'Enter your full name (2–100 characters).');
    }

    // 6. Optional drawn signature (422)
    let countersignDrawingPng: Buffer | null = null;
    let countersignDrawingEnc: Uint8Array<ArrayBuffer> | null = null;
    if (dto.drawnSignature !== undefined && dto.drawnSignature !== '') {
      const rawSig = dto.drawnSignature.trim().replace(/^data:image\/png;base64,/, '');
      const decoded = decodeSignaturePng(rawSig);
      if ('error' in decoded) {
        throw AppError.fieldInvalid('drawnSignature', decoded.error);
      }
      const normalized = await normalizeSignaturePng(decoded);
      if (!normalized) {
        throw AppError.fieldInvalid(
          'drawnSignature',
          `Must be a PNG image of at most ${MAX_SIGNATURE_WIDTH}×${MAX_SIGNATURE_HEIGHT} pixels.`,
        );
      }
      countersignDrawingPng = normalized;
      countersignDrawingEnc = this.cipher.encrypt(
        normalized.toString('base64'),
        signatureDrawingContext(ctx.orgId),
      );
    }

    const countersignedAt = new Date();
    const reqCtx = currentContext();
    const ip = reqCtx?.ip ?? null;
    const userAgent = reqCtx?.userAgent ?? null;

    // Load frozen PDF, tenant Signature, resend audit entries, org & users
    const [frozenFile, tenantSig, resendAudits, org] = await Promise.all([
      this.uploads.signatureRequestPdfContent(req.orgId, req.documentUploadId),
      this.db.signature.findFirst({
        where: { subjectType: 'LEASE', subjectId: req.id, supersededAt: null },
      }),
      this.db.auditLog.findMany({
        where: {
          entity: 'signature_request',
          entityId: req.id,
          action: 'lease_signing.resent',
        },
        select: { createdAt: true, actorId: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { name: true },
      }),
    ]);

    if (!tenantSig) {
      throw AppError.conflict(
        'The tenant signature record could not be found.',
        'SIGNATURE_REQUEST_NOT_SIGNED',
      );
    }

    const actorIds = [
      ...new Set(
        [req.sentById, ctx.userId, ...resendAudits.map((a) => a.actorId)].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    const actors = await this.prisma.user.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, firstName: true, lastName: true },
    });
    const actorName = (id: string | null) => {
      if (!id) return null;
      const u = actors.find((a) => a.id === id);
      return u ? `${u.firstName} ${u.lastName}`.trim() : null;
    };
    const staffFullName = actorName(ctx.userId) || typedName;
    const sentByName = actorName(req.sentById) || 'Staff';

    const tenantDrawingPng = tenantSig.drawnSignatureEnc
      ? Buffer.from(
          this.cipher.decrypt(tenantSig.drawnSignatureEnc, signatureDrawingContext(req.orgId)),
          'base64',
        )
      : null;

    const isAddendum = req.kind === 'ADDENDUM';
    const addendumTitle = isAddendum ? (req.addendum?.title ?? null) : null;

    let finalPdfBytes: Buffer;
    try {
      finalPdfBytes = await buildFinalLeasePdf({
        requestId: req.id,
        frozenPdfBytes: frozenFile.data,
        documentSha256: req.documentSha256,
        documentLabel: isAddendum ? 'Lease Addendum' : 'Lease',
        addendumTitle,
        organizationName: org.name,
        landlordName: req.tenancy.unit.property.landlord?.name ?? null,
        propertyName: req.tenancy.unit.property.name,
        unitNumber: req.tenancy.unit.number,
        sentAt: req.sentAt,
        sentByName,
        viewedAt: req.viewedAt,
        resends: resendAudits.map((a) => ({ at: a.createdAt, byName: actorName(a.actorId) })),
        consentText: consentTextForKind(req.kind),
        tenantSignature: {
          typedName: tenantSig.typedName,
          sentTo: tenantSig.sentTo,
          signedAt: tenantSig.signedAt,
          phoneOnFileSince: tenantSig.phoneOnFileSince,
          ip: tenantSig.ip,
          userAgent: tenantSig.userAgent,
          drawnSignaturePng: tenantDrawingPng,
        },
        countersign: {
          typedName,
          staffFullName,
          signedAt: countersignedAt,
          ip,
          userAgent,
          drawnSignaturePng: countersignDrawingPng,
        },
      });
    } catch (err) {
      if (err instanceof FrozenLeaseHashMismatchError) {
        this.logger.error(
          { err, requestId: req.id },
          'Frozen lease PDF hash mismatch during counter-signing',
        );
        throw new AppError(
          500,
          'LEASE_INTEGRITY_ERROR',
          'Could not verify the signed lease document.',
        );
      }
      throw err;
    }

    const stored = await this.uploads.storeGenerated(
      'LEASE_DOCUMENT',
      'application/pdf',
      finalPdfBytes,
    );

    await this.db.$transaction(async (tx) => {
      const claimed = await tx.signatureRequest.updateMany({
        where: { id: req.id, status: 'SIGNED' },
        data: {
          status: 'COMPLETED',
          countersignedAt,
          countersignedById: ctx.userId,
          countersignTypedName: typedName,
          countersignDrawingEnc,
          countersignIp: ip,
          countersignUserAgent: userAgent,
          finalUploadId: stored.id,
          finalSha256: stored.sha256,
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict(
          'This lease is no longer awaiting counter-signature.',
          'SIGNATURE_REQUEST_NOT_SIGNED',
        );
      }

      await this.uploads.attach(tx, stored.id, 'LEASE_DOCUMENT', 'finalDocument');

      if (isAddendum) {
        // Decision 3 & Plan review change 5: addenda never touch tenancy.leaseUploadId,
        // never unattach anything, never run applyRenewal, and omit leaseUploadId from audit.
        await this.audit.record(
          {
            action: 'lease_signing.countersigned',
            entity: 'signature_request',
            entityId: req.id,
            after: {
              tenancyId: req.tenancyId,
              kind: 'ADDENDUM',
              addendumId: req.addendumId,
              finalUploadId: stored.id,
              finalSha256: stored.sha256,
              countersignedById: ctx.userId,
              countersignTypedName: typedName,
              countersignedAt,
            },
          },
          tx,
        );
      } else {
        const curTenancy = await tx.tenancy.findUniqueOrThrow({
          where: { id: req.tenancyId },
          select: { leaseUploadId: true },
        });
        const updatedTenancy = await tx.tenancy.updateMany({
          where: { id: req.tenancyId, leaseUploadId: curTenancy.leaseUploadId },
          data: { leaseUploadId: stored.id },
        });
        if (updatedTenancy.count === 0) {
          throw AppError.conflict(
            'The tenancy lease document changed while counter-signing. Try again.',
            'TENANCY_CHANGED',
          );
        }
        if (curTenancy.leaseUploadId && curTenancy.leaseUploadId !== stored.id) {
          // Decision 6: never unattach an earlier e-signed final lease so its bytes survive cleanup
          const isEarlierFinal = await tx.signatureRequest.findFirst({
            where: { finalUploadId: curTenancy.leaseUploadId },
            select: { id: true },
          });
          if (!isEarlierFinal) {
            await tx.upload.updateMany({
              where: { id: curTenancy.leaseUploadId },
              data: { attachedAt: null },
            });
          }
        }

        if (req.kind === 'RENEWAL' && req.renewalOfferId) {
          const offer = await tx.renewalOffer.findUnique({
            where: { id: req.renewalOfferId },
          });
          if (!offer || offer.status !== 'SIGNING') {
            throw AppError.conflict(
              'The linked renewal offer is no longer awaiting signing.',
              'RENEWAL_OFFER_CLOSED',
            );
          }
          await applyRenewal(tx, offer, this.audit, countersignedAt);
        }

        await this.audit.record(
          {
            action: 'lease_signing.countersigned',
            entity: 'signature_request',
            entityId: req.id,
            before: { leaseUploadId: curTenancy.leaseUploadId },
            after: {
              tenancyId: req.tenancyId,
              leaseUploadId: stored.id,
              finalUploadId: stored.id,
              finalSha256: stored.sha256,
              countersignedById: ctx.userId,
              countersignTypedName: typedName,
              countersignedAt,
            },
          },
          tx,
        );
      }
    });

    const token = this.cipher.decrypt(req.tokenEnc, leaseSigningTokenContext(ctx.orgId));
    const shortUrl = await this.shortSignUrl(ctx.orgId, token);
    const phone = req.tenancy.tenant.phone?.trim();
    const smsSent = phone
      ? await this.sendOrgSmsSafely(
          ctx.orgId,
          'lease_signed',
          phone,
          isAddendum
            ? leaseAddendumSignedSmsText({
                orgName: org.name,
                unitNumber: req.tenancy.unit.number,
                title: addendumTitle ?? 'Lease Addendum',
                url: shortUrl,
              })
            : leaseSignedSmsText({
                orgName: org.name,
                unitNumber: req.tenancy.unit.number,
                url: shortUrl,
              }),
        )
      : false;

    if (req.tenancy.tenant.userId) {
      try {
        await this.notifications.notifyUser({
          userId: req.tenancy.tenant.userId,
          orgId: ctx.orgId,
          kind: 'LEASE_SIGNED_FINAL',
          title: isAddendum
            ? 'Your lease addendum is signed by both sides'
            : 'Your lease is signed by both sides',
          body: isAddendum
            ? `${org.name} counter-signed the addendum "${addendumTitle ?? 'Lease Addendum'}" for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}). You can now download the final signed copy.`
            : `${org.name} counter-signed your lease for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}). You can now download the final signed copy.`,
          actionUrl: `/l/${token}`,
        });
      } catch (err) {
        this.logger.warn({ err, requestId: req.id }, 'Could not notify tenant of final lease');
      }
    }

    return {
      id: req.id,
      status: 'COMPLETED' as const,
      countersignedAt,
      countersignedBy: { id: ctx.userId, name: staffFullName },
      finalUploadId: stored.id,
      finalSha256: stored.sha256,
      hasFinal: true,
      smsSent,
    };
  }

  // ── C. Public tenant link routes (no sign-in) ──

  private async lookupByToken(token: string) {
    const clean = token?.trim() ?? '';
    const hash = sha256(clean);
    const ipKey = rateKeyFor(currentContext()?.ip ?? 'unknown');

    await this.rateLimit.hit(
      { key: `lease-sign-link:ip:${ipKey}`, limit: 120, windowSeconds: 900 },
      { key: `lease-sign-link:token:${hash}`, limit: 60, windowSeconds: 900 },
    );

    if (clean.length < 16 || clean.length > 128) {
      throw AppError.notFound('Signature request');
    }

    const publicInclude = {
      addendum: { select: { title: true } },
      tenancy: {
        include: {
          tenant: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              phone: true,
              userId: true,
              phoneChangedAt: true,
              createdAt: true,
            },
          },
          unit: {
            select: {
              number: true,
              property: { select: { name: true } },
            },
          },
        },
      },
    };

    return withoutOrgScope(async () => {
      const req = await this.prisma.signatureRequest.findUnique({
        where: { tokenHash: hash },
        include: publicInclude,
      });
      if (!req) throw AppError.notFound('Signature request');

      const now = new Date();
      if ((req.status === 'SENT' || req.status === 'VIEWED') && req.expiresAt <= now) {
        await this.prisma.signatureRequest.updateMany({
          where: { id: req.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
          data: { status: 'EXPIRED' },
        });
        return this.prisma.signatureRequest.findUniqueOrThrow({
          where: { id: req.id },
          include: publicInclude,
        });
      }
      return req;
    });
  }

  async getPublic(token: string) {
    let req = await this.lookupByToken(token);
    const now = new Date();

    if (req.status === 'SENT' && req.expiresAt > now) {
      const marked = await withoutOrgScope(() =>
        this.prisma.signatureRequest.updateMany({
          where: { id: req.id, status: 'SENT', expiresAt: { gt: now } },
          data: { status: 'VIEWED', viewedAt: now },
        }),
      );
      if (marked.count > 0) {
        await this.audit.record({
          action: 'lease_signing.viewed',
          entity: 'signature_request',
          entityId: req.id,
          orgId: req.orgId,
          actorId: null,
          after: { viewedAt: now },
        });
      }
      req = await withoutOrgScope(() =>
        this.prisma.signatureRequest.findUniqueOrThrow({
          where: { id: req.id },
          include: {
            addendum: { select: { title: true } },
            tenancy: {
              include: {
                tenant: {
                  select: {
                    id: true,
                    firstName: true,
                    lastName: true,
                    phone: true,
                    userId: true,
                    phoneChangedAt: true,
                    createdAt: true,
                  },
                },
                unit: {
                  select: {
                    number: true,
                    property: { select: { name: true } },
                  },
                },
              },
            },
          },
        }),
      );
    }

    const org = await withoutOrgScope(() =>
      this.prisma.organization.findUniqueOrThrow({
        where: { id: req.orgId },
        select: { name: true, settings: true },
      }),
    );
    const eSignEnabled = readLeaseSettings(org.settings).eSignEnabled;
    const paused =
      !eSignEnabled &&
      (req.status === 'SENT' || req.status === 'VIEWED' || req.status === 'SIGNED');

    return {
      id: req.id,
      kind: req.kind,
      title: req.kind === 'ADDENDUM' ? (req.addendum?.title ?? null) : null,
      organizationName: org.name,
      propertyName: req.tenancy.unit.property.name,
      unitNumber: req.tenancy.unit.number,
      tenantFirstName: req.tenancy.tenant.firstName,
      status: req.status,
      paused,
      expiresAt: req.expiresAt,
      countersignedAt: req.countersignedAt,
      hasFinal: req.status === 'COMPLETED' && Boolean(req.finalUploadId),
      maskedPhone: req.tenancy.tenant.phone ? maskPhoneForSignature(req.tenancy.tenant.phone) : '',
      documentSha256: req.documentSha256,
      consentText: consentTextForKind(req.kind),
    };
  }

  async publicPdf(token: string) {
    const req = await this.lookupByToken(token);
    if (req.status === 'CANCELLED') {
      throw AppError.notFound('Document');
    }
    return this.uploads.signatureRequestPdfContent(req.orgId, req.documentUploadId);
  }

  async publicFinalPdf(token: string) {
    const req = await this.lookupByToken(token);
    if (req.status !== 'COMPLETED' || !req.finalUploadId) {
      throw AppError.notFound('Signed lease document');
    }
    return this.uploads.signatureRequestPdfContent(req.orgId, req.finalUploadId);
  }

  async sendPublicCode(token: string) {
    const req = await this.lookupByToken(token);
    const now = new Date();
    if (req.status !== 'SENT' && req.status !== 'VIEWED') {
      throw AppError.conflict(
        'This signature request is no longer open.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }
    await this.assertESigningNotPaused(req.orgId, true);
    if (
      req.tenancy.kind !== 'OCCUPANCY' ||
      (req.tenancy.status !== 'ACTIVE' && req.tenancy.status !== 'NOTICE')
    ) {
      throw AppError.conflict(
        'This tenancy is no longer active and cannot be signed.',
        'TENANCY_NOT_CURRENT',
      );
    }
    const phone = this.assertLeasePhoneSettled(req.tenancy.tenant, now);

    const ipKey = rateKeyFor(currentContext()?.ip ?? 'unknown');
    await this.rateLimit.hit(
      { key: `lease-sign:code:req:${req.id}`, limit: 5, windowSeconds: 600 },
      { key: `lease-sign:code:ip:${ipKey}`, limit: 10, windowSeconds: 3600 },
    );

    const expiresInMinutes = OTP_TTL_MINUTES.LEASE_SIGN;
    const code = await this.otp.issue(
      leaseSignTarget(phone, req.id),
      'LEASE_SIGN',
      req.tenancy.tenant.userId,
    );
    await this.notifications.sendLeaseSignCode(
      phone,
      req.tenancy.unit.number,
      code,
      expiresInMinutes,
    );

    return {
      sentTo: maskPhoneForSignature(phone),
      expiresInMinutes,
    };
  }

  async signPublic(token: string, dto: SignLeaseRequestDto) {
    const req = await this.lookupByToken(token);
    const now = new Date();

    // 1. Open & not expired
    if (req.status !== 'SENT' && req.status !== 'VIEWED') {
      throw AppError.conflict(
        'This signature request is no longer open.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }
    // 1b. E-signing not paused (before checking or consuming any code)
    await this.assertESigningNotPaused(req.orgId, true);
    // 2. Tenancy still current
    if (
      req.tenancy.kind !== 'OCCUPANCY' ||
      (req.tenancy.status !== 'ACTIVE' && req.tenancy.status !== 'NOTICE')
    ) {
      throw AppError.conflict(
        'This tenancy is no longer active and cannot be signed.',
        'TENANCY_NOT_CURRENT',
      );
    }
    // 3. Phone settled
    const phone = this.assertLeasePhoneSettled(req.tenancy.tenant, now);

    // 4. Document hash matches frozen PDF
    if (dto.documentSha256 !== req.documentSha256) {
      throw AppError.conflict(
        'The lease document does not match what you reviewed. Reload the page and try again.',
        'LEASE_CHANGED',
      );
    }
    // 5. Consent
    if (dto.consent !== true) {
      throw AppError.fieldInvalid('consent', 'Tick the consent box before signing.');
    }
    // 6. Typed name
    const typedName = dto.typedName.trim();
    if (typedName.length < 2 || typedName.length > 100) {
      throw AppError.fieldInvalid('typedName', 'Enter your full name (2–100 characters).');
    }
    // 7. Optional drawn signature
    let drawnSignatureEnc: Uint8Array<ArrayBuffer> | null = null;
    if (dto.drawnSignature !== undefined && dto.drawnSignature !== '') {
      const rawSig = dto.drawnSignature.trim().replace(/^data:image\/png;base64,/, '');
      const decoded = decodeSignaturePng(rawSig);
      if ('error' in decoded) {
        throw AppError.fieldInvalid('drawnSignature', decoded.error);
      }
      const normalized = await normalizeSignaturePng(decoded);
      if (!normalized) {
        throw AppError.fieldInvalid(
          'drawnSignature',
          `Must be a PNG image of at most ${MAX_SIGNATURE_WIDTH}×${MAX_SIGNATURE_HEIGHT} pixels.`,
        );
      }
      drawnSignatureEnc = this.cipher.encrypt(
        normalized.toString('base64'),
        signatureDrawingContext(req.orgId),
      );
    }

    // 8. Verify code LAST (so earlier validation errors don't burn a valid code)
    let verifiedOtp: { id: string; userId: string | null };
    try {
      verifiedOtp = await this.otp.verifyWithId(
        leaseSignTarget(phone, req.id),
        'LEASE_SIGN',
        dto.code.trim(),
      );
    } catch (e) {
      if (e instanceof AppError && e.status === 401) {
        throw AppError.fieldInvalid(
          'code',
          'That code is wrong or has expired. Ask for a new one.',
        );
      }
      throw e;
    }

    const signedAt = new Date();
    const sentTo = maskPhoneForSignature(phone);
    const phoneHash = this.cipher.blindIndex(phone, `signature:phone:${req.orgId}`);
    const phoneOnFileSince = req.tenancy.tenant.phoneChangedAt ?? req.tenancy.tenant.createdAt;
    const reqCtx = currentContext();
    const ip = reqCtx?.ip ?? null;
    const userAgent = reqCtx?.userAgent ?? null;

    try {
      await withoutOrgScope(() =>
        this.db.$transaction(async (tx) => {
          const claimed = await tx.signatureRequest.updateMany({
            where: {
              id: req.id,
              status: { in: ['SENT', 'VIEWED'] },
              expiresAt: { gt: signedAt },
            },
            data: { status: 'SIGNED', signedAt },
          });
          if (claimed.count === 0) {
            throw AppError.conflict(
              'This signature request is no longer open.',
              'SIGNATURE_REQUEST_CLOSED',
            );
          }

          await tx.signature.create({
            data: {
              orgId: req.orgId,
              subjectType: 'LEASE',
              subjectId: req.id,
              tenancyId: req.tenancyId,
              signerTenantId: req.tenancy.tenant.id,
              typedName,
              method: 'SMS_OTP',
              otpCodeId: verifiedOtp.id,
              sentTo,
              phoneHash,
              phoneOnFileSince,
              drawnSignatureEnc,
              contentSha256: req.documentSha256,
              documentUploadId: req.documentUploadId,
              documentSha256: req.documentSha256,
              witnessedById: null,
              ip,
              userAgent,
              signedAt,
            },
          });

          await this.audit.record(
            {
              action: 'lease_signing.signed',
              entity: 'signature_request',
              entityId: req.id,
              orgId: req.orgId,
              actorId: null,
              after: {
                tenancyId: req.tenancyId,
                typedName,
                sentTo,
                signedAt,
              },
            },
            tx,
          );
        }),
      );
    } catch (e) {
      if (violatesUnique(e, CURRENT_SIG_UNIQUE_IDX)) {
        throw AppError.conflict('This lease has already been signed.', 'SIGNATURE_REQUEST_CLOSED');
      }
      throw e;
    }

    try {
      const isAddendum = req.kind === 'ADDENDUM';
      const addendumTitle = req.addendum?.title ?? 'Lease Addendum';
      await this.notifications.notifyUser({
        userId: req.sentById,
        orgId: req.orgId,
        kind: 'LEASE_SIGNED',
        title: isAddendum ? 'Lease addendum signed by tenant' : 'Lease signed by tenant',
        body: isAddendum
          ? `${typedName} signed the addendum "${addendumTitle}" for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}).`
          : `${typedName} signed the lease for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}).`,
        actionUrl: `/app/tenants/${req.tenancy.tenant.id}`,
      });
    } catch (err) {
      this.logger.warn({ err, requestId: req.id }, 'Could not notify sender of lease signature');
    }

    return {
      id: req.id,
      status: 'SIGNED' as const,
      signedAt,
      typedName,
    };
  }

  async declinePublic(token: string, dto: DeclineLeaseRequestDto) {
    const req = await this.lookupByToken(token);
    const now = new Date();
    const reason = dto.reason?.trim() || null;
    if (reason && reason.length > LEASE_SIGN_DECLINE_REASON_MAX) {
      throw AppError.fieldInvalid(
        'reason',
        `Reason must be at most ${LEASE_SIGN_DECLINE_REASON_MAX} characters`,
      );
    }

    const { count } = await withoutOrgScope(() =>
      this.prisma.signatureRequest.updateMany({
        where: {
          id: req.id,
          status: { in: ['SENT', 'VIEWED'] },
          expiresAt: { gt: now },
        },
        data: {
          status: 'DECLINED',
          declinedAt: now,
          declineReason: reason,
        },
      }),
    );
    if (count === 0) {
      throw AppError.conflict(
        'This signature request is no longer open.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }

    await this.audit.record({
      action: 'lease_signing.declined',
      entity: 'signature_request',
      entityId: req.id,
      orgId: req.orgId,
      actorId: null,
      after: { tenancyId: req.tenancyId, declinedAt: now, reason },
    });

    try {
      const isAddendum = req.kind === 'ADDENDUM';
      const addendumTitle = req.addendum?.title ?? 'Lease Addendum';
      await this.notifications.notifyUser({
        userId: req.sentById,
        orgId: req.orgId,
        kind: 'LEASE_DECLINED',
        title: isAddendum ? 'Lease addendum declined' : 'Lease signing declined',
        body: isAddendum
          ? `${req.tenancy.tenant.firstName} ${req.tenancy.tenant.lastName} declined the addendum "${addendumTitle}" for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name})` +
            (reason ? `: "${reason}"` : '.')
          : `${req.tenancy.tenant.firstName} ${req.tenancy.tenant.lastName} declined the lease for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name})` +
            (reason ? `: "${reason}"` : '.'),
        actionUrl: `/app/tenants/${req.tenancy.tenant.id}`,
      });
    } catch (err) {
      this.logger.warn({ err, requestId: req.id }, 'Could not notify sender of lease decline');
    }

    return {
      id: req.id,
      status: 'DECLINED' as const,
      declinedAt: now,
      declineReason: reason,
    };
  }

  // ── D. Tenant portal open requests ──

  async listOpenForTenant(tenantId: string) {
    const now = new Date();
    const rows = await this.db.signatureRequest.findMany({
      where: {
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { gt: now },
        tenancy: {
          tenantId,
          kind: 'OCCUPANCY',
          status: { in: ['ACTIVE', 'NOTICE'] },
        },
      },
      include: {
        addendum: { select: { title: true } },
        tenancy: {
          select: {
            id: true,
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    if (rows.length === 0) return [];
    const orgIds = [...new Set(rows.map((r) => r.orgId))];
    const orgs = await withoutOrgScope(() =>
      this.prisma.organization.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, settings: true },
      }),
    );
    const enabledOrgIds = new Set(
      orgs.filter((o) => readLeaseSettings(o.settings).eSignEnabled).map((o) => o.id),
    );
    const activeRows = rows.filter((r) => enabledOrgIds.has(r.orgId));

    return activeRows.map((r) => {
      const token = this.cipher.decrypt(r.tokenEnc, leaseSigningTokenContext(r.orgId));
      return {
        id: r.id,
        tenancyId: r.tenancyId,
        kind: r.kind,
        title: r.kind === 'ADDENDUM' ? (r.addendum?.title ?? null) : null,
        status: r.status,
        unitNumber: r.tenancy.unit.number,
        propertyName: r.tenancy.unit.property.name,
        expiresAt: r.expiresAt,
        signPath: `/l/${token}`,
        signUrl: this.signUrl(token),
      };
    });
  }
}

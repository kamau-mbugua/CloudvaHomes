import { Inject, Injectable, Logger } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { formatDateOnly, formatDateOnlyOrNull } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { randomToken, sha256 } from '../../auth/crypto.js';
import { orgContext } from '../../auth/decorators.js';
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
import { renderLeasePdf } from './lease-pdf.js';
import { readLeaseSettings } from './lease-settings.js';
import type {
  CreateSignatureRequestDto,
  DeclineLeaseRequestDto,
  SignLeaseRequestDto,
} from './lease-signing.dto.js';
import {
  isLeaseWithinTwoYears,
  LEASE_SIGN_CONSENT_TEXT,
  LEASE_SIGN_DECLINE_REASON_MAX,
  LEASE_SIGN_EXPIRY_DAYS,
  LEASE_SIGN_SHORT_LINK_DAYS,
  leaseSigningLinkSmsText,
  leaseSigningTokenContext,
  leaseSignTarget,
} from './lease-signing.rules.js';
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

  private async sendLinkSmsSafely(orgId: string, phone: string, text: string): Promise<boolean> {
    try {
      await this.notifications.sendSms({ kind: 'org', orgId, type: 'lease_signing' }, phone, text);
      return true;
    } catch (err) {
      this.logger.warn({ err, orgId }, 'Could not send lease signing SMS');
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
    const smsSent = await this.sendLinkSmsSafely(ctx.orgId, phone, smsText);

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

  async listForTenancy(tenancyId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: { tenant: { select: { phone: true } } },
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
      where: { tenancyId: tenancy.id },
      orderBy: [{ createdAt: 'desc' }],
    });
    if (rows.length === 0) return [];

    const senderIds = [...new Set(rows.map((r) => r.sentById))];
    const [senders, sigs] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: senderIds } },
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

    const senderMap = new Map(
      senders.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }]),
    );
    const sigMap = new Map(sigs.map((s) => [s.subjectId, s]));
    const fallbackSentTo = tenancy.tenant.phone ? maskPhoneForSignature(tenancy.tenant.phone) : '';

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
        declinedAt: r.declinedAt,
        declineReason: r.declineReason,
        cancelledAt: r.cancelledAt,
        expiresAt: r.expiresAt,
        sentBy: senderMap.get(r.sentById) ?? { id: r.sentById, name: '' },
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

  async resend(tenancyId: string, requestId: string) {
    const ctx = orgContext();
    const req = await this.db.signatureRequest.findFirst({
      where: { id: requestId, tenancyId, tenancy: tenancyScope() },
      include: {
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
    const smsText = leaseSigningLinkSmsText({
      orgName: org.name,
      unitNumber: req.tenancy.unit.number,
      propertyName: req.tenancy.unit.property.name,
      url: shortUrl,
      expiresDay: formatDateOnly(req.expiresAt),
    });
    const smsSent = await this.sendLinkSmsSafely(ctx.orgId, phone, smsText);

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
      select: { id: true, tenancyId: true, status: true, expiresAt: true },
    });
    if (!req) throw AppError.notFound('Signature request');

    const now = new Date();
    const { count } = await this.db.signatureRequest.updateMany({
      where: {
        id: req.id,
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { gt: now },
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
        'Only an open signature request can be cancelled.',
        'SIGNATURE_REQUEST_CLOSED',
      );
    }

    await this.audit.record({
      action: 'lease_signing.cancelled',
      entity: 'signature_request',
      entityId: req.id,
      before: { status: req.status },
      after: { status: 'CANCELLED', cancelledAt: now },
    });

    return { id: req.id, status: 'CANCELLED' as const, cancelledAt: now };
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

    return withoutOrgScope(async () => {
      const req = await this.prisma.signatureRequest.findUnique({
        where: { tokenHash: hash },
        include: {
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
      });
      if (!req) throw AppError.notFound('Signature request');

      const now = new Date();
      if ((req.status === 'SENT' || req.status === 'VIEWED') && req.expiresAt <= now) {
        await this.prisma.signatureRequest.updateMany({
          where: { id: req.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
          data: { status: 'EXPIRED' },
        });
        const fresh = await this.prisma.signatureRequest.findUniqueOrThrow({
          where: { id: req.id },
          include: {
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
        });
        return fresh;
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
        select: { name: true },
      }),
    );

    return {
      id: req.id,
      organizationName: org.name,
      propertyName: req.tenancy.unit.property.name,
      unitNumber: req.tenancy.unit.number,
      tenantFirstName: req.tenancy.tenant.firstName,
      status: req.status,
      expiresAt: req.expiresAt,
      maskedPhone: req.tenancy.tenant.phone ? maskPhoneForSignature(req.tenancy.tenant.phone) : '',
      documentSha256: req.documentSha256,
      consentText: LEASE_SIGN_CONSENT_TEXT,
    };
  }

  async publicPdf(token: string) {
    const req = await this.lookupByToken(token);
    if (req.status === 'CANCELLED') {
      throw AppError.notFound('Document');
    }
    return this.uploads.signatureRequestPdfContent(req.orgId, req.documentUploadId);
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
      await this.notifications.notifyUser({
        userId: req.sentById,
        orgId: req.orgId,
        kind: 'LEASE_SIGNED',
        title: 'Lease signed by tenant',
        body: `${typedName} signed the lease for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name}).`,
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
      await this.notifications.notifyUser({
        userId: req.sentById,
        orgId: req.orgId,
        kind: 'LEASE_DECLINED',
        title: 'Lease signing declined',
        body:
          `${req.tenancy.tenant.firstName} ${req.tenancy.tenant.lastName} declined the lease for Unit ${req.tenancy.unit.number} (${req.tenancy.unit.property.name})` +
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
        tenancy: {
          select: {
            id: true,
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    return rows.map((r) => {
      const token = this.cipher.decrypt(r.tokenEnc, leaseSigningTokenContext(r.orgId));
      return {
        id: r.id,
        tenancyId: r.tenancyId,
        kind: r.kind,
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

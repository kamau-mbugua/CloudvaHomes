import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  currentContext,
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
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
import { periodOf, todayInNairobi } from '../../billing/billing-math.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { rateKeyFor, ShortLinksService } from '../../notifications/short-links.service.js';
import {
  maskPhoneForSignature,
  PHONE_COOLING_OFF_DAYS,
  phoneSignableFrom,
} from '../inspections/inspection-rules.js';
import { tenancyScope } from '../property-scope.js';
import { ownershipTenancyError } from '../units/units.service.js';
import { readLeaseSettings } from './lease-settings.js';
import { leaseSigningTokenContext } from './lease-signing.rules.js';
import { LeaseSigningService } from './lease-signing.service.js';
import { applyRenewal } from './renewal-apply.js';
import type {
  AcceptRenewalOfferDto,
  CreateRenewalOfferDto,
  DeclineRenewalOfferDto,
  TalkRenewalOfferDto,
} from './renewal-offers.dto.js';
import {
  checkRenewalWindow,
  chooseRenewalReminder,
  isRenewalWithinTwoYears,
  RENEWAL_SHORT_LINK_DAYS,
  RENEWAL_TALK_COOLDOWN_MS,
  RENEWAL_TEXT_MAX,
  renewalAcceptTarget,
  renewalOfferExpiresAt,
  renewalOfferSmsText,
  renewalOfferTokenContext,
  renewalReminderSmsText,
} from './renewal-offers.rules.js';
import { earliestChangePeriod, shortPeriodLabel, validateRentChange } from './rent-changes.js';

const OPEN_OFFER_UNIQUE_IDX = 'renewal_offers_tenancy_open_idx';

@Injectable()
export class RenewalOffersService {
  private readonly logger = new Logger(RenewalOffersService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly leaseSigning: LeaseSigningService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly shortLinks: ShortLinksService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private offerUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/o/${token}`;
  }

  private async shortOfferUrl(orgId: string, token: string): Promise<string> {
    const full = this.offerUrl(token);
    try {
      return await this.shortLinks.shorten(full, {
        kind: 'renewal_offer',
        orgId,
        days: RENEWAL_SHORT_LINK_DAYS,
      });
    } catch {
      return full;
    }
  }

  private assertRenewalPhoneSettled(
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
        `The tenant's phone number was changed in the last ${PHONE_COOLING_OFF_DAYS} days. To protect them, the renewal can be accepted from ${formatDateOnly(signableFrom)}.`,
        'TENANT_PHONE_RECENTLY_CHANGED',
      );
    }
    return phone;
  }

  private async sendOrgSmsSafely(
    orgId: string,
    type: 'renewal_offer' | 'renewal_reminder' | 'renewal_talk',
    phone: string,
    text: string,
    offerId?: string,
  ): Promise<boolean> {
    try {
      await this.notifications.sendSms({ kind: 'org', orgId, type }, phone, text);
      return true;
    } catch (err) {
      this.logger.warn({ err, orgId, type, offerId }, 'Could not send renewal offer SMS');
      return false;
    }
  }

  private async earliestRentPeriod(tenancyId: string): Promise<string> {
    const last = await this.db.invoice.findFirst({
      where: { tenancyId, kind: 'MONTHLY', status: { not: 'VOID' } },
      orderBy: { period: 'desc' },
      select: { period: true },
    });
    return earliestChangePeriod({
      lastBilledPeriod: last?.period ?? null,
      currentPeriod: periodOf(todayInNairobi()),
    });
  }

  // ── B. Staff routes ──

  async create(tenancyId: string, dto: CreateRenewalOfferDto) {
    const ctx = orgContext();
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { id: true, name: true, kind: true },
    });
    if (org.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }

    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: {
          select: { id: true, firstName: true, lastName: true, phone: true, userId: true },
        },
        unit: {
          select: { number: true, property: { select: { name: true } } },
        },
      },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();
    if (tenancy.status === 'NOTICE') {
      throw AppError.conflict(
        'This tenant is under notice. Withdraw the notice first to offer a renewal.',
        'UNDER_NOTICE',
      );
    }
    if (tenancy.status !== 'ACTIVE') {
      throw AppError.conflict('This tenancy has ended.', 'TENANCY_ENDED');
    }
    if (!tenancy.leaseEndDate) {
      throw AppError.conflict(
        'Set a lease end date on this tenancy before sending a renewal offer.',
        'NO_LEASE_END',
      );
    }

    const now = new Date();
    const currentEndDay = formatDateOnly(tenancy.leaseEndDate);
    const today = todayInNairobi(now);
    const win = checkRenewalWindow(currentEndDay, today);
    if (!win.open) {
      const msg =
        win.reason === 'TOO_EARLY'
          ? `Renewal offers open on ${win.opensOn} (60 days before the lease ends).`
          : `This lease has passed its end date (${currentEndDay}).`;
      throw AppError.conflict(msg, 'RENEWAL_WINDOW');
    }

    // Decision 2 & 3 term checks
    if (dto.newLeaseEndDate <= currentEndDay) {
      throw AppError.fieldInvalid(
        'newLeaseEndDate',
        `The new lease end date must be after ${currentEndDay}.`,
      );
    }
    if (!isRenewalWithinTwoYears(currentEndDay, dto.newLeaseEndDate)) {
      throw new AppError(
        422,
        'RENEWAL_TOO_LONG',
        'Renewal offers cannot be longer than two years from the current lease end.',
      );
    }

    const hasRent = dto.newRent !== undefined;
    const hasPeriod = dto.effectivePeriod !== undefined;
    if (hasRent !== hasPeriod) {
      throw AppError.fieldInvalid(
        hasRent ? 'effectivePeriod' : 'newRent',
        'New rent and effective month must be provided together.',
      );
    }

    const newRentBig = hasRent ? BigInt(dto.newRent!) : null;
    const effectivePeriod = hasPeriod ? dto.effectivePeriod! : null;

    if (newRentBig !== null && effectivePeriod) {
      const earliest = await this.earliestRentPeriod(tenancy.id);
      if (validateRentChange(effectivePeriod, earliest) === 'ALREADY_BILLED') {
        throw AppError.conflict(
          `Rent for ${shortPeriodLabel(effectivePeriod)} is already invoiced — choose ${shortPeriodLabel(earliest)} or later.`,
          'ALREADY_BILLED',
        );
      }
      const existingChange = await this.db.rentChange.findFirst({
        where: { tenancyId: tenancy.id, effectivePeriod },
        select: { id: true },
      });
      if (existingChange) {
        throw AppError.conflict(
          `There is already a rent change from ${shortPeriodLabel(effectivePeriod)}. Cancel it first to choose a different rent.`,
          'RENT_CHANGE_EXISTS',
        );
      }
    }

    let templateInfo: { id: string; name: string } | null = null;
    if (dto.leaseTemplateId) {
      const tpl = await this.db.leaseTemplate.findUnique({
        where: { id: dto.leaseTemplateId },
        select: { id: true, name: true, archivedAt: true },
      });
      if (!tpl || tpl.archivedAt) {
        throw AppError.fieldInvalid(
          'leaseTemplateId',
          'Choose an active lease template from your organisation.',
        );
      }
      templateInfo = { id: tpl.id, name: tpl.name };
    }

    const message = dto.message?.trim() || null;
    if (message && message.length > RENEWAL_TEXT_MAX) {
      throw AppError.fieldInvalid(
        'message',
        `Message must be at most ${RENEWAL_TEXT_MAX} characters.`,
      );
    }

    // Lazily expire stale open offers, then check none open (Decision 4)
    await this.db.renewalOffer.updateMany({
      where: {
        tenancyId: tenancy.id,
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });
    const openOffer = await this.db.renewalOffer.findFirst({
      where: { tenancyId: tenancy.id, status: { in: ['SENT', 'VIEWED', 'SIGNING'] } },
      select: { id: true },
    });
    if (openOffer) {
      throw AppError.conflict(
        'An open renewal offer already exists for this tenancy. Withdraw it first.',
        'RENEWAL_OFFER_OPEN',
      );
    }

    const token = randomToken();
    const tokenHash = sha256(token);
    const tokenEnc = this.cipher.encrypt(token, renewalOfferTokenContext(ctx.orgId));
    const expiresAt = renewalOfferExpiresAt(currentEndDay);

    let created;
    try {
      created = await this.db.$transaction(async (tx) => {
        const row = await tx.renewalOffer.create({
          data: {
            orgId: ctx.orgId,
            tenancyId: tenancy.id,
            status: 'SENT',
            currentLeaseEndDate: tenancy.leaseEndDate!,
            newLeaseEndDate: parseDateOnly(dto.newLeaseEndDate),
            newRent: newRentBig,
            effectivePeriod,
            leaseTemplateId: templateInfo?.id ?? null,
            message,
            tokenHash,
            tokenEnc,
            sentById: ctx.userId,
            sentAt: now,
            expiresAt,
          },
        });
        await this.audit.record(
          {
            action: 'renewal_offer.sent',
            entity: 'renewal_offer',
            entityId: row.id,
            after: {
              tenancyId: tenancy.id,
              currentLeaseEndDate: currentEndDay,
              newLeaseEndDate: dto.newLeaseEndDate,
              newRent: newRentBig,
              effectivePeriod,
              leaseTemplateId: templateInfo?.id ?? null,
              expiresAt,
            },
          },
          tx,
        );
        return row;
      });
    } catch (e) {
      if (violatesUnique(e, OPEN_OFFER_UNIQUE_IDX)) {
        throw AppError.conflict(
          'An open renewal offer already exists for this tenancy. Withdraw it first.',
          'RENEWAL_OFFER_OPEN',
        );
      }
      throw e;
    }

    const shortUrl = await this.shortOfferUrl(ctx.orgId, token);
    const phone = tenancy.tenant.phone?.trim();
    const smsSent = phone
      ? await this.sendOrgSmsSafely(
          ctx.orgId,
          'renewal_offer',
          phone,
          renewalOfferSmsText({
            orgName: org.name,
            unitNumber: tenancy.unit.number,
            currentLeaseEndDate: currentEndDay,
            newLeaseEndDate: dto.newLeaseEndDate,
            newRent: newRentBig,
            effectivePeriod,
            url: shortUrl,
          }),
          created.id,
        )
      : false;

    if (tenancy.tenant.userId) {
      try {
        await this.notifications.notifyUser({
          userId: tenancy.tenant.userId,
          orgId: ctx.orgId,
          kind: 'RENEWAL_OFFER',
          title: 'Your lease renewal offer',
          body: `${org.name} offered to renew your lease for Unit ${tenancy.unit.number} (${tenancy.unit.property.name}) to ${dto.newLeaseEndDate}. Reply by ${currentEndDay}.`,
          actionUrl: `/o/${token}`,
        });
      } catch (err) {
        this.logger.warn({ err, offerId: created.id }, 'Could not notify tenant of renewal offer');
      }
    }

    const sender = await this.prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { id: true, firstName: true, lastName: true },
    });

    return {
      id: created.id,
      tenancyId: created.tenancyId,
      status: created.status,
      currentLeaseEndDate: currentEndDay,
      newLeaseEndDate: dto.newLeaseEndDate,
      newRent: created.newRent,
      effectivePeriod: created.effectivePeriod,
      leaseTemplate: templateInfo,
      message: created.message,
      sentAt: created.sentAt,
      viewedAt: created.viewedAt,
      talkRequestedAt: created.talkRequestedAt,
      talkNote: created.talkNote,
      acceptedAt: created.acceptedAt,
      declinedAt: created.declinedAt,
      declineReason: created.declineReason,
      withdrawnAt: created.withdrawnAt,
      appliedAt: created.appliedAt,
      expiresAt: created.expiresAt,
      sentBy: sender
        ? { id: sender.id, name: `${sender.firstName} ${sender.lastName}`.trim() }
        : { id: ctx.userId, name: '' },
      signatureRequest: null,
      smsSent,
    };
  }

  async listForTenancy(tenancyId: string) {
    const tenancy = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      select: { id: true, kind: true },
    });
    if (!tenancy) throw AppError.notFound('Tenancy');
    if (tenancy.kind === 'OWNERSHIP') throw ownershipTenancyError();

    const now = new Date();
    await this.db.renewalOffer.updateMany({
      where: {
        tenancyId: tenancy.id,
        status: { in: ['SENT', 'VIEWED'] },
        expiresAt: { lte: now },
      },
      data: { status: 'EXPIRED' },
    });

    const rows = await this.db.renewalOffer.findMany({
      where: { tenancyId: tenancy.id },
      include: {
        leaseTemplate: { select: { id: true, name: true } },
        signatureRequest: {
          select: { id: true, status: true, signedAt: true, countersignedAt: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });
    if (rows.length === 0) return [];

    const senderIds = [...new Set(rows.map((r) => r.sentById))];
    const senders = await this.prisma.user.findMany({
      where: { id: { in: senderIds } },
      select: { id: true, firstName: true, lastName: true },
    });
    const senderMap = new Map(
      senders.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }]),
    );

    return rows.map((r) => ({
      id: r.id,
      tenancyId: r.tenancyId,
      status: r.status,
      currentLeaseEndDate: formatDateOnly(r.currentLeaseEndDate),
      newLeaseEndDate: formatDateOnly(r.newLeaseEndDate),
      newRent: r.newRent,
      effectivePeriod: r.effectivePeriod,
      leaseTemplate: r.leaseTemplate,
      message: r.message,
      sentAt: r.sentAt,
      viewedAt: r.viewedAt,
      talkRequestedAt: r.talkRequestedAt,
      talkNote: r.talkNote,
      acceptedAt: r.acceptedAt,
      declinedAt: r.declinedAt,
      declineReason: r.declineReason,
      withdrawnAt: r.withdrawnAt,
      appliedAt: r.appliedAt,
      expiresAt: r.expiresAt,
      sentBy: senderMap.get(r.sentById) ?? { id: r.sentById, name: '' },
      signatureRequest: r.signatureRequest
        ? {
            id: r.signatureRequest.id,
            status: r.signatureRequest.status,
            signedAt: r.signatureRequest.signedAt,
            countersignedAt: r.signatureRequest.countersignedAt,
          }
        : null,
    }));
  }

  async withdraw(tenancyId: string, offerId: string) {
    const ctx = orgContext();
    const offer = await this.db.renewalOffer.findFirst({
      where: { id: offerId, tenancyId, tenancy: tenancyScope() },
      include: {
        tenancy: {
          include: {
            tenant: { select: { id: true, userId: true } },
            unit: { select: { number: true, property: { select: { name: true } } } },
          },
        },
        signatureRequest: { select: { id: true, status: true } },
      },
    });
    if (!offer) throw AppError.notFound('Renewal offer');

    if (offer.signatureRequest?.status === 'COMPLETED') {
      throw AppError.conflict(
        'This renewal has already been completed and cannot be withdrawn.',
        'RENEWAL_ALREADY_COMPLETED',
      );
    }

    const now = new Date();
    const { count } = await this.db.renewalOffer.updateMany({
      where: {
        id: offer.id,
        OR: [{ status: { in: ['SENT', 'VIEWED'] }, expiresAt: { gt: now } }, { status: 'SIGNING' }],
      },
      data: {
        status: 'WITHDRAWN',
        withdrawnAt: now,
        withdrawnById: ctx.userId,
      },
    });
    if (count === 0) {
      await this.db.renewalOffer.updateMany({
        where: { id: offer.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
        data: { status: 'EXPIRED' },
      });
      throw AppError.conflict(
        'Only an open renewal offer can be withdrawn.',
        'RENEWAL_OFFER_CLOSED',
      );
    }

    // If linked to an open or signed signature request, cancel it via slice 3's cancel path
    if (
      offer.signatureRequest &&
      (offer.signatureRequest.status === 'SENT' ||
        offer.signatureRequest.status === 'VIEWED' ||
        offer.signatureRequest.status === 'SIGNED')
    ) {
      try {
        await this.leaseSigning.cancel(tenancyId, offer.signatureRequest.id);
      } catch (err) {
        // If already cancelled/expired concurrently, continue; if COMPLETED race happened, surface it
        if (err instanceof AppError && err.code === 'SIGNATURE_REQUEST_CLOSED') {
          this.logger.warn(
            { offerId: offer.id, requestId: offer.signatureRequest.id },
            'Linked signature request was already closed when withdrawing renewal offer',
          );
        } else {
          throw err;
        }
      }
    }

    await this.audit.record({
      action: 'renewal_offer.withdrawn',
      entity: 'renewal_offer',
      entityId: offer.id,
      before: { status: offer.status },
      after: { status: 'WITHDRAWN', withdrawnAt: now },
    });

    if (offer.tenancy.tenant.userId) {
      try {
        const org = await this.db.organization.findUniqueOrThrow({
          where: { id: ctx.orgId },
          select: { name: true },
        });
        await this.notifications.notifyUser({
          userId: offer.tenancy.tenant.userId,
          orgId: ctx.orgId,
          kind: 'RENEWAL_OFFER_WITHDRAWN',
          title: 'Lease renewal offer withdrawn',
          body: `${org.name} withdrew the lease renewal offer for Unit ${offer.tenancy.unit.number} (${offer.tenancy.unit.property.name}).`,
          actionUrl: '/tenant',
        });
      } catch (err) {
        this.logger.warn({ err, offerId: offer.id }, 'Could not notify tenant of offer withdrawal');
      }
    }

    return { id: offer.id, status: 'WITHDRAWN' as const, withdrawnAt: now };
  }

  // ── C. Public tenant link routes (no sign-in) ──

  private async lookupByToken(token: string) {
    const clean = token?.trim() ?? '';
    const hash = sha256(clean);
    const ipKey = rateKeyFor(currentContext()?.ip ?? 'unknown');

    await this.rateLimit.hit(
      { key: `renewal-offer-link:ip:${ipKey}`, limit: 120, windowSeconds: 900 },
      { key: `renewal-offer-link:token:${hash}`, limit: 60, windowSeconds: 900 },
    );

    if (clean.length < 16 || clean.length > 128) {
      throw AppError.notFound('Renewal offer');
    }

    const include = {
      leaseTemplate: { select: { id: true, name: true } },
      signatureRequest: { select: { id: true, status: true, tokenEnc: true } },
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
            },
          },
          unit: {
            select: { number: true, property: { select: { name: true } } },
          },
        },
      },
    };

    return withoutOrgScope(async () => {
      const offer = await this.prisma.renewalOffer.findUnique({
        where: { tokenHash: hash },
        include,
      });
      if (!offer) throw AppError.notFound('Renewal offer');

      const now = new Date();
      if ((offer.status === 'SENT' || offer.status === 'VIEWED') && offer.expiresAt <= now) {
        await this.prisma.renewalOffer.updateMany({
          where: { id: offer.id, status: { in: ['SENT', 'VIEWED'] }, expiresAt: { lte: now } },
          data: { status: 'EXPIRED' },
        });
        return this.prisma.renewalOffer.findUniqueOrThrow({
          where: { id: offer.id },
          include,
        });
      }
      return offer;
    });
  }

  async getPublic(token: string) {
    let offer = await this.lookupByToken(token);
    const now = new Date();

    if (offer.status === 'SENT' && offer.expiresAt > now) {
      const marked = await withoutOrgScope(() =>
        this.prisma.renewalOffer.updateMany({
          where: { id: offer.id, status: 'SENT', expiresAt: { gt: now } },
          data: { status: 'VIEWED', viewedAt: now },
        }),
      );
      if (marked.count > 0) {
        await this.audit.record({
          action: 'renewal_offer.viewed',
          entity: 'renewal_offer',
          entityId: offer.id,
          orgId: offer.orgId,
          actorId: null,
          after: { viewedAt: now },
        });
        offer = { ...offer, status: 'VIEWED', viewedAt: now };
      }
    }

    const org = await withoutOrgScope(() =>
      this.prisma.organization.findUniqueOrThrow({
        where: { id: offer.orgId },
        select: { name: true, settings: true },
      }),
    );

    const eSign = readLeaseSettings(org.settings).eSignEnabled;
    const signPath =
      offer.status === 'SIGNING' && offer.signatureRequest
        ? `/l/${this.cipher.decrypt(offer.signatureRequest.tokenEnc, leaseSigningTokenContext(offer.orgId))}`
        : null;

    return {
      id: offer.id,
      organizationName: org.name,
      propertyName: offer.tenancy.unit.property.name,
      unitNumber: offer.tenancy.unit.number,
      tenantFirstName: offer.tenancy.tenant.firstName,
      status: offer.status,
      currentLeaseEndDate: formatDateOnly(offer.currentLeaseEndDate),
      newLeaseEndDate: formatDateOnly(offer.newLeaseEndDate),
      newRent: offer.newRent,
      effectivePeriod: offer.effectivePeriod,
      templateName: offer.leaseTemplate?.name ?? null,
      message: offer.message,
      expiresAt: offer.expiresAt,
      eSign,
      signPath,
      maskedPhone: offer.tenancy.tenant.phone
        ? maskPhoneForSignature(offer.tenancy.tenant.phone)
        : '',
      hasPortal: Boolean(offer.tenancy.tenant.userId),
      talkRequestedAt: offer.talkRequestedAt,
    };
  }

  async sendPublicCode(token: string) {
    const offer = await this.lookupByToken(token);
    const now = new Date();
    if (offer.status !== 'SENT' && offer.status !== 'VIEWED') {
      throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
    }
    if (offer.tenancy.kind !== 'OCCUPANCY' || offer.tenancy.status !== 'ACTIVE') {
      throw AppError.conflict(
        'This tenancy is no longer active and the renewal cannot be accepted.',
        'TENANCY_NOT_ACTIVE',
      );
    }

    const phone = this.assertRenewalPhoneSettled(offer.tenancy.tenant, now);

    const ipKey = rateKeyFor(currentContext()?.ip ?? 'unknown');
    await this.rateLimit.hit(
      { key: `renewal-accept:code:offer:${offer.id}`, limit: 5, windowSeconds: 600 },
      { key: `renewal-accept:code:ip:${ipKey}`, limit: 10, windowSeconds: 3600 },
    );

    const expiresInMinutes = OTP_TTL_MINUTES.RENEWAL_ACCEPT;
    const code = await this.otp.issue(
      renewalAcceptTarget(phone, offer.id),
      'RENEWAL_ACCEPT',
      offer.tenancy.tenant.userId,
    );
    await this.notifications.sendRenewalAcceptCode(
      phone,
      offer.tenancy.unit.number,
      code,
      expiresInMinutes,
    );

    return {
      sentTo: maskPhoneForSignature(phone),
      expiresInMinutes,
    };
  }

  async acceptPublic(token: string, dto: AcceptRenewalOfferDto) {
    const offer = await this.lookupByToken(token);
    const now = new Date();
    const reqCtx = currentContext();

    if (offer.status !== 'SENT' && offer.status !== 'VIEWED') {
      throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
    }
    if (offer.tenancy.kind !== 'OCCUPANCY' || offer.tenancy.status !== 'ACTIVE') {
      throw AppError.conflict(
        'This tenancy is no longer active and the renewal cannot be accepted.',
        'TENANCY_NOT_ACTIVE',
      );
    }

    const org = await withoutOrgScope(() =>
      this.prisma.organization.findUniqueOrThrow({
        where: { id: offer.orgId },
        select: { name: true, settings: true },
      }),
    );
    const eSign = readLeaseSettings(org.settings).eSignEnabled;

    return runWithContext(
      emptyContext({
        orgId: offer.orgId,
        userId: offer.sentById,
        sessionId: `renewal-offer:${offer.id}`,
        ip: reqCtx?.ip ?? null,
        userAgent: reqCtx?.userAgent ?? null,
        requestId: reqCtx?.requestId ?? null,
      }),
      async () => {
        // Decision 2 pre-check before starting signing or spending an OTP code
        const newEndDay = formatDateOnly(offer.newLeaseEndDate);
        const currentTenancyEnd = offer.tenancy.leaseEndDate
          ? formatDateOnly(offer.tenancy.leaseEndDate)
          : null;
        if (currentTenancyEnd && newEndDay <= currentTenancyEnd) {
          throw AppError.conflict(
            'The tenancy lease end date has already moved past this renewal offer.',
            'RENEWAL_TERMS_STALE',
          );
        }
        if (offer.newRent !== null && offer.effectivePeriod) {
          const earliest = await this.earliestRentPeriod(offer.tenancyId);
          if (validateRentChange(offer.effectivePeriod, earliest) === 'ALREADY_BILLED') {
            throw AppError.conflict(
              `Rent for ${shortPeriodLabel(offer.effectivePeriod)} has already been invoiced.`,
              'ALREADY_BILLED',
            );
          }
          const clash = await this.db.rentChange.findFirst({
            where: { tenancyId: offer.tenancyId, effectivePeriod: offer.effectivePeriod },
            select: { id: true },
          });
          if (clash) {
            throw AppError.conflict(
              `A rent change already exists for ${shortPeriodLabel(offer.effectivePeriod)}.`,
              'RENT_CHANGE_EXISTS',
            );
          }
        }

        // Mode 1: e-signing ON -> create RENEWAL signature request and transition offer to SIGNING
        if (eSign) {
          const res = await this.leaseSigning.createForRenewalOffer(offer);
          return {
            id: offer.id,
            status: 'SIGNING' as const,
            signPath: res.signPath,
          };
        }

        // Mode 2: e-signing OFF -> consent + OTP code -> claim & applyRenewal in one transaction
        if (dto.consent !== true) {
          throw AppError.fieldInvalid('consent', 'Tick the consent box before accepting.');
        }
        const rawCode = dto.code?.trim() ?? '';
        if (!rawCode) {
          throw AppError.fieldInvalid('code', 'Enter the 6-digit code sent to your phone.');
        }

        const phone = this.assertRenewalPhoneSettled(offer.tenancy.tenant, now);

        let verifiedOtp: { id: string; userId: string | null };
        try {
          verifiedOtp = await this.otp.verifyWithId(
            renewalAcceptTarget(phone, offer.id),
            'RENEWAL_ACCEPT',
            rawCode,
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

        await this.db.$transaction(async (tx) => {
          const claimed = await tx.renewalOffer.updateMany({
            where: {
              id: offer.id,
              status: { in: ['SENT', 'VIEWED'] },
              expiresAt: { gt: now },
            },
            data: {
              status: 'ACCEPTED',
              acceptedAt: now,
              acceptOtpCodeId: verifiedOtp.id,
              acceptIp: reqCtx?.ip ?? null,
              acceptUserAgent: reqCtx?.userAgent ?? null,
            },
          });
          if (claimed.count === 0) {
            throw AppError.conflict(
              'This renewal offer is no longer open.',
              'RENEWAL_OFFER_CLOSED',
            );
          }

          await applyRenewal(tx, { ...offer, status: 'ACCEPTED' }, this.audit, now);
        });

        try {
          await this.notifications.notifyUser({
            userId: offer.sentById,
            orgId: offer.orgId,
            kind: 'RENEWAL_OFFER_ACCEPTED',
            title: 'Lease renewal accepted',
            body: `${offer.tenancy.tenant.firstName} ${offer.tenancy.tenant.lastName} accepted the renewal offer for Unit ${offer.tenancy.unit.number} (${offer.tenancy.unit.property.name}).`,
            actionUrl: `/app/tenants/${offer.tenancy.tenant.id}`,
          });
        } catch (err) {
          this.logger.warn({ err, offerId: offer.id }, 'Could not notify sender of acceptance');
        }

        return {
          id: offer.id,
          status: 'ACCEPTED' as const,
          appliedAt: now,
        };
      },
    );
  }

  async declinePublic(token: string, dto: DeclineRenewalOfferDto) {
    const offer = await this.lookupByToken(token);
    const now = new Date();
    const reason = dto.reason?.trim() || null;
    if (reason && reason.length > RENEWAL_TEXT_MAX) {
      throw AppError.fieldInvalid(
        'reason',
        `Reason must be at most ${RENEWAL_TEXT_MAX} characters.`,
      );
    }

    const { count } = await withoutOrgScope(() =>
      this.prisma.renewalOffer.updateMany({
        where: {
          id: offer.id,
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
      throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
    }

    await this.audit.record({
      action: 'renewal_offer.declined',
      entity: 'renewal_offer',
      entityId: offer.id,
      orgId: offer.orgId,
      actorId: null,
      after: { tenancyId: offer.tenancyId, declinedAt: now, reason },
    });

    try {
      await this.notifications.notifyUser({
        userId: offer.sentById,
        orgId: offer.orgId,
        kind: 'RENEWAL_OFFER_DECLINED',
        title: 'Lease renewal offer declined',
        body:
          `${offer.tenancy.tenant.firstName} ${offer.tenancy.tenant.lastName} declined the renewal offer for Unit ${offer.tenancy.unit.number} (${offer.tenancy.unit.property.name})` +
          (reason ? `: "${reason}"` : '.'),
        actionUrl: `/app/tenants/${offer.tenancy.tenant.id}`,
      });
    } catch (err) {
      this.logger.warn({ err, offerId: offer.id }, 'Could not notify sender of decline');
    }

    return {
      id: offer.id,
      status: 'DECLINED' as const,
      declinedAt: now,
      declineReason: reason,
      hasPortal: Boolean(offer.tenancy.tenant.userId),
    };
  }

  async talkPublic(token: string, dto: TalkRenewalOfferDto) {
    const offer = await this.lookupByToken(token);
    const now = new Date();
    if (offer.status !== 'SENT' && offer.status !== 'VIEWED') {
      throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
    }

    const note = dto.note?.trim() || null;
    if (note && note.length > RENEWAL_TEXT_MAX) {
      throw AppError.fieldInvalid('note', `Note must be at most ${RENEWAL_TEXT_MAX} characters.`);
    }

    // Asking again within 24 hours is a no-op
    if (
      offer.talkRequestedAt &&
      now.getTime() - offer.talkRequestedAt.getTime() < RENEWAL_TALK_COOLDOWN_MS
    ) {
      return {
        id: offer.id,
        status: offer.status,
        talkRequestedAt: offer.talkRequestedAt,
        talkNote: offer.talkNote,
        alreadyRequested: true,
      };
    }

    await withoutOrgScope(() =>
      this.prisma.renewalOffer.update({
        where: { id: offer.id },
        data: { talkRequestedAt: now, talkNote: note },
      }),
    );

    await this.audit.record({
      action: 'renewal_offer.talk_requested',
      entity: 'renewal_offer',
      entityId: offer.id,
      orgId: offer.orgId,
      actorId: null,
      after: { tenancyId: offer.tenancyId, talkRequestedAt: now, note },
    });

    const tenantName = `${offer.tenancy.tenant.firstName} ${offer.tenancy.tenant.lastName}`.trim();
    const unitDesc = `Unit ${offer.tenancy.unit.number} (${offer.tenancy.unit.property.name})`;

    try {
      await this.notifications.notifyUser({
        userId: offer.sentById,
        orgId: offer.orgId,
        kind: 'RENEWAL_OFFER_TALK',
        title: 'Tenant wants to discuss lease renewal',
        body:
          `${tenantName} asked to talk about the renewal offer for ${unitDesc}` +
          (note ? `: "${note}"` : '.'),
        actionUrl: `/app/tenants/${offer.tenancy.tenant.id}`,
      });
    } catch (err) {
      this.logger.warn({ err, offerId: offer.id }, 'Could not notify sender of talk request');
    }

    const org = await withoutOrgScope(() =>
      this.prisma.organization.findUnique({
        where: { id: offer.orgId },
        select: { phone: true },
      }),
    );
    const orgPhone = org?.phone?.trim();
    if (orgPhone) {
      const smsBody =
        `${tenantName} (Unit ${offer.tenancy.unit.number}) asked to talk about their lease renewal offer` +
        (note ? `: "${note}"` : '.') +
        ' — KodiHQ';
      await this.sendOrgSmsSafely(offer.orgId, 'renewal_talk', orgPhone, smsBody, offer.id);
    }

    return {
      id: offer.id,
      status: offer.status,
      talkRequestedAt: now,
      talkNote: note,
      alreadyRequested: false,
    };
  }

  // ── D. Tenant portal open offers ──

  async listOpenForTenant(tenantId: string) {
    const now = new Date();
    const rows = await this.db.renewalOffer.findMany({
      where: {
        OR: [{ status: { in: ['SENT', 'VIEWED'] }, expiresAt: { gt: now } }, { status: 'SIGNING' }],
        tenancy: {
          tenantId,
          kind: 'OCCUPANCY',
          status: 'ACTIVE',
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
      const token = this.cipher.decrypt(r.tokenEnc, renewalOfferTokenContext(r.orgId));
      return {
        id: r.id,
        tenancyId: r.tenancyId,
        status: r.status,
        currentLeaseEndDate: formatDateOnly(r.currentLeaseEndDate),
        newLeaseEndDate: formatDateOnly(r.newLeaseEndDate),
        newRent: r.newRent,
        effectivePeriod: r.effectivePeriod,
        unitNumber: r.tenancy.unit.number,
        propertyName: r.tenancy.unit.property.name,
        expiresAt: r.expiresAt,
        offerPath: `/o/${token}`,
        offerUrl: this.offerUrl(token),
      };
    });
  }

  // ── E. Scheduled job: renewal-reminders (daily 09:05 Nairobi) ──

  async runRemindersAndExpiry(now = new Date()) {
    const today = todayInNairobi(now);
    const orgs = await withoutOrgScope(() =>
      this.prisma.organization.findMany({
        where: { kind: { not: 'HOST' }, status: { notIn: ['CLOSED'] } },
        select: { id: true, name: true },
      }),
    );

    let totalExpired = 0;
    let totalReminded30 = 0;
    let totalReminded14 = 0;
    const failedOrgIds: string[] = [];

    for (const org of orgs) {
      try {
        await runWithContext(emptyContext({ orgId: org.id }), async () => {
          // 1. Mark open offers past expiresAt as EXPIRED
          const expired = await this.db.renewalOffer.updateMany({
            where: {
              status: { in: ['SENT', 'VIEWED'] },
              expiresAt: { lte: now },
            },
            data: { status: 'EXPIRED' },
          });
          totalExpired += expired.count;

          // 2. Find SENT/VIEWED offers on ACTIVE tenancies
          const candidates = await this.db.renewalOffer.findMany({
            where: {
              status: { in: ['SENT', 'VIEWED'] },
              expiresAt: { gt: now },
              tenancy: { kind: 'OCCUPANCY', status: 'ACTIVE' },
            },
            include: {
              tenancy: {
                include: {
                  tenant: { select: { phone: true } },
                  unit: { select: { number: true } },
                },
              },
            },
          });

          for (const row of candidates) {
            const currentEndDay = formatDateOnly(row.currentLeaseEndDate);
            const choice = chooseRenewalReminder({
              today,
              currentLeaseEndDate: currentEndDay,
              reminded30At: row.reminded30At,
              reminded14At: row.reminded14At,
            });
            if (choice === 'none') continue;

            // Plan review change 3: single conditional updateMany claim before sending SMS
            const claimed =
              choice === '14'
                ? await this.db.renewalOffer.updateMany({
                    where: {
                      id: row.id,
                      status: { in: ['SENT', 'VIEWED'] },
                      reminded14At: null,
                    },
                    data: {
                      reminded14At: now,
                      reminded30At: row.reminded30At ?? now,
                    },
                  })
                : await this.db.renewalOffer.updateMany({
                    where: {
                      id: row.id,
                      status: { in: ['SENT', 'VIEWED'] },
                      reminded30At: null,
                    },
                    data: { reminded30At: now },
                  });

            if (claimed.count !== 1) continue;

            const phone = row.tenancy.tenant.phone?.trim();
            if (!phone) continue;

            const token = this.cipher.decrypt(row.tokenEnc, renewalOfferTokenContext(org.id));
            const shortUrl = await this.shortOfferUrl(org.id, token);
            const sent = await this.sendOrgSmsSafely(
              org.id,
              'renewal_reminder',
              phone,
              renewalReminderSmsText({
                orgName: org.name,
                unitNumber: row.tenancy.unit.number,
                currentLeaseEndDate: currentEndDay,
                url: shortUrl,
              }),
              row.id,
            );
            if (sent) {
              if (choice === '14') totalReminded14++;
              else totalReminded30++;
            }
          }
        });
      } catch (err) {
        failedOrgIds.push(org.id);
        this.logger.error({ err, orgId: org.id }, 'Renewal reminders job failed for organisation');
      }
    }

    return {
      today,
      organisations: orgs.length,
      expired: totalExpired,
      reminded30: totalReminded30,
      reminded14: totalReminded14,
      failedOrgIds,
    };
  }
}

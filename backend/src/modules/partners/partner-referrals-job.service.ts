import { Inject, Injectable, Logger } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import {
  WEBHOOK_TRANSPORT,
  type WebhookTransport,
} from '../../common/http/safe-webhook-request.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { computeNextAttemptAt } from '../webhooks/webhooks.rules.js';
import { signWebhookPayload } from '../webhooks/webhooks.signing.js';
import {
  isInsuranceProduct,
  simulatedPaymentReference,
  simulatedPolicyCoverEnd,
  simulatedPolicyNumber,
  type ReferralPayloadData,
} from './partners.rules.js';
import {
  PartnersService,
  partnerSigningContext,
  referralPayloadContext,
} from './partners.service.js';

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const BATCH_LIMIT = 50;

/**
 * Background job (`POST /internal/jobs/partner-referrals`, every minute):
 * 1. Auto-approves SIMULATED referrals that were already SENT before this tick;
 * 2. Sends due PENDING referrals (API via signed webhook, SIMULATED -> SENT);
 * 3. Sends due `referral.consent_withdrawn` notices to API partners.
 */
@Injectable()
export class PartnerReferralsJobService {
  private readonly log = new Logger(PartnerReferralsJobService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly notifications: NotificationsService,
    private readonly partners: PartnersService,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async runDue(opts?: { now?: Date }) {
    const now = opts?.now ?? new Date();
    const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);

    // Plan review change 5: simulated payment runs BEFORE approval, so payment happens on the run after approval.
    const simPaid = await this.reportApprovedSimulated(now, leaseUntil);

    // Pass 2: approve SIMULATED referrals that were already SENT in a previous run.
    const simApproved = await this.approveSentSimulated(now, leaseUntil);

    // Pass 1: deliver due PENDING referrals (API + SIMULATED).
    const delivered = await this.deliverPendingReferrals(now, leaseUntil);

    // Pass 3: deliver due withdrawal notices (API).
    const withdrawals = await this.deliverWithdrawalNotices(now, leaseUntil);

    // Pass 4: link unlinked PAID referrals to matching tenant payments (§3).
    const linked = await this.linkPaidReferrals(now, leaseUntil);

    // Pass 5 (slice 5): expire REQUESTED partner consent requests past expiresAt.
    const requestsExpired = await this.expireConsentRequests(now);

    // Pass 6 (slice 7): deliver due partner event webhooks (repayment_deducted, repayment_paid, repayment_stopped).
    const eventWebhooks = await this.deliverEventWebhooks(now, leaseUntil);

    return {
      simulatedPaid: simPaid,
      simulatedApproved: simApproved,
      ...delivered,
      withdrawalsSent: withdrawals.sent,
      withdrawalsFailed: withdrawals.failed,
      paymentsLinked: linked,
      requestsExpired,
      eventWebhooksSent: eventWebhooks.sent,
      eventWebhooksFailed: eventWebhooks.failed,
    };
  }

  private async expireConsentRequests(now: Date): Promise<number> {
    const res = await withoutOrgScope(() =>
      this.prisma.partnerConsentRequest.updateMany({
        where: { status: 'REQUESTED', expiresAt: { lt: now } },
        data: { status: 'EXPIRED', answeredAt: now },
      }),
    );
    return res.count;
  }

  private async reportApprovedSimulated(now: Date, leaseUntil: Date): Promise<number> {
    if (this.env.NODE_ENV === 'production') return 0;

    const claimed = await withoutOrgScope(
      () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT r.id
          FROM "referrals" r
          JOIN "financial_partners" p ON p.id = r."partnerId"
          WHERE r.status = 'APPROVED'
            AND p.connection = 'SIMULATED'
            AND (r."lockedUntil" IS NULL OR r."lockedUntil" <= ${now})
          ORDER BY r."statusAt" ASC
          LIMIT ${BATCH_LIMIT}
          FOR UPDATE OF r SKIP LOCKED
        )
        UPDATE "referrals" r
        SET "lockedUntil" = ${leaseUntil}
        FROM due
        WHERE r.id = due.id
        RETURNING r.id
      `,
    );

    let paid = 0;
    const paidAt = todayInNairobi(now);
    for (const { id } of claimed) {
      await withoutOrgScope(async () => {
        try {
          const ref = await this.prisma.referral.findUnique({
            where: { id },
            select: { id: true, orgId: true, product: true, status: true, payloadEnc: true },
          });
          if (!ref || ref.status !== 'APPROVED') {
            await this.prisma.referral.updateMany({
              where: { id },
              data: { lockedUntil: null },
            });
            return;
          }

          if (isInsuranceProduct(ref.product)) {
            const res = await this.partners.reportSimulatedPolicy(
              ref.id,
              {
                policyNumber: simulatedPolicyNumber(ref.id),
                coverStart: paidAt,
                coverEnd: simulatedPolicyCoverEnd(paidAt),
                premium: 120_000, // KES 1,200 (§5)
                commission: 0,
              },
              now,
            );
            if (res?.status === 'ISSUED') paid += 1;
            return;
          }

          const payload = JSON.parse(
            this.cipher.decrypt(
              Buffer.from(ref.payloadEnc),
              referralPayloadContext(ref.orgId, ref.id),
            ),
          ) as ReferralPayloadData;
          const amount =
            'requestedAmountMinor' in payload
              ? payload.requestedAmountMinor
              : 'amountDueMinor' in payload
                ? payload.amountDueMinor
                : null;
          if (amount === null) return;

          const res = await this.partners.reportSimulatedPayment(
            ref.id,
            {
              amount,
              reference: simulatedPaymentReference(ref.id),
              paidAt,
              commission: 0,
            },
            now,
          );
          if (res?.status === 'PAID') paid += 1;
        } catch (err) {
          this.log.warn({ err, referralId: id }, 'Simulated payment report failed');
          await this.prisma.referral.updateMany({
            where: { id },
            data: { lockedUntil: null },
          });
        }
      });
    }

    return paid;
  }

  private async linkPaidReferrals(now: Date, leaseUntil: Date): Promise<number> {
    const claimed = await withoutOrgScope(
      () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT r.id
          FROM "referrals" r
          WHERE r.status = 'PAID'
            AND r."tenantId" IS NOT NULL
            AND r."paymentId" IS NULL
            AND (r."paymentLinkLockedUntil" IS NULL OR r."paymentLinkLockedUntil" <= ${now})
          ORDER BY r."paymentLinkLockedUntil" ASC NULLS FIRST, r."paymentReportedAt" ASC NULLS LAST, r.id ASC
          LIMIT ${BATCH_LIMIT}
          FOR UPDATE OF r SKIP LOCKED
        )
        UPDATE "referrals" r
        SET "paymentLinkLockedUntil" = ${leaseUntil}
        FROM due
        WHERE r.id = due.id
        RETURNING r.id
      `,
    );

    // A referral that doesn't link is stamped with this run's time: it stays claimable, but the
    // least recently tried go first, so referrals that never match can't starve newer ones.
    let linked = 0;
    for (const { id } of claimed) {
      try {
        if (await this.partners.tryLinkReferralPayment(id, now)) {
          linked += 1;
          continue;
        }
      } catch (err) {
        this.log.warn({ err, referralId: id }, 'Payment linking failed for referral');
      }
      await withoutOrgScope(() =>
        this.prisma.referral.updateMany({
          where: { id, paymentId: null },
          data: { paymentLinkLockedUntil: now },
        }),
      );
    }

    return linked;
  }

  private async approveSentSimulated(now: Date, leaseUntil: Date): Promise<number> {
    if (this.env.NODE_ENV === 'production') return 0;

    const claimed = await withoutOrgScope(
      () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT r.id
          FROM "referrals" r
          JOIN "financial_partners" p ON p.id = r."partnerId"
          WHERE r.status = 'SENT'
            AND p.connection = 'SIMULATED'
            AND (r."lockedUntil" IS NULL OR r."lockedUntil" <= ${now})
          ORDER BY r."sentAt" ASC NULLS FIRST
          LIMIT ${BATCH_LIMIT}
          FOR UPDATE OF r SKIP LOCKED
        )
        UPDATE "referrals" r
        SET "lockedUntil" = ${leaseUntil}
        FROM due
        WHERE r.id = due.id
        RETURNING r.id
      `,
    );

    let approved = 0;
    for (const { id } of claimed) {
      await withoutOrgScope(async () => {
        const ref = await this.prisma.referral.findUnique({
          where: { id },
          include: { partner: true },
        });
        if (!ref) return;

        const link = `${this.env.APP_URL.replace(/\/$/, '')}/simulated-partner/${ref.id}`;
        const updated = await this.prisma.referral.updateMany({
          where: { id: ref.id, status: 'SENT' },
          data: {
            status: 'APPROVED',
            partnerReference: simulatedPaymentReference(ref.id),
            partnerLink: link,
            partnerMessage: 'Approved by simulated partner.',
            statusAt: now,
            lockedUntil: null,
          },
        });
        if (updated.count === 1) {
          approved += 1;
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
                body: `${lender} approved your advance request. Open your owner portal to continue.`,
                actionUrl: '/owner',
              });
            }
          } else if (ref.product === 'RENT_GUARANTEE_INSURANCE' && ref.tenantId) {
            // Plan review change 2: notify requester (while still a member), not the tenant.
            await this.partners.notifyRentGuaranteeRequester(ref.id, ref.orgId, ref.tenantId, {
              kind: 'PARTNER_REFERRAL_DECISION',
              title: (where) => `${lender} answered your rent-guarantee request for ${where}`,
              body: `${lender} approved the rent-guarantee request. Open the tenancy to continue.`,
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
                body: `${lender} approved your rent-advance request. Open your portal to continue.`,
                actionUrl: ref.invoiceId ? `/tenant/invoices/${ref.invoiceId}` : '/tenant',
              });
            }
          }
        } else {
          await this.prisma.referral.updateMany({
            where: { id: ref.id },
            data: { lockedUntil: null },
          });
        }
      });
    }

    return approved;
  }

  private async deliverPendingReferrals(
    now: Date,
    leaseUntil: Date,
  ): Promise<{ claimed: number; sent: number; retried: number; failed: number }> {
    const claimed = await withoutOrgScope(
      () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT r.id
          FROM "referrals" r
          JOIN "financial_partners" p ON p.id = r."partnerId"
          WHERE r.status = 'PENDING'
            AND p.connection IN ('API', 'SIMULATED')
            AND (r."nextAttemptAt" IS NULL OR r."nextAttemptAt" <= ${now})
            AND (r."lockedUntil" IS NULL OR r."lockedUntil" <= ${now})
          ORDER BY r."createdAt" ASC
          LIMIT ${BATCH_LIMIT}
          FOR UPDATE OF r SKIP LOCKED
        )
        UPDATE "referrals" r
        SET "lockedUntil" = ${leaseUntil}
        FROM due
        WHERE r.id = due.id
        RETURNING r.id
      `,
    );

    let sent = 0;
    let retried = 0;
    let failed = 0;

    for (const { id } of claimed) {
      await withoutOrgScope(async () => {
        const ref = await this.prisma.referral.findUnique({
          where: { id },
          include: { partner: true },
        });
        if (!ref) return;

        if (ref.status !== 'PENDING') {
          await this.prisma.referral.update({
            where: { id: ref.id },
            data: { lockedUntil: null },
          });
          return;
        }

        if (ref.partner.connection === 'SIMULATED') {
          if (this.env.NODE_ENV === 'production') {
            await this.prisma.referral.update({
              where: { id: ref.id },
              data: {
                status: 'FAILED',
                lastError: 'Simulated partner disabled in production',
                lockedUntil: null,
              },
            });
            failed += 1;
            return;
          }
          const res = await this.prisma.referral.updateMany({
            where: { id: ref.id, status: 'PENDING' },
            data: {
              status: 'SENT',
              sentAt: now,
              statusAt: now,
              nextAttemptAt: null,
              lockedUntil: null,
            },
          });
          if (res.count === 1) sent += 1;
          else {
            await this.prisma.referral.update({
              where: { id: ref.id },
              data: { lockedUntil: null },
            });
          }
          return;
        }

        // API partner delivery
        if (!ref.partner.endpointUrl || !ref.partner.signingSecretEnc) {
          await this.prisma.referral.updateMany({
            where: { id: ref.id, status: 'PENDING' },
            data: {
              status: 'FAILED',
              lastError: 'Partner endpoint or signing secret is not configured',
              statusAt: now,
              nextAttemptAt: null,
              lockedUntil: null,
            },
          });
          failed += 1;
          return;
        }

        const payloadJson = this.cipher.decrypt(
          Buffer.from(ref.payloadEnc),
          referralPayloadContext(ref.orgId, ref.id),
        );
        const secret = this.cipher.decrypt(
          Buffer.from(ref.partner.signingSecretEnc),
          partnerSigningContext(ref.partner.id),
        );

        const body = Buffer.from(
          JSON.stringify({
            type: 'referral.created',
            id: ref.id,
            product: ref.product,
            data: JSON.parse(payloadJson),
          }),
          'utf8',
        );
        const tsSec = Math.floor(now.getTime() / 1000);
        const signature = signWebhookPayload(secret, tsSec, body);

        const result = await this.transport.send({
          url: ref.partner.endpointUrl,
          event: 'referral.created',
          deliveryId: ref.id,
          signature,
          body,
        });

        const nextAttempts = ref.attempts + 1;
        if (result.ok) {
          // Plan review change 1: update SENT only WHERE status = 'PENDING'.
          const marked = await this.prisma.referral.updateMany({
            where: { id: ref.id, status: 'PENDING' },
            data: {
              status: 'SENT',
              sentAt: now,
              statusAt: now,
              attempts: nextAttempts,
              nextAttemptAt: null,
              lastError: null,
              lockedUntil: null,
            },
          });

          if (marked.count === 1) {
            sent += 1;
          } else {
            // Re-read: if tenant withdrew mid-send, partner DID get the data, so record sentAt and queue withdrawal notice!
            const fresh = await this.prisma.referral.findUnique({
              where: { id: ref.id },
              select: { status: true, sentAt: true, withdrawalNoticeStatus: true },
            });
            if (fresh?.status === 'WITHDRAWN') {
              await this.prisma.referral.update({
                where: { id: ref.id },
                data: {
                  sentAt: fresh.sentAt ?? now,
                  attempts: nextAttempts,
                  lockedUntil: null,
                  ...(fresh.withdrawalNoticeStatus === null
                    ? {
                        withdrawalNoticeStatus: 'PENDING',
                        withdrawalNoticeNextAttemptAt: now,
                      }
                    : {}),
                },
              });
            } else {
              await this.prisma.referral.update({
                where: { id: ref.id },
                data: {
                  sentAt: fresh?.sentAt ?? now,
                  attempts: nextAttempts,
                  lockedUntil: null,
                },
              });
            }
          }
          return;
        }

        // Delivery failed: schedule retry or mark FAILED after 24 hours.
        const errMsg = result.error ?? `HTTP ${result.statusCode ?? 'error'}`;
        const nextAt = computeNextAttemptAt(ref.createdAt, nextAttempts, now);
        if (nextAt === null) {
          await this.prisma.referral.updateMany({
            where: { id: ref.id, status: 'PENDING' },
            data: {
              status: 'FAILED',
              statusAt: now,
              attempts: nextAttempts,
              nextAttemptAt: null,
              lastError: errMsg,
              lockedUntil: null,
            },
          });
          // Ensure lease is cleared even if withdrawn mid-flight.
          await this.prisma.referral.updateMany({
            where: { id: ref.id, lockedUntil: { not: null } },
            data: { lockedUntil: null },
          });
          failed += 1;
        } else {
          await this.prisma.referral.updateMany({
            where: { id: ref.id, status: 'PENDING' },
            data: {
              attempts: nextAttempts,
              nextAttemptAt: nextAt,
              lastError: errMsg,
              lockedUntil: null,
            },
          });
          await this.prisma.referral.updateMany({
            where: { id: ref.id, lockedUntil: { not: null } },
            data: { lockedUntil: null },
          });
          retried += 1;
        }
      });
    }

    return { claimed: claimed.length, sent, retried, failed };
  }

  private async deliverWithdrawalNotices(
    now: Date,
    leaseUntil: Date,
  ): Promise<{ sent: number; failed: number }> {
    const claimed = await withoutOrgScope(
      () =>
        this.prisma.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT r.id
          FROM "referrals" r
          JOIN "financial_partners" p ON p.id = r."partnerId"
          WHERE r."withdrawalNoticeStatus" = 'PENDING'
            AND p.connection = 'API'
            AND (r."withdrawalNoticeNextAttemptAt" IS NULL OR r."withdrawalNoticeNextAttemptAt" <= ${now})
            AND (r."withdrawalNoticeLockedUntil" IS NULL OR r."withdrawalNoticeLockedUntil" <= ${now})
          ORDER BY r."withdrawalNoticeNextAttemptAt" ASC NULLS FIRST
          LIMIT ${BATCH_LIMIT}
          FOR UPDATE OF r SKIP LOCKED
        )
        UPDATE "referrals" r
        SET "withdrawalNoticeLockedUntil" = ${leaseUntil}
        FROM due
        WHERE r.id = due.id
        RETURNING r.id
      `,
    );

    let sent = 0;
    let failed = 0;

    for (const { id } of claimed) {
      await withoutOrgScope(async () => {
        const ref = await this.prisma.referral.findUnique({
          where: { id },
          include: { partner: true, consent: { select: { withdrawnAt: true } } },
        });
        if (!ref || ref.withdrawalNoticeStatus !== 'PENDING') return;

        if (!ref.partner.endpointUrl || !ref.partner.signingSecretEnc) {
          await this.prisma.referral.update({
            where: { id: ref.id },
            data: {
              withdrawalNoticeStatus: 'FAILED',
              withdrawalNoticeLastError: 'Partner endpoint or signing secret is not configured',
              withdrawalNoticeLockedUntil: null,
            },
          });
          failed += 1;
          return;
        }

        const secret = this.cipher.decrypt(
          Buffer.from(ref.partner.signingSecretEnc),
          partnerSigningContext(ref.partner.id),
        );
        const body = Buffer.from(
          JSON.stringify({
            type: 'referral.consent_withdrawn',
            id: ref.id,
          }),
          'utf8',
        );
        const tsSec = Math.floor(now.getTime() / 1000);
        const signature = signWebhookPayload(secret, tsSec, body);

        const result = await this.transport.send({
          url: ref.partner.endpointUrl,
          event: 'referral.consent_withdrawn',
          deliveryId: `${ref.id}:withdrawn`,
          signature,
          body,
        });

        const nextAttempts = ref.withdrawalNoticeAttempts + 1;
        if (result.ok) {
          await this.prisma.referral.update({
            where: { id: ref.id },
            data: {
              withdrawalNoticeStatus: 'SENT',
              withdrawalNoticeSentAt: now,
              withdrawalNoticeAttempts: nextAttempts,
              withdrawalNoticeNextAttemptAt: null,
              withdrawalNoticeLastError: null,
              withdrawalNoticeLockedUntil: null,
            },
          });
          sent += 1;
          return;
        }

        const errMsg = result.error ?? `HTTP ${result.statusCode ?? 'error'}`;
        const baseTime = ref.consent.withdrawnAt ?? ref.updatedAt;
        const nextAt = computeNextAttemptAt(baseTime, nextAttempts, now);
        if (nextAt === null) {
          await this.prisma.referral.update({
            where: { id: ref.id },
            data: {
              withdrawalNoticeStatus: 'FAILED',
              withdrawalNoticeAttempts: nextAttempts,
              withdrawalNoticeNextAttemptAt: null,
              withdrawalNoticeLastError: errMsg,
              withdrawalNoticeLockedUntil: null,
            },
          });
          failed += 1;
        } else {
          await this.prisma.referral.update({
            where: { id: ref.id },
            data: {
              withdrawalNoticeAttempts: nextAttempts,
              withdrawalNoticeNextAttemptAt: nextAt,
              withdrawalNoticeLastError: errMsg,
              withdrawalNoticeLockedUntil: null,
            },
          });
          this.log.warn(
            `Partner withdrawal notice retry scheduled for referral ${ref.id}: ${errMsg}`,
          );
        }
      });
    }

    return { sent, failed };
  }

  /**
   * Phase 23, slice 7 (Plan review change 2): delivers queued `partner_webhook_deliveries`
   * using the same signing, WEBHOOK_TRANSPORT, backoff, and attempt limit as referral delivery.
   * Adds `eventId` (delivery id) to the payload so lenders can deduplicate repeats.
   */
  private async deliverEventWebhooks(
    now: Date,
    leaseUntil: Date,
  ): Promise<{ sent: number; failed: number }> {
    const claimedIds = await this.prisma.$queryRaw<{ id: string }[]>`
      WITH due AS (
        SELECT d.id
        FROM "partner_webhook_deliveries" d
        JOIN "financial_partners" p ON p.id = d."partnerId"
        WHERE d.status = 'PENDING'
          AND p.connection = 'API'
          AND d."nextAttemptAt" <= ${now}
          AND (d."claimedUntil" IS NULL OR d."claimedUntil" < ${now})
        ORDER BY d."nextAttemptAt" ASC
        LIMIT ${BATCH_LIMIT}
        FOR UPDATE OF d SKIP LOCKED
      )
      UPDATE "partner_webhook_deliveries" d
      SET "claimedUntil" = ${leaseUntil}
      FROM due
      WHERE d.id = due.id
      RETURNING d.id
    `;

    let sent = 0;
    let failed = 0;

    for (const { id } of claimedIds) {
      await withoutOrgScope(async () => {
        const d = await this.prisma.partnerWebhookDelivery.findUnique({
          where: { id },
          include: { partner: true },
        });
        if (!d || d.status !== 'PENDING') return;
        if (!d.partner.endpointUrl || !d.partner.signingSecretEnc) {
          await this.prisma.partnerWebhookDelivery.update({
            where: { id: d.id },
            data: {
              status: 'FAILED',
              lastError: 'Partner endpoint URL or signing secret is not configured',
              claimedUntil: null,
            },
          });
          failed += 1;
          return;
        }

        const secret = this.cipher.decrypt(
          Buffer.from(d.partner.signingSecretEnc),
          partnerSigningContext(d.partnerId),
        );
        const rawPayload =
          d.payload && typeof d.payload === 'object' && !Array.isArray(d.payload)
            ? { ...(d.payload as Record<string, unknown>), eventId: d.id }
            : { type: d.eventType, id: d.referralId, eventId: d.id };
        const body = Buffer.from(JSON.stringify(rawPayload), 'utf8');
        const tsSec = Math.floor(now.getTime() / 1000);
        const signature = signWebhookPayload(secret, tsSec, body);

        const result = await this.transport.send({
          url: d.partner.endpointUrl,
          event: d.eventType,
          deliveryId: d.id,
          signature,
          body,
        });

        const nextAttempts = d.attempts + 1;
        if (result.ok) {
          await this.prisma.partnerWebhookDelivery.update({
            where: { id: d.id },
            data: {
              status: 'SENT',
              sentAt: now,
              attempts: nextAttempts,
              lastError: null,
              claimedUntil: null,
            },
          });
          sent += 1;
          return;
        }

        const errMsg = result.error ?? `HTTP ${result.statusCode ?? 'error'}`;
        const nextAt = computeNextAttemptAt(d.createdAt, nextAttempts, now);
        if (nextAt === null) {
          await this.prisma.partnerWebhookDelivery.update({
            where: { id: d.id },
            data: {
              status: 'FAILED',
              attempts: nextAttempts,
              lastError: errMsg,
              claimedUntil: null,
            },
          });
          failed += 1;
        } else {
          await this.prisma.partnerWebhookDelivery.update({
            where: { id: d.id },
            data: {
              attempts: nextAttempts,
              nextAttemptAt: nextAt,
              lastError: errMsg,
              claimedUntil: null,
            },
          });
          this.log.warn(`Partner event webhook retry scheduled for delivery ${d.id}: ${errMsg}`);
        }
      });
    }

    return { sent, failed };
  }
}

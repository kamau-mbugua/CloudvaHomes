import { Inject, Injectable, Logger } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { bigintJsonReplacer } from '../../common/http/json-replacer.js';
import {
  WEBHOOK_TRANSPORT,
  type WebhookTransport,
} from '../../common/http/safe-webhook-request.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
  computeNextAttemptAt,
  shouldAutoDisableEndpoint,
  WEBHOOK_RETENTION_BATCH_LIMIT,
  WEBHOOK_RETENTION_DAYS,
} from './webhooks.rules.js';
import { signWebhookPayload, WEBHOOK_SECRET_CIPHER_CONTEXT } from './webhooks.signing.js';

const SWEEP_MAX_DELIVERIES = 200;
const SWEEP_CLAIM_CHUNK = 50;
const SWEEP_CONCURRENCY = 10;
const SWEEP_DEADLINE_MS = 45_000;
const LOCK_LEASE_MS = 2 * 60 * 1000;

export interface WebhookSweepStats {
  claimed: number;
  succeeded: number;
  retried: number;
  failed: number;
  disabledEndpoints: number;
  prunedDeliveries: number;
  prunedEvents: number;
}

@Injectable()
export class WebhookSweepService {
  private readonly logger = new Logger(WebhookSweepService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly cipher: FieldCipher,
    private readonly notifications: NotificationsService,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
  ) {}

  async runSweep(referenceNow?: Date): Promise<WebhookSweepStats> {
    const startedAt = Date.now();
    const baseNowMs = referenceNow ? referenceNow.getTime() : startedAt;
    const currentNow = () => new Date(baseNowMs + (Date.now() - startedAt));

    const stats: WebhookSweepStats = {
      claimed: 0,
      succeeded: 0,
      retried: 0,
      failed: 0,
      disabledEndpoints: 0,
      prunedDeliveries: 0,
      prunedEvents: 0,
    };

    while (stats.claimed < SWEEP_MAX_DELIVERIES && Date.now() - startedAt < SWEEP_DEADLINE_MS) {
      const remainingBudget = SWEEP_MAX_DELIVERIES - stats.claimed;
      const chunkSize = Math.min(SWEEP_CLAIM_CHUNK, remainingBudget);
      const claimTime = currentNow();
      const ids = await this.claimDueIds(claimTime, chunkSize);
      if (ids.length === 0) break;

      stats.claimed += ids.length;
      await this.processClaimedChunk(ids, startedAt, currentNow, stats);
    }

    const retention = await this.pruneExpired(currentNow());
    stats.prunedDeliveries = retention.prunedDeliveries;
    stats.prunedEvents = retention.prunedEvents;

    return stats;
  }

  private async claimDueIds(now: Date, limit: number): Promise<string[]> {
    const lockUntil = new Date(now.getTime() + LOCK_LEASE_MS);
    return withoutOrgScope(async () => {
      const rows = await this.db.$queryRaw<{ id: string }[]>`
        WITH due AS (
          SELECT "id"
          FROM "webhook_deliveries"
          WHERE "status" = 'PENDING'::"WebhookDeliveryStatus"
            AND "nextAttemptAt" IS NOT NULL
            AND "nextAttemptAt" <= ${now}
            AND ("lockedUntil" IS NULL OR "lockedUntil" <= ${now})
          ORDER BY "nextAttemptAt" ASC, "id" ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "webhook_deliveries" AS d
        SET "lockedUntil" = ${lockUntil}
        FROM due
        WHERE d."id" = due."id"
        RETURNING d."id"`;
      return rows.map((r) => r.id);
    });
  }

  private async processClaimedChunk(
    ids: string[],
    startedAt: number,
    currentNow: () => Date,
    stats: WebhookSweepStats,
  ): Promise<void> {
    let cursor = 0;
    const unstartedIds: string[] = [];

    const worker = async () => {
      while (cursor < ids.length) {
        const index = cursor++;
        const deliveryId = ids[index]!;
        if (Date.now() - startedAt >= SWEEP_DEADLINE_MS) {
          unstartedIds.push(deliveryId);
          continue;
        }
        let outcome: Awaited<ReturnType<WebhookSweepService['deliverOne']>>;
        try {
          outcome = await this.deliverOne(deliveryId, currentNow());
        } catch (err) {
          // Keep the claim: the lease expiring is the backoff. One bad row must not stop the
          // other deliveries, the retention step or the job's success.
          this.logger.error({ err, deliveryId }, 'Webhook delivery attempt threw');
          continue;
        }
        if (outcome.status === 'succeeded') stats.succeeded++;
        else if (outcome.status === 'retried') stats.retried++;
        else if (outcome.status === 'failed') stats.failed++;
        if (outcome.disabledEndpoint) stats.disabledEndpoints++;
      }
    };

    const workers = Array.from({ length: Math.min(SWEEP_CONCURRENCY, ids.length) }, () => worker());
    await Promise.all(workers);

    if (unstartedIds.length > 0) {
      await withoutOrgScope(() =>
        this.db.webhookDelivery.updateMany({
          where: { id: { in: unstartedIds }, status: 'PENDING' },
          data: { lockedUntil: null },
        }),
      );
    }
  }

  private async deliverOne(
    deliveryId: string,
    now: Date,
  ): Promise<{
    status: 'succeeded' | 'retried' | 'failed' | 'skipped';
    disabledEndpoint: boolean;
  }> {
    const row = await withoutOrgScope(() =>
      this.db.webhookDelivery.findUnique({
        where: { id: deliveryId },
        include: {
          endpoint: {
            select: {
              id: true,
              orgId: true,
              url: true,
              secretEnc: true,
              status: true,
            },
          },
          event: {
            select: {
              id: true,
              type: true,
              payload: true,
            },
          },
        },
      }),
    );

    if (!row || row.status !== 'PENDING') {
      return { status: 'skipped', disabledEndpoint: false };
    }

    if (row.endpoint.status !== 'ACTIVE') {
      await withoutOrgScope(() =>
        this.db.webhookDelivery.updateMany({
          where: { id: row.id, status: 'PENDING' },
          data: {
            status: 'FAILED',
            nextAttemptAt: null,
            lockedUntil: null,
            lastError: 'endpoint disabled',
          },
        }),
      );
      return { status: 'failed', disabledEndpoint: false };
    }

    const secret = this.cipher.decrypt(row.endpoint.secretEnc, WEBHOOK_SECRET_CIPHER_CONTEXT);
    const rawBody = Buffer.from(JSON.stringify(row.event.payload, bigintJsonReplacer), 'utf8');
    const signature = signWebhookPayload(secret, Math.floor(now.getTime() / 1000), rawBody);

    const res = await this.transport.send({
      url: row.endpoint.url,
      event: row.event.type,
      deliveryId: row.id,
      signature,
      body: rawBody,
    });

    const attempts = row.attempts + 1;

    if (res.ok) {
      await withoutOrgScope(() =>
        this.db.$transaction(async (tx) => {
          await tx.webhookDelivery.update({
            where: { id: row.id },
            data: {
              status: 'SUCCEEDED',
              attempts,
              nextAttemptAt: null,
              lockedUntil: null,
              lastAttemptAt: now,
              lastStatusCode: res.statusCode,
              lastError: null,
              lastResponseExcerpt: res.responseExcerpt,
              deliveredAt: now,
            },
          });
          await tx.webhookEndpoint.update({
            where: { id: row.endpoint.id },
            data: {
              lastSuccessAt: now,
              failingSince: null,
              consecutiveFailures: 0,
            },
          });
        }),
      );
      return { status: 'succeeded', disabledEndpoint: false };
    }

    const errorDetail = res.error
      ? res.error.slice(0, 500)
      : res.statusCode !== null
        ? `HTTP ${res.statusCode}`
        : 'Webhook delivery failed';

    const outcome = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const lockedEndpoints = await tx.$queryRaw<
          {
            id: string;
            orgId: string;
            url: string;
            status: 'ACTIVE' | 'DISABLED';
            failingSince: Date | null;
            consecutiveFailures: number;
          }[]
        >`
          SELECT "id", "orgId", "url", "status", "failingSince", "consecutiveFailures"
          FROM "webhook_endpoints"
          WHERE "id" = ${row.endpoint.id}::uuid
          FOR UPDATE`;

        const ep = lockedEndpoints[0];
        if (!ep) {
          return { status: 'skipped' as const, disabledInfo: null };
        }

        const effectiveFailingSince = ep.failingSince ?? now;
        const autoDisable =
          ep.status === 'ACTIVE' && shouldAutoDisableEndpoint(effectiveFailingSince, now);
        const nextAttemptAt = autoDisable
          ? null
          : computeNextAttemptAt(row.createdAt, attempts, now);
        const finalStatus = nextAttemptAt ? 'PENDING' : 'FAILED';

        await tx.webhookDelivery.update({
          where: { id: row.id },
          data: {
            status: finalStatus,
            attempts,
            nextAttemptAt,
            lockedUntil: null,
            lastAttemptAt: now,
            lastStatusCode: res.statusCode,
            lastError: errorDetail,
            lastResponseExcerpt: res.responseExcerpt,
          },
        });

        if (autoDisable) {
          await tx.webhookEndpoint.update({
            where: { id: ep.id },
            data: {
              status: 'DISABLED',
              disabledReason: 'FAILING',
              disabledAt: now,
              failingSince: effectiveFailingSince,
              consecutiveFailures: ep.consecutiveFailures + 1,
            },
          });
          await tx.webhookDelivery.updateMany({
            where: {
              endpointId: ep.id,
              status: 'PENDING',
            },
            data: {
              status: 'FAILED',
              nextAttemptAt: null,
              lockedUntil: null,
              lastError: 'endpoint disabled',
            },
          });
          return {
            status: 'failed' as const,
            disabledInfo: { orgId: ep.orgId, url: ep.url },
          };
        }

        await tx.webhookEndpoint.update({
          where: { id: ep.id },
          data: {
            failingSince: effectiveFailingSince,
            consecutiveFailures: ep.consecutiveFailures + 1,
          },
        });

        return {
          status: nextAttemptAt ? ('retried' as const) : ('failed' as const),
          disabledInfo: null,
        };
      }),
    );

    if (outcome.disabledInfo) {
      await this.notifyOwnersEndpointDisabled(
        outcome.disabledInfo.orgId,
        outcome.disabledInfo.url,
        errorDetail,
      );
    }

    return {
      status: outcome.status,
      disabledEndpoint: outcome.disabledInfo !== null,
    };
  }

  private async notifyOwnersEndpointDisabled(
    orgId: string,
    endpointUrl: string,
    lastError: string,
  ): Promise<void> {
    try {
      const [org, owners] = await withoutOrgScope(() =>
        Promise.all([
          this.db.organization.findUnique({
            where: { id: orgId },
            select: { name: true },
          }),
          this.db.membership.findMany({
            where: {
              orgId,
              status: 'ACTIVE',
              role: { systemKey: 'OWNER' },
              user: { status: 'ACTIVE', deletedAt: null },
            },
            select: {
              userId: true,
              user: {
                select: {
                  email: true,
                  firstName: true,
                },
              },
            },
          }),
        ]),
      );

      if (owners.length === 0) return;
      const orgName = org?.name ?? 'KodiHQ';
      const settingsPath = '/app/settings/organization';
      const settingsUrl = `${this.env.APP_URL.replace(/\/$/, '')}${settingsPath}`;

      const ownerIds = [...new Set(owners.map((o) => o.userId))];
      await this.notifications.notifyUsers(ownerIds, {
        orgId,
        kind: 'WEBHOOK_DISABLED',
        title: 'Webhook endpoint switched off',
        body: `KodiHQ switched off ${endpointUrl} after 3 days of failed deliveries (last error: ${lastError}). Switch it back on in Settings → Organisation → Webhooks.`,
        actionUrl: settingsPath,
      });

      const seenEmails = new Set<string>();
      for (const owner of owners) {
        const email = owner.user.email?.trim().toLowerCase();
        if (!email || seenEmails.has(email)) continue;
        seenEmails.add(email);
        await this.notifications
          .sendRawEmail({
            to: email,
            kind: 'webhook_disabled',
            subject: `KodiHQ switched off your webhook endpoint (${orgName})`,
            text:
              `Hi ${owner.user.firstName},\n\n` +
              `KodiHQ switched off a webhook endpoint for ${orgName} because deliveries have been failing for 3 days.\n\n` +
              `Endpoint URL: ${endpointUrl}\n` +
              `Last error: ${lastError}\n\n` +
              `Once your server is accepting deliveries again, switch the endpoint back on in Settings → Organisation → Webhooks:\n` +
              `${settingsUrl}\n`,
          })
          .catch((err) =>
            this.logger.warn(
              { err, orgId, userId: owner.userId },
              'Failed to send webhook disabled email',
            ),
          );
      }
    } catch (err) {
      this.logger.warn({ err, orgId, endpointUrl }, 'Failed to notify owners of disabled webhook');
    }
  }

  private async pruneExpired(
    now: Date,
  ): Promise<{ prunedDeliveries: number; prunedEvents: number }> {
    const cutoff = new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    return withoutOrgScope(async () => {
      const prunedDeliveries = await this.db.$executeRaw`
        DELETE FROM "webhook_deliveries"
        WHERE "id" IN (
          SELECT "id"
          FROM "webhook_deliveries"
          WHERE "createdAt" < ${cutoff}
          LIMIT ${WEBHOOK_RETENTION_BATCH_LIMIT}
        )`;

      const prunedEvents = await this.db.$executeRaw`
        DELETE FROM "outbox_events"
        WHERE "id" IN (
          SELECT e."id"
          FROM "outbox_events" AS e
          WHERE e."createdAt" < ${cutoff}
            AND NOT EXISTS (
              SELECT 1
              FROM "webhook_deliveries" AS d
              WHERE d."eventId" = e."id"
            )
          LIMIT ${WEBHOOK_RETENTION_BATCH_LIMIT}
        )`;

      return {
        prunedDeliveries: Number(prunedDeliveries),
        prunedEvents: Number(prunedEvents),
      };
    });
  }
}

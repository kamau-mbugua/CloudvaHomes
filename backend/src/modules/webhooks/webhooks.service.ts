import { Inject, Injectable } from '@nestjs/common';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import {
  WEBHOOK_TRANSPORT,
  type WebhookTransport,
} from '../../common/http/safe-webhook-request.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import type {
  CreateWebhookEndpointDto,
  ListWebhookDeliveriesQueryDto,
  UpdateWebhookEndpointDto,
} from './webhooks.dto.js';
import { webhookEventsForOrgKind } from './webhooks.events.js';
import {
  cleanWebhookDescription,
  cleanWebhookUrl,
  MAX_WEBHOOK_ENDPOINTS,
  resolveWebhookEvents,
} from './webhooks.rules.js';
import {
  generateUuidV7,
  generateWebhookSecret,
  signWebhookPayload,
  WEBHOOK_SECRET_CIPHER_CONTEXT,
} from './webhooks.signing.js';

const ENDPOINT_SELECT = {
  id: true,
  url: true,
  description: true,
  events: true,
  secretPrefix: true,
  status: true,
  disabledReason: true,
  disabledAt: true,
  consecutiveFailures: true,
  failingSince: true,
  lastSuccessAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
    },
  },
  deliveries: {
    take: 1,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      lastStatusCode: true,
      lastAttemptAt: true,
      createdAt: true,
    },
  },
} satisfies Prisma.WebhookEndpointSelect;

const DELIVERY_SELECT = {
  id: true,
  endpointId: true,
  eventId: true,
  status: true,
  attempts: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  lastStatusCode: true,
  lastError: true,
  lastResponseExcerpt: true,
  deliveredAt: true,
  createdAt: true,
  event: {
    select: {
      type: true,
    },
  },
} satisfies Prisma.WebhookDeliverySelect;

type EndpointRow = Prisma.WebhookEndpointGetPayload<{ select: typeof ENDPOINT_SELECT }>;
type DeliveryRow = Prisma.WebhookDeliveryGetPayload<{ select: typeof DELIVERY_SELECT }>;

function toEndpointView(row: EndpointRow) {
  const latest = row.deliveries[0] ?? null;
  return {
    id: row.id,
    url: row.url,
    description: row.description,
    events: row.events,
    secretPrefix: row.secretPrefix,
    status: row.status,
    disabledReason: row.disabledReason,
    disabledAt: row.disabledAt ? row.disabledAt.toISOString() : null,
    consecutiveFailures: row.consecutiveFailures,
    failingSince: row.failingSince ? row.failingSince.toISOString() : null,
    lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
    createdBy: {
      id: row.createdBy.id,
      name: `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim(),
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastDelivery: latest
      ? {
          id: latest.id,
          status: latest.status,
          statusCode: latest.lastStatusCode,
          at: (latest.lastAttemptAt ?? latest.createdAt).toISOString(),
        }
      : null,
  };
}

function toDeliveryView(row: DeliveryRow) {
  return {
    id: row.id,
    endpointId: row.endpointId,
    eventId: row.eventId,
    eventType: row.event.type,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
    lastAttemptAt: row.lastAttemptAt ? row.lastAttemptAt.toISOString() : null,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    lastResponseExcerpt: row.lastResponseExcerpt,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function auditSnapshot(row: {
  url: string;
  description: string | null;
  events: string[];
  secretPrefix: string;
  status: string;
  disabledReason?: string | null;
}) {
  return {
    // Origin only: receivers often put a token in the path or query, and the audit log is
    // readable by roles that cannot see the endpoint list.
    urlOrigin: new URL(row.url).origin,
    description: row.description,
    events: row.events,
    secretPrefix: row.secretPrefix,
    status: row.status,
    disabledReason: row.disabledReason ?? null,
  };
}

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    @Inject(WEBHOOK_TRANSPORT) private readonly transport: WebhookTransport,
  ) {}

  private async orgKind(orgId: string) {
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { kind: true },
    });
    return org.kind;
  }

  private async findOrThrow(id: string): Promise<EndpointRow> {
    const row = await this.db.webhookEndpoint.findFirst({
      where: { id },
      select: ENDPOINT_SELECT,
    });
    if (!row) throw AppError.notFound('Webhook endpoint');
    return row;
  }

  async list() {
    orgContext();
    const rows = await this.db.webhookEndpoint.findMany({
      select: ENDPOINT_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toEndpointView);
  }

  async listEvents() {
    const { orgId } = orgContext();
    const kind = await this.orgKind(orgId);
    return webhookEventsForOrgKind(kind);
  }

  async create(dto: CreateWebhookEndpointDto) {
    const { orgId, userId } = orgContext();
    const kind = await this.orgKind(orgId);
    const url = cleanWebhookUrl(dto.url);
    const events = resolveWebhookEvents(dto.events, kind);
    const description = cleanWebhookDescription(dto.description);
    requireStepUp();

    const generated = generateWebhookSecret();
    const secretEnc = this.cipher.encrypt(generated.secret, WEBHOOK_SECRET_CIPHER_CONTEXT);

    const created = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "organizations" WHERE "id" = ${orgId}::uuid FOR UPDATE`;
      const totalCount = await tx.webhookEndpoint.count();
      if (totalCount >= MAX_WEBHOOK_ENDPOINTS) {
        throw AppError.conflict(
          `An organisation can have at most ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints.`,
          'WEBHOOK_LIMIT',
        );
      }

      const row = await tx.webhookEndpoint.create({
        data: {
          orgId,
          url,
          description,
          events,
          secretEnc,
          secretPrefix: generated.secretPrefix,
          status: 'ACTIVE',
          createdById: userId,
        },
        select: ENDPOINT_SELECT,
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.create',
          entity: 'webhook_endpoint',
          entityId: row.id,
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return {
      ...toEndpointView(created),
      secret: generated.secret,
    };
  }

  async update(id: string, dto: UpdateWebhookEndpointDto) {
    const { orgId } = orgContext();
    const existing = await this.findOrThrow(id);
    const kind = await this.orgKind(orgId);

    const nextUrl = dto.url !== undefined ? cleanWebhookUrl(dto.url) : existing.url;
    const nextEvents =
      dto.events !== undefined ? resolveWebhookEvents(dto.events, kind) : existing.events;
    const nextDescription =
      dto.description !== undefined
        ? cleanWebhookDescription(dto.description)
        : existing.description;

    if (dto.url !== undefined && nextUrl !== existing.url) {
      requireStepUp();
    }

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.webhookEndpoint.update({
        where: { id: existing.id },
        data: {
          url: nextUrl,
          events: nextEvents,
          description: nextDescription,
        },
        select: ENDPOINT_SELECT,
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.update',
          entity: 'webhook_endpoint',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return toEndpointView(updated);
  }

  async rotateSecret(id: string) {
    orgContext();
    const existing = await this.findOrThrow(id);
    requireStepUp();

    const generated = generateWebhookSecret();
    const secretEnc = this.cipher.encrypt(generated.secret, WEBHOOK_SECRET_CIPHER_CONTEXT);

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.webhookEndpoint.update({
        where: { id: existing.id },
        data: {
          secretEnc,
          secretPrefix: generated.secretPrefix,
        },
        select: ENDPOINT_SELECT,
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.rotate_secret',
          entity: 'webhook_endpoint',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return {
      ...toEndpointView(updated),
      secret: generated.secret,
    };
  }

  async enable(id: string) {
    orgContext();
    const existing = await this.findOrThrow(id);

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.webhookEndpoint.update({
        where: { id: existing.id },
        data: {
          status: 'ACTIVE',
          disabledReason: null,
          disabledAt: null,
          failingSince: null,
          consecutiveFailures: 0,
        },
        select: ENDPOINT_SELECT,
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.enable',
          entity: 'webhook_endpoint',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return toEndpointView(updated);
  }

  async disable(id: string) {
    orgContext();
    const existing = await this.findOrThrow(id);
    const now = new Date();

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.webhookEndpoint.update({
        where: { id: existing.id },
        data: {
          status: 'DISABLED',
          disabledReason: 'OWNER',
          disabledAt: now,
        },
        select: ENDPOINT_SELECT,
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.disable',
          entity: 'webhook_endpoint',
          entityId: row.id,
          before: auditSnapshot(existing),
          after: auditSnapshot(row),
        },
        tx,
      );
      return row;
    });

    return toEndpointView(updated);
  }

  async remove(id: string): Promise<void> {
    orgContext();
    const existing = await this.findOrThrow(id);
    requireStepUp();

    await this.db.$transaction(async (tx) => {
      await tx.webhookEndpoint.delete({
        where: { id: existing.id },
      });

      await this.audit.record(
        {
          action: 'webhook_endpoint.delete',
          entity: 'webhook_endpoint',
          entityId: existing.id,
          before: auditSnapshot(existing),
        },
        tx,
      );
    });
  }

  async sendTest(id: string) {
    const { orgId } = orgContext();
    const endpoint = await this.db.webhookEndpoint.findFirst({
      where: { id },
      select: {
        id: true,
        url: true,
        secretEnc: true,
      },
    });
    if (!endpoint) throw AppError.notFound('Webhook endpoint');

    await this.rateLimit.hit({
      key: `webhook-test:${endpoint.id}`,
      limit: 10,
      windowSeconds: 60,
    });

    const now = new Date();
    const eventId = generateUuidV7(now.getTime());
    const deliveryId = generateUuidV7(now.getTime());
    const envelope = {
      id: eventId,
      type: 'ping',
      apiVersion: 'v1' as const,
      createdAt: now.toISOString(),
      organizationId: orgId,
      data: {
        object: {
          endpointId: endpoint.id,
          sentAt: now.toISOString(),
        },
      },
    };

    const rawBody = Buffer.from(JSON.stringify(envelope), 'utf8');
    const secret = this.cipher.decrypt(endpoint.secretEnc, WEBHOOK_SECRET_CIPHER_CONTEXT);
    const signature = signWebhookPayload(secret, Math.floor(now.getTime() / 1000), rawBody);

    const res = await this.transport.send({
      url: endpoint.url,
      event: 'ping',
      deliveryId,
      signature,
      body: rawBody,
    });

    const attemptedAt = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.outboxEvent.create({
        data: {
          id: eventId,
          orgId,
          type: 'ping',
          entityId: endpoint.id,
          payload: envelope as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      await tx.webhookDelivery.create({
        data: {
          id: deliveryId,
          orgId,
          endpointId: endpoint.id,
          eventId,
          status: res.ok ? 'SUCCEEDED' : 'FAILED',
          attempts: 1,
          nextAttemptAt: null,
          lockedUntil: null,
          lastAttemptAt: attemptedAt,
          lastStatusCode: res.statusCode,
          lastError: res.error ? res.error.slice(0, 500) : null,
          lastResponseExcerpt: res.responseExcerpt,
          deliveredAt: res.ok ? attemptedAt : null,
          createdAt: now,
        },
      });
    });

    return {
      ok: res.ok,
      statusCode: res.statusCode,
      error: res.error,
      durationMs: res.durationMs,
      deliveryId,
    };
  }

  async listDeliveries(endpointId: string, query: ListWebhookDeliveriesQueryDto) {
    orgContext();
    await this.findOrThrow(endpointId);

    const where: Prisma.WebhookDeliveryWhereInput = {
      endpointId,
      ...(query.status ? { status: query.status } : {}),
    };

    const [rows, total] = await Promise.all([
      this.db.webhookDelivery.findMany({
        where,
        select: DELIVERY_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(query),
      }),
      this.db.webhookDelivery.count({ where }),
    ]);

    return paginated(rows.map(toDeliveryView), total, query);
  }

  async resendDelivery(endpointId: string, deliveryId: string) {
    const { orgId } = orgContext();
    const endpoint = await this.findOrThrow(endpointId);

    const original = await this.db.webhookDelivery.findFirst({
      where: {
        id: deliveryId,
        endpointId: endpoint.id,
      },
      select: {
        id: true,
        eventId: true,
      },
    });
    if (!original) throw AppError.notFound('Webhook delivery');

    if (endpoint.status !== 'ACTIVE') {
      throw AppError.conflict(
        'Enable this webhook endpoint before resending deliveries',
        'WEBHOOK_DISABLED',
      );
    }

    const now = new Date();
    const created = await this.db.webhookDelivery.create({
      data: {
        orgId,
        endpointId: endpoint.id,
        eventId: original.eventId,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      },
      select: DELIVERY_SELECT,
    });

    return toDeliveryView(created);
  }
}

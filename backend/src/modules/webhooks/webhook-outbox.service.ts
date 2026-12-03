import { Global, Injectable, Module } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context.js';
import { bigintJsonReplacer } from '../../common/http/json-replacer.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Tx } from '../../prisma/prisma.module.js';
import {
  APPLICANT_PUBLIC_SELECT,
  BOOKING_PUBLIC_SELECT,
  INVOICE_PUBLIC_SELECT,
  MAINTENANCE_PUBLIC_SELECT,
  PAYMENT_PUBLIC_SELECT,
  REMITTANCE_PUBLIC_SELECT,
  TENANCY_PUBLIC_SELECT,
  toPublicApplicant,
  toPublicBooking,
  toPublicInvoice,
  toPublicMaintenanceRequest,
  toPublicPayment,
  toPublicRemittance,
  toPublicTenancy,
} from '../public-api/public-api.mappers.js';
import type { WebhookEventType } from './webhooks.events.js';
import { generateUuidV7 } from './webhooks.signing.js';

export interface EmitWebhookEventInput {
  type: WebhookEventType;
  entityId: string;
  /** Optional explicit orgId for background/public-site flows where `currentContext()?.orgId` is unset. */
  orgId?: string;
}

export interface WebhookEnvelope {
  id: string;
  type: string;
  apiVersion: 'v1';
  createdAt: string;
  organizationId: string;
  data: {
    object: Record<string, unknown>;
  };
}

function toJsonSafeObject(mapped: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(mapped, bigintJsonReplacer)) as Record<string, unknown>;
}

@Injectable()
export class WebhookOutbox {
  /**
   * Emits an event inside the caller's transaction `tx` after the entity's public fields are
   * finalized. Performs a single indexed query for `ACTIVE` endpoints subscribed to `type`;
   * when none exist, returns immediately without touching `outbox_events` or `webhook_deliveries`.
   */
  async emit(tx: Tx, input: EmitWebhookEventInput): Promise<void> {
    const orgId = input.orgId ?? currentContext()?.orgId;
    if (!orgId) return;

    const endpoints = await tx.webhookEndpoint.findMany({
      where: {
        orgId,
        status: 'ACTIVE',
        events: { has: input.type },
      },
      select: { id: true },
    });
    if (endpoints.length === 0) return;

    const objectPayload = await this.loadPublicObject(tx, orgId, input.type, input.entityId);
    if (!objectPayload) return;

    const now = new Date();
    const eventId = generateUuidV7(now.getTime());
    const envelope: WebhookEnvelope = {
      id: eventId,
      type: input.type,
      apiVersion: 'v1',
      createdAt: now.toISOString(),
      organizationId: orgId,
      data: {
        object: objectPayload,
      },
    };

    await tx.outboxEvent.create({
      data: {
        id: eventId,
        orgId,
        type: input.type,
        entityId: input.entityId,
        payload: envelope as unknown as Prisma.InputJsonValue,
        createdAt: now,
      },
    });

    await tx.webhookDelivery.createMany({
      data: endpoints.map((ep) => ({
        orgId,
        endpointId: ep.id,
        eventId,
        status: 'PENDING' as const,
        attempts: 0,
        nextAttemptAt: now,
        createdAt: now,
      })),
    });
  }

  private async loadPublicObject(
    tx: Tx,
    orgId: string,
    type: WebhookEventType,
    entityId: string,
  ): Promise<Record<string, unknown> | null> {
    switch (type) {
      case 'payment.received': {
        const row = await tx.payment.findFirst({
          where: { id: entityId, orgId },
          select: PAYMENT_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicPayment(row)) : null;
      }
      case 'invoice.issued': {
        const row = await tx.invoice.findFirst({
          where: { id: entityId, orgId },
          select: INVOICE_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicInvoice(row)) : null;
      }
      case 'tenancy.started':
      case 'tenancy.notice': {
        const row = await tx.tenancy.findFirst({
          where: { id: entityId, orgId },
          select: TENANCY_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicTenancy(row)) : null;
      }
      case 'booking.confirmed': {
        const row = await tx.booking.findFirst({
          where: { id: entityId, orgId, kind: 'STAY' },
          select: BOOKING_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicBooking(row)) : null;
      }
      case 'maintenance.created': {
        const row = await tx.maintenanceRequest.findFirst({
          where: { id: entityId, orgId },
          select: MAINTENANCE_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicMaintenanceRequest(row)) : null;
      }
      case 'applicant.created': {
        const row = await tx.applicant.findFirst({
          where: { id: entityId, orgId },
          select: APPLICANT_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicApplicant(row)) : null;
      }
      case 'remittance.paid': {
        const row = await tx.remittance.findFirst({
          where: { id: entityId, orgId },
          select: REMITTANCE_PUBLIC_SELECT,
        });
        return row ? toJsonSafeObject(toPublicRemittance(row)) : null;
      }
    }
  }
}

@Global()
@Module({
  providers: [WebhookOutbox],
  exports: [WebhookOutbox],
})
export class WebhookOutboxModule {}

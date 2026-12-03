import { AppError } from '../../common/errors/app-error.js';
import { assertWebhookUrl } from '../../common/http/safe-webhook-request.js';
import type { OrgKind } from '../../generated/prisma/client.js';
import {
  offeredWebhookEventSet,
  WEBHOOK_EVENT_TYPES,
  type WebhookEventType,
} from './webhooks.events.js';

export const MAX_WEBHOOK_ENDPOINTS = 10;
export const MAX_WEBHOOK_DESCRIPTION_LENGTH = 120;

/**
 * Retry offsets measured from `delivery.createdAt`:
 * +1m, +5m, +15m, +1h, +3h, +6h, +12h, +24h.
 * After the +24h retry (or once `now >= createdAt + 24h`), the delivery becomes `FAILED`.
 */
export const WEBHOOK_RETRY_OFFSETS_SECONDS = [
  60,
  5 * 60,
  15 * 60,
  60 * 60,
  3 * 60 * 60,
  6 * 60 * 60,
  12 * 60 * 60,
  24 * 60 * 60,
] as const;

export const WEBHOOK_AUTO_DISABLE_AFTER_MS = 72 * 60 * 60 * 1000; // 72 hours (3 days)
export const WEBHOOK_RETENTION_DAYS = 30;
export const WEBHOOK_RETENTION_BATCH_LIMIT = 1000;

export function cleanWebhookUrl(raw: string): string {
  const parsed = assertWebhookUrl(raw);
  return parsed.toString();
}

export function cleanWebhookDescription(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_WEBHOOK_DESCRIPTION_LENGTH) {
    throw AppError.fieldInvalid(
      'description',
      `Description must be ${MAX_WEBHOOK_DESCRIPTION_LENGTH} characters or fewer`,
    );
  }
  return trimmed;
}

export function resolveWebhookEvents(raw: readonly string[], kind: OrgKind): WebhookEventType[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw AppError.fieldInvalid('events', 'Select at least one event');
  }
  const allowed = offeredWebhookEventSet(kind);
  const selected = new Set<string>();
  for (const item of raw) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!allowed.has(trimmed)) {
      throw AppError.fieldInvalid(
        'events',
        `Event "${trimmed || String(item)}" is not available for this organisation`,
      );
    }
    selected.add(trimmed);
  }
  return WEBHOOK_EVENT_TYPES.filter((t) => selected.has(t));
}

export function computeNextAttemptAt(
  createdAt: Date,
  attemptsAfterFailure: number,
  now: Date,
): Date | null {
  const startIndex = attemptsAfterFailure - 1;
  if (startIndex < 0 || startIndex >= WEBHOOK_RETRY_OFFSETS_SECONDS.length) {
    return null;
  }
  for (let i = startIndex; i < WEBHOOK_RETRY_OFFSETS_SECONDS.length; i++) {
    const candidateMs = createdAt.getTime() + WEBHOOK_RETRY_OFFSETS_SECONDS[i]! * 1000;
    if (candidateMs > now.getTime()) {
      return new Date(candidateMs);
    }
  }
  return null;
}

export function shouldAutoDisableEndpoint(failingSince: Date, now: Date): boolean {
  return now.getTime() - failingSince.getTime() >= WEBHOOK_AUTO_DISABLE_AFTER_MS;
}

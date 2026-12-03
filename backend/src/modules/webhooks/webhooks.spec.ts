import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { webhookEventsForOrgKind } from './webhooks.events.js';
import {
  computeNextAttemptAt,
  resolveWebhookEvents,
  shouldAutoDisableEndpoint,
  WEBHOOK_RETRY_OFFSETS_SECONDS,
} from './webhooks.rules.js';
import {
  generateUuidV7,
  generateWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from './webhooks.signing.js';

describe('webhooks signing & retry rules', () => {
  it('generates whsec_ + 32 random bytes (base64url) and a 12-char display prefix', () => {
    const generated = generateWebhookSecret();
    expect(generated.secret.startsWith('whsec_')).toBe(true);
    const randomPart = generated.secret.slice('whsec_'.length);
    expect(Buffer.from(randomPart, 'base64url').byteLength).toBe(32);
    expect(generated.secretPrefix).toBe(generated.secret.slice(0, 12));
    expect(generated.secretPrefix).toHaveLength(12);
  });

  it('produces a deterministic t=<ts>,v1=<hex> header for a known secret, timestamp and body', () => {
    const secret = 'whsec_test_fixed_secret_0123456789abcdef';
    const ts = 1_700_000_000;
    const body = '{"id":"01900000-0000-7000-8000-000000000001","type":"payment.received"}';
    const expectedHex = createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex');

    const header = signWebhookPayload(secret, ts, Buffer.from(body, 'utf8'));
    expect(header).toBe(`t=${ts},v1=${expectedHex}`);

    // Verified within 5 minutes
    expect(verifyWebhookSignature({ secret, header, rawBody: body, nowSec: ts + 120 })).toBe(true);
    // Rejected past 5 minutes (> 300s)
    expect(verifyWebhookSignature({ secret, header, rawBody: body, nowSec: ts + 301 })).toBe(false);
    // Rejected if body is altered by even a space
    expect(verifyWebhookSignature({ secret, header, rawBody: `${body} `, nowSec: ts })).toBe(false);
    // Rejected with a different secret
    expect(
      verifyWebhookSignature({
        secret: 'whsec_other_secret_0123456789abcdef',
        header,
        rawBody: body,
        nowSec: ts,
      }),
    ).toBe(false);
  });

  it('follows the exact +1m, +5m, +15m, +1h, +3h, +6h, +12h, +24h retry schedule then returns null', () => {
    expect(WEBHOOK_RETRY_OFFSETS_SECONDS).toEqual([
      60, 300, 900, 3600, 10_800, 21_600, 43_200, 86_400,
    ]);

    const createdAt = new Date('2026-12-03T10:00:00.000Z');
    let now = createdAt;

    for (let attempt = 1; attempt <= WEBHOOK_RETRY_OFFSETS_SECONDS.length; attempt++) {
      const next = computeNextAttemptAt(createdAt, attempt, now);
      const expected = new Date(
        createdAt.getTime() + WEBHOOK_RETRY_OFFSETS_SECONDS[attempt - 1]! * 1000,
      );
      expect(next?.toISOString()).toBe(expected.toISOString());
      now = expected;
    }

    // Attempt 9 (at +24h) exhausts retries -> null (FAILED)
    expect(computeNextAttemptAt(createdAt, 9, now)).toBeNull();

    // Even attempt 1 past +24h from createdAt is immediately FAILED
    const after24h = new Date(createdAt.getTime() + 24 * 3600_000);
    expect(computeNextAttemptAt(createdAt, 1, after24h)).toBeNull();
  });

  it('triggers auto-disable at 72 hours of continuous failure', () => {
    const failingSince = new Date('2026-12-01T08:00:00.000Z');
    const justBefore = new Date(failingSince.getTime() + 72 * 3600_000 - 1);
    const exact72h = new Date(failingSince.getTime() + 72 * 3600_000);

    expect(shouldAutoDisableEndpoint(failingSince, justBefore)).toBe(false);
    expect(shouldAutoDisableEndpoint(failingSince, exact72h)).toBe(true);
  });

  it('filters offered event types per organisation kind and generates valid UUIDv7 ids', () => {
    expect(webhookEventsForOrgKind('LANDLORD').map((e) => e.type)).toEqual([
      'payment.received',
      'invoice.issued',
      'tenancy.started',
      'tenancy.notice',
      'maintenance.created',
      'applicant.created',
    ]);
    expect(webhookEventsForOrgKind('HOST').map((e) => e.type)).toEqual([
      'booking.confirmed',
      'maintenance.created',
    ]);

    expect(() => resolveWebhookEvents(['booking.confirmed'], 'LANDLORD')).toThrow();
    expect(() => resolveWebhookEvents(['payment.received'], 'HOST')).toThrow();
    expect(resolveWebhookEvents(['maintenance.created', 'payment.received'], 'AGENCY')).toEqual([
      'payment.received',
      'maintenance.created',
    ]);

    const id = generateUuidV7(1_700_000_000_000);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('appends applicant.created and remittance.paid in order for AGENCY and rejects remittance.paid for LANDLORD', () => {
    expect(webhookEventsForOrgKind('AGENCY').map((e) => e.type)).toEqual([
      'payment.received',
      'invoice.issued',
      'tenancy.started',
      'tenancy.notice',
      'maintenance.created',
      'applicant.created',
      'remittance.paid',
    ]);
    expect(() => resolveWebhookEvents(['remittance.paid'], 'LANDLORD')).toThrow();
  });
});

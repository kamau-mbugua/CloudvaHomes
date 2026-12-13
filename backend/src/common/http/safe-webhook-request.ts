import { Injectable } from '@nestjs/common';
import * as https from 'node:https';
import {
  assertSafeUrl,
  createPinnedLookup,
  isBlockedAddress,
  SAFE_URL_MAX_LENGTH,
  WebhookBlockedAddressError,
  type DnsLookupAllFn,
  type DnsResolvedAddress,
} from './safe-url.js';

export {
  isBlockedAddress,
  WebhookBlockedAddressError,
  type DnsLookupAllFn,
  type DnsResolvedAddress,
};

export const WEBHOOK_MAX_URL_LENGTH = SAFE_URL_MAX_LENGTH;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;
export const WEBHOOK_EXCERPT_MAX_BYTES = 1024;
export const WEBHOOK_USER_AGENT = 'KodiHQ-Webhooks/1';

/**
 * Validates and normalizes a customer webhook URL at registration/update time (and before send).
 * Throws `422` (`VALIDATION_FAILED` on `url`) if any registration rule fails.
 */
export function assertWebhookUrl(raw: string): URL {
  return assertSafeUrl(raw, {
    field: 'url',
    label: 'Webhook URL',
    maxLength: WEBHOOK_MAX_URL_LENGTH,
  });
}

export interface SendWebhookRequest {
  url: string;
  event: string;
  deliveryId: string;
  signature: string;
  body: Buffer;
  timeoutMs?: number;
}

export interface SendWebhookResult {
  ok: boolean;
  statusCode: number | null;
  error: string | null;
  responseExcerpt: string | null;
  durationMs: number;
}

/**
 * Test-only hooks for unit testing `sendWebhook` against a local HTTPS server without network access.
 * Production code never passes these options.
 */
export interface SendWebhookTestOverrides {
  lookupAll?: DnsLookupAllFn;
  allowBlockedAddressesForTest?: boolean;
  portOverrideForTest?: number;
  caForTest?: string | Buffer;
}

function truncateUtf8Bytes(buf: Buffer, maxBytes: number): string {
  if (buf.byteLength <= maxBytes) return buf.toString('utf8');
  let sliceEnd = maxBytes;
  // Walk back over UTF-8 continuation bytes (10xxxxxx) if we split a multi-byte character.
  while (sliceEnd > 0 && (buf[sliceEnd]! & 0xc0) === 0x80) {
    sliceEnd--;
  }
  // Check if the lead byte at sliceEnd starts a sequence longer than remaining bytes.
  if (sliceEnd < maxBytes) {
    const lead = buf[sliceEnd]!;
    const seqLen =
      (lead & 0x80) === 0 ? 1 : (lead & 0xe0) === 0xc0 ? 2 : (lead & 0xf0) === 0xe0 ? 3 : 4;
    if (sliceEnd + seqLen > maxBytes) {
      return buf.subarray(0, sliceEnd).toString('utf8');
    }
  }
  return buf.subarray(0, maxBytes).toString('utf8');
}

function clampErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.length > 500 ? raw.slice(0, 500) : raw;
}

/**
 * Sends a single signed webhook HTTP POST over HTTPS with:
 * - URL syntax & host check (`assertWebhookUrl`),
 * - custom `lookup` checking **every** resolved IP against `net.BlockList` and pinning the
 *   validated IP directly to the socket (no second lookup / DNS rebinding),
 * - 10s total deadline,
 * - 64 KB response read cap (1 KB excerpt kept),
 * - no redirect following (3xx counts as failure),
 * - strict header allowlist (`Content-Type`, `User-Agent`, `X-KodiHQ-*`).
 */
export async function sendWebhook(
  reqSpec: SendWebhookRequest,
  testOverrides?: SendWebhookTestOverrides,
): Promise<SendWebhookResult> {
  const startedAt = Date.now();
  let parsedUrl: URL;
  try {
    parsedUrl = assertWebhookUrl(reqSpec.url);
  } catch (err) {
    return {
      ok: false,
      statusCode: null,
      error: clampErrorMessage(err),
      responseExcerpt: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const timeoutMs = reqSpec.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const customLookup = createPinnedLookup(testOverrides);

  return new Promise<SendWebhookResult>((resolve) => {
    let settled = false;
    let req: ReturnType<typeof https.request> | null = null;
    let resRef: import('node:http').IncomingMessage | null = null;

    const finish = (result: Omit<SendWebhookResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ...result,
        durationMs: Date.now() - startedAt,
      });
    };

    const timer = setTimeout(() => {
      resRef?.destroy();
      req?.destroy();
      finish({
        ok: false,
        statusCode: null,
        error: `Request timed out after ${timeoutMs}ms`,
        responseExcerpt: null,
      });
    }, timeoutMs);

    req = https.request(
      {
        protocol: 'https:',
        hostname: parsedUrl.hostname,
        port: testOverrides?.portOverrideForTest ?? 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'POST',
        agent: false,
        lookup: customLookup,
        servername: parsedUrl.hostname,
        ...(testOverrides?.caForTest ? { ca: testOverrides.caForTest } : {}),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(reqSpec.body.byteLength),
          'User-Agent': WEBHOOK_USER_AGENT,
          'X-KodiHQ-Event': reqSpec.event,
          'X-KodiHQ-Delivery': reqSpec.deliveryId,
          'X-KodiHQ-Signature': reqSpec.signature,
        },
      },
      (res) => {
        resRef = res;
        const statusCode = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let totalRead = 0;
        let capped = false;

        res.on('data', (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = WEBHOOK_MAX_RESPONSE_BYTES - totalRead;
          if (remaining > 0) {
            chunks.push(buf.byteLength <= remaining ? buf : buf.subarray(0, remaining));
          }
          totalRead += buf.byteLength;
          if (totalRead >= WEBHOOK_MAX_RESPONSE_BYTES && !capped) {
            capped = true;
            res.destroy();
          }
        });

        const finalizeResponse = () => {
          const combined = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
          const excerpt =
            combined.byteLength > 0 ? truncateUtf8Bytes(combined, WEBHOOK_EXCERPT_MAX_BYTES) : null;
          const ok = statusCode >= 200 && statusCode <= 299;
          let error: string | null = null;
          if (!ok) {
            error =
              statusCode >= 300 && statusCode <= 399
                ? `HTTP ${statusCode} (redirects are not followed)`
                : `HTTP ${statusCode}`;
          }
          finish({
            ok,
            statusCode,
            error,
            responseExcerpt: excerpt,
          });
        };

        res.on('end', finalizeResponse);
        res.on('close', finalizeResponse);
        res.on('error', (err) => {
          if (capped) {
            finalizeResponse();
            return;
          }
          finish({
            ok: false,
            statusCode: statusCode || null,
            error: clampErrorMessage(err),
            responseExcerpt: null,
          });
        });
      },
    );

    req.on('error', (err) => {
      finish({
        ok: false,
        statusCode: null,
        error: clampErrorMessage(err),
        responseExcerpt: null,
      });
    });

    req.end(reqSpec.body);
  });
}

export const WEBHOOK_TRANSPORT = Symbol('WEBHOOK_TRANSPORT');

export interface WebhookTransport {
  send(req: SendWebhookRequest): Promise<SendWebhookResult>;
}

@Injectable()
export class HttpWebhookTransport implements WebhookTransport {
  async send(req: SendWebhookRequest): Promise<SendWebhookResult> {
    return sendWebhook(req);
  }
}

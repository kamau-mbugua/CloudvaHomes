import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const WEBHOOK_SECRET_PREFIX = 'whsec_';
export const WEBHOOK_SECRET_RANDOM_BYTES = 32;
export const WEBHOOK_SECRET_DISPLAY_PREFIX_LENGTH = 12;
export const WEBHOOK_SECRET_CIPHER_CONTEXT = 'webhook_endpoints.secret';
export const WEBHOOK_DEFAULT_TOLERANCE_SECONDS = 300;

export interface GeneratedWebhookSecret {
  secret: string;
  secretPrefix: string;
}

export function generateWebhookSecret(): GeneratedWebhookSecret {
  const secret = `${WEBHOOK_SECRET_PREFIX}${randomBytes(WEBHOOK_SECRET_RANDOM_BYTES).toString('base64url')}`;
  return {
    secret,
    secretPrefix: secret.slice(0, WEBHOOK_SECRET_DISPLAY_PREFIX_LENGTH),
  };
}

/**
 * Computes `X-KodiHQ-Signature` (`t=<unixSeconds>,v1=<hex>`) over the exact UTF-8 bytes sent.
 */
export function signWebhookPayload(
  secret: string,
  timestampSec: number,
  rawBody: Buffer | string,
): string {
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const mac = createHmac('sha256', secret)
    .update(`${timestampSec}.`, 'utf8')
    .update(bodyBuf)
    .digest('hex');
  return `t=${timestampSec},v1=${mac}`;
}

/**
 * Reference verifier matching the public documentation: checks timestamp freshness
 * (`|nowSec - t| <= toleranceSeconds`) and compares the hex digest in constant time.
 */
export function verifyWebhookSignature(opts: {
  secret: string;
  header: string;
  rawBody: Buffer | string;
  nowSec?: number;
  toleranceSeconds?: number;
}): boolean {
  const parts = opts.header.split(',');
  let tStr: string | null = null;
  let v1Hex: string | null = null;
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === 't') tStr = val;
    else if (key === 'v1') v1Hex = val;
  }
  if (!tStr || !v1Hex || !/^\d+$/.test(tStr) || !/^[0-9a-f]{64}$/i.test(v1Hex)) {
    return false;
  }
  const timestampSec = Number(tStr);
  if (!Number.isSafeInteger(timestampSec)) return false;

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSeconds ?? WEBHOOK_DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(nowSec - timestampSec) > tolerance) {
    return false;
  }

  const bodyBuf = Buffer.isBuffer(opts.rawBody) ? opts.rawBody : Buffer.from(opts.rawBody, 'utf8');
  const expectedHex = createHmac('sha256', opts.secret)
    .update(`${timestampSec}.`, 'utf8')
    .update(bodyBuf)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(v1Hex.toLowerCase(), 'hex');
  if (expectedBuf.byteLength !== providedBuf.byteLength) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Generates an RFC 9562 UUIDv7 string (`xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx`).
 * Used when creating an `OutboxEvent` so its `id` can be embedded directly in `payload.id`
 * in a single `INSERT`.
 */
export function generateUuidV7(nowMs: number = Date.now()): string {
  const bytes = Buffer.alloc(16);
  const ts = BigInt(nowMs);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  const rand = randomBytes(10);
  bytes[6] = (rand[0]! & 0x0f) | 0x70;
  bytes[7] = rand[1]!;
  bytes[8] = (rand[2]! & 0x3f) | 0x80;
  rand.copy(bytes, 9, 3, 10);

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

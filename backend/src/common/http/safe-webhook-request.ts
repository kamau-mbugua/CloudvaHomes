import { Injectable } from '@nestjs/common';
import * as dns from 'node:dns';
import * as https from 'node:https';
import * as net from 'node:net';
import { AppError } from '../errors/app-error.js';

export const WEBHOOK_MAX_URL_LENGTH = 2048;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;
export const WEBHOOK_EXCERPT_MAX_BYTES = 1024;
export const WEBHOOK_USER_AGENT = 'KodiHQ-Webhooks/1';

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'] as const;

const BLOCKED_IP_LIST = buildBlockedIpList();

function buildBlockedIpList(): net.BlockList {
  const list = new net.BlockList();

  // IPv4 non-global / special-purpose address ranges (IANA IPv4 Special-Purpose Registry)
  list.addSubnet('0.0.0.0', 8, 'ipv4'); // "This" network (RFC 1122)
  list.addSubnet('10.0.0.0', 8, 'ipv4'); // Private-use (RFC 1918)
  list.addSubnet('100.64.0.0', 10, 'ipv4'); // Carrier-grade NAT / Shared Address Space (RFC 6598)
  list.addSubnet('127.0.0.0', 8, 'ipv4'); // Loopback (RFC 1122)
  list.addSubnet('169.254.0.0', 16, 'ipv4'); // Link-local & cloud metadata 169.254.169.254 (RFC 3927)
  list.addSubnet('172.16.0.0', 12, 'ipv4'); // Private-use (RFC 1918)
  list.addSubnet('192.0.0.0', 24, 'ipv4'); // IETF Protocol Assignments (RFC 6890)
  list.addSubnet('192.0.2.0', 24, 'ipv4'); // TEST-NET-1 documentation (RFC 5737)
  list.addSubnet('192.88.99.0', 24, 'ipv4'); // Former 6to4 relay anycast (RFC 7526)
  list.addSubnet('192.168.0.0', 16, 'ipv4'); // Private-use (RFC 1918)
  list.addSubnet('198.18.0.0', 15, 'ipv4'); // Benchmarking (RFC 2544)
  list.addSubnet('198.51.100.0', 24, 'ipv4'); // TEST-NET-2 documentation (RFC 5737)
  list.addSubnet('203.0.113.0', 24, 'ipv4'); // TEST-NET-3 documentation (RFC 5737)
  list.addSubnet('224.0.0.0', 4, 'ipv4'); // Multicast (RFC 5771)
  list.addSubnet('240.0.0.0', 4, 'ipv4'); // Reserved for future use + 255.255.255.255 broadcast

  // IPv6 non-global / special-purpose address ranges (IANA IPv6 Special-Purpose Registry)
  list.addSubnet('::', 128, 'ipv6'); // Unspecified
  list.addSubnet('::1', 128, 'ipv6'); // Loopback
  list.addSubnet('100::', 64, 'ipv6'); // Discard-only (RFC 6666)
  list.addSubnet('64:ff9b::', 96, 'ipv6'); // IPv4-IPv6 Translation NAT64 well-known (RFC 6052)
  list.addSubnet('64:ff9b:1::', 48, 'ipv6'); // Local-use NAT64 (RFC 8215)
  list.addSubnet('2001::', 32, 'ipv6'); // Teredo (RFC 4380)
  list.addSubnet('2001:2::', 48, 'ipv6'); // Benchmarking (RFC 5180)
  list.addSubnet('2001:db8::', 32, 'ipv6'); // Documentation (RFC 3849)
  list.addSubnet('2002::', 16, 'ipv6'); // 6to4 (RFC 3056)
  list.addSubnet('fc00::', 7, 'ipv6'); // Unique Local fc00::/7 incl. fd00:ec2::254 (RFC 4193)
  list.addSubnet('fe80::', 10, 'ipv6'); // Link-local (RFC 4291)
  list.addSubnet('ff00::', 8, 'ipv6'); // Multicast (RFC 4291)

  return list;
}

/**
 * Extracts an embedded IPv4 address from IPv4-mapped (`::ffff:a.b.c.d` or `::ffff:xxxx:yyyy`)
 * or IPv4-compatible (`::a.b.c.d`) IPv6 addresses so it can be checked against IPv4 subnets.
 */
function extractEmbeddedIpv4(ipv6: string): string | null {
  const clean = ipv6.split('%')[0]!.toLowerCase();
  const dottedMatch = /^(?:::ffff:|::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(clean);
  if (dottedMatch?.[1] && net.isIPv4(dottedMatch[1])) {
    return dottedMatch[1];
  }
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(clean);
  if (hexMapped?.[1] && hexMapped[2]) {
    const hi = Number.parseInt(hexMapped[1], 16);
    const lo = Number.parseInt(hexMapped[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

/**
 * Returns `true` if `rawAddress` is malformed or falls in any non-public IPv4/IPv6 range.
 */
export function isBlockedAddress(rawAddress: string): boolean {
  const addr = rawAddress.trim().split('%')[0]!;
  const family = net.isIP(addr);
  if (family === 4) {
    return BLOCKED_IP_LIST.check(addr, 'ipv4');
  }
  if (family === 6) {
    if (BLOCKED_IP_LIST.check(addr, 'ipv6')) return true;
    const embeddedV4 = extractEmbeddedIpv4(addr);
    if (embeddedV4) {
      return BLOCKED_IP_LIST.check(embeddedV4, 'ipv4');
    }
    // Reject deprecated IPv4-compatible `::/96` forms like `::7f00:1` (`::127.0.0.1` in hex).
    if (/^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(addr)) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Validates and normalizes a customer webhook URL at registration/update time (and before send).
 * Throws `422` (`VALIDATION_FAILED` on `url`) if any registration rule fails.
 */
export function assertWebhookUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw AppError.fieldInvalid('url', 'Enter a webhook URL');
  }
  if (trimmed.length > WEBHOOK_MAX_URL_LENGTH) {
    throw AppError.fieldInvalid(
      'url',
      `Webhook URL must be ${WEBHOOK_MAX_URL_LENGTH} characters or fewer`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw AppError.fieldInvalid('url', 'Enter a valid HTTPS webhook URL');
  }

  if (parsed.protocol !== 'https:') {
    throw AppError.fieldInvalid('url', 'Webhook URL must use https://');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw AppError.fieldInvalid('url', 'Webhook URL must not include a username or password');
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw AppError.fieldInvalid('url', 'Webhook URL must use the default HTTPS port (443)');
  }

  const rawHost = parsed.hostname;
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '').toLowerCase();

  if (!normalizedHost) {
    throw AppError.fieldInvalid('url', 'Webhook URL must include a hostname');
  }
  if (net.isIP(unwrapped) !== 0 || net.isIP(normalizedHost) !== 0) {
    throw AppError.fieldInvalid('url', 'Webhook URL must use a domain name, not an IP address');
  }
  if (
    normalizedHost === 'localhost' ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
  ) {
    throw AppError.fieldInvalid(
      'url',
      'Webhook URL must be a public hostname (not localhost or a local/internal domain)',
    );
  }
  if (!normalizedHost.includes('.')) {
    throw AppError.fieldInvalid('url', 'Webhook URL must use a public domain name');
  }

  return parsed;
}

export class WebhookBlockedAddressError extends Error {
  // The resolved address is deliberately left out: this text reaches the delivery log, and naming
  // the private IP a host resolved to would let a customer map internal DNS.
  constructor(hostname: string) {
    super(`${hostname} did not resolve to a public address`);
    this.name = 'WebhookBlockedAddressError';
  }
}

export interface DnsResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsLookupAllFn = (hostname: string) => Promise<DnsResolvedAddress[]>;

const defaultLookupAll: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results
    .filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family }));
};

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

  const lookupAll = testOverrides?.lookupAll ?? defaultLookupAll;
  const allowBlocked = testOverrides?.allowBlockedAddressesForTest === true;
  const timeoutMs = reqSpec.timeoutMs ?? WEBHOOK_TIMEOUT_MS;

  const customLookup: net.LookupFunction = (hostname, options, callback) => {
    void (async () => {
      try {
        const addresses = await lookupAll(hostname);
        if (!addresses.length) {
          callback(new WebhookBlockedAddressError(hostname), '', 4);
          return;
        }
        if (!allowBlocked) {
          for (const entry of addresses) {
            if (isBlockedAddress(entry.address)) {
              callback(new WebhookBlockedAddressError(hostname), '', 4);
              return;
            }
          }
        }
        const wantsAll = typeof options === 'object' && options !== null && options.all === true;
        if (wantsAll) {
          (
            callback as unknown as (
              err: NodeJS.ErrnoException | null,
              addrs: dns.LookupAddress[],
            ) => void
          )(
            null,
            addresses.map((a) => ({ address: a.address, family: a.family })),
          );
        } else {
          const first = addresses[0]!;
          callback(null, first.address, first.family);
        }
      } catch (err) {
        callback(err as NodeJS.ErrnoException, '', 4);
      }
    })();
  };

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

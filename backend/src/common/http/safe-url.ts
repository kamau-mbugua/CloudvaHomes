import * as dns from 'node:dns';
import * as net from 'node:net';
import { AppError } from '../errors/app-error.js';

export const SAFE_URL_MAX_LENGTH = 2048;

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'] as const;

const BLOCKED_IP_LIST = buildBlockedIpList();

function buildBlockedIpList(): net.BlockList {
  const list = new net.BlockList();

  // IPv4 non-global / special-purpose address ranges (IANA IPv4 Special-Purpose Registry)
  list.addSubnet('0.0.0.0', 8, 'ipv4');
  list.addSubnet('10.0.0.0', 8, 'ipv4');
  list.addSubnet('100.64.0.0', 10, 'ipv4');
  list.addSubnet('127.0.0.0', 8, 'ipv4');
  list.addSubnet('169.254.0.0', 16, 'ipv4');
  list.addSubnet('172.16.0.0', 12, 'ipv4');
  list.addSubnet('192.0.0.0', 24, 'ipv4');
  list.addSubnet('192.0.2.0', 24, 'ipv4');
  list.addSubnet('192.88.99.0', 24, 'ipv4');
  list.addSubnet('192.168.0.0', 16, 'ipv4');
  list.addSubnet('198.18.0.0', 15, 'ipv4');
  list.addSubnet('198.51.100.0', 24, 'ipv4');
  list.addSubnet('203.0.113.0', 24, 'ipv4');
  list.addSubnet('224.0.0.0', 4, 'ipv4');
  list.addSubnet('240.0.0.0', 4, 'ipv4');

  // IPv6 non-global / special-purpose address ranges (IANA IPv6 Special-Purpose Registry)
  list.addSubnet('::', 128, 'ipv6');
  list.addSubnet('::1', 128, 'ipv6');
  list.addSubnet('100::', 64, 'ipv6');
  list.addSubnet('64:ff9b::', 96, 'ipv6');
  list.addSubnet('64:ff9b:1::', 48, 'ipv6');
  list.addSubnet('2001::', 32, 'ipv6');
  list.addSubnet('2001:2::', 48, 'ipv6');
  list.addSubnet('2001:db8::', 32, 'ipv6');
  list.addSubnet('2002::', 16, 'ipv6');
  list.addSubnet('fc00::', 7, 'ipv6');
  list.addSubnet('fe80::', 10, 'ipv6');
  list.addSubnet('ff00::', 8, 'ipv6');

  return list;
}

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
    if (/^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(addr)) {
      return true;
    }
    return false;
  }
  return true;
}

export interface AssertSafeUrlOptions {
  field?: string;
  label?: string;
  maxLength?: number;
}

/**
 * Validates and normalizes an external HTTPS URL (used by webhooks and calendar feeds).
 * Throws 422 (`VALIDATION_FAILED`) on any violation.
 */
export function assertSafeUrl(raw: string, opts: AssertSafeUrlOptions = {}): URL {
  const field = opts.field ?? 'url';
  const label = opts.label ?? 'URL';
  const maxLength = opts.maxLength ?? SAFE_URL_MAX_LENGTH;
  const trimmed = raw.trim();

  if (!trimmed) {
    throw AppError.fieldInvalid(field, `Enter a ${label.toLowerCase()}`);
  }
  if (trimmed.length > maxLength) {
    throw AppError.fieldInvalid(field, `${label} must be ${maxLength} characters or fewer`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw AppError.fieldInvalid(field, `Enter a valid HTTPS ${label.toLowerCase()}`);
  }

  if (parsed.protocol !== 'https:') {
    throw AppError.fieldInvalid(field, `${label} must use https://`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw AppError.fieldInvalid(field, `${label} must not include a username or password`);
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    throw AppError.fieldInvalid(field, `${label} must use the default HTTPS port (443)`);
  }

  const rawHost = parsed.hostname;
  const unwrapped =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const normalizedHost = unwrapped.replace(/\.+$/, '').toLowerCase();

  if (!normalizedHost) {
    throw AppError.fieldInvalid(field, `${label} must include a hostname`);
  }
  if (net.isIP(unwrapped) !== 0 || net.isIP(normalizedHost) !== 0) {
    throw AppError.fieldInvalid(field, `${label} must use a domain name, not an IP address`);
  }
  if (
    normalizedHost === 'localhost' ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
  ) {
    throw AppError.fieldInvalid(
      field,
      `${label} must be a public hostname (not localhost or a local/internal domain)`,
    );
  }
  if (!normalizedHost.includes('.')) {
    throw AppError.fieldInvalid(field, `${label} must use a public domain name`);
  }

  return parsed;
}

export class WebhookBlockedAddressError extends Error {
  // The resolved address is deliberately left out so internal DNS cannot be mapped from errors.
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

export const defaultLookupAll: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results
    .filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Custom `net.LookupFunction` that checks EVERY resolved address against `isBlockedAddress()`
 * and pins the validated IP directly to the socket (preventing DNS rebinding).
 */
export function createPinnedLookup(opts?: {
  lookupAll?: DnsLookupAllFn;
  allowBlockedAddressesForTest?: boolean;
}): net.LookupFunction {
  const lookupAll = opts?.lookupAll ?? defaultLookupAll;
  const allowBlocked = opts?.allowBlockedAddressesForTest === true;

  return (hostname, options, callback) => {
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
}

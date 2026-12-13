import { Injectable } from '@nestjs/common';
import * as https from 'node:https';
import { AppError } from '../errors/app-error.js';
import { assertSafeUrl, createPinnedLookup, type DnsLookupAllFn } from './safe-url.js';

export const CALENDAR_FETCH_TIMEOUT_MS = 15_000;
export const CALENDAR_FETCH_MAX_BYTES = 2 * 1024 * 1024;
export const CALENDAR_FETCH_MAX_REDIRECTS = 3;
export const CALENDAR_FETCH_USER_AGENT = 'KodiHQ-Calendar/1';
export const CALENDAR_FETCH_ACCEPT = 'text/calendar, */*';

export interface SafeFetchCalendarRequest {
  url: string;
  etag?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface SafeFetchCalendarResult {
  ok: boolean;
  notModified: boolean;
  statusCode: number | null;
  body: string | null;
  etag: string | null;
  error: string | null;
}

export interface SafeFetchTestOverrides {
  lookupAll?: DnsLookupAllFn;
  allowBlockedAddressesForTest?: boolean;
  portOverrideForTest?: number;
  caForTest?: string | Buffer;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function clampError(err: unknown): string {
  if (err instanceof AppError && Array.isArray(err.details)) {
    const first = err.details[0] as { message?: string } | undefined;
    if (first?.message) {
      return first.message.length > 500 ? first.message.slice(0, 500) : first.message;
    }
  }
  const raw = err instanceof Error ? err.message : String(err);
  return raw.length > 500 ? raw.slice(0, 500) : raw;
}

export function assertCalendarUrl(raw: string): URL {
  return assertSafeUrl(raw, { field: 'url', label: 'Calendar link' });
}

/**
 * Fetches an external iCal feed safely over HTTPS:
 * - validates the URL and every redirect target with `assertCalendarUrl` (HTTPS, port 443, public domain);
 * - pins DNS lookup via `createPinnedLookup` (every resolved IP checked);
 * - follows up to 3 redirects; a 4th redirect or unsafe target fails;
 * - 15s total deadline across all hops, 2 MB body cap;
 * - sends only `User-Agent`, `Accept`, and (when present on initial origin) `If-None-Match`;
 * - treats 304 as a successful no-change sync, and any other non-2xx as an error.
 */
export async function safeFetchCalendar(
  reqSpec: SafeFetchCalendarRequest,
  testOverrides?: SafeFetchTestOverrides,
): Promise<SafeFetchCalendarResult> {
  const timeoutMs = reqSpec.timeoutMs ?? CALENDAR_FETCH_TIMEOUT_MS;
  const maxBytes = reqSpec.maxBytes ?? CALENDAR_FETCH_MAX_BYTES;
  const deadline = Date.now() + timeoutMs;

  let currentUrl: URL;
  try {
    currentUrl = assertCalendarUrl(reqSpec.url);
  } catch (err) {
    return {
      ok: false,
      notModified: false,
      statusCode: null,
      body: null,
      etag: null,
      error: clampError(err),
    };
  }

  const initialOrigin = currentUrl.origin;
  const pinnedLookup = createPinnedLookup(testOverrides);

  for (let redirects = 0; ; redirects++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return {
        ok: false,
        notModified: false,
        statusCode: null,
        body: null,
        etag: null,
        error: `Request timed out after ${timeoutMs}ms`,
      };
    }

    const headers: Record<string, string> = {
      'User-Agent': CALENDAR_FETCH_USER_AGENT,
      Accept: CALENDAR_FETCH_ACCEPT,
    };
    if (reqSpec.etag && currentUrl.origin === initialOrigin) {
      headers['If-None-Match'] = reqSpec.etag;
    }

    const hop = await fetchSingleHop(
      currentUrl,
      headers,
      remainingMs,
      maxBytes,
      pinnedLookup,
      testOverrides,
    );
    if (hop.kind === 'error') {
      return {
        ok: false,
        notModified: false,
        statusCode: hop.statusCode,
        body: null,
        etag: null,
        error: hop.error,
      };
    }

    if (hop.kind === 'redirect') {
      if (redirects >= CALENDAR_FETCH_MAX_REDIRECTS) {
        return {
          ok: false,
          notModified: false,
          statusCode: hop.statusCode,
          body: null,
          etag: null,
          error: 'Too many redirects',
        };
      }
      if (!hop.location) {
        return {
          ok: false,
          notModified: false,
          statusCode: hop.statusCode,
          body: null,
          etag: null,
          error: `The calendar link answered ${hop.statusCode}`,
        };
      }
      let nextUrl: URL;
      try {
        const resolved = new URL(hop.location, currentUrl).toString();
        nextUrl = assertCalendarUrl(resolved);
      } catch (err) {
        return {
          ok: false,
          notModified: false,
          statusCode: hop.statusCode,
          body: null,
          etag: null,
          error: clampError(err),
        };
      }
      currentUrl = nextUrl;
      continue;
    }

    if (hop.kind === 'not_modified') {
      return {
        ok: true,
        notModified: true,
        statusCode: 304,
        body: null,
        etag: hop.etag,
        error: null,
      };
    }

    return {
      ok: true,
      notModified: false,
      statusCode: hop.statusCode,
      body: hop.body,
      etag: hop.etag,
      error: null,
    };
  }
}

type HopResult =
  | { kind: 'ok'; statusCode: number; body: string; etag: string | null }
  | { kind: 'not_modified'; etag: string | null }
  | { kind: 'redirect'; statusCode: number; location: string | null }
  | { kind: 'error'; statusCode: number | null; error: string };

function fetchSingleHop(
  url: URL,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
  lookup: ReturnType<typeof createPinnedLookup>,
  testOverrides?: SafeFetchTestOverrides,
): Promise<HopResult> {
  return new Promise<HopResult>((resolve) => {
    let settled = false;
    let req: ReturnType<typeof https.request> | null = null;
    let resRef: import('node:http').IncomingMessage | null = null;

    const finish = (res: HopResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    const timer = setTimeout(() => {
      resRef?.destroy();
      req?.destroy();
      finish({ kind: 'error', statusCode: null, error: 'Calendar fetch timed out' });
    }, timeoutMs);

    req = https.request(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: testOverrides?.portOverrideForTest ?? 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        agent: false,
        lookup,
        servername: url.hostname,
        ca: testOverrides?.caForTest,
        headers,
      },
      (res) => {
        resRef = res;
        const statusCode = res.statusCode ?? 0;
        const rawEtag = res.headers.etag;
        const etag = Array.isArray(rawEtag) ? (rawEtag[0] ?? null) : (rawEtag ?? null);

        if (statusCode === 304) {
          res.resume();
          finish({ kind: 'not_modified', etag });
          return;
        }

        if (REDIRECT_STATUSES.has(statusCode)) {
          const rawLoc = res.headers.location;
          const location = Array.isArray(rawLoc) ? (rawLoc[0] ?? null) : (rawLoc ?? null);
          res.resume();
          finish({ kind: 'redirect', statusCode, location });
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          finish({
            kind: 'error',
            statusCode,
            error: `The calendar link answered ${statusCode}`,
          });
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            res.destroy();
            req?.destroy();
            finish({
              kind: 'error',
              statusCode,
              error: 'Calendar feed is too large (maximum 2 MB)',
            });
            return;
          }
          chunks.push(buf);
        });

        res.on('end', () => {
          if (settled) return;
          finish({
            kind: 'ok',
            statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
            etag,
          });
        });

        res.on('error', (err) => {
          finish({ kind: 'error', statusCode, error: clampError(err) });
        });
      },
    );

    req.on('error', (err) => {
      finish({ kind: 'error', statusCode: null, error: clampError(err) });
    });

    req.end();
  });
}

export const CALENDAR_FETCH_TRANSPORT = Symbol('CALENDAR_FETCH_TRANSPORT');

export interface CalendarFetchTransport {
  fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult>;
}

@Injectable()
export class DefaultCalendarFetchTransport implements CalendarFetchTransport {
  fetch(req: SafeFetchCalendarRequest): Promise<SafeFetchCalendarResult> {
    return safeFetchCalendar(req);
  }
}

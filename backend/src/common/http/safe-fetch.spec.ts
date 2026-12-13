import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertCalendarUrl,
  CALENDAR_FETCH_ACCEPT,
  CALENDAR_FETCH_USER_AGENT,
  safeFetchCalendar,
} from './safe-fetch.js';

// Static self-signed ECDSA certificate for `DNS:hooks.example.test` (unit tests only; no network).
const TEST_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg8F02shk/VGKQCUXT
WMlLGCNy9eiM1SC88zYCjZIIMAmhRANCAAQgBgUE1+FWugBp3+ViTzzx+ica9qLa
oxPeCuXT7GtJTNJADmtZMMa3s/gRIFyW5oFi+Xil+AFrEEttg0T882lg
-----END PRIVATE KEY-----`;

const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIBjzCCATWgAwIBAgIUUn5P4H446Z5mdQ9Ftnv400ahOaYwCgYIKoZIzj0EAwIw
HTEbMBkGA1UEAwwSaG9va3MuZXhhbXBsZS50ZXN0MCAXDTI2MTIwMzE0NDQyN1oY
DzIwOTUwNTE1MTQ0NDI3WjAdMRswGQYDVQQDDBJob29rcy5leGFtcGxlLnRlc3Qw
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQgBgUE1+FWugBp3+ViTzzx+ica9qLa
oxPeCuXT7GtJTNJADmtZMMa3s/gRIFyW5oFi+Xil+AFrEEttg0T882lgo1EwTzAd
BgNVHQ4EFgQUZkPEXrsTzSTV1kOg3AidRPXPaMcwDwYDVR0TAQH/BAUwAwEB/zAd
BgNVHREEFjAUghJob29rcy5leGFtcGxlLnRlc3QwCgYIKoZIzj0EAwIDSAAwRQIh
APPH74AIF9Z9GtDKvaIrst4iIpTGdjpQY5BoSehrYcu0AiBjvqICF3YQGvyZXcoq
o3LlvbhCffl9Z7UXlej+8+4fcA==
-----END CERTIFICATE-----`;

describe('safe-fetch (Phase 20, slice 1 — unit test 2)', () => {
  let server: https.Server;
  let port: number;
  let lastHeaders: Record<string, string | string[] | undefined> = {};

  beforeAll(async () => {
    server = https.createServer({ key: TEST_KEY_PEM, cert: TEST_CERT_PEM }, (req, res) => {
      lastHeaders = req.headers;

      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/calendar', ETag: '"v1"' });
        res.end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
        return;
      }

      if (req.url === '/not-modified') {
        res.writeHead(304, { ETag: '"v1"' });
        res.end();
        return;
      }

      if (req.url === '/redir-1') {
        res.writeHead(302, { Location: '/redir-2' });
        res.end();
        return;
      }
      if (req.url === '/redir-2') {
        res.writeHead(302, { Location: '/redir-3' });
        res.end();
        return;
      }
      if (req.url === '/redir-3') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }
      if (req.url === '/redir-4') {
        res.writeHead(302, { Location: '/redir-1' });
        res.end();
        return;
      }

      const slow = /^\/slow-(\d)$/.exec(req.url ?? '');
      if (slow) {
        const n = Number(slow[1]);
        setTimeout(() => {
          res.writeHead(302, { Location: n < 3 ? `/slow-${n + 1}` : '/ok' });
          res.end();
        }, 150);
        return;
      }

      if (req.url === '/redir-private') {
        res.writeHead(302, { Location: 'https://169.254.169.254/latest/meta-data' });
        res.end();
        return;
      }

      if (req.url === '/too-big') {
        res.writeHead(200, { 'Content-Type': 'text/calendar' });
        // > 2 MB
        res.end(Buffer.alloc(2 * 1024 * 1024 + 128, 0x41));
        return;
      }

      res.writeHead(500);
      res.end('fail');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('refuses http, non-443 port, credentials, IP address, localhost, and internal domains', () => {
    const bad = [
      'http://hooks.example.test/cal.ics',
      'https://hooks.example.test:8443/cal.ics',
      'https://user:pass@hooks.example.test/cal.ics',
      'https://127.0.0.1/cal.ics',
      'https://169.254.169.254/cal.ics',
      'https://localhost/cal.ics',
      'https://calendar.internal/cal.ics',
      'https://calendar.local/cal.ics',
    ];
    for (const url of bad) {
      expect(() => assertCalendarUrl(url), url).toThrow();
    }
    try {
      assertCalendarUrl('http://hooks.example.test/cal.ics');
      expect.unreachable('expected assertCalendarUrl to throw');
    } catch (err: any) {
      expect(err.details?.[0]?.message).toMatch(/Calendar link must use https:\/\//);
    }
  });

  it('refuses a domain resolving to a private IP and never leaks the IP in the error', async () => {
    const res = await safeFetchCalendar(
      { url: 'https://hooks.example.test/ok' },
      {
        lookupAll: async () => [{ address: '10.0.0.5', family: 4 }],
        portOverrideForTest: port,
        caForTest: TEST_CERT_PEM,
      },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('did not resolve to a public address');
    expect(res.error).not.toContain('10.0.0.5');
  });

  it('allows up to 3 redirects, refuses a 4th redirect, and refuses a redirect to a private address', async () => {
    const overrides = {
      lookupAll: async () => [{ address: '127.0.0.1', family: 4 as const }],
      allowBlockedAddressesForTest: true,
      portOverrideForTest: port,
      caForTest: TEST_CERT_PEM,
    };

    // 3 redirects -> ok
    const ok3 = await safeFetchCalendar({ url: 'https://hooks.example.test/redir-1' }, overrides);
    expect(ok3.ok).toBe(true);
    expect(ok3.body).toContain('BEGIN:VCALENDAR');

    // 4th redirect -> fails
    const fail4 = await safeFetchCalendar({ url: 'https://hooks.example.test/redir-4' }, overrides);
    expect(fail4.ok).toBe(false);
    expect(fail4.error).toMatch(/too many redirects/i);

    // Redirect to private IP -> fails
    const failPriv = await safeFetchCalendar(
      { url: 'https://hooks.example.test/redir-private' },
      overrides,
    );
    expect(failPriv.ok).toBe(false);
    expect(failPriv.error).toMatch(/domain name, not an IP address/i);
  });

  it('fails when body exceeds 2 MB, treats 304 as no change, and sends only allowed headers', async () => {
    const overrides = {
      lookupAll: async () => [{ address: '127.0.0.1', family: 4 as const }],
      allowBlockedAddressesForTest: true,
      portOverrideForTest: port,
      caForTest: TEST_CERT_PEM,
    };

    // > 2 MB fails
    const big = await safeFetchCalendar({ url: 'https://hooks.example.test/too-big' }, overrides);
    expect(big.ok).toBe(false);
    expect(big.error).toMatch(/too large/i);

    // 304 counts as no change & sends If-None-Match + allowed headers only
    lastHeaders = {};
    const nm = await safeFetchCalendar(
      { url: 'https://hooks.example.test/not-modified', etag: '"v1"' },
      overrides,
    );
    expect(nm.ok).toBe(true);
    expect(nm.notModified).toBe(true);
    expect(nm.etag).toBe('"v1"');

    expect(lastHeaders['user-agent']).toBe(CALENDAR_FETCH_USER_AGENT);
    expect(lastHeaders['accept']).toBe(CALENDAR_FETCH_ACCEPT);
    expect(lastHeaders['if-none-match']).toBe('"v1"');
    expect(lastHeaders['cookie']).toBeUndefined();
    expect(lastHeaders['authorization']).toBeUndefined();
    const sentNames = Object.keys(lastHeaders).sort();
    expect(sentNames).toEqual(['accept', 'connection', 'host', 'if-none-match', 'user-agent']);
  });

  // Fixed after review (Claude)
  it('checks the saved link itself, and the deadline covers every redirect', async () => {
    const overrides = {
      lookupAll: async () => [{ address: '127.0.0.1', family: 4 as const }],
      allowBlockedAddressesForTest: true,
      portOverrideForTest: port,
      caForTest: TEST_CERT_PEM,
    };

    const plain = await safeFetchCalendar({ url: 'http://hooks.example.test/ok' }, overrides);
    expect(plain.ok).toBe(false);
    expect(plain.error).toMatch(/https:\/\//);

    // Three redirects of 150 ms each: every hop fits in 300 ms, the whole fetch doesn't.
    const slow = await safeFetchCalendar(
      { url: 'https://hooks.example.test/slow-1', timeoutMs: 300 },
      overrides,
    );
    expect(slow.ok).toBe(false);
    expect(slow.error).toMatch(/timed out/i);
  });
});

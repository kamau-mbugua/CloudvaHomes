import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertWebhookUrl,
  isBlockedAddress,
  sendWebhook,
  WEBHOOK_EXCERPT_MAX_BYTES,
  WEBHOOK_MAX_RESPONSE_BYTES,
} from './safe-webhook-request.js';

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

describe('safe-webhook-request', () => {
  describe('assertWebhookUrl', () => {
    it('accepts valid public https URLs on the default port 443', () => {
      expect(assertWebhookUrl('https://hooks.example.com/kodihq').toString()).toBe(
        'https://hooks.example.com/kodihq',
      );
      expect(assertWebhookUrl('https://hooks.example.co.ke:443/v1?x=1').toString()).toBe(
        'https://hooks.example.co.ke/v1?x=1',
      );
    });

    it('rejects http, non-443 ports, credentials, IP literals, localhost, local suffixes and >2048 chars', () => {
      const invalidCases = [
        '',
        '   ',
        'not-a-url',
        'http://hooks.example.com/kodihq',
        'ftp://hooks.example.com/kodihq',
        'https://hooks.example.com:8443/kodihq',
        'https://hooks.example.com:80/kodihq',
        'https://user:secret@hooks.example.com/kodihq',
        'https://user@hooks.example.com/kodihq',
        'https://127.0.0.1/kodihq',
        'https://169.254.169.254/latest/meta-data',
        'https://93.184.216.34/kodihq',
        'https://2130706433/kodihq', // decimal IPv4 canonicalized by URL
        'https://[::1]/kodihq',
        'https://[2606:2800:220:1:248:1893:25c8:1946]/kodihq',
        'https://localhost/kodihq',
        'https://localhost./kodihq',
        'https://sub.localhost/kodihq',
        'https://erp.internal/kodihq',
        'https://nas.local/kodihq',
        'https://router.home.arpa/kodihq',
        'https://intranet/kodihq',
        `https://hooks.example.com/${'x'.repeat(2040)}`,
      ];

      for (const candidate of invalidCases) {
        expect(() => assertWebhookUrl(candidate), `Expected rejection for: ${candidate}`).toThrow();
      }
    });
  });

  describe('isBlockedAddress', () => {
    it('blocks every private, loopback, link-local, metadata, CGNAT, multicast, doc and reserved IPv4/IPv6 range', () => {
      const blocked = [
        // IPv4
        '0.0.0.0',
        '0.12.34.56',
        '10.0.0.1',
        '10.255.255.254',
        '100.64.0.1',
        '100.127.255.254',
        '127.0.0.1',
        '127.255.255.254',
        '169.254.0.1',
        '169.254.169.254', // AWS/GCP/Azure metadata
        '172.16.0.1',
        '172.31.255.254',
        '192.0.0.1',
        '192.0.2.1',
        '192.88.99.1',
        '192.168.0.1',
        '192.168.255.254',
        '198.18.0.1',
        '198.51.100.1',
        '203.0.113.1',
        '224.0.0.1',
        '240.0.0.1',
        '255.255.255.255',
        // IPv6
        '::',
        '::1',
        '100::1',
        '64:ff9b::1',
        '64:ff9b:1::1',
        '2001::1',
        '2001:2::1',
        '2001:db8::1',
        '2002::1',
        'fc00::1',
        'fd00:ec2::254', // cloud IPv6 metadata
        'fe80::1',
        'ff02::1',
        // IPv4-mapped & compatible IPv6
        '::ffff:127.0.0.1',
        '::ffff:10.0.0.5',
        '::ffff:169.254.169.254',
        '::ffff:192.168.1.10',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '::127.0.0.1',
        'not-an-ip',
      ];

      for (const ip of blocked) {
        expect(isBlockedAddress(ip), `Expected ${ip} to be blocked`).toBe(true);
      }
    });

    it('allows global unicast public IPv4 and IPv6 addresses', () => {
      const allowed = [
        '93.184.216.34',
        '1.1.1.1',
        '8.8.8.8',
        '172.15.255.254',
        '172.32.0.1',
        '100.63.255.254',
        '100.128.0.1',
        '2606:2800:220:1:248:1893:25c8:1946',
        '2606:4700:4700::1111',
        '::ffff:93.184.216.34',
      ];

      for (const ip of allowed) {
        expect(isBlockedAddress(ip), `Expected ${ip} to be allowed`).toBe(false);
      }
    });
  });

  describe('sendWebhook DNS lookup & local HTTPS behavior (no external network)', () => {
    let server: https.Server;
    let port = 0;
    let tcpConnections = 0;
    let redirectTargetHit = false;
    const receivedRequests: {
      path: string;
      headers: Record<string, string | string[] | undefined>;
      body: Buffer;
    }[] = [];

    beforeAll(async () => {
      server = https.createServer({ key: TEST_KEY_PEM, cert: TEST_CERT_PEM }, (req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const urlPath = req.url ?? '/';
          receivedRequests.push({
            path: urlPath,
            headers: req.headers,
            body: Buffer.concat(chunks),
          });

          if (urlPath === '/ok') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"received":true}');
            return;
          }
          if (urlPath === '/redirect') {
            res.writeHead(302, { Location: 'https://hooks.example.test/redirect-target' });
            res.end('Redirecting');
            return;
          }
          if (urlPath === '/redirect-target') {
            redirectTargetHit = true;
            res.writeHead(200);
            res.end('should-never-hit');
            return;
          }
          if (urlPath === '/huge') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            const chunk = Buffer.alloc(32 * 1024, 'x');
            // Write 256 KB total (> 64 KB cap); ignore EPIPE/ERR_STREAM_DESTROYED once client destroys socket.
            res.on('error', () => undefined);
            for (let i = 0; i < 8; i++) {
              if (res.destroyed) break;
              res.write(chunk);
            }
            if (!res.destroyed) res.end();
            return;
          }
          if (urlPath === '/slow') {
            setTimeout(() => {
              if (!res.destroyed) {
                res.writeHead(200);
                res.end('too-late');
              }
            }, 400);
            return;
          }
          res.writeHead(500);
          res.end('boom');
        });
      });

      server.on('connection', () => {
        tcpConnections++;
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          port = (server.address() as AddressInfo).port;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('refuses https://localhost and 127.0.0.1.nip.io before opening any TCP socket', async () => {
      const beforeConnections = tcpConnections;
      let lookupCalledForLocalhost = false;

      const localhostRes = await sendWebhook(
        {
          url: 'https://localhost/ok',
          event: 'ping',
          deliveryId: 'del-localhost',
          signature: 't=1,v1=deadbeef',
          body: Buffer.from('{}'),
        },
        {
          lookupAll: async () => {
            lookupCalledForLocalhost = true;
            return [{ address: '127.0.0.1', family: 4 }];
          },
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );
      expect(localhostRes.ok).toBe(false);
      expect(localhostRes.statusCode).toBeNull();
      expect(lookupCalledForLocalhost).toBe(false);

      // Real address check (without allowBlockedAddressesForTest) MUST refuse 127.0.0.1!
      const nipRes = await sendWebhook(
        {
          url: 'https://127.0.0.1.nip.io/ok',
          event: 'ping',
          deliveryId: 'del-nip',
          signature: 't=1,v1=deadbeef',
          body: Buffer.from('{}'),
        },
        {
          lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );
      expect(nipRes.ok).toBe(false);
      expect(nipRes.statusCode).toBeNull();
      expect(nipRes.error).toBe('127.0.0.1.nip.io did not resolve to a public address');
      expect(tcpConnections).toBe(beforeConnections);
    });

    it('refuses when ANY resolved DNS record is blocked even if the first record is public', async () => {
      const beforeConnections = tcpConnections;

      const mixedRes = await sendWebhook(
        {
          url: 'https://hooks.example.test/ok',
          event: 'payment.received',
          deliveryId: 'del-mixed',
          signature: 't=1,v1=deadbeef',
          body: Buffer.from('{}'),
        },
        {
          lookupAll: async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '169.254.169.254', family: 4 },
          ],
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );

      expect(mixedRes.ok).toBe(false);
      expect(mixedRes.statusCode).toBeNull();
      expect(mixedRes.error).toMatch(/did not resolve to a public address/);
      expect(mixedRes.error).not.toContain('169.254.169.254');
      expect(tcpConnections).toBe(beforeConnections);
    });

    it('sends exact KodiHQ headers and raw body bytes over TLS when reached via test-only override', async () => {
      const rawBody = Buffer.from('{"id":"evt_1","type":"ping"}', 'utf8');
      const res = await sendWebhook(
        {
          url: 'https://hooks.example.test/ok',
          event: 'ping',
          deliveryId: 'del-200',
          signature: 't=1700000000,v1=abcd',
          body: rawBody,
        },
        {
          lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
          allowBlockedAddressesForTest: true,
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );

      expect(res.ok).toBe(true);
      expect(res.statusCode).toBe(200);
      expect(res.responseExcerpt).toBe('{"received":true}');

      const last = receivedRequests[receivedRequests.length - 1]!;
      expect(last.path).toBe('/ok');
      expect(last.body.equals(rawBody)).toBe(true);
      expect(last.headers['content-type']).toBe('application/json');
      expect(last.headers['user-agent']).toBe('KodiHQ-Webhooks/1');
      expect(last.headers['x-kodihq-event']).toBe('ping');
      expect(last.headers['x-kodihq-delivery']).toBe('del-200');
      expect(last.headers['x-kodihq-signature']).toBe('t=1700000000,v1=abcd');
      expect(last.headers['authorization']).toBeUndefined();
      expect(last.headers['cookie']).toBeUndefined();
    });

    it('treats 3xx as a failure and never follows the Location header', async () => {
      redirectTargetHit = false;
      const res = await sendWebhook(
        {
          url: 'https://hooks.example.test/redirect',
          event: 'ping',
          deliveryId: 'del-302',
          signature: 't=1700000000,v1=abcd',
          body: Buffer.from('{}'),
        },
        {
          lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
          allowBlockedAddressesForTest: true,
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );

      expect(res.ok).toBe(false);
      expect(res.statusCode).toBe(302);
      expect(res.error).toMatch(/redirects are not followed/i);
      expect(redirectTargetHit).toBe(false);
    });

    it('caps response reading at 64 KB and truncates the stored excerpt to <= 1 KB', async () => {
      const res = await sendWebhook(
        {
          url: 'https://hooks.example.test/huge',
          event: 'ping',
          deliveryId: 'del-huge',
          signature: 't=1700000000,v1=abcd',
          body: Buffer.from('{}'),
        },
        {
          lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
          allowBlockedAddressesForTest: true,
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );

      expect(WEBHOOK_MAX_RESPONSE_BYTES).toBe(64 * 1024);
      expect(res.ok).toBe(true);
      expect(res.statusCode).toBe(200);
      expect(res.responseExcerpt).not.toBeNull();
      expect(Buffer.byteLength(res.responseExcerpt!, 'utf8')).toBe(WEBHOOK_EXCERPT_MAX_BYTES);
    });

    it('aborts requests exceeding the total timeout', async () => {
      const res = await sendWebhook(
        {
          url: 'https://hooks.example.test/slow',
          event: 'ping',
          deliveryId: 'del-slow',
          signature: 't=1700000000,v1=abcd',
          body: Buffer.from('{}'),
          timeoutMs: 100,
        },
        {
          lookupAll: async () => [{ address: '127.0.0.1', family: 4 }],
          allowBlockedAddressesForTest: true,
          portOverrideForTest: port,
          caForTest: TEST_CERT_PEM,
        },
      );

      expect(res.ok).toBe(false);
      expect(res.statusCode).toBeNull();
      expect(res.error).toMatch(/timed out/i);
    });
  });
});

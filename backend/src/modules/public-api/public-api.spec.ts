import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors/app-error.js';
import { sha256 } from '../auth/crypto.js';
import {
  allowedApiKeyScopesForKind,
  apiKeyScopeCatalogueForKind,
  generateApiKeySecret,
  readApiKeyScopesForKind,
  resolveApiKeyScopes,
  scopesEqual,
} from '../api-keys/api-keys.rules.js';
import { decodeCursor, encodeCursor } from './cursor.js';
import { buildPublicIdempotencyKey, parsePublicIdempotencyKey } from './idempotency.js';

describe('public API cursor encode/decode', () => {
  it('round-trips a UUID through base64url', () => {
    const id = '01950f12-3456-789a-bcde-f0123456789a';
    const cursor = encodeCursor(id);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor)).toBe(id);
  });

  it('normalises upper-case UUID cursors to lower-case', () => {
    const upper = '01950F12-3456-789A-BCDE-F0123456789A';
    const cursor = encodeCursor(upper);
    expect(decodeCursor(cursor)).toBe(upper.toLowerCase());
  });

  it('rejects empty, non-base64url, and non-UUID cursors with 422', () => {
    const badInputs = [
      '',
      'not-a-uuid!!!',
      Buffer.from('hello-world', 'utf8').toString('base64url'),
      Buffer.from('12345', 'utf8').toString('base64url'),
      `${encodeCursor('01950f12-3456-789a-bcde-f0123456789a')}==`,
    ];

    for (const bad of badInputs) {
      expect(() => decodeCursor(bad)).toThrowError(AppError);
      try {
        decodeCursor(bad);
      } catch (err) {
        expect((err as AppError).status).toBe(422);
      }
    }
  });
});

describe('API key generation and hashing', () => {
  it('generates khq_ + 32 random bytes in base64url, a 12-char prefix, and matching SHA-256 hash', () => {
    const first = generateApiKeySecret();
    const second = generateApiKeySecret();

    expect(first.secret.startsWith('khq_')).toBe(true);
    // 32 bytes in unpadded base64url = 43 chars -> total 4 + 43 = 47 chars.
    expect(first.secret).toHaveLength(47);
    expect(first.secret.slice(4)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.prefix).toBe(first.secret.slice(0, 12));
    expect(first.prefix).toHaveLength(12);
    expect(first.secretHash).toBe(sha256(first.secret));
    expect(first.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.secret).not.toBe(first.secret);
    expect(second.secretHash).not.toBe(first.secretHash);
  });
});

describe('API key scope catalogue and validation per OrgKind (read + write)', () => {
  it('offers read scopes plus payments:create and maintenance:create marked access=write per OrgKind', () => {
    const landlordAllowed = allowedApiKeyScopesForKind('LANDLORD');
    const agencyAllowed = allowedApiKeyScopesForKind('AGENCY');
    const hostAllowed = allowedApiKeyScopesForKind('HOST');

    expect(landlordAllowed).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'payments:create',
      'vacancies:view',
      'applicants:view',
      'maintenance:view',
      'maintenance:create',
    ]);
    expect(agencyAllowed).toEqual([
      'remittances:view',
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'payments:create',
      'vacancies:view',
      'applicants:view',
      'maintenance:view',
      'maintenance:create',
    ]);
    expect(hostAllowed).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'payments:create',
      'bookings:view',
      'maintenance:view',
      'maintenance:create',
    ]);

    const hostGroups = apiKeyScopeCatalogueForKind('HOST');
    const perms = hostGroups.flatMap((g) => g.permissions);
    expect(perms.map((p) => p.key)).toEqual(hostAllowed);
    expect(perms.filter((p) => p.access === 'write').map((p) => p.key)).toEqual([
      'payments:create',
      'maintenance:create',
    ]);
    expect(perms.filter((p) => p.access === 'read').map((p) => p.key)).toEqual(
      readApiKeyScopesForKind('HOST'),
    );
    expect(hostGroups.some((g) => g.group === 'vacancies')).toBe(false);
  });

  it('defaults omitted scopes to read scopes only, and accepts write scopes with or without matching read scopes', () => {
    expect(resolveApiKeyScopes(undefined, 'LANDLORD')).toEqual(readApiKeyScopesForKind('LANDLORD'));
    expect(resolveApiKeyScopes(undefined, 'LANDLORD')).not.toContain('payments:create');
    expect(resolveApiKeyScopes(undefined, 'LANDLORD')).not.toContain('maintenance:create');

    // Write scopes do not require the matching :view scope
    expect(resolveApiKeyScopes(['payments:create'], 'LANDLORD')).toEqual(['payments:create']);
    expect(resolveApiKeyScopes(['maintenance:create', 'payments:create'], 'HOST')).toEqual([
      'payments:create',
      'maintenance:create',
    ]);

    expect(
      resolveApiKeyScopes(['payments:view', 'properties:view', 'payments:view'], 'LANDLORD'),
    ).toEqual(['properties:view', 'payments:view']);
    expect(scopesEqual(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(scopesEqual(['a', 'b'], ['a'])).toBe(false);
  });

  it('rejects empty scopes, non-offered write scopes, unknown scopes, and wrong-kind scopes with 422', () => {
    const badCases: Array<[string[], 'LANDLORD' | 'AGENCY' | 'HOST']> = [
      [[], 'LANDLORD'],
      [['bookings:view'], 'LANDLORD'],
      [['bookings:view'], 'AGENCY'],
      [['vacancies:view'], 'HOST'],
      [['properties:update'], 'HOST'],
      [['invoices:create'], 'LANDLORD'],
      [['payments:refund'], 'LANDLORD'],
      [['unknown:view'], 'LANDLORD'],
    ];

    for (const [scopes, kind] of badCases) {
      expect(() => resolveApiKeyScopes(scopes, kind)).toThrowError(AppError);
      try {
        resolveApiKeyScopes(scopes, kind);
      } catch (err) {
        expect((err as AppError).status).toBe(422);
      }
    }
  });

  it('marks opt-in read scopes (applicants:view, remittances:view) and write scopes defaultOn=false and omits them when scopes are unset', () => {
    const landlordPerms = apiKeyScopeCatalogueForKind('LANDLORD').flatMap((g) => g.permissions);
    const agencyPerms = apiKeyScopeCatalogueForKind('AGENCY').flatMap((g) => g.permissions);
    const hostPerms = apiKeyScopeCatalogueForKind('HOST').flatMap((g) => g.permissions);

    expect(landlordPerms.filter((p) => !p.defaultOn).map((p) => p.key)).toEqual([
      'payments:create',
      'applicants:view',
      'maintenance:create',
    ]);
    expect(agencyPerms.filter((p) => !p.defaultOn).map((p) => p.key)).toEqual([
      'remittances:view',
      'payments:create',
      'applicants:view',
      'maintenance:create',
    ]);
    expect(hostPerms.filter((p) => !p.defaultOn).map((p) => p.key)).toEqual([
      'payments:create',
      'maintenance:create',
    ]);

    expect(resolveApiKeyScopes(undefined, 'LANDLORD')).not.toContain('applicants:view');
    expect(resolveApiKeyScopes(undefined, 'AGENCY')).not.toContain('applicants:view');
    expect(resolveApiKeyScopes(undefined, 'AGENCY')).not.toContain('remittances:view');
    expect(() => resolveApiKeyScopes(['remittances:view'], 'LANDLORD')).toThrowError(AppError);
    expect(() => resolveApiKeyScopes(['applicants:view'], 'HOST')).toThrowError(AppError);
  });
});

describe('public API Idempotency-Key validation and stored-key builder', () => {
  it('accepts 1–100 visible ASCII characters (including the 100-char boundary) and builds api:<apiKeyId>:<key>', () => {
    const keyId = '01950f12-3456-789a-bcde-f0123456789a';
    expect(parsePublicIdempotencyKey('!~abc-123_XYZ:456')).toBe('!~abc-123_XYZ:456');

    const boundary100 = 'k'.repeat(100);
    expect(parsePublicIdempotencyKey(boundary100)).toBe(boundary100);
    expect(buildPublicIdempotencyKey(keyId, 'pay-001')).toBe(`api:${keyId}:pay-001`);
  });

  it('rejects missing, empty, >100 chars, leading/trailing/inner spaces, control chars, and non-ASCII with 422 naming Idempotency-Key', () => {
    const badKeys: Array<string | undefined> = [
      undefined,
      '',
      'k'.repeat(101),
      'abc def',
      ' leading',
      'trailing ',
      'tab\there',
      'newline\nhere',
      'kes-¢-100',
      'emoji-🔑',
    ];

    for (const bad of badKeys) {
      try {
        parsePublicIdempotencyKey(bad);
        expect.unreachable(`Expected "${String(bad)}" to be rejected`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.status).toBe(422);
        expect(appErr.details).toEqual(
          expect.arrayContaining([expect.objectContaining({ field: 'Idempotency-Key' })]),
        );
      }
    }
  });
});

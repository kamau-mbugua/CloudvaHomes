import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors/app-error.js';
import { sha256 } from '../auth/crypto.js';
import {
  allowedApiKeyScopesForKind,
  apiKeyScopeCatalogueForKind,
  generateApiKeySecret,
  resolveApiKeyScopes,
  scopesEqual,
} from '../api-keys/api-keys.rules.js';
import { decodeCursor, encodeCursor } from './cursor.js';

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

describe('API key scope catalogue and validation per OrgKind', () => {
  it('offers vacancies:view (not bookings:view) for LANDLORD and AGENCY, and bookings:view (not vacancies:view) for HOST', () => {
    const landlordScopes = allowedApiKeyScopesForKind('LANDLORD');
    const agencyScopes = allowedApiKeyScopesForKind('AGENCY');
    const hostScopes = allowedApiKeyScopesForKind('HOST');

    expect(landlordScopes).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'vacancies:view',
      'maintenance:view',
    ]);
    expect(agencyScopes).toEqual(landlordScopes);
    expect(hostScopes).toEqual([
      'properties:view',
      'units:view',
      'tenants:view',
      'tenancies:view',
      'invoices:view',
      'payments:view',
      'bookings:view',
      'maintenance:view',
    ]);

    const hostGroups = apiKeyScopeCatalogueForKind('HOST');
    expect(hostGroups.flatMap((g) => g.permissions.map((p) => p.key))).toEqual(hostScopes);
    expect(hostGroups.some((g) => g.group === 'vacancies')).toBe(false);
  });

  it('defaults omitted scopes to all read scopes for the organisation kind and deduplicates valid subsets', () => {
    expect(resolveApiKeyScopes(undefined, 'LANDLORD')).toEqual(
      allowedApiKeyScopesForKind('LANDLORD'),
    );
    expect(
      resolveApiKeyScopes(['payments:view', 'properties:view', 'payments:view'], 'LANDLORD'),
    ).toEqual(['properties:view', 'payments:view']);
    expect(scopesEqual(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(scopesEqual(['a', 'b'], ['a'])).toBe(false);
  });

  it('rejects empty scopes, write scopes, unknown scopes, and wrong-kind scopes with 422', () => {
    const badCases: Array<[string[], 'LANDLORD' | 'AGENCY' | 'HOST']> = [
      [[], 'LANDLORD'],
      [['bookings:view'], 'LANDLORD'],
      [['bookings:view'], 'AGENCY'],
      [['vacancies:view'], 'HOST'],
      [['payments:create'], 'LANDLORD'],
      [['properties:update'], 'HOST'],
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
});

import { AppError } from '../../common/errors/app-error.js';
import type { OrgKind } from '../../generated/prisma/client.js';
import { API_KEY_PREFIX } from '../auth/auth.guard.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { PERMISSION_CATALOGUE, type PermissionGroup } from '../roles/permissions.js';

export const MAX_ACTIVE_API_KEYS = 10;
export const API_KEY_DISPLAY_PREFIX_LEN = 12;

const COMMON_PUBLIC_READ_SCOPES = [
  'properties:view',
  'units:view',
  'tenants:view',
  'tenancies:view',
  'invoices:view',
  'payments:view',
  'maintenance:view',
] as const;

export interface GeneratedApiKeySecret {
  /** Shown once on create/rotate: `khq_` + 32 random bytes as base64url. */
  secret: string;
  /** First 12 characters of `secret`, safe to display in lists and audit logs. */
  prefix: string;
  /** SHA-256 hex digest of `secret`, stored in `api_keys.secretHash`. */
  secretHash: string;
}

export function generateApiKeySecret(): GeneratedApiKeySecret {
  const secret = `${API_KEY_PREFIX}${randomToken()}`;
  return {
    secret,
    prefix: secret.slice(0, API_KEY_DISPLAY_PREFIX_LEN),
    secretHash: sha256(secret),
  };
}

/** Allowed public API read scopes for an organisation kind, in catalogue order. */
export function allowedApiKeyScopesForKind(kind: OrgKind): string[] {
  const allowed = new Set<string>(COMMON_PUBLIC_READ_SCOPES);
  if (kind === 'HOST') {
    allowed.add('bookings:view');
  } else {
    allowed.add('vacancies:view');
  }
  return PERMISSION_CATALOGUE.flatMap((g) =>
    g.permissions.filter((p) => allowed.has(p.key)).map((p) => p.key),
  );
}

/** Grouped and labelled public API scopes offered to an organisation of `kind`. */
export function apiKeyScopeCatalogueForKind(kind: OrgKind): PermissionGroup[] {
  const allowed = new Set(allowedApiKeyScopesForKind(kind));
  return PERMISSION_CATALOGUE.map((g) => ({
    group: g.group,
    label: g.label,
    permissions: g.permissions.filter((p) => allowed.has(p.key)),
  })).filter((g) => g.permissions.length > 0);
}

/**
 * Validates and normalises requested scopes (or defaults `undefined` to all allowed read scopes
 * for `kind`). Throws 422 when empty or containing any unknown, write, or wrong-kind scope.
 */
export function resolveApiKeyScopes(rawScopes: string[] | undefined, kind: OrgKind): string[] {
  const allowedOrdered = allowedApiKeyScopesForKind(kind);
  if (rawScopes === undefined) return allowedOrdered;
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw AppError.fieldInvalid('scopes', 'Select at least one scope for the API key');
  }
  const allowedSet = new Set(allowedOrdered);
  const invalid = rawScopes.filter((s) => typeof s !== 'string' || !allowedSet.has(s));
  if (invalid.length > 0) {
    throw AppError.fieldInvalid(
      'scopes',
      `Unsupported scope(s) for this organisation: ${invalid.join(', ')}`,
    );
  }
  const requested = new Set(rawScopes);
  return allowedOrdered.filter((s) => requested.has(s));
}

export function cleanApiKeyName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 60) {
    throw AppError.fieldInvalid('name', 'Enter a name between 1 and 60 characters');
  }
  return trimmed;
}

export function scopesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((s) => setB.has(s));
}

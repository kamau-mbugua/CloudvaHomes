import { AppError } from '../../common/errors/app-error.js';
import type { OrgKind } from '../../generated/prisma/client.js';
import { API_KEY_PREFIX } from '../auth/auth.guard.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { PERMISSION_CATALOGUE } from '../roles/permissions.js';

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

const COMMON_PUBLIC_WRITE_SCOPES = ['payments:create', 'maintenance:create'] as const;
const PUBLIC_WRITE_SCOPE_SET = new Set<string>(COMMON_PUBLIC_WRITE_SCOPES);

/** Opt-in read scopes: offered in the catalogue with `defaultOn: false` and omitted when `scopes` is unset. */
const OPT_IN_PUBLIC_READ_SCOPES = ['applicants:view', 'remittances:view'] as const;
const OPT_IN_PUBLIC_READ_SCOPE_SET = new Set<string>(OPT_IN_PUBLIC_READ_SCOPES);

export type ApiKeyScopeAccess = 'read' | 'write';

export interface ApiKeyScopeGroup {
  group: string;
  label: string;
  permissions: { key: string; label: string; access: ApiKeyScopeAccess; defaultOn: boolean }[];
}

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

/** Read-only public API scopes for an organisation kind, in catalogue order (the default set). */
export function readApiKeyScopesForKind(kind: OrgKind): string[] {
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

/** Every public API scope (read + write) offered to an organisation of `kind`, in catalogue order. */
export function allowedApiKeyScopesForKind(kind: OrgKind): string[] {
  const allowed = new Set<string>([...COMMON_PUBLIC_READ_SCOPES, ...COMMON_PUBLIC_WRITE_SCOPES]);
  if (kind === 'HOST') {
    allowed.add('bookings:view');
  } else {
    allowed.add('vacancies:view');
    allowed.add('applicants:view');
    if (kind === 'AGENCY') {
      allowed.add('remittances:view');
    }
  }
  return PERMISSION_CATALOGUE.flatMap((g) =>
    g.permissions.filter((p) => allowed.has(p.key)).map((p) => p.key),
  );
}

/** Grouped and labelled public API scopes offered to an organisation of `kind`, tagged read/write and `defaultOn`. */
export function apiKeyScopeCatalogueForKind(kind: OrgKind): ApiKeyScopeGroup[] {
  const allowed = new Set(allowedApiKeyScopesForKind(kind));
  return PERMISSION_CATALOGUE.map((g) => ({
    group: g.group,
    label: g.label,
    permissions: g.permissions
      .filter((p) => allowed.has(p.key))
      .map((p) => {
        const isWrite = PUBLIC_WRITE_SCOPE_SET.has(p.key);
        return {
          key: p.key,
          label: p.label,
          access: (isWrite ? 'write' : 'read') as ApiKeyScopeAccess,
          defaultOn: !isWrite && !OPT_IN_PUBLIC_READ_SCOPE_SET.has(p.key),
        };
      }),
  })).filter((g) => g.permissions.length > 0);
}

/**
 * Validates and normalises requested scopes. Omitting `rawScopes` (`undefined`) grants read scopes
 * only — a key never receives a write scope unless an owner explicitly selects it.
 */
export function resolveApiKeyScopes(rawScopes: string[] | undefined, kind: OrgKind): string[] {
  if (rawScopes === undefined) return readApiKeyScopesForKind(kind);
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw AppError.fieldInvalid('scopes', 'Select at least one scope for the API key');
  }
  const allowedOrdered = allowedApiKeyScopesForKind(kind);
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

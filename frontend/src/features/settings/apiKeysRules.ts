import { displayName } from '../../lib/auth/permissions';
import type { AuditEntry, PermissionGroup, Session } from '../../lib/auth/types';
import { samePermissions } from './permissionMatrix';

export interface ApiKeyItem {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdBy: { id: string; name: string };
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface IssuedApiKey extends ApiKeyItem {
  secret: string;
}

/** True only when the signed-in person is an Owner of the currently active organisation. */
export function isActiveOrgOwner(
  session: Pick<Session, 'activeOrganization' | 'organizations'> | null | undefined,
): boolean {
  const activeOrgId = session?.activeOrganization?.id;
  if (!activeOrgId) return false;
  return session.organizations.some((m) => m.id === activeOrgId && m.isOwner);
}

/** Every scope key offered in `groups`, in catalogue order (read + write). */
export function allOfferedScopeKeys(groups: readonly PermissionGroup[]): string[] {
  return groups.flatMap((g) => g.permissions.map((p) => p.key));
}

/** Read-only scope keys offered in `groups`, in catalogue order. */
export function readScopeKeys(groups: readonly PermissionGroup[]): string[] {
  return groups.flatMap((g) =>
    g.permissions.filter((p) => p.access !== 'write').map((p) => p.key),
  );
}

/** Default scope selection when creating a new API key: default-on read scopes ticked, opt-in & write scopes unticked. */
export function defaultSelectedScopes(groups: readonly PermissionGroup[]): Set<string> {
  return new Set(
    groups.flatMap((g) =>
      g.permissions
        .filter((p) => p.access !== 'write' && p.defaultOn !== false)
        .map((p) => p.key),
    ),
  );
}

/** Maps each permission key in `groups` to its human-readable label. */
export function scopeLabelMap(groups: readonly PermissionGroup[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of groups) {
    for (const p of g.permissions) {
      out.set(p.key, p.label);
    }
  }
  return out;
}

/** Concise label for the scopes column in the API keys table, calling out write scopes explicitly. */
export function describeApiKeyScopes(
  scopes: readonly string[],
  groups: readonly PermissionGroup[],
): string {
  // Opt-in read scopes (`defaultOn: false`) are left out of "All read scopes" and always named,
  // so keys made before one existed read the same and personal-data scopes stay visible.
  const allRead = [...defaultSelectedScopes(groups)];
  const writeSet = new Set(
    groups.flatMap((g) => g.permissions.filter((p) => p.access === 'write').map((p) => p.key)),
  );
  const optInSet = new Set(
    groups.flatMap((g) => g.permissions.filter((p) => p.defaultOn === false).map((p) => p.key)),
  );
  const labels = scopeLabelMap(groups);
  const named = (keys: readonly string[]) => keys.map((s) => labels.get(s) ?? s);

  const selectedRead = scopes.filter((s) => !writeSet.has(s) && !optInSet.has(s));
  const selectedOptIn = scopes.filter((s) => optInSet.has(s));
  const selectedWrite = scopes.filter((s) => writeSet.has(s));

  const parts: string[] = [];
  if (selectedRead.length > 0 || selectedOptIn.length > 0) {
    const read =
      allRead.length > 0 && samePermissions(selectedRead, allRead)
        ? [`All read scopes (${allRead.length})`]
        : named(selectedRead);
    parts.push([...read, ...named(selectedOptIn)].join(', '));
  }
  if (selectedWrite.length > 0) {
    parts.push(
      `Can make changes: ${selectedWrite.map((s) => labels.get(s) ?? s).join(', ')}`,
    );
  }
  return parts.join(' · ');
}

/** Formats the 12-character key prefix with an ellipsis, e.g. `khq_abcd1234…`. */
export function formatKeyPrefix(prefix: string): string {
  return `${prefix}…`;
}

function shortAuditId(id: string): string {
  return id.length > 10 ? `…${id.slice(-8)}` : id;
}

/**
 * Formats the "Who" column on the audit log page.
 * Rows made through an API key read: `<creator name> · via API key <name> (khq_abcd1234…)`.
 */
export function formatAuditActorLabel(
  entry: Pick<AuditEntry, 'actor' | 'actorId' | 'apiKey'>,
): string {
  const base = entry.actor
    ? entry.actor.name || displayName(entry.actor)
    : entry.actorId
      ? `User ${shortAuditId(entry.actorId)}`
      : 'System';
  if (!entry.apiKey) return base;
  return `${base} · via API key ${entry.apiKey.name} (${formatKeyPrefix(entry.apiKey.prefix)})`;
}

/** Validates key form inputs before sending Create or Edit. */
export function validateApiKeyForm(
  name: string,
  selectedScopes: ReadonlySet<string>,
): { name?: string; scopes?: string } {
  const errors: { name?: string; scopes?: string } = {};
  const trimmed = name.trim();
  if (!trimmed) {
    errors.name = 'Give the API key a name.';
  } else if (trimmed.length > 60) {
    errors.name = 'Keep the name to 60 characters or fewer.';
  }
  if (selectedScopes.size === 0) {
    errors.scopes = 'Select at least one scope.';
  }
  return errors;
}

/**
 * Builds the `PATCH /api-keys/:id` body. Omits `scopes` when unchanged so renaming alone does
 * not ask for a step-up confirmation code.
 */
export function buildUpdateApiKeyPayload(
  existing: Pick<ApiKeyItem, 'name' | 'scopes'>,
  nextName: string,
  selectedScopes: ReadonlySet<string>,
  groups: readonly PermissionGroup[],
): { name: string; scopes?: string[] } {
  const ordered = allOfferedScopeKeys(groups).filter((k) => selectedScopes.has(k));
  const finalScopes = ordered.length > 0 ? ordered : [...selectedScopes];
  const changedScopes = !samePermissions(existing.scopes, finalScopes);
  return changedScopes
    ? { name: nextName.trim(), scopes: finalScopes }
    : { name: nextName.trim() };
}

/** Resolves `/api/public/v1/docs` against `VITE_API_BASE_URL` when set, else relative `/api/public/v1/docs`. */
export function publicApiDocsUrl(apiBaseUrl?: string): string {
  const raw = (apiBaseUrl ?? '').trim().replace(/\/$/, '');
  if (!raw || raw === '/api/v1') return '/api/public/v1/docs';
  if (raw.endsWith('/api/v1')) return `${raw.slice(0, -'/api/v1'.length)}/api/public/v1/docs`;
  return '/api/public/v1/docs';
}

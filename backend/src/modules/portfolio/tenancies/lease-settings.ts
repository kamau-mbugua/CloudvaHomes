import type { Prisma } from '../../../generated/prisma/client.js';

export interface LeaseSettings {
  eSignEnabled: boolean;
}

export const DEFAULT_LEASE_SETTINGS: LeaseSettings = {
  eSignEnabled: false,
};

/**
 * Reads the `leases` section of `Organization.settings`, falling back to `{ eSignEnabled: false }`
 * for any missing or non-boolean value.
 */
export function readLeaseSettings(settings: unknown): LeaseSettings {
  const raw =
    settings && typeof settings === 'object' && 'leases' in settings
      ? (settings as { leases?: unknown }).leases
      : null;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_LEASE_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const eSignEnabled =
    typeof obj.eSignEnabled === 'boolean' ? obj.eSignEnabled : DEFAULT_LEASE_SETTINGS.eSignEnabled;
  return { eSignEnabled };
}

/**
 * Validates the `leases` settings payload from `PATCH /organization`.
 * Strict boolean only: `"true"` or missing is rejected with 422.
 */
export function validateLeaseSettings(
  input: unknown,
):
  { ok: true; value: LeaseSettings } | { ok: false; errors: { field: string; message: string }[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      errors: [{ field: 'leases', message: 'Lease settings must be an object' }],
    };
  }
  const obj = input as Record<string, unknown>;
  if (typeof obj.eSignEnabled !== 'boolean') {
    return {
      ok: false,
      errors: [
        { field: 'leases.eSignEnabled', message: 'E-signing enabled must be true or false' },
      ],
    };
  }
  return { ok: true, value: { eSignEnabled: obj.eSignEnabled } };
}

export function storeLeaseSettings(value: LeaseSettings): Prisma.JsonObject {
  return {
    eSignEnabled: value.eSignEnabled,
  };
}

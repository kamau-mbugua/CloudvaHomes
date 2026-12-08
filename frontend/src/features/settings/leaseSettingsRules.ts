export interface LeaseSettings {
  eSignEnabled: boolean;
}

export const DEFAULT_LEASE_SETTINGS: LeaseSettings = {
  eSignEnabled: false,
};

export const LEASE_E_SIGN_HINT =
  "Tenants sign with a code sent to their phone. Leases longer than two years can't be signed this way.";

export const LEASE_E_SIGN_PAUSE_WARNING =
  "Leases, renewals and addenda already sent can't be signed or counter-signed while this is off. Nothing is cancelled: switch it back on to continue them.";

export function readLeaseSettings(raw: LeaseSettings | undefined | null): LeaseSettings {
  return {
    eSignEnabled: typeof raw?.eSignEnabled === 'boolean' ? raw.eSignEnabled : false,
  };
}

export function validateLeaseSettingsForm(input: {
  eSignEnabled: unknown;
}): { ok: true; value: LeaseSettings } | { ok: false; error: string } {
  if (typeof input.eSignEnabled !== 'boolean') {
    return { ok: false, error: 'Electronic lease signing must be on or off.' };
  }
  return { ok: true, value: { eSignEnabled: input.eSignEnabled } };
}

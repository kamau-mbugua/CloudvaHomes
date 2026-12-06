import { ApiError, errorMessage } from '../../lib/api/client';
import type { GateSettings } from './types';

export const MIN_WALK_IN_GUARD_WAIT_MINUTES = 1;
export const MAX_WALK_IN_GUARD_WAIT_MINUTES = 15;
export const MAX_PRIVACY_POLICY_URL_LENGTH = 300;
export const MAX_EXPORT_REASON_LENGTH = 200;

export const DEFAULT_GATE_SETTINGS: GateSettings = {
  walkInGuardWaitMinutes: 3,
  exportReasonRequired: false,
  privacyPolicyUrl: null,
};

export function validateGateSettingsForm(input: {
  walkInGuardWaitMinutes: string;
  exportReasonRequired: boolean;
  privacyPolicyUrl: string;
}): { ok: true; value: GateSettings } | { ok: false; error: string } {
  const rawMinutes = input.walkInGuardWaitMinutes.trim();
  if (!/^\d+$/.test(rawMinutes)) {
    return {
      ok: false,
      error: `Walk-in guard wait must be a whole number between ${MIN_WALK_IN_GUARD_WAIT_MINUTES} and ${MAX_WALK_IN_GUARD_WAIT_MINUTES} minutes.`,
    };
  }
  const minutes = Number(rawMinutes);
  if (
    !Number.isInteger(minutes) ||
    minutes < MIN_WALK_IN_GUARD_WAIT_MINUTES ||
    minutes > MAX_WALK_IN_GUARD_WAIT_MINUTES
  ) {
    return {
      ok: false,
      error: `Walk-in guard wait must be a whole number between ${MIN_WALK_IN_GUARD_WAIT_MINUTES} and ${MAX_WALK_IN_GUARD_WAIT_MINUTES} minutes.`,
    };
  }

  const rawUrl = input.privacyPolicyUrl.trim();
  let privacyPolicyUrl: string | null = null;
  if (rawUrl) {
    if (rawUrl.length > MAX_PRIVACY_POLICY_URL_LENGTH) {
      return {
        ok: false,
        error: `Privacy policy URL must be at most ${MAX_PRIVACY_POLICY_URL_LENGTH} characters.`,
      };
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' || !parsed.hostname) {
        return { ok: false, error: 'Privacy policy URL must start with https://.' };
      }
      privacyPolicyUrl = rawUrl;
    } catch {
      return { ok: false, error: 'Enter a valid https:// privacy policy URL.' };
    }
  }

  return {
    ok: true,
    value: {
      walkInGuardWaitMinutes: minutes,
      exportReasonRequired: Boolean(input.exportReasonRequired),
      privacyPolicyUrl,
    },
  };
}

export function validateExportReason(
  rawReason: string,
  required: boolean,
): { ok: true; reason: string | null } | { ok: false; error: string } {
  const trimmed = rawReason.trim();
  if (trimmed.length > MAX_EXPORT_REASON_LENGTH) {
    return {
      ok: false,
      error: `Reason must be at most ${MAX_EXPORT_REASON_LENGTH} characters.`,
    };
  }
  if (required && !trimmed) {
    return { ok: false, error: 'Enter a reason for this export.' };
  }
  return { ok: true, reason: trimmed || null };
}

/**
 * The message to show when a CSV download fails. A refused export puts its reason message on
 * the `reason` field; staff who can't see the settings learn the rule from it.
 */
export function exportErrorMessage(caught: unknown): string {
  if (caught instanceof ApiError && caught.fieldErrors.reason) return caught.fieldErrors.reason;
  return errorMessage(caught);
}

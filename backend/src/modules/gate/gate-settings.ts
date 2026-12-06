import type { Prisma } from '../../generated/prisma/client.js';
import { DEFAULT_WALK_IN_GUARD_WAIT_MINUTES } from './walk-in.rules.js';

export const MIN_WALK_IN_GUARD_WAIT_MINUTES = 1;
export const MAX_WALK_IN_GUARD_WAIT_MINUTES = 15;
export const MAX_PRIVACY_POLICY_URL_LENGTH = 300;

export interface GateSettings {
  walkInGuardWaitMinutes: number;
  exportReasonRequired: boolean;
  privacyPolicyUrl: string | null;
}

export const DEFAULT_GATE_SETTINGS: GateSettings = {
  walkInGuardWaitMinutes: DEFAULT_WALK_IN_GUARD_WAIT_MINUTES,
  exportReasonRequired: false,
  privacyPolicyUrl: null,
};

function isValidWaitMinutes(v: unknown): v is number {
  return (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= MIN_WALK_IN_GUARD_WAIT_MINUTES &&
    v <= MAX_WALK_IN_GUARD_WAIT_MINUTES
  );
}

export function isValidHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PRIVACY_POLICY_URL_LENGTH) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Reads the `gate` section of `Organization.settings`, falling back to safe defaults for any
 * missing or invalid field.
 */
export function readGateSettings(settings: unknown): GateSettings {
  const raw =
    settings && typeof settings === 'object' && 'gate' in settings
      ? (settings as { gate?: unknown }).gate
      : null;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_GATE_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  const walkInGuardWaitMinutes = isValidWaitMinutes(obj.walkInGuardWaitMinutes)
    ? obj.walkInGuardWaitMinutes
    : DEFAULT_GATE_SETTINGS.walkInGuardWaitMinutes;
  const exportReasonRequired =
    typeof obj.exportReasonRequired === 'boolean'
      ? obj.exportReasonRequired
      : DEFAULT_GATE_SETTINGS.exportReasonRequired;
  const privacyPolicyUrl = isValidHttpsUrl(obj.privacyPolicyUrl)
    ? obj.privacyPolicyUrl.trim()
    : null;

  return { walkInGuardWaitMinutes, exportReasonRequired, privacyPolicyUrl };
}

/**
 * Validates a whole `gate` settings payload from `PATCH /organization`.
 * Wrong types are rejected (never coerced), and all three fields are required (`privacyPolicyUrl`
 * may be `null` to clear it).
 */
export function validateGateSettings(
  input: unknown,
): { ok: true; value: GateSettings } | { ok: false; errors: { field: string; message: string }[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      errors: [{ field: 'gate', message: 'Gate settings must be an object' }],
    };
  }
  const obj = input as Record<string, unknown>;
  const errors: { field: string; message: string }[] = [];

  if (!isValidWaitMinutes(obj.walkInGuardWaitMinutes)) {
    errors.push({
      field: 'gate.walkInGuardWaitMinutes',
      message: `Walk-in guard wait must be a whole number between ${MIN_WALK_IN_GUARD_WAIT_MINUTES} and ${MAX_WALK_IN_GUARD_WAIT_MINUTES} minutes`,
    });
  }

  if (typeof obj.exportReasonRequired !== 'boolean') {
    errors.push({
      field: 'gate.exportReasonRequired',
      message: 'Export reason required must be true or false',
    });
  }

  let privacyPolicyUrl: string | null = null;
  if (obj.privacyPolicyUrl === null) {
    privacyPolicyUrl = null;
  } else if (isValidHttpsUrl(obj.privacyPolicyUrl)) {
    privacyPolicyUrl = obj.privacyPolicyUrl.trim();
  } else {
    errors.push({
      field: 'gate.privacyPolicyUrl',
      message: `Privacy policy URL must be an https:// URL of at most ${MAX_PRIVACY_POLICY_URL_LENGTH} characters, or null`,
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      walkInGuardWaitMinutes: obj.walkInGuardWaitMinutes as number,
      exportReasonRequired: obj.exportReasonRequired as boolean,
      privacyPolicyUrl,
    },
  };
}

export function storeGateSettings(value: GateSettings): Prisma.JsonObject {
  return {
    walkInGuardWaitMinutes: value.walkInGuardWaitMinutes,
    exportReasonRequired: value.exportReasonRequired,
    privacyPolicyUrl: value.privacyPolicyUrl,
  };
}

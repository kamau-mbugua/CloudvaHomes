import type { Prisma } from '../../generated/prisma/client.js';
import { DEFAULT_WALK_IN_GUARD_WAIT_MINUTES } from './walk-in.rules.js';

export const MIN_WALK_IN_GUARD_WAIT_MINUTES = 1;
export const MAX_WALK_IN_GUARD_WAIT_MINUTES = 15;
export const MAX_PRIVACY_POLICY_URL_LENGTH = 300;
export const MAX_PAUSED_PASSES_MESSAGE_LENGTH = 200;
export const DEFAULT_PAUSED_PASSES_MESSAGE =
  "You can't create new visitor passes for this unit at the moment. Please contact the management office. Your visitors can still be let in at the gate.";
export const ALLOWED_LOG_RETENTION_MONTHS = [6, 12, 18, 24, 36] as const;
export const DEFAULT_LOG_RETENTION_MONTHS = 12;

export type LogRetentionMonths = (typeof ALLOWED_LOG_RETENTION_MONTHS)[number];

export interface GateSettings {
  walkInGuardWaitMinutes: number;
  exportReasonRequired: boolean;
  privacyPolicyUrl: string | null;
  logRetentionMonths: number | null;
  arrearsPausesNewPasses: boolean;
  pausedPassesMessage: string | null;
}

export const DEFAULT_GATE_SETTINGS: GateSettings = {
  walkInGuardWaitMinutes: DEFAULT_WALK_IN_GUARD_WAIT_MINUTES,
  exportReasonRequired: false,
  privacyPolicyUrl: null,
  logRetentionMonths: DEFAULT_LOG_RETENTION_MONTHS,
  arrearsPausesNewPasses: false,
  pausedPassesMessage: null,
};

function isValidWaitMinutes(v: unknown): v is number {
  return (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= MIN_WALK_IN_GUARD_WAIT_MINUTES &&
    v <= MAX_WALK_IN_GUARD_WAIT_MINUTES
  );
}

function isValidLogRetentionMonths(v: unknown): v is LogRetentionMonths {
  return (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    (ALLOWED_LOG_RETENTION_MONTHS as readonly number[]).includes(v)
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
  const logRetentionMonths =
    obj.logRetentionMonths === null
      ? null
      : isValidLogRetentionMonths(obj.logRetentionMonths)
        ? obj.logRetentionMonths
        : DEFAULT_LOG_RETENTION_MONTHS;
  const arrearsPausesNewPasses =
    typeof obj.arrearsPausesNewPasses === 'boolean'
      ? obj.arrearsPausesNewPasses
      : DEFAULT_GATE_SETTINGS.arrearsPausesNewPasses;
  let pausedPassesMessage: string | null = null;
  if (typeof obj.pausedPassesMessage === 'string') {
    const trimmed = obj.pausedPassesMessage.trim();
    if (trimmed.length > 0 && trimmed.length <= MAX_PAUSED_PASSES_MESSAGE_LENGTH) {
      pausedPassesMessage = trimmed;
    }
  }

  return {
    walkInGuardWaitMinutes,
    exportReasonRequired,
    privacyPolicyUrl,
    logRetentionMonths,
    arrearsPausesNewPasses,
    pausedPassesMessage,
  };
}

/**
 * Validates a whole `gate` settings payload from `PATCH /organization`.
 * Wrong types are rejected (never coerced), and all six fields are required (`privacyPolicyUrl`,
 * `logRetentionMonths`, and `pausedPassesMessage` may be `null`).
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

  let logRetentionMonths: number | null = DEFAULT_LOG_RETENTION_MONTHS;
  if (obj.logRetentionMonths === null) {
    logRetentionMonths = null;
  } else if (isValidLogRetentionMonths(obj.logRetentionMonths)) {
    logRetentionMonths = obj.logRetentionMonths;
  } else {
    errors.push({
      field: 'gate.logRetentionMonths',
      message: `Log retention must be ${ALLOWED_LOG_RETENTION_MONTHS.join(', ')} months, or null`,
    });
  }

  if (typeof obj.arrearsPausesNewPasses !== 'boolean') {
    errors.push({
      field: 'gate.arrearsPausesNewPasses',
      message: 'Pause new passes on arrears must be true or false',
    });
  }

  let pausedPassesMessage: string | null = null;
  if (obj.pausedPassesMessage === null) {
    pausedPassesMessage = null;
  } else if (typeof obj.pausedPassesMessage === 'string') {
    const trimmed = obj.pausedPassesMessage.trim();
    if (trimmed.length > MAX_PAUSED_PASSES_MESSAGE_LENGTH) {
      errors.push({
        field: 'gate.pausedPassesMessage',
        message: `Paused passes message must be at most ${MAX_PAUSED_PASSES_MESSAGE_LENGTH} characters`,
      });
    } else {
      pausedPassesMessage = trimmed.length > 0 ? trimmed : null;
    }
  } else {
    errors.push({
      field: 'gate.pausedPassesMessage',
      message: `Paused passes message must be a string of at most ${MAX_PAUSED_PASSES_MESSAGE_LENGTH} characters, or null`,
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      walkInGuardWaitMinutes: obj.walkInGuardWaitMinutes as number,
      exportReasonRequired: obj.exportReasonRequired as boolean,
      privacyPolicyUrl,
      logRetentionMonths,
      arrearsPausesNewPasses: obj.arrearsPausesNewPasses as boolean,
      pausedPassesMessage,
    },
  };
}

export function storeGateSettings(value: GateSettings): Prisma.JsonObject {
  return {
    walkInGuardWaitMinutes: value.walkInGuardWaitMinutes,
    exportReasonRequired: value.exportReasonRequired,
    privacyPolicyUrl: value.privacyPolicyUrl,
    logRetentionMonths: value.logRetentionMonths,
    arrearsPausesNewPasses: value.arrearsPausesNewPasses,
    pausedPassesMessage: value.pausedPassesMessage,
  };
}

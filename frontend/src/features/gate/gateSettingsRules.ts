import { ApiError, errorMessage } from '../../lib/api/client';
import type { GateSettings } from './types';

export const MIN_WALK_IN_GUARD_WAIT_MINUTES = 1;
export const MAX_WALK_IN_GUARD_WAIT_MINUTES = 15;
export const MAX_PRIVACY_POLICY_URL_LENGTH = 300;
export const MAX_PAUSED_PASSES_MESSAGE_LENGTH = 200;
export const DEFAULT_PAUSED_PASSES_MESSAGE =
  "You can't create new visitor passes for this unit at the moment. Please contact the management office. Your visitors can still be let in at the gate.";
export const MAX_EXPORT_REASON_LENGTH = 200;
export const LOG_RETENTION_KEEP_ALL = 'all';

export const LOG_RETENTION_OPTIONS: readonly {
  value: string;
  label: string;
  months: number | null;
}[] = [
  { value: '6', label: '6 months', months: 6 },
  { value: '12', label: '12 months (default)', months: 12 },
  { value: '18', label: '18 months', months: 18 },
  { value: '24', label: '24 months', months: 24 },
  { value: '36', label: '36 months', months: 36 },
  { value: LOG_RETENTION_KEEP_ALL, label: 'Keep everything', months: null },
];

const ALLOWED_RETENTION_NUMBERS = new Set([6, 12, 18, 24, 36]);

export const DEFAULT_GATE_SETTINGS: GateSettings = {
  walkInGuardWaitMinutes: 3,
  exportReasonRequired: false,
  privacyPolicyUrl: null,
  logRetentionMonths: 12,
  arrearsPausesNewPasses: false,
  pausedPassesMessage: null,
};

export function retentionToSelectValue(months: number | null): string {
  return months === null ? LOG_RETENTION_KEEP_ALL : String(months);
}

export function parseRetentionSelectValue(
  raw: string,
): { ok: true; months: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === LOG_RETENTION_KEEP_ALL) {
    return { ok: true, months: null };
  }
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    if (ALLOWED_RETENTION_NUMBERS.has(n)) {
      return { ok: true, months: n };
    }
  }
  return {
    ok: false,
    error: 'Choose 6, 12, 18, 24 or 36 months, or Keep everything.',
  };
}

/** True when switching from `saved` to `next` shortens how long gate records are kept. */
export function isRetentionShortened(saved: number | null, next: number | null): boolean {
  if (next === null) return false;
  if (saved === null) return true;
  return next < saved;
}

export function retentionShortenWarning(saved: number | null, next: number | null): string | null {
  if (!isRetentionShortened(saved, next) || next === null) return null;
  return `Records older than ${next} months will be deleted tonight.`;
}

export function validateGateSettingsForm(input: {
  walkInGuardWaitMinutes: string;
  exportReasonRequired: boolean;
  privacyPolicyUrl: string;
  logRetentionMonths: string;
  arrearsPausesNewPasses: boolean;
  pausedPassesMessage: string;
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

  const retentionCheck = parseRetentionSelectValue(input.logRetentionMonths);
  if (!retentionCheck.ok) {
    return retentionCheck;
  }

  const trimmedPausedMessage = input.pausedPassesMessage.trim();
  if (trimmedPausedMessage.length > MAX_PAUSED_PASSES_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `Message residents see must be at most ${MAX_PAUSED_PASSES_MESSAGE_LENGTH} characters.`,
    };
  }

  return {
    ok: true,
    value: {
      walkInGuardWaitMinutes: minutes,
      exportReasonRequired: Boolean(input.exportReasonRequired),
      privacyPolicyUrl,
      logRetentionMonths: retentionCheck.months,
      arrearsPausesNewPasses: Boolean(input.arrearsPausesNewPasses),
      pausedPassesMessage: trimmedPausedMessage || null,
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

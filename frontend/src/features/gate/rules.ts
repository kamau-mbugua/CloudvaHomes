import type { GateVerdict, VisitorPassState } from './types';

export const QR_PREFIX = 'KODIHQ-PASS:';
const GUARD_ONLY_PERMISSIONS = new Set(['gate:record', 'gate:view', 'properties:view']);

export function passStateMeta(state: VisitorPassState): { label: string; badgeClass: string } {
  switch (state) {
    case 'VALID':
      return { label: 'Valid', badgeClass: 'ad__badge ad__badge--ok' };
    case 'UPCOMING':
      return { label: 'Upcoming', badgeClass: 'ad__badge ad__badge--warn' };
    case 'USED_UP':
      return { label: 'Used up', badgeClass: 'ad__badge ad__badge--neutral' };
    case 'EXPIRED':
      return { label: 'Expired', badgeClass: 'ad__badge ad__badge--neutral' };
    case 'CANCELLED':
      return { label: 'Cancelled', badgeClass: 'ad__badge ad__badge--bad' };
  }
}

export function gateResultCard(verdict: GateVerdict): {
  tone: 'valid' | 'invalid';
  heading: string;
  detail: string;
} {
  switch (verdict) {
    case 'VALID':
      return {
        tone: 'valid',
        heading: 'Valid pass',
        detail: 'Check the visitor’s ID against the name below, then let them in.',
      };
    case 'NOT_YET':
      return {
        tone: 'invalid',
        heading: 'Not valid yet',
        detail: 'This pass starts on a future date.',
      };
    case 'EXPIRED':
      return {
        tone: 'invalid',
        heading: 'Pass expired',
        detail: 'The dates on this pass have passed.',
      };
    case 'USED_UP':
      return {
        tone: 'invalid',
        heading: 'No entries left',
        detail: 'Every allowed entry on this pass has been used.',
      };
    case 'CANCELLED':
      return {
        tone: 'invalid',
        heading: 'Pass cancelled',
        detail: 'This pass was cancelled and cannot be used.',
      };
    case 'RESIDENT_LEFT':
      return {
        tone: 'invalid',
        heading: 'Resident moved out',
        detail: 'The resident who made this pass no longer lives here.',
      };
    case 'NOT_FOUND':
      return {
        tone: 'invalid',
        heading: 'Pass not found',
        detail: 'No visitor pass matches that code for this property.',
      };
  }
}

function dayDiff(a: string, b: string): number {
  const msA = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const msB = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((msB - msA) / 86_400_000);
}

export interface ResidentPassFormInput {
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  unitId: string;
  requiresUnitSelection: boolean;
}

export function validateResidentPassForm(
  form: ResidentPassFormInput,
  today: string,
): { ok: true } | { ok: false; error: string } {
  if (form.requiresUnitSelection && !form.unitId) {
    return { ok: false, error: 'Select which unit this visitor is visiting.' };
  }
  const name = form.visitorName.trim();
  if (name.length < 2 || name.length > 80) {
    return { ok: false, error: 'Enter the visitor’s name (2–80 characters).' };
  }
  const phone = form.visitorPhone.trim();
  if (phone.length < 7) {
    return { ok: false, error: 'Enter a valid phone number.' };
  }
  if (!form.validFrom || !form.validTo) {
    return { ok: false, error: 'Choose start and end dates.' };
  }
  const lead = dayDiff(today, form.validFrom);
  if (lead < 0 || lead > 30) {
    return { ok: false, error: 'Start date must be from today up to 30 days ahead.' };
  }
  const span = dayDiff(form.validFrom, form.validTo);
  if (span < 0) {
    return { ok: false, error: 'End date must be on or after the start date.' };
  }
  if (span > 7) {
    return { ok: false, error: 'A pass can cover at most 7 days.' };
  }
  if (!Number.isInteger(form.maxEntries) || form.maxEntries < 1 || form.maxEntries > 10) {
    return { ok: false, error: 'Allowed entries must be between 1 and 10.' };
  }
  return { ok: true };
}

export function extractQrToken(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(QR_PREFIX) ? trimmed.slice(QR_PREFIX.length).trim() : trimmed;
}

/** True when a staff session only holds Guard permissions (so login lands on `/gate`). */
export function isGuardOnlyPermissions(permissions: readonly string[] | ReadonlySet<string>): boolean {
  const list = Array.isArray(permissions) ? permissions : [...permissions];
  if (list.length === 0 || !list.includes('gate:record')) return false;
  return list.every((p) => GUARD_ONLY_PERMISSIONS.has(p));
}

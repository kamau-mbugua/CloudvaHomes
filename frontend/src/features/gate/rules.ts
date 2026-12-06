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

export const WEEKDAY_OPTIONS: readonly { day: number; short: string; label: string }[] = [
  { day: 1, short: 'Mon', label: 'Monday' },
  { day: 2, short: 'Tue', label: 'Tuesday' },
  { day: 3, short: 'Wed', label: 'Wednesday' },
  { day: 4, short: 'Thu', label: 'Thursday' },
  { day: 5, short: 'Fri', label: 'Friday' },
  { day: 6, short: 'Sat', label: 'Saturday' },
  { day: 7, short: 'Sun', label: 'Sunday' },
];

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export function formatRepeatDays(days: readonly number[]): string {
  const sorted = [...new Set(days)].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  if (sorted.length === 7) return 'Every day';

  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    const runLen = j - i + 1;
    if (runLen >= 3) {
      parts.push(`${DAY_SHORT[sorted[i]! - 1]}–${DAY_SHORT[sorted[j]! - 1]}`);
    } else {
      for (let k = i; k <= j; k++) {
        parts.push(DAY_SHORT[sorted[k]! - 1]!);
      }
    }
    i = j + 1;
  }
  return parts.join(', ');
}

export function formatRepeatSchedule(days: readonly number[], from: string, to: string): string {
  const dayText = formatRepeatDays(days);
  return dayText ? `${dayText}, ${from}–${to}` : `${from}–${to}`;
}

export function parseTimeMinute(raw: string, allowMidnightEnd: boolean): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (allowMidnightEnd && hh === 24 && mm === 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function gateResultCard(
  verdict: GateVerdict,
  scheduleLabel?: string | null,
): {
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
    case 'NOT_TODAY':
      return {
        tone: 'invalid',
        heading: 'Not valid today',
        detail: scheduleLabel
          ? `This repeating pass is only valid ${scheduleLabel}.`
          : 'This repeating pass is not valid on this day of the week.',
      };
    case 'OUTSIDE_HOURS':
      return {
        tone: 'invalid',
        heading: 'Outside allowed hours',
        detail: scheduleLabel
          ? `Allowed hours: ${scheduleLabel}.`
          : 'This repeating pass is outside its allowed hours.',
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

export interface RepeatFormInput {
  days: number[];
  from: string;
  to: string;
}

export interface ResidentPassFormInput {
  visitorName: string;
  visitorPhone: string;
  validFrom: string;
  validTo: string;
  maxEntries: number;
  unitId: string;
  requiresUnitSelection: boolean;
  repeat?: RepeatFormInput | null;
}

export function validateRepeatForm(
  repeat: RepeatFormInput,
): { ok: true } | { ok: false; error: string } {
  if (!repeat.days || repeat.days.length === 0) {
    return { ok: false, error: 'Pick at least one day of the week.' };
  }
  const unique = new Set(repeat.days);
  if (unique.size !== repeat.days.length) {
    return { ok: false, error: 'Days cannot be duplicated.' };
  }
  for (const d of repeat.days) {
    if (!Number.isInteger(d) || d < 1 || d > 7) {
      return { ok: false, error: 'Days must be Monday to Sunday.' };
    }
  }
  const start = parseTimeMinute(repeat.from, false);
  if (start === null) {
    return { ok: false, error: 'Enter a valid start time (HH:MM).' };
  }
  const end = parseTimeMinute(repeat.to, true);
  if (end === null) {
    return { ok: false, error: 'Enter a valid end time (HH:MM or 24:00).' };
  }
  if (end <= start) {
    return { ok: false, error: 'End time must be after start time.' };
  }
  if (end - start < 30) {
    return { ok: false, error: 'Time window must be at least 30 minutes.' };
  }
  return { ok: true };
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
  const maxSpan = form.repeat ? 90 : 7;
  if (span > maxSpan) {
    return {
      ok: false,
      error: form.repeat
        ? 'A repeating pass can cover at most 90 days.'
        : 'A pass can cover at most 7 days.',
    };
  }
  if (!Number.isInteger(form.maxEntries) || form.maxEntries < 1 || form.maxEntries > 10) {
    return { ok: false, error: 'Allowed entries must be between 1 and 10.' };
  }
  if (form.repeat) {
    const repCheck = validateRepeatForm(form.repeat);
    if (!repCheck.ok) return repCheck;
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

import { randomInt } from 'node:crypto';
import { formatDateOnly } from '../../common/dates/date-only.js';

export type VisitorPassKindValue = 'ONE_OFF' | 'REPEATING';
export type VisitorPassState = 'UPCOMING' | 'VALID' | 'USED_UP' | 'EXPIRED' | 'CANCELLED';
export type GateVerdict =
  | 'VALID'
  | 'NOT_YET'
  | 'EXPIRED'
  | 'NOT_TODAY'
  | 'OUTSIDE_HOURS'
  | 'USED_UP'
  | 'CANCELLED'
  | 'RESIDENT_LEFT'
  | 'NOT_FOUND';

export const MAX_PASS_ADVANCE_DAYS = 30;
export const MAX_PASS_SPAN_DAYS = 7;
export const MAX_REPEATING_PASS_SPAN_DAYS = 90;
export const MIN_PASS_ENTRIES = 1;
export const MAX_PASS_ENTRIES = 10;
export const MAX_RESIDENT_PASSES_PER_DAY = 10;
export const MAX_LIVE_PASSES_PER_UNIT = 30;
export const MAX_LIVE_REPEATING_PASSES_PER_UNIT = 10;
export const MIN_REPEAT_WINDOW_MINUTES = 30;
export const MAX_REPEAT_END_MINUTE = 1440;
export const MAX_PASS_RESENDS = 3;
export const MAX_PLATE_LENGTH = 15;
export const QR_PREFIX = 'KODIHQ-PASS:';

const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export interface PassStateInput {
  kind?: VisitorPassKindValue;
  status: 'ACTIVE' | 'CANCELLED';
  validFrom: Date | string;
  validTo: Date | string;
  entriesUsed: number;
  maxEntries: number;
}

export interface RepeatingPassVerdictInput extends PassStateInput {
  repeatDays: readonly number[];
  windowStartMinute: number;
  windowEndMinute: number;
}

function asDay(d: Date | string): string {
  return typeof d === 'string' ? d : formatDateOnly(d);
}

/** Nairobi (UTC+3 all year) date, ISO weekday (1=Mon..7=Sun) and minute of day (0..1439). */
export function nairobiNowParts(now: Date): {
  today: string;
  weekday: number;
  minuteOfDay: number;
} {
  const shifted = new Date(now.getTime() + NAIROBI_OFFSET_MS);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const jsDay = shifted.getUTCDay();
  return {
    today: `${yyyy}-${mm}-${dd}`,
    weekday: jsDay === 0 ? 7 : jsDay,
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

/** Whole-day difference between two YYYY-MM-DD strings (`b - a`). */
export function daysBetween(a: string, b: string): number {
  const msA = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const msB = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((msB - msA) / 86_400_000);
}

/** Single source of truth for a visitor pass's current state (used by every view and the gate). */
export function passState(pass: PassStateInput, today: string): VisitorPassState {
  if (pass.status === 'CANCELLED') return 'CANCELLED';
  const from = asDay(pass.validFrom);
  const to = asDay(pass.validTo);
  if (today > to) return 'EXPIRED';
  if (pass.kind !== 'REPEATING' && pass.entriesUsed >= pass.maxEntries) return 'USED_UP';
  if (today < from) return 'UPCOMING';
  return 'VALID';
}

/** Gate verdict for a one-off pass that exists. */
export function gateVerdict(
  pass: PassStateInput,
  today: string,
): Exclude<GateVerdict, 'NOT_FOUND' | 'RESIDENT_LEFT' | 'NOT_TODAY' | 'OUTSIDE_HOURS'> {
  const s = passState(pass, today);
  return s === 'UPCOMING' ? 'NOT_YET' : s;
}

/**
 * Gate verdict for a repeating pass at `now` given today's `ENTRY` count.
 * Order: CANCELLED -> EXPIRED -> NOT_YET -> NOT_TODAY -> OUTSIDE_HOURS -> USED_UP -> VALID.
 */
export function repeatingGateVerdict(
  pass: RepeatingPassVerdictInput,
  now: Date,
  entriesToday: number,
): Exclude<GateVerdict, 'NOT_FOUND' | 'RESIDENT_LEFT'> {
  if (pass.status === 'CANCELLED') return 'CANCELLED';
  const { today, weekday, minuteOfDay } = nairobiNowParts(now);
  const from = asDay(pass.validFrom);
  const to = asDay(pass.validTo);
  if (today > to) return 'EXPIRED';
  if (today < from) return 'NOT_YET';
  if (!pass.repeatDays.includes(weekday)) return 'NOT_TODAY';
  if (minuteOfDay < pass.windowStartMinute || minuteOfDay >= pass.windowEndMinute) {
    return 'OUTSIDE_HOURS';
  }
  if (entriesToday >= pass.maxEntries) return 'USED_UP';
  return 'VALID';
}

/** Validates create date window (today..+30d) and span (0..7d one-off, 0..90d repeating). */
export function validatePassDates(
  validFrom: string,
  validTo: string,
  today: string,
  kind: VisitorPassKindValue = 'ONE_OFF',
): { field: string; message: string } | null {
  const lead = daysBetween(today, validFrom);
  if (lead < 0 || lead > MAX_PASS_ADVANCE_DAYS) {
    return {
      field: 'validFrom',
      message: `Start date must be between today and ${MAX_PASS_ADVANCE_DAYS} days ahead`,
    };
  }
  const span = daysBetween(validFrom, validTo);
  if (span < 0) {
    return { field: 'validTo', message: 'End date must be on or after the start date' };
  }
  const maxSpan = kind === 'REPEATING' ? MAX_REPEATING_PASS_SPAN_DAYS : MAX_PASS_SPAN_DAYS;
  if (span > maxSpan) {
    return {
      field: 'validTo',
      message: `A ${kind === 'REPEATING' ? 'repeating ' : ''}pass can cover at most ${maxSpan} days`,
    };
  }
  return null;
}

export function parseTimeMinute(raw: string, allowMidnightEnd: boolean): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (allowMidnightEnd && hh === 24 && mm === 0) return MAX_REPEAT_END_MINUTE;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinute(minute: number): string {
  if (minute === MAX_REPEAT_END_MINUTE) return '24:00';
  const hh = Math.floor(minute / 60);
  const mm = minute % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function validateRepeatSchedule(input: {
  days: unknown;
  from: unknown;
  to: unknown;
}):
  | { ok: true; days: number[]; windowStartMinute: number; windowEndMinute: number }
  | { ok: false; field: string; message: string } {
  if (!Array.isArray(input.days) || input.days.length === 0) {
    return { ok: false, field: 'repeat.days', message: 'Pick at least one day of the week' };
  }
  const seen = new Set<number>();
  for (const d of input.days) {
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 7) {
      return {
        ok: false,
        field: 'repeat.days',
        message: 'Days must be whole numbers from 1 (Mon) to 7 (Sun)',
      };
    }
    if (seen.has(d)) {
      return { ok: false, field: 'repeat.days', message: 'Days must not contain duplicates' };
    }
    seen.add(d);
  }
  const start = typeof input.from === 'string' ? parseTimeMinute(input.from, false) : null;
  if (start === null) {
    return { ok: false, field: 'repeat.from', message: 'Start time must be HH:MM (00:00–23:59)' };
  }
  const end = typeof input.to === 'string' ? parseTimeMinute(input.to, true) : null;
  if (end === null) {
    return { ok: false, field: 'repeat.to', message: 'End time must be HH:MM (00:00–24:00)' };
  }
  if (end <= start) {
    return {
      ok: false,
      field: 'repeat.to',
      message: 'End time must be after start time (within the same day)',
    };
  }
  if (end - start < MIN_REPEAT_WINDOW_MINUTES) {
    return {
      ok: false,
      field: 'repeat.to',
      message: `Time window must be at least ${MIN_REPEAT_WINDOW_MINUTES} minutes`,
    };
  }
  return {
    ok: true,
    days: [...seen].sort((a, b) => a - b),
    windowStartMinute: start,
    windowEndMinute: end,
  };
}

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

export function formatRepeatSchedule(
  days: readonly number[],
  windowStartMinute: number,
  windowEndMinute: number,
): string {
  return `${formatRepeatDays(days)}, ${formatMinute(windowStartMinute)}–${formatMinute(windowEndMinute)}`;
}

export function validateMaxEntries(maxEntries: number): { field: string; message: string } | null {
  if (
    !Number.isInteger(maxEntries) ||
    maxEntries < MIN_PASS_ENTRIES ||
    maxEntries > MAX_PASS_ENTRIES
  ) {
    return {
      field: 'maxEntries',
      message: `Allowed entries must be between ${MIN_PASS_ENTRIES} and ${MAX_PASS_ENTRIES}`,
    };
  }
  return null;
}

/** Trims and upper-cases a vehicle plate; blank becomes null; >15 chars is invalid. */
export function normalizePlate(
  raw: string | null | undefined,
): { ok: true; plate: string | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined) return { ok: true, plate: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, plate: null };
  if (trimmed.length > MAX_PLATE_LENGTH) {
    return { ok: false, message: `Plate must be at most ${MAX_PLATE_LENGTH} characters` };
  }
  return { ok: true, plate: trimmed.toUpperCase() };
}

/** Cryptographically random 6-digit gate code, preserving leading zeros. */
export function generateGateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function gateCodeContext(orgId: string, propertyId: string): string {
  return `visitor-pass:code:${orgId}:${propertyId}`;
}

export function gateTokenContext(orgId: string): string {
  return `visitor-pass:token:${orgId}`;
}

/** Masks a phone number to its last 3 digits for the gate screen and masked staff views. */
export function maskVisitorPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 3) return clean;
  return `••••${clean.slice(-3)}`;
}

/** True when a staff caller may see full visitor phone numbers in staff lists. */
export function canSeeFullVisitorPhone(permissions: ReadonlySet<string>): boolean {
  return permissions.has('gate:manage') || permissions.has('reports:view');
}

/** Formats a visitor's phone for staff lists: full with `gate:manage` or `reports:view`, else masked. */
export function formatStaffVisitorPhone(
  phone: string | null,
  permissions: ReadonlySet<string>,
): string | null {
  if (!phone) return null;
  return canSeeFullVisitorPhone(permissions) ? phone : maskVisitorPhone(phone);
}

/** Strips optional `KODIHQ-PASS:` prefix from a scanned QR value. */
export function parseQrToken(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(QR_PREFIX) ? trimmed.slice(QR_PREFIX.length).trim() : trimmed;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatSingleDay(day: string): string {
  const d = Number(day.slice(8, 10));
  const m = MONTHS[Number(day.slice(5, 7)) - 1] ?? '';
  return `${d} ${m}`.trim();
}

function formatPassDateRange(validFrom: string, validTo: string): string {
  const d1 = Number(validFrom.slice(8, 10));
  const m1 = MONTHS[Number(validFrom.slice(5, 7)) - 1] ?? '';
  if (validFrom === validTo) return `${d1} ${m1}`;
  const d2 = Number(validTo.slice(8, 10));
  const m2 = MONTHS[Number(validTo.slice(5, 7)) - 1] ?? '';
  return m1 === m2 ? `${d1}-${d2} ${m1}` : `${d1} ${m1}-${d2} ${m2}`;
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * Builds the visitor SMS, staying within 160 characters for common lengths and never printing
 * `undefined`.
 */
export function visitorPassSmsText(input: {
  residentFirstName: string;
  propertyName: string;
  validFrom: string;
  validTo: string;
  code: string;
  link: string;
  organizationName: string;
  repeat?: {
    days: readonly number[];
    windowStartMinute: number;
    windowEndMinute: number;
  } | null;
}): string {
  const resident = clip(input.residentFirstName || 'Resident', 20);
  const dates = formatPassDateRange(input.validFrom, input.validTo);
  const org = clip(input.organizationName || 'KodiHQ', 24);
  const propRaw = (input.propertyName || 'Property').replace(/\s+/g, ' ').trim();

  const build = (prop: string, when: string, orgLabel = org) =>
    `${resident} invited you to ${prop}, ${when}. Gate code ${input.code}. Pass: ${input.link}. ${orgLabel}`;

  if (input.repeat) {
    const schedule = `${formatRepeatDays(input.repeat.days)} ${formatMinute(input.repeat.windowStartMinute)}–${formatMinute(input.repeat.windowEndMinute)} until ${formatSingleDay(input.validTo)}`;
    const fullRepeat = build(propRaw, schedule);
    if (fullRepeat.length <= 160) return fullRepeat;

    const overhead = fullRepeat.length - propRaw.length;
    const maxProp = 160 - overhead;
    if (maxProp >= 12) {
      return build(clip(propRaw, maxProp), schedule);
    }
    // If schedule + long link leaves <12 chars for property, fall back to date range as in slice 1.
    const fallback = build(propRaw, dates);
    if (fallback.length <= 160) return fallback;
    const fbOverhead = fallback.length - propRaw.length;
    return build(clip(propRaw, Math.max(12, 160 - fbOverhead)), dates);
  }

  const full = build(propRaw, dates);
  if (full.length <= 160) return full;

  const overhead = full.length - propRaw.length;
  const maxProp = Math.max(12, 160 - overhead);
  return build(clip(propRaw, maxProp), dates);
}

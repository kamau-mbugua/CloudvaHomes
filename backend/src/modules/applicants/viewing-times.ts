import { AppError, type ErrorDetail } from '../../common/errors/app-error.js';
import { isGsm7 } from '../tenant-portal/broadcast-rules.js';

/** Africa/Nairobi is fixed UTC+3 year-round (no daylight saving). */
export const NAIROBI_OFFSET_MS = 3 * 3_600_000;
export const MIN_LEAD_MS = 2 * 3_600_000; // 2 hours
export const MAX_AHEAD_MS = 14 * 86_400_000; // 14 days
export const MAX_VIEWING_SLOTS = 14;
export const ALLOWED_SLOT_MINUTES = [15, 30, 45, 60] as const;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface ViewingSlotRule {
  weekday: number;
  startTime: string;
  endTime: string;
  slotMinutes: number;
  capacity: number;
}

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseTimeMinutes(hhmm: string): number | null {
  const m = HH_MM.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function validateViewingSlots(slots: readonly ViewingSlotRule[]): ViewingSlotRule[] {
  if (slots.length > MAX_VIEWING_SLOTS) {
    throw AppError.fieldInvalid(
      'slots',
      `A property can have at most ${MAX_VIEWING_SLOTS} weekly viewing windows`,
    );
  }

  const errors: ErrorDetail[] = [];
  const parsed: (ViewingSlotRule & { startMin: number; endMin: number })[] = [];

  slots.forEach((s, idx) => {
    const field = `slots[${idx}]`;
    if (!Number.isInteger(s.weekday) || s.weekday < 0 || s.weekday > 6) {
      errors.push({ field, message: 'Weekday must be 0 (Sunday) through 6 (Saturday)' });
      return;
    }
    const startMin = parseTimeMinutes(s.startTime);
    const endMin = parseTimeMinutes(s.endTime);
    if (startMin === null || endMin === null) {
      errors.push({ field, message: 'Times must be HH:mm (00:00 to 23:59)' });
      return;
    }
    if (!ALLOWED_SLOT_MINUTES.includes(s.slotMinutes as (typeof ALLOWED_SLOT_MINUTES)[number])) {
      errors.push({ field, message: 'Slot length must be 15, 30, 45 or 60 minutes' });
      return;
    }
    if (endMin <= startMin || endMin - startMin < s.slotMinutes) {
      errors.push({
        field,
        message: 'End time must be after start time and fit at least one viewing slot',
      });
      return;
    }
    if (!Number.isInteger(s.capacity) || s.capacity < 1 || s.capacity > 10) {
      errors.push({ field, message: 'Capacity must be between 1 and 10' });
      return;
    }
    parsed.push({
      weekday: s.weekday,
      startTime: s.startTime.trim(),
      endTime: s.endTime.trim(),
      slotMinutes: s.slotMinutes,
      capacity: s.capacity,
      startMin,
      endMin,
    });
  });

  if (errors.length > 0) throw AppError.validation(errors);

  const byDay = new Map<number, typeof parsed>();
  for (const item of parsed) {
    const list = byDay.get(item.weekday) ?? [];
    list.push(item);
    byDay.set(item.weekday, list);
  }

  for (const [, list] of byDay) {
    list.sort((a, b) => a.startMin - b.startMin);
    for (let i = 1; i < list.length; i++) {
      if (list[i - 1]!.endMin > list[i]!.startMin) {
        throw AppError.fieldInvalid('slots', 'Viewing windows on the same day cannot overlap');
      }
    }
  }

  return parsed
    .sort((a, b) => a.weekday - b.weekday || a.startMin - b.startMin)
    .map(({ weekday, startTime, endTime, slotMinutes, capacity }) => ({
      weekday,
      startTime,
      endTime,
      slotMinutes,
      capacity,
    }));
}

/** Formats an instant as YYYY-MM-DD in Africa/Nairobi. */
export function nairobiDateIso(instant: Date): string {
  const shifted = new Date(instant.getTime() + NAIROBI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseNairobiDate(dayIso: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
} {
  const [y, m, d] = dayIso.split('-').map(Number) as [number, number, number];
  const utcMidnight = new Date(Date.UTC(y, m - 1, d));
  return { year: y, month: m, day: d, weekday: utcMidnight.getUTCDay() };
}

function nextNairobiDate(dayIso: string): string {
  const [y, m, d] = dayIso.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const ny = next.getUTCFullYear();
  const nm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(next.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

/** Converts a Nairobi calendar day + wall-clock minutes since midnight into a UTC Date instant. */
export function nairobiInstant(dayIso: string, minutesFromMidnight: number): Date {
  const { year, month, day } = parseNairobiDate(dayIso);
  const hour = Math.floor(minutesFromMidnight / 60);
  const minute = minutesFromMidnight % 60;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0) - NAIROBI_OFFSET_MS);
}

/**
 * Every offered viewing start time (ignoring booked counts) in `[now + 2h, now + 14d]`,
 * keyed by epoch milliseconds with its slot capacity.
 */
export function offeredSlotTimes(
  slots: readonly ViewingSlotRule[],
  now: Date = new Date(),
): Map<number, { startsAt: Date; capacity: number }> {
  const out = new Map<number, { startsAt: Date; capacity: number }>();
  if (slots.length === 0) return out;

  const minMs = now.getTime() + MIN_LEAD_MS;
  const maxMs = now.getTime() + MAX_AHEAD_MS;

  const startDay = nairobiDateIso(new Date(minMs));
  const endDay = nairobiDateIso(new Date(maxMs));

  const byWeekday = new Map<number, ViewingSlotRule[]>();
  for (const s of slots) {
    const list = byWeekday.get(s.weekday) ?? [];
    list.push(s);
    byWeekday.set(s.weekday, list);
  }

  let day = startDay;
  while (day <= endDay) {
    const { weekday } = parseNairobiDate(day);
    const daySlots = byWeekday.get(weekday);
    if (daySlots) {
      for (const s of daySlots) {
        const startMin = parseTimeMinutes(s.startTime);
        const endMin = parseTimeMinutes(s.endTime);
        if (startMin === null || endMin === null || s.slotMinutes <= 0) continue;
        for (let m = startMin; m + s.slotMinutes <= endMin; m += s.slotMinutes) {
          const startsAt = nairobiInstant(day, m);
          const ms = startsAt.getTime();
          if (ms >= minMs && ms <= maxMs) {
            out.set(ms, { startsAt, capacity: s.capacity });
          }
        }
      }
    }
    day = nextNairobiDate(day);
  }

  return out;
}

/**
 * Computes sorted bookable `Date` instants for a property:
 * - every `slotMinutes` step from `startTime` whose full length fits by `endTime`
 * - between `now + 2 hours` and `now + 14 days` (Nairobi wall-clock days)
 * - excluding any time where `BOOKED` viewings >= `capacity`.
 */
export function computeBookableTimes(
  slots: readonly ViewingSlotRule[],
  bookedAtMs: ReadonlyMap<number, number> | readonly Date[],
  now: Date = new Date(),
): Date[] {
  const offered = offeredSlotTimes(slots, now);
  if (offered.size === 0) return [];

  let counts: ReadonlyMap<number, number>;
  if (Array.isArray(bookedAtMs)) {
    const m = new Map<number, number>();
    for (const d of bookedAtMs as readonly Date[]) {
      const k = d.getTime();
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    counts = m;
  } else {
    counts = bookedAtMs as ReadonlyMap<number, number>;
  }

  const available: Date[] = [];
  for (const [ms, entry] of offered) {
    if ((counts.get(ms) ?? 0) < entry.capacity) {
      available.push(entry.startsAt);
    }
  }
  available.sort((a, b) => a.getTime() - b.getTime());
  return available;
}

/** Staff can book any future instant on the hour (:00) or half-hour (:30) in Nairobi time. */
export function parseStaffViewingTime(raw: string, now: Date = new Date()): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw AppError.fieldInvalid('startsAt', 'Choose a valid viewing date and time');
  }
  if (parsed.getTime() <= now.getTime()) {
    throw AppError.fieldInvalid('startsAt', 'Viewing time must be in the future');
  }
  if (parsed.getUTCSeconds() !== 0 || parsed.getUTCMilliseconds() !== 0) {
    throw AppError.fieldInvalid('startsAt', 'Viewing time must be on the hour or half-hour');
  }
  const shifted = new Date(parsed.getTime() + NAIROBI_OFFSET_MS);
  const mins = shifted.getUTCMinutes();
  if (mins !== 0 && mins !== 30) {
    throw AppError.fieldInvalid('startsAt', 'Viewing time must be on the hour or half-hour');
  }
  return parsed;
}

/** Formats an instant in Nairobi local time as "Tue 9 Dec, 10:30" (pure ASCII / GSM-7). */
export function formatViewingTimeNairobi(instant: Date): string {
  const shifted = new Date(instant.getTime() + NAIROBI_OFFSET_MS);
  const dow = DAYS[shifted.getUTCDay()]!;
  const day = shifted.getUTCDate();
  const mon = MONTHS[shifted.getUTCMonth()]!;
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dow} ${day} ${mon}, ${hh}:${mm}`;
}

/**
 * Normalizes arbitrary text so it stays strictly within the GSM-7 character set
 * (replacing curly quotes, em/en dashes, middle dots, ellipses, and non-GSM-7 characters).
 */
export function toGsm7Plain(raw: string): string {
  const replaced = raw
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00B7/g, '-')
    .replace(/\u00A0/g, ' ');

  let out = '';
  for (const ch of replaced) {
    if (isGsm7(ch)) {
      out += ch;
    } else {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      out += base && isGsm7(base) ? base : ' ';
    }
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

export function firstNameOf(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return 'Applicant';
  return trimmed.split(/\s+/)[0]!;
}

export function enquiryOtpSmsText(businessName: string, code: string, minutes = 10): string {
  return `Your ${toGsm7Plain(businessName)} code is ${code}. It expires in ${minutes} minutes.`;
}

export function viewingBookedSmsText(p: {
  businessName: string;
  vacancyTitle: string;
  startsAt: Date;
  contactPhone: string;
}): string {
  return `${toGsm7Plain(p.businessName)}: your viewing of ${toGsm7Plain(p.vacancyTitle)} is on ${formatViewingTimeNairobi(p.startsAt)}. To change it, call ${toGsm7Plain(p.contactPhone)}.`;
}

export function viewingStaffSmsText(p: {
  businessName: string;
  vacancyTitle: string;
  propertyName: string;
  unitNumber: string;
  startsAt: Date;
  firstName: string;
  applicantPhone: string;
}): string {
  return `${toGsm7Plain(p.businessName)}: viewing on ${formatViewingTimeNairobi(p.startsAt)} for ${toGsm7Plain(p.vacancyTitle)} (${toGsm7Plain(p.propertyName)} Unit ${toGsm7Plain(p.unitNumber)}), ${toGsm7Plain(p.firstName)}, ${toGsm7Plain(p.applicantPhone)}.`;
}

export function viewingCancelledSmsText(p: {
  businessName: string;
  startsAt: Date;
  reason?: string | null;
  contactPhone: string;
}): string {
  const cleanedReason = p.reason
    ? toGsm7Plain(p.reason)
        .replace(/[.!?]+$/, '')
        .trim()
    : '';
  const middle = cleanedReason ? ` ${cleanedReason}.` : '';
  return `${toGsm7Plain(p.businessName)}: your viewing on ${formatViewingTimeNairobi(p.startsAt)} has been cancelled.${middle} Call ${toGsm7Plain(p.contactPhone)} to rebook.`;
}

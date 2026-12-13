import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import type { CalendarChannel } from '../../../generated/prisma/client.js';
import { addDays } from '../../billing/billing-math.js';

export const MAX_ICS_EVENTS = 2000;
export const MAX_SUMMARY_LENGTH = 200;
const NAIROBI_OFFSET_MS = 3 * 3600_000;

export const CALENDAR_CHANNEL_LABELS: Record<CalendarChannel, string> = {
  AIRBNB: 'Airbnb',
  BOOKING_COM: 'Booking.com',
  VRBO: 'Vrbo',
  OTHER: 'Other',
};

export interface ParsedIcsEvent {
  uid: string;
  checkIn: string;
  checkOut: string;
  summary: string | null;
}

export interface ParseIcsResult {
  events: ParsedIcsEvent[];
  skipped: number;
}

export function formatExternalHostNote(channel: CalendarChannel, summary: string | null): string {
  const ch = CALENDAR_CHANNEL_LABELS[channel];
  const s = summary?.trim();
  return s ? `${ch}: ${s}` : ch;
}

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses an iCal DTSTART/DTEND value into a YYYY-MM-DD date string in Africa/Nairobi time.
 * Supports VALUE=DATE (`YYYYMMDD`), UTC date-times (`YYYYMMDDTHHMMSSZ`, shifted +03:00),
 * and local/TZID date-times (`YYYYMMDDTHHMMSS`).
 */
function parseIcsDate(rawValue: string): string | null {
  const v = rawValue.trim();

  // Date-only: YYYYMMDD
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (dateOnly) {
    const iso = `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`;
    return isValidIsoDate(iso) ? iso : null;
  }

  // Date-time: YYYYMMDDTHHMMSS(Z)?
  const dt = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(v);
  if (!dt) return null;

  const year = Number(dt[1]);
  const month = Number(dt[2]);
  const day = Number(dt[3]);
  const hour = Number(dt[4]);
  const minute = Number(dt[5]);
  const second = Number(dt[6]);
  const isUtc = Boolean(dt[7]);

  const checkIso = `${dt[1]}-${dt[2]}-${dt[3]}`;
  if (!isValidIsoDate(checkIso) || hour > 23 || minute > 59 || second > 59) return null;

  if (isUtc) {
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const nairobi = new Date(utcMs + NAIROBI_OFFSET_MS);
    const y = nairobi.getUTCFullYear();
    const m = String(nairobi.getUTCMonth() + 1).padStart(2, '0');
    const d = String(nairobi.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return checkIso;
}

function isValidIsoDate(iso: string): boolean {
  try {
    const d = parseDateOnly(iso);
    return formatDateOnly(d) === iso;
  } catch {
    return false;
  }
}

function addTwoYearsIso(today: string): string {
  const d = parseDateOnly(today);
  return formatDateOnly(addDays(d, 730));
}

/**
 * Pure RFC 5545 VEVENT parser for external iCal feeds (Phase 20, decision 8 & plan review change 4).
 * - Throws if `BEGIN:VCALENDAR` is missing or if the feed has more than 2,000 VEVENTs.
 * - Unfolds RFC 5545 continuation lines.
 * - Skips events with `checkOut <= today`, `checkIn > today + 2 years`, `RRULE`, missing `UID`,
 *   or invalid/empty dates (`checkOut <= checkIn`).
 * - Keeps the first occurrence when a `UID` appears more than once.
 */
export function parseIcsEvents(text: string, today: string): ParseIcsResult {
  const unfolded = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');
  const lines = unfolded.split('\n');

  const hasCalendar = lines.some((l) => l.trim().toUpperCase() === 'BEGIN:VCALENDAR');
  if (!hasCalendar) {
    throw new Error('The link did not return a valid calendar (missing BEGIN:VCALENDAR)');
  }

  const maxStart = addTwoYearsIso(today);
  const seenUids = new Set<string>();
  const events: ParsedIcsEvent[] = [];
  let totalVevents = 0;
  let skipped = 0;

  let inEvent = false;
  let uid: string | null = null;
  let dtStart: string | null = null;
  let dtEnd: string | null = null;
  let summary: string | null = null;
  let hasRrule = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();

    if (upper === 'BEGIN:VEVENT') {
      totalVevents++;
      if (totalVevents > MAX_ICS_EVENTS) {
        throw new Error(`Calendar feed has too many events (maximum ${MAX_ICS_EVENTS})`);
      }
      inEvent = true;
      uid = null;
      dtStart = null;
      dtEnd = null;
      summary = null;
      hasRrule = false;
      continue;
    }

    if (upper === 'END:VEVENT') {
      if (!inEvent) continue;
      inEvent = false;

      if (hasRrule || !uid || !dtStart) {
        skipped++;
        continue;
      }

      const checkIn = parseIcsDate(dtStart);
      if (!checkIn) {
        skipped++;
        continue;
      }

      const checkOut = dtEnd
        ? parseIcsDate(dtEnd)
        : formatDateOnly(addDays(parseDateOnly(checkIn), 1));
      if (!checkOut || checkOut <= checkIn) {
        skipped++;
        continue;
      }

      // Plan review change 4: skip past events (checkOut <= today) and events > 2 years ahead.
      if (checkOut <= today || checkIn > maxStart) {
        skipped++;
        continue;
      }

      // Repeated UID keeps the first occurrence.
      if (seenUids.has(uid)) {
        continue;
      }
      seenUids.add(uid);

      const cleanSummary = summary ? unescapeIcsText(summary).slice(0, MAX_SUMMARY_LENGTH) : null;
      events.push({
        uid,
        checkIn,
        checkOut,
        summary: cleanSummary || null,
      });
      continue;
    }

    if (!inEvent) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const propPart = line.slice(0, colonIdx);
    const valPart = line.slice(colonIdx + 1);
    const propName = propPart.split(';')[0]!.trim().toUpperCase();

    switch (propName) {
      case 'UID':
        uid = valPart.trim() || null;
        break;
      case 'DTSTART':
        dtStart = valPart.trim();
        break;
      case 'DTEND':
        dtEnd = valPart.trim();
        break;
      case 'SUMMARY':
        summary = valPart;
        break;
      case 'RRULE':
        hasRrule = true;
        break;
    }
  }

  return { events, skipped };
}

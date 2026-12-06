import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { toCsv } from '../../common/http/csv.js';
import { daysBetween, nairobiNowParts } from './gate.rules.js';

export const MAX_GATE_REPORT_DAYS = 92;
export const INSIDE_AT_LOOKBACK_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_GATE_LOG_MAX_ROWS = 50_000;

const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
const ISO_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export type GateReportSource = 'ONE_OFF_PASS' | 'REPEATING_PASS' | 'WALK_IN';

export function gateSourceLabel(source: GateReportSource): string {
  switch (source) {
    case 'ONE_OFF_PASS':
      return 'One-off pass';
    case 'REPEATING_PASS':
      return 'Repeating pass';
    case 'WALK_IN':
      return 'Walk-in';
  }
}

/**
 * Parses an ISO-8601 date-time string that explicitly carries a timezone offset or `Z`.
 * Rejects naive timestamps without an offset and invalid calendar dates.
 */
export function parseIsoDateTimeWithZone(raw: string): Date | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = ISO_WITH_TZ_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;

  // Verify real calendar date (no Feb 30 rollover)
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() + 1 !== month ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Validates an inclusive YYYY-MM-DD range (to >= from, at most 92 days inclusive). */
export function validateReportDateRange(
  from: string,
  to: string,
): { field: string; message: string } | null {
  const diff = daysBetween(from, to);
  if (diff < 0) {
    return { field: 'to', message: 'End date must be on or after start date' };
  }
  if (diff + 1 > MAX_GATE_REPORT_DAYS) {
    return {
      field: 'to',
      message: `Date range can be at most ${MAX_GATE_REPORT_DAYS} days`,
    };
  }
  return null;
}

/** Returns every YYYY-MM-DD day from `from` through `to` inclusive. */
export function eachDayInRange(from: string, to: string): string[] {
  const count = daysBetween(from, to) + 1;
  if (count <= 0) return [];
  const startMs = parseDateOnly(from).getTime();
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(formatDateOnly(new Date(startMs + i * 86_400_000)));
  }
  return out;
}

/** Nairobi (UTC+3 all year) calendar day (`YYYY-MM-DD`) for a moment. */
export function nairobiDayOf(moment: Date): string {
  return nairobiNowParts(moment).today;
}

/** Nairobi (UTC+3 all year) date and time formatted as `YYYY-MM-DD HH:mm:ss`. */
export function formatNairobiDateTime(moment: Date): string {
  const shifted = new Date(moment.getTime() + NAIROBI_OFFSET_MS);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function walkInResidentLabel(walkIn: {
  status: string;
  decidedByTenant?: { firstName: string; lastName: string } | null;
}): string {
  if (walkIn.decidedByTenant) {
    return `${walkIn.decidedByTenant.firstName} ${walkIn.decidedByTenant.lastName}`.trim();
  }
  if (walkIn.status === 'GUARD_ADMITTED' || walkIn.status === 'GUARD_REFUSED') {
    return 'Guard';
  }
  return '';
}

export interface DailyReportProperty {
  id: string;
  code: string;
  name: string;
}

export interface DailyReportGateEventInput {
  propertyId: string;
  kind: 'ENTRY' | 'EXIT';
  at: Date;
  passKind: 'ONE_OFF' | 'REPEATING' | null;
  walkInId: string | null;
}

export interface DailyReportWalkInInput {
  propertyId: string;
  status: string;
  createdAt: Date;
}

export interface DailyReportCounts {
  entriesTotal: number;
  entriesOneOff: number;
  entriesRepeating: number;
  entriesWalkIn: number;
  exits: number;
  walkInsRecorded: number;
  walkInsRefused: number;
}

export interface DailyReportRow extends DailyReportCounts {
  date: string;
  propertyId: string;
  propertyCode: string;
  propertyName: string;
}

export function buildDailyReport(
  days: readonly string[],
  properties: readonly DailyReportProperty[],
  events: readonly DailyReportGateEventInput[],
  walkIns: readonly DailyReportWalkInInput[],
): { rows: DailyReportRow[]; totals: DailyReportCounts } {
  const rows: DailyReportRow[] = [];
  const byKey = new Map<string, DailyReportRow>();

  for (const day of days) {
    for (const p of properties) {
      const row: DailyReportRow = {
        date: day,
        propertyId: p.id,
        propertyCode: p.code,
        propertyName: p.name,
        entriesTotal: 0,
        entriesOneOff: 0,
        entriesRepeating: 0,
        entriesWalkIn: 0,
        exits: 0,
        walkInsRecorded: 0,
        walkInsRefused: 0,
      };
      rows.push(row);
      byKey.set(`${day}:${p.id}`, row);
    }
  }

  for (const ev of events) {
    const day = nairobiDayOf(ev.at);
    const row = byKey.get(`${day}:${ev.propertyId}`);
    if (!row) continue;
    if (ev.kind === 'ENTRY') {
      row.entriesTotal++;
      if (ev.walkInId) {
        row.entriesWalkIn++;
      } else if (ev.passKind === 'REPEATING') {
        row.entriesRepeating++;
      } else {
        row.entriesOneOff++;
      }
    } else {
      row.exits++;
    }
  }

  for (const w of walkIns) {
    const day = nairobiDayOf(w.createdAt);
    const row = byKey.get(`${day}:${w.propertyId}`);
    if (!row) continue;
    row.walkInsRecorded++;
    if (w.status === 'REJECTED' || w.status === 'GUARD_REFUSED') {
      row.walkInsRefused++;
    }
  }

  const totals: DailyReportCounts = {
    entriesTotal: 0,
    entriesOneOff: 0,
    entriesRepeating: 0,
    entriesWalkIn: 0,
    exits: 0,
    walkInsRecorded: 0,
    walkInsRefused: 0,
  };
  for (const r of rows) {
    totals.entriesTotal += r.entriesTotal;
    totals.entriesOneOff += r.entriesOneOff;
    totals.entriesRepeating += r.entriesRepeating;
    totals.entriesWalkIn += r.entriesWalkIn;
    totals.exits += r.exits;
    totals.walkInsRecorded += r.walkInsRecorded;
    totals.walkInsRefused += r.walkInsRefused;
  }

  return { rows, totals };
}

export interface InsideAtRowView {
  entryId: string;
  enteredAt: Date;
  leftAt: Date | null;
  visitorName: string;
  visitorPhone: string | null;
  plate: string | null;
  unitNumber: string;
  source: GateReportSource;
  residentName: string;
  recordedByName: string;
}

export function insideAtToCsv(rows: readonly InsideAtRowView[]): string {
  return toCsv(
    [
      'Entered at (Nairobi)',
      'Left at (Nairobi)',
      'Visitor',
      'Phone',
      'Plate',
      'Unit',
      'Source',
      'Resident',
      'Recorded by',
    ],
    rows.map((r) => [
      formatNairobiDateTime(r.enteredAt),
      r.leftAt ? formatNairobiDateTime(r.leftAt) : '',
      r.visitorName,
      r.visitorPhone ?? '',
      r.plate ?? '',
      r.unitNumber,
      gateSourceLabel(r.source),
      r.residentName,
      r.recordedByName,
    ]),
  );
}

export function dailyReportToCsv(
  rows: readonly DailyReportRow[],
  totals: DailyReportCounts,
): string {
  return toCsv(
    [
      'Date',
      'Property',
      'Entries total',
      'One-off pass',
      'Repeating pass',
      'Walk-in entries',
      'Exits',
      'Walk-ins recorded',
      'Walk-ins turned away',
    ],
    [
      ...rows.map((r) => [
        r.date,
        r.propertyName,
        r.entriesTotal,
        r.entriesOneOff,
        r.entriesRepeating,
        r.entriesWalkIn,
        r.exits,
        r.walkInsRecorded,
        r.walkInsRefused,
      ]),
      [
        'Total',
        '',
        totals.entriesTotal,
        totals.entriesOneOff,
        totals.entriesRepeating,
        totals.entriesWalkIn,
        totals.exits,
        totals.walkInsRecorded,
        totals.walkInsRefused,
      ],
    ],
  );
}

export interface GateLogCsvRow {
  at: Date;
  kind: 'ENTRY' | 'EXIT';
  visitorName: string;
  visitorPhone: string | null;
  plate: string | null;
  propertyName: string;
  unitNumber: string;
  source: GateReportSource;
  residentName: string;
  recordedByName: string;
}

export function gateLogToCsv(rows: readonly GateLogCsvRow[]): string {
  return toCsv(
    [
      'Date and time (Nairobi)',
      'Event',
      'Visitor',
      'Phone',
      'Plate',
      'Property',
      'Unit',
      'Source',
      'Resident or decider',
      'Recorded by',
    ],
    rows.map((r) => [
      formatNairobiDateTime(r.at),
      r.kind === 'ENTRY' ? 'Entry' : 'Exit',
      r.visitorName,
      r.visitorPhone ?? '',
      r.plate ?? '',
      r.propertyName,
      r.unitNumber,
      gateSourceLabel(r.source),
      r.residentName,
      r.recordedByName,
    ]),
  );
}

function slugCode(code: string): string {
  return code
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function gateLogFilename(from: string, to: string, propertyCode?: string | null): string {
  const c = propertyCode ? slugCode(propertyCode) : '';
  return c ? `gate-log-${c}-${from}-to-${to}.csv` : `gate-log-${from}-to-${to}.csv`;
}

export function dailyReportFilename(
  from: string,
  to: string,
  propertyCode?: string | null,
): string {
  const c = propertyCode ? slugCode(propertyCode) : '';
  return c ? `gate-daily-${c}-${from}-to-${to}.csv` : `gate-daily-${from}-to-${to}.csv`;
}

export function insideAtFilename(atDay: string, propertyCode: string): string {
  const c = slugCode(propertyCode) || 'property';
  return `gate-inside-at-${c}-${atDay}.csv`;
}

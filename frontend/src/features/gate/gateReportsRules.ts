import type { GateReportSource } from './types';

export const MAX_GATE_REPORT_DAYS = 92;

function dayDiff(a: string, b: string): number {
  const msA = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const msB = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((msB - msA) / 86_400_000);
}

/** Builds an explicit Nairobi (+03:00) ISO-8601 date-time string from picked date & time inputs. */
export function buildNairobiIsoDateTime(date: string, time: string): string | null {
  const d = date.trim();
  const t = time.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  if (!/^\d{2}:\d{2}$/.test(t)) return null;
  const hh = Number(t.slice(0, 2));
  const mm = Number(t.slice(3, 5));
  if (hh > 23 || mm > 59) return null;
  const iso = `${d}T${t}:00+03:00`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return iso;
}

/** Current Nairobi HH:mm string for initializing the inside-at time input. */
export function currentNairobiTimeHHMM(now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Returns `{ from, to }` covering the last `days` inclusive days ending on `today` (`YYYY-MM-DD`). */
export function lastNDaysRange(today: string, days = 7): { from: string; to: string } {
  const ms = Date.UTC(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)) - 1,
    Number(today.slice(8, 10)),
  );
  const fromDate = new Date(ms - (Math.max(1, days) - 1) * 86_400_000);
  const yyyy = fromDate.getUTCFullYear();
  const mm = String(fromDate.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(fromDate.getUTCDate()).padStart(2, '0');
  return { from: `${yyyy}-${mm}-${dd}`, to: today };
}

export function validateGateReportRange(
  from: string,
  to: string,
): { ok: true } | { ok: false; error: string } {
  if (!from || !to) {
    return { ok: false, error: 'Choose both start and end dates.' };
  }
  const diff = dayDiff(from, to);
  if (diff < 0) {
    return { ok: false, error: 'End date must be on or after start date.' };
  }
  if (diff + 1 > MAX_GATE_REPORT_DAYS) {
    return { ok: false, error: `Date range can be at most ${MAX_GATE_REPORT_DAYS} days.` };
  }
  return { ok: true };
}

export function validateInsideAtInput(
  propertyId: string,
  date: string,
  time: string,
  now: Date = new Date(),
): { ok: true; at: string } | { ok: false; error: string } {
  if (!propertyId) {
    return { ok: false, error: 'Select a property.' };
  }
  const at = buildNairobiIsoDateTime(date, time);
  if (!at) {
    return { ok: false, error: 'Choose a valid date and time.' };
  }
  if (new Date(at).getTime() > now.getTime()) {
    return { ok: false, error: 'Date and time cannot be in the future.' };
  }
  return { ok: true, at };
}

function slugCode(code: string): string {
  return code
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function gateLogCsvFilename(
  from: string,
  to: string,
  propertyCode?: string | null,
): string {
  const c = propertyCode ? slugCode(propertyCode) : '';
  return c ? `gate-log-${c}-${from}-to-${to}.csv` : `gate-log-${from}-to-${to}.csv`;
}

export function gateDailyCsvFilename(
  from: string,
  to: string,
  propertyCode?: string | null,
): string {
  const c = propertyCode ? slugCode(propertyCode) : '';
  return c ? `gate-daily-${c}-${from}-to-${to}.csv` : `gate-daily-${from}-to-${to}.csv`;
}

export function gateInsideAtCsvFilename(date: string, propertyCode?: string | null): string {
  const c = propertyCode ? slugCode(propertyCode) : 'property';
  return `gate-inside-at-${c || 'property'}-${date}.csv`;
}

export function gateReportSourceLabel(source: GateReportSource): string {
  switch (source) {
    case 'ONE_OFF_PASS':
      return 'One-off pass';
    case 'REPEATING_PASS':
      return 'Repeating pass';
    case 'WALK_IN':
      return 'Walk-in';
  }
}

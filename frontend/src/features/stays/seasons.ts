import { fromMinor, toMinorString } from './money';
import type { SeasonRule } from './types';

export const MAX_SEASONS_PER_LISTING = 20;
export const MAX_SEASON_NAME_LEN = 60;
export const MIN_SEASON_ADJUST_BPS = -9000;
export const MAX_SEASON_ADJUST_BPS = 30000;

export const SEASON_MONTHS = [
  { value: 1, label: 'January', short: 'Jan', maxDays: 31 },
  { value: 2, label: 'February', short: 'Feb', maxDays: 28 },
  { value: 3, label: 'March', short: 'Mar', maxDays: 31 },
  { value: 4, label: 'April', short: 'Apr', maxDays: 30 },
  { value: 5, label: 'May', short: 'May', maxDays: 31 },
  { value: 6, label: 'June', short: 'Jun', maxDays: 30 },
  { value: 7, label: 'July', short: 'Jul', maxDays: 31 },
  { value: 8, label: 'August', short: 'Aug', maxDays: 31 },
  { value: 9, label: 'September', short: 'Sep', maxDays: 30 },
  { value: 10, label: 'October', short: 'Oct', maxDays: 31 },
  { value: 11, label: 'November', short: 'Nov', maxDays: 30 },
  { value: 12, label: 'December', short: 'Dec', maxDays: 31 },
] as const;

const DAYS_IN_NON_LEAP_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const DAYS_IN_LEAP_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const ALL_366_DAYS: readonly string[] = (() => {
  const days: string[] = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const maxD = DAYS_IN_LEAP_MONTH[m]!;
    for (let d = 1; d <= maxD; d++) {
      days.push(`${mm}-${String(d).padStart(2, '0')}`);
    }
  }
  return days;
})();

const MM_DD_RE = /^(\d{2})-(\d{2})$/;

export type SeasonPriceMode = 'FIXED' | 'INCREASE' | 'DECREASE';

export interface DraftSeason {
  name: string;
  fromMonth: number;
  fromDay: number;
  toMonth: number;
  toDay: number;
  mode: SeasonPriceMode;
  value: string;
}

export interface SeasonRulePayloadItem {
  name: string;
  fromDay: string;
  toDay: string;
  nightlyPrice?: string;
  adjustBps?: number;
}

export interface SeasonCheckItem {
  name: string;
  fromDay: string;
  toDay: string;
  nightlyPrice?: bigint | null;
  adjustBps?: number | null;
}

export interface SeasonProblem {
  field: string;
  message: string;
}

export function toMonthDay(month: number, day: number): string {
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseMonthDay(mmDd: string): { month: number; day: number } {
  const m = MM_DD_RE.exec(mmDd);
  if (!m) return { month: 1, day: 1 };
  return { month: Number(m[1]), day: Number(m[2]) };
}

export function maxDaysForSeasonMonth(month: number): number {
  return DAYS_IN_NON_LEAP_MONTH[month] ?? 31;
}

export function formatSeasonDay(mmDd: string): string {
  const { month, day } = parseMonthDay(mmDd);
  const info = SEASON_MONTHS[month - 1];
  return info ? `${day} ${info.short}` : mmDd;
}

export function formatSeasonSummary(
  s: SeasonRule,
  formatKes: (minor: number) => string,
): string {
  const range = `${formatSeasonDay(s.fromDay)} to ${formatSeasonDay(s.toDay)}`;
  if (s.nightlyPrice !== null) {
    return `${s.name} (${range}): ${formatKes(Number(s.nightlyPrice))}`;
  }
  if (s.adjustBps !== null) {
    const pct = Math.round(s.adjustBps / 100);
    return `${s.name} (${range}): ${pct > 0 ? `+${pct}%` : `${pct}%`}`;
  }
  return `${s.name} (${range})`;
}

export function seasonToDraft(s: SeasonRule): DraftSeason {
  const from = parseMonthDay(s.fromDay);
  const to = parseMonthDay(s.toDay);
  if (s.adjustBps !== null && s.adjustBps !== undefined) {
    const mode: SeasonPriceMode = s.adjustBps >= 0 ? 'INCREASE' : 'DECREASE';
    const pct = Math.round(Math.abs(s.adjustBps) / 100);
    return {
      name: s.name,
      fromMonth: from.month,
      fromDay: from.day,
      toMonth: to.month,
      toDay: to.day,
      mode,
      value: String(pct),
    };
  }
  return {
    name: s.name,
    fromMonth: from.month,
    fromDay: from.day,
    toMonth: to.month,
    toDay: to.day,
    mode: 'FIXED',
    value: s.nightlyPrice ? fromMinor(s.nightlyPrice) : '',
  };
}

export function toDraftSeasons(items: readonly SeasonRule[]): DraftSeason[] {
  return items.map(seasonToDraft);
}

export function emptyDraftSeason(): DraftSeason {
  return {
    name: '',
    fromMonth: 12,
    fromDay: 15,
    toMonth: 1,
    toDay: 5,
    mode: 'INCREASE',
    value: '20',
  };
}

function isValidSeasonBoundary(day: string): { ok: true } | { ok: false; message: string } {
  const m = MM_DD_RE.exec(day);
  if (!m) return { ok: false, message: 'Enter a valid month and day (MM-DD)' };
  const month = Number(m[1]);
  const dom = Number(m[2]);
  if (month === 2 && dom === 29) {
    return { ok: false, message: '29 February cannot be a season start or end date' };
  }
  if (month < 1 || month > 12 || dom < 1 || dom > DAYS_IN_NON_LEAP_MONTH[month]!) {
    return { ok: false, message: 'Enter a valid month and day (MM-DD)' };
  }
  return { ok: true };
}

function coversMd(fromDay: string, toDay: string, md: string): boolean {
  return fromDay <= toDay ? md >= fromDay && md <= toDay : md >= fromDay || md <= toDay;
}

/** Matches backend `checkSeasons` rules and messages. */
export function checkSeasons(items: readonly SeasonCheckItem[]): SeasonProblem | null {
  if (items.length > MAX_SEASONS_PER_LISTING) {
    return {
      field: 'items',
      message: `A listing can have at most ${MAX_SEASONS_PER_LISTING} seasons`,
    };
  }

  const normalized: { name: string; fromDay: string; toDay: string }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const trimmedName = item.name.trim();
    if (trimmedName.length < 1 || trimmedName.length > MAX_SEASON_NAME_LEN) {
      return {
        field: `items[${i}].name`,
        message: `Season name must be 1 to ${MAX_SEASON_NAME_LEN} characters`,
      };
    }

    const fromCheck = isValidSeasonBoundary(item.fromDay);
    if (!fromCheck.ok) {
      return { field: `items[${i}].fromDay`, message: fromCheck.message };
    }
    const toCheck = isValidSeasonBoundary(item.toDay);
    if (!toCheck.ok) {
      return { field: `items[${i}].toDay`, message: toCheck.message };
    }

    const hasPrice = item.nightlyPrice !== null && item.nightlyPrice !== undefined;
    const hasAdjust = item.adjustBps !== null && item.adjustBps !== undefined;
    if (hasPrice && hasAdjust) {
      return {
        field: `items[${i}]`,
        message: 'Set either a fixed nightly price or a percentage adjustment, not both',
      };
    }
    if (!hasPrice && !hasAdjust) {
      return {
        field: `items[${i}]`,
        message: 'Set either a fixed nightly price or a percentage adjustment',
      };
    }

    if (hasPrice) {
      const price = item.nightlyPrice!;
      if (price <= 0n) {
        return { field: `items[${i}].nightlyPrice`, message: 'Price must be greater than zero' };
      }
      if (price % 100n !== 0n) {
        return { field: `items[${i}].nightlyPrice`, message: 'Use whole shillings' };
      }
    }

    if (hasAdjust) {
      const bps = item.adjustBps!;
      if (
        !Number.isInteger(bps) ||
        bps === 0 ||
        bps < MIN_SEASON_ADJUST_BPS ||
        bps > MAX_SEASON_ADJUST_BPS
      ) {
        return {
          field: `items[${i}].adjustBps`,
          message: 'Percentage adjustment must be between -90% and +300%, and cannot be 0%',
        };
      }
    }

    normalized.push({ name: trimmedName, fromDay: item.fromDay, toDay: item.toDay });
  }

  for (const md of ALL_366_DAYS) {
    let first: string | null = null;
    for (const s of normalized) {
      if (coversMd(s.fromDay, s.toDay, md)) {
        if (first !== null) {
          return { field: 'items', message: `${first} and ${s.name} overlap` };
        }
        first = s.name;
      }
    }
  }

  return null;
}

export function buildSeasonsPayload(
  rows: readonly DraftSeason[],
): { ok: true; payload: { items: SeasonRulePayloadItem[] } } | { ok: false; error: string } {
  const payloadItems: SeasonRulePayloadItem[] = [];
  const checkItems: SeasonCheckItem[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const name = r.name.trim();
    const fromDay = toMonthDay(r.fromMonth, r.fromDay);
    const toDay = toMonthDay(r.toMonth, r.toDay);

    if (r.mode === 'FIXED') {
      const minor = toMinorString(r.value);
      if (!minor || BigInt(minor) <= 0n) {
        return {
          ok: false,
          error: `Season ${i + 1}: enter a whole-shilling price greater than 0.`,
        };
      }
      payloadItems.push({ name, fromDay, toDay, nightlyPrice: minor });
      checkItems.push({ name, fromDay, toDay, nightlyPrice: BigInt(minor), adjustBps: null });
    } else {
      const raw = r.value.trim();
      if (!/^\d+$/.test(raw)) {
        return {
          ok: false,
          error:
            r.mode === 'INCREASE'
              ? `Season ${i + 1}: enter a whole percentage from 1 to 300.`
              : `Season ${i + 1}: enter a whole percentage from 1 to 90.`,
        };
      }
      const pct = Number(raw);
      if (r.mode === 'INCREASE' && (pct < 1 || pct > 300)) {
        return {
          ok: false,
          error: `Season ${i + 1}: enter a whole percentage from 1 to 300.`,
        };
      }
      if (r.mode === 'DECREASE' && (pct < 1 || pct > 90)) {
        return {
          ok: false,
          error: `Season ${i + 1}: enter a whole percentage from 1 to 90.`,
        };
      }
      const adjustBps = r.mode === 'INCREASE' ? pct * 100 : -pct * 100;
      payloadItems.push({ name, fromDay, toDay, adjustBps });
      checkItems.push({ name, fromDay, toDay, nightlyPrice: null, adjustBps });
    }
  }

  const problem = checkSeasons(checkItems);
  if (problem) {
    return { ok: false, error: problem.message };
  }

  return { ok: true, payload: { items: payloadItems } };
}

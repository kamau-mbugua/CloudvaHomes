import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { seasonCovers } from './seasons.js';

const DAY_MS = 86_400_000;

/** Sunday = 0 .. Saturday = 6 (matches Date.prototype.getUTCDay()). */
const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** Display order: Monday first (1, 2, 3, 4, 5, 6, 0). */
function mondayFirstRank(day: number): number {
  return day === 0 ? 7 : day;
}

export function formatWeekdayList(days: readonly number[]): string {
  const names = [...new Set(days)]
    .sort((a, b) => mondayFirstRank(a) - mondayFirstRank(b))
    .map((d) => WEEKDAY_NAMES[d] ?? String(d));
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} or ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

export interface SeasonStayRuleInput {
  name: string;
  fromDay: string;
  toDay: string;
  minNights?: number | null;
  maxNights?: number | null;
  checkInDays?: readonly number[];
}

export interface ResolvedStayRules {
  minNights: number;
  maxNights: number | null;
  checkInDays: number[];
  minSeason: string | null;
  maxSeason: string | null;
  checkInSeason: string | null;
  /** The season's name when any stay rule came from a season; null otherwise. */
  season: string | null;
}

export interface StayProblem {
  field: 'checkIn' | 'checkOut';
  message: string;
}

/**
 * Resolves the effective stay rules for a stay starting on `checkIn` (`YYYY-MM-DD`).
 * The season covering `checkIn` replaces the listing's rules one at a time.
 */
export function stayRulesFor(
  checkIn: string,
  listing: { minNights: number; maxNights: number | null },
  seasons: readonly SeasonStayRuleInput[],
): ResolvedStayRules {
  const match = seasons.find((s) => seasonCovers(s, checkIn));
  const hasSeasonMin = match?.minNights !== null && match?.minNights !== undefined;
  const hasSeasonMax = match?.maxNights !== null && match?.maxNights !== undefined;
  const hasSeasonCheckIn = Boolean(match?.checkInDays && match.checkInDays.length > 0);

  const minNights = hasSeasonMin ? match!.minNights! : listing.minNights;
  const maxNights = hasSeasonMax ? match!.maxNights! : listing.maxNights;
  const checkInDays = hasSeasonCheckIn ? [...match!.checkInDays!] : [];

  const minSeason = hasSeasonMin ? match!.name : null;
  const maxSeason = hasSeasonMax ? match!.name : null;
  const checkInSeason = hasSeasonCheckIn ? match!.name : null;
  const season = minSeason ?? maxSeason ?? checkInSeason;

  return {
    minNights,
    maxNights,
    checkInDays,
    minSeason,
    maxSeason,
    checkInSeason,
    season,
  };
}

/**
 * Evaluates stay rules for `[checkIn, checkOut)` and returns any problems in order:
 * check-in day, minimum nights, maximum nights.
 * When `opts.gap` is true, minimum nights and check-in day are skipped; maximum nights still applies.
 */
export function stayProblems(
  checkIn: string,
  checkOut: string,
  rules: ResolvedStayRules,
  opts: { gap: boolean },
): StayProblem[] {
  const nights = Math.round(
    (parseDateOnly(checkOut).getTime() - parseDateOnly(checkIn).getTime()) / DAY_MS,
  );
  const problems: StayProblem[] = [];

  if (!opts.gap && rules.checkInDays.length > 0) {
    const dow = new Date(`${checkIn}T00:00:00.000Z`).getUTCDay();
    if (!rules.checkInDays.includes(dow)) {
      const list = formatWeekdayList(rules.checkInDays);
      const suffix = rules.checkInSeason ? ` (${rules.checkInSeason})` : '';
      problems.push({
        field: 'checkIn',
        message: `Check-in is on ${list} only${suffix}`,
      });
    }
  }

  if (!opts.gap && nights < rules.minNights) {
    const suffix = rules.minSeason ? ` (${rules.minSeason})` : '';
    problems.push({
      field: 'checkOut',
      message: `Minimum stay is ${rules.minNights} nights${suffix}`,
    });
  }

  if (rules.maxNights !== null && nights > rules.maxNights) {
    const suffix = rules.maxSeason ? ` (${rules.maxSeason})` : '';
    problems.push({
      field: 'checkOut',
      message: `Maximum stay is ${rules.maxNights} nights${suffix}`,
    });
  }

  return problems;
}

function toDayString(d: Date | string): string {
  return typeof d === 'string' ? d : formatDateOnly(d);
}

/**
 * True when `[checkIn, checkOut)` exactly fills the gap between two blocking bookings:
 * one booking checks out on `checkIn` AND another checks in on `checkOut`.
 */
export function isGapStay(
  checkIn: string,
  checkOut: string,
  bookings: readonly { checkIn: Date | string; checkOut: Date | string }[],
): boolean {
  let leftTouches = false;
  let rightTouches = false;
  for (const b of bookings) {
    if (toDayString(b.checkOut) === checkIn) leftTouches = true;
    if (toDayString(b.checkIn) === checkOut) rightTouches = true;
    if (leftTouches && rightTouches) return true;
  }
  return false;
}

export const MAX_SEASONS_PER_LISTING = 20;
export const MAX_SEASON_NAME_LEN = 60;
export const MIN_SEASON_ADJUST_BPS = -9000; // -90%
export const MAX_SEASON_ADJUST_BPS = 30000; // +300%
export const MIN_STAY_NIGHTS = 1;
export const MAX_STAY_NIGHTS = 365;

export interface SeasonRange {
  fromDay: string;
  toDay: string;
}

export interface SeasonPriceRule extends SeasonRange {
  name: string;
  nightlyPrice: bigint | null;
  adjustBps: number | null;
}

export interface SeasonCheckInput {
  name: string;
  fromDay: string;
  toDay: string;
  nightlyPrice?: bigint | null;
  adjustBps?: number | null;
  minNights?: number | null;
  maxNights?: number | null;
  checkInDays?: readonly number[] | null;
}

export interface SeasonProblem {
  field: string;
  message: string;
}

/** Max days per month in a non-leap year (used to validate fromDay/toDay — 02-29 is never allowed). */
const DAYS_IN_NON_LEAP_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** Max days per month in a leap year (all 366 canonical MM-DD days for overlap checking). */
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

function isValidSeasonBoundary(day: string): { ok: true } | { ok: false; message: string } {
  if (typeof day !== 'string') {
    return { ok: false, message: 'Enter a valid month and day (MM-DD)' };
  }
  const m = MM_DD_RE.exec(day);
  if (!m) {
    return { ok: false, message: 'Enter a valid month and day (MM-DD)' };
  }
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

function seasonCoversMd(season: SeasonRange, md: string): boolean {
  if (season.fromDay <= season.toDay) {
    return md >= season.fromDay && md <= season.toDay;
  }
  // Wraps past 31 December (e.g. 12-15 to 01-05)
  return md >= season.fromDay || md <= season.toDay;
}

/**
 * Returns true if `season` covers `night` (`YYYY-MM-DD`).
 * Handles normal ranges (`fromDay <= toDay`), single-night ranges (`fromDay === toDay`),
 * year-wrapping ranges (`fromDay > toDay`), and leap day (`YYYY-02-29`).
 */
export function seasonCovers(season: SeasonRange, night: string): boolean {
  const md = night.slice(5);
  return seasonCoversMd(season, md);
}

/**
 * Applies a season rule to a night's base rate (weekday or weekend).
 * - Fixed `nightlyPrice` replaces the rate.
 * - `adjustBps` scales the rate by `(10_000 + adjustBps) / 10_000`, rounded down to whole shillings (100 minor units).
 */
export function applySeasonPrice(baseRate: bigint, season: SeasonPriceRule): bigint {
  if (season.nightlyPrice !== null) {
    return season.nightlyPrice;
  }
  if (season.adjustBps !== null) {
    const raw = (baseRate * BigInt(10000 + season.adjustBps)) / 10000n;
    return (raw / 100n) * 100n;
  }
  return baseRate;
}

/**
 * Validates a listing's full list of seasons. Returns the first problem found, or `null` if valid.
 * Checks count, trimmed name length, valid MM-DD boundaries (excluding 02-29), price & stay-rule bounds,
 * "must change something", and overlaps across all 366 calendar days (including across New Year).
 */
export function checkSeasons(
  items: readonly SeasonCheckInput[],
  listingMinNights: number,
): SeasonProblem | null {
  if (items.length > MAX_SEASONS_PER_LISTING) {
    return {
      field: 'items',
      message: `A listing can have at most ${MAX_SEASONS_PER_LISTING} seasons`,
    };
  }

  const normalized: { name: string; fromDay: string; toDay: string }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const trimmedName = typeof item.name === 'string' ? item.name.trim() : '';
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

    const hasMin = item.minNights !== null && item.minNights !== undefined;
    const hasMax = item.maxNights !== null && item.maxNights !== undefined;
    const checkInDays = item.checkInDays ?? [];
    const hasCheckInDays = checkInDays.length > 0;

    if (!hasPrice && !hasAdjust && !hasMin && !hasMax && !hasCheckInDays) {
      return {
        field: `items[${i}]`,
        message: 'Set a price change or a stay rule',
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

    if (hasMin) {
      const min = item.minNights!;
      if (!Number.isInteger(min) || min < MIN_STAY_NIGHTS || min > MAX_STAY_NIGHTS) {
        return {
          field: `items[${i}].minNights`,
          message: `Minimum nights must be a whole number from ${MIN_STAY_NIGHTS} to ${MAX_STAY_NIGHTS}`,
        };
      }
    }

    if (hasMax) {
      const max = item.maxNights!;
      if (!Number.isInteger(max) || max < MIN_STAY_NIGHTS || max > MAX_STAY_NIGHTS) {
        return {
          field: `items[${i}].maxNights`,
          message: `Maximum nights must be a whole number from ${MIN_STAY_NIGHTS} to ${MAX_STAY_NIGHTS}`,
        };
      }
      const effectiveMin = hasMin ? item.minNights! : listingMinNights;
      if (max < effectiveMin) {
        return {
          field: `items[${i}].maxNights`,
          message: `Maximum nights cannot be less than the minimum (${effectiveMin} nights)`,
        };
      }
    }

    if (hasCheckInDays) {
      const seen = new Set<number>();
      for (const d of checkInDays) {
        if (!Number.isInteger(d) || d < 0 || d > 6) {
          return {
            field: `items[${i}].checkInDays`,
            message: 'Check-in days must be whole numbers from 0 (Sunday) to 6 (Saturday)',
          };
        }
        if (seen.has(d)) {
          return {
            field: `items[${i}].checkInDays`,
            message: 'Check-in days cannot contain duplicates',
          };
        }
        seen.add(d);
      }
    }

    normalized.push({ name: trimmedName, fromDay: item.fromDay, toDay: item.toDay });
  }

  for (const md of ALL_366_DAYS) {
    let first: string | null = null;
    for (const s of normalized) {
      if (seasonCoversMd(s, md)) {
        if (first !== null) {
          return { field: 'items', message: `${first} and ${s.name} overlap` };
        }
        first = s.name;
      }
    }
  }

  return null;
}

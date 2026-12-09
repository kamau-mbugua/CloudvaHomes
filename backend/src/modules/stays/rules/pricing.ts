import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { bookingTimeLabel, bookingTimeRule, leadDays } from './booking-time.js';
import { promoDiscount, promoLabel, type PromoPriceInput } from './promo.js';
import { applySeasonPrice, seasonCovers, type SeasonPriceRule } from './seasons.js';

export interface PriceInput {
  nightly: bigint;
  weekend: bigint | null;
  weeklyDiscountBps: number | null;
  /** Phase 21: 28+ nights; replaces the weekly discount when it applies. */
  monthlyDiscountBps?: number | null;
  cleaningFee: bigint;
  /** Phase 21: per extra guest per night above `guestsIncluded` (null = no limit). */
  extraGuestFee?: bigint;
  guestsIncluded?: number | null;
  guests?: number;
  special: { from: string; to: string; nightly: bigint; label?: string | null }[];
  /** Phase 21, slice 1: recurring yearly seasonal price rules. */
  seasons?: SeasonPriceRule[];
  /** Phase 21, slice 3: Nairobi date (`YYYY-MM-DD`) when quoting; omit for no booking-time rule. */
  today?: string;
  lastMinuteDays?: number | null;
  lastMinuteBps?: number | null;
  earlyBirdDays?: number | null;
  earlyBirdBps?: number | null;
  /** Phase 21, slice 4: validated promo code (public site only). */
  promo?: PromoPriceInput;
}

export const LISTING_PRICE_INCLUDE = {
  specialPrices: { orderBy: { fromDate: 'asc' as const } },
  seasons: { orderBy: { fromDay: 'asc' as const } },
} satisfies Prisma.ListingInclude;

export interface ListingForPrice {
  nightlyPrice: bigint;
  weekendPrice: bigint | null;
  weeklyDiscountBps: number | null;
  monthlyDiscountBps: number | null;
  cleaningFee: bigint;
  extraGuestFee: bigint;
  guestsIncluded: number | null;
  lastMinuteDays: number | null;
  lastMinuteBps: number | null;
  earlyBirdDays: number | null;
  earlyBirdBps: number | null;
  specialPrices: { fromDate: Date; toDate: Date; nightlyPrice: bigint; label: string | null }[];
  seasons: {
    name: string;
    fromDay: string;
    toDay: string;
    nightlyPrice: bigint | null;
    adjustBps: number | null;
  }[];
}

/** Pure mapper from a listing row loaded with `LISTING_PRICE_INCLUDE` to `PriceInput`. */
export function listingPriceInput(
  listing: ListingForPrice,
  today: string,
  guests?: number,
): PriceInput {
  return {
    nightly: listing.nightlyPrice,
    weekend: listing.weekendPrice,
    weeklyDiscountBps: listing.weeklyDiscountBps,
    monthlyDiscountBps: listing.monthlyDiscountBps,
    cleaningFee: listing.cleaningFee,
    extraGuestFee: listing.extraGuestFee,
    guestsIncluded: listing.guestsIncluded,
    ...(guests !== undefined ? { guests } : {}),
    today,
    lastMinuteDays: listing.lastMinuteDays,
    lastMinuteBps: listing.lastMinuteBps,
    earlyBirdDays: listing.earlyBirdDays,
    earlyBirdBps: listing.earlyBirdBps,
    special: listing.specialPrices.map((sp) => ({
      from: formatDateOnly(sp.fromDate),
      to: formatDateOnly(sp.toDate),
      nightly: sp.nightlyPrice,
      label: sp.label,
    })),
    seasons: listing.seasons.map((s) => ({
      name: s.name,
      fromDay: s.fromDay,
      toDay: s.toDay,
      nightlyPrice: s.nightlyPrice,
      adjustBps: s.adjustBps,
    })),
  };
}

export interface QuoteLine {
  kind:
    | 'NIGHT'
    | 'DISCOUNT'
    | 'LAST_MINUTE'
    | 'EARLY_BIRD'
    | 'CLEANING'
    | 'EXTRA_GUESTS'
    | 'PROMO'
    | 'ADJUSTMENT';
  date?: string;
  label: string;
  amount: string;
}

export interface Quote {
  nights: number;
  lines: QuoteLine[];
  total: bigint;
}

const DAY_MS = 86_400_000;

export function nightsOf(checkIn: string, checkOut: string): string[] {
  const start = parseDateOnly(checkIn).getTime();
  const end = parseDateOnly(checkOut).getTime();
  if (end <= start) {
    throw new RangeError('Check-out must be after check-in');
  }
  const nights: string[] = [];
  for (let t = start; t < end; t += DAY_MS) {
    nights.push(formatDateOnly(new Date(t)));
  }
  return nights;
}

export function quoteStay(checkIn: string, checkOut: string, p: PriceInput): Quote {
  const nights = nightsOf(checkIn, checkOut);
  const lines: QuoteLine[] = [];
  let nightsSubtotal = 0n;

  for (const d of nights) {
    const specialMatch = p.special.find((s) => s.from <= d && d <= s.to);
    let rate: bigint;
    let tag: string | null = null;
    if (specialMatch) {
      rate = specialMatch.nightly;
      const trimmedLabel = specialMatch.label?.trim();
      if (trimmedLabel) tag = trimmedLabel;
    } else {
      const dow = new Date(`${d}T00:00:00.000Z`).getUTCDay();
      const isWeekend = dow === 5 || dow === 6; // Friday and Saturday nights
      rate = isWeekend && p.weekend !== null ? p.weekend : p.nightly;
      const seasonMatch = p.seasons?.find((s) => seasonCovers(s, d));
      if (seasonMatch && (seasonMatch.nightlyPrice !== null || seasonMatch.adjustBps !== null)) {
        rate = applySeasonPrice(rate, seasonMatch);
        tag = seasonMatch.name;
      }
    }
    nightsSubtotal += rate;
    lines.push({
      kind: 'NIGHT',
      date: d,
      label: tag ? `Night of ${d} (${tag})` : `Night of ${d}`,
      amount: rate.toString(),
    });
  }

  // One length-of-stay discount: the monthly one for 28+ nights, else the weekly one.
  let discount = 0n;
  const monthly = nights.length >= 28 && p.monthlyDiscountBps && p.monthlyDiscountBps > 0;
  const weekly = nights.length >= 7 && p.weeklyDiscountBps && p.weeklyDiscountBps > 0;
  const bps = monthly ? p.monthlyDiscountBps! : weekly ? p.weeklyDiscountBps! : 0;
  if (bps > 0) {
    const rawDiscount = (nightsSubtotal * BigInt(bps)) / 10000n;
    // Round down to whole shillings (100 minor units).
    discount = (rawDiscount / 100n) * 100n;
    if (discount > 0n) {
      lines.push({
        kind: 'DISCOUNT',
        label: monthly ? '28+ nights discount' : '7+ nights discount',
        amount: (-discount).toString(),
      });
    }
  }

  let bookingTimeAmount = 0n;
  if (p.today !== undefined) {
    const rule = bookingTimeRule(leadDays(p.today, checkIn), p);
    if (rule) {
      const base = nightsSubtotal - discount;
      // BigInt division truncates toward zero, so both discounts and increases round toward zero to whole shillings.
      bookingTimeAmount = ((base * BigInt(rule.bps)) / 10000n / 100n) * 100n;
      if (bookingTimeAmount !== 0n) {
        lines.push({
          kind: rule.kind,
          label: bookingTimeLabel(rule),
          amount: bookingTimeAmount.toString(),
        });
      }
    }
  }

  let extraGuests = 0n;
  const extra =
    p.guestsIncluded != null && p.guests != null ? Math.max(0, p.guests - p.guestsIncluded) : 0;
  if (extra > 0 && p.extraGuestFee && p.extraGuestFee > 0n) {
    extraGuests = p.extraGuestFee * BigInt(extra) * BigInt(nights.length);
    lines.push({
      kind: 'EXTRA_GUESTS',
      label: `${extra} extra ${extra === 1 ? 'guest' : 'guests'} × ${nights.length} ${nights.length === 1 ? 'night' : 'nights'}`,
      amount: extraGuests.toString(),
    });
  }

  if (p.cleaningFee > 0n) {
    lines.push({
      kind: 'CLEANING',
      label: 'Cleaning fee',
      amount: p.cleaningFee.toString(),
    });
  }

  const roomPrice = nightsSubtotal - discount + bookingTimeAmount + extraGuests;
  let promoOff = 0n;
  if (p.promo) {
    promoOff = promoDiscount(roomPrice, p.promo);
    if (promoOff > 0n) {
      lines.push({
        kind: 'PROMO',
        label: promoLabel(p.promo),
        amount: (-promoOff).toString(),
      });
    }
  }

  const total = roomPrice + p.cleaningFee - promoOff;
  return {
    nights: nights.length,
    lines,
    total,
  };
}

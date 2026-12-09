import type { BookingStatus, PromoCodeKind } from '../../../generated/prisma/client.js';

export const MIN_PROMO_PERCENT_BPS = 100;
export const MAX_PROMO_PERCENT_BPS = 9000;
export const MIN_PROMO_MIN_NIGHTS = 2;
export const MAX_PROMO_MIN_NIGHTS = 365;
export const MIN_PROMO_MAX_USES = 1;
export const MAX_PROMO_MAX_USES = 100_000;

export const PROMO_CODE_RE = /^[A-Z0-9-]{3,20}$/;

/** Bookings in these statuses do not count toward a promo code's uses in hand. */
export const RELEASED_BOOKING_STATUSES: readonly BookingStatus[] = [
  'CANCELLED',
  'DECLINED',
  'EXPIRED',
] as const;

export interface PromoCodeFields {
  code: string;
  kind: PromoCodeKind;
  percentBps: number | null;
  amountOff: bigint | null;
  validFrom: string | null;
  validTo: string | null;
  minNights: number | null;
  maxUses: number | null;
}

export interface PromoCodeError {
  field: keyof PromoCodeFields;
  message: string;
}

export interface PromoCodeForCheck {
  active: boolean;
  listingId: string | null;
  validFrom: string | null;
  validTo: string | null;
  minNights: number | null;
  maxUses: number | null;
}

export interface PromoPriceInput {
  code: string;
  kind: PromoCodeKind;
  percentBps: number | null;
  amountOff: bigint | null;
}

/** Trims whitespace and converts a promo code to uppercase. */
export function normalizePromoCode(raw: string): string {
  return raw.trim().toUpperCase();
}

/** Validates the promo code fields as they will be saved. */
export function checkPromoCode(values: PromoCodeFields): PromoCodeError[] {
  const errors: PromoCodeError[] = [];
  const normalized = normalizePromoCode(values.code);

  if (!PROMO_CODE_RE.test(normalized)) {
    errors.push({ field: 'code', message: 'Use 3 to 20 letters, digits or -' });
  }

  if (values.kind === 'PERCENT') {
    if (
      values.percentBps === null ||
      values.percentBps === undefined ||
      !Number.isInteger(values.percentBps) ||
      values.percentBps < MIN_PROMO_PERCENT_BPS ||
      values.percentBps > MAX_PROMO_PERCENT_BPS
    ) {
      errors.push({ field: 'percentBps', message: 'Set a percentage from 1% to 90%' });
    }
    if (values.amountOff !== null && values.amountOff !== undefined) {
      errors.push({ field: 'amountOff', message: 'Set a percentage from 1% to 90%' });
    }
  } else if (values.kind === 'AMOUNT') {
    if (values.amountOff === null || values.amountOff === undefined || values.amountOff <= 0n) {
      errors.push({ field: 'amountOff', message: 'Set an amount above 0' });
    }
    if (values.percentBps !== null && values.percentBps !== undefined) {
      errors.push({ field: 'percentBps', message: 'Set an amount above 0' });
    }
  } else {
    errors.push({ field: 'kind', message: 'Choose a percentage or an amount' });
  }

  if (
    values.validFrom !== null &&
    values.validFrom !== undefined &&
    values.validTo !== null &&
    values.validTo !== undefined &&
    values.validTo < values.validFrom
  ) {
    errors.push({ field: 'validTo', message: "The end date can't be before the start date" });
  }

  if (values.minNights !== null && values.minNights !== undefined) {
    if (
      !Number.isInteger(values.minNights) ||
      values.minNights < MIN_PROMO_MIN_NIGHTS ||
      values.minNights > MAX_PROMO_MIN_NIGHTS
    ) {
      errors.push({ field: 'minNights', message: 'Minimum nights must be from 2 to 365' });
    }
  }

  if (values.maxUses !== null && values.maxUses !== undefined) {
    if (
      !Number.isInteger(values.maxUses) ||
      values.maxUses < MIN_PROMO_MAX_USES ||
      values.maxUses > MAX_PROMO_MAX_USES
    ) {
      errors.push({ field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' });
    }
  }

  return errors;
}

/** Returns the first reason a promo code does not apply (in Decision 5 order), or `null`. */
export function promoProblem(
  promo: PromoCodeForCheck | null,
  ctx: { today: string; nights: number; listingId: string; usesInHand: number },
): string | null {
  if (!promo || !promo.active || (promo.listingId !== null && promo.listingId !== ctx.listingId)) {
    return "This code isn't valid";
  }
  if (promo.validFrom !== null && ctx.today < promo.validFrom) {
    return "This code isn't valid yet";
  }
  if (promo.validTo !== null && ctx.today > promo.validTo) {
    return 'This code has expired';
  }
  if (promo.minNights !== null && ctx.nights < promo.minNights) {
    return `This code needs a stay of at least ${promo.minNights} nights`;
  }
  if (promo.maxUses !== null && ctx.usesInHand >= promo.maxUses) {
    return 'This code has been used up';
  }
  return null;
}

/** Positive discount in minor units taken off `roomPrice` (cleaning is never discounted). */
export function promoDiscount(roomPrice: bigint, promo: PromoPriceInput): bigint {
  if (roomPrice <= 0n) return 0n;
  if (promo.kind === 'PERCENT') {
    if (promo.percentBps === null || promo.percentBps <= 0) return 0n;
    const off = ((roomPrice * BigInt(promo.percentBps)) / 10000n / 100n) * 100n;
    return off > roomPrice ? roomPrice : off;
  }
  if (promo.amountOff === null || promo.amountOff <= 0n) return 0n;
  return promo.amountOff > roomPrice ? roomPrice : promo.amountOff;
}

/** Quote line label for an applied promo code. */
export function promoLabel(promo: PromoPriceInput): string {
  if (promo.kind === 'PERCENT') {
    return `Promo code ${promo.code} (${(promo.percentBps ?? 0) / 100}%)`;
  }
  return `Promo code ${promo.code}`;
}

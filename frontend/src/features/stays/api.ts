import { ApiError } from '../../lib/api/client';
import type { ApiStayRules, GuestPayments, StayRules } from './types';

export const DEFAULT_STAY_RULES: StayRules = {
  bookingMode: 'INSTANT',
  payment: { kind: 'FULL_UPFRONT' },
  cancellation: { kind: 'MODERATE' },
};

export function validateStayRules(rules: StayRules): string | null {
  if (rules.bookingMode !== 'INSTANT' && rules.bookingMode !== 'REQUEST') {
    return 'Booking mode must be Instant or Request';
  }
  const p = rules.payment;
  if (p.kind === 'DEPOSIT') {
    if (!Number.isInteger(p.depositPercent) || p.depositPercent < 1 || p.depositPercent > 100) {
      return 'Deposit percent must be an integer between 1 and 100';
    }
    if (!Number.isInteger(p.balanceDueDaysBefore) || p.balanceDueDaysBefore < 0) {
      return 'Balance due days before check-in must be 0 or more';
    }
  } else if (p.kind !== 'FULL_UPFRONT' && p.kind !== 'ON_ARRIVAL') {
    return 'Choose a valid payment rule';
  }

  const c = rules.cancellation;
  if (c.kind === 'CUSTOM') {
    if (!Number.isInteger(c.fullRefundDays) || c.fullRefundDays < 0) {
      return 'Full refund days must be 0 or more';
    }
    if (!Number.isInteger(c.partialRefundDays) || c.partialRefundDays < 0) {
      return 'Partial refund days must be 0 or more';
    }
    if (c.partialRefundDays > c.fullRefundDays) {
      return 'Partial refund cutoff cannot be earlier than full refund cutoff';
    }
    if (!Number.isInteger(c.partialPercent) || c.partialPercent < 0 || c.partialPercent > 100) {
      return 'Partial refund percent must be between 0 and 100';
    }
  } else if (c.kind !== 'FLEXIBLE' && c.kind !== 'MODERATE' && c.kind !== 'STRICT') {
    return 'Choose a valid cancellation rule';
  }

  return null;
}

export const staysKeys = {
  all: ['stays'] as const,
  site: ['stays', 'site'] as const,
  listings: ['stays', 'listings'] as const,
  listing: (id: string) => ['stays', 'listings', id] as const,
  promoCodes: ['stays', 'promo-codes'] as const,
  bookings: ['stays', 'bookings'] as const,
  booking: (id: string) => ['stays', 'bookings', id] as const,
  calendar: ['stays', 'calendar'] as const,
  guests: ['stays', 'guests'] as const,
  cleaning: ['stays', 'cleaning'] as const,
  reports: ['stays', 'reports'] as const,
};

export function staysErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.details && error.details.length > 0) {
      return error.details[0].message;
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export const COMMON_AMENITIES = [
  'Wi-Fi',
  'Kitchen',
  'Free parking',
  'Air conditioning',
  'Washing machine',
  'TV',
  'Hot water',
  'Workspace',
  'Pool',
  'Gym',
  'Balcony',
  'Backup power',
  '24-hour security',
  'Elevator',
] as const;

/** Form rules → the API's rules (backend StayRules). */
export function toApiRules(r: StayRules): ApiStayRules {
  const p = r.payment;
  const c = r.cancellation;
  return {
    bookingMode: r.bookingMode,
    payWhen: p.kind === 'FULL_UPFRONT' ? 'FULL' : p.kind,
    depositPercent: p.kind === 'DEPOSIT' ? p.depositPercent : null,
    depositFixed: null,
    balanceDue: p.kind === 'DEPOSIT' && p.balanceDueDaysBefore > 0 ? 'BEFORE_CHECKIN' : 'ON_ARRIVAL',
    balanceDaysBefore: p.kind === 'DEPOSIT' ? p.balanceDueDaysBefore : 0,
    cancellation: c.kind,
    customFullRefundDays: c.kind === 'CUSTOM' ? c.fullRefundDays : null,
    customLatePercent: c.kind === 'CUSTOM' ? c.partialPercent : null,
  };
}

/** The API's rules (or a partial listing override) → form rules, filling gaps with defaults. */
export function fromApiRules(a: Partial<ApiStayRules> | null | undefined): StayRules {
  if (!a) return DEFAULT_STAY_RULES;
  const payment: StayRules['payment'] =
    a.payWhen === 'DEPOSIT'
      ? {
          kind: 'DEPOSIT',
          depositPercent: a.depositPercent ?? 50,
          balanceDueDaysBefore: a.balanceDue === 'BEFORE_CHECKIN' ? (a.balanceDaysBefore ?? 0) : 0,
        }
      : a.payWhen === 'ON_ARRIVAL'
        ? { kind: 'ON_ARRIVAL' }
        : { kind: 'FULL_UPFRONT' };
  const cancellation: StayRules['cancellation'] =
    a.cancellation === 'CUSTOM'
      ? {
          kind: 'CUSTOM',
          fullRefundDays: a.customFullRefundDays ?? 7,
          partialRefundDays: 0,
          partialPercent: a.customLatePercent ?? 0,
        }
      : { kind: a.cancellation ?? DEFAULT_STAY_RULES.cancellation.kind } as StayRules['cancellation'];
  return { bookingMode: a.bookingMode ?? DEFAULT_STAY_RULES.bookingMode, payment, cancellation };
}

/**
 * Warning for Site settings when guests have nothing to pay with but the host asks for money
 * upfront: those bookings are held for 2 hours, then released. Paying on arrival needs no warning.
 */
export function guestPaymentWarning(
  payments: GuestPayments | undefined,
  rules: StayRules,
): string | null {
  if (!payments || payments.paybill || payments.mpesaPrompt) return null;
  if (rules.payment.kind === 'ON_ARRIVAL') return null;
  return "Guests can't pay you yet. Add an M-Pesa paybill or till so guests can pay when they book. Until then, bookings that need payment upfront are held for 2 hours and then released.";
}

/** A legal page left as the starter text is saved as null, so the template keeps tracking the host's details. */
export function legalPayload(text: string, starter: string): string | null {
  const t = text.trim();
  return t === '' || t === starter.trim() ? null : t;
}

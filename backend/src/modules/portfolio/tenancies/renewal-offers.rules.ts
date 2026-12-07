import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { smsKes } from '../../../common/money/money.js';
import { money } from '../../../common/pdf/pdf.js';
import { addDays } from '../../billing/billing-math.js';
import { isLeaseWithinTwoYears } from './lease-signing.rules.js';
import { shortPeriodLabel } from './rent-changes.js';

export const RENEWAL_WINDOW_DAYS = 60;
export const RENEWAL_REMINDER_30_DAYS = 30;
export const RENEWAL_REMINDER_14_DAYS = 14;
export const RENEWAL_TEXT_MAX = 500;
export const RENEWAL_TALK_COOLDOWN_MS = 24 * 3600_000;
export const RENEWAL_SHORT_LINK_DAYS = 65;

export type RenewalWindowCheck =
  | { open: true; opensOn: string }
  | { open: false; reason: 'TOO_EARLY' | 'PAST_END'; opensOn: string };

/**
 * Checks whether `today` (YYYY-MM-DD in Nairobi) is within the 60-day renewal window
 * ending on `currentLeaseEndDate` (inclusive on both ends: day 60 before end through end day).
 */
export function checkRenewalWindow(currentLeaseEndDate: string, today: string): RenewalWindowCheck {
  const endDate = parseDateOnly(currentLeaseEndDate);
  const opensOn = formatDateOnly(addDays(endDate, -RENEWAL_WINDOW_DAYS));
  if (today < opensOn) {
    return { open: false, reason: 'TOO_EARLY', opensOn };
  }
  if (today > currentLeaseEndDate) {
    return { open: false, reason: 'PAST_END', opensOn };
  }
  return { open: true, opensOn };
}

/**
 * Decision 3: the renewal term runs from the day after `currentLeaseEndDate` to
 * `newLeaseEndDate`, and must be at most 24 calendar months.
 */
export function isRenewalWithinTwoYears(
  currentLeaseEndDate: string,
  newLeaseEndDate: string,
): boolean {
  const termStart = formatDateOnly(addDays(parseDateOnly(currentLeaseEndDate), 1));
  return isLeaseWithinTwoYears(termStart, newLeaseEndDate);
}

/** Decision 5: offer expires at the end of `currentLeaseEndDate` in Africa/Nairobi (UTC+3). */
export function renewalOfferExpiresAt(currentLeaseEndDate: string): Date {
  return new Date(`${currentLeaseEndDate}T23:59:59.999+03:00`);
}

export type RenewalReminderChoice = 'none' | '30' | '14';

/**
 * Chooses which reminder (if any) to send for an open renewal offer on `today` (Nairobi YYYY-MM-DD):
 * - after `currentLeaseEndDate`: `'none'`
 * - <= 14 days left and `reminded14At` null: `'14'` (caller sets both 14 and 30 if 30 was null)
 * - <= 30 days left and `reminded30At` null: `'30'`
 * - otherwise: `'none'`
 */
export function chooseRenewalReminder(input: {
  today: string;
  currentLeaseEndDate: string;
  reminded30At: Date | null;
  reminded14At: Date | null;
}): RenewalReminderChoice {
  const endMs = parseDateOnly(input.currentLeaseEndDate).getTime();
  const todayMs = parseDateOnly(input.today).getTime();
  const daysLeft = Math.round((endMs - todayMs) / 86_400_000);
  if (daysLeft < 0) return 'none';
  if (daysLeft <= RENEWAL_REMINDER_14_DAYS && !input.reminded14At) return '14';
  if (daysLeft <= RENEWAL_REMINDER_30_DAYS && !input.reminded30At) return '30';
  return 'none';
}

/** Binds a RENEWAL_ACCEPT OTP code to both the tenant phone and the specific offer. */
export function renewalAcceptTarget(phone: string, offerId: string): string {
  return `${phone}#renewal:${offerId}`;
}

export function renewalOfferTokenContext(orgId: string): string {
  return `renewal-offer:token:${orgId}`;
}

export function renewalOfferSmsText(input: {
  orgName: string;
  unitNumber: string;
  currentLeaseEndDate: string;
  newLeaseEndDate: string;
  newRent: bigint | null;
  effectivePeriod: string | null;
  url: string;
}): string {
  const rentPart =
    input.newRent !== null && input.effectivePeriod
      ? `, rent ${smsKes(input.newRent)} from ${shortPeriodLabel(input.effectivePeriod)}`
      : '';
  return (
    `${input.orgName} offers to renew your lease for Unit ${input.unitNumber} to ` +
    `${input.newLeaseEndDate}${rentPart}. Reply by ${input.currentLeaseEndDate}: ${input.url}`
  );
}

export function renewalReminderSmsText(input: {
  orgName: string;
  unitNumber: string;
  currentLeaseEndDate: string;
  url: string;
}): string {
  return (
    `Reminder: ${input.orgName}'s offer to renew your lease for Unit ${input.unitNumber} ` +
    `closes on ${input.currentLeaseEndDate}: ${input.url}`
  );
}

export function renewalSummaryParagraph(input: {
  currentLeaseEndDate: string;
  newLeaseEndDate: string;
  newRent: bigint | null;
  effectivePeriod: string | null;
}): string {
  const base = `This renews the lease that ends ${input.currentLeaseEndDate}. The lease now ends ${input.newLeaseEndDate}.`;
  if (input.newRent !== null && input.effectivePeriod) {
    return `${base} The rent is KES ${money(input.newRent)} from ${shortPeriodLabel(input.effectivePeriod)}.`;
  }
  return base;
}

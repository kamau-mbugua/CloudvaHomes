import { addCalendarMonthsClamped } from '../../applicants/application-rules.js';

export const LEASE_SIGN_EXPIRY_DAYS = 14;
export const LEASE_SIGN_SHORT_LINK_DAYS = 15;
export const LEASE_SIGN_MAX_MONTHS = 24;
export const LEASE_SIGN_DECLINE_REASON_MAX = 500;

export const LEASE_SIGN_CONSENT_TEXT =
  'I have read this lease. I agree to sign it electronically, and I understand that signing with the code sent to my phone has the same effect as signing on paper.';

/**
 * Binds an OTP code to both the tenant's phone and the specific signature request,
 * mirroring `inspectionSignTarget`.
 */
export function leaseSignTarget(phone: string, requestId: string): string {
  return `${phone}#lease:${requestId}`;
}

export function leaseSigningTokenContext(orgId: string): string {
  return `lease-signing:token:${orgId}`;
}

/**
 * Two-year rule (date-only YYYY-MM-DD strings):
 * - No `leaseEndDate` (month-to-month) is allowed.
 * - `leaseEndDate <= addCalendarMonthsClamped(startDate, 24)` is allowed.
 * - Anything longer than 24 calendar months is not allowed.
 */
export function isLeaseWithinTwoYears(startDate: string, leaseEndDate: string | null): boolean {
  if (!leaseEndDate) return true;
  const maxEnd = addCalendarMonthsClamped(startDate, LEASE_SIGN_MAX_MONTHS);
  return leaseEndDate <= maxEnd;
}

export function leaseSigningLinkSmsText(input: {
  orgName: string;
  unitNumber: string;
  propertyName: string;
  url: string;
  expiresDay: string;
}): string {
  return (
    `${input.orgName} sent your lease for Unit ${input.unitNumber} (${input.propertyName}) to sign. ` +
    `Review and sign by ${input.expiresDay}: ${input.url}`
  );
}

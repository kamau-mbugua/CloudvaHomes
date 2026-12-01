import { createHash, randomBytes } from 'node:crypto';
import type { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly } from '../../common/dates/date-only.js';
import { nairobiDateIso, toGsm7Plain } from './viewing-times.js';

/** Retention window in calendar months before closed applicant personal data is deleted. */
export const APPLICANT_RETENTION_MONTHS = 6;

export const APPLY_TOKEN_TTL_DAYS = 14;
export const APPLY_TOKEN_TTL_MS = APPLY_TOKEN_TTL_DAYS * 86_400_000;
export const MAX_APPLICANT_DOCUMENTS = 6;

export const INCOME_RANGES = [
  'UNDER_20K',
  'FROM_20K_TO_50K',
  'FROM_50K_TO_100K',
  'FROM_100K_TO_250K',
  'OVER_250K',
] as const;

export const APPLICANT_DOCUMENT_KINDS = [
  'ID_DOCUMENT',
  'PAYSLIP',
  'BANK_STATEMENT',
  'OTHER',
] as const;

export const APPLICANT_NOTICE_KINDS = [
  'APPLICANT_ENQUIRY',
  'VIEWING_BOOKED',
  'APPLICATION_RECEIVED',
] as const;

export function generateApplyToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashApplyToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function encryptApplyToken(
  cipher: FieldCipher,
  orgId: string,
  token: string,
): Uint8Array<ArrayBuffer> {
  return cipher.encrypt(token, `${orgId}:applicant.applyToken`);
}

export function decryptApplyToken(
  cipher: FieldCipher,
  orgId: string,
  enc: Uint8Array | null,
): string | null {
  return enc ? cipher.decrypt(enc, `${orgId}:applicant.applyToken`) : null;
}

export function applicationLinkUrl(slug: string, siteDomain: string, token: string): string {
  return `https://${slug}.${siteDomain}/apply/${token}`;
}

export function applicationInviteSmsText(p: {
  businessName: string;
  vacancyTitle: string;
  shortLink: string;
}): string {
  return `${toGsm7Plain(p.businessName)}: please apply for ${toGsm7Plain(p.vacancyTitle)} here: ${p.shortLink}. The link works for ${APPLY_TOKEN_TTL_DAYS} days.`;
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

/**
 * Adds `months` calendar months to a `YYYY-MM-DD` date, clamping to the end of the target month
 * (e.g. `2026-08-31` + 6 months -> `2027-02-28`; `2027-08-31` + 6 months -> `2028-02-29`).
 */
export function addCalendarMonthsClamped(dayIso: string, months: number): string {
  const [y, m, d] = dayIso.split('-').map(Number) as [number, number, number];
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth1 = (((totalMonths % 12) + 12) % 12) + 1;
  const clampedDay = Math.min(d, daysInMonth(targetYear, targetMonth1));
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function addDaysIso(dayIso: string, days: number): string {
  const [y, m, d] = dayIso.split('-').map(Number) as [number, number, number];
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  const ny = shifted.getUTCFullYear();
  const nm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

/**
 * First Nairobi calendar day (`YYYY-MM-DD`) on which a record closed/ended on `eventDayIso`
 * is strictly more than `months` calendar months old (e.g. closed `2026-08-31` -> `2027-03-01`).
 */
export function applicantDeletionDay(
  eventDayIso: string,
  months: number = APPLICANT_RETENTION_MONTHS,
): string {
  return addDaysIso(addCalendarMonthsClamped(eventDayIso, months), 1);
}

export function isPastApplicantRetention(
  eventDayIso: string,
  nowDayIso: string,
  months: number = APPLICANT_RETENTION_MONTHS,
): boolean {
  return nowDayIso >= applicantDeletionDay(eventDayIso, months);
}

/**
 * Generous SQL upper bound (end of day in Nairobi, +5 days cushion for month-length differences)
 * so database queries use indexes while never missing a candidate that passes `shouldPurgeApplicant`.
 */
export function retentionSqlUpperBound(
  now: Date,
  months: number = APPLICANT_RETENTION_MONTHS,
): Date {
  const nowDay = nairobiDateIso(now);
  const approxCutoffDay = addDaysIso(addCalendarMonthsClamped(nowDay, -months), 5);
  return new Date(`${approxCutoffDay}T23:59:59.999+03:00`);
}

export interface PurgeCandidate {
  status: 'ENQUIRY' | 'VIEWING' | 'APPLIED' | 'APPROVED' | 'CONVERTED' | 'REJECTED' | 'WITHDRAWN';
  closedAt: Date | null;
  convertedAt: Date | null;
  tenancyId: string | null;
  tenancy: {
    status: 'ACTIVE' | 'NOTICE' | 'ENDED';
    endDate: Date | null;
  } | null;
}

/**
 * Pure selection predicate for `applicant-purge`:
 * 1. `REJECTED` or `WITHDRAWN` with `closedAt` more than 6 calendar months ago;
 * 2. `CONVERTED` whose linked tenancy has `ENDED` with `endDate` more than 6 calendar months ago;
 * 3. `CONVERTED` whose tenancy was deleted (`tenancyId === null`) with `convertedAt` more than
 *    6 calendar months ago.
 */
export function shouldPurgeApplicant(
  candidate: PurgeCandidate,
  now: Date,
  months: number = APPLICANT_RETENTION_MONTHS,
): boolean {
  const nowDay = nairobiDateIso(now);

  if (candidate.status === 'REJECTED' || candidate.status === 'WITHDRAWN') {
    if (!candidate.closedAt) return false;
    return isPastApplicantRetention(nairobiDateIso(candidate.closedAt), nowDay, months);
  }

  if (candidate.status === 'CONVERTED') {
    if (candidate.tenancyId === null) {
      if (!candidate.convertedAt) return false;
      return isPastApplicantRetention(nairobiDateIso(candidate.convertedAt), nowDay, months);
    }
    if (!candidate.tenancy || candidate.tenancy.status !== 'ENDED' || !candidate.tenancy.endDate) {
      return false;
    }
    return isPastApplicantRetention(formatDateOnly(candidate.tenancy.endDate), nowDay, months);
  }

  return false;
}

export function isNoticePastRetention(
  createdAt: Date,
  now: Date,
  months: number = APPLICANT_RETENTION_MONTHS,
): boolean {
  return isPastApplicantRetention(nairobiDateIso(createdAt), nairobiDateIso(now), months);
}

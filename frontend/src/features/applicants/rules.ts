import { formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import type { Label } from '../portfolio/labels';
import type {
  ApplicantDocumentKind,
  ApplicantSource,
  ApplicantStatus,
  IncomeRange,
  NextViewingSummary,
  ViewingItem,
  ViewingStatus,
  WaitlistStatus,
} from './types';

/** Africa/Nairobi is fixed UTC+3 year-round. */
const NAIROBI_OFFSET_MS = 3 * 3_600_000;
export const APPLICANT_RETENTION_MONTHS = 6;

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const WEEKDAY_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const APPLICANT_STATUS: Record<ApplicantStatus, Label> = {
  ENQUIRY: { label: 'Enquiry', tone: 'ad__badge--info' },
  VIEWING: { label: 'Viewing', tone: 'ad__badge--warn' },
  APPLIED: { label: 'Applied', tone: 'ad__badge--info' },
  APPROVED: { label: 'Approved', tone: 'ad__badge--ok' },
  CONVERTED: { label: 'Converted', tone: 'ad__badge--ok' },
  REJECTED: { label: 'Rejected', tone: 'ad__badge--off' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'ad__badge--off' },
};

export const VIEWING_STATUS: Record<ViewingStatus, Label> = {
  BOOKED: { label: 'Booked', tone: 'ad__badge--info' },
  ATTENDED: { label: 'Attended', tone: 'ad__badge--ok' },
  NO_SHOW: { label: 'No-show', tone: 'ad__badge--warn' },
  CANCELLED: { label: 'Cancelled', tone: 'ad__badge--off' },
};

export const APPLICANT_SOURCE: Record<ApplicantSource, string> = {
  WEBSITE: 'Website',
  WHATSAPP: 'WhatsApp',
  FACEBOOK: 'Facebook',
  WAITLIST: 'Waitlist',
  EMBED: 'Website embed',
  WALK_IN: 'Walk-in',
  PHONE: 'Phone call',
  REFERRAL: 'Referral',
  OTHER: 'Other',
};

export const WAITLIST_STATUS: Record<WaitlistStatus, Label> = {
  ACTIVE: { label: 'Active', tone: 'ad__badge--ok' },
  REMOVED: { label: 'Removed', tone: 'ad__badge--off' },
};

export function formatWaitlistCriteria(entry: {
  property: { name: string } | null;
  minBedrooms: number | null;
  maxRent: number | null;
}): string {
  const parts: string[] = [];
  if (entry.property?.name) parts.push(entry.property.name);
  if (entry.minBedrooms !== null) {
    parts.push(entry.minBedrooms === 0 ? 'Studio+' : `${entry.minBedrooms}+ bed`);
  }
  if (entry.maxRent !== null && entry.maxRent > 0) {
    parts.push(`Up to ${formatKES(entry.maxRent)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Any home';
}

export const INCOME_RANGE_LABELS: Record<IncomeRange, string> = {
  UNDER_20K: 'Under KES 20,000',
  FROM_20K_TO_50K: 'KES 20,000 – 50,000',
  FROM_50K_TO_100K: 'KES 50,000 – 100,000',
  FROM_100K_TO_250K: 'KES 100,000 – 250,000',
  OVER_250K: 'Over KES 250,000',
};

export const DOCUMENT_KIND_LABELS: Record<ApplicantDocumentKind, string> = {
  ID_DOCUMENT: 'ID / Passport',
  PAYSLIP: 'Payslip',
  BANK_STATEMENT: 'Bank statement',
  OTHER: 'Other document',
};

export function applicantStatusLabel(status: ApplicantStatus): string {
  return APPLICANT_STATUS[status]?.label ?? status;
}

export function applicantSourceLabel(source: ApplicantSource): string {
  return APPLICANT_SOURCE[source] ?? source;
}

export function incomeRangeLabel(range: IncomeRange): string {
  return INCOME_RANGE_LABELS[range] ?? range;
}

export function documentKindLabel(kind: ApplicantDocumentKind): string {
  return DOCUMENT_KIND_LABELS[kind] ?? kind;
}

export function isApplicantClosed(status: ApplicantStatus): boolean {
  return status === 'REJECTED' || status === 'WITHDRAWN' || status === 'CONVERTED';
}

export interface MakeTenantDefaultsInput {
  today: string;
  availableFrom: string;
  rentAmount: number;
}

export interface MakeTenantDefaults {
  startDate: string;
  rentAmount: number;
  billingDay: number;
  issueMoveInInvoice: boolean;
}

/**
 * Prefill values for the "Make tenant" sheet:
 * - `startDate` is the later of `today` and the vacancy's `availableFrom` date;
 * - `rentAmount` defaults to the vacancy's rent;
 * - `billingDay` follows `startDate` (capped at 28);
 * - `issueMoveInInvoice` defaults on (`true`).
 */
export function makeTenantDefaults(input: MakeTenantDefaultsInput): MakeTenantDefaults {
  const startDate = input.availableFrom > input.today ? input.availableFrom : input.today;
  const dayNum = Number(startDate.slice(8, 10)) || 1;
  return {
    startDate,
    rentAmount: input.rentAmount,
    billingDay: Math.min(Math.max(1, dayNum), 28),
    issueMoveInInvoice: true,
  };
}

function daysInUtcMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function addCalendarMonthsClamped(dayIso: string, months: number): string {
  const [y, m, d] = dayIso.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(total / 12);
  const targetMonth1 = (((total % 12) + 12) % 12) + 1;
  const clampedDay = Math.min(d, daysInUtcMonth(targetYear, targetMonth1));
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function applicantDeletionDay(
  eventDayIso: string,
  months: number = APPLICANT_RETENTION_MONTHS,
): string {
  const sixMonths = addCalendarMonthsClamped(eventDayIso, months);
  const [y, m, d] = sixMonths.split('-').map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const ny = next.getUTCFullYear();
  const nm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(next.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

/**
 * Returns `"Deleted on {date}"` for closed applicants whose retention clock is running
 * (`REJECTED` / `WITHDRAWN`, or `CONVERTED` whose tenancy has ended or been deleted),
 * or `null` while the applicant is open or their tenancy is still active.
 */
export function applicantRetentionText(applicant: {
  status: ApplicantStatus;
  closedAt: string | null;
  convertedAt?: string | null;
  tenancyId?: string | null;
  tenancyStatus?: 'ACTIVE' | 'NOTICE' | 'ENDED' | null;
  tenancyEndDate?: string | null;
}): string | null {
  if (applicant.status === 'REJECTED' || applicant.status === 'WITHDRAWN') {
    if (!applicant.closedAt) return null;
    const day = applicantDeletionDay(nairobiDayOf(applicant.closedAt));
    return `Deleted on ${formatDay(day)}`;
  }
  if (applicant.status === 'CONVERTED') {
    if (applicant.tenancyId === null || applicant.tenancyId === undefined) {
      if (!applicant.convertedAt) return null;
      const day = applicantDeletionDay(nairobiDayOf(applicant.convertedAt));
      return `Deleted on ${formatDay(day)}`;
    }
    if (applicant.tenancyStatus === 'ENDED' && applicant.tenancyEndDate) {
      const day = applicantDeletionDay(applicant.tenancyEndDate);
      return `Deleted on ${formatDay(day)}`;
    }
  }
  return null;
}

export function nairobiDayOf(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  const shifted = new Date(ms + NAIROBI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatNairobiTimeOnly(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const shifted = new Date(ms + NAIROBI_OFFSET_MS);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatNairobiDayHeading(dayIso: string, todayIso?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayIso);
  if (!m) return dayIso;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utc = new Date(Date.UTC(y, mo - 1, d));
  const label = `${DAYS_SHORT[utc.getUTCDay()]} ${d} ${MONTHS_SHORT[mo - 1]}`;
  if (todayIso && dayIso === todayIso) return `Today · ${label}`;
  return label;
}

export function formatNairobiViewingTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const shifted = new Date(ms + NAIROBI_OFFSET_MS);
  const dow = DAYS_SHORT[shifted.getUTCDay()]!;
  const d = shifted.getUTCDate();
  const mon = MONTHS_SHORT[shifted.getUTCMonth()]!;
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dow} ${d} ${mon}, ${hh}:${mm}`;
}

export function nextViewingText(nextViewing: NextViewingSummary | null | undefined): string {
  if (!nextViewing) return 'No viewing booked';
  return formatNairobiViewingTime(nextViewing.startsAt);
}

export interface GroupedTimeDay {
  day: string;
  dayLabel: string;
  times: { iso: string; timeLabel: string }[];
}

export function groupViewingTimesByDay(
  isoTimes: readonly string[],
  todayIso?: string,
): GroupedTimeDay[] {
  const sorted = [...isoTimes].sort((a, b) => Date.parse(a) - Date.parse(b));
  const groups = new Map<string, { iso: string; timeLabel: string }[]>();

  for (const iso of sorted) {
    const day = nairobiDayOf(iso);
    const list = groups.get(day) ?? [];
    list.push({ iso, timeLabel: formatNairobiTimeOnly(iso) });
    groups.set(day, list);
  }

  return [...groups.entries()].map(([day, times]) => ({
    day,
    dayLabel: formatNairobiDayHeading(day, todayIso),
    times,
  }));
}

export interface GroupedViewingAgendaDay {
  day: string;
  dayLabel: string;
  items: ViewingItem[];
}

export function groupViewingsByDay(
  viewings: readonly ViewingItem[],
  todayIso?: string,
): GroupedViewingAgendaDay[] {
  const sorted = [...viewings].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const groups = new Map<string, ViewingItem[]>();

  for (const v of sorted) {
    const day = nairobiDayOf(v.startsAt);
    const list = groups.get(day) ?? [];
    list.push(v);
    groups.set(day, list);
  }

  return [...groups.entries()].map(([day, items]) => ({
    day,
    dayLabel: formatNairobiDayHeading(day, todayIso),
    items,
  }));
}

export function hasViewingStarted(startsAtIso: string, nowMs: number = Date.now()): boolean {
  const ms = Date.parse(startsAtIso);
  return !Number.isNaN(ms) && ms <= nowMs;
}

export function nairobiDateTimeToIso(dayIso: string, hhmm: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayIso) || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(hhmm)) {
    return null;
  }
  const d = new Date(`${dayIso}T${hhmm}:00.000+03:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

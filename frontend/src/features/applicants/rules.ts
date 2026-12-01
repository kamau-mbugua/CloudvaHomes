import type { Label } from '../portfolio/labels';
import type {
  ApplicantSource,
  ApplicantStatus,
  NextViewingSummary,
  ViewingItem,
  ViewingStatus,
} from './types';

/** Africa/Nairobi is fixed UTC+3 year-round. */
const NAIROBI_OFFSET_MS = 3 * 3_600_000;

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
  WALK_IN: 'Walk-in',
  PHONE: 'Phone call',
  REFERRAL: 'Referral',
  OTHER: 'Other',
};

export function applicantStatusLabel(status: ApplicantStatus): string {
  return APPLICANT_STATUS[status]?.label ?? status;
}

export function applicantSourceLabel(source: ApplicantSource): string {
  return APPLICANT_SOURCE[source] ?? source;
}

export function isApplicantClosed(status: ApplicantStatus): boolean {
  return status === 'REJECTED' || status === 'WITHDRAWN' || status === 'CONVERTED';
}

export function nairobiDayOf(iso: string): string {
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

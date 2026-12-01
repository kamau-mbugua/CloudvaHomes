import { formatKES } from '../../lib/money';
import type { Label } from '../portfolio/labels';
import type {
  MoveInCostLine,
  MoveInCosts,
  VacancyCloseReason,
  VacancyStatus,
} from './types';

export const VACANCY_STATUS: Record<VacancyStatus, Label> = {
  DRAFT: { label: 'Draft', tone: 'ad__badge--info' },
  PUBLISHED: { label: 'Published', tone: 'ad__badge--ok' },
  CLOSED: { label: 'Closed', tone: 'ad__badge--off' },
};

export const VACANCY_CLOSE_REASON: Record<VacancyCloseReason, string> = {
  TENANCY_STARTED: 'Tenancy started',
  WITHDRAWN: 'Withdrawn',
};

export const COMMON_VACANCY_FEATURES = [
  'Borehole water',
  'Parking',
  'Security 24/7',
  'Balcony',
  'Lift',
  'Backup generator',
  'Fibre internet',
  'Pets allowed',
  'DSQ',
  'Solar water heating',
] as const;

const MONTHS = [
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

export function vacancyStatusLabel(
  status: VacancyStatus,
  closeReason?: VacancyCloseReason | null,
): string {
  if (status === 'CLOSED' && closeReason) {
    return `${VACANCY_STATUS.CLOSED.label} (${VACANCY_CLOSE_REASON[closeReason]})`;
  }
  return VACANCY_STATUS[status].label;
}

export function daysOpenText(daysOpen: number, status: VacancyStatus): string {
  if (status === 'CLOSED') {
    return daysOpen === 0 ? 'Closed same day' : `Closed after ${daysOpen} ${daysOpen === 1 ? 'day' : 'days'}`;
  }
  if (daysOpen === 0) return 'Opened today';
  return `${daysOpen} ${daysOpen === 1 ? 'day' : 'days'} open`;
}

export function formatMoveInCosts(costs: MoveInCosts): {
  lines: { description: string; amount: number; amountText: string; refundable: boolean }[];
  total: number;
  totalText: string;
} {
  const lines = costs.lines.map((l: MoveInCostLine) => ({
    description: l.description,
    amount: l.amount,
    amountText: formatKES(l.amount),
    refundable: l.refundable,
  }));
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  return {
    lines,
    total,
    totalText: formatKES(total),
  };
}

export function formatShareRentKes(minor: number): string {
  const major = minor / 100;
  return Number.isInteger(major)
    ? `KES ${major.toLocaleString('en-KE')}`
    : `KES ${major.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatShareDate(dateOnly: string): string {
  const parts = dateOnly.slice(0, 10).split('-');
  if (parts.length !== 3) return dateOnly;
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const month = MONTHS[monthIdx];
  if (!month || !Number.isFinite(day)) return dateOnly;
  return `${day} ${month} ${parts[0]}`;
}

export function bedroomsPhrase(bedrooms: number | null | undefined): string {
  if (bedrooms === null || bedrooms === undefined) return '';
  if (bedrooms === 0) return ', studio';
  if (bedrooms === 1) return ', 1 bedroom';
  return `, ${bedrooms} bedrooms`;
}

export function buildShareText(p: {
  title: string;
  rentAmount: number;
  bedrooms: number | null;
  location: string;
  availableFrom: string;
  shortUrl: string;
}): string {
  return `${p.title.trim()}. ${formatShareRentKes(p.rentAmount)} a month${bedroomsPhrase(p.bedrooms)} in ${p.location.trim()}. Available ${formatShareDate(p.availableFrom)}. ${p.shortUrl}`;
}

export function addOneDayIso(dateOnly: string): string {
  const d = new Date(`${dateOnly.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return dateOnly;
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

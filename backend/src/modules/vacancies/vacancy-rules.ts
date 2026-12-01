import { parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { smsKes } from '../../common/money/money.js';
import { moveInAmount, todayInNairobi } from '../billing/billing-math.js';

export const MAX_VACANCY_FEATURES = 20;
export const MAX_VACANCY_FEATURE_LENGTH = 40;
export const MAX_VACANCY_PHOTOS = 15;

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

export function cleanFeatures(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_VACANCY_FEATURE_LENGTH) {
      throw AppError.fieldInvalid(
        'features',
        `Each feature must be ${MAX_VACANCY_FEATURE_LENGTH} characters or fewer`,
      );
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  if (out.length > MAX_VACANCY_FEATURES) {
    throw AppError.fieldInvalid('features', `Add at most ${MAX_VACANCY_FEATURES} features`);
  }
  return out;
}

export function daysOpenFor(
  createdAt: Date,
  closedAt: Date | null,
  todayIso = todayInNairobi(),
): number {
  const startDay = todayInNairobi(createdAt);
  const endDay = closedAt ? todayInNairobi(closedAt) : todayIso;
  const diff = Math.round(
    (parseDateOnly(endDay).getTime() - parseDateOnly(startDay).getTime()) / 86_400_000,
  );
  return Math.max(0, diff);
}

export function formatShareDate(dateOnly: string): string {
  const parts = dateOnly.slice(0, 10).split('-');
  if (parts.length !== 3) return dateOnly;
  const year = parts[0]!;
  const monthIdx = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const month = MONTHS[monthIdx];
  if (!month || !Number.isFinite(day)) return dateOnly;
  return `${day} ${month} ${year}`;
}

export function bedroomsSharePhrase(bedrooms: number | null | undefined): string {
  if (bedrooms === null || bedrooms === undefined) return '';
  if (bedrooms === 0) return ', studio';
  if (bedrooms === 1) return ', 1 bedroom';
  return `, ${bedrooms} bedrooms`;
}

export function buildVacancyShare(p: {
  title: string;
  rentAmount: bigint;
  bedrooms: number | null;
  location: string;
  availableFrom: string;
  url: string;
  shortUrl: string;
  whatsappShortUrl?: string;
  facebookShortUrl?: string;
}) {
  const prefix = `${p.title.trim()}. ${smsKes(p.rentAmount)} a month${bedroomsSharePhrase(p.bedrooms)} in ${p.location.trim()}. Available ${formatShareDate(p.availableFrom)}. `;
  const text = `${prefix}${p.shortUrl}`;
  const whatsappText = `${prefix}${p.whatsappShortUrl ?? p.shortUrl}`;
  const fbTarget = p.facebookShortUrl ?? `${p.url}?src=facebook`;
  return {
    url: p.url,
    shortUrl: p.shortUrl,
    text,
    whatsappUrl: `https://wa.me/?text=${encodeURIComponent(whatsappText)}`,
    facebookUrl: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(fbTarget)}`,
  };
}

export function computeMoveInCosts(
  charges: readonly {
    name: string;
    amount: bigint | null;
    rentMonths: number | null;
    refundable: boolean;
  }[],
  rentAmount: bigint,
) {
  const lines = charges.map((c) => {
    const amount = moveInAmount(c, rentAmount);
    return {
      description: c.rentMonths ? `${c.name} (${c.rentMonths} × monthly rent)` : c.name,
      amount,
      refundable: c.refundable,
    };
  });
  return {
    lines,
    total: lines.reduce((sum, l) => sum + l.amount, 0n),
  };
}

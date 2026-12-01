import { parseDateOnly } from '../../common/dates/date-only.js';

export const ALL_APPLICANT_SOURCES = [
  'WEBSITE',
  'WHATSAPP',
  'FACEBOOK',
  'WAITLIST',
  'EMBED',
  'WALK_IN',
  'PHONE',
  'REFERRAL',
  'OTHER',
] as const;

export type ApplicantSourceKey = (typeof ALL_APPLICANT_SOURCES)[number];

export interface VacancyFunnel {
  enquiries: number;
  viewingsBooked: number;
  viewingsAttended: number;
  applied: number;
  approved: number;
  converted: number;
}

export interface PurgedVacancyCounts extends VacancyFunnel {
  sources: Record<string, number>;
}

export function emptyFunnel(): VacancyFunnel {
  return {
    enquiries: 0,
    viewingsBooked: 0,
    viewingsAttended: 0,
    applied: 0,
    approved: 0,
    converted: 0,
  };
}

function nonNegInt(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

export function parsePurgedVacancyCounts(raw: unknown): PurgedVacancyCounts {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...emptyFunnel(), sources: {} };
  }
  const rec = raw as Record<string, unknown>;
  const sources: Record<string, number> = {};
  if (rec.sources && typeof rec.sources === 'object' && !Array.isArray(rec.sources)) {
    for (const [k, v] of Object.entries(rec.sources as Record<string, unknown>)) {
      const n = nonNegInt(v);
      if (n > 0) sources[k] = n;
    }
  }
  return {
    enquiries: nonNegInt(rec.enquiries),
    viewingsBooked: nonNegInt(rec.viewingsBooked),
    viewingsAttended: nonNegInt(rec.viewingsAttended),
    applied: nonNegInt(rec.applied),
    approved: nonNegInt(rec.approved),
    converted: nonNegInt(rec.converted),
    sources,
  };
}

/**
 * Adds a single purged applicant's funnel & source contribution into `Vacancy.purgedCounts`.
 * Stores integer counts only — zero personal or identifying data.
 */
export function addApplicantToPurgedCounts(
  currentRaw: unknown,
  applicant: {
    source: string;
    status: string;
    appliedAt: Date | null;
    approvedAt: Date | null;
    hasViewing: boolean;
    hasAttendedViewing: boolean;
  },
): PurgedVacancyCounts {
  const prev = parsePurgedVacancyCounts(currentRaw);
  const sources = { ...prev.sources };
  sources[applicant.source] = (sources[applicant.source] ?? 0) + 1;

  return {
    enquiries: prev.enquiries + 1,
    viewingsBooked: prev.viewingsBooked + (applicant.hasViewing ? 1 : 0),
    viewingsAttended: prev.viewingsAttended + (applicant.hasAttendedViewing ? 1 : 0),
    applied: prev.applied + (applicant.appliedAt ? 1 : 0),
    approved: prev.approved + (applicant.approvedAt ? 1 : 0),
    converted: prev.converted + (applicant.status === 'CONVERTED' ? 1 : 0),
    sources,
  };
}

export function epochDayOf(dayIso: string): number {
  return Math.round(parseDateOnly(dayIso).getTime() / 86_400_000);
}

export function spanDaysBetween(fromIso: string, toIso: string): number {
  return epochDayOf(toIso) - epochDayOf(fromIso);
}

/**
 * Counts days in `[max(from, unitCreatedDay), to]` (inclusive) that are NOT covered by any
 * tenancy on the unit (`[startDate, endDate]` inclusive when `endDate` is set, or
 * `[startDate, +infinity)` when `endDate` is null).
 */
export function countDaysVacant(p: {
  from: string;
  to: string;
  unitCreatedDay: string;
  tenancies: readonly { startDate: string; endDate: string | null }[];
}): number {
  const effectiveFrom = p.unitCreatedDay > p.from ? p.unitCreatedDay : p.from;
  const startDay = epochDayOf(effectiveFrom);
  const endDay = epochDayOf(p.to);
  if (startDay > endDay) return 0;

  const ranges = p.tenancies.map((t) => ({
    start: epochDayOf(t.startDate),
    end: t.endDate ? epochDayOf(t.endDate) : null,
  }));

  let vacant = 0;
  for (let d = startDay; d <= endDay; d++) {
    const covered = ranges.some((r) => d >= r.start && (r.end === null || d <= r.end));
    if (!covered) vacant++;
  }
  return vacant;
}

export function isVacancyOpenInPeriod(
  openedDay: string,
  closedDay: string | null,
  from: string,
  to: string,
): boolean {
  return openedDay <= to && (closedDay === null || closedDay >= from);
}

export function vacancyDaysOpenInReport(
  openedDay: string,
  closedDay: string | null,
  to: string,
): number {
  const end = closedDay ?? to;
  return Math.max(0, epochDayOf(end) - epochDayOf(openedDay));
}

export function vacancyDaysToLet(
  openedDay: string,
  closeReason: string | null,
  tenancyStartDay: string | null,
): number | null {
  if (closeReason !== 'TENANCY_STARTED' || !tenancyStartDay) return null;
  return Math.max(0, epochDayOf(tenancyStartDay) - epochDayOf(openedDay));
}

export interface LiveApplicantForReport {
  source: string;
  status: string;
  appliedAt: Date | null;
  approvedAt: Date | null;
  viewings: readonly { status: string }[];
}

export function computeVacancyFunnelAndSources(
  liveApplicants: readonly LiveApplicantForReport[],
  purgedRaw: unknown,
): { funnel: VacancyFunnel; sources: Record<string, number> } {
  const purged = parsePurgedVacancyCounts(purgedRaw);
  const funnel: VacancyFunnel = {
    enquiries: purged.enquiries,
    viewingsBooked: purged.viewingsBooked,
    viewingsAttended: purged.viewingsAttended,
    applied: purged.applied,
    approved: purged.approved,
    converted: purged.converted,
  };
  const sources: Record<string, number> = { ...purged.sources };

  for (const a of liveApplicants) {
    funnel.enquiries += 1;
    if (a.viewings.length > 0) funnel.viewingsBooked += 1;
    if (a.viewings.some((v) => v.status === 'ATTENDED')) funnel.viewingsAttended += 1;
    if (a.appliedAt) funnel.applied += 1;
    if (a.approvedAt) funnel.approved += 1;
    if (a.status === 'CONVERTED') funnel.converted += 1;
    sources[a.source] = (sources[a.source] ?? 0) + 1;
  }

  return { funnel, sources };
}

export function sumFunnels(funnels: readonly VacancyFunnel[]): VacancyFunnel {
  const out = emptyFunnel();
  for (const f of funnels) {
    out.enquiries += f.enquiries;
    out.viewingsBooked += f.viewingsBooked;
    out.viewingsAttended += f.viewingsAttended;
    out.applied += f.applied;
    out.approved += f.approved;
    out.converted += f.converted;
  }
  return out;
}

export function mergeSourceCounts(maps: readonly Record<string, number>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of maps) {
    for (const [k, v] of Object.entries(m)) {
      if (v > 0) out[k] = (out[k] ?? 0) + v;
    }
  }
  return out;
}

export function computeAverage(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round((sum / values.length) * 10) / 10;
}

export function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
}

import { createHash } from 'node:crypto';
import type { AccountType } from '../../generated/prisma/client.js';
import { toMajorString } from '../../common/money/money.js';
import { PERIOD } from '../billing/billing-math.js';
import type { JournalEntry } from './journal-math.js';
import { iifAccountType } from './journal-export.js';

export type LedgerPostingType = 'Debit' | 'Credit';

export interface DailySummaryLine {
  accountCode: string;
  accountName: string;
  postingType: LedgerPostingType;
  amountMinor: bigint;
}

export interface DailySummary {
  day: string; // YYYY-MM-DD
  lines: DailySummaryLine[];
}

export interface NormalizedExternalAccount {
  id: string;
  code: string | null;
  name: string;
  type: string;
  usable: boolean;
  unusableReason: string | null;
}

export interface AccountMatchCandidate {
  code: string;
  externalId: string;
  externalCode: string | null;
  externalName: string;
}

export const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;
export const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60;

/**
 * Pure daily aggregation for external accounting sync (QuickBooks Online & Xero):
 * Per day and per account code, emits one Debit line (sum of debits) and one Credit line
 * (sum of credits). Zero sums emit no line. Lines are sorted by account code ascending,
 * Debit before Credit. Days are sorted ascending; empty days are omitted.
 */
export function dailySummaries(entries: readonly JournalEntry[]): DailySummary[] {
  const byDay = new Map<
    string,
    Map<string, { accountName: string; debit: bigint; credit: bigint }>
  >();

  for (const entry of entries) {
    let dayMap = byDay.get(entry.date);
    if (!dayMap) {
      dayMap = new Map();
      byDay.set(entry.date, dayMap);
    }
    for (const line of entry.lines) {
      let bucket = dayMap.get(line.code);
      if (!bucket) {
        bucket = { accountName: line.name, debit: 0n, credit: 0n };
        dayMap.set(line.code, bucket);
      }
      bucket.debit += line.debit;
      bucket.credit += line.credit;
    }
  }

  const days = [...byDay.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const result: DailySummary[] = [];

  for (const day of days) {
    const dayMap = byDay.get(day)!;
    const codes = [...dayMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const lines: DailySummaryLine[] = [];
    for (const code of codes) {
      const bucket = dayMap.get(code)!;
      if (bucket.debit > 0n) {
        lines.push({
          accountCode: code,
          accountName: bucket.accountName,
          postingType: 'Debit',
          amountMinor: bucket.debit,
        });
      }
      if (bucket.credit > 0n) {
        lines.push({
          accountCode: code,
          accountName: bucket.accountName,
          postingType: 'Credit',
          amountMinor: bucket.credit,
        });
      }
    }
    if (lines.length > 0) {
      result.push({ day, lines });
    }
  }

  return result;
}

export function isDayBalanced(lines: readonly DailySummaryLine[]): boolean {
  let debit = 0n;
  let credit = 0n;
  for (const l of lines) {
    if (l.postingType === 'Debit') debit += l.amountMinor;
    else credit += l.amountMinor;
  }
  return debit === credit;
}

/** DocNumber for QuickBooks Online daily summary entry: `KH-YYYY-MM-DD` (13 chars, <= 21 QBO limit). */
export function qboDocNumber(day: string): string {
  return `KH-${day}`;
}

/** Formats YYYY-MM-DD as DD/MM/YYYY. */
export function formatDayDMY(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

/** Narration / PrivateNote on every daily summary journal entry (QuickBooks & Xero). */
export function dailySummaryNote(day: string): string {
  return `KodiHQ daily summary for ${formatDayDMY(day)}. Changes made here are replaced at the next sync.`;
}

/** Alias kept for QuickBooks callers and slice 5 tests. */
export const qboPrivateNote = dailySummaryNote;

function compareSummaryLines(a: DailySummaryLine, b: DailySummaryLine): number {
  if (a.accountCode !== b.accountCode) return a.accountCode < b.accountCode ? -1 : 1;
  if (a.postingType !== b.postingType) return a.postingType === 'Debit' ? -1 : 1;
  return 0;
}

/**
 * Canonical SHA-256 hash of a day's summary and each line's mapped external account id.
 * Order-independent across lines; changes whenever an amount, line, description or mapped
 * external account id changes.
 */
export function dayPayloadHash(
  day: string,
  lines: readonly DailySummaryLine[],
  externalIdsByCode: ReadonlyMap<string, string>,
): string {
  const canonical = [...lines].sort(compareSummaryLines).map((l) => ({
    accountCode: l.accountCode,
    accountName: l.accountName,
    externalId: externalIdsByCode.get(l.accountCode) ?? '',
    postingType: l.postingType,
    amount: toMajorString(l.amountMinor),
  }));
  return createHash('sha256')
    .update(JSON.stringify({ day, lines: canonical }))
    .digest('hex');
}

export type SyncWriteOperation = 'create' | 'update' | 'void';

/**
 * Deterministic idempotency key for a provider write (create, update, or void).
 * Includes the operation, connectionId, day, hash, and (for update/void) the externalId,
 * so one key never covers two different requests and a recreate after a void gets its own key.
 */
export function dayIdempotencyKey(params: {
  operation: SyncWriteOperation;
  connectionId: string;
  day: string;
  hash: string;
  externalId?: string;
}): string {
  const parts = [
    params.operation,
    params.connectionId,
    params.day,
    params.hash,
    ...(params.externalId ? [params.externalId] : []),
  ];
  return createHash('sha256').update(parts.join(':')).digest('hex');
}

/** QuickBooks `requestid` query param is capped at 50 chars; use the first 36 hex chars. */
export function qboRequestId(idempotencyKey: string): string {
  return idempotencyKey.slice(0, 36);
}

/**
 * Parses an HTTP `Retry-After` header (integer seconds or HTTP-date) and clamps it
 * to `[1, 86400]` seconds (at most 24 hours). Returns undefined when absent or invalid.
 */
export function parseRetryAfterSeconds(
  header: string | null | undefined,
  now = new Date(),
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs) || secs <= 0) return 1;
    return Math.min(Math.ceil(secs), MAX_RETRY_AFTER_SECONDS);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  const diffSecs = Math.ceil((dateMs - now.getTime()) / 1000);
  if (diffSecs <= 0) return 1;
  return Math.min(diffSecs, MAX_RETRY_AFTER_SECONDS);
}

/** Adds `deltaMonths` (positive or negative) to a YYYY-MM period string. */
export function addMonthsToPeriod(period: string, deltaMonths: number): string {
  const [yStr, mStr] = period.split('-');
  const total = Number(yStr) * 12 + (Number(mStr) - 1) + deltaMonths;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Lists every YYYY-MM period from `from` through `to` inclusive (ascending). */
export function listPeriodsBetween(from: string, to: string): string[] {
  if (from > to) return [];
  const out: string[] = [];
  let cur = from;
  while (cur <= to) {
    out.push(cur);
    cur = addMonthsToPeriod(cur, 1);
  }
  return out;
}

/** The 24 latest months ending at `currentPeriod`, ascending. */
export function syncFromWindow(currentPeriod: string): { earliest: string; latest: string } {
  return {
    earliest: addMonthsToPeriod(currentPeriod, -23),
    latest: currentPeriod,
  };
}

export function isValidSyncFrom(period: string, currentPeriod: string): boolean {
  if (!PERIOD.test(period)) return false;
  const { earliest, latest } = syncFromWindow(currentPeriod);
  return period >= earliest && period <= latest;
}

/** Subtracts one calendar day from a YYYY-MM-DD date string. */
export function previousDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Decides which months a run works on:
 * Every month from `syncFrom` through `currentPeriod`, except:
 *  - a month that was sent completely AND is locked (`period <= lockedThrough`);
 *  - a month that was sent completely AND is more than 12 months old (`period < currentPeriod - 12m`).
 */
export function monthsToSync(params: {
  syncFrom: string;
  currentPeriod: string;
  lockedThrough: string | null;
  completedPeriods: ReadonlySet<string>;
}): string[] {
  const { syncFrom, currentPeriod, lockedThrough, completedPeriods } = params;
  if (syncFrom > currentPeriod) return [];
  const oldestOpenBack = addMonthsToPeriod(currentPeriod, -12);
  const periods = listPeriodsBetween(syncFrom, currentPeriod);
  return periods.filter((period) => {
    if (!completedPeriods.has(period)) return true;
    if (lockedThrough !== null && period <= lockedThrough) return false;
    if (period < oldestOpenBack) return false;
    return true;
  });
}

/** Filters daily summaries to days on or after `syncFrom`-01 and strictly before `todayNairobi`. */
export function filterSyncableDays(
  summaries: readonly DailySummary[],
  syncFrom: string,
  todayNairobi: string,
): DailySummary[] {
  const firstDay = `${syncFrom}-01`;
  const lastDay = previousDay(todayNairobi);
  return summaries.filter((s) => s.day >= firstDay && s.day <= lastDay);
}

/**
 * QuickBooks `AccountType` for "Create missing in QuickBooks" (slice 5 §4).
 * Reuses `iifAccountType` from `journal-export.ts` for the bank-or-other decision.
 */
export function qboAccountType(
  code: string,
  type: AccountType,
  bankCodes: ReadonlySet<string>,
): string {
  switch (iifAccountType(code, type, bankCodes)) {
    case 'BANK':
      return 'Bank';
    case 'OCASSET':
      return 'Other Current Asset';
    case 'OCLIAB':
      return 'Other Current Liability';
    case 'EQUITY':
      return 'Equity';
    case 'INC':
      return 'Income';
    case 'EXP':
      return 'Expense';
    default:
      return 'Other Current Asset';
  }
}

/**
 * Automatic account matching (provider-neutral):
 * For each KodiHQ account not already in `existingCodes`, matches a `usable` external
 * account whose `code` equals the KodiHQ `code`, otherwise one whose `name` equals the
 * KodiHQ `name` (case and outer spaces ignored).
 */
export function matchExternalAccounts(
  chartAccounts: readonly { code: string; name: string }[],
  externalAccounts: readonly Pick<NormalizedExternalAccount, 'id' | 'code' | 'name' | 'usable'>[],
  existingCodes: ReadonlySet<string>,
): AccountMatchCandidate[] {
  const eligible = externalAccounts.filter((a) => a.usable);
  const byCode = new Map<string, Pick<NormalizedExternalAccount, 'id' | 'code' | 'name'>>();
  const byName = new Map<string, Pick<NormalizedExternalAccount, 'id' | 'code' | 'name'>>();
  for (const ext of eligible) {
    const code = ext.code?.trim();
    if (code && !byCode.has(code)) byCode.set(code, ext);
    const normName = ext.name.trim().toLowerCase();
    if (normName && !byName.has(normName)) byName.set(normName, ext);
  }

  const matched: AccountMatchCandidate[] = [];
  for (const acc of chartAccounts) {
    if (existingCodes.has(acc.code)) continue;
    const hit = byCode.get(acc.code.trim()) ?? byName.get(acc.name.trim().toLowerCase());
    if (hit) {
      matched.push({
        code: acc.code,
        externalId: hit.id,
        externalCode: hit.code,
        externalName: hit.name,
      });
    }
  }
  return matched;
}

/** True when the access token has strictly less than 5 minutes left (or is missing). */
export function needsTokenRefresh(accessExpiresAt: Date | null, now: Date): boolean {
  if (!accessExpiresAt) return true;
  return accessExpiresAt.getTime() - now.getTime() < TOKEN_REFRESH_BUFFER_MS;
}

/**
 * Returns today's 03:00:00 Africa/Nairobi as a UTC Date.
 * Africa/Nairobi is UTC+3 year-round (no DST).
 */
export function nairobiThreeAmUtc(todayNairobi: string): Date {
  return new Date(`${todayNairobi}T03:00:00+03:00`);
}

import { ApiError } from '../../lib/api/client';
import { todayInNairobi } from '../../lib/dates';
import type {
  AccountMappingView,
  AccountType,
  AccountingProvider,
  ChartAccountView,
  ExportFormatOption,
  JournalExportFormat,
  LedgerConnectionStatus,
  LedgerExternalAccountView,
  LedgerMonthView,
  LedgerProvidersAvailability,
  LedgerRunView,
} from './types';

const FULL_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function formatMonthFull(period: string): string {
  const year = period.slice(0, 4);
  const idx = Number(period.slice(5, 7)) - 1;
  return `${FULL_MONTH_NAMES[idx] ?? period.slice(5, 7)} ${year}`;
}

export const PROPERTY_SCOPE_ACCOUNTING_MESSAGE =
  "The accounting pages cover the whole organisation, so they're open only to staff who can see every property.";

export function isPropertyScopeError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'PROPERTY_SCOPE';
}

export const ACCOUNT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/;
export const MAX_ACCOUNT_NAME_LEN = 80;

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  ASSET: 'Asset',
  LIABILITY: 'Liability',
  EQUITY: 'Equity',
  INCOME: 'Income',
  EXPENSE: 'Expense',
};

export type AccountingTab = 'trial-balance' | 'journal' | 'chart' | 'locks' | 'sync';

export function readAccountingTab(raw: string): AccountingTab {
  if (raw === 'journal' || raw === 'chart' || raw === 'locks' || raw === 'sync') return raw;
  return 'trial-balance';
}

/** Last calendar month in Nairobi (`YYYY-MM`); January rolls back to December of the prior year. */
export function defaultAccountingPeriod(now = new Date()): string {
  const today = todayInNairobi(now); // YYYY-MM-DD
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (month === 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

export interface ChartValidationError {
  field: string;
  message: string;
}

export interface ChartDraftAccount {
  code: string;
  name: string;
  type: AccountType;
  isDefault: boolean;
  defaultType?: AccountType;
}

export interface ChartDraftMapping {
  key: string;
  type: AccountType;
  code: string;
}

export function validateChartDraft(
  accounts: readonly ChartDraftAccount[],
  mappings: readonly ChartDraftMapping[],
  knownKeys?: ReadonlySet<string>,
): ChartValidationError[] {
  const errors: ChartValidationError[] = [];
  const seenCodes = new Set<string>();
  const byCode = new Map<string, { code: string; name: string; type: AccountType }>();

  accounts.forEach((a, idx) => {
    const code = a.code.trim();
    const name = a.name.trim();
    if (!ACCOUNT_CODE_RE.test(code)) {
      errors.push({
        field: `accounts[${idx}].code`,
        message: 'Code must be 1 to 20 letters, digits, . or -, starting with a letter or digit',
      });
      return;
    }
    if (name.length < 1 || name.length > MAX_ACCOUNT_NAME_LEN) {
      errors.push({
        field: `accounts[${idx}].name`,
        message: `Name must be 1 to ${MAX_ACCOUNT_NAME_LEN} characters`,
      });
      return;
    }
    if (seenCodes.has(code)) {
      errors.push({
        field: `accounts[${idx}].code`,
        message: `Account code ${code} is duplicated`,
      });
      return;
    }
    seenCodes.add(code);
    if (a.isDefault && a.defaultType && a.type !== a.defaultType) {
      errors.push({
        field: `accounts[${idx}].type`,
        message: `Default account ${code} must keep type ${a.defaultType}`,
      });
      return;
    }
    byCode.set(code, { code, name, type: a.type });
  });

  const seenKeys = new Set<string>();
  mappings.forEach((m, idx) => {
    const key = m.key.trim();
    const code = m.code.trim();
    if (knownKeys && !knownKeys.has(key)) {
      errors.push({
        field: `mappings[${idx}].key`,
        message: `Unknown posting key: ${key}`,
      });
      return;
    }
    if (seenKeys.has(key)) {
      errors.push({
        field: `mappings[${idx}].key`,
        message: `Posting key ${key} is duplicated`,
      });
      return;
    }
    seenKeys.add(key);

    const acc = byCode.get(code);
    if (!acc) {
      errors.push({
        field: `mappings[${idx}].code`,
        message: `Account ${code} is not in the chart`,
      });
      return;
    }
    if (acc.type !== m.type) {
      errors.push({
        field: `mappings[${idx}].code`,
        message: `Account ${code} must be of type ${m.type}`,
      });
    }
  });

  return errors;
}

export function canRemoveAccount(
  account: Pick<ChartAccountView, 'code' | 'isDefault'>,
  mappings: readonly Pick<AccountMappingView, 'code'>[],
): boolean {
  if (account.isDefault) return false;
  return !mappings.some((m) => m.code === account.code);
}

export const EXPORT_FORMAT_LABELS: Record<JournalExportFormat, string> = {
  CSV: 'Generic CSV',
  XLSX: 'Excel (XLSX)',
  PASTEL: 'Sage Pastel',
  IIF: 'QuickBooks Desktop (IIF)',
};

/** Default Pastel period (1–12) from a YYYY-MM period string. */
export function defaultPastelPeriod(period: string): number {
  const m = /^\d{4}-(\d{2})$/.exec(period.trim());
  if (!m) return 1;
  const month = Number(m[1]);
  return month >= 1 && month <= 12 ? month : 1;
}

/** Pastel period must be an integer 1–13. */
export function isValidPastelPeriod(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return false;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 && n <= 13;
}

/** Fallback filename when the server omits Content-Disposition. */
export function exportFileName(period: string, format: ExportFormatOption): string {
  switch (format) {
    case 'csv':
      return `journal-${period}.csv`;
    case 'xlsx':
      return `journal-${period}.xlsx`;
    case 'pastel':
      return `journal-${period}-pastel.csv`;
    case 'iif':
      return `journal-${period}.iif`;
  }
}

function prevMonth(period: string): string {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  if (m === 1) return `${String(y - 1).padStart(4, '0')}-12`;
  return `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * Ended months after `currentBoundary`, newest first (up to `limit` months, default 24).
 */
export function lockableMonths(
  currentBoundary: string | null,
  now = new Date(),
  limit = 24,
): string[] {
  const lastEnded = defaultAccountingPeriod(now);
  const out: string[] = [];
  let cur = lastEnded;
  while (out.length < limit && (currentBoundary === null || cur > currentBoundary)) {
    out.push(cur);
    cur = prevMonth(cur);
  }
  return out;
}

/**
 * Earlier months that `currentBoundary` can be unlocked to, newest first (up to `limit` months),
 * followed by `null` ("Unlock everything"). Empty when nothing is locked.
 */
export function unlockTargets(
  currentBoundary: string | null,
  limit = 24,
): (string | null)[] {
  if (currentBoundary === null) return [];
  const out: (string | null)[] = [];
  let cur = prevMonth(currentBoundary);
  for (let i = 0; i < limit; i++) {
    out.push(cur);
    cur = prevMonth(cur);
  }
  out.push(null);
  return out;
}

/** Unlock reason must be 3–500 characters after trimming. */
export function isValidUnlockReason(raw: string): boolean {
  const len = raw.trim().length;
  return len >= 3 && len <= 500;
}

/** Status sentence for the Locks tab. */
export function lockStatusSentence(throughPeriod: string | null): string {
  if (!throughPeriod) return 'No months are locked';
  return `Books are locked through ${formatMonthFull(throughPeriod)}`;
}

// ---------------------------------------------------------------------------
// External accounting sync helpers (QuickBooks Online & Xero — Phase 24, slices 5 & 6)
// ---------------------------------------------------------------------------

export const XERO_CLEARING_ACCOUNT_SENTENCE =
  "Xero doesn't allow journals to bank accounts, so KodiHQ's cash, M-Pesa and bank accounts go to clearing accounts. Reconcile them against your bank feeds in Xero.";

export function providerDisplayName(provider: AccountingProvider): string {
  return provider === 'XERO' ? 'Xero' : 'QuickBooks Online';
}

export function anyLedgerProviderAvailable(
  providers: LedgerProvidersAvailability | undefined,
): boolean {
  if (!providers) return false;
  return providers.QUICKBOOKS.available || providers.XERO.available;
}

export function formatMonthFullLabel(period: string): string {
  return formatMonthFull(period);
}

/** The 24 latest months ending at the current Nairobi month, newest first. */
export function syncFromChoices(now = new Date()): string[] {
  const cur = todayInNairobi(now).slice(0, 7);
  const out: string[] = [];
  let p = cur;
  for (let i = 0; i < 24; i++) {
    out.push(p);
    p = prevMonth(p);
  }
  return out;
}

/** Leaves out unusable accounts (A/R & A/P in QuickBooks; bank, system, archived & code-less in Xero). */
export function filterAllowedExternalAccounts(
  accounts: readonly LedgerExternalAccountView[],
): LedgerExternalAccountView[] {
  return accounts.filter((a) => a.usable);
}

/** Formats an option label for the Accounts select (`<code> <name>` for Xero). */
export function formatExternalAccountOption(
  provider: AccountingProvider,
  ext: Pick<LedgerExternalAccountView, 'code' | 'name' | 'type'>,
): string {
  if (provider === 'XERO') {
    return ext.code ? `${ext.code} ${ext.name}` : ext.name;
  }
  return ext.code ? `${ext.code} — ${ext.name} (${ext.type})` : `${ext.name} (${ext.type})`;
}

/** Warning sentence when a connection needs to be reconnected. */
export function needsReconnectSentence(
  status: LedgerConnectionStatus,
  provider: AccountingProvider = 'QUICKBOOKS',
): string | null {
  if (status === 'NEEDS_RECONNECT') {
    const label = provider === 'XERO' ? 'Xero' : 'QuickBooks';
    return `${label} needs you to connect again. Nothing is being sent.`;
  }
  return null;
}

/** Summary sentence for the most recent sync run on the Sync tab. */
export function lastRunSentence(
  run: LedgerRunView | null,
  formatWhen: (iso: string) => string,
): string {
  if (!run) return 'Not sent yet';
  const when = formatWhen(run.finishedAt ?? run.startedAt);
  if (run.error) {
    return `Last run ${when} stopped: ${run.error}`;
  }
  const changed = run.created + run.updated + run.deleted;
  if (run.failed > 0 && changed === 0) {
    return `Last run ${when}, ${run.failed} ${run.failed === 1 ? 'day' : 'days'} failed`;
  }
  if (run.failed > 0) {
    return `Last sent ${when}, ${changed} ${changed === 1 ? 'day' : 'days'} changed, ${run.failed} failed`;
  }
  if (changed === 0) {
    return `Last sent ${when}, no changes`;
  }
  return `Last sent ${when}, ${changed} ${changed === 1 ? 'day' : 'days'} changed`;
}

/** Status label for each row in the Months table on the Sync tab. */
export function monthSyncStatusLabel(
  month: Pick<LedgerMonthView, 'period' | 'completedAt'>,
  currentPeriod: string,
): string {
  if (month.completedAt) return 'Sent completely';
  if (month.period === currentPeriod) return 'In progress';
  return 'Not sent completely';
}

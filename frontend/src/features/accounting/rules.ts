import { ApiError } from '../../lib/api/client';
import { todayInNairobi } from '../../lib/dates';
import type { AccountMappingView, AccountType, ChartAccountView } from './types';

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

export type AccountingTab = 'trial-balance' | 'journal' | 'chart';

export function readAccountingTab(raw: string): AccountingTab {
  if (raw === 'journal' || raw === 'chart') return raw;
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

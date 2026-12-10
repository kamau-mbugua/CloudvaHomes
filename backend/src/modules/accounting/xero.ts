import type { AccountType } from '../../generated/prisma/client.js';
import { toMajorString } from '../../common/money/money.js';
import { dailySummaryNote, type DailySummaryLine } from './ledger-sync.js';

export interface XeroRawAccount {
  accountId: string;
  code: string | null;
  name: string;
  type: string;
  status: string;
  systemAccount: string | null;
}

export interface XeroConnectionInfo {
  id: string;
  authEventId: string;
  tenantId: string;
  tenantName: string | null;
}

export interface XeroManualJournalLine {
  AccountCode: string;
  Description: string;
  LineAmount: number;
}

export interface XeroManualJournalBody {
  Narration: string;
  Date: string;
  Status: 'POSTED';
  LineAmountTypes: 'NoTax';
  JournalLines: XeroManualJournalLine[];
}

/**
 * Pure Xero manual journal payload (§5):
 * Debits are positive LineAmount, credits negative, 2 decimals, NoTax, POSTED.
 */
export function buildXeroJournalBody(
  day: string,
  lines: readonly DailySummaryLine[],
  externalCodesByKodiCode: ReadonlyMap<string, string>,
): XeroManualJournalBody {
  return {
    Narration: dailySummaryNote(day),
    Date: day,
    Status: 'POSTED',
    LineAmountTypes: 'NoTax',
    JournalLines: lines.map((l) => {
      const major = Number(toMajorString(l.amountMinor));
      return {
        AccountCode: externalCodesByKodiCode.get(l.accountCode) ?? '',
        Description: l.accountName,
        LineAmount: l.postingType === 'Debit' ? major : -major,
      };
    }),
  };
}

/**
 * Determines whether a Xero account can accept manual journal lines (§4).
 */
export function xeroAccountUsability(acc: XeroRawAccount): {
  usable: boolean;
  unusableReason: string | null;
} {
  if (acc.type.toUpperCase() === 'BANK') {
    return { usable: false, unusableReason: "Xero doesn't allow journals to bank accounts" };
  }
  if (acc.systemAccount && acc.systemAccount.trim().length > 0) {
    return { usable: false, unusableReason: 'Xero keeps this account for its own entries' };
  }
  if (acc.status.toUpperCase() === 'ARCHIVED') {
    return { usable: false, unusableReason: 'Archived in Xero' };
  }
  if (!acc.code || acc.code.trim().length === 0) {
    return { usable: false, unusableReason: 'Give it a code in Xero first' };
  }
  return { usable: true, unusableReason: null };
}

/**
 * Xero `Type` for "Create missing in Xero" (§4).
 * Both bank/cash codes and other ASSET accounts become `CURRENT` clearing accounts.
 */
export function xeroAccountType(kodiType: AccountType, _isBankCode: boolean): string {
  switch (kodiType) {
    case 'ASSET':
      return 'CURRENT';
    case 'LIABILITY':
      return 'CURRLIAB';
    case 'EQUITY':
      return 'EQUITY';
    case 'INCOME':
      return 'REVENUE';
    case 'EXPENSE':
      return 'EXPENSE';
  }
}

/**
 * Reads `authentication_event_id` from a Xero JWT access token without verifying the signature (§3).
 */
export function decodeJwtAuthEventId(accessToken: string): string | null {
  const parts = accessToken.split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1]!, 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { authentication_event_id?: unknown };
    return typeof payload.authentication_event_id === 'string' &&
      payload.authentication_event_id.length > 0
      ? payload.authentication_event_id
      : null;
  } catch {
    return null;
  }
}

export type XeroTenantSelection =
  | { ok: true; connection: XeroConnectionInfo }
  | { ok: false; reason: 'none'; matched: [] }
  | { ok: false; reason: 'multiple'; matched: XeroConnectionInfo[] };

/**
 * Picks the single Xero organisation authorized in this consent event (§3).
 */
export function selectXeroTenant(
  connections: readonly XeroConnectionInfo[],
  authEventId: string | null,
): XeroTenantSelection {
  if (!authEventId) {
    return { ok: false, reason: 'none', matched: [] };
  }
  const matched = connections.filter((c) => c.authEventId === authEventId);
  if (matched.length === 0) {
    return { ok: false, reason: 'none', matched: [] };
  }
  if (matched.length > 1) {
    return { ok: false, reason: 'multiple', matched };
  }
  return { ok: true, connection: matched[0]! };
}

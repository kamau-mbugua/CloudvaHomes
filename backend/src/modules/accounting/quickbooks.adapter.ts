import { Injectable } from '@nestjs/common';
import { toMajorString } from '../../common/money/money.js';
import {
  LedgerApiError,
  LedgerAuthError,
  LedgerNotFoundError,
  LedgerStaleTokenError,
  LedgerTransientError,
  type LedgerAdapter,
  type LedgerConnectResult,
  type LedgerCreateAccountInput,
  type LedgerDayEntryInput,
  type LedgerEntryRef,
  type LedgerIdempotencyKeys,
  type LedgerTokenResponse,
} from './ledger-adapter.js';
import {
  qboAccountType,
  qboDocNumber,
  qboPrivateNote,
  qboRequestId,
  type NormalizedExternalAccount,
} from './ledger-sync.js';
import {
  QuickBooksApiError,
  QuickBooksAuthError,
  QuickBooksClient,
  QuickBooksNotFoundError,
  QuickBooksStaleTokenError,
  QuickBooksTransientError,
  type ExternalAccountOption,
  type QuickBooksJournalEntryInput,
} from './quickbooks.client.js';

const DISALLOWED_QBO_ACCOUNT_TYPES = new Set<string>(['Accounts Receivable', 'Accounts Payable']);

function normalizeQboAccount(a: ExternalAccountOption): NormalizedExternalAccount {
  if (!a.active) {
    return {
      id: a.id,
      code: a.acctNum,
      name: a.name,
      type: a.accountType,
      usable: false,
      unusableReason: 'Inactive in QuickBooks',
    };
  }
  if (DISALLOWED_QBO_ACCOUNT_TYPES.has(a.accountType)) {
    return {
      id: a.id,
      code: a.acctNum,
      name: a.name,
      type: a.accountType,
      usable: false,
      unusableReason: `QuickBooks ${a.accountType} accounts cannot be used for daily summary journals because QuickBooks requires a customer or vendor on every line.`,
    };
  }
  return {
    id: a.id,
    code: a.acctNum,
    name: a.name,
    type: a.accountType,
    usable: true,
    unusableReason: null,
  };
}

function wrapQboError(err: unknown): never {
  if (err instanceof QuickBooksAuthError) {
    throw new LedgerAuthError(err.kind, err.message);
  }
  if (err instanceof QuickBooksStaleTokenError) {
    throw new LedgerStaleTokenError(err.message);
  }
  if (err instanceof QuickBooksNotFoundError) {
    throw new LedgerNotFoundError(err.message);
  }
  if (err instanceof QuickBooksTransientError) {
    throw new LedgerTransientError(err.status, err.message, err.retryAfterSeconds);
  }
  if (err instanceof QuickBooksApiError) {
    // QuickBooks keeps slice 5's behaviour: 403 is an API error that fails the day, not NEEDS_RECONNECT.
    throw new LedgerApiError(err.status, err.message, err.qboCode);
  }
  throw err;
}

function toQboEntryInput(input: LedgerDayEntryInput): QuickBooksJournalEntryInput {
  return {
    txnDate: input.day,
    docNumber: qboDocNumber(input.day),
    privateNote: qboPrivateNote(input.day),
    lines: input.lines.map((l) => ({
      amount: toMajorString(l.amountMinor),
      postingType: l.postingType,
      externalAccountId: input.externalIdsByCode.get(l.accountCode)!,
      description: l.accountName,
    })),
  };
}

@Injectable()
export class QuickBooksAdapter implements LedgerAdapter {
  readonly provider = 'QUICKBOOKS' as const;
  readonly displayName = 'QuickBooks Online';
  readonly callbackPath = '/app/accounting/quickbooks';
  readonly requiresLiveAccountsOnRun = false;

  constructor(private readonly client: QuickBooksClient) {}

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  authorizeUrl(state: string, redirectUri: string): string {
    return this.client.buildAuthorizeUrl({ state, redirectUri });
  }

  async connect(params: {
    code: string;
    redirectUri: string;
    realmId?: string;
  }): Promise<LedgerConnectResult> {
    try {
      const realmId = params.realmId ?? '';
      const tokens = await this.client.exchangeCode({
        code: params.code,
        redirectUri: params.redirectUri,
      });
      const prefs = await this.client.getPreferences(tokens.accessToken, realmId);
      const info =
        (prefs.homeCurrency ?? '').toUpperCase() === 'KES'
          ? await this.client.getCompanyInfo(tokens.accessToken, realmId)
          : { companyName: `Company ${realmId}` };
      return {
        tokens: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresInSeconds: tokens.expiresInSeconds,
          refreshExpiresInSeconds: tokens.refreshExpiresInSeconds,
        },
        externalTenantId: realmId,
        companyName: info.companyName,
        homeCurrency: prefs.homeCurrency,
      };
    } catch (err) {
      wrapQboError(err);
    }
  }

  async refresh(refreshToken: string): Promise<LedgerTokenResponse> {
    try {
      const res = await this.client.refreshTokens(refreshToken);
      return {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresInSeconds: res.expiresInSeconds,
        refreshExpiresInSeconds: res.refreshExpiresInSeconds,
      };
    } catch (err) {
      wrapQboError(err);
    }
  }

  async revoke(refreshToken: string): Promise<void> {
    try {
      await this.client.revokeToken(refreshToken);
    } catch (err) {
      wrapQboError(err);
    }
  }

  async listAccounts(accessToken: string, tenantId: string): Promise<NormalizedExternalAccount[]> {
    try {
      const raw = await this.client.listAccounts(accessToken, tenantId);
      return raw.map(normalizeQboAccount);
    } catch (err) {
      wrapQboError(err);
    }
  }

  async createAccount(
    accessToken: string,
    tenantId: string,
    input: LedgerCreateAccountInput,
  ): Promise<NormalizedExternalAccount> {
    try {
      const bankCodes = input.isBankCode ? new Set([input.code]) : new Set<string>();
      const accountType = qboAccountType(input.code, input.kodiType, bankCodes);
      // Slice 5 review fix: QuickBooks creates accounts by name and type only (no AcctNum).
      const created = await this.client.createAccount(accessToken, tenantId, {
        name: input.name,
        accountType,
      });
      return normalizeQboAccount(created);
    } catch (err) {
      wrapQboError(err);
    }
  }

  async createEntry(
    accessToken: string,
    tenantId: string,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef> {
    try {
      const res = await this.client.createJournalEntry(
        accessToken,
        tenantId,
        toQboEntryInput(input),
        qboRequestId(keys.create),
      );
      return { externalId: res.id, syncToken: res.syncToken };
    } catch (err) {
      wrapQboError(err);
    }
  }

  async updateEntry(
    accessToken: string,
    tenantId: string,
    ref: LedgerEntryRef,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef> {
    const payload = toQboEntryInput(input);
    const syncToken = ref.syncToken ?? '0';
    try {
      const res = await this.client.updateJournalEntry(accessToken, tenantId, {
        ...payload,
        id: ref.externalId,
        syncToken,
      });
      return { externalId: res.id, syncToken: res.syncToken };
    } catch (err) {
      if (err instanceof QuickBooksStaleTokenError) {
        try {
          const current = await this.client.getJournalEntry(accessToken, tenantId, ref.externalId);
          if (!current) {
            const recreated = await this.client.createJournalEntry(
              accessToken,
              tenantId,
              payload,
              qboRequestId(keys.create),
            );
            return { externalId: recreated.id, syncToken: recreated.syncToken };
          }
          const retried = await this.client.updateJournalEntry(accessToken, tenantId, {
            ...payload,
            id: current.id,
            syncToken: current.syncToken,
          });
          return { externalId: retried.id, syncToken: retried.syncToken };
        } catch (inner) {
          wrapQboError(inner);
        }
      }
      if (err instanceof QuickBooksNotFoundError) {
        try {
          const recreated = await this.client.createJournalEntry(
            accessToken,
            tenantId,
            payload,
            qboRequestId(keys.create),
          );
          return { externalId: recreated.id, syncToken: recreated.syncToken };
        } catch (inner) {
          wrapQboError(inner);
        }
      }
      wrapQboError(err);
    }
  }

  async deleteEntry(accessToken: string, tenantId: string, ref: LedgerEntryRef): Promise<void> {
    const syncToken = ref.syncToken ?? '0';
    try {
      await this.client.deleteJournalEntry(accessToken, tenantId, ref.externalId, syncToken);
    } catch (err) {
      if (err instanceof QuickBooksNotFoundError) {
        return; // Already gone in QuickBooks
      }
      if (err instanceof QuickBooksStaleTokenError) {
        try {
          const current = await this.client.getJournalEntry(accessToken, tenantId, ref.externalId);
          if (!current) return;
          await this.client.deleteJournalEntry(
            accessToken,
            tenantId,
            current.id,
            current.syncToken,
          );
          return;
        } catch (inner) {
          if (inner instanceof QuickBooksNotFoundError) return;
          wrapQboError(inner);
        }
      }
      wrapQboError(err);
    }
  }
}

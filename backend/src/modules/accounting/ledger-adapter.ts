import type { AccountType, AccountingProvider } from '../../generated/prisma/client.js';
import type { DailySummaryLine, NormalizedExternalAccount } from './ledger-sync.js';

export interface LedgerTokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  refreshExpiresInSeconds: number | null;
}

export interface LedgerConnectResult {
  tokens: LedgerTokenResponse;
  externalTenantId: string;
  companyName: string;
  homeCurrency: string | null;
}

export interface LedgerEntryRef {
  externalId: string;
  syncToken: string | null;
}

export interface LedgerDayEntryInput {
  day: string; // YYYY-MM-DD
  lines: readonly DailySummaryLine[];
  /** Maps KodiHQ account code -> external account id (QuickBooks) */
  externalIdsByCode: ReadonlyMap<string, string>;
  /** Maps KodiHQ account code -> external account code (Xero) */
  externalCodesByCode: ReadonlyMap<string, string>;
}

export interface LedgerCreateAccountInput {
  code: string;
  name: string;
  kodiType: AccountType;
  isBankCode: boolean;
}

export interface LedgerIdempotencyKeys {
  create: string;
  update?: string;
  void?: string;
}

export class LedgerAuthError extends Error {
  constructor(
    public readonly kind: 'invalid_grant' | 'unauthorized' | 'forbidden',
    message: string,
  ) {
    super(message);
    this.name = 'LedgerAuthError';
  }
}

export class LedgerTransientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'LedgerTransientError';
  }
}

export class LedgerStaleTokenError extends Error {
  constructor(message = 'Stale object token') {
    super(message);
    this.name = 'LedgerStaleTokenError';
  }
}

export class LedgerNotFoundError extends Error {
  constructor(message = 'Object not found') {
    super(message);
    this.name = 'LedgerNotFoundError';
  }
}

export class LedgerApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly providerCode?: string,
  ) {
    super(message);
    this.name = 'LedgerApiError';
  }
}

export interface LedgerAdapter {
  readonly provider: AccountingProvider;
  readonly displayName: string;
  readonly callbackPath: string;
  /**
   * True when the provider needs a live account list at the start of each sync run
   * (Xero sends AccountCode from the run's account list and rejects accounts that became unusable).
   */
  readonly requiresLiveAccountsOnRun: boolean;

  isConfigured(): boolean;
  authorizeUrl(state: string, redirectUri: string): string;
  connect(params: {
    code: string;
    redirectUri: string;
    realmId?: string;
  }): Promise<LedgerConnectResult>;
  refresh(refreshToken: string): Promise<LedgerTokenResponse>;
  revoke(refreshToken: string): Promise<void>;
  listAccounts(accessToken: string, tenantId: string): Promise<NormalizedExternalAccount[]>;
  createAccount(
    accessToken: string,
    tenantId: string,
    input: LedgerCreateAccountInput,
  ): Promise<NormalizedExternalAccount>;
  createEntry(
    accessToken: string,
    tenantId: string,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef>;
  updateEntry(
    accessToken: string,
    tenantId: string,
    ref: LedgerEntryRef,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef>;
  deleteEntry(
    accessToken: string,
    tenantId: string,
    ref: LedgerEntryRef,
    keys: LedgerIdempotencyKeys,
  ): Promise<void>;
}

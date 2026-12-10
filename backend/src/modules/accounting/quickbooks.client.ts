import { randomBytes } from 'node:crypto';
import { parseRetryAfterSeconds, type LedgerPostingType } from './ledger-sync.js';

export interface ExternalAccountOption {
  id: string;
  name: string;
  acctNum: string | null;
  accountType: string;
  active: boolean;
}

export interface QuickBooksTokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  refreshExpiresInSeconds: number;
}

export interface CreateQuickBooksAccountInput {
  name: string;
  accountType: string;
}

export interface QuickBooksJournalLineInput {
  amount: string; // major units with 2 decimals, e.g. "1234.50"
  postingType: LedgerPostingType;
  externalAccountId: string;
  description: string;
}

export interface QuickBooksJournalEntryInput {
  txnDate: string; // YYYY-MM-DD
  docNumber: string; // KH-YYYY-MM-DD
  privateNote: string;
  lines: QuickBooksJournalLineInput[];
}

export interface UpdateQuickBooksJournalEntryInput extends QuickBooksJournalEntryInput {
  id: string;
  syncToken: string;
}

export interface QuickBooksJournalEntryResult {
  id: string;
  syncToken: string;
}

export class QuickBooksAuthError extends Error {
  constructor(
    public readonly kind: 'invalid_grant' | 'unauthorized',
    message: string,
  ) {
    super(message);
    this.name = 'QuickBooksAuthError';
  }
}

export class QuickBooksStaleTokenError extends Error {
  constructor(message = 'Stale Object Error') {
    super(message);
    this.name = 'QuickBooksStaleTokenError';
  }
}

export class QuickBooksNotFoundError extends Error {
  constructor(message = 'Object Not Found') {
    super(message);
    this.name = 'QuickBooksNotFoundError';
  }
}

export class QuickBooksTransientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'QuickBooksTransientError';
  }
}

export class QuickBooksApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly qboCode?: string,
  ) {
    super(message);
    this.name = 'QuickBooksApiError';
  }
}

/**
 * Abstract QuickBooks Online client (DI token).
 * Real traffic uses HttpQuickBooksClient; dev/demo uses SimulatedQuickBooksClient;
 * e2e tests override this provider with a fake.
 */
export abstract class QuickBooksClient {
  abstract readonly mode: 'live' | 'simulated';
  abstract isConfigured(): boolean;
  abstract buildAuthorizeUrl(params: { state: string; redirectUri: string }): string;
  abstract exchangeCode(params: {
    code: string;
    redirectUri: string;
  }): Promise<QuickBooksTokenResponse>;
  abstract refreshTokens(refreshToken: string): Promise<QuickBooksTokenResponse>;
  abstract revokeToken(token: string): Promise<void>;
  abstract getCompanyInfo(accessToken: string, realmId: string): Promise<{ companyName: string }>;
  abstract getPreferences(
    accessToken: string,
    realmId: string,
  ): Promise<{ homeCurrency: string | null }>;
  abstract listAccounts(accessToken: string, realmId: string): Promise<ExternalAccountOption[]>;
  abstract createAccount(
    accessToken: string,
    realmId: string,
    input: CreateQuickBooksAccountInput,
  ): Promise<ExternalAccountOption>;
  abstract createJournalEntry(
    accessToken: string,
    realmId: string,
    input: QuickBooksJournalEntryInput,
    requestId?: string,
  ): Promise<QuickBooksJournalEntryResult>;
  abstract getJournalEntry(
    accessToken: string,
    realmId: string,
    id: string,
  ): Promise<QuickBooksJournalEntryResult | null>;
  abstract updateJournalEntry(
    accessToken: string,
    realmId: string,
    input: UpdateQuickBooksJournalEntryInput,
  ): Promise<QuickBooksJournalEntryResult>;
  abstract deleteJournalEntry(
    accessToken: string,
    realmId: string,
    id: string,
    syncToken: string,
  ): Promise<void>;
}

const QBO_MINOR_VERSION = '75';
const QBO_OAUTH_AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
const QBO_OAUTH_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const QBO_OAUTH_REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';

interface QboFaultBody {
  Fault?: {
    Error?: {
      code?: string;
      Message?: string;
      Detail?: string;
    }[];
  };
}

function buildQboJournalPayload(input: QuickBooksJournalEntryInput) {
  return {
    TxnDate: input.txnDate,
    DocNumber: input.docNumber,
    PrivateNote: input.privateNote,
    Line: input.lines.map((l, idx) => ({
      Id: String(idx + 1),
      Description: l.description,
      Amount: Number(l.amount),
      DetailType: 'JournalEntryLineDetail',
      JournalEntryLineDetail: {
        PostingType: l.postingType,
        AccountRef: { value: l.externalAccountId },
      },
    })),
  };
}

export class HttpQuickBooksClient extends QuickBooksClient {
  readonly mode = 'live' as const;
  private readonly apiBase: string;

  constructor(
    private readonly clientId: string | undefined,
    private readonly clientSecret: string | undefined,
    environment: 'sandbox' | 'production',
  ) {
    super();
    this.apiBase =
      environment === 'production'
        ? 'https://quickbooks.api.intuit.com'
        : 'https://sandbox-quickbooks.api.intuit.com';
  }

  isConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  private basicAuthHeader(): string {
    const raw = `${this.clientId ?? ''}:${this.clientSecret ?? ''}`;
    return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
  }

  buildAuthorizeUrl(params: { state: string; redirectUri: string }): string {
    const qs = new URLSearchParams({
      client_id: this.clientId ?? '',
      response_type: 'code',
      scope: 'com.intuit.quickbooks.accounting',
      redirect_uri: params.redirectUri,
      state: params.state,
    });
    return `${QBO_OAUTH_AUTHORIZE_URL}?${qs.toString()}`;
  }

  private async postToken(body: URLSearchParams): Promise<QuickBooksTokenResponse> {
    let res: Response;
    try {
      res = await fetch(QBO_OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: this.basicAuthHeader(),
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new QuickBooksTransientError(
        0,
        e instanceof Error ? e.message : 'QuickBooks token request failed',
      );
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errCode = typeof json.error === 'string' ? json.error : '';
      const desc =
        typeof json.error_description === 'string'
          ? json.error_description
          : errCode || `QuickBooks OAuth error (${res.status})`;
      if (errCode === 'invalid_grant') {
        throw new QuickBooksAuthError('invalid_grant', desc);
      }
      if (res.status === 401) {
        throw new QuickBooksAuthError('unauthorized', desc);
      }
      if (res.status === 429 || res.status >= 500) {
        throw new QuickBooksTransientError(
          res.status,
          desc,
          parseRetryAfterSeconds(res.headers.get('retry-after')),
        );
      }
      throw new QuickBooksApiError(res.status, desc, errCode || undefined);
    }

    return {
      accessToken: typeof json.access_token === 'string' ? json.access_token : '',
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : '',
      expiresInSeconds: Number(json.expires_in ?? 3600),
      refreshExpiresInSeconds: Number(json.x_refresh_token_expires_in ?? 8_726_400),
    };
  }

  async exchangeCode(params: {
    code: string;
    redirectUri: string;
  }): Promise<QuickBooksTokenResponse> {
    return this.postToken(
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: params.redirectUri,
      }),
    );
  }

  async refreshTokens(refreshToken: string): Promise<QuickBooksTokenResponse> {
    return this.postToken(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    );
  }

  async revokeToken(token: string): Promise<void> {
    const res = await fetch(QBO_OAUTH_REVOKE_URL, {
      method: 'POST',
      headers: {
        Authorization: this.basicAuthHeader(),
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new QuickBooksApiError(res.status, `QuickBooks revoke failed (${res.status})`);
    }
  }

  private async request<T>(
    accessToken: string,
    realmId: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${this.apiBase}/v3/company/${encodeURIComponent(realmId)}/${path}${sep}minorversion=${QBO_MINOR_VERSION}`;

    let res: Response;
    try {
      const init: RequestInit = {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(15_000),
      };
      if (method !== 'GET' && body !== undefined) {
        init.body = JSON.stringify(body);
      }
      res = await fetch(url, init);
    } catch (e) {
      throw new QuickBooksTransientError(
        0,
        e instanceof Error ? e.message : 'QuickBooks API request failed',
      );
    }

    const json = (await res.json().catch(() => ({}))) as QboFaultBody & T;
    if (!res.ok) {
      const firstErr = json.Fault?.Error?.[0];
      const qboCode = firstErr?.code;
      const msg = firstErr?.Detail || firstErr?.Message || `QuickBooks API error (${res.status})`;

      if (res.status === 401) {
        throw new QuickBooksAuthError('unauthorized', msg);
      }
      if (qboCode === '5010') {
        throw new QuickBooksStaleTokenError(msg);
      }
      if (qboCode === '610' || res.status === 404) {
        throw new QuickBooksNotFoundError(msg);
      }
      if (res.status === 429 || res.status >= 500) {
        throw new QuickBooksTransientError(
          res.status,
          msg,
          parseRetryAfterSeconds(res.headers.get('retry-after')),
        );
      }
      throw new QuickBooksApiError(res.status, msg, qboCode);
    }

    return json;
  }

  async getCompanyInfo(accessToken: string, realmId: string): Promise<{ companyName: string }> {
    const data = await this.request<{ CompanyInfo?: { CompanyName?: string } }>(
      accessToken,
      realmId,
      'GET',
      `companyinfo/${encodeURIComponent(realmId)}`,
    );
    return { companyName: data.CompanyInfo?.CompanyName?.trim() || `Company ${realmId}` };
  }

  async getPreferences(
    accessToken: string,
    realmId: string,
  ): Promise<{ homeCurrency: string | null }> {
    const data = await this.request<{
      Preferences?: { CurrencyPrefs?: { HomeCurrency?: { value?: string } } };
    }>(accessToken, realmId, 'GET', 'preferences');
    return {
      homeCurrency: data.Preferences?.CurrencyPrefs?.HomeCurrency?.value?.trim() || null,
    };
  }

  async listAccounts(accessToken: string, realmId: string): Promise<ExternalAccountOption[]> {
    const query = encodeURIComponent('select * from Account maxresults 1000');
    const data = await this.request<{
      QueryResponse?: {
        Account?: {
          Id: string;
          Name: string;
          AcctNum?: string;
          AccountType: string;
          Active?: boolean;
        }[];
      };
    }>(accessToken, realmId, 'GET', `query?query=${query}`);

    return (data.QueryResponse?.Account ?? []).map((a) => ({
      id: String(a.Id),
      name: String(a.Name),
      acctNum: a.AcctNum ? String(a.AcctNum) : null,
      accountType: String(a.AccountType),
      active: a.Active !== false,
    }));
  }

  async createAccount(
    accessToken: string,
    realmId: string,
    input: CreateQuickBooksAccountInput,
  ): Promise<ExternalAccountOption> {
    const data = await this.request<{
      Account: {
        Id: string;
        Name: string;
        AcctNum?: string;
        AccountType: string;
        Active?: boolean;
      };
    }>(accessToken, realmId, 'POST', 'account', {
      Name: input.name,
      AccountType: input.accountType,
    });

    const a = data.Account;
    return {
      id: String(a.Id),
      name: String(a.Name),
      acctNum: a.AcctNum ? String(a.AcctNum) : null,
      accountType: String(a.AccountType),
      active: a.Active !== false,
    };
  }

  async createJournalEntry(
    accessToken: string,
    realmId: string,
    input: QuickBooksJournalEntryInput,
    requestId?: string,
  ): Promise<QuickBooksJournalEntryResult> {
    const path = requestId
      ? `journalentry?requestid=${encodeURIComponent(requestId)}`
      : 'journalentry';
    const data = await this.request<{
      JournalEntry: { Id: string; SyncToken: string };
    }>(accessToken, realmId, 'POST', path, buildQboJournalPayload(input));
    return { id: String(data.JournalEntry.Id), syncToken: String(data.JournalEntry.SyncToken) };
  }

  async getJournalEntry(
    accessToken: string,
    realmId: string,
    id: string,
  ): Promise<QuickBooksJournalEntryResult | null> {
    try {
      const data = await this.request<{
        JournalEntry: { Id: string; SyncToken: string };
      }>(accessToken, realmId, 'GET', `journalentry/${encodeURIComponent(id)}`);
      return { id: String(data.JournalEntry.Id), syncToken: String(data.JournalEntry.SyncToken) };
    } catch (e) {
      if (e instanceof QuickBooksNotFoundError) return null;
      throw e;
    }
  }

  async updateJournalEntry(
    accessToken: string,
    realmId: string,
    input: UpdateQuickBooksJournalEntryInput,
  ): Promise<QuickBooksJournalEntryResult> {
    const data = await this.request<{
      JournalEntry: { Id: string; SyncToken: string };
    }>(accessToken, realmId, 'POST', 'journalentry', {
      ...buildQboJournalPayload(input),
      Id: input.id,
      SyncToken: input.syncToken,
      sparse: false,
    });
    return { id: String(data.JournalEntry.Id), syncToken: String(data.JournalEntry.SyncToken) };
  }

  async deleteJournalEntry(
    accessToken: string,
    realmId: string,
    id: string,
    syncToken: string,
  ): Promise<void> {
    await this.request(accessToken, realmId, 'POST', 'journalentry?operation=delete', {
      Id: id,
      SyncToken: syncToken,
    });
  }
}

interface SimCompany {
  realmId: string;
  companyName: string;
  homeCurrency: string;
  nextAccountId: number;
  nextEntryId: number;
  accounts: ExternalAccountOption[];
  entries: Map<string, { id: string; syncToken: number; input: QuickBooksJournalEntryInput }>;
  requestIds: Map<string, QuickBooksJournalEntryResult>;
}

/**
 * In-memory simulator for local dev and demos (QUICKBOOKS_MODE=simulated).
 * Its authorize URL redirects straight back to `${APP_URL}/app/accounting/quickbooks`.
 */
export class SimulatedQuickBooksClient extends QuickBooksClient {
  readonly mode = 'simulated' as const;
  private readonly companies = new Map<string, SimCompany>();

  constructor() {
    super();
    this.ensureCompany('sim-realm-1', 'Demo QuickBooks Company');
  }

  private ensureCompany(realmId: string, companyName = `Demo Company ${realmId}`): SimCompany {
    let co = this.companies.get(realmId);
    if (!co) {
      co = {
        realmId,
        companyName,
        homeCurrency: 'KES',
        nextAccountId: 100,
        nextEntryId: 1000,
        accounts: [
          {
            id: '1',
            name: 'Accounts Receivable (A/R)',
            acctNum: null,
            accountType: 'Accounts Receivable',
            active: true,
          },
          { id: '2', name: 'M-Pesa', acctNum: '1010', accountType: 'Bank', active: true },
          { id: '3', name: 'Bank', acctNum: '1020', accountType: 'Bank', active: true },
          {
            id: '4',
            name: 'Rent receivable',
            acctNum: '1100',
            accountType: 'Other Current Asset',
            active: true,
          },
          { id: '5', name: 'Rental income', acctNum: '4000', accountType: 'Income', active: true },
        ],
        entries: new Map(),
        requestIds: new Map(),
      };
      this.companies.set(realmId, co);
    }
    return co;
  }

  isConfigured(): boolean {
    return true;
  }

  buildAuthorizeUrl(params: { state: string; redirectUri: string }): string {
    const code = `sim-${randomBytes(8).toString('hex')}`;
    const qs = new URLSearchParams({
      code,
      state: params.state,
      realmId: 'sim-realm-1',
    });
    return `${params.redirectUri}?${qs.toString()}`;
  }

  async exchangeCode(): Promise<QuickBooksTokenResponse> {
    return {
      accessToken: `sim-access-${randomBytes(8).toString('hex')}`,
      refreshToken: `sim-refresh-${randomBytes(8).toString('hex')}`,
      expiresInSeconds: 3600,
      refreshExpiresInSeconds: 8_726_400,
    };
  }

  async refreshTokens(): Promise<QuickBooksTokenResponse> {
    return {
      accessToken: `sim-access-${randomBytes(8).toString('hex')}`,
      refreshToken: `sim-refresh-${randomBytes(8).toString('hex')}`,
      expiresInSeconds: 3600,
      refreshExpiresInSeconds: 8_726_400,
    };
  }

  async revokeToken(): Promise<void> {
    // no-op
  }

  async getCompanyInfo(_accessToken: string, realmId: string): Promise<{ companyName: string }> {
    return { companyName: this.ensureCompany(realmId).companyName };
  }

  async getPreferences(
    _accessToken: string,
    realmId: string,
  ): Promise<{ homeCurrency: string | null }> {
    return { homeCurrency: this.ensureCompany(realmId).homeCurrency };
  }

  async listAccounts(_accessToken: string, realmId: string): Promise<ExternalAccountOption[]> {
    return [...this.ensureCompany(realmId).accounts];
  }

  async createAccount(
    _accessToken: string,
    realmId: string,
    input: CreateQuickBooksAccountInput,
  ): Promise<ExternalAccountOption> {
    const co = this.ensureCompany(realmId);
    const dup = co.accounts.find(
      (a) => a.name.trim().toLowerCase() === input.name.trim().toLowerCase(),
    );
    if (dup) {
      throw new QuickBooksApiError(400, `Duplicate Name Exists Error: ${input.name}`, '6240');
    }
    const created: ExternalAccountOption = {
      id: String(co.nextAccountId++),
      name: input.name,
      acctNum: null,
      accountType: input.accountType,
      active: true,
    };
    co.accounts.push(created);
    return created;
  }

  async createJournalEntry(
    _accessToken: string,
    realmId: string,
    input: QuickBooksJournalEntryInput,
    requestId?: string,
  ): Promise<QuickBooksJournalEntryResult> {
    const co = this.ensureCompany(realmId);
    if (requestId) {
      const prior = co.requestIds.get(requestId);
      if (prior) return prior;
    }
    const id = String(co.nextEntryId++);
    co.entries.set(id, { id, syncToken: 0, input });
    const result = { id, syncToken: '0' };
    if (requestId) co.requestIds.set(requestId, result);
    return result;
  }

  async getJournalEntry(
    _accessToken: string,
    realmId: string,
    id: string,
  ): Promise<QuickBooksJournalEntryResult | null> {
    const found = this.ensureCompany(realmId).entries.get(id);
    if (!found) return null;
    return { id: found.id, syncToken: String(found.syncToken) };
  }

  async updateJournalEntry(
    _accessToken: string,
    realmId: string,
    input: UpdateQuickBooksJournalEntryInput,
  ): Promise<QuickBooksJournalEntryResult> {
    const co = this.ensureCompany(realmId);
    const existing = co.entries.get(input.id);
    if (!existing) throw new QuickBooksNotFoundError();
    if (String(existing.syncToken) !== input.syncToken) throw new QuickBooksStaleTokenError();
    existing.syncToken += 1;
    existing.input = input;
    return { id: existing.id, syncToken: String(existing.syncToken) };
  }

  async deleteJournalEntry(
    _accessToken: string,
    realmId: string,
    id: string,
    syncToken: string,
  ): Promise<void> {
    const co = this.ensureCompany(realmId);
    const existing = co.entries.get(id);
    if (!existing) throw new QuickBooksNotFoundError();
    if (String(existing.syncToken) !== syncToken) throw new QuickBooksStaleTokenError();
    co.entries.delete(id);
  }
}

import { randomBytes } from 'node:crypto';
import { parseRetryAfterSeconds } from './ledger-sync.js';
import type { XeroConnectionInfo, XeroManualJournalBody, XeroRawAccount } from './xero.js';

export interface XeroTokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

export class XeroAuthError extends Error {
  constructor(
    public readonly kind: 'invalid_grant' | 'unauthorized' | 'forbidden',
    message: string,
  ) {
    super(message);
    this.name = 'XeroAuthError';
  }
}

export class XeroNotFoundError extends Error {
  constructor(message = 'Xero object not found') {
    super(message);
    this.name = 'XeroNotFoundError';
  }
}

export class XeroTransientError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'XeroTransientError';
  }
}

export class XeroApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'XeroApiError';
  }
}

/**
 * Abstract Xero client (DI token).
 * Real traffic uses HttpXeroClient; dev/demo uses SimulatedXeroClient;
 * e2e tests override this provider with a fake.
 */
export abstract class XeroClient {
  abstract readonly mode: 'live' | 'simulated';
  abstract isConfigured(): boolean;
  abstract buildAuthorizeUrl(params: { state: string; redirectUri: string }): string;
  abstract exchangeCode(params: { code: string; redirectUri: string }): Promise<XeroTokenResponse>;
  abstract refreshTokens(refreshToken: string): Promise<XeroTokenResponse>;
  abstract revokeToken(refreshToken: string): Promise<void>;
  abstract listConnections(accessToken: string): Promise<XeroConnectionInfo[]>;
  abstract deleteConnection(accessToken: string, connectionId: string): Promise<void>;
  abstract getOrganisation(
    accessToken: string,
    tenantId: string,
  ): Promise<{ name: string; baseCurrency: string | null }>;
  abstract listAccounts(accessToken: string, tenantId: string): Promise<XeroRawAccount[]>;
  abstract createAccount(
    accessToken: string,
    tenantId: string,
    input: { code: string; name: string; type: string },
  ): Promise<XeroRawAccount>;
  abstract createManualJournal(
    accessToken: string,
    tenantId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }>;
  abstract getManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
  ): Promise<{ manualJournalId: string; status: string } | null>;
  abstract updateManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }>;
  abstract voidManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
    idempotencyKey: string,
  ): Promise<void>;
}

const XERO_AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize';
const XERO_TOKEN_URL = 'https://identity.xero.com/connect/token';
const XERO_REVOKE_URL = 'https://identity.xero.com/connect/revocation';
const XERO_CONNECTIONS_URL = 'https://api.xero.com/connections';
const XERO_API_BASE = 'https://api.xero.com/api.xro/2.0';
const XERO_SCOPES = 'offline_access accounting.manualjournals accounting.settings';

interface XeroErrorPayload {
  Message?: string;
  Detail?: string;
  Title?: string;
  ValidationErrors?: { Message?: string }[];
  Elements?: { ValidationErrors?: { Message?: string }[] }[];
}

function extractXeroErrorMessage(json: XeroErrorPayload, status: number): string {
  const fromElements = json.Elements?.[0]?.ValidationErrors?.[0]?.Message;
  if (fromElements) return fromElements;
  const fromTop = json.ValidationErrors?.[0]?.Message;
  if (fromTop) return fromTop;
  if (json.Detail) return json.Detail;
  if (json.Message) return json.Message;
  if (json.Title) return json.Title;
  return `Xero API error (${status})`;
}

export class HttpXeroClient extends XeroClient {
  readonly mode = 'live' as const;

  constructor(
    private readonly clientId: string | undefined,
    private readonly clientSecret: string | undefined,
  ) {
    super();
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
      response_type: 'code',
      client_id: this.clientId ?? '',
      redirect_uri: params.redirectUri,
      state: params.state,
      scope: XERO_SCOPES,
    });
    return `${XERO_AUTHORIZE_URL}?${qs.toString()}`;
  }

  private async postToken(body: URLSearchParams): Promise<XeroTokenResponse> {
    let res: Response;
    try {
      res = await fetch(XERO_TOKEN_URL, {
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
      throw new XeroTransientError(0, e instanceof Error ? e.message : 'Xero token request failed');
    }

    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errCode = typeof json.error === 'string' ? json.error : '';
      const desc =
        typeof json.error_description === 'string'
          ? json.error_description
          : errCode || `Xero OAuth error (${res.status})`;
      if (errCode === 'invalid_grant') {
        throw new XeroAuthError('invalid_grant', desc);
      }
      if (res.status === 401) {
        throw new XeroAuthError('unauthorized', desc);
      }
      if (res.status === 429 || res.status >= 500) {
        throw new XeroTransientError(
          res.status,
          desc,
          parseRetryAfterSeconds(res.headers.get('retry-after')),
        );
      }
      throw new XeroApiError(res.status, desc);
    }

    return {
      accessToken: typeof json.access_token === 'string' ? json.access_token : '',
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : '',
      expiresInSeconds: Number(json.expires_in ?? 1800),
    };
  }

  async exchangeCode(params: { code: string; redirectUri: string }): Promise<XeroTokenResponse> {
    return this.postToken(
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: params.redirectUri,
      }),
    );
  }

  async refreshTokens(refreshToken: string): Promise<XeroTokenResponse> {
    return this.postToken(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    );
  }

  async revokeToken(refreshToken: string): Promise<void> {
    const res = await fetch(XERO_REVOKE_URL, {
      method: 'POST',
      headers: {
        Authorization: this.basicAuthHeader(),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ token: refreshToken }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new XeroApiError(res.status, `Xero revoke failed (${res.status})`);
    }
  }

  async listConnections(accessToken: string): Promise<XeroConnectionInfo[]> {
    let res: Response;
    try {
      res = await fetch(XERO_CONNECTIONS_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new XeroTransientError(0, e instanceof Error ? e.message : 'Xero connections failed');
    }

    if (!res.ok) {
      if (res.status === 401) throw new XeroAuthError('unauthorized', 'Xero token unauthorized');
      if (res.status === 403)
        throw new XeroAuthError('forbidden', 'Xero refused access. Connect again.');
      if (res.status === 429 || res.status >= 500) {
        throw new XeroTransientError(
          res.status,
          `Xero connections error (${res.status})`,
          parseRetryAfterSeconds(res.headers.get('retry-after')),
        );
      }
      throw new XeroApiError(res.status, `Xero connections error (${res.status})`);
    }

    const rows = (await res.json()) as {
      id: string;
      authEventId: string;
      tenantId: string;
      tenantName?: string | null;
    }[];
    return rows.map((r) => ({
      id: String(r.id),
      authEventId: String(r.authEventId),
      tenantId: String(r.tenantId),
      tenantName: r.tenantName ? String(r.tenantName) : null,
    }));
  }

  async deleteConnection(accessToken: string, connectionId: string): Promise<void> {
    const res = await fetch(`${XERO_CONNECTIONS_URL}/${encodeURIComponent(connectionId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 404) {
      throw new XeroApiError(res.status, `Xero delete connection failed (${res.status})`);
    }
  }

  private async request<T>(
    accessToken: string,
    tenantId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const url = `${XERO_API_BASE}/${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'xero-tenant-id': tenantId,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res: Response;
    try {
      const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.timeout(15_000),
      };
      if (method !== 'GET' && body !== undefined) {
        init.body = JSON.stringify(body);
      }
      res = await fetch(url, init);
    } catch (e) {
      throw new XeroTransientError(0, e instanceof Error ? e.message : 'Xero API request failed');
    }

    const json = (await res.json().catch(() => ({}))) as XeroErrorPayload & T;
    if (!res.ok) {
      const msg = extractXeroErrorMessage(json, res.status);
      if (res.status === 401) throw new XeroAuthError('unauthorized', msg);
      if (res.status === 403)
        throw new XeroAuthError('forbidden', 'Xero refused access. Connect again.');
      if (res.status === 404) throw new XeroNotFoundError(msg);
      if (res.status === 429 || res.status >= 500) {
        throw new XeroTransientError(
          res.status,
          msg,
          parseRetryAfterSeconds(res.headers.get('retry-after')),
        );
      }
      throw new XeroApiError(res.status, msg);
    }

    return json;
  }

  async getOrganisation(
    accessToken: string,
    tenantId: string,
  ): Promise<{ name: string; baseCurrency: string | null }> {
    const data = await this.request<{
      Organisations?: { Name?: string; BaseCurrency?: string }[];
    }>(accessToken, tenantId, 'GET', 'Organisation');
    const org = data.Organisations?.[0];
    return {
      name: org?.Name?.trim() || `Xero Organisation ${tenantId}`,
      baseCurrency: org?.BaseCurrency?.trim() || null,
    };
  }

  async listAccounts(accessToken: string, tenantId: string): Promise<XeroRawAccount[]> {
    const data = await this.request<{
      Accounts?: {
        AccountID: string;
        Code?: string;
        Name: string;
        Type: string;
        Status: string;
        SystemAccount?: string;
      }[];
    }>(accessToken, tenantId, 'GET', 'Accounts');
    return (data.Accounts ?? []).map((a) => ({
      accountId: String(a.AccountID),
      code: a.Code ? String(a.Code) : null,
      name: String(a.Name),
      type: String(a.Type),
      status: String(a.Status),
      systemAccount: a.SystemAccount ? String(a.SystemAccount) : null,
    }));
  }

  async createAccount(
    accessToken: string,
    tenantId: string,
    input: { code: string; name: string; type: string },
  ): Promise<XeroRawAccount> {
    const data = await this.request<{
      Accounts?: {
        AccountID: string;
        Code?: string;
        Name: string;
        Type: string;
        Status: string;
        SystemAccount?: string;
      }[];
    }>(accessToken, tenantId, 'PUT', 'Accounts', {
      Code: input.code,
      Name: input.name,
      Type: input.type,
    });
    const a = data.Accounts?.[0];
    if (!a) throw new XeroApiError(500, 'Xero did not return the created account.');
    return {
      accountId: String(a.AccountID),
      code: a.Code ? String(a.Code) : null,
      name: String(a.Name),
      type: String(a.Type),
      status: String(a.Status),
      systemAccount: a.SystemAccount ? String(a.SystemAccount) : null,
    };
  }

  async createManualJournal(
    accessToken: string,
    tenantId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }> {
    const data = await this.request<{
      ManualJournals?: { ManualJournalID: string }[];
    }>(accessToken, tenantId, 'PUT', 'ManualJournals', { ManualJournals: [body] }, idempotencyKey);
    const id = data.ManualJournals?.[0]?.ManualJournalID;
    if (!id) throw new XeroApiError(500, 'Xero did not return a ManualJournalID.');
    return { manualJournalId: String(id) };
  }

  async getManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
  ): Promise<{ manualJournalId: string; status: string } | null> {
    try {
      const data = await this.request<{
        ManualJournals?: { ManualJournalID: string; Status: string }[];
      }>(accessToken, tenantId, 'GET', `ManualJournals/${encodeURIComponent(manualJournalId)}`);
      const j = data.ManualJournals?.[0];
      if (!j) return null;
      return { manualJournalId: String(j.ManualJournalID), status: String(j.Status) };
    } catch (err) {
      if (err instanceof XeroNotFoundError) return null;
      throw err;
    }
  }

  async updateManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }> {
    const data = await this.request<{
      ManualJournals?: { ManualJournalID: string }[];
    }>(
      accessToken,
      tenantId,
      'POST',
      `ManualJournals/${encodeURIComponent(manualJournalId)}`,
      { ManualJournals: [{ ...body, ManualJournalID: manualJournalId }] },
      idempotencyKey,
    );
    const id = data.ManualJournals?.[0]?.ManualJournalID ?? manualJournalId;
    return { manualJournalId: String(id) };
  }

  async voidManualJournal(
    accessToken: string,
    tenantId: string,
    manualJournalId: string,
    idempotencyKey: string,
  ): Promise<void> {
    await this.request(
      accessToken,
      tenantId,
      'POST',
      `ManualJournals/${encodeURIComponent(manualJournalId)}`,
      { ManualJournals: [{ ManualJournalID: manualJournalId, Status: 'VOIDED' }] },
      idempotencyKey,
    );
  }
}

interface SimXeroTenant {
  tenantId: string;
  name: string;
  baseCurrency: string;
  nextAccountId: number;
  nextJournalId: number;
  accounts: XeroRawAccount[];
  journals: Map<string, { id: string; status: string; body: XeroManualJournalBody }>;
  idempotency: Map<string, string>;
}

function makeFakeJwt(authEventId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ authentication_event_id: authEventId })).toString(
    'base64url',
  );
  return `${header}.${payload}.simsig`;
}

/**
 * In-memory simulator for local dev and demos (XERO_MODE=simulated).
 * Its authorize URL redirects straight back to `${APP_URL}/app/accounting/xero`.
 */
export class SimulatedXeroClient extends XeroClient {
  readonly mode = 'simulated' as const;
  private readonly tenants = new Map<string, SimXeroTenant>();
  private readonly connections: XeroConnectionInfo[] = [];

  constructor() {
    super();
    this.ensureTenant('sim-xero-tenant-1', 'Demo Xero Company');
  }

  private ensureTenant(tenantId: string, name = `Demo Xero ${tenantId}`): SimXeroTenant {
    let t = this.tenants.get(tenantId);
    if (!t) {
      t = {
        tenantId,
        name,
        baseCurrency: 'KES',
        nextAccountId: 100,
        nextJournalId: 1000,
        accounts: [
          {
            accountId: 'x-bank',
            code: '090',
            name: 'Business Bank Account',
            type: 'BANK',
            status: 'ACTIVE',
            systemAccount: null,
          },
          {
            accountId: 'x-ar',
            code: '610',
            name: 'Accounts Receivable',
            type: 'CURRENT',
            status: 'ACTIVE',
            systemAccount: 'DEBTORS',
          },
          {
            accountId: 'x-mpesa',
            code: '1010',
            name: 'M-Pesa Clearing',
            type: 'CURRENT',
            status: 'ACTIVE',
            systemAccount: null,
          },
          {
            accountId: 'x-rec',
            code: '1100',
            name: 'Tenant receivables',
            type: 'CURRENT',
            status: 'ACTIVE',
            systemAccount: null,
          },
          {
            accountId: 'x-rent',
            code: '4000',
            name: 'Rent income',
            type: 'REVENUE',
            status: 'ACTIVE',
            systemAccount: null,
          },
        ],
        journals: new Map(),
        idempotency: new Map(),
      };
      this.tenants.set(tenantId, t);
    }
    return t;
  }

  isConfigured(): boolean {
    return true;
  }

  buildAuthorizeUrl(params: { state: string; redirectUri: string }): string {
    const code = `sim-xero-${randomBytes(8).toString('hex')}`;
    const qs = new URLSearchParams({
      code,
      state: params.state,
    });
    return `${params.redirectUri}?${qs.toString()}`;
  }

  async exchangeCode(): Promise<XeroTokenResponse> {
    const authEventId = `sim-evt-${randomBytes(6).toString('hex')}`;
    this.connections.push({
      id: `sim-conn-${randomBytes(6).toString('hex')}`,
      authEventId,
      tenantId: 'sim-xero-tenant-1',
      tenantName: 'Demo Xero Company',
    });
    return {
      accessToken: makeFakeJwt(authEventId),
      refreshToken: `sim-xero-refresh-${randomBytes(8).toString('hex')}`,
      expiresInSeconds: 1800,
    };
  }

  async refreshTokens(): Promise<XeroTokenResponse> {
    return {
      accessToken: makeFakeJwt(`sim-evt-${randomBytes(6).toString('hex')}`),
      refreshToken: `sim-xero-refresh-${randomBytes(8).toString('hex')}`,
      expiresInSeconds: 1800,
    };
  }

  async revokeToken(): Promise<void> {
    // no-op
  }

  async listConnections(): Promise<XeroConnectionInfo[]> {
    return [...this.connections];
  }

  async deleteConnection(_accessToken: string, connectionId: string): Promise<void> {
    const idx = this.connections.findIndex((c) => c.id === connectionId);
    if (idx >= 0) this.connections.splice(idx, 1);
  }

  async getOrganisation(
    _accessToken: string,
    tenantId: string,
  ): Promise<{ name: string; baseCurrency: string | null }> {
    const t = this.ensureTenant(tenantId);
    return { name: t.name, baseCurrency: t.baseCurrency };
  }

  async listAccounts(_accessToken: string, tenantId: string): Promise<XeroRawAccount[]> {
    return [...this.ensureTenant(tenantId).accounts];
  }

  async createAccount(
    _accessToken: string,
    tenantId: string,
    input: { code: string; name: string; type: string },
  ): Promise<XeroRawAccount> {
    const t = this.ensureTenant(tenantId);
    if (t.accounts.some((a) => a.code === input.code)) {
      throw new XeroApiError(400, `Account code ${input.code} already exists.`);
    }
    const created: XeroRawAccount = {
      accountId: `x-acc-${t.nextAccountId++}`,
      code: input.code,
      name: input.name,
      type: input.type,
      status: 'ACTIVE',
      systemAccount: null,
    };
    t.accounts.push(created);
    return created;
  }

  async createManualJournal(
    _accessToken: string,
    tenantId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }> {
    const t = this.ensureTenant(tenantId);
    const existingId = t.idempotency.get(idempotencyKey);
    if (existingId) return { manualJournalId: existingId };
    const id = `mj-${t.nextJournalId++}`;
    t.journals.set(id, { id, status: 'POSTED', body });
    t.idempotency.set(idempotencyKey, id);
    return { manualJournalId: id };
  }

  async getManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
  ): Promise<{ manualJournalId: string; status: string } | null> {
    const j = this.ensureTenant(tenantId).journals.get(manualJournalId);
    if (!j) return null;
    return { manualJournalId: j.id, status: j.status };
  }

  async updateManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
    body: XeroManualJournalBody,
  ): Promise<{ manualJournalId: string }> {
    const j = this.ensureTenant(tenantId).journals.get(manualJournalId);
    if (!j) throw new XeroNotFoundError();
    if (j.status !== 'POSTED') {
      throw new XeroApiError(400, `Manual journal is ${j.status} and cannot be modified.`);
    }
    j.body = body;
    return { manualJournalId: j.id };
  }

  async voidManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
  ): Promise<void> {
    const j = this.ensureTenant(tenantId).journals.get(manualJournalId);
    if (!j) throw new XeroNotFoundError();
    j.status = 'VOIDED';
  }
}

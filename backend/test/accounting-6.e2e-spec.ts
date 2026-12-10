import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { prevMonthPeriod } from '../src/modules/accounting/period-lock.js';
import { addMonthsToPeriod } from '../src/modules/accounting/ledger-sync.js';
import { LedgerSyncService } from '../src/modules/accounting/ledger-sync.service.js';
import {
  QuickBooksClient,
  SimulatedQuickBooksClient,
  type QuickBooksJournalEntryInput,
  type QuickBooksJournalEntryResult,
} from '../src/modules/accounting/quickbooks.client.js';
import type {
  XeroConnectionInfo,
  XeroManualJournalBody,
  XeroRawAccount,
} from '../src/modules/accounting/xero.js';
import {
  XeroApiError,
  XeroAuthError,
  XeroClient,
  XeroNotFoundError,
  XeroTransientError,
  type XeroTokenResponse,
} from '../src/modules/accounting/xero.client.js';
import {
  acceptInvite,
  auth,
  createPlatformAdmin,
  createTestApp,
  login,
  onboardOrg,
  resetDb,
  stepUp,
  type Session,
  type TestApp,
} from './helpers.js';

const KES = (n: number) => n * 100;

function fakeJwt(authEventId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ authentication_event_id: authEventId })).toString(
    'base64url',
  );
  return `${header}.${payload}.fakesig`;
}

interface FakeXeroOrg {
  tenantId: string;
  name: string;
  baseCurrency: string;
  nextAccountId: number;
  nextJournalId: number;
  accounts: XeroRawAccount[];
  journals: Map<string, { id: string; status: string; body: XeroManualJournalBody }>;
  idempotency: Map<string, string>;
}

class FakeXeroClient extends XeroClient {
  readonly mode = 'simulated' as const;
  configured = true;
  orgs = new Map<string, FakeXeroOrg>();
  connections: XeroConnectionInfo[] = [];
  calls: { method: string; args: unknown[] }[] = [];
  revokedTokens: string[] = [];
  deletedConnections: string[] = [];
  tokenSeq = 1;
  nextExchangeScenario: 'kes' | 'usd' | 'multi' | 'none' = 'kes';
  failUpdateWith400 = false;
  failVoidWith400 = false;
  failNextCallWith403 = false;
  failNextCreateWith429RetryAfter: number | null = null;

  reset() {
    this.configured = true;
    this.orgs.clear();
    this.connections = [];
    this.calls = [];
    this.revokedTokens = [];
    this.deletedConnections = [];
    this.tokenSeq = 1;
    this.nextExchangeScenario = 'kes';
    this.failUpdateWith400 = false;
    this.failVoidWith400 = false;
    this.failNextCallWith403 = false;
    this.failNextCreateWith429RetryAfter = null;

    this.addOrg('xero-kes-1', 'KodiHQ Xero Ltd', 'KES', [
      {
        accountId: 'x-bank',
        code: '090',
        name: 'Business Bank',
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
      // Matches by Code (1010)
      {
        accountId: 'x-mpesa',
        code: '1010',
        name: 'Mobile Money Clearing',
        type: 'CURRENT',
        status: 'ACTIVE',
        systemAccount: null,
      },
      // Matches by Code (1100)
      {
        accountId: 'x-rec',
        code: '1100',
        name: 'Tenant Debtors',
        type: 'CURRENT',
        status: 'ACTIVE',
        systemAccount: null,
      },
      // Matches by Name (case/spaces)
      {
        accountId: 'x-rent',
        code: '400',
        name: '  rent income ',
        type: 'REVENUE',
        status: 'ACTIVE',
        systemAccount: null,
      },
      // Matches by Code (5000) — used for archive test & expense test
      {
        accountId: 'x-repairs',
        code: '5000',
        name: 'Repairs Clearing',
        type: 'EXPENSE',
        status: 'ACTIVE',
        systemAccount: null,
      },
      // Matches by Code (1020) — usable clearing account for expenses
      {
        accountId: 'x-bank-clr',
        code: '1020',
        name: 'Bank Clearing',
        type: 'CURRENT',
        status: 'ACTIVE',
        systemAccount: null,
      },
      // Code clash for Create missing test (5100 already taken by an archived account!)
      {
        accountId: 'x-clash-5100',
        code: '5100',
        name: 'Old Utilities',
        type: 'EXPENSE',
        status: 'ARCHIVED',
        systemAccount: null,
      },
    ]);
    this.addOrg('xero-kes-2', 'Second Xero Org', 'KES', []);
    this.addOrg('xero-usd', 'USD Xero Org', 'USD', []);
  }

  addOrg(tenantId: string, name: string, baseCurrency: string, accounts: XeroRawAccount[]) {
    this.orgs.set(tenantId, {
      tenantId,
      name,
      baseCurrency,
      nextAccountId: 500,
      nextJournalId: 3000,
      accounts: [...accounts],
      journals: new Map(),
      idempotency: new Map(),
    });
  }

  private org(tenantId: string): FakeXeroOrg {
    const o = this.orgs.get(tenantId);
    if (!o) throw new XeroNotFoundError(`Unknown Xero tenant ${tenantId}`);
    return o;
  }

  private maybeFail403() {
    if (this.failNextCallWith403) {
      this.failNextCallWith403 = false;
      throw new XeroAuthError('forbidden', 'Xero refused access. Connect again.');
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  buildAuthorizeUrl(params: { state: string; redirectUri: string }): string {
    this.calls.push({ method: 'buildAuthorizeUrl', args: [params] });
    return `https://login.xero.com/identity/connect/authorize?state=${encodeURIComponent(params.state)}&redirect_uri=${encodeURIComponent(params.redirectUri)}`;
  }

  async exchangeCode(params: { code: string; redirectUri: string }): Promise<XeroTokenResponse> {
    this.calls.push({ method: 'exchangeCode', args: [params] });
    const n = this.tokenSeq++;
    const authEventId = `evt-${n}`;

    if (this.nextExchangeScenario === 'kes') {
      this.connections.push({
        id: `xc-${n}`,
        authEventId,
        tenantId: 'xero-kes-1',
        tenantName: 'KodiHQ Xero Ltd',
      });
    } else if (this.nextExchangeScenario === 'usd') {
      this.connections.push({
        id: `xc-${n}`,
        authEventId,
        tenantId: 'xero-usd',
        tenantName: 'USD Xero Org',
      });
    } else if (this.nextExchangeScenario === 'multi') {
      this.connections.push(
        { id: `xc-${n}-a`, authEventId, tenantId: 'xero-kes-1', tenantName: 'KodiHQ Xero Ltd' },
        { id: `xc-${n}-b`, authEventId, tenantId: 'xero-kes-2', tenantName: 'Second Xero Org' },
      );
    }

    return {
      accessToken: fakeJwt(authEventId),
      refreshToken: `xero-secret-refresh-${n}`,
      expiresInSeconds: 1800,
    };
  }

  async refreshTokens(refreshToken: string): Promise<XeroTokenResponse> {
    this.calls.push({ method: 'refreshTokens', args: [refreshToken] });
    const n = this.tokenSeq++;
    return {
      accessToken: fakeJwt(`evt-${n}`),
      refreshToken: `xero-secret-refresh-${n}`,
      expiresInSeconds: 1800,
    };
  }

  async revokeToken(refreshToken: string): Promise<void> {
    this.calls.push({ method: 'revokeToken', args: [refreshToken] });
    this.revokedTokens.push(refreshToken);
  }

  async listConnections(): Promise<XeroConnectionInfo[]> {
    this.calls.push({ method: 'listConnections', args: [] });
    return [...this.connections];
  }

  async deleteConnection(_accessToken: string, connectionId: string): Promise<void> {
    this.calls.push({ method: 'deleteConnection', args: [connectionId] });
    this.deletedConnections.push(connectionId);
    this.connections = this.connections.filter((c) => c.id !== connectionId);
  }

  async getOrganisation(
    _accessToken: string,
    tenantId: string,
  ): Promise<{ name: string; baseCurrency: string | null }> {
    this.maybeFail403();
    this.calls.push({ method: 'getOrganisation', args: [tenantId] });
    const o = this.org(tenantId);
    return { name: o.name, baseCurrency: o.baseCurrency };
  }

  async listAccounts(_accessToken: string, tenantId: string): Promise<XeroRawAccount[]> {
    this.maybeFail403();
    this.calls.push({ method: 'listAccounts', args: [tenantId] });
    return [...this.org(tenantId).accounts];
  }

  async createAccount(
    _accessToken: string,
    tenantId: string,
    input: { code: string; name: string; type: string },
  ): Promise<XeroRawAccount> {
    this.maybeFail403();
    this.calls.push({ method: 'createAccount', args: [tenantId, input] });
    const o = this.org(tenantId);
    if (o.accounts.some((a) => a.code === input.code)) {
      throw new XeroApiError(400, `Account code '${input.code}' is already in use.`);
    }
    const created: XeroRawAccount = {
      accountId: `x-new-${o.nextAccountId++}`,
      code: input.code,
      name: input.name,
      type: input.type,
      status: 'ACTIVE',
      systemAccount: null,
    };
    o.accounts.push(created);
    return created;
  }

  async createManualJournal(
    _accessToken: string,
    tenantId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }> {
    this.maybeFail403();
    this.calls.push({ method: 'createManualJournal', args: [tenantId, body, idempotencyKey] });
    if (this.failNextCreateWith429RetryAfter !== null) {
      const secs = this.failNextCreateWith429RetryAfter;
      this.failNextCreateWith429RetryAfter = null;
      throw new XeroTransientError(429, 'Xero rate limit exceeded', secs);
    }
    const o = this.org(tenantId);
    const prior = o.idempotency.get(idempotencyKey);
    if (prior) return { manualJournalId: prior };
    const id = `mj-${o.nextJournalId++}`;
    o.journals.set(id, { id, status: 'POSTED', body });
    o.idempotency.set(idempotencyKey, id);
    return { manualJournalId: id };
  }

  async getManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
  ): Promise<{ manualJournalId: string; status: string } | null> {
    this.maybeFail403();
    this.calls.push({ method: 'getManualJournal', args: [tenantId, manualJournalId] });
    const j = this.org(tenantId).journals.get(manualJournalId);
    if (!j) return null;
    return { manualJournalId: j.id, status: j.status };
  }

  async updateManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
    body: XeroManualJournalBody,
    idempotencyKey: string,
  ): Promise<{ manualJournalId: string }> {
    this.maybeFail403();
    this.calls.push({
      method: 'updateManualJournal',
      args: [tenantId, manualJournalId, body, idempotencyKey],
    });
    if (this.failUpdateWith400) {
      this.failUpdateWith400 = false;
      throw new XeroApiError(400, 'Manual journal cannot be edited in its current state');
    }
    const j = this.org(tenantId).journals.get(manualJournalId);
    if (!j) throw new XeroNotFoundError();
    if (j.status !== 'POSTED') {
      throw new XeroApiError(400, `Manual journal is ${j.status}`);
    }
    j.body = body;
    return { manualJournalId: j.id };
  }

  async voidManualJournal(
    _accessToken: string,
    tenantId: string,
    manualJournalId: string,
    idempotencyKey: string,
  ): Promise<void> {
    this.maybeFail403();
    this.calls.push({
      method: 'voidManualJournal',
      args: [tenantId, manualJournalId, idempotencyKey],
    });
    if (this.failVoidWith400) {
      this.failVoidWith400 = false;
      throw new XeroApiError(400, 'Journal date is before the lock date');
    }
    const j = this.org(tenantId).journals.get(manualJournalId);
    if (!j) throw new XeroNotFoundError();
    if (j.status === 'VOIDED') {
      throw new XeroApiError(400, 'Manual journal is already VOIDED');
    }
    j.status = 'VOIDED';
  }
}

class RecordingQuickBooksClient extends SimulatedQuickBooksClient {
  configured = true;
  createCalls: { requestId?: string; input: QuickBooksJournalEntryInput }[] = [];

  override isConfigured(): boolean {
    return this.configured;
  }

  override async createJournalEntry(
    accessToken: string,
    realmId: string,
    input: QuickBooksJournalEntryInput,
    requestId?: string,
  ): Promise<QuickBooksJournalEntryResult> {
    this.createCalls.push({ requestId, input });
    return super.createJournalEntry(accessToken, realmId, input, requestId);
  }
}

describe('Phase 24, slice 6 — Xero sync & provider-neutral ledger (e2e)', () => {
  const fakeXero = new FakeXeroClient();
  const fakeQbo = new RecordingQuickBooksClient();
  let t: TestApp;
  let pa: Session;
  let admin: Session;
  let adminOrgId: string;
  const ADMIN_PHONE = '+254727600001';
  let syncService: LedgerSyncService;

  const TODAY = todayInNairobi();
  const CUR_PERIOD = periodOf(TODAY);
  const LAST_PERIOD = prevMonthPeriod(CUR_PERIOD);
  const PREV_PERIOD = prevMonthPeriod(LAST_PERIOD);
  const LAST_DAY_1 = `${LAST_PERIOD}-05`;
  const LAST_DAY_2 = `${LAST_PERIOD}-10`;

  const req =
    (method: 'post' | 'put' | 'patch') =>
    async (
      s: Session,
      path: string,
      body: object = {},
      status = 200,
      headers: Record<string, string> = {},
    ) => {
      const res = await t.http()[method](`/api/v1${path}`).set(auth(s)).set(headers).send(body);
      if (res.status !== status) {
        throw new Error(
          `${method.toUpperCase()} ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    };

  const get = async (s: Session, path: string, status = 200) => {
    const res = await t.http().get(`/api/v1${path}`).set(auth(s));
    if (res.status !== status) {
      throw new Error(
        `GET ${path} expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
    }
    return res.body;
  };

  const post = req('post');
  const put = req('put');
  const patch = req('patch');

  function extractState(url: string): string {
    const u = new URL(url);
    const state = u.searchParams.get('state');
    if (!state) throw new Error(`Missing state in ${url}`);
    return state;
  }

  async function startConnect(
    provider: 'xero' | 'quickbooks',
    s: Session,
    syncFrom = LAST_PERIOD,
    phone = ADMIN_PHONE,
  ): Promise<string> {
    const token = await stepUp(t, s, phone);
    const res = await post(s, `/accounting/${provider}/connect`, { syncFrom }, 200, {
      'X-Step-Up': token,
    });
    return extractState(res.data.url as string);
  }

  async function connectXero(s: Session, syncFrom = LAST_PERIOD) {
    const state = await startConnect('xero', s, syncFrom);
    return post(s, '/accounting/xero/callback', { code: 'xero-code-1', state });
  }

  async function connectQuickBooks(s: Session, syncFrom = LAST_PERIOD) {
    const state = await startConnect('quickbooks', s, syncFrom);
    return post(s, '/accounting/quickbooks/callback', {
      code: 'qbo-code-1',
      state,
      realmId: 'sim-realm-1',
    });
  }

  async function createPropertyAndExpense(
    s: Session,
    incurredOn: string,
    amount = KES(1500),
    category = 'REPAIRS',
  ) {
    const props = await get(s, '/properties');
    let propertyId = props.data[0]?.id as string | undefined;
    if (!propertyId) {
      const p = await post(
        s,
        '/properties',
        { name: 'Xero Apartments', code: 'XERO', location: 'Nairobi' },
        201,
      );
      propertyId = p.data.id as string;
    }
    const exp = await post(
      s,
      '/expenses',
      { propertyId, category, name: `Expense ${incurredOn}`, amount, incurredOn },
      201,
    );
    return { propertyId, expenseId: exp.data.id as string };
  }

  async function createTenancyAndInvoice(s: Session, issueDate: string, rentAmount = KES(25_000)) {
    const code = `XR${Math.floor(Math.random() * 900 + 100)}`;
    const prop = await post(
      s,
      '/properties',
      { name: `Xero Block ${code}`, code, location: 'Nairobi' },
      201,
    );
    const unit = await post(
      s,
      '/units',
      { propertyId: prop.data.id, number: 'A1', rentAmount },
      201,
    );
    const billingDay = Number(issueDate.slice(8, 10));
    const tenancy = await post(
      s,
      '/tenancies',
      {
        unitId: unit.data.id,
        tenant: {
          firstName: 'John',
          lastName: 'Kamau',
          phone: `+25471${String(Math.floor(Math.random() * 9000000 + 1000000))}`,
        },
        startDate: `${issueDate.slice(0, 7)}-01`,
        billingDay,
        rentAmount,
      },
      201,
    );
    await post(s, '/invoices/run', { date: issueDate }, 200);
    return { tenantId: tenancy.data.tenant.id as string };
  }

  beforeAll(async () => {
    t = await createTestApp([], (b) =>
      b
        .overrideProvider(XeroClient)
        .useValue(fakeXero)
        .overrideProvider(QuickBooksClient)
        .useValue(fakeQbo),
    );
    syncService = t.app.get(LedgerSyncService);
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fakeXero.reset();
    fakeQbo.configured = true;
    fakeQbo.createCalls = [];
    await createPlatformAdmin(t.prisma, 'xero-admin@hodi.invalid');
    pa = await login(t, 'xero-admin@hodi.invalid');
    const { owner, orgId } = await onboardOrg(t, pa, {
      name: 'Xero Org',
      kind: 'LANDLORD',
      ownerEmail: 'xero-owner@hodi.invalid',
      ownerPhone: ADMIN_PHONE,
    });
    admin = owner;
    adminOrgId = orgId;
  });

  // -------------------------------------------------------------------------
  // 6. Connect: single-use state, multi-org refusal + delete + revoke, USD refusal + revoke, KES save + auto-match
  // -------------------------------------------------------------------------
  it('6. connect: validates state, refuses multi-org & USD with cleanup/revoke, saves KES encrypted and auto-matches', async () => {
    // Multi-org consent -> 422, deletes all matched connections, revokes token
    fakeXero.nextExchangeScenario = 'multi';
    const multiState = await startConnect('xero', admin, LAST_PERIOD);
    const multiRes = await post(
      admin,
      '/accounting/xero/callback',
      { code: 'c-multi', state: multiState },
      422,
    );
    expect(multiRes.error.message).toBe('Choose one Xero organisation at a time.');
    expect(fakeXero.deletedConnections.length).toBe(2);
    expect(fakeXero.revokedTokens.length).toBe(1);

    // Reusing the same state -> 422
    await post(admin, '/accounting/xero/callback', { code: 'c-multi', state: multiState }, 422);

    // USD organisation -> 422 and revoked
    fakeXero.nextExchangeScenario = 'usd';
    const usdState = await startConnect('xero', admin, LAST_PERIOD);
    const usdRes = await post(
      admin,
      '/accounting/xero/callback',
      { code: 'c-usd', state: usdState },
      422,
    );
    expect(usdRes.error.code).toBe('ACCOUNTING_CURRENCY_MISMATCH');
    expect(usdRes.error.message).toContain('USD');
    expect(fakeXero.revokedTokens.length).toBe(2);

    // KES organisation -> saved encrypted, never in response, accounts matched by code then name
    fakeXero.nextExchangeScenario = 'kes';
    const kesRes = await connectXero(admin, LAST_PERIOD);
    expect(kesRes.data.connection.provider).toBe('XERO');
    expect(kesRes.data.connection.companyName).toBe('KodiHQ Xero Ltd');
    expect(JSON.stringify(kesRes)).not.toContain('xero-secret-refresh');

    const row = await t.prisma.accountingConnection.findFirstOrThrow({
      where: { orgId: adminOrgId },
    });
    expect(row.tokensEnc).not.toBeNull();
    expect(Buffer.from(row.tokensEnc!).toString('utf8')).not.toContain('xero-secret-refresh');

    const status = await get(admin, '/accounting/ledger');
    expect(status.data.providers).toEqual({
      QUICKBOOKS: { available: true },
      XERO: { available: true },
    });
    const byCode = new Map<string, { externalId: string | null; externalCode: string | null }>(
      status.data.accounts.map(
        (a: { code: string; externalId: string | null; externalCode: string | null }) => [
          a.code,
          a,
        ],
      ),
    );
    expect(byCode.get('1010')).toMatchObject({ externalId: 'x-mpesa', externalCode: '1010' });
    expect(byCode.get('1100')).toMatchObject({ externalId: 'x-rec', externalCode: '1100' });
    expect(byCode.get('4000')).toMatchObject({ externalId: 'x-rent', externalCode: '400' });
  });

  // -------------------------------------------------------------------------
  // 7. Cross-provider conflict: QuickBooks connected -> Xero 409; disconnect QB -> Xero connects
  // -------------------------------------------------------------------------
  it('7. refuses Xero while QuickBooks is connected (409), and connects Xero after disconnecting QuickBooks', async () => {
    await connectQuickBooks(admin, LAST_PERIOD);

    const xeroState = await startConnect('xero', admin, LAST_PERIOD);
    const conflict = await post(
      admin,
      '/accounting/xero/callback',
      { code: 'c-x', state: xeroState },
      409,
    );
    expect(conflict.error.code).toBe('ACCOUNTING_CONNECTED');

    // Disconnect QuickBooks, then connect Xero
    const suToken = await stepUp(t, admin, ADMIN_PHONE);
    await post(admin, '/accounting/ledger/disconnect', {}, 200, { 'X-Step-Up': suToken });

    const xeroRes = await connectXero(admin, LAST_PERIOD);
    expect(xeroRes.data.connection.provider).toBe('XERO');
    expect(xeroRes.data.connection.status).toBe('CONNECTED');
  });

  // -------------------------------------------------------------------------
  // 8. Creates one posted manual journal per active day up to yesterday (§5 body + Idempotency-Key); second run sends nothing
  // -------------------------------------------------------------------------
  it('8. creates one posted manual journal per day up to yesterday with §5 body & Idempotency-Key, none for today', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(18_000));
    await createTenancyAndInvoice(admin, TODAY, KES(9_000)); // today must not be sent

    await connectXero(admin, LAST_PERIOD);
    await syncService.runDue();

    const creates = fakeXero.calls.filter((c) => c.method === 'createManualJournal');
    expect(creates.length).toBe(1);
    const [, body, idempotencyKey] = creates[0].args as [string, XeroManualJournalBody, string];
    expect(idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(body.Date).toBe(LAST_DAY_1);
    expect(body.Status).toBe('POSTED');
    expect(body.LineAmountTypes).toBe('NoTax');
    const [y, m, d] = LAST_DAY_1.split('-');
    expect(body.Narration).toBe(
      `KodiHQ daily summary for ${d}/${m}/${y}. Changes made here are replaced at the next sync.`,
    );
    expect(body.JournalLines).toEqual([
      { AccountCode: '1100', Description: 'Tenant receivables', LineAmount: 18000 },
      { AccountCode: '400', Description: 'Rent income', LineAmount: -18000 },
    ]);

    // Second run sends nothing
    const beforeCount = fakeXero.calls.length;
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();
    const writesAfter = fakeXero.calls
      .slice(beforeCount)
      .filter((c) =>
        ['createManualJournal', 'updateManualJournal', 'voidManualJournal'].includes(c.method),
      );
    expect(writesAfter.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 9. Update in place; update refused -> void & recreate (and lock-date void refusal fails day); emptied day voided; already-voided counts as done
  // -------------------------------------------------------------------------
  it('9. updates in place, falls back to void+recreate on refused update, voids emptied days, and treats already-voided as done', async () => {
    const { expenseId } = await createPropertyAndExpense(admin, LAST_DAY_1, KES(2_000), 'REPAIRS');
    await connectXero(admin, LAST_PERIOD);
    await syncService.runDue();

    const dayRow1 = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(dayRow1.syncToken).toBeNull();

    // Change amount -> updates in place (same externalId)
    await patch(admin, `/expenses/${expenseId}`, { amount: KES(2_500) }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    const dayRow2 = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(dayRow2.externalId).toBe(dayRow1.externalId);

    // Update refused with 400 while journal is POSTED -> reads journal, voids old, creates new with new externalId
    fakeXero.failUpdateWith400 = true;
    await patch(admin, `/expenses/${expenseId}`, { amount: KES(3_000) }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    const dayRow3 = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(dayRow3.externalId).not.toBe(dayRow2.externalId);
    expect(fakeXero.orgs.get('xero-kes-1')!.journals.get(dayRow2.externalId)?.status).toBe(
      'VOIDED',
    );

    // Update refused AND void refused (e.g. lock date) -> fails day with UPDATE's message and keeps row unchanged
    fakeXero.failUpdateWith400 = true;
    fakeXero.failVoidWith400 = true;
    await patch(admin, `/expenses/${expenseId}`, { amount: KES(3_500) }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    const dayRowAfterLockFail = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(dayRowAfterLockFail.externalId).toBe(dayRow3.externalId);
    const statusAfterLockFail = await get(admin, '/accounting/ledger');
    const latestRunEvents = await get(
      admin,
      `/accounting/ledger/runs/${statusAfterLockFail.data.runs[0].id}`,
    );
    expect(latestRunEvents.data.events[0].action).toBe('FAILED');
    expect(latestRunEvents.data.events[0].message).toBe(
      'Manual journal cannot be edited in its current state',
    );

    // Emptied day (move expense to LAST_DAY_2) -> old journal already voided in Xero counts as done & row removed
    fakeXero.orgs.get('xero-kes-1')!.journals.get(dayRow3.externalId)!.status = 'VOIDED';
    await patch(admin, `/expenses/${expenseId}`, { incurredOn: LAST_DAY_2 }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    expect(
      await t.prisma.accountingSyncDay.findFirst({
        where: { orgId: adminOrgId, day: LAST_DAY_1 },
      }),
    ).toBeNull();
    expect(
      await t.prisma.accountingSyncDay.findFirst({
        where: { orgId: adminOrgId, day: LAST_DAY_2 },
      }),
    ).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // 10. Accounts: bank/system refused with 422; archived mapped account fails its days; Create missing -> CURRENT + code clash fails only that account
  // -------------------------------------------------------------------------
  it('10. refuses bank/system accounts, fails days with archived mapped account, and Create missing makes bank codes CURRENT', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(10_000));
    await createPropertyAndExpense(admin, LAST_DAY_2, KES(2_000), 'REPAIRS');
    await connectXero(admin, LAST_PERIOD);

    // Bank account refused with §4 reason
    const bankRes = await put(
      admin,
      '/accounting/ledger/accounts',
      { links: [{ code: '1010', externalId: 'x-bank' }] },
      422,
    );
    expect(bankRes.error.details[0].message).toBe("Xero doesn't allow journals to bank accounts");

    // System account refused with §4 reason
    const sysRes = await put(
      admin,
      '/accounting/ledger/accounts',
      { links: [{ code: '1100', externalId: 'x-ar' }] },
      422,
    );
    expect(sysRes.error.details[0].message).toBe('Xero keeps this account for its own entries');

    // Archive mapped account 5000 (x-repairs) in Xero -> LAST_DAY_2 fails with §4 message, LAST_DAY_1 still succeeds
    const repairsAcc = fakeXero.orgs
      .get('xero-kes-1')!
      .accounts.find((a) => a.accountId === 'x-repairs')!;
    repairsAcc.status = 'ARCHIVED';

    await syncService.runDue();
    const status = await get(admin, '/accounting/ledger');
    const latestRun = status.data.runs[0];
    expect(latestRun.created).toBe(1);
    expect(latestRun.failed).toBe(1);
    const runDetail = await get(admin, `/accounting/ledger/runs/${latestRun.id}`);
    const failedEv = runDetail.data.events.find((e: { action: string }) => e.action === 'FAILED');
    expect(failedEv.day).toBe(LAST_DAY_2);
    expect(failedEv.message).toBe(
      "Xero account Repairs Clearing can't take journals: Archived in Xero.",
    );

    // Create missing: bank/cash code 1000 becomes CURRENT with code '1000'; code clash on 5100 fails only 5100
    const created = await post(admin, '/accounting/ledger/accounts/create', {});
    expect(created.data.createdCount).toBeGreaterThan(0);
    expect(created.data.errors.some((e: { code: string }) => e.code === '5100')).toBe(true);

    const createCalls = fakeXero.calls
      .filter((c) => c.method === 'createAccount')
      .map((c) => c.args[1] as { code: string; name: string; type: string });
    const byCode = new Map(createCalls.map((c) => [c.code, c.type]));
    expect(byCode.get('1000')).toBe('CURRENT'); // bank/cash code -> CURRENT clearing account!
    expect(byCode.get('2200')).toBe('CURRLIAB');
  });

  // -------------------------------------------------------------------------
  // 11. Tokens & errors: rotated refresh token, 403 -> NEEDS_RECONNECT, 429 + Retry-After: 120 holds lease, and Xero-only availability
  // -------------------------------------------------------------------------
  it('11. rotates refresh token, 403 -> NEEDS_RECONNECT, 429 Retry-After holds lease, and Xero runs when QuickBooks is unconfigured', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(10_000));
    const cb = await connectXero(admin, LAST_PERIOD);
    const connId = cb.data.connection.id as string;

    // Plan review change 1: QuickBooks NOT configured, Xero configured -> Xero still syncs!
    fakeQbo.configured = false;

    // Force token refresh (access expires in 1 min)
    const beforeRow = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    await t.prisma.accountingConnection.update({
      where: { id: connId },
      data: { accessExpiresAt: new Date(Date.now() + 60_000) },
    });

    // 429 with Retry-After: 120 holds lease ~2 minutes and skips early tick
    fakeXero.failNextCreateWith429RetryAfter = 120;
    const beforeTick = Date.now();
    await syncService.runDue();

    // Refresh happened and rotated token was stored
    expect(fakeXero.calls.filter((c) => c.method === 'refreshTokens').length).toBe(1);
    const after429 = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(Buffer.from(after429.tokensEnc!).equals(Buffer.from(beforeRow.tokensEnc!))).toBe(false);
    expect(after429.syncRequestedAt).not.toBeNull();
    expect(after429.leaseUntil).not.toBeNull();
    const holdSecs = (after429.leaseUntil!.getTime() - beforeTick) / 1000;
    expect(holdSecs).toBeGreaterThanOrEqual(115);
    expect(holdSecs).toBeLessThanOrEqual(130);

    // Tick 30 seconds later claims nothing (lease still held)
    const tooEarly = await syncService.runDue({ now: new Date(beforeTick + 30_000) });
    expect(tooEarly.claimed).toBe(0);

    // Tick 130 seconds later claims and succeeds
    const afterWait = await syncService.runDue({ now: new Date(beforeTick + 130_000) });
    expect(afterWait.processed).toBe(1);
    expect(
      await t.prisma.accountingSyncDay.findFirst({ where: { orgId: adminOrgId, day: LAST_DAY_1 } }),
    ).not.toBeNull();

    // 403 -> NEEDS_RECONNECT persisted with Xero message
    await createTenancyAndInvoice(admin, LAST_DAY_2, KES(8_000));
    fakeXero.failNextCallWith403 = true;
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    const after403 = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(after403.status).toBe('NEEDS_RECONNECT');
    expect(after403.lastError).toBe('Xero refused access. Connect again.');
    expect((await syncService.runDue()).claimed).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 12 & 13. Provider-neutral routes smoke test for QuickBooks + QuickBooks requestid idempotency
  // -------------------------------------------------------------------------
  it('12 & 13. QuickBooks works via /accounting/ledger routes and sends <=36-char requestid with idempotent create', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(14_000));
    await connectQuickBooks(admin, LAST_PERIOD);

    const status = await get(admin, '/accounting/ledger');
    expect(status.data.connection.provider).toBe('QUICKBOOKS');

    await syncService.runDue();
    expect(fakeQbo.createCalls.length).toBe(1);
    const { requestId, input } = fakeQbo.createCalls[0]!;
    expect(requestId).toBeTruthy();
    expect(requestId!.length).toBeLessThanOrEqual(36);

    // Repeating createJournalEntry with the same requestId returns the exact same entry without duplicating
    const firstDay = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    const repeated = await fakeQbo.createJournalEntry('tok', 'sim-realm-1', input, requestId);
    expect(repeated.id).toBe(firstDay.externalId);
  });

  // -------------------------------------------------------------------------
  // 14. Permissions & isolation on Xero + /accounting/ledger routes
  // -------------------------------------------------------------------------
  it('14. enforces permissions, property scope, step-up on Xero connect/disconnect, and cross-org isolation', async () => {
    await connectXero(admin, LAST_PERIOD);
    await syncService.runDue();
    const adminStatus = await get(admin, '/accounting/ledger');
    const runId = adminStatus.data.runs[0].id as string;

    // Viewer (accounting:view only)
    const viewerRole = await post(
      admin,
      '/roles',
      { name: 'Xero Viewer', permissions: ['accounting:view'] },
      201,
    );
    await post(
      admin,
      '/users/invitations',
      {
        firstName: 'View',
        lastName: 'Only',
        email: 'xero-viewer@sync.test',
        roleId: viewerRole.data.id,
      },
      201,
    );
    const viewer = await acceptInvite(t, 'xero-viewer@sync.test');
    await get(viewer, '/accounting/ledger', 200);
    await get(viewer, `/accounting/ledger/runs/${runId}`, 200);
    await post(viewer, '/accounting/xero/connect', { syncFrom: LAST_PERIOD }, 403);
    await post(viewer, '/accounting/ledger/sync', {}, 403);

    // Property-limited staff -> 403
    const prop = await post(
      admin,
      '/properties',
      { name: 'Xero Scoped', code: 'XSC', location: 'Nairobi' },
      201,
    );
    const scopedRole = await post(
      admin,
      '/roles',
      { name: 'Xero Scoped Role', permissions: ['accounting:view', 'accounting:manage'] },
      201,
    );
    await post(
      admin,
      '/users/invitations',
      {
        firstName: 'Scoped',
        lastName: 'User',
        email: 'xero-scoped@sync.test',
        roleId: scopedRole.data.id,
        propertyIds: [prop.data.id],
      },
      201,
    );
    const scoped = await acceptInvite(t, 'xero-scoped@sync.test');
    await get(scoped, '/accounting/ledger', 403);
    await post(scoped, '/accounting/xero/connect', { syncFrom: LAST_PERIOD }, 403);

    // Step-up required on Xero connect and disconnect
    await post(admin, '/accounting/xero/connect', { syncFrom: LAST_PERIOD }, 403);
    await post(admin, '/accounting/ledger/disconnect', {}, 403);

    // Cross-org isolation
    const { owner: otherAdmin } = await onboardOrg(t, pa, {
      name: 'Other Xero Org',
      kind: 'LANDLORD',
      ownerEmail: 'other-xero@hodi.invalid',
      ownerPhone: '+254727600099',
    });
    const otherStatus = await get(otherAdmin, '/accounting/ledger');
    expect(otherStatus.data.connection).toBeNull();
    await get(otherAdmin, `/accounting/ledger/runs/${runId}`, 404);

    // Settings 24-month validation
    await put(
      admin,
      '/accounting/ledger/settings',
      { syncFrom: addMonthsToPeriod(CUR_PERIOD, -25) },
      422,
    );
    const okSettings = await put(admin, '/accounting/ledger/settings', { syncFrom: PREV_PERIOD });
    expect(okSettings.data.connection.syncFrom).toBe(PREV_PERIOD);
  });

  // -------------------------------------------------------------------------
  // 15. (Claude, review) Claims skip unconfigured providers; a recreate after reverting a day never reuses the first create
  // -------------------------------------------------------------------------
  it('15. claims nothing for an unconfigured provider, and a reverted day recreated after a refused update gets a new posted journal', async () => {
    // A QuickBooks connection on a server where QuickBooks is no longer configured is never claimed.
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(5_000));
    await connectQuickBooks(admin, LAST_PERIOD);
    fakeQbo.configured = false;
    const skipped = await syncService.runDue();
    expect(skipped.claimed).toBe(0);
    fakeQbo.configured = true;
    const suToken = await stepUp(t, admin, ADMIN_PHONE);
    await post(admin, '/accounting/ledger/disconnect', {}, 200, { 'X-Step-Up': suToken });

    // Xero: day sent at 2,000, updated to 2,500, then reverted to 2,000 while Xero refuses the update.
    const { expenseId } = await createPropertyAndExpense(admin, LAST_DAY_2, KES(2_000), 'REPAIRS');
    await connectXero(admin, LAST_PERIOD);
    await syncService.runDue();
    const first = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_2 },
    });

    await patch(admin, `/expenses/${expenseId}`, { amount: KES(2_500) }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    fakeXero.failUpdateWith400 = true;
    await patch(admin, `/expenses/${expenseId}`, { amount: KES(2_000) }, 200);
    await post(admin, '/accounting/ledger/sync', {});
    await syncService.runDue();

    const after = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_2 },
    });
    const journals = fakeXero.orgs.get('xero-kes-1')!.journals;
    expect(journals.get(first.externalId)?.status).toBe('VOIDED');
    expect(after.externalId).not.toBe(first.externalId);
    expect(journals.get(after.externalId)?.status).toBe('POSTED');
  });
});

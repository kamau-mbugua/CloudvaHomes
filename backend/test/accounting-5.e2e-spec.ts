import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { periodOf, todayInNairobi } from '../src/modules/billing/billing-math.js';
import { AccountingService } from '../src/modules/accounting/accounting.service.js';
import { prevMonthPeriod } from '../src/modules/accounting/period-lock.js';
import {
  addMonthsToPeriod,
  previousDay,
  type ExternalAccountOption,
} from '../src/modules/accounting/qbo-sync.js';
import { QuickBooksSyncService } from '../src/modules/accounting/quickbooks-sync.service.js';
import {
  QuickBooksApiError,
  QuickBooksAuthError,
  QuickBooksClient,
  QuickBooksNotFoundError,
  QuickBooksStaleTokenError,
  QuickBooksTransientError,
  type CreateQuickBooksAccountInput,
  type QuickBooksJournalEntryInput,
  type QuickBooksJournalEntryResult,
  type QuickBooksTokenResponse,
  type UpdateQuickBooksJournalEntryInput,
} from '../src/modules/accounting/quickbooks.client.js';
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
const JOB_SECRET = 'test-jobs-shared-secret-32-chars-minimum-value';

interface FakeCompany {
  realmId: string;
  companyName: string;
  homeCurrency: string;
  nextAccountId: number;
  nextEntryId: number;
  accounts: ExternalAccountOption[];
  entries: Map<string, { id: string; syncToken: number; input: QuickBooksJournalEntryInput }>;
}

class FakeQuickBooksClient extends QuickBooksClient {
  readonly mode = 'simulated' as const;
  configured = true;
  companies = new Map<string, FakeCompany>();
  calls: { method: string; args: unknown[] }[] = [];
  revokedTokens: string[] = [];
  tokenSeq = 1;
  failRefreshWithInvalidGrant = false;
  failNextCallWith401 = false;
  failAllCallsWith401 = false;
  failCreateOnDay: string | null = null;
  failCreateWith429OnceOnDay: string | null = null;

  reset() {
    this.configured = true;
    this.companies.clear();
    this.calls = [];
    this.revokedTokens = [];
    this.tokenSeq = 1;
    this.failRefreshWithInvalidGrant = false;
    this.failNextCallWith401 = false;
    this.failAllCallsWith401 = false;
    this.failCreateOnDay = null;
    this.failCreateWith429OnceOnDay = null;

    this.addCompany('realm-kes-1', 'KodiHQ Test Co Ltd', 'KES', [
      {
        id: 'ar-1',
        name: 'Accounts Receivable',
        acctNum: '1100',
        accountType: 'Accounts Receivable',
        active: true,
      },
      {
        id: 'ap-1',
        name: 'Accounts Payable',
        acctNum: '2000',
        accountType: 'Accounts Payable',
        active: true,
      },
      // Matches by AcctNum (1010)
      { id: 'qb-mpesa', name: 'Mobile Money', acctNum: '1010', accountType: 'Bank', active: true },
      // Matches by Name (case + spaces)
      {
        id: 'qb-rent-inc',
        name: '  rent income ',
        acctNum: null,
        accountType: 'Income',
        active: true,
      },
      // Matches by AcctNum (1100, non-A/R)
      {
        id: 'qb-ar-oca',
        name: 'Tenant Balances',
        acctNum: '1100',
        accountType: 'Other Current Asset',
        active: true,
      },
      // Matches by AcctNum (1000)
      { id: 'qb-cash', name: 'Cash on Hand', acctNum: '1000', accountType: 'Bank', active: true },
      // Matches by AcctNum (1020)
      { id: 'qb-bank', name: 'Operating Bank', acctNum: '1020', accountType: 'Bank', active: true },
    ]);
    this.addCompany('realm-kes-2', 'Second Company Ltd', 'KES', []);
    this.addCompany('realm-usd', 'Dollar Books Inc', 'USD', []);
  }

  addCompany(
    realmId: string,
    companyName: string,
    homeCurrency: string,
    accounts: ExternalAccountOption[],
  ) {
    this.companies.set(realmId, {
      realmId,
      companyName,
      homeCurrency,
      nextAccountId: 500,
      nextEntryId: 2000,
      accounts: [...accounts],
      entries: new Map(),
    });
  }

  private company(realmId: string): FakeCompany {
    const co = this.companies.get(realmId);
    if (!co) throw new QuickBooksNotFoundError(`Unknown realm ${realmId}`);
    return co;
  }

  private maybeFail401() {
    if (this.failAllCallsWith401) {
      throw new QuickBooksAuthError('unauthorized', 'Token expired');
    }
    if (this.failNextCallWith401) {
      this.failNextCallWith401 = false;
      throw new QuickBooksAuthError('unauthorized', 'Token expired');
    }
  }

  isConfigured(): boolean {
    return this.configured;
  }

  buildAuthorizeUrl(params: { state: string; redirectUri: string }): string {
    this.calls.push({ method: 'buildAuthorizeUrl', args: [params] });
    return `https://appcenter.intuit.com/connect/oauth2?state=${encodeURIComponent(params.state)}&redirect_uri=${encodeURIComponent(params.redirectUri)}`;
  }

  async exchangeCode(params: {
    code: string;
    redirectUri: string;
  }): Promise<QuickBooksTokenResponse> {
    this.calls.push({ method: 'exchangeCode', args: [params] });
    const n = this.tokenSeq++;
    return {
      accessToken: `secret-access-token-${n}`,
      refreshToken: `secret-refresh-token-${n}`,
      expiresInSeconds: 3600,
      refreshExpiresInSeconds: 8_726_400,
    };
  }

  async refreshTokens(refreshToken: string): Promise<QuickBooksTokenResponse> {
    this.calls.push({ method: 'refreshTokens', args: [refreshToken] });
    if (this.failRefreshWithInvalidGrant) {
      throw new QuickBooksAuthError('invalid_grant', 'Refresh token invalid');
    }
    const n = this.tokenSeq++;
    return {
      accessToken: `secret-access-token-${n}`,
      refreshToken: `secret-refresh-token-${n}`,
      expiresInSeconds: 3600,
      refreshExpiresInSeconds: 8_726_400,
    };
  }

  async revokeToken(token: string): Promise<void> {
    this.calls.push({ method: 'revokeToken', args: [token] });
    this.revokedTokens.push(token);
  }

  async getCompanyInfo(_accessToken: string, realmId: string): Promise<{ companyName: string }> {
    this.maybeFail401();
    this.calls.push({ method: 'getCompanyInfo', args: [realmId] });
    return { companyName: this.company(realmId).companyName };
  }

  async getPreferences(
    _accessToken: string,
    realmId: string,
  ): Promise<{ homeCurrency: string | null }> {
    this.maybeFail401();
    this.calls.push({ method: 'getPreferences', args: [realmId] });
    return { homeCurrency: this.company(realmId).homeCurrency };
  }

  async listAccounts(_accessToken: string, realmId: string): Promise<ExternalAccountOption[]> {
    this.maybeFail401();
    this.calls.push({ method: 'listAccounts', args: [realmId] });
    return [...this.company(realmId).accounts];
  }

  async createAccount(
    _accessToken: string,
    realmId: string,
    input: CreateQuickBooksAccountInput,
  ): Promise<ExternalAccountOption> {
    this.maybeFail401();
    this.calls.push({ method: 'createAccount', args: [realmId, input] });
    const co = this.company(realmId);
    const created: ExternalAccountOption = {
      id: `qb-new-${co.nextAccountId++}`,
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
  ): Promise<QuickBooksJournalEntryResult> {
    this.maybeFail401();
    this.calls.push({ method: 'createJournalEntry', args: [realmId, input] });
    if (this.failCreateWith429OnceOnDay === input.txnDate) {
      this.failCreateWith429OnceOnDay = null;
      throw new QuickBooksTransientError(429, 'QuickBooks rate limit exceeded');
    }
    if (this.failCreateOnDay === input.txnDate) {
      throw new QuickBooksApiError(400, 'Books closed in QuickBooks for this date', '6210');
    }
    const co = this.company(realmId);
    const id = `je-${co.nextEntryId++}`;
    co.entries.set(id, { id, syncToken: 0, input });
    return { id, syncToken: '0' };
  }

  async getJournalEntry(
    _accessToken: string,
    realmId: string,
    id: string,
  ): Promise<QuickBooksJournalEntryResult | null> {
    this.maybeFail401();
    this.calls.push({ method: 'getJournalEntry', args: [realmId, id] });
    const found = this.company(realmId).entries.get(id);
    if (!found) return null;
    return { id: found.id, syncToken: String(found.syncToken) };
  }

  async updateJournalEntry(
    _accessToken: string,
    realmId: string,
    input: UpdateQuickBooksJournalEntryInput,
  ): Promise<QuickBooksJournalEntryResult> {
    this.maybeFail401();
    this.calls.push({ method: 'updateJournalEntry', args: [realmId, input] });
    const co = this.company(realmId);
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
    this.maybeFail401();
    this.calls.push({ method: 'deleteJournalEntry', args: [realmId, id, syncToken] });
    const co = this.company(realmId);
    const existing = co.entries.get(id);
    if (!existing) throw new QuickBooksNotFoundError();
    if (String(existing.syncToken) !== syncToken) throw new QuickBooksStaleTokenError();
    co.entries.delete(id);
  }
}

describe('Phase 24, slice 5 — QuickBooks Online sync (e2e)', () => {
  const fake = new FakeQuickBooksClient();
  let t: TestApp;
  let pa: Session;
  let admin: Session;
  let adminOrgId: string;
  const ADMIN_PHONE = '+254727500001';
  let syncService: QuickBooksSyncService;
  let accountingService: AccountingService;
  let savedJobsSecret: string | undefined;

  const TODAY = todayInNairobi();
  const YESTERDAY = previousDay(TODAY);
  const CUR_PERIOD = periodOf(TODAY);
  const LAST_PERIOD = prevMonthPeriod(CUR_PERIOD);
  const PREV_PERIOD = prevMonthPeriod(LAST_PERIOD);
  const LAST_DAY_1 = `${LAST_PERIOD}-05`;
  const LAST_DAY_2 = `${LAST_PERIOD}-10`;
  const LAST_DAY_3 = `${LAST_PERIOD}-15`;
  const CUR_FIRST = `${CUR_PERIOD}-01`;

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
    s: Session,
    syncFrom = LAST_PERIOD,
    phone = ADMIN_PHONE,
  ): Promise<string> {
    const token = await stepUp(t, s, phone);
    const res = await post(s, '/accounting/quickbooks/connect', { syncFrom }, 200, {
      'X-Step-Up': token,
    });
    return extractState(res.data.url as string);
  }

  async function connectCompany(
    s: Session,
    realmId = 'realm-kes-1',
    syncFrom = LAST_PERIOD,
    phone = ADMIN_PHONE,
  ) {
    const state = await startConnect(s, syncFrom, phone);
    return post(s, '/accounting/quickbooks/callback', {
      code: `auth-code-${realmId}`,
      state,
      realmId,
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
        { name: 'Sync Apartments', code: 'SYNC', location: 'Nairobi' },
        201,
      );
      propertyId = p.data.id as string;
    }
    const exp = await post(
      s,
      '/expenses',
      {
        propertyId,
        category,
        name: `Expense on ${incurredOn}`,
        amount,
        incurredOn,
      },
      201,
    );
    return { propertyId, expenseId: exp.data.id as string };
  }

  async function createTenancyAndInvoice(s: Session, issueDate: string, rentAmount = KES(25_000)) {
    const code = `RB${Math.floor(Math.random() * 900 + 100)}`;
    const prop = await post(
      s,
      '/properties',
      { name: `Rent Block ${code}`, code, location: 'Nairobi' },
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
          firstName: 'Jane',
          lastName: 'Wanjiku',
          phone: `+25471${String(Math.floor(Math.random() * 9000000 + 1000000))}`,
        },
        startDate: `${issueDate.slice(0, 7)}-01`,
        billingDay,
        rentAmount,
      },
      201,
    );
    await post(s, '/invoices/run', { date: issueDate }, 200);
    return { tenantId: tenancy.data.tenant.id as string, tenancyId: tenancy.data.id as string };
  }

  beforeAll(async () => {
    savedJobsSecret = process.env.JOBS_SHARED_SECRET;
    process.env.JOBS_SHARED_SECRET = JOB_SECRET;
    t = await createTestApp([], (b) => b.overrideProvider(QuickBooksClient).useValue(fake));
    syncService = t.app.get(QuickBooksSyncService);
    accountingService = t.app.get(AccountingService);
  });

  afterAll(async () => {
    if (savedJobsSecret === undefined) delete process.env.JOBS_SHARED_SECRET;
    else process.env.JOBS_SHARED_SECRET = savedJobsSecret;
    await t?.close();
  });

  beforeEach(async () => {
    await resetDb(t.prisma);
    fake.reset();
    await createPlatformAdmin(t.prisma, 'sync-admin@hodi.invalid');
    pa = await login(t, 'sync-admin@hodi.invalid');
    const { owner, orgId } = await onboardOrg(t, pa, {
      name: 'Sync Org',
      kind: 'LANDLORD',
      ownerEmail: 'sync-owner@hodi.invalid',
      ownerPhone: ADMIN_PHONE,
    });
    admin = owner;
    adminOrgId = orgId;
  });

  // -------------------------------------------------------------------------
  // 6. Connect: single-use state, another user's state, expired state, USD refusal, KES save + auto-match
  // -------------------------------------------------------------------------
  it('6. connect: validates state, refuses USD with revoke, saves KES encrypted and auto-matches accounts', async () => {
    // Invite a second manager with accounting:manage to test cross-user state refusal
    const mgrRole = await post(
      admin,
      '/roles',
      { name: 'Sync Manager', permissions: ['accounting:view', 'accounting:manage'] },
      201,
    );
    await post(
      admin,
      '/users/invitations',
      {
        firstName: 'Manager',
        lastName: 'Two',
        email: 'mgr2@sync.test',
        phone: '+254727500002',
        roleId: mgrRole.data.id,
      },
      201,
    );
    const mgr2 = await acceptInvite(t, 'mgr2@sync.test');

    // State belonging to admin cannot be used by mgr2 -> 422
    const state1 = await startConnect(admin, LAST_PERIOD);
    const wrongUser = await post(
      mgr2,
      '/accounting/quickbooks/callback',
      { code: 'c1', state: state1, realmId: 'realm-kes-1' },
      422,
    );
    expect(wrongUser.error.code).toBe('ACCOUNTING_STATE_INVALID');
    expect(wrongUser.error.message).toContain('expired');

    // Expired state -> 422
    const expiredState = await startConnect(admin, LAST_PERIOD);
    await t.prisma.accountingConnectAttempt.updateMany({
      where: { orgId: adminOrgId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await post(
      admin,
      '/accounting/quickbooks/callback',
      { code: 'c2', state: expiredState, realmId: 'realm-kes-1' },
      422,
    );

    // USD company -> 422, nothing saved, token revoked
    const usdState = await startConnect(admin, LAST_PERIOD);
    const usdRes = await post(
      admin,
      '/accounting/quickbooks/callback',
      { code: 'c-usd', state: usdState, realmId: 'realm-usd' },
      422,
    );
    expect(usdRes.error.code).toBe('ACCOUNTING_CURRENCY_MISMATCH');
    expect(usdRes.error.message).toContain('USD');
    expect(fake.revokedTokens.length).toBe(1);
    const afterUsd = await get(admin, '/accounting/quickbooks');
    expect(afterUsd.data.connection).toBeNull();

    // Reusing the same state -> 422
    await post(
      admin,
      '/accounting/quickbooks/callback',
      { code: 'c-usd', state: usdState, realmId: 'realm-kes-1' },
      422,
    );

    // KES company -> saved encrypted, never returned in response, auto-matched by number then name
    const kesState = await startConnect(admin, LAST_PERIOD);
    const cb = await post(admin, '/accounting/quickbooks/callback', {
      code: 'c-kes',
      state: kesState,
      realmId: 'realm-kes-1',
    });
    expect(cb.data.connection.companyName).toBe('KodiHQ Test Co Ltd');
    expect(cb.data.connection.status).toBe('CONNECTED');
    expect(JSON.stringify(cb)).not.toContain('secret-access-token');
    expect(JSON.stringify(cb)).not.toContain('secret-refresh-token');

    // DB row holds encrypted tokens (not plaintext)
    const row = await t.prisma.accountingConnection.findFirstOrThrow({
      where: { orgId: adminOrgId },
    });
    expect(row.tokensEnc).not.toBeNull();
    const rawBuf = Buffer.from(row.tokensEnc!).toString('utf8');
    expect(rawBuf).not.toContain('secret-access-token');
    expect(rawBuf).not.toContain('secret-refresh-token');

    // Status shows matched accounts: 1010 by AcctNum, 1100 by AcctNum (skipping A/R!), 4000 by Name
    const status = await get(admin, '/accounting/quickbooks');
    expect(JSON.stringify(status)).not.toContain('secret-access-token');
    const byCode = new Map<string, { externalId: string | null }>(
      status.data.accounts.map((a: { code: string; externalId: string | null }) => [a.code, a]),
    );
    expect(byCode.get('1010')?.externalId).toBe('qb-mpesa');
    expect(byCode.get('1100')?.externalId).toBe('qb-ar-oca');
    expect(byCode.get('4000')?.externalId).toBe('qb-rent-inc');
  });

  // -------------------------------------------------------------------------
  // 7. Second company -> 409; disconnect revokes & clears; reconnect reuses row and sends nothing new
  // -------------------------------------------------------------------------
  it('7. refuses second company, disconnect revokes/clears, reconnect reuses row without re-sending', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(20_000));
    const cb1 = await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    const firstConnId = cb1.data.connection.id as string;

    // First sync sends the day
    await syncService.runDue();
    const createsAfterFirst = fake.calls.filter((c) => c.method === 'createJournalEntry').length;
    expect(createsAfterFirst).toBe(1);

    // Connecting a second company while connected -> 409 ACCOUNTING_CONNECTED
    const state2 = await startConnect(admin, LAST_PERIOD);
    const second = await post(
      admin,
      '/accounting/quickbooks/callback',
      { code: 'c2', state: state2, realmId: 'realm-kes-2' },
      409,
    );
    expect(second.error.code).toBe('ACCOUNTING_CONNECTED');
    expect(second.error.message).toContain('KodiHQ Test Co Ltd');

    // Disconnect revokes and clears tokens
    const suToken = await stepUp(t, admin, ADMIN_PHONE);
    await post(admin, '/accounting/quickbooks/disconnect', {}, 200, { 'X-Step-Up': suToken });
    expect(fake.revokedTokens.length).toBeGreaterThanOrEqual(1);
    const disconnectedRow = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: firstConnId },
    });
    expect(disconnectedRow.status).toBe('DISCONNECTED');
    expect(disconnectedRow.tokensEnc).toBeNull();
    expect(disconnectedRow.accessExpiresAt).toBeNull();

    // Reconnecting the first company reuses its row, mappings and sent days
    // Added at review: the month chosen when reconnecting is used.
    const cbReconnect = await connectCompany(admin, 'realm-kes-1', PREV_PERIOD);
    expect(cbReconnect.data.connection.id).toBe(firstConnId);
    expect(cbReconnect.data.connection.syncFrom).toBe(PREV_PERIOD);

    await syncService.runDue();
    const createsAfterReconnect = fake.calls.filter(
      (c) => c.method === 'createJournalEntry',
    ).length;
    expect(createsAfterReconnect).toBe(createsAfterFirst);
  });

  // -------------------------------------------------------------------------
  // 8. Creates one entry per active day up to yesterday (§2 fields), none for today; second run sends nothing
  // -------------------------------------------------------------------------
  it('8. creates one entry per active day up to yesterday with §2 fields and none for today; second run is idempotent', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(15_000));
    await createTenancyAndInvoice(admin, LAST_DAY_2, KES(20_000));
    // Today's invoice must NOT be sent
    await createTenancyAndInvoice(admin, TODAY, KES(10_000));

    await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    await post(admin, '/accounting/quickbooks/accounts/create', {});
    await syncService.runDue();

    const creates = fake.calls.filter((c) => c.method === 'createJournalEntry');
    expect(creates.length).toBe(2);
    const inputs = creates.map((c) => c.args[1] as QuickBooksJournalEntryInput);
    expect(inputs.map((i) => i.txnDate)).toEqual([LAST_DAY_1, LAST_DAY_2]);
    expect(inputs[0].docNumber).toBe(`KH-${LAST_DAY_1}`);
    const [y, m, d] = LAST_DAY_1.split('-');
    expect(inputs[0].privateNote).toBe(
      `KodiHQ daily summary for ${d}/${m}/${y}. Changes made here are replaced at the next sync.`,
    );
    expect(inputs[0].lines).toEqual([
      {
        amount: '15000.00',
        postingType: 'Debit',
        externalAccountId: 'qb-ar-oca',
        description: 'Tenant receivables',
      },
      {
        amount: '15000.00',
        postingType: 'Credit',
        externalAccountId: 'qb-rent-inc',
        description: 'Rent income',
      },
    ]);
    // Today was never sent
    expect(inputs.some((i) => i.txnDate === TODAY)).toBe(false);

    // Second run sends nothing
    const beforeCount = fake.calls.length;
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();
    const mutationsAfter = fake.calls
      .slice(beforeCount)
      .filter((c) =>
        ['createJournalEntry', 'updateJournalEntry', 'deleteJournalEntry'].includes(c.method),
      );
    expect(mutationsAfter.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 9. Late payment updates with SyncToken; late-booked record goes to 1st; stale token re-read; deleted recreated
  // -------------------------------------------------------------------------
  it('9. updates changed day, sends late-booked record on 1st, recovers from stale token and external delete', async () => {
    const { tenantId } = await createTenancyAndInvoice(admin, LAST_DAY_1, KES(10_000));
    const ch = await post(admin, '/payment-channels', { kind: 'CASH', name: 'Office Cash' }, 201);
    const channelId = ch.data.id as string;
    await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    await post(admin, '/accounting/quickbooks/accounts/create', {});
    await syncService.runDue();

    const syncDayBefore = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(syncDayBefore.syncToken).toBe('0');

    // Add a payment on LAST_DAY_1 -> next run updates the same entry in place
    await post(
      admin,
      '/payments',
      {
        tenantId,
        channelId,
        amount: KES(4_000),
        reference: 'MP-QBO-1',
        receivedAt: LAST_DAY_1,
      },
      201,
    );
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();

    const syncDayAfterPay = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(syncDayAfterPay.externalId).toBe(syncDayBefore.externalId);
    expect(syncDayAfterPay.syncToken).toBe('1');

    // Simulate external edit in QuickBooks (bump SyncToken so ours is stale) + change day via another payment
    const co = fake.companies.get('realm-kes-1')!;
    co.entries.get(syncDayAfterPay.externalId)!.syncToken = 5;
    await post(
      admin,
      '/payments',
      {
        tenantId,
        channelId,
        amount: KES(2_000),
        reference: 'MP-QBO-2',
        receivedAt: LAST_DAY_1,
      },
      201,
    );
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();

    const syncDayAfterStale = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(syncDayAfterStale.externalId).toBe(syncDayAfterPay.externalId);
    expect(syncDayAfterStale.syncToken).toBe('6');
    expect(fake.calls.some((c) => c.method === 'getJournalEntry')).toBe(true);

    // Simulate external delete in QuickBooks + change day -> recreated with new externalId
    co.entries.delete(syncDayAfterStale.externalId);
    await post(
      admin,
      '/payments',
      {
        tenantId,
        channelId,
        amount: KES(1_000),
        reference: 'MP-QBO-3',
        receivedAt: LAST_DAY_1,
      },
      201,
    );
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();

    const syncDayAfterRecreate = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(syncDayAfterRecreate.externalId).not.toBe(syncDayAfterStale.externalId);

    // Lock LAST_PERIOD, then record a backdated expense in LAST_PERIOD -> late-booked onto CUR_FIRST
    // Only test CUR_FIRST if CUR_FIRST <= YESTERDAY (i.e., today is not the 1st of the month)
    if (CUR_FIRST <= YESTERDAY) {
      await post(admin, '/accounting/quickbooks/accounts/create', {});
      const suToken = await stepUp(t, admin, ADMIN_PHONE);
      await post(admin, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201, {
        'X-Step-Up': suToken,
      });
      await createPropertyAndExpense(admin, LAST_DAY_2, KES(1_200), 'REPAIRS');

      await post(admin, '/accounting/quickbooks/sync', {});
      await syncService.runDue();

      const lateDay = await t.prisma.accountingSyncDay.findFirst({
        where: { orgId: adminOrgId, day: CUR_FIRST },
      });
      expect(lateDay).not.toBeNull();
    }
  });

  // -------------------------------------------------------------------------
  // 10. An emptied day (expense moved to another open day) is deleted in QuickBooks and its row removed
  // -------------------------------------------------------------------------
  it('10. deletes emptied day in QuickBooks and removes its AccountingSyncDay row', async () => {
    const { expenseId } = await createPropertyAndExpense(admin, LAST_DAY_1, KES(2_500), 'REPAIRS');
    await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    await post(admin, '/accounting/quickbooks/accounts/create', {});
    await syncService.runDue();

    const beforeRow = await t.prisma.accountingSyncDay.findFirstOrThrow({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    const co = fake.companies.get('realm-kes-1')!;
    expect(co.entries.has(beforeRow.externalId)).toBe(true);

    // Move expense to LAST_DAY_2 so LAST_DAY_1 has zero activity
    await patch(admin, `/expenses/${expenseId}`, { incurredOn: LAST_DAY_2 }, 200);
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();

    // Original day deleted in QuickBooks and its AccountingSyncDay row removed
    expect(co.entries.has(beforeRow.externalId)).toBe(false);
    const gone = await t.prisma.accountingSyncDay.findFirst({
      where: { orgId: adminOrgId, day: LAST_DAY_1 },
    });
    expect(gone).toBeNull();

    // New day was created
    const moved = await t.prisma.accountingSyncDay.findFirst({
      where: { orgId: adminOrgId, day: LAST_DAY_2 },
    });
    expect(moved).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // 11. Unmapped account fails only its days; choosing A/R -> 422; Create missing uses §4 types
  // -------------------------------------------------------------------------
  it('11. fails only unmapped days, refuses A/R mapping with 422, and Create missing creates §4 types', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(10_000)); // uses 1100 + 4000 (auto-mapped)
    await createPropertyAndExpense(admin, LAST_DAY_2, KES(3_000), 'REPAIRS'); // uses 5000 (unmapped!) + 1010

    await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    await syncService.runDue();

    const status = await get(admin, '/accounting/quickbooks');
    const latestRun = status.data.runs[0];
    expect(latestRun.created).toBe(1);
    expect(latestRun.failed).toBe(1);

    const runDetail = await get(admin, `/accounting/quickbooks/runs/${latestRun.id}`);
    const failedEvent = runDetail.data.events.find(
      (e: { action: string }) => e.action === 'FAILED',
    );
    expect(failedEvent.day).toBe(LAST_DAY_2);
    expect(failedEvent.message).toContain('Map these accounts first:');
    expect(failedEvent.message).toContain('5000');

    // GET /external-accounts leaves out Accounts Receivable and Accounts Payable
    const ext = await get(admin, '/accounting/quickbooks/external-accounts');
    expect(
      ext.data.accounts.some(
        (a: { accountType: string }) =>
          a.accountType === 'Accounts Receivable' || a.accountType === 'Accounts Payable',
      ),
    ).toBe(false);

    // Choosing an A/R account -> 422
    const arRes = await put(
      admin,
      '/accounting/quickbooks/accounts',
      { links: [{ code: '1100', externalId: 'ar-1' }] },
      422,
    );
    expect(arRes.error.details[0].message).toContain('Accounts Receivable');

    // Create missing creates all unmapped chart accounts with §4 AccountType values
    const createdRes = await post(admin, '/accounting/quickbooks/accounts/create', {});
    expect(createdRes.data.createdCount).toBeGreaterThan(0);
    const createCalls = fake.calls
      .filter((c) => c.method === 'createAccount')
      .map((c) => c.args[1] as CreateQuickBooksAccountInput);
    // Added at review: created by name and type only. An account number could clash with one
    // QuickBooks already uses (an A/R account, say), and the create would be refused.
    expect(createCalls.every((c) => !('acctNum' in c))).toBe(true);
    const chart = (await get(admin, '/accounting/chart')).data as {
      accounts: { code: string; name: string }[];
    };
    const nameOf = (code: string) => chart.accounts.find((a) => a.code === code)!.name;
    const typeByName = new Map(createCalls.map((c) => [c.name, c.accountType]));
    expect(typeByName.get(nameOf('5000'))).toBe('Expense');
    expect(typeByName.get(nameOf('2200'))).toBe('Other Current Liability');

    // Now syncing again succeeds for LAST_DAY_2!
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();
    const afterRetry = await t.prisma.accountingSyncDay.findFirst({
      where: { orgId: adminOrgId, day: LAST_DAY_2 },
    });
    expect(afterRetry).not.toBeNull();
  });

  // -------------------------------------------------------------------------
  // 12. Token refresh: expired token refreshed & rotated; 401 retries once; invalid_grant -> NEEDS_RECONNECT
  // -------------------------------------------------------------------------
  it('12. refreshes expiring token, retries once on 401, and marks NEEDS_RECONNECT on invalid_grant', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(12_000));
    const cb = await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    const connId = cb.data.connection.id as string;

    // Force access token to expire in 1 minute (< 5 min threshold)
    const beforeRow = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    await t.prisma.accountingConnection.update({
      where: { id: connId },
      data: { accessExpiresAt: new Date(Date.now() + 60_000) },
    });

    await syncService.runDue();
    expect(fake.calls.filter((c) => c.method === 'refreshTokens').length).toBe(1);
    const afterRefresh = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(Buffer.from(afterRefresh.tokensEnc!).equals(Buffer.from(beforeRow.tokensEnc!))).toBe(
      false,
    );
    expect(afterRefresh.accessExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);

    // 401 on an API call refreshes once and retries once
    await createTenancyAndInvoice(admin, LAST_DAY_2, KES(8_000));
    fake.failNextCallWith401 = true;
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();
    const refreshArgs = fake.calls
      .filter((c) => c.method === 'refreshTokens')
      .map((c) => c.args[0] as string);
    expect(refreshArgs).toHaveLength(2);
    // Added at review: QuickBooks rotates the refresh token, so the second refresh must use
    // the one the first refresh returned.
    expect(refreshArgs[1]).not.toBe(refreshArgs[0]);
    const day2 = await t.prisma.accountingSyncDay.findFirst({
      where: { orgId: adminOrgId, day: LAST_DAY_2 },
    });
    expect(day2).not.toBeNull();

    // invalid_grant -> NEEDS_RECONNECT persisted, nothing sent, next tick skips it
    await createTenancyAndInvoice(admin, LAST_DAY_3, KES(5_000));
    await t.prisma.accountingConnection.update({
      where: { id: connId },
      data: { accessExpiresAt: new Date(Date.now() + 30_000), syncRequestedAt: new Date() },
    });
    fake.failRefreshWithInvalidGrant = true;
    await syncService.runDue();

    const needsRow = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(needsRow.status).toBe('NEEDS_RECONNECT');
    expect(needsRow.lastError).toBeTruthy();
    const day3 = await t.prisma.accountingSyncDay.findFirst({
      where: { orgId: adminOrgId, day: LAST_DAY_3 },
    });
    expect(day3).toBeNull();

    // Next tick skips NEEDS_RECONNECT
    const tick = await syncService.runDue();
    expect(tick.claimed).toBe(0);
  });

  // -------------------------------------------------------------------------
  // 13. Job: Sync now, nightly run, held lease & SYNC_RUNNING, locked month skipped, Send again, early stop (429)
  // -------------------------------------------------------------------------
  it('13. job picks up Sync now & nightly, respects lease/SYNC_RUNNING, skips locked month, supports Send again & early stop', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(10_000));
    await createTenancyAndInvoice(admin, LAST_DAY_2, KES(11_000));
    const cb = await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    const connId = cb.data.connection.id as string;

    // Unauthenticated job call rejected
    const unauth = await t.http().post('/api/v1/internal/jobs/accounting-sync').send({});
    expect(unauth.status).toBe(401);

    // Early stop on 429 during day 2: day 1 succeeds, connection stays due (syncRequestedAt set), next tick finishes day 2
    fake.failCreateWith429OnceOnDay = LAST_DAY_2;
    const job1 = await t
      .http()
      .post('/api/v1/internal/jobs/accounting-sync')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send({});
    expect(job1.status).toBe(200);
    expect(job1.body.data.processed).toBe(1);

    const midConn = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(midConn.syncRequestedAt).not.toBeNull(); // kept due!
    expect(
      await t.prisma.accountingSyncDay.findFirst({ where: { orgId: adminOrgId, day: LAST_DAY_1 } }),
    ).not.toBeNull();
    expect(
      await t.prisma.accountingSyncDay.findFirst({ where: { orgId: adminOrgId, day: LAST_DAY_2 } }),
    ).toBeNull();

    // Next tick picks it right back up and finishes day 2 + marks LAST_PERIOD complete
    const job2 = await t
      .http()
      .post('/api/v1/internal/jobs/accounting-sync')
      .set('Authorization', `Bearer ${JOB_SECRET}`)
      .send({});
    expect(job2.status).toBe(200);
    expect(job2.body.data.processed).toBe(1);
    expect(
      await t.prisma.accountingSyncDay.findFirst({ where: { orgId: adminOrgId, day: LAST_DAY_2 } }),
    ).not.toBeNull();
    const completedMonth = await t.prisma.accountingSyncMonth.findUnique({
      where: { connectionId_period: { connectionId: connId, period: LAST_PERIOD } },
    });
    expect(completedMonth).not.toBeNull();
    // Added at review: a run that finishes clears the request it served.
    const doneConn = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(doneConn.syncRequestedAt).toBeNull();

    // Held lease: job skips it, and Sync now -> 409 SYNC_RUNNING
    await t.prisma.accountingConnection.update({
      where: { id: connId },
      data: { leaseUntil: new Date(Date.now() + 5 * 60_000), syncRequestedAt: new Date() },
    });
    const busy = await post(admin, '/accounting/quickbooks/sync', {}, 409);
    expect(busy.error.code).toBe('SYNC_RUNNING');
    const skipped = await syncService.runDue();
    expect(skipped.claimed).toBe(0);

    // Clear lease & test nightly run (after 03:00 Nairobi, lastRunAt before today's 03:00)
    const today0300 = new Date(`${TODAY}T03:00:00+03:00`);
    await t.prisma.accountingConnection.update({
      where: { id: connId },
      data: {
        leaseUntil: null,
        syncRequestedAt: null,
        lastRunAt: new Date(today0300.getTime() - 60 * 60_000),
      },
    });
    // Added at review: not before 03:00.
    const early = await syncService.runDue({ now: new Date(today0300.getTime() - 5 * 60_000) });
    expect(early.claimed).toBe(0);
    // Added at review: a nightly run (no request) stopped by a 429 stays due.
    await createTenancyAndInvoice(admin, LAST_DAY_3, KES(9_000));
    fake.failCreateWith429OnceOnDay = LAST_DAY_3;
    const nightly = await syncService.runDue({ now: new Date(today0300.getTime() + 5 * 60_000) });
    expect(nightly.processed).toBe(1);
    const afterNightly = await t.prisma.accountingConnection.findUniqueOrThrow({
      where: { id: connId },
    });
    expect(afterNightly.syncRequestedAt).not.toBeNull();
    await syncService.runDue();
    expect(
      await t.prisma.accountingSyncDay.findFirst({ where: { orgId: adminOrgId, day: LAST_DAY_3 } }),
    ).not.toBeNull();

    // Lock LAST_PERIOD (which is already complete) -> next run does NOT read LAST_PERIOD
    const suToken = await stepUp(t, admin, ADMIN_PHONE);
    await post(admin, '/accounting/locks', { throughPeriod: LAST_PERIOD }, 201, {
      'X-Step-Up': suToken,
    });

    const spy = vi.spyOn(accountingService, 'loadMonthJournal');
    await post(admin, '/accounting/quickbooks/sync', {});
    await syncService.runDue();
    expect(spy.mock.calls.some((c) => c[0] === LAST_PERIOD)).toBe(false);

    // "Send again" for LAST_PERIOD clears AccountingSyncMonth and reads LAST_PERIOD again
    spy.mockClear();
    await post(admin, '/accounting/quickbooks/sync', { period: LAST_PERIOD });
    await syncService.runDue();
    expect(spy.mock.calls.some((c) => c[0] === LAST_PERIOD)).toBe(true);
    spy.mockRestore();
  });

  // -------------------------------------------------------------------------
  // 14. Permissions: accounting:view, property-limited staff, step-up, cross-org isolation
  // -------------------------------------------------------------------------
  it('14. enforces permissions, property scope, step-up on connect/disconnect, and cross-org isolation', async () => {
    await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    await post(admin, '/accounting/quickbooks/accounts/create', {});
    await syncService.runDue();
    const adminStatus = await get(admin, '/accounting/quickbooks');
    const runId = adminStatus.data.runs[0].id as string;

    // Role with accounting:view only
    const viewerRole = await post(
      admin,
      '/roles',
      { name: 'Book Viewer', permissions: ['accounting:view'] },
      201,
    );
    await post(
      admin,
      '/users/invitations',
      {
        firstName: 'View',
        lastName: 'Only',
        email: 'viewer@sync.test',
        roleId: viewerRole.data.id,
      },
      201,
    );
    const viewer = await acceptInvite(t, 'viewer@sync.test');

    await get(viewer, '/accounting/quickbooks', 200);
    await get(viewer, `/accounting/quickbooks/runs/${runId}`, 200);
    await post(viewer, '/accounting/quickbooks/sync', {}, 403);
    await put(viewer, '/accounting/quickbooks/settings', { syncFrom: LAST_PERIOD }, 403);
    await post(viewer, '/accounting/quickbooks/disconnect', {}, 403);

    // Property-limited staff -> 403 even with accounting:view & accounting:manage
    const prop = await post(
      admin,
      '/properties',
      { name: 'Scoped Prop', code: 'SCP', location: 'Nairobi' },
      201,
    );
    const scopedRole = await post(
      admin,
      '/roles',
      { name: 'Scoped Manager', permissions: ['accounting:view', 'accounting:manage'] },
      201,
    );
    await post(
      admin,
      '/users/invitations',
      {
        firstName: 'Scoped',
        lastName: 'Staff',
        email: 'scoped@sync.test',
        roleId: scopedRole.data.id,
        propertyIds: [prop.data.id],
      },
      201,
    );
    const scoped = await acceptInvite(t, 'scoped@sync.test');
    await get(scoped, '/accounting/quickbooks', 403);
    await post(scoped, '/accounting/quickbooks/sync', {}, 403);

    // Connect and disconnect require step-up
    await post(admin, '/accounting/quickbooks/connect', { syncFrom: LAST_PERIOD }, 403);
    await post(admin, '/accounting/quickbooks/disconnect', {}, 403);

    // Another organisation never sees this org's connection or runs
    const { owner: otherAdmin } = await onboardOrg(t, pa, {
      name: 'Other Org',
      kind: 'LANDLORD',
      ownerEmail: 'other-sync@hodi.invalid',
      ownerPhone: '+254727500099',
    });
    const otherStatus = await get(otherAdmin, '/accounting/quickbooks');
    expect(otherStatus.data.connection).toBeNull();
    await get(otherAdmin, `/accounting/quickbooks/runs/${runId}`, 404);

    // Settings update validates 24-month window
    const tooOld = addMonthsToPeriod(CUR_PERIOD, -25);
    await put(admin, '/accounting/quickbooks/settings', { syncFrom: tooOld }, 422);
    const okSettings = await put(admin, '/accounting/quickbooks/settings', {
      syncFrom: PREV_PERIOD,
    });
    expect(okSettings.data.connection.syncFrom).toBe(PREV_PERIOD);
  });

  it('15. a 401 that survives the retry is recorded on the connection, which stays connected', async () => {
    await createTenancyAndInvoice(admin, LAST_DAY_1, KES(7_000));
    const cb = await connectCompany(admin, 'realm-kes-1', LAST_PERIOD);
    const connId = cb.data.connection.id as string;
    fake.failAllCallsWith401 = true;
    await syncService.runDue();
    const row = await t.prisma.accountingConnection.findUniqueOrThrow({ where: { id: connId } });
    expect(row.status).toBe('CONNECTED');
    expect(row.lastError).toBeTruthy();
    expect(row.syncRequestedAt).toBeNull();
    expect((await syncService.runDue()).claimed).toBe(0);
  });
});

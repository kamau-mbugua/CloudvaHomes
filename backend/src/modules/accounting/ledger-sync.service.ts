import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AccountingProvider } from '../../generated/prisma/client.js';
import {
  currentContext,
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { PERIOD, periodOf, todayInNairobi } from '../billing/billing-math.js';
import { requireAllProperties } from '../portfolio/property-scope.js';
import { AccountingService } from './accounting.service.js';
import { bankAccountCodes, sha256Hex } from './journal-export.js';
import {
  LedgerApiError,
  LedgerAuthError,
  LedgerTransientError,
  type LedgerAdapter,
} from './ledger-adapter.js';
import {
  MAX_RETRY_AFTER_SECONDS,
  dailySummaries,
  dayIdempotencyKey,
  dayPayloadHash,
  filterSyncableDays,
  isDayBalanced,
  isValidSyncFrom,
  listPeriodsBetween,
  matchExternalAccounts,
  monthsToSync,
  nairobiThreeAmUtc,
  needsTokenRefresh,
  previousDay,
  type NormalizedExternalAccount,
} from './ledger-sync.js';
import type {
  LedgerAccountsDto,
  LedgerConnectDto,
  LedgerSettingsDto,
  LedgerSyncDto,
} from './ledger-sync.dto.js';
import { boundaryAt } from './period-lock.js';
import { QuickBooksAdapter } from './quickbooks.adapter.js';
import { XeroAdapter } from './xero.adapter.js';

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_JOB_MS = 4 * 60 * 1000;
const REFRESH_TX_TIMEOUT_MS = 20_000;

@Injectable()
export class LedgerSyncService {
  private readonly log = new Logger(LedgerSyncService.name);
  private readonly adapters: Record<AccountingProvider, LedgerAdapter>;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly accounting: AccountingService,
    private readonly qbo: QuickBooksAdapter,
    private readonly xero: XeroAdapter,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.adapters = {
      QUICKBOOKS: this.qbo,
      XERO: this.xero,
    };
  }

  private adapter(provider: AccountingProvider): LedgerAdapter {
    return this.adapters[provider];
  }

  availableProviders(): AccountingProvider[] {
    const out: AccountingProvider[] = [];
    if (this.qbo.isConfigured()) out.push('QUICKBOOKS');
    if (this.xero.isConfigured()) out.push('XERO');
    return out;
  }

  private assertProviderAvailable(provider: AccountingProvider) {
    const ad = this.adapter(provider);
    if (!ad.isConfigured()) {
      throw new AppError(
        422,
        'ACCOUNTING_NOT_CONFIGURED',
        `${ad.displayName} is not configured on this server.`,
      );
    }
  }

  private tokenContext(orgId: string, connectionId: string): string {
    return `${orgId}:accounting.${connectionId}.tokens`;
  }

  private encryptTokens(
    orgId: string,
    connectionId: string,
    tokens: StoredTokens,
  ): Uint8Array<ArrayBuffer> {
    const buf = this.cipher.encrypt(JSON.stringify(tokens), this.tokenContext(orgId, connectionId));
    return Uint8Array.from(buf);
  }

  private decryptTokens(orgId: string, connectionId: string, enc: Uint8Array): StoredTokens {
    const raw = this.cipher.decrypt(Buffer.from(enc), this.tokenContext(orgId, connectionId));
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    if (!parsed.accessToken || !parsed.refreshToken) {
      throw new Error('Malformed encrypted accounting token payload');
    }
    return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken };
  }

  private redirectUri(provider: AccountingProvider): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}${this.adapter(provider).callbackPath}`;
  }

  private async findActiveConnection() {
    return this.db.accountingConnection.findFirst({
      where: {
        status: { in: ['CONNECTED', 'NEEDS_RECONNECT'] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async requireActiveConnection() {
    const conn = await this.findActiveConnection();
    if (!conn) {
      throw AppError.notFound('Accounting connection');
    }
    return conn;
  }

  private formatConnection(conn: {
    id: string;
    provider: AccountingProvider;
    companyName: string;
    status: string;
    syncFrom: string;
    syncRequestedAt: Date | null;
    leaseUntil: Date | null;
    lastRunAt: Date | null;
    lastError: string | null;
    createdAt: Date;
  }) {
    const now = new Date();
    return {
      id: conn.id,
      provider: conn.provider,
      companyName: conn.companyName,
      status: conn.status,
      syncFrom: conn.syncFrom,
      syncRequestedAt: conn.syncRequestedAt ? conn.syncRequestedAt.toISOString() : null,
      running: Boolean(conn.leaseUntil && conn.leaseUntil > now),
      lastRunAt: conn.lastRunAt ? conn.lastRunAt.toISOString() : null,
      lastError: conn.lastError,
      createdAt: conn.createdAt.toISOString(),
    };
  }

  private formatRun(r: {
    id: string;
    trigger: string;
    startedById: string | null;
    startedAt: Date;
    finishedAt: Date | null;
    created: number;
    updated: number;
    deleted: number;
    failed: number;
    error: string | null;
  }) {
    return {
      id: r.id,
      trigger: r.trigger,
      startedById: r.startedById,
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      created: r.created,
      updated: r.updated,
      deleted: r.deleted,
      failed: r.failed,
      error: r.error,
    };
  }

  async getStatus() {
    requireAllProperties();
    const providers = {
      QUICKBOOKS: { available: this.qbo.isConfigured() },
      XERO: { available: this.xero.isConfigured() },
    };

    const conn = await this.findActiveConnection();
    if (!conn) {
      return {
        providers,
        connection: null,
        accounts: [],
        months: [],
        runs: [],
      };
    }

    const [{ chart, appliedEvents }, links, syncMonths, runs] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.db.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        orderBy: { code: 'asc' },
      }),
      this.db.accountingSyncMonth.findMany({
        where: { connectionId: conn.id },
        orderBy: { period: 'asc' },
      }),
      this.db.accountingSyncRun.findMany({
        where: { connectionId: conn.id },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 20,
      }),
    ]);

    const linkByCode = new Map(links.map((l) => [l.code, l]));
    const monthByPeriod = new Map(syncMonths.map((m) => [m.period, m]));
    const currentPeriod = periodOf(todayInNairobi());
    const lockedThrough = boundaryAt(appliedEvents, new Date());

    const accounts = chart.accounts.map((a) => {
      const link = linkByCode.get(a.code);
      return {
        code: a.code,
        name: a.name,
        type: a.type,
        externalId: link?.externalId ?? null,
        externalCode: link?.externalCode ?? null,
        externalName: link?.externalName ?? null,
      };
    });

    const months = listPeriodsBetween(conn.syncFrom, currentPeriod).map((period) => {
      const row = monthByPeriod.get(period);
      return {
        period,
        completedAt: row ? row.completedAt.toISOString() : null,
        locked: Boolean(lockedThrough && period <= lockedThrough),
      };
    });

    return {
      providers,
      connection: this.formatConnection(conn),
      accounts,
      months,
      runs: runs.map((r) => this.formatRun(r)),
    };
  }

  async connect(provider: AccountingProvider, dto: LedgerConnectDto) {
    requireAllProperties();
    requireStepUp();
    this.assertProviderAvailable(provider);

    const ctx = orgContext();
    const currentPeriod = periodOf(todayInNairobi());
    const existing = await this.findActiveConnection();
    const syncFrom = dto.syncFrom ?? existing?.syncFrom ?? currentPeriod;

    if (!isValidSyncFrom(syncFrom, currentPeriod)) {
      throw AppError.fieldInvalid(
        'syncFrom',
        'Sync-from month must be within the 24 latest months and not in the future.',
      );
    }

    const rawState = randomBytes(32).toString('base64url');
    const stateHash = sha256Hex(rawState);
    const expiresAt = new Date(Date.now() + ATTEMPT_TTL_MS);
    const action =
      provider === 'QUICKBOOKS' ? 'accounting.quickbooks.connect' : 'accounting.xero.connect';

    await this.db.$transaction(async (tx) => {
      await tx.accountingConnectAttempt.create({
        data: {
          orgId: ctx.orgId,
          userId: ctx.userId,
          stateHash,
          syncFrom,
          expiresAt,
        },
      });
      await this.audit.record(
        {
          action,
          entity: 'organization',
          entityId: ctx.orgId,
          after: { provider, syncFrom },
        },
        tx,
      );
    });

    const url = this.adapter(provider).authorizeUrl(rawState, this.redirectUri(provider));
    return { url };
  }

  async callback(
    provider: AccountingProvider,
    dto: { code: string; state: string; realmId?: string },
  ) {
    requireAllProperties();
    this.assertProviderAvailable(provider);

    const ad = this.adapter(provider);
    const ctx = orgContext();
    const now = new Date();
    const stateHash = sha256Hex(dto.state);

    const attempt = await this.db.accountingConnectAttempt.findUnique({
      where: { stateHash },
    });

    const expiredMsg =
      provider === 'QUICKBOOKS'
        ? 'This QuickBooks link has expired. Start again.'
        : 'This Xero link has expired. Start again.';

    if (
      !attempt ||
      attempt.orgId !== ctx.orgId ||
      attempt.userId !== ctx.userId ||
      attempt.usedAt !== null ||
      attempt.expiresAt <= now
    ) {
      throw new AppError(422, 'ACCOUNTING_STATE_INVALID', expiredMsg);
    }

    // Mark the state used atomically before doing anything else (single-use).
    const marked = await this.db.accountingConnectAttempt.updateMany({
      where: { id: attempt.id, usedAt: null },
      data: { usedAt: now },
    });
    if (marked.count !== 1) {
      throw new AppError(422, 'ACCOUNTING_STATE_INVALID', expiredMsg);
    }

    // Pre-check for QuickBooks (where realmId is known before exchanging the code) and also
    // for cross-provider conflicts before spending a token exchange.
    const activeBefore = await this.findActiveConnection();
    if (activeBefore) {
      const sameCompany =
        activeBefore.provider === provider &&
        dto.realmId !== undefined &&
        activeBefore.externalTenantId === dto.realmId;
      if (activeBefore.provider !== provider || (dto.realmId !== undefined && !sameCompany)) {
        throw new AppError(
          409,
          'ACCOUNTING_CONNECTED',
          `Disconnect ${activeBefore.companyName} first.`,
        );
      }
    }

    const result = await ad.connect({
      code: dto.code,
      redirectUri: this.redirectUri(provider),
      realmId: dto.realmId,
    });

    // Re-check active connection now that externalTenantId is known (essential for Xero).
    const active = await this.findActiveConnection();
    if (
      active &&
      (active.provider !== provider || active.externalTenantId !== result.externalTenantId)
    ) {
      try {
        await ad.revoke(result.tokens.refreshToken);
      } catch (err) {
        this.log.warn(
          `Failed to revoke ${ad.displayName} token after conflict: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      throw new AppError(409, 'ACCOUNTING_CONNECTED', `Disconnect ${active.companyName} first.`);
    }

    const currency = (result.homeCurrency ?? '').toUpperCase();
    if (currency !== 'KES') {
      try {
        await ad.revoke(result.tokens.refreshToken);
      } catch (err) {
        this.log.warn(
          `Failed to revoke ${ad.displayName} token after currency mismatch: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      throw new AppError(
        422,
        'ACCOUNTING_CURRENCY_MISMATCH',
        `This ${ad.displayName} company keeps its books in ${result.homeCurrency ?? 'another currency'}. KodiHQ sends shillings.`,
      );
    }

    const externalAccounts = await ad.listAccounts(
      result.tokens.accessToken,
      result.externalTenantId,
    );
    const { chart } = await this.accounting.loadChartAndLocks();

    const accessExpiresAt = new Date(now.getTime() + result.tokens.expiresInSeconds * 1000);
    const refreshExpiresAt =
      result.tokens.refreshExpiresInSeconds !== null
        ? new Date(now.getTime() + result.tokens.refreshExpiresInSeconds * 1000)
        : null;
    const action =
      provider === 'QUICKBOOKS' ? 'accounting.quickbooks.callback' : 'accounting.xero.callback';

    const saved = await this.db.$transaction(async (tx) => {
      const existing = await tx.accountingConnection.findUnique({
        where: {
          orgId_provider_externalTenantId: {
            orgId: ctx.orgId,
            provider,
            externalTenantId: result.externalTenantId,
          },
        },
      });

      let conn;
      if (existing) {
        const tokensEnc = this.encryptTokens(ctx.orgId, existing.id, {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
        });
        conn = await tx.accountingConnection.update({
          where: { id: existing.id },
          data: {
            companyName: result.companyName,
            status: 'CONNECTED',
            tokensEnc,
            accessExpiresAt,
            refreshExpiresAt,
            syncFrom: attempt.syncFrom,
            syncRequestedAt: now,
            lastError: null,
            connectedById: ctx.userId,
            disconnectedById: null,
            disconnectedAt: null,
          },
        });
      } else {
        const created = await tx.accountingConnection.create({
          data: {
            orgId: ctx.orgId,
            provider,
            externalTenantId: result.externalTenantId,
            companyName: result.companyName,
            status: 'CONNECTED',
            accessExpiresAt,
            refreshExpiresAt,
            syncFrom: attempt.syncFrom,
            syncRequestedAt: now,
            connectedById: ctx.userId,
          },
        });
        const tokensEnc = this.encryptTokens(ctx.orgId, created.id, {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
        });
        conn = await tx.accountingConnection.update({
          where: { id: created.id },
          data: { tokensEnc },
        });
      }

      const existingLinks = await tx.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true },
      });
      const existingCodes = new Set(existingLinks.map((l) => l.code));
      const matches = matchExternalAccounts(chart.accounts, externalAccounts, existingCodes);
      if (matches.length > 0) {
        await tx.accountingAccountLink.createMany({
          data: matches.map((m) => ({
            orgId: ctx.orgId,
            connectionId: conn.id,
            code: m.code,
            externalId: m.externalId,
            externalCode: m.externalCode,
            externalName: m.externalName,
          })),
        });
      }

      await this.audit.record(
        {
          action,
          entity: 'accounting_connection',
          entityId: conn.id,
          after: {
            provider,
            companyName: conn.companyName,
            externalTenantId: conn.externalTenantId,
            syncFrom: conn.syncFrom,
            reused: Boolean(existing),
            matchedCount: matches.length,
          },
        },
        tx,
      );

      return conn;
    });

    return { connection: this.formatConnection(saved) };
  }

  async updateSettings(dto: LedgerSettingsDto) {
    requireAllProperties();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const currentPeriod = periodOf(todayInNairobi());
    if (!isValidSyncFrom(dto.syncFrom, currentPeriod)) {
      throw AppError.fieldInvalid(
        'syncFrom',
        'Sync-from month must be within the 24 latest months and not in the future.',
      );
    }

    const updated = await this.db.$transaction(async (tx) => {
      const next = await tx.accountingConnection.update({
        where: { id: conn.id },
        data: { syncFrom: dto.syncFrom },
      });
      await this.audit.record(
        {
          action: 'accounting.ledger.settings',
          entity: 'accounting_connection',
          entityId: conn.id,
          before: { provider: conn.provider, syncFrom: conn.syncFrom },
          after: { provider: conn.provider, syncFrom: dto.syncFrom },
        },
        tx,
      );
      return next;
    });

    return { connection: this.formatConnection(updated) };
  }

  async listExternalAccounts() {
    requireAllProperties();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    const all = await this.withValidToken(conn, ad, (accessToken) =>
      ad.listAccounts(accessToken, conn.externalTenantId),
    );
    const accounts = all
      .filter((a) => a.usable)
      .sort((a, b) => {
        const ca = a.code ?? '';
        const cb = b.code ?? '';
        if (ca && cb && ca !== cb) return ca < cb ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    return { accounts };
  }

  async putAccounts(dto: LedgerAccountsDto) {
    requireAllProperties();
    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    const [{ chart }, externalAccounts] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.withValidToken(conn, ad, (accessToken) =>
        ad.listAccounts(accessToken, conn.externalTenantId),
      ),
    ]);

    const chartCodes = new Set(chart.accounts.map((a) => a.code));
    const extById = new Map(externalAccounts.map((a) => [a.id, a]));

    for (const item of dto.links) {
      if (!chartCodes.has(item.code)) {
        throw AppError.fieldInvalid('links', `Unknown KodiHQ account code ${item.code}`);
      }
      if (item.externalId !== null) {
        const ext = extById.get(item.externalId);
        if (!ext) {
          throw AppError.fieldInvalid(
            'links',
            `${ad.displayName} account ${item.externalId} was not found.`,
          );
        }
        if (!ext.usable) {
          throw AppError.fieldInvalid(
            'links',
            ext.unusableReason ?? `${ad.displayName} account ${ext.name} cannot be used.`,
          );
        }
      }
    }

    await this.db.$transaction(async (tx) => {
      const before = await tx.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true, externalId: true, externalCode: true, externalName: true },
        orderBy: { code: 'asc' },
      });

      for (const item of dto.links) {
        if (item.externalId === null) {
          await tx.accountingAccountLink.deleteMany({
            where: { connectionId: conn.id, code: item.code },
          });
        } else {
          const ext = extById.get(item.externalId)!;
          await tx.accountingAccountLink.upsert({
            where: { connectionId_code: { connectionId: conn.id, code: item.code } },
            create: {
              orgId: ctx.orgId,
              connectionId: conn.id,
              code: item.code,
              externalId: ext.id,
              externalCode: ext.code,
              externalName: ext.name,
            },
            update: {
              externalId: ext.id,
              externalCode: ext.code,
              externalName: ext.name,
            },
          });
        }
      }

      const after = await tx.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true, externalId: true, externalCode: true, externalName: true },
        orderBy: { code: 'asc' },
      });

      await this.audit.record(
        {
          action: 'accounting.ledger.accounts',
          entity: 'accounting_connection',
          entityId: conn.id,
          before: { provider: conn.provider, links: before },
          after: { provider: conn.provider, links: after },
        },
        tx,
      );
    });

    const status = await this.getStatus();
    return { accounts: status.accounts };
  }

  async matchAccounts() {
    requireAllProperties();
    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    const [{ chart }, existingLinks, externalAccounts] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.db.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true },
      }),
      this.withValidToken(conn, ad, (accessToken) =>
        ad.listAccounts(accessToken, conn.externalTenantId),
      ),
    ]);

    const existingCodes = new Set(existingLinks.map((l) => l.code));
    const matches = matchExternalAccounts(chart.accounts, externalAccounts, existingCodes);

    if (matches.length > 0) {
      await this.db.$transaction(async (tx) => {
        await tx.accountingAccountLink.createMany({
          data: matches.map((m) => ({
            orgId: ctx.orgId,
            connectionId: conn.id,
            code: m.code,
            externalId: m.externalId,
            externalCode: m.externalCode,
            externalName: m.externalName,
          })),
        });
        await this.audit.record(
          {
            action: 'accounting.ledger.accounts_match',
            entity: 'accounting_connection',
            entityId: conn.id,
            after: {
              provider: conn.provider,
              matchedCount: matches.length,
              codes: matches.map((m) => m.code),
            },
          },
          tx,
        );
      });
    }

    const status = await this.getStatus();
    return { matchedCount: matches.length, accounts: status.accounts };
  }

  async createMissingAccounts() {
    requireAllProperties();
    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    const [{ chart }, existingLinks] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.db.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true },
      }),
    ]);

    const existingCodes = new Set(existingLinks.map((l) => l.code));
    const bankCodes = bankAccountCodes(chart);
    const missing = chart.accounts.filter((a) => !existingCodes.has(a.code));

    let createdCount = 0;
    const errors: { code: string; name: string; message: string }[] = [];

    for (const acc of missing) {
      try {
        const created = await this.withValidToken(conn, ad, (accessToken) =>
          ad.createAccount(accessToken, conn.externalTenantId, {
            code: acc.code,
            name: acc.name,
            kodiType: acc.type,
            isBankCode: bankCodes.has(acc.code),
          }),
        );
        await this.db.accountingAccountLink.create({
          data: {
            orgId: ctx.orgId,
            connectionId: conn.id,
            code: acc.code,
            externalId: created.id,
            externalCode: created.code,
            externalName: created.name,
          },
        });
        createdCount += 1;
      } catch (err) {
        if (err instanceof LedgerApiError) {
          errors.push({ code: acc.code, name: acc.name, message: err.message });
          continue;
        }
        throw err;
      }
    }

    if (createdCount > 0 || errors.length > 0) {
      await this.audit.record({
        action: 'accounting.ledger.accounts_create',
        entity: 'accounting_connection',
        entityId: conn.id,
        after: { provider: conn.provider, createdCount, failedCount: errors.length },
      });
    }

    const status = await this.getStatus();
    return { createdCount, errors, accounts: status.accounts };
  }

  async requestSync(dto: LedgerSyncDto) {
    requireAllProperties();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    if (conn.status === 'NEEDS_RECONNECT') {
      throw new AppError(
        422,
        'ACCOUNTING_RECONNECT_REQUIRED',
        `${ad.displayName} needs you to connect again. Nothing is being sent.`,
      );
    }

    const now = new Date();
    if (conn.leaseUntil && conn.leaseUntil > now) {
      throw new AppError(409, 'SYNC_RUNNING', `A ${ad.displayName} sync is already running.`);
    }

    const currentPeriod = periodOf(todayInNairobi(now));
    if (dto.period !== undefined) {
      if (!PERIOD.test(dto.period) || dto.period < conn.syncFrom || dto.period > currentPeriod) {
        throw AppError.fieldInvalid(
          'period',
          'Month must be on or after the sync-from month and not in the future.',
        );
      }
    }

    await this.db.$transaction(async (tx) => {
      if (dto.period) {
        await tx.accountingSyncMonth.deleteMany({
          where: { connectionId: conn.id, period: dto.period },
        });
      }
      await tx.accountingConnection.update({
        where: { id: conn.id },
        data: { syncRequestedAt: now },
      });
      await this.audit.record(
        {
          action: 'accounting.ledger.sync',
          entity: 'accounting_connection',
          entityId: conn.id,
          after: { provider: conn.provider, period: dto.period ?? null },
        },
        tx,
      );
    });

    return { queued: true };
  }

  async getRunEvents(runId: string) {
    requireAllProperties();
    const run = await this.db.accountingSyncRun.findUnique({
      where: { id: runId },
    });
    if (!run) {
      throw AppError.notFound('Sync run');
    }
    const events = await this.db.accountingSyncEvent.findMany({
      where: { runId: run.id },
      orderBy: [{ day: 'asc' }, { createdAt: 'asc' }],
    });
    return {
      run: this.formatRun(run),
      events: events.map((e) => ({
        id: e.id,
        day: e.day,
        action: e.action,
        message: e.message,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async disconnect() {
    requireAllProperties();
    requireStepUp();

    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    this.assertProviderAvailable(conn.provider);

    const ad = this.adapter(conn.provider);
    if (conn.tokensEnc) {
      try {
        const tokens = this.decryptTokens(ctx.orgId, conn.id, conn.tokensEnc);
        await ad.revoke(tokens.refreshToken);
      } catch (err) {
        this.log.warn(
          `Failed to revoke ${ad.displayName} token on disconnect (${conn.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.accountingConnection.update({
        where: { id: conn.id },
        data: {
          status: 'DISCONNECTED',
          tokensEnc: null,
          accessExpiresAt: null,
          refreshExpiresAt: null,
          syncRequestedAt: null,
          leaseUntil: null,
          lastError: null,
          disconnectedById: ctx.userId,
          disconnectedAt: now,
        },
      });
      await this.audit.record(
        {
          action: 'accounting.ledger.disconnect',
          entity: 'accounting_connection',
          entityId: conn.id,
          after: {
            provider: conn.provider,
            companyName: conn.companyName,
            externalTenantId: conn.externalTenantId,
          },
        },
        tx,
      );
    });

    return { disconnected: true };
  }

  // -------------------------------------------------------------------------
  // Token refresh with row lock & 401 single retry
  // -------------------------------------------------------------------------

  private async getValidAccessToken(
    conn: {
      id: string;
      orgId: string;
      status: string;
      tokensEnc: Uint8Array | null;
      accessExpiresAt: Date | null;
    },
    ad: LedgerAdapter,
    opts?: { force?: boolean; failedAccessToken?: string },
  ): Promise<string> {
    const now = new Date();
    if (!opts?.force && conn.tokensEnc && !needsTokenRefresh(conn.accessExpiresAt, now)) {
      return this.decryptTokens(conn.orgId, conn.id, conn.tokensEnc).accessToken;
    }

    // Never throw inside $transaction on invalid_grant, or Postgres rolls back the NEEDS_RECONNECT update.
    type RefreshOutcome =
      | { ok: true; accessToken: string }
      | { ok: false; reason: 'invalid_grant' | 'reconnect'; message: string };

    const outcome = await this.db.$transaction<RefreshOutcome>(
      async (tx) => {
        const rows = await tx.$queryRaw<
          {
            id: string;
            status: string;
            tokensEnc: Uint8Array | null;
            accessExpiresAt: Date | null;
            refreshExpiresAt: Date | null;
          }[]
        >`
          SELECT id, status, "tokensEnc", "accessExpiresAt", "refreshExpiresAt"
          FROM "accounting_connections"
          WHERE id = ${conn.id}::uuid AND "orgId" = ${conn.orgId}::uuid
          FOR UPDATE
        `;
        const fresh = rows[0];
        if (!fresh || fresh.status !== 'CONNECTED' || !fresh.tokensEnc) {
          return {
            ok: false,
            reason: 'reconnect',
            message: `${ad.displayName} needs you to connect again. Nothing is being sent.`,
          };
        }

        const currentTokens = this.decryptTokens(conn.orgId, conn.id, fresh.tokensEnc);
        const txNow = new Date();

        if (!opts?.force && !needsTokenRefresh(fresh.accessExpiresAt, txNow)) {
          return { ok: true, accessToken: currentTokens.accessToken };
        }
        if (
          opts?.force &&
          opts.failedAccessToken &&
          currentTokens.accessToken !== opts.failedAccessToken
        ) {
          return { ok: true, accessToken: currentTokens.accessToken };
        }

        try {
          const refreshed = await ad.refresh(currentTokens.refreshToken);
          const nextEnc = this.encryptTokens(conn.orgId, conn.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken,
          });
          await tx.accountingConnection.update({
            where: { id: conn.id },
            data: {
              tokensEnc: nextEnc,
              accessExpiresAt: new Date(txNow.getTime() + refreshed.expiresInSeconds * 1000),
              refreshExpiresAt:
                refreshed.refreshExpiresInSeconds !== null
                  ? new Date(txNow.getTime() + refreshed.refreshExpiresInSeconds * 1000)
                  : fresh.refreshExpiresAt,
            },
          });
          return { ok: true, accessToken: refreshed.accessToken };
        } catch (err) {
          if (err instanceof LedgerAuthError && err.kind === 'invalid_grant') {
            const msg = `${ad.displayName} access expired. Connect again to resume syncing.`;
            await tx.accountingConnection.update({
              where: { id: conn.id },
              data: {
                status: 'NEEDS_RECONNECT',
                lastError: msg,
                syncRequestedAt: null,
              },
            });
            return { ok: false, reason: 'invalid_grant', message: msg };
          }
          throw err;
        }
      },
      { timeout: REFRESH_TX_TIMEOUT_MS },
    );

    if (!outcome.ok) {
      throw new LedgerAuthError('invalid_grant', outcome.message);
    }
    return outcome.accessToken;
  }

  private async withValidToken<T>(
    conn: {
      id: string;
      orgId: string;
      status: string;
      tokensEnc: Uint8Array | null;
      accessExpiresAt: Date | null;
    },
    ad: LedgerAdapter,
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    if (conn.status !== 'CONNECTED') {
      throw new AppError(
        422,
        'ACCOUNTING_RECONNECT_REQUIRED',
        `${ad.displayName} needs you to connect again. Nothing is being sent.`,
      );
    }
    const token = await this.getValidAccessToken(conn, ad);
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof LedgerAuthError && err.kind === 'unauthorized') {
        const refreshed = await this.getValidAccessToken(conn, ad, {
          force: true,
          failedAccessToken: token,
        });
        return fn(refreshed);
      }
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Scheduled & manual sync job (POST /internal/jobs/accounting-sync)
  // -------------------------------------------------------------------------

  async runDue(opts?: { now?: Date; maxRunMs?: number; limit?: number }) {
    // Plan review change 1: check availability per provider; claim only configured providers.
    const available = this.availableProviders();
    if (available.length === 0) {
      return { claimed: 0, processed: 0 };
    }

    const now = opts?.now ?? new Date();
    const maxRunMs = opts?.maxRunMs ?? DEFAULT_MAX_JOB_MS;
    const limit = opts?.limit ?? 20;
    const todayNairobi = todayInNairobi(now);
    const threeAmUtc = nairobiThreeAmUtc(todayNairobi);
    const leaseUntil = new Date(now.getTime() + LEASE_MS);

    const claimed = await withoutOrgScope(async () => {
      return this.prisma.$queryRaw<{ id: string; orgId: string; syncRequestedAt: Date | null }[]>`
        WITH due AS (
          SELECT id, "orgId", "syncRequestedAt"
          FROM "accounting_connections"
          WHERE status = 'CONNECTED'
            AND provider::text = ANY(${available}::text[])
            AND ("leaseUntil" IS NULL OR "leaseUntil" <= ${now})
            AND (
              "syncRequestedAt" IS NOT NULL
              OR (${now} >= ${threeAmUtc} AND ("lastRunAt" IS NULL OR "lastRunAt" < ${threeAmUtc}))
            )
          ORDER BY ("syncRequestedAt" IS NULL) ASC, "syncRequestedAt" ASC NULLS LAST, "lastRunAt" ASC NULLS FIRST
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "accounting_connections" c
        SET "leaseUntil" = ${leaseUntil}
        FROM due
        WHERE c.id = due.id
        RETURNING c.id, c."orgId", due."syncRequestedAt"
      `;
    });

    const jobStartMs = Date.now();
    const deadlineMs = jobStartMs + maxRunMs;
    let processed = 0;

    for (let i = 0; i < claimed.length; i++) {
      const item = claimed[i];
      if (Date.now() >= deadlineMs) {
        const remainingIds = claimed.slice(i).map((c) => c.id);
        await withoutOrgScope(() =>
          this.prisma.accountingConnection.updateMany({
            where: { id: { in: remainingIds } },
            data: { leaseUntil: null },
          }),
        );
        break;
      }

      const trigger = item.syncRequestedAt ? 'MANUAL' : 'SCHEDULED';
      await runWithContext(emptyContext({ orgId: item.orgId }), () =>
        this.syncConnection(item.id, trigger, {
          runStartedAt: now,
          deadlineMs,
        }),
      );
      processed += 1;
    }

    return { claimed: claimed.length, processed };
  }

  private async syncConnection(
    connectionId: string,
    trigger: 'SCHEDULED' | 'MANUAL',
    opts: { runStartedAt: Date; deadlineMs: number },
  ) {
    const orgId = currentContext()?.orgId;
    if (!orgId) return;
    const conn = await this.db.accountingConnection.findUnique({
      where: { id: connectionId },
    });
    if (!conn || conn.status !== 'CONNECTED') {
      await this.db.accountingConnection.updateMany({
        where: { id: connectionId },
        data: { leaseUntil: null },
      });
      return;
    }

    const ad = this.adapter(conn.provider);
    if (!ad.isConfigured()) {
      await this.db.accountingConnection.updateMany({
        where: { id: connectionId },
        data: { leaseUntil: null },
      });
      return;
    }

    const run = await this.db.accountingSyncRun.create({
      data: {
        orgId,
        connectionId: conn.id,
        trigger,
        startedAt: opts.runStartedAt,
      },
    });

    let created = 0;
    let updated = 0;
    let deleted = 0;
    let failed = 0;
    let runError: string | null = null;
    let stoppedEarly = false;
    let retryAfterSeconds: number | null = null;
    let needsReconnectSaved = false;

    const recordEvent = async (
      day: string,
      action: 'CREATED' | 'UPDATED' | 'DELETED' | 'FAILED',
      message?: string,
    ) => {
      await this.db.accountingSyncEvent.create({
        data: {
          orgId,
          runId: run.id,
          day,
          action,
          message: message ?? null,
        },
      });
    };

    const markForbiddenReconnect = async (message: string) => {
      await this.db.accountingConnection.update({
        where: { id: conn.id },
        data: {
          status: 'NEEDS_RECONNECT',
          lastError: message,
          syncRequestedAt: null,
        },
      });
      needsReconnectSaved = true;
    };

    try {
      const [{ chart, appliedEvents }, links, existingDays, existingMonths] = await Promise.all([
        this.accounting.loadChartAndLocks(),
        this.db.accountingAccountLink.findMany({ where: { connectionId: conn.id } }),
        this.db.accountingSyncDay.findMany({ where: { connectionId: conn.id } }),
        this.db.accountingSyncMonth.findMany({ where: { connectionId: conn.id } }),
      ]);

      // Xero requires the run's live account list once to get current AccountCodes & usability.
      let liveAccountsById: Map<string, NormalizedExternalAccount> | null = null;
      if (ad.requiresLiveAccountsOnRun) {
        const liveAccounts = await this.withValidToken(conn, ad, (accessToken) =>
          ad.listAccounts(accessToken, conn.externalTenantId),
        );
        liveAccountsById = new Map(liveAccounts.map((a) => [a.id, a]));
      }

      const todayNairobi = todayInNairobi(opts.runStartedAt);
      const yesterdayNairobi = previousDay(todayNairobi);
      const currentPeriod = periodOf(todayNairobi);
      const lockedThrough = boundaryAt(appliedEvents, opts.runStartedAt);
      const completedPeriods = new Set(existingMonths.map((m) => m.period));

      const linksByCode = new Map(links.map((l) => [l.code, l.externalId]));
      const linkRowByCode = new Map(links.map((l) => [l.code, l]));
      const accountNameByCode = new Map(chart.accounts.map((a) => [a.code, a.name]));
      const syncDayByDay = new Map(existingDays.map((d) => [d.day, d]));

      const months = monthsToSync({
        syncFrom: conn.syncFrom,
        currentPeriod,
        lockedThrough,
        completedPeriods,
      });

      const firstAllowedDay = `${conn.syncFrom}-01`;

      for (const period of months) {
        if (Date.now() >= opts.deadlineMs) {
          stoppedEarly = true;
          break;
        }

        // Load each eligible month at most once per run.
        const entries = await this.accounting.loadMonthJournal(period, chart, appliedEvents);
        const summaries = filterSyncableDays(dailySummaries(entries), conn.syncFrom, todayNairobi);
        const activeDaysInMonth = new Set(summaries.map((s) => s.day));

        const emptiedDays = existingDays
          .filter(
            (d) =>
              d.day.startsWith(`${period}-`) &&
              d.day >= firstAllowedDay &&
              d.day <= yesterdayNairobi &&
              !activeDaysInMonth.has(d.day),
          )
          .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

        let monthFailed = false;
        let monthStoppedEarly = false;

        for (const summary of summaries) {
          if (Date.now() >= opts.deadlineMs) {
            stoppedEarly = true;
            monthStoppedEarly = true;
            break;
          }

          if (!isDayBalanced(summary.lines)) {
            failed += 1;
            monthFailed = true;
            await recordEvent(summary.day, 'FAILED', 'Daily summary does not balance.');
            continue;
          }

          const missingCodes: string[] = [];
          const seenMissing = new Set<string>();
          for (const l of summary.lines) {
            if (!linksByCode.has(l.accountCode) && !seenMissing.has(l.accountCode)) {
              seenMissing.add(l.accountCode);
              missingCodes.push(l.accountCode);
            }
          }
          if (missingCodes.length > 0) {
            const label = missingCodes
              .map((c) => {
                const name = accountNameByCode.get(c);
                return name ? `${c} ${name}` : c;
              })
              .join(', ');
            failed += 1;
            monthFailed = true;
            await recordEvent(summary.day, 'FAILED', `Map these accounts first: ${label}`);
            continue;
          }

          // For providers that resolve live account codes (Xero), verify every mapped account is still usable.
          const externalCodesByCode = new Map<string, string>();
          if (liveAccountsById) {
            let unusableError: string | null = null;
            for (const l of summary.lines) {
              if (externalCodesByCode.has(l.accountCode)) continue;
              const extId = linksByCode.get(l.accountCode)!;
              const live = liveAccountsById.get(extId);
              if (!live) {
                const savedName = linkRowByCode.get(l.accountCode)?.externalName ?? extId;
                unusableError = `${ad.displayName} account ${savedName} can't take journals: Account not found in ${ad.displayName}.`;
                break;
              }
              if (!live.usable || !live.code) {
                unusableError = `${ad.displayName} account ${live.name} can't take journals: ${live.unusableReason ?? 'Account is not usable'}.`;
                break;
              }
              externalCodesByCode.set(l.accountCode, live.code);
            }
            if (unusableError) {
              failed += 1;
              monthFailed = true;
              await recordEvent(summary.day, 'FAILED', unusableError);
              continue;
            }
          }

          const hash = dayPayloadHash(summary.day, summary.lines, linksByCode);
          const existing = syncDayByDay.get(summary.day);
          if (existing && existing.hash === hash) {
            continue;
          }

          const entryInput = {
            day: summary.day,
            lines: summary.lines,
            externalIdsByCode: linksByCode,
            externalCodesByCode,
          };

          try {
            if (!existing) {
              const createKey = dayIdempotencyKey({
                operation: 'create',
                connectionId: conn.id,
                day: summary.day,
                hash,
              });
              const res = await this.withValidToken(conn, ad, (accessToken) =>
                ad.createEntry(accessToken, conn.externalTenantId, entryInput, {
                  create: createKey,
                }),
              );
              const savedDay = await this.db.accountingSyncDay.create({
                data: {
                  orgId,
                  connectionId: conn.id,
                  day: summary.day,
                  externalId: res.externalId,
                  syncToken: res.syncToken,
                  hash,
                },
              });
              syncDayByDay.set(summary.day, savedDay);
              created += 1;
              await recordEvent(summary.day, 'CREATED');
            } else {
              const updateKey = dayIdempotencyKey({
                operation: 'update',
                connectionId: conn.id,
                day: summary.day,
                hash,
                externalId: existing.externalId,
              });
              const voidKey = dayIdempotencyKey({
                operation: 'void',
                connectionId: conn.id,
                day: summary.day,
                hash,
                externalId: existing.externalId,
              });
              // A recreate names the entry it replaces, so a day changed back to an earlier
              // version never reuses that version's first create (which would return the old entry).
              const recreateKey = dayIdempotencyKey({
                operation: 'create',
                connectionId: conn.id,
                day: summary.day,
                hash,
                externalId: existing.externalId,
              });
              const res = await this.withValidToken(conn, ad, (accessToken) =>
                ad.updateEntry(
                  accessToken,
                  conn.externalTenantId,
                  { externalId: existing.externalId, syncToken: existing.syncToken },
                  entryInput,
                  { create: recreateKey, update: updateKey, void: voidKey },
                ),
              );
              const savedDay = await this.db.accountingSyncDay.update({
                where: { id: existing.id },
                data: {
                  externalId: res.externalId,
                  syncToken: res.syncToken,
                  hash,
                  sentAt: new Date(),
                },
              });
              syncDayByDay.set(summary.day, savedDay);
              updated += 1;
              await recordEvent(summary.day, 'UPDATED');
            }
          } catch (err) {
            if (err instanceof LedgerAuthError) {
              runError = err.message;
              if (err.kind === 'invalid_grant') {
                needsReconnectSaved = true;
              } else if (err.kind === 'forbidden') {
                await markForbiddenReconnect(err.message);
              }
              monthStoppedEarly = true;
              break;
            }
            if (err instanceof LedgerTransientError) {
              stoppedEarly = true;
              monthStoppedEarly = true;
              runError = err.message;
              retryAfterSeconds = err.retryAfterSeconds ?? null;
              break;
            }
            failed += 1;
            monthFailed = true;
            await recordEvent(
              summary.day,
              'FAILED',
              err instanceof Error ? err.message : `${ad.displayName} sync failed for this day.`,
            );
          }
        }

        if (!monthStoppedEarly && !needsReconnectSaved && !runError) {
          for (const emptied of emptiedDays) {
            if (Date.now() >= opts.deadlineMs) {
              stoppedEarly = true;
              monthStoppedEarly = true;
              break;
            }
            const voidKey = dayIdempotencyKey({
              operation: 'void',
              connectionId: conn.id,
              day: emptied.day,
              hash: 'empty',
              externalId: emptied.externalId,
            });
            try {
              await this.withValidToken(conn, ad, (accessToken) =>
                ad.deleteEntry(
                  accessToken,
                  conn.externalTenantId,
                  { externalId: emptied.externalId, syncToken: emptied.syncToken },
                  { create: voidKey, void: voidKey },
                ),
              );
              await this.db.accountingSyncDay.delete({ where: { id: emptied.id } });
              syncDayByDay.delete(emptied.day);
              deleted += 1;
              await recordEvent(emptied.day, 'DELETED');
            } catch (err) {
              if (err instanceof LedgerAuthError) {
                runError = err.message;
                if (err.kind === 'invalid_grant') {
                  needsReconnectSaved = true;
                } else if (err.kind === 'forbidden') {
                  await markForbiddenReconnect(err.message);
                }
                monthStoppedEarly = true;
                break;
              }
              if (err instanceof LedgerTransientError) {
                stoppedEarly = true;
                monthStoppedEarly = true;
                runError = err.message;
                retryAfterSeconds = err.retryAfterSeconds ?? null;
                break;
              }
              failed += 1;
              monthFailed = true;
              await recordEvent(
                emptied.day,
                'FAILED',
                err instanceof Error
                  ? err.message
                  : `Failed to remove emptied ${ad.displayName} entry.`,
              );
            }
          }
        }

        if (needsReconnectSaved || stoppedEarly || runError) {
          break;
        }

        if (monthFailed) {
          await this.db.accountingSyncMonth.deleteMany({
            where: { connectionId: conn.id, period },
          });
        } else if (period < currentPeriod) {
          await this.db.accountingSyncMonth.upsert({
            where: { connectionId_period: { connectionId: conn.id, period } },
            create: {
              orgId,
              connectionId: conn.id,
              period,
              completedAt: new Date(),
            },
            update: { completedAt: new Date() },
          });
        }
      }
    } catch (err) {
      if (err instanceof LedgerAuthError) {
        if (err.kind === 'invalid_grant') {
          needsReconnectSaved = true;
        } else if (err.kind === 'forbidden') {
          await markForbiddenReconnect(err.message);
        }
      } else if (err instanceof LedgerTransientError) {
        stoppedEarly = true;
        retryAfterSeconds = err.retryAfterSeconds ?? null;
      }
      runError = err instanceof Error ? err.message : String(err);
      this.log.error(`Accounting sync run ${run.id} (${conn.provider}) failed: ${runError}`);
    } finally {
      const finishedAt = new Date();
      await this.db.accountingSyncRun.update({
        where: { id: run.id },
        data: {
          finishedAt,
          created,
          updated,
          deleted,
          failed,
          error: runError,
        },
      });

      const currentConn = await this.db.accountingConnection.findUnique({
        where: { id: conn.id },
        select: { status: true, syncRequestedAt: true },
      });

      if (currentConn && currentConn.status === 'CONNECTED' && !needsReconnectSaved) {
        let nextSyncRequestedAt: Date | null = currentConn.syncRequestedAt;
        if (stoppedEarly) {
          if (nextSyncRequestedAt === null) {
            nextSyncRequestedAt = finishedAt;
          }
        } else if (
          currentConn.syncRequestedAt !== null &&
          currentConn.syncRequestedAt <= opts.runStartedAt
        ) {
          nextSyncRequestedAt = null;
        }

        // Honour Retry-After by holding the lease until then (capped at 24h).
        const nextLeaseUntil =
          stoppedEarly && retryAfterSeconds !== null
            ? new Date(
                finishedAt.getTime() + Math.min(retryAfterSeconds, MAX_RETRY_AFTER_SECONDS) * 1000,
              )
            : null;

        await this.db.accountingConnection.update({
          where: { id: conn.id },
          data: {
            leaseUntil: nextLeaseUntil,
            lastRunAt: finishedAt,
            lastError: runError,
            syncRequestedAt: nextSyncRequestedAt,
          },
        });
      } else {
        await this.db.accountingConnection.updateMany({
          where: { id: conn.id },
          data: {
            leaseUntil: null,
            lastRunAt: finishedAt,
          },
        });
      }
    }
  }
}

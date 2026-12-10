import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  currentContext,
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { toMajorString } from '../../common/money/money.js';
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
import { boundaryAt } from './period-lock.js';
import {
  dailySummaries,
  dayPayloadHash,
  filterSyncableDays,
  isDayBalanced,
  isDisallowedQboAccountType,
  isValidSyncFrom,
  listPeriodsBetween,
  matchExternalAccounts,
  monthsToSync,
  nairobiThreeAmUtc,
  needsTokenRefresh,
  previousDay,
  qboAccountType,
  qboDocNumber,
  qboPrivateNote,
} from './qbo-sync.js';
import {
  QuickBooksApiError,
  QuickBooksAuthError,
  QuickBooksClient,
  QuickBooksNotFoundError,
  QuickBooksStaleTokenError,
  QuickBooksTransientError,
  type QuickBooksJournalEntryInput,
} from './quickbooks.client.js';
import type {
  QuickBooksAccountsDto,
  QuickBooksCallbackDto,
  QuickBooksConnectDto,
  QuickBooksSettingsDto,
  QuickBooksSyncDto,
} from './quickbooks-sync.dto.js';

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;
const DEFAULT_MAX_JOB_MS = 4 * 60 * 1000;
const REFRESH_TX_TIMEOUT_MS = 20_000;

@Injectable()
export class QuickBooksSyncService {
  private readonly log = new Logger(QuickBooksSyncService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly accounting: AccountingService,
    private readonly client: QuickBooksClient,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  isAvailable(): boolean {
    return this.client.isConfigured();
  }

  private assertAvailable() {
    if (!this.isAvailable()) {
      throw new AppError(
        422,
        'ACCOUNTING_NOT_CONFIGURED',
        'QuickBooks Online is not configured on this server.',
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
      throw new Error('Malformed encrypted QuickBooks token payload');
    }
    return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken };
  }

  private redirectUri(): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/app/accounting/quickbooks`;
  }

  private async findActiveConnection() {
    return this.db.accountingConnection.findFirst({
      where: {
        provider: 'QUICKBOOKS',
        status: { in: ['CONNECTED', 'NEEDS_RECONNECT'] },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async requireActiveConnection() {
    const conn = await this.findActiveConnection();
    if (!conn) {
      throw AppError.notFound('QuickBooks connection');
    }
    return conn;
  }

  private formatConnection(conn: {
    id: string;
    provider: string;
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
    if (!this.isAvailable()) {
      return {
        available: false,
        connection: null,
        accounts: [],
        months: [],
        runs: [],
      };
    }

    const conn = await this.findActiveConnection();
    if (!conn) {
      return {
        available: true,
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
      available: true,
      connection: this.formatConnection(conn),
      accounts,
      months,
      runs: runs.map((r) => this.formatRun(r)),
    };
  }

  async connect(dto: QuickBooksConnectDto) {
    requireAllProperties();
    requireStepUp();
    this.assertAvailable();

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
          action: 'accounting.quickbooks.connect',
          entity: 'organization',
          entityId: ctx.orgId,
          after: { syncFrom },
        },
        tx,
      );
    });

    const url = this.client.buildAuthorizeUrl({
      state: rawState,
      redirectUri: this.redirectUri(),
    });
    return { url };
  }

  async callback(dto: QuickBooksCallbackDto) {
    requireAllProperties();
    this.assertAvailable();

    const ctx = orgContext();
    const now = new Date();
    const stateHash = sha256Hex(dto.state);

    const attempt = await this.db.accountingConnectAttempt.findUnique({
      where: { stateHash },
    });

    if (
      !attempt ||
      attempt.orgId !== ctx.orgId ||
      attempt.userId !== ctx.userId ||
      attempt.usedAt !== null ||
      attempt.expiresAt <= now
    ) {
      throw new AppError(
        422,
        'ACCOUNTING_STATE_INVALID',
        'This QuickBooks link has expired. Start again.',
      );
    }

    // Mark the state used atomically before doing anything else (single-use).
    const marked = await this.db.accountingConnectAttempt.updateMany({
      where: { id: attempt.id, usedAt: null },
      data: { usedAt: now },
    });
    if (marked.count !== 1) {
      throw new AppError(
        422,
        'ACCOUNTING_STATE_INVALID',
        'This QuickBooks link has expired. Start again.',
      );
    }

    // Check if another company is currently active for this org.
    const active = await this.findActiveConnection();
    if (active && active.externalTenantId !== dto.realmId) {
      throw new AppError(409, 'ACCOUNTING_CONNECTED', `Disconnect ${active.companyName} first.`);
    }

    const tokens = await this.client.exchangeCode({
      code: dto.code,
      redirectUri: this.redirectUri(),
    });

    const prefs = await this.client.getPreferences(tokens.accessToken, dto.realmId);
    const currency = (prefs.homeCurrency ?? '').toUpperCase();
    if (currency !== 'KES') {
      try {
        await this.client.revokeToken(tokens.refreshToken);
      } catch (err) {
        this.log.warn(
          `Failed to revoke QuickBooks token after currency mismatch: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      throw new AppError(
        422,
        'ACCOUNTING_CURRENCY_MISMATCH',
        `This QuickBooks company keeps its books in ${prefs.homeCurrency ?? 'another currency'}. KodiHQ sends shillings.`,
      );
    }

    const info = await this.client.getCompanyInfo(tokens.accessToken, dto.realmId);
    const externalAccounts = await this.client.listAccounts(tokens.accessToken, dto.realmId);
    const { chart } = await this.accounting.loadChartAndLocks();

    const accessExpiresAt = new Date(now.getTime() + tokens.expiresInSeconds * 1000);
    const refreshExpiresAt = new Date(now.getTime() + tokens.refreshExpiresInSeconds * 1000);

    const saved = await this.db.$transaction(async (tx) => {
      const existing = await tx.accountingConnection.findUnique({
        where: {
          orgId_provider_externalTenantId: {
            orgId: ctx.orgId,
            provider: 'QUICKBOOKS',
            externalTenantId: dto.realmId,
          },
        },
      });

      let conn;
      if (existing) {
        const tokensEnc = this.encryptTokens(ctx.orgId, existing.id, {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
        });
        conn = await tx.accountingConnection.update({
          where: { id: existing.id },
          data: {
            companyName: info.companyName,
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
            provider: 'QUICKBOOKS',
            externalTenantId: dto.realmId,
            companyName: info.companyName,
            status: 'CONNECTED',
            accessExpiresAt,
            refreshExpiresAt,
            syncFrom: attempt.syncFrom,
            syncRequestedAt: now,
            connectedById: ctx.userId,
          },
        });
        const tokensEnc = this.encryptTokens(ctx.orgId, created.id, {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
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
            externalName: m.externalName,
          })),
        });
      }

      await this.audit.record(
        {
          action: 'accounting.quickbooks.callback',
          entity: 'accounting_connection',
          entityId: conn.id,
          after: {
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

  async updateSettings(dto: QuickBooksSettingsDto) {
    requireAllProperties();
    this.assertAvailable();

    const conn = await this.requireActiveConnection();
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
          action: 'accounting.quickbooks.settings',
          entity: 'accounting_connection',
          entityId: conn.id,
          before: { syncFrom: conn.syncFrom },
          after: { syncFrom: dto.syncFrom },
        },
        tx,
      );
      return next;
    });

    return { connection: this.formatConnection(updated) };
  }

  async listExternalAccounts() {
    requireAllProperties();
    this.assertAvailable();

    const conn = await this.requireActiveConnection();
    const all = await this.withValidToken(conn, (accessToken) =>
      this.client.listAccounts(accessToken, conn.externalTenantId),
    );
    const accounts = all
      .filter((a) => a.active && !isDisallowedQboAccountType(a.accountType))
      .sort((a, b) => {
        const na = a.acctNum ?? '';
        const nb = b.acctNum ?? '';
        if (na && nb && na !== nb) return na < nb ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    return { accounts };
  }

  async putAccounts(dto: QuickBooksAccountsDto) {
    requireAllProperties();
    this.assertAvailable();

    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    const [{ chart }, externalAccounts] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.withValidToken(conn, (accessToken) =>
        this.client.listAccounts(accessToken, conn.externalTenantId),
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
            `QuickBooks account ${item.externalId} was not found.`,
          );
        }
        if (isDisallowedQboAccountType(ext.accountType)) {
          throw AppError.fieldInvalid(
            'links',
            `QuickBooks ${ext.accountType} accounts cannot be used for daily summary journals because QuickBooks requires a customer or vendor on every line.`,
          );
        }
      }
    }

    await this.db.$transaction(async (tx) => {
      const before = await tx.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true, externalId: true, externalName: true },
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
              externalName: ext.name,
            },
            update: {
              externalId: ext.id,
              externalName: ext.name,
            },
          });
        }
      }

      const after = await tx.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true, externalId: true, externalName: true },
        orderBy: { code: 'asc' },
      });

      await this.audit.record(
        {
          action: 'accounting.quickbooks.accounts',
          entity: 'accounting_connection',
          entityId: conn.id,
          before: { links: before },
          after: { links: after },
        },
        tx,
      );
    });

    const status = await this.getStatus();
    return { accounts: status.accounts };
  }

  async matchAccounts() {
    requireAllProperties();
    this.assertAvailable();

    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
    const [{ chart }, existingLinks, externalAccounts] = await Promise.all([
      this.accounting.loadChartAndLocks(),
      this.db.accountingAccountLink.findMany({
        where: { connectionId: conn.id },
        select: { code: true },
      }),
      this.withValidToken(conn, (accessToken) =>
        this.client.listAccounts(accessToken, conn.externalTenantId),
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
            externalName: m.externalName,
          })),
        });
        await this.audit.record(
          {
            action: 'accounting.quickbooks.accounts_match',
            entity: 'accounting_connection',
            entityId: conn.id,
            after: { matchedCount: matches.length, codes: matches.map((m) => m.code) },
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
    this.assertAvailable();

    const ctx = orgContext();
    const conn = await this.requireActiveConnection();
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
      const accountType = qboAccountType(acc.code, acc.type, bankCodes);
      try {
        const created = await this.withValidToken(conn, (accessToken) =>
          this.client.createAccount(accessToken, conn.externalTenantId, {
            name: acc.name,
            accountType,
          }),
        );
        await this.db.accountingAccountLink.create({
          data: {
            orgId: ctx.orgId,
            connectionId: conn.id,
            code: acc.code,
            externalId: created.id,
            externalName: created.name,
          },
        });
        createdCount += 1;
      } catch (err) {
        if (err instanceof QuickBooksApiError) {
          errors.push({ code: acc.code, name: acc.name, message: err.message });
          continue;
        }
        throw err;
      }
    }

    if (createdCount > 0 || errors.length > 0) {
      await this.audit.record({
        action: 'accounting.quickbooks.accounts_create',
        entity: 'accounting_connection',
        entityId: conn.id,
        after: { createdCount, failedCount: errors.length },
      });
    }

    const status = await this.getStatus();
    return { createdCount, errors, accounts: status.accounts };
  }

  async requestSync(dto: QuickBooksSyncDto) {
    requireAllProperties();
    this.assertAvailable();

    const conn = await this.requireActiveConnection();
    if (conn.status === 'NEEDS_RECONNECT') {
      throw new AppError(
        422,
        'ACCOUNTING_RECONNECT_REQUIRED',
        'QuickBooks needs you to connect again. Nothing is being sent.',
      );
    }

    const now = new Date();
    if (conn.leaseUntil && conn.leaseUntil > now) {
      throw new AppError(409, 'SYNC_RUNNING', 'A QuickBooks sync is already running.');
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
          action: 'accounting.quickbooks.sync',
          entity: 'accounting_connection',
          entityId: conn.id,
          after: { period: dto.period ?? null },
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
    this.assertAvailable();

    const ctx = orgContext();
    const conn = await this.requireActiveConnection();

    if (conn.tokensEnc) {
      try {
        const tokens = this.decryptTokens(ctx.orgId, conn.id, conn.tokensEnc);
        await this.client.revokeToken(tokens.refreshToken);
      } catch (err) {
        this.log.warn(
          `Failed to revoke QuickBooks token on disconnect (${conn.id}): ${err instanceof Error ? err.message : String(err)}`,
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
          action: 'accounting.quickbooks.disconnect',
          entity: 'accounting_connection',
          entityId: conn.id,
          after: {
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
    opts?: { force?: boolean; failedAccessToken?: string },
  ): Promise<string> {
    const now = new Date();
    if (!opts?.force && conn.tokensEnc && !needsTokenRefresh(conn.accessExpiresAt, now)) {
      return this.decryptTokens(conn.orgId, conn.id, conn.tokensEnc).accessToken;
    }

    // Important: never throw inside $transaction on invalid_grant, or Postgres rolls back
    // the NEEDS_RECONNECT update. Return an outcome and throw after commit.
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
            message: 'QuickBooks needs you to connect again. Nothing is being sent.',
          };
        }

        const currentTokens = this.decryptTokens(conn.orgId, conn.id, fresh.tokensEnc);
        const txNow = new Date();

        // Another process already refreshed while we waited on the row lock.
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
          const refreshed = await this.client.refreshTokens(currentTokens.refreshToken);
          const nextEnc = this.encryptTokens(conn.orgId, conn.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken,
          });
          await tx.accountingConnection.update({
            where: { id: conn.id },
            data: {
              tokensEnc: nextEnc,
              accessExpiresAt: new Date(txNow.getTime() + refreshed.expiresInSeconds * 1000),
              refreshExpiresAt: new Date(
                txNow.getTime() + refreshed.refreshExpiresInSeconds * 1000,
              ),
            },
          });
          return { ok: true, accessToken: refreshed.accessToken };
        } catch (err) {
          if (err instanceof QuickBooksAuthError && err.kind === 'invalid_grant') {
            const msg = 'QuickBooks access expired. Connect again to resume syncing.';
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
      throw new QuickBooksAuthError('invalid_grant', outcome.message);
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
    fn: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    if (conn.status !== 'CONNECTED') {
      throw new AppError(
        422,
        'ACCOUNTING_RECONNECT_REQUIRED',
        'QuickBooks needs you to connect again. Nothing is being sent.',
      );
    }
    const token = await this.getValidAccessToken(conn);
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof QuickBooksAuthError && err.kind === 'unauthorized') {
        const refreshed = await this.getValidAccessToken(conn, {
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
    if (!this.isAvailable()) {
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
        // Release remaining leases immediately so the next tick can pick them up.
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
    let authRevoked = false;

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

    try {
      const [{ chart, appliedEvents }, links, existingDays, existingMonths] = await Promise.all([
        this.accounting.loadChartAndLocks(),
        this.db.accountingAccountLink.findMany({ where: { connectionId: conn.id } }),
        this.db.accountingSyncDay.findMany({ where: { connectionId: conn.id } }),
        this.db.accountingSyncMonth.findMany({ where: { connectionId: conn.id } }),
      ]);

      const todayNairobi = todayInNairobi(opts.runStartedAt);
      const yesterdayNairobi = previousDay(todayNairobi);
      const currentPeriod = periodOf(todayNairobi);
      const lockedThrough = boundaryAt(appliedEvents, opts.runStartedAt);
      const completedPeriods = new Set(existingMonths.map((m) => m.period));

      const linksByCode = new Map(links.map((l) => [l.code, l.externalId]));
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

          const hash = dayPayloadHash(summary.day, summary.lines, linksByCode);
          const existing = syncDayByDay.get(summary.day);
          if (existing && existing.hash === hash) {
            continue;
          }

          const payload: QuickBooksJournalEntryInput = {
            txnDate: summary.day,
            docNumber: qboDocNumber(summary.day),
            privateNote: qboPrivateNote(summary.day),
            lines: summary.lines.map((l) => ({
              amount: toMajorString(l.amountMinor),
              postingType: l.postingType,
              externalAccountId: linksByCode.get(l.accountCode)!,
              description: l.accountName,
            })),
          };

          try {
            if (!existing) {
              const res = await this.withValidToken(conn, (accessToken) =>
                this.client.createJournalEntry(accessToken, conn.externalTenantId, payload),
              );
              const savedDay = await this.db.accountingSyncDay.create({
                data: {
                  orgId,
                  connectionId: conn.id,
                  day: summary.day,
                  externalId: res.id,
                  syncToken: res.syncToken,
                  hash,
                },
              });
              syncDayByDay.set(summary.day, savedDay);
              created += 1;
              await recordEvent(summary.day, 'CREATED');
            } else {
              const res = await this.updateOrRecreateEntry(
                conn,
                existing.externalId,
                existing.syncToken,
                payload,
              );
              const savedDay = await this.db.accountingSyncDay.update({
                where: { id: existing.id },
                data: {
                  externalId: res.id,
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
            if (err instanceof QuickBooksAuthError) {
              authRevoked = true;
              runError = err.message;
              monthStoppedEarly = true;
              break;
            }
            if (err instanceof QuickBooksTransientError) {
              stoppedEarly = true;
              monthStoppedEarly = true;
              runError = err.message;
              break;
            }
            failed += 1;
            monthFailed = true;
            await recordEvent(
              summary.day,
              'FAILED',
              err instanceof Error ? err.message : 'QuickBooks sync failed for this day.',
            );
          }
        }

        if (!monthStoppedEarly && !authRevoked) {
          for (const emptied of emptiedDays) {
            if (Date.now() >= opts.deadlineMs) {
              stoppedEarly = true;
              monthStoppedEarly = true;
              break;
            }
            try {
              await this.deleteRemoteEntry(conn, emptied.externalId, emptied.syncToken);
              await this.db.accountingSyncDay.delete({ where: { id: emptied.id } });
              syncDayByDay.delete(emptied.day);
              deleted += 1;
              await recordEvent(emptied.day, 'DELETED');
            } catch (err) {
              if (err instanceof QuickBooksAuthError) {
                authRevoked = true;
                runError = err.message;
                monthStoppedEarly = true;
                break;
              }
              if (err instanceof QuickBooksTransientError) {
                stoppedEarly = true;
                monthStoppedEarly = true;
                runError = err.message;
                break;
              }
              failed += 1;
              monthFailed = true;
              await recordEvent(
                emptied.day,
                'FAILED',
                err instanceof Error ? err.message : 'Failed to delete emptied QuickBooks entry.',
              );
            }
          }
        }

        if (authRevoked || stoppedEarly) {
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
      if (err instanceof QuickBooksAuthError) {
        authRevoked = true;
      } else if (err instanceof QuickBooksTransientError) {
        stoppedEarly = true;
      }
      runError = err instanceof Error ? err.message : String(err);
      this.log.error(`QuickBooks sync run ${run.id} failed: ${runError}`);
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

      // A refused refresh has already set NEEDS_RECONNECT. A 401 that survives the retry
      // leaves the connection CONNECTED, so its error and request are handled like any other.
      if (currentConn && currentConn.status === 'CONNECTED') {
        let nextSyncRequestedAt: Date | null = currentConn.syncRequestedAt;
        if (stoppedEarly) {
          // Keep the connection due so the next 5-minute tick continues where we stopped.
          if (nextSyncRequestedAt === null) {
            nextSyncRequestedAt = finishedAt;
          }
        } else if (
          currentConn.syncRequestedAt !== null &&
          currentConn.syncRequestedAt <= opts.runStartedAt
        ) {
          nextSyncRequestedAt = null;
        }

        await this.db.accountingConnection.update({
          where: { id: conn.id },
          data: {
            leaseUntil: null,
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

  private async updateOrRecreateEntry(
    conn: {
      id: string;
      orgId: string;
      externalTenantId: string;
      status: string;
      tokensEnc: Uint8Array | null;
      accessExpiresAt: Date | null;
    },
    externalId: string,
    syncToken: string,
    payload: QuickBooksJournalEntryInput,
  ) {
    try {
      return await this.withValidToken(conn, (accessToken) =>
        this.client.updateJournalEntry(accessToken, conn.externalTenantId, {
          ...payload,
          id: externalId,
          syncToken,
        }),
      );
    } catch (err) {
      if (err instanceof QuickBooksStaleTokenError) {
        const current = await this.withValidToken(conn, (accessToken) =>
          this.client.getJournalEntry(accessToken, conn.externalTenantId, externalId),
        );
        if (!current) {
          return this.withValidToken(conn, (accessToken) =>
            this.client.createJournalEntry(accessToken, conn.externalTenantId, payload),
          );
        }
        return this.withValidToken(conn, (accessToken) =>
          this.client.updateJournalEntry(accessToken, conn.externalTenantId, {
            ...payload,
            id: current.id,
            syncToken: current.syncToken,
          }),
        );
      }
      if (err instanceof QuickBooksNotFoundError) {
        return this.withValidToken(conn, (accessToken) =>
          this.client.createJournalEntry(accessToken, conn.externalTenantId, payload),
        );
      }
      throw err;
    }
  }

  private async deleteRemoteEntry(
    conn: {
      id: string;
      orgId: string;
      externalTenantId: string;
      status: string;
      tokensEnc: Uint8Array | null;
      accessExpiresAt: Date | null;
    },
    externalId: string,
    syncToken: string,
  ): Promise<void> {
    try {
      await this.withValidToken(conn, (accessToken) =>
        this.client.deleteJournalEntry(accessToken, conn.externalTenantId, externalId, syncToken),
      );
    } catch (err) {
      if (err instanceof QuickBooksNotFoundError) {
        return; // Already gone in QuickBooks
      }
      if (err instanceof QuickBooksStaleTokenError) {
        const current = await this.withValidToken(conn, (accessToken) =>
          this.client.getJournalEntry(accessToken, conn.externalTenantId, externalId),
        );
        if (!current) return;
        await this.withValidToken(conn, (accessToken) =>
          this.client.deleteJournalEntry(
            accessToken,
            conn.externalTenantId,
            current.id,
            current.syncToken,
          ),
        );
        return;
      }
      throw err;
    }
  }
}

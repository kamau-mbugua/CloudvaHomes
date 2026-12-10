import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import {
  LedgerApiError,
  LedgerAuthError,
  LedgerNotFoundError,
  LedgerTransientError,
  type LedgerAdapter,
  type LedgerConnectResult,
  type LedgerCreateAccountInput,
  type LedgerDayEntryInput,
  type LedgerEntryRef,
  type LedgerIdempotencyKeys,
  type LedgerTokenResponse,
} from './ledger-adapter.js';
import type { NormalizedExternalAccount } from './ledger-sync.js';
import {
  buildXeroJournalBody,
  decodeJwtAuthEventId,
  selectXeroTenant,
  xeroAccountType,
  xeroAccountUsability,
  type XeroRawAccount,
} from './xero.js';
import {
  XeroApiError,
  XeroAuthError,
  XeroClient,
  XeroNotFoundError,
  XeroTransientError,
} from './xero.client.js';

function normalizeXeroAccount(a: XeroRawAccount): NormalizedExternalAccount {
  const { usable, unusableReason } = xeroAccountUsability(a);
  return {
    id: a.accountId,
    code: a.code,
    name: a.name,
    type: a.type,
    usable,
    unusableReason,
  };
}

function wrapXeroError(err: unknown): never {
  if (err instanceof XeroAuthError) {
    throw new LedgerAuthError(err.kind, err.message);
  }
  if (err instanceof XeroNotFoundError) {
    throw new LedgerNotFoundError(err.message);
  }
  if (err instanceof XeroTransientError) {
    throw new LedgerTransientError(err.status, err.message, err.retryAfterSeconds);
  }
  if (err instanceof XeroApiError) {
    throw new LedgerApiError(err.status, err.message);
  }
  throw err;
}

function isGoneStatus(status: string | undefined): boolean {
  if (!status) return true;
  const upper = status.toUpperCase();
  return upper === 'VOIDED' || upper === 'DELETED';
}

@Injectable()
export class XeroAdapter implements LedgerAdapter {
  readonly provider = 'XERO' as const;
  readonly displayName = 'Xero';
  readonly callbackPath = '/app/accounting/xero';
  readonly requiresLiveAccountsOnRun = true;

  private readonly log = new Logger(XeroAdapter.name);

  constructor(private readonly client: XeroClient) {}

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  authorizeUrl(state: string, redirectUri: string): string {
    return this.client.buildAuthorizeUrl({ state, redirectUri });
  }

  async connect(params: { code: string; redirectUri: string }): Promise<LedgerConnectResult> {
    try {
      const tokens = await this.client.exchangeCode({
        code: params.code,
        redirectUri: params.redirectUri,
      });

      const authEventId = decodeJwtAuthEventId(tokens.accessToken);
      const connections = await this.client.listConnections(tokens.accessToken);
      const selection = selectXeroTenant(connections, authEventId);

      if (!selection.ok) {
        if (selection.reason === 'multiple') {
          for (const conn of selection.matched) {
            try {
              await this.client.deleteConnection(tokens.accessToken, conn.id);
            } catch (e) {
              this.log.warn(
                `Failed to delete Xero connection ${conn.id}: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
          }
        }
        try {
          await this.client.revokeToken(tokens.refreshToken);
        } catch (e) {
          this.log.warn(
            `Failed to revoke Xero token after tenant selection error: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        throw new AppError(
          422,
          'ACCOUNTING_TENANT_SELECTION',
          selection.reason === 'multiple'
            ? 'Choose one Xero organisation at a time.'
            : 'No Xero organisation was authorised. Start again.',
        );
      }

      const tenantId = selection.connection.tenantId;
      const org = await this.client.getOrganisation(tokens.accessToken, tenantId);

      return {
        tokens: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresInSeconds: tokens.expiresInSeconds,
          refreshExpiresInSeconds: null,
        },
        externalTenantId: tenantId,
        companyName: org.name,
        homeCurrency: org.baseCurrency,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      wrapXeroError(err);
    }
  }

  async refresh(refreshToken: string): Promise<LedgerTokenResponse> {
    try {
      const res = await this.client.refreshTokens(refreshToken);
      return {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        expiresInSeconds: res.expiresInSeconds,
        refreshExpiresInSeconds: null,
      };
    } catch (err) {
      wrapXeroError(err);
    }
  }

  async revoke(refreshToken: string): Promise<void> {
    try {
      await this.client.revokeToken(refreshToken);
    } catch (err) {
      wrapXeroError(err);
    }
  }

  async listAccounts(accessToken: string, tenantId: string): Promise<NormalizedExternalAccount[]> {
    try {
      const raw = await this.client.listAccounts(accessToken, tenantId);
      return raw.map(normalizeXeroAccount);
    } catch (err) {
      wrapXeroError(err);
    }
  }

  async createAccount(
    accessToken: string,
    tenantId: string,
    input: LedgerCreateAccountInput,
  ): Promise<NormalizedExternalAccount> {
    try {
      const created = await this.client.createAccount(accessToken, tenantId, {
        code: input.code,
        name: input.name,
        type: xeroAccountType(input.kodiType, input.isBankCode),
      });
      return normalizeXeroAccount(created);
    } catch (err) {
      wrapXeroError(err);
    }
  }

  async createEntry(
    accessToken: string,
    tenantId: string,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef> {
    try {
      const body = buildXeroJournalBody(input.day, input.lines, input.externalCodesByCode);
      const res = await this.client.createManualJournal(accessToken, tenantId, body, keys.create);
      return { externalId: res.manualJournalId, syncToken: null };
    } catch (err) {
      wrapXeroError(err);
    }
  }

  /**
   * Plan review change 2: no error-text matching.
   * - 404 -> create again.
   * - 400 -> read journal:
   *   - VOIDED, DELETED, or missing -> create again.
   *   - POSTED -> void it, then create again. If the void is refused too (e.g. lock date),
   *     fail the day with the UPDATE's message and keep the row as it was.
   */
  async updateEntry(
    accessToken: string,
    tenantId: string,
    ref: LedgerEntryRef,
    input: LedgerDayEntryInput,
    keys: LedgerIdempotencyKeys,
  ): Promise<LedgerEntryRef> {
    const body = buildXeroJournalBody(input.day, input.lines, input.externalCodesByCode);
    try {
      const res = await this.client.updateManualJournal(
        accessToken,
        tenantId,
        ref.externalId,
        body,
        keys.update ?? keys.create,
      );
      return { externalId: res.manualJournalId, syncToken: null };
    } catch (err) {
      if (err instanceof XeroNotFoundError) {
        try {
          const recreated = await this.client.createManualJournal(
            accessToken,
            tenantId,
            body,
            keys.create,
          );
          return { externalId: recreated.manualJournalId, syncToken: null };
        } catch (inner) {
          wrapXeroError(inner);
        }
      }

      if (err instanceof XeroApiError && err.status === 400) {
        const updateErrorMessage = err.message;
        let current: { manualJournalId: string; status: string } | null;
        try {
          current = await this.client.getManualJournal(accessToken, tenantId, ref.externalId);
        } catch (readErr) {
          wrapXeroError(readErr);
        }

        if (!current || isGoneStatus(current.status)) {
          try {
            const recreated = await this.client.createManualJournal(
              accessToken,
              tenantId,
              body,
              keys.create,
            );
            return { externalId: recreated.manualJournalId, syncToken: null };
          } catch (createErr) {
            wrapXeroError(createErr);
          }
        }

        if (current.status.toUpperCase() === 'POSTED') {
          try {
            await this.client.voidManualJournal(
              accessToken,
              tenantId,
              ref.externalId,
              keys.void ?? keys.create,
            );
          } catch (voidErr) {
            if (voidErr instanceof XeroApiError) {
              // Void refused too (e.g. lock date): fail the day with the UPDATE's message.
              throw new LedgerApiError(err.status, updateErrorMessage);
            }
            if (!(voidErr instanceof XeroNotFoundError)) {
              wrapXeroError(voidErr);
            }
          }

          try {
            const recreated = await this.client.createManualJournal(
              accessToken,
              tenantId,
              body,
              keys.create,
            );
            return { externalId: recreated.manualJournalId, syncToken: null };
          } catch (createErr) {
            wrapXeroError(createErr);
          }
        }

        throw new LedgerApiError(err.status, updateErrorMessage);
      }

      wrapXeroError(err);
    }
  }

  /**
   * Emptied day: void the journal. A refused void counts as done only if the journal
   * reads back as VOIDED or DELETED, or is missing (Plan review change 2).
   */
  async deleteEntry(
    accessToken: string,
    tenantId: string,
    ref: LedgerEntryRef,
    keys: LedgerIdempotencyKeys,
  ): Promise<void> {
    try {
      await this.client.voidManualJournal(
        accessToken,
        tenantId,
        ref.externalId,
        keys.void ?? keys.create,
      );
    } catch (err) {
      if (err instanceof XeroNotFoundError) {
        return;
      }
      if (err instanceof XeroApiError && err.status === 400) {
        let current: { manualJournalId: string; status: string } | null;
        try {
          current = await this.client.getManualJournal(accessToken, tenantId, ref.externalId);
        } catch (readErr) {
          wrapXeroError(readErr);
        }
        if (!current || isGoneStatus(current.status)) {
          return;
        }
        throw new LedgerApiError(err.status, err.message);
      }
      wrapXeroError(err);
    }
  }
}

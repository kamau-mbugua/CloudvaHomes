import { useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { useCan } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import {
  accountingErrorMessage,
  useLedgerConnect,
  useLedgerCreateMissingAccounts,
  useLedgerDisconnect,
  useLedgerExternalAccounts,
  useLedgerMatchAccounts,
  useLedgerRunEvents,
  useLedgerSaveAccounts,
  useLedgerStatus,
  useLedgerSync,
  useLedgerUpdateSettings,
} from './api';
import {
  PROPERTY_SCOPE_ACCOUNTING_MESSAGE,
  XERO_CLEARING_ACCOUNT_SENTENCE,
  anyLedgerProviderAvailable,
  filterAllowedExternalAccounts,
  formatExternalAccountOption,
  formatMonthFullLabel,
  isPropertyScopeError,
  lastRunSentence,
  monthSyncStatusLabel,
  needsReconnectSentence,
  providerDisplayName,
  syncFromChoices,
} from './rules';
import type {
  AccountingProvider,
  LedgerAccountRowView,
  LedgerExternalAccountView,
  LedgerProvidersAvailability,
  LedgerStatusResponse,
} from './types';

export function SyncTab() {
  const statusQ = useLedgerStatus(true);

  if (statusQ.isLoading) {
    return <TableSkeleton rows={5} label="Loading accounting sync" />;
  }
  if (statusQ.error) {
    if (isPropertyScopeError(statusQ.error)) {
      return (
        <div className="ad__tablewrap">
          <EmptyState
            title="All-properties access required"
            detail={PROPERTY_SCOPE_ACCOUNTING_MESSAGE}
          />
        </div>
      );
    }
    return (
      <div className="ad__tablewrap">
        <EmptyState
          title="Couldn't load accounting sync"
          detail={accountingErrorMessage(statusQ.error)}
        />
      </div>
    );
  }

  const data = statusQ.data?.data;
  if (!data || !anyLedgerProviderAvailable(data.providers)) {
    return (
      <div className="ad__tablewrap">
        <EmptyState
          title="Accounting sync is not configured"
          detail="Neither QuickBooks Online nor Xero is configured on this server yet."
        />
      </div>
    );
  }

  if (!data.connection) {
    return <DisconnectedView providers={data.providers} />;
  }

  return <ConnectedView data={data} />;
}

export interface DisconnectedSyncCardProps {
  providers: LedgerProvidersAvailability;
  canManage: boolean;
  syncFrom: string;
  choices: string[];
  pendingProvider: AccountingProvider | null;
  onSyncFromChange: (period: string) => void;
  onConnect: (provider: AccountingProvider) => void;
}

export function DisconnectedSyncCard({
  providers,
  canManage,
  syncFrom,
  choices,
  pendingProvider,
  onSyncFromChange,
  onConnect,
}: DisconnectedSyncCardProps) {
  return (
    <div className="ad__tablewrap" style={{ padding: '1.25rem', display: 'grid', gap: '1rem' }}>
      <div>
        <h3 style={{ margin: '0 0 0.4rem' }}>Accounting sync</h3>
        <p className="ad__sub" style={{ margin: 0, maxWidth: '42rem' }}>
          Connect QuickBooks Online or Xero once and KodiHQ will send one daily summary journal
          entry every night. Only account totals are sent — no tenant, landlord or guest names reach
          your accounting system.
        </p>
      </div>

      {canManage ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end' }}>
          <label className="ad__field" style={{ margin: 0 }}>
            <span>Send from</span>
            <select
              className="inp"
              value={syncFrom}
              onChange={(e) => onSyncFromChange(e.target.value)}
              disabled={pendingProvider !== null}
            >
              {choices.map((p) => (
                <option key={p} value={p}>
                  {formatMonthFullLabel(p)}
                </option>
              ))}
            </select>
          </label>
          {providers.QUICKBOOKS.available ? (
            <button
              type="button"
              className="btn btn--pri"
              onClick={() => onConnect('QUICKBOOKS')}
              disabled={pendingProvider !== null}
            >
              {pendingProvider === 'QUICKBOOKS' ? 'Connecting…' : 'Connect to QuickBooks'}
            </button>
          ) : null}
          {providers.XERO.available ? (
            <button
              type="button"
              className="btn btn--pri"
              onClick={() => onConnect('XERO')}
              disabled={pendingProvider !== null}
            >
              {pendingProvider === 'XERO' ? 'Connecting…' : 'Connect to Xero'}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="ad__sub" style={{ margin: 0 }}>
          Not connected to QuickBooks Online or Xero.
        </p>
      )}
    </div>
  );
}

function DisconnectedView({ providers }: { providers: LedgerProvidersAvailability }) {
  const canManage = useCan('accounting:manage');
  const toast = useToast();
  const choices = syncFromChoices();
  const [syncFrom, setSyncFrom] = useState(choices[0] ?? todayInNairobi().slice(0, 7));
  const [pendingProvider, setPendingProvider] = useState<AccountingProvider | null>(null);
  const connectMut = useLedgerConnect();

  async function onConnect(provider: AccountingProvider) {
    setPendingProvider(provider);
    try {
      const res = await connectMut.mutateAsync({ provider, syncFrom });
      window.location.assign(res.data.url);
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
      setPendingProvider(null);
    }
  }

  return (
    <DisconnectedSyncCard
      providers={providers}
      canManage={canManage}
      syncFrom={syncFrom}
      choices={choices}
      pendingProvider={pendingProvider}
      onSyncFromChange={setSyncFrom}
      onConnect={onConnect}
    />
  );
}

function ConnectedView({ data }: { data: LedgerStatusResponse }) {
  const conn = data.connection!;
  const providerName = providerDisplayName(conn.provider);
  const canManage = useCan('accounting:manage');
  const toast = useToast();
  const choices = syncFromChoices();
  const currentPeriod = todayInNairobi().slice(0, 7);

  const [syncFromDraft, setSyncFromDraft] = useState(conn.syncFrom);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const extAccountsQ = useLedgerExternalAccounts(canManage && conn.status === 'CONNECTED');
  const connectMut = useLedgerConnect();
  const settingsMut = useLedgerUpdateSettings();
  const syncMut = useLedgerSync();
  const disconnectMut = useLedgerDisconnect();

  const reconnectMsg = needsReconnectSentence(conn.status, conn.provider);
  const latestRun = data.runs[0] ?? null;
  const externalAccounts = filterAllowedExternalAccounts(extAccountsQ.data?.data.accounts ?? []);

  async function onReconnect() {
    try {
      const res = await connectMut.mutateAsync({
        provider: conn.provider,
        syncFrom: conn.syncFrom,
      });
      window.location.assign(res.data.url);
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  async function onSaveSyncFrom() {
    try {
      await settingsMut.mutateAsync({ syncFrom: syncFromDraft });
      toast.saved(`Sending from ${formatMonthFullLabel(syncFromDraft)}`);
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  async function onSyncNow(period?: string) {
    try {
      await syncMut.mutateAsync(period ? { period } : {});
      toast.saved(
        period
          ? `Queued ${formatMonthFullLabel(period)} to send again.`
          : `${providerName} sync queued.`,
      );
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  async function onDisconnect() {
    try {
      await disconnectMut.mutateAsync();
      setConfirmDisconnect(false);
      toast.saved(`Disconnected from ${providerName}.`);
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      {/* Connection status card */}
      <div className="ad__tablewrap" style={{ padding: '1.25rem', display: 'grid', gap: '0.85rem' }}>
        {reconnectMsg ? (
          <div
            className="ad__warn"
            role="alert"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
            }}
          >
            <span>{reconnectMsg}</span>
            {canManage ? (
              <button
                type="button"
                className="btn btn--pri"
                onClick={onReconnect}
                disabled={connectMut.isPending}
              >
                {connectMut.isPending ? 'Connecting…' : 'Reconnect'}
              </button>
            ) : null}
          </div>
        ) : null}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '1rem',
          }}
        >
          <div style={{ display: 'grid', gap: '0.35rem' }}>
            <h3 style={{ margin: 0 }}>
              {conn.companyName}{' '}
              <span className="pill" style={{ verticalAlign: 'middle', marginLeft: '0.35rem' }}>
                {providerName}
              </span>
            </h3>
            <p className="ad__sub" style={{ margin: 0 }}>
              Sending from {formatMonthFullLabel(conn.syncFrom)}
            </p>
            <p className="ad__sub" style={{ margin: 0 }}>
              {conn.running
                ? 'Sync running…'
                : conn.syncRequestedAt
                  ? 'Sync queued — will run shortly.'
                  : lastRunSentence(latestRun, formatDateTime)}
            </p>
            {conn.lastError && !reconnectMsg ? (
              <p className="ad__warn" style={{ margin: '0.25rem 0 0' }}>
                {conn.lastError}
              </p>
            ) : null}
          </div>

          {canManage ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn--pri"
                onClick={() => onSyncNow()}
                disabled={syncMut.isPending || conn.running || conn.status !== 'CONNECTED'}
              >
                {syncMut.isPending ? 'Queueing…' : 'Sync now'}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setConfirmDisconnect(true)}
                disabled={disconnectMut.isPending}
              >
                Disconnect
              </button>
            </div>
          ) : null}
        </div>

        {canManage ? (
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '0.5rem',
              alignItems: 'flex-end',
              paddingTop: '0.5rem',
              borderTop: '1px solid var(--bd)',
            }}
          >
            <label className="ad__field" style={{ margin: 0 }}>
              <span>Send from</span>
              <select
                className="inp"
                value={syncFromDraft}
                onChange={(e) => setSyncFromDraft(e.target.value)}
                disabled={settingsMut.isPending}
              >
                {!choices.includes(conn.syncFrom) ? (
                  <option value={conn.syncFrom}>{formatMonthFullLabel(conn.syncFrom)}</option>
                ) : null}
                {choices.map((p) => (
                  <option key={p} value={p}>
                    {formatMonthFullLabel(p)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={onSaveSyncFrom}
              disabled={settingsMut.isPending || syncFromDraft === conn.syncFrom}
            >
              {settingsMut.isPending ? 'Saving…' : 'Save month'}
            </button>
          </div>
        ) : null}

        {confirmDisconnect ? (
          <div
            className="ad__warn"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '0.75rem',
            }}
          >
            <span>
              Disconnect {conn.companyName}? Entries already sent stay in {providerName}, and KodiHQ
              will stop sending new ones.
            </span>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setConfirmDisconnect(false)}
                disabled={disconnectMut.isPending}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--danger"
                onClick={onDisconnect}
                disabled={disconnectMut.isPending}
              >
                {disconnectMut.isPending ? 'Disconnecting…' : 'Confirm disconnect'}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Accounts mapping section */}
      <AccountsSection
        provider={conn.provider}
        accounts={data.accounts}
        externalAccounts={externalAccounts}
        externalAccountsLoading={extAccountsQ.isLoading}
        canManage={canManage && conn.status === 'CONNECTED'}
      />

      {/* Months section */}
      <div className="ad__tablewrap" style={{ padding: '1.25rem', display: 'grid', gap: '0.75rem' }}>
        <h4 style={{ margin: 0 }}>Months</h4>
        <table className="tbl">
          <thead>
            <tr>
              <th>Month</th>
              <th>Status</th>
              <th style={{ textAlign: 'right' }}>Action</th>
            </tr>
          </thead>
          <tbody>
            {data.months.map((m) => (
              <tr key={m.period}>
                <td>{formatMonthFullLabel(m.period)}</td>
                <td>
                  {monthSyncStatusLabel(m, currentPeriod)}
                  {m.locked ? ' (locked)' : ''}
                </td>
                <td style={{ textAlign: 'right' }}>
                  {canManage && conn.status === 'CONNECTED' ? (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => onSyncNow(m.period)}
                      disabled={syncMut.isPending || conn.running}
                    >
                      Send again
                    </button>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Sync log section */}
      <div className="ad__tablewrap" style={{ padding: '1.25rem', display: 'grid', gap: '0.75rem' }}>
        <h4 style={{ margin: 0 }}>Sync log</h4>
        {data.runs.length === 0 ? (
          <p className="ad__sub" style={{ margin: 0 }}>
            No sync runs yet.
          </p>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>When</th>
                <th>Trigger</th>
                <th>Changes</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => {
                const isOpen = selectedRunId === r.id;
                return (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedRunId(isOpen ? null : r.id)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>{formatDateTime(r.startedAt)}</td>
                    <td>{r.trigger === 'MANUAL' ? 'Manual' : 'Scheduled'}</td>
                    <td>
                      {r.created} created, {r.updated} updated, {r.deleted} deleted
                      {r.failed > 0 ? `, ${r.failed} failed` : ''}
                    </td>
                    <td>{r.error ? r.error : r.finishedAt ? 'Done' : 'Running'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {selectedRunId ? <RunEventsPanel runId={selectedRunId} /> : null}
      </div>
    </div>
  );
}

export interface LedgerAccountsPanelProps {
  provider: AccountingProvider;
  accounts: LedgerAccountRowView[];
  externalAccounts: LedgerExternalAccountView[];
  externalAccountsLoading: boolean;
  canManage: boolean;
  draft: Record<string, string | null>;
  dirtyCount: number;
  isSaving: boolean;
  isMatching: boolean;
  isCreating: boolean;
  onSelectChange: (code: string, externalId: string | null) => void;
  onSave: () => void;
  onMatchAgain: () => void;
  onCreateMissing: () => void;
}

export function LedgerAccountsPanel({
  provider,
  accounts,
  externalAccounts,
  externalAccountsLoading,
  canManage,
  draft,
  dirtyCount,
  isSaving,
  isMatching,
  isCreating,
  onSelectChange,
  onSave,
  onMatchAgain,
  onCreateMissing,
}: LedgerAccountsPanelProps) {
  const providerName = providerDisplayName(provider);
  const usableExternal = filterAllowedExternalAccounts(externalAccounts);

  function codeValue(a: LedgerAccountRowView): string {
    if (a.code in draft) return draft[a.code] ?? '';
    return a.externalId ?? '';
  }

  const unmappedCount = accounts.filter((a) => !codeValue(a)).length;

  return (
    <div className="ad__tablewrap" style={{ padding: '1.25rem', display: 'grid', gap: '0.75rem' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
        }}
      >
        <div>
          <h4 style={{ margin: 0 }}>Accounts</h4>
          <p className="ad__sub" style={{ margin: '0.2rem 0 0', maxWidth: '46rem' }}>
            {provider === 'XERO'
              ? XERO_CLEARING_ACCOUNT_SENTENCE
              : 'Match each KodiHQ account to a QuickBooks Online account. Accounts Receivable and Accounts Payable are excluded because QuickBooks requires a customer or vendor on every line.'}
          </p>
        </div>
        {canManage ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onMatchAgain}
              disabled={isMatching || unmappedCount === 0}
            >
              {isMatching ? 'Matching…' : 'Match again'}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onCreateMissing}
              disabled={isCreating || unmappedCount === 0}
            >
              {isCreating
                ? 'Creating…'
                : `Create missing in ${provider === 'XERO' ? 'Xero' : 'QuickBooks'}`}
            </button>
            {dirtyCount > 0 ? (
              <button
                type="button"
                className="btn btn--pri btn--sm"
                onClick={onSave}
                disabled={isSaving}
              >
                {isSaving ? 'Saving…' : 'Save mappings'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <table className="tbl">
        <thead>
          <tr>
            <th>Code</th>
            <th>KodiHQ account</th>
            <th>{providerName} account</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => {
            const val = codeValue(a);
            const fallbackLabel =
              provider === 'XERO' && a.externalCode && a.externalName
                ? `${a.externalCode} ${a.externalName}`
                : (a.externalName ?? a.externalId ?? '');
            return (
              <tr key={a.code}>
                <td>
                  <code>{a.code}</code>
                </td>
                <td>{a.name}</td>
                <td>
                  {canManage ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <select
                        className="inp"
                        aria-label={`${providerName} account for ${a.code} ${a.name}`}
                        value={val}
                        disabled={externalAccountsLoading || isSaving}
                        onChange={(e) =>
                          onSelectChange(a.code, e.target.value ? e.target.value : null)
                        }
                      >
                        <option value="">Not mapped</option>
                        {a.externalId &&
                        !usableExternal.some((ext) => ext.id === a.externalId) ? (
                          <option value={a.externalId}>{fallbackLabel}</option>
                        ) : null}
                        {usableExternal.map((ext) => (
                          <option key={ext.id} value={ext.id}>
                            {formatExternalAccountOption(provider, ext)}
                          </option>
                        ))}
                      </select>
                      {!val ? (
                        <span className="pill pill--warn" style={{ whiteSpace: 'nowrap' }}>
                          Not mapped
                        </span>
                      ) : null}
                    </div>
                  ) : a.externalName ? (
                    fallbackLabel
                  ) : (
                    <span className="pill pill--warn">Not mapped</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function AccountsSection({
  provider,
  accounts,
  externalAccounts,
  externalAccountsLoading,
  canManage,
}: {
  provider: AccountingProvider;
  accounts: LedgerAccountRowView[];
  externalAccounts: LedgerExternalAccountView[];
  externalAccountsLoading: boolean;
  canManage: boolean;
}) {
  const toast = useToast();
  const providerName = providerDisplayName(provider);
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const saveMut = useLedgerSaveAccounts();
  const matchMut = useLedgerMatchAccounts();
  const createMut = useLedgerCreateMissingAccounts();

  const dirtyCodes = Object.keys(draft).filter((code) => {
    const cur = accounts.find((a) => a.code === code)?.externalId ?? null;
    return draft[code] !== cur;
  });

  async function onSave() {
    try {
      await saveMut.mutateAsync({
        links: dirtyCodes.map((code) => ({ code, externalId: draft[code] ?? null })),
      });
      setDraft({});
      toast.saved(`${providerName} account mappings saved.`);
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  async function onMatchAgain() {
    try {
      const res = await matchMut.mutateAsync();
      setDraft({});
      toast.saved(
        res.data.matchedCount > 0
          ? `Matched ${res.data.matchedCount} accounts.`
          : 'No additional accounts matched automatically.',
      );
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  async function onCreateMissing() {
    try {
      const res = await createMut.mutateAsync();
      setDraft({});
      if (res.data.errors.length > 0) {
        toast.failed(
          `Created ${res.data.createdCount} accounts. ${res.data.errors.length} failed: ${res.data.errors[0].name} (${res.data.errors[0].message})`,
        );
      } else {
        toast.saved(`Created ${res.data.createdCount} accounts in ${providerName}.`);
      }
    } catch (err) {
      toast.failed(accountingErrorMessage(err));
    }
  }

  return (
    <LedgerAccountsPanel
      provider={provider}
      accounts={accounts}
      externalAccounts={externalAccounts}
      externalAccountsLoading={externalAccountsLoading}
      canManage={canManage}
      draft={draft}
      dirtyCount={dirtyCodes.length}
      isSaving={saveMut.isPending}
      isMatching={matchMut.isPending}
      isCreating={createMut.isPending}
      onSelectChange={(code, externalId) =>
        setDraft((prev) => ({
          ...prev,
          [code]: externalId,
        }))
      }
      onSave={onSave}
      onMatchAgain={onMatchAgain}
      onCreateMissing={onCreateMissing}
    />
  );
}

function RunEventsPanel({ runId }: { runId: string }) {
  const eventsQ = useLedgerRunEvents(runId);

  if (eventsQ.isLoading) {
    return <p className="ad__sub">Loading run details…</p>;
  }
  if (eventsQ.error) {
    return <p className="ad__warn">{accountingErrorMessage(eventsQ.error)}</p>;
  }

  const events = eventsQ.data?.data.events ?? [];
  if (events.length === 0) {
    return (
      <p className="ad__sub" style={{ margin: 0 }}>
        No days changed in this run.
      </p>
    );
  }

  return (
    <div style={{ borderTop: '1px solid var(--bd)', paddingTop: '0.75rem' }}>
      <h5 style={{ margin: '0 0 0.5rem' }}>Run events</h5>
      <table className="tbl">
        <thead>
          <tr>
            <th>Day</th>
            <th>Action</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {events.map((ev) => (
            <tr key={ev.id}>
              <td>{formatDay(ev.day)}</td>
              <td>{ev.action}</td>
              <td>{ev.message ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

import { useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { useCan, useSession } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { formatPeriod, isPeriod } from '../../lib/periods';
import { useToast } from '../../lib/useToast';
import { MonthPicker } from '../billing/ui';
import { useListFilters } from '../portfolio/hooks';
import {
  accountingErrorMessage,
  useAccountingChart,
  useAccountingExports,
  useAccountingJournal,
  useAccountingLocks,
  useAccountingTrialBalance,
  useApproveUnlock,
  useBooksUnlockRule,
  useDownloadJournalExport,
  useLedgerStatus,
  useLockBooks,
  useRejectUnlock,
  useSaveAccountingChart,
  useUnlockBooks,
} from './api';
import { SyncTab } from './SyncTab';
import {
  ACCOUNT_TYPE_LABELS,
  EXPORT_FORMAT_LABELS,
  PROPERTY_SCOPE_ACCOUNTING_MESSAGE,
  anyLedgerProviderAvailable,
  canRemoveAccount,
  defaultAccountingPeriod,
  defaultPastelPeriod,
  isPropertyScopeError,
  isValidPastelPeriod,
  isValidUnlockReason,
  lockStatusSentence,
  lockableMonths,
  readAccountingTab,
  unlockTargets,
  validateChartDraft,
} from './rules';
import type { AccountingTab } from './rules';
import type {
  AccountMappingView,
  AccountType,
  AccountingChartResponse,
  AccountingLocksResponse,
  ChartAccountView,
  ExportFormatOption,
  IifDateOrder,
  JournalExportRowView,
  JournalLockStatus,
  PeriodLockEventView,
} from './types';

const TABS: { id: AccountingTab; label: string }[] = [
  { id: 'trial-balance', label: 'Trial balance' },
  { id: 'journal', label: 'Journal' },
  { id: 'chart', label: 'Chart of accounts' },
  { id: 'locks', label: 'Locks' },
];

const ACCOUNT_TYPES: AccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
const JOURNAL_PAGE_SIZE = 100;

export function AccountingPage() {
  const filters = useListFilters();
  const rawTab = readAccountingTab(filters.get('tab'));
  const rawPeriod = filters.get('period');
  const period = isPeriod(rawPeriod) ? rawPeriod : defaultAccountingPeriod();
  const ledgerStatusQ = useLedgerStatus(true);
  const showSyncTab = anyLedgerProviderAvailable(ledgerStatusQ.data?.data.providers);
  const visibleTabs = showSyncTab ? [...TABS, { id: 'sync' as const, label: 'Sync' }] : TABS;
  const tab =
    rawTab === 'sync' && !showSyncTab && !ledgerStatusQ.isLoading ? 'trial-balance' : rawTab;

  return (
    <div className="pg">
      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Accounting">
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className="pf__tab"
              onClick={() =>
                filters.setFilter({ tab: t.id === 'trial-balance' ? '' : t.id })
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab !== 'chart' && tab !== 'locks' && tab !== 'sync' ? (
          <div className="ad__filters" style={{ margin: 0 }}>
            <MonthPicker
              value={period}
              onChange={(next) => filters.setFilter({ period: next })}
              label="Month"
            />
          </div>
        ) : null}
      </div>

      {tab === 'trial-balance' ? <TrialBalanceTab period={period} /> : null}
      {tab === 'journal' ? <JournalTab period={period} /> : null}
      {tab === 'chart' ? <ChartTab /> : null}
      {tab === 'locks' ? <LocksTab /> : null}
      {tab === 'sync' ? <SyncTab /> : null}
    </div>
  );
}

function LockStatusBanner({ lock }: { lock: JournalLockStatus | null }) {
  if (!lock) return null;
  return (
    <div style={{ display: 'grid', gap: '0.5rem' }}>
      <p className="ad__sub" style={{ margin: 0 }}>
        Locked on {formatDay(lock.lockedAt.slice(0, 10))} by {lock.lockedBy.name || 'staff'}.
      </p>
      {lock.changedSinceLocked ? (
        <p className="ad__warn" role="status" style={{ margin: 0 }}>
          This month&apos;s journal has changed since it was locked: the chart, a charge, an
          agreement or a channel was edited. Export it again if your accounting system needs to
          match.
        </p>
      ) : null}
    </div>
  );
}

function AccountingQueryError({ error }: { error: unknown }) {
  if (isPropertyScopeError(error)) {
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
    <p className="ad__error" role="alert">
      {accountingErrorMessage(error)}
    </p>
  );
}

function TrialBalanceTab({ period }: { period: string }) {
  const q = useAccountingTrialBalance(period);

  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <AccountingQueryError error={q.error} />;

  const data = q.data.data;
  if (data.rows.length === 0) {
    return (
      <div style={{ display: 'grid', gap: '0.75rem' }}>
        <LockStatusBanner lock={data.lock} />
        <div className="ad__tablewrap">
          <EmptyState
            title={`No entries in ${formatPeriod(period)}`}
            detail="Invoices, payments, expenses and deposits dated in this month will appear here."
          />
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      <LockStatusBanner lock={data.lock} />
      <div className="ad__tablewrap">
        <table className="ad__table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Account</th>
              <th>Type</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.code}>
                <td><code>{r.code}</code></td>
                <td>{r.name}</td>
                <td>{ACCOUNT_TYPE_LABELS[r.type]}</td>
                <td className="num">{r.debit > 0 ? formatKES(r.debit) : '—'}</td>
                <td className="num">{r.credit > 0 ? formatKES(r.credit) : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={3}>Total</th>
              <th className="num">{formatKES(data.totals.debit)}</th>
              <th className="num">{formatKES(data.totals.credit)}</th>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

export interface JournalExportPanelProps {
  period: string;
  format: ExportFormatOption;
  pastelPeriod: string;
  dateOrder: IifDateOrder;
  entryCount: number;
  isJournalLoading: boolean;
  isDownloading: boolean;
  errorMessage: string | null;
  exports: readonly JournalExportRowView[];
  onFormatChange: (next: ExportFormatOption) => void;
  onPastelPeriodChange: (next: string) => void;
  onDateOrderChange: (next: IifDateOrder) => void;
  onDownload: () => void;
}

export function JournalExportPanel({
  period,
  format,
  pastelPeriod,
  dateOrder,
  entryCount,
  isJournalLoading,
  isDownloading,
  errorMessage,
  exports: exportRows,
  onFormatChange,
  onPastelPeriodChange,
  onDateOrderChange,
  onDownload,
}: JournalExportPanelProps) {
  const pastelInvalid = format === 'pastel' && !isValidPastelPeriod(pastelPeriod);
  const disableDownload =
    isJournalLoading || entryCount === 0 || isDownloading || pastelInvalid;

  return (
    <section
      className="ad__tablewrap"
      style={{ padding: '1rem', display: 'grid', gap: '0.85rem' }}
      aria-label="Export journal"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '0.75rem',
          alignItems: 'flex-end',
        }}
      >
        <label style={{ display: 'grid', gap: '0.25rem' }}>
          <span className="ad__sub">Format</span>
          <select
            className="nx-input"
            aria-label="Export format"
            value={format}
            onChange={(e) => onFormatChange(e.target.value as ExportFormatOption)}
          >
            <option value="csv">Generic CSV</option>
            <option value="xlsx">Excel (XLSX)</option>
            <option value="pastel">Sage Pastel</option>
            <option value="iif">QuickBooks Desktop (IIF)</option>
          </select>
        </label>

        {format === 'pastel' ? (
          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span className="ad__sub">Pastel period (1–13)</span>
            <input
              type="text"
              inputMode="numeric"
              className="nx-input"
              style={{ width: '8rem' }}
              aria-label="Pastel period (1–13)"
              value={pastelPeriod}
              onChange={(e) => onPastelPeriodChange(e.target.value)}
            />
          </label>
        ) : null}

        {format === 'iif' ? (
          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span className="ad__sub">Date order</span>
            <select
              className="nx-input"
              aria-label="Date order"
              value={dateOrder}
              onChange={(e) => onDateOrderChange(e.target.value as IifDateOrder)}
            >
              <option value="DMY">DD/MM/YYYY</option>
              <option value="MDY">MM/DD/YYYY</option>
            </select>
          </label>
        ) : null}

        <button
          type="button"
          className="nx-btn nx-btn--primary"
          disabled={disableDownload}
          onClick={onDownload}
        >
          {isDownloading ? 'Downloading…' : 'Download'}
        </button>
      </div>

      {format === 'pastel' ? (
        <p className="ad__sub" style={{ margin: 0 }}>
          The number of this month in your Pastel financial year.
        </p>
      ) : null}

      {errorMessage ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {errorMessage}
        </p>
      ) : null}

      {exportRows.length > 0 ? (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, fontSize: '0.95rem' }}>Exports of {formatPeriod(period)}</h3>
          <table className="ad__table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>Format</th>
                <th className="num">Entries</th>
                <th className="num">Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {exportRows.map((row) => (
                <tr key={row.id}>
                  <td>{formatDateTime(row.createdAt)}</td>
                  <td>{row.actor.name || '—'}</td>
                  <td>{EXPORT_FORMAT_LABELS[row.format]}</td>
                  <td className="num">{row.entryCount}</td>
                  <td className="num">{formatKES(row.totalDebit)}</td>
                  <td>
                    {row.changedSince ? (
                      <span
                        title="Records in this month changed after this export. Export again and replace it in your accounting system."
                        style={{ color: 'var(--destructive)' }}
                      >
                        Changed since
                      </span>
                    ) : (
                      <span>Up to date</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function JournalTab({ period }: { period: string }) {
  const [limit, setLimit] = useState(JOURNAL_PAGE_SIZE);
  const [format, setFormat] = useState<ExportFormatOption>('csv');
  const [pastelPeriodByMonth, setPastelPeriodByMonth] = useState<Record<string, string>>({});
  const [dateOrder, setDateOrder] = useState<IifDateOrder>('DMY');
  const [exportError, setExportError] = useState<string | null>(null);

  const q = useAccountingJournal(period);
  const exportsQ = useAccountingExports(period, !q.isError || !isPropertyScopeError(q.error));
  const download = useDownloadJournalExport(period);

  if (q.isError && isPropertyScopeError(q.error)) {
    return <AccountingQueryError error={q.error} />;
  }

  const pastelPeriod = pastelPeriodByMonth[period] ?? String(defaultPastelPeriod(period));
  const entries = q.data?.data.entries ?? [];
  const exportRows = exportsQ.data?.data.exports ?? [];

  const handleDownload = () => {
    setExportError(null);
    download.mutate(
      {
        format,
        pastelPeriod: format === 'pastel' ? Number(pastelPeriod.trim()) : undefined,
        dateOrder: format === 'iif' ? dateOrder : undefined,
      },
      {
        onError: (err) => setExportError(accountingErrorMessage(err)),
      },
    );
  };

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      <JournalExportPanel
        period={period}
        format={format}
        pastelPeriod={pastelPeriod}
        dateOrder={dateOrder}
        entryCount={entries.length}
        isJournalLoading={q.isPending}
        isDownloading={download.isPending}
        errorMessage={exportError}
        exports={exportRows}
        onFormatChange={(next) => {
          setFormat(next);
          setExportError(null);
        }}
        onPastelPeriodChange={(next) => {
          setPastelPeriodByMonth((cur) => ({ ...cur, [period]: next }));
          setExportError(null);
        }}
        onDateOrderChange={(next) => {
          setDateOrder(next);
          setExportError(null);
        }}
        onDownload={handleDownload}
      />

      {q.data?.data.lock ? <LockStatusBanner lock={q.data.data.lock} /> : null}

      {q.isPending ? (
        <TableSkeleton />
      ) : q.isError ? (
        <AccountingQueryError error={q.error} />
      ) : entries.length === 0 ? (
        <div className="ad__tablewrap">
          <EmptyState
            title={`No journal entries in ${formatPeriod(period)}`}
            detail="Choose another month to inspect its postings."
          />
        </div>
      ) : (
        <>
          <div className="ad__sub">
            Showing {Math.min(limit, entries.length)} of {entries.length} entries · Totals:{' '}
            <strong>{formatKES(q.data.data.totals.debit)}</strong> debit /{' '}
            <strong>{formatKES(q.data.data.totals.credit)}</strong> credit
          </div>

          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Entry / Account</th>
                  <th className="num">Debit</th>
                  <th className="num">Credit</th>
                </tr>
              </thead>
              <tbody>
                {entries.slice(0, limit).map((entry) => (
                  <JournalEntryRows key={`${entry.source.kind}-${entry.source.id}`} entry={entry} />
                ))}
              </tbody>
            </table>
          </div>

          {entries.length > limit ? (
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <button
                type="button"
                className="nx-btn"
                onClick={() => setLimit((cur) => cur + JOURNAL_PAGE_SIZE)}
              >
                Show more ({entries.length - limit} remaining)
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

export function JournalEntryRows({
  entry,
}: {
  entry: {
    date: string;
    source: { kind: string; id: string; number: string };
    memo: string;
    lateFrom?: string;
    lines: { code: string; name: string; debit: number; credit: number }[];
  };
}) {
  return (
    <>
      <tr style={{ background: 'var(--secondary)' }}>
        <td><strong>{entry.date}</strong></td>
        <td colSpan={3}>
          <div>
            <strong>{entry.memo}</strong>{' '}
            <span className="ad__sub">({entry.source.kind.replace(/_/g, ' ').toLowerCase()})</span>
          </div>
          {entry.lateFrom ? (
            <div className="ad__sub">dated {formatDay(entry.lateFrom)}, booked late</div>
          ) : null}
        </td>
      </tr>
      {entry.lines.map((line, i) => (
        <tr key={`${entry.source.id}-${line.code}-${i}`}>
          <td />
          <td style={{ paddingLeft: '1.5rem' }}>
            <code>{line.code}</code> {line.name}
          </td>
          <td className="num">{line.debit > 0 ? formatKES(line.debit) : '—'}</td>
          <td className="num">{line.credit > 0 ? formatKES(line.credit) : '—'}</td>
        </tr>
      ))}
    </>
  );
}

function ChartTab() {
  const canManage = useCan('accounting:manage');
  const q = useAccountingChart();
  const locksQ = useAccountingLocks(!q.isError || !isPropertyScopeError(q.error));

  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <AccountingQueryError error={q.error} />;

  const hasLocks = Boolean(locksQ.data?.data.throughPeriod);

  return (
    <div style={{ display: 'grid', gap: '1rem' }}>
      {hasLocks ? (
        <p className="ad__warn" role="status" style={{ margin: 0 }}>
          Locked months are rebuilt with the current chart. Changing a code or a mapping changes
          their journals, and they will show as changed since locked.
        </p>
      ) : null}
      <ChartEditor key={JSON.stringify(q.data.data)} initial={q.data.data} canManage={canManage} />
    </div>
  );
}

function ChartEditor({
  initial,
  canManage,
}: {
  initial: AccountingChartResponse;
  canManage: boolean;
}) {
  const toast = useToast();
  const save = useSaveAccountingChart();

  const [accounts, setAccounts] = useState<ChartAccountView[]>(() => initial.accounts);
  const [mappings, setMappings] = useState<AccountMappingView[]>(() => initial.mappings);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<AccountType>('INCOME');
  const [localError, setLocalError] = useState<string | null>(null);

  const knownKeys = new Set(initial.mappings.map((m) => m.key));
  const initialDefaultCode = new Map(
    initial.mappings.map((m) => [m.key, m.isDefault ? m.code : null]),
  );

  const resolveParentCode = (parentKey: string | null): string | null => {
    if (!parentKey) return null;
    return mappings.find((m) => m.key === parentKey)?.code ?? null;
  };

  const addAccount = () => {
    setLocalError(null);
    const code = newCode.trim();
    const name = newName.trim();
    const candidate: ChartAccountView = {
      code,
      name,
      type: newType,
      isDefault: false,
      isRenamed: false,
    };
    const errs = validateChartDraft(
      [...accounts, candidate].map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        isDefault: a.isDefault,
      })),
      mappings.map((m) => ({ key: m.key, type: m.type, code: m.code })),
      knownKeys,
    );
    if (errs.length > 0) {
      setLocalError(errs[0].message);
      return;
    }
    setAccounts((cur) => [...cur, candidate].sort((a, b) => a.code.localeCompare(b.code)));
    setNewCode('');
    setNewName('');
  };

  const handleSave = () => {
    setLocalError(null);
    const errs = validateChartDraft(
      accounts.map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        isDefault: a.isDefault,
      })),
      mappings.map((m) => ({ key: m.key, type: m.type, code: m.code })),
      knownKeys,
    );
    if (errs.length > 0) {
      setLocalError(errs[0].message);
      return;
    }
    save.mutate(
      {
        accounts: accounts.map((a) => ({ code: a.code.trim(), name: a.name.trim(), type: a.type })),
        mappings: mappings.map((m) => ({ key: m.key, code: m.code })),
      },
      {
        onSuccess: () => toast.saved('Chart of accounts saved.'),
        onError: (err) => setLocalError(accountingErrorMessage(err)),
      },
    );
  };

  const handleCancel = () => {
    setAccounts(initial.accounts);
    setMappings(initial.mappings);
    setLocalError(null);
    save.reset();
  };

  const groups: string[] = [];
  for (const m of mappings) {
    if (!groups.includes(m.group)) groups.push(m.group);
  }

  const errMsg = localError ?? (save.isError ? accountingErrorMessage(save.error) : null);

  return (
    <div style={{ display: 'grid', gap: '1.5rem' }}>
      {errMsg ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {errMsg}
        </p>
      ) : null}

      <section style={{ display: 'grid', gap: '0.75rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Accounts</h2>
          {canManage ? (
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="button" className="nx-btn" onClick={handleCancel} disabled={save.isPending}>
                Cancel
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                onClick={handleSave}
                disabled={save.isPending}
              >
                {save.isPending ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          ) : null}
        </div>

        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Type</th>
                {canManage ? <th className="ad__rowactions">Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => {
                const removable = canRemoveAccount(a, mappings);
                return (
                  <tr key={a.code}>
                    <td><code>{a.code}</code></td>
                    <td>
                      {canManage ? (
                        <input
                          type="text"
                          className="nx-input"
                          value={a.name}
                          aria-label={`Account ${a.code} name`}
                          onChange={(e) =>
                            setAccounts((cur) =>
                              cur.map((x) =>
                                x.code === a.code ? { ...x, name: e.target.value } : x,
                              ),
                            )
                          }
                        />
                      ) : (
                        a.name
                      )}
                    </td>
                    <td>{ACCOUNT_TYPE_LABELS[a.type]}</td>
                    {canManage ? (
                      <td className="ad__rowactions">
                        {!a.isDefault ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={!removable}
                            title={
                              removable
                                ? 'Remove account'
                                : 'Unmap all postings using this account first'
                            }
                            onClick={() =>
                              setAccounts((cur) => cur.filter((x) => x.code !== a.code))
                            }
                          >
                            Remove
                          </button>
                        ) : (
                          <span className="ad__sub">Default</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {canManage ? (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="nx-input"
              style={{ width: '9rem' }}
              placeholder="Code (e.g. 4110)"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
            />
            <input
              type="text"
              className="nx-input"
              style={{ flex: '1 1 14rem' }}
              placeholder="Account name (e.g. Water income)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <select
              className="nx-input"
              style={{ width: '10rem' }}
              value={newType}
              onChange={(e) => setNewType(e.target.value as AccountType)}
            >
              {ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ACCOUNT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
            <button type="button" className="nx-btn" onClick={addAccount}>
              Add account
            </button>
          </div>
        ) : null}
      </section>

      <section style={{ display: 'grid', gap: '0.75rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Postings</h2>
        {groups.map((group) => (
          <div key={group} className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th style={{ width: '40%' }}>{group}</th>
                  <th>Account</th>
                  {canManage ? <th className="ad__rowactions">Default</th> : null}
                </tr>
              </thead>
              <tbody>
                {mappings
                  .filter((m) => m.group === group)
                  .map((m) => {
                    const options = accounts.filter((a) => a.type === m.type);
                    const parentCode = resolveParentCode(m.parentKey);
                    const fallback = parentCode ?? initialDefaultCode.get(m.key);
                    const isOverridden = fallback ? m.code !== fallback : !m.isDefault;
                    return (
                      <tr key={m.key}>
                        <td>{m.label}</td>
                        <td>
                          {canManage ? (
                            <select
                              className="nx-input"
                              aria-label={m.label}
                              value={m.code}
                              onChange={(e) =>
                                setMappings((cur) =>
                                  cur.map((x) =>
                                    x.key === m.key
                                      ? { ...x, code: e.target.value, isDefault: false }
                                      : x,
                                  ),
                                )
                              }
                            >
                              {options.map((a) => (
                                <option key={a.code} value={a.code}>
                                  {a.code} · {a.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            (() => {
                              const acc = accounts.find((a) => a.code === m.code);
                              return acc ? `${acc.code} · ${acc.name}` : m.code;
                            })()
                          )}
                        </td>
                        {canManage ? (
                          <td className="ad__rowactions">
                            {isOverridden && fallback ? (
                              <button
                                type="button"
                                className="nx-btn nx-btn--sm"
                                onClick={() =>
                                  setMappings((cur) =>
                                    cur.map((x) =>
                                      x.key === m.key
                                        ? { ...x, code: fallback, isDefault: true }
                                        : x,
                                    ),
                                  )
                                }
                              >
                                Use default
                              </button>
                            ) : (
                              <span className="ad__sub">Default</span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        ))}
      </section>
    </div>
  );
}

function lockEventSummary(ev: Pick<PeriodLockEventView, 'kind' | 'throughPeriod'>): string {
  if (ev.kind === 'LOCK') {
    return ev.throughPeriod ? `Locked through ${formatPeriod(ev.throughPeriod)}` : 'Locked';
  }
  return ev.throughPeriod ? `Unlocked to ${formatPeriod(ev.throughPeriod)}` : 'Unlocked everything';
}

export interface LocksPanelProps {
  data: AccountingLocksResponse;
  canManage: boolean;
  currentUserId: string | null;
  unlockRuleOn: boolean;
  lockOptions: readonly string[];
  unlockOptions: readonly (string | null)[];
  selectedLockMonth: string;
  selectedUnlockTarget: string;
  unlockReason: string;
  busy: boolean;
  errorMessage: string | null;
  onSelectLockMonth: (next: string) => void;
  onSelectUnlockTarget: (next: string) => void;
  onUnlockReasonChange: (next: string) => void;
  onLock: () => void;
  onUnlock: () => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}

export function LocksPanel({
  data,
  canManage,
  currentUserId,
  unlockRuleOn,
  lockOptions,
  unlockOptions,
  selectedLockMonth,
  selectedUnlockTarget,
  unlockReason,
  busy,
  errorMessage,
  onSelectLockMonth,
  onSelectUnlockTarget,
  onUnlockReasonChange,
  onLock,
  onUnlock,
  onApprove,
  onReject,
}: LocksPanelProps) {
  const pending = data.pending;
  const isRequester = Boolean(pending && currentUserId && pending.requestedBy.id === currentUserId);

  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      <section className="ad__tablewrap" style={{ padding: '1rem', display: 'grid', gap: '0.5rem' }}>
        <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{lockStatusSentence(data.throughPeriod)}</h2>
        <p className="ad__sub" style={{ margin: 0 }}>
          Locked months keep their journal entries fixed. Backdated records added later are booked
          on the first day of the first open month.
        </p>
      </section>

      {errorMessage ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {errorMessage}
        </p>
      ) : null}

      {pending ? (
        <section
          className="ad__tablewrap"
          style={{ padding: '1rem', display: 'grid', gap: '0.65rem' }}
          aria-label="Pending unlock request"
        >
          <h3 style={{ margin: 0, fontSize: '0.98rem' }}>
            Pending unlock: {lockEventSummary(pending)}
          </h3>
          <p className="ad__sub" style={{ margin: 0 }}>
            Asked by <strong>{pending.requestedBy.name || 'staff'}</strong> on{' '}
            {formatDateTime(pending.createdAt)}
          </p>
          {pending.reason ? <p style={{ margin: 0 }}>{pending.reason}</p> : null}
          {canManage ? (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {isRequester ? (
                <button
                  type="button"
                  className="nx-btn"
                  disabled={busy}
                  onClick={() => onReject(pending.id)}
                >
                  Withdraw
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={busy}
                    onClick={() => onApprove(pending.id)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="nx-btn"
                    disabled={busy}
                    onClick={() => onReject(pending.id)}
                  >
                    Reject
                  </button>
                </>
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      {canManage ? (
        <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
          {lockOptions.length > 0 ? (
            <section className="ad__tablewrap" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
              <h3 style={{ margin: 0, fontSize: '0.98rem' }}>Lock books</h3>
              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span className="ad__sub">Lock through month</span>
                <select
                  className="nx-input"
                  aria-label="Lock through month"
                  value={selectedLockMonth}
                  onChange={(e) => onSelectLockMonth(e.target.value)}
                >
                  {lockOptions.map((m) => (
                    <option key={m} value={m}>
                      {formatPeriod(m)}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <button
                  type="button"
                  className="nx-btn nx-btn--primary"
                  disabled={busy || !selectedLockMonth}
                  onClick={onLock}
                >
                  Lock
                </button>
              </div>
            </section>
          ) : null}

          {data.throughPeriod !== null && !pending ? (
            <section className="ad__tablewrap" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
              <h3 style={{ margin: 0, fontSize: '0.98rem' }}>Unlock books</h3>
              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span className="ad__sub">Unlock to</span>
                <select
                  className="nx-input"
                  aria-label="Unlock to"
                  value={selectedUnlockTarget}
                  onChange={(e) => onSelectUnlockTarget(e.target.value)}
                >
                  {unlockOptions.map((opt) => (
                    <option key={opt ?? '__all__'} value={opt ?? ''}>
                      {opt ? formatPeriod(opt) : 'Unlock everything'}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'grid', gap: '0.25rem' }}>
                <span className="ad__sub">Reason (required)</span>
                <input
                  type="text"
                  className="nx-input"
                  aria-label="Unlock reason"
                  placeholder="Why are these months being unlocked?"
                  value={unlockReason}
                  onChange={(e) => onUnlockReasonChange(e.target.value)}
                />
              </label>
              <div>
                <button
                  type="button"
                  className="nx-btn"
                  disabled={busy || !isValidUnlockReason(unlockReason)}
                  onClick={onUnlock}
                >
                  {unlockRuleOn ? 'Ask to unlock' : 'Unlock'}
                </button>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      <section style={{ display: 'grid', gap: '0.5rem' }}>
        <h3 style={{ margin: 0, fontSize: '0.98rem' }}>History</h3>
        {data.events.length === 0 ? (
          <div className="ad__tablewrap">
            <EmptyState title="No lock history yet" detail="Lock and unlock events will appear here." />
          </div>
        ) : (
          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>Reason</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((ev) => (
                  <tr key={ev.id}>
                    <td>{formatDateTime(ev.appliedAt ?? ev.createdAt)}</td>
                    <td>{ev.requestedBy.name || '—'}</td>
                    <td>{lockEventSummary(ev)}</td>
                    <td>{ev.reason ?? '—'}</td>
                    <td>{ev.status === 'APPLIED' ? 'Applied' : ev.status === 'PENDING' ? 'Pending' : 'Rejected'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function LocksTab() {
  const { user } = useSession();
  const canManage = useCan('accounting:manage');
  const canViewSettings = useCan('settings:view');
  const toast = useToast();

  const q = useAccountingLocks();
  const ruleQ = useBooksUnlockRule(canManage && canViewSettings);
  const lockMut = useLockBooks();
  const unlockMut = useUnlockBooks();
  const approveMut = useApproveUnlock();
  const rejectMut = useRejectUnlock();

  const [lockChoice, setLockChoice] = useState<string>('');
  const [unlockChoice, setUnlockChoice] = useState<string>('');
  const [unlockReason, setUnlockReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <AccountingQueryError error={q.error} />;

  const data = q.data.data;
  const lockOpts = lockableMonths(data.throughPeriod);
  const unlockOpts = unlockTargets(data.throughPeriod);
  const selectedLock = lockChoice && lockOpts.includes(lockChoice) ? lockChoice : (lockOpts[0] ?? '');
  const selectedUnlock = unlockChoice;
  const unlockRuleOn = Boolean(ruleQ.data);
  const busy = lockMut.isPending || unlockMut.isPending || approveMut.isPending || rejectMut.isPending;

  const handleLock = () => {
    if (!selectedLock) return;
    if (
      !window.confirm(
        'Records added later for these months will be booked in the first open month. Edits to them will be refused.',
      )
    ) {
      return;
    }
    setErrorMsg(null);
    lockMut.mutate(
      { throughPeriod: selectedLock },
      {
        onSuccess: () => {
          toast.saved(`Books locked through ${formatPeriod(selectedLock)}.`);
          setLockChoice('');
        },
        onError: (err) => setErrorMsg(accountingErrorMessage(err)),
      },
    );
  };

  const handleUnlock = () => {
    setErrorMsg(null);
    unlockMut.mutate(
      {
        throughPeriod: selectedUnlock === '' ? null : selectedUnlock,
        reason: unlockReason.trim(),
        needsApproval: unlockRuleOn,
      },
      {
        onSuccess: () => {
          toast.saved(unlockRuleOn ? 'Unlock request sent for approval.' : 'Books unlocked.');
          setUnlockReason('');
          setUnlockChoice('');
        },
        onError: (err) => setErrorMsg(accountingErrorMessage(err)),
      },
    );
  };

  const handleApprove = (id: string) => {
    setErrorMsg(null);
    approveMut.mutate(id, {
      onSuccess: () => toast.saved('Unlock approved.'),
      onError: (err) => setErrorMsg(accountingErrorMessage(err)),
    });
  };

  const handleReject = (id: string) => {
    setErrorMsg(null);
    rejectMut.mutate(id, {
      onSuccess: () => toast.saved('Unlock request closed.'),
      onError: (err) => setErrorMsg(accountingErrorMessage(err)),
    });
  };

  return (
    <LocksPanel
      data={data}
      canManage={canManage}
      currentUserId={user?.id ?? null}
      unlockRuleOn={unlockRuleOn}
      lockOptions={lockOpts}
      unlockOptions={unlockOpts}
      selectedLockMonth={selectedLock}
      selectedUnlockTarget={selectedUnlock}
      unlockReason={unlockReason}
      busy={busy}
      errorMessage={errorMsg}
      onSelectLockMonth={setLockChoice}
      onSelectUnlockTarget={setUnlockChoice}
      onUnlockReasonChange={setUnlockReason}
      onLock={handleLock}
      onUnlock={handleUnlock}
      onApprove={handleApprove}
      onReject={handleReject}
    />
  );
}

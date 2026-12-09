import { useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { useCan } from '../../lib/auth/useAuth';
import { formatKES } from '../../lib/money';
import { formatPeriod, isPeriod } from '../../lib/periods';
import { useToast } from '../../lib/useToast';
import { MonthPicker } from '../billing/ui';
import { useListFilters } from '../portfolio/hooks';
import {
  accountingErrorMessage,
  useAccountingChart,
  useAccountingJournal,
  useAccountingTrialBalance,
  useSaveAccountingChart,
} from './api';
import {
  ACCOUNT_TYPE_LABELS,
  PROPERTY_SCOPE_ACCOUNTING_MESSAGE,
  canRemoveAccount,
  defaultAccountingPeriod,
  isPropertyScopeError,
  readAccountingTab,
  validateChartDraft,
} from './rules';
import type { AccountingTab } from './rules';
import type {
  AccountMappingView,
  AccountType,
  AccountingChartResponse,
  ChartAccountView,
} from './types';

const TABS: { id: AccountingTab; label: string }[] = [
  { id: 'trial-balance', label: 'Trial balance' },
  { id: 'journal', label: 'Journal' },
  { id: 'chart', label: 'Chart of accounts' },
];

const ACCOUNT_TYPES: AccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
const JOURNAL_PAGE_SIZE = 100;

export function AccountingPage() {
  const filters = useListFilters();
  const tab = readAccountingTab(filters.get('tab'));
  const rawPeriod = filters.get('period');
  const period = isPeriod(rawPeriod) ? rawPeriod : defaultAccountingPeriod();

  return (
    <div className="pg">
      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Accounting">
          {TABS.map((t) => (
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

        {tab !== 'chart' ? (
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
      <div className="ad__tablewrap">
        <EmptyState
          title={`No entries in ${formatPeriod(period)}`}
          detail="Invoices, payments, expenses and deposits dated in this month will appear here."
        />
      </div>
    );
  }

  return (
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
  );
}

function JournalTab({ period }: { period: string }) {
  const [limit, setLimit] = useState(JOURNAL_PAGE_SIZE);
  const q = useAccountingJournal(period);

  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <AccountingQueryError error={q.error} />;

  const data = q.data.data;
  if (data.entries.length === 0) {
    return (
      <div className="ad__tablewrap">
        <EmptyState
          title={`No journal entries in ${formatPeriod(period)}`}
          detail="Choose another month to inspect its postings."
        />
      </div>
    );
  }

  const shown = data.entries.slice(0, limit);
  const remaining = data.entries.length - shown.length;

  return (
    <div style={{ display: 'grid', gap: '0.85rem' }}>
      <div className="ad__sub">
        Showing {shown.length} of {data.entries.length} entries · Totals:{' '}
        <strong>{formatKES(data.totals.debit)}</strong> debit /{' '}
        <strong>{formatKES(data.totals.credit)}</strong> credit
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
            {shown.map((entry) => (
              <JournalEntryRows key={`${entry.source.kind}-${entry.source.id}`} entry={entry} />
            ))}
          </tbody>
        </table>
      </div>

      {remaining > 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button
            type="button"
            className="nx-btn"
            onClick={() => setLimit((cur) => cur + JOURNAL_PAGE_SIZE)}
          >
            Show more ({remaining} remaining)
          </button>
        </div>
      ) : null}
    </div>
  );
}

function JournalEntryRows({ entry }: { entry: { date: string; source: { kind: string; id: string; number: string }; memo: string; lines: { code: string; name: string; debit: number; credit: number }[] } }) {
  return (
    <>
      <tr style={{ background: 'var(--secondary)' }}>
        <td><strong>{entry.date}</strong></td>
        <td colSpan={3}>
          <strong>{entry.memo}</strong>{' '}
          <span className="ad__sub">({entry.source.kind.replace(/_/g, ' ').toLowerCase()})</span>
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

  if (q.isPending) return <TableSkeleton />;
  if (q.isError) return <AccountingQueryError error={q.error} />;

  return <ChartEditor key={JSON.stringify(q.data.data)} initial={q.data.data} canManage={canManage} />;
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

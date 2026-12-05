import { useState } from 'react';
import type { FormEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { Sheet } from '../../components/Sheet';
import { useListFilters } from '../portfolio/hooks';
import { Field } from '../portfolio/ui';
import {
  MAINTENANCE_CATEGORIES,
  type Vendor,
  type VendorBillItem,
  type VendorBillPaidMethod,
  type VendorPayoutDetails,
  type VendorPayoutMethod,
} from './types';
import { validateKraPin, vendorBillActions } from './vendorBillRules';
import { vendorBillPayoutUi } from './vendorPayoutRules';
import { VENDORS_KEY } from './vendorsApi';

const BILLS_KEY = ['vendor-bills'] as const;

/**
 * Vendors (`/app/vendors`, phase 18): two tabs — **Vendors** (directory with KRA PIN and
 * step-up protected payout details) and **Bills** (vendor bills awaiting or recording payment).
 */
export function VendorsPage() {
  const filters = useListFilters();
  const canViewBills = useCan('expenses:view');
  const tab = canViewBills && filters.get('tab') === 'bills' ? 'bills' : 'vendors';

  return (
    <div className="pg">
      {canViewBills ? (
        <div className="pf__tabsrow">
          <div className="pf__tabs" role="tablist" aria-label="Vendors">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'vendors'}
              className="pf__tab"
              onClick={() => filters.setFilter({ tab: '', page: '' })}
            >
              Vendors
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'bills'}
              className="pf__tab"
              onClick={() => filters.setFilter({ tab: 'bills', page: '' })}
            >
              Bills
            </button>
          </div>
        </div>
      ) : null}
      {tab === 'bills' ? <VendorBillsTab /> : <VendorsListTab />}
    </div>
  );
}

function VendorsListTab() {
  const filters = useListFilters();
  const { q, page } = filters;
  const trade = filters.get('trade');
  const showArchived = filters.get('active') === 'all';
  const canEdit = useCan('maintenance:update');
  const canEditPayout = useCan('expenses:update');
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  const list = useQuery({
    queryKey: [...VENDORS_KEY, 'list', { q, trade, showArchived, page }],
    queryFn: () =>
      api.get<PageEnvelope<Vendor>>('/vendors', {
        q,
        trade,
        active: showArchived ? 'all' : undefined,
        page,
        pageSize: 25,
      }),
    placeholderData: keepPreviousData,
  });
  const rows = list.data?.data ?? [];
  const propsQuery = useQuery({
    queryKey: ['properties', 'vendor-service-areas'],
    queryFn: () =>
      api
        .get<PageEnvelope<{ id: string; name: string }>>('/properties', { pageSize: 200 })
        .then((r) => r.data),
    staleTime: 60_000,
  });
  const propNameById = new Map((propsQuery.data ?? []).map((p) => [p.id, p.name]));

  const formatServiceArea = (ids?: string[]) => {
    if (!ids || ids.length === 0) return 'All properties';
    return ids.map((id) => propNameById.get(id) ?? 'Property').join(', ');
  };

  const formatRating = (r?: { average: number | null; count: number }) =>
    r && r.count > 0 && r.average !== null ? `${r.average.toFixed(1)} (${r.count})` : '—';

  return (
    <>
      <div className="ad__filters">
        <input
          className="ad__search"
          type="search"
          placeholder="Search by name or phone"
          aria-label="Search vendors"
          value={filters.search}
          onChange={(e) => filters.setSearch(e.target.value)}
        />
        <select
          className="ad__select"
          aria-label="Trade"
          value={trade}
          onChange={(e) => filters.setFilter({ trade: e.target.value })}
        >
          <option value="">All trades</option>
          {Object.entries(MAINTENANCE_CATEGORIES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <label className="py__daterange">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => filters.setFilter({ active: e.target.checked ? 'all' : '' })}
          />
          <span>Show archived</span>
        </label>
        {canEdit ? (
          <button
            type="button"
            className="nx-btn nx-btn--primary pg-push"
            onClick={() => setEditing('new')}
          >
            Add vendor
          </button>
        ) : null}
      </div>
      {list.isError ? (
        <p className="ad__error" role="alert">
          {errorMessage(list.error)}
        </p>
      ) : null}
      {list.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No vendors yet"
          detail="Add the plumbers, electricians and others you send jobs to."
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Trades</th>
                <th>Service area</th>
                <th>Ratings</th>
                <th>Payout</th>
                <th className="num">Open jobs</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((v) => (
                <tr
                  key={v.id}
                  className="pf__row"
                  onClick={() => (canEdit || canEditPayout) && setEditing(v)}
                >
                  <td>
                    <strong>{v.name}</strong>
                    <span className="ad__sub">
                      {[v.phone, v.email, v.kraPin ? `PIN ${v.kraPin}` : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </td>
                  <td>
                    {v.trades.map((t) => MAINTENANCE_CATEGORIES[t] ?? t).join(', ') || (
                      <span className="ad__muted">—</span>
                    )}
                  </td>
                  <td>{formatServiceArea(v.propertyIds)}</td>
                  <td>
                    <span className="ad__sub">
                      Staff: {formatRating(v.ratings?.staff)} · Tenants: {formatRating(v.ratings?.tenant)}
                    </span>
                  </td>
                  <td>
                    {v.payout?.masked ? (
                      <span>{v.payout.masked}</span>
                    ) : (
                      <span className="ad__muted">Not set</span>
                    )}
                  </td>
                  <td className="num">{v.openJobs ?? 0}</td>
                  <td>
                    <span className={`ad__badge ${v.active ? 'ad__badge--ok' : 'ad__badge--off'}`}>
                      {v.active ? 'Active' : 'Archived'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager meta={list.data?.meta} onPage={(next) => filters.setFilter({ page: String(next) })} />
      {editing ? (
        <VendorSheet
          vendor={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function VendorBillsTab() {
  const filters = useListFilters();
  const { page } = filters;
  const status = filters.get('status') || 'UNPAID';
  const canUpdateExpenses = useCan('expenses:update');
  const [paying, setPaying] = useState<VendorBillItem | null>(null);
  const [sendingPayout, setSendingPayout] = useState<VendorBillItem | null>(null);
  const [resolving, setResolving] = useState<VendorBillItem | null>(null);

  const list = useQuery({
    queryKey: [...BILLS_KEY, 'list', { status, page }],
    queryFn: () =>
      api.get<PageEnvelope<VendorBillItem>>('/vendor-bills', {
        status: status === 'ALL' ? undefined : status,
        page,
        pageSize: 25,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.data ?? [];

  return (
    <>
      <div className="ad__filters">
        <select
          className="ad__select"
          aria-label="Bill status"
          value={status}
          onChange={(e) => filters.setFilter({ status: e.target.value, page: '' })}
        >
          <option value="UNPAID">Unpaid</option>
          <option value="PAID">Paid</option>
          <option value="VOID">Void</option>
          <option value="ALL">All statuses</option>
        </select>
      </div>
      {list.isError ? (
        <p className="ad__error" role="alert">
          {errorMessage(list.error)}
        </p>
      ) : null}
      {list.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No vendor bills"
          detail="Bills appear here when a work order is verified."
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Bill</th>
                <th>Vendor</th>
                <th>Property</th>
                <th>Payer</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th className="ad__right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const actions = vendorBillActions({
                  status: b.status,
                  canUpdateExpenses,
                  tenantInvoice: b.tenantInvoice,
                });
                const payoutUi = vendorBillPayoutUi({
                  status: b.status,
                  payout: b.payout,
                  canSendPayout: b.canSendPayout,
                  canResolvePayout: b.canResolvePayout,
                  canPay: actions.showPay,
                });
                const withheld = b.withholding?.amount ?? 0;
                const netAmount = b.netAmount ?? b.amount;
                const showManualPay = payoutUi.showRecordPaid;
                const payoutDetail =
                  payoutUi.payoutDisplay?.kind === 'FAILED'
                    ? payoutUi.payoutDisplay.reason
                    : payoutUi.payoutDisplay?.kind === 'UNCERTAIN'
                      ? payoutUi.payoutDisplay.guidance
                      : null;
                return (
                  <tr key={b.id}>
                    <td>
                      <strong className="code">{b.number}</strong>
                      <span className="ad__sub">{b.workOrder.number}</span>
                    </td>
                    <td>
                      <strong>{b.vendor.name}</strong>
                      {b.vendor.payout?.masked ? (
                        <span className="ad__sub">{b.vendor.payout.masked}</span>
                      ) : null}
                    </td>
                    <td>{b.property.name}</td>
                    <td>{b.payer}</td>
                    <td className="num">
                      {formatKES(b.amount)}
                      {withheld > 0 ? (
                        <span className="ad__sub">
                          Withheld {formatKES(withheld)} · Net {formatKES(netAmount)}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <span
                        className={`ad__badge ${
                          b.status === 'PAID'
                            ? 'ad__badge--ok'
                            : b.status === 'UNPAID'
                              ? 'ad__badge--warn'
                              : 'ad__badge--neutral'
                        }`}
                      >
                        {b.status === 'PAID'
                          ? `Paid ${b.paidOn ? formatDay(b.paidOn) : ''}`
                          : b.status === 'UNPAID'
                            ? 'Unpaid'
                            : 'Void'}
                      </span>
                      {payoutUi.payoutDisplay ? (
                        <span className="ad__sub">
                          M-Pesa: {payoutUi.payoutDisplay.label}
                          {payoutDetail ? ` — ${payoutDetail}` : ''}
                        </span>
                      ) : null}
                    </td>
                    <td className="ad__right">
                      <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {payoutUi.showSendMpesa ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm nx-btn--primary"
                            onClick={() => setSendingPayout(b)}
                          >
                            Pay by M-Pesa
                          </button>
                        ) : null}
                        {payoutUi.showResolvePayout ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm nx-btn--primary"
                            onClick={() => setResolving(b)}
                          >
                            Resolve
                          </button>
                        ) : null}
                        {showManualPay ? (
                          <button
                            type="button"
                            className={`nx-btn nx-btn--sm${payoutUi.showSendMpesa ? '' : ' nx-btn--primary'}`}
                            onClick={() => setPaying(b)}
                          >
                            Record paid
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager meta={list.data?.meta} onPage={(next) => filters.setFilter({ page: String(next) })} />
      {paying ? <RecordBillPaidSheet bill={paying} onClose={() => setPaying(null)} /> : null}
      {sendingPayout ? (
        <SendBillPayoutSheet bill={sendingPayout} onClose={() => setSendingPayout(null)} />
      ) : null}
      {resolving ? (
        <ResolveBillPayoutSheet bill={resolving} onClose={() => setResolving(null)} />
      ) : null}
    </>
  );
}

function SendBillPayoutSheet({ bill, onClose }: { bill: VendorBillItem; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [idemKey] = useState(() => crypto.randomUUID());
  const netAmount = bill.netAmount ?? bill.amount;
  const withheld = bill.withholding?.amount ?? 0;

  const sendMut = useMutation({
    mutationFn: () =>
      api.post(
        `/vendor-bills/${encodeURIComponent(bill.id)}/payout`,
        {},
        { headers: { 'Idempotency-Key': idemKey } },
      ),
    onSuccess: async () => {
      toast.saved(`M-Pesa payout started for ${bill.number}.`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: BILLS_KEY }),
        qc.invalidateQueries({ queryKey: ['work-orders'] }),
        qc.invalidateQueries({ queryKey: ['maintenance-requests'] }),
      ]);
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  return (
    <Sheet
      title={`Pay by M-Pesa — ${bill.number}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            disabled={sendMut.isPending}
            onClick={() => sendMut.mutate()}
          >
            {sendMut.isPending ? 'Sending…' : `Send ${formatKES(netAmount)}`}
          </button>
        </>
      }
    >
      <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: 6 }}>
        <strong>{bill.vendor.name}</strong>
        <span className="ad__sub">
          Destination: {bill.vendor.payout?.masked ?? 'M-Pesa'}
        </span>
        <span className="ad__sub">
          Bill gross: <strong className="num">{formatKES(bill.amount)}</strong>
          {withheld > 0 ? (
            <>
              {' '}· Withheld: <strong className="num">{formatKES(withheld)}</strong>
            </>
          ) : null}
        </span>
        <span style={{ fontSize: '1rem' }}>
          Amount to send: <strong className="num">{formatKES(netAmount)}</strong>
        </span>
      </div>
    </Sheet>
  );
}

function ResolveBillPayoutSheet({ bill, onClose }: { bill: VendorBillItem; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [outcome, setOutcome] = useState<'PAID' | 'NOT_PAID'>('PAID');
  const [receipt, setReceipt] = useState('');
  const [note, setNote] = useState('');

  const resolveMut = useMutation({
    mutationFn: () =>
      api.post(`/vendor-bills/${encodeURIComponent(bill.id)}/payout/resolve`, {
        outcome,
        ...(outcome === 'PAID' ? { receipt: receipt.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: async () => {
      toast.saved(
        outcome === 'PAID'
          ? `Bill ${bill.number} marked paid.`
          : `Payout marked not paid on ${bill.number}.`,
      );
      await Promise.all([
        qc.invalidateQueries({ queryKey: BILLS_KEY }),
        qc.invalidateQueries({ queryKey: ['work-orders'] }),
        qc.invalidateQueries({ queryKey: ['maintenance-requests'] }),
      ]);
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (outcome === 'PAID' && !receipt.trim()) return;
    resolveMut.mutate();
  };

  return (
    <Sheet
      title={`Resolve payout — ${bill.number}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="resolve-bill-payout-form"
            className="nx-btn nx-btn--primary"
            disabled={resolveMut.isPending || (outcome === 'PAID' && !receipt.trim())}
          >
            {resolveMut.isPending ? 'Saving…' : 'Save resolution'}
          </button>
        </>
      }
    >
      <p className="ad__muted" style={{ marginTop: 0 }}>
        Check the M-Pesa statement first, then record whether the transfer went through.
      </p>
      <form id="resolve-bill-payout-form" className="fm" onSubmit={submit}>
        <div style={{ display: 'flex', gap: 16, marginBottom: '0.75rem' }}>
          <label>
            <input
              type="radio"
              name="resolve-outcome"
              checked={outcome === 'PAID'}
              onChange={() => setOutcome('PAID')}
            />{' '}
            Paid
          </label>
          <label>
            <input
              type="radio"
              name="resolve-outcome"
              checked={outcome === 'NOT_PAID'}
              onChange={() => setOutcome('NOT_PAID')}
            />{' '}
            Not paid
          </label>
        </div>
        <div className="fm__grid">
          {outcome === 'PAID' ? (
            <Field id="rp-receipt" label="M-Pesa receipt" wide>
              <input
                id="rp-receipt"
                className="nx-input"
                type="text"
                placeholder="e.g. RKT4M12345"
                value={receipt}
                onChange={(e) => setReceipt(e.target.value)}
                required
              />
            </Field>
          ) : null}
          <Field id="rp-note" label="Note (optional)" wide>
            <input
              id="rp-note"
              className="nx-input"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </div>
      </form>
    </Sheet>
  );
}

function RecordBillPaidSheet({ bill, onClose }: { bill: VendorBillItem; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const today = todayInNairobi();
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<VendorBillPaidMethod>('MPESA');
  const [reference, setReference] = useState('');
  const [fullPayout, setFullPayout] = useState<VendorPayoutDetails | null>(null);

  const revealPayout = useMutation({
    mutationFn: () =>
      api
        .get<DataEnvelope<VendorPayoutDetails | null>>(
          `/vendors/${encodeURIComponent(bill.vendor.id)}/payout`,
        )
        .then((r) => r.data),
    onSuccess: (data) => setFullPayout(data),
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const payMut = useMutation({
    mutationFn: () =>
      api.post(`/vendor-bills/${encodeURIComponent(bill.id)}/pay`, {
        paidOn,
        method,
        reference: reference.trim() || undefined,
      }),
    onSuccess: async () => {
      toast.saved(`Bill ${bill.number} marked paid.`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: BILLS_KEY }),
        qc.invalidateQueries({ queryKey: ['work-orders'] }),
        qc.invalidateQueries({ queryKey: ['maintenance-requests'] }),
      ]);
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const refRequired = method === 'MPESA' || method === 'BANK';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (refRequired && !reference.trim()) return;
    payMut.mutate();
  };

  return (
    <Sheet
      title={`Record payment — ${bill.number}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="pay-bill-form"
            className="nx-btn nx-btn--primary"
            disabled={payMut.isPending || (refRequired && !reference.trim())}
          >
            {payMut.isPending ? 'Saving…' : 'Record paid'}
          </button>
        </>
      }
    >
      <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: 6 }}>
        <strong>
          {bill.vendor.name} · <span className="num">{formatKES(bill.netAmount ?? bill.amount)}</span>
        </strong>
        {(bill.withholding?.amount ?? 0) > 0 ? (
          <span className="ad__sub">
            Gross {formatKES(bill.amount)} · Withheld {formatKES(bill.withholding!.amount)}
          </span>
        ) : null}
        {bill.vendor.payout?.masked ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="ad__sub">Payout: {bill.vendor.payout.masked}</span>
            {!fullPayout ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={revealPayout.isPending}
                onClick={() => revealPayout.mutate()}
              >
                {revealPayout.isPending ? 'Loading…' : 'Show full details'}
              </button>
            ) : null}
          </div>
        ) : (
          <span className="ad__muted">No payout details saved for this vendor.</span>
        )}
        {fullPayout ? (
          <div style={{ fontSize: '0.9rem' }}>
            {fullPayout.method === 'MPESA' ? `M-Pesa: ${fullPayout.phone}` : null}
            {fullPayout.method === 'BANK'
              ? `${fullPayout.bankName}${fullPayout.branch ? ` (${fullPayout.branch})` : ''} · ${fullPayout.accountName} · ${fullPayout.accountNumber}`
              : null}
            {fullPayout.method === 'CHEQUE' ? `Cheque to ${fullPayout.payeeName}` : null}
          </div>
        ) : null}
      </div>

      <form id="pay-bill-form" className="fm" onSubmit={submit}>
        <div className="fm__grid">
          <Field id="bp-date" label="Paid on">
            <input
              id="bp-date"
              className="nx-input"
              type="date"
              max={today}
              value={paidOn}
              onChange={(e) => setPaidOn(e.target.value)}
              required
            />
          </Field>
          <Field id="bp-method" label="Method">
            <select
              id="bp-method"
              className="nx-select"
              value={method}
              onChange={(e) => setMethod(e.target.value as VendorBillPaidMethod)}
            >
              <option value="MPESA">M-Pesa</option>
              <option value="BANK">Bank transfer</option>
              <option value="CASH">Cash</option>
              <option value="CHEQUE">Cheque</option>
            </select>
          </Field>
          <Field
            id="bp-ref"
            label={refRequired ? 'Reference' : 'Reference (optional)'}
            wide
          >
            <input
              id="bp-ref"
              className="nx-input"
              type="text"
              placeholder="e.g. M-Pesa code or bank ref"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              required={refRequired}
            />
          </Field>
        </div>
      </form>
    </Sheet>
  );
}

function VendorSheet({ vendor, onClose }: { vendor: Vendor | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const canEdit = useCan('maintenance:update');
  const canEditPayout = useCan('expenses:update');
  const propsQuery = useQuery({
    queryKey: ['properties', 'vendor-service-areas'],
    queryFn: () =>
      api
        .get<PageEnvelope<{ id: string; name: string }>>('/properties', { pageSize: 200 })
        .then((r) => r.data),
    staleTime: 60_000,
  });
  const [name, setName] = useState(vendor?.name ?? '');
  const [phone, setPhone] = useState(vendor?.phone ?? '');
  const [email, setEmail] = useState(vendor?.email ?? '');
  const [kraPin, setKraPin] = useState(vendor?.kraPin ?? '');
  const [trades, setTrades] = useState<string[]>(vendor?.trades ?? []);
  const [propertyIds, setPropertyIds] = useState<string[]>(vendor?.propertyIds ?? []);
  const [propertyIdsTouched, setPropertyIdsTouched] = useState(false);
  const [notes, setNotes] = useState(vendor?.notes ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const [editingPayout, setEditingPayout] = useState(false);
  const [payoutMethod, setPayoutMethod] = useState<VendorPayoutMethod>(
    vendor?.payout?.method ?? 'MPESA',
  );
  const [payoutPhone, setPayoutPhone] = useState('');
  const [bankName, setBankName] = useState('');
  const [branch, setBranch] = useState('');
  const [accountName, setAccountName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [payeeName, setPayeeName] = useState('');

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      vendor
        ? api.patch(`/vendors/${encodeURIComponent(vendor.id)}`, body)
        : api.post('/vendors', body),
    onSuccess: async () => {
      toast.saved(vendor ? `${name.trim()} updated.` : `${name.trim()} added.`);
      await qc.invalidateQueries({ queryKey: VENDORS_KEY });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && Object.keys(error.fieldErrors).length > 0) {
        setErrors(error.fieldErrors);
      } else {
        toast.failed(errorMessage(error));
      }
    },
  });

  const savePayout = useMutation({
    mutationFn: () => {
      if (!vendor) return Promise.resolve();
      const body: Record<string, string> = { method: payoutMethod };
      if (payoutMethod === 'MPESA') body.phone = payoutPhone.trim();
      else if (payoutMethod === 'BANK') {
        body.bankName = bankName.trim();
        if (branch.trim()) body.branch = branch.trim();
        body.accountName = accountName.trim();
        body.accountNumber = accountNumber.trim();
      } else {
        body.payeeName = payeeName.trim();
      }
      return api.put(`/vendors/${encodeURIComponent(vendor.id)}/payout`, body);
    },
    onSuccess: async () => {
      toast.saved('Vendor payout details saved.');
      setEditingPayout(false);
      await qc.invalidateQueries({ queryKey: VENDORS_KEY });
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const removePayout = useMutation({
    mutationFn: () =>
      vendor ? api.delete(`/vendors/${encodeURIComponent(vendor.id)}/payout`) : Promise.resolve(),
    onSuccess: async () => {
      toast.saved('Vendor payout details removed.');
      await qc.invalidateQueries({ queryKey: VENDORS_KEY });
      onClose();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = 'Enter the vendor’s name.';
    if (!phone.trim()) next.phone = 'Enter a phone number for job texts.';
    const pinCheck = validateKraPin(kraPin);
    if (!pinCheck.valid && pinCheck.error) next.kraPin = pinCheck.error;
    setErrors(next);
    if (Object.keys(next).length) return;
    save.mutate({
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim() || null,
      kraPin: pinCheck.normalized ?? '',
      trades,
      ...(propertyIdsTouched ? { propertyIds } : {}),
      notes: notes.trim() || null,
    });
  };

  const toggle = (t: string) =>
    setTrades((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  const toggleProperty = (pid: string) => {
    setPropertyIdsTouched(true);
    setPropertyIds((cur) => (cur.includes(pid) ? cur.filter((x) => x !== pid) : [...cur, pid]));
  };

  return (
    <Sheet
      title={vendor ? `Edit ${vendor.name}` : 'Add vendor'}
      onClose={onClose}
      footer={
        <>
          {vendor && canEdit ? (
            <button
              type="button"
              className="nx-btn"
              disabled={save.isPending}
              onClick={() => save.mutate({ active: !vendor.active })}
            >
              {vendor.active ? 'Archive' : 'Restore'}
            </button>
          ) : null}
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          {canEdit ? (
            <button
              type="submit"
              form="vendor-form"
              className="nx-btn nx-btn--primary"
              disabled={save.isPending}
            >
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          ) : null}
        </>
      }
    >
      <form id="vendor-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field id="v-name" label="Name" error={errors.name}>
            <input
              id="v-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canEdit}
            />
          </Field>
          <Field id="v-phone" label="Phone" error={errors.phone} hint="Jobs are texted here.">
            <input
              id="v-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={!canEdit}
            />
          </Field>
          <Field id="v-email" label="Email" optional error={errors.email}>
            <input
              id="v-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={!canEdit}
            />
          </Field>
          <Field id="v-kra" label="KRA PIN" optional error={errors.kraPin} hint="e.g. A123456789Z">
            <input
              id="v-kra"
              value={kraPin}
              onChange={(e) => setKraPin(e.target.value)}
              disabled={!canEdit}
            />
          </Field>
          <Field id="v-notes" label="Notes" optional wide error={errors.notes}>
            <textarea
              id="v-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              disabled={!canEdit}
            />
          </Field>
        </div>
        <fieldset style={{ border: 0, padding: 0, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <legend>Trades</legend>
          {Object.entries(MAINTENANCE_CATEGORIES).map(([k, v]) => (
            <label key={k} className="py__daterange">
              <input
                type="checkbox"
                checked={trades.includes(k)}
                onChange={() => toggle(k)}
                disabled={!canEdit}
              />
              <span>{v}</span>
            </label>
          ))}
        </fieldset>
        {(propsQuery.data ?? []).length > 0 ? (
          <fieldset
            style={{
              border: 0,
              padding: 0,
              marginTop: '0.75rem',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <legend>Service area (leave all unchecked for all properties)</legend>
            {(propsQuery.data ?? []).map((p) => (
              <label key={p.id} className="py__daterange">
                <input
                  type="checkbox"
                  checked={propertyIds.includes(p.id)}
                  onChange={() => toggleProperty(p.id)}
                  disabled={!canEdit}
                />
                <span>{p.name}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
      </form>

      {vendor && canEditPayout ? (
        <div
          className="ag__card"
          style={{ marginTop: '1rem', padding: '0.85rem', display: 'grid', gap: 8 }}
        >
          <strong>Payout details</strong>
          <span className="ad__sub">
            {vendor.payout?.masked ? vendor.payout.masked : 'Not set yet.'}
          </span>
          {!editingPayout ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => setEditingPayout(true)}
              >
                {vendor.payout ? 'Change payout details' : 'Set payout details'}
              </button>
              {vendor.payout ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={removePayout.isPending}
                  onClick={() => removePayout.mutate()}
                >
                  {removePayout.isPending ? 'Removing…' : 'Remove'}
                </button>
              ) : null}
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              <Field id="vp-method" label="Method">
                <select
                  id="vp-method"
                  className="nx-select"
                  value={payoutMethod}
                  onChange={(e) => setPayoutMethod(e.target.value as VendorPayoutMethod)}
                >
                  <option value="MPESA">M-Pesa</option>
                  <option value="BANK">Bank account</option>
                  <option value="CHEQUE">Cheque</option>
                </select>
              </Field>
              {payoutMethod === 'MPESA' ? (
                <Field id="vp-phone" label="M-Pesa number">
                  <input
                    id="vp-phone"
                    className="nx-input"
                    type="tel"
                    placeholder="0712 345 678"
                    value={payoutPhone}
                    onChange={(e) => setPayoutPhone(e.target.value)}
                  />
                </Field>
              ) : null}
              {payoutMethod === 'BANK' ? (
                <>
                  <Field id="vp-bank" label="Bank name">
                    <input
                      id="vp-bank"
                      className="nx-input"
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                    />
                  </Field>
                  <Field id="vp-branch" label="Branch" optional>
                    <input
                      id="vp-branch"
                      className="nx-input"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                    />
                  </Field>
                  <Field id="vp-accname" label="Account name">
                    <input
                      id="vp-accname"
                      className="nx-input"
                      value={accountName}
                      onChange={(e) => setAccountName(e.target.value)}
                    />
                  </Field>
                  <Field id="vp-accno" label="Account number">
                    <input
                      id="vp-accno"
                      className="nx-input"
                      value={accountNumber}
                      onChange={(e) => setAccountNumber(e.target.value)}
                    />
                  </Field>
                </>
              ) : null}
              {payoutMethod === 'CHEQUE' ? (
                <Field id="vp-payee" label="Payee name">
                  <input
                    id="vp-payee"
                    className="nx-input"
                    value={payeeName}
                    onChange={(e) => setPayeeName(e.target.value)}
                  />
                </Field>
              ) : null}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={savePayout.isPending}
                  onClick={() => savePayout.mutate()}
                >
                  {savePayout.isPending ? 'Saving…' : 'Save payout details'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => setEditingPayout(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Sheet>
  );
}

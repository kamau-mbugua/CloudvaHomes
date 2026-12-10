import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { PortalShell } from '../../app/PortalShell';
import { api } from '../../lib/api/client';
import { pickOwnerProfile } from '../../lib/auth/owner';
import type { OwnerOf } from '../../lib/auth/types';
import { useSession } from '../../lib/auth/useAuth';
import { formatDateTime } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { currentPeriod } from '../../lib/periods';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { CardSkeleton, TableSkeleton } from '../../components/Loading';
import { checkMonthRange } from '../reports/rules';
import {
  agencyKeys, downloadOwnerStatement, ownerErrorMessage, useOwnerLandlord, useOwnerRemittances,
  useOwnerStatement, useOwnerWorkOrders,
} from '../agency/api';
import { PAYOUT_METHOD } from '../agency/labels';
import type { OwnerWorkOrderItem } from '../agency/types';
import { ArrearsSummary, BalanceTiles, MonthRangeBar, OccupancySummary, PayoutCards, StatementView } from '../agency/ui';
import { OwnerDashboardPartnerOffers } from './OwnerPartnerOffers';

/**
 * The owner portal (`/owner`): a landlord of an agency sees their own figures, read only.
 * The shared portal shell (`PortalShell`) — no staff sidebar — built for a phone:
 * organisation and landlord in the header, a landlord switcher when they own several
 * profiles, three tabs (Overview, Statements, Payouts) and sign out. Only `/api/v1/owner/*` is called.
 *
 * The chosen landlord is `?landlord=` in the address, so tabs and reloads keep it.
 */

interface OwnerContext { owner: OwnerOf }

const TABS = [
  { to: '/owner', label: 'Overview', end: true },
  { to: '/owner/statements', label: 'Statements', end: false },
  { to: '/owner/payouts', label: 'Payouts', end: false },
];

export function OwnerShell() {
  const session = useSession();
  const [params] = useSearchParams();
  const owner = pickOwnerProfile(
    session.ownerOf,
    params.get('landlord') ?? session.activeLandlordId ?? session.user.defaultLandlordId,
  );

  if (!owner) return null;
  const search = session.ownerOf.length > 1 ? `?landlord=${encodeURIComponent(owner.landlordId)}` : '';

  return (
    <PortalShell
      portal="owner"
      label="Owner portal"
      accountName={owner.name}
      tabs={TABS}
      search={search}
      footer={`Read only. Questions about these figures? Contact ${owner.organization.name}.`}
      context={{ owner } satisfies OwnerContext}
    />
  );
}

function useOwner(): OwnerOf {
  return useOutletContext<OwnerContext>().owner;
}

export function OwnerOverviewPage() {
  const owner = useOwner();
  const detail = useOwnerLandlord(owner.landlordId);

  if (detail.isPending) return <CardSkeleton count={3} />;
  if (detail.isError) return <div className="ph"><EmptyState title="Not available" detail={ownerErrorMessage(detail.error)} /></div>;
  const d = detail.data;
  const org = d.organization;

  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Hello, {d.landlord?.name ?? owner.name}</h1>
      <BalanceTiles audience="owner" payable={d.balances.payable} depositHeld={d.balances.depositHeld} />

      <section className="ag__card">
        <h3>Where payouts go</h3>
        {d.payout ? (
          <p className="ag__masked"><span>{PAYOUT_METHOD[d.payout.method] ?? String(d.payout.method)}</span><strong className="num">{d.payout.masked}</strong></p>
        ) : <p className="ad__muted">No payout details on file yet. Give them to {org.name}.</p>}
        <p className="hint">If these aren’t yours, contact {org.name} at once. You’re told whenever they change.</p>
      </section>

      <OwnerRepairsSection landlordId={owner.landlordId} agencyName={org.name} />

      <OwnerDashboardPartnerOffers landlordId={owner.landlordId} />

      {d.occupancy && d.occupancy.rows.length > 0 ? <OccupancySummary report={d.occupancy} title="Your properties" /> : null}
      {d.arrears ? <ArrearsSummary arrears={d.arrears} /> : null}

      <section className="ag__card">
        <h3>Your agency</h3>
        <p className="ow__contact">
          <strong>{org.name}</strong>
          {org.phone ? <a className="num" href={`tel:${org.phone}`}>{org.phone}</a> : null}
          {org.email ? <a href={`mailto:${org.email}`}>{org.email}</a> : null}
        </p>
      </section>
    </div>
  );
}

export function OwnerStatementsPage() {
  const owner = useOwner();
  const thisMonth = currentPeriod();
  const [range, setRange] = useState({ from: thisMonth, to: thisMonth });
  const rangeError = checkMonthRange(range.from, range.to, thisMonth);
  const statement = useOwnerStatement(owner.landlordId, range, !rangeError);

  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Statements</h1>
      <MonthRangeBar from={range.from} to={range.to} max={thisMonth} onChange={setRange} disabled={Boolean(rangeError)}
        onDownload={() => downloadOwnerStatement({ id: owner.landlordId, code: statement.data?.landlord?.code }, range)} />
      {rangeError ? <p className="ad__error" role="alert">{rangeError}</p>
        : statement.isError && !statement.data ? <p className="ad__error" role="alert">{ownerErrorMessage(statement.error)}</p>
          : statement.isPending || !statement.data ? <TableSkeleton />
            : <StatementView statement={statement.data} audience="owner" />}
    </div>
  );
}

export function OwnerPayoutsPage() {
  const owner = useOwner();
  const list = useOwnerRemittances(owner.landlordId);
  const rows = list.data?.data ?? [];

  return (
    <div className="ow__stack">
      <h1 className="ow__h1">Payouts</h1>
      {list.isError ? <p className="ad__error" role="alert">{ownerErrorMessage(list.error)}</p>
        : list.isPending ? <TableSkeleton />
          : rows.length === 0 ? <div className="ph"><EmptyState title="No payouts yet" detail="Each month the agency prepares a payout of what it collected for you, less commission and expenses. They’ll show here." /></div>
            : <PayoutCards rows={rows} />}
    </div>
  );
}

function OwnerRepairsSection({ landlordId, agencyName }: { landlordId: string; agencyName: string }) {
  const pendingQuery = useOwnerWorkOrders(landlordId, 'PENDING');
  const decidedQuery = useOwnerWorkOrders(landlordId, 'DECIDED');
  const pending = pendingQuery.data ?? [];
  const decided = decidedQuery.data ?? [];

  if (pendingQuery.isPending && decidedQuery.isPending) return null;
  if (pending.length === 0 && decided.length === 0) return null;

  return (
    <section className="ag__card" aria-label="Repairs to approve">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0 }}>Repairs to approve ({pending.length})</h3>
      </div>
      <p className="hint" style={{ marginTop: 4 }}>
        {agencyName} will tell the vendor once you approve.
      </p>

      {pending.length === 0 ? (
        <p className="ad__muted">No repairs waiting for your approval.</p>
      ) : (
        <div style={{ display: 'grid', gap: '0.75rem', marginTop: '0.5rem' }}>
          {pending.map((item) => (
            <OwnerPendingRepairCard key={item.id} landlordId={landlordId} item={item} />
          ))}
        </div>
      )}

      {decided.length > 0 ? (
        <div style={{ marginTop: '1rem' }}>
          <h4 style={{ margin: '0 0 0.5rem' }}>Recent decisions</h4>
          <div style={{ display: 'grid', gap: '0.5rem' }}>
            {decided.map((item) => (
              <div
                key={item.id}
                style={{
                  border: '1px solid var(--nx-border, #e2e8f0)',
                  borderRadius: 6,
                  padding: '0.6rem',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <strong>{item.number} · {item.jobTitle}</strong>
                  <span className={`nx-badge ${item.decision === 'APPROVED' ? 'nx-badge--green' : 'nx-badge--red'}`}>
                    {item.decision === 'APPROVED' ? 'Approved' : 'Declined'}
                  </span>
                </div>
                <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
                  {item.property.name} · {item.unit ? `Unit ${item.unit.number}` : 'Whole property'} · {item.vendor.name}
                  {item.amount !== null ? ` · ${formatKES(item.amount)}` : ''}
                  {item.decidedAt ? ` · ${formatDateTime(item.decidedAt)}` : ''}
                </p>
                {item.decisionNote ? (
                  <p style={{ margin: '0.25rem 0 0', whiteSpace: 'pre-wrap' }}>{item.decisionNote}</p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function OwnerPendingRepairCard({ landlordId, item }: { landlordId: string; item: OwnerWorkOrderItem }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [declining, setDeclining] = useState(false);

  const refresh = () =>
    qc.invalidateQueries({ queryKey: [...agencyKeys.owner, landlordId, 'work-orders'] });

  const approve = useMutation({
    mutationFn: () =>
      api.post(`/owner/landlords/${encodeURIComponent(landlordId)}/work-orders/${encodeURIComponent(item.id)}/approve`, {
        note: note.trim() || undefined,
      }),
    onSuccess: async () => {
      await refresh();
      toast.saved(`Approved ${item.number}. ${item.agency.name} will tell the vendor.`);
    },
    onError: (err) => toast.failed(ownerErrorMessage(err)),
  });

  const decline = useMutation({
    mutationFn: () =>
      api.post(`/owner/landlords/${encodeURIComponent(landlordId)}/work-orders/${encodeURIComponent(item.id)}/decline`, {
        note: note.trim(),
      }),
    onSuccess: async () => {
      await refresh();
      toast.saved(`Declined ${item.number}. ${item.agency.name} has been notified.`);
    },
    onError: (err) => toast.failed(ownerErrorMessage(err)),
  });

  const busy = approve.isPending || decline.isPending;

  return (
    <div
      style={{
        border: '1px solid var(--nx-border, #e2e8f0)',
        borderRadius: 6,
        padding: '0.75rem',
        display: 'grid',
        gap: '0.5rem',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <strong>{item.number} · {item.jobTitle}</strong>
        {item.amount !== null ? <strong className="num">{formatKES(item.amount)}</strong> : null}
      </div>
      <span className="ad__sub">
        {item.property.name} · {item.unit ? `Unit ${item.unit.number}` : 'Whole property'} · Vendor: {item.vendor.name}
        {item.requestedAt ? ` · Asked ${formatDateTime(item.requestedAt)}` : ''}
      </span>
      {item.jobDescription ? (
        <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{item.jobDescription}</p>
      ) : null}

      {item.quoteLines.length > 0 ? (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Item</th>
                <th className="ad__right">Qty</th>
                <th className="ad__right">Unit</th>
                <th className="ad__right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {item.quoteLines.map((l) => (
                <tr key={l.id}>
                  <td>{l.description}</td>
                  <td className="ad__right num">{l.quantity}</td>
                  <td className="ad__right num">{formatKES(l.unitAmount)}</td>
                  <td className="ad__right num">{formatKES(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <label className="ad__field">
        <span>{declining ? 'Reason for declining (required)' : 'Note (optional)'}</span>
        <textarea
          className="ad__input"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={declining ? 'Tell the agency why you are declining…' : 'Optional note for the agency…'}
        />
      </label>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!declining ? (
          <>
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              disabled={busy}
              onClick={() => approve.mutate()}
            >
              {approve.isPending ? 'Approving…' : 'Approve'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={busy}
              onClick={() => setDeclining(true)}
            >
              Decline
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              disabled={busy || !note.trim()}
              onClick={() => decline.mutate()}
            >
              {decline.isPending ? 'Declining…' : 'Confirm decline'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={busy}
              onClick={() => setDeclining(false)}
            >
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

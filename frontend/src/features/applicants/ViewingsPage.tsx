import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { Sheet } from '../../components/Sheet';
import { usePropertyOptions } from '../portfolio/api';
import { Badge } from '../portfolio/ui';
import { applicantErrorMessage, applicantKeys } from './api';
import {
  formatNairobiTimeOnly,
  groupViewingsByDay,
  hasViewingStarted,
  VIEWING_STATUS,
} from './rules';
import type { ViewingItem, ViewingStatus } from './types';

const PAGE_SIZE = 25;

export function ViewingsPage() {
  const canUpdate = useCan('applicants:update');
  const queryClient = useQueryClient();
  const toast = useToast();
  const properties = usePropertyOptions();
  const today = todayInNairobi();

  const [propertyId, setPropertyId] = useState('');
  const [status, setStatus] = useState<'' | ViewingStatus>('');
  const [showPast, setShowPast] = useState(false);
  const [page, setPage] = useState(1);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const filters: Record<string, string> = {};
  if (!showPast) filters.from = today;
  if (propertyId) filters.propertyId = propertyId;
  if (status) filters.status = status;

  const viewingsQuery = useQuery({
    queryKey: applicantKeys.viewings({ ...filters, page }),
    queryFn: () => api.get<PageEnvelope<ViewingItem>>('/viewings', { ...filters, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['viewings'] });
    await queryClient.invalidateQueries({ queryKey: applicantKeys.all });
  };

  const outcomeMutation = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'attended' | 'no-show' }) =>
      api.post(`/viewings/${id}/${action}`, {}),
    onSuccess: async (_, vars) => {
      toast.saved(vars.action === 'attended' ? 'Marked attended.' : 'Marked no-show.');
      await invalidate();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const cancelMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api.post(`/viewings/${id}/cancel`, reason.trim() ? { reason: reason.trim() } : {}),
    onSuccess: async () => {
      setCancellingId(null);
      setCancelReason('');
      toast.saved('Viewing cancelled.');
      await invalidate();
    },
    onError: (err) => toast.failed(applicantErrorMessage(err)),
  });

  const groups = groupViewingsByDay(viewingsQuery.data?.data ?? [], today);

  return (
    <div className="pg pf__page">
      <div className="pf__head">
        <div>
          <h1>Viewings</h1>
          <p>Upcoming and recent unit viewings, grouped by day.</p>
        </div>
      </div>

      <div className="ad__filters pg-gap">
        <select
          className="ad__select"
          aria-label="Property filter"
          value={propertyId}
          onChange={(e) => {
            setPropertyId(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All properties</option>
          {(properties.data?.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        <select
          className="ad__select"
          aria-label="Status filter"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | ViewingStatus);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          <option value="BOOKED">Booked</option>
          <option value="ATTENDED">Attended</option>
          <option value="NO_SHOW">No-show</option>
          <option value="CANCELLED">Cancelled</option>
        </select>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.88rem' }}>
          <input
            type="checkbox"
            checked={showPast}
            onChange={(e) => {
              setShowPast(e.target.checked);
              setPage(1);
            }}
          />
          Include past days
        </label>
      </div>

      {viewingsQuery.isPending ? (
        <TableSkeleton />
      ) : viewingsQuery.isError ? (
        <p className="ad__error" role="alert">
          {applicantErrorMessage(viewingsQuery.error)}
        </p>
      ) : groups.length === 0 ? (
        <EmptyState
          title="No viewings scheduled"
          detail={
            showPast
              ? 'No viewings match these filters.'
              : 'Upcoming viewings booked online or by staff appear here.'
          }
        />
      ) : (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          {groups.map((group) => (
            <section key={group.day} className="fm__section">
              <div className="pf__sectionhead">
                <h2>{group.dayLabel}</h2>
              </div>
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                {group.items.map((v) => {
                  const started = hasViewingStarted(v.startsAt);
                  const waDigits = v.applicant.phone.replace(/\D+/g, '');
                  return (
                    <div
                      key={v.id}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.75rem',
                        padding: '0.75rem 0.9rem',
                        border: '1px solid var(--border)',
                        borderRadius: '0.6rem',
                        background: 'var(--card)',
                      }}
                    >
                      <div style={{ display: 'grid', gap: '0.2rem' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
                          <strong className="code">{formatNairobiTimeOnly(v.startsAt)}</strong>
                          <Link className="ad__link" to={`/app/applicants/${v.applicant.id}`}>
                            <strong>{v.applicant.name}</strong>
                          </Link>
                          <Badge table={VIEWING_STATUS} value={v.status} />
                        </div>
                        <div className="ad__sub">
                          Unit {v.unit.number} · {v.property.name} ({v.vacancy.title}) ·{' '}
                          <span className="code">{v.applicant.phone}</span>
                        </div>
                        {v.cancelReason ? (
                          <div className="ad__muted" style={{ fontSize: '0.8rem' }}>
                            {v.cancelReason}
                          </div>
                        ) : null}
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                        <a href={`tel:${v.applicant.phone}`} className="nx-btn nx-btn--sm">
                          Call
                        </a>
                        {waDigits ? (
                          <a
                            href={`https://wa.me/${waDigits}`}
                            target="_blank"
                            rel="noreferrer"
                            className="nx-btn nx-btn--sm"
                          >
                            WhatsApp ↗
                          </a>
                        ) : null}
                        {canUpdate && v.status === 'BOOKED' ? (
                          <>
                            {started ? (
                              <>
                                <button
                                  type="button"
                                  className="nx-btn nx-btn--sm nx-btn--primary"
                                  disabled={outcomeMutation.isPending}
                                  onClick={() =>
                                    outcomeMutation.mutate({ id: v.id, action: 'attended' })
                                  }
                                >
                                  Attended
                                </button>
                                <button
                                  type="button"
                                  className="nx-btn nx-btn--sm"
                                  disabled={outcomeMutation.isPending}
                                  onClick={() =>
                                    outcomeMutation.mutate({ id: v.id, action: 'no-show' })
                                  }
                                >
                                  No-show
                                </button>
                              </>
                            ) : null}
                            <button
                              type="button"
                              className="nx-btn nx-btn--sm"
                              onClick={() => {
                                setCancellingId(v.id);
                                setCancelReason('');
                              }}
                            >
                              Cancel
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
      <Pager meta={viewingsQuery.data?.meta} onPage={setPage} />

      {cancellingId ? (
        <Sheet
          title="Cancel viewing"
          busy={cancelMutation.isPending}
          onClose={() => setCancellingId(null)}
          footer={
            <>
              <button
                type="button"
                className="nx-btn"
                disabled={cancelMutation.isPending}
                onClick={() => setCancellingId(null)}
              >
                Keep viewing
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate({ id: cancellingId, reason: cancelReason })}
              >
                {cancelMutation.isPending ? 'Cancelling…' : 'Cancel viewing & text applicant'}
              </button>
            </>
          }
        >
          <div className="fm__grid sheet-grid">
            <p className="ad__muted fm__wide" style={{ margin: 0 }}>
              The applicant will receive an SMS letting them know the viewing was cancelled.
            </p>
            <label className="fld fm__wide">
              <span className="fld__label">Reason (optional, included in SMS)</span>
              <input
                className="au__input"
                maxLength={200}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
            </label>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

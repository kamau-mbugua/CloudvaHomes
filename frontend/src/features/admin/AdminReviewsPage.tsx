import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { platformErrorMessage } from '../platform/api';
import { REVIEW_REPORT_REASON_LABELS, type ReviewReportReason } from '../stays/types';

export interface PlatformReviewReportItem {
  id: string;
  orgId: string;
  organizationName: string;
  listing: { id: string; title: string };
  cleanliness: number;
  accuracy: number;
  location: number;
  value: number;
  overall: number;
  comment: string | null;
  guestFirstName: string;
  month: string;
  hostReply: string | null;
  hostRepliedAt: string | null;
  moderationState: 'NONE' | 'REPORTED' | 'KEPT' | 'REMOVED';
  reportReason: ReviewReportReason | null;
  reportNote: string | null;
  reportedAt: string | null;
  reporterName: string | null;
  decision: 'KEPT' | 'REMOVED' | null;
  decisionNote: string | null;
  decidedAt: string | null;
  deciderName: string | null;
  createdAt: string;
}

type ReportsTab = 'OPEN' | 'DECIDED';

export function AdminReviewsView({
  tab,
  items,
  total,
  page,
  pageCount,
  loading = false,
  error = null,
  busy = false,
  onChangeTab,
  onChangePage,
  onRemove,
  onKeep,
}: {
  tab: ReportsTab;
  items: PlatformReviewReportItem[];
  total: number;
  page: number;
  pageCount: number;
  loading?: boolean;
  /** The list failed to load; shown instead of the empty message. */
  error?: string | null;
  busy?: boolean;
  onChangeTab?: (next: ReportsTab) => void;
  onChangePage?: (next: number) => void;
  onRemove?: (id: string, reason: string) => Promise<unknown>;
  onKeep?: (id: string, note: string | null) => Promise<unknown>;
}) {
  const [actionFor, setActionFor] = useState<{ id: string; kind: 'remove' | 'keep' } | null>(null);
  const [text, setText] = useState('');

  async function submitDecision(e: FormEvent) {
    e.preventDefault();
    if (!actionFor) return;
    if (actionFor.kind === 'remove') {
      if (text.trim().length < 3 || !onRemove) return;
      await onRemove(actionFor.id, text.trim());
    } else if (onKeep) {
      await onKeep(actionFor.id, text.trim() || null);
    }
    setActionFor(null);
    setText('');
  }

  return (
    <div className="pg">
      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Reported reviews">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'OPEN'}
            className="pf__tab"
            onClick={() => onChangeTab?.('OPEN')}
          >
            To check
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'DECIDED'}
            className="pf__tab"
            onClick={() => onChangeTab?.('DECIDED')}
          >
            Decided
          </button>
        </div>
      </div>

      {loading ? (
        <p className="ad__muted">Loading reported reviews…</p>
      ) : error ? (
        <p className="ad__error" role="alert">
          {error}
        </p>
      ) : items.length === 0 ? (
        <p className="ad__muted">
          {tab === 'OPEN' ? 'No reported reviews waiting to be checked.' : 'No decided review reports yet.'}
        </p>
      ) : (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {items.map((r) => (
            <article
              key={r.id}
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                borderRadius: '0.75rem',
                padding: '1rem 1.25rem',
                display: 'grid',
                gap: '0.5rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div>
                  <strong>{r.organizationName}</strong> · {r.listing.title}
                </div>
                <strong>★ {r.overall.toFixed(1)} / 5</strong>
              </div>

              <div className="ad__muted" style={{ fontSize: '0.85rem' }}>
                {r.guestFirstName} · {r.month} · Cleanliness {r.cleanliness}/5 · Accuracy{' '}
                {r.accuracy}/5 · Location {r.location}/5 · Value {r.value}/5
              </div>

              {r.comment ? (
                <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{r.comment}</p>
              ) : (
                <p className="ad__muted" style={{ margin: 0 }}>
                  No comment.
                </p>
              )}

              {r.hostReply ? (
                <div style={{ paddingLeft: '0.75rem', borderLeft: '2px solid var(--border)' }}>
                  <div className="ad__muted" style={{ fontSize: '0.8rem', fontWeight: 600 }}>
                    Host reply
                  </div>
                  <p style={{ margin: '0.15rem 0 0', whiteSpace: 'pre-line' }}>{r.hostReply}</p>
                </div>
              ) : null}

              <div
                style={{
                  background: 'var(--bg-subtle, rgba(0,0,0,0.03))',
                  borderRadius: '0.5rem',
                  padding: '0.6rem 0.75rem',
                  fontSize: '0.88rem',
                  display: 'grid',
                  gap: '0.2rem',
                }}
              >
                <div>
                  <strong>Reported:</strong>{' '}
                  {r.reportReason ? REVIEW_REPORT_REASON_LABELS[r.reportReason] : '—'}
                  {r.reportedAt ? ` · ${formatDay(todayInNairobi(new Date(r.reportedAt)))}` : ''}
                  {r.reporterName ? ` · by ${r.reporterName}` : ''}
                </div>
                {r.reportNote ? <p style={{ margin: 0 }}>{r.reportNote}</p> : null}
              </div>

              {r.decision ? (
                <div style={{ fontSize: '0.88rem' }}>
                  <strong>Decision: {r.decision === 'REMOVED' ? 'Removed' : 'Kept'}</strong>
                  {r.decidedAt ? ` on ${formatDay(todayInNairobi(new Date(r.decidedAt)))}` : ''}
                  {r.deciderName ? ` by ${r.deciderName}` : ''}
                  {r.decisionNote ? ` — ${r.decisionNote}` : ''}
                </div>
              ) : tab === 'OPEN' ? (
                actionFor?.id === r.id ? (
                  <form onSubmit={(e) => void submitDecision(e)} style={{ display: 'grid', gap: '0.5rem' }}>
                    <label className="au__field">
                      <span className="au__labelrow">
                        {actionFor.kind === 'remove'
                          ? 'Reason for removal (shown to the host and guest, 3–500 chars)'
                          : 'Note for the host (optional, up to 500 chars)'}
                      </span>
                      <textarea
                        className="au__input"
                        rows={2}
                        maxLength={500}
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button
                        type="submit"
                        className="nx-btn nx-btn--primary nx-btn--sm"
                        disabled={busy || (actionFor.kind === 'remove' && text.trim().length < 3)}
                      >
                        {busy
                          ? 'Saving…'
                          : actionFor.kind === 'remove'
                            ? 'Confirm remove'
                            : 'Confirm keep'}
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busy}
                        onClick={() => {
                          setActionFor(null);
                          setText('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => {
                        setActionFor({ id: r.id, kind: 'remove' });
                        setText('');
                      }}
                    >
                      Remove
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => {
                        setActionFor({ id: r.id, kind: 'keep' });
                        setText('');
                      }}
                    >
                      Keep
                    </button>
                  </div>
                )
              ) : null}
            </article>
          ))}
        </div>
      )}

      {pageCount > 1 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '1rem' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={page <= 1}
            onClick={() => onChangePage?.(page - 1)}
          >
            Previous
          </button>
          <span className="ad__muted" style={{ fontSize: '0.85rem' }}>
            Page {page} of {pageCount} ({total} total)
          </span>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={page >= pageCount}
            onClick={() => onChangePage?.(page + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function AdminReviewsPage() {
  const [tab, setTab] = useState<ReportsTab>('OPEN');
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const toast = useToast();

  const listQuery = useQuery({
    queryKey: ['platform', 'review-reports', tab, page],
    queryFn: () =>
      api.get<PageEnvelope<PlatformReviewReportItem>>('/platform/review-reports', {
        status: tab,
        page,
        pageSize: 20,
      }),
  });

  const removeMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api.post(`/platform/review-reports/${id}/remove`, { reason }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform', 'review-reports'] });
      await queryClient.invalidateQueries({ queryKey: ['platform', 'stats'] });
      toast.saved('Review removed.');
    },
    onError: (err) => toast.failed(platformErrorMessage(err)),
  });

  const keepMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string | null }) =>
      api.post(`/platform/review-reports/${id}/keep`, { note }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform', 'review-reports'] });
      await queryClient.invalidateQueries({ queryKey: ['platform', 'stats'] });
      toast.saved('Review kept.');
    },
    onError: (err) => toast.failed(platformErrorMessage(err)),
  });

  const items = listQuery.data?.data ?? [];
  const meta = listQuery.data?.meta;
  const total = meta?.total ?? 0;
  const pageCount = meta ? Math.max(1, Math.ceil(meta.total / meta.pageSize)) : 1;

  return (
    <AdminReviewsView
      tab={tab}
      items={items}
      total={total}
      page={page}
      pageCount={pageCount}
      loading={listQuery.isPending}
      error={listQuery.isError ? platformErrorMessage(listQuery.error) : null}
      busy={removeMutation.isPending || keepMutation.isPending}
      onChangeTab={(next) => {
        setTab(next);
        setPage(1);
      }}
      onChangePage={setPage}
      onRemove={(id, reason) => removeMutation.mutateAsync({ id, reason })}
      onKeep={(id, note) => keepMutation.mutateAsync({ id, note })}
    />
  );
}

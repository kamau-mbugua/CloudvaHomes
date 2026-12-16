import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, buildUrl, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDateTime } from '../../lib/dates';
import { minorToInput } from '../../lib/money';
import { formatMaintenancePlace } from './planned';
import {
  MAINTENANCE_CATEGORIES,
  MAINTENANCE_PRIORITIES,
  type PublicWorkOrder,
} from './types';
import {
  evaluateQuoteDraft,
  formatWorkOrderKES,
  isDeclineFormValid,
  isVendorUpdateFormValid,
  MAX_WORK_ORDER_QUOTE_LINES,
  type QuoteLineFormDraft,
  workOrderStatusMeta,
} from './workOrderRules';

function emptyQuoteLine(): QuoteLineFormDraft {
  return { description: '', quantity: '1', unitPriceShillings: '' };
}

/**
 * Public vendor work-order page (`/w/:token`, phase 18 slice 1): mobile-first view for a
 * vendor to review instructions, accept/decline, submit or revise an itemised quote, upload
 * photos, post progress updates, and mark the job done — with zero tenant details exposed.
 */
export function WorkOrderLinkPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const queryKey = ['public-work-order', token] as const;

  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [quoteLines, setQuoteLines] = useState<QuoteLineFormDraft[] | null>(null);
  const [quoteNote, setQuoteNote] = useState<string | null>(null);
  const [quotePhotos, setQuotePhotos] = useState<string[] | null>(null);

  const [updateNote, setUpdateNote] = useState('');
  const [updatePhotos, setUpdatePhotos] = useState<string[]>([]);

  const [doneNote, setDoneNote] = useState('');
  const [donePhotos, setDonePhotos] = useState<string[]>([]);

  const [declining, setDeclining] = useState(false);
  const [declineReason, setDeclineReason] = useState('');

  const woQuery = useQuery({
    queryKey,
    queryFn: () =>
      api
        .get<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}`,
          undefined,
        )
        .then((r) => r.data),
    retry: false,
  });

  const wo = woQuery.data;

  const setWorkOrder = (updated: PublicWorkOrder) => {
    qc.setQueryData(queryKey, updated);
  };

  const acceptMut = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/accept`,
          {},
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: setWorkOrder,
  });

  const startMut = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/start`,
          {},
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: setWorkOrder,
  });

  const quoteMut = useMutation({
    mutationFn: (body: {
      lines: { description: string; quantity: string; unitAmount: number }[];
      note?: string;
      photoUploadIds?: string[];
    }) =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/quote`,
          body,
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: (updated) => {
      setWorkOrder(updated);
      setQuoteLines(null);
      setQuoteNote(null);
      setQuotePhotos(null);
    },
  });

  const updateMut = useMutation({
    mutationFn: (body: { note?: string; photoUploadIds?: string[] }) =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/updates`,
          body,
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: (updated) => {
      setWorkOrder(updated);
      setUpdateNote('');
      setUpdatePhotos([]);
    },
  });

  const doneMut = useMutation({
    mutationFn: (body: { note?: string; photoUploadIds?: string[] }) =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/done`,
          body,
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: (updated) => {
      setWorkOrder(updated);
      setDoneNote('');
      setDonePhotos([]);
    },
  });

  const declineMut = useMutation({
    mutationFn: (body: { reason: string }) =>
      api
        .post<DataEnvelope<PublicWorkOrder>>(
          `/public/work-orders/${encodeURIComponent(token)}/decline`,
          body,
          { skipAuthRetry: true },
        )
        .then((r) => r.data),
    onSuccess: (updated) => {
      setWorkOrder(updated);
      setDeclining(false);
      setDeclineReason('');
    },
  });

  const uploadPhoto = async (
    e: ChangeEvent<HTMLInputElement>,
    onUploaded?: (uploadId: string) => void,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const res = await api.upload<DataEnvelope<{ id: string }>>(
        `/public/work-orders/${encodeURIComponent(token)}/photos`,
        { file },
        { skipAuthRetry: true },
      );
      await qc.invalidateQueries({ queryKey });
      onUploaded?.(res.data.id);
    } catch (err) {
      setUploadError(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const activeQuoteLines: QuoteLineFormDraft[] =
    quoteLines ??
    (wo?.quote && wo.quote.lines.length > 0
      ? wo.quote.lines.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPriceShillings: minorToInput(l.unitAmount).replace(/,/g, ''),
        }))
      : [emptyQuoteLine()]);
  const activeQuoteNote = quoteNote ?? wo?.quote?.note ?? '';
  const activeQuotePhotos = quotePhotos ?? wo?.quote?.photoUploadIds ?? [];

  const quoteEval = evaluateQuoteDraft(activeQuoteLines, activeQuoteNote);

  const submitQuote = (e: FormEvent) => {
    e.preventDefault();
    if (!quoteEval.valid) return;
    quoteMut.mutate({
      lines: quoteEval.payloadLines,
      note: activeQuoteNote.trim() || undefined,
      photoUploadIds: activeQuotePhotos.length > 0 ? activeQuotePhotos : undefined,
    });
  };

  const submitUpdate = (e: FormEvent) => {
    e.preventDefault();
    if (!isVendorUpdateFormValid({ note: updateNote, photoUploadIds: updatePhotos })) return;
    updateMut.mutate({
      note: updateNote.trim() || undefined,
      photoUploadIds: updatePhotos.length > 0 ? updatePhotos : undefined,
    });
  };

  const submitDone = (e: FormEvent) => {
    e.preventDefault();
    doneMut.mutate({
      note: doneNote.trim() || undefined,
      photoUploadIds: donePhotos.length > 0 ? donePhotos : undefined,
    });
  };

  const submitDecline = (e: FormEvent) => {
    e.preventDefault();
    if (!isDeclineFormValid(declineReason)) return;
    declineMut.mutate({ reason: declineReason.trim() });
  };

  const photoUrl = (uploadId: string) =>
    buildUrl(
      `/public/work-orders/${encodeURIComponent(token)}/photos/${encodeURIComponent(uploadId)}`,
    );

  const statusMeta = wo ? workOrderStatusMeta(wo.status) : null;

  return (
    <main className="pg" style={{ maxWidth: 680, margin: '0 auto', padding: '28px 16px' }}>
      <h1 className="adm__h1">Work order</h1>

      {woQuery.isPending ? <p className="ad__muted">Loading work order…</p> : null}

      {woQuery.isError ? (
        <div className="ag__card" style={{ padding: '1.25rem' }}>
          <strong>This work order link is not valid or has expired</strong>
          <p className="ad__muted" style={{ marginTop: '0.5rem' }}>
            Check the latest SMS from KodiHQ, or call the property manager for a fresh link.
          </p>
        </div>
      ) : null}

      {wo && statusMeta ? (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <div className="ag__card" style={{ padding: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <span className="code">{wo.number}</span>
                <h2 style={{ margin: '0.25rem 0 0', fontSize: '1.2rem' }}>{wo.request.title}</h2>
              </div>
              <span className={statusMeta.badgeClass}>{statusMeta.label}</span>
            </div>
            <p className="ad__muted" style={{ margin: '0.5rem 0 0' }}>
              {statusMeta.summary}
            </p>

            <dl className="tp__facts" style={{ marginTop: '0.85rem' }}>
              <div>
                <dt>Property & unit</dt>
                <dd>
                  {formatMaintenancePlace(wo.property.name, wo.unit, {
                    style: 'public',
                    includeFloor: true,
                  })}
                  {wo.property.location ? ` · ${wo.property.location}` : ''}
                </dd>
              </div>
              <div>
                <dt>Category & priority</dt>
                <dd>
                  {MAINTENANCE_CATEGORIES[wo.request.category] ?? wo.request.category} ·{' '}
                  {MAINTENANCE_PRIORITIES[wo.request.priority] ?? wo.request.priority}
                </dd>
              </div>
              <div>
                <dt>Managed by</dt>
                <dd>
                  {wo.organization.name} ·{' '}
                  <a href={`tel:${wo.organization.phone}`}>{wo.organization.phone}</a>
                </dd>
              </div>
              <div>
                <dt>Vendor</dt>
                <dd>{wo.vendor.name}</dd>
              </div>
              {wo.approvedAmount !== null ? (
                <div>
                  <dt>Approved amount</dt>
                  <dd className="num">{formatWorkOrderKES(wo.approvedAmount)}</dd>
                </div>
              ) : !wo.quoteRequired && wo.agreedAmount !== null ? (
                <div>
                  <dt>Agreed price</dt>
                  <dd className="num">{formatWorkOrderKES(wo.agreedAmount)}</dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
            <div>
              <strong>What needs fixing</strong>
              <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>{wo.request.description}</p>
            </div>

            {wo.instructions ? (
              <div>
                <strong>Instructions</strong>
                <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>{wo.instructions}</p>
              </div>
            ) : null}

            {wo.request.photoUploadIds.length > 0 ? (
              <div style={{ display: 'grid', gap: '0.4rem' }}>
                <span className="ad__sub">Photos from the unit</span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {wo.request.photoUploadIds.map((pid) => (
                    <img
                      key={pid}
                      src={photoUrl(pid)}
                      alt="Reported issue"
                      style={{
                        width: 112,
                        height: 112,
                        objectFit: 'cover',
                        borderRadius: 8,
                        border: '1px solid var(--nx-border, #e2e8f0)',
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {wo.quote ? (
            <div className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong>Submitted quote</strong>
                <strong className="num">{formatWorkOrderKES(wo.quote.total)}</strong>
              </div>
              <div className="ad__tablewrap">
                <table className="ad__table">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="num">Qty</th>
                      <th className="num">Unit</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {wo.quote.lines.map((line) => (
                      <tr key={line.position}>
                        <td>{line.description}</td>
                        <td className="num">{line.quantity}</td>
                        <td className="num">{formatWorkOrderKES(line.unitAmount)}</td>
                        <td className="num">{formatWorkOrderKES(line.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {wo.quote.note ? (
                <p className="ad__muted" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                  {wo.quote.note}
                </p>
              ) : null}
            </div>
          ) : null}

          {wo.canAccept || wo.canStart || wo.canDecline ? (
            <div className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {wo.canAccept ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={acceptMut.isPending}
                    onClick={() => acceptMut.mutate()}
                  >
                    {acceptMut.isPending ? 'Accepting…' : 'Accept job'}
                  </button>
                ) : null}
                {wo.canStart ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={startMut.isPending}
                    onClick={() => startMut.mutate()}
                  >
                    {startMut.isPending ? 'Starting…' : 'Start work'}
                  </button>
                ) : null}
                {wo.canDecline && !declining ? (
                  <button
                    type="button"
                    className="nx-btn"
                    onClick={() => setDeclining(true)}
                  >
                    Decline job
                  </button>
                ) : null}
              </div>

              {acceptMut.isError ? (
                <p className="ad__error" role="alert" style={{ margin: 0 }}>
                  {errorMessage(acceptMut.error)}
                </p>
              ) : null}
              {startMut.isError ? (
                <p className="ad__error" role="alert" style={{ margin: 0 }}>
                  {errorMessage(startMut.error)}
                </p>
              ) : null}

              {wo.canDecline && declining ? (
                <form className="sheet-form" onSubmit={submitDecline}>
                  <div className="fld">
                    <label className="fld__label" htmlFor="wo-decline-reason">
                      Reason for declining
                    </label>
                    <textarea
                      id="wo-decline-reason"
                      rows={2}
                      maxLength={500}
                      placeholder="Let the manager know why you cannot take this job…"
                      value={declineReason}
                      onChange={(e) => setDeclineReason(e.target.value)}
                      required
                    />
                  </div>
                  {declineMut.isError ? (
                    <p className="ad__error" role="alert" style={{ marginTop: '0.5rem' }}>
                      {errorMessage(declineMut.error)}
                    </p>
                  ) : null}
                  <div style={{ display: 'flex', gap: 8, marginTop: '0.75rem' }}>
                    <button
                      type="submit"
                      className="nx-btn nx-btn--primary"
                      disabled={declineMut.isPending || !isDeclineFormValid(declineReason)}
                    >
                      {declineMut.isPending ? 'Sending…' : 'Confirm decline'}
                    </button>
                    <button
                      type="button"
                      className="nx-btn"
                      onClick={() => setDeclining(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}

          {wo.canQuote ? (
            <div className="ag__card" style={{ padding: '1rem' }}>
              <strong>{wo.quote ? 'Update quote' : 'Send quote'}</strong>
              <form className="sheet-form" onSubmit={submitQuote} style={{ marginTop: '0.75rem', display: 'grid', gap: '0.75rem' }}>
                {activeQuoteLines.map((line, idx) => {
                  const lineMinor = quoteEval.lineAmounts[idx] ?? null;
                  return (
                    <div
                      key={idx}
                      style={{
                        display: 'grid',
                        gap: 8,
                        padding: '0.65rem',
                        borderRadius: 8,
                        border: '1px solid var(--nx-border, #e2e8f0)',
                      }}
                    >
                      <input
                        className="nx-input"
                        type="text"
                        placeholder="Item or labour description"
                        value={line.description}
                        onChange={(e) => {
                          const next = [...activeQuoteLines];
                          next[idx] = { ...line, description: e.target.value };
                          setQuoteLines(next);
                        }}
                        required
                      />
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <input
                          className="nx-input num"
                          type="text"
                          inputMode="decimal"
                          placeholder="Qty"
                          aria-label="Quantity"
                          style={{ width: 96 }}
                          value={line.quantity}
                          onChange={(e) => {
                            const next = [...activeQuoteLines];
                            next[idx] = { ...line, quantity: e.target.value };
                            setQuoteLines(next);
                          }}
                          required
                        />
                        <input
                          className="nx-input num"
                          type="text"
                          inputMode="decimal"
                          placeholder="Unit price (KES)"
                          aria-label="Unit price (KES)"
                          style={{ flex: '1 1 140px' }}
                          value={line.unitPriceShillings}
                          onChange={(e) => {
                            const next = [...activeQuoteLines];
                            next[idx] = { ...line, unitPriceShillings: e.target.value };
                            setQuoteLines(next);
                          }}
                          required
                        />
                        <span className="num" style={{ minWidth: 96, textAlign: 'right' }}>
                          {lineMinor !== null ? formatWorkOrderKES(lineMinor) : '—'}
                        </span>
                        {activeQuoteLines.length > 1 ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            onClick={() =>
                              setQuoteLines(activeQuoteLines.filter((_, i) => i !== idx))
                            }
                          >
                            Remove
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  {activeQuoteLines.length < MAX_WORK_ORDER_QUOTE_LINES ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => setQuoteLines([...activeQuoteLines, emptyQuoteLine()])}
                    >
                      + Add line
                    </button>
                  ) : <span />}
                  <strong className="num">Total: {formatWorkOrderKES(quoteEval.total)}</strong>
                </div>

                <div>
                  <div className="fld">
                    <label className="fld__label" htmlFor="wo-quote-note">
                      Quote note (optional)
                    </label>
                    <textarea
                      id="wo-quote-note"
                      rows={2}
                      placeholder="Parts, warranty or timing details…"
                      value={activeQuoteNote}
                      onChange={(e) => setQuoteNote(e.target.value)}
                    />
                  </div>
                </div>

                {activeQuotePhotos.length > 0 ? (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {activeQuotePhotos.map((pid) => (
                      <img
                        key={pid}
                        src={photoUrl(pid)}
                        alt="Quote attachment"
                        style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 8 }}
                      />
                    ))}
                  </div>
                ) : null}

                {wo.canUploadPhoto ? (
                  <div>
                    <label className="nx-btn nx-btn--sm" style={{ cursor: 'pointer' }}>
                      {uploading ? 'Uploading photo…' : 'Add photo'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={uploading}
                        onChange={(e) =>
                          uploadPhoto(e, (id) =>
                            setQuotePhotos([...new Set([...activeQuotePhotos, id])]),
                          )
                        }
                        style={{ display: 'none' }}
                      />
                    </label>
                  </div>
                ) : null}

                {uploadError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0 }}>
                    {uploadError}
                  </p>
                ) : null}
                {quoteMut.isError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0 }}>
                    {errorMessage(quoteMut.error)}
                  </p>
                ) : null}

                <div>
                  <button
                    type="submit"
                    className="nx-btn nx-btn--primary"
                    disabled={quoteMut.isPending || uploading || !quoteEval.valid}
                  >
                    {quoteMut.isPending ? 'Sending quote…' : wo.quote ? 'Update quote' : 'Send quote'}
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {wo.canUpdate ? (
            <div className="ag__card" style={{ padding: '1rem' }}>
              <strong>Post progress update</strong>
              <form className="sheet-form" onSubmit={submitUpdate} style={{ marginTop: '0.75rem', display: 'grid', gap: '0.75rem' }}>
                <div className="fld">
                  <textarea
                    rows={2}
                    placeholder="Share progress or parts status…"
                    value={updateNote}
                    onChange={(e) => setUpdateNote(e.target.value)}
                  />
                </div>
                {updatePhotos.length > 0 ? (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {updatePhotos.map((pid) => (
                      <img
                        key={pid}
                        src={photoUrl(pid)}
                        alt="Progress"
                        style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 8 }}
                      />
                    ))}
                  </div>
                ) : null}
                {wo.canUploadPhoto ? (
                  <div>
                    <label className="nx-btn nx-btn--sm" style={{ cursor: 'pointer' }}>
                      {uploading ? 'Uploading photo…' : 'Add photo'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={uploading}
                        onChange={(e) =>
                          uploadPhoto(e, (id) =>
                            setUpdatePhotos((prev) => [...new Set([...prev, id])]),
                          )
                        }
                        style={{ display: 'none' }}
                      />
                    </label>
                  </div>
                ) : null}
                {updateMut.isError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0 }}>
                    {errorMessage(updateMut.error)}
                  </p>
                ) : null}
                <div>
                  <button
                    type="submit"
                    className="nx-btn"
                    disabled={
                      updateMut.isPending ||
                      uploading ||
                      !isVendorUpdateFormValid({ note: updateNote, photoUploadIds: updatePhotos })
                    }
                  >
                    {updateMut.isPending ? 'Posting…' : 'Post update'}
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {wo.canDone ? (
            <div className="ag__card" style={{ padding: '1rem' }}>
              <strong>Mark job done</strong>
              <form className="sheet-form" onSubmit={submitDone} style={{ marginTop: '0.75rem', display: 'grid', gap: '0.75rem' }}>
                <div className="fld">
                  <textarea
                    rows={3}
                    placeholder="Describe the completed work and parts used…"
                    value={doneNote}
                    onChange={(e) => setDoneNote(e.target.value)}
                  />
                </div>
                {donePhotos.length > 0 ? (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {donePhotos.map((pid) => (
                      <img
                        key={pid}
                        src={photoUrl(pid)}
                        alt="Completed work"
                        style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 8 }}
                      />
                    ))}
                  </div>
                ) : null}
                {wo.canUploadPhoto ? (
                  <div>
                    <label className="nx-btn nx-btn--sm" style={{ cursor: 'pointer' }}>
                      {uploading ? 'Uploading photo…' : 'Add completion photo'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={uploading}
                        onChange={(e) =>
                          uploadPhoto(e, (id) =>
                            setDonePhotos((prev) => [...new Set([...prev, id])]),
                          )
                        }
                        style={{ display: 'none' }}
                      />
                    </label>
                  </div>
                ) : null}
                {uploadError && !wo.canQuote ? (
                  <p className="ad__error" role="alert" style={{ margin: 0 }}>
                    {uploadError}
                  </p>
                ) : null}
                {doneMut.isError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0 }}>
                    {errorMessage(doneMut.error)}
                  </p>
                ) : null}
                <div>
                  <button
                    type="submit"
                    className="nx-btn nx-btn--primary"
                    disabled={doneMut.isPending || uploading}
                  >
                    {doneMut.isPending ? 'Saving…' : 'Mark job done'}
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {wo.updates.length > 0 ? (
            <div className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.65rem' }}>
              <strong>Activity</strong>
              {wo.updates.map((u) => (
                <div
                  key={u.id}
                  style={{
                    borderTop: '1px solid var(--nx-border, #e2e8f0)',
                    paddingTop: '0.55rem',
                    display: 'grid',
                    gap: '0.25rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span className="ad__sub">
                      <strong>{u.actor === 'VENDOR' ? 'You' : 'Property manager'}</strong>
                      {u.toStatus ? ` · ${workOrderStatusMeta(u.toStatus).label}` : ''}
                    </span>
                    <span className="ad__muted" style={{ fontSize: '0.82rem' }}>
                      {formatDateTime(u.createdAt)}
                    </span>
                  </div>
                  {u.note ? <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{u.note}</p> : null}
                  {u.photoUploadIds.length > 0 ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
                      {u.photoUploadIds.map((pid) => (
                        <img
                          key={pid}
                          src={photoUrl(pid)}
                          alt="Update attachment"
                          style={{ width: 80, height: 80, objectFit: 'cover', borderRadius: 6 }}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

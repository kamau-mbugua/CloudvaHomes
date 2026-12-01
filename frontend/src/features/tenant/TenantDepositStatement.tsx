import { useState } from 'react';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import { saveBlob } from '../../lib/files';
import { formatKES } from '../../lib/money';
import { unwrap } from '../payments/rules';
import { DEDUCTION_KIND, canDownloadSettlementPdf, checkDisputeReason, settlementOutcome, tenantStatusText } from '../payments/settlement';
import type { DepositSettlement } from '../payments/settlement';
import { PrivateFilePreview } from '../uploads/ui';
import { tenantErrorMessage } from './api';
import { homeText } from './rules';
import type { ConsolidatedTenancy } from './types';

/**
 * Phase 14: the deposit statement after move-out. The tenant sees what is kept from their
 * deposit and why, with the inspection photos, then agrees or raises a concern. Only sent
 * statements reach the portal (drafts are staff-only).
 */

const path = (t: ConsolidatedTenancy) =>
  `/tenant/accounts/${encodeURIComponent(t.tenantId)}/tenancies/${encodeURIComponent(t.id)}/deposit-settlement`;
const depositStatementKey = (t: ConsolidatedTenancy) => ['tenant', t.tenantId, 'deposit-settlement', t.id] as const;

export function TenantDepositStatements({ tenancies }: { tenancies: ConsolidatedTenancy[] }) {
  const candidates = tenancies.filter(
    (t) => t.kind !== 'OWNERSHIP' && (t.status === 'NOTICE' || t.status === 'ENDED'),
  );
  const results = useQueries({
    queries: candidates.map((t) => ({
      queryKey: depositStatementKey(t),
      queryFn: () => api.get<unknown>(path(t)).then((b) => unwrap<DepositSettlement | null>(b)),
    })),
  });
  const shown = candidates
    .map((t, i) => ({ t, s: results[i]?.data ?? null }))
    .filter((x): x is { t: ConsolidatedTenancy; s: DepositSettlement } => !!x.s);
  if (!shown.length) return null;
  return (
    <>
      {shown.map(({ t, s }) => <StatementCard key={t.id} tenancy={t} s={s} />)}
    </>
  );
}

function StatementCard({ tenancy, s }: { tenancy: ConsolidatedTenancy; s: DepositSettlement }) {
  const queryClient = useQueryClient();
  const [concern, setConcern] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const status = tenantStatusText(s, tenancy.orgName);

  const downloadPdf = async () => {
    setDownloading(true);
    setMessage(null);
    try {
      const blob = await api.blob(`${path(tenancy)}/pdf`);
      const unitLabel = typeof tenancy.unit === 'string' ? tenancy.unit : tenancy.unit?.number ?? tenancy.id.slice(0, 8);
      const safeUnit = (unitLabel || tenancy.id.slice(0, 8)).replace(/[^A-Za-z0-9_-]/g, '_');
      saveBlob(blob, `Move-out-statement-${safeUnit}.pdf`, 'application/pdf');
    } catch (e) {
      setMessage(tenantErrorMessage(e, tenancy.orgName));
    } finally {
      setDownloading(false);
    }
  };

  const answer = useMutation({
    mutationFn: (body: { kind: 'agree' | 'dispute'; reason?: string }) =>
      api.post(`${path(tenancy)}/${body.kind}`, { sentAt: s.sentAt, ...(body.reason ? { reason: body.reason } : {}) }),
    onSuccess: async () => {
      setConcern(null);
      setMessage(null);
      await queryClient.invalidateQueries({ queryKey: depositStatementKey(tenancy) });
    },
    onError: async (e) => {
      if (e instanceof ApiError && e.code === 'DEPOSIT_SETTLEMENT_CHANGED') {
        setConcern(null);
        setMessage('The statement was updated. Please review it again.');
        await queryClient.invalidateQueries({ queryKey: depositStatementKey(tenancy) });
        return;
      }
      const field = e instanceof ApiError ? e.details.find((d) => d.field === 'reason') : undefined;
      if (field) setFieldError(field.message);
      else setMessage(tenantErrorMessage(e, tenancy.orgName));
    },
  });

  const sendConcern = () => {
    const problem = checkDisputeReason(concern ?? '');
    if (problem) {
      setFieldError(problem);
      return;
    }
    setFieldError(null);
    answer.mutate({ kind: 'dispute', reason: (concern ?? '').trim() });
  };

  return (
    <section className="ag__card td__statement" aria-label="Deposit statement">
      <div className="tp__cardhead">
        <h3>Deposit statement</h3>
        <span className="ad__sub">{homeText(tenancy)} · {tenancy.orgName}</span>
      </div>
      {message ? <p className="ad__callout ad__callout--warn" role="status">{message}</p> : null}
      <ul className="tp__rows">
        {s.deductions.length === 0 ? <li className="ad__muted">Nothing is kept from your deposit.</li> : null}
        {s.deductions.map((d) => (
          <li key={d.id} className="tp__row">
            <span className="tp__rowmain">
              <strong>{d.reason}</strong>
              <span className="ad__sub">
                {DEDUCTION_KIND[d.kind]}{d.invoiceNumber ? ` · ${d.invoiceNumber}` : ''}{d.inspectionArea ? ` · ${d.inspectionArea}` : ''}
              </span>
              {d.photoUploadId ? (
                <PrivateFilePreview
                  path={`/tenant/accounts/${encodeURIComponent(tenancy.tenantId)}/tenancies/${encodeURIComponent(tenancy.id)}/inspections/MOVE_OUT/photos/${encodeURIComponent(d.photoUploadId)}`}
                  alt={d.inspectionArea ?? d.reason} className="ins__photo" />
              ) : null}
            </span>
            <span className="num">{formatKES(d.amount)}</span>
          </li>
        ))}
      </ul>
      <dl className="tp__facts">
        <div><dt>Deposit held</dt><dd className="num">{formatKES(s.held)}</dd></div>
        <div><dt>Kept</dt><dd className="num">{formatKES(s.deductionsTotal)}</dd></div>
      </dl>
      <p className="td__big">{settlementOutcome(s)}</p>
      {s.note ? <p className="ad__muted">{s.note}</p> : null}

      {status ? (
        <>
          <p className="ad__muted" role="status">{status}</p>
          {canDownloadSettlementPdf(s) ? (
            <div className="tp__actions">
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={downloading}
                onClick={() => void downloadPdf()}
              >
                {downloading ? 'Downloading…' : 'Download move-out statement'}
              </button>
            </div>
          ) : null}
        </>
      ) : concern === null ? (
        <div className="tp__actions">
          <button type="button" className="nx-btn nx-btn--primary" disabled={answer.isPending} onClick={() => answer.mutate({ kind: 'agree' })}>
            I agree
          </button>
          <button type="button" className="nx-btn" disabled={answer.isPending} onClick={() => { setFieldError(null); setConcern(''); }}>
            Raise a concern
          </button>
        </div>
      ) : (
        <div className="pf__dialogform">
          <label htmlFor={`concern-${s.id}`}>What do you disagree with?</label>
          <textarea id={`concern-${s.id}`} rows={3} maxLength={1000} value={concern}
            onChange={(e) => setConcern(e.target.value)} aria-invalid={Boolean(fieldError)} />
          {fieldError ? <p className="ad__error" role="alert">{fieldError}</p> : null}
          <div className="tp__actions">
            <button type="button" className="nx-btn nx-btn--primary" disabled={answer.isPending} onClick={sendConcern}>Send</button>
            <button type="button" className="nx-btn" disabled={answer.isPending} onClick={() => setConcern(null)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

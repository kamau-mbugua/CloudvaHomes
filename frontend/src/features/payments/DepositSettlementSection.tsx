import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import { useAuthState } from '../../lib/auth/useAuth';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, minorToInput } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import type { TenancyStatus } from '../portfolio/types';
import { Field } from '../portfolio/ui';
import { PrivateFilePreview } from '../uploads/ui';
import { AFTER_PAYMENT_KEYS, keys, paymentsErrorMessage, useDepositSettlement } from './api';
import {
  DEDUCTION_KIND,
  NOTICE_APPROVE_HINT,
  REFUND_METHOD,
  SECOND_APPROVER_BLOCK_TEXT,
  SETTLEMENT_STATUS,
  approvePreviewLines,
  checkDeductions,
  checkRefundForm,
  checkResolutionNote,
  draftTotals,
  isEditable,
  needsAnotherRefundRecorder,
  settlementOutcome,
  staffStatusText,
} from './settlement';
import type {
  DeductionDraft,
  DeductionKind,
  DepositSettlement,
  RefundMethod,
  SettlementEnvelope,
} from './settlement';

/**
 * Phase 14: the move-out deposit statement for a tenancy on notice or ended. Staff list what is
 * kept, send it for the tenant to agree or dispute, approve it once the tenancy has ended
 * (booking the charges invoice and applying the deposit), and record the refund payout.
 */

const tone = (s: DepositSettlement['status']) =>
  s === 'AGREED' || s === 'APPROVED' || s === 'PAID'
    ? 'ad__badge--ok'
    : s === 'DISPUTED'
      ? 'ad__badge--warn'
      : 'ad__badge--info';

export function DepositSettlementSection({
  tenancyId,
  tenancyStatus,
  who,
  canEdit,
}: {
  tenancyId: string;
  tenancyStatus: TenancyStatus;
  who: string;
  /** `payments:refund`: draft, edit, send, approve and record refund. */
  canEdit: boolean;
}) {
  const query = useDepositSettlement(tenancyId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const viewerUserId = useAuthState().session?.user.id ?? null;
  const [editing, setEditing] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [approving, setApproving] = useState<'agreed' | 'override' | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: () => api.post(`/tenancies/${tenancyId}/deposit-settlement/send`, {}),
    onSuccess: async () => {
      toast.saved(`The deposit statement was sent to ${who}.`);
      setConfirmSend(false);
      await queryClient.invalidateQueries({ queryKey: keys.deposits });
    },
    onError: (e) => {
      setConfirmSend(false);
      setSendError(paymentsErrorMessage(e));
    },
  });

  if (query.isPending) return <TableSkeleton rows={2} />;
  if (query.isError) return <p className="ad__error" role="alert">{paymentsErrorMessage(query.error)}</p>;
  const env = query.data;
  const s = env.settlement;
  const ended = tenancyStatus === 'ENDED';
  const canApproveAgreed = s?.status === 'AGREED';
  const canApproveOverride = s?.status === 'SENT_TO_TENANT' || s?.status === 'DISPUTED';
  const blockedBySecondApprover =
    !!s &&
    s.status === 'APPROVED' &&
    needsAnotherRefundRecorder(s, {
      depositRefundSecondApprover: Boolean(env.depositRefundSecondApprover),
      viewerUserId,
    });

  return (
    <section className="py__settlement" aria-label="Deposit settlement">
      <div className="py__deposithead">
        <div>
          <strong>Deposit settlement</strong>{' '}
          {s ? <span className={`ad__badge ${tone(s.status)}`}>{SETTLEMENT_STATUS[s.status]}</span> : null}
          {s ? (
            <span className="ad__sub">{staffStatusText(s)}</span>
          ) : (
            <span className="ad__sub">List what is kept from the deposit, then send it to the tenant to agree.</span>
          )}
        </div>
        {canEdit ? (
          <div className="py__settleactions">
            {isEditable(s) ? (
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => setEditing(true)}>
                {!s ? 'Start statement' : s.status === 'DISPUTED' ? 'Edit and resend' : 'Edit'}
              </button>
            ) : null}
            {s?.status === 'DRAFT' ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                onClick={() => {
                  setSendError(null);
                  setConfirmSend(true);
                }}
              >
                Send to tenant
              </button>
            ) : null}
            {canApproveAgreed ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                disabled={!ended}
                onClick={() => {
                  setSendError(null);
                  setApproving('agreed');
                }}
              >
                Approve
              </button>
            ) : null}
            {canApproveOverride ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={!ended}
                onClick={() => {
                  setSendError(null);
                  setApproving('override');
                }}
              >
                Approve without agreement
              </button>
            ) : null}
            {s?.status === 'APPROVED' ? (
              blockedBySecondApprover ? (
                <span className="ad__muted">{SECOND_APPROVER_BLOCK_TEXT}</span>
              ) : (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  onClick={() => setRefunding(true)}
                >
                  Record refund
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      {canEdit && (canApproveAgreed || canApproveOverride) && !ended ? (
        <p className="ad__muted">{NOTICE_APPROVE_HINT}</p>
      ) : null}

      {s?.status === 'DISPUTED' && s.disputeReason ? (
        <blockquote className="py__dispute"><strong>The tenant’s concern:</strong> {s.disputeReason}</blockquote>
      ) : null}
      {(s?.status === 'APPROVED' || s?.status === 'PAID') && s.resolutionNote ? (
        <p className="ad__muted"><strong>Approved without agreement:</strong> {s.resolutionNote}</p>
      ) : null}
      {(s?.status === 'APPROVED' || s?.status === 'PAID') && (s.chargesInvoiceId || s.appliedPaymentId) ? (
        <p className="ad__muted">
          {s.chargesInvoiceId ? (
            <>
              Move-out charges:{' '}
              <Link to={`/app/invoices/${s.chargesInvoiceId}`} className="ad__link">
                {s.chargesInvoiceNumber ?? 'Invoice'}
              </Link>
            </>
          ) : null}
          {s.chargesInvoiceId && s.appliedPaymentId ? ' · ' : null}
          {s.appliedPaymentId ? (
            <>
              Deposit applied:{' '}
              <Link to={`/app/payments/${s.appliedPaymentId}`} className="ad__link">
                {s.appliedPaymentNumber ?? 'Payment'}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {sendError ? <p className="ad__error" role="alert">{sendError}</p> : null}

      {s ? <SettlementTable tenancyId={tenancyId} s={s} /> : null}

      {editing ? (
        <SettlementEditor tenancyId={tenancyId} env={env} who={who} onClose={() => setEditing(false)} />
      ) : null}
      {confirmSend && s ? (
        <ConfirmDialog
          what={`Send the deposit statement to ${who}?`}
          consequence={`Deposit held ${formatKES(s.held)}, deductions ${formatKES(s.deductionsTotal)}. ${settlementOutcome(s)}. They get an SMS and can agree or raise a concern in their portal.`}
          verb="Send to tenant"
          cancel="Not yet"
          tone="primary"
          busy={send.isPending}
          onClose={() => setConfirmSend(false)}
          onConfirm={() => send.mutate()}
        />
      ) : null}
      {approving && s ? (
        <ApproveSettlementSheet
          tenancyId={tenancyId}
          s={s}
          who={who}
          withoutAgreement={approving === 'override'}
          onClose={() => setApproving(null)}
        />
      ) : null}
      {refunding && s ? (
        <RecordRefundSheet tenancyId={tenancyId} s={s} who={who} onClose={() => setRefunding(false)} />
      ) : null}
    </section>
  );
}

function ApproveSettlementSheet({
  tenancyId,
  s,
  who,
  withoutAgreement,
  onClose,
}: {
  tenancyId: string;
  s: DepositSettlement;
  who: string;
  withoutAgreement: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [resolutionNote, setResolutionNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [general, setGeneral] = useState<string | null>(null);
  const preview = approvePreviewLines(s);

  const approve = useMutation({
    mutationFn: (body: { updatedAt: string; resolutionNote?: string }) =>
      api.post(`/tenancies/${tenancyId}/deposit-settlement/approve`, body),
    onSuccess: async () => {
      toast.saved(`Deposit settlement approved for ${who}.`);
      await Promise.all(AFTER_PAYMENT_KEYS.map((k) => queryClient.invalidateQueries({ queryKey: k })));
      onClose();
    },
    onError: async (e) => {
      if (e instanceof ApiError && e.code === 'DEPOSIT_SETTLEMENT_CHANGED') {
        await queryClient.invalidateQueries({ queryKey: keys.deposits });
      }
      const field = e instanceof ApiError ? e.details.find((d) => d.field === 'resolutionNote') : undefined;
      if (field) {
        setNoteError(field.message);
        return;
      }
      setGeneral(paymentsErrorMessage(e));
    },
  });

  const submit = () => {
    if (withoutAgreement) {
      const problem = checkResolutionNote(resolutionNote);
      if (problem) {
        setNoteError(problem);
        return;
      }
    }
    setNoteError(null);
    setGeneral(null);
    approve.mutate({
      updatedAt: s.updatedAt,
      ...(withoutAgreement ? { resolutionNote: resolutionNote.trim() } : {}),
    });
  };

  return (
    <Sheet
      title={withoutAgreement ? `Approve without agreement — ${who}` : `Approve deposit settlement — ${who}`}
      busy={approve.isPending}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={approve.isPending}>
            Cancel
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={submit}
            disabled={approve.isPending}
          >
            {approve.isPending
              ? 'Approving…'
              : withoutAgreement
                ? 'Approve without agreement'
                : 'Approve'}
          </button>
        </>
      )}
    >
      <div className="pf__dialogform">
        {withoutAgreement ? (
          <p className="ad__callout ad__callout--warn" role="note">
            {s.status === 'DISPUTED'
              ? `${who} disputed this statement and has not agreed to it.`
              : `${who} has not agreed to this statement yet.`}
          </p>
        ) : null}
        <p className="ad__muted">Approving books the settlement right away:</p>
        <ul className="tp__rows">
          {preview.map((line) => (
            <li key={line} className="tp__row">{line}</li>
          ))}
        </ul>
        {withoutAgreement ? (
          <Field id="sl-resolution-note" label="Resolution note" error={noteError ?? undefined}>
            <textarea
              id="sl-resolution-note"
              rows={3}
              maxLength={1000}
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              aria-invalid={Boolean(noteError)}
              placeholder="Explain how the dispute was resolved or why this is approved without a reply (10 to 1,000 characters)."
            />
          </Field>
        ) : null}
        {general ? <p className="nx-sheet__error" role="alert">{general}</p> : null}
      </div>
    </Sheet>
  );
}

function RecordRefundSheet({
  tenancyId,
  s,
  who,
  onClose,
}: {
  tenancyId: string;
  s: DepositSettlement;
  who: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [method, setMethod] = useState<RefundMethod>('MPESA');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(() => todayInNairobi());
  const [errors, setErrors] = useState<{ reference?: string; paidOn?: string }>({});
  const [general, setGeneral] = useState<string | null>(null);

  const record = useMutation({
    mutationFn: (body: { method: RefundMethod; reference: string; paidOn: string }) =>
      api.post(`/tenancies/${tenancyId}/deposit-settlement/refund`, body),
    onSuccess: async () => {
      toast.saved(`Deposit refund recorded for ${who}.`);
      await Promise.all(AFTER_PAYMENT_KEYS.map((k) => queryClient.invalidateQueries({ queryKey: k })));
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.details.length) {
        const next: { reference?: string; paidOn?: string } = {};
        let rest: string | null = null;
        for (const d of e.details) {
          if (d.field === 'reference' || d.field === 'paidOn') next[d.field] = d.message;
          else rest = d.message;
        }
        setErrors(next);
        setGeneral(rest);
        return;
      }
      setGeneral(paymentsErrorMessage(e));
    },
  });

  const submit = () => {
    const checked = checkRefundForm({ method, reference, paidOn }, s.approvedAt);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setGeneral(null);
    record.mutate(checked.body);
  };

  return (
    <Sheet
      title={`Record deposit refund — ${who}`}
      busy={record.isPending}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={record.isPending}>
            Cancel
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={submit}
            disabled={record.isPending}
          >
            {record.isPending ? 'Recording…' : 'Record refund'}
          </button>
        </>
      )}
    >
      <div className="pf__dialogform">
        <dl className="pf__facts py__settlefacts">
          <div><dt>Refund due</dt><dd className="num">{formatKES(s.refundDue)}</dd></div>
        </dl>
        <Field id="rf-method" label="Method">
          <select
            id="rf-method"
            className="ad__select"
            value={method}
            onChange={(e) => setMethod(e.target.value as RefundMethod)}
          >
            {(Object.keys(REFUND_METHOD) as RefundMethod[]).map((m) => (
              <option key={m} value={m}>{REFUND_METHOD[m]}</option>
            ))}
          </select>
        </Field>
        <Field id="rf-reference" label="Reference" error={errors.reference}>
          <input
            id="rf-reference"
            value={reference}
            maxLength={60}
            autoComplete="off"
            onChange={(e) => setReference(e.target.value)}
            aria-invalid={Boolean(errors.reference)}
            placeholder={method === 'MPESA' ? 'e.g. QWE1234567' : method === 'CHEQUE' ? 'Cheque number' : 'Receipt or transfer reference'}
          />
        </Field>
        <Field id="rf-paid-on" label="Date paid" error={errors.paidOn}>
          <input
            id="rf-paid-on"
            type="date"
            value={paidOn}
            max={todayInNairobi()}
            onChange={(e) => setPaidOn(e.target.value)}
            aria-invalid={Boolean(errors.paidOn)}
          />
        </Field>
        {general ? <p className="nx-sheet__error" role="alert">{general}</p> : null}
      </div>
    </Sheet>
  );
}

function SettlementTable({ tenancyId, s }: { tenancyId: string; s: DepositSettlement }) {
  return (
    <div className="ad__tablewrap">
      <table className="ad__table py__ledger">
        <thead><tr><th>Kept for</th><th>Reason</th><th className="num">Amount</th></tr></thead>
        <tbody>
          {s.deductions.length === 0 ? (
            <tr><td colSpan={3} className="ad__muted">Nothing kept: the whole deposit is refunded.</td></tr>
          ) : s.deductions.map((d) => (
            <tr key={d.id}>
              <td>
                {DEDUCTION_KIND[d.kind]}
                {d.invoiceNumber ? <span className="ad__sub">{d.invoiceNumber}</span> : null}
                {d.inspectionArea ? <span className="ad__sub">{d.inspectionArea}</span> : null}
              </td>
              <td>
                {d.reason}
                {d.photoUploadId ? (
                  <PrivateFilePreview path={`/tenancies/${tenancyId}/inspections/MOVE_OUT/photos/${d.photoUploadId}`}
                    alt={d.inspectionArea ?? d.reason} className="ins__photo" />
                ) : null}
              </td>
              <td className="num">{formatKES(d.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th colSpan={2}>Deposit held{s.sentAt ? ' (when sent)' : ''}</th><th className="num">{formatKES(s.held)}</th></tr>
          <tr><th colSpan={2}>Deductions</th><th className="num">{formatKES(s.deductionsTotal)}</th></tr>
          <tr><th colSpan={2}>{s.stillOwed > 0 ? 'Still owed by the tenant' : 'Refund due'}</th>
            <th className={`num ${s.stillOwed > 0 ? 'ad__owed' : ''}`}>{formatKES(s.stillOwed > 0 ? s.stillOwed : s.refundDue)}</th></tr>
        </tfoot>
      </table>
      {s.note ? <p className="ad__muted">Note to the tenant: {s.note}</p> : null}
    </div>
  );
}

type Line = DeductionDraft & { key: number };

function toLines(s: DepositSettlement | null): Line[] {
  return (s?.deductions ?? []).map((d, i) => ({
    key: i,
    kind: d.kind,
    reason: d.reason,
    amount: minorToInput(d.amount),
    invoiceId: d.invoiceId,
    inspectionArea: d.inspectionArea,
    photoUploadId: d.photoUploadId,
  }));
}

function SettlementEditor({ tenancyId, env, who, onClose }: {
  tenancyId: string;
  env: SettlementEnvelope;
  who: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const s = env.settlement;
  const [lines, setLines] = useState<Line[]>(() => toLines(s));
  const [note, setNote] = useState(s?.note ?? '');
  const [nextKey, setNextKey] = useState(1000);
  const [errors, setErrors] = useState<Record<number, { reason?: string; amount?: string; other?: string }>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const held = s?.sentAt ? s.held : env.depositHeld;
  const totals = draftTotals(lines, held);
  const reopening = !!s && s.status !== 'DRAFT';
  const usedInvoices = new Set(lines.map((l) => l.invoiceId).filter(Boolean));
  const photosByArea = new Map(env.suggestions.damage.map((d) => [d.area, d.photoUploadIds]));

  const add = (line: DeductionDraft) => {
    setLines((ls) => [...ls, { ...line, key: nextKey }]);
    setNextKey((k) => k + 1);
  };
  const update = (key: number, patch: Partial<DeductionDraft>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const remove = (key: number) => setLines((ls) => ls.filter((l) => l.key !== key));

  const save = useMutation({
    mutationFn: (body: object) => api.put(`/tenancies/${tenancyId}/deposit-settlement`, body),
    onSuccess: async () => {
      toast.saved(reopening ? 'Saved as a draft. Send it again when ready.' : 'Deposit statement saved as a draft.');
      await queryClient.invalidateQueries({ queryKey: keys.deposits });
      onClose();
    },
    onError: (e) => {
      // Server field names look like "deductions.2.amount".
      if (e instanceof ApiError && e.details.length) {
        const next: typeof errors = {};
        let rest: string | null = null;
        for (const d of e.details) {
          const m = /^deductions\.(\d+)\.(\w+)$/.exec(d.field);
          if (m) {
            const i = Number(m[1]);
            const f = m[2] === 'reason' || m[2] === 'amount' ? m[2] : 'other';
            next[i] = { ...next[i], [f]: d.message };
          } else rest = d.message;
        }
        setErrors(next);
        setGeneral(rest);
        return;
      }
      setGeneral(paymentsErrorMessage(e));
    },
  });

  const submit = () => {
    const checked = checkDeductions(lines);
    if (!checked.ok) {
      setErrors(checked.errors);
      setGeneral(checked.general ?? null);
      return;
    }
    setErrors({});
    setGeneral(null);
    save.mutate({ note: note.trim() || undefined, deductions: checked.deductions });
  };

  const addKinds: { kind: DeductionKind; label: string; reason: string }[] = [
    { kind: 'CLEANING', label: 'Add cleaning', reason: 'End-of-tenancy cleaning' },
    { kind: 'OTHER', label: 'Add other', reason: '' },
  ];

  return (
    <Sheet
      title={`Deposit statement — ${who}`}
      busy={save.isPending}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={save.isPending}>Cancel</button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={submit} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save draft'}
          </button>
        </>
      )}
    >
      <div className="pf__dialogform">
        {reopening ? (
          <p className="ad__callout ad__callout--warn" role="note">Editing takes it back to draft. The tenant will need to agree again.</p>
        ) : null}
        <dl className="pf__facts py__settlefacts">
          <div><dt>Deposit held</dt><dd className="num">{formatKES(held)}</dd></div>
          <div><dt>Deductions</dt><dd className="num">{formatKES(totals.deductionsTotal)}</dd></div>
          <div><dt>{totals.stillOwed > 0 ? 'Still owed' : 'Refund due'}</dt>
            <dd className={`num ${totals.stillOwed > 0 ? 'ad__owed' : ''}`}>{formatKES(totals.stillOwed > 0 ? totals.stillOwed : totals.refundDue)}</dd></div>
        </dl>

        <div className="py__settleadd">
          {env.suggestions.damage.length ? (
            <select className="ad__select" aria-label="Add from inspection" value=""
              onChange={(e) => {
                const d = env.suggestions.damage.find((x) => x.area === e.target.value);
                if (d) add({ kind: 'DAMAGE', reason: d.note ? `${d.area}: ${d.note}` : `${d.area} damaged`, amount: '', inspectionArea: d.area, photoUploadId: d.photoUploadIds[0] ?? null });
              }}>
              <option value="">Add from inspection…</option>
              {env.suggestions.damage.map((d) => (
                <option key={d.area} value={d.area}>{d.area}: {d.moveInCondition?.toLowerCase()} → {d.moveOutCondition?.toLowerCase()}</option>
              ))}
            </select>
          ) : <span className="ad__muted">No areas got worse in the move-out inspection.</span>}
          {env.suggestions.unpaidInvoices.some((i) => !usedInvoices.has(i.id)) ? (
            <select className="ad__select" aria-label="Add unpaid invoice" value=""
              onChange={(e) => {
                const inv = env.suggestions.unpaidInvoices.find((x) => x.id === e.target.value);
                if (inv) add({ kind: 'UNPAID_INVOICE', reason: `Unpaid invoice ${inv.number}`, amount: minorToInput(inv.balance), invoiceId: inv.id });
              }}>
              <option value="">Add unpaid invoice…</option>
              {env.suggestions.unpaidInvoices.filter((i) => !usedInvoices.has(i.id)).map((i) => (
                <option key={i.id} value={i.id}>{i.number} · due {formatDay(i.dueDate.slice(0, 10))} · {formatKES(i.balance)}</option>
              ))}
            </select>
          ) : null}
          {addKinds.map((k) => (
            <button key={k.kind} type="button" className="nx-btn nx-btn--sm" onClick={() => add({ kind: k.kind, reason: k.reason, amount: '' })}>
              {k.label}
            </button>
          ))}
        </div>

        {lines.length === 0 ? <p className="ad__muted">No deductions: the whole deposit will be refunded.</p> : null}
        {lines.map((l, i) => {
          const photos = l.inspectionArea ? (photosByArea.get(l.inspectionArea) ?? []) : [];
          const e = errors[i] ?? {};
          return (
            <fieldset key={l.key} className="py__settleline">
              <legend>
                {DEDUCTION_KIND[l.kind]}
                {l.inspectionArea ? ` · ${l.inspectionArea}` : ''}
                {l.invoiceId ? ` · ${env.suggestions.unpaidInvoices.find((x) => x.id === l.invoiceId)?.number ?? 'invoice'}` : ''}
              </legend>
              <Field id={`sl-reason-${l.key}`} label="Reason" error={e.reason}>
                <input id={`sl-reason-${l.key}`} value={l.reason} maxLength={300} onChange={(ev) => update(l.key, { reason: ev.target.value })}
                  aria-invalid={Boolean(e.reason)} />
              </Field>
              <Field id={`sl-amount-${l.key}`} label="Amount (KES)" error={e.amount}>
                <input id={`sl-amount-${l.key}`} value={l.amount} inputMode="decimal" autoComplete="off"
                  onChange={(ev) => update(l.key, { amount: ev.target.value })} aria-invalid={Boolean(e.amount)} />
              </Field>
              {photos.length ? (
                <Field id={`sl-photo-${l.key}`} label="Photo from the move-out inspection" optional>
                  <select id={`sl-photo-${l.key}`} className="ad__select" value={l.photoUploadId ?? ''}
                    onChange={(ev) => update(l.key, { photoUploadId: ev.target.value || null })}>
                    <option value="">No photo</option>
                    {photos.map((p, n) => <option key={p} value={p}>Photo {n + 1}</option>)}
                  </select>
                </Field>
              ) : null}
              {l.photoUploadId ? (
                <PrivateFilePreview path={`/tenancies/${tenancyId}/inspections/MOVE_OUT/photos/${l.photoUploadId}`}
                  alt={l.inspectionArea ?? l.reason} className="ins__photo" />
              ) : null}
              {e.other ? <p className="ad__error" role="alert">{e.other}</p> : null}
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => remove(l.key)}>Remove</button>
            </fieldset>
          );
        })}

        <Field id="sl-note" label="Note to the tenant" optional>
          <textarea id="sl-note" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {general ? <p className="nx-sheet__error" role="alert">{general}</p> : null}
      </div>
    </Sheet>
  );
}

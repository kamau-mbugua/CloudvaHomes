import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import { formatDay } from '../../lib/dates';
import { formatKES, minorToInput } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { Field } from '../portfolio/ui';
import { PrivateFilePreview } from '../uploads/ui';
import { keys, paymentsErrorMessage, useDepositSettlement } from './api';
import {
  DEDUCTION_KIND, SETTLEMENT_STATUS, checkDeductions, draftTotals, isEditable, settlementOutcome, staffStatusText,
} from './settlement';
import type { DeductionDraft, DeductionKind, DepositSettlement, SettlementEnvelope } from './settlement';

/**
 * Phase 14: the move-out deposit statement for a tenancy on notice or ended. Staff list what is
 * kept (damage from the exit inspection, cleaning, unpaid invoices, other) and send it; the
 * tenant agrees or raises a concern in their portal. No money moves here.
 */


const tone = (s: DepositSettlement['status']) =>
  s === 'AGREED' || s === 'APPROVED' || s === 'PAID' ? 'ad__badge--ok' : s === 'DISPUTED' ? 'ad__badge--warn' : 'ad__badge--info';

export function DepositSettlementSection({ tenancyId, who, canEdit }: {
  tenancyId: string;
  who: string;
  /** `payments:refund`: draft, edit and send. */
  canEdit: boolean;
}) {
  const query = useDepositSettlement(tenancyId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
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

  return (
    <section className="py__settlement" aria-label="Deposit settlement">
      <div className="py__deposithead">
        <div>
          <strong>Deposit settlement</strong>{' '}
          {s ? <span className={`ad__badge ${tone(s.status)}`}>{SETTLEMENT_STATUS[s.status]}</span> : null}
          {s ? <span className="ad__sub">{staffStatusText(s)}</span> : (
            <span className="ad__sub">List what is kept from the deposit, then send it to the tenant to agree.</span>
          )}
        </div>
        {canEdit && isEditable(s) ? (
          <div className="py__settleactions">
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => setEditing(true)}>
              {!s ? 'Start statement' : s.status === 'DISPUTED' ? 'Edit and resend' : 'Edit'}
            </button>
            {s?.status === 'DRAFT' ? (
              <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={() => { setSendError(null); setConfirmSend(true); }}>
                Send to tenant
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {s?.status === 'DISPUTED' && s.disputeReason ? (
        <blockquote className="py__dispute"><strong>The tenant’s concern:</strong> {s.disputeReason}</blockquote>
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
    </section>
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

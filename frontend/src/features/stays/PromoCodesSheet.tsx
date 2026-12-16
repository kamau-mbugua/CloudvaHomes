import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { Sheet } from '../../components/Sheet';
import { api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { Field } from '../portfolio/ui';
import { staysErrorMessage, staysKeys } from './api';
import {
  emptyPromoCodeDraft,
  formatPromoDiscount,
  formatPromoUses,
  parsePromoCodeForm,
  promoCodeToDraft,
  type PromoCodeDraft,
  type PromoCodePayload,
} from './promoCodes';
import type { Listing, PromoCode, PromoCodeKind } from './types';

function formatDates(promo: PromoCode): string {
  if (promo.validFrom && promo.validTo) return `${promo.validFrom} → ${promo.validTo}`;
  if (promo.validFrom) return `From ${promo.validFrom}`;
  if (promo.validTo) return `Until ${promo.validTo}`;
  return 'Any date';
}

export function PromoCodesSheet({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('listings:update');

  const [editing, setEditing] = useState<'new' | PromoCode | null>(null);
  const [draft, setDraft] = useState<PromoCodeDraft>(() => emptyPromoCodeDraft());
  const [localError, setLocalError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PromoCode | null>(null);

  const list = useQuery({
    queryKey: staysKeys.promoCodes,
    queryFn: () => api.get<DataEnvelope<PromoCode[]>>('/host/promo-codes'),
  });

  const listings = useQuery({
    queryKey: [...staysKeys.listings, { promoSelector: true }],
    queryFn: () => api.get<PageEnvelope<Listing>>('/host/listings', { page: 1, pageSize: 200 }),
  });

  const save = useMutation({
    mutationFn: (payload: PromoCodePayload) => {
      if (editing && editing !== 'new') {
        return api.patch<DataEnvelope<PromoCode>>(`/host/promo-codes/${editing.id}`, payload);
      }
      return api.post<DataEnvelope<PromoCode>>('/host/promo-codes', payload);
    },
    onSuccess: async () => {
      toast.saved(editing === 'new' ? 'Promo code added.' : 'Promo code saved.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.promoCodes });
      setEditing(null);
      setLocalError(null);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/host/promo-codes/${id}`),
    onSuccess: async () => {
      toast.saved('Promo code deleted.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.promoCodes });
      setDeleting(null);
    },
    onError: (err) => {
      toast.failed(staysErrorMessage(err));
      setDeleting(null);
    },
  });

  const startNew = () => {
    setDraft(emptyPromoCodeDraft());
    setLocalError(null);
    save.reset();
    setEditing('new');
  };

  const startEdit = (promo: PromoCode) => {
    setDraft(promoCodeToDraft(promo));
    setLocalError(null);
    save.reset();
    setEditing(promo);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const parsed = parsePromoCodeForm(draft);
    if (!parsed.ok) {
      setLocalError(parsed.errors[0].message);
      return;
    }
    save.mutate(parsed.payload);
  };

  const rows = list.data?.data ?? [];
  const listingOptions = listings.data?.data ?? [];
  const formError = localError ?? (save.isError ? staysErrorMessage(save.error) : null);

  return (
    <Sheet title="Promo codes" onClose={onClose} wide>
      {editing !== null ? (
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '0.85rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>{editing === 'new' ? 'New promo code' : `Edit ${editing.code}`}</strong>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => {
                setEditing(null);
                setLocalError(null);
              }}
            >
              Back to list
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Field id="promo-code" label="Code">
              <input
                id="promo-code"
                className="nx-input"
                type="text"
                placeholder="KARIBU10"
                value={draft.code}
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                required
              />
            </Field>
            <Field id="promo-kind" label="Discount type">
              <select
                id="promo-kind"
                className="nx-input"
                value={draft.kind}
                onChange={(e) =>
                  setDraft({ ...draft, kind: e.target.value as PromoCodeKind })
                }
              >
                <option value="PERCENT">Percentage (%)</option>
                <option value="AMOUNT">Fixed amount (KES)</option>
              </select>
            </Field>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            {draft.kind === 'PERCENT' ? (
              <Field id="promo-percent" label="Percentage off (1–90%)">
                <input
                  id="promo-percent"
                  className="nx-input"
                  type="number"
                  step="any"
                  placeholder="10"
                  value={draft.percent}
                  onChange={(e) => setDraft({ ...draft, percent: e.target.value })}
                  required
                />
              </Field>
            ) : (
              <Field id="promo-amount" label="Amount off (KES)">
                <input
                  id="promo-amount"
                  className="nx-input"
                  type="text"
                  inputMode="numeric"
                  placeholder="1000"
                  value={draft.amountKes}
                  onChange={(e) => setDraft({ ...draft, amountKes: e.target.value })}
                  required
                />
              </Field>
            )}

            <Field id="promo-listing" label="Listing">
              <select
                id="promo-listing"
                className="nx-input"
                value={draft.listingId}
                onChange={(e) => setDraft({ ...draft, listingId: e.target.value })}
              >
                <option value="">All listings</option>
                {listingOptions.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.title}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Field id="promo-from" label="Valid from (optional)">
              <input
                id="promo-from"
                className="nx-input"
                type="date"
                value={draft.validFrom}
                onChange={(e) => setDraft({ ...draft, validFrom: e.target.value })}
              />
            </Field>
            <Field id="promo-to" label="Valid until (optional)">
              <input
                id="promo-to"
                className="nx-input"
                type="date"
                value={draft.validTo}
                onChange={(e) => setDraft({ ...draft, validTo: e.target.value })}
              />
            </Field>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Field id="promo-min-nights" label="Minimum nights (optional, 2–365)">
              <input
                id="promo-min-nights"
                className="nx-input"
                type="number"
                min={2}
                max={365}
                placeholder="Any"
                value={draft.minNights}
                onChange={(e) => setDraft({ ...draft, minNights: e.target.value })}
              />
            </Field>
            <Field id="promo-max-uses" label="Maximum uses (optional)">
              <input
                id="promo-max-uses"
                className="nx-input"
                type="number"
                min={1}
                max={100000}
                placeholder="Unlimited"
                value={draft.maxUses}
                onChange={(e) => setDraft({ ...draft, maxUses: e.target.value })}
              />
            </Field>
          </div>

          <label className="fld__check">
            <input
              type="checkbox"
              checked={draft.active}
              onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
            />
            <span>Active (guests can use this code)</span>
          </label>

          {formError ? (
            <p className="ad__error" role="alert" style={{ margin: 0 }}>
              {formError}
            </p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
            <button
              type="button"
              className="nx-btn"
              onClick={() => {
                setEditing(null);
                setLocalError(null);
              }}
            >
              Cancel
            </button>
            <button type="submit" className="nx-btn nx-btn--primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save promo code'}
            </button>
          </div>
        </form>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {canUpdate ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="nx-btn nx-btn--primary" onClick={startNew}>
                Add promo code
              </button>
            </div>
          ) : null}

          {list.isError ? (
            <p className="ad__error" role="alert">
              {staysErrorMessage(list.error)}
            </p>
          ) : list.isPending ? (
            <p className="ad__sub">Loading promo codes…</p>
          ) : rows.length === 0 ? (
            <p className="ad__sub">
              No promo codes yet. Create a code like KARIBU10 for guests to enter on your booking
              site.
            </p>
          ) : (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Discount</th>
                    <th>Listing</th>
                    <th>Dates</th>
                    <th>Uses</th>
                    {canUpdate ? <th className="ad__rowactions">Actions</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.code}</strong>
                        {!p.active ? (
                          <div>
                            <span className="ad__badge ad__badge--off">Paused</span>
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <div>{formatPromoDiscount(p)}</div>
                        {p.minNights !== null ? (
                          <div className="ad__sub">{p.minNights}+ nights</div>
                        ) : null}
                      </td>
                      <td>{p.listingTitle ?? 'All listings'}</td>
                      <td>{formatDates(p)}</td>
                      <td>{formatPromoUses(p)}</td>
                      {canUpdate ? (
                        <td className="ad__rowactions">
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            onClick={() => startEdit(p)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            onClick={() => setDeleting(p)}
                          >
                            Delete
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {deleting ? (
        <ConfirmDialog
          what={`Delete promo code ${deleting.code}?`}
          consequence="This permanently removes the promo code. Codes that have been used can't be deleted — pause them instead."
          verb="Delete"
          tone="danger"
          busy={remove.isPending}
          onClose={() => setDeleting(null)}
          onConfirm={() => remove.mutate(deleting.id)}
        />
      ) : null}
    </Sheet>
  );
}

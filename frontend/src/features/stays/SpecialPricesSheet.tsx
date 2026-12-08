import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sheet } from '../../components/Sheet';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useToast } from '../../lib/useToast';
import { Field } from '../portfolio/ui';
import { staysErrorMessage, staysKeys } from './api';
import {
  buildSpecialPricesPayload,
  SPECIAL_PRICES_HINT,
  toDraftSpecialPrices,
  type DraftSpecialPrice,
  type SpecialPricePayloadItem,
} from './specialPrices';
import type { Listing } from './types';

export function SpecialPricesSheet({
  listing,
  onClose,
}: {
  listing: Listing;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<DraftSpecialPrice[]>(() =>
    toDraftSpecialPrices(listing.specialPrices),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (payload: { items: SpecialPricePayloadItem[] }) =>
      api.put<DataEnvelope<Listing>>(
        `/host/listings/${listing.id}/special-prices`,
        payload,
      ),
    onSuccess: async () => {
      toast.saved('Special date prices saved.');
      await queryClient.invalidateQueries({
        queryKey: staysKeys.listing(listing.id),
      });
      await queryClient.invalidateQueries({ queryKey: staysKeys.listings });
      onClose();
    },
  });

  const addRow = () => {
    setRows((cur) => [
      ...cur,
      { fromDate: '', toDate: '', nightlyKes: '', label: '' },
    ]);
  };

  const removeRow = (idx: number) => {
    setRows((cur) => cur.filter((_, i) => i !== idx));
  };

  const updateRow = (idx: number, patch: Partial<DraftSpecialPrice>) => {
    setRows((cur) =>
      cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const checked = buildSpecialPricesPayload(rows);
    if (!checked.ok) {
      setLocalError(checked.error);
      return;
    }
    save.mutate(checked.payload);
  };

  const errMsg =
    localError ?? (save.isError ? staysErrorMessage(save.error) : null);

  return (
    <Sheet
      title="Special date prices"
      wide
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="special-prices-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Save special prices'}
          </button>
        </>
      }
    >
      <form
        id="special-prices-form"
        className="pf__dialogform"
        onSubmit={submit}
        noValidate
      >
        <p className="ad__muted">{SPECIAL_PRICES_HINT}</p>

        {errMsg && (
          <p className="nx-sheet__error" role="alert">
            {errMsg}
          </p>
        )}

        {rows.length === 0 ? (
          <p className="ad__muted">No special date ranges configured yet.</p>
        ) : (
          <div className="st__sp__list">
            {rows.map((r, idx) => (
              <div key={idx} className="st__sp__card">
                <div className="fm__grid">
                  <Field id={`sp-from-${idx}`} label="First night">
                    <input
                      id={`sp-from-${idx}`}
                      className="nx-input"
                      type="date"
                      value={r.fromDate}
                      onChange={(e) =>
                        updateRow(idx, { fromDate: e.target.value })
                      }
                    />
                  </Field>
                  <Field id={`sp-to-${idx}`} label="Last night">
                    <input
                      id={`sp-to-${idx}`}
                      className="nx-input"
                      type="date"
                      value={r.toDate}
                      onChange={(e) =>
                        updateRow(idx, { toDate: e.target.value })
                      }
                    />
                  </Field>
                  <Field id={`sp-price-${idx}`} label="Nightly (KES)">
                    <input
                      id={`sp-price-${idx}`}
                      className="nx-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="e.g. 8500"
                      value={r.nightlyKes}
                      onChange={(e) =>
                        updateRow(idx, { nightlyKes: e.target.value })
                      }
                    />
                  </Field>
                  <Field id={`sp-label-${idx}`} label="Label" optional>
                    <input
                      id={`sp-label-${idx}`}
                      className="nx-input"
                      type="text"
                      placeholder="e.g. December holidays"
                      value={r.label}
                      onChange={(e) =>
                        updateRow(idx, { label: e.target.value })
                      }
                    />
                  </Field>
                </div>
                <div className="st__sp__actions">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => removeRow(idx)}
                  >
                    Remove range
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={addRow}
          >
            + Add date range
          </button>
        </div>
      </form>
    </Sheet>
  );
}

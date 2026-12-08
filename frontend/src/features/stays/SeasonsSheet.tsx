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
  buildSeasonsPayload,
  CHECK_IN_WEEKDAYS,
  emptyDraftSeason,
  MAX_SEASON_NAME_LEN,
  MAX_SEASONS_PER_LISTING,
  maxDaysForSeasonMonth,
  SEASON_MONTHS,
  toDraftSeasons,
  type DraftSeason,
  type SeasonPriceMode,
  type SeasonRulePayloadItem,
} from './seasons';
import type { Listing } from './types';

function MonthDayPicker({
  idPrefix,
  label,
  month,
  day,
  onChange,
}: {
  idPrefix: string;
  label: string;
  month: number;
  day: number;
  onChange: (next: { month: number; day: number }) => void;
}) {
  const maxD = maxDaysForSeasonMonth(month);
  const days = Array.from({ length: maxD }, (_, i) => i + 1);

  return (
    <Field id={`${idPrefix}-m`} label={label}>
      <div style={{ display: 'flex', gap: '0.4rem' }}>
        <select
          id={`${idPrefix}-m`}
          className="nx-input"
          value={month}
          onChange={(e) => {
            const nextMonth = Number(e.target.value);
            const nextDay = Math.min(day, maxDaysForSeasonMonth(nextMonth));
            onChange({ month: nextMonth, day: nextDay });
          }}
        >
          {SEASON_MONTHS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <select
          id={`${idPrefix}-d`}
          aria-label={`${label} day`}
          className="nx-input"
          style={{ width: '5rem' }}
          value={Math.min(day, maxD)}
          onChange={(e) => onChange({ month, day: Number(e.target.value) })}
        >
          {days.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>
    </Field>
  );
}

export function SeasonsSheet({
  listing,
  onClose,
}: {
  listing: Listing;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<DraftSeason[]>(() =>
    toDraftSeasons(listing.seasons),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (payload: { items: SeasonRulePayloadItem[] }) =>
      api.put<DataEnvelope<Listing>>(
        `/host/listings/${listing.id}/seasons`,
        payload,
      ),
    onSuccess: async () => {
      toast.saved('Seasons saved.');
      await queryClient.invalidateQueries({
        queryKey: staysKeys.listing(listing.id),
      });
      await queryClient.invalidateQueries({ queryKey: staysKeys.listings });
      onClose();
    },
  });

  const addRow = () => {
    setRows((cur) => [...cur, emptyDraftSeason()]);
  };

  const removeRow = (idx: number) => {
    setRows((cur) => cur.filter((_, i) => i !== idx));
  };

  const updateRow = (idx: number, patch: Partial<DraftSeason>) => {
    setRows((cur) =>
      cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  };

  const toggleCheckInDay = (idx: number, dayValue: number) => {
    setRows((cur) =>
      cur.map((r, i) => {
        if (i !== idx) return r;
        const next = r.checkInDays.includes(dayValue)
          ? r.checkInDays.filter((d) => d !== dayValue)
          : [...r.checkInDays, dayValue].sort((a, b) => a - b);
        return { ...r, checkInDays: next };
      }),
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const checked = buildSeasonsPayload(rows, listing.minNights);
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
      title="Seasons"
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
            form="seasons-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Save seasons'}
          </button>
        </>
      }
    >
      <form
        id="seasons-form"
        className="pf__dialogform"
        onSubmit={submit}
        noValidate
      >
        <p className="ad__muted">
          Seasons repeat every year and can wrap past 31 December (for example, 15 December to 5
          January). Both the first night and last night are included.
        </p>

        {errMsg && (
          <p className="nx-sheet__error" role="alert">
            {errMsg}
          </p>
        )}

        {rows.length === 0 ? (
          <p className="ad__muted">No seasons configured yet.</p>
        ) : (
          <div className="st__sp__list">
            {rows.map((r, idx) => (
              <div key={idx} className="st__sp__card">
                <div className="fm__grid">
                  <Field id={`season-name-${idx}`} label="Season name">
                    <input
                      id={`season-name-${idx}`}
                      className="nx-input"
                      type="text"
                      maxLength={MAX_SEASON_NAME_LEN}
                      placeholder="e.g. High season"
                      value={r.name}
                      onChange={(e) => updateRow(idx, { name: e.target.value })}
                    />
                  </Field>
                  <MonthDayPicker
                    idPrefix={`season-from-${idx}`}
                    label="First night"
                    month={r.fromMonth}
                    day={r.fromDay}
                    onChange={({ month, day }) =>
                      updateRow(idx, { fromMonth: month, fromDay: day })
                    }
                  />
                  <MonthDayPicker
                    idPrefix={`season-to-${idx}`}
                    label="Last night"
                    month={r.toMonth}
                    day={r.toDay}
                    onChange={({ month, day }) =>
                      updateRow(idx, { toMonth: month, toDay: day })
                    }
                  />
                  <Field id={`season-mode-${idx}`} label="Price change">
                    <select
                      id={`season-mode-${idx}`}
                      className="nx-input"
                      value={r.mode}
                      onChange={(e) =>
                        updateRow(idx, {
                          mode: e.target.value as SeasonPriceMode,
                          value: '',
                        })
                      }
                    >
                      <option value="NONE">No price change</option>
                      <option value="FIXED">Fixed nightly price (KES)</option>
                      <option value="INCREASE">Increase by %</option>
                      <option value="DECREASE">Decrease by %</option>
                    </select>
                  </Field>
                  {r.mode !== 'NONE' ? (
                    <Field
                      id={`season-val-${idx}`}
                      label={
                        r.mode === 'FIXED'
                          ? 'Nightly price (KES)'
                          : r.mode === 'INCREASE'
                            ? 'Increase (%)'
                            : 'Decrease (%)'
                      }
                    >
                      <input
                        id={`season-val-${idx}`}
                        className="nx-input"
                        type="text"
                        inputMode="numeric"
                        placeholder={
                          r.mode === 'FIXED'
                            ? 'e.g. 8500'
                            : r.mode === 'INCREASE'
                              ? '1–300'
                              : '1–90'
                        }
                        value={r.value}
                        onChange={(e) => updateRow(idx, { value: e.target.value })}
                      />
                    </Field>
                  ) : null}
                  <Field id={`season-min-${idx}`} label="Minimum nights" optional>
                    <input
                      id={`season-min-${idx}`}
                      className="nx-input"
                      type="text"
                      inputMode="numeric"
                      placeholder={`Listing default (${listing.minNights})`}
                      value={r.minNights}
                      onChange={(e) => updateRow(idx, { minNights: e.target.value })}
                    />
                  </Field>
                  <Field id={`season-max-${idx}`} label="Maximum nights" optional>
                    <input
                      id={`season-max-${idx}`}
                      className="nx-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="No limit"
                      value={r.maxNights}
                      onChange={(e) => updateRow(idx, { maxNights: e.target.value })}
                    />
                  </Field>
                  <Field id={`season-days-${idx}`} label="Check-in days (none = any day)" optional wide>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                      {CHECK_IN_WEEKDAYS.map((w) => (
                        <label
                          key={w.value}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.85rem' }}
                        >
                          <input
                            type="checkbox"
                            checked={r.checkInDays.includes(w.value)}
                            onChange={() => toggleCheckInDay(idx, w.value)}
                          />
                          <span>{w.short}</span>
                        </label>
                      ))}
                    </div>
                  </Field>
                </div>
                <div className="st__sp__actions">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => removeRow(idx)}
                  >
                    Remove season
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
            disabled={rows.length >= MAX_SEASONS_PER_LISTING}
            onClick={addRow}
          >
            + Add season
          </button>
        </div>
      </form>
    </Sheet>
  );
}

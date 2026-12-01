import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { applicantErrorMessage, applicantKeys } from './api';
import { groupViewingTimesByDay, WEEKDAY_LABELS } from './rules';
import type { PropertyViewingSlots, ViewingSlot } from './types';

function ViewingSlotsEditor({
  propertyId,
  initialSlots,
  onCancel,
}: {
  propertyId: string;
  initialSlots: ViewingSlot[];
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<ViewingSlot[]>(() =>
    initialSlots.length > 0
      ? initialSlots.map((s) => ({ ...s }))
      : [{ weekday: 6, startTime: '10:00', endTime: '13:00', slotMinutes: 30, capacity: 1 }],
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const saveMutation = useMutation({
    mutationFn: (slots: ViewingSlot[]) =>
      api.put<DataEnvelope<PropertyViewingSlots>>(`/properties/${propertyId}/viewing-slots`, {
        slots: slots.map(({ weekday, startTime, endTime, slotMinutes, capacity }) => ({
          weekday,
          startTime,
          endTime,
          slotMinutes,
          capacity,
        })),
      }),
    onSuccess: async () => {
      toast.saved('Viewing times saved.');
      await queryClient.invalidateQueries({ queryKey: applicantKeys.slots(propertyId) });
      onCancel();
    },
    onError: (err) => setLocalError(applicantErrorMessage(err)),
  });

  const updateRow = (idx: number, patch: Partial<ViewingSlot>) => {
    setRows((cur) => cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const addRow = () => {
    if (rows.length >= 14) return;
    setRows((cur) => [
      ...cur,
      { weekday: 2, startTime: '10:00', endTime: '12:00', slotMinutes: 30, capacity: 1 },
    ]);
  };

  const removeRow = (idx: number) => {
    setRows((cur) => cur.filter((_, i) => i !== idx));
  };

  return (
    <div style={{ display: 'grid', gap: '0.75rem' }}>
      {localError ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {localError}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="ad__muted" style={{ margin: 0 }}>
          No weekly windows. Save to turn off self-service viewing times on this property.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          {rows.map((row, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '0.5rem',
                alignItems: 'center',
                padding: '0.5rem',
                border: '1px solid var(--border)',
                borderRadius: '0.5rem',
              }}
            >
              <select
                className="au__input"
                style={{ width: 'auto' }}
                aria-label="Weekday"
                value={row.weekday}
                onChange={(e) => updateRow(idx, { weekday: Number(e.target.value) })}
              >
                {WEEKDAY_LABELS.map((label, w) => (
                  <option key={label} value={w}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                className="au__input"
                style={{ width: '7.5rem' }}
                type="time"
                aria-label="Start time"
                value={row.startTime}
                onChange={(e) => updateRow(idx, { startTime: e.target.value })}
              />
              <span>to</span>
              <input
                className="au__input"
                style={{ width: '7.5rem' }}
                type="time"
                aria-label="End time"
                value={row.endTime}
                onChange={(e) => updateRow(idx, { endTime: e.target.value })}
              />
              <select
                className="au__input"
                style={{ width: 'auto' }}
                aria-label="Slot length"
                value={row.slotMinutes}
                onChange={(e) => updateRow(idx, { slotMinutes: Number(e.target.value) })}
              >
                {[15, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} min
                  </option>
                ))}
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem' }}>
                <span>Max people</span>
                <input
                  className="au__input"
                  style={{ width: '4.5rem' }}
                  type="number"
                  min={1}
                  max={10}
                  value={row.capacity}
                  onChange={(e) =>
                    updateRow(idx, { capacity: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })
                  }
                />
              </label>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => removeRow(idx)}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        {rows.length < 14 ? (
          <button type="button" className="nx-btn nx-btn--sm" onClick={addRow}>
            + Add window
          </button>
        ) : null}
        <button
          type="button"
          className="nx-btn nx-btn--sm nx-btn--primary"
          disabled={saveMutation.isPending}
          onClick={() => saveMutation.mutate(rows)}
        >
          {saveMutation.isPending ? 'Saving…' : 'Save viewing times'}
        </button>
        <button
          type="button"
          className="nx-btn nx-btn--sm"
          disabled={saveMutation.isPending}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function ViewingSlotsCard({ propertyId }: { propertyId: string }) {
  const canUpdate = useCan('applicants:update');
  const [editing, setEditing] = useState(false);

  const slotsQuery = useQuery({
    queryKey: applicantKeys.slots(propertyId),
    queryFn: () =>
      api
        .get<DataEnvelope<PropertyViewingSlots>>(`/properties/${propertyId}/viewing-slots`)
        .then((r) => r.data),
  });

  if (slotsQuery.isPending) return null;
  if (slotsQuery.isError || !slotsQuery.data) return null;

  const { slots, nextTimes } = slotsQuery.data;
  const previewGroups = groupViewingTimesByDay(nextTimes.slice(0, 12), todayInNairobi());

  return (
    <section className="fm__section">
      <div className="pf__sectionhead">
        <h2>Viewing times</h2>
        {canUpdate && !editing ? (
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => setEditing(true)}>
            {slots.length === 0 ? 'Set viewing times' : 'Edit'}
          </button>
        ) : null}
      </div>

      {editing ? (
        <ViewingSlotsEditor
          propertyId={propertyId}
          initialSlots={slots}
          onCancel={() => setEditing(false)}
        />
      ) : slots.length === 0 ? (
        <p className="ad__muted">
          No weekly viewing windows set. People can still send an enquiry online without picking a
          time.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          <ul style={{ margin: 0, paddingLeft: '1.2rem', display: 'grid', gap: '0.25rem' }}>
            {slots.map((s, idx) => (
              <li key={s.id ?? idx}>
                <strong>{WEEKDAY_LABELS[s.weekday]}</strong>: {s.startTime}–{s.endTime} ({s.slotMinutes}-min
                slots, up to {s.capacity} {s.capacity === 1 ? 'person' : 'people'} per slot)
              </li>
            ))}
          </ul>

          {previewGroups.length > 0 ? (
            <div style={{ display: 'grid', gap: '0.35rem' }}>
              <span className="ad__muted" style={{ fontSize: '0.84rem' }}>
                Next bookable times (Nairobi):
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                {previewGroups.slice(0, 4).map((g) => (
                  <span
                    key={g.day}
                    className="ad__badge ad__badge--off"
                    style={{ fontWeight: 500 }}
                  >
                    {g.dayLabel}: {g.times.slice(0, 3).map((t) => t.timeLabel).join(', ')}
                    {g.times.length > 3 ? '…' : ''}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

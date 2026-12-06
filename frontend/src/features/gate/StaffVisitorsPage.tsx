import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { PropertySelect } from '../billing/ui';
import { Field } from '../portfolio/ui';
import type {
  StaffGateEvent,
  StaffVisitorPass,
  StaffWalkInItem,
  UnitResidentOption,
} from './types';
import { passStateMeta, validateResidentPassForm, WEEKDAY_OPTIONS } from './rules';

export function StaffVisitorsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const canRecord = useCan('gate:record');
  const canManage = useCan('gate:manage');

  const [tab, setTab] = useState<'passes' | 'walkins' | 'log'>('passes');
  const [propertyId, setPropertyId] = useState('');
  const [status, setStatus] = useState('');
  const [date, setDate] = useState(todayInNairobi());
  const [creatingRepeating, setCreatingRepeating] = useState(false);

  const passesQuery = useQuery({
    queryKey: ['staff-visitor-passes', propertyId, status],
    enabled: tab === 'passes',
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<PageEnvelope<StaffVisitorPass>>('/visitor-passes', {
        propertyId: propertyId || undefined,
        status: status || undefined,
        pageSize: 50,
      }),
  });

  const walkInsQuery = useQuery({
    queryKey: ['staff-walk-ins', propertyId, date],
    enabled: tab === 'walkins',
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<PageEnvelope<StaffWalkInItem>>('/walk-ins', {
        propertyId: propertyId || undefined,
        date: date || undefined,
        pageSize: 100,
      }),
  });

  const eventsQuery = useQuery({
    queryKey: ['staff-gate-events', propertyId, date],
    enabled: tab === 'log',
    placeholderData: keepPreviousData,
    queryFn: () =>
      api.get<PageEnvelope<StaffGateEvent>>('/gate-events', {
        propertyId: propertyId || undefined,
        date: date || undefined,
        pageSize: 100,
      }),
  });

  const cancelPass = useMutation({
    mutationFn: (id: string) => api.post(`/visitor-passes/${encodeURIComponent(id)}/cancel`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff-visitor-passes'] });
      toast.saved('Visitor pass cancelled.');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const passes = passesQuery.data?.data ?? [];
  const walkIns = walkInsQuery.data?.data ?? [];
  const events = eventsQuery.data?.data ?? [];

  return (
    <div className="pg">
      <div className="pf__bar" style={{ justifyContent: 'space-between' }}>
        <div className="ad__rowbtns">
          <button
            type="button"
            className={`nx-btn nx-btn--sm ${tab === 'passes' ? 'nx-btn--primary' : ''}`}
            onClick={() => setTab('passes')}
          >
            Passes
          </button>
          <button
            type="button"
            className={`nx-btn nx-btn--sm ${tab === 'walkins' ? 'nx-btn--primary' : ''}`}
            onClick={() => setTab('walkins')}
          >
            Walk-ins
          </button>
          <button
            type="button"
            className={`nx-btn nx-btn--sm ${tab === 'log' ? 'nx-btn--primary' : ''}`}
            onClick={() => setTab('log')}
          >
            Gate log
          </button>
        </div>
        <div className="ad__rowbtns">
          {canManage ? (
            <button
              type="button"
              className="nx-btn"
              onClick={() => setCreatingRepeating(true)}
            >
              New repeating pass
            </button>
          ) : null}
          {canRecord ? (
            <Link to="/gate" className="nx-btn nx-btn--primary">
              Open gate screen
            </Link>
          ) : null}
        </div>
      </div>

      <div className="pf__bar">
        <PropertySelect value={propertyId} onChange={setPropertyId} />
        {tab === 'passes' ? (
          <select
            className="nx-select"
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        ) : tab === 'walkins' ? (
        <>
          {walkInsQuery.isPending ? <TableSkeleton /> : null}
          {walkInsQuery.isError ? (
            <p className="ad__error" role="alert">
              {errorMessage(walkInsQuery.error)}
            </p>
          ) : null}
          {!walkInsQuery.isPending && !walkInsQuery.isError && walkIns.length === 0 ? (
            <EmptyState
              title="No walk-in visitors for this day"
              detail="Walk-in visitors recorded by guards at the gate will appear here."
            />
          ) : null}
          {walkIns.length > 0 ? (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Visitor</th>
                    <th>Property & unit</th>
                    <th>Plate & reason</th>
                    <th>Decision</th>
                    <th>Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {walkIns.map((w) => (
                    <tr key={w.id}>
                      <td>{formatDateTime(w.askedAt)}</td>
                      <td>
                        <strong>{w.visitorName}</strong>
                        {w.visitorPhone ? <span className="ad__sub">{w.visitorPhone}</span> : null}
                      </td>
                      <td>
                        <strong>
                          {w.property.name} · Unit {w.unit.number}
                        </strong>
                      </td>
                      <td>
                        {w.plate ?? <span className="ad__muted">—</span>}
                        {w.reason ? <span className="ad__sub">{w.reason}</span> : null}
                      </td>
                      <td>
                        <strong>{w.statusLabel}</strong>
                        {w.decisionChannel ? (
                          <span className="ad__sub">
                            {w.decisionChannel === 'PORTAL'
                              ? 'Portal'
                              : w.decisionChannel === 'SMS_LINK'
                                ? 'SMS link'
                                : 'Guard'}
                            {w.decidedByName ? ` · ${w.decidedByName}` : ''}
                          </span>
                        ) : null}
                      </td>
                      <td>{w.recordedBy.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : (
          <input
            type="date"
            className="nx-input"
            aria-label="Date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        )}
      </div>

      {tab === 'passes' ? (
        <>
          {passesQuery.isPending ? <TableSkeleton /> : null}
          {passesQuery.isError ? (
            <p className="ad__error" role="alert">
              {errorMessage(passesQuery.error)}
            </p>
          ) : null}
          {!passesQuery.isPending && !passesQuery.isError && passes.length === 0 ? (
            <EmptyState
              title="No visitor passes yet"
              detail="Visitor passes created by residents for properties with visitor passes switched on will appear here."
            />
          ) : null}
          {passes.length > 0 ? (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Visitor</th>
                    <th>Property & unit</th>
                    <th>Resident</th>
                    <th>Dates</th>
                    <th>Entries</th>
                    <th>Status</th>
                    <th className="ad__right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {passes.map((p) => {
                    const meta = passStateMeta(p.state);
                    return (
                      <tr key={p.id}>
                        <td>
                          <strong>{p.visitorName}</strong>
                          <span className="ad__sub">{p.visitorPhone}</span>
                        </td>
                        <td>
                          <strong>
                            {p.property.name} · Unit {p.unit.number}
                          </strong>
                        </td>
                        <td>{p.resident.name}</td>
                        <td>
                          {p.kind === 'REPEATING' && p.repeat ? (
                            <>
                              <strong>{p.repeat.label}</strong>
                              <span className="ad__sub">until {formatDay(p.validTo)}</span>
                            </>
                          ) : p.validFrom === p.validTo ? (
                            formatDay(p.validFrom)
                          ) : (
                            `${formatDay(p.validFrom)} – ${formatDay(p.validTo)}`
                          )}
                        </td>
                        <td className="num">
                          {p.kind === 'REPEATING'
                            ? `${p.entriesUsedToday ?? 0} of ${p.maxEntries} today`
                            : `${p.entriesUsed} / ${p.maxEntries}`}
                        </td>
                        <td>
                          <span className={meta.badgeClass}>{meta.label}</span>
                        </td>
                        <td className="ad__right">
                          {canRecord && p.canCancel ? (
                            <button
                              type="button"
                              className="nx-btn nx-btn--sm"
                              disabled={cancelPass.isPending}
                              onClick={() => cancelPass.mutate(p.id)}
                            >
                              Cancel
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : tab === 'walkins' ? (
        <>
          {walkInsQuery.isPending ? <TableSkeleton /> : null}
          {walkInsQuery.isError ? (
            <p className="ad__error" role="alert">
              {errorMessage(walkInsQuery.error)}
            </p>
          ) : null}
          {!walkInsQuery.isPending && !walkInsQuery.isError && walkIns.length === 0 ? (
            <EmptyState
              title="No walk-in visitors for this day"
              detail="Walk-in visitors recorded by guards at the gate will appear here."
            />
          ) : null}
          {walkIns.length > 0 ? (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Visitor</th>
                    <th>Property & unit</th>
                    <th>Plate & reason</th>
                    <th>Decision</th>
                    <th>Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {walkIns.map((w) => (
                    <tr key={w.id}>
                      <td>{formatDateTime(w.askedAt)}</td>
                      <td>
                        <strong>{w.visitorName}</strong>
                        {w.visitorPhone ? <span className="ad__sub">{w.visitorPhone}</span> : null}
                      </td>
                      <td>
                        <strong>
                          {w.property.name} · Unit {w.unit.number}
                        </strong>
                      </td>
                      <td>
                        {w.plate ?? <span className="ad__muted">—</span>}
                        {w.reason ? <span className="ad__sub">{w.reason}</span> : null}
                      </td>
                      <td>
                        <strong>{w.statusLabel}</strong>
                        {w.decisionChannel ? (
                          <span className="ad__sub">
                            {w.decisionChannel === 'PORTAL'
                              ? 'Portal'
                              : w.decisionChannel === 'SMS_LINK'
                                ? 'SMS link'
                                : 'Guard'}
                            {w.decidedByName ? ` · ${w.decidedByName}` : ''}
                          </span>
                        ) : null}
                      </td>
                      <td>{w.recordedBy.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {eventsQuery.isPending ? <TableSkeleton /> : null}
          {eventsQuery.isError ? (
            <p className="ad__error" role="alert">
              {errorMessage(eventsQuery.error)}
            </p>
          ) : null}
          {!eventsQuery.isPending && !eventsQuery.isError && events.length === 0 ? (
            <EmptyState
              title="No gate activity for this day"
              detail="Entries and exits recorded by guards at the gate will appear here."
            />
          ) : null}
          {events.length > 0 ? (
            <div className="ad__tablewrap">
              <table className="ad__table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Event</th>
                    <th>Visitor</th>
                    <th>Property & unit</th>
                    <th>Plate</th>
                    <th>Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td>{formatDateTime(ev.at)}</td>
                      <td>
                        <span
                          className={`ad__badge ${
                            ev.kind === 'ENTRY' ? 'ad__badge--ok' : 'ad__badge--neutral'
                          }`}
                        >
                          {ev.kind === 'ENTRY' ? 'Entry' : 'Exit'}
                        </span>
                        {ev.source === 'WALK_IN' ? (
                          <span className="ad__badge ad__badge--warn" style={{ marginLeft: 6 }}>
                            Walk-in
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <strong>{ev.visitorName}</strong>
                        {ev.visitorPhone ? <span className="ad__sub">{ev.visitorPhone}</span> : null}
                      </td>
                      <td>
                        <strong>
                          {ev.property.name} · Unit {ev.unit.number}
                        </strong>
                        {ev.residentName ? <span className="ad__sub">{ev.residentName}</span> : null}
                      </td>
                      <td>{ev.plate ?? <span className="ad__muted">—</span>}</td>
                      <td>{ev.recordedBy.name}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}

      {creatingRepeating ? (
        <CreateStaffRepeatingPassSheet
          initialPropertyId={propertyId}
          onClose={() => setCreatingRepeating(false)}
          onCreated={() => void qc.invalidateQueries({ queryKey: ['staff-visitor-passes'] })}
        />
      ) : null}
    </div>
  );
}

interface GatePropertyOption {
  id: string;
  name: string;
  visitorPassesEnabled?: boolean;
}

interface PropertyUnitOption {
  id: string;
  number: string;
}

function CreateStaffRepeatingPassSheet({
  initialPropertyId,
  onClose,
  onCreated,
}: {
  initialPropertyId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const today = todayInNairobi();

  const [selectedPropertyId, setSelectedPropertyId] = useState(initialPropertyId);
  const [unitId, setUnitId] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [visitorName, setVisitorName] = useState('');
  const [visitorPhone, setVisitorPhone] = useState('');
  const [validFrom, setValidFrom] = useState(today);
  const [validTo, setValidTo] = useState(today);
  const [maxEntries, setMaxEntries] = useState('1');
  const [repeatDays, setRepeatDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [repeatFrom, setRepeatFrom] = useState('07:00');
  const [repeatTo, setRepeatTo] = useState('18:00');
  const [endAtMidnight, setEndAtMidnight] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const propertiesQuery = useQuery({
    queryKey: ['gate-enabled-properties'],
    queryFn: () =>
      api.get<PageEnvelope<GatePropertyOption>>('/properties', { pageSize: 100 }).then((r) =>
        r.data.filter((p) => p.visitorPassesEnabled),
      ),
  });

  const unitsQuery = useQuery({
    queryKey: ['staff-repeat-units', selectedPropertyId],
    enabled: Boolean(selectedPropertyId),
    queryFn: () =>
      api
        .get<PageEnvelope<PropertyUnitOption>>('/units', {
          propertyId: selectedPropertyId,
          pageSize: 200,
        })
        .then((r) => r.data),
  });

  const residentsQuery = useQuery({
    queryKey: ['gate-unit-residents', unitId],
    enabled: Boolean(unitId),
    queryFn: () =>
      api
        .get<DataEnvelope<UnitResidentOption[]>>(
          `/gate/units/${encodeURIComponent(unitId)}/residents`,
        )
        .then((r) => r.data),
  });

  const toggleDay = (day: number) => {
    setRepeatDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  };

  const repeatPayload = {
    days: repeatDays,
    from: repeatFrom,
    to: endAtMidnight ? '24:00' : repeatTo,
  };

  const create = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<StaffVisitorPass>>('/visitor-passes', {
          unitId,
          tenantId,
          visitorName: visitorName.trim(),
          visitorPhone: visitorPhone.trim(),
          validFrom,
          validTo,
          maxEntries: Number(maxEntries),
          repeat: repeatPayload,
        })
        .then((r) => r.data),
    onSuccess: (res) => {
      onCreated();
      toast.saved(
        res.smsSent
          ? `Repeating pass created and texted to ${res.visitorName}.`
          : `Repeating pass created for ${res.visitorName}. SMS could not be sent.`,
      );
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedPropertyId) {
      setFormError('Select a property.');
      return;
    }
    if (!unitId) {
      setFormError('Select a unit.');
      return;
    }
    if (!tenantId) {
      setFormError('Select a resident of the unit.');
      return;
    }
    const check = validateResidentPassForm(
      {
        visitorName,
        visitorPhone,
        validFrom,
        validTo,
        maxEntries: Number(maxEntries),
        unitId,
        requiresUnitSelection: true,
        repeat: repeatPayload,
      },
      today,
    );
    if (!check.ok) {
      setFormError(check.error);
      return;
    }
    setFormError(null);
    create.mutate();
  };

  const properties = propertiesQuery.data ?? [];
  const units = unitsQuery.data ?? [];
  const residents = residentsQuery.data ?? [];

  return (
    <Sheet title="New repeating pass" onClose={onClose}>
      <form className="fm" onSubmit={submit}>
        <div className="fm__grid">
          <Field id="srp-prop" label="Property" wide>
            <select
              id="srp-prop"
              className="nx-select"
              value={selectedPropertyId}
              onChange={(e) => {
                setSelectedPropertyId(e.target.value);
                setUnitId('');
                setTenantId('');
              }}
              required
            >
              <option value="">Select property…</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>

          <Field id="srp-unit" label="Unit">
            <select
              id="srp-unit"
              className="nx-select"
              value={unitId}
              disabled={!selectedPropertyId}
              onChange={(e) => {
                setUnitId(e.target.value);
                setTenantId('');
              }}
              required
            >
              <option value="">Select unit…</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  Unit {u.number}
                </option>
              ))}
            </select>
          </Field>

          <Field id="srp-resident" label="Resident">
            <select
              id="srp-resident"
              className="nx-select"
              value={tenantId}
              disabled={!unitId || residentsQuery.isPending}
              onChange={(e) => setTenantId(e.target.value)}
              required
            >
              <option value="">
                {!unitId
                  ? 'Select unit first…'
                  : residentsQuery.isPending
                    ? 'Loading residents…'
                    : residents.length === 0
                      ? 'No current residents'
                      : 'Select resident…'}
              </option>
              {residents.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.fullName}
                </option>
              ))}
            </select>
          </Field>

          <Field id="srp-name" label="Visitor name" wide>
            <input
              id="srp-name"
              className="nx-input"
              type="text"
              placeholder="e.g. Grace Wanjiku"
              value={visitorName}
              onChange={(e) => setVisitorName(e.target.value)}
              required
            />
          </Field>

          <Field id="srp-phone" label="Visitor phone" wide>
            <input
              id="srp-phone"
              className="nx-input"
              type="tel"
              placeholder="0712 345 678"
              value={visitorPhone}
              onChange={(e) => setVisitorPhone(e.target.value)}
              required
            />
          </Field>

          <Field id="srp-from" label="Valid from">
            <input
              id="srp-from"
              className="nx-input"
              type="date"
              value={validFrom}
              onChange={(e) => {
                setValidFrom(e.target.value);
                if (e.target.value > validTo) setValidTo(e.target.value);
              }}
              required
            />
          </Field>

          <Field id="srp-to" label="End date (up to 90 days)">
            <input
              id="srp-to"
              className="nx-input"
              type="date"
              value={validTo}
              onChange={(e) => setValidTo(e.target.value)}
              required
            />
          </Field>

          <Field id="srp-entries" label="Entries per day (1–10)">
            <input
              id="srp-entries"
              className="nx-input num"
              type="number"
              min={1}
              max={10}
              value={maxEntries}
              onChange={(e) => setMaxEntries(e.target.value)}
              required
            />
          </Field>

          <div className="fm__field fm__field--wide">
            <span className="fm__label">Days of the week</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.25rem' }}>
              {WEEKDAY_OPTIONS.map((opt) => {
                const active = repeatDays.includes(opt.day);
                return (
                  <button
                    key={opt.day}
                    type="button"
                    className={`nx-btn nx-btn--sm ${active ? 'nx-btn--primary' : ''}`}
                    aria-pressed={active}
                    onClick={() => toggleDay(opt.day)}
                  >
                    {opt.short}
                  </button>
                );
              })}
            </div>
          </div>

          <Field id="srp-rep-from" label="From time">
            <input
              id="srp-rep-from"
              className="nx-input"
              type="time"
              value={repeatFrom}
              onChange={(e) => setRepeatFrom(e.target.value)}
              required
            />
          </Field>

          <Field id="srp-rep-to" label="To time">
            <input
              id="srp-rep-to"
              className="nx-input"
              type="time"
              value={repeatTo}
              disabled={endAtMidnight}
              onChange={(e) => setRepeatTo(e.target.value)}
              required={!endAtMidnight}
            />
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.4rem',
                marginTop: '0.35rem',
                fontSize: '0.85rem',
              }}
            >
              <input
                type="checkbox"
                checked={endAtMidnight}
                onChange={(e) => setEndAtMidnight(e.target.checked)}
              />
              <span>Midnight (24:00)</span>
            </label>
          </Field>
        </div>

        {formError ? (
          <p className="ad__error" role="alert">
            {formError}
          </p>
        ) : null}
        {create.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(create.error)}
          </p>
        ) : null}

        <div className="sh__foot">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create & send SMS'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

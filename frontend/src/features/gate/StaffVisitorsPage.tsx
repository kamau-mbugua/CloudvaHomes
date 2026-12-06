import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { PropertySelect } from '../billing/ui';
import type { StaffGateEvent, StaffVisitorPass, StaffWalkInItem } from './types';
import { passStateMeta } from './rules';

export function StaffVisitorsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const canRecord = useCan('gate:record');

  const [tab, setTab] = useState<'passes' | 'walkins' | 'log'>('passes');
  const [propertyId, setPropertyId] = useState('');
  const [status, setStatus] = useState('');
  const [date, setDate] = useState(todayInNairobi());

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
        {canRecord ? (
          <Link to="/gate" className="nx-btn nx-btn--primary">
            Open gate screen
          </Link>
        ) : null}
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
                          {p.validFrom === p.validTo
                            ? formatDay(p.validFrom)
                            : `${formatDay(p.validFrom)} – ${formatDay(p.validTo)}`}
                        </td>
                        <td className="num">
                          {p.entriesUsed} / {p.maxEntries}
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
    </div>
  );
}

import { useState } from 'react';
import type { FormEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, minorToInput } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { Sheet } from '../../components/Sheet';
import { PropertySelect } from '../billing/ui';
import { Field } from '../portfolio/ui';
import { useActiveVendors } from './vendorsApi';
import {
  MAINTENANCE_CATEGORIES,
  MAINTENANCE_PRIORITIES,
  type PlannedJobItem,
  type PlannedRunSummary,
} from './types';
import { formatCadence, formatMaintenancePlace, validatePlannedJobForm } from './planned';

const PLANNED_KEY = ['planned-jobs'] as const;
const REQUESTS_KEY = ['maintenance-requests'] as const;

export function PlannedJobsTab({ highlightId }: { highlightId?: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('maintenance:update');

  const [propertyId, setPropertyId] = useState('');
  const [status, setStatus] = useState<'' | 'ACTIVE' | 'INACTIVE'>('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PlannedJobItem | null>(null);

  const list = useQuery({
    queryKey: [...PLANNED_KEY, { propertyId, status, page }],
    queryFn: () =>
      api.get<PageEnvelope<PlannedJobItem>>('/planned-jobs', {
        propertyId: propertyId || undefined,
        status: status || undefined,
        page,
        pageSize: 25,
      }),
    placeholderData: keepPreviousData,
  });

  const runNow = useMutation({
    mutationFn: () => api.post<DataEnvelope<PlannedRunSummary>>('/planned-jobs/run', {}),
    onSuccess: (res) => {
      const s = res.data;
      void qc.invalidateQueries({ queryKey: PLANNED_KEY });
      void qc.invalidateQueries({ queryKey: REQUESTS_KEY });
      toast.saved(
        `Run complete: ${s.created} created, ${s.skipped} skipped, ${s.sent} sent, ${s.drafted} drafted.`,
      );
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const toggleStatus = useMutation({
    mutationFn: (job: PlannedJobItem) =>
      api.patch<DataEnvelope<PlannedJobItem>>(`/planned-jobs/${encodeURIComponent(job.id)}`, {
        status: job.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: PLANNED_KEY });
      toast.saved(
        res.data.status === 'ACTIVE'
          ? `Resumed "${res.data.title}".`
          : `Paused "${res.data.title}".`,
      );
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/planned-jobs/${encodeURIComponent(id)}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: PLANNED_KEY });
      toast.saved('Planned job deleted.');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const rows = list.data?.data ?? [];
  const filtered = Boolean(propertyId || status);

  return (
    <div>
      <div className="ad__filters">
        <PropertySelect
          value={propertyId}
          onChange={(id) => {
            setPropertyId(id);
            setPage(1);
          }}
        />
        <select
          className="ad__select"
          aria-label="Schedule status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as '' | 'ACTIVE' | 'INACTIVE');
            setPage(1);
          }}
        >
          <option value="">All schedules</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Paused</option>
        </select>
        <div className="bl__headbtns pg-push">
          {canUpdate ? (
            <>
              <button
                type="button"
                className="nx-btn"
                disabled={runNow.isPending}
                onClick={() => runNow.mutate()}
              >
                {runNow.isPending ? 'Running…' : 'Run now'}
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                onClick={() => setCreating(true)}
              >
                New planned job
              </button>
            </>
          ) : null}
        </div>
      </div>

      {list.isPending ? <TableSkeleton /> : null}
      {list.isError ? (
        <p className="ad__error" role="alert">
          {errorMessage(list.error)}
        </p>
      ) : null}

      {!list.isPending && !list.isError && rows.length === 0 ? (
        <div className="ad__tablewrap">
          <EmptyState
            title={filtered ? 'No matching planned jobs' : 'No planned maintenance yet'}
            detail={
              filtered
                ? 'Try clearing one of the filters above.'
                : 'Schedule recurring jobs like water-tank cleaning, fumigation, or lift servicing.'
            }
            action={
              canUpdate && !filtered ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  onClick={() => setCreating(true)}
                >
                  New planned job
                </button>
              ) : null
            }
          />
        </div>
      ) : null}

      {rows.length > 0 ? (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Job & place</th>
                <th>Schedule</th>
                <th>Vendor & work order</th>
                <th>Status</th>
                <th>Last run</th>
                <th className="ad__rowactions"><span className="nx-sr">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((job) => (
                <tr
                  key={job.id}
                  style={
                    highlightId === job.id
                      ? { background: 'var(--nx-surface-alt, rgba(59,130,246,0.08))' }
                      : undefined
                  }
                >
                  <td>
                    <strong>{job.title}</strong>
                    <span className="ad__sub">
                      {formatMaintenancePlace(job.property.name, job.unit, { style: 'detail' })} ·{' '}
                      {MAINTENANCE_CATEGORIES[job.category] ?? job.category} ·{' '}
                      {MAINTENANCE_PRIORITIES[job.priority] ?? job.priority}
                    </span>
                  </td>
                  <td>
                    <strong>{formatCadence(job.everyMonths)}</strong>
                    <span className="ad__sub">
                      Next due {formatDay(job.nextDue)}
                      {job.endDate ? ` · Ends ${formatDay(job.endDate)}` : ''}
                    </span>
                  </td>
                  <td>
                    {job.vendor ? (
                      <>
                        <strong>{job.vendor.name}</strong>
                        <span className="ad__sub">
                          {job.autoSend ? 'Auto-send' : 'Draft'} ·{' '}
                          {job.quoteRequired
                            ? 'Quote required'
                            : job.agreedAmount !== null
                              ? formatKES(job.agreedAmount)
                              : 'Fixed'}
                          {!job.vendor.active ? ' · Archived' : ''}
                        </span>
                      </>
                    ) : (
                      <span className="ad__muted">Request only (no vendor)</span>
                    )}
                  </td>
                  <td>
                    <span
                      className={`ad__badge ${
                        job.status === 'ACTIVE' ? 'ad__badge--ok' : 'ad__badge--neutral'
                      }`}
                    >
                      {job.status === 'ACTIVE' ? 'Active' : 'Paused'}
                    </span>
                  </td>
                  <td>
                    {job.lastRequest ? (
                      <>
                        <strong className="code">{job.lastRequest.number}</strong>
                        <span className="ad__sub">
                          {job.lastRequest.plannedFor
                            ? formatDay(job.lastRequest.plannedFor)
                            : job.lastRequest.status}
                        </span>
                      </>
                    ) : (
                      <span className="ad__muted">Never run</span>
                    )}
                  </td>
                  <td className="ad__rowactions">
                    {canUpdate ? (
                      <div>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          onClick={() => setEditing(job)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          disabled={toggleStatus.isPending}
                          onClick={() => toggleStatus.mutate(job)}
                        >
                          {job.status === 'ACTIVE' ? 'Pause' : 'Resume'}
                        </button>
                        {job.requestsCount === 0 ? (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            disabled={remove.isPending}
                            onClick={() => remove.mutate(job.id)}
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <Pager meta={list.data?.meta} onPage={setPage} />

      {creating ? <PlannedJobSheet onClose={() => setCreating(false)} /> : null}
      {editing ? <PlannedJobSheet initial={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function PlannedJobSheet({
  initial,
  onClose,
}: {
  initial?: PlannedJobItem;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const isEdit = Boolean(initial);

  const [propertyId, setPropertyId] = useState(initial?.property.id ?? '');
  const [unitId, setUnitId] = useState(initial?.unit?.id ?? '');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [category, setCategory] = useState(initial?.category ?? 'PLUMBING');
  const [priority, setPriority] = useState(initial?.priority ?? 'MEDIUM');
  const [vendorId, setVendorId] = useState(initial?.vendor?.id ?? '');
  const [instructions, setInstructions] = useState(initial?.instructions ?? '');
  const [quoteRequired, setQuoteRequired] = useState(initial?.quoteRequired ?? true);
  const [agreedAmountShillings, setAgreedAmountShillings] = useState(
    initial?.agreedAmount != null ? minorToInput(initial.agreedAmount) : '',
  );
  const [autoSend, setAutoSend] = useState(initial?.autoSend ?? false);
  const [everyMonths, setEveryMonths] = useState(String(initial?.everyMonths ?? 3));
  const [startDate, setStartDate] = useState(initial?.nextDue ?? todayInNairobi());
  const [endDate, setEndDate] = useState(initial?.endDate ?? '');
  const [formError, setFormError] = useState<string | null>(null);

  const unitsQuery = useQuery({
    queryKey: ['units', 'for-planned-job', propertyId],
    enabled: Boolean(propertyId),
    queryFn: () =>
      api.get<PageEnvelope<{ id: string; number: string }>>('/units', {
        propertyId,
        pageSize: 100,
      }),
  });
  const units = unitsQuery.data?.data ?? [];
  const vendorsQuery = useActiveVendors();
  const vendors = vendorsQuery.data ?? [];

  const save = useMutation({
    mutationFn: (agreedAmountMinor: number | null) => {
      const common = {
        unitId: unitId || null,
        title: title.trim(),
        description: description.trim(),
        category,
        priority,
        vendorId: vendorId || null,
        instructions: instructions.trim() || null,
        quoteRequired,
        agreedAmount: quoteRequired ? null : agreedAmountMinor,
        autoSend: vendorId ? autoSend : false,
        everyMonths: Number(everyMonths),
        endDate: endDate || null,
      };
      if (initial) {
        return api.patch<DataEnvelope<PlannedJobItem>>(
          `/planned-jobs/${encodeURIComponent(initial.id)}`,
          { ...common, nextDue: startDate },
        );
      }
      return api.post<DataEnvelope<PlannedJobItem>>('/planned-jobs', {
        ...common,
        propertyId,
        startDate,
      });
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: PLANNED_KEY });
      toast.saved(isEdit ? `Updated "${res.data.title}".` : `Scheduled "${res.data.title}".`);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const check = validatePlannedJobForm({
      mode: isEdit ? 'edit' : 'create',
      propertyId,
      title,
      description,
      everyMonths: Number(everyMonths),
      startDate,
      endDate,
      quoteRequired,
      agreedAmountShillings,
    });
    if (!check.ok) {
      setFormError(check.error);
      return;
    }
    setFormError(null);
    save.mutate(check.agreedAmountMinor);
  };

  return (
    <Sheet title={isEdit ? `Edit planned job — ${initial!.title}` : 'New planned job'} onClose={onClose}>
      <form className="sheet-form" onSubmit={submit}>
        <div className="fm__grid">
          <Field id="pj-prop" label="Property">
            {isEdit ? (
              <input className="nx-input" value={initial!.property.name} disabled />
            ) : (
              <PropertySelect
                id="pj-prop"
                className=""
                value={propertyId}
                onChange={(id) => {
                  setPropertyId(id);
                  setUnitId('');
                }}
              />
            )}
          </Field>

          <Field id="pj-unit" label="Unit (optional)">
            <select
              id="pj-unit"
              value={unitId}
              onChange={(e) => setUnitId(e.target.value)}
              disabled={!propertyId}
            >
              <option value="">Whole property</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  Unit {u.number}
                </option>
              ))}
            </select>
          </Field>

          <Field id="pj-title" label="Title" wide>
            <input
              id="pj-title"
              className="nx-input"
              type="text"
              placeholder="e.g. Roof water tank cleaning"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </Field>

          <Field id="pj-desc" label="Description" wide>
            <textarea
              id="pj-desc"
              rows={3}
              placeholder="Scope of work for each scheduled visit…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
          </Field>

          <Field id="pj-cat" label="Category">
            <select
              id="pj-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {Object.entries(MAINTENANCE_CATEGORIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="pj-prio" label="Priority">
            <select
              id="pj-prio"
              value={priority}
              onChange={(e) => setPriority(e.target.value as PlannedJobItem['priority'])}
            >
              {Object.entries(MAINTENANCE_PRIORITIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="pj-every" label="Repeat every (months)">
            <input
              id="pj-every"
              className="nx-input num"
              type="number"
              min={1}
              max={12}
              value={everyMonths}
              onChange={(e) => setEveryMonths(e.target.value)}
              required
            />
          </Field>

          <Field id="pj-start" label={isEdit ? 'Next due date' : 'First due date'}>
            <input
              id="pj-start"
              className="nx-input"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              required
            />
          </Field>

          <Field id="pj-end" label="End date (optional)">
            <input
              id="pj-end"
              className="nx-input"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </Field>

          <Field id="pj-vendor" label="Vendor (optional)">
            <select
              id="pj-vendor"
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
            >
              <option value="">None (create request only)</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.phone})
                </option>
              ))}
            </select>
          </Field>

          {vendorId ? (
            <>
              <Field id="pj-quote" label="Pricing">
                <select
                  id="pj-quote"
                  value={quoteRequired ? 'quote' : 'agreed'}
                  onChange={(e) => setQuoteRequired(e.target.value === 'quote')}
                >
                  <option value="quote">Ask vendor for a quote</option>
                  <option value="agreed">Agreed fixed amount</option>
                </select>
              </Field>

              {!quoteRequired ? (
                <Field id="pj-amount" label="Agreed amount (KES)">
                  <input
                    id="pj-amount"
                    className="nx-input num"
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 15000"
                    value={agreedAmountShillings}
                    onChange={(e) => setAgreedAmountShillings(e.target.value)}
                    required
                  />
                </Field>
              ) : null}

              <Field id="pj-instr" label="Vendor instructions (optional)" wide>
                <textarea
                  id="pj-instr"
                  rows={2}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                />
              </Field>

              <label className="py__daterange" style={{ gridColumn: '1 / -1' }}>
                <input
                  type="checkbox"
                  checked={autoSend}
                  onChange={(e) => setAutoSend(e.target.checked)}
                />
                <span>Send work order automatically when due (amounts above approval limits stay as drafts)</span>
              </label>
            </>
          ) : null}
        </div>

        {formError ? (
          <p className="ad__error" role="alert">
            {formError}
          </p>
        ) : null}
        {save.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(save.error)}
          </p>
        ) : null}

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : isEdit ? 'Save changes' : 'Create planned job'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

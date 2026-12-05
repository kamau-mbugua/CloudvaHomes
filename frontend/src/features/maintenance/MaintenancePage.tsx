import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope, PageMeta } from '../../lib/api/types';
import { useCan, useSession } from '../../lib/auth/useAuth';
import type { Organization } from '../../lib/auth/types';
import { formatDateTime, formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, minorToInput, parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Pager } from '../../components/Pager';
import { Sheet } from '../../components/Sheet';
import { PropertySelect } from '../billing/ui';
import { usePropertyFunds } from '../portfolio/api';
import { isEstatePropertyMode } from '../portfolio/estate';
import { useListFilters } from '../portfolio/hooks';
import { Field } from '../portfolio/ui';
import { useActiveVendors } from './vendorsApi';
import type { AttachmentDraft } from '../uploads/api';
import { AttachmentField, PrivateFilePreview } from '../uploads/ui';
import {
  MAINTENANCE_CATEGORIES,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_STATUSES,
  type MaintenanceRequestItem,
  type VendorBillPaidMethod,
  type VendorPayoutDetails,
  type WorkOrderItem,
  type WorkOrderPayer,
} from './types';
import {
  isNewWorkOrderFormValid,
  workOrderDisplayAmount,
  workOrderStatusMeta,
} from './workOrderRules';
import {
  validateVerifyAmounts,
  vendorBillActions,
  verifyPayerOptions,
  verifySummaryLine,
} from './vendorBillRules';
import { workOrderLimitUi } from './workOrderLimitRules';
import { previewWithholding, vendorBillPayoutUi } from './vendorPayoutRules';
import { formatMaintenancePlace } from './planned';
import { PlannedJobsTab } from './PlannedJobsTab';
import { orderVendorsForRequest } from './vendorPickerRules';

type MaintenancePageEnvelope = PageEnvelope<MaintenanceRequestItem> & {
  meta: PageMeta & {
    counts?: {
      open: number;
      inProgress: number;
      resolved: number;
      urgentOpen: number;
    };
  };
};

const PAGE_SIZE = 25;
const KEY = ['maintenance-requests'] as const;

export function MaintenancePage() {
  const filters = useListFilters();
  const { q, page } = filters;
  const propertyId = filters.get('propertyId');
  const status = filters.get('status');
  const priority = filters.get('priority');
  const category = filters.get('category');
  const late = filters.get('late') === 'true' ? 'true' : '';

  const canCreate = useCan('maintenance:create');
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<MaintenanceRequestItem | null>(null);
  const [converting, setConverting] = useState<MaintenanceRequestItem | null>(null);
  const tab = filters.get('tab') === 'planned' ? 'planned' : 'requests';
  const highlightedPlanId = filters.get('planId') || null;
  const openPlannedTab = (planId?: string) =>
    filters.setFilter({ tab: 'planned', planId: planId ?? '' });

  const query = { q, propertyId, status, priority, category, late };
  const list = useQuery({
    queryKey: [...KEY, 'list', { ...query, page }],
    queryFn: () =>
      api.get<MaintenancePageEnvelope>('/maintenance-requests', {
        ...query,
        page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = list.data?.data ?? [];
  const meta = list.data?.meta;
  const counts = meta?.counts;
  const filtered = Boolean(q || propertyId || status || priority || category || late);

  return (
    <div className="pg">
      <div className="ad__rowbtns" style={{ marginBottom: '0.85rem' }}>
        <button
          type="button"
          className={`nx-btn nx-btn--sm ${tab === 'requests' ? 'nx-btn--primary' : ''}`}
          onClick={() => filters.setFilter({ tab: '', planId: '' })}
        >
          Requests
        </button>
        <button
          type="button"
          className={`nx-btn nx-btn--sm ${tab === 'planned' ? 'nx-btn--primary' : ''}`}
          onClick={() => openPlannedTab()}
        >
          Planned
        </button>
      </div>

      {tab === 'planned' ? (
        <PlannedJobsTab highlightId={highlightedPlanId} />
      ) : (
        <>
      {counts ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '0.75rem',
            marginBottom: '1rem',
          }}
        >
          <div className="ag__card" style={{ padding: '0.85rem 1rem' }}>
            <span className="ad__sub">Open</span>
            <strong className="num" style={{ display: 'block', fontSize: '1.35rem' }}>
              {counts.open}
            </strong>
          </div>
          <div className="ag__card" style={{ padding: '0.85rem 1rem' }}>
            <span className="ad__sub">In progress</span>
            <strong className="num" style={{ display: 'block', fontSize: '1.35rem' }}>
              {counts.inProgress}
            </strong>
          </div>
          <div className="ag__card" style={{ padding: '0.85rem 1rem' }}>
            <span className="ad__sub">Urgent open</span>
            <strong
              className="num"
              style={{
                display: 'block',
                fontSize: '1.35rem',
                color: counts.urgentOpen > 0 ? '#c92a2a' : undefined,
              }}
            >
              {counts.urgentOpen}
            </strong>
          </div>
          <div className="ag__card" style={{ padding: '0.85rem 1rem' }}>
            <span className="ad__sub">Resolved</span>
            <strong className="num" style={{ display: 'block', fontSize: '1.35rem' }}>
              {counts.resolved}
            </strong>
          </div>
        </div>
      ) : null}

      <div className="pf__bar">
        <input
          className="nx-input pf__search"
          type="search"
          placeholder="Search by code, title, unit or tenant"
          value={q}
          onChange={(e) => filters.setSearch(e.target.value)}
        />
        <PropertySelect
          value={propertyId}
          onChange={(id) => filters.setFilter({ propertyId: id })}
        />
        <select
          className="nx-select"
          aria-label="Status"
          value={status}
          onChange={(e) => filters.setFilter({ status: e.target.value })}
        >
          <option value="">All statuses</option>
          {Object.entries(MAINTENANCE_STATUSES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          className="nx-select"
          aria-label="Priority"
          value={priority}
          onChange={(e) => filters.setFilter({ priority: e.target.value })}
        >
          <option value="">All priorities</option>
          {Object.entries(MAINTENANCE_PRIORITIES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <label className="py__daterange" title="Open longer than urgent 1 day, high 3, medium 7, low 14">
          <input type="checkbox" checked={late === 'true'} onChange={(e) => filters.setFilter({ late: e.target.checked ? 'true' : '' })} />
          <span>Late only</span>
        </label>
        <div className="pf__actions">
          {canCreate ? (
            <button
              type="button"
              className="nx-btn nx-btn--primary"
              onClick={() => setCreating(true)}
            >
              New request
            </button>
          ) : null}
        </div>
      </div>

      {list.isPending ? <TableSkeleton /> : null}
      {list.isError ? <p className="ad__error" role="alert">{errorMessage(list.error)}</p> : null}

      {!list.isPending && !list.isError && rows.length === 0 ? (
        <EmptyState
          title={filtered ? 'No matching maintenance requests' : 'No maintenance requests yet'}
          detail={
            filtered
              ? 'Try clearing one of the filters above.'
              : 'Repair requests submitted by tenants or logged by your team will appear here.'
          }
          action={
            canCreate && !filtered ? (
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                onClick={() => setCreating(true)}
              >
                New request
              </button>
            ) : null
          }
        />
      ) : null}

      {rows.length > 0 ? (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Request</th>
                <th>Unit & tenant</th>
                <th>Category</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Expense</th>
                <th className="ad__right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="pf__row" onClick={() => setSelected(r)}>
                  <td>
                    <strong className="code">{r.number}</strong>
                    {r.plannedJob ? (
                      <button
                        type="button"
                        className="ad__badge ad__badge--neutral"
                        style={{ marginLeft: 6, cursor: 'pointer', border: 'none' }}
                        title={`Planned: ${r.plannedJob.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openPlannedTab(r.plannedJob!.id);
                        }}
                      >
                        Planned
                      </button>
                    ) : null}
                    <span className="ad__sub">
                      {r.title} · {formatDay(r.createdAt.slice(0, 10))}
                    </span>
                  </td>
                  <td>
                    <strong>
                      {formatMaintenancePlace(r.property.name, r.unit, { style: 'table' })}
                    </strong>
                    <span className="ad__sub">
                      {r.unit
                        ? r.tenant
                          ? `${r.tenant.name} (${r.tenant.code})`
                          : 'Vacant / no tenant'
                        : 'Whole property'}
                    </span>
                  </td>
                  <td>{MAINTENANCE_CATEGORIES[r.category] ?? r.category}</td>
                  <td>
                    <span
                      className={`ad__badge ${
                        r.priority === 'URGENT'
                          ? 'ad__badge--bad'
                          : r.priority === 'HIGH'
                            ? 'ad__badge--warn'
                            : 'ad__badge--neutral'
                      }`}
                    >
                      {MAINTENANCE_PRIORITIES[r.priority] ?? r.priority}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`ad__badge ${
                        r.status === 'RESOLVED'
                          ? 'ad__badge--ok'
                          : r.status === 'IN_PROGRESS'
                            ? 'ad__badge--warn'
                            : r.status === 'CANCELLED'
                              ? 'ad__badge--neutral'
                              : 'ad__badge--bad'
                      }`}
                    >
                      {MAINTENANCE_STATUSES[r.status] ?? r.status}
                    </span>
                    {r.overdue ? <span className="ad__badge ad__badge--alert" style={{ marginLeft: 6 }}>Late</span> : null}
                    {r.vendor ? <span className="ad__sub">{r.vendor.name}</span> : null}
                  </td>
                  <td>
                    {r.expense ? (
                      <span className="num">{formatKES(r.expense.amount)}</span>
                    ) : (
                      <span className="ad__muted">—</span>
                    )}
                  </td>
                  <td className="ad__right" onClick={(e) => e.stopPropagation()}>
                    <div className="ad__rowbtns">
                      {r.canConvertToExpense ? (
                        <button
                          type="button"
                          className="nx-btn nx-btn--sm"
                          onClick={() => setConverting(r)}
                        >
                          Record expense
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() => setSelected(r)}
                      >
                        Open
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {meta ? (
            <Pager meta={meta} onPage={(p) => filters.setFilter({ page: p > 1 ? String(p) : '' })} />
          ) : null}
        </div>
      ) : null}

      {creating ? <CreateMaintenanceSheet onClose={() => setCreating(false)} /> : null}
      {selected ? (
        <MaintenanceDetailSheet
          request={selected}
          onClose={() => setSelected(null)}
          onConvert={() => {
            const req = selected;
            setSelected(null);
            setConverting(req);
          }}
        />
      ) : null}
      {converting ? (
        <ConvertToExpenseSheet request={converting} onClose={() => setConverting(null)} />
      ) : null}
        </>
      )}
    </div>
  );
}

function CreateMaintenanceSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [propertyId, setPropertyId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [category, setCategory] = useState('PLUMBING');
  const [priority, setPriority] = useState('MEDIUM');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attachment, setAttachment] = useState<AttachmentDraft>({ kind: 'keep' });
  const [uploading, setUploading] = useState(false);

  const unitsQuery = useQuery({
    queryKey: ['units', 'for-maintenance', propertyId],
    queryFn: () =>
      api.get<PageEnvelope<{ id: string; number: string; property: { id: string; name: string } }>>(
        '/units',
        { propertyId: propertyId || undefined, pageSize: 200 },
      ),
  });
  const units = unitsQuery.data?.data ?? [];

  const create = useMutation({
    mutationFn: (body: {
      unitId?: string;
      propertyId?: string;
      category: string;
      priority: string;
      title: string;
      description: string;
      photoUploadIds?: string[];
    }) => api.post<DataEnvelope<MaintenanceRequestItem>>('/maintenance-requests', body),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.saved(`Request ${res.data.number} logged.`);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = unitId ? { unitId } : propertyId ? { propertyId } : null;
    if (!target) return;
    create.mutate({
      ...target,
      category,
      priority,
      title: title.trim(),
      description: description.trim(),
      photoUploadIds: attachment.kind === 'new' ? [attachment.upload.id] : undefined,
    });
  };

  return (
    <Sheet title="New maintenance request" onClose={onClose}>
      <form className="fm" onSubmit={submit}>
        <div className="fm__grid">
          <Field id="maint-prop" label="Property">
            <PropertySelect
              id="maint-prop"
              value={propertyId}
              onChange={(id) => {
                setPropertyId(id);
                setUnitId('');
              }}
            />
          </Field>

          <Field id="maint-unit" label="Unit">
            <select
              id="maint-unit"
              className="nx-select"
              value={unitId}
              onChange={(e) => setUnitId(e.target.value)}
            >
              <option value="">{propertyId ? 'Whole property' : 'Select a property or unit…'}</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.property.name} · Unit {u.number}
                </option>
              ))}
            </select>
          </Field>

          <Field id="maint-cat" label="Category">
            <select
              id="maint-cat"
              className="nx-select"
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

          <Field id="maint-prio" label="Priority">
            <select
              id="maint-prio"
              className="nx-select"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            >
              {Object.entries(MAINTENANCE_PRIORITIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="maint-title" label="Issue summary" wide>
            <input
              id="maint-title"
              className="nx-input"
              type="text"
              placeholder="e.g. Leaking kitchen tap"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </Field>

          <Field id="maint-desc" label="Details" wide>
            <textarea
              id="maint-desc"
              className="nx-textarea"
              rows={3}
              placeholder="Describe the issue and access instructions…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
          </Field>

          <AttachmentField
            id="maint-photo"
            label="Photo"
            purpose="MAINTENANCE_PHOTO"
            saved={null}
            value={attachment}
            onChange={setAttachment}
            onBusy={setUploading}
            describeError={errorMessage}
          />
        </div>

        {create.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(create.error)}
          </p>
        ) : null}

        <div className="sh__foot">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="nx-btn nx-btn--primary"
            disabled={create.isPending || uploading || (!unitId && !propertyId)}
          >
            {create.isPending ? 'Saving…' : 'Create request'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function MaintenanceDetailSheet({
  request,
  onClose,
  onConvert,
}: {
  request: MaintenanceRequestItem;
  onClose: () => void;
  onConvert: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('maintenance:update');
  const [status, setStatus] = useState(request.status);
  const [priority, setPriority] = useState(request.priority);
  const [category, setCategory] = useState(request.category);
  const [resolutionNote, setResolutionNote] = useState(request.resolutionNote ?? '');

  const update = useMutation({
    mutationFn: (body: {
      status: string;
      priority: string;
      category: string;
      resolutionNote: string | null;
    }) =>
      api.patch<DataEnvelope<MaintenanceRequestItem>>(
        `/maintenance-requests/${encodeURIComponent(request.id)}`,
        body,
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.saved(`Updated ${res.data.number}.`);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate({
      status,
      priority,
      category,
      resolutionNote: resolutionNote.trim() || null,
    });
  };

  const workOrdersQuery = useQuery({
    queryKey: ['work-orders', request.id],
    queryFn: () =>
      api
        .get<DataEnvelope<WorkOrderItem[]>>(
          `/maintenance-requests/${encodeURIComponent(request.id)}/work-orders`,
        )
        .then((r) => r.data),
  });

  const workOrders = workOrdersQuery.data ?? [];
  const hasOpenWorkOrder = workOrdersQuery.data
    ? workOrders.some(
        (wo) => wo.status !== 'VERIFIED' && wo.status !== 'PAID' && wo.status !== 'CANCELLED',
      )
    : (request.workOrders?.open ?? 0) > 0;

  return (
    <Sheet title={`${request.number} — ${request.title}`} onClose={onClose}>
      <div>
        <dl className="tp__facts" style={{ marginBottom: '1rem' }}>
          <div>
            <dt>Property & unit</dt>
            <dd>
              {formatMaintenancePlace(request.property.name, request.unit, { style: 'detail' })}
            </dd>
          </div>
          {request.plannedJob ? (
            <div>
              <dt>Planned schedule</dt>
              <dd>
                {request.plannedJob.title}
                {request.plannedFor ? ` (${formatDay(request.plannedFor)})` : ''}
              </dd>
            </div>
          ) : null}
          <div>
            <dt>Tenant</dt>
            <dd>{request.tenant ? `${request.tenant.name} (${request.tenant.phone})` : 'Vacant'}</dd>
          </div>
          <div>
            <dt>Reported</dt>
            <dd>{formatDay(request.createdAt.slice(0, 10))}</dd>
          </div>
        </dl>

        <VendorCard request={request} hasOpenWorkOrder={hasOpenWorkOrder} onDone={onClose} />

        <WorkOrdersSection
          request={request}
          workOrders={workOrders}
          isPending={workOrdersQuery.isPending}
          error={workOrdersQuery.isError ? workOrdersQuery.error : null}
        />

        <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem' }}>
          <strong>Description</strong>
          <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>{request.description}</p>
        </div>

        {request.tenantRating ? (
          <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: 4 }}>
            <strong>Tenant rating: {request.tenantRating.stars}/5</strong>
            {request.tenantRating.comment ? (
              <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{request.tenantRating.comment}</p>
            ) : null}
            <span className="ad__muted">
              Rated {formatDay(request.tenantRating.ratedAt.slice(0, 10))}
            </span>
          </div>
        ) : null}

        {request.photoUploadIds.length > 0 ? (
          <div style={{ marginBottom: '1rem', display: 'grid', gap: '0.5rem' }}>
            <strong>Attached photos</strong>
            {request.photoUploadIds.map((pid) => (
              <PrivateFilePreview
                key={pid}
                path={`/maintenance-requests/${encodeURIComponent(request.id)}/photos/${encodeURIComponent(pid)}`}
                alt="Maintenance photo"
              />
            ))}
          </div>
        ) : null}

        {request.vendorCompletedAt || request.vendorNote || (request.vendorPhotoUploadIds?.length ?? 0) > 0 ? (
          <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: '0.5rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong>Vendor report</strong>
              {request.vendorCompletedAt ? (
                <span className="ad__badge ad__badge--ok">
                  Reported done {formatDay(todayInNairobi(new Date(request.vendorCompletedAt)))}
                </span>
              ) : null}
            </div>
            {request.vendorNote ? (
              <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{request.vendorNote}</p>
            ) : null}
            {request.vendorPhotoUploadIds && request.vendorPhotoUploadIds.length > 0 ? (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                {request.vendorPhotoUploadIds.map((pid) => (
                  <PrivateFilePreview
                    key={pid}
                    path={`/maintenance-requests/${encodeURIComponent(request.id)}/photos/${encodeURIComponent(pid)}`}
                    alt="Vendor completion photo"
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {request.expense ? (
          <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem' }}>
            <strong>Linked repair expense</strong>
            <p className="num" style={{ margin: '0.25rem 0 0' }}>
              {formatKES(request.expense.amount)} · {request.expense.name} (
              {formatDay(request.expense.incurredOn)})
            </p>
          </div>
        ) : null}
      </div>

      <form className="fm" onSubmit={submit}>

        <div className="fm__grid">
          <Field id="upd-status" label="Status">
            <select
              id="upd-status"
              className="nx-select"
              value={status}
              onChange={(e) => setStatus(e.target.value as MaintenanceRequestItem['status'])}
              disabled={!canUpdate}
            >
              {Object.entries(MAINTENANCE_STATUSES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="upd-priority" label="Priority">
            <select
              id="upd-priority"
              className="nx-select"
              value={priority}
              onChange={(e) => setPriority(e.target.value as MaintenanceRequestItem['priority'])}
              disabled={!canUpdate}
            >
              {Object.entries(MAINTENANCE_PRIORITIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="upd-cat" label="Category" wide>
            <select
              id="upd-cat"
              className="nx-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              disabled={!canUpdate}
            >
              {Object.entries(MAINTENANCE_CATEGORIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>

          <Field id="upd-note" label="Resolution / progress note" wide>
            <textarea
              id="upd-note"
              className="nx-textarea"
              rows={3}
              placeholder="Note work done, technician details or resolution…"
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              disabled={!canUpdate}
            />
          </Field>
        </div>

        {update.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(update.error)}
          </p>
        ) : null}

        <div className="sh__foot">
          {request.canConvertToExpense ? (
            <button type="button" className="nx-btn" onClick={onConvert}>
              Record repair expense
            </button>
          ) : null}
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
          {canUpdate ? (
            <button
              type="submit"
              className="nx-btn nx-btn--primary"
              disabled={update.isPending}
            >
              {update.isPending ? 'Saving…' : 'Save changes'}
            </button>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}

function ConvertToExpenseSheet({
  request,
  onClose,
}: {
  request: MaintenanceRequestItem;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [amountShillings, setAmountShillings] = useState('');
  const [incurredOn, setIncurredOn] = useState(todayInNairobi());
  const [payee, setPayee] = useState('');
  const [name, setName] = useState(
    `${request.number}: ${request.title} ${request.unit ? `(Unit ${request.unit.number})` : '(whole property)'}`,
  );

  const convert = useMutation({
    mutationFn: (body: { amount: number; incurredOn: string; payee?: string; name?: string }) =>
      api.post<DataEnvelope<MaintenanceRequestItem>>(
        `/maintenance-requests/${encodeURIComponent(request.id)}/expense`,
        body,
      ),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ['expenses'] });
      toast.saved(`Repair expense recorded for ${res.data.number}.`);
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseAmount(amountShillings);
    if (!parsed.ok || parsed.minor <= 0) return;
    convert.mutate({
      amount: parsed.minor,
      incurredOn,
      payee: payee.trim() || undefined,
      name: name.trim() || undefined,
    });
  };

  return (
    <Sheet title={`Record repair expense — ${request.number}`} onClose={onClose}>
      <form className="fm" onSubmit={submit}>
        <div className="fm__grid">
          <Field id="exp-amount" label="Amount (KES)">
            <input
              id="exp-amount"
              className="nx-input num"
              type="text"
              inputMode="decimal"
              placeholder="e.g. 3500"
              value={amountShillings}
              onChange={(e) => setAmountShillings(e.target.value)}
              required
            />
          </Field>

          <Field id="exp-date" label="Incurred on">
            <input
              id="exp-date"
              className="nx-input"
              type="date"
              max={todayInNairobi()}
              value={incurredOn}
              onChange={(e) => setIncurredOn(e.target.value)}
              required
            />
          </Field>

          <Field id="exp-payee" label="Payee / technician (optional)" wide>
            <input
              id="exp-payee"
              className="nx-input"
              type="text"
              placeholder="e.g. QuickFix Plumbers"
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
            />
          </Field>

          <Field id="exp-name" label="Description" wide>
            <input
              id="exp-name"
              className="nx-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
        </div>

        {convert.isError ? (
          <p className="ad__error" role="alert">
            {errorMessage(convert.error)}
          </p>
        ) : null}

        <div className="sh__foot">
          <button type="button" className="nx-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="nx-btn nx-btn--primary"
            disabled={convert.isPending}
          >
            {convert.isPending ? 'Recording…' : 'Record expense'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Phase 18 (first step): send the job to a vendor — they get a text with the job and your
 * number (not the tenant's) — or take it off them.
 */
/** Copies the link when the browser allows it; otherwise shows it to copy by hand. */
async function copiedText(url: string, copied: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(url);
    return copied;
  } catch {
    return `Copy this link: ${url}`;
  }
}

function VendorCard({
  request,
  hasOpenWorkOrder,
  onDone,
}: {
  request: MaintenanceRequestItem;
  hasOpenWorkOrder: boolean;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('maintenance:update');
  const closed = request.status === 'RESOLVED' || request.status === 'CANCELLED';
  const vendors = useActiveVendors(canUpdate && !closed && !hasOpenWorkOrder);
  const [vendorId, setVendorId] = useState(request.vendor?.id ?? '');
  const assign = useMutation({
    mutationFn: (id: string | null) =>
      api.post<DataEnvelope<MaintenanceRequestItem & { vendorNotified: boolean }>>(
        `/maintenance-requests/${encodeURIComponent(request.id)}/assign`,
        { vendorId: id },
      ),
    onSuccess: async (res, id) => {
      if (!id) toast.saved('Taken off the vendor.');
      else if (res.data.vendorNotified) toast.saved(`Sent to ${res.data.vendor?.name ?? 'the vendor'} by SMS.`);
      else toast.saved(`Assigned to ${res.data.vendor?.name ?? 'the vendor'}. The SMS couldn’t be sent — call them.`);
      await qc.invalidateQueries({ queryKey: KEY });
      onDone();
    },
    onError: (error) => toast.failed(errorMessage(error)),
  });
  const copyLink = useMutation({
    mutationFn: () =>
      api
        .get<DataEnvelope<{ url: string }>>(
          `/maintenance-requests/${encodeURIComponent(request.id)}/vendor-link`,
        )
        .then((r) => r.data.url),
    onSuccess: async (url) => toast.saved(await copiedText(url, 'Vendor link copied.')),
    onError: (error) => toast.failed(errorMessage(error)),
  });

  const rotateLink = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ url: string }>>(
          `/maintenance-requests/${encodeURIComponent(request.id)}/vendor-link/rotate`,
        )
        .then((r) => r.data.url),
    onSuccess: async (url) =>
      toast.saved(await copiedText(url, 'New vendor link copied. The old one no longer works.')),
    onError: (error) => toast.failed(errorMessage(error)),
  });

  if (hasOpenWorkOrder) {
    return (
      <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: 6 }}>
        <strong>Quick assign</strong>
        <span className="ad__muted">This job has work orders</span>
      </div>
    );
  }

  // Vendors serving this property first, then by trade.
  const options = orderVendorsForRequest(vendors.data ?? [], request.property.id, request.category);
  return (
    <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: 8 }}>
      <strong>Vendor</strong>
      {request.vendor ? (
        <span>
          {request.vendor.name} · {request.vendor.phone}
          {request.assignedAt ? <span className="ad__sub">Assigned {formatDay(request.assignedAt.slice(0, 10))}</span> : null}
        </span>
      ) : <span className="ad__muted">Not assigned.</span>}
      {canUpdate && !closed ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select className="nx-select" aria-label="Vendor" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Choose a vendor…</option>
            {options.map((o) => (
              <option key={o.vendor.id} value={o.vendor.id}>
                {o.label}
              </option>
            ))}
          </select>
          <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={!vendorId || assign.isPending || vendorId === request.vendor?.id}
            onClick={() => assign.mutate(vendorId)}>
            Send job
          </button>
          {request.vendor ? (
            <button type="button" className="nx-btn nx-btn--sm" disabled={assign.isPending} onClick={() => assign.mutate(null)}>Take off vendor</button>
          ) : null}
          {request.vendor ? (
            <>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={copyLink.isPending}
                onClick={() => copyLink.mutate()}
              >
                Copy vendor link
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={rotateLink.isPending}
                onClick={() => rotateLink.mutate()}
              >
                New link
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {canUpdate && !closed && vendors.data && vendors.data.length === 0 ? (
        <span className="ad__muted">No vendors yet — add them under Properties → Vendors.</span>
      ) : null}
    </div>
  );
}

function WorkOrdersSection({
  request,
  workOrders,
  isPending,
  error,
}: {
  request: MaintenanceRequestItem;
  workOrders: WorkOrderItem[];
  isPending: boolean;
  error: unknown;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('maintenance:update');
  const closed = request.status === 'RESOLVED' || request.status === 'CANCELLED';
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const vendors = useActiveVendors(canUpdate && !closed && creating);
  const vendorOptions = orderVendorsForRequest(
    vendors.data ?? [],
    request.property.id,
    request.category,
  );

  const [vendorId, setVendorId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [quoteRequired, setQuoteRequired] = useState(true);
  const [agreedAmountShillings, setAgreedAmountShillings] = useState('');
  const [sendNow, setSendNow] = useState(true);

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['work-orders', request.id] }),
      qc.invalidateQueries({ queryKey: KEY }),
    ]);
  };

  const createWo = useMutation({
    mutationFn: (body: {
      vendorId: string;
      instructions?: string;
      quoteRequired: boolean;
      agreedAmount?: number;
      send: boolean;
    }) =>
      api
        .post<DataEnvelope<WorkOrderItem>>(
          `/maintenance-requests/${encodeURIComponent(request.id)}/work-orders`,
          body,
        )
        .then((r) => r.data),
    onSuccess: async (wo) => {
      await refreshAll();
      setCreating(false);
      setVendorId('');
      setInstructions('');
      setQuoteRequired(true);
      setAgreedAmountShillings('');
      setSendNow(true);
      setOpenId(wo.id);
      if (wo.status === 'SENT') {
        toast.saved(
          wo.vendorNotified
            ? `Work order ${wo.number} sent to ${wo.vendor.name}.`
            : `Work order ${wo.number} created. SMS couldn’t be sent — share the link directly.`,
        );
      } else {
        toast.saved(`Draft work order ${wo.number} saved.`);
      }
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const formCheck = isNewWorkOrderFormValid({
    vendorId,
    quoteRequired,
    agreedAmountShillings,
    instructions,
  });

  const submitCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!formCheck.valid) return;
    createWo.mutate({
      vendorId,
      instructions: instructions.trim() || undefined,
      quoteRequired,
      ...(quoteRequired ? {} : { agreedAmount: formCheck.agreedAmountMinor }),
      send: sendNow,
    });
  };

  const activeWo = workOrders.find((w) => w.id === openId) ?? null;

  return (
    <div className="ag__card" style={{ marginBottom: '1rem', padding: '0.85rem', display: 'grid', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong>Work orders</strong>
        {canUpdate && !closed ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={Boolean(request.vendor)}
            onClick={() => setCreating((v) => !v)}
          >
            {creating ? 'Cancel' : 'New work order'}
          </button>
        ) : null}
      </div>

      {canUpdate && !closed && request.vendor ? (
        <span className="ad__muted">Take the job off {request.vendor.name} first</span>
      ) : null}

      {isPending ? <span className="ad__muted">Loading work orders…</span> : null}
      {error ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {errorMessage(error)}
        </p>
      ) : null}

      {!isPending && workOrders.length === 0 && !creating ? (
        <span className="ad__muted">No work orders yet.</span>
      ) : null}

      {workOrders.length > 0 ? (
        <div style={{ display: 'grid', gap: 6 }}>
          {workOrders.map((wo) => {
            const meta = workOrderStatusMeta(wo.status);
            const shownAmount = workOrderDisplayAmount(wo);
            const selected = wo.id === openId;
            return (
              <div
                key={wo.id}
                style={{
                  border: '1px solid var(--nx-border, #e2e8f0)',
                  borderRadius: 8,
                  padding: '0.6rem 0.75rem',
                  display: 'grid',
                  gap: '0.6rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    cursor: 'pointer',
                  }}
                  onClick={() => setOpenId(selected ? null : wo.id)}
                >
                  <div>
                    <strong className="code">{wo.number}</strong>
                    <span className="ad__sub">{wo.vendor.name}</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {shownAmount !== null ? (
                      <span className="num">{formatKES(shownAmount)}</span>
                    ) : (
                      <span className="ad__muted">—</span>
                    )}
                    <span className={meta.badgeClass}>{meta.label}</span>
                  </div>
                </div>

                {selected && activeWo ? (
                  <WorkOrderDetailPanel workOrder={activeWo} onChanged={refreshAll} />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {creating && !request.vendor ? (
        <form
          className="fm"
          onSubmit={submitCreate}
          style={{
            borderTop: '1px solid var(--nx-border, #e2e8f0)',
            paddingTop: '0.75rem',
            display: 'grid',
            gap: '0.65rem',
          }}
        >
          <Field id="wo-vendor" label="Vendor">
            <select
              id="wo-vendor"
              className="nx-select"
              value={vendorId}
              onChange={(e) => setVendorId(e.target.value)}
              required
            >
              <option value="">Choose a vendor…</option>
              {vendorOptions.map((o) => (
                <option key={o.vendor.id} value={o.vendor.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>

          <Field id="wo-instructions" label="Instructions (optional)">
            <textarea
              id="wo-instructions"
              className="nx-textarea"
              rows={2}
              maxLength={2000}
              placeholder="Scope of work, access hours or materials…"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
            />
          </Field>

          <label className="py__daterange">
            <input
              type="checkbox"
              checked={quoteRequired}
              onChange={(e) => {
                setQuoteRequired(e.target.checked);
                if (e.target.checked) setAgreedAmountShillings('');
              }}
            />
            <span>Ask for a quote</span>
          </label>

          {!quoteRequired ? (
            <Field id="wo-agreed" label="Fixed price (KES)">
              <input
                id="wo-agreed"
                className="nx-input num"
                type="text"
                inputMode="decimal"
                placeholder="e.g. 2500"
                value={agreedAmountShillings}
                onChange={(e) => setAgreedAmountShillings(e.target.value)}
                required
              />
            </Field>
          ) : null}

          <label className="py__daterange">
            <input
              type="checkbox"
              checked={sendNow}
              onChange={(e) => setSendNow(e.target.checked)}
            />
            <span>Send now</span>
          </label>

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="submit"
              className="nx-btn nx-btn--sm nx-btn--primary"
              disabled={createWo.isPending || !formCheck.valid}
            >
              {createWo.isPending
                ? 'Saving…'
                : sendNow
                  ? 'Send work order'
                  : 'Save draft'}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function WorkOrderDetailPanel({
  workOrder: wo,
  onChanged,
}: {
  workOrder: WorkOrderItem;
  onChanged: () => Promise<void>;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const canUpdateExpenses = useCan('expenses:update');
  const [promptMode, setPromptMode] = useState<'reject' | 'send-back' | 'cancel' | null>(null);
  const [promptNote, setPromptNote] = useState('');
  const [verifying, setVerifying] = useState(false);

  const [payingBill, setPayingBill] = useState(false);
  const [paidOn, setPaidOn] = useState(todayInNairobi());
  const [paidMethod, setPaidMethod] = useState<VendorBillPaidMethod>('MPESA');
  const [paidRef, setPaidRef] = useState('');
  const [fullPayout, setFullPayout] = useState<VendorPayoutDetails | null>(null);
  const [voidingBill, setVoidingBill] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [recordingLandlord, setRecordingLandlord] = useState(false);
  const [landlordDecision, setLandlordDecision] = useState<'APPROVED' | 'DECLINED'>('APPROVED');
  const [landlordNote, setLandlordNote] = useState('');
  const [confirmingPayout, setConfirmingPayout] = useState(false);
  const [payoutIdemKey, setPayoutIdemKey] = useState<string | null>(null);
  const [resolvingPayout, setResolvingPayout] = useState(false);
  const [resolveOutcome, setResolveOutcome] = useState<'PAID' | 'NOT_PAID'>('PAID');
  const [resolveReceipt, setResolveReceipt] = useState('');
  const [resolveNote, setResolveNote] = useState('');
  const [ratingVendor, setRatingVendor] = useState(false);
  const [vendorStars, setVendorStars] = useState(wo.vendorRating ?? 5);
  const [vendorRateNote, setVendorRateNote] = useState(wo.vendorRatingNote ?? '');

  const copyLink = useMutation({
    mutationFn: () =>
      api
        .get<DataEnvelope<{ url: string }>>(
          `/work-orders/${encodeURIComponent(wo.id)}/link`,
        )
        .then((r) => r.data.url),
    onSuccess: async (url) => toast.saved(await copiedText(url, 'Work order link copied.')),
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const rotateLink = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ url: string }>>(
          `/work-orders/${encodeURIComponent(wo.id)}/link/rotate`,
        )
        .then((r) => r.data.url),
    onSuccess: async (url) =>
      toast.saved(await copiedText(url, 'New work order link copied. The old one no longer works.')),
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const sendMut = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<WorkOrderItem>>(
        `/work-orders/${encodeURIComponent(wo.id)}/send`,
        {},
      ),
    onSuccess: async () => {
      await onChanged();
      toast.saved(`Sent ${wo.number} to ${wo.vendor.name}.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const approveMut = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<WorkOrderItem>>(
        `/work-orders/${encodeURIComponent(wo.id)}/approve-quote`,
        { quoteTotal: wo.quoteTotal },
      ),
    onSuccess: async (res) => {
      await onChanged();
      if (res.data.landlordApproval?.status === 'PENDING') {
        toast.saved(`Sent ${wo.number} to the landlord for approval.`);
      } else {
        toast.saved(`Approved quote on ${wo.number}.`);
      }
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const askLandlordMut = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<WorkOrderItem>>(
        `/work-orders/${encodeURIComponent(wo.id)}/request-landlord-approval`,
        {},
      ),
    onSuccess: async () => {
      await onChanged();
      toast.saved(`Sent ${wo.number} to the landlord for approval.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const recordLandlordMut = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<WorkOrderItem>>(
        `/work-orders/${encodeURIComponent(wo.id)}/landlord-approval`,
        { decision: landlordDecision, note: landlordNote.trim() },
      ),
    onSuccess: async () => {
      await onChanged();
      setRecordingLandlord(false);
      setLandlordNote('');
      toast.saved(
        landlordDecision === 'APPROVED'
          ? `Recorded landlord approval on ${wo.number}.`
          : `Recorded landlord decline on ${wo.number}.`,
      );
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const limitUi = workOrderLimitUi(wo);

  const revealPayout = useMutation({
    mutationFn: () =>
      api
        .get<DataEnvelope<VendorPayoutDetails | null>>(
          `/vendors/${encodeURIComponent(wo.vendor.id)}/payout`,
        )
        .then((r) => r.data),
    onSuccess: (data) => setFullPayout(data),
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const payBillMut = useMutation({
    mutationFn: () =>
      api.post(`/vendor-bills/${encodeURIComponent(wo.bill!.id)}/pay`, {
        paidOn,
        method: paidMethod,
        reference: paidRef.trim() || undefined,
      }),
    onSuccess: async () => {
      await Promise.all([
        onChanged(),
        qc.invalidateQueries({ queryKey: ['vendor-bills'] }),
      ]);
      setPayingBill(false);
      setPaidRef('');
      toast.saved(`Bill ${wo.bill?.number} recorded as paid.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const voidBillMut = useMutation({
    mutationFn: () =>
      api.post(`/vendor-bills/${encodeURIComponent(wo.bill!.id)}/void`, {
        reason: voidReason.trim(),
      }),
    onSuccess: async () => {
      await Promise.all([
        onChanged(),
        qc.invalidateQueries({ queryKey: ['vendor-bills'] }),
        qc.invalidateQueries({ queryKey: ['expenses'] }),
      ]);
      setVoidingBill(false);
      setVoidReason('');
      toast.saved(`Bill ${wo.bill?.number} voided.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const sendPayoutMut = useMutation({
    mutationFn: () => {
      const key = payoutIdemKey ?? crypto.randomUUID();
      setPayoutIdemKey(key);
      return api.post(`/vendor-bills/${encodeURIComponent(wo.bill!.id)}/payout`, {}, {
        headers: { 'Idempotency-Key': key },
      });
    },
    onSuccess: async () => {
      await Promise.all([
        onChanged(),
        qc.invalidateQueries({ queryKey: ['vendor-bills'] }),
      ]);
      setConfirmingPayout(false);
      setPayoutIdemKey(null);
      toast.saved(`M-Pesa payout started for ${wo.bill?.number}.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const resolvePayoutMut = useMutation({
    mutationFn: () =>
      api.post(`/vendor-bills/${encodeURIComponent(wo.bill!.id)}/payout/resolve`, {
        outcome: resolveOutcome,
        ...(resolveOutcome === 'PAID' ? { receipt: resolveReceipt.trim() } : {}),
        ...(resolveNote.trim() ? { note: resolveNote.trim() } : {}),
      }),
    onSuccess: async () => {
      await Promise.all([
        onChanged(),
        qc.invalidateQueries({ queryKey: ['vendor-bills'] }),
      ]);
      setResolvingPayout(false);
      setResolveReceipt('');
      setResolveNote('');
      toast.saved(
        resolveOutcome === 'PAID'
          ? `Bill ${wo.bill?.number} marked paid.`
          : `Payout marked not paid on ${wo.bill?.number}.`,
      );
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const rateVendorMut = useMutation({
    mutationFn: () =>
      api.put(`/work-orders/${encodeURIComponent(wo.id)}/rating`, {
        stars: vendorStars,
        ...(vendorRateNote.trim() ? { note: vendorRateNote.trim() } : { note: null }),
      }),
    onSuccess: async () => {
      await Promise.all([
        onChanged(),
        qc.invalidateQueries({ queryKey: ['vendors'] }),
      ]);
      setRatingVendor(false);
      toast.saved(`Saved vendor rating on ${wo.number}.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const promptMut = useMutation({
    mutationFn: async () => {
      const trimmed = promptNote.trim();
      if (promptMode === 'reject') {
        return api.post(`/work-orders/${encodeURIComponent(wo.id)}/reject-quote`, {
          note: trimmed,
        });
      }
      if (promptMode === 'send-back') {
        return api.post(`/work-orders/${encodeURIComponent(wo.id)}/send-back`, {
          note: trimmed,
        });
      }
      return api.post(`/work-orders/${encodeURIComponent(wo.id)}/cancel`, {
        reason: trimmed,
      });
    },
    onSuccess: async () => {
      await onChanged();
      const label =
        promptMode === 'reject'
          ? 'Quote rejected.'
          : promptMode === 'send-back'
            ? 'Sent back to vendor.'
            : 'Work order cancelled.';
      setPromptMode(null);
      setPromptNote('');
      toast.saved(label);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  return (
    <div
      style={{
        borderTop: '1px solid var(--nx-border, #e2e8f0)',
        paddingTop: '0.6rem',
        display: 'grid',
        gap: '0.65rem',
      }}
    >
      <span className="ad__sub">
        {wo.vendor.name} · {wo.vendor.phone}
      </span>

      {wo.instructions ? (
        <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{wo.instructions}</p>
      ) : null}

      {wo.quoteLines.length > 0 ? (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Item</th>
                <th className="ad__right">Qty</th>
                <th className="ad__right">Unit</th>
                <th className="ad__right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {wo.quoteLines.map((line) => (
                <tr key={line.id ?? line.position}>
                  <td>{line.description}</td>
                  <td className="ad__right num">{line.quantity}</td>
                  <td className="ad__right num">{formatKES(line.unitAmount)}</td>
                  <td className="ad__right num">{formatKES(line.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {wo.quoteTotal !== null ? (
            <div style={{ textAlign: 'right', marginTop: 4 }}>
              <strong className="num">Quote total: {formatKES(wo.quoteTotal)}</strong>
            </div>
          ) : null}
          {wo.quoteNote ? (
            <p className="ad__muted" style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>
              {wo.quoteNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {wo.photoUploadIds.length > 0 ? (
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <span className="ad__sub">Vendor photos</span>
          {wo.photoUploadIds.map((pid) => (
            <PrivateFilePreview
              key={pid}
              path={`/work-orders/${encodeURIComponent(wo.id)}/photos/${encodeURIComponent(pid)}`}
              alt="Work order photo"
            />
          ))}
        </div>
      ) : null}

      {wo.canManageLink ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={copyLink.isPending}
            onClick={() => copyLink.mutate()}
          >
            Copy link
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={rotateLink.isPending}
            onClick={() => rotateLink.mutate()}
          >
            New link
          </button>
        </div>
      ) : null}

      {limitUi.landlordBadge?.kind === 'WAITING' ? (
        <div
          style={{
            padding: '0.5rem 0.65rem',
            borderRadius: 6,
            background: 'var(--nx-surface-alt, #f8fafc)',
            border: '1px solid var(--nx-border, #e2e8f0)',
          }}
        >
          <span className="nx-badge nx-badge--amber">Waiting for the landlord</span>
          {limitUi.landlordBadge.requestedAt ? (
            <span className="ad__sub" style={{ marginLeft: 8 }}>
              Asked {formatDateTime(limitUi.landlordBadge.requestedAt)}
            </span>
          ) : null}
        </div>
      ) : limitUi.landlordBadge?.kind === 'DECLINED' ? (
        <div
          style={{
            padding: '0.5rem 0.65rem',
            borderRadius: 6,
            background: 'var(--nx-surface-alt, #f8fafc)',
            border: '1px solid var(--nx-border, #e2e8f0)',
          }}
        >
          <span className="nx-badge nx-badge--red">Landlord declined</span>
          {limitUi.landlordBadge.note ? (
            <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>
              {limitUi.landlordBadge.note}
            </p>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {limitUi.primaryAction.kind === 'SEND' ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={sendMut.isPending}
            onClick={() => sendMut.mutate()}
          >
            {sendMut.isPending ? 'Sending…' : 'Send'}
          </button>
        ) : null}
        {limitUi.primaryAction.kind === 'ASK_LANDLORD' ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={askLandlordMut.isPending}
            onClick={() => askLandlordMut.mutate()}
          >
            {askLandlordMut.isPending ? 'Sending…' : 'Ask the landlord'}
          </button>
        ) : null}
        {limitUi.primaryAction.kind === 'APPROVE_QUOTE' ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            disabled={approveMut.isPending}
            onClick={() => approveMut.mutate()}
          >
            {approveMut.isPending ? 'Approving…' : 'Approve quote'}
          </button>
        ) : null}
        {limitUi.primaryAction.kind === 'NEEDS_MANAGER' ? (
          <span className="nx-badge nx-badge--amber">Needs a manager to approve</span>
        ) : null}
        {limitUi.showRecordLandlordAnswer ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={() => setRecordingLandlord((v) => !v)}
          >
            {recordingLandlord ? 'Close' : 'Record the landlord’s answer'}
          </button>
        ) : null}
        {wo.canRejectQuote ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={() => {
              setPromptMode('reject');
              setPromptNote('');
            }}
          >
            Reject quote
          </button>
        ) : null}
        {wo.canVerify ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            onClick={() => setVerifying((v) => !v)}
          >
            {verifying ? 'Close verify' : 'Verify work'}
          </button>
        ) : null}
        {wo.canSendBack ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={() => {
              setPromptMode('send-back');
              setPromptNote('');
            }}
          >
            Send back
          </button>
        ) : null}
        {wo.canCancel ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            onClick={() => {
              setPromptMode('cancel');
              setPromptNote('');
            }}
          >
            Cancel work order
          </button>
        ) : null}
      </div>

      {recordingLandlord ? (
        <div
          style={{
            border: '1px solid var(--nx-border, #e2e8f0)',
            borderRadius: 6,
            padding: '0.65rem',
            display: 'grid',
            gap: '0.5rem',
          }}
        >
          <strong>Record the landlord’s answer</strong>
          <p className="ad__muted" style={{ margin: 0 }}>
            The landlord is notified by e-mail and SMS whenever their answer is recorded.
          </p>
          <div style={{ display: 'flex', gap: 12 }}>
            <label className="fld__check">
              <input
                type="radio"
                name={`la-dec-${wo.id}`}
                checked={landlordDecision === 'APPROVED'}
                onChange={() => setLandlordDecision('APPROVED')}
              />{' '}
              Approved
            </label>
            <label className="fld__check">
              <input
                type="radio"
                name={`la-dec-${wo.id}`}
                checked={landlordDecision === 'DECLINED'}
                onChange={() => setLandlordDecision('DECLINED')}
              />{' '}
              Declined
            </label>
          </div>
          <textarea
            className="nx-textarea"
            rows={2}
            placeholder="e.g. Approved by phone with J. Kamau, 4 Dec"
            value={landlordNote}
            onChange={(e) => setLandlordNote(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              disabled={recordLandlordMut.isPending || !landlordNote.trim()}
              onClick={() => recordLandlordMut.mutate()}
            >
              {recordLandlordMut.isPending ? 'Saving…' : 'Save answer'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => {
                setRecordingLandlord(false);
                setLandlordNote('');
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {promptMode ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <textarea
            className="nx-textarea"
            rows={2}
            placeholder={
              promptMode === 'cancel'
                ? 'Reason for cancelling…'
                : promptMode === 'reject'
                  ? 'Explain what should change on the quote…'
                  : 'Explain what still needs finishing…'
            }
            value={promptNote}
            onChange={(e) => setPromptNote(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="nx-btn nx-btn--sm nx-btn--primary"
              disabled={promptMut.isPending || !promptNote.trim()}
              onClick={() => promptMut.mutate()}
            >
              {promptMut.isPending ? 'Saving…' : 'Confirm'}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={() => {
                setPromptMode(null);
                setPromptNote('');
              }}
            >
              Back
            </button>
          </div>
        </div>
      ) : null}

      {wo.canVerify && verifying ? (
        <VerifyWorkOrderForm
          workOrder={wo}
          orgKind={session?.activeOrganization?.kind}
          onDone={async () => {
            setVerifying(false);
            await Promise.all([
              onChanged(),
              qc.invalidateQueries({ queryKey: ['vendor-bills'] }),
              qc.invalidateQueries({ queryKey: ['expenses'] }),
              qc.invalidateQueries({ queryKey: ['vendors'] }),
            ]);
          }}
          onCancel={() => setVerifying(false)}
        />
      ) : null}

      {wo.status === 'VERIFIED' || wo.status === 'PAID' ? (
        <div className="ag__card" style={{ padding: '0.65rem 0.75rem', display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>
              <strong>Staff rating of vendor:</strong>{' '}
              {wo.vendorRating ? `${wo.vendorRating}/5` : <span className="ad__muted">Not rated yet</span>}
            </span>
            {wo.canRateVendor && !ratingVendor ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => {
                  setVendorStars(wo.vendorRating ?? 5);
                  setVendorRateNote(wo.vendorRatingNote ?? '');
                  setRatingVendor(true);
                }}
              >
                {wo.vendorRating ? 'Change rating' : 'Rate'}
              </button>
            ) : null}
          </div>
          {wo.vendorRatingNote && !ratingVendor ? (
            <span className="ad__sub">{wo.vendorRatingNote}</span>
          ) : null}
          {ratingVendor && wo.canRateVendor ? (
            <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--nx-border, #e2e8f0)', paddingTop: 8 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`nx-btn nx-btn--sm${vendorStars === n ? ' nx-btn--primary' : ''}`}
                    onClick={() => setVendorStars(n)}
                  >
                    {n}★
                  </button>
                ))}
              </div>
              <input
                className="nx-input"
                type="text"
                maxLength={500}
                placeholder="Internal note about vendor’s work (optional, never shown to vendor)"
                value={vendorRateNote}
                onChange={(e) => setVendorRateNote(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={rateVendorMut.isPending}
                  onClick={() => rateVendorMut.mutate()}
                >
                  {rateVendorMut.isPending ? 'Saving…' : 'Save rating'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => setRatingVendor(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {wo.bill ? (() => {
        const bill = wo.bill;
        const actions = vendorBillActions({
          status: bill.status,
          canUpdateExpenses,
          tenantInvoice: bill.tenantInvoice,
        });
        const payoutUi = vendorBillPayoutUi({
          status: bill.status,
          payout: bill.payout,
          canSendPayout: bill.canSendPayout,
          canResolvePayout: bill.canResolvePayout,
          canPay: actions.showPay,
          canVoid: actions.showVoid,
        });
        const netAmount = bill.netAmount ?? bill.amount;
        const withheld = bill.withholding?.amount ?? 0;
        const showManualPay = payoutUi.showRecordPaid;
        const showManualVoid = payoutUi.showVoid;
        const refRequired = paidMethod === 'MPESA' || paidMethod === 'BANK';
        const payoutBadgeClass =
          payoutUi.payoutDisplay?.kind === 'PAID'
            ? 'ad__badge--ok'
            : payoutUi.payoutDisplay?.kind === 'FAILED'
              ? 'ad__badge--err'
              : 'ad__badge--warn';
        const payoutDetail =
          payoutUi.payoutDisplay?.kind === 'FAILED'
            ? payoutUi.payoutDisplay.reason
            : payoutUi.payoutDisplay?.kind === 'UNCERTAIN'
              ? payoutUi.payoutDisplay.guidance
              : null;
        return (
          <div className="ag__card" style={{ padding: '0.75rem', display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong className="code">{bill.number}</strong>{' '}
                <span className="num">{formatKES(bill.amount)}</span>
                {withheld > 0 ? (
                  <span className="ad__sub">
                    Withheld {formatKES(withheld)}
                    {bill.withholding?.rateBps
                      ? ` (${(bill.withholding.rateBps / 100).toFixed(bill.withholding.rateBps % 100 === 0 ? 0 : 2)}%)`
                      : ''}{' '}
                    · Net to pay {formatKES(netAmount)}
                  </span>
                ) : bill.withholding?.exemptReason ? (
                  <span className="ad__sub">
                    Exempt from withholding ({bill.withholding.exemptReason})
                  </span>
                ) : null}
                <span className="ad__sub">
                  Payer: {bill.payer}
                  {bill.fund ? ` (${bill.fund.name})` : ''}
                  {bill.tenantAmount ? ` · Tenant charged ${formatKES(bill.tenantAmount)}` : ''}
                </span>
              </div>
              <span className={`ad__badge ${bill.status === 'PAID' ? 'ad__badge--ok' : bill.status === 'UNPAID' ? 'ad__badge--warn' : 'ad__badge--neutral'}`}>
                {bill.status === 'PAID'
                  ? `Paid ${bill.paidOn ? formatDay(bill.paidOn) : ''}`
                  : bill.status === 'UNPAID'
                    ? 'Unpaid'
                    : 'Void'}
              </span>
            </div>

            {payoutUi.payoutDisplay ? (
              <div style={{ display: 'grid', gap: 2, fontSize: '0.88rem' }}>
                <div>
                  <strong>M-Pesa payout:</strong>{' '}
                  <span className={`ad__badge ${payoutBadgeClass}`}>{payoutUi.payoutDisplay.label}</span>
                </div>
                {payoutDetail ? <span className="ad__muted">{payoutDetail}</span> : null}
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: '0.88rem' }}>
              <Link to={`/app/expenses?q=${encodeURIComponent(wo.number)}`}>View expense</Link>
              {bill.tenantInvoice ? (
                <Link to={`/app/invoices/${encodeURIComponent(bill.tenantInvoice.id)}`}>
                  Invoice {bill.tenantInvoice.number} ({bill.tenantInvoice.status})
                </Link>
              ) : null}
            </div>

            {actions.voidBlockedByInvoice && bill.tenantInvoice ? (
              <p className="ad__muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                Void or credit invoice {bill.tenantInvoice.number} first before voiding this bill.
              </p>
            ) : null}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {payoutUi.showSendMpesa ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  onClick={() => {
                    setConfirmingPayout((v) => !v);
                    setPayingBill(false);
                    setVoidingBill(false);
                    setResolvingPayout(false);
                    setPayoutIdemKey(crypto.randomUUID());
                  }}
                >
                  Pay by M-Pesa
                </button>
              ) : null}
              {payoutUi.showResolvePayout ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  onClick={() => {
                    setResolvingPayout((v) => !v);
                    setConfirmingPayout(false);
                  }}
                >
                  Resolve payout
                </button>
              ) : null}
              {showManualPay ? (
                <button
                  type="button"
                  className={`nx-btn nx-btn--sm${payoutUi.showSendMpesa ? '' : ' nx-btn--primary'}`}
                  onClick={() => {
                    setPayingBill((v) => !v);
                    setVoidingBill(false);
                    setConfirmingPayout(false);
                  }}
                >
                  Record paid
                </button>
              ) : null}
              {showManualVoid ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setVoidingBill((v) => !v);
                    setPayingBill(false);
                    setConfirmingPayout(false);
                  }}
                >
                  Void bill
                </button>
              ) : null}
            </div>

            {confirmingPayout && payoutUi.showSendMpesa ? (
              <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--nx-border, #e2e8f0)', paddingTop: 8 }}>
                <p style={{ margin: 0, fontSize: '0.9rem' }}>
                  Send <strong className="num">{formatKES(netAmount)}</strong> to{' '}
                  <strong>{wo.vendor.name}</strong>
                  {wo.vendor.payout?.masked ? ` (${wo.vendor.payout.masked})` : ''} by M-Pesa.
                </p>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    disabled={sendPayoutMut.isPending}
                    onClick={() => sendPayoutMut.mutate()}
                  >
                    {sendPayoutMut.isPending ? 'Sending…' : 'Confirm M-Pesa payout'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => {
                      setConfirmingPayout(false);
                      setPayoutIdemKey(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {resolvingPayout && payoutUi.showResolvePayout ? (
              <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--nx-border, #e2e8f0)', paddingTop: 8 }}>
                <p className="ad__muted" style={{ margin: 0, fontSize: '0.86rem' }}>
                  Check the M-Pesa statement first, then record whether the transfer went through.
                </p>
                <div style={{ display: 'flex', gap: 12 }}>
                  <label>
                    <input
                      type="radio"
                      name={`wo-resolve-${wo.id}`}
                      checked={resolveOutcome === 'PAID'}
                      onChange={() => setResolveOutcome('PAID')}
                    />{' '}
                    Paid
                  </label>
                  <label>
                    <input
                      type="radio"
                      name={`wo-resolve-${wo.id}`}
                      checked={resolveOutcome === 'NOT_PAID'}
                      onChange={() => setResolveOutcome('NOT_PAID')}
                    />{' '}
                    Not paid
                  </label>
                </div>
                {resolveOutcome === 'PAID' ? (
                  <Field id={`wo-resolve-rcpt-${wo.id}`} label="M-Pesa receipt">
                    <input
                      id={`wo-resolve-rcpt-${wo.id}`}
                      className="nx-input"
                      type="text"
                      placeholder="e.g. RKT4M12345"
                      value={resolveReceipt}
                      onChange={(e) => setResolveReceipt(e.target.value)}
                    />
                  </Field>
                ) : null}
                <Field id={`wo-resolve-note-${wo.id}`} label="Note (optional)">
                  <input
                    id={`wo-resolve-note-${wo.id}`}
                    className="nx-input"
                    type="text"
                    value={resolveNote}
                    onChange={(e) => setResolveNote(e.target.value)}
                  />
                </Field>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    disabled={
                      resolvePayoutMut.isPending
                      || (resolveOutcome === 'PAID' && !resolveReceipt.trim())
                    }
                    onClick={() => resolvePayoutMut.mutate()}
                  >
                    {resolvePayoutMut.isPending ? 'Saving…' : 'Save resolution'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setResolvingPayout(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {payingBill && showManualPay ? (
              <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--nx-border, #e2e8f0)', paddingTop: 8 }}>
                {withheld > 0 ? (
                  <span className="ad__sub">
                    Amount to pay vendor (after withholding): <strong className="num">{formatKES(netAmount)}</strong>
                  </span>
                ) : null}
                {wo.vendor.payout?.masked ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="ad__sub">Payout: {wo.vendor.payout.masked}</span>
                    {!fullPayout ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={revealPayout.isPending}
                        onClick={() => revealPayout.mutate()}
                      >
                        {revealPayout.isPending ? 'Loading…' : 'Show full details'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {fullPayout ? (
                  <div style={{ fontSize: '0.88rem' }}>
                    {fullPayout.method === 'MPESA' ? `M-Pesa: ${fullPayout.phone}` : null}
                    {fullPayout.method === 'BANK'
                      ? `${fullPayout.bankName}${fullPayout.branch ? ` (${fullPayout.branch})` : ''} · ${fullPayout.accountName} · ${fullPayout.accountNumber}`
                      : null}
                    {fullPayout.method === 'CHEQUE' ? `Cheque to ${fullPayout.payeeName}` : null}
                  </div>
                ) : null}
                <div className="fm__grid">
                  <Field id={`wo-paid-on-${wo.id}`} label="Paid on">
                    <input
                      id={`wo-paid-on-${wo.id}`}
                      className="nx-input"
                      type="date"
                      max={todayInNairobi()}
                      value={paidOn}
                      onChange={(e) => setPaidOn(e.target.value)}
                    />
                  </Field>
                  <Field id={`wo-paid-method-${wo.id}`} label="Method">
                    <select
                      id={`wo-paid-method-${wo.id}`}
                      className="nx-select"
                      value={paidMethod}
                      onChange={(e) => setPaidMethod(e.target.value as VendorBillPaidMethod)}
                    >
                      <option value="MPESA">M-Pesa</option>
                      <option value="BANK">Bank transfer</option>
                      <option value="CASH">Cash</option>
                      <option value="CHEQUE">Cheque</option>
                    </select>
                  </Field>
                  <Field
                    id={`wo-paid-ref-${wo.id}`}
                    label={refRequired ? 'Reference' : 'Reference (optional)'}
                    wide
                  >
                    <input
                      id={`wo-paid-ref-${wo.id}`}
                      className="nx-input"
                      type="text"
                      value={paidRef}
                      onChange={(e) => setPaidRef(e.target.value)}
                    />
                  </Field>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--primary"
                    disabled={payBillMut.isPending || (refRequired && !paidRef.trim())}
                    onClick={() => payBillMut.mutate()}
                  >
                    {payBillMut.isPending ? 'Saving…' : 'Confirm paid'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setPayingBill(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {voidingBill && showManualVoid ? (
              <div style={{ display: 'grid', gap: 6, borderTop: '1px solid var(--nx-border, #e2e8f0)', paddingTop: 8 }}>
                <textarea
                  className="nx-textarea"
                  rows={2}
                  placeholder="Reason for voiding this bill…"
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm nx-btn--danger"
                    disabled={voidBillMut.isPending || !voidReason.trim()}
                    onClick={() => voidBillMut.mutate()}
                  >
                    {voidBillMut.isPending ? 'Voiding…' : 'Confirm void'}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setVoidingBill(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })() : null}

      {wo.updates.length > 0 ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <span className="ad__sub">Updates</span>
          {wo.updates.map((u) => (
            <div
              key={u.id}
              style={{
                borderTop: '1px solid var(--nx-border, #e2e8f0)',
                paddingTop: 6,
                fontSize: '0.88rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>
                  <strong>{u.actor === 'VENDOR' ? wo.vendor.name : (u.user?.name ?? 'Staff')}</strong>
                  {u.toStatus ? ` · ${workOrderStatusMeta(u.toStatus).label}` : ''}
                </span>
                <span className="ad__muted">{formatDateTime(u.createdAt)}</span>
              </div>
              {u.note ? (
                <p style={{ margin: '0.2rem 0 0', whiteSpace: 'pre-wrap' }}>{u.note}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function VerifyWorkOrderForm({
  workOrder: wo,
  orgKind,
  onDone,
  onCancel,
}: {
  workOrder: WorkOrderItem;
  orgKind: string | undefined;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const toast = useToast();
  const canViewSettings = useCan('settings:view');
  const approvedCap = wo.approvedAmount ?? wo.agreedAmount ?? 0;
  const defaultShillings = minorToInput(approvedCap).replace(/,/g, '');
  const [payer, setPayer] = useState<WorkOrderPayer>('OWNER');
  const [billAmountShillings, setBillAmountShillings] = useState(defaultShillings);
  const [tenantAmountShillings, setTenantAmountShillings] = useState(defaultShillings);
  const [fundId, setFundId] = useState('');
  const [note, setNote] = useState('');
  const [vendorRating, setVendorRating] = useState<number | null>(null);
  const [vendorRatingNote, setVendorRatingNote] = useState('');
  const [withholdingExempt, setWithholdingExempt] = useState(false);
  const [withholdingExemptReason, setWithholdingExemptReason] = useState('');

  const orgQuery = useQuery({
    queryKey: ['organization'],
    queryFn: () => api.get<DataEnvelope<Organization>>('/organization').then((r) => r.data),
    enabled: canViewSettings && orgKind !== 'HOST',
    staleTime: 60_000,
    retry: false,
  });
  const whtSetting = orgQuery.data?.withholdingTax;

  const showFundPicker = isEstatePropertyMode(wo.property?.mode);
  const funds = usePropertyFunds(wo.property?.id ?? '', {
    enabled: showFundPicker && Boolean(wo.property?.id),
    status: 'ACTIVE',
  });

  const payerOptions = verifyPayerOptions({
    orgKind,
    hasTenancy: Boolean(wo.tenancyId),
    propertyMode: wo.property?.mode,
  });

  const check = validateVerifyAmounts({
    billAmountShillings,
    approvedCapMinor: approvedCap,
    payer,
    fundId,
    tenantAmountShillings,
  });

  const whtActive = Boolean(whtSetting?.enabled) && (check.billAmountMinor ?? 0) > 0;
  const whtPreview = whtActive
    ? previewWithholding(
        check.billAmountMinor ?? 0,
        whtSetting?.rateBps ?? 300,
        withholdingExempt,
      )
    : null;
  const whtExemptMissingReason = whtActive && withholdingExempt && !withholdingExemptReason.trim();
  const whtNetInvalid = Boolean(whtPreview && whtPreview.net < 1);

  const selectedFund = (funds.data ?? []).find((f) => f.id === fundId);
  const summary = check.valid
    ? verifySummaryLine({
        billAmountMinor: check.billAmountMinor ?? 0,
        payer,
        vendorName: wo.vendor.name,
        tenantAmountMinor: check.tenantAmountMinor,
        fundName: selectedFund?.name,
        orgKind,
      })
    : null;

  const verifyMut = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<WorkOrderItem>>(
        `/work-orders/${encodeURIComponent(wo.id)}/verify`,
        {
          payer,
          billAmount: check.billAmountMinor,
          ...(payer === 'FUND' && (check.billAmountMinor ?? 0) > 0 ? { fundId } : {}),
          ...(payer === 'TENANT' && (check.billAmountMinor ?? 0) > 0
            ? { tenantAmount: check.tenantAmountMinor }
            : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(vendorRating !== null
            ? {
                vendorRating,
                ...(vendorRatingNote.trim() ? { vendorRatingNote: vendorRatingNote.trim() } : {}),
              }
            : {}),
          ...(whtActive && withholdingExempt
            ? {
                withholdingExempt: true,
                withholdingExemptReason: withholdingExemptReason.trim(),
              }
            : {}),
        },
      ),
    onSuccess: async () => {
      toast.saved(`Verified ${wo.number}.`);
      await onDone();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  return (
    <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.65rem' }}>
      <strong>Verify work order</strong>

      <Field id={`ver-payer-${wo.id}`} label="Who pays">
        <select
          id={`ver-payer-${wo.id}`}
          className="nx-select"
          value={payer}
          onChange={(e) => setPayer(e.target.value as WorkOrderPayer)}
        >
          {payerOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </Field>

      <Field
        id={`ver-amount-${wo.id}`}
        label="Bill amount (KES)"
        hint={`Approved maximum: ${formatKES(approvedCap)}`}
      >
        <input
          id={`ver-amount-${wo.id}`}
          className="nx-input num"
          type="text"
          inputMode="decimal"
          value={billAmountShillings}
          onChange={(e) => {
            setBillAmountShillings(e.target.value);
            if (tenantAmountShillings === billAmountShillings) {
              setTenantAmountShillings(e.target.value);
            }
          }}
        />
      </Field>

      {payer === 'FUND' ? (
        <Field id={`ver-fund-${wo.id}`} label="Estate fund">
          <select
            id={`ver-fund-${wo.id}`}
            className="nx-select"
            value={fundId}
            onChange={(e) => setFundId(e.target.value)}
          >
            <option value="">Choose a fund…</option>
            {(funds.data ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}

      {payer === 'TENANT' ? (
        <>
          <Field id={`ver-tenant-amt-${wo.id}`} label="Amount to charge the tenant (KES)">
            <input
              id={`ver-tenant-amt-${wo.id}`}
              className="nx-input num"
              type="text"
              inputMode="decimal"
              value={tenantAmountShillings}
              onChange={(e) => setTenantAmountShillings(e.target.value)}
            />
          </Field>
          <p className="ad__muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Only charge a tenant for damage they’re responsible for under their lease.
          </p>
        </>
      ) : null}

      <Field id={`ver-note-${wo.id}`} label="Verification note (optional)">
        <textarea
          id={`ver-note-${wo.id}`}
          className="nx-textarea"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>

      <Field id={`ver-vrate-${wo.id}`} label="Rate vendor (optional, internal only)">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              className={`nx-btn nx-btn--sm${vendorRating === n ? ' nx-btn--primary' : ''}`}
              onClick={() => setVendorRating(vendorRating === n ? null : n)}
            >
              {n}★
            </button>
          ))}
        </div>
      </Field>

      {vendorRating !== null ? (
        <Field id={`ver-vrate-note-${wo.id}`} label="Vendor rating note (optional)">
          <input
            id={`ver-vrate-note-${wo.id}`}
            className="nx-input"
            type="text"
            maxLength={500}
            placeholder="Never shown to the vendor"
            value={vendorRatingNote}
            onChange={(e) => setVendorRatingNote(e.target.value)}
          />
        </Field>
      ) : null}

      {whtActive && whtPreview ? (
        <div
          style={{
            borderTop: '1px solid var(--nx-border, #e2e8f0)',
            paddingTop: '0.6rem',
            display: 'grid',
            gap: '0.5rem',
          }}
        >
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: '0.88rem' }}>
            <span>
              Gross: <strong className="num">{formatKES(whtPreview.gross)}</strong>
            </span>
            <span>
              Withheld (
              {((whtSetting?.rateBps ?? 300) / 100).toFixed(
                (whtSetting?.rateBps ?? 300) % 100 === 0 ? 0 : 2,
              )}
              %):{' '}
              <strong className="num">{formatKES(whtPreview.withheld)}</strong>
            </span>
            <span>
              Net to vendor: <strong className="num">{formatKES(whtPreview.net)}</strong>
            </span>
          </div>
          {!withholdingExempt && !wo.vendor.kraPin ? (
            <p className="ad__muted" style={{ margin: 0, fontSize: '0.84rem' }}>
              This vendor has no KRA PIN on file. Add it on the Vendors page before filing with KRA.
            </p>
          ) : null}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.88rem' }}>
            <input
              type="checkbox"
              checked={withholdingExempt}
              onChange={(e) => setWithholdingExempt(e.target.checked)}
            />
            Exempt from withholding
          </label>
          {withholdingExempt ? (
            <Field id={`ver-wht-exempt-${wo.id}`} label="Exemption reason">
              <input
                id={`ver-wht-exempt-${wo.id}`}
                className="nx-input"
                type="text"
                placeholder="e.g. Materials only — no labour"
                value={withholdingExemptReason}
                onChange={(e) => setWithholdingExemptReason(e.target.value)}
                required
              />
            </Field>
          ) : null}
        </div>
      ) : null}

      {summary ? (
        <p className="ad__sub" style={{ margin: 0 }}>
          {summary}
        </p>
      ) : check.error ? (
        <p className="ad__error" role="alert" style={{ margin: 0 }}>
          {check.error}
        </p>
      ) : null}

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className="nx-btn nx-btn--sm nx-btn--primary"
          disabled={verifyMut.isPending || !check.valid || whtExemptMissingReason || whtNetInvalid}
          onClick={() => verifyMut.mutate()}
        >
          {verifyMut.isPending ? 'Verifying…' : 'Confirm verify'}
        </button>
        <button type="button" className="nx-btn nx-btn--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

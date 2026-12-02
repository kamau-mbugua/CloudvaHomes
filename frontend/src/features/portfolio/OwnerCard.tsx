import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay, isDay, todayInNairobi } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import { UnitStatementSheet } from '../tenants/UnitStatementSheet';
import { OCCUPANCY_KEYS, keys, portfolioErrorMessage } from './api';
import {
  formatQuotaShare,
  parseSharePercent,
  partyNameWithContact,
  quotaBpsToInput,
} from './estate';
import { splitFormError } from './formErrors';
import { optional } from './forms';
import { useDebounced, useForm } from './hooks';
import { personName, unitLabel } from './labels';
import type { Tenancy, Tenant, TenantRef, Unit } from './types';
import { Field } from './ui';

/**
 * Estate / sectional-title unit ownership card on `UnitDetailPage`:
 * shows the current owner, start date and share %, and offers Add owner, Edit share
 * and End ownership (date + confirm step).
 */
export function OwnerCard({ unit }: { unit: Unit }) {
  const canCreate = useCan('tenancies:create');
  const canUpdate = useCan('tenancies:update');
  const canSeeTenants = useCan('tenants:view');
  const canSeeTenancies = useCan('tenancies:view');
  const canSeeInvoices = useCan('invoices:view');
  const canSeeStatement = canSeeTenancies && canSeeInvoices;
  const [dialog, setDialog] = useState<'add' | 'share' | 'end' | 'statement' | null>(null);
  const owner = unit.currentOwner ?? null;
  const arrearsThreshold = unit.property.restrictAmenitiesAfterDays ?? null;

  return (
    <section className="fm__section">
      <div className="pf__sectionhead">
        <h2>Owner</h2>
        {!owner && canCreate ? (
          <button
            type="button"
            className="nx-btn nx-btn--sm nx-btn--primary"
            onClick={() => setDialog('add')}
          >
            Add owner
          </button>
        ) : null}
      </div>

      {owner ? (
        <div className="pf__current">
          <div>
            <strong>
              {canSeeTenants ? (
                <Link className="ad__link" to={`/app/tenants/${owner.tenant.id}`}>
                  {partyNameWithContact(owner.tenant)}
                </Link>
              ) : (
                partyNameWithContact(owner.tenant)
              )}
            </strong>{' '}
            <span className="ad__badge ad__badge--info">Owner</span>
            {unit.arrears?.restricted ? (
              <>
                {' '}
                <span className="ad__badge ad__badge--bad">
                  Over {arrearsThreshold ?? unit.arrears.oldestOverdueDays} days in arrears
                </span>
              </>
            ) : null}
            <span className="ad__sub code">
              {owner.tenant.code} · {owner.tenant.phone}
            </span>
            <span className="ad__sub">
              Since {formatDay(owner.startDate)} · Share: {formatQuotaShare(owner.quotaBps)} · Billing day{' '}
              {owner.billingDay}
            </span>
          </div>
          {canSeeStatement || canUpdate ? (
            <div className="ad__rowactions">
              <div>
                {canSeeStatement ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setDialog('statement')}
                  >
                    Unit statement
                  </button>
                ) : null}
                {canUpdate ? (
                  <>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => setDialog('share')}
                    >
                      Edit share
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => setDialog('end')}
                    >
                      End ownership
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="ad__muted">No unit owner recorded yet.</p>
      )}

      {dialog === 'add' ? <AddOwnerSheet unit={unit} onClose={() => setDialog(null)} /> : null}
      {dialog === 'share' && owner ? (
        <EditOwnerShareSheet unit={unit} owner={owner} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'end' && owner ? (
        <EndOwnershipSheet unit={unit} owner={owner} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'statement' && owner ? (
        <UnitStatementSheet tenancyId={owner.id} onClose={() => setDialog(null)} />
      ) : null}
    </section>
  );
}

const ADD_OWNER_FIELDS = [
  'tenantId',
  'startDate',
  'billingDay',
  'quotaBps',
  'firstName',
  'lastName',
  'companyName',
  'phone',
  'email',
  'idNumber',
] as const;
type AddOwnerField = (typeof ADD_OWNER_FIELDS)[number];

function AddOwnerSheet({ unit, onClose }: { unit: Unit; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canSearchTenants = useCan('tenants:view');
  const canCreateTenant = useCan('tenants:create');
  const today = todayInNairobi();

  const form = useForm<AddOwnerField>({
    tenantId: '',
    startDate: today,
    billingDay: '1',
    quotaBps: '',
    firstName: '',
    lastName: '',
    companyName: '',
    phone: '',
    email: '',
    idNumber: '',
  });
  const { values, errors, set } = form;
  const [mode, setMode] = useState<'existing' | 'new'>(
    canSearchTenants || !canCreateTenant ? 'existing' : 'new',
  );
  const [picked, setPicked] = useState<TenantRef | null>(null);
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim());

  const tenants = useQuery({
    queryKey: [...keys.tenants, 'owner-search', term],
    queryFn: () => api.get<PageEnvelope<Tenant>>('/tenants', { q: term, pageSize: 8 }),
    enabled: mode === 'existing' && canSearchTenants,
  });

  const add = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DataEnvelope<Tenancy>>(`/units/${unit.id}/owners`, body),
    onSuccess: async (res) => {
      const t = res.data;
      toast.saved(
        t
          ? `${personName(t.tenant)} added as owner of ${unitLabel(t.unit)}.`
          : `Owner added to unit ${unit.number}.`,
      );
      await Promise.all(
        OCCUPANCY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: ADD_OWNER_FIELDS,
        prefix: 'tenant.',
        conflicts: { PHONE_TAKEN: 'phone', ID_NUMBER_TAKEN: 'idNumber' },
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<AddOwnerField, string>> = {};
    const share = parseSharePercent(values.quotaBps);
    const billingDay = Number(values.billingDay);

    if (mode === 'existing' && !picked) found.tenantId = 'Find and choose the owner.';
    if (mode === 'new') {
      if (!values.firstName.trim()) found.firstName = 'Required.';
      if (!values.lastName.trim()) found.lastName = 'Required.';
      if (!values.phone.trim()) found.phone = 'Required — it is how they will pay and sign in.';
    }
    if (!isDay(values.startDate)) found.startDate = 'Choose the ownership start date.';
    if (!/^\d+$/.test(values.billingDay) || billingDay < 1 || billingDay > 28) {
      found.billingDay = 'A day from 1 to 28.';
    }
    if (!share.ok) found.quotaBps = share.error;

    form.setErrors(found);
    form.setGeneral(null);
    if (Object.keys(found).length > 0 || !share.ok) return;

    const body: Record<string, unknown> = {
      startDate: values.startDate,
      billingDay,
    };
    if (share.quotaBps !== null) body.quotaBps = share.quotaBps;
    if (mode === 'existing' && picked) {
      body.tenantId = picked.id;
    } else {
      body.tenant = {
        firstName: values.firstName.trim(),
        lastName: values.lastName.trim(),
        companyName: optional(values.companyName),
        phone: values.phone.trim(),
        email: optional(values.email),
        idNumber: optional(values.idNumber),
      };
    }
    add.mutate(body);
  };

  const tenantRows = tenants.data?.data ?? [];
  const canChooseMode = canSearchTenants && canCreateTenant;

  return (
    <Sheet
      title={`Add owner · Unit ${unit.number}`}
      wide
      busy={add.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={add.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="add-owner-form"
            className="nx-btn nx-btn--primary"
            disabled={add.isPending}
          >
            {add.isPending ? 'Saving…' : 'Add owner'}
          </button>
        </>
      }
    >
      <form id="add-owner-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="pf__sectionhead">
          <span className="fld__label">Owner</span>
          {canChooseMode ? (
            <div className="pf__tabs" role="tablist" aria-label="Owner">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'existing'}
                className="pf__tab"
                onClick={() => setMode('existing')}
              >
                Existing person
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'new'}
                className="pf__tab"
                onClick={() => setMode('new')}
              >
                New person
              </button>
            </div>
          ) : null}
        </div>

        {mode === 'existing' ? (
          canSearchTenants ? (
            <div className={`fld ${errors.tenantId ? 'is-bad' : ''}`}>
              <input
                id="ow-tenant-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, phone or code"
                aria-label="Search people"
                autoComplete="off"
              />
              {tenants.isError ? (
                <span className="fld__err">{portfolioErrorMessage(tenants.error)}</span>
              ) : null}
              <div className="pf__results" role="listbox" aria-label="People">
                {tenantRows.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="option"
                    aria-selected={picked?.id === t.id}
                    className={`pf__result ${picked?.id === t.id ? 'is-on' : ''}`}
                    onClick={() => setPicked(t)}
                  >
                    <strong>{partyNameWithContact(t)}</strong>
                    <span className="code">
                      {t.code} · {t.phone}
                    </span>
                  </button>
                ))}
                {tenants.isSuccess && tenantRows.length === 0 ? (
                  <span className="hint">
                    No match{canCreateTenant ? ' — use “New person” to register them.' : '.'}
                  </span>
                ) : null}
              </div>
              {errors.tenantId ? <span className="fld__err">{errors.tenantId}</span> : null}
            </div>
          ) : (
            <p className="ad__muted">
              Your role cannot look up or register people, so it cannot add an owner.
            </p>
          )
        ) : (
          <div className="fm__grid sheet-grid">
            <Field id="ow-firstName" label="First name" error={errors.firstName}>
              <input
                id="ow-firstName"
                value={values.firstName}
                onChange={(e) => set('firstName', e.target.value)}
                autoComplete="off"
                aria-invalid={Boolean(errors.firstName)}
              />
            </Field>
            <Field id="ow-lastName" label="Last name" error={errors.lastName}>
              <input
                id="ow-lastName"
                value={values.lastName}
                onChange={(e) => set('lastName', e.target.value)}
                autoComplete="off"
                aria-invalid={Boolean(errors.lastName)}
              />
            </Field>
            <Field
              id="ow-companyName"
              label="Company"
              error={errors.companyName}
              optional
              hint="If a company or trust owns the unit."
            >
              <input
                id="ow-companyName"
                value={values.companyName}
                onChange={(e) => set('companyName', e.target.value)}
                autoComplete="off"
                aria-invalid={Boolean(errors.companyName)}
              />
            </Field>
            <Field id="ow-phone" label="Phone" error={errors.phone}>
              <input
                id="ow-phone"
                type="tel"
                inputMode="tel"
                placeholder="0712 345 678"
                value={values.phone}
                onChange={(e) => set('phone', e.target.value)}
                autoComplete="off"
                aria-invalid={Boolean(errors.phone)}
              />
            </Field>
            <Field id="ow-email" label="Email" error={errors.email} optional>
              <input
                id="ow-email"
                type="email"
                value={values.email}
                onChange={(e) => set('email', e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field id="ow-idNumber" label="ID number" error={errors.idNumber} optional>
              <input
                id="ow-idNumber"
                value={values.idNumber}
                onChange={(e) => set('idNumber', e.target.value)}
                autoComplete="off"
              />
            </Field>
          </div>
        )}

        <div className="fm__grid sheet-grid">
          <Field id="ow-startDate" label="Start date" error={errors.startDate}>
            <input
              id="ow-startDate"
              type="date"
              value={values.startDate}
              onChange={(e) => set('startDate', e.target.value)}
              aria-invalid={Boolean(errors.startDate)}
            />
          </Field>
          <Field
            id="ow-billingDay"
            label="Billing day"
            error={errors.billingDay}
            hint="Owner charges fall due on this day each month (1–28)."
          >
            <input
              id="ow-billingDay"
              inputMode="numeric"
              value={values.billingDay}
              onChange={(e) => set('billingDay', e.target.value)}
              autoComplete="off"
              aria-invalid={Boolean(errors.billingDay)}
            />
          </Field>
          <Field
            id="ow-quotaBps"
            label="Share %"
            optional
            error={errors.quotaBps}
            hint="Percentage of the estate (up to 100%), e.g. 2.5."
          >
            <input
              id="ow-quotaBps"
              inputMode="decimal"
              placeholder="e.g. 2.5"
              value={values.quotaBps}
              onChange={(e) => set('quotaBps', e.target.value)}
              autoComplete="off"
              aria-invalid={Boolean(errors.quotaBps)}
            />
          </Field>
        </div>

        {form.general ? <p className="nx-sheet__error" role="alert">{form.general}</p> : null}
      </form>
    </Sheet>
  );
}

function EditOwnerShareSheet({
  unit,
  owner,
  onClose,
}: {
  unit: Unit;
  owner: NonNullable<Unit['currentOwner']>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [shareInput, setShareInput] = useState(quotaBpsToInput(owner.quotaBps));
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (quotaBps: number | null) =>
      api.patch<DataEnvelope<Tenancy>>(`/tenancies/${owner.id}`, { quotaBps }),
    onSuccess: async () => {
      toast.saved(`Share updated for unit ${unit.number}.`);
      await Promise.all(
        OCCUPANCY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      onClose();
    },
    onError: (err) => setError(portfolioErrorMessage(err)),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseSharePercent(shareInput);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    save.mutate(parsed.quotaBps);
  };

  return (
    <Sheet
      title={`Edit share · Unit ${unit.number}`}
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="edit-share-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Save share'}
          </button>
        </>
      }
    >
      <form id="edit-share-form" className="sheet-form" onSubmit={submit} noValidate>
        <Field
          id="ow-edit-share"
          label="Share %"
          optional
          error={error ?? undefined}
          hint={`Owner: ${personName(owner.tenant)}. Leave blank to clear the share.`}
        >
          <input
            id="ow-edit-share"
            inputMode="decimal"
            placeholder="e.g. 2.5"
            value={shareInput}
            onChange={(e) => setShareInput(e.target.value)}
            autoComplete="off"
            aria-invalid={Boolean(error)}
          />
        </Field>
      </form>
    </Sheet>
  );
}

function EndOwnershipSheet({
  unit,
  owner,
  onClose,
}: {
  unit: Unit;
  owner: NonNullable<Unit['currentOwner']>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [endDate, setEndDate] = useState(todayInNairobi());
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const end = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<Tenancy>>(`/tenancies/${owner.id}/end-ownership`, { endDate }),
    onSuccess: async () => {
      toast.saved(`${personName(owner.tenant)}’s ownership of unit ${unit.number} ended.`);
      await Promise.all(
        OCCUPANCY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      onClose();
    },
    onError: (err) => setError(portfolioErrorMessage(err)),
  });

  const next = (event: FormEvent) => {
    event.preventDefault();
    if (!isDay(endDate) || endDate < owner.startDate) {
      setError(`Choose a date on or after ${formatDay(owner.startDate)}.`);
      return;
    }
    setError(null);
    setConfirming(true);
  };

  return (
    <Sheet
      title={confirming ? 'Confirm ending ownership' : `End ownership · Unit ${unit.number}`}
      busy={end.isPending}
      onClose={onClose}
      footer={
        confirming ? (
          <>
            <button
              type="button"
              className="nx-btn"
              onClick={() => setConfirming(false)}
              disabled={end.isPending}
            >
              Back
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--danger"
              onClick={() => end.mutate()}
              disabled={end.isPending}
            >
              {end.isPending ? 'Ending…' : 'End ownership'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="nx-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" form="end-ownership-form" className="nx-btn nx-btn--primary">
              Continue
            </button>
          </>
        )
      }
    >
      {confirming ? (
        <div className="sheet-form">
          <p>
            End <strong>{personName(owner.tenant)}</strong>’s ownership of unit{' '}
            <strong>{unit.number}</strong> on <strong>{formatDay(endDate)}</strong>?
          </p>
          <p className="ad__muted">
            Unpaid invoices stay on {personName(owner.tenant)}’s account, and a new owner can be
            added from the next day.
          </p>
          {error ? <p className="nx-sheet__error" role="alert">{error}</p> : null}
        </div>
      ) : (
        <form id="end-ownership-form" className="sheet-form" onSubmit={next} noValidate>
          <Field
            id="ow-end-date"
            label="End date"
            error={error ?? undefined}
            hint={`Must be on or after ${formatDay(owner.startDate)}.`}
          >
            <input
              id="ow-end-date"
              type="date"
              min={owner.startDate}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              aria-invalid={Boolean(error)}
            />
          </Field>
        </form>
      )}
    </Sheet>
  );
}

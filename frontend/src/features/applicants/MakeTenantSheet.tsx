import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { isDay, todayInNairobi } from '../../lib/dates';
import { formatKES, minorToInput, parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import { AFTER_INVOICE_KEYS, useMoveInCharges } from '../billing/api';
import { MoveInChargeList } from '../billing/MoveInCharges';
import { activeMoveInCharges } from '../billing/rules';
import { OCCUPANCY_KEYS, portfolioErrorMessage } from '../portfolio/api';
import { splitFormError } from '../portfolio/formErrors';
import { optional } from '../portfolio/forms';
import { useForm } from '../portfolio/hooks';
import { defaultBillingDay, personName, unitLabel } from '../portfolio/labels';
import type { Tenancy } from '../portfolio/types';
import { Field } from '../portfolio/ui';
import { vacancyKeys } from '../vacancies/api';
import { applicantErrorMessage, applicantKeys } from './api';
import { makeTenantDefaults } from './rules';
import type { ApplicantDetail } from './types';

const FIELDS = ['startDate', 'rentAmount', 'billingDay', 'depositHeld', 'leaseEndDate'] as const;
type MakeTenantField = (typeof FIELDS)[number];

export function MakeTenantSheet({
  applicant,
  onConverted,
  onClose,
}: {
  applicant: ApplicantDetail;
  onConverted?: (tenancy: Tenancy) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canInvoice = useCan('invoices:create');
  const canSeeCharges = useCan('charges:view');

  const today = todayInNairobi();
  const defaults = makeTenantDefaults({
    today,
    availableFrom: applicant.vacancy.availableFrom,
    rentAmount: applicant.vacancy.rentAmount,
  });

  const [issueInvoice, setIssueInvoice] = useState(defaults.issueMoveInInvoice);
  const [billingTouched, setBillingTouched] = useState(false);

  const form = useForm<MakeTenantField>({
    startDate: defaults.startDate,
    rentAmount: minorToInput(defaults.rentAmount),
    billingDay: String(defaults.billingDay),
    depositHeld: '',
    leaseEndDate: '',
  });
  const { values, errors, set } = form;

  const moveInCharges = useMoveInCharges(applicant.property.id, canInvoice && canSeeCharges);
  const activeCharges = activeMoveInCharges(moveInCharges.data ?? []);
  const offerInvoice = canInvoice && canSeeCharges && activeCharges.length > 0;
  const rentPreview = parseAmount(values.rentAmount);

  const chooseStart = (startDate: string) => {
    set('startDate', startDate);
    if (!billingTouched) {
      const day = defaultBillingDay(startDate);
      if (day) set('billingDay', String(day));
    }
  };

  const convertMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<DataEnvelope<Tenancy>>(`/applicants/${applicant.id}/convert`, body),
    onSuccess: async (res) => {
      const t = res.data;
      const billed = offerInvoice && issueInvoice ? ' A move-in invoice was issued.' : '';
      toast.saved(
        t
          ? `${personName(t.tenant)} moved into ${unitLabel(t.unit)}.${billed}`
          : `Converted applicant to tenant.${billed}`,
      );
      await Promise.all(
        [
          ...OCCUPANCY_KEYS,
          ...AFTER_INVOICE_KEYS,
          applicantKeys.all,
          applicantKeys.detail(applicant.id),
          vacancyKeys.all,
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      if (t && onConverted) onConverted(t);
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: FIELDS,
        describe: (err) => applicantErrorMessage(err) || portfolioErrorMessage(err),
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<MakeTenantField, string>> = {};
    const rent = parseAmount(values.rentAmount);
    const deposit = values.depositHeld.trim() ? parseAmount(values.depositHeld) : null;
    const billingDay = Number(values.billingDay);

    if (!isDay(values.startDate)) found.startDate = 'Choose the move-in date.';
    if (!rent.ok) found.rentAmount = rent.error;
    if (!/^\d+$/.test(values.billingDay) || billingDay < 1 || billingDay > 28) {
      found.billingDay = 'Enter a day between 1 and 28.';
    }
    if (deposit && !deposit.ok) {
      found.depositHeld = deposit.error;
    }
    if (values.leaseEndDate.trim()) {
      if (!isDay(values.leaseEndDate)) found.leaseEndDate = 'Choose a valid lease end date.';
      else if (isDay(values.startDate) && values.leaseEndDate <= values.startDate) {
        found.leaseEndDate = 'The lease must end after the move-in date.';
      }
    }

    form.setErrors(found);
    form.setGeneral(null);
    if (Object.keys(found).length > 0 || !rent.ok) {
      return;
    }

    const leaseEndDate = optional(values.leaseEndDate);
    const body: Record<string, unknown> = {
      startDate: values.startDate,
      rentAmount: rent.minor,
      billingDay,
    };
    if (deposit?.ok) body.depositHeld = deposit.minor;
    if (leaseEndDate) body.leaseEndDate = leaseEndDate;
    if (!canInvoice) body.issueMoveInInvoice = false;
    else if (offerInvoice) body.issueMoveInInvoice = issueInvoice;

    convertMutation.mutate(body);
  };

  const fullName =
    applicant.firstName && applicant.lastName
      ? `${applicant.firstName} ${applicant.lastName}`
      : applicant.name;

  return (
    <Sheet
      label={`Unit ${applicant.unit.number} · ${applicant.property.name}`}
      title="Make tenant"
      wide
      busy={convertMutation.isPending}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            disabled={convertMutation.isPending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="make-tenant-form"
            className="nx-btn nx-btn--primary"
            disabled={convertMutation.isPending}
          >
            {convertMutation.isPending ? 'Creating tenancy…' : 'Create tenancy'}
          </button>
        </>
      }
    >
      <form id="make-tenant-form" onSubmit={submit} className="nx-sheet__body fm__grid" noValidate>
        {form.general ? (
          <p className="ad__error fm__wide" role="alert">
            {form.general}
          </p>
        ) : null}

        <div
          className="fm__wide"
          style={{
            padding: '0.75rem',
            borderRadius: '0.5rem',
            border: '1px solid var(--border)',
            background: 'var(--secondary)',
            fontSize: '0.9rem',
          }}
        >
          <div>
            <strong>{fullName}</strong> · <span className="code">{applicant.phone}</span>
            {applicant.email ? ` · ${applicant.email}` : ''}
          </div>
          <div className="ad__muted" style={{ fontSize: '0.82rem', marginTop: '0.2rem' }}>
            Advertised rent: {formatKES(applicant.vacancy.rentAmount)} · Available from{' '}
            {applicant.vacancy.availableFrom}
          </div>
        </div>

        <Field id="mt-start" label="Move-in date" error={errors.startDate}>
          <input
            id="mt-start"
            className="au__input"
            type="date"
            value={values.startDate}
            onChange={(e) => chooseStart(e.target.value)}
          />
        </Field>

        <Field id="mt-rent" label="Monthly rent (KES)" error={errors.rentAmount}>
          <input
            id="mt-rent"
            className="au__input"
            inputMode="decimal"
            value={values.rentAmount}
            onChange={(e) => set('rentAmount', e.target.value)}
          />
        </Field>

        <Field id="mt-day" label="Billing day (1–28)" error={errors.billingDay}>
          <input
            id="mt-day"
            className="au__input"
            type="number"
            min={1}
            max={28}
            value={values.billingDay}
            onChange={(e) => {
              setBillingTouched(true);
              set('billingDay', e.target.value);
            }}
          />
        </Field>

        <Field
          id="mt-deposit"
          label="Opening deposit already held (KES)"
          optional
          error={errors.depositHeld}
        >
          <input
            id="mt-deposit"
            className="au__input"
            inputMode="decimal"
            placeholder="0"
            value={values.depositHeld}
            onChange={(e) => set('depositHeld', e.target.value)}
          />
        </Field>

        <Field id="mt-lease-end" label="Lease end date" optional error={errors.leaseEndDate}>
          <input
            id="mt-lease-end"
            className="au__input"
            type="date"
            value={values.leaseEndDate}
            onChange={(e) => set('leaseEndDate', e.target.value)}
          />
        </Field>

        {offerInvoice ? (
          <div className="fm__wide" style={{ display: 'grid', gap: '0.5rem' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={issueInvoice}
                onChange={(e) => setIssueInvoice(e.target.checked)}
              />
              <span>Issue move-in invoice</span>
            </label>
            {issueInvoice ? (
              <MoveInChargeList
                charges={activeCharges}
                rentMinor={rentPreview.ok ? rentPreview.minor : null}
              />
            ) : null}
          </div>
        ) : null}
      </form>
    </Sheet>
  );
}

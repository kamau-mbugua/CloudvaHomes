import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { csvFilename, saveBlob } from '../../lib/files';
import { formatKES, minorToInput, parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { keys as billingKeys } from '../billing/api';
import { reportKeys } from '../expenses/api';
import { keys, portfolioErrorMessage, useCatalogue, usePropertyFunds } from './api';
import { LeviesSection } from './LeviesSection';
import {
  APPORTION_BASIS_OPTIONS,
  CHARGE_BILL_TO_OPTIONS,
  CHARGE_FREQUENCY_OPTIONS,
  ESTATE_FUND_KIND_OPTIONS,
  apportionBasisLabel,
  budgetPeriodLabel,
  buildBudgetPreviewDisplay,
  formatFundBalance,
  fundKindLabel,
  parseSignedAmount,
} from './estate';
import type { ApportionBasis, BudgetPreviewInputRow, ChargeBillTo, FundKind } from './estate';
import { splitFormError } from './formErrors';
import { useForm } from './hooks';
import { RECORD_STATUS } from './labels';
import type { Fund, FundBudget, FundStatement } from './types';
import { Badge, Field } from './ui';

interface BudgetPreviewResponse {
  fundId: string;
  basis: ApportionBasis;
  everyMonths: 1 | 3;
  yearlyAmount: number;
  periodTotal: number;
  fromPeriod: string | null;
  rows: BudgetPreviewInputRow[];
}

export function FundsTab({
  propertyId,
  initialFundId,
}: {
  propertyId: string;
  initialFundId?: string;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canView = useCan('charges:view');
  const canManage = useCan('charges:update');
  const funds = usePropertyFunds(propertyId, { enabled: canView });
  const currentYear = Number(todayInNairobi().slice(0, 4));
  const nextYear = currentYear + 1;

  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Fund | null>(null);
  const [budgetTarget, setBudgetTarget] = useState<{ fund: Fund; year: number } | null>(null);
  const [adjusting, setAdjusting] = useState<Fund | null>(null);
  const [statementFund, setStatementFund] = useState<Fund | null>(null);

  const rows = funds.data ?? [];

  useEffect(() => {
    if (!initialFundId || !funds.data) return;
    document.getElementById(`fund-${initialFundId}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [initialFundId, funds.data]);

  const archive = useMutation({
    mutationFn: (fund: Fund) =>
      api.patch<DataEnvelope<Fund>>(`/funds/${fund.id}`, { archive: true }),
    onSuccess: async (_res, fund) => {
      toast.saved(`${fund.name} was archived.`);
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      await queryClient.invalidateQueries({ queryKey: reportKeys });
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  if (!canView) {
    return (
      <section className="fm__section">
        <EmptyState
          title="Funds require charge access"
          detail="Your role cannot view property charges and estate funds."
        />
      </section>
    );
  }

  return (
    <section className="fm__section">
      <div className="pf__sectionhead">
        <div>
          <h2>Funds</h2>
          <p className="ad__muted">
            Shared operating, sinking and reserve pools funded by owner contributions.
          </p>
        </div>
        {canManage ? (
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={() => setCreating(true)}
          >
            New fund
          </button>
        ) : null}
      </div>

      {funds.isError ? (
        <p className="ad__error" role="alert">
          {portfolioErrorMessage(funds.error)}
        </p>
      ) : funds.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No funds yet"
          detail="Create an operating, sinking or reserve fund, set a yearly budget and split it across units."
          action={
            canManage ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                onClick={() => setCreating(true)}
              >
                New fund
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="ag__cards">
          {rows.map((fund) => {
            const bal = formatFundBalance(fund.balance);
            const thisYearBudget = fund.budgets.find((b) => b.year === currentYear);
            const nextYearBudget = fund.budgets.find((b) => b.year === nextYear);
            const active = fund.status === 'ACTIVE';

            return (
              <article key={fund.id} className="ag__card" id={`fund-${fund.id}`}>
                <div className="pf__sectionhead">
                  <div>
                    <h3>
                      {fund.name}{' '}
                      <span className="ad__badge ad__badge--info">{fundKindLabel(fund.kind)}</span>{' '}
                      {!active ? <Badge table={RECORD_STATUS} value={fund.status} /> : null}
                    </h3>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <span className="ad__stat__label">Balance</span>
                    <div className={`ad__stat__value ${bal.className}`}>{bal.text}</div>
                  </div>
                </div>

                <BudgetSummaryRow
                  year={currentYear}
                  label="This year"
                  budget={thisYearBudget}
                  canManage={canManage && active}
                  onSet={() => setBudgetTarget({ fund, year: currentYear })}
                />
                <BudgetSummaryRow
                  year={nextYear}
                  label="Next year"
                  budget={nextYearBudget}
                  canManage={canManage && active}
                  onSet={() => setBudgetTarget({ fund, year: nextYear })}
                />

                <div className="ag__cardactions">
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={() => setStatementFund(fund)}
                  >
                    Statement
                  </button>
                  {canManage && active ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() => setAdjusting(fund)}
                      >
                        Adjust balance
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() => setRenaming(fund)}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm nx-btn--danger"
                        disabled={archive.isPending && archive.variables?.id === fund.id}
                        onClick={() => archive.mutate(fund)}
                      >
                        Archive
                      </button>
                    </>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {creating ? (
        <NewFundSheet propertyId={propertyId} onClose={() => setCreating(false)} />
      ) : null}
      {renaming ? <RenameFundSheet fund={renaming} onClose={() => setRenaming(null)} /> : null}
      {budgetTarget ? (
        <SetBudgetSheet
          fund={budgetTarget.fund}
          year={budgetTarget.year}
          existing={budgetTarget.fund.budgets.find((b) => b.year === budgetTarget.year)}
          onClose={() => setBudgetTarget(null)}
        />
      ) : null}
      {adjusting ? (
        <AdjustBalanceSheet fund={adjusting} onClose={() => setAdjusting(null)} />
      ) : null}
      {statementFund ? (
        <FundStatementSheet fund={statementFund} onClose={() => setStatementFund(null)} />
      ) : null}

      <LeviesSection propertyId={propertyId} />
    </section>
  );
}

function BudgetSummaryRow({
  year,
  label,
  budget,
  canManage,
  onSet,
}: {
  year: number;
  label: string;
  budget?: FundBudget;
  canManage: boolean;
  onSet: () => void;
}) {
  return (
    <div className="py__picked">
      <div>
        <strong>
          {year} budget ({label})
        </strong>
        <div className="ad__sub">
          {budget
            ? `${formatKES(budget.amount)} / yr · ${apportionBasisLabel(budget.basis)} · ${budgetPeriodLabel(budget.everyMonths)}`
            : 'Not set yet'}
        </div>
      </div>
      {canManage ? (
        <button type="button" className="nx-btn nx-btn--sm" onClick={onSet}>
          {budget ? 'Edit budget' : 'Set budget'}
        </button>
      ) : null}
    </div>
  );
}

const FUND_CREATE_FIELDS = ['name', 'kind', 'propertyId'] as const;
type FundCreateField = (typeof FUND_CREATE_FIELDS)[number];

function NewFundSheet({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<FundCreateField>({
    propertyId,
    name: '',
    kind: 'OPERATING',
  });
  const { values, errors, set } = form;

  const create = useMutation({
    mutationFn: (body: { propertyId: string; name: string; kind: FundKind }) =>
      api.post<DataEnvelope<Fund>>('/funds', body),
    onSuccess: async () => {
      toast.saved(`${values.name.trim()} was created.`);
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: FUND_CREATE_FIELDS,
        conflicts: { NAME_TAKEN: 'name' },
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = values.name.trim();
    if (name.length < 2 || name.length > 60) {
      form.setErrors({ name: 'Enter a fund name between 2 and 60 characters.' });
      return;
    }
    form.setErrors({});
    form.setGeneral(null);
    create.mutate({ propertyId, name, kind: values.kind as FundKind });
  };

  return (
    <Sheet
      title="New fund"
      busy={create.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={create.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="new-fund-form"
            className="nx-btn nx-btn--primary"
            disabled={create.isPending}
          >
            {create.isPending ? 'Creating…' : 'Create fund'}
          </button>
        </>
      }
    >
      <form id="new-fund-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field id="fd-name" label="Fund name" error={errors.name}>
            <input
              id="fd-name"
              value={values.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="e.g. Operating Fund"
              maxLength={60}
              autoComplete="off"
              aria-invalid={Boolean(errors.name)}
            />
          </Field>
          <Field id="fd-kind" label="Kind" error={errors.kind}>
            <select
              id="fd-kind"
              value={values.kind}
              onChange={(e) => set('kind', e.target.value)}
            >
              {ESTATE_FUND_KIND_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {form.general ? (
          <p className="nx-sheet__error" role="alert">
            {form.general}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

function RenameFundSheet({ fund, onClose }: { fund: Fund; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<'name'>({ name: fund.name });
  const { values, errors, set } = form;

  const save = useMutation({
    mutationFn: (name: string) => api.patch<DataEnvelope<Fund>>(`/funds/${fund.id}`, { name }),
    onSuccess: async () => {
      toast.saved('Fund name was updated.');
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: ['name'] as const,
        conflicts: { NAME_TAKEN: 'name' },
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = values.name.trim();
    if (name.length < 2 || name.length > 60) {
      form.setErrors({ name: 'Enter a fund name between 2 and 60 characters.' });
      return;
    }
    form.setErrors({});
    form.setGeneral(null);
    save.mutate(name);
  };

  return (
    <Sheet
      title={`Rename ${fund.name}`}
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="rename-fund-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form id="rename-fund-form" className="sheet-form" onSubmit={submit} noValidate>
        <Field id="fd-rename" label="Fund name" error={errors.name}>
          <input
            id="fd-rename"
            value={values.name}
            onChange={(e) => set('name', e.target.value)}
            maxLength={60}
            autoComplete="off"
            aria-invalid={Boolean(errors.name)}
          />
        </Field>
        {form.general ? (
          <p className="nx-sheet__error" role="alert">
            {form.general}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

const BUDGET_FIELDS = ['amount', 'basis', 'everyMonths', 'unitTypeAmounts', 'billTo', 'chargeName'] as const;
type BudgetField = (typeof BUDGET_FIELDS)[number];

function SetBudgetSheet({
  fund,
  year,
  existing,
  onClose,
}: {
  fund: Fund;
  year: number;
  existing?: FundBudget;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const unitTypes = useCatalogue('unit-types');
  const form = useForm<BudgetField>({
    amount: existing && existing.basis !== 'UNIT_TYPE' ? minorToInput(existing.amount) : '',
    basis: existing?.basis ?? 'QUOTA',
    everyMonths: String(existing?.everyMonths ?? 1),
    unitTypeAmounts: '',
    billTo: 'OWNER',
    chargeName: '',
  });
  const { values, errors, set } = form;
  const basis = values.basis as ApportionBasis;
  const everyMonths = (Number(values.everyMonths) === 3 ? 3 : 1) as 1 | 3;

  const [typeInputs, setTypeInputs] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    if (existing?.unitTypeAmounts) {
      for (const [k, v] of Object.entries(existing.unitTypeAmounts)) {
        initial[k] = minorToInput(v);
      }
    }
    return initial;
  });
  const [previewData, setPreviewData] = useState<BudgetPreviewResponse | null>(null);

  const buildPayload = ():
    | { ok: true; body: Record<string, unknown> }
    | { ok: false; fieldErrors: Partial<Record<BudgetField, string>> } => {
    const fieldErrors: Partial<Record<BudgetField, string>> = {};
    const body: Record<string, unknown> = {
      basis,
      everyMonths,
      billTo: values.billTo as ChargeBillTo,
    };
    if (values.chargeName.trim()) {
      body.chargeName = values.chargeName.trim();
    }

    if (basis === 'UNIT_TYPE') {
      const map: Record<string, number> = {};
      for (const [typeId, raw] of Object.entries(typeInputs)) {
        if (!raw.trim()) continue;
        const parsed = parseAmount(raw);
        if (!parsed.ok || parsed.minor <= 0) {
          fieldErrors.unitTypeAmounts = 'Enter a positive amount for each unit type.';
          break;
        }
        map[typeId] = parsed.minor;
      }
      if (!fieldErrors.unitTypeAmounts && Object.keys(map).length === 0) {
        fieldErrors.unitTypeAmounts = 'Enter a per-period amount for each unit type.';
      }
      body.unitTypeAmounts = map;
    } else {
      const parsed = parseAmount(values.amount);
      if (!parsed.ok) fieldErrors.amount = parsed.error;
      else if (parsed.minor <= 0) fieldErrors.amount = 'Budget amount must be greater than zero.';
      else body.amount = parsed.minor;
    }

    if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
    return { ok: true, body };
  };

  const preview = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api
        .post<DataEnvelope<BudgetPreviewResponse>>(`/funds/${fund.id}/budgets/preview`, {
          ...body,
          year,
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      setPreviewData(data);
      form.setGeneral(null);
    },
    onError: (error) => {
      setPreviewData(null);
      const { fieldErrors, general } = splitFormError(error, {
        fields: BUDGET_FIELDS,
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.put<DataEnvelope<unknown>>(`/funds/${fund.id}/budgets/${year}`, body),
    onSuccess: async () => {
      toast.saved(`${year} budget for ${fund.name} was saved.`);
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      await queryClient.invalidateQueries({ queryKey: billingKeys.chargeTypes });
      await queryClient.invalidateQueries({ queryKey: reportKeys });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: BUDGET_FIELDS,
        conflicts: { NAME_TAKEN: 'chargeName' },
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const onPreview = () => {
    const built = buildPayload();
    if (!built.ok) {
      form.setErrors(built.fieldErrors);
      return;
    }
    form.setErrors({});
    form.setGeneral(null);
    preview.mutate(built.body);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const built = buildPayload();
    if (!built.ok) {
      form.setErrors(built.fieldErrors);
      return;
    }
    form.setErrors({});
    form.setGeneral(null);
    save.mutate(built.body);
  };

  const formattedPreview = previewData ? buildBudgetPreviewDisplay(previewData) : null;
  const busy = preview.isPending || save.isPending;

  return (
    <Sheet
      title={`${existing ? 'Edit' : 'Set'} ${year} budget — ${fund.name}`}
      wide
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="nx-btn" onClick={onPreview} disabled={busy}>
            {preview.isPending ? 'Calculating…' : 'Preview split'}
          </button>
          <button
            type="submit"
            form="set-budget-form"
            className="nx-btn nx-btn--primary"
            disabled={busy}
          >
            {save.isPending ? 'Saving…' : 'Save budget'}
          </button>
        </>
      }
    >
      <form id="set-budget-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field id="bg-basis" label="Split between units by" error={errors.basis}>
            <select
              id="bg-basis"
              value={values.basis}
              onChange={(e) => {
                set('basis', e.target.value);
                setPreviewData(null);
              }}
            >
              {APPORTION_BASIS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>

          <Field id="bg-freq" label="Billing frequency" error={errors.everyMonths}>
            <select
              id="bg-freq"
              value={values.everyMonths}
              onChange={(e) => {
                set('everyMonths', e.target.value);
                setPreviewData(null);
              }}
            >
              {CHARGE_FREQUENCY_OPTIONS.map((o) => (
                <option key={o.value} value={String(o.value)}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>

          {basis !== 'UNIT_TYPE' ? (
            <Field
              id="bg-amount"
              label={`Total ${year} budget (KES)`}
              error={errors.amount}
              hint="Yearly total; split across periods and active units."
            >
              <input
                id="bg-amount"
                className="num"
                value={values.amount}
                inputMode="decimal"
                placeholder="e.g. 1,200,000"
                autoComplete="off"
                onChange={(e) => {
                  set('amount', e.target.value);
                  setPreviewData(null);
                }}
                aria-invalid={Boolean(errors.amount)}
              />
            </Field>
          ) : (
            <div className={`fld fm__wide ${errors.unitTypeAmounts ? 'is-bad' : ''}`}>
              <span className="fld__label">
                Amount per unit per {everyMonths === 3 ? 'quarter' : 'month'} (KES)
              </span>
              {(unitTypes.data ?? []).length === 0 ? (
                <span className="hint">Add unit types under Unit setup first.</span>
              ) : (
                <div className="fm__grid">
                  {(unitTypes.data ?? []).map((ut) => (
                    <Field key={ut.id} id={`bg-ut-${ut.id}`} label={ut.name}>
                      <input
                        id={`bg-ut-${ut.id}`}
                        className="num"
                        inputMode="decimal"
                        value={typeInputs[ut.id] ?? ''}
                        placeholder="e.g. 5,000"
                        onChange={(e) => {
                          setTypeInputs((prev) => ({ ...prev, [ut.id]: e.target.value }));
                          setPreviewData(null);
                        }}
                      />
                    </Field>
                  ))}
                </div>
              )}
              {errors.unitTypeAmounts ? (
                <span className="fld__err">{errors.unitTypeAmounts}</span>
              ) : null}
            </div>
          )}

          <Field id="bg-billto" label="Who pays" error={errors.billTo}>
            <select
              id="bg-billto"
              value={values.billTo}
              onChange={(e) => set('billTo', e.target.value)}
            >
              {CHARGE_BILL_TO_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        {formattedPreview ? (
          <div className="ad__tablewrap" style={{ marginTop: 12 }}>
            <div className="py__picked" style={{ marginBottom: 8 }}>
              <span>
                <strong>{formattedPreview.frequencyLabel} total:</strong>{' '}
                <span className="num">{formattedPreview.periodTotalText}</span> (
                {formattedPreview.yearlyAmountText} / year)
              </span>
              {previewData?.fromPeriod ? (
                <span className="ad__muted">Takes effect from {previewData.fromPeriod}</span>
              ) : null}
            </div>
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>Share</th>
                  <th className="num">Amount per period</th>
                </tr>
              </thead>
              <tbody>
                {formattedPreview.rows.map((r) => (
                  <tr key={r.unitId}>
                    <td>
                      <strong>{r.unitNumber}</strong>
                    </td>
                    <td>{r.shareLabel}</td>
                    <td className="num">{r.amountText}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2}>Total per period</th>
                  <th className="num">{formattedPreview.periodTotalText}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="ad__muted" style={{ marginTop: 8 }}>
            Click <strong>Preview split</strong> to review each unit’s amount before saving.
            Issued invoices never change; new amounts take effect from the next billing period.
          </p>
        )}

        {form.general ? (
          <p className="nx-sheet__error" role="alert">
            {form.general}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

const ADJUST_FIELDS = ['amount', 'date', 'memo'] as const;
type AdjustField = (typeof ADJUST_FIELDS)[number];

function AdjustBalanceSheet({ fund, onClose }: { fund: Fund; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const today = todayInNairobi();
  const form = useForm<AdjustField>({
    amount: '',
    date: today,
    memo: '',
  });
  const { values, errors, set } = form;

  const save = useMutation({
    mutationFn: (body: { amount: number; date: string; memo: string }) =>
      api.post<DataEnvelope<unknown>>(`/funds/${fund.id}/adjustments`, body),
    onSuccess: async () => {
      toast.saved(`Balance adjustment recorded for ${fund.name}.`);
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: ADJUST_FIELDS,
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found: Partial<Record<AdjustField, string>> = {};
    const parsed = parseSignedAmount(values.amount);
    if (!parsed.ok) found.amount = parsed.error;
    if (!values.date) found.date = 'Choose the adjustment date.';
    if (!values.memo.trim()) found.memo = 'Explain the reason (e.g. Opening balance).';
    form.setErrors(found);
    form.setGeneral(null);
    if (Object.keys(found).length > 0 || !parsed.ok) return;

    save.mutate({
      amount: parsed.minor,
      date: values.date,
      memo: values.memo.trim(),
    });
  };

  return (
    <Sheet
      title={`Adjust balance — ${fund.name}`}
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="adjust-fund-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Record adjustment'}
          </button>
        </>
      }
    >
      <form id="adjust-fund-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field
            id="fa-amount"
            label="Amount (KES)"
            error={errors.amount}
            hint="Positive adds money (e.g. opening balance); negative deducts."
          >
            <input
              id="fa-amount"
              className="num"
              value={values.amount}
              placeholder="e.g. 150,000 or -5,000"
              autoComplete="off"
              onChange={(e) => set('amount', e.target.value)}
              aria-invalid={Boolean(errors.amount)}
            />
          </Field>
          <Field id="fa-date" label="Date" error={errors.date}>
            <input
              id="fa-date"
              type="date"
              value={values.date}
              onChange={(e) => set('date', e.target.value)}
              aria-invalid={Boolean(errors.date)}
            />
          </Field>
          <Field id="fa-memo" label="Memo" error={errors.memo} wide>
            <input
              id="fa-memo"
              value={values.memo}
              maxLength={280}
              placeholder="e.g. Opening balance brought forward"
              autoComplete="off"
              onChange={(e) => set('memo', e.target.value)}
              aria-invalid={Boolean(errors.memo)}
            />
          </Field>
        </div>
        {form.general ? (
          <p className="nx-sheet__error" role="alert">
            {form.general}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

function FundStatementSheet({ fund, onClose }: { fund: Fund; onClose: () => void }) {
  const toast = useToast();
  const today = todayInNairobi();
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const [from, setFrom] = useState(yearStart);
  const [to, setTo] = useState(today);
  const [downloading, setDownloading] = useState(false);

  const statement = useQuery({
    queryKey: [...keys.funds, 'statement', fund.id, { from, to }],
    queryFn: () =>
      api
        .get<DataEnvelope<FundStatement>>(`/funds/${fund.id}/statement`, { from, to })
        .then((r) => r.data),
    enabled: Boolean(from && to && from <= to),
  });

  const downloadCsv = async () => {
    setDownloading(true);
    try {
      const blob = await api.blob(`/funds/${fund.id}/statement`, { from, to, format: 'csv' });
      const slug = fund.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      saveBlob(blob, csvFilename(`fund-${slug}`, { from, to }), 'text/csv');
    } catch (error) {
      toast.failed(portfolioErrorMessage(error));
    } finally {
      setDownloading(false);
    }
  };

  const s = statement.data;
  const openingBal = s ? formatFundBalance(s.openingBalance) : null;
  const closingBal = s ? formatFundBalance(s.closingBalance) : null;

  return (
    <Sheet
      title={`${fund.name} — Statement`}
      wide
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nx-btn"
            disabled={downloading || Boolean(from && to && from > to)}
            onClick={downloadCsv}
          >
            {downloading ? 'Preparing…' : 'Download CSV'}
          </button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="ad__filters" style={{ marginBottom: 12 }}>
        <label className="py__daterange">
          <span>From</span>
          <input
            type="date"
            className="ad__select"
            value={from}
            max={to || undefined}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="py__daterange">
          <span>To</span>
          <input
            type="date"
            className="ad__select"
            value={to}
            min={from || undefined}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
      </div>

      {from && to && from > to ? (
        <p className="ad__error" role="alert">
          The start date must not be after the end date.
        </p>
      ) : statement.isError ? (
        <p className="ad__error" role="alert">
          {portfolioErrorMessage(statement.error)}
        </p>
      ) : statement.isPending || !s ? (
        <TableSkeleton />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table py__stmt">
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th className="num">Amount</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{formatDay(s.from)}</td>
                <td>
                  <strong>Opening balance</strong>
                </td>
                <td className="num">—</td>
                <td className={openingBal!.className}>{openingBal!.text}</td>
              </tr>
              {s.entries.map((entry) => {
                const amt = formatFundBalance(entry.amount);
                const run = formatFundBalance(entry.balance);
                return (
                  <tr key={entry.id}>
                    <td>{formatDay(entry.date)}</td>
                    <td>{entry.description}</td>
                    <td className={amt.className}>{amt.text}</td>
                    <td className={run.className}>{run.text}</td>
                  </tr>
                );
              })}
              <tr>
                <td>{formatDay(s.to)}</td>
                <td>
                  <strong>Closing balance</strong>
                </td>
                <td className="num">—</td>
                <td className={closingBal!.className}>
                  <strong>{closingBal!.text}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </Sheet>
  );
}

import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { useCan } from '../../lib/auth/useAuth';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, minorToInput, parseAmount } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { ConfirmDelete } from '../../components/ConfirmDelete';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { AFTER_INVOICE_KEYS, keys as billingKeys } from '../billing/api';
import { reportKeys } from '../expenses/api';
import {
  keys,
  portfolioErrorMessage,
  useCatalogue,
  usePropertyFunds,
  usePropertyLevies,
} from './api';
import {
  APPORTION_BASIS_OPTIONS,
  apportionBasisLabel,
  formatLevyCollection,
  formatQuotaShare,
  fundKindLabel,
  levyStatusBadge,
  partyNameWithContact,
} from './estate';
import type { ApportionBasis } from './estate';
import { splitFormError } from './formErrors';
import { useForm } from './hooks';
import type { Fund, LevyDetail, LevyPreview, LevySummary } from './types';
import { Fact, Field } from './ui';

export function LeviesSection({ propertyId }: { propertyId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canView = useCan('charges:view');
  const canManage = useCan('charges:update');
  const canInvoice = useCan('invoices:create');

  const levies = usePropertyLevies(propertyId, { enabled: canView });
  const [draftSheet, setDraftSheet] = useState<'new' | LevySummary | null>(null);
  const [issuingLevy, setIssuingLevy] = useState<LevySummary | null>(null);
  const [detailLevyId, setDetailLevyId] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: (levy: LevySummary) => api.delete(`/levies/${levy.id}`),
    onSuccess: async (_res, levy) => {
      toast.saved(`${levy.name} draft was deleted.`);
      await queryClient.invalidateQueries({ queryKey: keys.levies });
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  if (!canView) return null;

  const rows = levies.data ?? [];

  return (
    <div style={{ marginTop: 28 }}>
      <div className="pf__sectionhead">
        <div>
          <h2>Special levies</h2>
          <p className="ad__muted">
            One-off or instalment capital assessments billed to unit owners and credited to a fund.
          </p>
        </div>
        {canManage ? (
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={() => setDraftSheet('new')}
          >
            New levy
          </button>
        ) : null}
      </div>

      {levies.isError ? (
        <p className="ad__error" role="alert">
          {portfolioErrorMessage(levies.error)}
        </p>
      ) : levies.isPending ? (
        <TableSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No special levies yet"
          detail="Raise a one-off or instalment levy for roof repairs, repainting, lifts or other capital works."
          action={
            canManage ? (
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--primary"
                onClick={() => setDraftSheet('new')}
              >
                New levy
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="ad__tablewrap">
          <table className="ad__table">
            <thead>
              <tr>
                <th>Levy</th>
                <th>Fund</th>
                <th className="num">Total</th>
                <th>Instalments</th>
                <th>Status</th>
                <th>Collected</th>
                <th className="ad__rowactions">
                  <span className="nx-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((levy) => {
                const badge = levyStatusBadge(levy.status);
                const collection = formatLevyCollection(levy.collectedAmount, levy.total);
                const instLabel =
                  levy.instalments === 1
                    ? `1 · ${formatDay(levy.firstIssueOn)}`
                    : `${levy.instalments} monthly · from ${formatDay(levy.firstIssueOn)}`;

                return (
                  <tr key={levy.id}>
                    <td>
                      <strong>{levy.name}</strong>
                      {levy.reason ? <span className="ad__sub">{levy.reason}</span> : null}
                    </td>
                    <td>{levy.fund.name}</td>
                    <td className="num">{formatKES(levy.total)}</td>
                    <td>{instLabel}</td>
                    <td>
                      <span className={`ad__badge ${badge.tone}`}>{badge.label}</span>
                      {levy.waitingOwnerCount > 0 ? (
                        <>
                          {' '}
                          <span className="ad__badge ad__badge--warn">
                            Waiting for an owner ({levy.waitingOwnerCount})
                          </span>
                        </>
                      ) : null}
                    </td>
                    <td className="num">
                      {levy.status === 'DRAFT' ? (
                        <span className="nx-muted">Not issued</span>
                      ) : (
                        collection.text
                      )}
                    </td>
                    <td className="ad__rowactions">
                      <div>
                        {levy.status === 'DRAFT' ? (
                          <>
                            {canManage && canInvoice ? (
                              <button
                                type="button"
                                className="nx-btn nx-btn--sm nx-btn--primary"
                                onClick={() => setIssuingLevy(levy)}
                              >
                                Issue
                              </button>
                            ) : null}
                            {canManage ? (
                              <button
                                type="button"
                                className="nx-btn nx-btn--sm"
                                onClick={() => setDraftSheet(levy)}
                              >
                                Edit
                              </button>
                            ) : null}
                            {canManage ? (
                              <ConfirmDelete
                                what={levy.name}
                                consequence="This removes the draft levy before any owner is billed."
                                busy={remove.isPending && remove.variables?.id === levy.id}
                                onConfirm={() => remove.mutate(levy)}
                              />
                            ) : null}
                          </>
                        ) : (
                          <button
                            type="button"
                            className="nx-btn nx-btn--sm"
                            onClick={() => setDetailLevyId(levy.id)}
                          >
                            Details
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {draftSheet ? (
        <LevyDraftSheet
          propertyId={propertyId}
          existing={draftSheet === 'new' ? undefined : draftSheet}
          onClose={() => setDraftSheet(null)}
        />
      ) : null}

      {issuingLevy ? (
        <IssueLevyConfirmSheet levy={issuingLevy} onClose={() => setIssuingLevy(null)} />
      ) : null}

      {detailLevyId ? (
        <LevyDetailSheet levyId={detailLevyId} onClose={() => setDetailLevyId(null)} />
      ) : null}
    </div>
  );
}

const DRAFT_FIELDS = [
  'name',
  'reason',
  'fundId',
  'basis',
  'total',
  'unitTypeAmounts',
  'instalments',
  'firstIssueOn',
] as const;
type DraftField = (typeof DRAFT_FIELDS)[number];

function LevyDraftSheet({
  propertyId,
  existing,
  onClose,
}: {
  propertyId: string;
  existing?: LevySummary;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const today = todayInNairobi();
  const activeFunds = usePropertyFunds(propertyId, { status: 'ACTIVE' });
  const unitTypes = useCatalogue('unit-types');

  const form = useForm<DraftField>({
    name: existing?.name ?? '',
    reason: existing?.reason ?? '',
    fundId: existing?.fundId ?? '',
    basis: existing?.basis ?? 'QUOTA',
    total: existing && existing.basis !== 'UNIT_TYPE' ? minorToInput(existing.total) : '',
    unitTypeAmounts: '',
    instalments: String(existing?.instalments ?? 1),
    firstIssueOn: existing?.firstIssueOn ?? today,
  });
  const { values, errors, set } = form;
  const basis = values.basis as ApportionBasis;

  const [typeInputs, setTypeInputs] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    if (existing?.unitTypeAmounts) {
      for (const [k, v] of Object.entries(existing.unitTypeAmounts)) {
        initial[k] = minorToInput(v);
      }
    }
    return initial;
  });
  const [previewData, setPreviewData] = useState<LevyPreview | null>(null);

  const selectedFundId = values.fundId || activeFunds.data?.[0]?.id || '';

  const createLevyFund = useMutation({
    mutationFn: (fundName: string) =>
      api.post<DataEnvelope<Fund>>('/funds', { propertyId, name: fundName, kind: 'LEVY' }),
    onSuccess: async (res) => {
      toast.saved(`${res.data.name} fund was created.`);
      await queryClient.invalidateQueries({ queryKey: keys.funds });
      set('fundId', res.data.id);
      setPreviewData(null);
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  const handleNewLevyFund = () => {
    const baseName = values.name.trim() || 'Special Levy Fund';
    createLevyFund.mutate(baseName.slice(0, 60));
  };

  const buildPayload = ():
    | { ok: true; body: Record<string, unknown> }
    | { ok: false; fieldErrors: Partial<Record<DraftField, string>> } => {
    const fieldErrors: Partial<Record<DraftField, string>> = {};
    const name = values.name.trim();
    if (name.length < 2 || name.length > 60) {
      fieldErrors.name = 'Enter a levy name between 2 and 60 characters.';
    }
    if (!selectedFundId) {
      fieldErrors.fundId = 'Choose a fund or create a new levy fund.';
    }
    const instalments = Number(values.instalments);
    if (!Number.isInteger(instalments) || instalments < 1 || instalments > 24) {
      fieldErrors.instalments = 'Enter between 1 and 24 instalments.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.firstIssueOn)) {
      fieldErrors.firstIssueOn = 'Choose the first issue date.';
    } else if (values.firstIssueOn < today) {
      fieldErrors.firstIssueOn = 'First issue date cannot be before today.';
    }

    const body: Record<string, unknown> = {
      ...(existing ? {} : { propertyId }),
      fundId: selectedFundId,
      name,
      reason: values.reason.trim() ? values.reason.trim() : null,
      basis,
      instalments,
      firstIssueOn: values.firstIssueOn,
    };

    if (basis === 'UNIT_TYPE') {
      const map: Record<string, number> = {};
      for (const [typeId, raw] of Object.entries(typeInputs)) {
        if (!raw.trim()) continue;
        const parsed = parseAmount(raw);
        if (!parsed.ok || parsed.minor <= 0) {
          fieldErrors.unitTypeAmounts = 'Enter a positive total share for each unit type.';
          break;
        }
        map[typeId] = parsed.minor;
      }
      if (!fieldErrors.unitTypeAmounts && Object.keys(map).length === 0) {
        fieldErrors.unitTypeAmounts = 'Enter a total levy share for each unit type.';
      }
      body.unitTypeAmounts = map;
    } else {
      const parsed = parseAmount(values.total);
      if (!parsed.ok) fieldErrors.total = parsed.error;
      else if (parsed.minor <= 0) fieldErrors.total = 'Levy total must be greater than zero.';
      else body.total = parsed.minor;
    }

    if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
    return { ok: true, body };
  };

  const preview = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api
        .post<DataEnvelope<LevyPreview>>('/levies/preview', { ...body, propertyId })
        .then((r) => r.data),
    onSuccess: (data) => {
      setPreviewData(data);
      form.setGeneral(null);
    },
    onError: (error) => {
      setPreviewData(null);
      const { fieldErrors, general } = splitFormError(error, {
        fields: DRAFT_FIELDS,
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      existing
        ? api.patch<DataEnvelope<LevyDetail>>(`/levies/${existing.id}`, body)
        : api.post<DataEnvelope<LevyDetail>>('/levies', body),
    onSuccess: async () => {
      toast.saved(`${values.name.trim()} draft was saved.`);
      await queryClient.invalidateQueries({ queryKey: keys.levies });
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: DRAFT_FIELDS,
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

  const busy = preview.isPending || save.isPending || createLevyFund.isPending;
  const fundOptions = activeFunds.data ?? [];

  return (
    <Sheet
      title={existing ? `Edit draft — ${existing.name}` : 'New special levy'}
      wide
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="nx-btn" onClick={onPreview} disabled={busy}>
            {preview.isPending ? 'Calculating…' : 'Preview'}
          </button>
          <button
            type="submit"
            form="levy-draft-form"
            className="nx-btn nx-btn--primary"
            disabled={busy}
          >
            {save.isPending ? 'Saving…' : 'Save draft'}
          </button>
        </>
      }
    >
      <form id="levy-draft-form" className="sheet-form" onSubmit={submit} noValidate>
        <div className="fm__grid sheet-grid">
          <Field id="lv-name" label="Levy name" error={errors.name}>
            <input
              id="lv-name"
              value={values.name}
              maxLength={60}
              placeholder="e.g. Roof Replacement Levy"
              autoComplete="off"
              onChange={(e) => {
                set('name', e.target.value);
                setPreviewData(null);
              }}
              aria-invalid={Boolean(errors.name)}
            />
          </Field>

          <Field id="lv-fund" label="Credit to fund" error={errors.fundId}>
            <div style={{ display: 'flex', gap: 8 }}>
              <select
                id="lv-fund"
                style={{ flex: 1 }}
                value={selectedFundId}
                onChange={(e) => {
                  set('fundId', e.target.value);
                  setPreviewData(null);
                }}
              >
                {fundOptions.length === 0 ? <option value="">No active funds</option> : null}
                {fundOptions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({fundKindLabel(f.kind)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={busy}
                onClick={handleNewLevyFund}
              >
                {createLevyFund.isPending ? 'Creating…' : 'New levy fund'}
              </button>
            </div>
          </Field>

          <Field id="lv-reason" label="Reason / works description (optional)" wide error={errors.reason}>
            <input
              id="lv-reason"
              value={values.reason}
              maxLength={500}
              placeholder="e.g. Waterproofing Block A & B roof membrane per AGM resolution"
              onChange={(e) => set('reason', e.target.value)}
            />
          </Field>

          <Field id="lv-basis" label="Split between units by" error={errors.basis}>
            <select
              id="lv-basis"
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

          {basis !== 'UNIT_TYPE' ? (
            <Field id="lv-total" label="Total levy amount (KES)" error={errors.total}>
              <input
                id="lv-total"
                className="num"
                inputMode="decimal"
                value={values.total}
                placeholder="e.g. 500,000"
                autoComplete="off"
                onChange={(e) => {
                  set('total', e.target.value);
                  setPreviewData(null);
                }}
                aria-invalid={Boolean(errors.total)}
              />
            </Field>
          ) : (
            <div className={`fld fm__wide ${errors.unitTypeAmounts ? 'is-bad' : ''}`}>
              <span className="fld__label">Total levy share per unit by unit type (KES)</span>
              {(unitTypes.data ?? []).length === 0 ? (
                <span className="hint">Add unit types under Unit setup first.</span>
              ) : (
                <div className="fm__grid">
                  {(unitTypes.data ?? []).map((ut) => (
                    <Field key={ut.id} id={`lv-ut-${ut.id}`} label={ut.name}>
                      <input
                        id={`lv-ut-${ut.id}`}
                        className="num"
                        inputMode="decimal"
                        value={typeInputs[ut.id] ?? ''}
                        placeholder="e.g. 50,000"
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

          <Field
            id="lv-instalments"
            label="Instalments (1–24)"
            error={errors.instalments}
            hint="1 = single payment; 2–24 = monthly instalments."
          >
            <input
              id="lv-instalments"
              type="number"
              min={1}
              max={24}
              className="num"
              value={values.instalments}
              onChange={(e) => {
                set('instalments', e.target.value);
                setPreviewData(null);
              }}
              aria-invalid={Boolean(errors.instalments)}
            />
          </Field>

          <Field
            id="lv-date"
            label="First issue date"
            error={errors.firstIssueOn}
            hint="Later instalments fall monthly on the same day (capped at the 28th)."
          >
            <input
              id="lv-date"
              type="date"
              min={today}
              value={values.firstIssueOn}
              onChange={(e) => {
                set('firstIssueOn', e.target.value);
                setPreviewData(null);
              }}
              aria-invalid={Boolean(errors.firstIssueOn)}
            />
          </Field>
        </div>

        {previewData ? (
          <div className="ad__tablewrap" style={{ marginTop: 12 }}>
            <div className="py__picked" style={{ marginBottom: 8 }}>
              <span>
                <strong>Total levy:</strong> <span className="num">{formatKES(previewData.total)}</span>
              </span>
              <span className="ad__muted">
                {previewData.instalments === 1
                  ? `1 payment on ${formatDay(previewData.firstIssueOn)}`
                  : `${previewData.instalments} instalments (${previewData.dates.map(formatDay).join(', ')})`}
              </span>
            </div>
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>Share</th>
                  <th className="num">Unit total</th>
                  {previewData.instalments > 1 ? (
                    <>
                      <th className="num">Instalment 1</th>
                      <th className="num">Later instalments</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {previewData.rows.map((r) => (
                  <tr key={r.unitId}>
                    <td>
                      <strong>{r.unitNumber}</strong>
                    </td>
                    <td>{r.shareBps != null ? formatQuotaShare(r.shareBps) : '—'}</td>
                    <td className="num">{formatKES(r.share)}</td>
                    {previewData.instalments > 1 ? (
                      <>
                        <td className="num">{formatKES(r.instalments[0] ?? 0)}</td>
                        <td className="num">{formatKES(r.instalments[1] ?? 0)}</td>
                      </>
                    ) : null}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2}>Total</th>
                  <th className="num">{formatKES(previewData.total)}</th>
                  {previewData.instalments > 1 ? (
                    <>
                      <th className="num">{formatKES(previewData.instalmentTotals[0] ?? 0)}</th>
                      <th className="num">{formatKES(previewData.instalmentTotals[1] ?? 0)}</th>
                    </>
                  ) : null}
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="ad__muted" style={{ marginTop: 8 }}>
            Click <strong>Preview</strong> to check each unit’s share and instalment amounts before
            saving.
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

function IssueLevyConfirmSheet({
  levy,
  onClose,
}: {
  levy: LevySummary;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const issue = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<LevyDetail & { billedCount: number }>>(`/levies/${levy.id}/issue`, {})
        .then((r) => r.data),
    onSuccess: async (res) => {
      toast.saved(
        res.billedCount > 0
          ? `${levy.name} issued (${res.billedCount} ${res.billedCount === 1 ? 'invoice' : 'invoices'} billed now).`
          : `${levy.name} issued and scheduled for ${formatDay(levy.firstIssueOn)}.`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.levies }),
        queryClient.invalidateQueries({ queryKey: keys.funds }),
        queryClient.invalidateQueries({ queryKey: billingKeys.chargeTypes }),
        ...AFTER_INVOICE_KEYS.map((k) => queryClient.invalidateQueries({ queryKey: k })),
        queryClient.invalidateQueries({ queryKey: reportKeys }),
      ]);
      onClose();
    },
    onError: (error) => setErrorMsg(portfolioErrorMessage(error)),
  });

  const ownerWord = levy.ownerCount === 1 ? 'owner' : 'owners';

  return (
    <Sheet
      title={`Issue ${levy.name}`}
      busy={issue.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={issue.isPending}>
            Cancel
          </button>
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            disabled={issue.isPending}
            onClick={() => {
              setErrorMsg(null);
              issue.mutate();
            }}
          >
            {issue.isPending ? 'Issuing…' : 'Confirm & issue levy'}
          </button>
        </>
      }
    >
      <div className="sheet-form">
        <p>
          This bills <strong>{levy.ownerCount}</strong> {ownerWord} a total of{' '}
          <strong>{formatKES(levy.total)}</strong> ({apportionBasisLabel(levy.basis)}), credited to{' '}
          <strong>{levy.fund.name}</strong>.
        </p>
        <p className="ad__muted">
          {levy.instalments === 1
            ? `Single payment due from ${formatDay(levy.firstIssueOn)}.`
            : `${levy.instalments} monthly instalments starting ${formatDay(levy.firstIssueOn)}.`}{' '}
          Once issued, the split and schedule are locked.
        </p>
        {errorMsg ? (
          <p className="nx-sheet__error" role="alert">
            {errorMsg}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

function LevyDetailSheet({ levyId, onClose }: { levyId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canManage = useCan('charges:update');
  const [cancelling, setCancelling] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: [...keys.levies, 'detail', levyId],
    queryFn: () => api.get<DataEnvelope<LevyDetail>>(`/levies/${levyId}`).then((r) => r.data),
  });

  const cancel = useMutation({
    mutationFn: (reason: string) =>
      api.post<DataEnvelope<LevyDetail>>(`/levies/${levyId}/cancel`, { reason }),
    onSuccess: async () => {
      toast.saved('Unbilled levy instalments were cancelled.');
      setCancelling(false);
      setCancelReason('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.levies }),
        queryClient.invalidateQueries({ queryKey: keys.funds }),
        queryClient.invalidateQueries({ queryKey: billingKeys.chargeTypes }),
      ]);
    },
    onError: (error) => setCancelError(portfolioErrorMessage(error)),
  });

  const submitCancel = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = cancelReason.trim();
    if (!trimmed) {
      setCancelError('Enter the reason for cancelling remaining instalments.');
      return;
    }
    setCancelError(null);
    cancel.mutate(trimmed);
  };

  const d = detail.data;
  const badge = d ? levyStatusBadge(d.status) : null;
  const collection = d ? formatLevyCollection(d.collectedAmount, d.total) : null;

  return (
    <Sheet
      title={d ? d.name : 'Special levy'}
      wide
      busy={cancel.isPending}
      onClose={onClose}
      footer={
        <>
          {d && d.status === 'ISSUED' && canManage && !cancelling ? (
            <button
              type="button"
              className="nx-btn nx-btn--danger"
              onClick={() => setCancelling(true)}
            >
              Cancel levy
            </button>
          ) : null}
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {detail.isError ? (
        <p className="ad__error" role="alert">
          {portfolioErrorMessage(detail.error)}
        </p>
      ) : detail.isPending || !d ? (
        <TableSkeleton />
      ) : (
        <div className="sheet-form">
          <dl className="pf__facts">
            <Fact label="Status">
              <span className={`ad__badge ${badge?.tone ?? ''}`}>{badge?.label}</span>
            </Fact>
            <Fact label="Fund">{d.fund.name}</Fact>
            <Fact label="Split basis">{apportionBasisLabel(d.basis)}</Fact>
            <Fact label="Total">{formatKES(d.total)}</Fact>
            <Fact label="Billed so far">{formatKES(d.billedAmount)}</Fact>
            <Fact label="Collected">{collection?.text}</Fact>
            {d.reason ? <Fact label="Reason">{d.reason}</Fact> : null}
            {d.cancelReason ? <Fact label="Cancellation reason">{d.cancelReason}</Fact> : null}
          </dl>

          {cancelling ? (
            <form
              onSubmit={submitCancel}
              className="ag__card"
              style={{ marginTop: 12, marginBottom: 12 }}
              noValidate
            >
              <Field
                id="lv-cancel-reason"
                label="Reason for cancelling unbilled instalments"
                error={cancelError ?? undefined}
                hint="Already-billed invoices stay on owners’ accounts; use credit notes or voiding to adjust those."
              >
                <input
                  id="lv-cancel-reason"
                  value={cancelReason}
                  maxLength={500}
                  placeholder="e.g. Scope reduced by committee resolution"
                  onChange={(e) => setCancelReason(e.target.value)}
                />
              </Field>
              <div className="ag__cardactions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={cancel.isPending}
                  onClick={() => {
                    setCancelling(false);
                    setCancelError(null);
                  }}
                >
                  Keep active
                </button>
                <button
                  type="submit"
                  className="nx-btn nx-btn--sm nx-btn--danger"
                  disabled={cancel.isPending}
                >
                  {cancel.isPending ? 'Cancelling…' : 'Confirm cancel'}
                </button>
              </div>
            </form>
          ) : null}

          <h3 style={{ marginTop: 16 }}>Instalment schedule</h3>
          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Instalment</th>
                  <th>Issue date</th>
                  <th className="num">Amount</th>
                  <th>Billed</th>
                </tr>
              </thead>
              <tbody>
                {d.schedule.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <strong>#{s.number}</strong>
                    </td>
                    <td>{formatDay(s.issueOn)}</td>
                    <td className="num">{formatKES(s.totalAmount)}</td>
                    <td>
                      {s.billedCount} of {s.unitCount} {s.unitCount === 1 ? 'unit' : 'units'}
                      {s.waitingOwnerCount > 0 ? (
                        <>
                          {' '}
                          <span className="ad__badge ad__badge--warn">
                            Waiting for an owner ({s.waitingOwnerCount})
                          </span>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 style={{ marginTop: 16 }}>Per-unit breakdown</h3>
          <div className="ad__tablewrap">
            <table className="ad__table">
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>Owner</th>
                  <th className="num">Share</th>
                  <th className="num">Billed</th>
                  <th className="num">Paid</th>
                  <th className="num">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {d.units.map((u) => (
                  <tr key={u.unitId}>
                    <td>
                      <strong>{u.unitNumber}</strong>
                    </td>
                    <td>
                      {u.owner ? (
                        <>
                          {partyNameWithContact(u.owner)}{' '}
                          <span className="ad__sub">{u.owner.code}</span>
                        </>
                      ) : u.hasOwner ? (
                        <span className="nx-muted">Owner on record</span>
                      ) : u.waitingOwnerCount > 0 ? (
                        <span className="ad__badge ad__badge--warn">Waiting for an owner</span>
                      ) : (
                        <span className="nx-muted">No current owner</span>
                      )}
                    </td>
                    <td className="num">{formatKES(u.share)}</td>
                    <td className="num">{formatKES(u.billed)}</td>
                    <td className="num">{formatKES(u.paid)}</td>
                    <td className="num">{formatKES(u.outstanding)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Sheet>
  );
}

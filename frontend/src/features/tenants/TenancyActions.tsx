import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import type { Organization } from '../../lib/auth/types';
import { formatDateTime, formatDay, isDay, todayInNairobi } from '../../lib/dates';
import { formatKES, parseAmount } from '../../lib/money';
import type { LeaseTemplate } from '../settings/leaseTemplateRules';
import { useCan } from '../../lib/auth/useAuth';
import { saveBlob } from '../../lib/files';
import { useToast } from '../../lib/useToast';
import { ConfirmDialog } from '../../components/ConfirmDelete';
import { MoreMenu, type MoreMenuItem } from '../../components/MoreMenu';
import { tenancyActionLayout, type TenancyAction } from './actionLayout';
import { FinalBillSheet } from './FinalBillSheet';
import { UnitStatementSheet } from './UnitStatementSheet';
import { checkOwnNoticeDays } from './leaseTerms';
import { RenewLeaseSheet, RentChangeSheet } from './LeaseSheets';
import { InspectionSheet } from './InspectionSheet';
import { Sheet } from '../../components/Sheet';
import { MoveInInvoiceDialog } from '../billing/MoveInCharges';
import { OCCUPANCY_KEYS, portfolioErrorMessage } from '../portfolio/api';
import { splitFormError } from '../portfolio/formErrors';
import { personName } from '../portfolio/labels';
import type { Tenancy } from '../portfolio/types';
import { optional } from '../portfolio/forms';
import { useForm } from '../portfolio/hooks';
import { Field } from '../portfolio/ui';
import { uploadErrorMessage, uploadFile } from '../uploads/api';
import { SignaturePad } from '../leases/SignaturePad';
import { ClauseListEditor } from '../leases/ClauseListEditor';
import { validateAddendumForm } from './addendumRules';

/**
 * The actions for one tenancy: at most two buttons for the next step (give notice, move
 * out…) and a "More" menu for the rest — lease PDF, signed lease, move-in invoice, withdraw
 * notice, and delete last (for a tenancy recorded by mistake). Which goes where is decided
 * in actionLayout.ts. Used on list rows, the unit page and the tenant page.
 *
 * Only `ACTIVE` and `NOTICE` tenancies change; an ended one only offers delete. Each
 * change moves occupancy, so units, properties, tenants and tenancies are all refreshed.
 */

type TenancyLike = Pick<
  Tenancy,
  | 'id'
  | 'kind'
  | 'status'
  | 'startDate'
  | 'endDate'
  | 'hasSignedLease'
  | 'leaseESigned'
  | 'leaseTemplate'
  | 'leaseEndDate'
  | 'rentChanges'
  | 'noticeEndsOn'
  | 'noticeDays'
  | 'orgNoticeDays'
  | 'finalBillInvoiceId'
  | 'finalBillInvoiceNumber'
  | 'finalBillSkippedReason'
> & {
  tenant: Pick<Tenancy['tenant'], 'firstName' | 'lastName'>;
  unit?: Pick<Tenancy['unit'], 'number'> & { property?: { id: string; code?: string } };
  /** For listing the move-in charges; taken from `unit.property` when absent. */
  propertyId?: string;
  rentAmount?: number;
};

export function TenancyActions({ tenancy, size = 'sm' }: { tenancy: TenancyLike; size?: 'sm' | 'md' }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canView = useCan('tenancies:view');
  const canUpdate = useCan('tenancies:update');
  const canDelete = useCan('tenancies:delete');
  const canInvoice = useCan('invoices:create');
  const canSeeInvoices = useCan('invoices:view');
  const canEditSettings = useCan('settings:update');
  const [dialog, setDialog] = useState<'notice' | 'noticePeriod' | 'moveOut' | 'finalBill' | 'unitStatement' | 'moveInInvoice' | 'signedLease' | 'leaseTemplate' | 'leaseSigning' | 'addenda' | 'renewalOffers' | 'withdraw' | 'waive' | 'delete' | 'renew' | 'rentChange' | 'inspectIn' | 'inspectOut' | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const who = personName(tenancy.tenant);
  const where = tenancy.unit ? ` from ${tenancy.unit.number}` : '';
  const refresh = () => Promise.all(OCCUPANCY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const downloadLeasePdf = async () => {
    setDownloadingPdf(true);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/lease/pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Lease${unitLabel}.pdf`, 'application/pdf');
    } catch (error) {
      toast.failed(portfolioErrorMessage(error));
    } finally {
      setDownloadingPdf(false);
    }
  };

  const withdraw = useMutation({
    mutationFn: () => api.delete(`/tenancies/${tenancy.id}/notice`),
    onSuccess: async () => {
      toast.saved(`${who}’s notice was withdrawn. The tenancy is active again.`);
      await refresh();
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  const waive = useMutation({
    mutationFn: () => api.post(`/tenancies/${tenancy.id}/notice/waive`, {}),
    onSuccess: async () => {
      toast.saved(`${who} won’t be billed rent in lieu of notice.`);
      await refresh();
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/tenancies/${tenancy.id}`),
    onSuccess: async () => {
      toast.saved(`The tenancy for ${who} was deleted.`);
      await refresh();
    },
    onError: (error) => toast.failed(portfolioErrorMessage(error)),
  });

  const btn = `nx-btn ${size === 'sm' ? 'nx-btn--sm' : ''}`;
  const busy = withdraw.isPending || waive.isPending || remove.isPending || downloadingPdf;

  if (!canView && !canUpdate && !canDelete && !canInvoice) return null;

  const layout = tenancyActionLayout(
    tenancy.status,
    { view: canView, update: canUpdate, delete: canDelete, invoice: canInvoice, invoiceView: canSeeInvoices },
    {
      kind: tenancy.kind,
      hasSignedLease: tenancy.hasSignedLease,
      pendingRentChanges: tenancy.rentChanges?.length ?? 0,
      shortNotice: Boolean(tenancy.noticeEndsOn),
      finalBillDone: Boolean(tenancy.finalBillInvoiceId || tenancy.finalBillSkippedReason),
    },
  );
  const ACTIONS: Record<TenancyAction, MoreMenuItem> = {
    notice: { label: 'Give notice', onSelect: () => setDialog('notice') },
    changeNotice: { label: 'Change notice', onSelect: () => setDialog('notice') },
    withdrawNotice: { label: 'Withdraw notice', onSelect: () => setDialog('withdraw') },
    waiveShortNotice: { label: 'Waive short-notice rent', onSelect: () => setDialog('waive') },
    noticePeriod: { label: 'Notice period', onSelect: () => setDialog('noticePeriod') },
    moveOut: { label: 'Move out', onSelect: () => setDialog('moveOut') },
    finalBill: { label: 'Final bill', onSelect: () => setDialog('finalBill') },
    unitStatement: { label: 'Unit statement', onSelect: () => setDialog('unitStatement') },
    leasePdf: { label: downloadingPdf ? 'Preparing lease PDF…' : 'Lease PDF', onSelect: () => void downloadLeasePdf(), disabled: downloadingPdf },
    attachLease: { label: tenancy.hasSignedLease ? 'Signed lease' : 'Attach signed lease', onSelect: () => setDialog('signedLease') },
    moveInInvoice: { label: 'Issue move-in invoice', onSelect: () => setDialog('moveInInvoice') },
    inspectIn: { label: 'Move-in inspection', onSelect: () => setDialog('inspectIn') },
    inspectOut: { label: 'Move-out inspection', onSelect: () => setDialog('inspectOut') },
    renew: { label: 'Renew lease', onSelect: () => setDialog('renew') },
    rentChange: { label: tenancy.rentChanges?.length ? 'Change rent (1 scheduled)' : 'Change rent', onSelect: () => setDialog('rentChange') },
    delete: { label: 'Delete tenancy', onSelect: () => setDialog('delete'), danger: true },
  };

  return (
    <>
      {layout.buttons.map((a) => (
        <button key={a} type="button" className={btn} disabled={busy} onClick={ACTIONS[a].onSelect}>
          {ACTIONS[a].label}
        </button>
      ))}
      <MoreMenu
        size={size}
        items={[
          ...layout.menu.map((a) => ({ ...ACTIONS[a], disabled: ACTIONS[a].disabled || busy })),
          ...(tenancy.kind !== 'OWNERSHIP' && (canView || canUpdate)
            ? [
                { label: 'Lease template', onSelect: () => setDialog('leaseTemplate'), disabled: busy },
                { label: 'Send lease for signing', onSelect: () => setDialog('leaseSigning'), disabled: busy },
                { label: 'Addenda', onSelect: () => setDialog('addenda'), disabled: busy },
                { label: 'Offer renewal', onSelect: () => setDialog('renewalOffers'), disabled: busy },
              ]
            : []),
        ]}
        ariaLabel={`More actions for ${who}${tenancy.unit ? `’s tenancy in ${tenancy.unit.number}` : ''}`}
      />

      {dialog === 'inspectIn' ? <InspectionSheet tenancyId={tenancy.id} kind="MOVE_IN" who={who} onClose={() => setDialog(null)} /> : null}
      {dialog === 'inspectOut' ? <InspectionSheet tenancyId={tenancy.id} kind="MOVE_OUT" who={who} onClose={() => setDialog(null)} /> : null}
      {dialog === 'renew' ? <RenewLeaseSheet tenancy={tenancy} who={who} onClose={() => setDialog(null)} /> : null}
      {dialog === 'rentChange' ? <RentChangeSheet tenancy={tenancy} who={who} onClose={() => setDialog(null)} /> : null}
      {dialog === 'withdraw' ? (
        <ConfirmDialog
          verb="Withdraw"
          what={`${who}’s notice`}
          consequence="The tenancy becomes active again with no end date."
          busy={withdraw.isPending}
          onClose={() => setDialog(null)}
          onConfirm={() => withdraw.mutate()}
        />
      ) : null}
      {dialog === 'waive' ? (
        <ConfirmDialog
          verb="Waive"
          what={`the rent in lieu of notice for ${who}`}
          consequence={`Rent stops at the move-out date instead of ${tenancy.noticeEndsOn ? formatDay(tenancy.noticeEndsOn) : 'the end of the notice period'}. Invoices already issued are unchanged.`}
          busy={waive.isPending}
          onClose={() => setDialog(null)}
          onConfirm={() => waive.mutate()}
        />
      ) : null}
      {dialog === 'delete' ? (
        <ConfirmDialog
          what={`the tenancy for ${who}${where}`}
          consequence="Only for a tenancy recorded by mistake and never invoiced — to end a real one, use Move out. This cannot be undone."
          busy={remove.isPending}
          onClose={() => setDialog(null)}
          onConfirm={() => remove.mutate()}
        />
      ) : null}
      {dialog === 'notice' ? <NoticeDialog tenancy={tenancy} who={who} onClose={() => setDialog(null)} onDone={refresh} /> : null}
      {dialog === 'noticePeriod' ? <NoticePeriodDialog tenancy={tenancy} who={who} onClose={() => setDialog(null)} onDone={refresh} /> : null}
      {dialog === 'finalBill' ? <FinalBillSheet tenancyId={tenancy.id} who={who} onClose={() => setDialog(null)} /> : null}
      {dialog === 'unitStatement' ? <UnitStatementSheet tenancyId={tenancy.id} onClose={() => setDialog(null)} /> : null}
      {dialog === 'moveInInvoice' ? (
        <MoveInInvoiceDialog
          tenancyId={tenancy.id}
          who={who}
          propertyId={tenancy.propertyId ?? tenancy.unit?.property?.id}
          rentAmount={tenancy.rentAmount}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'moveOut' ? <MoveOutDialog tenancy={tenancy} who={who} onClose={() => setDialog(null)} onDone={refresh} /> : null}
      {dialog === 'signedLease' ? (
        <SignedLeaseDialog
          tenancy={tenancy}
          who={who}
          canUpdate={canUpdate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog === 'leaseTemplate' ? (
        <LeaseTemplateDialog
          tenancy={tenancy}
          who={who}
          canUpdate={canUpdate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog === 'leaseSigning' ? (
        <LeaseSigningDialog
          tenancy={tenancy}
          who={who}
          canUpdate={canUpdate}
          canEditSettings={canEditSettings}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog === 'addenda' ? (
        <AddendaDialog
          tenancy={tenancy}
          who={who}
          canUpdate={canUpdate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog === 'renewalOffers' ? (
        <RenewalOffersDialog
          tenancy={tenancy}
          who={who}
          canUpdate={canUpdate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
    </>
  );
}

interface StaffAddendumItem {
  id: string;
  tenancyId: string;
  mode: 'E_SIGN' | 'PAPER';
  title: string;
  clauses: string[];
  effectiveDate: string | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  hasDocument?: boolean;
  hasSignedCopy?: boolean;
  signedUploadedAt?: string | null;
  signedUploadedBy?: { id: string; name: string } | null;
  withdrawnAt?: string | null;
  withdrawnBy?: { id: string; name: string } | null;
  request: {
    id: string;
    status: 'SENT' | 'VIEWED' | 'SIGNED' | 'COMPLETED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
    sentAt: string;
    viewedAt: string | null;
    signedAt: string | null;
    countersignedAt: string | null;
    countersignedBy: { id: string; name: string } | null;
    declinedAt: string | null;
    declineReason: string | null;
    cancelledAt: string | null;
    expiresAt: string;
    hasFinal: boolean;
    signature: { typedName: string; signedAt: string } | null;
  } | null;
  smsSent?: boolean;
}

function extensionForBlobType(type: string): string {
  if (type === 'application/pdf') return 'pdf';
  if (type === 'image/png') return 'png';
  if (type === 'image/webp') return 'webp';
  return 'jpg';
}

function AddendaDialog({
  tenancy,
  who,
  canUpdate,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  canUpdate: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const addendaKey = ['tenancy-addenda', tenancy.id] as const;

  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [clauses, setClauses] = useState<string[]>(['']);
  const [effectiveDate, setEffectiveDate] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busyPdfId, setBusyPdfId] = useState<string | null>(null);
  const [busyFinalId, setBusyFinalId] = useState<string | null>(null);
  const [countersignReq, setCountersignReq] = useState<StaffAddendumItem['request'] | null>(null);
  const [cancelSignedReqId, setCancelSignedReqId] = useState<string | null>(null);
  const [uploadCopyTarget, setUploadCopyTarget] = useState<StaffAddendumItem | null>(null);

  const orgQuery = useQuery({
    queryKey: ['organization'],
    queryFn: () => api.get<DataEnvelope<Organization>>('/organization').then((r) => r.data),
  });
  const addendaQuery = useQuery({
    queryKey: addendaKey,
    queryFn: () =>
      api
        .get<DataEnvelope<StaffAddendumItem[]>>(`/tenancies/${tenancy.id}/addenda`)
        .then((r) => r.data),
  });

  const eSignEnabled = orgQuery.data?.leases?.eSignEnabled ?? false;
  const eSignPaused = !orgQuery.isPending && !eSignEnabled;
  const addenda = addendaQuery.data ?? [];
  const hasInFlight = addenda.some(
    (a) =>
      a.request &&
      (a.request.status === 'SENT' ||
        a.request.status === 'VIEWED' ||
        a.request.status === 'SIGNED'),
  );
  const isCurrent = tenancy.status === 'ACTIVE' || tenancy.status === 'NOTICE';

  const send = useMutation({
    mutationFn: (body: { title: string; clauses: string[]; effectiveDate: string | null }) =>
      api
        .post<DataEnvelope<StaffAddendumItem>>(`/tenancies/${tenancy.id}/addenda`, {
          title: body.title,
          clauses: body.clauses,
          ...(body.effectiveDate ? { effectiveDate: body.effectiveDate } : {}),
        })
        .then((r) => r.data),
    onSuccess: async (created) => {
      toast.saved(
        created.mode === 'PAPER'
          ? 'Paper addendum created. Print it for signing, then upload the signed copy.'
          : created.smsSent === false
            ? 'Addendum created, but SMS could not be sent.'
            : `Addendum sent to ${who} for signing.`,
      );
      setShowForm(false);
      setTitle('');
      setClauses(['']);
      setEffectiveDate('');
      setErrors({});
      setGeneralError(null);
      await queryClient.invalidateQueries({ queryKey: addendaKey });
      await onDone();
    },
    onError: (err) => {
      const apiErr = err as { details?: Array<{ field: string; message: string }> };
      if (Array.isArray(apiErr.details) && apiErr.details.length > 0) {
        const next: Record<string, string> = {};
        for (const d of apiErr.details) {
          if (!next[d.field]) next[d.field] = d.message;
        }
        setErrors(next);
        setGeneralError(null);
      } else {
        setGeneralError(portfolioErrorMessage(err));
      }
    },
  });

  const resend = useMutation({
    mutationFn: (rid: string) =>
      api.post<DataEnvelope<{ id: string; smsSent: boolean }>>(
        `/tenancies/${tenancy.id}/signature-requests/${rid}/resend`,
        {},
      ),
    onSuccess: async (res) => {
      toast.saved(
        res.data.smsSent ? 'Addendum signing link resent by SMS.' : 'Could not send SMS. Try again later.',
      );
      await queryClient.invalidateQueries({ queryKey: addendaKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const cancel = useMutation({
    mutationFn: (rid: string) =>
      api.post(`/tenancies/${tenancy.id}/signature-requests/${rid}/cancel`, {}),
    onSuccess: async () => {
      toast.saved('Addendum signing request cancelled.');
      setCancelSignedReqId(null);
      await queryClient.invalidateQueries({ queryKey: addendaKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const withdrawPaper = useMutation({
    mutationFn: (aid: string) => api.post(`/tenancies/${tenancy.id}/addenda/${aid}/withdraw`, {}),
    onSuccess: async () => {
      toast.saved('Paper addendum withdrawn.');
      await queryClient.invalidateQueries({ queryKey: addendaKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const validateLocal = () => {
    const check = validateAddendumForm({
      title,
      clauses,
      effectiveDate,
      today: todayInNairobi(),
      leaseEndDate: tenancy.leaseEndDate ?? null,
    });
    if (!check.ok) {
      setErrors(check.errors);
      setGeneralError(null);
      return null;
    }
    setErrors({});
    setGeneralError(null);
    return check.value;
  };

  const previewPdf = async () => {
    const valid = validateLocal();
    if (!valid) return;
    setPreviewing(true);
    try {
      const blob = await api.postBlob(`/tenancies/${tenancy.id}/addenda/preview`, {
        title: valid.title,
        clauses: valid.clauses,
        ...(valid.effectiveDate ? { effectiveDate: valid.effectiveDate } : {}),
      });
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Addendum${unitLabel}-preview.pdf`, 'application/pdf');
    } catch (err) {
      setGeneralError(portfolioErrorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };

  const openSentPdf = async (rid: string) => {
    setBusyPdfId(rid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/signature-requests/${rid}/pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Addendum${unitLabel}-sent.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyPdfId(null);
    }
  };

  const downloadFinalPdf = async (rid: string) => {
    setBusyFinalId(rid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/signature-requests/${rid}/final-pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Signed-Addendum${unitLabel}.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyFinalId(null);
    }
  };

  const openPaperPdf = async (aid: string) => {
    setBusyPdfId(aid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/addenda/${aid}/pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Addendum${unitLabel}-paper.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyPdfId(null);
    }
  };

  const downloadPaperSignedCopy = async (aid: string) => {
    setBusyFinalId(aid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/addenda/${aid}/signed-copy`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      const ext = extensionForBlobType(blob.type);
      saveBlob(blob, `Signed-Addendum${unitLabel}.${ext}`, blob.type || 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyFinalId(null);
    }
  };

  const openSendAgain = (item: StaffAddendumItem) => {
    setTitle(item.title);
    setClauses(item.clauses.length > 0 ? [...item.clauses] : ['']);
    setEffectiveDate(item.effectiveDate ?? '');
    setErrors({});
    setGeneralError(null);
    setShowForm(true);
  };

  return (
    <Sheet title={`Lease addenda — ${who}`} busy={send.isPending} onClose={onClose}>
      <div style={{ display: 'grid', gap: '0.9rem' }}>
        {!orgQuery.isPending && canUpdate && isCurrent ? (
          showForm ? (
            <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.75rem' }}>
              {eSignPaused ? (
                <p className="ad__sub" style={{ margin: 0 }}>
                  E-signing is off, so new addenda are signed on paper.
                </p>
              ) : null}
              <strong>{eSignEnabled ? 'New addendum' : 'New paper addendum'}</strong>
              <div className="fld">
                <label htmlFor="add-title">Title</label>
                <input
                  id="add-title"
                  className="nx-input"
                  maxLength={80}
                  placeholder="e.g. Parking Bay Assignment"
                  value={title}
                  disabled={send.isPending}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setErrors((prev) => ({ ...prev, title: '' }));
                  }}
                />
                {errors.title ? <p className="ad__error">{errors.title}</p> : null}
              </div>

              <ClauseListEditor
                idPrefix="add"
                clauses={clauses}
                onChange={setClauses}
                errors={errors}
                disabled={send.isPending}
              />

              <div className="fld">
                <label htmlFor="add-effective">Effective date (optional)</label>
                <input
                  id="add-effective"
                  type="date"
                  className="nx-input"
                  value={effectiveDate}
                  disabled={send.isPending}
                  onChange={(e) => {
                    setEffectiveDate(e.target.value);
                    setErrors((prev) => ({ ...prev, effectiveDate: '' }));
                  }}
                />
                {errors.effectiveDate ? <p className="ad__error">{errors.effectiveDate}</p> : null}
              </div>

              {generalError ? (
                <p className="nx-sheet__error" role="alert">
                  {generalError}
                </p>
              ) : null}

              <div className="bl__headbtns">
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={previewing || send.isPending}
                  onClick={() => void previewPdf()}
                >
                  {previewing ? 'Preparing preview…' : 'Preview PDF'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={send.isPending || (eSignEnabled && hasInFlight)}
                  onClick={() => {
                    const valid = validateLocal();
                    if (valid) send.mutate(valid);
                  }}
                >
                  {send.isPending
                    ? eSignEnabled
                      ? 'Sending…'
                      : 'Creating…'
                    : eSignEnabled
                      ? `Send to ${who}`
                      : 'Create'}
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={send.isPending}
                  onClick={() => setShowForm(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '0.4rem' }}>
              {eSignPaused ? (
                <p className="ad__sub" style={{ margin: 0 }}>
                  E-signing is off, so new addenda are signed on paper.
                </p>
              ) : null}
              <div>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={eSignEnabled && hasInFlight}
                  onClick={() => {
                    setTitle('');
                    setClauses(['']);
                    setEffectiveDate('');
                    setErrors({});
                    setGeneralError(null);
                    setShowForm(true);
                  }}
                >
                  {eSignEnabled
                    ? hasInFlight
                      ? 'An addendum is in progress'
                      : 'New addendum'
                    : 'New paper addendum'}
                </button>
              </div>
            </div>
          )
        ) : null}

        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <strong>Addenda</strong>
          {addendaQuery.isPending ? <p className="ad__sub">Loading…</p> : null}
          {addendaQuery.isError ? (
            <p className="ad__error" role="alert" style={{ margin: 0 }}>
              {portfolioErrorMessage(addendaQuery.error)}
            </p>
          ) : null}
          {addendaQuery.isSuccess && addenda.length === 0 ? (
            <p className="ad__muted" style={{ margin: 0 }}>
              No addenda for this tenancy yet.
            </p>
          ) : null}
          {addenda.map((a) => {
            if (a.mode === 'PAPER') {
              const paperStatus = a.withdrawnAt
                ? 'Withdrawn'
                : a.hasSignedCopy
                  ? 'Signed copy uploaded'
                  : 'Awaiting signed copy';
              return (
                <div
                  key={a.id}
                  className="ag__card"
                  style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <strong>{a.title}</strong>
                    <span className="ad__sub">{paperStatus}</span>
                  </div>
                  <div className="ad__sub">
                    {a.effectiveDate
                      ? `Takes effect ${formatDay(a.effectiveDate)}`
                      : 'Takes effect when signed by both sides'}{' '}
                    · Created {formatDateTime(a.createdAt)} (Paper)
                  </div>
                  {a.signedUploadedAt ? (
                    <div className="ad__sub">
                      Signed copy uploaded by{' '}
                      <strong>{a.signedUploadedBy?.name || 'Staff'}</strong> on{' '}
                      {formatDateTime(a.signedUploadedAt)}
                    </div>
                  ) : null}
                  {a.withdrawnAt ? (
                    <div className="ad__sub">
                      Withdrawn by <strong>{a.withdrawnBy?.name || 'Staff'}</strong> on{' '}
                      {formatDateTime(a.withdrawnAt)}
                    </div>
                  ) : null}
                  <div className="bl__headbtns" style={{ marginTop: '0.25rem' }}>
                    {a.hasDocument ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={busyPdfId === a.id}
                        onClick={() => void openPaperPdf(a.id)}
                      >
                        {busyPdfId === a.id ? 'Opening…' : 'Print PDF'}
                      </button>
                    ) : null}
                    {a.hasSignedCopy ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm nx-btn--primary"
                        disabled={busyFinalId === a.id}
                        onClick={() => void downloadPaperSignedCopy(a.id)}
                      >
                        {busyFinalId === a.id ? 'Downloading…' : 'Download signed copy'}
                      </button>
                    ) : null}
                    {canUpdate && isCurrent && !a.withdrawnAt ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() => setUploadCopyTarget(a)}
                      >
                        {a.hasSignedCopy ? 'Replace signed copy' : 'Upload signed copy'}
                      </button>
                    ) : null}
                    {canUpdate && !a.hasSignedCopy && !a.withdrawnAt ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={withdrawPaper.isPending}
                        onClick={() => withdrawPaper.mutate(a.id)}
                      >
                        Withdraw
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            }

            const req = a.request;
            const isOpen = req ? req.status === 'SENT' || req.status === 'VIEWED' : false;
            const rowPaused = eSignPaused && req && (isOpen || req.status === 'SIGNED');
            const canSendAgain =
              canUpdate &&
              eSignEnabled &&
              isCurrent &&
              !hasInFlight &&
              req &&
              (req.status === 'DECLINED' || req.status === 'EXPIRED' || req.status === 'CANCELLED');
            return (
              <div
                key={a.id}
                className="ag__card"
                style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{a.title}</strong>
                  <span className="ad__sub">{req?.status ?? '—'}</span>
                </div>
                <div className="ad__sub">
                  {a.effectiveDate
                    ? `Takes effect ${formatDay(a.effectiveDate)}`
                    : 'Takes effect when signed by both sides'}{' '}
                  · Sent {formatDateTime(req?.sentAt ?? a.createdAt)}
                </div>
                {req?.signature ? (
                  <div className="ad__sub">
                    Signed by <strong>{req.signature.typedName}</strong> on{' '}
                    {formatDateTime(req.signature.signedAt)}
                  </div>
                ) : null}
                {req?.countersignedAt ? (
                  <div className="ad__sub">
                    Counter-signed by <strong>{req.countersignedBy?.name || 'Staff'}</strong> on{' '}
                    {formatDateTime(req.countersignedAt)}
                  </div>
                ) : null}
                {req?.declinedAt ? (
                  <div className="ad__sub">
                    Declined {formatDateTime(req.declinedAt)}
                    {req.declineReason ? ` — "${req.declineReason}"` : ''}
                  </div>
                ) : null}
                {rowPaused ? (
                  <div className="ad__sub">Paused: e-signing is switched off.</div>
                ) : null}
                <div className="bl__headbtns" style={{ marginTop: '0.25rem' }}>
                  {req ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={busyPdfId === req.id}
                      onClick={() => void openSentPdf(req.id)}
                    >
                      {busyPdfId === req.id ? 'Opening…' : 'PDF'}
                    </button>
                  ) : null}
                  {req?.status === 'COMPLETED' && req.hasFinal ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm nx-btn--primary"
                      disabled={busyFinalId === req.id}
                      onClick={() => void downloadFinalPdf(req.id)}
                    >
                      {busyFinalId === req.id ? 'Downloading…' : 'Signed PDF'}
                    </button>
                  ) : null}
                  {canUpdate && req?.status === 'SIGNED' ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm nx-btn--primary"
                        disabled={eSignPaused}
                        onClick={() => setCountersignReq(req)}
                      >
                        Counter-sign
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={cancel.isPending}
                        onClick={() => setCancelSignedReqId(req.id)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : null}
                  {canUpdate && req && isOpen ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={resend.isPending || eSignPaused}
                        onClick={() => resend.mutate(req.id)}
                      >
                        Resend
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={cancel.isPending}
                        onClick={() => cancel.mutate(req.id)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : null}
                  {canSendAgain ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => openSendAgain(a)}
                    >
                      Send again
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {uploadCopyTarget ? (
        <PaperAddendumSignedCopyDialog
          tenancyId={tenancy.id}
          addendum={uploadCopyTarget}
          onClose={() => setUploadCopyTarget(null)}
          onDone={async () => {
            await queryClient.invalidateQueries({ queryKey: addendaKey });
            await onDone();
            setUploadCopyTarget(null);
          }}
        />
      ) : null}

      {countersignReq ? (
        <CountersignLeaseDialog
          tenancy={tenancy}
          request={countersignReq}
          behalfOf={orgQuery.data?.name || 'the landlord'}
          documentKind="ADDENDUM"
          onOpenFrozenPdf={() => void openSentPdf(countersignReq.id)}
          openingFrozenPdf={busyPdfId === countersignReq.id}
          onClose={() => setCountersignReq(null)}
          onDone={async () => {
            await queryClient.invalidateQueries({ queryKey: addendaKey });
            await onDone();
            setCountersignReq(null);
          }}
        />
      ) : null}

      {cancelSignedReqId ? (
        <ConfirmDialog
          verb="Cancel"
          what={`the signed addendum for ${who}`}
          consequence="The tenant has already signed this addendum. They will be texted and notified that it was cancelled, and their signature stays on record as evidence."
          busy={cancel.isPending}
          onClose={() => setCancelSignedReqId(null)}
          onConfirm={() => cancel.mutate(cancelSignedReqId)}
        />
      ) : null}
    </Sheet>
  );
}

function PaperAddendumSignedCopyDialog({
  tenancyId,
  addendum,
  onClose,
  onDone,
}: {
  tenancyId: string;
  addendum: StaffAddendumItem;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async (selected: File) => {
      const uploaded = await uploadFile('LEASE_DOCUMENT', selected);
      return api.post(`/tenancies/${tenancyId}/addenda/${addendum.id}/signed-copy`, {
        uploadId: uploaded.id,
      });
    },
    onSuccess: async () => {
      toast.saved(
        addendum.hasSignedCopy
          ? `Signed copy replaced for "${addendum.title}".`
          : `Signed copy uploaded for "${addendum.title}".`,
      );
      await onDone();
    },
    onError: (err) => {
      setError(uploadErrorMessage(err, portfolioErrorMessage));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!file) {
      setError('Choose a signed addendum PDF or photo scan to upload.');
      return;
    }
    setError(null);
    upload.mutate(file);
  };

  return (
    <Sheet
      title={
        addendum.hasSignedCopy
          ? `Replace signed copy — ${addendum.title}`
          : `Upload signed copy — ${addendum.title}`
      }
      busy={upload.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={upload.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="paper-addendum-copy-form"
            className="nx-btn nx-btn--primary"
            disabled={upload.isPending || !file}
          >
            {upload.isPending
              ? 'Uploading…'
              : addendum.hasSignedCopy
                ? 'Replace signed copy'
                : 'Upload signed copy'}
          </button>
        </>
      }
    >
      <form id="paper-addendum-copy-form" className="pf__dialogform" onSubmit={submit} noValidate>
        <p className="ad__muted">
          Upload a scan or photo of the signed addendum (PDF, JPEG, PNG or WebP up to 10 MB). Once
          uploaded, the tenant can download it in their portal.
        </p>
        <Field
          id="addendum-copy-file"
          label={addendum.hasSignedCopy ? 'Replacement file (PDF or photo)' : 'Signed copy (PDF or photo)'}
        >
          <input
            id="addendum-copy-file"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
            }}
          />
        </Field>
        {error ? (
          <p className="nx-sheet__error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

interface StaffRenewalOfferItem {
  id: string;
  tenancyId: string;
  status: 'SENT' | 'VIEWED' | 'SIGNING' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN' | 'EXPIRED';
  currentLeaseEndDate: string;
  newLeaseEndDate: string;
  newRent: number | null;
  effectivePeriod: string | null;
  leaseTemplate: { id: string; name: string } | null;
  message: string | null;
  sentAt: string;
  viewedAt: string | null;
  talkRequestedAt: string | null;
  talkNote: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  withdrawnAt: string | null;
  appliedAt: string | null;
  expiresAt: string;
  sentBy: { id: string; name: string };
  signatureRequest: {
    id: string;
    status: string;
    signedAt: string | null;
    countersignedAt: string | null;
  } | null;
  smsSent?: boolean;
}

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + delta));
  return dt.toISOString().slice(0, 10);
}

function defaultRenewalEnd(currentEnd: string): string {
  const [y, m, d] = currentEnd.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y! + 1, m!, 0)).getUTCDate();
  const clamped = Math.min(d!, lastDay);
  return `${y! + 1}-${String(m!).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

function defaultRenewalRentPeriod(currentEnd: string): string {
  const [y, m] = currentEnd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m!, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function RenewalOffersDialog({
  tenancy,
  who,
  canUpdate,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  canUpdate: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const offerKey = ['tenancy-renewal-offers', tenancy.id] as const;

  const currentEnd = tenancy.leaseEndDate ?? null;
  const today = todayInNairobi();
  const opensOn = currentEnd ? addDaysYmd(currentEnd, -60) : null;
  const inWindow = Boolean(
    tenancy.status === 'ACTIVE' && currentEnd && opensOn && today >= opensOn && today <= currentEnd,
  );

  const [newLeaseEndDate, setNewLeaseEndDate] = useState(() =>
    currentEnd ? defaultRenewalEnd(currentEnd) : '',
  );
  const [changeRent, setChangeRent] = useState(false);
  const [newRentText, setNewRentText] = useState('');
  const [effectivePeriod, setEffectivePeriod] = useState(() =>
    currentEnd ? defaultRenewalRentPeriod(currentEnd) : '',
  );
  const [leaseTemplateId, setLeaseTemplateId] = useState(tenancy.leaseTemplate?.id ?? '');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);

  const offersQuery = useQuery({
    queryKey: offerKey,
    queryFn: () =>
      api
        .get<DataEnvelope<StaffRenewalOfferItem[]>>(`/tenancies/${tenancy.id}/renewal-offers`)
        .then((r) => r.data),
  });
  const templatesQuery = useQuery({
    queryKey: ['lease-templates', { includeArchived: false }],
    queryFn: () => api.get<DataEnvelope<LeaseTemplate[]>>('/lease-templates').then((r) => r.data),
  });

  const offers = offersQuery.data ?? [];
  const hasOpen = offers.some(
    (o) => o.status === 'SENT' || o.status === 'VIEWED' || o.status === 'SIGNING',
  );

  const create = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        newLeaseEndDate,
        ...(leaseTemplateId ? { leaseTemplateId } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
      };
      if (changeRent) {
        const parsed = parseAmount(newRentText);
        if (!parsed.ok) {
          throw new Error(parsed.error);
        }
        payload.newRent = parsed.minor;
        payload.effectivePeriod = effectivePeriod;
      }
      return api
        .post<DataEnvelope<StaffRenewalOfferItem>>(`/tenancies/${tenancy.id}/renewal-offers`, payload)
        .then((r) => r.data);
    },
    onSuccess: async (created) => {
      toast.saved(
        created.smsSent === false
          ? 'Renewal offer created, but SMS could not be sent.'
          : `Renewal offer sent to ${who}.`,
      );
      setMessage('');
      setError(null);
      await queryClient.invalidateQueries({ queryKey: offerKey });
      await onDone();
    },
    onError: (err) => {
      setError(err instanceof Error && !('status' in err) ? err.message : portfolioErrorMessage(err));
    },
  });

  const withdraw = useMutation({
    mutationFn: (oid: string) =>
      api.post(`/tenancies/${tenancy.id}/renewal-offers/${oid}/withdraw`, {}),
    onSuccess: async () => {
      toast.saved('Renewal offer withdrawn.');
      await queryClient.invalidateQueries({ queryKey: offerKey });
      await onDone();
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isDay(newLeaseEndDate)) {
      setError('Enter a valid new lease end date (YYYY-MM-DD).');
      return;
    }
    setError(null);
    create.mutate();
  };

  return (
    <Sheet title={`Renewal offers — ${who}`} busy={create.isPending || withdraw.isPending} onClose={onClose}>
      <div style={{ display: 'grid', gap: '0.9rem' }}>
        {canUpdate ? (
          inWindow && !hasOpen ? (
            <form className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.65rem' }} onSubmit={submit} noValidate>
              <strong>Offer renewal</strong>
              <div className="ad__sub">Current lease ends {formatDay(currentEnd!)}</div>

              <Field id="ren-new-end" label="New lease end date">
                <input
                  id="ren-new-end"
                  type="date"
                  value={newLeaseEndDate}
                  onChange={(e) => setNewLeaseEndDate(e.target.value)}
                />
              </Field>

              <label className="fld__check">
                <input
                  type="checkbox"
                  checked={changeRent}
                  onChange={(e) => setChangeRent(e.target.checked)}
                />
                <span>Include a new monthly rent</span>
              </label>

              {changeRent ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <Field id="ren-new-rent" label="New rent (KES)">
                    <input
                      id="ren-new-rent"
                      type="text"
                      inputMode="decimal"
                      placeholder="e.g. 48000"
                      value={newRentText}
                      onChange={(e) => setNewRentText(e.target.value)}
                    />
                  </Field>
                  <Field id="ren-period" label="From month (YYYY-MM)">
                    <input
                      id="ren-period"
                      type="month"
                      value={effectivePeriod}
                      onChange={(e) => setEffectivePeriod(e.target.value)}
                    />
                  </Field>
                </div>
              ) : null}

              <Field id="ren-template" label="Lease template" optional>
                <select
                  id="ren-template"
                  value={leaseTemplateId}
                  onChange={(e) => setLeaseTemplateId(e.target.value)}
                >
                  <option value="">Keep current / organisation default</option>
                  {(templatesQuery.data ?? []).map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field id="ren-message" label="Message to tenant" optional>
                <textarea
                  id="ren-message"
                  rows={2}
                  maxLength={500}
                  placeholder="Optional note about the renewal offer"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </Field>

              {error ? (
                <p className="nx-sheet__error" role="alert">
                  {error}
                </p>
              ) : null}

              <div>
                <button
                  type="submit"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={create.isPending}
                >
                  {create.isPending ? 'Sending offer…' : 'Send renewal offer'}
                </button>
              </div>
            </form>
          ) : !hasOpen ? (
            <div className="ag__card" style={{ padding: '0.85rem' }}>
              <p className="ad__muted" style={{ margin: 0 }}>
                {!currentEnd
                  ? 'Set a lease end date on this tenancy before sending a renewal offer.'
                  : tenancy.status !== 'ACTIVE'
                    ? 'Only an active tenancy (not under notice) can receive a renewal offer.'
                    : today < opensOn!
                      ? `Renewal offers open on ${formatDay(opensOn!)} (60 days before the lease ends).`
                      : `This lease passed its end date (${formatDay(currentEnd)}).`}
              </p>
            </div>
          ) : null
        ) : null}

        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <strong>Offers</strong>
          {offersQuery.isPending ? <p className="ad__sub">Loading…</p> : null}
          {offersQuery.isError ? (
            <p className="ad__error" role="alert" style={{ margin: 0 }}>
              {portfolioErrorMessage(offersQuery.error)}
            </p>
          ) : null}
          {offersQuery.isSuccess && offers.length === 0 ? (
            <p className="ad__muted" style={{ margin: 0 }}>
              No renewal offers sent for this tenancy yet.
            </p>
          ) : null}
          {offers.map((o) => {
            const canWithdraw =
              canUpdate && (o.status === 'SENT' || o.status === 'VIEWED' || o.status === 'SIGNING');
            return (
              <div
                key={o.id}
                className="ag__card"
                style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{o.status}</strong>
                  <span className="ad__sub">Sent {formatDateTime(o.sentAt)}</span>
                </div>
                <div className="ad__sub">
                  New end: <strong>{formatDay(o.newLeaseEndDate)}</strong>
                  {o.newRent !== null && o.effectivePeriod
                    ? ` · Rent ${formatKES(o.newRent)} from ${o.effectivePeriod}`
                    : ' · Rent unchanged'}
                </div>
                {o.leaseTemplate ? (
                  <div className="ad__sub">Template: {o.leaseTemplate.name}</div>
                ) : null}
                {o.talkRequestedAt ? (
                  <div className="ad__sub">
                    <strong>Talk requested</strong> ({formatDateTime(o.talkRequestedAt)})
                    {o.talkNote ? ` — "${o.talkNote}"` : ''}
                  </div>
                ) : null}
                {o.status === 'SIGNING' && o.signatureRequest ? (
                  <div className="ad__sub">
                    Signing status: <strong>{o.signatureRequest.status}</strong>
                  </div>
                ) : null}
                {o.declinedAt ? (
                  <div className="ad__sub">
                    Declined {formatDateTime(o.declinedAt)}
                    {o.declineReason ? ` — "${o.declineReason}"` : ''}
                  </div>
                ) : null}
                {canWithdraw ? (
                  <div className="bl__headbtns" style={{ marginTop: '0.25rem' }}>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={withdraw.isPending}
                      onClick={() => withdraw.mutate(o.id)}
                    >
                      Withdraw
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Sheet>
  );
}

interface StaffSignatureRequestItem {
  id: string;
  tenancyId: string;
  kind: 'LEASE';
  status: 'SENT' | 'VIEWED' | 'SIGNED' | 'COMPLETED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
  documentSha256: string;
  sentAt: string;
  viewedAt: string | null;
  signedAt: string | null;
  countersignedAt?: string | null;
  countersignedBy?: { id: string; name: string } | null;
  hasFinal?: boolean;
  landlordName?: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  cancelledAt: string | null;
  expiresAt: string;
  sentBy: { id: string; name: string };
  sentTo: string;
  signature: { typedName: string; signedAt: string } | null;
  smsSent?: boolean;
}

function LeaseSigningDialog({
  tenancy,
  who,
  canUpdate,
  canEditSettings,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  canUpdate: boolean;
  canEditSettings: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const reqKey = ['tenancy-signature-requests', tenancy.id] as const;
  const [busyPdfId, setBusyPdfId] = useState<string | null>(null);
  const [busyFinalId, setBusyFinalId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [countersignReq, setCountersignReq] = useState<StaffSignatureRequestItem | null>(null);
  const [cancelSignedReq, setCancelSignedReq] = useState<StaffSignatureRequestItem | null>(null);

  const orgQuery = useQuery({
    queryKey: ['organization'],
    queryFn: () => api.get<DataEnvelope<Organization>>('/organization').then((r) => r.data),
  });
  const templatesQuery = useQuery({
    queryKey: ['lease-templates', { includeArchived: false }],
    queryFn: () => api.get<DataEnvelope<LeaseTemplate[]>>('/lease-templates').then((r) => r.data),
  });
  const requestsQuery = useQuery({
    queryKey: reqKey,
    queryFn: () =>
      api
        .get<DataEnvelope<StaffSignatureRequestItem[]>>(
          `/tenancies/${tenancy.id}/signature-requests`,
        )
        .then((r) => r.data),
  });

  const eSignEnabled = orgQuery.data?.leases?.eSignEnabled ?? false;
  const defaultTemplate = (templatesQuery.data ?? []).find((t) => t.isDefault) ?? null;
  const effectiveTemplateLabel = tenancy.leaseTemplate
    ? tenancy.leaseTemplate.name
    : defaultTemplate
      ? `${defaultTemplate.name} (organisation default)`
      : 'KodiHQ built-in clauses';
  const requests = requestsQuery.data ?? [];
  const hasOpen = requests.some((r) => r.status === 'SENT' || r.status === 'VIEWED');
  const hasSigned = requests.some((r) => r.status === 'SIGNED');
  const hasCompleted = requests.some((r) => r.status === 'COMPLETED');
  const cannotSend = hasOpen || hasSigned || hasCompleted;

  const send = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<StaffSignatureRequestItem>>(
          `/tenancies/${tenancy.id}/signature-requests`,
          { kind: 'LEASE' },
        )
        .then((r) => r.data),
    onSuccess: async (created) => {
      toast.saved(
        created.smsSent === false
          ? 'Lease signing request created, but SMS could not be sent.'
          : `Lease sent to ${who} for signing.`,
      );
      await queryClient.invalidateQueries({ queryKey: reqKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const resend = useMutation({
    mutationFn: (rid: string) =>
      api.post<DataEnvelope<{ id: string; smsSent: boolean }>>(
        `/tenancies/${tenancy.id}/signature-requests/${rid}/resend`,
        {},
      ),
    onSuccess: async (res) => {
      toast.saved(
        res.data.smsSent ? 'Signing link resent by SMS.' : 'Could not send SMS. Try again later.',
      );
      await queryClient.invalidateQueries({ queryKey: reqKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const cancel = useMutation({
    mutationFn: (rid: string) =>
      api.post(`/tenancies/${tenancy.id}/signature-requests/${rid}/cancel`, {}),
    onSuccess: async () => {
      toast.saved('Signature request cancelled.');
      setCancelSignedReq(null);
      await queryClient.invalidateQueries({ queryKey: reqKey });
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const openStoredPdf = async (rid: string) => {
    setBusyPdfId(rid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/signature-requests/${rid}/pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Lease${unitLabel}-sent.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyPdfId(null);
    }
  };

  const downloadFinalPdf = async (rid: string) => {
    setBusyFinalId(rid);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/signature-requests/${rid}/final-pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Signed-Lease${unitLabel}.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setBusyFinalId(null);
    }
  };

  const previewCurrentPdf = async () => {
    setPreviewing(true);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/lease/pdf`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Lease${unitLabel}-preview.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <Sheet title={`Lease signing — ${who}`} onClose={onClose}>
      <div style={{ display: 'grid', gap: '0.9rem' }}>
        {!orgQuery.isPending && !eSignEnabled ? (
          <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.4rem' }}>
            <strong>Electronic lease signing is switched off</strong>
            <p className="ad__sub" style={{ margin: 0 }}>
              An owner needs to switch it on before leases can be sent for electronic signing.
            </p>
            {canEditSettings ? (
              <div>
                <Link to="/app/settings/organization" className="nx-btn nx-btn--sm" onClick={onClose}>
                  Open Settings → Leases
                </Link>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.55rem' }}>
            <div className="ad__sub">
              Template to be used: <strong>{effectiveTemplateLabel}</strong>
            </div>
            <div className="bl__headbtns">
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={previewing}
                onClick={() => void previewCurrentPdf()}
              >
                {previewing ? 'Preparing preview…' : 'Preview lease PDF'}
              </button>
              {canUpdate ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm nx-btn--primary"
                  disabled={send.isPending || cannotSend}
                  onClick={() => send.mutate()}
                >
                  {send.isPending
                    ? 'Sending…'
                    : hasCompleted
                      ? 'Lease e-signed'
                      : hasSigned
                        ? 'Awaiting counter-signature'
                        : hasOpen
                          ? 'Open request exists'
                          : 'Send lease for signing'}
                </button>
              ) : null}
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <strong>Signing requests</strong>
          {requestsQuery.isPending ? <p className="ad__sub">Loading…</p> : null}
          {requestsQuery.isError ? (
            <p className="ad__error" role="alert" style={{ margin: 0 }}>
              {portfolioErrorMessage(requestsQuery.error)}
            </p>
          ) : null}
          {requestsQuery.isSuccess && requests.length === 0 ? (
            <p className="ad__muted" style={{ margin: 0 }}>
              No signing requests sent for this tenancy yet.
            </p>
          ) : null}
          {requests.map((r) => {
            const isOpen = r.status === 'SENT' || r.status === 'VIEWED';
            const eSignPaused = !orgQuery.isPending && !eSignEnabled;
            const rowPaused = eSignPaused && (isOpen || r.status === 'SIGNED');
            return (
              <div
                key={r.id}
                className="ag__card"
                style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{r.status}</strong>
                  <span className="ad__sub">Sent {formatDateTime(r.sentAt)}</span>
                </div>
                <div className="ad__sub">
                  Sent by {r.sentBy.name || 'Staff'} to {r.sentTo} · Expires {formatDateTime(r.expiresAt)}
                </div>
                {r.viewedAt ? (
                  <div className="ad__sub">Opened {formatDateTime(r.viewedAt)}</div>
                ) : null}
                {r.signature ? (
                  <div className="ad__sub">
                    Signed by <strong>{r.signature.typedName}</strong> on{' '}
                    {formatDateTime(r.signature.signedAt)}
                  </div>
                ) : null}
                {r.countersignedAt ? (
                  <div className="ad__sub">
                    Counter-signed by <strong>{r.countersignedBy?.name || 'Staff'}</strong> on{' '}
                    {formatDateTime(r.countersignedAt)}
                  </div>
                ) : null}
                {r.declinedAt ? (
                  <div className="ad__sub">
                    Declined {formatDateTime(r.declinedAt)}
                    {r.declineReason ? ` — "${r.declineReason}"` : ''}
                  </div>
                ) : null}
                {rowPaused ? (
                  <div className="ad__sub">Paused: e-signing is switched off.</div>
                ) : null}
                <div className="bl__headbtns" style={{ marginTop: '0.25rem' }}>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    disabled={busyPdfId === r.id}
                    onClick={() => void openStoredPdf(r.id)}
                  >
                    {busyPdfId === r.id ? 'Opening…' : 'View sent PDF'}
                  </button>
                  {r.status === 'COMPLETED' && r.hasFinal ? (
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm nx-btn--primary"
                      disabled={busyFinalId === r.id}
                      onClick={() => void downloadFinalPdf(r.id)}
                    >
                      {busyFinalId === r.id ? 'Downloading…' : 'Download signed lease'}
                    </button>
                  ) : null}
                  {canUpdate && r.status === 'SIGNED' ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm nx-btn--primary"
                        disabled={eSignPaused}
                        onClick={() => setCountersignReq(r)}
                      >
                        Counter-sign
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={cancel.isPending}
                        onClick={() => setCancelSignedReq(r)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : null}
                  {canUpdate && isOpen ? (
                    <>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={resend.isPending || eSignPaused}
                        onClick={() => resend.mutate(r.id)}
                      >
                        Resend SMS
                      </button>
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        disabled={cancel.isPending}
                        onClick={() => cancel.mutate(r.id)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {countersignReq ? (
        <CountersignLeaseDialog
          tenancy={tenancy}
          request={countersignReq}
          behalfOf={countersignReq.landlordName || orgQuery.data?.name || 'the landlord'}
          onOpenFrozenPdf={() => void openStoredPdf(countersignReq.id)}
          openingFrozenPdf={busyPdfId === countersignReq.id}
          onClose={() => setCountersignReq(null)}
          onDone={async () => {
            await queryClient.invalidateQueries({ queryKey: reqKey });
            await onDone();
            setCountersignReq(null);
          }}
        />
      ) : null}

      {cancelSignedReq ? (
        <ConfirmDialog
          verb="Cancel"
          what={`the signed lease for ${who}`}
          consequence="The tenant has already signed this lease. They will be texted and notified that it was cancelled, and their signature stays on record as evidence."
          busy={cancel.isPending}
          onClose={() => setCancelSignedReq(null)}
          onConfirm={() => cancel.mutate(cancelSignedReq.id)}
        />
      ) : null}
    </Sheet>
  );
}

function CountersignLeaseDialog({
  tenancy,
  request,
  behalfOf,
  documentKind = 'LEASE',
  onOpenFrozenPdf,
  openingFrozenPdf,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  request: { id: string; signature: { typedName: string; signedAt: string } | null };
  behalfOf: string;
  documentKind?: 'LEASE' | 'RENEWAL' | 'ADDENDUM';
  onOpenFrozenPdf: () => void;
  openingFrozenPdf: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const isAddendum = documentKind === 'ADDENDUM';
  const noun = isAddendum ? 'addendum' : 'lease';
  const [consent, setConsent] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [drawnSignature, setDrawnSignature] = useState<string | undefined>(undefined);
  const [padError, setPadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const countersign = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ id: string; status: 'COMPLETED'; smsSent: boolean }>>(
          `/tenancies/${tenancy.id}/signature-requests/${request.id}/countersign`,
          {
            consent,
            typedName: typedName.trim(),
            drawnSignature,
          },
        )
        .then((r) => r.data),
    onSuccess: async (res) => {
      toast.saved(
        isAddendum
          ? res.smsSent
            ? 'Addendum counter-signed. The final signed addendum is saved and the tenant has been texted.'
            : 'Addendum counter-signed and saved, but the SMS to the tenant could not be sent.'
          : res.smsSent
            ? 'Lease counter-signed. The final signed lease is locked and the tenant has been texted.'
            : 'Lease counter-signed and locked, but the SMS to the tenant could not be sent.',
      );
      await onDone();
    },
    onError: (err) => {
      setError(portfolioErrorMessage(err));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!consent) {
      setError('Tick the consent box before counter-signing.');
      return;
    }
    const cleanName = typedName.trim();
    if (cleanName.length < 2 || cleanName.length > 100) {
      setError('Enter your full name (2–100 characters).');
      return;
    }
    setError(null);
    countersign.mutate();
  };

  return (
    <Sheet
      title={isAddendum ? 'Counter-sign addendum' : 'Counter-sign lease'}
      busy={countersign.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={countersign.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="countersign-lease-form"
            className="nx-btn nx-btn--primary"
            disabled={countersign.isPending || !consent || typedName.trim().length < 2}
          >
            {countersign.isPending
              ? 'Counter-signing…'
              : isAddendum
                ? 'Counter-sign addendum'
                : 'Counter-sign lease'}
          </button>
        </>
      }
    >
      <form id="countersign-lease-form" className="pf__dialogform" onSubmit={submit} noValidate>
        {request.signature ? (
          <div className="ag__card" style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}>
            <div>
              Tenant signed as <strong>{request.signature.typedName}</strong>
            </div>
            <div className="ad__sub">Signed {formatDateTime(request.signature.signedAt)}</div>
            <div>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={openingFrozenPdf}
                onClick={onOpenFrozenPdf}
              >
                {openingFrozenPdf ? 'Opening…' : `Open the ${noun} they signed`}
              </button>
            </div>
          </div>
        ) : null}

        <label className="fld__check">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              setError(null);
            }}
          />
          <span>
            I sign this {noun} for {behalfOf}, and I understand this has the same effect as signing
            on paper
          </span>
        </label>

        <Field id="countersign-name" label="Your full name">
          <input
            id="countersign-name"
            type="text"
            maxLength={100}
            value={typedName}
            placeholder="Enter your full name"
            onChange={(e) => {
              setTypedName(e.target.value);
              setError(null);
            }}
          />
        </Field>

        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <span className="ad__sub">Optional drawn signature</span>
          <SignaturePad
            disabled={countersign.isPending}
            onChange={(png, err) => {
              setDrawnSignature(png);
              setPadError(err);
            }}
          />
          {padError ? (
            <p className="nx-sheet__error" role="alert">
              {padError}
            </p>
          ) : null}
        </div>

        <p className="ad__sub" style={{ margin: 0 }}>
          You will be asked for a one-time confirmation code to complete counter-signing.
        </p>

        {error ? (
          <p className="nx-sheet__error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

function LeaseTemplateDialog({
  tenancy,
  who,
  canUpdate,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  canUpdate: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<string>(tenancy.leaseTemplate?.id ?? '');
  const [previewing, setPreviewing] = useState(false);

  const templatesQuery = useQuery({
    queryKey: ['lease-templates', { includeArchived: false }],
    queryFn: () =>
      api.get<DataEnvelope<LeaseTemplate[]>>('/lease-templates').then((r) => r.data),
  });

  const templates = templatesQuery.data ?? [];
  const defaultTemplate = templates.find((tpl) => tpl.isDefault) ?? null;

  const save = useMutation({
    mutationFn: (templateId: string | null) =>
      api.put(`/tenancies/${tenancy.id}/lease-template`, { templateId }),
    onSuccess: async () => {
      toast.saved(`Lease template updated for ${who}.`);
      await onDone();
      onClose();
    },
    onError: (err) => toast.failed(portfolioErrorMessage(err)),
  });

  const previewPdf = async () => {
    setPreviewing(true);
    try {
      const qs = selectedId ? `?templateId=${encodeURIComponent(selectedId)}` : '';
      const blob = await api.blob(`/tenancies/${tenancy.id}/lease/pdf${qs}`);
      const unitLabel = tenancy.unit?.number ? `-${tenancy.unit.number}` : '';
      saveBlob(blob, `Lease${unitLabel}-preview.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setPreviewing(false);
    }
  };

  return (
    <Sheet title={`Lease template — ${who}`} onClose={onClose}>
      <div style={{ display: 'grid', gap: '0.85rem' }}>
        <div className="fld">
          <label htmlFor="tenancy-lease-template">Lease template</label>
          <select
            id="tenancy-lease-template"
            className="ad__select"
            value={selectedId}
            disabled={!canUpdate || save.isPending || templatesQuery.isPending}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            <option value="">
              {defaultTemplate
                ? `Organisation default (${defaultTemplate.name})`
                : 'Organisation default (Built-in clauses)'}
            </option>
            {tenancy.leaseTemplate &&
            !templates.some((tpl) => tpl.id === tenancy.leaseTemplate!.id) ? (
              <option value={tenancy.leaseTemplate.id}>
                {tenancy.leaseTemplate.name} (archived)
              </option>
            ) : null}
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
                {tpl.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </select>
          {templatesQuery.isError ? (
            <p className="ad__error" role="alert" style={{ margin: 0 }}>
              Couldn’t load your lease templates. {portfolioErrorMessage(templatesQuery.error)}
            </p>
          ) : null}
        </div>

        <div>
          <button
            type="button"
            className="nx-btn nx-btn--sm"
            disabled={previewing}
            onClick={() => void previewPdf()}
          >
            {previewing ? 'Preparing preview…' : 'Preview lease PDF'}
          </button>
        </div>

        <div className="nx-sheet__actions">
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
          {canUpdate ? (
            <button
              type="button"
              className="nx-btn nx-btn--primary"
              disabled={save.isPending}
              onClick={() => save.mutate(selectedId || null)}
            >
              {save.isPending ? 'Saving…' : 'Save template'}
            </button>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}

/** Notice: the expected last day. Can be given again to change the date. */
function NoticeDialog({ tenancy, who, onClose, onDone }: {
  tenancy: TenancyLike;
  who: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const form = useForm<'endDate'>({ endDate: tenancy.status === 'NOTICE' && tenancy.endDate ? tenancy.endDate : '' });

  const give = useMutation({
    mutationFn: (endDate: string) => api.post(`/tenancies/${tenancy.id}/notice`, { endDate }),
    onSuccess: async (_r, endDate) => {
      toast.saved(`${who} is on notice to leave on ${formatDay(endDate)}.`);
      await onDone();
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, { fields: ['endDate'], describe: portfolioErrorMessage });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const endDate = form.values.endDate;
    const error = !isDay(endDate) ? 'Choose the date they expect to leave.'
      : endDate < tenancy.startDate ? `Must be on or after the move-in date (${formatDay(tenancy.startDate)}).` : null;
    form.setErrors(error ? { endDate: error } : {});
    form.setGeneral(null);
    if (!error) give.mutate(endDate);
  };

  return (
    <Sheet
      title={tenancy.status === 'NOTICE' ? `Change notice — ${who}` : `Give notice — ${who}`}
      busy={give.isPending}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={give.isPending}>Cancel</button>
          <button type="submit" form="notice-form" className="nx-btn nx-btn--primary" disabled={give.isPending}>
            {give.isPending ? 'Saving…' : 'Save notice'}
          </button>
        </>
      )}
    >
      <form id="notice-form" className="pf__dialogform" onSubmit={submit} noValidate>
        <p className="ad__muted">The unit shows as on notice until they move out. Notice can be withdrawn.</p>
        <Field id="nt-end" label="Expected move-out date" error={form.errors.endDate}>
          <input id="nt-end" type="date" min={tenancy.startDate} value={form.values.endDate}
            onChange={(e) => form.set('endDate', e.target.value)} aria-invalid={Boolean(form.errors.endDate)} />
        </Field>
        {form.general ? <p className="nx-sheet__error" role="alert">{form.general}</p> : null}
      </form>
    </Sheet>
  );
}

/** Move-out: the actual last day (≥ the start) and why. Ends the tenancy; the unit is vacant again. */
function MoveOutDialog({ tenancy, who, onClose, onDone }: {
  tenancy: TenancyLike;
  who: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const today = todayInNairobi();
  const form = useForm<'endDate' | 'reason'>({
    endDate: tenancy.status === 'NOTICE' && tenancy.endDate ? tenancy.endDate : today,
    reason: '',
  });

  const moveOut = useMutation({
    mutationFn: (body: { endDate: string; reason?: string }) => api.post(`/tenancies/${tenancy.id}/move-out`, body),
    onSuccess: async (_r, body) => {
      toast.saved(`${who} moved out on ${formatDay(body.endDate)}.`);
      await onDone();
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, { fields: ['endDate', 'reason'], describe: portfolioErrorMessage });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { endDate, reason } = form.values;
    const error = !isDay(endDate) ? 'Choose the day they moved out.'
      : endDate < tenancy.startDate ? `Must be on or after the move-in date (${formatDay(tenancy.startDate)}).` : null;
    form.setErrors(error ? { endDate: error } : {});
    form.setGeneral(null);
    if (!error) moveOut.mutate({ endDate, reason: optional(reason) });
  };

  return (
    <Sheet
      title={`Move out — ${who}`}
      busy={moveOut.isPending}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={moveOut.isPending}>Cancel</button>
          <button type="submit" form="moveout-form" className="nx-btn nx-btn--primary" disabled={moveOut.isPending}>
            {moveOut.isPending ? 'Saving…' : 'Move out'}
          </button>
        </>
      )}
    >
      <form id="moveout-form" className="pf__dialogform" onSubmit={submit} noValidate>
        <p className="ad__muted">Ends the tenancy and makes the unit vacant. Settle the deposit afterwards from the tenant’s page (Deposits).</p>
        <Field id="mo-end" label="Move-out date" error={form.errors.endDate}>
          <input id="mo-end" type="date" min={tenancy.startDate} value={form.values.endDate}
            onChange={(e) => form.set('endDate', e.target.value)} aria-invalid={Boolean(form.errors.endDate)} />
        </Field>
        <Field id="mo-reason" label="Reason" error={form.errors.reason} optional>
          <textarea id="mo-reason" rows={2} value={form.values.reason} onChange={(e) => form.set('reason', e.target.value)}
            placeholder="e.g. Relocated for work" />
        </Field>
        {form.general ? <p className="nx-sheet__error" role="alert">{form.general}</p> : null}
      </form>
    </Sheet>
  );
}

function SignedLeaseDialog({
  tenancy,
  who,
  canUpdate,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  canUpdate: boolean;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const attach = useMutation({
    mutationFn: async (selected: File) => {
      const uploaded = await uploadFile('LEASE_DOCUMENT', selected);
      return api.post(`/tenancies/${tenancy.id}/lease-document`, { uploadId: uploaded.id });
    },
    onSuccess: async () => {
      toast.saved(`Signed lease attached for ${who}.`);
      await onDone();
      onClose();
    },
    onError: (err) => {
      setError(uploadErrorMessage(err, portfolioErrorMessage));
    },
  });

  const downloadExisting = async () => {
    setDownloading(true);
    try {
      const blob = await api.blob(`/tenancies/${tenancy.id}/lease-document`);
      const ext = blob.type === 'application/pdf' ? 'pdf' : 'jpg';
      saveBlob(blob, `Signed-Lease-${tenancy.unit?.number ?? tenancy.id}.${ext}`, blob.type);
    } catch (err) {
      toast.failed(portfolioErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!file) {
      setError('Choose a signed lease PDF or photo scan to upload.');
      return;
    }
    setError(null);
    attach.mutate(file);
  };

  const isLockedESigned = Boolean(tenancy.leaseESigned);

  return (
    <Sheet
      title={`Signed lease — ${who}`}
      busy={attach.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={attach.isPending}>
            Close
          </button>
          {canUpdate && !isLockedESigned ? (
            <button
              type="submit"
              form="signed-lease-form"
              className="nx-btn nx-btn--primary"
              disabled={attach.isPending || !file}
            >
              {attach.isPending
                ? 'Uploading…'
                : tenancy.hasSignedLease
                  ? 'Replace signed lease'
                  : 'Attach signed lease'}
            </button>
          ) : null}
        </>
      }
    >
      <form id="signed-lease-form" className="pf__dialogform" onSubmit={submit} noValidate>
        {isLockedESigned ? (
          <div className="ag__card" style={{ padding: '0.75rem', display: 'grid', gap: '0.35rem' }}>
            <div>
              <span className="ad__badge ad__badge--ok">E-signed lease — locked</span>
            </div>
            <p className="ad__muted" style={{ margin: 0 }}>
              This lease was electronically signed by both sides and cannot be replaced with an
              uploaded file.
            </p>
          </div>
        ) : (
          <p className="ad__muted">
            Store the executed lease scan (PDF or photo up to 10 MB). Once attached, both staff and
            the tenant can download it from their portal.
          </p>
        )}
        {tenancy.hasSignedLease ? (
          <div>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              onClick={downloadExisting}
              disabled={downloading}
            >
              {downloading ? 'Downloading…' : 'Download current signed lease'}
            </button>
          </div>
        ) : null}
        {canUpdate && !isLockedESigned ? (
          <Field id="lease-file" label={tenancy.hasSignedLease ? 'Upload replacement file' : 'Signed lease file (PDF or photo)'}>
            <input
              id="lease-file"
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setError(null);
              }}
            />
          </Field>
        ) : null}
        {error ? (
          <p className="nx-sheet__error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}

/** Own notice period (0–365 days), or empty to clear back to the organisation default. */
function NoticePeriodDialog({
  tenancy,
  who,
  onClose,
  onDone,
}: {
  tenancy: TenancyLike;
  who: string;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const orgDays = tenancy.orgNoticeDays ?? 30;
  const form = useForm<'noticeDays'>({
    noticeDays:
      tenancy.noticeDays !== null && tenancy.noticeDays !== undefined
        ? String(tenancy.noticeDays)
        : '',
  });

  const save = useMutation({
    mutationFn: (noticeDays: number | null) =>
      api.patch(`/tenancies/${tenancy.id}`, { noticeDays }),
    onSuccess: async (_r, noticeDays) => {
      toast.saved(
        noticeDays === null
          ? `${who}’s notice period now uses the organisation’s (${orgDays} days).`
          : `${who}’s notice period is now ${noticeDays} ${noticeDays === 1 ? 'day' : 'days'}.`,
      );
      await onDone();
      onClose();
    },
    onError: (error) => {
      const { fieldErrors, general } = splitFormError(error, {
        fields: ['noticeDays'],
        describe: portfolioErrorMessage,
      });
      form.setErrors(fieldErrors);
      form.setGeneral(general);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const checked = checkOwnNoticeDays(form.values.noticeDays);
    if (!checked.ok) {
      form.setErrors({ noticeDays: checked.error });
      form.setGeneral(null);
      return;
    }
    form.setErrors({});
    form.setGeneral(null);
    save.mutate(checked.noticeDays);
  };

  return (
    <Sheet
      title={`Notice period — ${who}`}
      busy={save.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="notice-period-form"
            className="nx-btn nx-btn--primary"
            disabled={save.isPending}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <form id="notice-period-form" className="pf__dialogform" onSubmit={submit} noValidate>
        <p className="ad__muted">
          Set a minimum notice period for this tenancy, or leave it blank to use the organisation’s
          default ({orgDays} {orgDays === 1 ? 'day' : 'days'}).
        </p>
        <Field id="np-days" label="Notice period (days)" error={form.errors.noticeDays} optional>
          <input
            id="np-days"
            type="text"
            inputMode="numeric"
            maxLength={3}
            value={form.values.noticeDays}
            placeholder={`Use the organisation’s (${orgDays} ${orgDays === 1 ? 'day' : 'days'})`}
            onChange={(e) => form.set('noticeDays', e.target.value)}
            aria-invalid={Boolean(form.errors.noticeDays)}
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



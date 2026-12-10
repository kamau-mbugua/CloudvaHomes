import { useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { formatDateTime, formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import {
  downloadPartnerCommissionCsv,
  partnerErrorMessage,
  useAdminPartners,
  useAdminReferrals,
  useCancelManualPolicy,
  useCreatePartner,
  useDownloadManualReferral,
  usePartnerCommission,
  useRecordManualPayment,
  useRecordManualPolicy,
  useRecordReferralOutcome,
  useRotatePartnerInboundKey,
  useRotatePartnerSigningSecret,
  useTogglePartner,
  useUpdatePartner,
  type AdminReferralRowView,
  type CommissionReportView,
  type FinancialPartnerView,
  type FinancialProduct,
  type LandlordRepaymentMode,
  type PartnerConnectionKind,
  type PartnerLicenceAuthority,
} from './partnersApi';

function adminProductLabel(product: FinancialProduct): string {
  if (product === 'LANDLORD_FINANCING') return 'Landlord financing';
  if (product === 'RENT_GUARANTEE_INSURANCE') return 'Rent guarantee';
  if (product === 'CONTENTS_INSURANCE') return 'Contents insurance';
  return product === 'DEPOSIT_FINANCING' ? 'Deposit financing' : 'Rent advance';
}

function isInsuranceProduct(product: FinancialProduct): boolean {
  return product === 'CONTENTS_INSURANCE' || product === 'RENT_GUARANTEE_INSURANCE';
}

export interface OneTimeSecretBannerProps {
  label: string;
  value: string;
  onDismiss: () => void;
}

export function OneTimeSecretBanner({ label, value, onDismiss }: OneTimeSecretBannerProps) {
  return (
    <div
      className="ad__warn"
      role="status"
      style={{ display: 'grid', gap: '0.5rem', padding: '1rem' }}
    >
      <strong>{label} — shown once</strong>
      <p style={{ margin: 0 }}>
        Copy this value now and share it securely with the partner. KodiHQ cannot show it again.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        <code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{value}</code>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

export interface AdminReferralsTableProps {
  referrals: AdminReferralRowView[];
  busyId: string | null;
  onDownload: (id: string) => void;
  onOpenOutcome: (row: AdminReferralRowView) => void;
  onOpenPayment?: (row: AdminReferralRowView) => void;
  onOpenPolicy?: (row: AdminReferralRowView) => void;
  onOpenCancelPolicy?: (row: AdminReferralRowView) => void;
}

export function AdminReferralsTable({
  referrals,
  busyId,
  onDownload,
  onOpenOutcome,
  onOpenPayment,
  onOpenPolicy,
  onOpenCancelPolicy,
}: AdminReferralsTableProps) {
  if (referrals.length === 0) {
    return <EmptyState title="No referrals yet" detail="Tenant referrals will appear here once submitted." />;
  }

  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>Created</th>
          <th>Partner</th>
          <th>Product</th>
          <th>Status</th>
          <th>Reference</th>
          <th>Payment / Policy</th>
          <th>Commission</th>
          <th style={{ textAlign: 'right' }}>Actions</th>
        </tr>
      </thead>
      <tbody>
        {referrals.map((r) => (
          <tr key={r.id}>
            <td>{formatDateTime(r.createdAt)}</td>
            <td>
              {r.partnerName}{' '}
              <span className="ad__sub">({r.partnerConnection})</span>
            </td>
            <td>{adminProductLabel(r.product)}</td>
            <td>
              <span className="pill">{r.status}</span>
              {r.partnerConnection === 'MANUAL' && r.consentWithdrawnAt ? (
                <div className="ad__sub">
                  Consent withdrawn {formatDay(r.consentWithdrawnAt.slice(0, 10))}
                </div>
              ) : null}
              {r.lastError ? <div className="ad__sub">{r.lastError}</div> : null}
            </td>
            <td>{r.partnerReference ?? '—'}</td>
            <td>
              {r.policy ? (
                <div>
                  <div className="num">{r.policy.policyNumber}</div>
                  <div className="ad__sub">
                    {formatDay(r.policy.coverStart)} to {formatDay(r.policy.coverEnd)} ·{' '}
                    {r.policy.status === 'CANCELLED'
                      ? 'Cancelled'
                      : r.policy.status === 'EXPIRED'
                        ? 'Expired'
                        : 'Active'}
                  </div>
                </div>
              ) : r.paymentAmount !== undefined && r.paymentAmount !== null ? (
                <div>
                  <div className="num">
                    {formatKES(r.paymentAmount)} · {r.paymentReference ?? '—'}
                  </div>
                  <div className="ad__sub">
                    {r.paymentPaidAt ? formatDay(r.paymentPaidAt) : ''}
                    {r.paymentReversed
                      ? ' · Payment reversed'
                      : r.paymentReceived
                        ? ' · Received'
                        : r.notReceivedDays !== undefined && r.notReceivedDays !== null
                          ? ` · Not received (${r.notReceivedDays} days)`
                          : ' · Waiting'}
                  </div>
                  {r.repaymentPlan ? (
                    <div className="ad__sub">
                      Plan ({r.repaymentPlan.status}):{' '}
                      <span className="num">{formatKES(r.repaymentPlan.collectedMinor)}</span>{' '}
                      collected,{' '}
                      <span className="num">{formatKES(r.repaymentPlan.remainingMinor)}</span>{' '}
                      remaining
                      {r.repaymentPlan.lenderPayments.length > 0
                        ? ` · ${r.repaymentPlan.lenderPayments.length} lender payment${r.repaymentPlan.lenderPayments.length === 1 ? '' : 's'} (${r.repaymentPlan.lenderPayments.filter((lp) => lp.status === 'PAID').length} paid)`
                        : ''}
                    </div>
                  ) : null}
                </div>
              ) : (
                '—'
              )}
            </td>
            <td>
              {r.commissionAmount !== undefined && r.commissionAmount !== null ? (
                <div>
                  <div className="num">{formatKES(r.commissionAmount)}</div>
                  <div className="ad__sub">
                    {r.commissionSource === 'REPORTED' ? 'Reported' : 'Revenue share'}
                  </div>
                </div>
              ) : (
                '—'
              )}
            </td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                {r.partnerConnection === 'MANUAL' ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busyId === r.id}
                    onClick={() => onDownload(r.id)}
                  >
                    Download
                  </button>
                ) : null}
                {r.status === 'SENT' || r.status === 'APPROVED' ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busyId === r.id}
                    onClick={() => onOpenOutcome(r)}
                  >
                    Record outcome
                  </button>
                ) : null}
                {r.partnerConnection === 'MANUAL' &&
                !isInsuranceProduct(r.product) &&
                r.status === 'APPROVED' &&
                onOpenPayment ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busyId === r.id}
                    onClick={() => onOpenPayment(r)}
                  >
                    Record payment
                  </button>
                ) : null}
                {r.partnerConnection === 'MANUAL' &&
                isInsuranceProduct(r.product) &&
                r.status === 'APPROVED' &&
                onOpenPolicy ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busyId === r.id}
                    onClick={() => onOpenPolicy(r)}
                  >
                    Record policy
                  </button>
                ) : null}
                {r.partnerConnection === 'MANUAL' &&
                isInsuranceProduct(r.product) &&
                r.status === 'ISSUED' &&
                r.policy &&
                !r.policy.cancelledOn &&
                onOpenCancelPolicy ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    disabled={busyId === r.id}
                    onClick={() => onOpenCancelPolicy(r)}
                  >
                    Cancel policy
                  </button>
                ) : null}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function AdminCommissionTable({ report }: { report: CommissionReportView }) {
  if (report.rows.length === 0) {
    return (
      <EmptyState
        title="No paid referrals in this period"
        detail="Commission rows appear once partners report payments."
      />
    );
  }

  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>Month</th>
          <th>Partner</th>
          <th style={{ textAlign: 'right' }}>Referrals paid or issued</th>
          <th style={{ textAlign: 'right' }}>Amount reported</th>
          <th style={{ textAlign: 'right' }}>Amount received</th>
          <th style={{ textAlign: 'right' }}>Commission (reported)</th>
          <th style={{ textAlign: 'right' }}>Commission (rev. share)</th>
          <th style={{ textAlign: 'right' }}>Total commission</th>
        </tr>
      </thead>
      <tbody>
        {report.rows.map((r) => (
          <tr key={`${r.partnerId}-${r.month}`}>
            <td>{r.month}</td>
            <td>{r.partnerName}</td>
            <td className="num" style={{ textAlign: 'right' }}>{r.referralsPaid}</td>
            <td className="num" style={{ textAlign: 'right' }}>{formatKES(r.amountReported)}</td>
            <td className="num" style={{ textAlign: 'right' }}>{formatKES(r.amountReceived)}</td>
            <td className="num" style={{ textAlign: 'right' }}>{formatKES(r.commissionReported)}</td>
            <td className="num" style={{ textAlign: 'right' }}>{formatKES(r.commissionRevenueShare)}</td>
            <td className="num" style={{ textAlign: 'right' }}>
              <strong>{formatKES(r.commissionTotal)}</strong>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function defaultMonthRange(): { from: string; to: string } {
  const now = new Date();
  const to = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const start = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const from = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
  return { from, to };
}

export function AdminPartnersPage() {
  const initialRange = defaultMonthRange();
  const [tab, setTab] = useState<'partners' | 'referrals' | 'commission'>('partners');
  const [oneTimeSecret, setOneTimeSecret] = useState<{ label: string; value: string } | null>(null);
  const [editing, setEditing] = useState<FinancialPartnerView | 'new' | null>(null);
  const [filterPartnerId, setFilterPartnerId] = useState('');
  const [filterProduct, setFilterProduct] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [outcomeTarget, setOutcomeTarget] = useState<AdminReferralRowView | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<AdminReferralRowView | null>(null);
  const [policyTarget, setPolicyTarget] = useState<AdminReferralRowView | null>(null);
  const [cancelPolicyTarget, setCancelPolicyTarget] = useState<AdminReferralRowView | null>(null);
  const [commFrom, setCommFrom] = useState(initialRange.from);
  const [commTo, setCommTo] = useState(initialRange.to);

  const toast = useToast();
  const partnersQ = useAdminPartners();
  const referralsQ = useAdminReferrals(
    filterPartnerId || undefined,
    filterStatus || undefined,
    filterProduct || undefined,
  );
  const commissionQ = usePartnerCommission(commFrom, commTo, tab === 'commission');
  const toggleMut = useTogglePartner();
  const secretMut = useRotatePartnerSigningSecret();
  const keyMut = useRotatePartnerInboundKey();
  const downloadMut = useDownloadManualReferral();

  async function onToggle(p: FinancialPartnerView) {
    try {
      await toggleMut.mutateAsync({ id: p.id, enable: !p.enabled });
      toast.saved(p.enabled ? `Disabled ${p.name}.` : `Enabled ${p.name}.`);
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  async function onRotateSecret(p: FinancialPartnerView) {
    try {
      const res = await secretMut.mutateAsync(p.id);
      setOneTimeSecret({
        label: `New signing secret for ${p.name}`,
        value: res.data.signingSecret,
      });
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  async function onRotateKey(p: FinancialPartnerView) {
    try {
      const res = await keyMut.mutateAsync(p.id);
      setOneTimeSecret({
        label: `New partner API key for ${p.name}`,
        value: res.data.apiKey,
      });
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  async function onDownloadReferral(id: string) {
    try {
      const res = await downloadMut.mutateAsync(id);
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `referral-${id}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.saved('Referral downloaded and marked as sent.');
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  const partners = partnersQ.data?.data ?? [];

  return (
    <div className="pg" style={{ display: 'grid', gap: '1rem' }}>
      <div className="pf__tabsrow">
        <div className="pf__tabs" role="tablist" aria-label="Financial partners">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'partners'}
            className="pf__tab"
            onClick={() => setTab('partners')}
          >
            Partners
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'referrals'}
            className="pf__tab"
            onClick={() => setTab('referrals')}
          >
            Referrals
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'commission'}
            className="pf__tab"
            onClick={() => setTab('commission')}
          >
            Commission
          </button>
        </div>
        {tab === 'partners' ? (
          <button type="button" className="btn btn--pri" onClick={() => setEditing('new')}>
            Add partner
          </button>
        ) : null}
      </div>

      {oneTimeSecret ? (
        <OneTimeSecretBanner
          label={oneTimeSecret.label}
          value={oneTimeSecret.value}
          onDismiss={() => setOneTimeSecret(null)}
        />
      ) : null}

      {editing ? (
        <PartnerEditorCard
          partner={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {tab === 'partners' ? (
        <div className="ad__tablewrap">
          {partnersQ.isLoading ? (
            <TableSkeleton rows={4} label="Loading partners" />
          ) : partners.length === 0 ? (
            <EmptyState
              title="No financial partners yet"
              detail="Add a licensed partner for Rent Advance to begin configuring offers."
            />
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>Partner</th>
                  <th>Connection</th>
                  <th>Licence</th>
                  <th>Range</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {partners.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      <div className="ad__sub">{adminProductLabel(p.product)}</div>
                    </td>
                    <td>
                      {p.connection}
                      {p.inboundKeyPrefix ? (
                        <div className="ad__sub">Key: {p.inboundKeyPrefix}…</div>
                      ) : null}
                    </td>
                    <td>
                      {p.licenceAuthority && p.licenceNumber
                        ? `${p.licenceAuthority} · ${p.licenceNumber}`
                        : 'Missing'}
                    </td>
                    <td className="num">
                      {formatKES(p.minAmount)} – {formatKES(p.maxAmount)}
                    </td>
                    <td>
                      <span className={`pill ${p.enabled ? 'pill--ok' : ''}`}>
                        {p.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => setEditing(p)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={toggleMut.isPending}
                          onClick={() => onToggle(p)}
                        >
                          {p.enabled ? 'Disable' : 'Enable'}
                        </button>
                        {p.connection === 'API' ? (
                          <>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={secretMut.isPending}
                              onClick={() => onRotateSecret(p)}
                            >
                              New signing secret
                            </button>
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={keyMut.isPending}
                              onClick={() => onRotateKey(p)}
                            >
                              New partner key
                            </button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'referrals' ? (
        <div className="ad__tablewrap" style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
            <select
              className="inp"
              aria-label="Filter by partner"
              value={filterPartnerId}
              onChange={(e) => setFilterPartnerId(e.target.value)}
            >
              <option value="">All partners</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              className="inp"
              aria-label="Filter by product"
              value={filterProduct}
              onChange={(e) => setFilterProduct(e.target.value)}
            >
              <option value="">All products</option>
              <option value="RENT_ADVANCE">Rent advance</option>
              <option value="DEPOSIT_FINANCING">Deposit financing</option>
              <option value="CONTENTS_INSURANCE">Contents insurance</option>
              <option value="RENT_GUARANTEE_INSURANCE">Rent guarantee</option>
              <option value="LANDLORD_FINANCING">Landlord financing</option>
            </select>
            <select
              className="inp"
              aria-label="Filter by status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
            >
              <option value="">All statuses</option>
              {[
                'PENDING',
                'SENT',
                'APPROVED',
                'PAID',
                'ISSUED',
                'DECLINED',
                'EXPIRED',
                'FAILED',
                'WITHDRAWN',
              ].map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          {referralsQ.isLoading ? (
            <TableSkeleton rows={4} label="Loading referrals" />
          ) : (
            <AdminReferralsTable
              referrals={referralsQ.data?.data ?? []}
              busyId={downloadMut.isPending ? 'busy' : null}
              onDownload={onDownloadReferral}
              onOpenOutcome={setOutcomeTarget}
              onOpenPayment={setPaymentTarget}
              onOpenPolicy={setPolicyTarget}
              onOpenCancelPolicy={setCancelPolicyTarget}
            />
          )}
        </div>
      ) : (
        <div className="ad__tablewrap" style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
            <label className="fld" style={{ margin: 0 }}>
              <span>From</span>
              <input
                type="month"
                className="inp"
                value={commFrom}
                onChange={(e) => setCommFrom(e.target.value)}
              />
            </label>
            <label className="fld" style={{ margin: 0 }}>
              <span>To</span>
              <input
                type="month"
                className="inp"
                value={commTo}
                onChange={(e) => setCommTo(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={async () => {
                try {
                  await downloadPartnerCommissionCsv(commFrom, commTo);
                } catch (err) {
                  toast.failed(partnerErrorMessage(err));
                }
              }}
            >
              Download CSV
            </button>
          </div>
          {commissionQ.isLoading ? (
            <TableSkeleton rows={4} label="Loading commission report" />
          ) : commissionQ.isError ? (
            <p className="ad__error" role="alert">
              {partnerErrorMessage(commissionQ.error)}
            </p>
          ) : commissionQ.data?.data ? (
            <AdminCommissionTable report={commissionQ.data.data} />
          ) : null}
        </div>
      )}

      {outcomeTarget ? (
        <RecordOutcomeCard referral={outcomeTarget} onClose={() => setOutcomeTarget(null)} />
      ) : null}
      {paymentTarget ? (
        <RecordManualPaymentCard referral={paymentTarget} onClose={() => setPaymentTarget(null)} />
      ) : null}
      {policyTarget ? (
        <RecordManualPolicyCard referral={policyTarget} onClose={() => setPolicyTarget(null)} />
      ) : null}
      {cancelPolicyTarget ? (
        <CancelManualPolicyCard
          referral={cancelPolicyTarget}
          onClose={() => setCancelPolicyTarget(null)}
        />
      ) : null}
    </div>
  );
}

function RecordManualPolicyCard({
  referral,
  onClose,
}: {
  referral: AdminReferralRowView;
  onClose: () => void;
}) {
  const toast = useToast();
  const mut = useRecordManualPolicy();
  const [policyNumber, setPolicyNumber] = useState('');
  const [coverStart, setCoverStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [coverEnd, setCoverEnd] = useState('');
  const [premiumKes, setPremiumKes] = useState('');
  const [sumInsuredKes, setSumInsuredKes] = useState('');
  const [commissionKes, setCommissionKes] = useState('');

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const premium = Math.round(Number(premiumKes) * 100);
      const sumInsured =
        sumInsuredKes.trim() !== '' ? Math.round(Number(sumInsuredKes) * 100) : undefined;
      const commission =
        commissionKes.trim() !== '' ? Math.round(Number(commissionKes) * 100) : undefined;
      await mut.mutateAsync({
        id: referral.id,
        policyNumber: policyNumber.trim(),
        coverStart,
        coverEnd,
        premium,
        sumInsured,
        commission,
      });
      toast.saved('Insurance policy recorded.');
      onClose();
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  return (
    <form className="ag__card" onSubmit={onSubmit} style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
      <h3>Record policy — {referral.partnerName}</h3>
      <div className="fm__grid">
        <label className="fld">
          <span>Policy number</span>
          <input
            className="inp"
            required
            value={policyNumber}
            onChange={(e) => setPolicyNumber(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Cover start</span>
          <input
            type="date"
            className="inp"
            required
            value={coverStart}
            onChange={(e) => setCoverStart(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Cover end</span>
          <input
            type="date"
            className="inp"
            required
            value={coverEnd}
            onChange={(e) => setCoverEnd(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Premium (KES)</span>
          <input
            type="number"
            min="1"
            step="0.01"
            className="inp"
            required
            value={premiumKes}
            onChange={(e) => setPremiumKes(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Sum insured (KES, optional)</span>
          <input
            type="number"
            min="1"
            step="0.01"
            className="inp"
            value={sumInsuredKes}
            onChange={(e) => setSumInsuredKes(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Commission (KES, optional)</span>
          <input
            type="number"
            min="0"
            step="0.01"
            className="inp"
            value={commissionKes}
            onChange={(e) => setCommissionKes(e.target.value)}
          />
        </label>
      </div>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button type="submit" className="btn btn--pri" disabled={mut.isPending}>
          {mut.isPending ? 'Recording…' : 'Record policy'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function CancelManualPolicyCard({
  referral,
  onClose,
}: {
  referral: AdminReferralRowView;
  onClose: () => void;
}) {
  const toast = useToast();
  const mut = useCancelManualPolicy();
  const [cancelledOn, setCancelledOn] = useState(() => new Date().toISOString().slice(0, 10));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await mut.mutateAsync({ id: referral.id, cancelledOn });
      toast.saved('Insurance policy cancelled.');
      onClose();
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  return (
    <form className="ag__card" onSubmit={onSubmit} style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
      <h3>Cancel policy — {referral.policy?.policyNumber ?? referral.partnerName}</h3>
      <label className="fld">
        <span>Cancellation date</span>
        <input
          type="date"
          className="inp"
          required
          value={cancelledOn}
          onChange={(e) => setCancelledOn(e.target.value)}
        />
      </label>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button type="submit" className="btn btn--pri" disabled={mut.isPending}>
          {mut.isPending ? 'Cancelling…' : 'Cancel policy'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RecordManualPaymentCard({
  referral,
  onClose,
}: {
  referral: AdminReferralRowView;
  onClose: () => void;
}) {
  const toast = useToast();
  const mut = useRecordManualPayment();
  const [amountKes, setAmountKes] = useState('');
  const [reference, setReference] = useState('');
  const [paidAt, setPaidAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [commissionKes, setCommissionKes] = useState('');

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const amount = Math.round(Number(amountKes) * 100);
      const commission =
        commissionKes.trim() !== '' ? Math.round(Number(commissionKes) * 100) : undefined;
      await mut.mutateAsync({
        id: referral.id,
        amount,
        reference: reference.trim(),
        paidAt,
        commission,
      });
      toast.saved('Partner payment recorded.');
      onClose();
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  return (
    <form className="ag__card" onSubmit={onSubmit} style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
      <h3>Record payment — {referral.partnerName}</h3>
      <div className="fm__grid">
        <label className="fld">
          <span>Amount paid (KES)</span>
          <input
            className="inp"
            type="number"
            min="1"
            step="0.01"
            required
            value={amountKes}
            onChange={(e) => setAmountKes(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Payment reference (M-Pesa / bank code)</span>
          <input
            className="inp"
            required
            minLength={6}
            maxLength={40}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Date paid</span>
          <input
            className="inp"
            type="date"
            required
            value={paidAt}
            onChange={(e) => setPaidAt(e.target.value)}
          />
        </label>
        <label className="fld">
          <span>Commission (KES, optional — defaults to revenue share)</span>
          <input
            className="inp"
            type="number"
            min="0"
            step="0.01"
            value={commissionKes}
            onChange={(e) => setCommissionKes(e.target.value)}
          />
        </label>
      </div>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button type="submit" className="btn btn--pri" disabled={mut.isPending}>
          {mut.isPending ? 'Recording…' : 'Record payment'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function PartnerProductSelect({
  value,
  disabled,
  onChange,
}: {
  value: FinancialProduct;
  disabled?: boolean;
  onChange: (product: FinancialProduct) => void;
}) {
  return (
    <label className="ad__field">
      <span>Product</span>
      <select
        className="inp"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as FinancialProduct)}
      >
        <option value="RENT_ADVANCE">Rent advance</option>
        <option value="DEPOSIT_FINANCING">Deposit financing</option>
        <option value="CONTENTS_INSURANCE">Contents insurance</option>
        <option value="RENT_GUARANTEE_INSURANCE">Rent guarantee</option>
        <option value="LANDLORD_FINANCING">Landlord financing</option>
      </select>
    </label>
  );
}

export function PartnerEditorFields({
  product,
  isNew,
  name,
  connection,
  licenceAuthority,
  licenceNumber,
  lenderName,
  privacyPolicyUrl,
  minShillings,
  maxShillings,
  revenueShareBps,
  endpointUrl,
  costSummary,
  repaymentTerms,
  landlordRepayment = 'DIRECT',
  withdrawalStopsDeductions = true,
  paybillShortcode = '',
  paybillAccount = '',
  bankName = '',
  bankAccountNumber = '',
  bankAccountName = '',
  onName,
  onProduct,
  onConnection,
  onLicenceAuthority,
  onLicenceNumber,
  onLenderName,
  onPrivacyPolicyUrl,
  onMinShillings,
  onMaxShillings,
  onRevenueShareBps,
  onEndpointUrl,
  onCostSummary,
  onRepaymentTerms,
  onLandlordRepayment,
  onWithdrawalStopsDeductions,
  onPaybillShortcode,
  onPaybillAccount,
  onBankName,
  onBankAccountNumber,
  onBankAccountName,
}: {
  product: FinancialProduct;
  isNew: boolean;
  name: string;
  connection: PartnerConnectionKind;
  licenceAuthority: PartnerLicenceAuthority;
  licenceNumber: string;
  lenderName: string;
  privacyPolicyUrl: string;
  minShillings: string;
  maxShillings: string;
  revenueShareBps: string;
  endpointUrl: string;
  costSummary: string;
  repaymentTerms: string;
  landlordRepayment?: LandlordRepaymentMode;
  withdrawalStopsDeductions?: boolean;
  paybillShortcode?: string;
  paybillAccount?: string;
  bankName?: string;
  bankAccountNumber?: string;
  bankAccountName?: string;
  onName: (v: string) => void;
  onProduct: (v: FinancialProduct) => void;
  onConnection: (v: PartnerConnectionKind) => void;
  onLicenceAuthority: (v: PartnerLicenceAuthority) => void;
  onLicenceNumber: (v: string) => void;
  onLenderName: (v: string) => void;
  onPrivacyPolicyUrl: (v: string) => void;
  onMinShillings: (v: string) => void;
  onMaxShillings: (v: string) => void;
  onRevenueShareBps: (v: string) => void;
  onEndpointUrl: (v: string) => void;
  onCostSummary: (v: string) => void;
  onRepaymentTerms: (v: string) => void;
  onLandlordRepayment?: (v: LandlordRepaymentMode) => void;
  onWithdrawalStopsDeductions?: (v: boolean) => void;
  onPaybillShortcode?: (v: string) => void;
  onPaybillAccount?: (v: string) => void;
  onBankName?: (v: string) => void;
  onBankAccountNumber?: (v: string) => void;
  onBankAccountName?: (v: string) => void;
}) {
  const isInsurance = isInsuranceProduct(product);
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
        <label className="ad__field">
          <span>Partner name</span>
          <input className="inp" required value={name} onChange={(e) => onName(e.target.value)} />
        </label>
        <PartnerProductSelect value={product} disabled={!isNew} onChange={onProduct} />
        <label className="ad__field">
          <span>Connection</span>
          <select
            className="inp"
            value={connection}
            onChange={(e) => onConnection(e.target.value as PartnerConnectionKind)}
          >
            <option value="API">API</option>
            <option value="MANUAL">Manual</option>
            <option value="SIMULATED">Simulated</option>
          </select>
        </label>
        <label className="ad__field">
          <span>Licence authority</span>
          <select
            className="inp"
            value={licenceAuthority}
            onChange={(e) => onLicenceAuthority(e.target.value as PartnerLicenceAuthority)}
          >
            <option value="CBK">CBK</option>
            <option value="IRA">IRA</option>
          </select>
        </label>
        <label className="ad__field">
          <span>Licence number</span>
          <input
            className="inp"
            value={licenceNumber}
            onChange={(e) => onLicenceNumber(e.target.value)}
          />
        </label>
        <label className="ad__field">
          <span>{isInsurance ? 'Insurer or agent' : 'Lender name (shown to tenants)'}</span>
          <input
            className="inp"
            value={lenderName}
            onChange={(e) => onLenderName(e.target.value)}
          />
        </label>
        <label className="ad__field">
          <span>Privacy policy URL (HTTPS)</span>
          <input
            className="inp"
            value={privacyPolicyUrl}
            onChange={(e) => onPrivacyPolicyUrl(e.target.value)}
          />
        </label>
        {!isInsurance ? (
          <>
            <label className="ad__field">
              <span>Min amount (KES)</span>
              <input
                className="inp"
                type="number"
                min={0}
                value={minShillings}
                onChange={(e) => onMinShillings(e.target.value)}
              />
            </label>
            <label className="ad__field">
              <span>Max amount (KES)</span>
              <input
                className="inp"
                type="number"
                min={0}
                value={maxShillings}
                onChange={(e) => onMaxShillings(e.target.value)}
              />
            </label>
          </>
        ) : null}
        <label className="ad__field">
          <span>Revenue share (bps)</span>
          <input
            className="inp"
            type="number"
            min={0}
            max={10000}
            value={revenueShareBps}
            onChange={(e) => onRevenueShareBps(e.target.value)}
          />
        </label>
        {connection === 'API' ? (
          <label className="ad__field">
            <span>Webhook endpoint URL (HTTPS)</span>
            <input
              className="inp"
              value={endpointUrl}
              onChange={(e) => onEndpointUrl(e.target.value)}
            />
          </label>
        ) : null}
      </div>
      <label className="ad__field">
        <span>{isInsurance ? 'Premium summary' : 'Cost summary'}</span>
        <input
          className="inp"
          value={costSummary}
          onChange={(e) => onCostSummary(e.target.value)}
        />
      </label>
      <label className="ad__field">
        <span>{isInsurance ? "What's covered" : 'Repayment terms'}</span>
        <input
          className="inp"
          value={repaymentTerms}
          onChange={(e) => onRepaymentTerms(e.target.value)}
        />
      </label>
      {product === 'LANDLORD_FINANCING' ? (
        <div
          style={{
            border: '1px solid var(--nx-border, #e2e8f0)',
            borderRadius: 6,
            padding: '0.75rem',
            display: 'grid',
            gap: '0.75rem',
          }}
        >
          <label className="ad__field">
            <span>Landlord repayment</span>
            <select
              className="inp"
              value={landlordRepayment}
              onChange={(e) => onLandlordRepayment?.(e.target.value as LandlordRepaymentMode)}
            >
              <option value="DIRECT">Direct (landlord repays lender directly)</option>
              <option value="FROM_REMITTANCES" disabled={connection === 'MANUAL'}>
                From remittances (deducted from agency remittances)
              </option>
            </select>
            {connection === 'MANUAL' ? (
              <span className="hint">Manual partners cannot use repayment from remittances.</span>
            ) : null}
          </label>
          {landlordRepayment === 'FROM_REMITTANCES' ? (
            <>
              <label className="tm__toggle">
                <input
                  type="checkbox"
                  checked={withdrawalStopsDeductions}
                  onChange={(e) => onWithdrawalStopsDeductions?.(e.target.checked)}
                />
                <span>
                  <strong>Withdrawing consent stops deductions</strong>
                  <span className="ad__muted">
                    Unticking this (deductions continue until repaid) requires Legal approval before
                    enabling the lender.
                  </span>
                </span>
              </label>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '0.75rem',
                }}
              >
                <label className="ad__field">
                  <span>M-Pesa paybill shortcode</span>
                  <input
                    className="inp"
                    value={paybillShortcode}
                    onChange={(e) => onPaybillShortcode?.(e.target.value)}
                  />
                </label>
                <label className="ad__field">
                  <span>M-Pesa paybill account</span>
                  <input
                    className="inp"
                    value={paybillAccount}
                    onChange={(e) => onPaybillAccount?.(e.target.value)}
                  />
                </label>
                <label className="ad__field">
                  <span>Bank name</span>
                  <input
                    className="inp"
                    value={bankName}
                    onChange={(e) => onBankName?.(e.target.value)}
                  />
                </label>
                <label className="ad__field">
                  <span>Bank account number</span>
                  <input
                    className="inp"
                    value={bankAccountNumber}
                    onChange={(e) => onBankAccountNumber?.(e.target.value)}
                  />
                </label>
                <label className="ad__field">
                  <span>Bank account name</span>
                  <input
                    className="inp"
                    value={bankAccountName}
                    onChange={(e) => onBankAccountName?.(e.target.value)}
                  />
                </label>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function PartnerEditorCard({
  partner,
  onClose,
}: {
  partner: FinancialPartnerView | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const createMut = useCreatePartner();
  const updateMut = useUpdatePartner();

  const [name, setName] = useState(partner?.name ?? '');
  const [product, setProduct] = useState<FinancialProduct>(partner?.product ?? 'RENT_ADVANCE');
  const [connection, setConnection] = useState<PartnerConnectionKind>(partner?.connection ?? 'API');
  const [licenceAuthority, setLicenceAuthority] = useState<PartnerLicenceAuthority>(
    partner?.licenceAuthority ?? 'CBK',
  );
  const [licenceNumber, setLicenceNumber] = useState(partner?.licenceNumber ?? '');
  const [lenderName, setLenderName] = useState(partner?.lenderName ?? '');
  const [costSummary, setCostSummary] = useState(partner?.costSummary ?? '');
  const [repaymentTerms, setRepaymentTerms] = useState(partner?.repaymentTerms ?? '');
  const [privacyPolicyUrl, setPrivacyPolicyUrl] = useState(partner?.privacyPolicyUrl ?? '');
  const [endpointUrl, setEndpointUrl] = useState(partner?.endpointUrl ?? '');
  const [minShillings, setMinShillings] = useState(
    partner ? String(Math.round(partner.minAmount / 100)) : '5000',
  );
  const [maxShillings, setMaxShillings] = useState(
    partner ? String(Math.round(partner.maxAmount / 100)) : '100000',
  );
  const [revenueShareBps, setRevenueShareBps] = useState(String(partner?.revenueShareBps ?? 0));
  const [landlordRepayment, setLandlordRepayment] = useState<LandlordRepaymentMode>(
    partner?.landlordRepayment ?? 'DIRECT',
  );
  const [withdrawalStopsDeductions, setWithdrawalStopsDeductions] = useState<boolean>(
    partner?.withdrawalStopsDeductions ?? true,
  );
  const [paybillShortcode, setPaybillShortcode] = useState(partner?.paybillShortcode ?? '');
  const [paybillAccount, setPaybillAccount] = useState(partner?.paybillAccount ?? '');
  const [bankName, setBankName] = useState(partner?.bankName ?? '');
  const [bankAccountNumber, setBankAccountNumber] = useState(partner?.bankAccountNumber ?? '');
  const [bankAccountName, setBankAccountName] = useState(partner?.bankAccountName ?? '');

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const isInsurance = isInsuranceProduct(product);
    const body = {
      name,
      ...(partner ? {} : { product }),
      connection,
      licenceAuthority,
      licenceNumber: licenceNumber || null,
      lenderName: lenderName || null,
      costSummary: costSummary || null,
      repaymentTerms: repaymentTerms || null,
      privacyPolicyUrl: privacyPolicyUrl || null,
      endpointUrl: connection === 'API' ? endpointUrl || null : null,
      minAmount: isInsurance ? 0 : Math.max(0, Math.round(Number(minShillings) * 100)),
      maxAmount: isInsurance ? 0 : Math.max(0, Math.round(Number(maxShillings) * 100)),
      revenueShareBps: Math.max(0, Math.round(Number(revenueShareBps))),
      ...(product === 'LANDLORD_FINANCING'
        ? {
            landlordRepayment,
            withdrawalStopsDeductions,
            paybillShortcode: paybillShortcode || null,
            paybillAccount: paybillAccount || null,
            bankName: bankName || null,
            bankAccountNumber: bankAccountNumber || null,
            bankAccountName: bankAccountName || null,
          }
        : {}),
    };
    const needsStepUp =
      Boolean(partner) &&
      product === 'LANDLORD_FINANCING' &&
      (landlordRepayment !== (partner?.landlordRepayment ?? 'DIRECT') ||
        withdrawalStopsDeductions !== (partner?.withdrawalStopsDeductions ?? true));
    try {
      if (partner) {
        await updateMut.mutateAsync({ id: partner.id, body, stepUp: needsStepUp });
        toast.saved('Partner updated.');
      } else {
        await createMut.mutateAsync(body);
        toast.saved('Partner created.');
      }
      onClose();
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  const busy = createMut.isPending || updateMut.isPending;

  return (
    <form
      onSubmit={onSubmit}
      className="ad__tablewrap"
      style={{ padding: '1.25rem', display: 'grid', gap: '0.75rem' }}
    >
      <h3 style={{ margin: 0 }}>{partner ? `Edit ${partner.name}` : 'New financial partner'}</h3>
      <PartnerEditorFields
        product={product}
        isNew={!partner}
        name={name}
        connection={connection}
        licenceAuthority={licenceAuthority}
        licenceNumber={licenceNumber}
        lenderName={lenderName}
        privacyPolicyUrl={privacyPolicyUrl}
        minShillings={minShillings}
        maxShillings={maxShillings}
        revenueShareBps={revenueShareBps}
        endpointUrl={endpointUrl}
        costSummary={costSummary}
        repaymentTerms={repaymentTerms}
        landlordRepayment={landlordRepayment}
        withdrawalStopsDeductions={withdrawalStopsDeductions}
        paybillShortcode={paybillShortcode}
        paybillAccount={paybillAccount}
        bankName={bankName}
        bankAccountNumber={bankAccountNumber}
        bankAccountName={bankAccountName}
        onName={setName}
        onLandlordRepayment={setLandlordRepayment}
        onWithdrawalStopsDeductions={setWithdrawalStopsDeductions}
        onPaybillShortcode={setPaybillShortcode}
        onPaybillAccount={setPaybillAccount}
        onBankName={setBankName}
        onBankAccountNumber={setBankAccountNumber}
        onBankAccountName={setBankAccountName}
        onProduct={(next) => {
          setProduct(next);
          if (!partner) {
            setLicenceAuthority(isInsuranceProduct(next) ? 'IRA' : 'CBK');
          }
        }}
        onConnection={setConnection}
        onLicenceAuthority={setLicenceAuthority}
        onLicenceNumber={setLicenceNumber}
        onLenderName={setLenderName}
        onPrivacyPolicyUrl={setPrivacyPolicyUrl}
        onMinShillings={setMinShillings}
        onMaxShillings={setMaxShillings}
        onRevenueShareBps={setRevenueShareBps}
        onEndpointUrl={setEndpointUrl}
        onCostSummary={setCostSummary}
        onRepaymentTerms={setRepaymentTerms}
      />
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button type="submit" className="btn btn--pri" disabled={busy}>
          {busy ? 'Saving…' : 'Save partner'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RecordOutcomeCard({
  referral,
  onClose,
}: {
  referral: AdminReferralRowView;
  onClose: () => void;
}) {
  const toast = useToast();
  const mut = useRecordReferralOutcome();
  const [status, setStatus] = useState<'APPROVED' | 'DECLINED' | 'EXPIRED'>('APPROVED');
  const [reference, setReference] = useState(referral.partnerReference ?? '');
  const [link, setLink] = useState(referral.partnerLink ?? '');
  const [message, setMessage] = useState(referral.partnerMessage ?? '');

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await mut.mutateAsync({
        id: referral.id,
        status,
        reference: reference || undefined,
        link: link || undefined,
        message: message || undefined,
      });
      toast.saved('Referral outcome recorded.');
      onClose();
    } catch (err) {
      toast.failed(partnerErrorMessage(err));
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="ad__tablewrap"
      style={{ padding: '1.25rem', display: 'grid', gap: '0.75rem' }}
    >
      <h4 style={{ margin: 0 }}>Record outcome for referral</h4>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem' }}>
        <label className="ad__field">
          <span>Outcome</span>
          <select
            className="inp"
            value={status}
            onChange={(e) => setStatus(e.target.value as 'APPROVED' | 'DECLINED' | 'EXPIRED')}
          >
            <option value="APPROVED">Approved</option>
            <option value="DECLINED">Declined</option>
            <option value="EXPIRED">Expired</option>
          </select>
        </label>
        <label className="ad__field">
          <span>Partner reference</span>
          <input className="inp" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <label className="ad__field">
          <span>Partner acceptance link (HTTPS)</span>
          <input className="inp" value={link} onChange={(e) => setLink(e.target.value)} />
        </label>
      </div>
      <label className="ad__field">
        <span>Message to tenant (optional, max 280 chars)</span>
        <input
          className="inp"
          maxLength={280}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <button type="submit" className="btn btn--pri" disabled={mut.isPending}>
          {mut.isPending ? 'Saving…' : 'Save outcome'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={mut.isPending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

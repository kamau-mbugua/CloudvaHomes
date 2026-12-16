import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { parseShillingsToMinor } from './ownerPartnerRules';

export interface OwnerPartnerOfferView {
  product: 'LANDLORD_FINANCING';
  agencyName: string;
  lenderName: string;
  licenceAuthority: string | null;
  licenceNumber: string | null;
  costSummary: string | null;
  repaymentTerms: string | null;
  privacyPolicyUrl: string | null;
  minAmount: number;
  maxAmount: number;
}

export interface OwnerPartnerRequestView {
  id: string;
  product: 'LANDLORD_FINANCING';
  agencyName: string;
  lenderName: string;
  licenceAuthority: string | null;
  licenceNumber: string | null;
  costSummary: string | null;
  repaymentTerms: string | null;
  privacyPolicyUrl: string | null;
  minAmount: number;
  maxAmount: number;
  requestedAt: string;
  expiresAt: string;
}

export interface OwnerPartnerReferralView {
  id: string;
  product: 'LANDLORD_FINANCING';
  lenderName: string;
  status: string;
  partnerLink: string | null;
  partnerMessage: string | null;
  paymentAmount: number | null;
  paymentPaidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerRepaymentPlanView {
  id: string;
  lenderName: string;
  installmentMinor: number;
  totalMinor: number;
  collectedMinor: number;
  remainingMinor: number;
  startPeriod: string;
  status: 'ACTIVE' | 'COMPLETED' | 'ENDED' | 'STOPPED';
  withdrawalStopsDeductions: boolean;
}

export interface OwnerPartnerOffersResponse {
  offers: OwnerPartnerOfferView[];
  requests: OwnerPartnerRequestView[];
  referrals: OwnerPartnerReferralView[];
  repaymentPlan?: OwnerRepaymentPlanView | null;
}

export interface LandlordFinancingReferralDataView {
  fullName: string;
  landlordKind: 'INDIVIDUAL' | 'COMPANY';
  phone: string;
  email: string | null;
  agencyName: string;
  agencyPhone: string | null;
  agencyEmail: string | null;
  requestedAmountMinor: number;
  managedSince: string;
  properties: number;
  units: number;
  occupiedUnits: number;
  remittances12m: { period: string; netMinor: number }[];
}

export interface OwnerPartnerPreviewResponse {
  product: 'LANDLORD_FINANCING';
  requestId: string | null;
  showAgencySeesAnswer: boolean;
  agencyName: string;
  partner: {
    lenderName: string;
    licenceAuthority: string | null;
    licenceNumber: string | null;
    costSummary: string | null;
    repaymentTerms: string | null;
    privacyPolicyUrl: string | null;
    minAmount: number;
    maxAmount: number;
  };
  consent: {
    version: string;
    text: string;
  };
  data: LandlordFinancingReferralDataView;
}

export interface OwnerConsentView {
  id: string;
  product: 'LANDLORD_FINANCING';
  lenderName: string;
  givenAt: string;
  withdrawnAt: string | null;
  textVersion: string;
  landlordRepayment?: 'DIRECT' | 'FROM_REMITTANCES';
  withdrawalStopsDeductions?: boolean;
}

function ownerPartnerErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}

export function LandlordFinancingOfferCard({
  offer,
  onSeeOffer,
}: {
  offer: OwnerPartnerOfferView;
  onSeeOffer: () => void;
}) {
  return (
    <section className="ag__card" aria-label="Advance against your rent">
      <h3>Advance against your rent</h3>
      <p style={{ margin: '0.25rem 0' }}>
        <strong>{offer.lenderName}</strong>
        {offer.licenceAuthority && offer.licenceNumber ? (
          <span className="ad__muted">
            {' '}
            · Licensed by {offer.licenceAuthority} ({offer.licenceNumber})
          </span>
        ) : null}
      </p>
      <p className="ad__sub" style={{ margin: '0.25rem 0' }}>
        Amount range: <span className="num">{formatKES(offer.minAmount)}</span> to{' '}
        <span className="num">{formatKES(offer.maxAmount)}</span>
      </p>
      {offer.costSummary ? <p style={{ margin: '0.25rem 0' }}>{offer.costSummary}</p> : null}
      {offer.repaymentTerms ? (
        <p className="ad__muted" style={{ margin: '0.25rem 0' }}>
          {offer.repaymentTerms}
        </p>
      ) : null}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" className="nx-btn nx-btn--primary nx-btn--sm" onClick={onSeeOffer}>
          See offer
        </button>
        {offer.privacyPolicyUrl ? (
          <a href={offer.privacyPolicyUrl} target="_blank" rel="noreferrer" className="ad__link">
            Privacy policy
          </a>
        ) : null}
      </div>
    </section>
  );
}

export function LandlordFinancingRequestCard({
  request,
  busy,
  onReview,
  onDecline,
}: {
  request: OwnerPartnerRequestView;
  busy?: boolean;
  onReview: () => void;
  onDecline: () => void;
}) {
  return (
    <section className="ag__card" aria-label="Agency advance suggestion">
      <h3>
        {request.agencyName} suggests an advance from {request.lenderName}
      </h3>
      <p className="ad__sub" style={{ margin: '0.25rem 0' }}>
        {request.licenceAuthority && request.licenceNumber
          ? `Licensed by ${request.licenceAuthority} (${request.licenceNumber}) · `
          : ''}
        Range: <span className="num">{formatKES(request.minAmount)}</span> to{' '}
        <span className="num">{formatKES(request.maxAmount)}</span>
      </p>
      {request.costSummary ? <p style={{ margin: '0.25rem 0' }}>{request.costSummary}</p> : null}
      {request.repaymentTerms ? (
        <p className="ad__muted" style={{ margin: '0.25rem 0' }}>
          {request.repaymentTerms}
        </p>
      ) : null}
      <p className="hint" style={{ margin: '0.25rem 0' }}>
        Expires on {formatDay(todayInNairobi(new Date(request.expiresAt)))}. {request.agencyName} will see whether you agree
        or decline.
      </p>
      <div style={{ display: 'flex', gap: 8, marginTop: '0.5rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="nx-btn nx-btn--primary nx-btn--sm"
          disabled={busy}
          onClick={onReview}
        >
          Review
        </button>
        <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={onDecline}>
          Decline
        </button>
      </div>
    </section>
  );
}

export function LandlordFinancingConsentContent({
  amountShillings,
  minMinor,
  maxMinor,
  preview,
  loadingPreview,
  previewError,
  busy,
  onAmountChange,
  onAgree,
  onCancel,
}: {
  amountShillings: string;
  minMinor: number;
  maxMinor: number;
  preview: OwnerPartnerPreviewResponse | null;
  loadingPreview?: boolean;
  previewError?: string | null;
  busy?: boolean;
  onAmountChange: (value: string) => void;
  onAgree: () => void;
  onCancel: () => void;
}) {
  const validMinor = parseShillingsToMinor(amountShillings, minMinor, maxMinor);
  const d = preview?.data;

  return (
    <section className="ag__card" aria-label="Review advance request">
      <h3>Review what will be shared</h3>

      <label className="fld">
        <span className="fld__label">Amount you are asking for (KES, whole shillings)</span>
        <input
          type="text"
          inputMode="numeric"
          value={amountShillings}
          onChange={(e) => onAmountChange(e.target.value)}
          placeholder={`${Math.round(minMinor / 100)}`}
        />
        <span className="hint">
          Enter a whole shilling amount between {formatKES(minMinor)} and {formatKES(maxMinor)}.
        </span>
      </label>

      {amountShillings.trim() !== '' && validMinor === null ? (
        <p className="ad__error" role="alert">
          Enter a whole shilling amount between {formatKES(minMinor)} and {formatKES(maxMinor)}.
        </p>
      ) : null}

      {previewError ? (
        <p className="ad__error" role="alert">
          {previewError}
        </p>
      ) : null}

      {loadingPreview ? <p className="ad__muted">Loading details…</p> : null}

      {preview && d ? (
        <div style={{ display: 'grid', gap: '0.75rem' }}>
          <dl className="pf__facts">
            <div>
              <dt>Name</dt>
              <dd>{d.fullName}</dd>
            </div>
            <div>
              <dt>Type</dt>
              <dd>{d.landlordKind === 'COMPANY' ? 'Company' : 'Individual'}</dd>
            </div>
            <div>
              <dt>Phone</dt>
              <dd className="num">{d.phone}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{d.email ?? '—'}</dd>
            </div>
            <div>
              <dt>Requested amount</dt>
              <dd className="num">{formatKES(d.requestedAmountMinor)}</dd>
            </div>
            <div>
              <dt>Agency</dt>
              <dd>
                {d.agencyName}
                {d.agencyPhone ? ` · ${d.agencyPhone}` : ''}
                {d.agencyEmail ? ` · ${d.agencyEmail}` : ''}
              </dd>
            </div>
            <div>
              <dt>Managed since</dt>
              <dd>{formatDay(d.managedSince)}</dd>
            </div>
            <div>
              <dt>Portfolio</dt>
              <dd>
                {d.properties} {d.properties === 1 ? 'property' : 'properties'} · {d.units}{' '}
                {d.units === 1 ? 'unit' : 'units'} ({d.occupiedUnits} let)
              </dd>
            </div>
          </dl>

          <div>
            <h4 style={{ margin: '0 0 0.35rem' }}>Rent remittances paid (last 12 months)</h4>
            <div className="ad__tablewrap">
              <table className="ad__table ad__table--compact">
                <thead>
                  <tr>
                    <th>Period</th>
                    <th className="num">Net paid</th>
                  </tr>
                </thead>
                <tbody>
                  {d.remittances12m.map((r) => (
                    <tr key={r.period}>
                      <td className="num">{r.period}</td>
                      <td className="num">{formatKES(r.netMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {preview.showAgencySeesAnswer ? (
            <p className="hint" style={{ margin: 0 }}>
              <strong>{preview.agencyName} will see whether you agree or decline.</strong>
            </p>
          ) : null}

          <p
            style={{
              margin: 0,
              padding: '0.6rem',
              background: 'var(--nx-surface-subtle, #f8fafc)',
              borderRadius: 6,
            }}
          >
            {preview.consent.text}
          </p>

          {preview.partner.privacyPolicyUrl ? (
            <p style={{ margin: 0 }}>
              <a
                href={preview.partner.privacyPolicyUrl}
                target="_blank"
                rel="noreferrer"
                className="ad__link"
              >
                {preview.partner.lenderName} privacy policy
              </a>
            </p>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, marginTop: '0.75rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="nx-btn nx-btn--primary nx-btn--sm"
          disabled={busy || validMinor === null || !preview}
          onClick={onAgree}
        >
          {busy ? 'Sending…' : 'Agree and send'}
        </button>
        <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function LandlordReferralStatusCard({
  referrals,
}: {
  referrals: OwnerPartnerReferralView[];
}) {
  if (referrals.length === 0) return null;

  return (
    <section className="ag__card" aria-label="Your advance requests">
      <h3>Your advance requests</h3>
      <div style={{ display: 'grid', gap: '0.5rem' }}>
        {referrals.map((r) => (
          <div
            key={r.id}
            style={{
              border: '1px solid var(--nx-border, #e2e8f0)',
              borderRadius: 6,
              padding: '0.6rem',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong>{r.lenderName}</strong>
              <span className="ad__badge ad__badge--neutral">{referralStatusLabel(r.status)}</span>
            </div>
            {r.partnerMessage ? <p style={{ margin: '0.25rem 0 0' }}>{r.partnerMessage}</p> : null}
            {r.status === 'APPROVED' && r.partnerLink ? (
              <p style={{ margin: '0.35rem 0 0' }}>
                <a href={r.partnerLink} target="_blank" rel="noreferrer" className="ad__link">
                  Continue with {r.lenderName}
                </a>
              </p>
            ) : null}
            {r.status === 'PAID' && r.paymentAmount !== null ? (
              <p className="ad__sub" style={{ margin: '0.25rem 0 0' }}>
                Paid <span className="num">{formatKES(r.paymentAmount)}</span>
                {r.paymentPaidAt ? ` on ${formatDay(r.paymentPaidAt)}` : ''}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function referralStatusLabel(status: string): string {
  switch (status) {
    case 'PENDING':
    case 'SENT':
      return 'Sent to lender';
    case 'APPROVED':
      return 'Approved';
    case 'PAID':
      return 'Paid';
    case 'DECLINED':
      return 'Declined';
    case 'EXPIRED':
      return 'Expired';
    case 'WITHDRAWN':
      return 'Withdrawn';
    default:
      return status;
  }
}

export function LandlordRepaymentPlanCard({ plan }: { plan: OwnerRepaymentPlanView }) {
  const statusLabel =
    plan.status === 'ACTIVE'
      ? 'Active'
      : plan.status === 'COMPLETED'
        ? 'Repaid'
        : plan.status === 'ENDED'
          ? 'Ended by lender'
          : 'Stopped';

  return (
    <section className="ag__card" aria-label="Advance repayment plan">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>Repayment plan · {plan.lenderName}</h3>
        <span className="ad__badge ad__badge--neutral">{statusLabel}</span>
      </div>
      <dl className="pf__facts" style={{ marginTop: '0.5rem' }}>
        <div>
          <dt>Monthly instalment</dt>
          <dd className="num">{formatKES(plan.installmentMinor)}</dd>
        </div>
        <div>
          <dt>Collected so far</dt>
          <dd className="num">{formatKES(plan.collectedMinor)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd className="num">{formatKES(plan.remainingMinor)}</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd className="num">{formatKES(plan.totalMinor)}</dd>
        </div>
      </dl>
      <p className="hint" style={{ margin: '0.35rem 0 0' }}>
        Changes apply from the next remittance drafted; a remittance already drafted keeps its
        deduction.
      </p>
    </section>
  );
}

export function LandlordConsentsCard({
  consents,
  busyId,
  onWithdraw,
}: {
  consents: OwnerConsentView[];
  busyId?: string | null;
  onWithdraw: (consentId: string) => void;
}) {
  if (consents.length === 0) return null;

  return (
    <section className="ag__card" aria-label="Your consents">
      <h3>Your consents</h3>
      <div style={{ display: 'grid', gap: '0.5rem' }}>
        {consents.map((c) => {
          const withdrawalNote =
            c.landlordRepayment === 'FROM_REMITTANCES' && !c.withdrawnAt
              ? c.withdrawalStopsDeductions !== false
                ? `Withdrawing stops deductions from your next remittance; you repay ${c.lenderName} directly.`
                : `Withdrawing stops further sharing of your details, but remittance deductions continue until ${c.lenderName} is repaid.`
              : null;
          return (
            <div
              key={c.id}
              style={{
                border: '1px solid var(--nx-border, #e2e8f0)',
                borderRadius: 6,
                padding: '0.6rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <strong>{c.lenderName}</strong>
                <p className="ad__sub" style={{ margin: '0.15rem 0 0' }}>
                  Agreed on {formatDay(todayInNairobi(new Date(c.givenAt)))}
                  {c.withdrawnAt ? ` · Withdrawn on ${formatDay(todayInNairobi(new Date(c.withdrawnAt)))}` : ''}
                </p>
                {withdrawalNote ? (
                  <p className="hint" style={{ margin: '0.2rem 0 0' }}>
                    {withdrawalNote}
                  </p>
                ) : null}
              </div>
              {!c.withdrawnAt ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={busyId === c.id}
                  onClick={() => onWithdraw(c.id)}
                >
                  {busyId === c.id ? 'Withdrawing…' : 'Withdraw'}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function OwnerDashboardPartnerOffers({ landlordId }: { landlordId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reviewing, setReviewing] = useState<{
    requestId?: string;
    minAmount: number;
    maxAmount: number;
  } | null>(null);
  const [amountShillings, setAmountShillings] = useState('');

  const offersKey = ['owner', landlordId, 'partner-offers'] as const;
  const consentsKey = ['owner', landlordId, 'partner-consents'] as const;

  const offersQuery = useQuery({
    queryKey: offersKey,
    queryFn: () =>
      api
        .get<DataEnvelope<OwnerPartnerOffersResponse>>(
          `/owner/landlords/${encodeURIComponent(landlordId)}/partner-offers`,
        )
        .then((r) => r.data),
  });

  const consentsQuery = useQuery({
    queryKey: consentsKey,
    queryFn: () =>
      api
        .get<DataEnvelope<OwnerConsentView[]>>(
          `/owner/landlords/${encodeURIComponent(landlordId)}/partner-consents`,
        )
        .then((r) => r.data),
  });

  const validMinor = reviewing
    ? parseShillingsToMinor(amountShillings, reviewing.minAmount, reviewing.maxAmount)
    : null;

  const previewQuery = useQuery({
    queryKey: ['owner', landlordId, 'partner-preview', validMinor, reviewing?.requestId ?? null],
    enabled: Boolean(reviewing && validMinor !== null),
    queryFn: () => {
      const qs = new URLSearchParams({
        product: 'LANDLORD_FINANCING',
        amount: String(validMinor),
      });
      if (reviewing?.requestId) qs.set('requestId', reviewing.requestId);
      return api
        .get<DataEnvelope<OwnerPartnerPreviewResponse>>(
          `/owner/landlords/${encodeURIComponent(landlordId)}/partner-offers/preview?${qs.toString()}`,
        )
        .then((r) => r.data);
    },
  });

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: offersKey }),
      qc.invalidateQueries({ queryKey: consentsKey }),
    ]);
  };

  const agreeMutation = useMutation({
    mutationFn: () =>
      api.post(`/owner/landlords/${encodeURIComponent(landlordId)}/partner-offers/referrals`, {
        product: 'LANDLORD_FINANCING',
        amount: String(validMinor),
        ...(reviewing?.requestId ? { requestId: reviewing.requestId } : {}),
      }),
    onSuccess: async () => {
      setReviewing(null);
      setAmountShillings('');
      await refresh();
      toast.saved('Your request has been sent to the lender.');
    },
    onError: (err) => toast.failed(ownerPartnerErrorMessage(err)),
  });

  const declineMutation = useMutation({
    mutationFn: (requestId: string) =>
      api.post(
        `/owner/landlords/${encodeURIComponent(landlordId)}/partner-offers/requests/${encodeURIComponent(requestId)}/decline`,
        {},
      ),
    onSuccess: async () => {
      await refresh();
      toast.saved('Request declined.');
    },
    onError: (err) => toast.failed(ownerPartnerErrorMessage(err)),
  });

  const withdrawMutation = useMutation({
    mutationFn: (consentId: string) =>
      api.post(
        `/owner/landlords/${encodeURIComponent(landlordId)}/partner-consents/${encodeURIComponent(consentId)}/withdraw`,
        {},
      ),
    onSuccess: async () => {
      await refresh();
      toast.saved('Consent withdrawn.');
    },
    onError: (err) => toast.failed(ownerPartnerErrorMessage(err)),
  });

  const offers = offersQuery.data?.offers ?? [];
  const requests = offersQuery.data?.requests ?? [];
  const referrals = offersQuery.data?.referrals ?? [];
  const repaymentPlan = offersQuery.data?.repaymentPlan ?? null;
  const consents = consentsQuery.data ?? [];

  const loadError = offersQuery.error ?? consentsQuery.error;
  if (loadError) {
    return (
      <p className="ad__error" role="alert">
        Couldn’t load your financing offers. {ownerPartnerErrorMessage(loadError)}
      </p>
    );
  }

  if (
    offers.length === 0 &&
    requests.length === 0 &&
    referrals.length === 0 &&
    !repaymentPlan &&
    consents.length === 0
  ) {
    return null;
  }

  return (
    <>
      {reviewing ? (
        <LandlordFinancingConsentContent
          amountShillings={amountShillings}
          minMinor={reviewing.minAmount}
          maxMinor={reviewing.maxAmount}
          preview={previewQuery.data ?? null}
          loadingPreview={previewQuery.isFetching}
          previewError={previewQuery.isError ? ownerPartnerErrorMessage(previewQuery.error) : null}
          busy={agreeMutation.isPending}
          onAmountChange={setAmountShillings}
          onAgree={() => agreeMutation.mutate()}
          onCancel={() => {
            setReviewing(null);
            setAmountShillings('');
          }}
        />
      ) : (
        <>
          {requests.map((r) => (
            <LandlordFinancingRequestCard
              key={r.id}
              request={r}
              busy={declineMutation.isPending}
              onReview={() => {
                setAmountShillings(String(Math.round(r.minAmount / 100)));
                setReviewing({ requestId: r.id, minAmount: r.minAmount, maxAmount: r.maxAmount });
              }}
              onDecline={() => declineMutation.mutate(r.id)}
            />
          ))}

          {requests.length === 0 &&
            offers.map((o) => (
              <LandlordFinancingOfferCard
                key={o.product}
                offer={o}
                onSeeOffer={() => {
                  setAmountShillings(String(Math.round(o.minAmount / 100)));
                  setReviewing({ minAmount: o.minAmount, maxAmount: o.maxAmount });
                }}
              />
            ))}
        </>
      )}

      {repaymentPlan ? <LandlordRepaymentPlanCard plan={repaymentPlan} /> : null}

      <LandlordReferralStatusCard referrals={referrals} />

      <LandlordConsentsCard
        consents={consents}
        busyId={withdrawMutation.isPending ? (withdrawMutation.variables ?? null) : null}
        onWithdraw={(id) => withdrawMutation.mutate(id)}
      />
    </>
  );
}

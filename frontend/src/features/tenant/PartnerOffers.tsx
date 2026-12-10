import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';
import { Sheet } from '../../components/Sheet';
import { keys } from './api';

export type FinancialProduct = 'RENT_ADVANCE' | 'DEPOSIT_FINANCING';

export type ReferralStatus =
  | 'PENDING'
  | 'SENT'
  | 'APPROVED'
  | 'PAID'
  | 'DECLINED'
  | 'EXPIRED'
  | 'FAILED'
  | 'WITHDRAWN';

export type PayToOption =
  | { kind: 'MPESA_PAYBILL'; paybill: string; account: string }
  | {
      kind: 'BANK_ACCOUNT';
      bankName: string;
      accountNumber: string;
      accountName: string | null;
      reference: string;
    };

export interface EligibleOfferInvoice {
  invoiceId: string;
  invoiceNumber: string;
  period: string;
  dueDate: string;
  amountMinor: number;
}

export interface TenantPartnerOffer {
  product: FinancialProduct;
  organizationName: string;
  lenderName: string;
  licenceAuthority: string | null;
  licenceNumber: string | null;
  costSummary: string | null;
  repaymentTerms: string | null;
  privacyPolicyUrl: string | null;
  minAmount: number;
  maxAmount: number;
  eligibleInvoices: EligibleOfferInvoice[];
}

export interface TenantReferral {
  id: string;
  invoiceId: string;
  product: FinancialProduct;
  lenderName: string;
  status: ReferralStatus;
  partnerReference: string | null;
  partnerLink: string | null;
  partnerMessage: string | null;
  paymentAmount?: number | null;
  paymentPaidAt?: string | null;
  paymentLinkedAt?: string | null;
  receiptNumber?: string | null;
  statusAt: string;
  createdAt: string;
}

export interface TenantOffersResponse {
  offers: TenantPartnerOffer[];
  referrals: TenantReferral[];
}

export interface RentAdvanceReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: number;
  dueDate: string;
  monthlyRentMinor: number;
  paymentHistory12m: {
    invoices: number;
    paidOnTime: number;
    paidLate: number;
    unpaid: number;
  };
  payTo?: PayToOption[];
}

export interface DepositFinancingReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: number;
  depositMinor: number;
  dueDate: string;
  moveInDate: string;
  monthlyRentMinor: number;
  leaseEndDate: string | null;
  payTo?: PayToOption[];
}

export type ReferralPayloadData = RentAdvanceReferralData | DepositFinancingReferralData;

export interface TenantOfferPreview {
  invoiceId: string;
  product: FinancialProduct;
  partner: {
    lenderName: string;
    licenceAuthority: string | null;
    licenceNumber: string | null;
    costSummary: string | null;
    repaymentTerms: string | null;
    privacyPolicyUrl: string | null;
  };
  consent: {
    version: string;
    text: string;
  };
  data: ReferralPayloadData;
}

export interface TenantConsentRow {
  id: string;
  product: FinancialProduct;
  lenderName: string;
  textVersion: string;
  givenAt: string;
  withdrawnAt: string | null;
}

function productLabel(product: FinancialProduct): string {
  return product === 'DEPOSIT_FINANCING' ? 'Deposit financing' : 'Rent advance';
}

function referralStatusSentence(
  referral: Pick<
    TenantReferral,
    'status' | 'lenderName' | 'paymentAmount' | 'paymentPaidAt' | 'receiptNumber'
  >,
): string {
  switch (referral.status) {
    case 'PENDING':
    case 'SENT':
      return `Sent to ${referral.lenderName}`;
    case 'APPROVED':
      return `${referral.lenderName} approved: continue on their site`;
    case 'PAID':
      if (referral.receiptNumber) {
        return `Paid by ${referral.lenderName}: receipt ${referral.receiptNumber}`;
      }
      return `${referral.lenderName} paid ${formatKES(referral.paymentAmount ?? 0)}${referral.paymentPaidAt ? ` on ${formatDay(referral.paymentPaidAt)}` : ''}`;
    case 'DECLINED':
      return `${referral.lenderName} declined`;
    case 'EXPIRED':
      return 'Expired';
    case 'FAILED':
      return `Couldn't reach ${referral.lenderName}. Try again later.`;
    case 'WITHDRAWN':
      return 'Consent withdrawn';
  }
}

export function RentAdvanceOfferCard({
  lenderName,
  costSummary,
  invoiceNumber,
  balanceMinor,
  dueDate,
  onOpen,
}: {
  lenderName: string;
  costSummary?: string | null;
  invoiceNumber?: string;
  balanceMinor: number;
  dueDate: string;
  onOpen: () => void;
}) {
  return (
    <div
      className="ag__card"
      style={{
        padding: '0.9rem 1rem',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div>
        <strong>Need more time?</strong>
        <div className="ad__sub">
          {invoiceNumber ? `${invoiceNumber} · ` : ''}
          {formatKES(balanceMinor)} due {formatDay(dueDate)} · Rent advance from {lenderName}
          {costSummary ? ` · ${costSummary}` : ''}
        </div>
      </div>
      <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={onOpen}>
        See offer
      </button>
    </div>
  );
}

export function DepositFinancingOfferCard({
  lenderName,
  organizationName,
  licenceAuthority,
  licenceNumber,
  costSummary,
  repaymentTerms,
  invoiceNumber,
  amountMinor,
  dueDate,
  onOpen,
}: {
  lenderName: string;
  organizationName: string;
  licenceAuthority?: string | null;
  licenceNumber?: string | null;
  costSummary?: string | null;
  repaymentTerms?: string | null;
  invoiceNumber?: string;
  amountMinor: number;
  dueDate: string;
  onOpen: () => void;
}) {
  const licence = [licenceAuthority, licenceNumber].filter(Boolean).join(' · ');
  return (
    <div
      className="ag__card"
      style={{
        padding: '0.9rem 1rem',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div>
        <strong>Pay your deposit over time?</strong>
        <div className="ad__sub">
          {lenderName} can pay your {formatKES(amountMinor)} deposit to {organizationName}. You
          repay {lenderName} on their terms.
        </div>
        <div className="ad__sub">
          {invoiceNumber ? `${invoiceNumber} · ` : ''}
          Due {formatDay(dueDate)}
          {costSummary ? ` · ${costSummary}` : ''}
          {repaymentTerms ? ` · ${repaymentTerms}` : ''}
          {licence ? ` · Licence: ${licence}` : ''}
        </div>
      </div>
      <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={onOpen}>
        See offer
      </button>
    </div>
  );
}

export function RentAdvanceConsentContent({
  preview,
  submitting,
  error,
  onAgree,
  onCancel,
}: {
  preview: TenantOfferPreview;
  submitting: boolean;
  error?: string | null;
  onAgree: () => void;
  onCancel: () => void;
}) {
  const { partner, consent, data } = preview;
  const licence = [partner.licenceAuthority, partner.licenceNumber].filter(Boolean).join(' · ');

  return (
    <div className="ow__stack" style={{ gap: '1rem' }}>
      <section className="ag__card">
        <h3>{partner.lenderName}</h3>
        {licence ? <p className="ad__sub">Licence: {licence}</p> : null}
        {partner.costSummary ? <p><strong>Cost:</strong> {partner.costSummary}</p> : null}
        {partner.repaymentTerms ? <p><strong>Repayment:</strong> {partner.repaymentTerms}</p> : null}
        {partner.privacyPolicyUrl ? (
          <p>
            <a href={partner.privacyPolicyUrl} target="_blank" rel="noopener noreferrer" className="ad__link">
              Privacy policy
            </a>
          </p>
        ) : null}
      </section>

      <section className="ag__card">
        <h3>What will be sent</h3>
        <dl className="tp__facts">
          <div><dt>Name</dt><dd>{data.fullName}</dd></div>
          <div><dt>Phone</dt><dd>{data.phone}</dd></div>
          <div><dt>Email</dt><dd>{data.email ?? '—'}</dd></div>
          <div><dt>Landlord / Agency</dt><dd>{data.organizationName}</dd></div>
          <div><dt>County</dt><dd>{data.county ?? '—'}</dd></div>
          {'depositMinor' in data ? (
            <>
              <div><dt>Deposit amount</dt><dd className="num">{formatKES(data.amountDueMinor)}</dd></div>
              <div><dt>Total deposit</dt><dd className="num">{formatKES(data.depositMinor)}</dd></div>
              <div><dt>Due date</dt><dd>{formatDay(data.dueDate)}</dd></div>
              <div><dt>Move-in date</dt><dd>{formatDay(data.moveInDate)}</dd></div>
              <div><dt>Monthly rent</dt><dd className="num">{formatKES(data.monthlyRentMinor)}</dd></div>
              <div><dt>Lease end date</dt><dd>{data.leaseEndDate ? formatDay(data.leaseEndDate) : '—'}</dd></div>
            </>
          ) : (
            <>
              <div><dt>Amount due</dt><dd className="num">{formatKES(data.amountDueMinor)}</dd></div>
              <div><dt>Due date</dt><dd>{formatDay(data.dueDate)}</dd></div>
              <div><dt>Monthly rent</dt><dd className="num">{formatKES(data.monthlyRentMinor)}</dd></div>
              <div>
                <dt>Last 12 months</dt>
                <dd>
                  {data.paymentHistory12m.invoices} invoices · {data.paymentHistory12m.paidOnTime} paid on time ·{' '}
                  {data.paymentHistory12m.paidLate} paid late · {data.paymentHistory12m.unpaid} unpaid
                </dd>
              </div>
            </>
          )}
          {data.payTo && data.payTo.length > 0 ? (
            <div>
              <dt>Where {partner.lenderName} pays</dt>
              <dd>
                {data.payTo.map((p, idx) => (
                  <div key={idx}>
                    {p.kind === 'MPESA_PAYBILL'
                      ? `M-Pesa Paybill ${p.paybill} · Account ${p.account}`
                      : `${p.bankName} · Acc ${p.accountNumber}${p.accountName ? ` (${p.accountName})` : ''} · Ref ${p.reference}`}
                  </div>
                ))}
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <p>{consent.text}</p>
      {error ? <p className="ad__error" role="alert">{error}</p> : null}

      <div className="pg-actions">
        <button type="button" className="nx-btn" disabled={submitting} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="nx-btn nx-btn--primary" disabled={submitting} onClick={onAgree}>
          {submitting ? 'Sending…' : 'Agree and send my details'}
        </button>
      </div>
    </div>
  );
}

export function ReferralStatusCard({ referral }: { referral: TenantReferral }) {
  const sentence = referralStatusSentence(referral);
  return (
    <div
      className="ag__card"
      style={{
        padding: '0.9rem 1rem',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div>
        <div className="ad__sub">{productLabel(referral.product)}</div>
        <strong>{sentence}</strong>
        {referral.partnerMessage ? <div className="ad__sub">{referral.partnerMessage}</div> : null}
        {referral.partnerReference ? (
          <div className="ad__sub">Reference: {referral.partnerReference}</div>
        ) : null}
      </div>
      {referral.status === 'APPROVED' && referral.partnerLink ? (
        <a
          href={referral.partnerLink}
          target="_blank"
          rel="noopener noreferrer"
          className="nx-btn nx-btn--sm nx-btn--primary"
        >
          Continue on {referral.lenderName}
        </a>
      ) : null}
    </div>
  );
}

export function ConsentsListCard({
  consents,
  withdrawingId,
  onWithdraw,
}: {
  consents: (TenantConsentRow & { accountId?: string })[];
  withdrawingId?: string | null;
  onWithdraw: (consent: TenantConsentRow & { accountId?: string }) => void;
}) {
  return (
    <section className="ag__card">
      <h3>Your consents</h3>
      {consents.length === 0 ? (
        <p className="ad__muted">You have not shared your details with any financial partner.</p>
      ) : (
        <ul className="tp__rows">
          {consents.map((c) => (
            <li key={c.id} className="tp__row tp__row--static">
              <span className="tp__rowmain">
                <strong>
                  {productLabel(c.product)} · {c.lenderName}
                </strong>
                <span className="ad__sub">
                  Given {formatDay(c.givenAt.slice(0, 10))} ·{' '}
                  {c.withdrawnAt ? `Withdrawn ${formatDay(c.withdrawnAt.slice(0, 10))}` : 'Active'}
                </span>
              </span>
              {!c.withdrawnAt ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={withdrawingId === c.id}
                  onClick={() => onWithdraw(c)}
                >
                  {withdrawingId === c.id ? 'Withdrawing…' : 'Withdraw'}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function OfferConsentModal({
  accountId,
  invoiceId,
  product,
  onClose,
}: {
  accountId: string;
  invoiceId: string;
  product: FinancialProduct;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [submitError, setSubmitError] = useState<string | null>(null);

  const previewQuery = useQuery({
    queryKey: [...keys.account(accountId), 'partner-offer-preview', invoiceId, product],
    queryFn: () =>
      api
        .get<DataEnvelope<TenantOfferPreview>>(
          `/tenant/accounts/${encodeURIComponent(accountId)}/partner-offers/preview?invoiceId=${encodeURIComponent(invoiceId)}&product=${encodeURIComponent(product)}`,
        )
        .then((r) => r.data),
  });

  const agree = useMutation({
    mutationFn: (expectedAmountDueMinor: number) =>
      api.post<DataEnvelope<TenantReferral>>(
        `/tenant/accounts/${encodeURIComponent(accountId)}/partner-offers/referrals`,
        { invoiceId, product, expectedAmountDueMinor },
      ),
    onSuccess: async () => {
      toast.saved('Your request has been sent.');
      await queryClient.invalidateQueries({ queryKey: [...keys.account(accountId), 'partner-offers'] });
      await queryClient.invalidateQueries({ queryKey: [...keys.account(accountId), 'consents'] });
      onClose();
    },
    onError: async (err) => {
      if (err instanceof ApiError && err.code === 'OFFER_NO_LONGER_AVAILABLE') {
        setSubmitError(err.message);
        await queryClient.invalidateQueries({ queryKey: [...keys.account(accountId), 'partner-offers'] });
        await previewQuery.refetch();
        return;
      }
      setSubmitError(err instanceof Error ? err.message : 'Could not send your request.');
    },
  });

  return (
    <Sheet title={productLabel(product)} onClose={onClose}>
      {previewQuery.isPending ? (
        <p className="ad__muted">Loading offer details…</p>
      ) : previewQuery.isError ? (
        <div className="ow__stack">
          <p className="ad__error" role="alert">
            {previewQuery.error instanceof Error
              ? previewQuery.error.message
              : 'This offer is no longer available.'}
          </p>
          <button type="button" className="nx-btn" onClick={onClose}>
            Close
          </button>
        </div>
      ) : (
        <RentAdvanceConsentContent
          preview={previewQuery.data}
          submitting={agree.isPending}
          error={submitError}
          onAgree={() => agree.mutate(previewQuery.data.data.amountDueMinor)}
          onCancel={onClose}
        />
      )}
    </Sheet>
  );
}

export function TenantDashboardPartnerOffers({ accountIds }: { accountIds: string[] }) {
  const [openTarget, setOpenTarget] = useState<{
    accountId: string;
    invoiceId: string;
    product: FinancialProduct;
  } | null>(null);

  const queries = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: [...keys.account(id), 'partner-offers'],
      queryFn: () =>
        api
          .get<DataEnvelope<TenantOffersResponse>>(
            `/tenant/accounts/${encodeURIComponent(id)}/partner-offers`,
          )
          .then((r) => ({ accountId: id, ...r.data })),
    })),
  });

  const referrals: TenantReferral[] = [];
  const eligible: {
    accountId: string;
    offer: TenantPartnerOffer;
    inv: EligibleOfferInvoice;
  }[] = [];

  for (const q of queries) {
    if (!q.data) continue;
    for (const r of q.data.referrals) {
      if (r.status !== 'WITHDRAWN') referrals.push(r);
    }
    for (const offer of q.data.offers ?? []) {
      for (const inv of offer.eligibleInvoices) {
        eligible.push({ accountId: q.data.accountId, offer, inv });
      }
    }
  }

  if (referrals.length === 0 && eligible.length === 0) return null;

  return (
    <section aria-label="Partner offers" style={{ display: 'grid', gap: '0.5rem' }}>
      {referrals.map((r) => (
        <ReferralStatusCard key={r.id} referral={r} />
      ))}
      {eligible.map(({ accountId, offer, inv }) =>
        offer.product === 'DEPOSIT_FINANCING' ? (
          <DepositFinancingOfferCard
            key={`${accountId}-${offer.product}-${inv.invoiceId}`}
            lenderName={offer.lenderName}
            organizationName={offer.organizationName}
            licenceAuthority={offer.licenceAuthority}
            licenceNumber={offer.licenceNumber}
            costSummary={offer.costSummary}
            repaymentTerms={offer.repaymentTerms}
            invoiceNumber={inv.invoiceNumber}
            amountMinor={inv.amountMinor}
            dueDate={inv.dueDate}
            onOpen={() =>
              setOpenTarget({ accountId, invoiceId: inv.invoiceId, product: offer.product })
            }
          />
        ) : (
          <RentAdvanceOfferCard
            key={`${accountId}-${offer.product}-${inv.invoiceId}`}
            lenderName={offer.lenderName}
            costSummary={offer.costSummary}
            invoiceNumber={inv.invoiceNumber}
            balanceMinor={inv.amountMinor}
            dueDate={inv.dueDate}
            onOpen={() =>
              setOpenTarget({ accountId, invoiceId: inv.invoiceId, product: offer.product })
            }
          />
        ),
      )}
      {openTarget ? (
        <OfferConsentModal
          accountId={openTarget.accountId}
          invoiceId={openTarget.invoiceId}
          product={openTarget.product}
          onClose={() => setOpenTarget(null)}
        />
      ) : null}
    </section>
  );
}

export function TenantInvoicePartnerOffer({
  accountId,
  invoiceId,
}: {
  accountId: string;
  invoiceId: string;
}) {
  const [openProduct, setOpenProduct] = useState<FinancialProduct | null>(null);

  const query = useQuery({
    queryKey: [...keys.account(accountId), 'partner-offers'],
    queryFn: () =>
      api
        .get<DataEnvelope<TenantOffersResponse>>(
          `/tenant/accounts/${encodeURIComponent(accountId)}/partner-offers`,
        )
        .then((r) => r.data),
  });

  if (!query.data) return null;

  const existing = query.data.referrals.find(
    (r) => r.invoiceId === invoiceId && r.status !== 'WITHDRAWN',
  );
  const matchingOffers = (query.data.offers ?? [])
    .map((offer) => ({
      offer,
      inv: offer.eligibleInvoices.find((i) => i.invoiceId === invoiceId),
    }))
    .filter((x): x is { offer: TenantPartnerOffer; inv: EligibleOfferInvoice } => Boolean(x.inv));

  if (!existing && matchingOffers.length === 0) return null;

  return (
    <>
      {existing ? <ReferralStatusCard referral={existing} /> : null}
      {!existing
        ? matchingOffers.map(({ offer, inv }) =>
            offer.product === 'DEPOSIT_FINANCING' ? (
              <DepositFinancingOfferCard
                key={offer.product}
                lenderName={offer.lenderName}
                organizationName={offer.organizationName}
                licenceAuthority={offer.licenceAuthority}
                licenceNumber={offer.licenceNumber}
                costSummary={offer.costSummary}
                repaymentTerms={offer.repaymentTerms}
                amountMinor={inv.amountMinor}
                dueDate={inv.dueDate}
                onOpen={() => setOpenProduct(offer.product)}
              />
            ) : (
              <RentAdvanceOfferCard
                key={offer.product}
                lenderName={offer.lenderName}
                costSummary={offer.costSummary}
                balanceMinor={inv.amountMinor}
                dueDate={inv.dueDate}
                onOpen={() => setOpenProduct(offer.product)}
              />
            ),
          )
        : null}
      {openProduct ? (
        <OfferConsentModal
          accountId={accountId}
          invoiceId={invoiceId}
          product={openProduct}
          onClose={() => setOpenProduct(null)}
        />
      ) : null}
    </>
  );
}

export function TenantProfileConsents({ accountIds }: { accountIds: string[] }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);

  const queries = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: [...keys.account(id), 'consents'],
      queryFn: () =>
        api
          .get<DataEnvelope<TenantConsentRow[]>>(
            `/tenant/accounts/${encodeURIComponent(id)}/consents`,
          )
          .then((r) => r.data.map((c) => ({ ...c, accountId: id }))),
    })),
  });

  const withdraw = useMutation({
    mutationFn: ({ accountId, consentId }: { accountId: string; consentId: string }) =>
      api.post(
        `/tenant/accounts/${encodeURIComponent(accountId)}/consents/${encodeURIComponent(consentId)}/withdraw`,
      ),
    onSuccess: async (_data, vars) => {
      toast.saved('Consent withdrawn.');
      await queryClient.invalidateQueries({ queryKey: [...keys.account(vars.accountId), 'consents'] });
      await queryClient.invalidateQueries({
        queryKey: [...keys.account(vars.accountId), 'partner-offers'],
      });
    },
    onError: (err) => {
      toast.failed(err instanceof Error ? err.message : 'Could not withdraw consent.');
    },
    onSettled: () => setWithdrawingId(null),
  });

  const all = queries
    .flatMap((q) => q.data ?? [])
    .sort((a, b) => b.givenAt.localeCompare(a.givenAt));

  return (
    <ConsentsListCard
      consents={all}
      withdrawingId={withdrawingId}
      onWithdraw={(c) => {
        if (!c.accountId) return;
        setWithdrawingId(c.id);
        withdraw.mutate({ accountId: c.accountId, consentId: c.id });
      }}
    />
  );
}

import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { formatPeriod } from '../../lib/periods';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { Field } from '../portfolio/ui';
import { agencyErrorMessage } from './api';
import { PAYOUT_METHOD } from './labels';
import type { PayoutMethod } from './types';

export interface LenderPaymentView {
  id: string;
  status: 'DUE' | 'PAID';
  amountMinor: number;
  lenderName: string;
  partnerReference: string | null;
  payTo: {
    paybillShortcode: string | null;
    paybillAccount: string | null;
    bankName: string | null;
    bankAccountNumber: string | null;
    bankAccountName: string | null;
  };
  landlord: { id: string; code: string; name: string };
  remittance: { id: string; number: string; period: string };
  method: PayoutMethod | null;
  reference: string | null;
  paidAt: string | null;
  createdAt: string;
}

const LENDER_PAYMENTS_KEY = ['lender-payments'] as const;

function formatPayTo(payTo: LenderPaymentView['payTo']): string {
  const parts: string[] = [];
  if (payTo.paybillShortcode && payTo.paybillAccount) {
    parts.push(`Paybill ${payTo.paybillShortcode} · Acc ${payTo.paybillAccount}`);
  }
  if (payTo.bankName && payTo.bankAccountNumber) {
    parts.push(
      `${payTo.bankName} ${payTo.bankAccountNumber}${payTo.bankAccountName ? ` (${payTo.bankAccountName})` : ''}`,
    );
  }
  return parts.join(' / ') || '—';
}

export function LenderPaymentsListView({
  rows,
  canPay,
  onRecordPayment,
}: {
  rows: LenderPaymentView[];
  canPay: boolean;
  onRecordPayment: (row: LenderPaymentView) => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="ad__tablewrap">
        <EmptyState
          title="No lender payments"
          detail="When a remittance with an advance repayment deduction is paid, the amount due to the lender appears here."
        />
      </div>
    );
  }

  return (
    <div className="ad__tablewrap">
      <table className="ad__table ad__table--compact">
        <thead>
          <tr>
            <th>Lender &amp; pay to</th>
            <th>Landlord &amp; remittance</th>
            <th className="num">Amount</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((lp) => (
            <tr key={lp.id}>
              <td>
                <strong>{lp.lenderName}</strong>
                <span className="ad__sub">{formatPayTo(lp.payTo)}</span>
                {lp.partnerReference ? (
                  <span className="ad__sub">
                    Quote ref: <span className="code">{lp.partnerReference}</span>
                  </span>
                ) : null}
              </td>
              <td>
                <strong>{lp.landlord.name}</strong>
                <span className="ad__sub">
                  <span className="code">{lp.remittance.number}</span> ·{' '}
                  {formatPeriod(lp.remittance.period, true)}
                </span>
              </td>
              <td className="num">{formatKES(lp.amountMinor)}</td>
              <td>
                {lp.status === 'PAID' ? (
                  <span>
                    Paid{lp.paidAt ? ` ${formatDay(lp.paidAt)}` : ''}
                    {lp.reference ? ` · ${lp.reference}` : ''}
                  </span>
                ) : (
                  <span className="ad__badge ad__badge--warn">Due</span>
                )}
              </td>
              <td style={{ textAlign: 'right' }}>
                {lp.status === 'DUE' && canPay ? (
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary nx-btn--sm"
                    onClick={() => onRecordPayment(lp)}
                  >
                    Record payment
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LenderPaymentsSection({ canPay }: { canPay: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<'DUE' | 'PAID' | ''>('DUE');
  const [paying, setPaying] = useState<LenderPaymentView | null>(null);
  const [method, setMethod] = useState<PayoutMethod>('MPESA');
  const [reference, setReference] = useState('');
  const [paidAt, setPaidAt] = useState(() => todayInNairobi());

  const query = useQuery({
    queryKey: [...LENDER_PAYMENTS_KEY, statusFilter],
    queryFn: () =>
      api
        .get<DataEnvelope<LenderPaymentView[]>>('/lender-payments', {
          ...(statusFilter ? { status: statusFilter } : {}),
        })
        .then((r) => r.data),
  });

  const payMutation = useMutation({
    mutationFn: (id: string) =>
      api.post(
        `/lender-payments/${encodeURIComponent(id)}/pay`,
        { method, reference: reference.trim(), paidAt },
        { stepUp: true },
      ),
    onSuccess: async () => {
      setPaying(null);
      setReference('');
      await qc.invalidateQueries({ queryKey: LENDER_PAYMENTS_KEY });
      toast.saved('Lender payment recorded.');
    },
    onError: (err) => toast.failed(agencyErrorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!paying || !reference.trim()) return;
    payMutation.mutate(paying.id);
  };

  return (
    <div>
      <div className="ad__filters">
        <select
          className="ad__select"
          aria-label="Lender payment status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'DUE' | 'PAID' | '')}
        >
          <option value="DUE">Due</option>
          <option value="PAID">Paid</option>
          <option value="">All</option>
        </select>
      </div>

      {query.isError ? (
        <p className="ad__error" role="alert">
          {agencyErrorMessage(query.error)}
        </p>
      ) : null}

      {query.isPending ? (
        <TableSkeleton />
      ) : (
        <LenderPaymentsListView
          rows={query.data ?? []}
          canPay={canPay}
          onRecordPayment={(lp) => {
            setPaying(lp);
            setMethod(lp.payTo.paybillShortcode ? 'MPESA' : 'BANK');
            setReference('');
            setPaidAt(todayInNairobi());
          }}
        />
      )}

      {paying ? (
        <Sheet title={`Record payment to ${paying.lenderName}`} onClose={() => setPaying(null)}>
          <form onSubmit={submit} className="fm__form">
            <p>
              Amount: <strong className="num">{formatKES(paying.amountMinor)}</strong> ·{' '}
              {paying.landlord.name} ({paying.remittance.number})
            </p>
            <p className="ad__muted">Pay to: {formatPayTo(paying.payTo)}</p>
            <Field label="Method" id="lp-method">
              <select
                id="lp-method"
                className="inp"
                value={method}
                onChange={(e) => setMethod(e.target.value as PayoutMethod)}
              >
                {(['MPESA', 'BANK', 'CHEQUE'] as PayoutMethod[]).map((m) => (
                  <option key={m} value={m}>
                    {PAYOUT_METHOD[m]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reference (M-Pesa code or bank ref)" id="lp-ref">
              <input
                id="lp-ref"
                className="inp"
                required
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </Field>
            <Field label="Paid on" id="lp-date">
              <input
                id="lp-date"
                type="date"
                className="inp"
                max={todayInNairobi()}
                value={paidAt}
                onChange={(e) => setPaidAt(e.target.value)}
              />
            </Field>
            <div className="fm__actions">
              <button
                type="submit"
                className="nx-btn nx-btn--primary"
                disabled={payMutation.isPending || !reference.trim()}
              >
                {payMutation.isPending ? 'Saving…' : 'Record payment'}
              </button>
              <button type="button" className="nx-btn" onClick={() => setPaying(null)}>
                Cancel
              </button>
            </div>
          </form>
        </Sheet>
      ) : null}
    </div>
  );
}

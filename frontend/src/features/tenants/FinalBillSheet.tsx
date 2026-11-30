import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatKES } from '../../lib/money';
import { trimQuantity } from '../../lib/quantity';
import { useToast } from '../../lib/useToast';
import { TableSkeleton } from '../../components/Loading';
import { Sheet } from '../../components/Sheet';
import { billingErrorMessage, keys as billingKeys } from '../billing/api';
import { keys as paymentKeys } from '../payments/api';
import { OCCUPANCY_KEYS } from '../portfolio/api';
import { Field } from '../portfolio/ui';

interface FinalBillPreview {
  tenancyId: string;
  status: string;
  finalBillInvoiceId: string | null;
  finalBillInvoiceNumber: string | null;
  finalBillSkippedReason: string | null;
  hasMeteredCharges: boolean;
  lines: {
    kind: string;
    description: string;
    quantity: string;
    unitAmount: number;
    amount: number;
  }[];
  total: number;
  missingMeters: { meterId: string; serialNo: string; chargeName: string }[];
}

interface IssueFinalBillResult {
  tenancyId: string;
  finalBillInvoiceId: string | null;
  finalBillInvoiceNumber: string | null;
  finalBillSkippedReason: string | null;
}

export function FinalBillSheet({
  tenancyId,
  who,
  onClose,
}: {
  tenancyId: string;
  who: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [skipMode, setSkipMode] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [generalError, setGeneralError] = useState<string | null>(null);

  const preview = useQuery({
    queryKey: ['tenancy', tenancyId, 'final-bill-preview'],
    queryFn: () =>
      api
        .get<DataEnvelope<FinalBillPreview>>(`/tenancies/${encodeURIComponent(tenancyId)}/final-bill/preview`)
        .then((r) => r.data),
  });

  const refreshAll = () =>
    Promise.all([
      ...OCCUPANCY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      queryClient.invalidateQueries({ queryKey: billingKeys.invoices }),
      queryClient.invalidateQueries({ queryKey: paymentKeys.deposits }),
      queryClient.invalidateQueries({ queryKey: ['reports'] }),
    ]);

  const issue = useMutation({
    mutationFn: (body: { skip?: boolean; reason?: string }) =>
      api
        .post<DataEnvelope<IssueFinalBillResult>>(
          `/tenancies/${encodeURIComponent(tenancyId)}/final-bill`,
          body,
        )
        .then((r) => r.data),
    onSuccess: async (res) => {
      if (res.finalBillInvoiceNumber) {
        toast.saved(`Final bill ${res.finalBillInvoiceNumber} issued for ${who}.`);
      } else {
        toast.saved(`Final bill skipped for ${who}.`);
      }
      await refreshAll();
      onClose();
    },
    onError: (err) => {
      setGeneralError(billingErrorMessage(err));
    },
  });

  const data = preview.data;
  const hasMissing = Boolean(data && data.missingMeters.length > 0);
  const alreadyDone = Boolean(data?.finalBillInvoiceId || data?.finalBillSkippedReason);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setReasonError(null);
    setGeneralError(null);
    if (skipMode) {
      const trimmed = reason.trim();
      if (trimmed.length < 10 || trimmed.length > 300) {
        setReasonError('Explain why you are skipping (10 to 300 characters).');
        return;
      }
      issue.mutate({ skip: true, reason: trimmed });
      return;
    }
    issue.mutate({});
  };

  return (
    <Sheet
      title={`Final bill — ${who}`}
      busy={issue.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={issue.isPending}>
            Close
          </button>
          {data && !alreadyDone ? (
            hasMissing && !skipMode ? (
              <button
                type="button"
                className="nx-btn"
                disabled={issue.isPending}
                onClick={() => setSkipMode(true)}
              >
                Skip, with a reason
              </button>
            ) : (
              <button
                type="submit"
                form="final-bill-form"
                className="nx-btn nx-btn--primary"
                disabled={issue.isPending}
              >
                {issue.isPending
                  ? 'Saving…'
                  : skipMode
                    ? 'Save skip reason'
                    : data.hasMeteredCharges
                      ? 'Issue final bill'
                      : 'Confirm no metered charges'}
              </button>
            )
          ) : null}
        </>
      }
    >
      {preview.isPending ? (
        <TableSkeleton rows={2} />
      ) : preview.isError ? (
        <p className="nx-sheet__error" role="alert">
          {billingErrorMessage(preview.error)}
        </p>
      ) : data ? (
        <form id="final-bill-form" className="pf__dialogform" onSubmit={submit} noValidate>
          {data.finalBillInvoiceId ? (
            <p className="ad__muted">
              Issued as{' '}
              <Link className="ad__link" to={`/app/invoices/${data.finalBillInvoiceId}`} onClick={onClose}>
                {data.finalBillInvoiceNumber ?? 'invoice'}
              </Link>
              .
            </p>
          ) : data.finalBillSkippedReason ? (
            <p className="ad__muted">Skipped: {data.finalBillSkippedReason}</p>
          ) : !data.hasMeteredCharges ? (
            <p className="ad__muted">This unit has no active metered charges to bill on move-out.</p>
          ) : (
            <>
              {data.lines.length > 0 ? (
                <ul className="ag__lines">
                  {data.lines.map((line, i) => (
                    <li key={`${line.description}-${i}`} className="ag__line">
                      <span className="ag__linelabel">
                        {line.description}
                        <span className="ad__sub num">
                          {trimQuantity(line.quantity)} × {formatKES(line.unitAmount)}
                        </span>
                      </span>
                      <span className="num">{formatKES(line.amount)}</span>
                    </li>
                  ))}
                  <li className="ag__line">
                    <strong>Total</strong>
                    <strong className="num">{formatKES(data.total)}</strong>
                  </li>
                </ul>
              ) : null}

              {hasMissing ? (
                <div>
                  <p className="ad__muted">
                    Missing move-out reading for:{' '}
                    <strong>
                      {data.missingMeters.map((m) => `${m.chargeName} (${m.serialNo})`).join(', ')}
                    </strong>
                    . Enter the reading under Meter readings first, or skip with a reason.
                  </p>
                  {skipMode ? (
                    <Field id="fb-reason" label="Why are you skipping?" error={reasonError ?? undefined}>
                      <textarea
                        id="fb-reason"
                        rows={3}
                        maxLength={300}
                        value={reason}
                        onChange={(e) => {
                          setReason(e.target.value);
                          setReasonError(null);
                        }}
                        placeholder="e.g. Meter was disconnected before move-out and settled in cash"
                      />
                    </Field>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
          {generalError ? (
            <p className="nx-sheet__error" role="alert">
              {generalError}
            </p>
          ) : null}
        </form>
      ) : null}
    </Sheet>
  );
}

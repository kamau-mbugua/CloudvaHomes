import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDateTime } from '../../lib/dates';
import { saveBlob } from '../../lib/files';
import { useToast } from '../../lib/useToast';
import { SignaturePad } from './SignaturePad';

interface PublicLeaseSigningView {
  id: string;
  kind?: 'LEASE' | 'RENEWAL' | 'ADDENDUM';
  title?: string | null;
  organizationName: string;
  propertyName: string;
  unitNumber: string;
  tenantFirstName: string;
  status: 'SENT' | 'VIEWED' | 'SIGNED' | 'COMPLETED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
  paused?: boolean;
  expiresAt: string;
  countersignedAt?: string | null;
  hasFinal?: boolean;
  maskedPhone: string;
  documentSha256: string;
  consentText: string;
}

const STATUS_LABEL: Record<PublicLeaseSigningView['status'], string> = {
  SENT: 'Ready to sign',
  VIEWED: 'Ready to sign',
  SIGNED: 'Signed',
  COMPLETED: 'Signed by both sides',
  DECLINED: 'Declined',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
};

/**
 * Public lease signing page (`/l/:token`, no sign-in).
 * Tenant reviews the frozen lease PDF, ticks consent, types their full name, optionally draws a
 * signature, requests an SMS code to their phone on file, and signs (or declines).
 */
export function LeaseSigningPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['public-lease-signing', token] as const;

  const [consent, setConsent] = useState(false);
  const [typedName, setTypedName] = useState('');
  const [drawnSignature, setDrawnSignature] = useState<string | undefined>(undefined);
  const [padError, setPadError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [showDecline, setShowDecline] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [openingPdf, setOpeningPdf] = useState(false);
  const [openingFinalPdf, setOpeningFinalPdf] = useState(false);

  const query = useQuery({
    queryKey: key,
    enabled: Boolean(token),
    retry: false,
    queryFn: () =>
      api
        .get<DataEnvelope<PublicLeaseSigningView>>(
          `/public/lease-signing/${encodeURIComponent(token)}`,
        )
        .then((r) => r.data),
  });

  const sendCode = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ sentTo: string; expiresInMinutes: number }>>(
          `/public/lease-signing/${encodeURIComponent(token)}/code`,
          {},
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      setCodeSentTo(res.sentTo);
      toast.saved(`Code sent to ${res.sentTo}. Expires in ${res.expiresInMinutes} minutes.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const sign = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ id: string; status: 'SIGNED'; signedAt: string; typedName: string }>>(
          `/public/lease-signing/${encodeURIComponent(token)}/sign`,
          {
            documentSha256: query.data!.documentSha256,
            consent,
            typedName: typedName.trim(),
            code: code.trim(),
            drawnSignature,
          },
        )
        .then((r) => r.data),
    onSuccess: async () => {
      const isAdd = query.data?.kind === 'ADDENDUM';
      toast.saved(isAdd ? 'Addendum signed. Thank you.' : 'Lease signed. Thank you.');
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const decline = useMutation({
    mutationFn: () =>
      api.post(`/public/lease-signing/${encodeURIComponent(token)}/decline`, {
        reason: declineReason.trim() || undefined,
      }),
    onSuccess: async () => {
      const isAdd = query.data?.kind === 'ADDENDUM';
      toast.saved(isAdd ? 'You declined this addendum.' : 'You declined this lease.');
      setShowDecline(false);
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const openPdf = async () => {
    setOpeningPdf(true);
    try {
      const blob = await api.blob(`/public/lease-signing/${encodeURIComponent(token)}/pdf`);
      const unit = query.data?.unitNumber ? `-${query.data.unitNumber}` : '';
      const prefix = query.data?.kind === 'ADDENDUM' ? 'Addendum' : 'Lease';
      saveBlob(blob, `${prefix}${unit}.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(errorMessage(err));
    } finally {
      setOpeningPdf(false);
    }
  };

  const openFinalPdf = async () => {
    setOpeningFinalPdf(true);
    try {
      const blob = await api.blob(`/public/lease-signing/${encodeURIComponent(token)}/final-pdf`);
      const unit = query.data?.unitNumber ? `-${query.data.unitNumber}` : '';
      const prefix = query.data?.kind === 'ADDENDUM' ? 'Signed-Addendum' : 'Signed-Lease';
      saveBlob(blob, `${prefix}${unit}.pdf`, 'application/pdf');
    } catch (err) {
      toast.failed(errorMessage(err));
    } finally {
      setOpeningFinalPdf(false);
    }
  };

  const req = query.data;
  const isOpen = req ? req.status === 'SENT' || req.status === 'VIEWED' : false;
  const isPaused = Boolean(req?.paused);
  const isAddendum = req?.kind === 'ADDENDUM';

  return (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: '1.25rem 1rem' }}>
      <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '1.15rem' }}>KodiHQ</strong>
      </div>

      {query.isPending ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          Loading lease…
        </div>
      ) : null}

      {query.isError ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          <p className="ad__error" role="alert" style={{ margin: 0 }}>
            {errorMessage(query.error)}
          </p>
        </div>
      ) : null}

      {req ? (
        <div className="ag__card" style={{ padding: '1.25rem', display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.15rem' }}>
                {isAddendum
                  ? `Addendum to your lease for Unit ${req.unitNumber}: ${req.title ?? 'Lease Addendum'}`
                  : `Lease for Unit ${req.unitNumber}`}
              </h1>
              <div className="ad__sub">
                {req.propertyName} · {req.organizationName}
              </div>
            </div>
            <span
              className={`ad__badge ${
                req.status === 'SIGNED' || req.status === 'COMPLETED'
                  ? 'ad__badge--ok'
                  : isOpen
                    ? 'ad__badge--warn'
                    : 'ad__badge--neutral'
              }`}
            >
              {STATUS_LABEL[req.status]}
            </span>
          </div>

          {isPaused ? (
            <p className="ad__sub" role="status" style={{ margin: 0, fontWeight: 500 }}>
              {req.organizationName} has paused electronic signing. Contact them to continue.
            </p>
          ) : (
            <p className="ad__sub" style={{ margin: 0 }}>
              Hello {req.tenantFirstName}.{' '}
              {isOpen
                ? isAddendum
                  ? `Please review your addendum PDF and sign by ${formatDateTime(req.expiresAt)}.`
                  : `Please review your lease PDF and sign by ${formatDateTime(req.expiresAt)}.`
                : req.status === 'COMPLETED'
                  ? isAddendum
                    ? 'Signed by both sides. You can download your final signed addendum below.'
                    : 'Signed by both sides. You can download your final signed lease below.'
                  : req.status === 'SIGNED'
                    ? `Waiting for ${req.organizationName} to sign.`
                    : req.status === 'DECLINED'
                      ? isAddendum
                        ? 'You declined this addendum.'
                        : 'You declined this lease.'
                      : req.status === 'EXPIRED'
                        ? 'This signing link has expired. Ask the office to send a new one.'
                        : 'This signing request was cancelled.'}
            </p>
          )}

          {req.status === 'COMPLETED' && req.hasFinal ? (
            <button
              type="button"
              className="nx-btn nx-btn--primary"
              disabled={openingFinalPdf}
              onClick={() => void openFinalPdf()}
            >
              {openingFinalPdf
                ? isAddendum
                  ? 'Downloading signed addendum…'
                  : 'Downloading signed lease…'
                : isAddendum
                  ? 'Download the signed addendum'
                  : 'Download the signed lease'}
            </button>
          ) : null}

          {req.status !== 'CANCELLED' && req.status !== 'COMPLETED' ? (
            <button
              type="button"
              className="nx-btn"
              disabled={openingPdf}
              onClick={() => void openPdf()}
            >
              {openingPdf
                ? isAddendum
                  ? 'Opening addendum PDF…'
                  : 'Opening lease PDF…'
                : isAddendum
                  ? 'Open / download addendum PDF'
                  : 'Open / download lease PDF'}
            </button>
          ) : null}

          {isOpen ? (
            <>
              {!isPaused ? (
                <>
                  <label className="fld__check">
                    <input
                      type="checkbox"
                      checked={consent}
                      disabled={sign.isPending}
                      onChange={(e) => setConsent(e.target.checked)}
                    />
                    <span>{req.consentText}</span>
                  </label>

                  <div className="fld">
                    <label htmlFor="lease-typed-name">Your full name</label>
                    <input
                      id="lease-typed-name"
                      className="nx-input"
                      type="text"
                      maxLength={100}
                      placeholder="Type your full name"
                      value={typedName}
                      disabled={sign.isPending}
                      onChange={(e) => setTypedName(e.target.value)}
                    />
                  </div>

                  <SignaturePad
                    disabled={sign.isPending}
                    onChange={(dataUrl, err) => {
                      setDrawnSignature(dataUrl);
                      setPadError(err);
                    }}
                  />
                  {padError ? (
                    <p className="ad__error" role="alert" style={{ margin: 0 }}>
                      {padError}
                    </p>
                  ) : null}

                  <div style={{ display: 'grid', gap: '0.5rem' }}>
                    <div className="ad__sub">
                      Signing code will be sent to your phone on file ({req.maskedPhone}).
                    </div>
                    <button
                      type="button"
                      className="nx-btn"
                      disabled={sendCode.isPending}
                      onClick={() => sendCode.mutate()}
                    >
                      {sendCode.isPending
                        ? 'Sending code…'
                        : codeSentTo
                          ? 'Send another code'
                          : 'Send code'}
                    </button>
                    <div className="fld">
                      <label htmlFor="lease-sign-code">SMS code</label>
                      <input
                        id="lease-sign-code"
                        className="nx-input"
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        placeholder="Enter 6-digit code"
                        value={code}
                        disabled={sign.isPending}
                        onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={
                      sign.isPending ||
                      !consent ||
                      typedName.trim().length < 2 ||
                      code.trim().length < 4 ||
                      Boolean(padError)
                    }
                    onClick={() => sign.mutate()}
                  >
                    {sign.isPending ? 'Signing…' : isAddendum ? 'Sign addendum' : 'Sign lease'}
                  </button>
                </>
              ) : null}

              {!showDecline ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => setShowDecline(true)}
                >
                  Decline
                </button>
              ) : (
                <div style={{ display: 'grid', gap: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--nx-border, #e2e8f0)' }}>
                  <div className="fld">
                    <label htmlFor="lease-decline-reason">Reason for declining (optional)</label>
                    <textarea
                      id="lease-decline-reason"
                      className="nx-input"
                      rows={2}
                      maxLength={500}
                      value={declineReason}
                      onChange={(e) => setDeclineReason(e.target.value)}
                    />
                  </div>
                  <div className="bl__headbtns">
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => setShowDecline(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={decline.isPending}
                      onClick={() => decline.mutate()}
                    >
                      {decline.isPending ? 'Declining…' : 'Confirm decline'}
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDateTime, formatDay } from '../../lib/dates';
import { formatKES } from '../../lib/money';
import { useToast } from '../../lib/useToast';

interface PublicRenewalOfferView {
  id: string;
  organizationName: string;
  propertyName: string;
  unitNumber: string;
  tenantFirstName: string;
  status: 'SENT' | 'VIEWED' | 'SIGNING' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN' | 'EXPIRED';
  currentLeaseEndDate: string;
  newLeaseEndDate: string;
  newRent: number | null;
  effectivePeriod: string | null;
  templateName: string | null;
  message: string | null;
  expiresAt: string;
  eSign: boolean;
  signPath: string | null;
  maskedPhone: string;
  hasPortal: boolean;
  talkRequestedAt: string | null;
}

const STATUS_LABEL: Record<PublicRenewalOfferView['status'], string> = {
  SENT: 'Open offer',
  VIEWED: 'Open offer',
  SIGNING: 'Ready to sign',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  WITHDRAWN: 'Withdrawn',
  EXPIRED: 'Expired',
};

/**
 * Public lease renewal offer page (`/o/:token`, no sign-in).
 * Tenant reviews the proposed renewal terms and can accept (signing via `/l/:token` when e-signing
 * is on, or with an SMS code when off), decline (with a path to give notice), or ask to talk.
 */
export function RenewalOfferPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['public-renewal-offer', token] as const;

  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [showDecline, setShowDecline] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [showTalk, setShowTalk] = useState(false);
  const [talkNote, setTalkNote] = useState('');

  const query = useQuery({
    queryKey: key,
    enabled: Boolean(token),
    retry: false,
    queryFn: () =>
      api
        .get<DataEnvelope<PublicRenewalOfferView>>(
          `/public/renewal-offers/${encodeURIComponent(token)}`,
        )
        .then((r) => r.data),
  });

  const sendCode = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ sentTo: string; expiresInMinutes: number }>>(
          `/public/renewal-offers/${encodeURIComponent(token)}/code`,
          {},
        )
        .then((r) => r.data),
    onSuccess: (res) => {
      setCodeSentTo(res.sentTo);
      toast.saved(`Code sent to ${res.sentTo}. Expires in ${res.expiresInMinutes} minutes.`);
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const accept = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ id: string; status: 'SIGNING' | 'ACCEPTED'; signPath?: string }>>(
          `/public/renewal-offers/${encodeURIComponent(token)}/accept`,
          query.data?.eSign ? {} : { consent, code: code.trim() },
        )
        .then((r) => r.data),
    onSuccess: async (res) => {
      if (res.status === 'SIGNING' && res.signPath) {
        toast.saved('Renewal prepared. Continue to sign your lease.');
        navigate(res.signPath);
        return;
      }
      toast.saved('Lease renewal accepted.');
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const decline = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ status: 'DECLINED'; hasPortal: boolean }>>(
          `/public/renewal-offers/${encodeURIComponent(token)}/decline`,
          { reason: declineReason.trim() || undefined },
        )
        .then((r) => r.data),
    onSuccess: async () => {
      toast.saved('You declined this renewal offer.');
      setShowDecline(false);
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const talk = useMutation({
    mutationFn: () =>
      api
        .post<DataEnvelope<{ alreadyRequested: boolean }>>(
          `/public/renewal-offers/${encodeURIComponent(token)}/talk`,
          { note: talkNote.trim() || undefined },
        )
        .then((r) => r.data),
    onSuccess: async (res) => {
      toast.saved(
        res.alreadyRequested
          ? 'Your request to talk was already sent recently.'
          : 'We let the office know you would like to talk.',
      );
      setShowTalk(false);
      setTalkNote('');
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const offer = query.data;
  const isOpen = offer ? offer.status === 'SENT' || offer.status === 'VIEWED' : false;

  return (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: '1.25rem 1rem' }}>
      <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '1.15rem' }}>KodiHQ</strong>
      </div>

      {query.isPending ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          Loading renewal offer…
        </div>
      ) : null}

      {query.isError ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          <p className="ad__error" role="alert" style={{ margin: 0 }}>
            {errorMessage(query.error)}
          </p>
        </div>
      ) : null}

      {offer ? (
        <div className="ag__card" style={{ padding: '1.25rem', display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.15rem' }}>
                Lease renewal — Unit {offer.unitNumber}
              </h1>
              <div className="ad__sub">
                {offer.propertyName} · {offer.organizationName}
              </div>
            </div>
            <span
              className={`ad__badge ${
                offer.status === 'ACCEPTED'
                  ? 'ad__badge--ok'
                  : isOpen || offer.status === 'SIGNING'
                    ? 'ad__badge--warn'
                    : 'ad__badge--neutral'
              }`}
            >
              {STATUS_LABEL[offer.status]}
            </span>
          </div>

          <p className="ad__sub" style={{ margin: 0 }}>
            Hello {offer.tenantFirstName}.{' '}
            {isOpen
              ? `Reply by ${formatDay(offer.currentLeaseEndDate)} (${formatDateTime(offer.expiresAt)}).`
              : offer.status === 'SIGNING'
                ? 'You accepted these terms. Continue to sign the renewal lease.'
                : offer.status === 'ACCEPTED'
                  ? 'This lease renewal has been accepted and applied.'
                  : offer.status === 'DECLINED'
                    ? 'You declined this renewal offer.'
                    : offer.status === 'WITHDRAWN'
                      ? 'This renewal offer was withdrawn by the office.'
                      : 'This renewal offer has expired.'}
          </p>

          {isOpen || offer.status === 'SIGNING' ? (
            <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.4rem' }}>
              <div>
                Current lease ends: <strong>{formatDay(offer.currentLeaseEndDate)}</strong>
              </div>
              <div>
                Proposed new end: <strong>{formatDay(offer.newLeaseEndDate)}</strong>
              </div>
              {offer.newRent !== null && offer.effectivePeriod ? (
                <div>
                  New monthly rent: <strong>{formatKES(offer.newRent)}</strong> from{' '}
                  <strong>{offer.effectivePeriod}</strong>
                </div>
              ) : (
                <div className="ad__sub">Monthly rent unchanged</div>
              )}
              {offer.templateName ? (
                <div className="ad__sub">Lease template: {offer.templateName}</div>
              ) : null}
              {offer.message ? (
                <p style={{ margin: '0.35rem 0 0', whiteSpace: 'pre-wrap' }}>{offer.message}</p>
              ) : null}
            </div>
          ) : null}

          {offer.status === 'SIGNING' && offer.signPath ? (
            <Link to={offer.signPath} className="nx-btn nx-btn--primary" style={{ textAlign: 'center' }}>
              Continue to sign lease
            </Link>
          ) : null}

          {offer.status === 'DECLINED' ? (
            <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.5rem' }}>
              <strong>Planning to move out?</strong>
              {offer.hasPortal ? (
                <>
                  <p className="ad__sub" style={{ margin: 0 }}>
                    Declining does not give notice on its own. You can submit notice from your
                    tenant portal.
                  </p>
                  <div>
                    <Link to="/tenant" className="nx-btn nx-btn--sm">
                      Give notice to move out
                    </Link>
                  </div>
                </>
              ) : (
                <p className="ad__sub" style={{ margin: 0 }}>
                  Contact {offer.organizationName} to give notice.
                </p>
              )}
            </div>
          ) : null}

          {isOpen ? (
            <>
              {offer.eSign ? (
                <button
                  type="button"
                  className="nx-btn nx-btn--primary"
                  disabled={accept.isPending}
                  onClick={() => accept.mutate()}
                >
                  {accept.isPending ? 'Preparing lease…' : 'Accept and sign'}
                </button>
              ) : (
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <label className="fld__check">
                    <input
                      type="checkbox"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                    />
                    <span>I accept this renewal</span>
                  </label>

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={sendCode.isPending}
                      onClick={() => sendCode.mutate()}
                    >
                      {sendCode.isPending ? 'Sending code…' : 'Send code'}
                    </button>
                    <span className="ad__sub">
                      {codeSentTo
                        ? `Code sent to ${codeSentTo}`
                        : `Code goes to ${offer.maskedPhone}`}
                    </span>
                  </div>

                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={12}
                    placeholder="Enter 6-digit code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />

                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={accept.isPending || !consent || code.trim().length < 4}
                    onClick={() => accept.mutate()}
                  >
                    {accept.isPending ? 'Accepting…' : 'Accept'}
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setShowTalk((v) => !v);
                    setShowDecline(false);
                  }}
                >
                  I’d like to talk first
                </button>
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  onClick={() => {
                    setShowDecline((v) => !v);
                    setShowTalk(false);
                  }}
                >
                  Decline
                </button>
              </div>

              {showTalk ? (
                <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.5rem' }}>
                  <textarea
                    rows={3}
                    maxLength={500}
                    placeholder="Optional note or question for the office"
                    value={talkNote}
                    onChange={(e) => setTalkNote(e.target.value)}
                  />
                  <div className="bl__headbtns">
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm nx-btn--primary"
                      disabled={talk.isPending}
                      onClick={() => talk.mutate()}
                    >
                      {talk.isPending ? 'Sending…' : 'Send request to talk'}
                    </button>
                    <button type="button" className="nx-btn nx-btn--sm" onClick={() => setShowTalk(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}

              {showDecline ? (
                <div className="ag__card" style={{ padding: '0.85rem', display: 'grid', gap: '0.5rem' }}>
                  <textarea
                    rows={3}
                    maxLength={500}
                    placeholder="Optional reason for declining"
                    value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                  />
                  <div className="bl__headbtns">
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm nx-btn--danger"
                      disabled={decline.isPending}
                      onClick={() => decline.mutate()}
                    >
                      {decline.isPending ? 'Declining…' : 'Confirm decline'}
                    </button>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      onClick={() => setShowDecline(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}

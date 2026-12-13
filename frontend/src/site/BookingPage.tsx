import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  type PublicBookingDetail,
  type PublicBookingReviewState,
  type PublicSelfCheckState,
  publicSiteApi,
} from './api';
import { PreArrivalSection } from './PreArrivalForm';
import {
  amountDueNow,
  bookingErrorMessage,
  digitsOnly,
  formatMinorKES,
  guestStatusLabel,
  holdTimeLeft,
  howToPayLine,
} from './booking';

export function BookingPage() {
  const { token = '' } = useParams<{ token: string }>();

  const [booking, setBooking] = useState<PublicBookingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [stkPhone, setStkPhone] = useState('');
  const [stkPending, setStkPending] = useState(false);
  const [paying, setPaying] = useState(false);

  const [showCancel, setShowCancel] = useState(false);
  const [cancelCodeSent, setCancelCodeSent] = useState(false);
  const [cancelCode, setCancelCode] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [refundResult, setRefundResult] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    publicSiteApi
      .getBooking(token)
      .then((b) => {
        if (!cancelled) setBooking(b);
      })
      .catch((err) => {
        if (!cancelled) setError(bookingErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Poll every 5 s while HELD or while an STK prompt is pending
  useEffect(() => {
    if (!booking) return;
    if (booking.status !== 'HELD' && !stkPending) return;
    const timer = window.setInterval(() => {
      publicSiteApi
        .getBooking(token)
        .then((b) => {
          setBooking(b);
          if (b.status !== 'HELD' && BigInt(b.owed) === 0n) {
            setStkPending(false);
          }
        })
        .catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [booking, stkPending, token]);

  // Update hold countdown every second while HELD
  useEffect(() => {
    if (booking?.status !== 'HELD' || !booking.holdExpiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [booking?.status, booking?.holdExpiresAt]);

  async function handlePayNow() {
    setPaying(true);
    setError(null);
    try {
      await publicSiteApi.payBooking(token, stkPhone.trim() || undefined);
      setStkPending(true);
    } catch (err) {
      setError(bookingErrorMessage(err));
    } finally {
      setPaying(false);
    }
  }

  async function handleRequestCancelCode() {
    setCancelling(true);
    setError(null);
    try {
      await publicSiteApi.requestCancelCode(token);
      setCancelCodeSent(true);
    } catch (err) {
      setError(bookingErrorMessage(err));
    } finally {
      setCancelling(false);
    }
  }

  async function handleConfirmCancel(e: React.FormEvent) {
    e.preventDefault();
    setCancelling(true);
    setError(null);
    try {
      const res = await publicSiteApi.cancelBooking(token, cancelCode.trim());
      setRefundResult(res.refund);
      const updated = await publicSiteApi.getBooking(token);
      setBooking(updated);
      setShowCancel(false);
    } catch (err) {
      setError(bookingErrorMessage(err));
    } finally {
      setCancelling(false);
    }
  }

  if (loading) {
    return <div className="site-loading">Loading booking…</div>;
  }

  if (!booking) {
    return (
      <div className="site-empty">
        <p>{error ?? 'Booking not found.'}</p>
        <Link to="/" className="site-btn site-btn--ghost">
          ← Back to home
        </Link>
      </div>
    );
  }

  const holdRemainingSec = booking.holdExpiresAt
    ? Math.max(0, Math.floor((new Date(booking.holdExpiresAt).getTime() - nowMs) / 1000))
    : 0;
  const owedBig = BigInt(booking.owed || '0');
  const dueNowAmount = amountDueNow(booking);
  const payLine = howToPayLine(booking);
  const canCancel = ['REQUESTED', 'HELD', 'CONFIRMED'].includes(booking.status);
  const waDigits = digitsOnly(booking.contact.whatsappPhone);

  return (
    <div className="site-booking-page">
      <div className="site-booking-header">
        <div>
          <span className="site-booking-code">Booking {booking.code}</span>
          <h1 className="site-booking-title">{booking.listing.title}</h1>
          <p className="site-muted">
            {booking.dates.checkIn} → {booking.dates.checkOut} ({booking.dates.nights} nights) ·{' '}
            {booking.guests} {booking.guests === 1 ? 'guest' : 'guests'}
          </p>
        </div>
        <span className={`site-status-pill site-status-pill--${booking.status.toLowerCase()}`}>
          {guestStatusLabel(booking.status)}
        </span>
      </div>

      {error && (
        <div className="site-alert site-alert--error" role="alert">
          {error}
        </div>
      )}

      {refundResult !== null && (
        <div className="site-alert site-alert--info">
          Booking cancelled. Policy refund due: {formatMinorKES(refundResult)}.
        </div>
      )}

      {booking.status === 'HELD' && (
        <div className="site-hold-banner">
          <strong>Hold active:</strong> Complete payment of {formatMinorKES(dueNowAmount.toString())} within{' '}
          <span className="site-countdown">
            {holdTimeLeft(holdRemainingSec)}
          </span>{' '}
          to confirm your dates.
        </div>
      )}

      {booking.status === 'REQUESTED' && (
        <div className="site-hold-banner">
          <strong>Request sent:</strong> Waiting for {booking.contact.businessName} to review and
          confirm your stay.
        </div>
      )}

      <div className="site-book__layout">
        <div className="site-book__main">
          {owedBig > 0n && ['HELD', 'CONFIRMED', 'CHECKED_IN'].includes(booking.status) && (
            <section className="site-card-section">
              <h2>Payment</h2>
              <p>
                Amount due now:{' '}
                <strong>
                  {formatMinorKES(dueNowAmount.toString())}
                </strong>
              </p>

              {booking.canPayInApp && (
                <div className="site-mpesa-box">
                  <label className="site-field">
                    <span>M-Pesa phone number (leave blank to use booking phone)</span>
                    <input
                      type="tel"
                      placeholder="0712 345 678"
                      value={stkPhone}
                      onChange={(e) => setStkPhone(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="site-btn site-btn--primary"
                    disabled={paying}
                    onClick={() => void handlePayNow()}
                  >
                    {paying ? 'Sending prompt…' : 'Send M-Pesa prompt'}
                  </button>
                  {stkPending && (
                    <p className="site-muted">
                      Check your phone for the M-Pesa PIN prompt. This page updates automatically.
                    </p>
                  )}
                </div>
              )}

              {payLine ? <p className="site-muted">{payLine}</p> : null}

              {booking.paybill && (
                <div className="site-paybill-box">
                  <h3>Pay via M-Pesa Paybill / Till</h3>
                  <p>
                    Business / Paybill number: <strong>{booking.paybill.number}</strong>
                  </p>
                  <p>
                    Account reference: <strong>{booking.paybill.accountRef}</strong>
                  </p>
                </div>
              )}
            </section>
          )}

          {(booking.address ||
            booking.checkInInstructions ||
            booking.mapUrl ||
            booking.accessCode ||
            booking.accessCodeNote) && (
            <section className="site-card-section">
              <h2>Arrival & check-in details</h2>
              {booking.address && (
                <p>
                  <strong>Location:</strong> {booking.address}
                </p>
              )}
              {booking.mapUrl && (
                <p>
                  <a href={booking.mapUrl} target="_blank" rel="noreferrer">
                    Open in Google Maps for directions
                  </a>
                </p>
              )}
              {booking.checkInInstructions && (
                <p>
                  <strong>Instructions:</strong> {booking.checkInInstructions}
                </p>
              )}
              {booking.accessCode ? (
                <p>
                  <strong>Door code:</strong> <span className="num">{booking.accessCode}</span>
                </p>
              ) : booking.accessCodeNote ? (
                <p className="site-muted">{booking.accessCodeNote}</p>
              ) : null}
              <p className="site-muted">
                Check-in from {booking.contact.checkInTime} · Check-out by{' '}
                {booking.contact.checkOutTime}
              </p>
            </section>
          )}

          <SelfCheckSection
            token={token}
            selfCheck={booking.selfCheck ?? null}
            onUpdated={() => {
              void publicSiteApi.getBooking(token).then(setBooking).catch(() => {});
            }}
          />

          <GuestReviewSection
            token={token}
            businessName={booking.contact.businessName}
            review={booking.review ?? null}
            onSubmitted={() => {
              void publicSiteApi.getBooking(token).then(setBooking).catch(() => {});
            }}
          />

          {booking.registration ? (
            <PreArrivalSection
              token={token}
              guestCount={booking.guests}
              registration={booking.registration}
              onSaved={() => {
                void publicSiteApi.getBooking(token).then(setBooking).catch(() => {});
              }}
            />
          ) : null}

          {booking.houseManual ? (
            <section className="site-card-section">
              <h2>House manual</h2>
              <p style={{ whiteSpace: 'pre-line' }}>{booking.houseManual}</p>
            </section>
          ) : null}

          <section className="site-card-section">
            <h2>Host contact</h2>
            <p>
              <strong>{booking.contact.businessName}</strong>
            </p>
            <div className="site-contact-actions">
              {waDigits && (
                <a
                  href={`https://wa.me/${waDigits}`}
                  target="_blank"
                  rel="noreferrer"
                  className="site-btn site-btn--secondary"
                >
                  WhatsApp host
                </a>
              )}
              {booking.contact.phone && (
                <a href={`tel:${booking.contact.phone}`} className="site-btn site-btn--ghost">
                  Call {booking.contact.phone}
                </a>
              )}
            </div>
          </section>

          {canCancel && (
            <section className="site-card-section">
              <h2>Cancel booking</h2>
              <p className="site-terms-note">{booking.cancellationText}</p>
              <p className="site-muted">
                Amount paid so far: {formatMinorKES(booking.amountPaid)}
              </p>

              {!showCancel ? (
                <button
                  type="button"
                  className="site-btn site-btn--danger"
                  onClick={() => setShowCancel(true)}
                >
                  Cancel booking
                </button>
              ) : (
                <form className="site-cancel-box" onSubmit={(e) => void handleConfirmCancel(e)}>
                  <p>
                    Verify with a 6-digit SMS code sent to the phone number used for this booking.
                  </p>
                  <div className="site-code-row">
                    <button
                      type="button"
                      className="site-btn site-btn--secondary"
                      disabled={cancelling}
                      onClick={() => void handleRequestCancelCode()}
                    >
                      {cancelCodeSent ? 'Resend code' : 'Send verification code'}
                    </button>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="6-digit code"
                      value={cancelCode}
                      onChange={(e) => setCancelCode(e.target.value.replace(/\D/g, ''))}
                      required
                    />
                  </div>
                  <div className="site-contact-actions">
                    <button
                      type="submit"
                      className="site-btn site-btn--danger"
                      disabled={!/^\d{6}$/.test(cancelCode) || cancelling}
                    >
                      {cancelling ? 'Cancelling…' : 'Confirm cancellation'}
                    </button>
                    <button
                      type="button"
                      className="site-btn site-btn--ghost"
                      onClick={() => setShowCancel(false)}
                    >
                      Keep booking
                    </button>
                  </div>
                </form>
              )}
            </section>
          )}
        </div>

        <aside className="site-book__sidebar">
          <div className="site-quote-card">
            <h3>Price breakdown</h3>
            <div className="site-quote-lines">
              {booking.lines.map((line, i) => (
                <div key={`${line.kind}-${i}`} className="site-quote-line">
                  <span>{line.label}</span>
                  <span>{formatMinorKES(line.amount)}</span>
                </div>
              ))}
              <div className="site-quote-total">
                <span>Total</span>
                <strong>{formatMinorKES(booking.total)}</strong>
              </div>
              <div className="site-quote-line">
                <span>Paid</span>
                <span>{formatMinorKES(booking.amountPaid)}</span>
              </div>
              {BigInt(booking.amountRefunded || '0') > 0n && (
                <div className="site-quote-line">
                  <span>Refunded</span>
                  <span>{formatMinorKES(booking.amountRefunded)}</span>
                </div>
              )}
              <div className="site-quote-due">
                <span>Balance owed</span>
                <strong>{formatMinorKES(booking.owed)}</strong>
              </div>
            </div>
            <p className="site-terms-note">{booking.payWhenText}</p>
          </div>
        </aside>
      </div>
    </div>
  );
}

export function SelfCheckSection({
  token,
  selfCheck,
  onUpdated,
  initialConfirming = false,
  initialError = null,
}: {
  token: string;
  selfCheck: PublicSelfCheckState | null;
  onUpdated?: () => void;
  initialConfirming?: boolean;
  initialError?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(initialConfirming);
  const [err, setErr] = useState<string | null>(initialError);

  if (!selfCheck || (!selfCheck.canArrive && !selfCheck.canLeave && !selfCheck.note)) {
    return null;
  }

  async function handleArrive() {
    setBusy(true);
    setErr(null);
    try {
      await publicSiteApi.selfCheckIn(token);
      onUpdated?.();
    } catch (e) {
      setErr(bookingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleLeave() {
    setBusy(true);
    setErr(null);
    try {
      await publicSiteApi.selfCheckOut(token);
      setConfirmingLeave(false);
      onUpdated?.();
    } catch (e) {
      setErr(bookingErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="site-card-section">
      <h2>Your stay</h2>
      {err ? (
        <div className="site-alert site-alert--error" role="alert">
          {err}
        </div>
      ) : null}

      {selfCheck.canArrive ? (
        <button
          type="button"
          className="site-btn site-btn--primary"
          disabled={busy}
          onClick={() => void handleArrive()}
        >
          {busy ? 'Checking in…' : "I've arrived"}
        </button>
      ) : null}

      {selfCheck.canLeave ? (
        confirmingLeave ? (
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            <p style={{ margin: 0 }}>
              Have you left and handed back the keys? You can&apos;t undo this.
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="site-btn site-btn--primary"
                disabled={busy}
                onClick={() => void handleLeave()}
              >
                {busy ? 'Checking out…' : "Yes, I've left"}
              </button>
              <button
                type="button"
                className="site-btn site-btn--ghost"
                disabled={busy}
                onClick={() => setConfirmingLeave(false)}
              >
                Not yet
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="site-btn site-btn--primary"
            disabled={busy}
            onClick={() => {
              setErr(null);
              setConfirmingLeave(true);
            }}
          >
            I&apos;ve left
          </button>
        )
      ) : null}

      {!selfCheck.canArrive && !selfCheck.canLeave && selfCheck.note ? (
        <p className="site-muted" style={{ margin: 0 }}>
          {selfCheck.note}
        </p>
      ) : null}
    </section>
  );
}

const REVIEW_ROWS = [
  { key: 'cleanliness', label: 'Cleanliness' },
  { key: 'accuracy', label: 'Accuracy' },
  { key: 'location', label: 'Location' },
  { key: 'value', label: 'Value' },
] as const;

export function GuestReviewSection({
  token,
  businessName,
  review,
  onSubmitted,
}: {
  token: string;
  businessName: string;
  review: PublicBookingReviewState | null;
  onSubmitted?: () => void;
}) {
  // 0 = not rated yet: a review is only sent once the guest has picked all four.
  const [ratings, setRatings] = useState({ cleanliness: 0, accuracy: 0, location: 0, value: 0 });
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const allRated = Object.values(ratings).every((r) => r >= 1);

  if (!review) return null;

  if (!review.canReview) {
    const g = review.given;
    return (
      <section className="site-card-section">
        <h2>Your review</h2>
        {g.removed ? (
          <div className="site-alert site-alert--info" style={{ marginBottom: '0.5rem' }}>
            KodiHQ removed this review from the site
            {g.removalReason ? `: ${g.removalReason}` : '.'}
          </div>
        ) : null}
        <p style={{ margin: '0 0 0.5rem', fontWeight: 600 }}>★ {g.overall.toFixed(1)} / 5</p>
        <p className="site-muted" style={{ margin: '0 0 0.5rem', fontSize: '0.9rem' }}>
          Cleanliness {g.cleanliness}/5 · Accuracy {g.accuracy}/5 · Location {g.location}/5 · Value{' '}
          {g.value}/5
        </p>
        {g.comment ? <p style={{ whiteSpace: 'pre-line', margin: '0 0 0.5rem' }}>{g.comment}</p> : null}
        {g.hostReply ? (
          <div
            style={{
              marginTop: '0.5rem',
              paddingLeft: '0.75rem',
              borderLeft: '2px solid var(--border, #d1d5db)',
            }}
          >
            <div className="site-muted" style={{ fontSize: '0.85rem', fontWeight: 600 }}>
              Host reply
            </div>
            <p style={{ margin: '0.15rem 0 0', whiteSpace: 'pre-line' }}>{g.hostReply}</p>
          </div>
        ) : null}
      </section>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      await publicSiteApi.submitReview(token, {
        ...ratings,
        comment: comment.trim() || null,
      });
      onSubmitted?.();
    } catch (e) {
      setErr(bookingErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="site-card-section">
      <h2>Leave a review</h2>
      {err ? (
        <div className="site-alert site-alert--error" role="alert">
          {err}
        </div>
      ) : null}
      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '0.75rem' }}>
        {REVIEW_ROWS.map((row) => (
          <div
            key={row.key}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}
          >
            <span>{row.label}</span>
            <div style={{ display: 'flex', gap: '0.25rem' }} role="radiogroup" aria-label={row.label}>
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  aria-label={`${row.label} ${star} of 5`}
                  aria-pressed={ratings[row.key] === star}
                  className={
                    ratings[row.key] >= star ? 'site-btn site-btn--primary' : 'site-btn site-btn--ghost'
                  }
                  style={{ padding: '0.25rem 0.5rem', minWidth: '2rem' }}
                  onClick={() => setRatings((prev) => ({ ...prev, [row.key]: star }))}
                >
                  ★
                </button>
              ))}
            </div>
          </div>
        ))}

        <label className="site-field">
          <span>Comment (optional)</span>
          <textarea
            rows={4}
            maxLength={2000}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Share what stood out about your stay…"
          />
        </label>

        <button type="submit" className="site-btn site-btn--primary" disabled={saving || !allRated}>
          {saving ? 'Sending…' : 'Send review'}
        </button>

        {!allRated ? (
          <p className="site-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Rate all four to send your review.
          </p>
        ) : null}

        <p className="site-muted" style={{ margin: 0, fontSize: '0.85rem' }}>
          Your review is shown on {businessName}&apos;s website with your first name.
        </p>
      </form>
    </section>
  );
}

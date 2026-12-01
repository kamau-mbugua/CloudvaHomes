import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  formatNairobiViewingTime,
  groupViewingTimesByDay,
} from '../features/applicants/rules';
import { formatDay } from '../lib/dates';
import {
  PublicSiteApiError,
  type PublicSiteData,
  type PublicVacancy,
  photoSrc,
  publicSiteApi,
} from './api';
import { formatMinorKES, nairobiToday } from './booking';
import { vacancySpecsText, vacancyWhatsappLink } from './rentFilters';
import { WhatsAppIcon } from './WhatsAppIcon';

interface RentDetailPageProps {
  site: PublicSiteData;
}

function sourceFromParam(
  raw: string | null,
): 'WEBSITE' | 'WHATSAPP' | 'FACEBOOK' | 'WAITLIST' | 'EMBED' {
  const clean = raw?.trim().toLowerCase();
  if (clean === 'whatsapp') return 'WHATSAPP';
  if (clean === 'facebook') return 'FACEBOOK';
  if (clean === 'waitlist') return 'WAITLIST';
  if (clean === 'embed') return 'EMBED';
  return 'WEBSITE';
}

export function RentDetailPage({ site }: RentDetailPageProps) {
  const { vacancyId = '' } = useParams<{ vacancyId: string }>();
  const [searchParams] = useSearchParams();
  const enquirySource = sourceFromParam(searchParams.get('src'));

  const [vacancy, setVacancy] = useState<PublicVacancy | null>(null);
  const [viewingTimes, setViewingTimes] = useState<string[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Enquiry form state
  const [step, setStep] = useState<'form' | 'code' | 'done'>('form');
  const [name, setName] = useState('');
  const [enquirerPhone, setEnquirerPhone] = useState('');
  const [moveInDate, setMoveInDate] = useState('');
  const [message, setMessage] = useState('');
  const [selectedViewingAt, setSelectedViewingAt] = useState('');
  const [code, setCode] = useState('');
  const [codeAlreadySent, setCodeAlreadySent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [bookedViewingAt, setBookedViewingAt] = useState<string | null>(null);

  const currentKey = `${site.slug}:${vacancyId}`;
  const loading = loadedKey !== currentKey;

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      publicSiteApi.getRent(site.slug, vacancyId),
      publicSiteApi
        .getRentViewingTimes(site.slug, vacancyId)
        .catch(() => ({ times: [] as string[] })),
    ])
      .then(([detail, vt]) => {
        if (cancelled) return;
        document.title = `${detail.title} · ${site.businessName}`;
        setVacancy(detail);
        setViewingTimes(vt.times);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setVacancy(null);
        setError(err instanceof Error ? err.message : 'Unable to load this home');
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(`${site.slug}:${vacancyId}`);
      });
    return () => {
      cancelled = true;
    };
  }, [site.slug, site.businessName, vacancyId]);

  const today = nairobiToday();
  const groupedDays = useMemo(
    () => groupViewingTimesByDay(viewingTimes, today),
    [viewingTimes, today],
  );

  if (loading) {
    return <div className="site-loading">Loading details…</div>;
  }

  if (error || !vacancy) {
    return (
      <div className="site-empty">
        <p>{error ?? 'This home is no longer available.'}</p>
        <Link to="/rent" className="site-btn site-btn--ghost">
          ← Back to available homes
        </Link>
      </div>
    );
  }

  const availableLabel =
    vacancy.availableFrom <= today
      ? 'Available now'
      : `Available from ${formatDay(vacancy.availableFrom)}`;
  const specs = vacancySpecsText(vacancy);
  const placeLabel = vacancy.property.location
    ? `${vacancy.property.name} · ${vacancy.property.location}`
    : vacancy.property.name;
  const pageUrl = `${window.location.origin}/rent/${vacancy.id}`;
  const phone = vacancy.contactPhone ?? site.contactPhone;
  const waHref = vacancyWhatsappLink(
    vacancy.whatsappPhone ?? site.whatsappPhone,
    vacancy.title,
    pageUrl,
  );

  const handleSendCode = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (name.trim().length < 2) {
      setFormError('Enter your name.');
      return;
    }
    if (!enquirerPhone.trim()) {
      setFormError('Enter your Kenyan phone number.');
      return;
    }
    // If we already sent a code and returned here because a slot filled up, reuse the code step!
    if (codeAlreadySent && code.trim().length === 6) {
      await submitWithCode();
      return;
    }

    setBusy(true);
    try {
      await publicSiteApi.verifyRentPhone(site.slug, vacancy.id, enquirerPhone.trim());
      setCodeAlreadySent(true);
      setStep('code');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const submitWithCode = async () => {
    setFormError(null);
    if (!/^\d{6}$/.test(code.trim())) {
      setFormError('Enter the 6-digit code sent by SMS.');
      return;
    }
    setBusy(true);
    try {
      const res = await publicSiteApi.submitRentEnquiry(site.slug, vacancy.id, {
        name: name.trim(),
        phone: enquirerPhone.trim(),
        code: code.trim(),
        ...(moveInDate ? { moveInDate } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
        ...(selectedViewingAt ? { viewingAt: selectedViewingAt } : {}),
        source: enquirySource,
      });
      setBookedViewingAt(res.viewing?.startsAt ?? null);
      setStep('done');
    } catch (err) {
      if (
        err instanceof PublicSiteApiError &&
        (err.code === 'VIEWING_TIME_FULL' || err.code === 'VIEWING_TIME_INVALID')
      ) {
        // Refresh bookable times and return to the picker without discarding the valid code!
        const fresh = await publicSiteApi
          .getRentViewingTimes(site.slug, vacancy.id)
          .catch(() => ({ times: [] as string[] }));
        setViewingTimes(fresh.times);
        setSelectedViewingAt('');
        setStep('form');
        setFormError(err.message);
      } else {
        setFormError(err instanceof Error ? err.message : 'Unable to send enquiry.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerifySubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitWithCode();
  };

  const handleResendCode = async () => {
    setFormError(null);
    setBusy(true);
    try {
      await publicSiteApi.verifyRentPhone(site.slug, vacancy.id, enquirerPhone.trim());
      setCode('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to resend code.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="site-unit">
      <div className="site-unit__top">
        <Link to="/rent" className="site-back-link">
          ← All homes at {site.businessName}
        </Link>
        <h1 className="site-unit__title">{vacancy.title}</h1>
        <p className="site-unit__subtitle">
          {placeLabel}
          {specs ? ` · ${specs}` : ''}
          {` · ${availableLabel}`}
        </p>
      </div>

      {vacancy.photos.length > 0 ? (
        <div className="site-gallery">
          {vacancy.photos.map((photo, idx) => (
            <img
              key={photo.id}
              src={photoSrc(photo.url, idx === 0 ? 1024 : 480)!}
              alt={photo.caption ?? `${vacancy.title} photo ${idx + 1}`}
              loading={idx === 0 ? 'eager' : 'lazy'}
              decoding="async"
              className={idx === 0 ? 'site-gallery__main' : 'site-gallery__thumb'}
            />
          ))}
        </div>
      ) : null}

      <div className="site-unit__layout">
        <div className="site-unit__main">
          {vacancy.description ? (
            <section className="site-unit__block">
              <h2>About this home</h2>
              <p style={{ whiteSpace: 'pre-line' }}>{vacancy.description}</p>
            </section>
          ) : null}

          {vacancy.features.length > 0 ? (
            <section className="site-unit__block">
              <h2>Features</h2>
              <div className="site-chips">
                {vacancy.features.map((f) => (
                  <span key={f} className="site-chip">
                    {f}
                  </span>
                ))}
              </div>
            </section>
          ) : null}

          <section className="site-unit__block">
            <h2>Before you move in</h2>
            {vacancy.moveInCosts.lines.length > 0 ? (
              <div className="site-quote-lines">
                {vacancy.moveInCosts.lines.map((line, i) => (
                  <div key={`${line.description}-${i}`} className="site-quote-line">
                    <span>
                      {line.description}
                      {line.refundable ? ' (refundable)' : ''}
                    </span>
                    <span>{formatMinorKES(line.amount)}</span>
                  </div>
                ))}
                <div className="site-quote-total">
                  <span>Total before moving in</span>
                  <strong>{formatMinorKES(vacancy.moveInCosts.total)}</strong>
                </div>
              </div>
            ) : (
              <p className="site-muted">
                First month’s rent: {formatMinorKES(vacancy.rentAmount)}. Ask {site.businessName}{' '}
                about deposit and lease charges.
              </p>
            )}
          </section>
        </div>

        <aside className="site-unit__sidebar">
          <div className="site-quote-card" style={{ display: 'grid', gap: '0.85rem' }}>
            <div>
              <div className="site-quote-card__price">
                <strong>{formatMinorKES(vacancy.rentAmount)}</strong>
                <span> / month</span>
              </div>
              <p className="site-muted" style={{ margin: '0.25rem 0 0' }}>
                {availableLabel}
              </p>
            </div>

            {step === 'done' ? (
              <div
                style={{
                  padding: '0.9rem',
                  borderRadius: '0.6rem',
                  background: 'var(--site-surface-alt, rgba(16, 185, 129, 0.08))',
                  border: '1px solid var(--site-border, #d1d5db)',
                  display: 'grid',
                  gap: '0.45rem',
                }}
                role="status"
              >
                <strong>Thank you — we’ve received your enquiry!</strong>
                {bookedViewingAt ? (
                  <p style={{ margin: 0 }}>
                    Your viewing is booked for{' '}
                    <strong>{formatNairobiViewingTime(bookedViewingAt)}</strong>. We’ve also sent a
                    confirmation SMS to {enquirerPhone}.
                  </p>
                ) : (
                  <p style={{ margin: 0 }}>
                    {site.businessName} will get in touch with you on {enquirerPhone}.
                  </p>
                )}
              </div>
            ) : step === 'code' ? (
              <form onSubmit={handleVerifySubmit} style={{ display: 'grid', gap: '0.65rem' }}>
                <p className="site-muted" style={{ margin: 0, fontSize: '0.88rem' }}>
                  Enter the 6-digit code sent to <strong>{enquirerPhone}</strong>.
                </p>
                {formError ? (
                  <p className="site-alert site-alert--error" role="alert">
                    {formError}
                  </p>
                ) : null}
                <label className="site-field">
                  <span>Verification code</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D+/g, ''))}
                    required
                  />
                </label>
                <button
                  type="submit"
                  className="site-btn site-btn--primary site-btn--full"
                  disabled={busy}
                >
                  {busy
                    ? 'Sending…'
                    : selectedViewingAt
                      ? 'Confirm & book viewing'
                      : 'Confirm & send enquiry'}
                </button>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="site-btn site-btn--ghost site-btn--sm"
                    disabled={busy}
                    onClick={() => {
                      setFormError(null);
                      setStep('form');
                    }}
                  >
                    ← Edit details
                  </button>
                  <button
                    type="button"
                    className="site-btn site-btn--ghost site-btn--sm"
                    disabled={busy}
                    onClick={() => void handleResendCode()}
                  >
                    Resend code
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={(e) => void handleSendCode(e)} style={{ display: 'grid', gap: '0.65rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem' }}>Enquire or book a viewing</h3>
                {formError ? (
                  <p className="site-alert site-alert--error" role="alert">
                    {formError}
                  </p>
                ) : null}
                <label className="site-field">
                  <span>Your name</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </label>
                <label className="site-field">
                  <span>Phone number</span>
                  <input
                    type="tel"
                    placeholder="0712 345 678"
                    value={enquirerPhone}
                    onChange={(e) => {
                      setEnquirerPhone(e.target.value);
                      setCodeAlreadySent(false);
                      setCode('');
                    }}
                    required
                  />
                </label>
                <label className="site-field">
                  <span>Preferred move-in date (optional)</span>
                  <input
                    type="date"
                    min={today}
                    value={moveInDate}
                    onChange={(e) => setMoveInDate(e.target.value)}
                  />
                </label>
                <label className="site-field">
                  <span>Message (optional)</span>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    placeholder="Questions or details…"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>

                {groupedDays.length > 0 ? (
                  <div style={{ display: 'grid', gap: '0.45rem' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '0.86rem',
                      }}
                    >
                      <strong>Pick a viewing time (optional)</strong>
                      {selectedViewingAt ? (
                        <button
                          type="button"
                          className="site-btn site-btn--ghost site-btn--sm"
                          onClick={() => setSelectedViewingAt('')}
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                    <div
                      style={{
                        maxHeight: '11rem',
                        overflowY: 'auto',
                        display: 'grid',
                        gap: '0.5rem',
                        paddingRight: '0.2rem',
                      }}
                    >
                      {groupedDays.map((dayGroup) => (
                        <div key={dayGroup.day} style={{ display: 'grid', gap: '0.25rem' }}>
                          <span className="site-muted" style={{ fontSize: '0.78rem' }}>
                            {dayGroup.dayLabel}
                          </span>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                            {dayGroup.times.map((slot) => {
                              const picked = selectedViewingAt === slot.iso;
                              return (
                                <button
                                  key={slot.iso}
                                  type="button"
                                  className={
                                    picked
                                      ? 'site-btn site-btn--primary site-btn--sm'
                                      : 'site-btn site-btn--secondary site-btn--sm'
                                  }
                                  onClick={() =>
                                    setSelectedViewingAt(picked ? '' : slot.iso)
                                  }
                                >
                                  {slot.timeLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <button
                  type="submit"
                  className="site-btn site-btn--primary site-btn--full"
                  disabled={busy}
                >
                  {busy
                    ? 'Sending…'
                    : codeAlreadySent && code.trim().length === 6
                      ? selectedViewingAt
                        ? 'Book viewing'
                        : 'Send enquiry'
                      : selectedViewingAt
                        ? 'Continue to book viewing'
                        : 'Send enquiry'}
                </button>
              </form>
            )}

            <div
              style={{
                borderTop: '1px solid var(--site-border, #e5e7eb)',
                paddingTop: '0.75rem',
                display: 'grid',
                gap: '0.5rem',
              }}
            >
              {waHref ? (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noreferrer"
                  className="site-btn site-btn--whatsapp site-btn--full"
                >
                  <WhatsAppIcon size={18} /> WhatsApp
                </a>
              ) : null}
              {phone ? (
                <a href={`tel:${phone}`} className="site-btn site-btn--secondary site-btn--full">
                  Call {phone}
                </a>
              ) : null}
            </div>
          </div>
        </aside>
      </div>

      {waHref || phone ? (
        <div className="site-sticky-bar">
          <div>
            <div className="site-sticky-bar__price">
              {formatMinorKES(vacancy.rentAmount)} / month
            </div>
            <div className="site-sticky-bar__sub">{availableLabel}</div>
          </div>
          {waHref ? (
            <a
              href={waHref}
              target="_blank"
              rel="noreferrer"
              className="site-btn site-btn--whatsapp"
            >
              WhatsApp
            </a>
          ) : phone ? (
            <a href={`tel:${phone}`} className="site-btn site-btn--primary">
              Call
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatDay } from '../lib/dates';
import { type PublicSiteData, type PublicVacancy, photoSrc, publicSiteApi } from './api';
import { formatMinorKES, nairobiToday } from './booking';
import { vacancySpecsText, vacancyWhatsappLink } from './rentFilters';
import { WhatsAppIcon } from './WhatsAppIcon';

interface RentDetailPageProps {
  site: PublicSiteData;
}

export function RentDetailPage({ site }: RentDetailPageProps) {
  const { vacancyId = '' } = useParams<{ vacancyId: string }>();
  const [vacancy, setVacancy] = useState<PublicVacancy | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentKey = `${site.slug}:${vacancyId}`;
  const loading = loadedKey !== currentKey;

  useEffect(() => {
    let cancelled = false;
    publicSiteApi
      .getRent(site.slug, vacancyId)
      .then((detail) => {
        if (cancelled) return;
        document.title = `${detail.title} · ${site.businessName}`;
        setVacancy(detail);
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

  const today = nairobiToday();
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
          <div className="site-quote-card">
            <div className="site-quote-card__price">
              <strong>{formatMinorKES(vacancy.rentAmount)}</strong>
              <span> / month</span>
            </div>
            <p className="site-muted" style={{ margin: '0.35rem 0 0.9rem' }}>
              {availableLabel}
            </p>

            <div style={{ display: 'grid', gap: '0.55rem' }}>
              {waHref ? (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noreferrer"
                  className="site-btn site-btn--whatsapp site-btn--full"
                >
                  <WhatsAppIcon size={18} /> Enquire on WhatsApp
                </a>
              ) : null}
              {phone ? (
                <a
                  href={`tel:${phone}`}
                  className="site-btn site-btn--primary site-btn--full"
                >
                  Call {phone}
                </a>
              ) : null}
            </div>
          </div>
        </aside>
      </div>

      {(waHref || phone) ? (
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

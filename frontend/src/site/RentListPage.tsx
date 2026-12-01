import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDay } from '../lib/dates';
import { type PublicSiteData, type PublicVacancy, photoSrc, publicSiteApi } from './api';
import { digitsOnly, formatMinorKES, nairobiToday } from './booking';
import {
  EMPTY_RENT_FILTERS,
  type RentFilters,
  activeRentFilterCount,
  filterVacancies,
  propertiesOf,
  toRentQuery,
  vacancySpecsText,
  vacancyWhatsappLink,
} from './rentFilters';
import { WaitlistPanel } from './WaitlistPanel';
import { prefillWaitlistFromRentFilters } from './waitlistRules';
import { WhatsAppIcon } from './WhatsAppIcon';

interface RentListPageProps {
  site: PublicSiteData;
}

export function RentListPage({ site }: RentListPageProps) {
  const [allVacancies, setAllVacancies] = useState<PublicVacancy[]>([]);
  const [serverVacancies, setServerVacancies] = useState<PublicVacancy[] | null>(null);
  const [loadedSlug, setLoadedSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<RentFilters>(EMPTY_RENT_FILTERS);
  const [maxRentInput, setMaxRentInput] = useState('');

  const loading = loadedSlug !== site.slug;
  const today = nairobiToday();
  const waDigits = digitsOnly(site.whatsappPhone);
  const contactHref = waDigits
    ? `https://wa.me/${waDigits}`
    : site.contactPhone
      ? `tel:${site.contactPhone}`
      : null;

  useEffect(() => {
    let cancelled = false;
    publicSiteApi
      .listRent(site.slug)
      .then((res) => {
        if (cancelled) return;
        setAllVacancies(res.vacancies);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load homes to rent');
      })
      .finally(() => {
        if (!cancelled) setLoadedSlug(site.slug);
      });
    return () => {
      cancelled = true;
    };
  }, [site.slug]);

  const rentQuery = useMemo(() => toRentQuery(filters), [filters]);
  const hasServerQuery = rentQuery.bedrooms !== undefined || rentQuery.maxRent !== undefined;

  useEffect(() => {
    if (!hasServerQuery) return;
    let cancelled = false;
    publicSiteApi
      .listRent(site.slug, rentQuery)
      .then((res) => {
        if (!cancelled) setServerVacancies(res.vacancies);
      })
      .catch(() => {
        if (!cancelled) setServerVacancies(null);
      });
    return () => {
      cancelled = true;
    };
  }, [site.slug, hasServerQuery, rentQuery]);

  const properties = useMemo(() => propertiesOf(allVacancies), [allVacancies]);
  const waitlistPrefill = useMemo(
    () => prefillWaitlistFromRentFilters(filters, site.rentProperties ?? []),
    [filters, site.rentProperties],
  );
  const visible = useMemo(
    () => filterVacancies(hasServerQuery && serverVacancies ? serverVacancies : allVacancies, filters),
    [hasServerQuery, serverVacancies, allVacancies, filters],
  );
  const filterCount = activeRentFilterCount(filters);
  const hasAny = allVacancies.length > 0;

  const setFilter = (patch: Partial<RentFilters>) => setFilters((prev) => ({ ...prev, ...patch }));

  const clearFilters = () => {
    setFilters(EMPTY_RENT_FILTERS);
    setMaxRentInput('');
  };

  if (loading) {
    return (
      <div className="site-loading" role="status">
        <span className="site-spinner" aria-hidden="true" />
        Loading homes to rent…
      </div>
    );
  }

  return (
    <div className="site-home">
      <section className="site-hero">
        <div className="site-hero__inner">
          <p className="site-hero__eyebrow">Homes to rent</p>
          <h1 className="site-hero__title">{site.businessName}</h1>
          {site.about ? <p className="site-hero__about">{site.about}</p> : null}
        </div>
      </section>

      <section className="site-section" id="rent">
        <div className="site-section__head">
          <h2>Available homes</h2>
          {hasAny ? (
            <span>
              {visible.length} {visible.length === 1 ? 'home' : 'homes'}
            </span>
          ) : null}
        </div>

        {error ? <p className="site-alert site-alert--error">{error}</p> : null}

        {allVacancies.length > 1 ? (
          <div className="site-filters" role="search" aria-label="Filter homes to rent">
            {properties.length > 1 ? (
              <select
                aria-label="Property"
                value={filters.property}
                onChange={(e) => setFilter({ property: e.target.value })}
              >
                <option value="">All properties</option>
                {properties.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            ) : null}
            <select
              aria-label="Bedrooms"
              value={filters.bedrooms ?? ''}
              onChange={(e) =>
                setFilter({ bedrooms: e.target.value === '' ? null : Number(e.target.value) })
              }
            >
              <option value="">Any bedrooms</option>
              <option value={0}>Studio</option>
              <option value={1}>1 bedroom</option>
              <option value={2}>2 bedrooms</option>
              <option value={3}>3 bedrooms</option>
              <option value={4}>4 bedrooms</option>
            </select>
            <input
              type="number"
              min={0}
              step={1000}
              aria-label="Max rent (KES)"
              placeholder="Max rent (KES)"
              value={maxRentInput}
              onChange={(e) => {
                const raw = e.target.value;
                setMaxRentInput(raw);
                const parsed = raw.trim() === '' ? null : Number(raw);
                setFilter({
                  maxRentKes: parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                });
              }}
            />
            {filterCount > 0 ? (
              <button
                type="button"
                className="site-btn site-btn--ghost site-btn--sm"
                onClick={clearFilters}
              >
                Clear ({filterCount})
              </button>
            ) : null}
          </div>
        ) : null}

        {!hasAny ? (
          <div className="site-empty site-empty--welcome">
            <div className="site-not-found__icon" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="28"
                height="28"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 10.5 12 3l9 7.5" />
                <path d="M5 9.5V20h14V9.5" />
                <path d="M10 20v-5h4v5" />
              </svg>
            </div>
            <h3>No homes available right now</h3>
            <p>
              All homes at {site.businessName} are currently occupied. Check back soon, or get in
              touch to ask about upcoming availability.
            </p>
            {contactHref ? (
              <a
                href={contactHref}
                target={waDigits ? '_blank' : undefined}
                rel="noreferrer"
                className="site-btn site-btn--primary"
              >
                {waDigits ? 'Message on WhatsApp' : 'Call us'}
              </a>
            ) : null}
          </div>
        ) : visible.length === 0 ? (
          <div className="site-empty">
            <p>No homes match these filters.</p>
            <button type="button" className="site-btn site-btn--ghost" onClick={clearFilters}>
              Show all homes
            </button>
          </div>
        ) : (
          <div className="site-grid">
            {visible.map((v) => {
              const specs = vacancySpecsText(v);
              const detailUrl = `${window.location.origin}/rent/${v.id}`;
              const waHref = vacancyWhatsappLink(
                v.whatsappPhone ?? site.whatsappPhone,
                v.title,
                detailUrl,
              );
              const placeLabel = v.property.location
                ? `${v.property.name} · ${v.property.location}`
                : v.property.name;
              const availableLabel =
                v.availableFrom <= today
                  ? 'Available now'
                  : `Available ${formatDay(v.availableFrom)}`;

              return (
                <article key={v.id} className="site-card">
                  <Link to={`/rent/${v.id}`} className="site-card__link">
                    <div className="site-card__media">
                      {v.coverUrl ? (
                        <img
                          src={photoSrc(v.coverUrl, 480)!}
                          srcSet={`${photoSrc(v.coverUrl, 480)} 480w, ${photoSrc(v.coverUrl, 1024)} 1024w`}
                          sizes="(max-width: 640px) 100vw, (max-width: 1100px) 50vw, 330px"
                          alt={v.title}
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <div className="site-card__placeholder">{v.title.slice(0, 1)}</div>
                      )}
                      <span className="site-card__badge">{availableLabel}</span>
                    </div>
                    <div className="site-card__body">
                      <h3 className="site-card__title">{v.title}</h3>
                      <p className="site-card__specs">
                        {placeLabel}
                        {specs ? ` · ${specs}` : ''}
                      </p>
                      <div className="site-card__price-row">
                        <div>
                          <span className="site-card__price">{formatMinorKES(v.rentAmount)}</span>
                          <span className="site-card__per"> / month</span>
                        </div>
                      </div>
                    </div>
                  </Link>
                  <div className="site-card__actions">
                    <Link
                      to={`/rent/${v.id}`}
                      className="site-btn site-btn--primary site-btn--sm site-card__book"
                    >
                      View details
                    </Link>
                    {waHref ? (
                      <a
                        href={waHref}
                        target="_blank"
                        rel="noreferrer"
                        className="site-btn site-btn--whatsapp site-btn--sm"
                        aria-label={`Ask about ${v.title} on WhatsApp`}
                      >
                        <WhatsAppIcon size={16} /> WhatsApp
                      </a>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <WaitlistPanel
          site={site}
          defaultPropertyId={waitlistPrefill.propertyId}
          defaultMinBedrooms={waitlistPrefill.minBedrooms}
          defaultMaxRentKes={waitlistPrefill.maxRentKes}
        />
      </section>
    </div>
  );
}

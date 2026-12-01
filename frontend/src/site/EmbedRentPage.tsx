import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDay } from '../lib/dates';
import { type PublicSiteData, type PublicVacancy, photoSrc, publicSiteApi } from './api';
import { formatMinorKES, nairobiToday } from './booking';
import {
  EMPTY_RENT_FILTERS,
  type RentFilters,
  activeRentFilterCount,
  filterVacancies,
  propertiesOf,
  vacancySpecsText,
} from './rentFilters';
import { buildEmbedHeightMessage, buildEmbedVacancyUrl } from './waitlistRules';

interface EmbedRentPageProps {
  site: PublicSiteData;
}

export function EmbedRentPage({ site }: EmbedRentPageProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [vacancies, setVacancies] = useState<PublicVacancy[]>([]);
  const [loadedSlug, setLoadedSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<RentFilters>(EMPTY_RENT_FILTERS);
  const [maxRentInput, setMaxRentInput] = useState('');

  const enabled = Boolean(site.embedEnabled);
  const loading = enabled && loadedSlug !== site.slug;
  const today = nairobiToday();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    publicSiteApi
      .listRent(site.slug)
      .then((res) => {
        if (cancelled) return;
        setVacancies(res.vacancies);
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
  }, [enabled, site.slug]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof window === 'undefined' || window.parent === window) return;

    const postHeight = () => {
      const msg = buildEmbedHeightMessage(el.getBoundingClientRect().height);
      window.parent.postMessage(msg, '*');
    };

    postHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => postHeight());
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, loading, vacancies.length, filters]);

  const properties = useMemo(() => propertiesOf(vacancies), [vacancies]);
  const visible = useMemo(() => filterVacancies(vacancies, filters), [vacancies, filters]);
  const filterCount = activeRentFilterCount(filters);

  const setFilter = (patch: Partial<RentFilters>) => setFilters((prev) => ({ ...prev, ...patch }));
  const clearFilters = () => {
    setFilters(EMPTY_RENT_FILTERS);
    setMaxRentInput('');
  };

  if (!enabled) {
    return (
      <div
        ref={rootRef}
        style={{
          padding: '1.25rem',
          fontFamily: 'inherit',
          color: 'var(--site-text, #0f172a)',
        }}
      >
        <p style={{ margin: 0 }}>This list isn&apos;t enabled for other websites yet.</p>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      style={{
        padding: '1rem',
        display: 'grid',
        gap: '1rem',
        color: 'var(--site-text, #0f172a)',
      }}
    >
      {error ? <p className="site-alert site-alert--error">{error}</p> : null}

      {loading ? (
        <div className="site-loading" role="status">
          <span className="site-spinner" aria-hidden="true" />
          Loading homes to rent…
        </div>
      ) : (
        <>
          {vacancies.length > 1 ? (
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
                    maxRentKes:
                      parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null,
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

          {vacancies.length === 0 ? (
            <div className="site-empty">
              <p>No homes available right now.</p>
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
                const href = buildEmbedVacancyUrl(window.location.origin, v.id);
                const placeLabel = v.property.location
                  ? `${v.property.name} · ${v.property.location}`
                  : v.property.name;
                const availableLabel =
                  v.availableFrom <= today
                    ? 'Available now'
                    : `Available ${formatDay(v.availableFrom)}`;

                return (
                  <article key={v.id} className="site-card">
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="site-card__link"
                    >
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
                    </a>
                    <div className="site-card__actions">
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="site-btn site-btn--primary site-btn--sm site-card__book"
                      >
                        View details ↗
                      </a>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      <div
        style={{
          fontSize: '0.78rem',
          color: 'var(--site-muted, #64748b)',
          textAlign: 'right',
        }}
      >
        <a
          href="https://kodihq.co.ke"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'inherit', textDecoration: 'none' }}
        >
          Listed with KodiHQ
        </a>
      </div>
    </div>
  );
}

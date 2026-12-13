import { useRef, useState } from 'react';
import { copyText } from '../../lib/clipboard';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { Link, useSearchParams } from 'react-router-dom';
import { useCan } from '../../lib/auth/useAuth';
import { useToast } from '../../lib/useToast';
import { useAuthedBlobUrl } from '../uploads/api';
import {
  fromApiRules,
  guestPaymentWarning,
  legalPayload,
  staysErrorMessage,
  staysKeys,
  toApiRules,
  validateStayRules,
} from './api';
import { resizeImage } from './resizeImage';
import {
  buildEmbedSnippet,
  MAX_EMBED_ORIGINS,
  normalizeEmbedOrigin,
} from './embedSnippet';
import { RulesFields } from './RulesFields';
import { LegalFields, type LegalKey, ThemeFields } from './SiteLookAndLegal';
import type { HostSite, SlugCheckResult, StayRules } from './types';

const HOST_SITE_TABS = [
  { key: 'address', label: 'Web address' },
  { key: 'business', label: 'Business & contact' },
  { key: 'rules', label: 'Booking rules' },
  { key: 'look', label: 'Look' },
  { key: 'legal', label: 'Legal pages' },
] as const;
type SiteTab = (typeof HOST_SITE_TABS)[number]['key'];

function SiteSettingsForm({ site }: { site: HostSite }) {
  const isHost = (site.kind ?? 'HOST') === 'HOST';
  const visibleTabs = isHost
    ? HOST_SITE_TABS
    : HOST_SITE_TABS.filter((t) => t.key !== 'rules');
  // All tabs stay mounted (hidden), so edits on every tab are kept and saved together.
  const [params, setParams] = useSearchParams();
  const tab: SiteTab = visibleTabs.some((t) => t.key === params.get('tab'))
    ? (params.get('tab') as SiteTab)
    : 'address';
  const setTab = (next: SiteTab) => setParams(next === 'address' ? {} : { tab: next }, { replace: true });
  const queryClient = useQueryClient();
  const toast = useToast();
  const canUpdate = useCan('site:update');
  const canManageChannels = useCan('channels:view');
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const [slug, setSlug] = useState(site.slug ?? '');
  const [published, setPublished] = useState(site.published);
  const [businessName, setBusinessName] = useState(site.businessName);
  const [about, setAbout] = useState(site.about ?? '');
  const [contactPhone, setContactPhone] = useState(site.contactPhone ?? '');
  const [whatsappPhone, setWhatsappPhone] = useState(site.whatsappPhone ?? '');
  const [checkInTime, setCheckInTime] = useState(site.checkInTime);
  const [checkOutTime, setCheckOutTime] = useState(site.checkOutTime);
  const [houseRules, setHouseRules] = useState(site.houseRules ?? '');
  const [guestRegistration, setGuestRegistration] = useState(Boolean(site.guestRegistration));
  const [guestIdPhotos, setGuestIdPhotos] = useState(Boolean(site.guestIdPhotos));
  const [selfCheckIn, setSelfCheckIn] = useState(Boolean(site.selfCheckIn));
  const [guestReviews, setGuestReviews] = useState(Boolean(site.guestReviews));
  const [rules, setRules] = useState<StayRules>(() => fromApiRules(site.rules));
  const [theme, setTheme] = useState({
    preset: site.theme?.preset ?? 'forest',
    brandColor: site.theme?.brandColor ?? '',
  });
  const [legal, setLegal] = useState<Record<LegalKey, string>>({
    terms: site.legal?.terms?.text ?? '',
    termsOfUse: site.legal?.termsOfUse?.text ?? '',
    privacy: site.legal?.privacy?.text ?? '',
  });
  const [embedOrigins, setEmbedOrigins] = useState<string[]>(() => site.embedOrigins ?? []);
  const [newOriginInput, setNewOriginInput] = useState('');
  const [originError, setOriginError] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const trimmedSlug = slug.trim().toLowerCase();
  const slugChanged = Boolean(trimmedSlug && trimmedSlug !== (site.slug ?? ''));

  const slugCheck = useQuery({
    queryKey: [...staysKeys.site, 'slug-check', trimmedSlug],
    queryFn: () =>
      api.get<DataEnvelope<SlugCheckResult>>('/host/site/slug-check', { slug: trimmedSlug }),
    enabled: slugChanged && trimmedSlug.length >= 2,
  });

  const logoThumb = useAuthedBlobUrl(
    site.logoUploadId ? `/uploads/${site.logoUploadId}/content` : null,
  );

  const uploadLogo = useMutation({
    mutationFn: async (file: File) => {
      const resized = await resizeImage(file, 800, 0.85);
      return api.upload<DataEnvelope<HostSite>>('/host/site/logo', {
        file: resized,
        filename: file.name.replace(/\.[^.]+$/, '.jpg'),
      });
    },
    onSuccess: async () => {
      toast.saved('Site logo updated.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.site });
    },
    onError: (err) => toast.failed(staysErrorMessage(err)),
  });

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.patch<DataEnvelope<HostSite>>('/host/site', body),
    onSuccess: async () => {
      toast.saved(isHost ? 'Booking site settings saved.' : 'Public site settings saved.');
      await queryClient.invalidateQueries({ queryKey: staysKeys.site });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (published && !trimmedSlug) {
      setLocalError('Choose a web address first');
      return;
    }
    if (isHost) {
      const ruleErr = validateStayRules(rules);
      if (ruleErr) {
        setLocalError(ruleErr);
        return;
      }
    }

    save.mutate({
      slug: trimmedSlug || null,
      published,
      businessName: businessName.trim(),
      about: about.trim() || null,
      contactPhone: contactPhone.trim() || null,
      whatsappPhone: whatsappPhone.trim() || null,
      ...(isHost
        ? {
            checkInTime,
            checkOutTime,
            houseRules: houseRules.trim() || null,
            guestRegistration,
            guestIdPhotos: guestRegistration ? guestIdPhotos : false,
            selfCheckIn,
            guestReviews,
            rules: toApiRules(rules),
          }
        : {
            embedOrigins,
          }),
      themePreset: theme.preset,
      brandColor: theme.brandColor || null,
      ...(site.legal
        ? {
            ...(isHost && site.legal.terms
              ? { termsText: legalPayload(legal.terms, site.legal.terms.starter) }
              : {}),
            ...(site.legal.termsOfUse
              ? { termsOfUseText: legalPayload(legal.termsOfUse, site.legal.termsOfUse.starter) }
              : {}),
            ...(site.legal.privacy
              ? { privacyText: legalPayload(legal.privacy, site.legal.privacy.starter) }
              : {}),
          }
        : {}),
    });
  };

  const errMsg = localError ?? (save.isError ? staysErrorMessage(save.error) : null);

  const paymentWarning = isHost ? guestPaymentWarning(site.guestPayments, rules) : null;

  return (
    <div className="pg" style={{ maxWidth: '48rem' }}>
      {paymentWarning ? (
        <div className="ad__callout ad__callout--warn" role="alert">
          <p>{paymentWarning}</p>
          {canManageChannels ? (
            <Link className="nx-btn nx-btn--sm" to="/app/payment-channels">
              Add a paybill or till
            </Link>
          ) : null}
        </div>
      ) : null}
      <div className="pf__tabsrow">
        <div
          className="pf__tabs"
          role="tablist"
          aria-label={isHost ? 'Booking site settings' : 'Public site settings'}
        >
          {visibleTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              className="pf__tab"
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <form onSubmit={submit} style={{ display: 'grid', gap: '1.5rem' }}>
        <div hidden={tab !== 'address'}>
        <section
          style={{
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: '0.75rem',
            padding: '1.25rem',
            display: 'grid',
            gap: '1rem',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Web address & publishing</h2>
            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              {isHost
                ? 'Share this link on Instagram, WhatsApp or Google Maps so guests can book directly.'
                : 'Share this link on WhatsApp, social media or property pages so prospective tenants can see your available homes.'}
            </p>
          </div>

          {site.address ? (
            <SiteLinkRow address={site.address} published={site.published} isHost={isHost} />
          ) : null}

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="site-slug">Web address name (slug)</label>
            </div>
            <input
              id="site-slug"
              className="au__input"
              type="text"
              placeholder={isHost ? 'e.g. cozy-stays' : 'e.g. kilimani-homes'}
              value={slug}
              disabled={!canUpdate}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
            />
            {slugChanged && slugCheck.data ? (
              <p
                style={{
                  margin: '0.25rem 0 0',
                  fontSize: '0.8rem',
                  color: slugCheck.data.data.available ? 'var(--success)' : 'var(--destructive)',
                }}
              >
                {slugCheck.data.data.available
                  ? `${trimmedSlug} is available`
                  : slugCheck.data.data.problem}
              </p>
            ) : null}
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={published}
              disabled={!canUpdate}
              onChange={(e) => setPublished(e.target.checked)}
            />
            {isHost
              ? 'Publish my booking site (guests can browse and book online)'
              : 'Publish my public site (visitors can view published vacancies)'}
          </label>
        </section>

        {!isHost ? (
          <section
            style={{
              marginTop: '1.25rem',
              background: 'var(--card)',
              border: '1px solid var(--border)',
              borderRadius: '0.75rem',
              padding: '1.25rem',
              display: 'grid',
              gap: '1rem',
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Show your homes on your website</h2>
              <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                Allow up to {MAX_EMBED_ORIGINS} websites (https:// domain only) to embed your live
                vacancy list, then paste the snippet onto your page. Remember to save settings after
                editing this list.
              </p>
            </div>

            {embedOrigins.length > 0 ? (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: '0.4rem' }}>
                {embedOrigins.map((origin) => (
                  <li
                    key={origin}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '0.45rem 0.7rem',
                      borderRadius: '0.5rem',
                      border: '1px solid var(--border)',
                      background: 'var(--secondary)',
                    }}
                  >
                    <span className="code" style={{ fontSize: '0.88rem' }}>
                      {origin}
                    </span>
                    {canUpdate ? (
                      <button
                        type="button"
                        className="nx-btn nx-btn--sm"
                        onClick={() =>
                          setEmbedOrigins((prev) => prev.filter((item) => item !== origin))
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ad__muted" style={{ margin: 0, fontSize: '0.85rem' }}>
                No websites added yet. Until you add one and save, the embed page stays disabled.
              </p>
            )}

            {canUpdate && embedOrigins.length < MAX_EMBED_ORIGINS ? (
              <div style={{ display: 'grid', gap: '0.35rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    className="au__input"
                    style={{ flex: '1 1 16rem' }}
                    type="url"
                    aria-label="Allowed website address"
                    placeholder="https://youragency.co.ke"
                    value={newOriginInput}
                    onChange={(e) => {
                      setNewOriginInput(e.target.value);
                      if (originError) setOriginError(null);
                    }}
                  />
                  <button
                    type="button"
                    className="nx-btn"
                    onClick={() => {
                      const check = normalizeEmbedOrigin(newOriginInput);
                      if (!check.ok) {
                        setOriginError(check.error);
                        return;
                      }
                      if (embedOrigins.includes(check.origin)) {
                        setOriginError('That website is already in the list.');
                        return;
                      }
                      setEmbedOrigins((prev) => [...prev, check.origin]);
                      setNewOriginInput('');
                      setOriginError(null);
                    }}
                  >
                    Add website
                  </button>
                </div>
                {originError ? (
                  <p className="ad__error" role="alert" style={{ margin: 0, fontSize: '0.82rem' }}>
                    {originError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {site.address ? (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                  }}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Embed snippet</strong>
                  <button
                    type="button"
                    className="nx-btn nx-btn--sm"
                    onClick={async () => {
                      try {
                        await copyText(buildEmbedSnippet(site.address!));
                        setCopiedSnippet(true);
                        setTimeout(() => setCopiedSnippet(false), 2000);
                      } catch {
                        toast.failed('Could not copy automatically. Select the code and copy it.');
                      }
                    }}
                  >
                    {copiedSnippet ? 'Snippet copied ✓' : 'Copy snippet'}
                  </button>
                </div>
                <textarea
                  className="au__input code"
                  readOnly
                  rows={8}
                  aria-label="Embed HTML snippet"
                  value={buildEmbedSnippet(site.address)}
                  onFocus={(e) => e.currentTarget.select()}
                  style={{ fontSize: '0.78rem', lineHeight: 1.4 }}
                />
              </div>
            ) : (
              <p className="ad__muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                Save a web address (slug) above to generate your embed snippet.
              </p>
            )}
          </section>
        ) : null}
        </div>

        <div hidden={tab !== 'business'}>
        <section
          style={{
            background: 'var(--card)',
            border: '1px solid var(--border)',
            borderRadius: '0.75rem',
            padding: '1.25rem',
            display: 'grid',
            gap: '1rem',
          }}
        >
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Business profile & contacts</h2>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '0.5rem',
                overflow: 'hidden',
                background: 'var(--secondary)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {logoThumb.status === 'ready' ? (
                <img
                  src={logoThumb.url}
                  alt="Site logo"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>No logo</span>
              )}
            </div>
            {canUpdate ? (
              <div>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadLogo.mutate(f);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="nx-btn nx-btn--sm"
                  disabled={uploadLogo.isPending}
                  onClick={() => logoInputRef.current?.click()}
                >
                  {uploadLogo.isPending ? 'Uploading…' : 'Upload logo'}
                </button>
              </div>
            ) : null}
          </div>

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="site-biz-name">Business name</label>
            </div>
            <input
              id="site-biz-name"
              className="au__input"
              type="text"
              value={businessName}
              disabled={!canUpdate}
              onChange={(e) => setBusinessName(e.target.value)}
              required
            />
          </div>

          <div className="au__field">
            <div className="au__labelrow">
              <label htmlFor="site-about">{isHost ? 'About your stays' : 'About your properties'}</label>
            </div>
            <textarea
              id="site-about"
              className="au__input"
              rows={3}
              placeholder={
                isHost
                  ? 'Short welcome message shown at the top of your booking site…'
                  : 'Short introduction shown at the top of your public site…'
              }
              value={about}
              disabled={!canUpdate}
              onChange={(e) => setAbout(e.target.value)}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="site-phone">Contact phone</label>
              </div>
              <input
                id="site-phone"
                className="au__input"
                type="tel"
                placeholder="0712 345 678"
                value={contactPhone}
                disabled={!canUpdate}
                onChange={(e) => setContactPhone(e.target.value)}
              />
            </div>
            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="site-whatsapp">WhatsApp number</label>
              </div>
              <input
                id="site-whatsapp"
                className="au__input"
                type="tel"
                placeholder="0712 345 678"
                value={whatsappPhone}
                disabled={!canUpdate}
                onChange={(e) => setWhatsappPhone(e.target.value)}
              />
            </div>
          </div>

          {isHost ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="site-checkin">Default check-in time</label>
                </div>
                <input
                  id="site-checkin"
                  className="au__input"
                  type="time"
                  value={checkInTime}
                  disabled={!canUpdate}
                  onChange={(e) => setCheckInTime(e.target.value)}
                />
              </div>
              <div className="au__field">
                <div className="au__labelrow">
                  <label htmlFor="site-checkout">Default check-out time</label>
                </div>
                <input
                  id="site-checkout"
                  className="au__input"
                  type="time"
                  value={checkOutTime}
                  disabled={!canUpdate}
                  onChange={(e) => setCheckOutTime(e.target.value)}
                />
              </div>
            </div>
          ) : null}
        </section>
        </div>

        {isHost ? (
          <div hidden={tab !== 'rules'}>
          <section
            style={{
              background: 'var(--card)',
              border: '1px solid var(--border)',
              borderRadius: '0.75rem',
              padding: '1.25rem',
              display: 'grid',
              gap: '1rem',
            }}
          >
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
              Default booking, payment & cancellation rules
            </h2>
            <RulesFields value={rules} onChange={setRules} disabled={!canUpdate} />

            <div className="au__field">
              <div className="au__labelrow">
                <label htmlFor="site-house-rules">House rules</label>
              </div>
              <textarea
                id="site-house-rules"
                className="au__input"
                rows={3}
                placeholder="e.g. No smoking indoors, quiet hours after 10 PM, ID required at check-in…"
                value={houseRules}
                disabled={!canUpdate}
                onChange={(e) => setHouseRules(e.target.value)}
              />
            </div>

            <GuestRegistrationSettingsFields
              guestRegistration={guestRegistration}
              guestIdPhotos={guestIdPhotos}
              disabled={!canUpdate}
              onChangeRegistration={(next) => {
                setGuestRegistration(next);
                if (!next) setGuestIdPhotos(false);
              }}
              onChangeIdPhotos={setGuestIdPhotos}
            />

            <SelfCheckInSettingField
              selfCheckIn={selfCheckIn}
              disabled={!canUpdate}
              onChange={setSelfCheckIn}
            />

            <GuestReviewsSettingField
              guestReviews={guestReviews}
              disabled={!canUpdate}
              onChange={setGuestReviews}
            />
          </section>
          </div>
        ) : null}

        <div hidden={tab !== 'look'}>
        <ThemeFields
          preset={theme.preset}
          brandColor={theme.brandColor}
          disabled={!canUpdate}
          isHost={isHost}
          onChange={setTheme}
        />
        </div>

        <div hidden={tab !== 'legal'}>
        {site.legal ? (
          <LegalFields
            pages={site.legal}
            values={legal}
            siteAddress={site.address}
            disabled={!canUpdate}
            isHost={isHost}
            onChange={(key, text) => setLegal((l) => ({ ...l, [key]: text }))}
          />
        ) : null}
        </div>

        {errMsg ? (
          <p className="au__error" role="alert">
            {errMsg}
          </p>
        ) : null}

        {canUpdate ? (
          <div>
            <button type="submit" className="nx-btn nx-btn--primary" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save site settings'}
            </button>
          </div>
        ) : null}
      </form>
    </div>
  );
}

export function GuestRegistrationSettingsFields({
  guestRegistration,
  guestIdPhotos,
  disabled,
  onChangeRegistration,
  onChangeIdPhotos,
}: {
  guestRegistration: boolean;
  guestIdPhotos: boolean;
  disabled: boolean;
  onChangeRegistration: (next: boolean) => void;
  onChangeIdPhotos: (next: boolean) => void;
}) {
  return (
    <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
      <label className="tm__toggle">
        <input
          type="checkbox"
          checked={guestRegistration}
          disabled={disabled}
          onChange={(e) => onChangeRegistration(e.target.checked)}
        />
        <span>
          <strong>Guests register before arrival</strong>
          <span className="ad__muted">
            Guests fill in who is staying, their IDs and when they&rsquo;ll arrive, on their
            booking page. The door code shows only once it&rsquo;s done.
          </span>
        </span>
      </label>
      {guestRegistration ? (
        <label className="tm__toggle" style={{ marginLeft: '1.5rem' }}>
          <input
            type="checkbox"
            checked={guestIdPhotos}
            disabled={disabled}
            onChange={(e) => onChangeIdPhotos(e.target.checked)}
          />
          <span>
            <strong>Ask for a photo of each ID</strong>
            <span className="ad__muted">
              Guests upload a photo of each ID number they enter.
            </span>
          </span>
        </label>
      ) : null}
    </div>
  );
}

export function SelfCheckInSettingField({
  selfCheckIn,
  disabled,
  onChange,
}: {
  selfCheckIn: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div style={{ display: 'grid', gap: 10, marginTop: 4 }}>
      <label className="tm__toggle">
        <input
          type="checkbox"
          checked={selfCheckIn}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          <strong>Guests can check themselves in and out</strong>
          <span className="ad__muted">
            Guests tap &ldquo;I&apos;ve arrived&rdquo; and &ldquo;I&apos;ve left&rdquo; on their
            booking page. You can still check them in and out yourself.
          </span>
        </span>
      </label>
    </div>
  );
}

export function GuestReviewsSettingField({
  guestReviews,
  disabled,
  onChange,
}: {
  guestReviews: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div style={{ display: 'grid', gap: 10, marginTop: 4 }}>
      <label className="tm__toggle">
        <input
          type="checkbox"
          checked={guestReviews}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          <strong>Ask guests for reviews and show them on the site</strong>
          <span className="ad__muted">
            The day after check-out, guests get a text asking how their stay was. Reviews show on
            your listings at once. You can reply, but not hide them.
          </span>
        </span>
      </label>
    </div>
  );
}

export function SiteSettingsPage() {
  const siteQuery = useQuery({
    queryKey: staysKeys.site,
    queryFn: () => api.get<DataEnvelope<HostSite>>('/host/site'),
  });

  if (siteQuery.isPending) {
    return <p style={{ padding: '1.5rem', color: 'var(--text-muted)' }}>Loading booking site settings…</p>;
  }
  if (siteQuery.isError || !siteQuery.data) {
    return (
      <p className="ad__error" role="alert">
        {staysErrorMessage(siteQuery.error)}
      </p>
    );
  }

  const site = siteQuery.data.data;
  return (
    <SiteSettingsForm
      key={`${site.slug ?? ''}:${site.published}:${site.businessName}:${(site.embedOrigins ?? []).join(',')}`}
      site={site}
    />
  );
}

/** The public site's full address, with Copy and Open buttons. */
function SiteLinkRow({
  address,
  published,
  isHost = true,
}: {
  address: string;
  published: boolean;
  isHost?: boolean;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const label = isHost ? 'Your booking link' : 'Your public site link';

  async function copy() {
    try {
      await copyText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      toast.failed('Could not copy the link. Select it and copy it yourself.');
    }
  }

  return (
    <div className="au__field">
      <div className="au__labelrow">
        <span>{label}</span>
      </div>
      <div className="site-link-row">
        <input
          className="au__input site-link-row__url"
          type="text"
          readOnly
          value={address}
          aria-label={label}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => void copy()} aria-live="polite">
          {copied ? 'Copied ✓' : 'Copy link'}
        </button>
        <a href={address} target="_blank" rel="noreferrer" className="nx-btn">
          Open ↗
        </a>
      </div>
      {!published ? (
        <p className="ad__muted" style={{ margin: '0.25rem 0 0', fontSize: '0.8rem' }}>
          {isHost
            ? 'Not published yet: guests who open this link won’t see your site until you publish it below.'
            : 'Not published yet: visitors who open this link won’t see your site until you publish it below.'}
        </p>
      ) : null}
    </div>
  );
}

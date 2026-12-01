import { useState } from 'react';
import type { FormEvent } from 'react';
import { PublicSiteApiError, type PublicSiteData, publicSiteApi } from './api';
import { type ValidatedWaitlistPayload, validateWaitlistForm } from './waitlistRules';

interface WaitlistPanelProps {
  site: PublicSiteData;
  defaultPropertyId: string;
  defaultMinBedrooms: number | null;
  defaultMaxRentKes: number | null;
}

export function WaitlistPanel({
  site,
  defaultPropertyId,
  defaultMinBedrooms,
  defaultMaxRentKes,
}: WaitlistPanelProps) {
  const rentProperties = site.rentProperties ?? [];
  const [step, setStep] = useState<'form' | 'code' | 'done'>('form');

  const [propertyOverride, setPropertyOverride] = useState<string | null>(null);
  const [bedroomsOverride, setBedroomsOverride] = useState<number | null | undefined>(undefined);
  const [maxRentOverride, setMaxRentOverride] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState('');
  const [pendingPayload, setPendingPayload] = useState<ValidatedWaitlistPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const propertyId = propertyOverride ?? defaultPropertyId;
  const minBedrooms = bedroomsOverride === undefined ? defaultMinBedrooms : bedroomsOverride;
  const maxRentRaw =
    maxRentOverride ?? (defaultMaxRentKes !== null ? String(defaultMaxRentKes) : '');
  const parsedMaxRent = maxRentRaw.trim() === '' ? null : Number(maxRentRaw);

  const requestCode = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const check = validateWaitlistForm({
      name,
      phone,
      consent,
      propertyId,
      minBedrooms,
      maxRentKes: parsedMaxRent,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setBusy(true);
    try {
      await publicSiteApi.verifyWaitlistPhone(site.slug, check.payload.phone);
      setPendingPayload(check.payload);
      setStep('code');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send verification code');
    } finally {
      setBusy(false);
    }
  };

  const confirmJoin = async (e: FormEvent) => {
    e.preventDefault();
    if (!pendingPayload) return;
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setError('Enter the 6-digit code sent to your phone.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await publicSiteApi.joinWaitlist(site.slug, {
        ...pendingPayload,
        code: trimmedCode,
      });
      setStep('done');
    } catch (err) {
      if (err instanceof PublicSiteApiError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Could not join the waitlist');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="waitlist-heading"
      style={{
        marginTop: '2rem',
        padding: '1.35rem',
        borderRadius: '0.85rem',
        border: '1px solid var(--site-border, #e2e8f0)',
        background: 'var(--site-surface, #ffffff)',
        display: 'grid',
        gap: '0.9rem',
      }}
    >
      <div>
        <h3 id="waitlist-heading" style={{ margin: '0 0 0.25rem', fontSize: '1.1rem' }}>
          Get notified
        </h3>
        <p style={{ margin: 0, color: 'var(--site-muted, #475569)', fontSize: '0.92rem' }}>
          Can&apos;t find what you need? We&apos;ll text you when a home like this is free.
        </p>
      </div>

      {error ? (
        <p className="site-alert site-alert--error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : null}

      {step === 'done' ? (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <p style={{ margin: 0, fontWeight: 600 }}>
            You&apos;re on our list for the next 90 days.
          </p>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--site-muted, #475569)' }}>
            We&apos;ve sent a confirmation SMS with a stop link you can use at any time.
          </p>
        </div>
      ) : step === 'code' ? (
        <form onSubmit={confirmJoin} style={{ display: 'grid', gap: '0.85rem', maxWidth: '28rem' }}>
          <p style={{ margin: 0, fontSize: '0.9rem' }}>
            Enter the 6-digit code sent to <strong>{pendingPayload?.phone}</strong>.
          </p>
          <input
            type="text"
            inputMode="numeric"
            maxLength={6}
            aria-label="Verification code"
            placeholder="6-digit code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button type="submit" className="site-btn site-btn--primary" disabled={busy}>
              {busy ? 'Confirming…' : 'Confirm & get notified'}
            </button>
            <button
              type="button"
              className="site-btn site-btn--ghost"
              disabled={busy}
              onClick={() => {
                setStep('form');
                setCode('');
                setError(null);
              }}
            >
              Change details
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={requestCode} style={{ display: 'grid', gap: '0.85rem' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(11rem, 1fr))',
              gap: '0.65rem',
            }}
          >
            {rentProperties.length > 0 ? (
              <select
                aria-label="Waitlist property"
                value={propertyId}
                onChange={(e) => setPropertyOverride(e.target.value)}
              >
                <option value="">Any property</option>
                {rentProperties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : null}

            <select
              aria-label="Minimum bedrooms"
              value={minBedrooms ?? ''}
              onChange={(e) =>
                setBedroomsOverride(e.target.value === '' ? null : Number(e.target.value))
              }
            >
              <option value="">Any bedrooms</option>
              <option value={0}>Studio+</option>
              <option value={1}>1+ bedroom</option>
              <option value={2}>2+ bedrooms</option>
              <option value={3}>3+ bedrooms</option>
              <option value={4}>4+ bedrooms</option>
            </select>

            <input
              type="number"
              min={1}
              step={1000}
              aria-label="Max monthly rent (KES)"
              placeholder="Max rent (KES)"
              value={maxRentRaw}
              onChange={(e) => setMaxRentOverride(e.target.value)}
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(13rem, 1fr))',
              gap: '0.65rem',
            }}
          >
            <input
              type="text"
              aria-label="Your name"
              placeholder="Your name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              type="tel"
              aria-label="Phone number"
              placeholder="Phone number (e.g. 0712 345 678)"
              maxLength={30}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.5rem',
              fontSize: '0.88rem',
              lineHeight: 1.4,
            }}
          >
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              style={{ marginTop: '0.2rem' }}
            />
            <span>
              I agree that {site.businessName} may text me about homes for rent for the next 90
              days.
            </span>
          </label>

          <div>
            <button type="submit" className="site-btn site-btn--primary" disabled={busy}>
              {busy ? 'Sending code…' : 'Get notified'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

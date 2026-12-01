import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { publicSiteApi } from '../../site/api';

export function WaitlistStopPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopMessages = async () => {
    setError(null);
    setBusy(true);
    try {
      await publicSiteApi.stopWaitlist(token);
      setStopped(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete your request right now.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: '1.5rem',
        background: 'var(--background, #f8fafc)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '28rem',
          background: 'var(--card, #ffffff)',
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: '0.85rem',
          padding: '1.75rem',
          display: 'grid',
          gap: '1rem',
        }}
      >
        <h1 style={{ margin: 0, fontSize: '1.3rem' }}>
          {stopped ? "You're off the list" : 'Stop rental alerts'}
        </h1>

        {error ? (
          <p className="ad__error" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        ) : null}

        {stopped ? (
          <p style={{ margin: 0, color: 'var(--text-muted, #475569)', lineHeight: 1.5 }}>
            You&apos;re off the list and won&apos;t get any more messages about vacant homes from
            this waitlist entry.
          </p>
        ) : (
          <>
            <p style={{ margin: 0, color: 'var(--text-muted, #475569)', lineHeight: 1.5 }}>
              Tap the button if you no longer want text messages when a matching home is free.
            </p>
            <div>
              <button
                type="button"
                className="nx-btn nx-btn--primary"
                disabled={busy}
                onClick={() => void stopMessages()}
              >
                {busy ? 'Stopping…' : 'Stop messages'}
              </button>
            </div>
          </>
        )}

        <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted, #64748b)' }}>
          Powered by KodiHQ
        </p>
      </div>
    </main>
  );
}

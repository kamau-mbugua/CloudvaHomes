import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { formatDay } from '../../lib/dates';
import type { PublicVisitorPass } from './types';
import { passStateMeta } from './rules';

/**
 * Public visitor pass page (`/v/:token`, no sign-in). Shows the 6-digit gate code and QR code
 * while valid; shows only "This pass is no longer valid" once cancelled or expired.
 */
export function VisitorPassPublicPage() {
  const { token = '' } = useParams();
  const [qr, setQr] = useState<{ content: string; url: string } | null>(null);

  const query = useQuery({
    queryKey: ['public-visitor-pass', token],
    enabled: Boolean(token),
    retry: false,
    queryFn: () =>
      api
        .get<DataEnvelope<PublicVisitorPass>>(
          `/public/visitor-passes/${encodeURIComponent(token)}`,
        )
        .then((r) => r.data),
  });

  const pass = query.data;
  const qrContent = pass && pass.valid ? pass.qrContent : null;
  const qrDataUrl = qr && qr.content === qrContent ? qr.url : null;

  useEffect(() => {
    if (!qrContent) return;
    let active = true;
    void QRCode.toDataURL(qrContent, { width: 240, margin: 2 }).then((url) => {
      if (active) setQr({ content: qrContent, url });
    });
    return () => {
      active = false;
    };
  }, [qrContent]);

  return (
    <main style={{ maxWidth: 440, margin: '0 auto', padding: '1.5rem 1rem' }}>
      <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
        <strong style={{ fontSize: '1.1rem' }}>KodiHQ Visitor Pass</strong>
      </div>

      {query.isPending ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          Loading pass…
        </div>
      ) : null}

      {query.isError ? (
        <div className="ag__card" style={{ padding: '1.5rem', textAlign: 'center' }}>
          <p className="ad__error" role="alert" style={{ margin: 0 }}>
            {errorMessage(query.error)}
          </p>
        </div>
      ) : null}

      {pass && !pass.valid ? (
        <div className="ag__card" style={{ padding: '1.75rem', textAlign: 'center' }}>
          <h1 style={{ margin: 0, fontSize: '1.25rem' }}>{pass.message}</h1>
        </div>
      ) : null}

      {pass && pass.valid ? (
        <div className="ag__card" style={{ padding: '1.25rem', display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.25rem' }}>{pass.propertyName}</h1>
              <span className="ad__sub">Unit {pass.unitNumber}</span>
            </div>
            <span className={passStateMeta(pass.state).badgeClass}>
              {passStateMeta(pass.state).label}
            </span>
          </div>

          <div style={{ textAlign: 'center', padding: '0.75rem', background: 'var(--nx-surface-alt, #f8fafc)', borderRadius: 8 }}>
            <div className="ad__sub" style={{ marginBottom: 4 }}>Gate code</div>
            <div
              className="code"
              style={{ fontSize: '2rem', fontWeight: 700, letterSpacing: '0.2em' }}
            >
              {pass.code}
            </div>
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="Visitor pass QR code"
                width={220}
                height={220}
                style={{ margin: '0.75rem auto 0', display: 'block', borderRadius: 6 }}
              />
            ) : null}
          </div>

          <dl className="tp__facts" style={{ margin: 0 }}>
            <div>
              <dt>Visitor</dt>
              <dd>{pass.visitorName}</dd>
            </div>
            <div>
              <dt>{pass.kind === 'REPEATING' ? 'Schedule' : 'Valid dates'}</dt>
              <dd>
                {pass.kind === 'REPEATING' && pass.repeat
                  ? `${pass.repeat.label} · until ${formatDay(pass.validTo)}`
                  : pass.validFrom === pass.validTo
                    ? formatDay(pass.validFrom)
                    : `${formatDay(pass.validFrom)} – ${formatDay(pass.validTo)}`}
              </dd>
            </div>
            <div>
              <dt>{pass.kind === 'REPEATING' ? 'Entries today' : 'Entries left'}</dt>
              <dd>
                {pass.kind === 'REPEATING'
                  ? `${pass.entriesUsedToday ?? 0} of ${pass.maxEntries} today`
                  : `${pass.entriesLeft} of ${pass.maxEntries}`}
              </dd>
            </div>
          </dl>

          <p className="ad__muted" style={{ margin: 0, fontSize: '0.85rem', textAlign: 'center' }}>
            Show this pass and your ID to the guard at the gate. Issued via {pass.organizationName}.
          </p>
          <p className="ad__muted" style={{ margin: 0, fontSize: '0.78rem', textAlign: 'center' }}>
            {pass.organizationName} uses your name and phone number only to manage entry at{' '}
            {pass.propertyName}.
            {pass.privacyPolicyUrl ? (
              <>
                {' '}
                <a
                  href={pass.privacyPolicyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Privacy policy
                </a>
              </>
            ) : null}
          </p>
        </div>
      ) : null}
    </main>
  );
}

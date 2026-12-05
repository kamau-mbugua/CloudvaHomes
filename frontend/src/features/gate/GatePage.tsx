import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope, PageEnvelope } from '../../lib/api/types';
import { logout } from '../../lib/auth/session';
import { useSession } from '../../lib/auth/useAuth';
import { formatDateTime, formatDay } from '../../lib/dates';
import { useToast } from '../../lib/useToast';
import { EmptyState } from '../../components/EmptyState';
import type { GateCheckResult, GateInsideItem } from './types';
import { extractQrToken, gateResultCard, isGuardOnlyPermissions } from './rules';

const STORAGE_KEY = 'kodihq.gate.propertyId';

interface GatePropertyOption {
  id: string;
  name: string;
  visitorPassesEnabled?: boolean;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => {
      detect: (source: ImageBitmapSource) => Promise<{ rawValue?: string }[]>;
    };
  }
}

/**
 * Phone-sized gate screen (`/gate`) for guards and staff with `gate:record`.
 * Lets the guard pick their property, type a 6-digit code or scan a QR pass, record entry
 * (with optional vehicle plate), and mark visitors out from the "Inside now" list.
 */
export function GatePage() {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const isGuardOnly = isGuardOnlyPermissions(session.permissions);

  const propsQuery = useQuery({
    queryKey: ['gate-properties'],
    queryFn: () =>
      api.get<PageEnvelope<GatePropertyOption>>('/properties', {
        status: 'ACTIVE',
        pageSize: 100,
      }),
  });
  const enabledProperties = (propsQuery.data?.data ?? []).filter((p) => p.visitorPassesEnabled);

  const [storedPropertyId, setStoredPropertyId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

  const propertyId = enabledProperties.some((p) => p.id === storedPropertyId)
    ? storedPropertyId
    : (enabledProperties[0]?.id ?? '');

  const selectProperty = (id: string) => {
    setStoredPropertyId(id);
    setCheckResult(null);
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // ignore storage errors
    }
  };

  const [code, setCode] = useState('');
  const [plate, setPlate] = useState('');
  const [scanning, setScanning] = useState(false);
  const [checkResult, setCheckResult] = useState<GateCheckResult | null>(null);

  const insideQuery = useQuery({
    queryKey: ['gate-inside', propertyId],
    enabled: Boolean(propertyId),
    queryFn: () =>
      api
        .get<DataEnvelope<GateInsideItem[]>>('/gate/inside', { propertyId })
        .then((r) => r.data),
  });

  const checkMutation = useMutation({
    mutationFn: (body: { propertyId: string; code?: string; qrToken?: string }) =>
      api.post<DataEnvelope<GateCheckResult>>('/gate/check', body).then((r) => r.data),
    onSuccess: (res) => {
      setCheckResult(res);
      setPlate('');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const entryMutation = useMutation({
    mutationFn: ({ passId, vehiclePlate }: { passId: string; vehiclePlate: string }) =>
      api.post(`/gate/passes/${encodeURIComponent(passId)}/entry`, {
        plate: vehiclePlate.trim() || undefined,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['gate-inside', propertyId] });
      toast.saved('Visitor checked in.');
      setCheckResult(null);
      setCode('');
      setPlate('');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const exitMutation = useMutation({
    mutationFn: (entryId: string) =>
      api.post(`/gate/events/${encodeURIComponent(entryId)}/exit`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['gate-inside', propertyId] });
      toast.saved('Visitor marked out.');
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const onSubmitCode = (e: FormEvent) => {
    e.preventDefault();
    if (!propertyId || !code.trim()) return;
    checkMutation.mutate({ propertyId, code: code.trim() });
  };

  const onScanToken = (raw: string) => {
    setScanning(false);
    if (!propertyId) return;
    const token = extractQrToken(raw);
    if (!token) return;
    checkMutation.mutate({ propertyId, qrToken: token });
  };

  const card = checkResult ? gateResultCard(checkResult.verdict) : null;
  const inside = insideQuery.data ?? [];

  return (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: '1rem' }}>
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: '1rem',
        }}
      >
        <div>
          <strong style={{ fontSize: '1.15rem' }}>KodiHQ Gate</strong>
          <div className="ad__sub">{session.activeOrganization?.name}</div>
        </div>
        <div className="ad__rowbtns">
          {!isGuardOnly ? (
            <Link to="/app/visitors" className="nx-btn nx-btn--sm">
              Staff app
            </Link>
          ) : null}
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>

      {propsQuery.isPending ? (
        <div className="ag__card" style={{ padding: '1.25rem' }}>
          Loading properties…
        </div>
      ) : enabledProperties.length === 0 ? (
        <EmptyState
          title="Visitor passes are not switched on"
          detail="Ask your manager to switch on visitor passes for your property in Properties."
        />
      ) : (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {enabledProperties.length > 1 ? (
            <div className="ag__card" style={{ padding: '0.85rem' }}>
              <label htmlFor="gate-prop" className="ad__sub" style={{ display: 'block', marginBottom: 4 }}>
                Gate property
              </label>
              <select
                id="gate-prop"
                className="nx-select"
                style={{ width: '100%' }}
                value={propertyId}
                onChange={(e) => selectProperty(e.target.value)}
              >
                {enabledProperties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="ad__sub" style={{ fontWeight: 600 }}>
              Property: {enabledProperties[0]!.name}
            </div>
          )}

          <div className="ag__card" style={{ padding: '1rem', display: 'grid', gap: '0.75rem' }}>
            <form onSubmit={onSubmitCode} style={{ display: 'grid', gap: '0.5rem' }}>
              <label htmlFor="gate-code" style={{ fontWeight: 600 }}>
                6-digit gate code
              </label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="gate-code"
                  className="nx-input code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  style={{ flex: 1, fontSize: '1.35rem', letterSpacing: '0.18em', textAlign: 'center' }}
                />
                <button
                  type="submit"
                  className="nx-btn nx-btn--primary"
                  disabled={checkMutation.isPending || code.length !== 6}
                >
                  {checkMutation.isPending ? 'Checking…' : 'Check'}
                </button>
              </div>
            </form>

            <div>
              <button
                type="button"
                className="nx-btn"
                style={{ width: '100%' }}
                onClick={() => setScanning((s) => !s)}
              >
                {scanning ? 'Stop camera scanner' : 'Scan QR pass'}
              </button>
              {scanning ? (
                <QrCameraScanner
                  onDetected={onScanToken}
                  onError={(msg) => {
                    setScanning(false);
                    toast.failed(msg);
                  }}
                />
              ) : null}
            </div>
          </div>

          {checkResult && card ? (
            <div
              className="ag__card"
              role="status"
              style={{
                padding: '1rem',
                borderWidth: 2,
                borderStyle: 'solid',
                borderColor: card.tone === 'valid' ? '#16a34a' : '#dc2626',
                display: 'grid',
                gap: '0.75rem',
              }}
            >
              <div>
                <strong
                  style={{
                    fontSize: '1.15rem',
                    color: card.tone === 'valid' ? '#15803d' : '#b91c1c',
                  }}
                >
                  {card.heading}
                </strong>
                <p className="ad__sub" style={{ margin: '0.2rem 0 0' }}>
                  {card.detail}
                </p>
              </div>

              {checkResult.pass ? (
                <dl className="tp__facts" style={{ margin: 0 }}>
                  <div>
                    <dt>Visitor</dt>
                    <dd>
                      {checkResult.pass.visitorName} ({checkResult.pass.visitorPhoneMasked})
                    </dd>
                  </div>
                  <div>
                    <dt>Visiting</dt>
                    <dd>
                      Unit {checkResult.pass.unitNumber} · {checkResult.pass.residentFirstName}
                    </dd>
                  </div>
                  <div>
                    <dt>Valid dates</dt>
                    <dd>
                      {checkResult.pass.validFrom === checkResult.pass.validTo
                        ? formatDay(checkResult.pass.validFrom)
                        : `${formatDay(checkResult.pass.validFrom)} – ${formatDay(checkResult.pass.validTo)}`}
                    </dd>
                  </div>
                  <div>
                    <dt>Entries</dt>
                    <dd>
                      {checkResult.pass.entriesUsed} of {checkResult.pass.maxEntries} used
                    </dd>
                  </div>
                </dl>
              ) : null}

              {checkResult.verdict === 'VALID' && checkResult.pass ? (
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  <input
                    className="nx-input"
                    type="text"
                    maxLength={15}
                    placeholder="Car plate (optional, e.g. KDA 123A)"
                    value={plate}
                    onChange={(e) => setPlate(e.target.value)}
                  />
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={entryMutation.isPending}
                    onClick={() =>
                      entryMutation.mutate({ passId: checkResult.pass!.id, vehiclePlate: plate })
                    }
                  >
                    {entryMutation.isPending ? 'Recording…' : 'Let in'}
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <section className="ag__card" style={{ padding: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
              <strong>Inside now ({inside.length})</strong>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                onClick={() => void insideQuery.refetch()}
              >
                Refresh
              </button>
            </div>
            {inside.length === 0 ? (
              <p className="ad__muted" style={{ margin: 0 }}>
                No visitors currently inside.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                {inside.map((item) => (
                  <div
                    key={item.entryId}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      paddingTop: '0.5rem',
                      borderTop: '1px solid var(--nx-border, #e2e8f0)',
                    }}
                  >
                    <div>
                      <strong>{item.visitorName}</strong>
                      <div className="ad__sub">
                        Unit {item.unitNumber} · {item.residentFirstName}
                        {item.plate ? ` · ${item.plate}` : ''} · {formatDateTime(item.enteredAt)}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="nx-btn nx-btn--sm"
                      disabled={exitMutation.isPending}
                      onClick={() => exitMutation.mutate(item.entryId)}
                    >
                      Left
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function QrCameraScanner({
  onDetected,
  onError,
}: {
  onDetected: (value: string) => void;
  onError: (message: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        onError('Camera scanning is not supported on this browser. Type the 6-digit code instead.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        });
      } catch {
        onError('Could not access the camera. Type the 6-digit code instead.');
        return;
      }
      if (!active || !videoRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      videoRef.current.srcObject = stream;
      await videoRef.current.play();

      const detector = window.BarcodeDetector
        ? new window.BarcodeDetector({ formats: ['qr_code'] })
        : null;
      const jsQRMod = detector ? null : (await import('jsqr')).default;

      const tick = async () => {
        if (!active || !videoRef.current) return;
        const video = videoRef.current;
        if (video.readyState >= 2) {
          try {
            if (detector) {
              const codes = await detector.detect(video);
              const hit = codes.find((c) => c.rawValue)?.rawValue;
              if (hit) {
                onDetected(hit);
                return;
              }
            } else if (jsQRMod && canvasRef.current) {
              const canvas = canvasRef.current;
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              const ctx = canvas.getContext('2d');
              if (ctx && canvas.width > 0 && canvas.height > 0) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const result = jsQRMod(imageData.data, imageData.width, imageData.height);
                if (result?.data) {
                  onDetected(result.data);
                  return;
                }
              }
            }
          } catch {
            // keep scanning
          }
        }
        rafId = window.requestAnimationFrame(() => void tick());
      };

      rafId = window.requestAnimationFrame(() => void tick());
    }

    void start();
    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onDetected, onError]);

  return (
    <div style={{ marginTop: '0.6rem' }}>
      <video
        ref={videoRef}
        playsInline
        muted
        style={{ width: '100%', borderRadius: 8, background: '#000' }}
      />
      <canvas ref={canvasRef} style={{ display: 'none' }} />
    </div>
  );
}

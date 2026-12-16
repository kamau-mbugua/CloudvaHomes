import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { ConfirmDelete, ConfirmDialog } from '../../components/ConfirmDelete';
import { Sheet } from '../../components/Sheet';
import { ApiError, api, errorMessage } from '../../lib/api/client';
import type { DataEnvelope } from '../../lib/api/types';
import { isOtpCode } from '../../lib/auth/passwordPolicy';
import type {
  AuthenticatorSetup,
  TrustedBrowser,
  TwoFactorStatus,
} from '../../lib/auth/types';
import { useSession } from '../../lib/auth/useAuth';
import { formatDateTime } from '../../lib/dates';
import { saveBlob } from '../../lib/files';
import { useToast } from '../../lib/useToast';
import { CodeInput } from '../auth/CodeInput';
import {
  buildRecoveryCodesDownloadText,
  formatSecretGroups,
  stepUpDeclined,
  twoFactorRequiredText,
} from './twoFactorRules';

const TWO_FACTOR_KEY = ['me', 'two-factor'] as const;

/**
 * Account page → "Two-step sign-in" card (phase 26, slice 1).
 * Shown only when `GET /me/two-factor` reports `available: true` (organisation staff and KodiHQ staff).
 */
export function TwoFactorSection() {
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();

  const [setup, setSetup] = useState<AuthenticatorSetup | null>(null);
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [confirmingDisable, setConfirmingDisable] = useState(false);
  const [confirmingRegenerate, setConfirmingRegenerate] = useState(false);
  const [confirmingForgetAll, setConfirmingForgetAll] = useState(false);

  const status = useQuery({
    queryKey: TWO_FACTOR_KEY,
    queryFn: () => api.get<DataEnvelope<TwoFactorStatus>>('/me/two-factor').then((r) => r.data),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: TWO_FACTOR_KEY });

  const startSetup = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<AuthenticatorSetup>>('/me/two-factor/authenticator', {}),
    onSuccess: (res) => {
      setSetup(res.data);
    },
    onError: (err) => {
      if (stepUpDeclined(err)) return;
      toast.failed(errorMessage(err));
    },
  });

  const disable = useMutation({
    mutationFn: () => api.delete('/me/two-factor/authenticator'),
    onSuccess: async () => {
      setConfirmingDisable(false);
      toast.saved('Authenticator app turned off.');
      await refresh();
    },
    onError: (err) => {
      if (stepUpDeclined(err)) return;
      toast.failed(errorMessage(err));
    },
  });

  const regenerateCodes = useMutation({
    mutationFn: () =>
      api.post<DataEnvelope<{ recoveryCodes: string[] }>>('/me/two-factor/recovery-codes', {}),
    onSuccess: async (res) => {
      setConfirmingRegenerate(false);
      setFreshCodes(res.data.recoveryCodes);
      toast.saved('New recovery codes created. Your earlier codes no longer work.');
      await refresh();
    },
    onError: (err) => {
      if (stepUpDeclined(err)) return;
      toast.failed(errorMessage(err));
    },
  });

  const forgetOne = useMutation({
    mutationFn: (d: TrustedBrowser) =>
      api.delete(`/me/trusted-devices/${encodeURIComponent(d.id)}`),
    onSuccess: async (_r, d) => {
      toast.saved(`${d.device} will be asked for a code next time.`);
      await refresh();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  const forgetAll = useMutation({
    mutationFn: () => api.delete('/me/trusted-devices'),
    onSuccess: async () => {
      setConfirmingForgetAll(false);
      toast.saved('Remembered browsers cleared.');
      await refresh();
    },
    onError: (err) => toast.failed(errorMessage(err)),
  });

  if (status.isPending || status.isError || !status.data?.available) {
    return null;
  }

  const data = status.data;
  const requiredNote = twoFactorRequiredText(data.required);
  const accountLabel = session.user.email ?? session.user.phone ?? undefined;

  return (
    <section className="fm__section" aria-label="Two-step sign-in">
      <h2>Two-step sign-in</h2>
      <p>
        Protect your account with an authenticator app such as Google Authenticator, Microsoft
        Authenticator or 1Password.
      </p>

      {requiredNote ? (
        <p className="ad__muted" role="note">
          {requiredNote}
        </p>
      ) : null}

      {data.authenticator ? (
        <div className="pf__current pg-gap">
          <div>
            <strong>
              Authenticator app <span className="ad__badge ad__badge--ok">On</span>
            </strong>
            <span className="ad__sub">
              Set up {formatDateTime(data.authenticator.enabledAt)} ·{' '}
              <span className={data.recoveryCodesLeft <= 2 ? 'ad__owed' : undefined}>
                {data.recoveryCodesLeft} recovery{' '}
                {data.recoveryCodesLeft === 1 ? 'code' : 'codes'} left
              </span>
            </span>
          </div>
          <div className="ad__rowactions">
            <div>
              <button
                type="button"
                className="nx-btn nx-btn--sm"
                disabled={regenerateCodes.isPending || disable.isPending}
                onClick={() => setConfirmingRegenerate(true)}
              >
                Make new recovery codes
              </button>
              <button
                type="button"
                className="nx-btn nx-btn--sm nx-btn--danger"
                disabled={disable.isPending || regenerateCodes.isPending}
                onClick={() => setConfirmingDisable(true)}
              >
                Turn off
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="pg-actions pg-gap">
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            disabled={startSetup.isPending}
            onClick={() => startSetup.mutate()}
          >
            {startSetup.isPending ? 'Starting…' : 'Set up an authenticator app'}
          </button>
        </div>
      )}

      {data.trustedDevices.length > 0 ? (
        <div className="pg-gap">
          <div className="pf__sectionhead">
            <h3>Remembered browsers</h3>
            <button
              type="button"
              className="nx-btn nx-btn--sm"
              disabled={forgetAll.isPending}
              onClick={() => setConfirmingForgetAll(true)}
            >
              Forget all
            </button>
          </div>
          <ul className="tp__rows">
            {data.trustedDevices.map((d) => (
              <li key={d.id} className="tp__row">
                <span className="tp__rowmain">
                  <strong>{d.device}</strong>
                  <span className="ad__sub">
                    Last used {formatDateTime(d.lastUsedAt)} · remembered until{' '}
                    {formatDateTime(d.expiresAt)}
                  </span>
                </span>
                <ConfirmDelete
                  label="Forget"
                  verb="Forget"
                  what={d.device}
                  consequence="Signing in on that browser will ask for a second code again."
                  busy={forgetOne.isPending}
                  onConfirm={() => forgetOne.mutate(d)}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {setup ? (
        <AuthenticatorSetupSheet
          setup={setup}
          onClose={() => setSetup(null)}
          onConfirmed={async (codes) => {
            setSetup(null);
            setFreshCodes(codes);
            toast.saved('Authenticator app turned on.');
            await refresh();
          }}
        />
      ) : null}

      {freshCodes ? (
        <RecoveryCodesSheet
          codes={freshCodes}
          accountLabel={accountLabel}
          onClose={() => setFreshCodes(null)}
        />
      ) : null}

      {confirmingDisable ? (
        <ConfirmDialog
          verb="Turn off"
          what="your authenticator app"
          consequence={
            data.required !== 'NONE'
              ? 'Your recovery codes and remembered browsers will be cleared. Because two-step sign-in is required, you will receive a 6-digit code by SMS or email when you sign in.'
              : 'Your recovery codes and remembered browsers will be cleared, and signing in will only ask for your password.'
          }
          busy={disable.isPending}
          onClose={() => setConfirmingDisable(false)}
          onConfirm={() => disable.mutate()}
        />
      ) : null}

      {confirmingRegenerate ? (
        <ConfirmDialog
          verb="Replace"
          what="your recovery codes"
          consequence="We will generate 10 new recovery codes and every earlier recovery code will stop working immediately."
          busy={regenerateCodes.isPending}
          onClose={() => setConfirmingRegenerate(false)}
          onConfirm={() => regenerateCodes.mutate()}
        />
      ) : null}

      {confirmingForgetAll ? (
        <ConfirmDialog
          verb="Forget"
          what="all remembered browsers"
          consequence="Every browser will ask for a second code the next time you sign in."
          busy={forgetAll.isPending}
          onClose={() => setConfirmingForgetAll(false)}
          onConfirm={() => forgetAll.mutate()}
        />
      ) : null}
    </section>
  );
}

function AuthenticatorSetupSheet({
  setup,
  onClose,
  onConfirmed,
}: {
  setup: AuthenticatorSetup;
  onClose: () => void;
  onConfirmed: (codes: string[]) => Promise<void>;
}) {
  const toast = useToast();
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(setup.otpauthUrl, { width: 200, margin: 1 }).then(
      (url) => {
        if (!cancelled) setQrDataUrl(url);
      },
      () => {
        if (!cancelled) setQrDataUrl(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [setup.otpauthUrl]);

  const confirm = useMutation({
    mutationFn: (sixDigits: string) =>
      api.post<DataEnvelope<{ recoveryCodes: string[] }>>('/me/two-factor/authenticator/confirm', {
        code: sixDigits,
      }),
    onSuccess: async (res) => {
      await onConfirmed(res.data.recoveryCodes);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'VALIDATION_FAILED') {
        setError(err.fieldErrors.code ?? errorMessage(err));
        return;
      }
      setError(errorMessage(err));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isOtpCode(code)) {
      setError('Enter the 6-digit code shown in your authenticator app.');
      return;
    }
    setError(null);
    confirm.mutate(code.replace(/\s/g, ''));
  };

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(setup.secret);
      toast.saved('Setup key copied.');
    } catch {
      toast.failed('Could not copy automatically — select the setup key and copy it.');
    }
  };

  return (
    <Sheet
      title="Set up an authenticator app"
      busy={confirm.isPending}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="nx-btn" onClick={onClose} disabled={confirm.isPending}>
            Cancel
          </button>
          <button
            type="submit"
            form="totp-confirm-form"
            className="nx-btn nx-btn--primary"
            disabled={confirm.isPending}
          >
            {confirm.isPending ? 'Checking…' : 'Confirm & turn on'}
          </button>
        </>
      }
    >
      <form id="totp-confirm-form" className="sheet-form" onSubmit={submit} noValidate>
        <p className="ad__muted">
          1. Scan this QR code in your authenticator app, or enter the setup key manually.
        </p>

        {qrDataUrl ? (
          <div>
            <img
              src={qrDataUrl}
              alt="QR code for your authenticator app"
              width={200}
              height={200}
            />
          </div>
        ) : (
          <p className="ad__muted">Preparing QR code…</p>
        )}

        <div className="fld">
          <label htmlFor="totp-secret-key">Setup key (if you cannot scan the QR code)</label>
          <div className="bl__headbtns pg-push">
            <input
              id="totp-secret-key"
              className="code"
              value={formatSecretGroups(setup.secret)}
              readOnly
            />
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => void copySecret()}>
              Copy key
            </button>
          </div>
        </div>

        <p className="ad__muted">
          2. Enter the 6-digit code your authenticator app shows for KodiHQ.
        </p>

        <div className={`fld ${error ? 'is-bad' : ''}`}>
          <label htmlFor="totp-confirm-code">6-digit code</label>
          <CodeInput id="totp-confirm-code" value={code} onChange={setCode} autoFocus />
          {error ? (
            <span className="fld__err" role="alert">
              {error}
            </span>
          ) : null}
        </div>
      </form>
    </Sheet>
  );
}

function RecoveryCodesSheet({
  codes,
  accountLabel,
  onClose,
}: {
  codes: string[];
  accountLabel?: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [savedConfirmed, setSavedConfirmed] = useState(false);

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      toast.saved('Recovery codes copied.');
    } catch {
      toast.failed('Could not copy automatically — use Download (.txt) instead.');
    }
  };

  const downloadTxt = () => {
    const content = buildRecoveryCodesDownloadText(codes, accountLabel);
    saveBlob(
      new Blob([content], { type: 'text/plain;charset=utf-8' }),
      'kodihq-recovery-codes.txt',
      'text/plain',
    );
  };

  return (
    <Sheet
      title="Save your recovery codes"
      onClose={() => {
        if (savedConfirmed) onClose();
      }}
      footer={
        <button
          type="button"
          className="nx-btn nx-btn--primary"
          disabled={!savedConfirmed}
          onClick={onClose}
        >
          Done
        </button>
      }
    >
      <div className="sheet-form">
        <p>
          Keep these 10 codes somewhere safe (such as your password manager). Each code works once
          if you lose your phone or cannot open your authenticator app. You won’t be able to view
          them again after closing this window.
        </p>

        <ul className="tp__rows">
          {codes.map((c) => (
            <li key={c} className="tp__row tp__row--static">
              <strong className="code">{c}</strong>
            </li>
          ))}
        </ul>

        <div className="bl__headbtns pg-push">
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => void copyAll()}>
            Copy
          </button>
          <button type="button" className="nx-btn nx-btn--sm" onClick={downloadTxt}>
            Download (.txt)
          </button>
        </div>

        <label className="fld__check">
          <input
            type="checkbox"
            checked={savedConfirmed}
            onChange={(e) => setSavedConfirmed(e.target.checked)}
          />
          I’ve saved these codes
        </label>
      </div>
    </Sheet>
  );
}

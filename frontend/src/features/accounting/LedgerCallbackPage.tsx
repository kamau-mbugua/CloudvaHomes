import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useToast } from '../../lib/useToast';
import { accountingErrorMessage, useLedgerCallback } from './api';
import { providerDisplayName } from './rules';
import type { AccountingProvider } from './types';

/**
 * Shared OAuth 2.0 callback landing page for QuickBooks Online (`/app/accounting/quickbooks`)
 * and Xero (`/app/accounting/xero`). Posts the query params once to the API, then navigates
 * to `/app/accounting?tab=sync`.
 */
export function LedgerCallbackPage({ provider }: { provider: AccountingProvider }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const callbackMut = useLedgerCallback();
  const submittedRef = useRef(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const label = provider === 'XERO' ? 'Xero' : 'QuickBooks';
  const displayName = providerDisplayName(provider);
  const oauthErr = params.get('error');
  const code = params.get('code')?.trim() ?? '';
  const state = params.get('state')?.trim() ?? '';
  const realmId = params.get('realmId')?.trim() ?? '';

  const paramError = oauthErr
    ? params.get('error_description') || `${label} connection was cancelled.`
    : !code || !state || (provider === 'QUICKBOOKS' && !realmId)
      ? `This ${label} link is incomplete. Start again from Accounting.`
      : null;

  useEffect(() => {
    if (paramError || submittedRef.current) return;
    submittedRef.current = true;

    callbackMut
      .mutateAsync({
        provider,
        code,
        state,
        ...(provider === 'QUICKBOOKS' ? { realmId } : {}),
      })
      .then((res) => {
        toast.saved(`Connected to ${res.data.connection.companyName}.`);
        void navigate('/app/accounting?tab=sync', { replace: true });
      })
      .catch((err) => {
        setApiError(accountingErrorMessage(err));
      });
  }, [callbackMut, code, navigate, paramError, provider, realmId, state, toast]);

  const errorMsg = paramError ?? apiError;

  return (
    <div className="pg">
      <div className="ad__tablewrap" style={{ padding: '1.5rem', maxWidth: '36rem' }}>
        {errorMsg ? (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <h3 style={{ margin: 0 }}>Couldn&apos;t connect to {label}</h3>
            <p className="ad__warn" role="alert" style={{ margin: 0 }}>
              {errorMsg}
            </p>
            <div>
              <Link to="/app/accounting?tab=sync" className="btn btn--pri">
                Back to Accounting
              </Link>
            </div>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: '0.5rem' }}>
            <h3 style={{ margin: 0 }}>Connecting to {label}…</h3>
            <p className="ad__sub" style={{ margin: 0 }}>
              Verifying your {displayName} company and matching accounts.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

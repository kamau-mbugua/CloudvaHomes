import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useToast } from '../../lib/useToast';
import { accountingErrorMessage, useQuickBooksCallback } from './api';

/**
 * OAuth 2.0 callback landing page for QuickBooks Online (`/app/accounting/quickbooks`).
 * Reads `code`, `state` and `realmId` from the query string, posts them once to the API,
 * and redirects to `/app/accounting?tab=sync`.
 */
export function QuickBooksCallbackPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const callbackMut = useQuickBooksCallback();
  const submittedRef = useRef(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const oauthErr = params.get('error');
  const code = params.get('code')?.trim() ?? '';
  const state = params.get('state')?.trim() ?? '';
  const realmId = params.get('realmId')?.trim() ?? '';

  const paramError = oauthErr
    ? params.get('error_description') || 'QuickBooks connection was cancelled.'
    : !code || !state || !realmId
      ? 'This QuickBooks link is incomplete. Start again from Accounting.'
      : null;

  useEffect(() => {
    if (paramError || submittedRef.current) return;
    submittedRef.current = true;

    callbackMut
      .mutateAsync({ code, state, realmId })
      .then((res) => {
        toast.saved(`Connected to ${res.data.connection.companyName}.`);
        void navigate('/app/accounting?tab=sync', { replace: true });
      })
      .catch((err) => {
        setApiError(accountingErrorMessage(err));
      });
  }, [callbackMut, code, navigate, paramError, realmId, state, toast]);

  const errorMsg = paramError ?? apiError;

  return (
    <div className="pg">
      <div className="ad__tablewrap" style={{ padding: '1.5rem', maxWidth: '36rem' }}>
        {errorMsg ? (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <h3 style={{ margin: 0 }}>Couldn&apos;t connect to QuickBooks</h3>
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
            <h3 style={{ margin: 0 }}>Connecting to QuickBooks…</h3>
            <p className="ad__sub" style={{ margin: 0 }}>
              Verifying your QuickBooks Online company and matching accounts.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

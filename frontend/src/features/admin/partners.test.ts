import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdminReferralsTable, OneTimeSecretBanner } from './AdminPartnersPage';

describe('Superadmin Partners page (test 15)', () => {
  it('shows secrets once with warning, renders Download only for MANUAL partners, and shows withdrawal date', () => {
    const secretHtml = renderToStaticMarkup(
      createElement(OneTimeSecretBanner, {
        label: 'New partner API key for M-Rent Credit',
        value: 'kpp_secret_token_123',
        onDismiss: () => {},
      }),
    );
    expect(secretHtml).toContain('shown once');
    expect(secretHtml).toContain('kpp_secret_token_123');
    expect(secretHtml).toContain('cannot show it again');

    const tableHtml = renderToStaticMarkup(
      createElement(AdminReferralsTable, {
        referrals: [
          {
            id: 'r-manual',
            partnerId: 'p1',
            partnerName: 'Manual Sacco',
            partnerConnection: 'MANUAL',
            product: 'RENT_ADVANCE',
            status: 'SENT',
            partnerReference: null,
            partnerLink: null,
            partnerMessage: null,
            attempts: 0,
            lastError: null,
            sentAt: '2026-12-10T08:00:00Z',
            statusAt: '2026-12-10T08:00:00Z',
            createdAt: '2026-12-10T07:00:00Z',
            consentWithdrawnAt: '2026-12-10T09:00:00Z',
          },
          {
            id: 'r-api',
            partnerId: 'p2',
            partnerName: 'API Lender',
            partnerConnection: 'API',
            product: 'RENT_ADVANCE',
            status: 'SENT',
            partnerReference: 'API-1',
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-10T08:00:00Z',
            statusAt: '2026-12-10T08:00:00Z',
            createdAt: '2026-12-10T07:00:00Z',
            consentWithdrawnAt: null,
          },
        ],
        busyId: null,
        onDownload: () => {},
        onOpenOutcome: () => {},
      }),
    );

    // Download button appears exactly once (for MANUAL, not API)
    const downloadMatches = tableHtml.match(/>Download</g) ?? [];
    expect(downloadMatches).toHaveLength(1);
    // Consent withdrawn date shown for MANUAL partner
    expect(tableHtml).toContain('Consent withdrawn');
  });
});

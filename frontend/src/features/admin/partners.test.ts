import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AdminCommissionTable,
  AdminReferralsTable,
  OneTimeSecretBanner,
  PartnerProductSelect,
} from './AdminPartnersPage';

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

  it('slice 2 (test 17): shows payment, Not received, Payment reversed, commission, Record payment only for MANUAL APPROVED, and Commission tab rows', () => {
    const tableHtml = renderToStaticMarkup(
      createElement(AdminReferralsTable, {
        referrals: [
          {
            id: 'r-manual-approved',
            partnerId: 'p1',
            partnerName: 'Manual Sacco',
            partnerConnection: 'MANUAL',
            product: 'RENT_ADVANCE',
            status: 'APPROVED',
            partnerReference: 'MAN-1',
            partnerLink: null,
            partnerMessage: null,
            attempts: 0,
            lastError: null,
            sentAt: '2026-12-05T08:00:00Z',
            statusAt: '2026-12-05T09:00:00Z',
            createdAt: '2026-12-05T07:00:00Z',
            consentWithdrawnAt: null,
          },
          {
            id: 'r-api-approved',
            partnerId: 'p2',
            partnerName: 'API Lender',
            partnerConnection: 'API',
            product: 'RENT_ADVANCE',
            status: 'APPROVED',
            partnerReference: 'API-1',
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-05T08:00:00Z',
            statusAt: '2026-12-05T09:00:00Z',
            createdAt: '2026-12-05T07:00:00Z',
            consentWithdrawnAt: null,
          },
          {
            id: 'r-paid-unlinked',
            partnerId: 'p2',
            partnerName: 'API Lender',
            partnerConnection: 'API',
            product: 'RENT_ADVANCE',
            status: 'PAID',
            partnerReference: 'API-2',
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-05T08:00:00Z',
            statusAt: '2026-12-06T09:00:00Z',
            createdAt: '2026-12-05T07:00:00Z',
            consentWithdrawnAt: null,
            paymentAmount: 2500000,
            paymentReference: 'SJR4XK2L9P',
            paymentPaidAt: '2026-12-06',
            paymentReportedAt: '2026-12-06T09:00:00Z',
            paymentLinkedAt: null,
            paymentReceived: false,
            paymentReversed: false,
            notReceivedDays: 4,
            commissionAmount: 37500,
            commissionSource: 'REVENUE_SHARE',
          },
          {
            id: 'r-paid-reversed',
            partnerId: 'p2',
            partnerName: 'API Lender',
            partnerConnection: 'API',
            product: 'RENT_ADVANCE',
            status: 'PAID',
            partnerReference: 'API-3',
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-05T08:00:00Z',
            statusAt: '2026-12-06T09:00:00Z',
            createdAt: '2026-12-05T07:00:00Z',
            consentWithdrawnAt: null,
            paymentAmount: 3000000,
            paymentReference: 'REV999888',
            paymentPaidAt: '2026-12-06',
            paymentReportedAt: '2026-12-06T09:00:00Z',
            paymentLinkedAt: '2026-12-06T09:05:00Z',
            paymentReceived: true,
            paymentReversed: true,
            notReceivedDays: null,
            commissionAmount: 50000,
            commissionSource: 'REPORTED',
          },
        ],
        busyId: null,
        onDownload: () => {},
        onOpenOutcome: () => {},
        onOpenPayment: () => {},
      }),
    );

    // Record payment button appears ONLY once (MANUAL + APPROVED, never API)
    const recordPayMatches = tableHtml.match(/>Record payment</g) ?? [];
    expect(recordPayMatches).toHaveLength(1);
    expect(tableHtml).toContain('SJR4XK2L9P');
    expect(tableHtml).toContain('Not received (4 days)');
    expect(tableHtml).toContain('Payment reversed');
    expect(tableHtml).toContain('Revenue share');
    expect(tableHtml).toContain('Reported');

    const commHtml = renderToStaticMarkup(
      createElement(AdminCommissionTable, {
        report: {
          from: '2026-12',
          to: '2026-12',
          rows: [
            {
              partnerId: 'p2',
              partnerName: 'API Lender',
              month: '2026-12',
              referralsPaid: 2,
              amountReported: 5500000,
              amountReceived: 3000000,
              commissionReported: 50000,
              commissionRevenueShare: 37500,
              commissionTotal: 87500,
            },
          ],
          totals: {
            referralsPaid: 2,
            amountReported: 5500000,
            amountReceived: 3000000,
            commissionReported: 50000,
            commissionRevenueShare: 37500,
            commissionTotal: 87500,
          },
        },
      }),
    );
    expect(commHtml).toContain('2026-12');
    expect(commHtml).toContain('API Lender');
    expect(commHtml).toContain('55,000.00');
    expect(commHtml).toContain('30,000.00');
    expect(commHtml).toContain('875.00');
  });

  it('slice 3 (test 13): partner form product select offers Rent advance and Deposit financing, and referrals table shows product', () => {
    const selectHtml = renderToStaticMarkup(
      createElement(PartnerProductSelect, {
        value: 'DEPOSIT_FINANCING',
        onChange: () => {},
      }),
    );
    expect(selectHtml).toContain('Rent advance');
    expect(selectHtml).toContain('Deposit financing');

    const refHtml = renderToStaticMarkup(
      createElement(AdminReferralsTable, {
        referrals: [
          {
            id: 'r-dep',
            partnerId: 'p3',
            partnerName: 'DepositLend',
            partnerConnection: 'API',
            product: 'DEPOSIT_FINANCING',
            status: 'SENT',
            partnerReference: null,
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2027-01-01T08:00:00Z',
            statusAt: '2027-01-01T08:00:00Z',
            createdAt: '2027-01-01T08:00:00Z',
            consentWithdrawnAt: null,
          },
        ],
        busyId: null,
        onDownload: () => {},
        onOpenOutcome: () => {},
      }),
    );
    expect(refHtml).toContain('Deposit financing');
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AdminCommissionTable,
  AdminReferralsTable,
  OneTimeSecretBanner,
  PartnerEditorFields,
  PartnerProductSelect,
} from './AdminPartnersPage';
import { PartnerOffersSettingsView } from '../settings/PartnerOffersSection';
import {
  TenancyContentsInsuranceLine,
  TenancyRentGuaranteeLine,
} from '../tenants/TenantDetailPage';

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

  it('slice 4 (test 14): org tenancy line, settings row, superadmin insurance labels without amount range, and Record policy only for manual insurance', () => {
    // Organisation tenancy line
    const activeLine = renderToStaticMarkup(
      createElement(TenancyContentsInsuranceLine, {
        policy: {
          insurerName: 'BimaSure Kenya',
          policyNumber: 'POL-2026/001',
          coverStart: '2026-12-10',
          coverEnd: '2027-12-09',
          status: 'ACTIVE',
        },
      }),
    );
    expect(activeLine).toContain('Contents insurance: BimaSure Kenya · policy POL-2026/001');
    expect(activeLine).not.toContain('Expired');
    expect(activeLine).not.toContain('Cancelled');

    const cancelledLine = renderToStaticMarkup(
      createElement(TenancyContentsInsuranceLine, {
        policy: {
          insurerName: 'BimaSure Kenya',
          policyNumber: 'POL-2026/001',
          coverStart: '2026-12-10',
          coverEnd: '2027-12-09',
          status: 'CANCELLED',
        },
      }),
    );
    expect(cancelledLine).toContain('Cancelled');

    // Settings row + toast wording
    const settingsHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [
          {
            product: 'CONTENTS_INSURANCE',
            partnerName: 'BimaSure Kenya',
            enabled: false,
            enabledAt: null,
          },
        ],
        isOwner: true,
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(settingsHtml).toContain('Contents insurance (BimaSure Kenya)');

    // Superadmin insurance form labels with NO amount range
    const noop = () => {};
    const formHtml = renderToStaticMarkup(
      createElement(PartnerEditorFields, {
        product: 'CONTENTS_INSURANCE',
        isNew: true,
        name: 'BimaSure',
        connection: 'MANUAL',
        licenceAuthority: 'IRA',
        licenceNumber: 'IRA/001',
        lenderName: 'BimaSure Kenya',
        privacyPolicyUrl: 'https://insurer.example/privacy',
        minShillings: '0',
        maxShillings: '0',
        revenueShareBps: '1500',
        endpointUrl: '',
        costSummary: 'From KES 1,200/yr',
        repaymentTerms: 'Fire and theft',
        onName: noop,
        onProduct: noop,
        onConnection: noop,
        onLicenceAuthority: noop,
        onLicenceNumber: noop,
        onLenderName: noop,
        onPrivacyPolicyUrl: noop,
        onMinShillings: noop,
        onMaxShillings: noop,
        onRevenueShareBps: noop,
        onEndpointUrl: noop,
        onCostSummary: noop,
        onRepaymentTerms: noop,
      }),
    );
    expect(formHtml).toContain('Insurer or agent');
    expect(formHtml).toContain('Premium summary');
    expect(formHtml).toContain('What&#x27;s covered');
    expect(formHtml).not.toContain('Min amount (KES)');
    expect(formHtml).not.toContain('Max amount (KES)');

    // Record policy only for manual insurance partners (not API insurance, not manual loan)
    const tableHtml = renderToStaticMarkup(
      createElement(AdminReferralsTable, {
        referrals: [
          {
            id: 'r-man-ins',
            partnerId: 'p-ins',
            partnerName: 'Manual Bima',
            partnerConnection: 'MANUAL',
            product: 'CONTENTS_INSURANCE',
            status: 'APPROVED',
            partnerReference: null,
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-10T08:00:00Z',
            statusAt: '2026-12-10T08:00:00Z',
            createdAt: '2026-12-10T08:00:00Z',
            consentWithdrawnAt: null,
          },
          {
            id: 'r-api-ins',
            partnerId: 'p-ins-api',
            partnerName: 'API Bima',
            partnerConnection: 'API',
            product: 'CONTENTS_INSURANCE',
            status: 'APPROVED',
            partnerReference: null,
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-10T08:00:00Z',
            statusAt: '2026-12-10T08:00:00Z',
            createdAt: '2026-12-10T08:00:00Z',
            consentWithdrawnAt: null,
          },
          {
            id: 'r-man-loan',
            partnerId: 'p-loan',
            partnerName: 'Manual Loan',
            partnerConnection: 'MANUAL',
            product: 'RENT_ADVANCE',
            status: 'APPROVED',
            partnerReference: null,
            partnerLink: null,
            partnerMessage: null,
            attempts: 1,
            lastError: null,
            sentAt: '2026-12-10T08:00:00Z',
            statusAt: '2026-12-10T08:00:00Z',
            createdAt: '2026-12-10T08:00:00Z',
            consentWithdrawnAt: null,
          },
        ],
        busyId: null,
        onDownload: noop,
        onOpenOutcome: noop,
        onOpenPayment: noop,
        onOpenPolicy: noop,
      }),
    );
    expect(tableHtml.match(/Record policy/g)?.length).toBe(1);
    expect(tableHtml.match(/Record payment/g)?.length).toBe(1);
  });

  it('slice 5 (test 12): org rent guarantee line in every state and settings row', () => {
    const noop = () => {};
    const baseReq = {
      id: 'req-1',
      insurerName: 'RentGuard Kenya',
      requestedAt: '2026-12-10T08:00:00Z',
      expiresAt: '2026-12-24T08:00:00Z',
      answeredAt: null,
    };

    const availHtml = renderToStaticMarkup(
      createElement(TenancyRentGuaranteeLine, {
        rentGuarantee: { available: true, request: null, decision: null, policy: null },
        canUpdate: true,
        onRequest: noop,
      }),
    );
    expect(availHtml).toContain('Get rent-guarantee cover');

    const waitingHtml = renderToStaticMarkup(
      createElement(TenancyRentGuaranteeLine, {
        rentGuarantee: {
          available: false,
          request: { ...baseReq, status: 'REQUESTED' },
          decision: null,
          policy: null,
        },
        canUpdate: true,
        onCancel: noop,
      }),
    );
    expect(waitingHtml).toContain('Waiting for the tenant');
    expect(waitingHtml).toContain('Cancel request');

    expect(
      renderToStaticMarkup(
        createElement(TenancyRentGuaranteeLine, {
          rentGuarantee: {
            available: true,
            request: { ...baseReq, status: 'DECLINED' },
            decision: null,
            policy: null,
          },
        }),
      ),
    ).toContain('The tenant declined');

    expect(
      renderToStaticMarkup(
        createElement(TenancyRentGuaranteeLine, {
          rentGuarantee: {
            available: true,
            request: { ...baseReq, status: 'EXPIRED' },
            decision: null,
            policy: null,
          },
        }),
      ),
    ).toContain('The request expired');

    expect(
      renderToStaticMarkup(
        createElement(TenancyRentGuaranteeLine, {
          rentGuarantee: {
            available: true,
            request: { ...baseReq, status: 'CANCELLED' },
            decision: null,
            policy: null,
          },
        }),
      ),
    ).toContain('Cancelled');

    expect(
      renderToStaticMarkup(
        createElement(TenancyRentGuaranteeLine, {
          rentGuarantee: {
            available: false,
            request: { ...baseReq, status: 'AGREED' },
            decision: { status: 'SENT', partnerLink: null, partnerMessage: null },
            policy: null,
          },
        }),
      ),
    ).toContain('Sent to RentGuard Kenya');

    const approvedHtml = renderToStaticMarkup(
      createElement(TenancyRentGuaranteeLine, {
        rentGuarantee: {
          available: false,
          request: { ...baseReq, status: 'AGREED' },
          decision: {
            status: 'APPROVED',
            partnerLink: 'https://insurer.example/go',
            partnerMessage: null,
          },
          policy: null,
        },
      }),
    );
    expect(approvedHtml).toContain('RentGuard Kenya approved: continue on their site');
    expect(approvedHtml).toContain('https://insurer.example/go');

    expect(
      renderToStaticMarkup(
        createElement(TenancyRentGuaranteeLine, {
          rentGuarantee: {
            available: true,
            request: { ...baseReq, status: 'AGREED' },
            decision: { status: 'WITHDRAWN', partnerLink: null, partnerMessage: null },
            policy: null,
          },
        }),
      ),
    ).toContain('The tenant withdrew their agreement');

    const polHtml = renderToStaticMarkup(
      createElement(TenancyRentGuaranteeLine, {
        rentGuarantee: {
          available: false,
          request: { ...baseReq, status: 'AGREED' },
          decision: { status: 'ISSUED', partnerLink: null, partnerMessage: null },
          policy: {
            insurerName: 'RentGuard Kenya',
            policyNumber: 'RG-POL-001',
            coverStart: '2026-12-10',
            coverEnd: '2027-12-09',
            status: 'ACTIVE',
          },
        },
      }),
    );
    expect(polHtml).toContain('Rent guarantee: RentGuard Kenya · policy RG-POL-001');

    const settingsHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [
          {
            product: 'RENT_GUARANTEE_INSURANCE',
            partnerName: 'RentGuard Kenya',
            enabled: false,
            enabledAt: null,
          },
        ],
        isOwner: true,
        busy: false,
        onToggle: noop,
      }),
    );
    expect(settingsHtml).toContain('Rent guarantee (RentGuard Kenya)');
  });

  it('review: the waiting line shows the Nairobi day the request expires', () => {
    const html = renderToStaticMarkup(
      createElement(TenancyRentGuaranteeLine, {
        rentGuarantee: {
          available: false,
          request: {
            id: 'req-1',
            insurerName: 'RentGuard Kenya',
            status: 'REQUESTED',
            requestedAt: '2026-12-10T22:30:00.000Z',
            // 01:30 on 25 Dec in Nairobi.
            expiresAt: '2026-12-24T22:30:00.000Z',
            answeredAt: null,
          },
          decision: null,
          policy: null,
        },
      }),
    );
    expect(html).toContain('Waiting for the tenant (until 25 Dec 2026)');
  });
});

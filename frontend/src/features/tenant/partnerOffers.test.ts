import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ConsentsListCard,
  ReferralStatusCard,
  RentAdvanceConsentContent,
  RentAdvanceOfferCard,
  type TenantOfferPreview,
  type TenantReferral,
} from './PartnerOffers';

const noop = () => {};

describe('Tenant partner offers UI (Test 14)', () => {
  it('renders the "Need more time?" offer card', () => {
    const html = renderToStaticMarkup(
      createElement(RentAdvanceOfferCard, {
        lenderName: 'KodiLend Microfinance',
        costSummary: '5% flat fee',
        invoiceNumber: 'INV-2026-011',
        balanceMinor: 2500000,
        dueDate: '2026-12-05',
        onOpen: noop,
      }),
    );

    expect(html).toContain('Need more time?');
    expect(html).toContain('INV-2026-011');
    expect(html).toContain('25,000');
    expect(html).toContain('KodiLend Microfinance');
    expect(html).toContain('5% flat fee');
    expect(html).toContain('See offer');
  });

  it('renders the consent screen listing actual tenant values and the consent text', () => {
    const preview: TenantOfferPreview = {
      invoiceId: 'inv-1',
      product: 'RENT_ADVANCE',
      partner: {
        lenderName: 'KodiLend Microfinance',
        licenceAuthority: 'CBK_DCP',
        licenceNumber: 'CBK/DCP/2026/001',
        costSummary: '5% one-off facilitation fee',
        repaymentTerms: 'Repay in 30 days via M-Pesa',
        privacyPolicyUrl: 'https://kodilend.example.com/privacy',
      },
      consent: {
        version: 'RENT_ADVANCE_CONSENT_V1',
        text:
          "I agree that KodiHQ may share my details with KodiLend Microfinance. KodiHQ doesn't lend money. KodiLend Microfinance decides and sets the terms, and handles your details under its own privacy policy from then on.",
      },
      data: {
        fullName: 'Amina Ochieng',
        phone: '+254712345678',
        email: 'amina@example.com',
        organizationName: 'Savannah Estates',
        county: 'Nairobi',
        amountDueMinor: 3500000,
        dueDate: '2026-12-05',
        monthlyRentMinor: 3500000,
        paymentHistory12m: {
          invoices: 10,
          paidOnTime: 8,
          paidLate: 1,
          unpaid: 1,
        },
      },
    };

    const html = renderToStaticMarkup(
      createElement(RentAdvanceConsentContent, {
        preview,
        submitting: false,
        onAgree: noop,
        onCancel: noop,
      }),
    );

    expect(html).toContain('KodiLend Microfinance');
    expect(html).toContain('CBK_DCP · CBK/DCP/2026/001');
    expect(html).toContain('5% one-off facilitation fee');
    expect(html).toContain('Repay in 30 days via M-Pesa');
    expect(html).toContain('https://kodilend.example.com/privacy');
    expect(html).toContain('Amina Ochieng');
    expect(html).toContain('+254712345678');
    expect(html).toContain('amina@example.com');
    expect(html).toContain('Savannah Estates');
    expect(html).toContain('Nairobi');
    expect(html).toContain('35,000');
    expect(html).toContain('10 invoices');
    expect(html).toContain('8 paid on time');
    expect(html).toContain('1 paid late');
    expect(html).toContain('1 unpaid');
    expect(html).toContain('I agree that KodiHQ may share my details with KodiLend Microfinance.');
    expect(html).toContain('KodiHQ doesn&#x27;t lend money. KodiLend Microfinance decides');
    expect(html).toContain('Agree and send my details');
  });

  it('renders the referral card in each status', () => {
    const base: Omit<TenantReferral, 'status'> = {
      id: 'ref-1',
      invoiceId: 'inv-1',
      product: 'RENT_ADVANCE',
      lenderName: 'KodiLend',
      partnerReference: 'KL-99',
      partnerLink: 'https://kodilend.example.com/continue/KL-99',
      partnerMessage: null,
      statusAt: '2026-12-10T10:00:00.000Z',
      createdAt: '2026-12-10T09:00:00.000Z',
    };

    expect(
      renderToStaticMarkup(createElement(ReferralStatusCard, { referral: { ...base, status: 'PENDING' } })),
    ).toContain('Sent to KodiLend');

    expect(
      renderToStaticMarkup(createElement(ReferralStatusCard, { referral: { ...base, status: 'SENT' } })),
    ).toContain('Sent to KodiLend');

    const approvedHtml = renderToStaticMarkup(
      createElement(ReferralStatusCard, {
        referral: { ...base, status: 'APPROVED', partnerMessage: 'Valid for 48 hours' },
      }),
    );
    expect(approvedHtml).toContain('KodiLend approved: continue on their site');
    expect(approvedHtml).toContain('https://kodilend.example.com/continue/KL-99');
    expect(approvedHtml).toContain('Valid for 48 hours');

    expect(
      renderToStaticMarkup(createElement(ReferralStatusCard, { referral: { ...base, status: 'DECLINED' } })),
    ).toContain('KodiLend declined');

    expect(
      renderToStaticMarkup(createElement(ReferralStatusCard, { referral: { ...base, status: 'EXPIRED' } })),
    ).toContain('Expired');

    expect(
      renderToStaticMarkup(createElement(ReferralStatusCard, { referral: { ...base, status: 'FAILED' } })),
    ).toContain('Couldn&#x27;t reach KodiLend. Try again later.');
  });

  it('renders "Your consents" with Withdraw for active consents only', () => {
    const html = renderToStaticMarkup(
      createElement(ConsentsListCard, {
        consents: [
          {
            id: 'c-active',
            accountId: 't-1',
            product: 'RENT_ADVANCE',
            lenderName: 'KodiLend',
            textVersion: 'RENT_ADVANCE_CONSENT_V1',
            givenAt: '2026-12-10T09:00:00.000Z',
            withdrawnAt: null,
          },
          {
            id: 'c-withdrawn',
            accountId: 't-1',
            product: 'RENT_ADVANCE',
            lenderName: 'OldLender',
            textVersion: 'RENT_ADVANCE_CONSENT_V1',
            givenAt: '2026-11-01T09:00:00.000Z',
            withdrawnAt: '2026-11-05T09:00:00.000Z',
          },
        ],
        onWithdraw: noop,
      }),
    );

    expect(html).toContain('Your consents');
    expect(html).toContain('KodiLend');
    expect(html).toContain('Active');
    expect(html).toContain('OldLender');
    expect(html).toContain('Withdrawn');
    const withdrawButtons = html.match(/>Withdraw<\/button>/g) ?? [];
    expect(withdrawButtons).toHaveLength(1);
  });

  it('slice 2 (Test 16): consent screen lists "Where <lender> pays" and card shows both paid states', () => {
    const preview: TenantOfferPreview = {
      invoiceId: 'inv-2',
      product: 'RENT_ADVANCE',
      partner: {
        lenderName: 'KodiLend',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/2026/002',
        costSummary: '5% fee',
        repaymentTerms: '30 days',
        privacyPolicyUrl: 'https://kodilend.example/privacy',
      },
      consent: {
        version: 'RENT_ADVANCE_CONSENT_V2',
        text: 'Consent V2 text',
      },
      data: {
        fullName: 'Amina Ochieng',
        phone: '+254712345678',
        email: 'amina@example.com',
        organizationName: 'Savannah Estates',
        county: 'Nairobi',
        amountDueMinor: 2500000,
        dueDate: '2026-12-05',
        monthlyRentMinor: 2500000,
        paymentHistory12m: { invoices: 6, paidOnTime: 6, paidLate: 0, unpaid: 0 },
        payTo: [
          { kind: 'MPESA_PAYBILL', paybill: '522522', account: 'T00001' },
          {
            kind: 'BANK_ACCOUNT',
            bankName: 'KCB',
            accountNumber: '1234567890',
            accountName: 'Savannah Estates Ltd',
            reference: 'T00001',
          },
        ],
      },
    };

    const consentHtml = renderToStaticMarkup(
      createElement(RentAdvanceConsentContent, {
        preview,
        submitting: false,
        onAgree: noop,
        onCancel: noop,
      }),
    );
    expect(consentHtml).toContain('Where KodiLend pays');
    expect(consentHtml).toContain('M-Pesa Paybill 522522 · Account T00001');
    expect(consentHtml).toContain('KCB · Acc 1234567890 (Savannah Estates Ltd) · Ref T00001');

    const basePaid: TenantReferral = {
      id: 'ref-paid',
      invoiceId: 'inv-2',
      product: 'RENT_ADVANCE',
      lenderName: 'KodiLend',
      status: 'PAID',
      partnerReference: 'KL-1',
      partnerLink: null,
      partnerMessage: null,
      paymentAmount: 2500000,
      paymentPaidAt: '2026-12-10',
      paymentLinkedAt: null,
      receiptNumber: null,
      statusAt: '2026-12-10T10:00:00.000Z',
      createdAt: '2026-12-10T09:00:00.000Z',
    };

    // Unlinked paid state
    const unlinkedHtml = renderToStaticMarkup(
      createElement(ReferralStatusCard, { referral: basePaid }),
    );
    expect(unlinkedHtml).toContain('KodiLend paid KES 25,000.00 on 10 Dec 2026');

    // Linked paid state with receipt number
    const linkedHtml = renderToStaticMarkup(
      createElement(ReferralStatusCard, {
        referral: {
          ...basePaid,
          paymentLinkedAt: '2026-12-10T10:05:00.000Z',
          receiptNumber: 'RCT-2026-000042',
        },
      }),
    );
    expect(linkedHtml).toContain('Paid by KodiLend: receipt RCT-2026-000042');
  });
});

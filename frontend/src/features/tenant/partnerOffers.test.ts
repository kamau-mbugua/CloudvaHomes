import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ConsentsListCard,
  ContentsInsuranceOfferCard,
  DepositFinancingOfferCard,
  InsurancePolicyCard,
  ReferralStatusCard,
  RentAdvanceConsentContent,
  RentAdvanceOfferCard,
  type TenantInsurancePolicy,
  type TenantOfferPreview,
  type TenantReferral,
} from './PartnerOffers';
import { PartnerOffersSettingsView } from '../settings/PartnerOffersSection';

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

  it('slice 3 (Test 13): renders deposit financing offer wording, deposit consent §3 fields, deposit referral label, and both settings rows', () => {
    const depOfferHtml = renderToStaticMarkup(
      createElement(DepositFinancingOfferCard, {
        lenderName: 'DepositLend',
        organizationName: 'Kilimani Estates',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/2026/010',
        costSummary: '6% facilitation fee',
        repaymentTerms: '6 monthly instalments',
        invoiceNumber: 'INV-2027-000001',
        amountMinor: 5000000,
        dueDate: '2027-01-01',
        onOpen: noop,
      }),
    );
    expect(depOfferHtml).toContain('Pay your deposit over time?');
    expect(depOfferHtml).toContain(
      'DepositLend can pay your KES 50,000.00 deposit to Kilimani Estates. You repay DepositLend on their terms.',
    );
    expect(depOfferHtml).toContain('6% facilitation fee');
    expect(depOfferHtml).toContain('6 monthly instalments');
    expect(depOfferHtml).toContain('CBK · CBK/DCP/2026/010');

    const depPreview: TenantOfferPreview = {
      invoiceId: 'inv-mi',
      product: 'DEPOSIT_FINANCING',
      partner: {
        lenderName: 'DepositLend',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/2026/010',
        costSummary: '6% facilitation fee',
        repaymentTerms: '6 monthly instalments',
        privacyPolicyUrl: 'https://depositlend.example/privacy',
      },
      consent: {
        version: 'DEPOSIT_FINANCING_CONSENT_V1',
        text: 'I agree that KodiHQ may share my deposit details with DepositLend.',
      },
      data: {
        fullName: 'Grace Wanjiku',
        phone: '+254722300060',
        email: 'grace@example.test',
        organizationName: 'Kilimani Estates',
        county: 'Nairobi',
        amountDueMinor: 5000000,
        depositMinor: 5000000,
        dueDate: '2027-01-01',
        moveInDate: '2027-01-01',
        monthlyRentMinor: 2500000,
        leaseEndDate: '2027-12-31',
        payTo: [{ kind: 'MPESA_PAYBILL', paybill: '522522', account: 'T00042' }],
      },
    };
    const depConsentHtml = renderToStaticMarkup(
      createElement(RentAdvanceConsentContent, {
        preview: depPreview,
        submitting: false,
        onAgree: noop,
        onCancel: noop,
      }),
    );
    expect(depConsentHtml).toContain('Grace Wanjiku');
    expect(depConsentHtml).toContain('Deposit amount');
    expect(depConsentHtml).toContain('50,000.00');
    expect(depConsentHtml).toContain('Move-in date');
    expect(depConsentHtml).toContain('Lease end date');
    expect(depConsentHtml).toContain('Where DepositLend pays');
    expect(depConsentHtml).toContain('M-Pesa Paybill 522522 · Account T00042');
    expect(depConsentHtml).not.toContain('Last 12 months');

    const depRefHtml = renderToStaticMarkup(
      createElement(ReferralStatusCard, {
        referral: {
          id: 'ref-dep',
          invoiceId: 'inv-mi',
          product: 'DEPOSIT_FINANCING',
          lenderName: 'DepositLend',
          status: 'SENT',
          partnerReference: null,
          partnerLink: null,
          partnerMessage: null,
          statusAt: '2027-01-01T08:00:00Z',
          createdAt: '2027-01-01T08:00:00Z',
        },
      }),
    );
    expect(depRefHtml).toContain('Deposit financing');
    expect(depRefHtml).toContain('Sent to DepositLend');

    const settingsHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [
          { product: 'RENT_ADVANCE', partnerName: 'M-Rent Credit', enabled: true, enabledAt: null },
          {
            product: 'DEPOSIT_FINANCING',
            partnerName: 'DepositLend',
            enabled: false,
            enabledAt: null,
          },
        ],
        isOwner: true,
        busy: false,
        onToggle: noop,
      }),
    );
    expect(settingsHtml).toContain('Rent advance (M-Rent Credit)');
    expect(settingsHtml).toContain('Deposit financing (DepositLend)');
  });

  it('slice 4 (Test 13): renders contents insurance offer card, consent §4 fields & landlord sentence, and policy card states', () => {
    const offerHtml = renderToStaticMarkup(
      createElement(ContentsInsuranceOfferCard, {
        insurerName: 'BimaSure Kenya',
        unitLabel: 'Acacia Heights B2',
        licenceAuthority: 'IRA',
        licenceNumber: 'IRA/001/2026',
        costSummary: 'From KES 1,200/year',
        repaymentTerms: 'Fire, theft, water damage',
        onOpen: noop,
      }),
    );
    expect(offerHtml).toContain('Insure your belongings');
    expect(offerHtml).toContain(
      'BimaSure Kenya offers contents insurance for your home at Acacia Heights B2.',
    );
    expect(offerHtml).toContain('From KES 1,200/year');
    expect(offerHtml).toContain('Fire, theft, water damage');
    expect(offerHtml).toContain('IRA · IRA/001/2026');

    const preview: TenantOfferPreview = {
      tenancyId: 'ten-1',
      product: 'CONTENTS_INSURANCE',
      partner: {
        lenderName: 'BimaSure Kenya',
        licenceAuthority: 'IRA',
        licenceNumber: 'IRA/001/2026',
        costSummary: 'From KES 1,200/year',
        repaymentTerms: 'Fire, theft, water damage',
        privacyPolicyUrl: 'https://insurer.example/privacy',
      },
      consent: {
        version: 'CONTENTS_INSURANCE_CONSENT_V1',
        text: 'If BimaSure Kenya issues me a policy, KodiHQ will show my landlord or agency the insurer, the policy number and the cover dates.',
      },
      data: {
        fullName: 'Amina Ochieng',
        phone: '+254712400001',
        email: 'amina@example.com',
        organizationName: 'Kilimani Estates',
        propertyName: 'Acacia Heights',
        location: 'Argwings Kodhek Rd',
        county: 'Nairobi',
        unitNumber: 'B2',
        monthlyRentMinor: 3000000,
        tenancyStartDate: '2026-12-10',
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
    expect(consentHtml).toContain('Premium summary:');
    expect(consentHtml).toContain('What&#x27;s covered:');
    expect(consentHtml).toContain('Amina Ochieng');
    expect(consentHtml).toContain('Acacia Heights');
    expect(consentHtml).toContain('Argwings Kodhek Rd');
    expect(consentHtml).toContain('B2');
    expect(consentHtml).toContain('30,000.00');
    expect(consentHtml).toContain('KodiHQ will show my landlord or agency the insurer');
    expect(consentHtml).not.toContain('Last 12 months');

    const basePolicy: TenantInsurancePolicy = {
      id: 'pol-1',
      tenancyId: 'ten-1',
      organizationName: 'Kilimani Estates',
      insurerName: 'BimaSure Kenya',
      policyNumber: 'POL-2026/001',
      coverStart: '2026-12-10',
      coverEnd: '2027-12-09',
      premiumMinor: 120000,
      sumInsuredMinor: 50000000,
      cancelledOn: null,
      status: 'ACTIVE',
      sharedWithOrganization: true,
    };

    const activeShared = renderToStaticMarkup(
      createElement(InsurancePolicyCard, { policy: basePolicy }),
    );
    expect(activeShared).toContain('BimaSure Kenya · policy POL-2026/001 · cover');
    expect(activeShared).toContain('Shared with Kilimani Estates');
    expect(activeShared).not.toContain('Expired');
    expect(activeShared).not.toContain('Cancelled');

    const expiredUnshared = renderToStaticMarkup(
      createElement(InsurancePolicyCard, {
        policy: { ...basePolicy, status: 'EXPIRED', sharedWithOrganization: false },
      }),
    );
    expect(expiredUnshared).toContain('Expired');
    expect(expiredUnshared).not.toContain('Shared with Kilimani Estates');

    const cancelled = renderToStaticMarkup(
      createElement(InsurancePolicyCard, {
        policy: { ...basePolicy, status: 'CANCELLED', cancelledOn: '2026-12-15' },
      }),
    );
    expect(cancelled).toContain('Cancelled');
  });
});

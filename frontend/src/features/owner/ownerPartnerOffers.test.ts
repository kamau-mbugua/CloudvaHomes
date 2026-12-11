import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PartnerEditorFields } from '../admin/AdminPartnersPage';
import { LenderPaymentsListView } from '../agency/LenderPaymentsSection';
import { PayoutCards, StatementView } from '../agency/ui';
import { LandlordFinancingLine } from '../landlords/LandlordDetailPage';
import { PartnerOffersSettingsView } from '../settings/PartnerOffersSection';
import {
  LandlordConsentsCard,
  LandlordFinancingConsentContent,
  LandlordFinancingOfferCard,
  LandlordFinancingRequestCard,
  LandlordReferralStatusCard,
  LandlordRepaymentPlanCard,
  type OwnerPartnerPreviewResponse,
} from './OwnerPartnerOffers';
import { parseShillingsToMinor } from './ownerPartnerRules';

describe('Phase 23, slice 6 — web test 12 (owner portal, landlord page, settings)', () => {
  it('renders the owner portal offer card', () => {
    const html = renderToStaticMarkup(
      createElement(LandlordFinancingOfferCard, {
        offer: {
          product: 'LANDLORD_FINANCING',
          agencyName: 'Kilimani Estates',
          lenderName: 'KodiAdvance Kenya',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/LF-001',
          costSummary: '3% per month',
          repaymentTerms: 'Repay over 3 to 6 months',
          privacyPolicyUrl: 'https://kodiadvance.example/privacy',
          minAmount: 100_000_00,
          maxAmount: 2_000_000_00,
        },
        onSeeOffer: () => {},
      }),
    );

    expect(html).toContain('Advance against your rent');
    expect(html).toContain('KodiAdvance Kenya');
    expect(html).toContain('CBK/DCP/LF-001');
    expect(html).toContain('3% per month');
    expect(html).toContain('Repay over 3 to 6 months');
    expect(html).toContain('See offer');
  });

  it('renders the owner portal agency request card', () => {
    const html = renderToStaticMarkup(
      createElement(LandlordFinancingRequestCard, {
        request: {
          id: 'req-1',
          product: 'LANDLORD_FINANCING',
          agencyName: 'Kilimani Estates',
          lenderName: 'KodiAdvance Kenya',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/LF-001',
          costSummary: '3% per month',
          repaymentTerms: 'Repay over 3 to 6 months',
          privacyPolicyUrl: 'https://kodiadvance.example/privacy',
          minAmount: 100_000_00,
          maxAmount: 2_000_000_00,
          requestedAt: '2026-12-10T09:00:00.000Z',
          expiresAt: '2026-12-24T09:00:00.000Z',
        },
        onReview: () => {},
        onDecline: () => {},
      }),
    );

    expect(html).toContain('Kilimani Estates suggests an advance from KodiAdvance Kenya');
    expect(html).toContain('Review');
    expect(html).toContain('Decline');
  });

  it('converts whole shillings to minor units and renders consent screen with §5 fields and remittance table', () => {
    expect(parseShillingsToMinor('500000', 100_000_00, 2_000_000_00)).toBe(500_000_00);
    expect(parseShillingsToMinor('50000', 100_000_00, 2_000_000_00)).toBeNull();
    expect(parseShillingsToMinor('500000.50', 100_000_00, 2_000_000_00)).toBeNull();

    const preview: OwnerPartnerPreviewResponse = {
      product: 'LANDLORD_FINANCING',
      requestId: 'req-1',
      showAgencySeesAnswer: true,
      agencyName: 'Kilimani Estates',
      partner: {
        lenderName: 'KodiAdvance Kenya',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/DCP/LF-001',
        costSummary: '3% per month',
        repaymentTerms: 'Repay over 3 to 6 months',
        privacyPolicyUrl: 'https://kodiadvance.example/privacy',
        minAmount: 100_000_00,
        maxAmount: 2_000_000_00,
      },
      consent: {
        version: 'LANDLORD_FINANCING_CONSENT_V1',
        text: 'I agree that KodiHQ may share my name...',
      },
      data: {
        fullName: 'Wanjiru Holdings Ltd',
        landlordKind: 'COMPANY',
        phone: '+254712000002',
        email: 'accounts@wanjiru.example',
        agencyName: 'Kilimani Estates',
        agencyPhone: '+254700000000',
        agencyEmail: 'office@kilimani.example',
        requestedAmountMinor: 500_000_00,
        managedSince: '2025-03-01',
        properties: 2,
        units: 18,
        occupiedUnits: 16,
        remittances12m: [
          { period: '2026-11', netMinor: 410_000_00 },
          { period: '2026-10', netMinor: 395_000_00 },
        ],
      },
    };

    const withReqHtml = renderToStaticMarkup(
      createElement(LandlordFinancingConsentContent, {
        amountShillings: '500000',
        minMinor: 100_000_00,
        maxMinor: 2_000_000_00,
        preview,
        onAmountChange: () => {},
        onAgree: () => {},
        onCancel: () => {},
      }),
    );

    expect(withReqHtml).toContain('Wanjiru Holdings Ltd');
    expect(withReqHtml).toContain('Company');
    expect(withReqHtml).toContain('+254712000002');
    expect(withReqHtml).toContain('2026-11');
    expect(withReqHtml).toContain('2026-10');
    expect(withReqHtml).toContain('Kilimani Estates will see whether you agree or decline.');
    expect(withReqHtml).toContain('I agree that KodiHQ may share my name...');

    const directHtml = renderToStaticMarkup(
      createElement(LandlordFinancingConsentContent, {
        amountShillings: '500000',
        minMinor: 100_000_00,
        maxMinor: 2_000_000_00,
        preview: { ...preview, requestId: null, showAgencySeesAnswer: false },
        onAmountChange: () => {},
        onAgree: () => {},
        onCancel: () => {},
      }),
    );
    expect(directHtml).not.toContain('will see whether you agree or decline');
  });

  it('renders referral status (with approved link and paid amount) and consents list', () => {
    const statusHtml = renderToStaticMarkup(
      createElement(LandlordReferralStatusCard, {
        referrals: [
          {
            id: 'ref-1',
            product: 'LANDLORD_FINANCING',
            lenderName: 'KodiAdvance Kenya',
            status: 'APPROVED',
            partnerLink: 'https://kodiadvance.example/sign/1',
            partnerMessage: 'Ready to disburse',
            paymentAmount: null,
            paymentPaidAt: null,
            createdAt: '2026-12-10T09:00:00.000Z',
            updatedAt: '2026-12-10T10:00:00.000Z',
          },
          {
            id: 'ref-2',
            product: 'LANDLORD_FINANCING',
            lenderName: 'KodiAdvance Kenya',
            status: 'PAID',
            partnerLink: null,
            partnerMessage: null,
            paymentAmount: 400_000_00,
            paymentPaidAt: '2026-12-10',
            createdAt: '2026-11-10T09:00:00.000Z',
            updatedAt: '2026-11-11T10:00:00.000Z',
          },
        ],
      }),
    );
    expect(statusHtml).toContain('Continue with KodiAdvance Kenya');
    expect(statusHtml).toContain('https://kodiadvance.example/sign/1');
    expect(statusHtml).toContain('Paid');

    const consentsHtml = renderToStaticMarkup(
      createElement(LandlordConsentsCard, {
        consents: [
          {
            id: 'c-1',
            product: 'LANDLORD_FINANCING',
            lenderName: 'KodiAdvance Kenya',
            givenAt: '2026-12-10T09:00:00.000Z',
            withdrawnAt: null,
            textVersion: 'LANDLORD_FINANCING_CONSENT_V1',
          },
          {
            id: 'c-2',
            product: 'LANDLORD_FINANCING',
            lenderName: 'KodiAdvance Kenya',
            givenAt: '2026-11-01T09:00:00.000Z',
            withdrawnAt: '2026-11-05T09:00:00.000Z',
            textVersion: 'LANDLORD_FINANCING_CONSENT_V1',
          },
        ],
        onWithdraw: () => {},
      }),
    );
    expect(consentsHtml).toContain('Your consents');
    expect(consentsHtml).toContain('Withdraw');
    expect(consentsHtml).toContain('Withdrawn on');
  });

  it('renders the agency landlord-page financing line in every state', () => {
    const baseReq = {
      id: 'req-1',
      lenderName: 'KodiAdvance Kenya',
      requestedAt: '2026-12-10T09:00:00.000Z',
      expiresAt: '2026-12-24T09:00:00.000Z',
      answeredAt: null,
    };

    const hidden = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: false, request: null },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(hidden).toBe('');

    const available = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: true, request: null },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(available).toContain('Landlord financing');
    expect(available).toContain('Suggest an advance');

    const requested = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: false, request: { ...baseReq, status: 'REQUESTED' } },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(requested).toContain('Waiting for Wanjiru Holdings Ltd (until');
    expect(requested).toContain('Cancel request');

    const agreed = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: false, request: { ...baseReq, status: 'AGREED' } },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(agreed).toContain('Wanjiru Holdings Ltd agreed');

    const declined = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: true, request: { ...baseReq, status: 'DECLINED' } },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(declined).toContain('Wanjiru Holdings Ltd declined');

    const expired = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: true, request: { ...baseReq, status: 'EXPIRED' } },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(expired).toContain('The request expired');

    const cancelled = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: { available: true, request: { ...baseReq, status: 'CANCELLED' } },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(cancelled).toContain('Cancelled');
  });

  it('shows Landlord financing in Settings → Partner offers only to AGENCY organisations', () => {
    const products = [
      {
        product: 'RENT_ADVANCE' as const,
        partnerName: 'RentLend',
        enabled: false,
        enabledAt: null,
      },
      {
        product: 'LANDLORD_FINANCING' as const,
        partnerName: 'KodiAdvance Kenya',
        enabled: true,
        enabledAt: '2026-12-10T09:00:00.000Z',
      },
    ];

    const agencyHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products,
        isOwner: true,
        orgKind: 'AGENCY',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(agencyHtml).toContain('Landlord financing (KodiAdvance Kenya)');

    const landlordOrgHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products,
        isOwner: true,
        orgKind: 'LANDLORD',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(landlordOrgHtml).not.toContain('Landlord financing');
    expect(landlordOrgHtml).toContain('Rent advance (RentLend)');
  });

  it('review: request expiry shows the Nairobi day on both pages, and the offer card has its title', () => {
    // 01:30 on 25 Dec in Nairobi.
    const expiresAt = '2026-12-24T22:30:00.000Z';
    const requestHtml = renderToStaticMarkup(
      createElement(LandlordFinancingRequestCard, {
        request: {
          id: 'req-1',
          product: 'LANDLORD_FINANCING',
          agencyName: 'Kilimani Estates',
          lenderName: 'KodiAdvance Kenya',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/LF-001',
          costSummary: null,
          repaymentTerms: null,
          privacyPolicyUrl: null,
          minAmount: 100_000_00,
          maxAmount: 2_000_000_00,
          requestedAt: '2026-12-10T22:30:00.000Z',
          expiresAt,
        },
        onReview: () => {},
        onDecline: () => {},
      }),
    );
    expect(requestHtml).toContain('Expires on 25 Dec 2026');

    const lineHtml = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: {
          available: false,
          request: {
            id: 'req-1',
            status: 'REQUESTED',
            lenderName: 'KodiAdvance Kenya',
            requestedAt: '2026-12-10T22:30:00.000Z',
            expiresAt,
            answeredAt: null,
          },
        },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(lineHtml).toContain('Waiting for Wanjiru Holdings Ltd (until 25 Dec 2026)');

    const offerHtml = renderToStaticMarkup(
      createElement(LandlordFinancingOfferCard, {
        offer: {
          product: 'LANDLORD_FINANCING',
          agencyName: 'Kilimani Estates',
          lenderName: 'KodiAdvance Kenya',
          licenceAuthority: 'CBK',
          licenceNumber: 'CBK/DCP/LF-001',
          costSummary: null,
          repaymentTerms: null,
          privacyPolicyUrl: null,
          minAmount: 100_000_00,
          maxAmount: 2_000_000_00,
        },
        onSeeOffer: () => {},
      }),
    );
    expect(offerHtml).toContain('<h3>Advance against your rent</h3>');
  });

  it('slice 7 (11): renders plan line on landlord page, remittance deduction, lender payments list, owner plan & withdrawal wording, agency opt-in, and superadmin lender settings', () => {
    // 1. Landlord page plan line
    const planLineHtml = renderToStaticMarkup(
      createElement(LandlordFinancingLine, {
        landlordName: 'Wanjiru Holdings Ltd',
        financing: {
          available: false,
          request: null,
          repaymentPlan: {
            id: 'plan-1',
            lenderName: 'KodiAdvance Kenya',
            installmentMinor: 100_000_00,
            totalMinor: 550_000_00,
            collectedMinor: 200_000_00,
            remainingMinor: 350_000_00,
            startPeriod: '2027-01',
            status: 'ACTIVE',
          },
        },
        canUpdate: true,
        onSuggest: () => {},
        onCancel: () => {},
      }),
    );
    expect(planLineHtml).toContain('Advance from KodiAdvance Kenya');
    expect(planLineHtml).toContain('100,000');
    expect(planLineHtml).toContain('200,000');
    expect(planLineHtml).toContain('550,000');

    // 2. Remittance deduction line (PayoutCards)
    const payoutHtml = renderToStaticMarkup(
      createElement(PayoutCards, {
        rows: [
          {
            id: 'rem-1',
            number: 'REM-2027-000001',
            landlord: { id: 'l1', code: 'L0001', name: 'Wanjiru Holdings Ltd' },
            period: '2027-01',
            direction: 'TO_LANDLORD',
            collections: 500_000_00,
            commission: 50_000_00,
            expenses: 0,
            adjustments: 0,
            loanRepayment: 100_000_00,
            lenderName: 'KodiAdvance Kenya',
            net: 350_000_00,
            status: 'PAID',
            draftedBy: null,
            approvedBy: null,
            approvedAt: null,
            paidBy: null,
            paidAt: '2027-01-06T00:00:00.000Z',
            method: 'BANK',
            reference: 'BNK-1',
            payoutMasked: null,
            cancelledReason: null,
            createdAt: '2027-01-05T00:00:00.000Z',
          },
        ],
      }),
    );
    expect(payoutHtml).toContain('Advance repayment to KodiAdvance Kenya');
    expect(payoutHtml).toContain('100,000');

    // 3. Lender payments list
    const lpHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, {
        rows: [
          {
            id: 'lp-1',
            status: 'DUE',
            amountMinor: 100_000_00,
            lenderName: 'KodiAdvance Kenya',
            partnerReference: 'KA-REF-42',
            payTo: {
              paybillShortcode: '522522',
              paybillAccount: 'KODIADV',
              bankName: null,
              bankAccountNumber: null,
              bankAccountName: null,
            },
            landlord: { id: 'l1', code: 'L0001', name: 'Wanjiru Holdings Ltd' },
            remittance: { id: 'rem-1', number: 'REM-2027-000001', period: '2027-01' },
            method: null,
            reference: null,
            paidAt: null,
            createdAt: '2027-01-06T00:00:00.000Z',
          },
        ],
        canPay: true,
        onRecordPayment: () => {},
      }),
    );
    expect(lpHtml).toContain('KodiAdvance Kenya');
    expect(lpHtml).toContain('Paybill 522522');
    expect(lpHtml).toContain('KA-REF-42');
    expect(lpHtml).toContain('Record payment');

    // 4. Owner portal plan card & withdrawal wording (true vs false)
    const ownerPlanHtml = renderToStaticMarkup(
      createElement(LandlordRepaymentPlanCard, {
        plan: {
          id: 'plan-1',
          lenderName: 'KodiAdvance Kenya',
          installmentMinor: 100_000_00,
          totalMinor: 550_000_00,
          collectedMinor: 200_000_00,
          remainingMinor: 350_000_00,
          startPeriod: '2027-01',
          status: 'ACTIVE',
          withdrawalStopsDeductions: true,
        },
      }),
    );
    expect(ownerPlanHtml).toContain('Repayment plan · KodiAdvance Kenya');
    expect(ownerPlanHtml).toContain('350,000');
    expect(ownerPlanHtml).toContain('already drafted keeps its deduction');

    const consentsWordingHtml = renderToStaticMarkup(
      createElement(LandlordConsentsCard, {
        consents: [
          {
            id: 'c-stop',
            product: 'LANDLORD_FINANCING',
            lenderName: 'Lender A',
            givenAt: '2026-12-10T09:00:00.000Z',
            withdrawnAt: null,
            textVersion: 'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1',
            landlordRepayment: 'FROM_REMITTANCES',
            withdrawalStopsDeductions: true,
          },
          {
            id: 'c-cont',
            product: 'LANDLORD_FINANCING',
            lenderName: 'Lender B',
            givenAt: '2026-12-10T09:00:00.000Z',
            withdrawnAt: null,
            textVersion: 'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1',
            landlordRepayment: 'FROM_REMITTANCES',
            withdrawalStopsDeductions: false,
          },
        ],
        onWithdraw: () => {},
      }),
    );
    expect(consentsWordingHtml).toContain('Withdrawing stops deductions from your next remittance');
    expect(consentsWordingHtml).toContain('remittance deductions continue until Lender B is repaid');

    // 5. Agency remittanceDeductions setting
    const settingsHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [
          {
            product: 'LANDLORD_FINANCING',
            partnerName: 'KodiAdvance Kenya',
            enabled: true,
            enabledAt: '2026-12-10T09:00:00.000Z',
            landlordRepayment: 'FROM_REMITTANCES',
            remittanceDeductions: false,
          },
        ],
        isOwner: true,
        orgKind: 'AGENCY',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(settingsHtml).toContain('Repay advances from remittances');

    // 6. Superadmin lender settings (Legal approval note + pay-to + MANUAL refusal hint)
    const adminHtml = renderToStaticMarkup(
      createElement(PartnerEditorFields, {
        product: 'LANDLORD_FINANCING',
        isNew: true,
        name: 'KodiAdvance',
        connection: 'API',
        licenceAuthority: 'CBK',
        licenceNumber: 'CBK/1',
        lenderName: 'KodiAdvance Kenya',
        privacyPolicyUrl: 'https://kodiadvance.example/privacy',
        minShillings: '100000',
        maxShillings: '2000000',
        revenueShareBps: '150',
        endpointUrl: 'https://kodiadvance.example/hook',
        costSummary: '3% / month',
        repaymentTerms: '6 months',
        landlordRepayment: 'FROM_REMITTANCES',
        withdrawalStopsDeductions: false,
        onName: () => {},
        onProduct: () => {},
        onConnection: () => {},
        onLicenceAuthority: () => {},
        onLicenceNumber: () => {},
        onLenderName: () => {},
        onPrivacyPolicyUrl: () => {},
        onMinShillings: () => {},
        onMaxShillings: () => {},
        onRevenueShareBps: () => {},
        onEndpointUrl: () => {},
        onCostSummary: () => {},
        onRepaymentTerms: () => {},
      }),
    );
    expect(adminHtml).toContain('Withdrawing consent stops deductions');
    expect(adminHtml).toContain('Legal approval');
    expect(adminHtml).toContain('M-Pesa paybill shortcode');
  });
});

describe('Phase 23, slice 7 — web review test (Claude)', () => {
  it('shows consent dates as Nairobi days, the statement deduction total, and Record payment only while due', () => {
    const consentsHtml = renderToStaticMarkup(
      createElement(LandlordConsentsCard, {
        consents: [
          {
            id: 'c-1',
            product: 'LANDLORD_FINANCING',
            lenderName: 'Lender A',
            givenAt: '2026-12-09T22:30:00.000Z',
            withdrawnAt: '2026-12-31T21:30:00.000Z',
            textVersion: 'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1',
            landlordRepayment: 'FROM_REMITTANCES',
            withdrawalStopsDeductions: true,
          },
        ],
        onWithdraw: () => {},
      }),
    );
    expect(consentsHtml).toContain('Agreed on 10 Dec 2026');
    expect(consentsHtml).toContain('Withdrawn on 1 Jan 2027');

    const statementHtml = renderToStaticMarkup(
      createElement(StatementView, {
        statement: {
          from: '2027-01',
          to: '2027-01',
          opening: { payable: 0, depositHeld: 0 },
          closing: { payable: 0, depositHeld: 0 },
          entries: [],
          totals: {
            collections: 500_000_00,
            commission: 50_000_00,
            expenses: 0,
            remittances: 350_000_00,
            loanRepayments: 100_000_00,
            adjustments: 0,
          },
        },
      }),
    );
    expect(statementHtml).toContain('Advance repayments');

    const paidRow = {
      id: 'lp-2',
      status: 'PAID' as const,
      amountMinor: 100_000_00,
      lenderName: 'KodiAdvance Kenya',
      partnerReference: null,
      payTo: {
        paybillShortcode: '522522',
        paybillAccount: 'KODIADV',
        bankName: null,
        bankAccountNumber: null,
        bankAccountName: null,
      },
      landlord: { id: 'l1', code: 'L0001', name: 'Wanjiru Holdings Ltd' },
      remittance: { id: 'rem-1', number: 'REM-2027-000001', period: '2027-01' },
      method: 'MPESA' as const,
      reference: 'QAB123',
      paidAt: '2027-01-07',
      createdAt: '2027-01-06T00:00:00.000Z',
    };
    const paidHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, { rows: [paidRow], canPay: true, onRecordPayment: () => {} }),
    );
    expect(paidHtml).toContain('Paid 7 Jan 2027');
    expect(paidHtml).not.toContain('Record payment');
  });
});

describe('Phase 23, slice 8 — web test 10 (M-Pesa lender payment setting & statuses)', () => {
  it('shows automatic M-Pesa lender payment setting while either remittanceDeductions or lenderPayments is on', () => {
    const base = {
      product: 'LANDLORD_FINANCING' as const,
      partnerName: 'KodiAdvance Kenya',
      enabled: true,
      enabledAt: '2026-12-10T00:00:00.000Z',
      landlordRepayment: 'FROM_REMITTANCES' as const,
      remittanceDeductions: false,
      lenderPayments: 'RECORDED' as const,
    };

    // Both off: M-Pesa setting hidden
    const bothOffHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [base],
        isOwner: true,
        orgKind: 'AGENCY',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(bothOffHtml).toContain('Repay advances from remittances');
    expect(bothOffHtml).not.toContain('Pay lenders automatically by M-Pesa');

    // remittanceDeductions on: M-Pesa setting shown with Safaricom B2B note
    const deductionsOnHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [{ ...base, remittanceDeductions: true }],
        isOwner: true,
        orgKind: 'AGENCY',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(deductionsOnHtml).toContain('Pay lenders automatically by M-Pesa');
    expect(deductionsOnHtml).toContain('B2B PayBill with Safaricom');

    // Plan review change 1: deductions off while lenderPayments is still MPESA → still visible
    const mpesaOnlyHtml = renderToStaticMarkup(
      createElement(PartnerOffersSettingsView, {
        products: [{ ...base, remittanceDeductions: false, lenderPayments: 'MPESA' }],
        isOwner: true,
        orgKind: 'AGENCY',
        busy: false,
        onToggle: () => {},
      }),
    );
    expect(mpesaOnlyHtml).toContain('Pay lenders automatically by M-Pesa');
  });

  it('renders DUE (paybill vs bank-only, failed reason), SENDING, UNCERTAIN (Confirm payment), and PAID rows', () => {
    const baseRow = {
      id: 'lp-1',
      amountMinor: 50_000_00,
      lenderName: 'KodiAdvance Kenya',
      partnerReference: 'KA-99',
      payTo: {
        paybillShortcode: '522522',
        paybillAccount: 'KODIADV',
        bankName: 'Equity',
        bankAccountNumber: '0123456',
        bankAccountName: 'KodiAdvance Ltd',
      },
      landlord: { id: 'l1', code: 'L0001', name: 'Wanjiru Holdings Ltd' },
      remittance: { id: 'rem-1', number: 'REM-2027-000001', period: '2027-01' },
      method: null,
      reference: null,
      paidAt: null,
      createdAt: '2027-01-06T00:00:00.000Z',
    };

    // DUE with paybill + previous FAILED payout
    const dueFailedHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, {
        rows: [
          {
            ...baseRow,
            status: 'DUE',
            payout: {
              id: 'p1',
              state: 'FAILED',
              paybill: '522522',
              accountReference: 'KODIADV',
              receipt: null,
              resultDesc: 'Insufficient balance',
              resolvedNote: null,
              createdAt: '2027-01-06T00:01:00.000Z',
              completedAt: '2027-01-06T00:02:00.000Z',
            },
          },
        ],
        canPay: true,
        onRecordPayment: () => {},
        onSendMpesa: () => {},
        onResolvePayout: () => {},
      }),
    );
    expect(dueFailedHtml).toContain('Due');
    expect(dueFailedHtml).toContain('Failed: Insufficient balance');
    expect(dueFailedHtml).toContain('Send by M-Pesa');
    expect(dueFailedHtml).toContain('Record payment');

    // DUE bank-only lender: no "Send by M-Pesa" button
    const bankOnlyHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, {
        rows: [
          {
            ...baseRow,
            id: 'lp-bank',
            status: 'DUE',
            payTo: {
              ...baseRow.payTo,
              paybillShortcode: null,
              paybillAccount: null,
            },
            payout: null,
          },
        ],
        canPay: true,
        onRecordPayment: () => {},
        onSendMpesa: () => {},
        onResolvePayout: () => {},
      }),
    );
    expect(bankOnlyHtml).not.toContain('Send by M-Pesa');
    expect(bankOnlyHtml).toContain('Record payment');

    // SENDING (PENDING): no action buttons
    const sendingHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, {
        rows: [
          {
            ...baseRow,
            id: 'lp-sending',
            status: 'SENDING',
            payout: {
              id: 'p2',
              state: 'PENDING',
              paybill: '522522',
              accountReference: 'KODIADV',
              receipt: null,
              resultDesc: null,
              resolvedNote: null,
              createdAt: '2027-01-06T00:01:00.000Z',
              completedAt: null,
            },
          },
        ],
        canPay: true,
        onRecordPayment: () => {},
        onSendMpesa: () => {},
        onResolvePayout: () => {},
      }),
    );
    expect(sendingHtml).toContain('Sending…');
    expect(sendingHtml).not.toContain('Send by M-Pesa');
    expect(sendingHtml).not.toContain('Record payment');
    expect(sendingHtml).not.toContain('Confirm payment');

    // SENDING + UNCERTAIN: shows Unconfirmed, reason, and Confirm payment
    const uncertainHtml = renderToStaticMarkup(
      createElement(LenderPaymentsListView, {
        rows: [
          {
            ...baseRow,
            id: 'lp-uncertain',
            status: 'SENDING',
            payout: {
              id: 'p3',
              state: 'UNCERTAIN',
              paybill: '522522',
              accountReference: 'KODIADV',
              receipt: null,
              resultDesc: 'No answer from M-Pesa. Check the B2C statement.',
              resolvedNote: null,
              createdAt: '2027-01-06T00:01:00.000Z',
              completedAt: null,
            },
          },
        ],
        canPay: true,
        onRecordPayment: () => {},
        onSendMpesa: () => {},
        onResolvePayout: () => {},
      }),
    );
    expect(uncertainHtml).toContain('Unconfirmed');
    expect(uncertainHtml).toContain('No answer from M-Pesa');
    expect(uncertainHtml).toContain('Confirm payment');
    expect(uncertainHtml).not.toContain('Record payment');
  });
});

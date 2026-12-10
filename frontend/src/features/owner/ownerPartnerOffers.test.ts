import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LandlordFinancingLine } from '../landlords/LandlordDetailPage';
import { PartnerOffersSettingsView } from '../settings/PartnerOffersSection';
import {
  LandlordConsentsCard,
  LandlordFinancingConsentContent,
  LandlordFinancingOfferCard,
  LandlordFinancingRequestCard,
  LandlordReferralStatusCard,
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
});

import {
  buildRentAdvanceReferralData,
  checkPartnerEnableRequirements,
  checkStatusTransition,
  isRentAdvanceEligible,
} from './partners.rules.js';

describe('partners.rules', () => {
  // 1. Eligibility: each condition in §5, alone, hides the offer
  it('1. eligibility: each condition alone hides the offer', () => {
    const base = {
      orgProductEnabled: true,
      partnerEnabled: true,
      invoiceStatus: 'ISSUED',
      balanceMinor: 20_000_00n,
      minAmount: 5_000_00n,
      maxAmount: 100_000_00n,
      tenancyStatus: 'ACTIVE',
      hasOpenReferral: false,
    };

    expect(isRentAdvanceEligible(base)).toBe(true);
    expect(isRentAdvanceEligible({ ...base, orgProductEnabled: false })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, partnerEnabled: false })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, invoiceStatus: 'PAID' })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, invoiceStatus: 'VOID' })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, balanceMinor: 0n })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, balanceMinor: 4_999_99n })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, balanceMinor: 100_000_01n })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, tenancyStatus: 'ENDED' })).toBe(false);
    expect(isRentAdvanceEligible({ ...base, hasOpenReferral: true })).toBe(false);
  });

  // 2. Referral payload has only §5 fields and never an ID number
  it('2. referral payload has exactly the §5 fields and never an ID number', () => {
    const data = buildRentAdvanceReferralData({
      firstName: 'Amina',
      lastName: 'Ochieng',
      phone: '+254712345678',
      email: 'amina@example.test',
      organizationName: 'Kilimani Homes',
      county: 'Nairobi',
      amountDueMinor: 35_000_00n,
      dueDate: '2026-12-05',
      monthlyRentMinor: 35_000_00n,
      figures: {
        invoices: 12,
        billed: 420_000_00n,
        paid: 385_000_00n,
        onTime: 10,
        late: 1,
        unpaid: 1,
      },
    });

    expect(Object.keys(data).sort()).toEqual([
      'amountDueMinor',
      'county',
      'dueDate',
      'email',
      'fullName',
      'monthlyRentMinor',
      'organizationName',
      'paymentHistory12m',
      'phone',
    ]);
    expect(data).toEqual({
      fullName: 'Amina Ochieng',
      phone: '+254712345678',
      email: 'amina@example.test',
      organizationName: 'Kilimani Homes',
      county: 'Nairobi',
      amountDueMinor: 35_000_00,
      dueDate: '2026-12-05',
      monthlyRentMinor: 35_000_00,
      paymentHistory12m: {
        invoices: 12,
        paidOnTime: 10,
        paidLate: 1,
        unpaid: 1,
      },
    });
    expect(JSON.stringify(data)).not.toContain('idNumber');
  });

  // 3. Status transitions: every allowed move and every refused one
  it('3. status changes: allows valid moves (including API PENDING) and refuses invalid or withdrawn', () => {
    // From SENT
    expect(checkStatusTransition('SENT', 'APPROVED', { allowFromPending: false })).toEqual({
      kind: 'ok',
    });
    expect(checkStatusTransition('SENT', 'DECLINED', { allowFromPending: false })).toEqual({
      kind: 'ok',
    });
    expect(checkStatusTransition('SENT', 'EXPIRED', { allowFromPending: false })).toEqual({
      kind: 'ok',
    });

    // From PENDING: allowed for API partners (deciding before 2xx recorded), refused for MANUAL
    expect(checkStatusTransition('PENDING', 'APPROVED', { allowFromPending: true })).toEqual({
      kind: 'ok',
    });
    expect(checkStatusTransition('PENDING', 'DECLINED', { allowFromPending: true })).toEqual({
      kind: 'ok',
    });
    expect(checkStatusTransition('PENDING', 'APPROVED', { allowFromPending: false }).kind).toBe(
      'invalid',
    );

    // From APPROVED -> EXPIRED allowed, APPROVED -> DECLINED refused
    expect(checkStatusTransition('APPROVED', 'EXPIRED', { allowFromPending: true })).toEqual({
      kind: 'ok',
    });
    expect(checkStatusTransition('APPROVED', 'DECLINED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );

    // Idempotent repeat -> noop
    expect(checkStatusTransition('APPROVED', 'APPROVED', { allowFromPending: true })).toEqual({
      kind: 'noop',
    });
    expect(checkStatusTransition('DECLINED', 'DECLINED', { allowFromPending: true })).toEqual({
      kind: 'noop',
    });
    expect(checkStatusTransition('EXPIRED', 'EXPIRED', { allowFromPending: true })).toEqual({
      kind: 'noop',
    });

    // From WITHDRAWN -> withdrawn (409)
    expect(checkStatusTransition('WITHDRAWN', 'APPROVED', { allowFromPending: true })).toEqual({
      kind: 'withdrawn',
    });

    // From DECLINED, EXPIRED, FAILED -> invalid
    expect(checkStatusTransition('DECLINED', 'APPROVED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );
    expect(checkStatusTransition('EXPIRED', 'APPROVED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );
    expect(checkStatusTransition('FAILED', 'APPROVED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );
  });

  // 4. Enabling a partner: each missing requirement in §1 is listed
  it('4. enabling a partner lists every missing requirement in §1', () => {
    const complete = {
      product: 'RENT_ADVANCE' as const,
      connection: 'API' as const,
      licenceAuthority: 'CBK' as const,
      licenceNumber: 'CBK/DCP/2026/001',
      privacyPolicyUrl: 'https://lender.example/privacy',
      lenderName: 'M-Rent Credit Ltd',
      costSummary: '5% facilitation fee',
      repaymentTerms: 'Repay within 30 days',
      minAmount: 5_000_00n,
      maxAmount: 100_000_00n,
      endpointUrl: 'https://lender.example/webhooks/kodihq',
      hasSigningSecret: true,
    };

    expect(checkPartnerEnableRequirements(complete)).toEqual([]);

    const missingAll = checkPartnerEnableRequirements({
      product: 'RENT_ADVANCE',
      connection: 'API',
      licenceAuthority: 'IRA',
      licenceNumber: '',
      privacyPolicyUrl: 'http://not-https.example/privacy',
      lenderName: '  ',
      costSummary: null,
      repaymentTerms: null,
      minAmount: 0n,
      maxAmount: 0n,
      endpointUrl: null,
      hasSigningSecret: false,
    });
    const fields = missingAll.map((i) => i.field);
    expect(fields).toContain('licenceNumber');
    expect(fields).toContain('licenceAuthority');
    expect(fields).toContain('lenderName');
    expect(fields).toContain('costSummary');
    expect(fields).toContain('repaymentTerms');
    expect(fields).toContain('privacyPolicyUrl');
    expect(fields).toContain('minAmount');
    expect(fields).toContain('endpointUrl');
    expect(fields).toContain('signingSecret');

    // MANUAL partner does not need endpointUrl or signingSecret
    expect(
      checkPartnerEnableRequirements({
        ...complete,
        connection: 'MANUAL',
        endpointUrl: null,
        hasSigningSecret: false,
      }),
    ).toEqual([]);
  });
});

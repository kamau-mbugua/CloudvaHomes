import {
  CONTENTS_INSURANCE_CONSENT_VERSION,
  DEPOSIT_FINANCING_CONSENT_VERSION,
  LANDLORD_FINANCING_CONSENT_VERSION,
  LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION,
  RENT_GUARANTEE_CONSENT_VERSION,
  buildContentsInsuranceReferralData,
  buildDepositFinancingReferralData,
  buildLandlordFinancingReferralData,
  buildPayTo,
  buildRentAdvanceReferralData,
  buildRentGuaranteeReferralData,
  checkPartnerEnableRequirements,
  checkPaymentReportStatus,
  checkPolicyReportStatus,
  checkStatusTransition,
  computeCommission,
  computeLoanRepaymentDeduction,
  consentTextForContentsInsurance,
  consentTextForDepositFinancing,
  consentTextForLandlordFinancing,
  consentTextForLandlordFinancingRemittance,
  consentTextForRentGuarantee,
  depositOwedMinor,
  isContentsInsuranceEligible,
  isDepositFinancingEligible,
  isLandlordFinancingEligible,
  isPaymentLinkable,
  isRentAdvanceEligible,
  isRentGuaranteeAvailable,
  isValidCoverRange,
  isValidLandlordFinancingAmount,
  lenderPaymentSendBlocker,
  normalizePolicyNumber,
  policyStatusOf,
  validateRepaymentPlan,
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
      hasPayTo: true,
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
    expect(isRentAdvanceEligible({ ...base, hasPayTo: false })).toBe(false);
  });

  // 2. Referral payload has only §5 fields (+ payTo) and never an ID number
  it('2. referral payload has exactly the §5 fields (+ payTo) and never an ID number', () => {
    const payTo = [{ kind: 'MPESA_PAYBILL' as const, paybill: '522522', account: 'T00001' }];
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
      payTo,
    });

    expect(Object.keys(data).sort()).toEqual([
      'amountDueMinor',
      'county',
      'dueDate',
      'email',
      'fullName',
      'monthlyRentMinor',
      'organizationName',
      'payTo',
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
      payTo,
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

  // -------------------------------------------------------------------------
  // Slice 2 unit tests (1–5)
  // -------------------------------------------------------------------------

  // Slice 2, test 1: payTo builder
  it('slice 2 (1). payTo includes paybill and bank account for the home, never till/cash/cheque or other properties', () => {
    const channels = [
      {
        kind: 'MPESA_PAYBILL' as const,
        name: 'Main Paybill',
        shortcode: '522522',
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: [],
        status: 'ACTIVE',
      },
      {
        kind: 'BANK_ACCOUNT' as const,
        name: 'KCB Rent',
        shortcode: null,
        bankName: 'KCB',
        accountNumber: '1234567890',
        accountName: 'Kilimani Homes Ltd',
        propertyIds: ['prop-1'],
        status: 'ACTIVE',
      },
      {
        kind: 'MPESA_TILL' as const,
        name: 'Shop Till',
        shortcode: '998877',
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: [],
        status: 'ACTIVE',
      },
      {
        kind: 'CASH' as const,
        name: 'Office Cash',
        shortcode: null,
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: [],
        status: 'ACTIVE',
      },
      {
        kind: 'CHEQUE' as const,
        name: 'Cheques',
        shortcode: null,
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: [],
        status: 'ACTIVE',
      },
      {
        kind: 'MPESA_PAYBILL' as const,
        name: 'Other Property Paybill',
        shortcode: '400200',
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: ['prop-other'],
        status: 'ACTIVE',
      },
      {
        kind: 'MPESA_PAYBILL' as const,
        name: 'Inactive Paybill',
        shortcode: '111222',
        bankName: null,
        accountNumber: null,
        accountName: null,
        propertyIds: [],
        status: 'INACTIVE',
      },
    ];

    expect(buildPayTo(channels, 'prop-1', 'T00042')).toEqual([
      { kind: 'MPESA_PAYBILL', paybill: '522522', account: 'T00042' },
      {
        kind: 'BANK_ACCOUNT',
        bankName: 'KCB',
        accountNumber: '1234567890',
        accountName: 'Kilimani Homes Ltd',
        reference: 'T00042',
      },
    ]);
  });

  // Slice 2, test 3: status changes for PAID and payment reports
  it('slice 2 (3). status changes: APPROVED -> PAID allowed; PAID is final; report refused from other statuses', () => {
    const incoming = { amount: 25_000_00n, reference: 'SJR4XK2L9P' };
    const empty = { amount: null, reference: null };

    // APPROVED -> PAID allowed
    expect(checkPaymentReportStatus('APPROVED', empty, incoming)).toEqual({ kind: 'ok' });

    // Idempotent repeat on PAID -> noop; different amount or ref -> already_reported
    expect(
      checkPaymentReportStatus('PAID', { amount: 25_000_00n, reference: 'SJR4XK2L9P' }, incoming),
    ).toEqual({ kind: 'noop' });
    expect(
      checkPaymentReportStatus('PAID', { amount: 25_000_00n, reference: 'OTHERREF1' }, incoming),
    ).toEqual({ kind: 'already_reported' });
    expect(
      checkPaymentReportStatus('PAID', { amount: 20_000_00n, reference: 'SJR4XK2L9P' }, incoming),
    ).toEqual({ kind: 'already_reported' });

    // Refused from any status other than APPROVED
    for (const st of ['PENDING', 'SENT', 'DECLINED', 'EXPIRED', 'FAILED', 'WITHDRAWN'] as const) {
      expect(checkPaymentReportStatus(st, empty, incoming)).toEqual({ kind: 'not_approved' });
    }

    // PAID cannot be moved by any decision
    for (const target of ['APPROVED', 'DECLINED', 'EXPIRED'] as const) {
      expect(checkStatusTransition('PAID', target, { allowFromPending: true }).kind).toBe(
        'invalid',
      );
    }
  });

  // Slice 2, test 4: commission calculation
  it('slice 2 (4). commission: reported value used, revenue share rounds half up, 0 bps gives 0', () => {
    expect(computeCommission(25_000_00n, 150, 40_000n)).toEqual({
      amount: 40_000n,
      source: 'REPORTED',
    });
    expect(computeCommission(25_000_00n, 150, 0n)).toEqual({
      amount: 0n,
      source: 'REPORTED',
    });
    // 10_001 * 5000 / 10_000 = 5000.5 -> rounds half up to 5001
    expect(computeCommission(10_001n, 5_000)).toEqual({
      amount: 5_001n,
      source: 'REVENUE_SHARE',
    });
    // 10_001 * 4999 / 10_000 = 4999.4999 -> rounds down to 4999
    expect(computeCommission(10_001n, 4_999)).toEqual({
      amount: 4_999n,
      source: 'REVENUE_SHARE',
    });
    expect(computeCommission(25_000_00n, 0)).toEqual({
      amount: 0n,
      source: 'REVENUE_SHARE',
    });
  });

  // Slice 2, test 5: payment link rule
  it('slice 2 (5). link rule: each condition in §3 alone stops a payment linking', () => {
    const ref = {
      orgId: 'org-1',
      tenantId: 'ten-1',
      paymentReference: 'SJR4XK2L9P',
      paymentAmount: 25_000_00n,
    };
    const basePayment = {
      orgId: 'org-1',
      tenantId: 'ten-1',
      reference: 'sjr4xk2l9p',
      amount: 25_000_00n,
      reversesId: null,
      isReversed: false,
      linkedReferralId: null,
    };

    expect(isPaymentLinkable(ref, basePayment)).toBe(true);
    expect(isPaymentLinkable(ref, { ...basePayment, orgId: 'org-2' })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, tenantId: 'ten-2' })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, reference: 'OTHERREF99' })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, reference: null })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, amount: 24_999_00n })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, reversesId: 'pay-orig' })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, isReversed: true })).toBe(false);
    expect(isPaymentLinkable(ref, { ...basePayment, linkedReferralId: 'ref-other' })).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Slice 3 unit tests (1–5)
  // -------------------------------------------------------------------------

  // Slice 3, test 1: deposit amount
  it('slice 3 (1). depositOwedMinor handles nothing paid, part paid, paid beyond deposit, and credit note below deposit owed', () => {
    // Nothing paid: whole deposit
    expect(depositOwedMinor(50_000_00n, 0n, 75_000_00n)).toBe(50_000_00n);
    // Part paid: the rest
    expect(depositOwedMinor(50_000_00n, 20_000_00n, 55_000_00n)).toBe(30_000_00n);
    // Paid beyond the deposit: 0
    expect(depositOwedMinor(50_000_00n, 55_000_00n, 20_000_00n)).toBe(0n);
    // Credit note leaving invoice balance below deposit owed: capped at balance
    expect(depositOwedMinor(50_000_00n, 10_000_00n, 15_000_00n)).toBe(15_000_00n);
    // No refundable lines: 0
    expect(depositOwedMinor(0n, 0n, 25_000_00n)).toBe(0n);
  });

  // Slice 3, test 2: deposit-financing eligibility (each condition alone + window edge)
  it('slice 3 (2). isDepositFinancingEligible: each condition alone hides offer; day 30 and future start eligible, day 31 not', () => {
    const base = {
      orgProductEnabled: true,
      partnerEnabled: true,
      invoiceKind: 'MOVE_IN',
      invoiceStatus: 'ISSUED',
      depositOwedMinor: 50_000_00n,
      minAmount: 10_000_00n,
      maxAmount: 200_000_00n,
      isFirstOpenInvoice: true,
      tenancyStatus: 'ACTIVE',
      tenancyStartDate: '2026-12-01',
      today: '2026-12-10',
      hasOpenReferral: false,
      hasPayTo: true,
    };

    expect(isDepositFinancingEligible(base)).toBe(true);
    // Window edges (Plan review change 5): day 30 eligible, day 31 not, future start eligible
    expect(isDepositFinancingEligible({ ...base, today: '2026-12-31' })).toBe(true);
    expect(isDepositFinancingEligible({ ...base, today: '2027-01-01' })).toBe(false);
    expect(
      isDepositFinancingEligible({ ...base, tenancyStartDate: '2027-01-15', today: '2026-12-10' }),
    ).toBe(true);

    // Each condition alone hides the offer
    expect(isDepositFinancingEligible({ ...base, orgProductEnabled: false })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, partnerEnabled: false })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, invoiceKind: 'MONTHLY' })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, invoiceStatus: 'PAID' })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, invoiceStatus: 'VOID' })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, depositOwedMinor: 0n })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, depositOwedMinor: 9_999_99n })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, depositOwedMinor: 200_000_01n })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, isFirstOpenInvoice: false })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, tenancyStatus: 'NOTICE' })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, tenancyStatus: 'ENDED' })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, hasOpenReferral: true })).toBe(false);
    expect(isDepositFinancingEligible({ ...base, hasPayTo: false })).toBe(false);
  });

  // Slice 3, test 3: CBK licence required for DEPOSIT_FINANCING
  it('slice 3 (3). deposit-financing partner cannot be enabled without a CBK licence', () => {
    const issues = checkPartnerEnableRequirements({
      product: 'DEPOSIT_FINANCING',
      connection: 'MANUAL',
      licenceAuthority: 'IRA',
      licenceNumber: 'IRA/001',
      privacyPolicyUrl: 'https://lender.example/privacy',
      lenderName: 'DepositLend Ltd',
      costSummary: '6% fee',
      repaymentTerms: '6 monthly instalments',
      minAmount: 10_000_00n,
      maxAmount: 200_000_00n,
      endpointUrl: null,
      hasSigningSecret: false,
    });
    expect(issues.map((i) => i.field)).toContain('licenceAuthority');
  });

  // Slice 3, test 4: DepositFinancingReferralData has exact §3 keys, no idNumber, no paymentHistory12m
  it('slice 3 (4). deposit financing payload has exact §3 keys and never an ID number', () => {
    const payTo = [{ kind: 'MPESA_PAYBILL' as const, paybill: '522522', account: 'T00042' }];
    const data = buildDepositFinancingReferralData({
      firstName: 'Amina',
      lastName: 'Ochieng',
      phone: '+254712000001',
      email: 'amina@example.com',
      organizationName: 'Kilimani Estates',
      county: 'Nairobi',
      amountDueMinor: 50_000_00n,
      depositMinor: 50_000_00n,
      dueDate: '2027-01-01',
      moveInDate: '2027-01-01',
      monthlyRentMinor: 25_000_00n,
      leaseEndDate: '2027-12-31',
      payTo,
    });

    expect(Object.keys(data).sort()).toEqual([
      'amountDueMinor',
      'county',
      'depositMinor',
      'dueDate',
      'email',
      'fullName',
      'leaseEndDate',
      'monthlyRentMinor',
      'moveInDate',
      'organizationName',
      'payTo',
      'phone',
    ]);
    expect(JSON.stringify(data)).not.toContain('idNumber');
    expect(JSON.stringify(data)).not.toContain('paymentHistory');
  });

  // Slice 3, test 5: consent text names lender & every shared field, version is V1
  it('slice 3 (5). deposit financing consent text names lender and shared fields; version is V1', () => {
    expect(DEPOSIT_FINANCING_CONSENT_VERSION).toBe('DEPOSIT_FINANCING_CONSENT_V1');
    const text = consentTextForDepositFinancing('DepositLend Ltd');
    expect(text).toContain('DepositLend Ltd');
    expect(text).toContain('deposit amount and its due date');
    expect(text).toContain('move-in date');
    expect(text).toContain('monthly rent and lease end date');
    expect(text).toContain('paybill or bank account and my account number');
    expect(text).toContain("KodiHQ doesn't lend money");
  });

  // Slice 4, test 1: Enabling a partner (IRA licence, no amount range; loans still need CBK + range)
  it('slice 4 (1). enabling a contents insurance partner requires IRA licence and no amount range; loan partners still require CBK and amount range', () => {
    const baseInsurance = {
      product: 'CONTENTS_INSURANCE' as const,
      connection: 'MANUAL' as const,
      licenceAuthority: 'IRA' as const,
      licenceNumber: 'IRA/001/2026',
      privacyPolicyUrl: 'https://insurer.example/privacy',
      lenderName: 'BimaSure Kenya',
      costSummary: 'From KES 1,200/year',
      repaymentTerms: 'Fire, theft, water damage',
      minAmount: 0n,
      maxAmount: 0n,
      endpointUrl: null,
      hasSigningSecret: false,
    };

    // Valid IRA insurance partner with 0/0 amount range succeeds
    expect(checkPartnerEnableRequirements(baseInsurance)).toEqual([]);

    // CBK licence refused for insurance
    const badAuthority = checkPartnerEnableRequirements({
      ...baseInsurance,
      licenceAuthority: 'CBK',
    });
    expect(badAuthority.map((i) => i.field)).toContain('licenceAuthority');

    // Missing licence number refused
    const noLicence = checkPartnerEnableRequirements({
      ...baseInsurance,
      licenceNumber: null,
    });
    expect(noLicence.map((i) => i.field)).toContain('licenceNumber');

    // Loan partner still requires CBK licence and amount range
    const loanIssues = checkPartnerEnableRequirements({
      ...baseInsurance,
      product: 'RENT_ADVANCE',
      licenceAuthority: 'IRA',
      minAmount: 0n,
      maxAmount: 0n,
    });
    expect(loanIssues.map((i) => i.field)).toContain('licenceAuthority');
    expect(loanIssues.map((i) => i.field)).toContain('minAmount');

    const loanRangeIssues = checkPartnerEnableRequirements({
      ...baseInsurance,
      product: 'RENT_ADVANCE',
      licenceAuthority: 'CBK',
      minAmount: 50_000_00n,
      maxAmount: 10_000_00n,
    });
    expect(loanRangeIssues.map((i) => i.field)).toContain('minAmount');
  });

  // Slice 4, test 2: Eligibility for contents insurance (§3 + Plan review change 2)
  it('slice 4 (2). isContentsInsuranceEligible: each condition alone hides offer, including policy covering today+30d (even with consent withdrawn)', () => {
    const base = {
      orgProductEnabled: true,
      partnerEnabled: true,
      tenancyStatus: 'ACTIVE',
      tenancyKind: 'OCCUPANCY',
      hasOpenReferral: false,
      policies: [] as { coverEnd: string; cancelledOn: string | null }[],
      today: '2026-12-10',
    };

    expect(isContentsInsuranceEligible(base)).toBe(true);
    expect(isContentsInsuranceEligible({ ...base, orgProductEnabled: false })).toBe(false);
    expect(isContentsInsuranceEligible({ ...base, partnerEnabled: false })).toBe(false);
    expect(isContentsInsuranceEligible({ ...base, tenancyStatus: 'NOTICE' })).toBe(false);
    expect(isContentsInsuranceEligible({ ...base, tenancyStatus: 'ENDED' })).toBe(false);
    expect(isContentsInsuranceEligible({ ...base, tenancyKind: 'BOOKING' })).toBe(false);
    expect(isContentsInsuranceEligible({ ...base, hasOpenReferral: true })).toBe(false);

    // Policy covering today + 30 days (2027-01-09) hides offer
    expect(
      isContentsInsuranceEligible({
        ...base,
        policies: [{ coverEnd: '2027-01-09', cancelledOn: null }],
      }),
    ).toBe(false);

    // Policy ending in 29 days (2027-01-08) allows renewal offer
    expect(
      isContentsInsuranceEligible({
        ...base,
        policies: [{ coverEnd: '2027-01-08', cancelledOn: null }],
      }),
    ).toBe(true);

    // Cancelled policy does not hide offer
    expect(
      isContentsInsuranceEligible({
        ...base,
        policies: [{ coverEnd: '2027-12-09', cancelledOn: '2026-12-10' }],
      }),
    ).toBe(true);

    // Plan review change 2: a non-cancelled policy whose consent was withdrawn still counts
    // (eligibility ignores consent.withdrawnAt; any non-cancelled policy in policies hides the offer)
    const withdrawnConsentPolicy = {
      coverEnd: '2027-12-09',
      cancelledOn: null,
      consentWithdrawnAt: '2026-12-10T10:00:00Z',
    };
    expect(
      isContentsInsuranceEligible({
        ...base,
        policies: [withdrawnConsentPolicy],
      }),
    ).toBe(false);
  });

  // Slice 4, test 3: Contents insurance payload has exact §4 keys, no ID number
  it('slice 4 (3). contents insurance payload has exact §4 keys and never an ID number', () => {
    const data = buildContentsInsuranceReferralData({
      firstName: 'Amina',
      lastName: 'Ochieng',
      phone: '+254712000001',
      email: 'amina@example.com',
      organizationName: 'Kilimani Estates',
      propertyName: 'Acacia Court',
      location: 'Kilimani',
      county: 'Nairobi',
      unitNumber: 'A1',
      monthlyRentMinor: 35_000_00n,
      tenancyStartDate: '2026-06-01',
    });

    expect(Object.keys(data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'location',
      'monthlyRentMinor',
      'organizationName',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(JSON.stringify(data)).not.toContain('idNumber');
    expect(JSON.stringify(data)).not.toContain('payTo');
  });

  // Slice 4, test 4: Contents insurance consent text & version
  it('slice 4 (4). contents insurance consent text names insurer, shared fields, landlord visibility; version is V1', () => {
    expect(CONTENTS_INSURANCE_CONSENT_VERSION).toBe('CONTENTS_INSURANCE_CONSENT_V1');
    const text = consentTextForContentsInsurance('BimaSure Kenya');
    expect(text).toContain('BimaSure Kenya');
    expect(text).toContain('name, phone number, email address');
    expect(text).toContain("my home's property name, location, county and unit number");
    expect(text).toContain('my monthly rent and my tenancy start date');
    expect(text).toContain(
      'KodiHQ will show my landlord or agency the insurer, the policy number and the cover dates',
    );
    expect(text).toContain("KodiHQ doesn't sell insurance");
  });

  // Slice 4, test 5: Policy report rules (APPROVED only, ISSUED final, policy number, cover dates, commission)
  it('slice 4 (5). policy report validation: APPROVED only, ISSUED final, policy number format, cover dates, commission bounds', () => {
    const incoming = {
      policyNumber: 'POL-2026/001',
      coverStart: '2026-12-10',
      coverEnd: '2027-12-09',
      premiumMinor: 120_000n,
      sumInsuredMinor: 50_000_000n,
    };

    // Only from APPROVED
    expect(checkPolicyReportStatus('APPROVED', null, incoming)).toEqual({ kind: 'ok' });
    expect(checkPolicyReportStatus('SENT', null, incoming)).toEqual({ kind: 'not_approved' });
    expect(checkPolicyReportStatus('PENDING', null, incoming)).toEqual({ kind: 'not_approved' });
    expect(checkPolicyReportStatus('DECLINED', null, incoming)).toEqual({ kind: 'not_approved' });
    expect(checkPolicyReportStatus('EXPIRED', null, incoming)).toEqual({ kind: 'not_approved' });
    expect(checkPolicyReportStatus('WITHDRAWN', null, incoming)).toEqual({ kind: 'not_approved' });

    // Repeating exact same report on ISSUED is noop; different is already_reported
    expect(checkPolicyReportStatus('ISSUED', incoming, incoming)).toEqual({ kind: 'noop' });
    expect(
      checkPolicyReportStatus('ISSUED', incoming, { ...incoming, policyNumber: 'POL-2026/002' }),
    ).toEqual({ kind: 'already_reported' });

    // ISSUED is final for the status endpoint
    expect(checkStatusTransition('ISSUED', 'APPROVED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );
    expect(checkStatusTransition('ISSUED', 'DECLINED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );
    expect(checkStatusTransition('ISSUED', 'EXPIRED', { allowFromPending: true }).kind).toBe(
      'invalid',
    );

    // Policy number format: 1..60 letters/digits/hyphens/slashes, normalized uppercase
    expect(normalizePolicyNumber('  pol-2026/001 ')).toBe('POL-2026/001');
    expect(normalizePolicyNumber('')).toBeNull();
    expect(normalizePolicyNumber('   ')).toBeNull();
    expect(normalizePolicyNumber('A'.repeat(61))).toBeNull();
    expect(normalizePolicyNumber('POL 2026')).toBeNull();

    // Cover dates: end > start, at most 2 years (731 days)
    expect(isValidCoverRange('2026-12-10', '2027-12-09')).toBe(true);
    expect(isValidCoverRange('2026-12-10', '2028-12-10')).toBe(true);
    expect(isValidCoverRange('2026-12-10', '2026-12-10')).toBe(false);
    expect(isValidCoverRange('2026-12-10', '2026-12-09')).toBe(false);
    expect(isValidCoverRange('2026-12-10', '2028-12-12')).toBe(false);

    // Commission calculation on premium
    expect(computeCommission(120_000n, 1500, null)).toEqual({
      amount: 18_000n,
      source: 'REVENUE_SHARE',
    });
    expect(computeCommission(120_000n, 1500, 0n)).toEqual({
      amount: 0n,
      source: 'REPORTED',
    });
    expect(computeCommission(120_000n, 1500, 120_000n)).toEqual({
      amount: 120_000n,
      source: 'REPORTED',
    });
  });

  it('review: a policy whose cover has ended is EXPIRED, and a repeat report with another premium is refused', () => {
    expect(policyStatusOf({ coverEnd: '2027-01-09', cancelledOn: null }, '2027-01-10')).toBe(
      'EXPIRED',
    );
    expect(policyStatusOf({ coverEnd: '2027-01-10', cancelledOn: null }, '2027-01-10')).toBe(
      'ACTIVE',
    );
    expect(
      policyStatusOf({ coverEnd: '2027-01-09', cancelledOn: '2026-06-01' }, '2027-01-10'),
    ).toBe('CANCELLED');

    const issued = {
      policyNumber: 'POL-1',
      coverStart: '2027-01-01',
      coverEnd: '2027-12-31',
      premiumMinor: 120_000n,
      sumInsuredMinor: null,
    };
    expect(checkPolicyReportStatus('ISSUED', issued, { ...issued }).kind).toBe('noop');
    expect(
      checkPolicyReportStatus('ISSUED', issued, { ...issued, premiumMinor: 130_000n }).kind,
    ).toBe('already_reported');
  });

  // Slice 5, test 1: Requesting rent guarantee (each condition alone + cross-product policy isolation)
  it('slice 5 (1). isRentGuaranteeAvailable: each condition alone hides it; rent-guarantee & contents policies do not block each other', () => {
    const base = {
      orgProductEnabled: true,
      partnerEnabled: true,
      tenancyStatus: 'ACTIVE',
      tenancyKind: 'OCCUPANCY',
      hasOpenRequest: false,
      hasOpenReferral: false,
      policies: [] as {
        product: 'CONTENTS_INSURANCE' | 'RENT_GUARANTEE_INSURANCE';
        coverEnd: string;
        cancelledOn: string | null;
      }[],
      today: '2026-12-10',
    };

    expect(isRentGuaranteeAvailable(base)).toBe(true);
    expect(isRentGuaranteeAvailable({ ...base, orgProductEnabled: false })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, partnerEnabled: false })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, tenancyStatus: 'NOTICE' })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, tenancyStatus: 'ENDED' })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, tenancyKind: 'OWNERSHIP' })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, hasOpenRequest: true })).toBe(false);
    expect(isRentGuaranteeAvailable({ ...base, hasOpenReferral: true })).toBe(false);

    const rgPolicy = {
      product: 'RENT_GUARANTEE_INSURANCE' as const,
      coverEnd: '2027-06-01',
      cancelledOn: null,
    };
    expect(isRentGuaranteeAvailable({ ...base, policies: [rgPolicy] })).toBe(false);
    expect(
      isContentsInsuranceEligible({
        orgProductEnabled: true,
        partnerEnabled: true,
        tenancyStatus: 'ACTIVE',
        tenancyKind: 'OCCUPANCY',
        hasOpenReferral: false,
        policies: [rgPolicy],
        today: '2026-12-10',
      }),
    ).toBe(true);

    const ciPolicy = {
      product: 'CONTENTS_INSURANCE' as const,
      coverEnd: '2027-06-01',
      cancelledOn: null,
    };
    expect(isRentGuaranteeAvailable({ ...base, policies: [ciPolicy] })).toBe(true);
    expect(
      isContentsInsuranceEligible({
        orgProductEnabled: true,
        partnerEnabled: true,
        tenancyStatus: 'ACTIVE',
        tenancyKind: 'OCCUPANCY',
        hasOpenReferral: false,
        policies: [ciPolicy],
        today: '2026-12-10',
      }),
    ).toBe(false);
  });

  // Slice 5, test 2: Rent-guarantee payload has exact §3 keys, no ID number, no staff details
  it('slice 5 (2). rent guarantee payload has exact §3 keys, no ID number and no staff details', () => {
    const data = buildRentGuaranteeReferralData({
      firstName: 'Amina',
      lastName: 'Ochieng',
      phone: '+254712000001',
      email: 'amina@example.com',
      organizationName: 'Kilimani Estates',
      organizationPhone: '+254700000000',
      organizationEmail: 'office@kilimani.example',
      propertyName: 'Kilimani Heights',
      location: 'Argwings Kodhek Rd',
      county: 'Nairobi',
      unitNumber: 'A1',
      monthlyRentMinor: 25_000_00n,
      tenancyStartDate: '2026-01-01',
      leaseEndDate: '2027-12-31',
      figures: {
        invoices: 12,
        billed: 300_000_00n,
        paid: 300_000_00n,
        onTime: 11,
        late: 1,
        unpaid: 0,
      },
    });

    expect(Object.keys(data).sort()).toEqual([
      'county',
      'email',
      'fullName',
      'leaseEndDate',
      'location',
      'monthlyRentMinor',
      'organizationEmail',
      'organizationName',
      'organizationPhone',
      'paymentHistory12m',
      'phone',
      'propertyName',
      'tenancyStartDate',
      'unitNumber',
    ]);
    expect(data.paymentHistory12m).toEqual({
      invoices: 12,
      paidOnTime: 11,
      paidLate: 1,
      unpaid: 0,
    });
    expect(JSON.stringify(data)).not.toContain('idNumber');
    expect(JSON.stringify(data)).not.toContain('requestedBy');
    // Review: the values, not only the keys, are the organisation's business contact.
    expect(data).toMatchObject({
      fullName: 'Amina Ochieng',
      organizationName: 'Kilimani Estates',
      organizationPhone: '+254700000000',
      organizationEmail: 'office@kilimani.example',
      monthlyRentMinor: 25_000_00,
      leaseEndDate: '2027-12-31',
    });
  });

  // Slice 5, test 3: Rent-guarantee consent text & version
  it('slice 5 (3). rent guarantee consent text names org, insurer, shared fields, and org seeing answer; version is V1', () => {
    expect(RENT_GUARANTEE_CONSENT_VERSION).toBe('RENT_GUARANTEE_CONSENT_V1');
    const text = consentTextForRentGuarantee('BimaSure Kenya', 'Kilimani Estates');
    expect(text).toContain('Kilimani Estates');
    expect(text).toContain('BimaSure Kenya');
    expect(text).toContain('name, phone number, email address');
    expect(text).toContain("my home's property name, location, county and unit number");
    expect(text).toContain('my monthly rent, my tenancy start and lease end dates');
    expect(text).toContain('summary of my rent payments over the last 12 months');
    expect(text).toContain('Kilimani Estates will see whether I agree or decline');
    expect(text).toContain("KodiHQ doesn't sell insurance");
  });

  // Slice 5, test 4: Rent-guarantee partner requires IRA licence and no amount range
  it('slice 5 (4). rent guarantee partner requires IRA licence and no amount range', () => {
    const base = {
      product: 'RENT_GUARANTEE_INSURANCE' as const,
      connection: 'MANUAL' as const,
      licenceAuthority: 'IRA' as const,
      licenceNumber: 'IRA/002/2026',
      privacyPolicyUrl: 'https://insurer.example/privacy',
      lenderName: 'RentGuard Kenya',
      costSummary: '4% of annual rent',
      repaymentTerms: 'Covers up to 6 months unpaid rent',
      minAmount: 0n,
      maxAmount: 0n,
      endpointUrl: null,
      hasSigningSecret: false,
    };
    expect(checkPartnerEnableRequirements(base)).toEqual([]);

    const bad = checkPartnerEnableRequirements({ ...base, licenceAuthority: 'CBK' });
    expect(bad.map((i) => i.field)).toContain('licenceAuthority');
  });

  // Slice 6, test 1: Landlord financing eligibility (each condition in §3 alone hides the offer)
  it('slice 6 (1). isLandlordFinancingEligible: each condition in §3 alone hides the offer', () => {
    const base = {
      orgKind: 'AGENCY',
      orgProductEnabled: true,
      partnerEnabled: true,
      landlordStatus: 'ACTIVE',
      hasPortalAccess: true,
      hasPaidRemittance12m: true,
      hasOpenReferral: false,
      hasOpenRequest: false,
      forStaffRequest: false,
    };

    expect(isLandlordFinancingEligible(base)).toBe(true);
    expect(isLandlordFinancingEligible({ ...base, orgKind: 'LANDLORD' })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, orgKind: 'HOST' })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, orgProductEnabled: false })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, partnerEnabled: false })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, landlordStatus: 'INACTIVE' })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, hasPortalAccess: false })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, hasPaidRemittance12m: false })).toBe(false);
    expect(isLandlordFinancingEligible({ ...base, hasOpenReferral: true })).toBe(false);

    // For a landlord browsing offers, an open staff request doesn't hide eligibility
    expect(isLandlordFinancingEligible({ ...base, hasOpenRequest: true })).toBe(true);
    // For a staff request, an existing REQUESTED request hides eligibility
    expect(
      isLandlordFinancingEligible({ ...base, hasOpenRequest: true, forStaffRequest: true }),
    ).toBe(false);

    // Amount check: whole shillings (multiple of 100) within [minAmount, maxAmount]
    expect(isValidLandlordFinancingAmount(500_000_00n, 100_000_00n, 1_000_000_00n)).toBe(true);
    expect(isValidLandlordFinancingAmount(100_000_00n, 100_000_00n, 1_000_000_00n)).toBe(true);
    expect(isValidLandlordFinancingAmount(1_000_000_00n, 100_000_00n, 1_000_000_00n)).toBe(true);
    expect(isValidLandlordFinancingAmount(99_999_00n, 100_000_00n, 1_000_000_00n)).toBe(false);
    expect(isValidLandlordFinancingAmount(1_000_001_00n, 100_000_00n, 1_000_000_00n)).toBe(false);
    expect(isValidLandlordFinancingAmount(500_000_50n, 100_000_00n, 1_000_000_00n)).toBe(false);
  });

  // Slice 6, test 2: Landlord financing payload has exact §5 keys, no PII/staff/payTo, remittances12m filtered & sorted
  it('slice 6 (2). landlord financing payload has exact §5 keys, no ID/KRA/payout/tenant/staff/payTo, remittances12m newest first', () => {
    const data = buildLandlordFinancingReferralData({
      name: 'Wanjiru Holdings Ltd',
      landlordKind: 'COMPANY',
      phone: '+254712000002',
      email: 'accounts@wanjiru.example',
      agencyName: 'Kilimani Estates',
      agencyPhone: '+254700000000',
      agencyEmail: 'office@kilimani.example',
      requestedAmountMinor: 500_000_00n,
      managedSince: '2025-03-01',
      properties: 2,
      units: 18,
      occupiedUnits: 16,
      remittances: [
        { period: '2026-10', direction: 'TO_LANDLORD', status: 'PAID', net: 395_000_00n },
        { period: '2026-11', direction: 'TO_LANDLORD', status: 'PAID', net: 410_000_00n },
        // Excluded: draft, wrong direction, outside window
        { period: '2026-12', direction: 'TO_LANDLORD', status: 'DRAFT', net: 420_000_00n },
        { period: '2026-09', direction: 'FROM_LANDLORD', status: 'PAID', net: 50_000_00n },
        { period: '2024-01', direction: 'TO_LANDLORD', status: 'PAID', net: 300_000_00n },
      ],
      windowPeriods: [
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
        '2026-12',
      ],
    });

    expect(Object.keys(data).sort()).toEqual([
      'agencyEmail',
      'agencyName',
      'agencyPhone',
      'email',
      'fullName',
      'landlordKind',
      'managedSince',
      'occupiedUnits',
      'phone',
      'properties',
      'remittances12m',
      'repayment',
      'requestedAmountMinor',
      'units',
    ]);
    expect(data.remittances12m).toEqual([
      { period: '2026-11', netMinor: 410_000_00 },
      { period: '2026-10', netMinor: 395_000_00 },
    ]);
    const serialized = JSON.stringify(data);
    expect(serialized).not.toContain('idNumber');
    expect(serialized).not.toContain('kraPin');
    expect(serialized).not.toContain('payout');
    expect(serialized).not.toContain('payTo');
    expect(serialized).not.toContain('tenant');
    expect(serialized).not.toContain('requestedBy');
  });

  // Slice 6, test 3: Consent text & version
  it('slice 6 (3). landlord financing consent text names agency, lender and every shared field; version is V1', () => {
    expect(LANDLORD_FINANCING_CONSENT_VERSION).toBe('LANDLORD_FINANCING_CONSENT_V1');
    const text = consentTextForLandlordFinancing('KodiAdvance Kenya', 'Kilimani Estates');
    expect(text).toContain('Kilimani Estates');
    expect(text).toContain('KodiAdvance Kenya');
    expect(text).toContain('name, phone number, email address');
    expect(text).toContain("whether I'm an individual or a company");
    expect(text).toContain("the amount I'm asking for");
    expect(text).toContain('when Kilimani Estates started managing my properties');
    expect(text).toContain('how many properties and units Kilimani Estates manages for me');
    expect(text).toContain('how many are let');
    expect(text).toContain(
      'net amount of each rent remittance Kilimani Estates paid me over the last 12 months',
    );
    expect(text).toContain("KodiHQ doesn't lend money");
  });

  // Slice 6, test 4: Landlord financing partner requires CBK licence and amount range
  it('slice 6 (4). landlord financing partner requires CBK licence and amount range', () => {
    const base = {
      product: 'LANDLORD_FINANCING' as const,
      connection: 'MANUAL' as const,
      licenceAuthority: 'CBK' as const,
      licenceNumber: 'CBK/DCP/009',
      privacyPolicyUrl: 'https://lender.example/privacy',
      lenderName: 'KodiAdvance Kenya',
      costSummary: '3% per month',
      repaymentTerms: 'Repay over 3 to 6 months',
      minAmount: 100_000_00n,
      maxAmount: 2_000_000_00n,
      endpointUrl: null,
      hasSigningSecret: false,
    };
    expect(checkPartnerEnableRequirements(base)).toEqual([]);

    const badLicence = checkPartnerEnableRequirements({ ...base, licenceAuthority: 'IRA' });
    expect(badLicence.map((i) => i.field)).toContain('licenceAuthority');

    const badRange = checkPartnerEnableRequirements({ ...base, minAmount: 0n, maxAmount: 0n });
    expect(badRange.map((i) => i.field)).toContain('minAmount');
  });

  // Slice 7, test 1: Deduction rules
  it('slice 7 (1). computeLoanRepaymentDeduction: min(instalment, remaining - pending, balance); 0 when <=0, before startPeriod, or inactive', () => {
    const activePlan = {
      status: 'ACTIVE',
      startPeriod: '2027-01',
      installmentMinor: 100_000_00n,
      totalMinor: 250_000_00n,
      collectedMinor: 0n,
    };

    // Normal deduction: instalment < remaining < balance
    const d1 = computeLoanRepaymentDeduction(activePlan, '2027-01', 400_000_00n);
    expect(d1).toBe(100_000_00n);
    expect(400_000_00n - d1 + d1).toBe(400_000_00n);

    // Capped by balance
    const d2 = computeLoanRepaymentDeduction(activePlan, '2027-01', 60_000_00n);
    expect(d2).toBe(60_000_00n);
    expect(60_000_00n - d2 + d2).toBe(60_000_00n);

    // Capped by remaining (total - collected - pending)
    const d3 = computeLoanRepaymentDeduction(
      { ...activePlan, collectedMinor: 100_000_00n },
      '2027-02',
      400_000_00n,
      100_000_00n,
    );
    expect(d3).toBe(50_000_00n);

    // Zero or negative balance -> 0
    expect(computeLoanRepaymentDeduction(activePlan, '2027-01', 0n)).toBe(0n);
    expect(computeLoanRepaymentDeduction(activePlan, '2027-01', -10_000_00n)).toBe(0n);

    // Before startPeriod -> 0
    expect(computeLoanRepaymentDeduction(activePlan, '2026-12', 400_000_00n)).toBe(0n);

    // Non-ACTIVE plan -> 0
    expect(
      computeLoanRepaymentDeduction({ ...activePlan, status: 'STOPPED' }, '2027-01', 400_000_00n),
    ).toBe(0n);
    expect(
      computeLoanRepaymentDeduction({ ...activePlan, status: 'ENDED' }, '2027-01', 400_000_00n),
    ).toBe(0n);
    expect(
      computeLoanRepaymentDeduction({ ...activePlan, status: 'COMPLETED' }, '2027-01', 400_000_00n),
    ).toBe(0n);
  });

  // Slice 7, test 2: Plan validation
  it('slice 7 (2). validateRepaymentPlan: enforces whole shillings, <= total, <= 3x paid, 1-3 months startPeriod, and >= collected+pending', () => {
    const base = {
      installmentMinor: 100_000_00n,
      totalMinor: 550_000_00n,
      startPeriod: '2027-01',
      paidAmountMinor: 500_000_00n,
      paidAtDate: '2026-12-10',
    };
    expect(validateRepaymentPlan(base)).toEqual([]);
    expect(validateRepaymentPlan({ ...base, startPeriod: '2027-03' })).toEqual([]);

    // Non-whole shillings
    expect(
      validateRepaymentPlan({ ...base, installmentMinor: 100_000_50n }).map((i) => i.field),
    ).toContain('installment');
    expect(
      validateRepaymentPlan({ ...base, totalMinor: 550_000_50n }).map((i) => i.field),
    ).toContain('total');

    // installment > total
    expect(
      validateRepaymentPlan({ ...base, installmentMinor: 600_000_00n }).map((i) => i.field),
    ).toContain('installment');

    // total > 3x paidAmount
    expect(
      validateRepaymentPlan({ ...base, totalMinor: 1_500_001_00n }).map((i) => i.field),
    ).toContain('total');

    // startPeriod out of [paidMonth+1, paidMonth+3]
    expect(
      validateRepaymentPlan({ ...base, startPeriod: '2026-12' }).map((i) => i.field),
    ).toContain('startPeriod');
    expect(
      validateRepaymentPlan({ ...base, startPeriod: '2027-04' }).map((i) => i.field),
    ).toContain('startPeriod');

    // Replacement cannot go below collected + pending
    expect(
      validateRepaymentPlan({
        ...base,
        totalMinor: 200_000_00n,
        collectedMinor: 150_000_00n,
        pendingMinor: 100_000_00n,
      }).map((i) => i.field),
    ).toContain('total');
  });

  // Slice 7, test 3: Consent texts
  it('slice 7 (3). consent texts: remittance V1 names deductions, agency visibility, and withdrawal sentence per setting; DIRECT keeps V1', () => {
    expect(LANDLORD_FINANCING_CONSENT_VERSION).toBe('LANDLORD_FINANCING_CONSENT_V1');
    expect(LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION).toBe(
      'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1',
    );

    const stopTrue = consentTextForLandlordFinancingRemittance(
      'KodiAdvance Kenya',
      'Kilimani Estates',
      true,
    );
    expect(stopTrue).toContain(
      'Kilimani Estates may take the repayments KodiAdvance Kenya tells KodiHQ about out of my rent remittances',
    );
    expect(stopTrue).toContain(
      'Kilimani Estates will see the amount of each repayment and how much is left.',
    );
    expect(stopTrue).toContain(
      'If I withdraw this consent, the deductions stop from my next remittance and I repay KodiAdvance Kenya directly.',
    );

    const stopFalse = consentTextForLandlordFinancingRemittance(
      'KodiAdvance Kenya',
      'Kilimani Estates',
      false,
    );
    expect(stopFalse).toContain(
      'Withdrawing this consent stops further sharing of my details, but the deductions continue until KodiAdvance Kenya has been repaid.',
    );

    const direct = consentTextForLandlordFinancing('KodiAdvance Kenya', 'Kilimani Estates');
    expect(direct).not.toContain('take the repayments');
  });

  // Phase 23, slice 8 — Unit test 2: lenderPaymentSendBlocker (§2 conditions)
  it('slice 8 (2). lenderPaymentSendBlocker checks each §2 condition with a clear reason', () => {
    const valid = {
      lenderPaymentsMode: 'MPESA' as const,
      paybillShortcode: '522522',
      paybillAccount: 'KODIADV-01',
      amountMinor: 50_000_00n,
      hasPayoutAccount: true,
    };

    expect(lenderPaymentSendBlocker(valid)).toBeNull();

    // Setting off (automatic send only)
    expect(lenderPaymentSendBlocker({ ...valid, lenderPaymentsMode: 'RECORDED' })).toMatchObject({
      code: 'LENDER_PAYMENTS_OFF',
    });

    // Omitting lenderPaymentsMode (manual /send) skips the setting check
    expect(
      lenderPaymentSendBlocker({
        paybillShortcode: '522522',
        paybillAccount: 'KODIADV-01',
        amountMinor: 50_000_00n,
        hasPayoutAccount: true,
      }),
    ).toBeNull();

    // Missing paybill shortcode or account
    expect(lenderPaymentSendBlocker({ ...valid, paybillShortcode: null })).toMatchObject({
      code: 'LENDER_PAYBILL_MISSING',
    });
    expect(lenderPaymentSendBlocker({ ...valid, paybillAccount: '   ' })).toMatchObject({
      code: 'LENDER_PAYBILL_MISSING',
    });

    // Non-whole shillings or non-positive amount
    expect(lenderPaymentSendBlocker({ ...valid, amountMinor: 50_000_50n })).toMatchObject({
      code: 'WHOLE_SHILLINGS',
    });
    expect(lenderPaymentSendBlocker({ ...valid, amountMinor: 0n })).toMatchObject({
      code: 'WHOLE_SHILLINGS',
    });

    // No M-Pesa payout account
    expect(lenderPaymentSendBlocker({ ...valid, hasPayoutAccount: false })).toMatchObject({
      code: 'NO_PAYOUT_ACCOUNT',
    });
  });
});

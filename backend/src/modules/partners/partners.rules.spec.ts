import {
  DEPOSIT_FINANCING_CONSENT_VERSION,
  buildDepositFinancingReferralData,
  buildPayTo,
  buildRentAdvanceReferralData,
  checkPartnerEnableRequirements,
  checkPaymentReportStatus,
  checkStatusTransition,
  computeCommission,
  consentTextForDepositFinancing,
  depositOwedMinor,
  isDepositFinancingEligible,
  isPaymentLinkable,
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
});

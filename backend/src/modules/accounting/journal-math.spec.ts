import { describe, expect, it } from 'vitest';
import { buildEffectiveChart, type OrgChartContext } from './chart.js';
import {
  buildJournal,
  buildTrialBalance,
  isDepositRefundPaidByPayout,
  journalTotals,
  type JournalRecords,
} from './journal-math.js';

const orgCtx: OrgChartContext = {
  channels: [
    { id: 'ch-mapped', label: 'Paybill Mapped', kind: 'MPESA_PAYBILL' },
    { id: 'ch-fallback', label: 'KCB Fallback', kind: 'BANK_ACCOUNT' },
  ],
  chargeNames: ['Water'],
  funds: [
    { id: 'fund-sink', name: 'Roof Sinking', kind: 'SINKING', propertyName: 'Estate A' },
    { id: 'fund-res', name: 'Reserve', kind: 'RESERVE', propertyName: 'Estate A' },
    { id: 'fund-op', name: 'Operating', kind: 'OPERATING', propertyName: 'Estate A' },
  ],
};

const chart = buildEffectiveChart(
  [
    { code: '1011', name: 'Dedicated Paybill', type: 'ASSET' },
    { code: '4110', name: 'Water income', type: 'INCOME' },
    { code: '2610', name: 'Roof Sinking Fund', type: 'LIABILITY' },
  ],
  [
    { key: 'CHANNEL:ch-mapped', code: '1011' },
    { key: 'CHARGE:water', code: '4110' },
    { key: 'FUND:fund-sink', code: '2610' },
  ],
  orgCtx,
);

function emptyRecords(): JournalRecords {
  return {
    invoices: [],
    voidedInvoices: [],
    creditNotes: [],
    payments: [],
    allocations: [],
    deposits: [],
    expenses: [],
    voidedExpenses: [],
    vendorBillsPaid: [],
  };
}

function buildAllCasesRecords(): JournalRecords {
  return {
    invoices: [
      {
        id: 'inv-1',
        number: 'INV-2026-000001',
        issueDate: '2026-11-01',
        propertyId: 'prop-1',
        isLandlordProperty: false,
        lateFeeKeptBy: null,
        tenantName: 'Jane Wanjiru',
        // 50,000 rent + 2,000 water + 1,500 untyped charge + 5,000 move-in + 1,000 late fee
        // - 500 negative adjustment + 50,000 refundable deposit = 109,000
        total: 10_900_000n,
        lines: [
          { kind: 'RENT', amount: 5_000_000n, refundable: false, chargeTypeName: null },
          { kind: 'CHARGE', amount: 200_000n, refundable: false, chargeTypeName: 'Water' },
          { kind: 'CHARGE', amount: 150_000n, refundable: false, chargeTypeName: null },
          { kind: 'MOVE_IN', amount: 500_000n, refundable: false, chargeTypeName: null },
          { kind: 'LATE_FEE', amount: 100_000n, refundable: false, chargeTypeName: null },
          { kind: 'ADJUSTMENT', amount: -50_000n, refundable: false, chargeTypeName: null },
          { kind: 'MOVE_IN', amount: 5_000_000n, refundable: true, chargeTypeName: null },
        ],
      },
      {
        id: 'inv-landlord',
        number: 'INV-2026-000002',
        issueDate: '2026-11-02',
        propertyId: 'prop-ll',
        isLandlordProperty: true,
        lateFeeKeptBy: 'AGENCY',
        tenantName: 'Peter Kamau',
        total: 3_200_000n,
        lines: [
          { kind: 'RENT', amount: 3_000_000n, refundable: false, chargeTypeName: null },
          { kind: 'LATE_FEE', amount: 200_000n, refundable: false, chargeTypeName: null },
        ],
      },
    ],
    voidedInvoices: [
      {
        id: 'inv-void',
        number: 'INV-2026-000003',
        issueDate: '2026-10-01',
        voidedDate: '2026-11-03',
        propertyId: 'prop-1',
        isLandlordProperty: false,
        lateFeeKeptBy: null,
        tenantName: 'Jane Wanjiru',
        total: 1_000_000n,
        lines: [{ kind: 'RENT', amount: 1_000_000n, refundable: false, chargeTypeName: null }],
      },
    ],
    creditNotes: [
      {
        id: 'cn-1',
        number: 'CN-2026-000001',
        date: '2026-11-04',
        amount: 250_000n,
        propertyId: 'prop-1',
        isLandlordProperty: false,
        lateFeeKeptBy: null,
        tenantName: 'Jane Wanjiru',
      },
      {
        id: 'cn-ll',
        number: 'CN-2026-000002',
        date: '2026-11-04',
        amount: 300_000n,
        propertyId: 'prop-ll',
        isLandlordProperty: true,
        lateFeeKeptBy: null,
        tenantName: 'Peter Kamau',
      },
    ],
    payments: [
      // Mapped channel
      {
        id: 'pay-mapped',
        number: 'RCT-2026-000001',
        date: '2026-11-05',
        method: 'MPESA_PAYBILL',
        channelId: 'ch-mapped',
        amount: 5_000_000n,
        tenantName: 'Jane Wanjiru',
      },
      // Fallback channel
      {
        id: 'pay-fallback',
        number: 'RCT-2026-000002',
        date: '2026-11-05',
        method: 'BANK_ACCOUNT',
        channelId: 'ch-fallback',
        amount: 2_000_000n,
        tenantName: 'Jane Wanjiru',
      },
      // No channel
      {
        id: 'pay-no-chan',
        number: 'RCT-2026-000003',
        date: '2026-11-05',
        method: 'CASH',
        channelId: null,
        amount: 500_000n,
        tenantName: 'Jane Wanjiru',
      },
      // Deposit payment
      {
        id: 'pay-dep',
        number: 'RCT-2026-000004',
        date: '2026-11-06',
        method: 'DEPOSIT',
        channelId: null,
        amount: 1_000_000n,
        tenantName: 'Jane Wanjiru',
      },
      // Negative reversal payment
      {
        id: 'pay-rev',
        number: 'RCT-2026-000005',
        date: '2026-11-07',
        method: 'MPESA_PAYBILL',
        channelId: 'ch-mapped',
        amount: -500_000n,
        tenantName: 'Jane Wanjiru',
      },
    ],
    allocations: [
      // Payment later than invoice -> date is paymentDate
      {
        id: 'alloc-1',
        paymentNumber: 'RCT-2026-000001',
        paymentDate: '2026-11-05',
        invoiceNumber: 'INV-2026-000001',
        invoiceIssueDate: '2026-11-01',
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        amount: 5_000_000n,
      },
      // Invoice later than payment -> date is invoiceIssueDate
      {
        id: 'alloc-2',
        paymentNumber: 'RCT-2026-000000',
        paymentDate: '2026-10-31',
        invoiceNumber: 'INV-2026-000001',
        invoiceIssueDate: '2026-11-01',
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        amount: 1_000_000n,
      },
      // Negative reversal allocation
      {
        id: 'alloc-rev',
        paymentNumber: 'RCT-2026-000005',
        paymentDate: '2026-11-07',
        invoiceNumber: 'INV-2026-000001',
        invoiceIssueDate: '2026-11-01',
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        amount: -500_000n,
      },
    ],
    deposits: [
      {
        id: 'dep-open',
        kind: 'OPENING',
        date: '2026-11-01',
        amount: 4_000_000n,
        paidByMpesaPayout: false,
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        reference: 'OPEN-1',
      },
      {
        id: 'dep-ref-payout',
        kind: 'REFUNDED',
        date: '2026-11-10',
        amount: 2_000_000n,
        paidByMpesaPayout: true,
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        reference: 'MPESA-REF-1',
      },
      {
        id: 'dep-ref-hand',
        kind: 'REFUNDED',
        date: '2026-11-11',
        amount: 1_000_000n,
        paidByMpesaPayout: false,
        propertyId: 'prop-1',
        tenantName: 'Jane Wanjiru',
        reference: 'BANK-REF-1',
      },
    ],
    expenses: [
      {
        id: 'exp-cash',
        date: '2026-11-12',
        category: 'REPAIRS',
        name: 'Tap fix',
        payee: 'Fundi Bob',
        amount: 350_000n,
        propertyId: 'prop-1',
        hasVendorBill: false,
        vendorBillNumber: null,
      },
      {
        id: 'exp-vb',
        date: '2026-11-13',
        category: 'SECURITY',
        name: 'Roof repair',
        payee: 'Acme Roofs',
        amount: 1_000_000n,
        propertyId: 'prop-1',
        hasVendorBill: true,
        vendorBillNumber: 'VB-2026-000001',
      },
    ],
    voidedExpenses: [
      {
        id: 'exp-void',
        date: '2026-11-14',
        category: 'CLEANING',
        name: 'Wrong bill',
        payee: null,
        amount: 150_000n,
        propertyId: 'prop-1',
        hasVendorBill: false,
        vendorBillNumber: null,
      },
    ],
    vendorBillsPaid: [
      {
        id: 'vb-mpesa-wht',
        number: 'VB-2026-000001',
        date: '2026-11-15',
        amount: 1_000_000n,
        withholdingAmount: 50_000n,
        paidMethod: 'MPESA',
        propertyId: 'prop-1',
        expenseName: 'Roof repair',
        vendorName: 'Acme Roofs',
      },
      {
        id: 'vb-bank',
        number: 'VB-2026-000002',
        date: '2026-11-15',
        amount: 400_000n,
        withholdingAmount: 0n,
        paidMethod: 'BANK',
        propertyId: 'prop-1',
        expenseName: 'Gate paint',
        vendorName: 'Paint Co',
      },
      {
        id: 'vb-cheque',
        number: 'VB-2026-000003',
        date: '2026-11-15',
        amount: 300_000n,
        withholdingAmount: 0n,
        paidMethod: 'CHEQUE',
        propertyId: 'prop-1',
        expenseName: 'Fence',
        vendorName: 'Fence Co',
      },
      {
        id: 'vb-cash',
        number: 'VB-2026-000004',
        date: '2026-11-15',
        amount: 200_000n,
        withholdingAmount: 10_000n,
        paidMethod: 'CASH',
        propertyId: 'prop-1',
        expenseName: 'Garden',
        vendorName: 'Green Co',
      },
    ],
  };
}

describe('journal-math.ts (unit tests 1 & 2)', () => {
  it('posts invoice lines including negative ADJUSTMENT, mapped/untyped CHARGE, refundable deposit, landlord property, and agency-kept late fee', () => {
    const entries = buildJournal(buildAllCasesRecords(), chart);

    const inv1 = entries.find((e) => e.source.id === 'inv-1')!;
    expect(inv1.lines).toEqual(
      expect.arrayContaining([
        {
          code: '1100',
          name: 'Tenant receivables',
          debit: 10_900_000n,
          credit: 0n,
          propertyId: 'prop-1',
        },
        { code: '4000', name: 'Rent income', debit: 0n, credit: 5_000_000n, propertyId: 'prop-1' },
        { code: '4110', name: 'Water income', debit: 0n, credit: 200_000n, propertyId: 'prop-1' },
        {
          code: '4100',
          name: 'Service charges and utilities',
          debit: 0n,
          credit: 150_000n,
          propertyId: 'prop-1',
        },
        { code: '4200', name: 'Move-in fees', debit: 0n, credit: 500_000n, propertyId: 'prop-1' },
        { code: '4300', name: 'Late fees', debit: 0n, credit: 100_000n, propertyId: 'prop-1' },
        // Negative ADJUSTMENT moves to debit side!
        { code: '4900', name: 'Other income', debit: 50_000n, credit: 0n, propertyId: 'prop-1' },
        {
          code: '2200',
          name: 'Tenant deposits held',
          debit: 0n,
          credit: 5_000_000n,
          propertyId: 'prop-1',
        },
      ]),
    );

    const invLl = entries.find((e) => e.source.id === 'inv-landlord')!;
    expect(invLl.lines).toEqual(
      expect.arrayContaining([
        {
          code: '1100',
          name: 'Tenant receivables',
          debit: 3_200_000n,
          credit: 0n,
          propertyId: 'prop-ll',
        },
        {
          code: '2300',
          name: 'Rent billed for landlords',
          debit: 0n,
          credit: 3_000_000n,
          propertyId: 'prop-ll',
        },
        { code: '4300', name: 'Late fees', debit: 0n, credit: 200_000n, propertyId: 'prop-ll' },
      ]),
    );
  });

  it('posts payments (mapped channel, fallback channel, no channel, DEPOSIT, reversal) with propertyId: null', () => {
    const entries = buildJournal(buildAllCasesRecords(), chart);

    expect(entries.find((e) => e.source.id === 'pay-mapped')!.lines).toEqual([
      { code: '1011', name: 'Dedicated Paybill', debit: 5_000_000n, credit: 0n, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 0n, credit: 5_000_000n, propertyId: null },
    ]);
    expect(entries.find((e) => e.source.id === 'pay-fallback')!.lines).toEqual([
      { code: '1020', name: 'Bank', debit: 2_000_000n, credit: 0n, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 0n, credit: 2_000_000n, propertyId: null },
    ]);
    expect(entries.find((e) => e.source.id === 'pay-no-chan')!.lines).toEqual([
      { code: '1000', name: 'Cash on hand', debit: 500_000n, credit: 0n, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 0n, credit: 500_000n, propertyId: null },
    ]);
    expect(entries.find((e) => e.source.id === 'pay-dep')!.lines).toEqual([
      {
        code: '2200',
        name: 'Tenant deposits held',
        debit: 1_000_000n,
        credit: 0n,
        propertyId: null,
      },
      { code: '2100', name: 'Tenant prepayments', debit: 0n, credit: 1_000_000n, propertyId: null },
    ]);
    // Reversal swaps sides
    expect(entries.find((e) => e.source.id === 'pay-rev')!.lines).toEqual([
      { code: '1011', name: 'Dedicated Paybill', debit: 0n, credit: 500_000n, propertyId: null },
      { code: '2100', name: 'Tenant prepayments', debit: 500_000n, credit: 0n, propertyId: null },
    ]);
  });

  it('uses the later of paymentDate and invoiceIssueDate for allocations (both ways)', () => {
    const entries = buildJournal(buildAllCasesRecords(), chart);
    expect(entries.find((e) => e.source.id === 'alloc-1')!.date).toBe('2026-11-05');
    expect(entries.find((e) => e.source.id === 'alloc-2')!.date).toBe('2026-11-01');
    expect(entries.find((e) => e.source.id === 'alloc-rev')!.lines).toEqual([
      {
        code: '2100',
        name: 'Tenant prepayments',
        debit: 0n,
        credit: 500_000n,
        propertyId: 'prop-1',
      },
      {
        code: '1100',
        name: 'Tenant receivables',
        debit: 500_000n,
        credit: 0n,
        propertyId: 'prop-1',
      },
    ]);
  });

  it('ties REFUNDED deposit to M-Pesa payout only when payoutId is set AND reference matches refundReference', () => {
    expect(
      isDepositRefundPaidByPayout('MPESA-123', {
        payoutId: 'payout-1',
        refundReference: 'MPESA-123',
      }),
    ).toBe(true);
    // References differ -> NOT paid by payout -> goes to MONEY_OUT:BANK
    expect(
      isDepositRefundPaidByPayout('MANUAL-999', {
        payoutId: 'payout-1',
        refundReference: 'MPESA-123',
      }),
    ).toBe(false);
    expect(
      isDepositRefundPaidByPayout(null, {
        payoutId: 'payout-1',
        refundReference: null,
      }),
    ).toBe(false);
    expect(
      isDepositRefundPaidByPayout('BANK-1', {
        payoutId: null,
        refundReference: 'BANK-1',
      }),
    ).toBe(false);

    const mismatchedRecs = emptyRecords();
    mismatchedRecs.deposits.push({
      id: 'dep-mismatch',
      kind: 'REFUNDED',
      date: '2026-11-11',
      amount: 1_000_000n,
      paidByMpesaPayout: isDepositRefundPaidByPayout('MANUAL-999', {
        payoutId: 'payout-1',
        refundReference: 'MPESA-123',
      }),
      propertyId: 'prop-1',
      tenantName: 'Jane Wanjiru',
      reference: 'MANUAL-999',
    });
    const [e] = buildJournal(mismatchedRecs, chart);
    expect(e!.lines).toEqual([
      {
        code: '2200',
        name: 'Tenant deposits held',
        debit: 1_000_000n,
        credit: 0n,
        propertyId: 'prop-1',
      },
      { code: '1020', name: 'Bank', debit: 0n, credit: 1_000_000n, propertyId: 'prop-1' },
    ]);
  });

  it('posts vendor bills paid by each method with and without withholding', () => {
    const entries = buildJournal(buildAllCasesRecords(), chart);
    expect(entries.find((e) => e.source.id === 'vb-mpesa-wht')!.lines).toEqual([
      {
        code: '2000',
        name: 'Accounts payable',
        debit: 1_000_000n,
        credit: 0n,
        propertyId: 'prop-1',
      },
      { code: '1015', name: 'M-Pesa payouts', debit: 0n, credit: 950_000n, propertyId: 'prop-1' },
      {
        code: '2400',
        name: 'Withholding tax payable',
        debit: 0n,
        credit: 50_000n,
        propertyId: 'prop-1',
      },
    ]);
    expect(entries.find((e) => e.source.id === 'vb-bank')!.lines[1]?.code).toBe('1020');
    expect(entries.find((e) => e.source.id === 'vb-cheque')!.lines[1]?.code).toBe('1020');
    expect(entries.find((e) => e.source.id === 'vb-cash')!.lines).toEqual([
      { code: '2000', name: 'Accounts payable', debit: 200_000n, credit: 0n, propertyId: 'prop-1' },
      { code: '1000', name: 'Cash on hand', debit: 0n, credit: 190_000n, propertyId: 'prop-1' },
      {
        code: '2400',
        name: 'Withholding tax payable',
        debit: 0n,
        credit: 10_000n,
        propertyId: 'prop-1',
      },
    ]);
  });

  it('balances every single entry with no negative lines, and trial balance totals match (unit test 2)', () => {
    const entries = buildJournal(buildAllCasesRecords(), chart);
    expect(entries.length).toBe(23);

    for (const entry of entries) {
      let debit = 0n;
      let credit = 0n;
      for (const line of entry.lines) {
        expect(line.debit).toBeGreaterThanOrEqual(0n);
        expect(line.credit).toBeGreaterThanOrEqual(0n);
        expect(line.debit > 0n || line.credit > 0n).toBe(true);
        debit += line.debit;
        credit += line.credit;
      }
      expect(debit).toBe(credit);
    }

    const jTotals = journalTotals(entries);
    expect(jTotals.debit).toBe(jTotals.credit);
    const tb = buildTrialBalance(entries, chart);
    expect(tb.totals).toEqual(jTotals);
  });
});

describe('journal-math.ts (added at review)', () => {
  const accounts = (e: { lines: { code: string; debit: bigint; credit: bigint }[] }) =>
    e.lines.map((l) => `${l.code}:${l.debit}:${l.credit}`);

  it('debits a credit note to 4950, or to 2300 on a landlord property unless the agency kept the late fee', () => {
    const r = emptyRecords();
    const cn = (id: string, isLandlordProperty: boolean, lateFeeKeptBy: 'AGENCY' | null) => ({
      id,
      number: id,
      date: '2026-11-04',
      amount: 1_000n,
      propertyId: 'p',
      isLandlordProperty,
      lateFeeKeptBy,
      tenantName: 'T',
    });
    r.creditNotes = [cn('CN-1', false, null), cn('CN-2', true, null), cn('CN-3', true, 'AGENCY')];
    expect(buildJournal(r, chart).map(accounts)).toEqual([
      ['4950:1000:0', '1100:0:1000'],
      ['2300:1000:0', '1100:0:1000'],
      ['4950:1000:0', '1100:0:1000'],
    ]);
  });

  it('credits a refund paid by M-Pesa payout to 1015, and one paid by hand to 1020', () => {
    const r = emptyRecords();
    const dep = (id: string, paidByMpesaPayout: boolean) => ({
      id,
      kind: 'REFUNDED' as const,
      date: '2026-11-10',
      amount: 5_000n,
      paidByMpesaPayout,
      propertyId: 'p',
      tenantName: 'T',
      reference: id,
    });
    r.deposits = [dep('R1', true), dep('R2', false)];
    expect(buildJournal(r, chart).map(accounts)).toEqual([
      ['2200:5000:0', '1015:0:5000'],
      ['2200:5000:0', '1020:0:5000'],
    ]);
  });

  it('reverses a voided expense against 2000 when it has a vendor bill, else against 1020', () => {
    const r = emptyRecords();
    const exp = (id: string, hasVendorBill: boolean) => ({
      id,
      date: '2026-11-12',
      category: 'REPAIRS' as const,
      name: 'Pump',
      payee: null,
      amount: 7_000n,
      propertyId: 'p',
      hasVendorBill,
      vendorBillNumber: hasVendorBill ? `VB-${id}` : null,
    });
    r.voidedExpenses = [exp('E1', true), exp('E2', false)];
    expect(buildJournal(r, chart).map(accounts)).toEqual([
      ['1020:7000:0', '5000:0:7000'],
      ['2000:7000:0', '5000:0:7000'],
    ]);
  });

  it('drops lines that net to zero, and an entry left with none', () => {
    const r = emptyRecords();
    r.invoices = [
      {
        id: 'inv-zero',
        number: 'INV-ZERO',
        issueDate: '2026-11-01',
        propertyId: 'p',
        isLandlordProperty: false,
        lateFeeKeptBy: null,
        tenantName: 'T',
        total: 0n,
        lines: [
          { kind: 'RENT', amount: 1_000n, refundable: false, chargeTypeName: null },
          { kind: 'RENT', amount: -1_000n, refundable: false, chargeTypeName: null },
        ],
      },
    ];
    expect(buildJournal(r, chart)).toEqual([]);
  });
});

describe('journal-math.ts (phase 24 slice 2: agencies, stays, estate funds)', () => {
  const accounts = (e: { lines: { code: string; debit: bigint; credit: bigint }[] }) =>
    e.lines.map((l) => `${l.code}:${l.debit}:${l.credit}`);

  it('posts every landlord PAYABLE entry kind (both signs), paid-directly pair, DEPOSIT_HELD no-op, and invoice-dated COLLECTION (unit test 1)', () => {
    const r = emptyRecords();
    r.invoices = [
      // holdDeposits = false sends refundable line on landlord property to 2300
      {
        id: 'inv-ll-nohold',
        number: 'INV-LL-1',
        issueDate: '2026-11-01',
        propertyId: 'prop-ll',
        isLandlordProperty: true,
        holdDeposits: false,
        lateFeeKeptBy: null,
        tenantName: 'Tenant A',
        total: 8_000_000n,
        lines: [
          { kind: 'RENT', amount: 5_000_000n, refundable: false, chargeTypeName: null },
          { kind: 'MOVE_IN', amount: 3_000_000n, refundable: true, chargeTypeName: null },
        ],
      },
      // holdDeposits = true keeps refundable line on 2200
      {
        id: 'inv-ll-hold',
        number: 'INV-LL-2',
        issueDate: '2026-11-01',
        propertyId: 'prop-ll2',
        isLandlordProperty: true,
        holdDeposits: true,
        lateFeeKeptBy: null,
        tenantName: 'Tenant B',
        total: 8_000_000n,
        lines: [
          { kind: 'RENT', amount: 5_000_000n, refundable: false, chargeTypeName: null },
          { kind: 'MOVE_IN', amount: 3_000_000n, refundable: true, chargeTypeName: null },
        ],
      },
    ];
    r.landlordEntries = [
      // COLLECTION positive, occurredAt before invoiceIssueDate -> dated invoiceIssueDate
      {
        id: 'le-col-pos',
        kind: 'COLLECTION',
        occurredAt: '2026-10-28',
        invoiceIssueDate: '2026-11-01',
        amount: 5_000_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Rent collected',
        number: 'INV-LL-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // COLLECTION negative (reversal)
      {
        id: 'le-col-neg',
        kind: 'COLLECTION',
        occurredAt: '2026-11-05',
        invoiceIssueDate: '2026-11-01',
        amount: -1_000_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Reversal',
        number: 'INV-LL-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // COMMISSION negative (normal) and positive (reversal)
      {
        id: 'le-comm-neg',
        kind: 'COMMISSION',
        occurredAt: '2026-11-02',
        invoiceIssueDate: null,
        amount: -500_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: '10% commission',
        number: 'INV-LL-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-comm-pos',
        kind: 'COMMISSION',
        occurredAt: '2026-11-05',
        invoiceIssueDate: null,
        amount: 100_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Commission reversal',
        number: 'INV-LL-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // EXPENSE negative (normal) and positive (void)
      {
        id: 'le-exp-neg',
        kind: 'EXPENSE',
        occurredAt: '2026-11-06',
        invoiceIssueDate: null,
        amount: -300_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Plumbing',
        number: null,
        expenseCategory: 'REPAIRS',
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-exp-pos',
        kind: 'EXPENSE',
        occurredAt: '2026-11-07',
        invoiceIssueDate: null,
        amount: 300_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Void plumbing',
        number: null,
        expenseCategory: 'REPAIRS',
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // DEPOSIT_HELD bucket -> posts nothing
      {
        id: 'le-dep-held',
        bucket: 'DEPOSIT_HELD',
        kind: 'DEPOSIT',
        occurredAt: '2026-11-03',
        invoiceIssueDate: null,
        amount: 3_000_000n,
        propertyId: 'prop-ll2',
        landlordName: 'Landlord One',
        memo: 'Deposit held',
        number: null,
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // DEPOSIT (in PAYABLE bucket) positive and negative
      {
        id: 'le-dep-app-pos',
        bucket: 'PAYABLE',
        kind: 'DEPOSIT',
        occurredAt: '2026-11-08',
        invoiceIssueDate: null,
        amount: 2_000_000n,
        propertyId: 'prop-ll2',
        landlordName: 'Landlord One',
        memo: 'Deposit applied to damages',
        number: null,
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-dep-app-neg',
        bucket: 'PAYABLE',
        kind: 'DEPOSIT',
        occurredAt: '2026-11-09',
        invoiceIssueDate: null,
        amount: -500_000n,
        propertyId: 'prop-ll2',
        landlordName: 'Landlord One',
        memo: 'Deposit applied reversal',
        number: null,
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // ADJUSTMENT manual (negative & positive)
      {
        id: 'le-adj-neg',
        kind: 'ADJUSTMENT',
        occurredAt: '2026-11-10',
        invoiceIssueDate: null,
        amount: -250_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Manual deduction',
        number: null,
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-adj-pos',
        kind: 'ADJUSTMENT',
        occurredAt: '2026-11-11',
        invoiceIssueDate: null,
        amount: 150_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Manual credit',
        number: null,
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      // COLLECTION paid directly to landlord (negative & positive reversal) against mapped channel
      {
        id: 'le-direct-neg',
        kind: 'COLLECTION',
        occurredAt: '2026-11-12',
        invoiceIssueDate: null,
        amount: -4_000_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Paid directly to the landlord',
        number: 'RCT-1',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: true,
        paymentMethod: 'MPESA_PAYBILL',
        paymentChannelId: 'ch-mapped',
      },
      {
        id: 'le-direct-pos',
        kind: 'COLLECTION',
        occurredAt: '2026-11-13',
        invoiceIssueDate: null,
        amount: 4_000_000n,
        propertyId: 'prop-ll',
        landlordName: 'Landlord One',
        memo: 'Paid directly to the landlord',
        number: 'RCT-2',
        expenseCategory: null,
        remittanceMethod: null,
        paidDirectlyToLandlord: true,
        paymentMethod: 'BANK_ACCOUNT',
        paymentChannelId: null,
      },
      // REMITTANCE by MPESA, BANK, CHEQUE, and positive reversal
      {
        id: 'le-rem-mpesa',
        kind: 'REMITTANCE',
        occurredAt: '2026-11-15',
        invoiceIssueDate: null,
        amount: -3_000_000n,
        propertyId: null,
        landlordName: 'Landlord One',
        memo: 'Monthly payout',
        number: 'REM-2026-0001',
        expenseCategory: null,
        remittanceMethod: 'MPESA',
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-rem-bank',
        kind: 'REMITTANCE',
        occurredAt: '2026-11-16',
        invoiceIssueDate: null,
        amount: -1_000_000n,
        propertyId: null,
        landlordName: 'Landlord One',
        memo: 'Bank payout',
        number: 'REM-2026-0002',
        expenseCategory: null,
        remittanceMethod: 'BANK',
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
      {
        id: 'le-rem-cheque-rev',
        kind: 'REMITTANCE',
        occurredAt: '2026-11-17',
        invoiceIssueDate: null,
        amount: 500_000n,
        propertyId: null,
        landlordName: 'Landlord One',
        memo: 'Cheque reversal',
        number: 'REM-2026-0003',
        expenseCategory: null,
        remittanceMethod: 'CHEQUE',
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
    ];

    const entries = buildJournal(r, chart);
    const byId = (id: string) => entries.find((e) => e.source.id === id);

    // holdDeposits: false -> both RENT and refundable line go to 2300 (combined into one credit line)
    expect(accounts(byId('inv-ll-nohold')!)).toEqual(['1100:8000000:0', '2300:0:8000000']);
    // holdDeposits: true -> refundable goes to 2200
    expect(accounts(byId('inv-ll-hold')!)).toEqual([
      '1100:8000000:0',
      '2300:0:5000000',
      '2200:0:3000000',
    ]);

    expect(byId('le-col-pos')!.date).toBe('2026-11-01');
    expect(accounts(byId('le-col-pos')!)).toEqual(['2300:5000000:0', '2310:0:5000000']);
    expect(accounts(byId('le-col-neg')!)).toEqual(['2300:0:1000000', '2310:1000000:0']);
    expect(accounts(byId('le-comm-neg')!)).toEqual(['2310:500000:0', '4500:0:500000']);
    expect(accounts(byId('le-comm-pos')!)).toEqual(['2310:0:100000', '4500:100000:0']);
    expect(accounts(byId('le-exp-neg')!)).toEqual(['2310:300000:0', '5000:0:300000']);
    expect(accounts(byId('le-exp-pos')!)).toEqual(['2310:0:300000', '5000:300000:0']);
    expect(byId('le-dep-held')).toBeUndefined();
    expect(accounts(byId('le-dep-app-pos')!)).toEqual(['2200:2000000:0', '2310:0:2000000']);
    expect(accounts(byId('le-dep-app-neg')!)).toEqual(['2200:0:500000', '2310:500000:0']);
    expect(accounts(byId('le-adj-neg')!)).toEqual(['2310:250000:0', '5950:0:250000']);
    expect(accounts(byId('le-adj-pos')!)).toEqual(['2310:0:150000', '5950:150000:0']);
    expect(accounts(byId('le-direct-neg')!)).toEqual(['1011:0:4000000', '2310:4000000:0']);
    expect(accounts(byId('le-direct-pos')!)).toEqual(['1020:4000000:0', '2310:0:4000000']);
    expect(accounts(byId('le-rem-mpesa')!)).toEqual(['2310:3000000:0', '1015:0:3000000']);
    expect(accounts(byId('le-rem-bank')!)).toEqual(['2310:1000000:0', '1020:0:1000000']);
    expect(accounts(byId('le-rem-cheque-rev')!)).toEqual(['2310:0:500000', '1020:500000:0']);

    for (const e of entries) {
      const d = e.lines.reduce((s, l) => s + l.debit, 0n);
      const c = e.lines.reduce((s, l) => s + l.credit, 0n);
      expect(d).toBe(c);
      for (const l of e.lines) {
        expect(l.debit).toBeGreaterThanOrEqual(0n);
        expect(l.credit).toBeGreaterThanOrEqual(0n);
      }
    }
  });

  it('posts stay payments (mapped channel and no channel), stay refunds by each method, and voids (unit test 2)', () => {
    const r = emptyRecords();
    r.stayPayments = [
      {
        id: 'sp-mapped',
        number: 'SPY-1',
        kind: 'PAYMENT',
        date: '2026-11-01',
        method: 'MPESA_PAYBILL',
        channelId: 'ch-mapped',
        amount: 1_500_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-001',
        guestName: 'Amina Ali',
      },
      {
        id: 'sp-cash',
        number: 'SPY-2',
        kind: 'PAYMENT',
        date: '2026-11-02',
        method: 'CASH',
        channelId: null,
        amount: 800_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-002',
        guestName: 'John Doe',
      },
      {
        id: 'sp-ref-mpesa',
        number: 'SPY-3',
        kind: 'REFUND',
        date: '2026-11-03',
        method: 'MPESA_PAYBILL',
        channelId: null,
        amount: 300_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-001',
        guestName: 'Amina Ali',
      },
      {
        id: 'sp-ref-bank',
        number: 'SPY-4',
        kind: 'REFUND',
        date: '2026-11-04',
        method: 'BANK_ACCOUNT',
        channelId: null,
        amount: 200_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-002',
        guestName: 'John Doe',
      },
      {
        id: 'sp-ref-cash',
        number: 'SPY-5',
        kind: 'REFUND',
        date: '2026-11-05',
        method: 'CASH',
        channelId: null,
        amount: 100_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-002',
        guestName: 'John Doe',
      },
    ];
    r.voidedStayPayments = [
      {
        id: 'sp-mapped',
        number: 'SPY-1',
        kind: 'PAYMENT',
        date: '2026-11-06',
        method: 'MPESA_PAYBILL',
        channelId: 'ch-mapped',
        amount: 1_500_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-001',
        guestName: 'Amina Ali',
      },
      {
        id: 'sp-ref-mpesa',
        number: 'SPY-3',
        kind: 'REFUND',
        date: '2026-11-07',
        method: 'MPESA_PAYBILL',
        channelId: null,
        amount: 300_000n,
        propertyId: 'prop-stay',
        bookingCode: 'BK-001',
        guestName: 'Amina Ali',
      },
    ];

    const entries = buildJournal(r, chart);
    const find = (kind: string, id: string) =>
      entries.find((e) => e.source.kind === kind && e.source.id === id)!;

    expect(find('STAY_PAYMENT', 'sp-mapped').memo).toBe('SPY-1 · BK-001 · Amina Ali');
    expect(accounts(find('STAY_PAYMENT', 'sp-mapped'))).toEqual([
      '1011:1500000:0',
      '4600:0:1500000',
    ]);
    expect(find('STAY_PAYMENT', 'sp-mapped').lines[0]?.propertyId).toBe('prop-stay');
    expect(accounts(find('STAY_PAYMENT', 'sp-cash'))).toEqual(['1000:800000:0', '4600:0:800000']);
    expect(accounts(find('STAY_REFUND', 'sp-ref-mpesa'))).toEqual([
      '4600:300000:0',
      '1015:0:300000',
    ]);
    expect(accounts(find('STAY_REFUND', 'sp-ref-bank'))).toEqual([
      '4600:200000:0',
      '1020:0:200000',
    ]);
    expect(accounts(find('STAY_REFUND', 'sp-ref-cash'))).toEqual([
      '4600:100000:0',
      '1000:0:100000',
    ]);
    expect(accounts(find('STAY_PAYMENT_VOID', 'sp-mapped'))).toEqual([
      '4600:1500000:0',
      '1011:0:1500000',
    ]);
    expect(accounts(find('STAY_PAYMENT_VOID', 'sp-ref-mpesa'))).toEqual([
      '1015:300000:0',
      '4600:0:300000',
    ]);

    const tb = buildTrialBalance(entries, chart);
    expect(tb.totals.debit).toBe(tb.totals.credit);
  });

  it('posts estate fund charges, expenses, voids and adjustments for held funds only; OPERATING unchanged (unit test 3)', () => {
    const r = emptyRecords();
    r.invoices = [
      {
        id: 'inv-funds',
        number: 'INV-F-1',
        issueDate: '2026-11-01',
        propertyId: 'prop-est',
        isLandlordProperty: false,
        lateFeeKeptBy: null,
        tenantName: 'Owner 1',
        total: 1_000_000n,
        lines: [
          // SINKING mapped to 2610
          {
            kind: 'CHARGE',
            amount: 500_000n,
            refundable: false,
            chargeTypeName: 'Roof Sinking',
            fundId: 'fund-sink',
            fundKind: 'SINKING',
          },
          // RESERVE unmapped -> falls back to 2600
          {
            kind: 'CHARGE',
            amount: 300_000n,
            refundable: false,
            chargeTypeName: 'Reserve Levy',
            fundId: 'fund-res',
            fundKind: 'RESERVE',
          },
          // OPERATING -> stays regular charge income (4100)
          {
            kind: 'CHARGE',
            amount: 200_000n,
            refundable: false,
            chargeTypeName: 'Estate Ops',
            fundId: 'fund-op',
            fundKind: 'OPERATING',
          },
        ],
      },
    ];
    r.expenses = [
      {
        id: 'exp-sink',
        date: '2026-11-05',
        category: 'REPAIRS',
        name: 'Roof patch',
        payee: 'Roof Co',
        amount: 400_000n,
        propertyId: 'prop-est',
        hasVendorBill: false,
        vendorBillNumber: null,
        fundId: 'fund-sink',
        fundKind: 'SINKING',
      },
      {
        id: 'exp-op',
        date: '2026-11-06',
        category: 'CLEANING',
        name: 'Sweeping',
        payee: null,
        amount: 100_000n,
        propertyId: 'prop-est',
        hasVendorBill: false,
        vendorBillNumber: null,
        fundId: 'fund-op',
        fundKind: 'OPERATING',
      },
    ];
    r.voidedExpenses = [
      {
        id: 'exp-sink-void',
        date: '2026-11-07',
        category: 'REPAIRS',
        name: 'Roof patch dup',
        payee: null,
        amount: 150_000n,
        propertyId: 'prop-est',
        hasVendorBill: true,
        vendorBillNumber: 'VB-1',
        fundId: 'fund-res',
        fundKind: 'RESERVE',
      },
    ];
    r.fundAdjustments = [
      {
        id: 'fadj-pos',
        date: '2026-11-01',
        fundId: 'fund-sink',
        fundName: 'Roof Sinking',
        fundKind: 'SINKING',
        propertyId: 'prop-est',
        amount: 1_000_000n,
        memo: 'Opening balance',
      },
      {
        id: 'fadj-neg',
        date: '2026-11-10',
        fundId: 'fund-res',
        fundName: 'Reserve',
        fundKind: 'RESERVE',
        propertyId: 'prop-est',
        amount: -200_000n,
        memo: 'Correction',
      },
      {
        id: 'fadj-op',
        date: '2026-11-11',
        fundId: 'fund-op',
        fundName: 'Operating',
        fundKind: 'OPERATING',
        propertyId: 'prop-est',
        amount: 500_000n,
        memo: 'Ignored operating adjustment',
      },
    ];

    const entries = buildJournal(r, chart);
    const byId = (id: string) => entries.find((e) => e.source.id === id);

    expect(accounts(byId('inv-funds')!)).toEqual([
      '1100:1000000:0',
      '2610:0:500000',
      '2600:0:300000',
      '4100:0:200000',
    ]);
    expect(accounts(byId('exp-sink')!)).toEqual(['2610:400000:0', '1020:0:400000']);
    expect(accounts(byId('exp-op')!)).toEqual(['5300:100000:0', '1020:0:100000']);
    expect(accounts(byId('exp-sink-void')!)).toEqual(['2000:150000:0', '2600:0:150000']);
    expect(accounts(byId('fadj-pos')!)).toEqual(['3000:1000000:0', '2610:0:1000000']);
    expect(accounts(byId('fadj-neg')!)).toEqual(['3000:0:200000', '2600:200000:0']);
    expect(byId('fadj-op')).toBeUndefined();

    const tb = buildTrialBalance(entries, chart);
    expect(tb.totals.debit).toBe(tb.totals.credit);
  });

  it('posts LOAN_REPAYMENT deduction to Due to lenders (2320) and LENDER_PAYMENT clearing it (Phase 23 slice 7, unit test 4)', () => {
    const r = emptyRecords();
    r.landlordEntries = [
      {
        id: 'le-loan-rep-1',
        kind: 'LOAN_REPAYMENT',
        occurredAt: '2026-11-15',
        invoiceIssueDate: null,
        amount: -10_000_000n,
        propertyId: null,
        landlordName: 'Wanjiru Holdings Ltd',
        memo: 'REM-2026-000001 advance repayment to KodiAdvance Kenya',
        number: 'REM-2026-000001',
        expenseCategory: null,
        remittanceMethod: 'BANK',
        paidDirectlyToLandlord: false,
        paymentMethod: null,
        paymentChannelId: null,
      },
    ];
    r.lenderPayments = [
      {
        id: 'lp-1',
        date: '2026-11-16',
        remittanceNumber: 'REM-2026-000001',
        lenderName: 'KodiAdvance Kenya',
        reference: 'MPESA-LP-01',
        method: 'MPESA',
        amount: 10_000_000n,
      },
    ];

    const entries = buildJournal(r, chart);
    const ded = entries.find((e) => e.source.kind === 'LANDLORD_LOAN_REPAYMENT')!;
    const pay = entries.find((e) => e.source.kind === 'LENDER_PAYMENT')!;

    expect(accounts(ded)).toEqual(['2310:10000000:0', '2320:0:10000000']);
    expect(accounts(pay)).toEqual(['2320:10000000:0', '1015:0:10000000']);

    const tb = buildTrialBalance(entries, chart);
    expect(tb.totals.debit).toBe(tb.totals.credit);
    // 2320 (Due to lenders) nets to 0 after the lender is paid
    const dueRow = tb.rows.find((row) => row.code === '2320')!;
    expect(dueRow.debit).toBe(10_000_000n);
    expect(dueRow.credit).toBe(10_000_000n);
  });
});

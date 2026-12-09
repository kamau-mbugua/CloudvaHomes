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
};

const chart = buildEffectiveChart(
  [
    { code: '1011', name: 'Dedicated Paybill', type: 'ASSET' },
    { code: '4110', name: 'Water income', type: 'INCOME' },
  ],
  [
    { key: 'CHANNEL:ch-mapped', code: '1011' },
    { key: 'CHARGE:water', code: '4110' },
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

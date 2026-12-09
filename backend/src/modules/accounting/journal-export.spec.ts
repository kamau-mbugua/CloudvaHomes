import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors/app-error.js';
import { buildEffectiveChart, type OrgChartContext } from './chart.js';
import {
  buildGenericCsv,
  buildIif,
  buildJournalExport,
  buildPastel,
  buildXlsx,
  journalHash,
  type ExportPropertyInfo,
  type JournalExportInput,
} from './journal-export.js';
import {
  buildJournal,
  buildTrialBalance,
  journalTotals,
  type JournalEntry,
  type JournalRecords,
} from './journal-math.js';

const baseOrgCtx: OrgChartContext = {
  channels: [
    { id: 'ch-mpesa', label: 'Paybill 123456', kind: 'MPESA_PAYBILL' },
    { id: 'ch-bank', label: 'KCB Main', kind: 'BANK_ACCOUNT' },
  ],
  chargeNames: ['Water'],
  funds: [
    { id: 'fund-sink', name: 'Roof Sinking', kind: 'SINKING', propertyName: 'Coral Gardens' },
  ],
};

const baseChart = buildEffectiveChart(
  [
    { code: '1011', name: 'Dedicated Paybill', type: 'ASSET' },
    { code: '4110', name: 'Water income', type: 'INCOME' },
  ],
  [
    { key: 'CHANNEL:ch-mpesa', code: '1011' },
    { key: 'CHARGE:water', code: '4110' },
  ],
  baseOrgCtx,
);

const propsMap = new Map<string, ExportPropertyInfo>([
  ['prop-1', { id: 'prop-1', code: 'CG', name: 'Coral Gardens' }],
  [
    'prop-long',
    {
      id: 'prop-long',
      code: 'LONG',
      name: 'A Very Long Property Name Exceeding Thirty One Chars',
    },
  ],
]);

function makeTwoEntryFixture(): JournalExportInput {
  const entries: JournalEntry[] = [
    {
      date: '2025-03-01',
      source: { kind: 'INVOICE', id: 'inv-1', number: 'INV-2025-000001' },
      memo: 'INV-2025-000001 · Jane Wanjiru',
      lines: [
        {
          code: '1100',
          name: 'Tenant receivables',
          debit: 1_000_000n,
          credit: 0n,
          propertyId: 'prop-1',
        },
        {
          code: '4000',
          name: 'Rent income',
          debit: 0n,
          credit: 1_000_000n,
          propertyId: 'prop-1',
        },
      ],
    },
    {
      date: '2025-03-05',
      source: { kind: 'PAYMENT', id: 'pay-1', number: 'RCT-2025-000001' },
      memo: 'RCT-2025-000001 · Jane Wanjiru',
      lines: [
        {
          code: '1011',
          name: 'Dedicated Paybill',
          debit: 1_000_000n,
          credit: 0n,
          propertyId: null,
        },
        {
          code: '2100',
          name: 'Tenant prepayments',
          debit: 0n,
          credit: 1_000_000n,
          propertyId: null,
        },
      ],
    },
  ];
  return {
    period: '2025-03',
    entries,
    trialBalance: buildTrialBalance(entries, baseChart),
    chart: baseChart,
    propertiesById: propsMap,
  };
}

describe('journal-export.ts (unit tests 1–8)', () => {
  it('1. journalHash is deterministic and changes on amount, memo, account name or entry order', () => {
    const f = makeTwoEntryFixture();
    const h0 = journalHash(f.entries);
    expect(h0).toMatch(/^[a-f0-9]{64}$/);
    expect(journalHash(structuredClone(f.entries))).toBe(h0);

    // Amount change
    const amtChanged = structuredClone(f.entries);
    amtChanged[0]!.lines[0]!.debit = 1_000_001n;
    expect(journalHash(amtChanged)).not.toBe(h0);

    // Memo change
    const memoChanged = structuredClone(f.entries);
    memoChanged[0]!.memo = 'Different memo';
    expect(journalHash(memoChanged)).not.toBe(h0);

    // Account name change
    const nameChanged = structuredClone(f.entries);
    nameChanged[0]!.lines[0]!.name = 'Receivables renamed';
    expect(journalHash(nameChanged)).not.toBe(h0);

    // Entry order change
    const reordered = [f.entries[1]!, f.entries[0]!];
    expect(journalHash(reordered)).not.toBe(h0);
  });

  it('2. Generic CSV produces exact BOM, CRLF, 11 columns, empty opposite side, and no-property line', () => {
    const csv = buildGenericCsv(makeTwoEntryFixture()).toString('utf8');
    const expected =
      '\uFEFF' +
      [
        'Entry,Date,Source,Number,Memo,Account code,Account name,Debit,Credit,Property code,Property name',
        'KH000001,2025-03-01,Invoice,INV-2025-000001,INV-2025-000001 · Jane Wanjiru,1100,Tenant receivables,10000.00,,CG,Coral Gardens',
        'KH000001,2025-03-01,Invoice,INV-2025-000001,INV-2025-000001 · Jane Wanjiru,4000,Rent income,,10000.00,CG,Coral Gardens',
        'KH000002,2025-03-05,Payment,RCT-2025-000001,RCT-2025-000001 · Jane Wanjiru,1011,Dedicated Paybill,10000.00,,,',
        'KH000002,2025-03-05,Payment,RCT-2025-000001,RCT-2025-000001 · Jane Wanjiru,2100,Tenant prepayments,,10000.00,,',
      ].join('\r\n') +
      '\r\n';
    expect(csv).toBe(expected);
  });

  it('3. Pastel builds exact 18-column no-header no-BOM ASCII lines, code padding, truncation, sanitization and formula guard', () => {
    const chart = buildEffectiveChart(
      [
        { code: '1100.000', name: 'Receivables dotted', type: 'ASSET' },
        { code: '4000123', name: 'Seven digit income', type: 'INCOME' },
      ],
      [],
      baseOrgCtx,
    );
    const entries: JournalEntry[] = [
      {
        date: '2025-03-15',
        source: { kind: 'INVOICE', id: 'p-1', number: 'INV-1' },
        // 37+ chars with comma, double quote, accented é
        memo: 'Café, "Deluxe" suite rent 12345678901234567890',
        lines: [
          { code: '1000', name: 'Cash on hand', debit: 500_000n, credit: 0n, propertyId: 'prop-1' },
          {
            code: '1100.000',
            name: 'Receivables dotted',
            debit: 250_000n,
            credit: 0n,
            propertyId: 'prop-1',
          },
          {
            code: '4000123',
            name: 'Seven digit income',
            debit: 0n,
            credit: 750_000n,
            propertyId: 'prop-1',
          },
        ],
      },
      {
        date: '2025-03-16',
        source: { kind: 'EXPENSE', id: 'p-2', number: '=SUM(A1)' },
        memo: 'Formula test',
        lines: [
          { code: '5000', name: 'Repairs', debit: 100_000n, credit: 0n, propertyId: 'prop-1' },
          { code: '1020', name: 'Bank', debit: 0n, credit: 100_000n, propertyId: 'prop-1' },
        ],
      },
    ];
    const buf = buildPastel(
      {
        period: '2025-03',
        entries,
        trialBalance: buildTrialBalance(entries, chart),
        chart,
        propertiesById: propsMap,
      },
      9,
    );
    const text = buf.toString('ascii');
    expect(text.startsWith('\uFEFF')).toBe(false);
    expect(text.endsWith('\r\n')).toBe(true);

    const rows = text.slice(0, -2).split('\r\n');
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.split(',')).toHaveLength(18);
    }

    // "INV-1 - Cafe   Deluxe  suite rent 12" -> exact 36 chars
    const expectedDesc1 = 'INV-1 - Cafe   Deluxe  suite rent 12';
    expect(expectedDesc1).toHaveLength(36);

    expect(rows[0]).toBe(
      `9,15/03/2025,G,1000000,KH000001,${expectedDesc1},5000.00,0,0.00,,,,,,,,,`,
    );
    expect(rows[1]).toBe(
      `9,15/03/2025,G,1100000,KH000001,${expectedDesc1},2500.00,0,0.00,,,,,,,,,`,
    );
    expect(rows[2]).toBe(
      `9,15/03/2025,G,4000123,KH000001,${expectedDesc1},-7500.00,0,0.00,,,,,,,,,`,
    );
    // Entry 2 starts with '=' -> formula guard prepends "'"
    expect(rows[3]).toBe(
      `9,16/03/2025,G,5000000,KH000002,'=SUM(A1) - Formula test,1000.00,0,0.00,,,,,,,,,`,
    );
    expect(rows[4]).toBe(
      `9,16/03/2025,G,1020000,KH000002,'=SUM(A1) - Formula test,-1000.00,0,0.00,,,,,,,,,`,
    );
  });

  it('4. Pastel refusal names every bad code (1100A, 5-digit, 6-digit after dots) and only those', () => {
    const chart = buildEffectiveChart(
      [
        { code: '1100A', name: 'Alpha code', type: 'ASSET' },
        { code: '12345', name: 'Five digit', type: 'ASSET' },
        { code: '123.456', name: 'Six after dots', type: 'INCOME' },
      ],
      [],
      baseOrgCtx,
    );
    const entries: JournalEntry[] = [
      {
        date: '2025-03-01',
        source: { kind: 'INVOICE', id: 'bad-1', number: 'INV-1' },
        memo: 'Bad codes',
        lines: [
          { code: '1100A', name: 'Alpha code', debit: 100_000n, credit: 0n, propertyId: null },
          { code: '12345', name: 'Five digit', debit: 100_000n, credit: 0n, propertyId: null },
          {
            code: '123.456',
            name: 'Six after dots',
            debit: 0n,
            credit: 100_000n,
            propertyId: null,
          },
          { code: '4000', name: 'Rent income', debit: 0n, credit: 100_000n, propertyId: null },
        ],
      },
    ];

    let caught: unknown;
    try {
      buildPastel(
        {
          period: '2025-03',
          entries,
          trialBalance: buildTrialBalance(entries, chart),
          chart,
          propertiesById: propsMap,
        },
        3,
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AppError);
    const err = caught as AppError;
    expect(err.status).toBe(422);
    expect(err.details?.[0]?.field).toBe('format');
    expect(err.details?.[0]?.message).toBe(
      'Sage Pastel needs account codes of 4 or 7 digits. Change these on the Chart tab: 1100A, 123.456, 12345.',
    );
  });

  it('5. IIF emits exact accounts (all types), classes (truncated to 31), TRNS/SPL blocks summing to zero, both date orders, and sanitized memos', () => {
    const entries: JournalEntry[] = [
      {
        date: '2025-03-09',
        source: { kind: 'INVOICE', id: 'i1', number: 'INV-1' },
        memo: 'Tab\there\nNewline "quoted"',
        lines: [
          {
            code: '1100',
            name: 'Tenant receivables',
            debit: 500_000n,
            credit: 0n,
            propertyId: 'prop-1',
          },
          { code: '4000', name: 'Rent income', debit: 0n, credit: 500_000n, propertyId: 'prop-1' },
        ],
      },
      {
        date: '2025-03-10',
        source: { kind: 'PAYMENT', id: 'i2', number: 'RCT-1' },
        memo: 'Payment no prop',
        lines: [
          {
            code: '1011',
            name: 'Dedicated Paybill',
            debit: 200_000n,
            credit: 0n,
            propertyId: null,
          },
          { code: '1000', name: 'Cash on hand', debit: 100_000n, credit: 0n, propertyId: null },
          {
            code: '2100',
            name: 'Tenant prepayments',
            debit: 0n,
            credit: 300_000n,
            propertyId: null,
          },
        ],
      },
      {
        date: '2025-03-11',
        source: { kind: 'DEPOSIT_OPENING', id: 'i3', number: 'OPEN-1' },
        memo: 'Opening equity & expense',
        lines: [
          {
            code: '3000',
            name: 'Opening balances',
            debit: 400_000n,
            credit: 0n,
            propertyId: 'prop-long',
          },
          {
            code: '5000',
            name: 'Repairs and maintenance',
            debit: 100_000n,
            credit: 0n,
            propertyId: 'prop-long',
          },
          {
            code: '2200',
            name: 'Tenant deposits held',
            debit: 0n,
            credit: 500_000n,
            propertyId: 'prop-long',
          },
        ],
      },
    ];

    const input: JournalExportInput = {
      period: '2025-03',
      entries,
      trialBalance: buildTrialBalance(entries, baseChart),
      chart: baseChart,
      propertiesById: propsMap,
    };

    const dmy = buildIif(input, 'DMY').toString('ascii');
    const expectedLongClass = 'LONG A Very Long Property Name ';
    expect(expectedLongClass).toHaveLength(31);

    const expectedDmy =
      [
        '!ACCNT\tNAME\tACCNTTYPE\tACCNUM',
        'ACCNT\tCash on hand\tBANK\t1000',
        'ACCNT\tDedicated Paybill\tBANK\t1011',
        'ACCNT\tTenant receivables\tOCASSET\t1100',
        'ACCNT\tTenant prepayments\tOCLIAB\t2100',
        'ACCNT\tTenant deposits held\tOCLIAB\t2200',
        'ACCNT\tOpening balances\tEQUITY\t3000',
        'ACCNT\tRent income\tINC\t4000',
        'ACCNT\tRepairs and maintenance\tEXP\t5000',
        '!CLASS\tNAME',
        'CLASS\tCG Coral Gardens',
        `CLASS\t${expectedLongClass}`,
        '!TRNS\tTRNSID\tTRNSTYPE\tDATE\tACCNT\tCLASS\tAMOUNT\tDOCNUM\tMEMO',
        '!SPL\tSPLID\tTRNSTYPE\tDATE\tACCNT\tCLASS\tAMOUNT\tDOCNUM\tMEMO',
        '!ENDTRNS',
        'TRNS\t\tGENERAL JOURNAL\t09/03/2025\tTenant receivables\tCG Coral Gardens\t5000.00\tKH000001\tINV-1 - Tab here Newline  quoted ',
        'SPL\t\tGENERAL JOURNAL\t09/03/2025\tRent income\tCG Coral Gardens\t-5000.00\tKH000001\tINV-1 - Tab here Newline  quoted ',
        'ENDTRNS',
        'TRNS\t\tGENERAL JOURNAL\t10/03/2025\tDedicated Paybill\t\t2000.00\tKH000002\tRCT-1 - Payment no prop',
        'SPL\t\tGENERAL JOURNAL\t10/03/2025\tCash on hand\t\t1000.00\tKH000002\tRCT-1 - Payment no prop',
        'SPL\t\tGENERAL JOURNAL\t10/03/2025\tTenant prepayments\t\t-3000.00\tKH000002\tRCT-1 - Payment no prop',
        'ENDTRNS',
        `TRNS\t\tGENERAL JOURNAL\t11/03/2025\tOpening balances\t${expectedLongClass}\t4000.00\tKH000003\tOPEN-1 - Opening equity & expense`,
        `SPL\t\tGENERAL JOURNAL\t11/03/2025\tRepairs and maintenance\t${expectedLongClass}\t1000.00\tKH000003\tOPEN-1 - Opening equity & expense`,
        `SPL\t\tGENERAL JOURNAL\t11/03/2025\tTenant deposits held\t${expectedLongClass}\t-5000.00\tKH000003\tOPEN-1 - Opening equity & expense`,
        'ENDTRNS',
      ].join('\r\n') + '\r\n';

    expect(dmy).toBe(expectedDmy);

    // MDY date order
    const mdy = buildIif(input, 'MDY').toString('ascii');
    expect(mdy).toContain('\t03/09/2025\t');
    expect(mdy).toContain('\t03/10/2025\t');
    expect(mdy).toContain('\t03/11/2025\t');
  });

  it('6. IIF refusals name 32-char name, colon name, and case-insensitive duplicates in one error', () => {
    const chart = buildEffectiveChart(
      [
        { code: '1100', name: 'A'.repeat(32), type: 'ASSET' },
        { code: '4000', name: 'Rent:Residential', type: 'INCOME' },
        { code: '4110', name: 'Water Income', type: 'INCOME' },
        { code: '4120', name: 'water income', type: 'INCOME' },
      ],
      [],
      baseOrgCtx,
    );
    const entries: JournalEntry[] = [
      {
        date: '2025-03-01',
        source: { kind: 'INVOICE', id: 'bad-iif', number: 'INV-1' },
        memo: 'Bad names',
        lines: [
          { code: '1100', name: 'A'.repeat(32), debit: 300_000n, credit: 0n, propertyId: null },
          { code: '4000', name: 'Rent:Residential', debit: 0n, credit: 100_000n, propertyId: null },
          { code: '4110', name: 'Water Income', debit: 0n, credit: 100_000n, propertyId: null },
          { code: '4120', name: 'water income', debit: 0n, credit: 100_000n, propertyId: null },
        ],
      },
    ];

    let caught: unknown;
    try {
      buildIif(
        {
          period: '2025-03',
          entries,
          trialBalance: buildTrialBalance(entries, chart),
          chart,
          propertiesById: propsMap,
        },
        'DMY',
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AppError);
    const err = caught as AppError;
    expect(err.status).toBe(422);
    expect(err.details?.[0]?.field).toBe('format');
    expect(err.details?.[0]?.message).toBe(
      "QuickBooks Desktop needs account names of at most 31 characters, without ':', and different from each other. Change these on the Chart tab: 1100, 4000, 4110, 4120.",
    );
  });

  it('7. XLSX unzips with all 7 parts, inlineStr text, <v> amounts, XML escaping & control char drop, Sheet 2 totals, and deterministic bytes', () => {
    const f = makeTwoEntryFixture();
    f.entries[0]!.memo = 'A & B <C> "D" \'E\' \u0007ctrl';

    const buf1 = buildXlsx(f);
    const buf2 = buildXlsx(f);
    expect(buf1.equals(buf2)).toBe(true);
    expect(buf1.subarray(0, 2).toString('ascii')).toBe('PK');

    const files = unzipSync(buf1);
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);

    const sheet1 = strFromU8(files['xl/worksheets/sheet1.xml']!);
    const sheet2 = strFromU8(files['xl/worksheets/sheet2.xml']!);

    // 1 header row + 4 journal lines = 5 <row> tags
    expect(sheet1.match(/<row /g)).toHaveLength(5);
    expect(sheet1).toContain('t="inlineStr"');
    expect(sheet1).toContain('<v>10000.00</v>');
    // XML escaping and control character \u0007 dropped
    expect(sheet1).toContain('A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos; ctrl');
    expect(sheet1).not.toContain('\u0007');

    // Sheet 2 total row equals journalTotals
    const totals = journalTotals(f.entries);
    expect(totals.debit).toBe(2_000_000n);
    expect(sheet2).toContain('Total');
    expect(sheet2).toContain('<c r="D6" s="3"><v>20000.00</v></c>');
    expect(sheet2).toContain('<c r="E6" s="3"><v>20000.00</v></c>');
  });

  it('8. Every format has one row per journal line across every source kind, and every IIF block sums to zero', () => {
    const records: JournalRecords = {
      invoices: [
        {
          id: 'inv-1',
          number: 'INV-1',
          issueDate: '2025-03-01',
          propertyId: 'prop-1',
          isLandlordProperty: false,
          lateFeeKeptBy: null,
          tenantName: 'Jane',
          total: 1_500_000n,
          lines: [
            { kind: 'RENT', amount: 1_000_000n, refundable: false, chargeTypeName: null },
            {
              kind: 'CHARGE',
              amount: 500_000n,
              refundable: false,
              chargeTypeName: 'Sinking',
              fundId: 'fund-sink',
              fundKind: 'SINKING',
            },
          ],
        },
      ],
      voidedInvoices: [
        {
          id: 'inv-v',
          number: 'INV-V',
          issueDate: '2025-02-01',
          voidedDate: '2025-03-02',
          propertyId: 'prop-1',
          isLandlordProperty: false,
          lateFeeKeptBy: null,
          tenantName: 'Jane',
          total: 200_000n,
          lines: [{ kind: 'RENT', amount: 200_000n, refundable: false, chargeTypeName: null }],
        },
      ],
      creditNotes: [
        {
          id: 'cn-1',
          number: 'CN-1',
          date: '2025-03-03',
          amount: 100_000n,
          propertyId: 'prop-1',
          isLandlordProperty: false,
          lateFeeKeptBy: null,
          tenantName: 'Jane',
        },
      ],
      payments: [
        {
          id: 'p-1',
          number: 'RCT-1',
          date: '2025-03-04',
          method: 'MPESA_PAYBILL',
          channelId: 'ch-mpesa',
          amount: 1_000_000n,
          tenantName: 'Jane',
        },
      ],
      allocations: [
        {
          id: 'a-1',
          paymentNumber: 'RCT-1',
          paymentDate: '2025-03-04',
          invoiceNumber: 'INV-1',
          invoiceIssueDate: '2025-03-01',
          propertyId: 'prop-1',
          tenantName: 'Jane',
          amount: 1_000_000n,
        },
      ],
      deposits: [
        {
          id: 'd-1',
          kind: 'OPENING',
          date: '2025-03-01',
          amount: 500_000n,
          paidByMpesaPayout: false,
          propertyId: 'prop-1',
          tenantName: 'Jane',
          reference: 'OPEN',
        },
        {
          id: 'd-2',
          kind: 'REFUNDED',
          date: '2025-03-05',
          amount: 200_000n,
          paidByMpesaPayout: true,
          propertyId: 'prop-1',
          tenantName: 'Jane',
          reference: 'REF-1',
        },
      ],
      expenses: [
        {
          id: 'e-1',
          date: '2025-03-06',
          category: 'REPAIRS',
          name: 'Pipe',
          payee: 'Bob',
          amount: 300_000n,
          propertyId: 'prop-1',
          hasVendorBill: true,
          vendorBillNumber: 'VB-1',
        },
      ],
      voidedExpenses: [
        {
          id: 'e-2',
          date: '2025-03-07',
          category: 'CLEANING',
          name: 'Wrong',
          payee: null,
          amount: 50_000n,
          propertyId: 'prop-1',
          hasVendorBill: false,
          vendorBillNumber: null,
        },
      ],
      vendorBillsPaid: [
        {
          id: 'vb-1',
          number: 'VB-1',
          date: '2025-03-08',
          amount: 300_000n,
          withholdingAmount: 15_000n,
          paidMethod: 'MPESA',
          propertyId: 'prop-1',
          expenseName: 'Pipe',
          vendorName: 'Bob',
        },
      ],
      landlordEntries: [
        {
          id: 'le-1',
          bucket: 'PAYABLE',
          kind: 'COLLECTION',
          occurredAt: '2025-03-09',
          invoiceIssueDate: '2025-03-01',
          amount: 1_000_000n,
          propertyId: 'prop-1',
          landlordName: 'Lucy',
          memo: 'Rent',
          number: 'INV-1',
          expenseCategory: null,
          remittanceMethod: null,
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
        {
          id: 'le-2',
          bucket: 'PAYABLE',
          kind: 'COMMISSION',
          occurredAt: '2025-03-09',
          invoiceIssueDate: null,
          amount: -100_000n,
          propertyId: 'prop-1',
          landlordName: 'Lucy',
          memo: 'Comm',
          number: 'INV-1',
          expenseCategory: null,
          remittanceMethod: null,
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
        {
          id: 'le-3',
          bucket: 'PAYABLE',
          kind: 'EXPENSE',
          occurredAt: '2025-03-09',
          invoiceIssueDate: null,
          amount: -50_000n,
          propertyId: 'prop-1',
          landlordName: 'Lucy',
          memo: 'Repairs',
          number: null,
          expenseCategory: 'REPAIRS',
          remittanceMethod: null,
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
        {
          id: 'le-4',
          bucket: 'PAYABLE',
          kind: 'DEPOSIT',
          occurredAt: '2025-03-09',
          invoiceIssueDate: null,
          amount: 100_000n,
          propertyId: 'prop-1',
          landlordName: 'Lucy',
          memo: 'Dep',
          number: null,
          expenseCategory: null,
          remittanceMethod: null,
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
        {
          id: 'le-5',
          bucket: 'PAYABLE',
          kind: 'ADJUSTMENT',
          occurredAt: '2025-03-09',
          invoiceIssueDate: null,
          amount: -25_000n,
          propertyId: 'prop-1',
          landlordName: 'Lucy',
          memo: 'Adj',
          number: null,
          expenseCategory: null,
          remittanceMethod: null,
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
        {
          id: 'le-6',
          bucket: 'PAYABLE',
          kind: 'REMITTANCE',
          occurredAt: '2025-03-10',
          invoiceIssueDate: null,
          amount: -800_000n,
          propertyId: null,
          landlordName: 'Lucy',
          memo: 'Remit',
          number: 'REM-1',
          expenseCategory: null,
          remittanceMethod: 'BANK',
          paidDirectlyToLandlord: false,
          paymentMethod: null,
          paymentChannelId: null,
        },
      ],
      stayPayments: [
        {
          id: 'sp-1',
          number: 'SPY-1',
          kind: 'PAYMENT',
          date: '2025-03-11',
          method: 'MPESA_PAYBILL',
          channelId: 'ch-mpesa',
          amount: 400_000n,
          propertyId: 'prop-1',
          bookingCode: 'B1',
          guestName: 'Amina',
        },
        {
          id: 'sp-2',
          number: 'SPY-2',
          kind: 'REFUND',
          date: '2025-03-12',
          method: 'CASH',
          channelId: null,
          amount: 50_000n,
          propertyId: 'prop-1',
          bookingCode: 'B1',
          guestName: 'Amina',
        },
      ],
      voidedStayPayments: [
        {
          id: 'sp-1',
          number: 'SPY-1',
          kind: 'PAYMENT',
          date: '2025-03-13',
          method: 'MPESA_PAYBILL',
          channelId: 'ch-mpesa',
          amount: 400_000n,
          propertyId: 'prop-1',
          bookingCode: 'B1',
          guestName: 'Amina',
        },
      ],
      fundAdjustments: [
        {
          id: 'fa-1',
          date: '2025-03-14',
          fundId: 'fund-sink',
          fundName: 'Roof Sinking',
          fundKind: 'SINKING',
          propertyId: 'prop-1',
          amount: 500_000n,
          memo: 'Opening',
        },
      ],
    };

    const entries = buildJournal(records, baseChart);
    // All 20 source kinds covered
    expect(new Set(entries.map((e) => e.source.kind)).size).toBe(20);
    const totalLines = entries.reduce((sum, e) => sum + e.lines.length, 0);

    const input: JournalExportInput = {
      period: '2025-03',
      entries,
      trialBalance: buildTrialBalance(entries, baseChart),
      chart: baseChart,
      propertiesById: propsMap,
    };

    // CSV: header + totalLines
    const csvFile = buildJournalExport(input, { format: 'csv' });
    const csvRows = csvFile.body
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trimEnd()
      .split('\r\n');
    expect(csvRows).toHaveLength(1 + totalLines);

    // XLSX: header + totalLines on sheet1
    const xlsxFile = buildJournalExport(input, { format: 'xlsx' });
    const sheet1 = strFromU8(unzipSync(xlsxFile.body)['xl/worksheets/sheet1.xml']!);
    expect(sheet1.match(/<row /g)).toHaveLength(1 + totalLines);

    // Pastel: totalLines rows (no header)
    const pastelFile = buildJournalExport(input, { format: 'pastel', pastelPeriod: 3 });
    const pastelRows = pastelFile.body.toString('ascii').trimEnd().split('\r\n');
    expect(pastelRows).toHaveLength(totalLines);

    // IIF: totalLines TRNS+SPL rows, and every block sums to 0
    const iifFile = buildJournalExport(input, { format: 'iif', dateOrder: 'DMY' });
    const iifLines = iifFile.body.toString('ascii').trimEnd().split('\r\n');
    let lineRows = 0;
    let blockSum = 0;
    let inBlock = false;
    for (const row of iifLines) {
      const cols = row.split('\t');
      if (cols[0] === 'TRNS') {
        inBlock = true;
        blockSum = Math.round(Number(cols[6]) * 100);
        lineRows++;
      } else if (cols[0] === 'SPL') {
        blockSum += Math.round(Number(cols[6]) * 100);
        lineRows++;
      } else if (cols[0] === 'ENDTRNS') {
        expect(inBlock).toBe(true);
        expect(blockSum).toBe(0);
        inBlock = false;
      }
    }
    expect(lineRows).toBe(totalLines);
  });

  // ── Added at review ──

  it('9. XLSX entries are dated 1980-01-01 00:00, with the same bytes in any server timezone', () => {
    const f = makeTwoEntryFixture();
    const original = process.env.TZ;
    try {
      process.env.TZ = 'Africa/Nairobi';
      const nairobi = buildXlsx(f);
      process.env.TZ = 'America/New_York';
      const newYork = buildXlsx(f);
      expect(newYork.equals(nairobi)).toBe(true);
      // The first local file header: DOS time at offset 10, DOS date at 12 (1980-01-01 is 0x0021).
      expect(nairobi.readUInt32LE(0)).toBe(0x04034b50);
      expect(nairobi.readUInt16LE(10)).toBe(0);
      expect(nairobi.readUInt16LE(12)).toBe(0x0021);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('10. IIF types a cash-in-only account as BANK, and cuts MEMO to 255 characters', () => {
    const entries: JournalEntry[] = [
      {
        date: '2025-03-12',
        source: { kind: 'PAYMENT', id: 'p9', number: 'RCT-9' },
        memo: 'x'.repeat(300),
        lines: [
          { code: '1010', name: 'M-Pesa collections', debit: 1_000n, credit: 0n, propertyId: null },
          { code: '2100', name: 'Tenant prepayments', debit: 0n, credit: 1_000n, propertyId: null },
        ],
      },
    ];
    const iif = buildIif(
      {
        period: '2025-03',
        entries,
        trialBalance: buildTrialBalance(entries, baseChart),
        chart: baseChart,
        propertiesById: propsMap,
      },
      'DMY',
    ).toString('ascii');
    expect(iif).toContain('ACCNT\tM-Pesa collections\tBANK\t1010\r\n');
    const trns = iif.split('\r\n').find((r) => r.startsWith('TRNS\t'))!;
    expect(trns.split('\t')[8]).toHaveLength(255);
  });
});

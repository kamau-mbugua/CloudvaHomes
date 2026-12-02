import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors/app-error.js';
import {
  assertFundStatementWindow,
  toOwnerFundStatement,
  type StaffFundStatementInput,
} from './owner-fund-statement.js';
import { unitArrears } from '../portfolio/units/unit-arrears.js';
import { cleanCompanyName, partyName, partyNameWithContact } from '../portfolio/party-name.js';
import { buildStatement, buildUnitPaymentEntries } from '../payments/statement.js';
import { renderInvoicePdf } from '../billing/invoices/invoice-pdf.js';
import { renderReceiptPdf, renderStatementPdf, renderUnitStatementPdf } from '../payments/pdfs.js';

/** Inflates FlateDecode content streams inside a PDFKit buffer and decodes hex TJ text runs. */
function extractPdfContent(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const streams: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const chunk = Buffer.from(m[1]!, 'latin1');
    try {
      streams.push(inflateSync(chunk).toString('latin1'));
    } catch {
      streams.push(m[1]!);
    }
  }
  const joined = streams.join('\n');
  const lines: string[] = [];
  const tjRe = /\[([^\]]+)\]\s*TJ/g;
  let tj: RegExpExecArray | null;
  while ((tj = tjRe.exec(joined)) !== null) {
    const hexParts = Array.from(tj[1]!.matchAll(/<([0-9a-fA-F]+)>/g), (x) => x[1]!).join('');
    if (hexParts) {
      lines.push(Buffer.from(hexParts, 'hex').toString('latin1'));
    }
  }
  return lines.join('\n');
}

function expectFieldInvalid(fn: () => void, field: string, pattern: RegExp) {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(AppError);
  const appErr = caught as AppError;
  expect(appErr.status).toBe(422);
  expect(JSON.stringify(appErr.details)).toContain(field);
  expect(JSON.stringify(appErr.details)).toMatch(pattern);
}

describe('Phase 16 slice 4 — owner view, arrears, company names & unit statements (unit)', () => {
  describe('toOwnerFundStatement & assertFundStatementWindow', () => {
    it('groups per-unit contributions by month, keeps negative months, reconciles with staff, and strips unit/owner/invoice/payment identifiers', () => {
      const staff: StaffFundStatementInput = {
        fund: { id: 'f1', name: 'Service Charge Fund', kind: 'OPERATING', status: 'ACTIVE' },
        property: { id: 'p1', code: 'RWG', name: 'Ridgeway Gardens' },
        from: '2027-03-01',
        to: '2027-04-30',
        openingBalance: 100_000n,
        entries: [
          {
            date: '2027-03-05',
            kind: 'CONTRIBUTION',
            description: 'Contribution — Unit E1 · Alice Owner · INV-0001 · RCT-0001',
            amount: 40_000n,
          },
          {
            date: '2027-03-10',
            kind: 'EXPENSE',
            description: 'Gate motor repair (EXP-99)',
            expenseName: 'Gate motor repair',
            memo: 'Gate motor repair',
            amount: -15_000n,
          },
          {
            date: '2027-03-18',
            kind: 'CONTRIBUTION',
            description: 'Contribution — Unit E2 · Brian Owner · INV-0002 · RCT-0002',
            amount: 30_000n,
          },
          {
            date: '2027-03-20',
            kind: 'CONTRIBUTION',
            description: 'Reversal — Unit E2 · Brian Owner · INV-0002 · RCT-0003',
            amount: -10_000n,
          },
          {
            date: '2027-04-02',
            kind: 'ADJUSTMENT',
            description: 'Opening reserve transfer',
            memo: 'Opening reserve transfer',
            amount: 25_000n,
          },
          // April has only a reversal of an earlier payment -> nets negative (-40,000n) and MUST stay!
          {
            date: '2027-04-12',
            kind: 'CONTRIBUTION',
            description: 'Reversal — Unit E1 · Alice Owner · INV-0001 · RCT-0004',
            amount: -40_000n,
          },
        ],
        totals: {
          contributions: 20_000n, // (40k + 30k - 10k) + (-40k)
          expenses: 15_000n,
          adjustments: 25_000n,
        },
        closingBalance: 130_000n, // 100k + 60k - 15k + 25k - 40k = 130k
      };

      const owner = toOwnerFundStatement(staff);

      // Exact reconciliation with staff statement:
      expect(owner.openingBalance).toBe(staff.openingBalance);
      expect(owner.closingBalance).toBe(staff.closingBalance);
      expect(owner.totals).toEqual(staff.totals);

      const contribLines = owner.entries.filter((e) => e.kind === 'CONTRIBUTION');
      expect(contribLines).toEqual([
        {
          date: '2027-03-20',
          kind: 'CONTRIBUTION',
          description: 'Owner contributions — March 2027',
          amount: 60_000n,
          balance: 145_000n, // 100k - 15k (Mar 10 expense) + 60k (Mar 20 contrib)
        },
        {
          date: '2027-04-12',
          kind: 'CONTRIBUTION',
          description: 'Owner contributions — April 2027',
          amount: -40_000n,
          balance: 130_000n, // 145k + 25k (Apr 02 adjustment) - 40k
        },
      ]);
      expect(contribLines.reduce((acc, l) => acc + l.amount, 0n)).toBe(staff.totals.contributions);

      // Itemised expense and adjustment preserved:
      expect(owner.entries.find((e) => e.kind === 'EXPENSE')?.description).toBe(
        'Gate motor repair',
      );
      expect(owner.entries.find((e) => e.kind === 'ADJUSTMENT')?.description).toBe(
        'Opening reserve transfer',
      );

      // Zero leakage of unit numbers, invoice numbers, payment numbers, or owner names:
      const serialised = JSON.stringify(owner, (_k, v) =>
        typeof v === 'bigint' ? v.toString() : v,
      );
      expect(serialised).not.toContain('E1');
      expect(serialised).not.toContain('E2');
      expect(serialised).not.toContain('INV-');
      expect(serialised).not.toContain('RCT-');
      expect(serialised).not.toContain('Alice');
      expect(serialised).not.toContain('Brian');
    });

    it('enforces the 24-month window and from <= to', () => {
      expect(() => assertFundStatementWindow('2025-01-01', '2026-12-31')).not.toThrow();
      expect(() => assertFundStatementWindow('2025-03-15', '2027-03-14')).not.toThrow();
      expectFieldInvalid(
        () => assertFundStatementWindow('2025-01-01', '2027-01-01'),
        'to',
        /at most 24 months/i,
      );
      expectFieldInvalid(
        () => assertFundStatementWindow('2025-03-15', '2027-03-15'),
        'to',
        /at most 24 months/i,
      );
      expectFieldInvalid(
        () => assertFundStatementWindow('2026-05-10', '2026-05-09'),
        'from',
        /start date/i,
      );
    });
  });

  describe('unitArrears', () => {
    it('flags restricted only when threshold is set and oldest overdue invoice strictly exceeds N days', () => {
      const invoices = [
        // 30 days overdue on 2027-04-01 (due 2027-03-02):
        {
          dueDate: '2027-03-02',
          total: 100_000n,
          amountPaid: 20_000n,
          creditedAmount: 0n,
          status: 'PARTIALLY_PAID',
        },
        // VOID invoice 90 days old — ignored:
        {
          dueDate: '2027-01-01',
          total: 50_000n,
          amountPaid: 0n,
          creditedAmount: 0n,
          status: 'VOID',
        },
        // Paid invoice 60 days old — ignored:
        {
          dueDate: '2027-01-31',
          total: 50_000n,
          amountPaid: 50_000n,
          creditedAmount: 0n,
          status: 'PAID',
        },
        // Due today — not overdue yet:
        {
          dueDate: '2027-04-01',
          total: 40_000n,
          amountPaid: 0n,
          creditedAmount: 0n,
          status: 'ISSUED',
        },
      ];

      // Flag off (null):
      expect(unitArrears(invoices, '2027-04-01', null)).toEqual({
        overdueAmount: 80_000n,
        oldestOverdueDays: 30,
        restricted: false,
      });

      // Exactly 30 days old against threshold 30 -> NOT restricted (must be strictly > 30):
      expect(unitArrears(invoices, '2027-04-01', 30)).toEqual({
        overdueAmount: 80_000n,
        oldestOverdueDays: 30,
        restricted: false,
      });

      // Next day (31 days old) against threshold 30 -> restricted: true!
      expect(unitArrears(invoices, '2027-04-02', 30)).toEqual({
        overdueAmount: 120_000n, // both the Mar 02 (80k) and Apr 01 (40k) invoices are now overdue
        oldestOverdueDays: 31,
        restricted: true,
      });
    });
  });

  describe('partyName, partyNameWithContact & cleanCompanyName', () => {
    it('formats individual and company parties and validates companyName length', () => {
      expect(partyName({ firstName: 'Jane', lastName: 'Kamau', companyName: null })).toBe(
        'Jane Kamau',
      );
      expect(
        partyName({
          firstName: 'Jane',
          lastName: 'Kamau',
          companyName: '  Savannah Estates Ltd  ',
        }),
      ).toBe('Savannah Estates Ltd');
      expect(
        partyNameWithContact({ firstName: 'Jane', lastName: 'Kamau', companyName: null }),
      ).toBe('Jane Kamau');
      expect(
        partyNameWithContact({
          firstName: 'Jane',
          lastName: 'Kamau',
          companyName: 'Savannah Estates Ltd',
        }),
      ).toBe('Savannah Estates Ltd (Jane Kamau)');

      expect(cleanCompanyName(undefined)).toBeUndefined();
      expect(cleanCompanyName(null)).toBeNull();
      expect(cleanCompanyName('   ')).toBeNull();
      expect(cleanCompanyName('  Acme Trust  ')).toBe('Acme Trust');
      expectFieldInvalid(() => cleanCompanyName('A'), 'companyName', /2 to 120/);
      expectFieldInvalid(() => cleanCompanyName('X'.repeat(121)), 'companyName', /2 to 120/);
    });
  });

  describe('buildUnitPaymentEntries', () => {
    it('credits each unit statement with only that unit’s allocated share of a split payment', () => {
      const payment = {
        id: 'pay-1',
        number: 'RCT-00010',
        amount: 100_000n, // KES 1,000 paid across two units + unallocated credit
        method: 'MPESA_PAYBILL' as const,
        reference: 'QWE123RTY',
        receivedAt: '2027-03-05',
        createdAt: new Date('2027-03-05T08:00:00Z'),
        reversalReason: null,
        reversesNumber: null,
      };

      // Unit A had two invoices settled by the same payment (25,000 + 15,000 = 40,000):
      const unitAEntries = buildUnitPaymentEntries([
        { amount: 25_000n, payment },
        { amount: 15_000n, payment },
      ]);
      expect(unitAEntries).toHaveLength(1);
      expect(unitAEntries[0]).toMatchObject({
        type: 'PAYMENT',
        reference: 'RCT-00010',
        amount: -40_000n,
      });

      // Unit B had one invoice settled for 30,000 (remaining 30,000 stayed unallocated on account):
      const unitBEntries = buildUnitPaymentEntries([{ amount: 30_000n, payment }]);
      expect(unitBEntries).toHaveLength(1);
      expect(unitBEntries[0]).toMatchObject({
        type: 'PAYMENT',
        reference: 'RCT-00010',
        amount: -30_000n,
      });

      const stmtA = buildStatement(
        [
          {
            date: '2027-03-01',
            type: 'INVOICE',
            reference: 'INV-00001',
            description: 'Service charge',
            amount: 40_000n,
            at: new Date('2027-03-01T00:00:00Z'),
            invoiceId: 'inv-a',
          },
          ...unitAEntries,
        ],
        '2027-03-01',
        '2027-03-31',
      );
      expect(stmtA.closingBalance).toBe(0n);
      expect(stmtA.entries[1]?.credit).toBe(40_000n);
    });
  });

  describe('PDF headers with and without companyName', () => {
    const org = {
      name: 'Ridgeway Estates',
      phone: '+254700000000',
      email: 'info@ridgeway.test',
      kraPin: null,
    };

    it('renders no Attn line when companyName is null, and shows company + Attn when companyName is set', async () => {
      const baseTenant = {
        id: 't1',
        code: 'T00001',
        firstName: 'Alice',
        lastName: 'Owner',
        phone: '+254712000001',
        email: 'alice@example.test',
      };

      const baseInvoice = {
        id: 'inv-1',
        number: 'INV-00001',
        kind: 'MONTHLY' as const,
        status: 'ISSUED' as const,
        period: '2027-03',
        issueDate: '2027-03-01',
        dueDate: '2027-03-08',
        overdue: false,
        total: 50_000n,
        amountPaid: 0n,
        creditedAmount: 0n,
        balance: 50_000n,
        notes: null,
        voidedAt: null,
        voidReason: null,
        tenancyId: 'ten-1',
        lateFeeForId: null,
        lateFeeKeptBy: null,
        property: { id: 'p1', name: 'Ridgeway Gardens', code: 'RWG' },
        unit: { id: 'u1', number: 'E1' },
        lines: [
          {
            id: 'l1',
            kind: 'CHARGE' as const,
            chargeTypeId: null,
            description: 'Service charge',
            quantity: '1',
            unitAmount: 50_000n,
            amount: 50_000n,
            refundable: false,
          },
        ],
        creditNotes: [],
        payments: [],
        createdAt: new Date('2027-03-01T00:00:00Z'),
      };

      const invIndividual = await renderInvoicePdf({
        org,
        channels: [],
        instructions: { org: null, system: '' },
        invoice: { ...baseInvoice, tenant: { ...baseTenant, companyName: null } },
      });
      const invCompany = await renderInvoicePdf({
        org,
        channels: [],
        instructions: { org: null, system: '' },
        invoice: { ...baseInvoice, tenant: { ...baseTenant, companyName: 'Acme Holdings Ltd' } },
      });

      const invIndText = extractPdfContent(invIndividual);
      const invCoText = extractPdfContent(invCompany);
      expect(invIndText).toContain('Alice Owner (T00001)');
      expect(invIndText).not.toContain('Attn:');
      expect(invCoText).toContain('Acme Holdings Ltd (T00001)');
      expect(invCoText).toContain('Attn: Alice Owner');

      const basePayment = {
        id: 'pay-1',
        number: 'RCT-00001',
        receivedAt: '2027-03-05',
        amount: 50_000n,
        unallocated: 0n,
        method: 'MPESA_PAYBILL' as const,
        channel: { id: 'ch-1', name: 'Paybill', kind: 'MPESA_PAYBILL' as const },
        tenancyId: null,
        inboundId: null,
        reference: 'QWE123',
        paidBy: null,
        note: null,
        reversesId: null,
        reversesNumber: null,
        reversedBy: null,
        reversalReason: null,
        recordedBy: null,
        allocations: [],
        createdAt: new Date('2027-03-05T00:00:00Z'),
      };

      const rctIndividual = await renderReceiptPdf({
        org,
        orgId: 'org-1',
        balance: 0n,
        instructions: { org: null, system: '' },
        payment: { ...basePayment, tenant: { ...baseTenant, companyName: null } },
      });
      const rctCompany = await renderReceiptPdf({
        org,
        orgId: 'org-1',
        balance: 0n,
        instructions: { org: null, system: '' },
        payment: { ...basePayment, tenant: { ...baseTenant, companyName: 'Acme Holdings Ltd' } },
      });
      expect(extractPdfContent(rctIndividual)).not.toContain('Attn:');
      expect(extractPdfContent(rctIndividual)).toContain('Alice Owner (T00001)');
      expect(extractPdfContent(rctCompany)).toContain('Acme Holdings Ltd (T00001)');
      expect(extractPdfContent(rctCompany)).toContain('Attn: Alice Owner');

      const stmtIndividual = await renderStatementPdf({
        org,
        statement: {
          tenant: { ...baseTenant, companyName: null },
          from: '2027-03-01',
          to: '2027-03-31',
          openingBalance: 0n,
          closingBalance: 0n,
          creditBalance: 0n,
          depositHeld: 0n,
          entries: [],
        },
      });
      const stmtCompany = await renderStatementPdf({
        org,
        statement: {
          tenant: { ...baseTenant, companyName: 'Acme Holdings Ltd' },
          from: '2027-03-01',
          to: '2027-03-31',
          openingBalance: 0n,
          closingBalance: 0n,
          creditBalance: 0n,
          depositHeld: 0n,
          entries: [],
        },
      });
      expect(extractPdfContent(stmtIndividual)).not.toContain('ATTN');
      expect(extractPdfContent(stmtIndividual)).toContain('TENANT');
      expect(extractPdfContent(stmtIndividual)).toContain('Alice Owner (T00001)');
      expect(extractPdfContent(stmtCompany)).toContain('BILLED TO');
      expect(extractPdfContent(stmtCompany)).toContain('Acme Holdings Ltd (T00001)');
      expect(extractPdfContent(stmtCompany)).toContain('ATTN');
      expect(extractPdfContent(stmtCompany)).toContain('Alice Owner');

      const unitStmtIndividual = await renderUnitStatementPdf({
        org,
        statement: {
          tenancy: { id: 'ten-1', kind: 'OWNERSHIP' },
          property: { id: 'p1', name: 'Ridgeway Gardens', code: 'RWG' },
          unit: { id: 'u1', number: 'E1' },
          tenant: { ...baseTenant, companyName: null },
          from: '2027-03-01',
          to: '2027-03-31',
          openingBalance: 0n,
          closingBalance: 0n,
          entries: [],
        },
      });
      const unitStmtCompany = await renderUnitStatementPdf({
        org,
        statement: {
          tenancy: { id: 'ten-1', kind: 'OWNERSHIP' },
          property: { id: 'p1', name: 'Ridgeway Gardens', code: 'RWG' },
          unit: { id: 'u1', number: 'E1' },
          tenant: { ...baseTenant, companyName: 'Acme Holdings Ltd' },
          from: '2027-03-01',
          to: '2027-03-31',
          openingBalance: 0n,
          closingBalance: 0n,
          entries: [],
        },
      });
      expect(extractPdfContent(unitStmtIndividual)).toContain('UNIT STATEMENT');
      expect(extractPdfContent(unitStmtIndividual)).toContain('RIDGEWAY GARDENS E1');
      expect(extractPdfContent(unitStmtIndividual)).not.toContain('ATTN');
      expect(extractPdfContent(unitStmtCompany)).toContain('BILLED TO');
      expect(extractPdfContent(unitStmtCompany)).toContain('Acme Holdings Ltd (T00001)');
      expect(extractPdfContent(unitStmtCompany)).toContain('ATTN');
      expect(extractPdfContent(unitStmtCompany)).toContain('Alice Owner');
    });
  });
});

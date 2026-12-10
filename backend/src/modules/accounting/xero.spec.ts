import type { DailySummaryLine } from './ledger-sync.js';
import {
  buildXeroJournalBody,
  decodeJwtAuthEventId,
  selectXeroTenant,
  xeroAccountType,
  xeroAccountUsability,
} from './xero.js';

describe('xero pure helpers', () => {
  // 1. Xero journal body
  it('1. builds Xero manual journal body with positive debits, negative credits, NoTax, POSTED, and balanced sum', () => {
    const lines: DailySummaryLine[] = [
      { accountCode: '1010', accountName: 'M-Pesa', postingType: 'Debit', amountMinor: 1234_50n },
      {
        accountCode: '1100',
        accountName: 'Tenant receivables',
        postingType: 'Credit',
        amountMinor: 1234_50n,
      },
    ];
    const codes = new Map([
      ['1010', '1010'],
      ['1100', '1100'],
    ]);

    const body = buildXeroJournalBody('2026-11-15', lines, codes);
    expect(body).toEqual({
      Narration:
        'KodiHQ daily summary for 15/11/2026. Changes made here are replaced at the next sync.',
      Date: '2026-11-15',
      Status: 'POSTED',
      LineAmountTypes: 'NoTax',
      JournalLines: [
        { AccountCode: '1010', Description: 'M-Pesa', LineAmount: 1234.5 },
        { AccountCode: '1100', Description: 'Tenant receivables', LineAmount: -1234.5 },
      ],
    });
    const sum = body.JournalLines.reduce((acc, l) => acc + l.LineAmount, 0);
    expect(sum).toBe(0);
  });

  // 2. Xero account usability
  it('2. marks bank, system, archived, and code-less accounts unusable with exact reasons', () => {
    expect(
      xeroAccountUsability({
        accountId: 'a1',
        code: '090',
        name: 'Business Bank',
        type: 'BANK',
        status: 'ACTIVE',
        systemAccount: null,
      }),
    ).toEqual({ usable: false, unusableReason: "Xero doesn't allow journals to bank accounts" });

    expect(
      xeroAccountUsability({
        accountId: 'a2',
        code: '610',
        name: 'Accounts Receivable',
        type: 'CURRENT',
        status: 'ACTIVE',
        systemAccount: 'DEBTORS',
      }),
    ).toEqual({ usable: false, unusableReason: 'Xero keeps this account for its own entries' });

    expect(
      xeroAccountUsability({
        accountId: 'a3',
        code: '400',
        name: 'Old Sales',
        type: 'REVENUE',
        status: 'ARCHIVED',
        systemAccount: null,
      }),
    ).toEqual({ usable: false, unusableReason: 'Archived in Xero' });

    expect(
      xeroAccountUsability({
        accountId: 'a4',
        code: '',
        name: 'No Code Account',
        type: 'EXPENSE',
        status: 'ACTIVE',
        systemAccount: null,
      }),
    ).toEqual({ usable: false, unusableReason: 'Give it a code in Xero first' });

    expect(
      xeroAccountUsability({
        accountId: 'a5',
        code: '1010',
        name: 'M-Pesa Clearing',
        type: 'CURRENT',
        status: 'ACTIVE',
        systemAccount: null,
      }),
    ).toEqual({ usable: true, unusableReason: null });
  });

  // 3. Xero account type for "Create missing"
  it('3. maps every KodiHQ account type in §4 to Xero Type, with bank/cash codes becoming CURRENT', () => {
    expect(xeroAccountType('ASSET', true)).toBe('CURRENT');
    expect(xeroAccountType('ASSET', false)).toBe('CURRENT');
    expect(xeroAccountType('LIABILITY', false)).toBe('CURRLIAB');
    expect(xeroAccountType('EQUITY', false)).toBe('EQUITY');
    expect(xeroAccountType('INCOME', false)).toBe('REVENUE');
    expect(xeroAccountType('EXPENSE', false)).toBe('EXPENSE');
  });

  // 4. Choosing the tenant from /connections
  it('4. chooses the single authEventId match and refuses none or several', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ authentication_event_id: 'evt-123' })).toString(
      'base64url',
    );
    const fakeJwt = `${header}.${payload}.sig`;
    expect(decodeJwtAuthEventId(fakeJwt)).toBe('evt-123');
    expect(decodeJwtAuthEventId('not-a-jwt')).toBeNull();

    const c1 = { id: 'conn-1', authEventId: 'evt-123', tenantId: 'ten-1', tenantName: 'Org A' };
    const c2 = { id: 'conn-2', authEventId: 'evt-123', tenantId: 'ten-2', tenantName: 'Org B' };
    const cOld = { id: 'conn-0', authEventId: 'evt-old', tenantId: 'ten-0', tenantName: 'Old' };

    expect(selectXeroTenant([cOld, c1], 'evt-123')).toEqual({ ok: true, connection: c1 });
    expect(selectXeroTenant([cOld], 'evt-123')).toEqual({ ok: false, reason: 'none', matched: [] });
    expect(selectXeroTenant([c1, c2], 'evt-123')).toEqual({
      ok: false,
      reason: 'multiple',
      matched: [c1, c2],
    });
  });
});

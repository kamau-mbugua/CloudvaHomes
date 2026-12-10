import type { JournalEntry } from './journal-math.js';
import {
  dailySummaries,
  dayIdempotencyKey,
  dayPayloadHash,
  filterSyncableDays,
  isDayBalanced,
  isValidSyncFrom,
  matchExternalAccounts,
  monthsToSync,
  needsTokenRefresh,
  parseRetryAfterSeconds,
  qboAccountType,
  qboDocNumber,
  qboPrivateNote,
  qboRequestId,
} from './ledger-sync.js';

function entry(
  date: string,
  lines: { accountCode: string; accountName: string; debit: bigint; credit: bigint }[],
): JournalEntry {
  return {
    date,
    source: { kind: 'INVOICE', id: 'src', number: 'INV-1' },
    memo: 'test',
    lines: lines.map((l) => ({
      code: l.accountCode,
      name: l.accountName,
      debit: l.debit,
      credit: l.credit,
      propertyId: null,
    })),
  };
}

describe('ledger-sync', () => {
  // 1. dailySummaries
  it('1. aggregates entries on three days into gross debit/credit lines per account, sorted and balanced', () => {
    const entries: JournalEntry[] = [
      entry('2026-04-03', [
        { accountCode: '5100', accountName: 'Repairs', debit: 300_00n, credit: 0n },
        { accountCode: '1010', accountName: 'M-Pesa', debit: 0n, credit: 300_00n },
      ]),
      entry('2026-04-01', [
        { accountCode: '1100', accountName: 'Rent receivable', debit: 1000_00n, credit: 0n },
        { accountCode: '4000', accountName: 'Rental income', debit: 0n, credit: 1000_00n },
      ]),
      entry('2026-04-01', [
        // Same day: 1100 has both a debit and a credit (gross, not net!)
        { accountCode: '1010', accountName: 'M-Pesa', debit: 1000_00n, credit: 0n },
        { accountCode: '1100', accountName: 'Rent receivable', debit: 0n, credit: 1000_00n },
      ]),
      entry('2026-04-02', [
        { accountCode: '1100', accountName: 'Rent receivable', debit: 500_00n, credit: 0n },
        { accountCode: '4000', accountName: 'Rental income', debit: 0n, credit: 500_00n },
      ]),
    ];

    const days = dailySummaries(entries);
    expect(days.map((d) => d.day)).toEqual(['2026-04-01', '2026-04-02', '2026-04-03']);

    // Day 1: 1010 Debit, 1100 Debit, 1100 Credit, 4000 Credit (gross lines, sorted by code then Debit before Credit)
    expect(days[0].lines).toEqual([
      { accountCode: '1010', accountName: 'M-Pesa', postingType: 'Debit', amountMinor: 1000_00n },
      {
        accountCode: '1100',
        accountName: 'Rent receivable',
        postingType: 'Debit',
        amountMinor: 1000_00n,
      },
      {
        accountCode: '1100',
        accountName: 'Rent receivable',
        postingType: 'Credit',
        amountMinor: 1000_00n,
      },
      {
        accountCode: '4000',
        accountName: 'Rental income',
        postingType: 'Credit',
        amountMinor: 1000_00n,
      },
    ]);

    for (const d of days) {
      expect(isDayBalanced(d.lines)).toBe(true);
      expect(d.lines.every((l) => l.amountMinor > 0n)).toBe(true);
    }

    expect(qboDocNumber('2026-04-01')).toBe('KH-2026-04-01');
    expect(qboPrivateNote('2026-04-01')).toBe(
      'KodiHQ daily summary for 01/04/2026. Changes made here are replaced at the next sync.',
    );
  });

  // 2. Day hash
  it('2. day hash changes on amount, line or mapped external id, and is stable across entry order', () => {
    const e1 = entry('2026-04-05', [
      { accountCode: '1100', accountName: 'Rent receivable', debit: 500_00n, credit: 0n },
      { accountCode: '4000', accountName: 'Rental income', debit: 0n, credit: 500_00n },
    ]);
    const e2 = entry('2026-04-05', [
      { accountCode: '1010', accountName: 'M-Pesa', debit: 200_00n, credit: 0n },
      { accountCode: '1100', accountName: 'Rent receivable', debit: 0n, credit: 200_00n },
    ]);
    const links = new Map([
      ['1010', 'qb-1'],
      ['1100', 'qb-2'],
      ['4000', 'qb-3'],
    ]);

    const [sA] = dailySummaries([e1, e2]);
    const [sB] = dailySummaries([e2, e1]);
    const hA = dayPayloadHash(sA.day, sA.lines, links);
    const hB = dayPayloadHash(sB.day, sB.lines, links);
    expect(hA).toBe(hB);

    // Changing an amount changes the hash
    const [sAmt] = dailySummaries([
      entry('2026-04-05', [
        { accountCode: '1100', accountName: 'Rent receivable', debit: 501_00n, credit: 0n },
        { accountCode: '4000', accountName: 'Rental income', debit: 0n, credit: 501_00n },
      ]),
      e2,
    ]);
    expect(dayPayloadHash(sAmt.day, sAmt.lines, links)).not.toBe(hA);

    // Removing a line changes the hash
    const [sLine] = dailySummaries([e1]);
    expect(dayPayloadHash(sLine.day, sLine.lines, links)).not.toBe(hA);

    // Remapping an external account id changes the hash
    const remapped = new Map(links);
    remapped.set('4000', 'qb-99');
    expect(dayPayloadHash(sA.day, sA.lines, remapped)).not.toBe(hA);
  });

  // 3. Months a run works on & day filtering
  it('3. selects months correctly (skips locked+complete and >12m old complete, respects syncFrom and yesterday)', () => {
    const months = monthsToSync({
      syncFrom: '2025-09',
      currentPeriod: '2026-12',
      lockedThrough: '2026-06',
      completedPeriods: new Set([
        '2025-09', // > 12m old and complete -> skip
        '2025-11', // > 12m old and complete -> skip
        // 2025-10 is > 12m old and NOT complete -> include!
        '2026-05', // locked and complete -> skip
        '2026-06', // locked and complete -> skip
        // 2026-04 is locked and NOT complete -> include!
        '2026-07', // open (not locked), <= 12m old, complete -> include (might have late edits)
        '2026-11', // open, <= 12m old, complete -> include
      ]),
    });

    expect(months).toContain('2025-10');
    expect(months).not.toContain('2025-09');
    expect(months).not.toContain('2025-11');
    expect(months).toContain('2026-04');
    expect(months).not.toContain('2026-05');
    expect(months).not.toContain('2026-06');
    expect(months).toContain('2026-07');
    expect(months).toContain('2026-11');
    expect(months).toContain('2026-12');
    expect(months.every((m) => m >= '2025-09')).toBe(true);

    // Day filtering: nothing before syncFrom-01 and no day on or after today
    const filtered = filterSyncableDays(
      [
        { day: '2026-03-31', lines: [] },
        { day: '2026-04-01', lines: [] },
        { day: '2026-12-09', lines: [] },
        { day: '2026-12-10', lines: [] },
        { day: '2026-12-11', lines: [] },
      ],
      '2026-04',
      '2026-12-10',
    );
    expect(filtered.map((d) => d.day)).toEqual(['2026-04-01', '2026-12-09']);
  });

  // 4. Account type for "Create missing" (QuickBooks) & automatic matching
  it('4. maps each KodiHQ account type to QuickBooks AccountType and matches usable accounts', () => {
    const bankCodes = new Set(['1000', '1010', '1020']);
    expect(qboAccountType('1010', 'ASSET', bankCodes)).toBe('Bank');
    expect(qboAccountType('1100', 'ASSET', bankCodes)).toBe('Other Current Asset');
    expect(qboAccountType('2200', 'LIABILITY', bankCodes)).toBe('Other Current Liability');
    expect(qboAccountType('3000', 'EQUITY', bankCodes)).toBe('Equity');
    expect(qboAccountType('4000', 'INCOME', bankCodes)).toBe('Income');
    expect(qboAccountType('5100', 'EXPENSE', bankCodes)).toBe('Expense');

    // Automatic matching ignores unusable accounts and never overwrites existing links
    const matches = matchExternalAccounts(
      [
        { code: '1100', name: 'Rent receivable' },
        { code: '4000', name: 'Rental income' },
        { code: '5100', name: 'Repairs' },
      ],
      [
        { id: 'ar', name: 'Rent receivable', code: '1100', usable: false },
        { id: 'inc', name: '  rental income ', code: null, usable: true },
        { id: 'exp', name: 'Maintenance', code: '5100', usable: true },
      ],
      new Set(['5100']),
    );
    expect(matches).toEqual([
      { code: '4000', externalId: 'inc', externalCode: null, externalName: '  rental income ' },
    ]);
  });

  // 5. Token refresh window
  it('5. token refresh is due with less than 5 minutes left, and not with more', () => {
    const now = new Date('2026-12-10T10:00:00Z');
    expect(needsTokenRefresh(new Date(now.getTime() + 4 * 60_000 + 59_000), now)).toBe(true);
    expect(needsTokenRefresh(new Date(now.getTime() + 5 * 60_000 + 1_000), now)).toBe(false);
    expect(needsTokenRefresh(null, now)).toBe(true);
  });

  // Slice 6, unit test 5: Idempotency key + requestid + Retry-After parsing
  it('slice 6 (5): idempotency key is stable per operation/connection/day/hash/externalId and differs on any change', () => {
    const base = {
      operation: 'create' as const,
      connectionId: 'conn-1',
      day: '2026-11-05',
      hash: 'abc123',
    };
    const k1 = dayIdempotencyKey(base);
    expect(k1).toBe(dayIdempotencyKey({ ...base }));
    expect(k1).not.toBe(dayIdempotencyKey({ ...base, connectionId: 'conn-2' }));
    expect(k1).not.toBe(dayIdempotencyKey({ ...base, day: '2026-11-06' }));
    expect(k1).not.toBe(dayIdempotencyKey({ ...base, hash: 'def456' }));
    expect(k1).not.toBe(dayIdempotencyKey({ ...base, operation: 'update', externalId: 'ext-1' }));
    expect(dayIdempotencyKey({ ...base, operation: 'void', externalId: 'ext-1' })).not.toBe(
      dayIdempotencyKey({ ...base, operation: 'void', externalId: 'ext-2' }),
    );
    expect(dayIdempotencyKey({ ...base, operation: 'update', externalId: 'ext-1' })).not.toBe(
      dayIdempotencyKey({ ...base, operation: 'void', externalId: 'ext-1' }),
    );

    // QuickBooks requestid is at most 36 hex characters
    const reqId = qboRequestId(k1);
    expect(reqId).toHaveLength(36);
    expect(k1.startsWith(reqId)).toBe(true);

    // Retry-After parsing
    const now = new Date('2026-12-10T10:00:00Z');
    expect(parseRetryAfterSeconds('120', now)).toBe(120);
    expect(parseRetryAfterSeconds('999999', now)).toBe(86_400); // capped at 24h
    expect(parseRetryAfterSeconds('Thu, 10 Dec 2026 10:03:00 GMT', now)).toBe(180);
    expect(parseRetryAfterSeconds(null, now)).toBeUndefined();
    expect(parseRetryAfterSeconds('not-a-date', now)).toBeUndefined();
  });

  // ── Added at slice 5 review ──
  it('month and sync-from boundaries, and account number before name', () => {
    const done = new Set(['2025-12', '2025-11']);
    const months = monthsToSync({
      syncFrom: '2025-11',
      currentPeriod: '2026-12',
      lockedThrough: null,
      completedPeriods: done,
    });
    expect(months).toContain('2025-12'); // exactly 12 months back: still worked on
    expect(months).not.toContain('2025-11'); // 13 months back and complete: skipped

    expect(isValidSyncFrom('2025-01', '2026-12')).toBe(true); // the 24th latest month
    expect(isValidSyncFrom('2024-12', '2026-12')).toBe(false);
    expect(isValidSyncFrom('2027-01', '2026-12')).toBe(false);

    const matches = matchExternalAccounts(
      [{ code: '1100', name: 'Rent receivable' }],
      [
        { id: 'by-name', name: 'Rent receivable', code: null, usable: true },
        { id: 'by-num', name: 'Tenant debtors', code: '1100', usable: true },
      ],
      new Set(),
    );
    expect(matches.map((m) => m.externalId)).toEqual(['by-num']);
  });
});

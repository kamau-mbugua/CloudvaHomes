import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api/client';
import {
  JournalEntryRows,
  JournalExportPanel,
  LocksPanel,
  type JournalExportPanelProps,
  type LocksPanelProps,
} from './AccountingPage';
import { DisconnectedSyncCard, LedgerAccountsPanel } from './SyncTab';
import {
  PROPERTY_SCOPE_ACCOUNTING_MESSAGE,
  XERO_CLEARING_ACCOUNT_SENTENCE,
  canRemoveAccount,
  defaultAccountingPeriod,
  defaultPastelPeriod,
  exportFileName,
  filterAllowedExternalAccounts,
  isPropertyScopeError,
  isValidPastelPeriod,
  isValidUnlockReason,
  lastRunSentence,
  lockStatusSentence,
  lockableMonths,
  monthSyncStatusLabel,
  needsReconnectSentence,
  readAccountingTab,
  syncFromChoices,
  unlockTargets,
  validateChartDraft,
  type ChartDraftAccount,
  type ChartDraftMapping,
} from './rules';

const baseAccounts: ChartDraftAccount[] = [
  { code: '1020', name: 'Bank', type: 'ASSET', isDefault: true, defaultType: 'ASSET' },
  { code: '4100', name: 'Service charges and utilities', type: 'INCOME', isDefault: true, defaultType: 'INCOME' },
  { code: '4110', name: 'Water income', type: 'INCOME', isDefault: false },
];

const baseMappings: ChartDraftMapping[] = [
  { key: 'INCOME_CHARGE', type: 'INCOME', code: '4100' },
  { key: 'CHARGE:water', type: 'INCOME', code: '4110' },
];

const knownKeys = new Set(['INCOME_CHARGE', 'CHARGE:water']);

describe('accounting rules', () => {
  it('computes last month in Nairobi, including January rolling back to prior year December', () => {
    expect(defaultAccountingPeriod(new Date('2026-07-15T09:00:00Z'))).toBe('2026-06');
    expect(defaultAccountingPeriod(new Date('2027-01-01T00:00:00+03:00'))).toBe('2026-12');
    expect(defaultAccountingPeriod(new Date('2026-01-31T21:30:00Z'))).toBe('2026-01'); // Feb 1 00:30 in Nairobi -> Jan
  });

  it('reads accounting tab with trial-balance default', () => {
    expect(readAccountingTab('')).toBe('trial-balance');
    expect(readAccountingTab('unknown')).toBe('trial-balance');
    expect(readAccountingTab('journal')).toBe('journal');
    expect(readAccountingTab('chart')).toBe('chart');
  });

  it('validates every chart save rule with backend-matching messages', () => {
    expect(validateChartDraft(baseAccounts, baseMappings, knownKeys)).toEqual([]);

    expect(
      validateChartDraft(
        [{ code: '-bad', name: 'Bad', type: 'INCOME', isDefault: false }],
        [],
      ),
    ).toEqual([
      {
        field: 'accounts[0].code',
        message: 'Code must be 1 to 20 letters, digits, . or -, starting with a letter or digit',
      },
    ]);

    expect(
      validateChartDraft(
        [{ code: '4110', name: '   ', type: 'INCOME', isDefault: false }],
        [],
      ),
    ).toEqual([{ field: 'accounts[0].name', message: 'Name must be 1 to 80 characters' }]);

    expect(
      validateChartDraft(
        [
          { code: '4110', name: 'A', type: 'INCOME', isDefault: false },
          { code: '4110', name: 'B', type: 'INCOME', isDefault: false },
        ],
        [],
      ),
    ).toEqual([{ field: 'accounts[1].code', message: 'Account code 4110 is duplicated' }]);

    expect(
      validateChartDraft(
        [{ code: '1020', name: 'Bank', type: 'LIABILITY', isDefault: true, defaultType: 'ASSET' }],
        [],
      ),
    ).toEqual([
      { field: 'accounts[0].type', message: 'Default account 1020 must keep type ASSET' },
    ]);

    expect(
      validateChartDraft(
        baseAccounts,
        [{ key: 'CHARGE:unknown', type: 'INCOME', code: '4100' }],
        knownKeys,
      ),
    ).toEqual([{ field: 'mappings[0].key', message: 'Unknown posting key: CHARGE:unknown' }]);

    expect(
      validateChartDraft(
        baseAccounts.filter((a) => a.code !== '4110'),
        baseMappings,
        knownKeys,
      ),
    ).toEqual([{ field: 'mappings[1].code', message: 'Account 4110 is not in the chart' }]);

    expect(
      validateChartDraft(
        baseAccounts,
        [{ key: 'CHARGE:water', type: 'INCOME', code: '1020' }],
        knownKeys,
      ),
    ).toEqual([{ field: 'mappings[0].code', message: 'Account 1020 must be of type INCOME' }]);
  });

  it('prevents removing default accounts or custom accounts still referenced by a mapping', () => {
    expect(canRemoveAccount({ code: '1020', isDefault: true }, baseMappings)).toBe(false);
    expect(canRemoveAccount({ code: '4110', isDefault: false }, baseMappings)).toBe(false);
    expect(
      canRemoveAccount(
        { code: '4110', isDefault: false },
        [{ code: '4100' }],
      ),
    ).toBe(true);
  });

  it('recognises 403 PROPERTY_SCOPE as the property-limited accounting refusal', () => {
    expect(
      isPropertyScopeError(
        new ApiError({ status: 403, code: 'PROPERTY_SCOPE', message: 'All properties required' }),
      ),
    ).toBe(true);
    expect(
      isPropertyScopeError(
        new ApiError({ status: 403, code: 'FORBIDDEN', message: 'Missing permission' }),
      ),
    ).toBe(false);
    expect(
      isPropertyScopeError(
        new ApiError({ status: 500, code: 'PROPERTY_SCOPE', message: 'Server error' }),
      ),
    ).toBe(false);
    expect(isPropertyScopeError(new Error('Network error'))).toBe(false);
    expect(PROPERTY_SCOPE_ACCOUNTING_MESSAGE).toBe(
      "The accounting pages cover the whole organisation, so they're open only to staff who can see every property.",
    );
  });

  it('computes defaultPastelPeriod, validates Pastel period (1–13), and formats exportFileName (test 14)', () => {
    expect(defaultPastelPeriod('2025-03')).toBe(3);
    expect(defaultPastelPeriod('2025-12')).toBe(12);
    expect(defaultPastelPeriod('bad')).toBe(1);

    expect(isValidPastelPeriod('1')).toBe(true);
    expect(isValidPastelPeriod('13')).toBe(true);
    expect(isValidPastelPeriod('0')).toBe(false);
    expect(isValidPastelPeriod('14')).toBe(false);
    expect(isValidPastelPeriod('3.5')).toBe(false);
    expect(isValidPastelPeriod('')).toBe(false);
    expect(isValidPastelPeriod('abc')).toBe(false);

    expect(exportFileName('2025-03', 'csv')).toBe('journal-2025-03.csv');
    expect(exportFileName('2025-03', 'xlsx')).toBe('journal-2025-03.xlsx');
    expect(exportFileName('2025-03', 'pastel')).toBe('journal-2025-03-pastel.csv');
    expect(exportFileName('2025-03', 'iif')).toBe('journal-2025-03.iif');
  });

  it('shows Pastel period only for Sage Pastel, Date order only for IIF, and disables Download when empty or loading (test 15)', () => {
    const baseProps: JournalExportPanelProps = {
      period: '2025-03',
      format: 'csv',
      pastelPeriod: '3',
      dateOrder: 'DMY',
      entryCount: 5,
      isJournalLoading: false,
      isDownloading: false,
      errorMessage: null,
      exports: [],
      onFormatChange: () => {},
      onPastelPeriodChange: () => {},
      onDateOrderChange: () => {},
      onDownload: () => {},
    };

    const renderPanel = (overrides: Partial<JournalExportPanelProps>) =>
      renderToStaticMarkup(createElement(JournalExportPanel, { ...baseProps, ...overrides }));

    const csvHtml = renderPanel({ format: 'csv' });
    expect(csvHtml).not.toContain('Pastel period (1–13)');
    expect(csvHtml).not.toContain('Date order');

    const xlsxHtml = renderPanel({ format: 'xlsx' });
    expect(xlsxHtml).not.toContain('Pastel period (1–13)');
    expect(xlsxHtml).not.toContain('Date order');

    const pastelHtml = renderPanel({ format: 'pastel' });
    expect(pastelHtml).toContain('Pastel period (1–13)');
    expect(pastelHtml).toContain('The number of this month in your Pastel financial year.');
    expect(pastelHtml).not.toContain('Date order');

    const iifHtml = renderPanel({ format: 'iif' });
    expect(iifHtml).toContain('Date order');
    expect(iifHtml).not.toContain('Pastel period (1–13)');

    const enabledHtml = renderPanel({ entryCount: 2, isJournalLoading: false });
    expect(enabledHtml).toMatch(/<button[^>]*>Download<\/button>/);
    expect(enabledHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>Download<\/button>/);

    const emptyHtml = renderPanel({ entryCount: 0, isJournalLoading: false });
    expect(emptyHtml).toMatch(/<button[^>]*disabled=""[^>]*>Download<\/button>/);

    const loadingHtml = renderPanel({ entryCount: 2, isJournalLoading: true });
    expect(loadingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Download<\/button>/);
  });

  it('computes lockableMonths, unlockTargets, reason check, and lockStatusSentence (test 13)', () => {
    const now = new Date('2025-05-10T09:00:00+03:00');
    expect(lockableMonths(null, now, 3)).toEqual(['2025-04', '2025-03', '2025-02']);
    expect(lockableMonths('2025-02', now, 12)).toEqual(['2025-04', '2025-03']);
    expect(lockableMonths('2025-04', now, 12)).toEqual([]);

    expect(unlockTargets(null)).toEqual([]);
    expect(unlockTargets('2025-03', 2)).toEqual(['2025-02', '2025-01', null]);

    expect(isValidUnlockReason('ab')).toBe(false);
    expect(isValidUnlockReason('   ')).toBe(false);
    expect(isValidUnlockReason('Fix expense')).toBe(true);
    expect(isValidUnlockReason('a'.repeat(501))).toBe(false);

    expect(lockStatusSentence(null)).toBe('No months are locked');
    expect(lockStatusSentence('2025-03')).toBe('Books are locked through March 2025');
  });

  it('renders Ask to unlock when rule is on, hides Approve from requester, and shows late marker on entry (test 14)', () => {
    const baseLockProps: LocksPanelProps = {
      data: {
        throughPeriod: '2025-03',
        pending: null,
        events: [],
      },
      canManage: true,
      currentUserId: 'user-a',
      unlockRuleOn: true,
      lockOptions: ['2025-04'],
      unlockOptions: ['2025-02', null],
      selectedLockMonth: '2025-04',
      selectedUnlockTarget: '2025-02',
      unlockReason: 'Correcting March repairs',
      busy: false,
      errorMessage: null,
      onSelectLockMonth: () => {},
      onSelectUnlockTarget: () => {},
      onUnlockReasonChange: () => {},
      onLock: () => {},
      onUnlock: () => {},
      onApprove: () => {},
      onReject: () => {},
    };

    const withRuleHtml = renderToStaticMarkup(createElement(LocksPanel, baseLockProps));
    expect(withRuleHtml).toContain('Ask to unlock');

    const withoutRuleHtml = renderToStaticMarkup(
      createElement(LocksPanel, { ...baseLockProps, unlockRuleOn: false }),
    );
    expect(withoutRuleHtml).not.toContain('Ask to unlock');
    expect(withoutRuleHtml).toContain('>Unlock<');

    const pendingEvent = {
      id: 'ev-1',
      kind: 'UNLOCK' as const,
      throughPeriod: '2025-02',
      status: 'PENDING' as const,
      reason: 'Fix March',
      requestedBy: { id: 'user-a', name: 'Alice' },
      decidedBy: null,
      decidedAt: null,
      appliedAt: null,
      createdAt: '2025-04-05T09:00:00.000Z',
    };

    // Requester sees Withdraw, NOT Approve
    const requesterHtml = renderToStaticMarkup(
      createElement(LocksPanel, {
        ...baseLockProps,
        data: { throughPeriod: '2025-03', pending: pendingEvent, events: [pendingEvent] },
        currentUserId: 'user-a',
      }),
    );
    expect(requesterHtml).toContain('Withdraw');
    expect(requesterHtml).not.toContain('>Approve<');

    // Second approver sees Approve & Reject
    const approverHtml = renderToStaticMarkup(
      createElement(LocksPanel, {
        ...baseLockProps,
        data: { throughPeriod: '2025-03', pending: pendingEvent, events: [pendingEvent] },
        currentUserId: 'user-b',
      }),
    );
    expect(approverHtml).toContain('>Approve<');
    expect(approverHtml).toContain('>Reject<');

    // Late marker on JournalEntryRows
    const lateEntryHtml = renderToStaticMarkup(
      createElement(
        'table',
        null,
        createElement(
          'tbody',
          null,
          createElement(JournalEntryRows, {
            entry: {
              date: '2025-04-01',
              source: { kind: 'EXPENSE', id: 'e1', number: 'e1' },
              memo: 'Pipe fix (dated 14/03/2025, booked late)',
              lateFrom: '2025-03-14',
              lines: [{ code: '5000', name: 'Repairs', debit: 10000, credit: 0 }],
            },
          }),
        ),
      ),
    );
    expect(lateEntryHtml).toContain('dated 14 Mar 2025, booked late');
  });

  it('formats Sync tab sentences and excludes A/R and A/P accounts (test 15)', () => {
    expect(readAccountingTab('sync')).toBe('sync');

    const now = new Date('2026-12-10T09:00:00+03:00');
    const choices = syncFromChoices(now);
    expect(choices).toHaveLength(24);
    expect(choices[0]).toBe('2026-12');
    expect(choices[23]).toBe('2025-01');

    const fmt = () => '10/12/2026 03:04';
    expect(lastRunSentence(null, fmt)).toBe('Not sent yet');
    expect(
      lastRunSentence(
        {
          id: 'r1',
          trigger: 'SCHEDULED',
          startedById: null,
          startedAt: '2026-12-10T00:04:00Z',
          finishedAt: '2026-12-10T00:04:05Z',
          created: 2,
          updated: 1,
          deleted: 0,
          failed: 0,
          error: null,
        },
        fmt,
      ),
    ).toBe('Last sent 10/12/2026 03:04, 3 days changed');

    expect(
      lastRunSentence(
        {
          id: 'r2',
          trigger: 'MANUAL',
          startedById: null,
          startedAt: '2026-12-10T00:04:00Z',
          finishedAt: '2026-12-10T00:04:05Z',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          error: null,
        },
        fmt,
      ),
    ).toBe('Last sent 10/12/2026 03:04, no changes');

    expect(
      lastRunSentence(
        {
          id: 'r3',
          trigger: 'SCHEDULED',
          startedById: null,
          startedAt: '2026-12-10T00:04:00Z',
          finishedAt: '2026-12-10T00:04:05Z',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          error: 'QuickBooks rate limit exceeded',
        },
        fmt,
      ),
    ).toBe('Last run 10/12/2026 03:04 stopped: QuickBooks rate limit exceeded');

    expect(needsReconnectSentence('CONNECTED')).toBeNull();
    expect(needsReconnectSentence('NEEDS_RECONNECT')).toBe(
      'QuickBooks needs you to connect again. Nothing is being sent.',
    );

    expect(monthSyncStatusLabel({ period: '2026-11', completedAt: '2026-12-01T00:00:00Z' }, '2026-12')).toBe(
      'Sent completely',
    );
    expect(monthSyncStatusLabel({ period: '2026-11', completedAt: null }, '2026-12')).toBe(
      'Not sent completely',
    );
    expect(monthSyncStatusLabel({ period: '2026-12', completedAt: null }, '2026-12')).toBe(
      'In progress',
    );

    // Unusable accounts (A/R, A/P, bank, system, archived, code-less) are never offered
    const filtered = filterAllowedExternalAccounts([
      {
        id: '1',
        name: 'Accounts Receivable',
        code: null,
        type: 'Accounts Receivable',
        usable: false,
        unusableReason: 'QuickBooks A/R cannot be used',
      },
      {
        id: '2',
        name: 'Business Bank',
        code: '090',
        type: 'BANK',
        usable: false,
        unusableReason: "Xero doesn't allow journals to bank accounts",
      },
      {
        id: '4',
        name: 'M-Pesa',
        code: '1010',
        type: 'Bank',
        usable: true,
        unusableReason: null,
      },
      {
        id: '5',
        name: 'Rent Income',
        code: '4000',
        type: 'Income',
        usable: true,
        unusableReason: null,
      },
    ]);
    expect(filtered.map((a) => a.id)).toEqual(['4', '5']);
  });

  it('shows connect buttons per available provider, Xero clearing sentence only for Xero, and only usable accounts (slice 6 test 15)', () => {
    const bothHtml = renderToStaticMarkup(
      createElement(DisconnectedSyncCard, {
        providers: { QUICKBOOKS: { available: true }, XERO: { available: true } },
        canManage: true,
        syncFrom: '2026-12',
        choices: ['2026-12', '2026-11'],
        pendingProvider: null,
        onSyncFromChange: () => {},
        onConnect: () => {},
      }),
    );
    expect(bothHtml).toContain('Connect to QuickBooks');
    expect(bothHtml).toContain('Connect to Xero');

    const xeroOnlyHtml = renderToStaticMarkup(
      createElement(DisconnectedSyncCard, {
        providers: { QUICKBOOKS: { available: false }, XERO: { available: true } },
        canManage: true,
        syncFrom: '2026-12',
        choices: ['2026-12'],
        pendingProvider: null,
        onSyncFromChange: () => {},
        onConnect: () => {},
      }),
    );
    expect(xeroOnlyHtml).not.toContain('Connect to QuickBooks');
    expect(xeroOnlyHtml).toContain('Connect to Xero');

    const externalAccounts = [
      {
        id: 'x-bank',
        code: '090',
        name: 'Business Bank',
        type: 'BANK',
        usable: false,
        unusableReason: "Xero doesn't allow journals to bank accounts",
      },
      {
        id: 'x-mpesa',
        code: '1010',
        name: 'M-Pesa Clearing',
        type: 'CURRENT',
        usable: true,
        unusableReason: null,
      },
    ];

    const xeroAccountsHtml = renderToStaticMarkup(
      createElement(LedgerAccountsPanel, {
        provider: 'XERO',
        accounts: [
          {
            code: '1010',
            name: 'M-Pesa',
            type: 'ASSET',
            externalId: null,
            externalCode: null,
            externalName: null,
          },
        ],
        externalAccounts,
        externalAccountsLoading: false,
        canManage: true,
        draft: {},
        dirtyCount: 0,
        isSaving: false,
        isMatching: false,
        isCreating: false,
        onSelectChange: () => {},
        onSave: () => {},
        onMatchAgain: () => {},
        onCreateMissing: () => {},
      }),
    );
    expect(xeroAccountsHtml).toContain(XERO_CLEARING_ACCOUNT_SENTENCE.replace(/'/g, '&#x27;'));
    expect(xeroAccountsHtml).toContain('1010 M-Pesa Clearing');
    expect(xeroAccountsHtml).not.toContain('Business Bank');

    const qboAccountsHtml = renderToStaticMarkup(
      createElement(LedgerAccountsPanel, {
        provider: 'QUICKBOOKS',
        accounts: [
          {
            code: '1010',
            name: 'M-Pesa',
            type: 'ASSET',
            externalId: null,
            externalCode: null,
            externalName: null,
          },
        ],
        externalAccounts,
        externalAccountsLoading: false,
        canManage: true,
        draft: {},
        dirtyCount: 0,
        isSaving: false,
        isMatching: false,
        isCreating: false,
        onSelectChange: () => {},
        onSave: () => {},
        onMatchAgain: () => {},
        onCreateMissing: () => {},
      }),
    );
    expect(qboAccountsHtml).not.toContain('clearing accounts');
  });
});

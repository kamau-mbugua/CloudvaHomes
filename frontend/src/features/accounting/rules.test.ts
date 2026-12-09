import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api/client';
import {
  PROPERTY_SCOPE_ACCOUNTING_MESSAGE,
  canRemoveAccount,
  defaultAccountingPeriod,
  isPropertyScopeError,
  readAccountingTab,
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
});

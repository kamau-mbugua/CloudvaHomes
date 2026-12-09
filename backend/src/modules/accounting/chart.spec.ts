import { describe, expect, it } from 'vitest';
import {
  buildEffectiveChart,
  DEFAULT_ACCOUNTS,
  validateAndDiffChart,
  type OrgChartContext,
} from './chart.js';

const orgCtx: OrgChartContext = {
  channels: [
    { id: 'ch-mpesa', label: 'Paybill 123456', kind: 'MPESA_PAYBILL' },
    { id: 'ch-bank', label: 'KCB Main', kind: 'BANK_ACCOUNT' },
    { id: 'ch-cash', label: 'Office Cash', kind: 'CASH' },
  ],
  chargeNames: ['Water', '  water  ', 'Garbage'],
  funds: [
    { id: 'fund-sink', name: 'Roof Sinking', kind: 'SINKING', propertyName: 'Kilimani Estate' },
    { id: 'fund-res', name: 'Emergency Reserve', kind: 'RESERVE', propertyName: 'Kilimani Estate' },
    { id: 'fund-levy', name: 'Road Levy', kind: 'LEVY', propertyName: 'Westlands Court' },
    { id: 'fund-op', name: 'Operating', kind: 'OPERATING', propertyName: 'Kilimani Estate' },
  ],
};

describe('chart.ts (unit test 3)', () => {
  it('builds defaults with generated CHANNEL and CHARGE keys following their parent until mapped', () => {
    const chart = buildEffectiveChart([], [], orgCtx);
    expect(chart.accounts).toHaveLength(DEFAULT_ACCOUNTS.length);
    expect(chart.resolve('CHANNEL:ch-mpesa').code).toBe('1010');
    expect(chart.resolve('CHANNEL:ch-bank').code).toBe('1020');
    expect(chart.resolve('CHANNEL:ch-cash').code).toBe('1000');
    expect(chart.resolve('CHARGE:water').code).toBe('4100');
    expect(chart.resolve('CHARGE:garbage').code).toBe('4100');

    // Deduplicated case-insensitively
    expect(chart.mappings.filter((m) => m.key === 'CHARGE:water')).toHaveLength(1);
    expect(chart.mappingByKey.get('CHANNEL:ch-mpesa')?.label).toBe(
      'Paybill 123456 (payment channel)',
    );
    expect(chart.mappingByKey.get('CHARGE:water')?.label).toBe('Water (charge)');

    // Generated key follows parent when parent is remapped, until mapped itself
    const parentMoved = buildEffectiveChart(
      [{ code: '1012', name: 'M-Pesa Alt', type: 'ASSET' }],
      [{ key: 'CASH_IN:MPESA', code: '1012' }],
      orgCtx,
    );
    expect(parentMoved.resolve('CHANNEL:ch-mpesa').code).toBe('1012');
    expect(parentMoved.mappingByKey.get('CHANNEL:ch-mpesa')?.isDefault).toBe(true);

    // Explicitly mapped generated key overrides parent
    const childMapped = buildEffectiveChart(
      [{ code: '4110', name: 'Water income', type: 'INCOME' }],
      [{ key: 'CHARGE:water', code: '4110' }],
      orgCtx,
    );
    expect(childMapped.resolve('CHARGE:water')).toMatchObject({
      code: '4110',
      name: 'Water income',
    });
    expect(childMapped.mappingByKey.get('CHARGE:water')?.isDefault).toBe(false);
    expect(childMapped.resolve('CHARGE:garbage').code).toBe('4100');
  });

  it('does not store rows equal to defaults (saving defaults back produces empty arrays)', () => {
    const res = validateAndDiffChart(
      {
        accounts: DEFAULT_ACCOUNTS.map((a) => ({ ...a })),
        mappings: [
          { key: 'RECEIVABLES', code: '1100' },
          { key: 'CHARGE:water', code: '4100' },
          { key: 'CHANNEL:ch-mpesa', code: '1010' },
        ],
      },
      orgCtx,
    );
    expect(res).toEqual({ ok: true, accountsToStore: [], mappingsToStore: [] });
  });

  it('stores only renamed defaults, custom accounts, and non-default mappings', () => {
    const res = validateAndDiffChart(
      {
        accounts: [
          { code: '1020', name: 'KCB Current', type: 'ASSET' },
          { code: '4110', name: 'Water income', type: 'INCOME' },
        ],
        mappings: [
          { key: 'CHARGE:water', code: '4110' },
          { key: 'INCOME_RENT', code: '4000' }, // equals default -> stripped
        ],
      },
      orgCtx,
    );
    expect(res).toEqual({
      ok: true,
      accountsToStore: [
        { code: '1020', name: 'KCB Current', type: 'ASSET' },
        { code: '4110', name: 'Water income', type: 'INCOME' },
      ],
      mappingsToStore: [{ key: 'CHARGE:water', code: '4110' }],
    });
  });

  it('enforces every §1 save rule with its field', () => {
    // 1. Bad code format
    const badCode = validateAndDiffChart(
      { accounts: [{ code: '.4110', name: 'Bad', type: 'INCOME' }], mappings: [] },
      orgCtx,
    );
    expect(badCode.ok).toBe(false);
    if (!badCode.ok) expect(badCode.errors[0]?.field).toBe('accounts[0].code');

    // 2. Bad name (empty / > 80)
    const emptyName = validateAndDiffChart(
      { accounts: [{ code: '4110', name: '   ', type: 'INCOME' }], mappings: [] },
      orgCtx,
    );
    expect(emptyName.ok).toBe(false);
    if (!emptyName.ok) expect(emptyName.errors[0]?.field).toBe('accounts[0].name');

    const longName = validateAndDiffChart(
      { accounts: [{ code: '4110', name: 'A'.repeat(81), type: 'INCOME' }], mappings: [] },
      orgCtx,
    );
    expect(longName.ok).toBe(false);
    if (!longName.ok) expect(longName.errors[0]?.field).toBe('accounts[0].name');

    // 3. Duplicate code
    const dupCode = validateAndDiffChart(
      {
        accounts: [
          { code: '4110', name: 'Water 1', type: 'INCOME' },
          { code: '4110', name: 'Water 2', type: 'INCOME' },
        ],
        mappings: [],
      },
      orgCtx,
    );
    expect(dupCode.ok).toBe(false);
    if (!dupCode.ok) expect(dupCode.errors[0]?.field).toBe('accounts[1].code');

    // 4. Default account keeps its type
    const badDefaultType = validateAndDiffChart(
      { accounts: [{ code: '1020', name: 'Bank', type: 'LIABILITY' }], mappings: [] },
      orgCtx,
    );
    expect(badDefaultType.ok).toBe(false);
    if (!badDefaultType.ok) expect(badDefaultType.errors[0]?.field).toBe('accounts[0].type');

    // 5. Unknown posting key
    const badKey = validateAndDiffChart(
      { accounts: [], mappings: [{ key: 'CHARGE:nonexistent', code: '4100' }] },
      orgCtx,
    );
    expect(badKey.ok).toBe(false);
    if (!badKey.ok) expect(badKey.errors[0]?.field).toBe('mappings[0].key');

    // 6. Mapping to account not in chart (e.g. removing custom account while still mapped)
    const missingAcc = validateAndDiffChart(
      { accounts: [], mappings: [{ key: 'CHARGE:water', code: '4110' }] },
      orgCtx,
    );
    expect(missingAcc.ok).toBe(false);
    if (!missingAcc.ok) expect(missingAcc.errors[0]?.field).toBe('mappings[0].code');

    // 7. Mapping to wrong account type
    const wrongType = validateAndDiffChart(
      { accounts: [], mappings: [{ key: 'CHARGE:water', code: '1020' }] },
      orgCtx,
    );
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.errors[0]?.field).toBe('mappings[0].code');
  });

  it('generates FUND:<id> keys only for SINKING/RESERVE/LEVY, follows FUNDS_HELD until mapped, and refuses unknown fund keys (slice 2 unit test 4)', () => {
    const chart = buildEffectiveChart([], [], orgCtx);

    // SINKING, RESERVE, LEVY get keys; OPERATING does not
    expect(chart.mappingByKey.has('FUND:fund-sink')).toBe(true);
    expect(chart.mappingByKey.has('FUND:fund-res')).toBe(true);
    expect(chart.mappingByKey.has('FUND:fund-levy')).toBe(true);
    expect(chart.mappingByKey.has('FUND:fund-op')).toBe(false);

    expect(chart.mappingByKey.get('FUND:fund-sink')).toMatchObject({
      code: '2600',
      type: 'LIABILITY',
      parentKey: 'FUNDS_HELD',
      label: 'Roof Sinking · Kilimani Estate (fund)',
      isDefault: true,
    });

    // Follows FUNDS_HELD when FUNDS_HELD is remapped
    const parentMoved = buildEffectiveChart(
      [{ code: '2605', name: 'Estate Funds Control', type: 'LIABILITY' }],
      [{ key: 'FUNDS_HELD', code: '2605' }],
      orgCtx,
    );
    expect(parentMoved.resolve('FUND:fund-sink').code).toBe('2605');
    expect(parentMoved.resolve('FUND:fund-res').code).toBe('2605');
    expect(parentMoved.mappingByKey.get('FUND:fund-sink')?.isDefault).toBe(true);

    // Explicitly mapped fund overrides FUNDS_HELD
    const fundMapped = buildEffectiveChart(
      [
        { code: '2605', name: 'Estate Funds Control', type: 'LIABILITY' },
        { code: '2610', name: 'Roof Sinking Fund', type: 'LIABILITY' },
      ],
      [
        { key: 'FUNDS_HELD', code: '2605' },
        { key: 'FUND:fund-sink', code: '2610' },
      ],
      orgCtx,
    );
    expect(fundMapped.resolve('FUND:fund-sink').code).toBe('2610');
    expect(fundMapped.mappingByKey.get('FUND:fund-sink')?.isDefault).toBe(false);
    expect(fundMapped.resolve('FUND:fund-res').code).toBe('2605');

    // Another org's fund key (not in orgCtx.funds) is refused on save
    const otherOrgFund = validateAndDiffChart(
      { accounts: [], mappings: [{ key: 'FUND:other-org-fund', code: '2600' }] },
      orgCtx,
    );
    expect(otherOrgFund.ok).toBe(false);
    if (!otherOrgFund.ok) expect(otherOrgFund.errors[0]?.field).toBe('mappings[0].key');
  });
});

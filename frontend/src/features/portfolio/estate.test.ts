import { describe, expect, it } from 'vitest';
import {
  BROADCAST_AUDIENCE_LABELS,
  BROADCAST_AUDIENCE_OPTIONS,
  CHARGE_BILL_TO_LABELS,
  CHARGE_BILL_TO_OPTIONS,
  ESTATE_DOCUMENT_CATEGORY_LABELS,
  ESTATE_DOCUMENT_CATEGORY_OPTIONS,
  ESTATE_FUND_KIND_OPTIONS,
  LEVY_STATUS_LABELS,
  PROPERTY_MODE_LABELS,
  apportionBasisLabel,
  broadcastAudienceLabel,
  budgetPeriodLabel,
  buildBudgetPreviewDisplay,
  chargeBillToLabel,
  chargeFrequencyLabel,
  estateDocumentCategoryLabel,
  formatFundBalance,
  formatLevyCollection,
  formatQuotaShare,
  fundKindLabel,
  hasCurrentOwnership,
  isEstatePropertyMode,
  isOwnershipTenancy,
  levyInstalmentDates,
  levyStatusBadge,
  ownerBadgeFor,
  parseSharePercent,
  parseSignedAmount,
  partyName,
  partyNameWithContact,
  propertyModeLabel,
  quotaBpsToInput,
  splitLevyInstalments,
} from './estate';
import { TENANT_MENU, tenantMenuFor } from '../tenant/tenantMenu';

describe('estate & ownership helpers', () => {
  describe('Who pays labels', () => {
    it('names each ChargeBillTo option in plain English', () => {
      expect(CHARGE_BILL_TO_LABELS).toEqual({
        OCCUPANT: 'Tenant',
        OWNER: 'Owner',
        OCCUPANT_OR_OWNER: 'Tenant, or the owner when empty',
      });
      expect(CHARGE_BILL_TO_OPTIONS).toEqual([
        { value: 'OCCUPANT', label: 'Tenant' },
        { value: 'OWNER', label: 'Owner' },
        { value: 'OCCUPANT_OR_OWNER', label: 'Tenant, or the owner when empty' },
      ]);
      expect(chargeBillToLabel('OCCUPANT')).toBe('Tenant');
      expect(chargeBillToLabel('OWNER')).toBe('Owner');
      expect(chargeBillToLabel('OCCUPANT_OR_OWNER')).toBe('Tenant, or the owner when empty');
      expect(chargeBillToLabel(undefined)).toBe('Tenant');
      expect(chargeBillToLabel(null)).toBe('Tenant');
    });
  });

  describe('property mode helpers', () => {
    it('detects estate and sectional-title properties and formats labels', () => {
      expect(PROPERTY_MODE_LABELS).toEqual({
        RENTAL: 'Rental',
        ESTATE: 'Estate',
        SECTIONAL: 'Sectional title',
      });
      expect(isEstatePropertyMode('RENTAL')).toBe(false);
      expect(isEstatePropertyMode(undefined)).toBe(false);
      expect(isEstatePropertyMode('ESTATE')).toBe(true);
      expect(isEstatePropertyMode('SECTIONAL')).toBe(true);
      expect(propertyModeLabel('SECTIONAL')).toBe('Sectional title');
      expect(propertyModeLabel(undefined)).toBe('Rental');
    });
  });

  describe('owner badge', () => {
    it('returns the Owner badge only for OWNERSHIP tenancies', () => {
      expect(ownerBadgeFor('OWNERSHIP')).toEqual({ label: 'Owner', tone: 'ad__badge--info' });
      expect(ownerBadgeFor('OCCUPANCY')).toBeNull();
      expect(ownerBadgeFor(undefined)).toBeNull();
      expect(isOwnershipTenancy({ kind: 'OWNERSHIP' })).toBe(true);
      expect(isOwnershipTenancy({ kind: 'OCCUPANCY' })).toBe(false);
      expect(isOwnershipTenancy({})).toBe(false);
    });
  });

  describe('share % display and validation (1–100% / 1–10000 bps)', () => {
    it('formats basis points as clean percentages without floating-point drift', () => {
      expect(formatQuotaShare(null)).toBe('—');
      expect(formatQuotaShare(undefined)).toBe('—');
      expect(formatQuotaShare(1)).toBe('0.01%');
      expect(formatQuotaShare(100)).toBe('1%');
      expect(formatQuotaShare(125)).toBe('1.25%');
      expect(formatQuotaShare(250)).toBe('2.5%');
      expect(formatQuotaShare(3333)).toBe('33.33%');
      expect(formatQuotaShare(10_000)).toBe('100%');

      expect(quotaBpsToInput(null)).toBe('');
      expect(quotaBpsToInput(250)).toBe('2.5');
      expect(quotaBpsToInput(1000)).toBe('10');
    });

    it('accepts blank (optional) and valid shares up to 100%', () => {
      expect(parseSharePercent('')).toEqual({ ok: true, quotaBps: null });
      expect(parseSharePercent('   ')).toEqual({ ok: true, quotaBps: null });
      expect(parseSharePercent('1')).toEqual({ ok: true, quotaBps: 100 });
      expect(parseSharePercent('2.5')).toEqual({ ok: true, quotaBps: 250 });
      expect(parseSharePercent('2.5%')).toEqual({ ok: true, quotaBps: 250 });
      expect(parseSharePercent('0.01')).toEqual({ ok: true, quotaBps: 1 });
      expect(parseSharePercent('100')).toEqual({ ok: true, quotaBps: 10_000 });
      expect(parseSharePercent('100%')).toEqual({ ok: true, quotaBps: 10_000 });
    });

    it('rejects 0%, negative, > 100%, > 2 decimal places, and non-numeric strings', () => {
      expect(parseSharePercent('0').ok).toBe(false);
      expect(parseSharePercent('0.00').ok).toBe(false);
      expect(parseSharePercent('-5').ok).toBe(false);
      expect(parseSharePercent('100.01').ok).toBe(false);
      expect(parseSharePercent('150').ok).toBe(false);
      expect(parseSharePercent('2.555').ok).toBe(false);
      expect(parseSharePercent('abc').ok).toBe(false);
    });
  });

  describe('funds & budgets helpers (slice 2)', () => {
    it('formats frequency and period labels for monthly and quarterly charges/budgets', () => {
      expect(chargeFrequencyLabel(1)).toBe('Monthly');
      expect(chargeFrequencyLabel(undefined)).toBe('Monthly');
      expect(chargeFrequencyLabel(3)).toBe('Quarterly');

      expect(budgetPeriodLabel(1)).toBe('Monthly');
      expect(budgetPeriodLabel(3)).toBe('Quarterly (Jan, Apr, Jul, Oct)');

      expect(fundKindLabel('OPERATING')).toBe('Operating');
      expect(fundKindLabel('SINKING')).toBe('Sinking');
      expect(fundKindLabel('RESERVE')).toBe('Reserve');
      expect(apportionBasisLabel('QUOTA')).toBe('Owner share (%)');
      expect(apportionBasisLabel('FLOOR_AREA')).toBe('Floor area (sq ft)');
      expect(apportionBasisLabel('EQUAL')).toBe('Equally per unit');
      expect(apportionBasisLabel('UNIT_TYPE')).toBe('By unit type');
    });

    it('displays negative fund balances in red and positive/zero balances normally', () => {
      expect(formatFundBalance(0)).toEqual({
        text: 'KES 0.00',
        isNegative: false,
        className: 'num',
      });
      expect(formatFundBalance(1_250_000)).toEqual({
        text: 'KES 12,500.00',
        isNegative: false,
        className: 'num',
      });
      expect(formatFundBalance(-250_050)).toEqual({
        text: '-KES 2,500.50',
        isNegative: true,
        className: 'num py__neg',
      });
    });

    it('formats budget preview rows and period/yearly totals accurately', () => {
      const display = buildBudgetPreviewDisplay({
        everyMonths: 3,
        yearlyAmount: 400_000,
        periodTotal: 100_000,
        rows: [
          { unitId: 'u1', unitNumber: 'E1', shareBps: 4000, amount: 40_000 },
          { unitId: 'u2', unitNumber: 'E2', shareBps: 3000, amount: 30_000 },
          { unitId: 'u3', unitNumber: 'E3', shareBps: 2000, amount: 20_000 },
          { unitId: 'u4', unitNumber: 'E4', shareBps: 1000, amount: 10_000 },
        ],
      });
      expect(display.frequencyLabel).toBe('Quarterly');
      expect(display.periodTotal).toBe(100_000);
      expect(display.periodTotalText).toBe('KES 1,000.00');
      expect(display.yearlyAmountText).toBe('KES 4,000.00');
      expect(display.rows).toEqual([
        { unitId: 'u1', unitNumber: 'E1', shareLabel: '40%', amount: 40_000, amountText: 'KES 400.00' },
        { unitId: 'u2', unitNumber: 'E2', shareLabel: '30%', amount: 30_000, amountText: 'KES 300.00' },
        { unitId: 'u3', unitNumber: 'E3', shareLabel: '20%', amount: 20_000, amountText: 'KES 200.00' },
        { unitId: 'u4', unitNumber: 'E4', shareLabel: '10%', amount: 10_000, amountText: 'KES 100.00' },
      ]);

      // Falls back to summing rows when periodTotal is omitted, and shows dash for UNIT_TYPE shares:
      const byType = buildBudgetPreviewDisplay({
        everyMonths: 1,
        yearlyAmount: 1_800_000,
        rows: [
          { unitId: 'u1', unitNumber: 'E1', shareBps: null, amount: 100_000 },
          { unitId: 'u2', unitNumber: 'E2', shareBps: null, amount: 50_000 },
        ],
      });
      expect(byType.periodTotal).toBe(150_000);
      expect(byType.periodTotalText).toBe('KES 1,500.00');
      expect(byType.rows[0]?.shareLabel).toBe('—');
    });

    it('parses non-zero signed adjustment amounts and rejects zero or invalid strings', () => {
      expect(parseSignedAmount('15,000')).toEqual({ ok: true, minor: 1_500_000 });
      expect(parseSignedAmount('-2,500.50')).toEqual({ ok: true, minor: -250_050 });
      expect(parseSignedAmount('0').ok).toBe(false);
      expect(parseSignedAmount('-0').ok).toBe(false);
      expect(parseSignedAmount('').ok).toBe(false);
      expect(parseSignedAmount('abc').ok).toBe(false);
    });
  });

  describe('special levies helpers (slice 3)', () => {
    it('exposes LEVY in fund kind options and maps levy status badges', () => {
      expect(ESTATE_FUND_KIND_OPTIONS.some((o) => o.value === 'LEVY')).toBe(true);
      expect(fundKindLabel('LEVY')).toBe('Special levy');
      expect(LEVY_STATUS_LABELS).toEqual({
        DRAFT: 'Draft',
        ISSUED: 'Issued',
        CANCELLED: 'Cancelled',
      });
      expect(levyStatusBadge('DRAFT')).toEqual({ label: 'Draft', tone: 'ad__badge--info' });
      expect(levyStatusBadge('ISSUED')).toEqual({ label: 'Issued', tone: 'ad__badge--ok' });
      expect(levyStatusBadge('CANCELLED')).toEqual({ label: 'Cancelled', tone: 'ad__badge--off' });
    });

    it('splits unit shares across instalments with remainder on instalment 1', () => {
      expect(splitLevyInstalments(100_000, 1)).toEqual([100_000]);
      expect(splitLevyInstalments(100_000, 3)).toEqual([33_334, 33_333, 33_333]);
      expect(splitLevyInstalments(100_004, 6)).toEqual([
        16_669, 16_667, 16_667, 16_667, 16_667, 16_667,
      ]);
      expect(splitLevyInstalments(10_000, 0)).toEqual([]);
    });

    it('computes monthly instalment dates across year-end and caps repeat days at 28', () => {
      expect(levyInstalmentDates('2026-11-15', 4)).toEqual([
        '2026-11-15',
        '2026-12-15',
        '2027-01-15',
        '2027-02-15',
      ]);
      expect(levyInstalmentDates('2026-12-31', 4)).toEqual([
        '2026-12-31',
        '2027-01-28',
        '2027-02-28',
        '2027-03-28',
      ]);
      expect(levyInstalmentDates('2026-01-30', 3)).toEqual([
        '2026-01-30',
        '2026-02-28',
        '2026-03-28',
      ]);
    });

    it('formats collected-so-far vs total levy progress', () => {
      expect(formatLevyCollection(0, 10_000_000)).toEqual({
        collectedText: 'KES 0.00',
        totalText: 'KES 100,000.00',
        percent: 0,
        text: 'KES 0.00 of KES 100,000.00 (0%)',
      });
      expect(formatLevyCollection(4_000_000, 10_000_000)).toEqual({
        collectedText: 'KES 40,000.00',
        totalText: 'KES 100,000.00',
        percent: 40,
        text: 'KES 40,000.00 of KES 100,000.00 (40%)',
      });
      expect(formatLevyCollection(10_000_000, 10_000_000).percent).toBe(100);
      expect(formatLevyCollection(0, 0).percent).toBe(0);
    });
  });

  describe('owner view, documents, broadcast audiences & company owners (slice 4)', () => {
    it('maps broadcast audiences in plain English', () => {
      expect(BROADCAST_AUDIENCE_LABELS).toEqual({
        OCCUPANTS: 'Occupants',
        OWNERS: 'Owners',
        EVERYONE: 'Everyone',
      });
      expect(BROADCAST_AUDIENCE_OPTIONS).toEqual([
        { value: 'OCCUPANTS', label: 'Occupants' },
        { value: 'OWNERS', label: 'Owners' },
        { value: 'EVERYONE', label: 'Everyone' },
      ]);
      expect(broadcastAudienceLabel('OWNERS')).toBe('Owners');
      expect(broadcastAudienceLabel('EVERYONE')).toBe('Everyone');
      expect(broadcastAudienceLabel(undefined)).toBe('Occupants');
    });

    it('formats partyName and partyNameWithContact with and without companyName', () => {
      expect(partyName({ firstName: 'Alice', lastName: 'Owner', companyName: null })).toBe(
        'Alice Owner',
      );
      expect(partyName({ firstName: 'Alice', lastName: 'Owner', companyName: '   ' })).toBe(
        'Alice Owner',
      );
      expect(
        partyName({
          firstName: 'Alice',
          lastName: 'Owner',
          companyName: '  Acme Holdings Ltd ',
        }),
      ).toBe('Acme Holdings Ltd');

      expect(
        partyNameWithContact({ firstName: 'Alice', lastName: 'Owner', companyName: null }),
      ).toBe('Alice Owner');
      expect(
        partyNameWithContact({
          firstName: 'Alice',
          lastName: 'Owner',
          companyName: 'Acme Holdings Ltd',
        }),
      ).toBe('Acme Holdings Ltd (Alice Owner)');
    });

    it('maps estate document categories in plain English', () => {
      expect(ESTATE_DOCUMENT_CATEGORY_LABELS).toEqual({
        AGM_MINUTES: 'AGM minutes',
        ACCOUNTS: 'Audited accounts',
        RULES: 'Estate rules & by-laws',
        NOTICE: 'Notice',
        OTHER: 'Other',
      });
      expect(ESTATE_DOCUMENT_CATEGORY_OPTIONS).toHaveLength(5);
      expect(estateDocumentCategoryLabel('AGM_MINUTES')).toBe('AGM minutes');
      expect(estateDocumentCategoryLabel('ACCOUNTS')).toBe('Audited accounts');
      expect(estateDocumentCategoryLabel('RULES')).toBe('Estate rules & by-laws');
      expect(estateDocumentCategoryLabel('NOTICE')).toBe('Notice');
      expect(estateDocumentCategoryLabel(undefined)).toBe('Other');
    });

    it('shows "Fund statements" in the portal menu only for current unit owners', () => {
      expect(hasCurrentOwnership(undefined)).toBe(false);
      expect(hasCurrentOwnership([])).toBe(false);
      expect(hasCurrentOwnership([{ kind: 'OCCUPANCY', status: 'ACTIVE' }])).toBe(false);
      expect(hasCurrentOwnership([{ kind: 'OWNERSHIP', status: 'ENDED' }])).toBe(false);
      expect(hasCurrentOwnership([{ kind: 'OWNERSHIP', status: 'ACTIVE' }])).toBe(true);
      expect(hasCurrentOwnership([{ kind: 'OWNERSHIP', status: 'NOTICE' }])).toBe(true);

      // Pure occupant or former owner: unchanged menu without /tenant/funds
      expect(tenantMenuFor([{ kind: 'OCCUPANCY', status: 'ACTIVE' }])).toEqual(TENANT_MENU);
      expect(tenantMenuFor([{ kind: 'OWNERSHIP', status: 'ENDED' }])).toEqual(TENANT_MENU);
      expect(TENANT_MENU.some((m) => m.to === '/tenant/funds')).toBe(false);

      // Current owner: /tenant/funds inserted right after /tenant/statement
      const ownerMenu = tenantMenuFor([{ kind: 'OWNERSHIP', status: 'ACTIVE' }]);
      const paths = ownerMenu.map((m) => m.to);
      expect(paths).toContain('/tenant/funds');
      expect(paths.indexOf('/tenant/funds')).toBe(paths.indexOf('/tenant/statement') + 1);
    });
  });
});

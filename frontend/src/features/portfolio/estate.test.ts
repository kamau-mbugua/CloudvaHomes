import { describe, expect, it } from 'vitest';
import {
  CHARGE_BILL_TO_LABELS,
  CHARGE_BILL_TO_OPTIONS,
  PROPERTY_MODE_LABELS,
  apportionBasisLabel,
  budgetPeriodLabel,
  buildBudgetPreviewDisplay,
  chargeBillToLabel,
  chargeFrequencyLabel,
  formatFundBalance,
  formatQuotaShare,
  fundKindLabel,
  isEstatePropertyMode,
  isOwnershipTenancy,
  ownerBadgeFor,
  parseSharePercent,
  parseSignedAmount,
  propertyModeLabel,
  quotaBpsToInput,
} from './estate';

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
});

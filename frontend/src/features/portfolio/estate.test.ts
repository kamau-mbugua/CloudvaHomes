import { describe, expect, it } from 'vitest';
import {
  CHARGE_BILL_TO_LABELS,
  CHARGE_BILL_TO_OPTIONS,
  PROPERTY_MODE_LABELS,
  chargeBillToLabel,
  formatQuotaShare,
  isEstatePropertyMode,
  isOwnershipTenancy,
  ownerBadgeFor,
  parseSharePercent,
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
});

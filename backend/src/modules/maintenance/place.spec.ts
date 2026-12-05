import { describe, expect, it } from 'vitest';
import {
  maintenanceExpenseSuffix,
  maintenanceLatePlace,
  maintenancePlace,
  maintenancePlaceLabel,
} from './place.js';

describe('maintenance place helpers', () => {
  it('keeps existing wording when a unit number is present', () => {
    expect(maintenancePlace('Sunrise Court', 'A4')).toBe('A4, Sunrise Court');
    expect(maintenancePlaceLabel('Sunrise Court', 'A4')).toBe('Sunrise Court · Unit A4');
    expect(maintenanceLatePlace('Sunrise Court', 'A4')).toBe('Sunrise Court Unit A4');
    expect(maintenanceExpenseSuffix('A4')).toBe('(Unit A4)');
  });

  it('formats whole-property jobs without undefined', () => {
    for (const unit of [null, undefined, '', '   ']) {
      expect(maintenancePlace('Sunrise Court', unit)).toBe('Sunrise Court (whole property)');
      expect(maintenancePlaceLabel('Sunrise Court', unit)).toBe('Sunrise Court (whole property)');
      expect(maintenanceLatePlace('Sunrise Court', unit)).toBe('Sunrise Court (whole property)');
      expect(maintenanceExpenseSuffix(unit)).toBe('(whole property)');
    }
  });
});

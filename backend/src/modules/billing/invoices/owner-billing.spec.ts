import { describe, expect, it } from 'vitest';
import type { ChargeBillTo, ChargeKind } from '../../../generated/prisma/client.js';
import {
  chargeAppliesToTenancy,
  isDatedOnOrBeforeStart,
  pickUnitReferenceTenant,
  shouldIncludeRentLine,
  shouldSkipMonthlyInvoice,
} from './owner-billing.js';

describe('owner-billing routing rules', () => {
  const CHARGE_KINDS: ChargeKind[] = ['FIXED', 'VARIABLE', 'METERED'];

  describe('chargeAppliesToTenancy', () => {
    it.each(CHARGE_KINDS)(
      'routes %s charges cleanly between occupant and owner with and without an occupant',
      (_kind) => {
        // Unit is let (`unitHasOccupant = true`)
        expect(chargeAppliesToTenancy('OCCUPANT', 'OCCUPANCY', true)).toBe(true);
        expect(chargeAppliesToTenancy('OCCUPANT', 'OWNERSHIP', true)).toBe(false);

        expect(chargeAppliesToTenancy('OWNER', 'OCCUPANCY', true)).toBe(false);
        expect(chargeAppliesToTenancy('OWNER', 'OWNERSHIP', true)).toBe(true);

        expect(chargeAppliesToTenancy('OCCUPANT_OR_OWNER', 'OCCUPANCY', true)).toBe(true);
        expect(chargeAppliesToTenancy('OCCUPANT_OR_OWNER', 'OWNERSHIP', true)).toBe(false);

        // Unit is empty (`unitHasOccupant = false`)
        expect(chargeAppliesToTenancy('OCCUPANT', 'OWNERSHIP', false)).toBe(false);
        expect(chargeAppliesToTenancy('OWNER', 'OWNERSHIP', false)).toBe(true);
        expect(chargeAppliesToTenancy('OCCUPANT_OR_OWNER', 'OWNERSHIP', false)).toBe(true);
      },
    );

    it('never bills the same charge to both tenancies on an occupied owned unit', () => {
      const billTos: ChargeBillTo[] = ['OCCUPANT', 'OWNER', 'OCCUPANT_OR_OWNER'];
      for (const billTo of billTos) {
        const toOccupant = chargeAppliesToTenancy(billTo, 'OCCUPANCY', true);
        const toOwner = chargeAppliesToTenancy(billTo, 'OWNERSHIP', true);
        expect(Number(toOccupant) + Number(toOwner)).toBe(1);
      }
    });
  });

  describe('isDatedOnOrBeforeStart (changeover cutoff)', () => {
    it('excludes meter readings dated on or before the start day for both tenancy kinds', () => {
      expect(isDatedOnOrBeforeStart('2026-05-10', '2026-05-10')).toBe(true);
      expect(isDatedOnOrBeforeStart('2026-05-09', '2026-05-10')).toBe(true);
      expect(isDatedOnOrBeforeStart('2026-05-11', '2026-05-10')).toBe(false);
      expect(isDatedOnOrBeforeStart('2026-05-10', null)).toBe(false);
    });
  });

  describe('shouldIncludeRentLine', () => {
    it('never includes a rent line on ownership tenancies', () => {
      expect(shouldIncludeRentLine('OWNERSHIP', 0n, 0)).toBe(false);
      expect(shouldIncludeRentLine('OWNERSHIP', 0n, 2)).toBe(false);
      expect(shouldIncludeRentLine('OWNERSHIP', 2_500_000n, 1)).toBe(false);
    });

    it('omits a KES 0 rent line on an occupancy invoice when other charge lines exist', () => {
      expect(shouldIncludeRentLine('OCCUPANCY', 0n, 1)).toBe(false);
      expect(shouldIncludeRentLine('OCCUPANCY', 0n, 2)).toBe(false);
    });

    it('keeps the rent line when rent > 0 or when a KES 0 occupancy has no other lines', () => {
      expect(shouldIncludeRentLine('OCCUPANCY', 0n, 0)).toBe(true);
      expect(shouldIncludeRentLine('OCCUPANCY', 3_000_000n, 0)).toBe(true);
      expect(shouldIncludeRentLine('OCCUPANCY', 3_000_000n, 3)).toBe(true);
    });
  });

  describe('shouldSkipMonthlyInvoice', () => {
    it('skips empty ownership invoices and keeps occupancy behaviour unchanged', () => {
      expect(shouldSkipMonthlyInvoice('OWNERSHIP', 0)).toBe(true);
      expect(shouldSkipMonthlyInvoice('OWNERSHIP', 1)).toBe(false);
      expect(shouldSkipMonthlyInvoice('OCCUPANCY', 0)).toBe(false);
      expect(shouldSkipMonthlyInvoice('OCCUPANCY', 2)).toBe(false);
    });
  });

  describe('pickUnitReferenceTenant', () => {
    it('prefers the current occupant when a unit has both an owner and an occupant', () => {
      expect(
        pickUnitReferenceTenant([
          { kind: 'OWNERSHIP', tenantId: 'owner-1' },
          { kind: 'OCCUPANCY', tenantId: 'tenant-1' },
        ]),
      ).toBe('tenant-1');
    });

    it('falls back to the unit owner when no one lives in the unit', () => {
      expect(pickUnitReferenceTenant([{ kind: 'OWNERSHIP', tenantId: 'owner-1' }])).toBe('owner-1');
    });

    it('returns the occupant on a standard rental unit and null when empty with no owner', () => {
      expect(pickUnitReferenceTenant([{ kind: 'OCCUPANCY', tenantId: 'tenant-2' }])).toBe(
        'tenant-2',
      );
      expect(pickUnitReferenceTenant([])).toBeNull();
    });
  });
});

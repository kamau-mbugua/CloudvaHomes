import { describe, expect, it } from 'vitest';
import { systemRoleDefaults } from './permissions.js';

describe('gate permissions and Guard system role defaults', () => {
  it('gives LANDLORD and AGENCY a GUARD role with only its three permissions', () => {
    for (const kind of ['LANDLORD', 'AGENCY'] as const) {
      const defaults = systemRoleDefaults(kind);
      expect(defaults.GUARD).toBeDefined();
      expect([...defaults.GUARD!.permissions].sort()).toEqual([
        'gate:record',
        'gate:view',
        'properties:view',
      ]);
      expect(defaults.OWNER.permissions).toEqual(
        expect.arrayContaining(['gate:view', 'gate:record']),
      );
      expect(defaults.MANAGER.permissions).toEqual(
        expect.arrayContaining(['gate:view', 'gate:record']),
      );
      expect(defaults.CARETAKER.permissions).toEqual(
        expect.arrayContaining(['gate:view', 'gate:record']),
      );
      expect(defaults.ACCOUNTANT.permissions).not.toContain('gate:view');
      expect(defaults.ACCOUNTANT.permissions).not.toContain('gate:record');
    }
  });

  it('gives HOST no GUARD role and no gate permissions anywhere', () => {
    const host = systemRoleDefaults('HOST');
    expect(host.GUARD).toBeUndefined();
    for (const role of Object.values(host)) {
      if (!role) continue;
      expect(role.permissions).not.toContain('gate:view');
      expect(role.permissions).not.toContain('gate:record');
    }
  });
});

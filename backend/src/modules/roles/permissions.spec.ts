import {
  ALL_PERMISSIONS,
  isKnownPermission,
  PERMISSION_CATALOGUE,
  SYSTEM_ROLE_DEFAULTS,
  systemRoleDefaults,
} from './permissions.js';

describe('permission catalogue', () => {
  it('has unique resource:action keys', () => {
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
    for (const key of ALL_PERMISSIONS) expect(key).toMatch(/^[a-z-]+:[a-z]+$/);
    expect(PERMISSION_CATALOGUE.every((g) => g.permissions.length > 0)).toBe(true);
  });

  it('system role defaults only use known permissions', () => {
    for (const role of Object.values(SYSTEM_ROLE_DEFAULTS)) {
      expect(role.permissions.filter((p) => !isKnownPermission(p))).toEqual([]);
    }
    for (const kind of ['LANDLORD', 'AGENCY', 'HOST'] as const) {
      for (const role of Object.values(systemRoleDefaults(kind))) {
        expect(role.permissions.filter((p) => !isKnownPermission(p))).toEqual([]);
      }
    }
  });

  it('keeps the dangerous permissions to the Owner (and Accountant for money)', () => {
    const manager = new Set<string>(SYSTEM_ROLE_DEFAULTS.MANAGER.permissions);
    for (const p of [
      'roles:update',
      'channels:manage',
      'remittances:approve',
      'remittances:pay',
      'payments:refund',
    ]) {
      expect(manager.has(p)).toBe(false);
    }
    const caretaker = new Set<string>(SYSTEM_ROLE_DEFAULTS.CARETAKER.permissions);
    expect([...caretaker].some((p) => /^(payments|invoices|channels|users|roles)/.test(p))).toBe(
      false,
    );
    // Maker–checker: the default accountant can pay remittances but not approve them.
    const accountant = new Set<string>(SYSTEM_ROLE_DEFAULTS.ACCOUNTANT.permissions);
    expect(accountant.has('remittances:pay')).toBe(true);
    expect(accountant.has('remittances:approve')).toBe(false);
  });

  it('Owner defaults to every permission', () => {
    expect([...SYSTEM_ROLE_DEFAULTS.OWNER.permissions].sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it('gives owners SMS management and managers/accountants SMS viewing, for every kind', () => {
    for (const kind of ['LANDLORD', 'AGENCY', 'HOST'] as const) {
      const r = systemRoleDefaults(kind);
      expect(r.OWNER.permissions).toEqual(expect.arrayContaining(['sms:view', 'sms:manage']));
      expect(r.MANAGER.permissions).toContain('sms:view');
      expect(r.MANAGER.permissions).not.toContain('sms:manage');
      expect(r.ACCOUNTANT.permissions).toContain('sms:view');
      expect(r.CARETAKER.permissions).not.toContain('sms:view');
    }
  });

  it('separates short-stay role defaults for HOST vs LANDLORD/AGENCY', () => {
    const hostDefaults = systemRoleDefaults('HOST');
    const hostCaretaker = new Set<string>(hostDefaults.CARETAKER.permissions);
    expect(hostCaretaker.has('bookings:update')).toBe(true);
    expect(hostCaretaker.has('stay-payments:view')).toBe(false);

    // HOST role defaults never gain vacancy or applicant permissions on any built-in role.
    for (const role of Object.values(hostDefaults)) {
      expect(
        role.permissions.some((p) => p.startsWith('vacancies:') || p.startsWith('applicants:')),
      ).toBe(false);
    }
    expect(hostDefaults.MANAGER.permissions).toEqual(
      expect.arrayContaining(['site:view', 'site:update']),
    );
    expect(hostDefaults.ACCOUNTANT.permissions).toContain('site:view');

    for (const kind of ['LANDLORD', 'AGENCY'] as const) {
      const r = systemRoleDefaults(kind);
      expect([...r.CARETAKER.permissions].some((p) => p.startsWith('bookings:'))).toBe(false);
      expect(r.MANAGER.permissions).toEqual(
        expect.arrayContaining([
          'site:view',
          'site:update',
          'vacancies:view',
          'vacancies:update',
          'applicants:view',
          'applicants:update',
        ]),
      );
      expect(r.CARETAKER.permissions).toContain('vacancies:view');
      expect(r.CARETAKER.permissions).not.toContain('vacancies:update');
      expect(r.CARETAKER.permissions).toEqual(
        expect.arrayContaining(['applicants:view', 'applicants:update']),
      );
      expect(r.CARETAKER.permissions).not.toContain('site:view');
      expect(r.CARETAKER.permissions).not.toContain('site:update');
      expect(r.ACCOUNTANT.permissions).toContain('vacancies:view');
      expect(r.ACCOUNTANT.permissions).not.toContain('vacancies:update');
      expect(r.ACCOUNTANT.permissions).not.toContain('applicants:view');
      expect(r.ACCOUNTANT.permissions).not.toContain('applicants:update');
      expect(r.ACCOUNTANT.permissions).not.toContain('site:view');
      expect(r.ACCOUNTANT.permissions).not.toContain('site:update');
    }
  });
});

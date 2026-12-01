import { describe, expect, it } from 'vitest';
import { tenancyActionLayout, tenantPrimaryAction, type ActionPermissions } from './actionLayout';

const ALL: ActionPermissions = { view: true, update: true, delete: true, invoice: true };

describe('tenancyActionLayout', () => {
  it('shows notice and move-out for an active tenancy, everything else in More, delete last', () => {
    const { buttons, menu } = tenancyActionLayout('ACTIVE', ALL);
    expect(buttons).toEqual(['notice', 'moveOut']);
    expect(menu).toEqual(['leasePdf', 'attachLease', 'inspectIn', 'renew', 'rentChange', 'noticePeriod', 'moveInInvoice', 'delete']);
  });

  it('shows move-out and change-notice while on notice; withdrawing notice goes in More', () => {
    const { buttons, menu } = tenancyActionLayout('NOTICE', ALL);
    expect(buttons).toEqual(['moveOut', 'changeNotice']);
    // No renewal or rent change for someone leaving: withdraw the notice first.
    expect(menu).toEqual(['withdrawNotice', 'leasePdf', 'attachLease', 'inspectIn', 'inspectOut', 'noticePeriod', 'moveInInvoice', 'delete']);
    // …but a change scheduled before the notice can still be opened to cancel it.
    expect(tenancyActionLayout('NOTICE', ALL, { pendingRentChanges: 1 }).menu).toContain('rentChange');
  });

  it('offers finalBill on an ended tenancy until issued or skipped', () => {
    expect(tenancyActionLayout('ENDED', ALL).buttons).toEqual(['finalBill']);
    expect(tenancyActionLayout('ENDED', ALL, { finalBillDone: true }).buttons).toEqual([]);
    expect(tenancyActionLayout('ENDED', { ...ALL, invoice: false }).buttons).toEqual([]);
  });

  it('offers waiving short-notice rent while it applies, even after move-out', () => {
    expect(tenancyActionLayout('NOTICE', ALL, { shortNotice: true }).menu).toContain('waiveShortNotice');
    expect(tenancyActionLayout('ENDED', ALL, { shortNotice: true }).menu).toContain('waiveShortNotice');
    expect(tenancyActionLayout('NOTICE', ALL).menu).not.toContain('waiveShortNotice');
    expect(tenancyActionLayout('ENDED', { ...ALL, update: false }, { shortNotice: true }).menu).not.toContain('waiveShortNotice');
  });

  it('offers only the lease PDF on an ended tenancy for someone who can only view', () => {
    expect(tenancyActionLayout('ENDED', { view: true, update: false, delete: false, invoice: false }))
      .toEqual({ buttons: [], menu: ['leasePdf', 'inspectIn', 'inspectOut'] });
  });

  it('lets a viewer open an attached signed lease', () => {
    expect(tenancyActionLayout('ENDED', { view: true, update: false, delete: false, invoice: false }, { hasSignedLease: true }).menu)
      .toEqual(['leasePdf', 'attachLease', 'inspectIn', 'inspectOut']);
  });

  it('leaves out what the person may not do', () => {
    const { buttons, menu } = tenancyActionLayout('ACTIVE', { view: true, update: false, delete: false, invoice: false });
    expect(buttons).toEqual([]);
    expect(menu).toEqual(['leasePdf', 'inspectIn']);
    expect(tenancyActionLayout('ACTIVE', { ...ALL, delete: false }).menu).not.toContain('delete');
  });

  it('never shows more than two buttons', () => {
    for (const status of ['ACTIVE', 'NOTICE', 'ENDED'] as const) {
      expect(tenancyActionLayout(status, ALL).buttons.length).toBeLessThanOrEqual(2);
    }
  });

  it('hides occupancy actions on ownership tenancies, while offering finalBill on ended ownerships until issued or skipped', () => {
    expect(tenancyActionLayout('ACTIVE', ALL, { kind: 'OWNERSHIP' })).toEqual({
      buttons: [],
      menu: ['delete'],
    });
    expect(tenancyActionLayout('ENDED', ALL, { kind: 'OWNERSHIP' })).toEqual({
      buttons: ['finalBill'],
      menu: ['delete'],
    });
    expect(tenancyActionLayout('ENDED', ALL, { kind: 'OWNERSHIP', finalBillDone: true })).toEqual({
      buttons: [],
      menu: ['delete'],
    });
    expect(
      tenancyActionLayout('ACTIVE', { ...ALL, delete: false }, { kind: 'OWNERSHIP' }),
    ).toEqual({
      buttons: [],
      menu: [],
    });
  });
});

describe('tenantPrimaryAction', () => {
  it('is Record payment for a current tenant and Move in otherwise', () => {
    expect(tenantPrimaryAction('CURRENT')).toBe('recordPayment');
    expect(tenantPrimaryAction('PAST')).toBe('moveIn');
    expect(tenantPrimaryAction('PROSPECT')).toBe('moveIn');
  });
});

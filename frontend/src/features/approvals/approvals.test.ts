import { describe, expect, it } from 'vitest';
import { ORG_NAV, destinations, filterNav } from '../../app/navigation';
import { actionLink } from '../reports/rules';
import {
  APPROVALS_NAV_PERMISSIONS,
  MAX_APPROVAL_MIN_AMOUNT,
  PENDING_APPROVAL_STEP,
  approvalStaffWarning,
  approvalsPendingLabel,
  describeApprovalRule,
  formatPendingApprovalAmount,
  minAmountToInput,
  parseApprovalMinInput,
  visibleApprovalRuleKinds,
} from './approvalRules';

describe('visibleApprovalRuleKinds', () => {
  it('shows remittances to agencies, rent rules to landlords, and books unlock to every org kind', () => {
    expect(visibleApprovalRuleKinds('AGENCY')).toEqual([
      'REMITTANCE',
      'DEPOSIT_REFUND',
      'WORK_ORDER',
      'BOOKS_UNLOCK',
    ]);
    expect(visibleApprovalRuleKinds('LANDLORD')).toEqual([
      'DEPOSIT_REFUND',
      'WORK_ORDER',
      'BOOKS_UNLOCK',
    ]);
    expect(visibleApprovalRuleKinds('HOST')).toEqual(['BOOKS_UNLOCK']);
    expect(visibleApprovalRuleKinds(null)).toEqual([]);
  });
});

describe('BOOKS_UNLOCK_APPROVE display on ApprovalsPage', () => {
  it('has step metadata with Asked by prefix and formats Amount as em-dash', () => {
    expect(PENDING_APPROVAL_STEP.BOOKS_UNLOCK_APPROVE).toEqual({
      label: 'Unlock books · Approve',
      actionLabel: 'Review & approve',
      byPrefix: 'Asked by',
    });
    expect(
      formatPendingApprovalAmount({ kind: 'BOOKS_UNLOCK_APPROVE', amount: 0 }),
    ).toBe('—');
    expect(
      formatPendingApprovalAmount({ kind: 'REMITTANCE_APPROVE', amount: 500_000 }),
    ).toContain('5,000');
  });
});

describe('parseApprovalMinInput and minAmountToInput', () => {
  it('converts blank and zero to 0 minor units (every amount) and round-trips positive amounts', () => {
    expect(parseApprovalMinInput('')).toEqual({ ok: true, minAmount: 0 });
    expect(parseApprovalMinInput('   ')).toEqual({ ok: true, minAmount: 0 });
    expect(parseApprovalMinInput('0')).toEqual({ ok: true, minAmount: 0 });
    expect(parseApprovalMinInput('50,000')).toEqual({ ok: true, minAmount: 5_000_000 });
    expect(parseApprovalMinInput('KES 1,250.50')).toEqual({ ok: true, minAmount: 125_050 });
    expect(parseApprovalMinInput('1,000,000,000')).toEqual({
      ok: true,
      minAmount: MAX_APPROVAL_MIN_AMOUNT,
    });

    expect(minAmountToInput(0)).toBe('');
    expect(minAmountToInput(null)).toBe('');
    expect(minAmountToInput(5_000_000)).toBe('50,000');
    expect(minAmountToInput(125_050)).toBe('1,250.50');
  });

  it('rejects negatives, more than two decimals, malformed numbers, and amounts over KES 1 billion', () => {
    expect(parseApprovalMinInput('-100').ok).toBe(false);
    expect(parseApprovalMinInput('10.125').ok).toBe(false);
    expect(parseApprovalMinInput('abc').ok).toBe(false);
    expect(parseApprovalMinInput('1,000,000,000.01')).toEqual({
      ok: false,
      error: 'Enter an amount up to KES 1,000,000,000.',
    });
  });
});

describe('describeApprovalRule and approvalStaffWarning', () => {
  it('describes off, every-amount, and threshold rules', () => {
    expect(describeApprovalRule(null)).toContain('Off');
    expect(describeApprovalRule({ minAmount: 0 })).toBe('On for every amount.');
    expect(describeApprovalRule({ minAmount: 5_000_000 })).toBe(
      'On for amounts of KES 50,000.00 and above.',
    );
  });

  it('warns only when fewer than two people can approve or release', () => {
    expect(approvalStaffWarning({ peopleWhoCanApprove: 2, peopleWhoCanRelease: 2 })).toBeNull();
    expect(approvalStaffWarning({ peopleWhoCanApprove: 3, peopleWhoCanRelease: 2 })).toBeNull();
    expect(approvalStaffWarning({ peopleWhoCanApprove: 1, peopleWhoCanRelease: 1 })).toContain(
      'Only 1 person can approve and 1 person can pay.',
    );
    expect(approvalStaffWarning({ peopleWhoCanApprove: 1, peopleWhoCanRelease: 2 })).toContain(
      'Only 1 person can approve.',
    );
    expect(approvalStaffWarning({ peopleWhoCanApprove: 2, peopleWhoCanRelease: 0 })).toContain(
      'Only 0 people can pay.',
    );
  });
});

describe('approvalsPendingLabel and dashboard actionLink', () => {
  it('formats singular and plural dashboard wording with the KES total', () => {
    expect(approvalsPendingLabel(1, 3_800_000)).toBe('1 approval waiting for you (KES 38,000.00)');
    expect(approvalsPendingLabel(4, 12_300_000)).toBe(
      '4 approvals waiting for you (KES 123,000.00)',
    );
    const link = actionLink('APPROVALS_PENDING', { amount: 5_000_000 });
    expect(link.to).toBe('/app/approvals');
    expect(link.inlineAmount).toBe(true);
    expect(link.label(2)).toBe('2 approvals waiting for you (KES 50,000.00)');
  });
});

describe('menu visibility for Approvals', () => {
  const hasApprovals = (perms: string[], kind: 'AGENCY' | 'LANDLORD' | 'HOST' = 'AGENCY') =>
    destinations(filterNav(ORG_NAV, perms, kind)).some((d) => d.to === '/app/approvals');

  it('shows Approvals in the menu for each of the three approval permissions on agencies and landlords, and hides it otherwise', () => {
    for (const perm of APPROVALS_NAV_PERMISSIONS) {
      expect(hasApprovals([perm], 'AGENCY')).toBe(true);
      expect(hasApprovals([perm], 'LANDLORD')).toBe(true);
      expect(hasApprovals([perm], 'HOST')).toBe(true);
    }

    expect(hasApprovals([], 'AGENCY')).toBe(false);
    expect(hasApprovals(['payments:view', 'remittances:view', 'settings:view', 'tenancies:view'], 'AGENCY')).toBe(
      false,
    );
  });
});

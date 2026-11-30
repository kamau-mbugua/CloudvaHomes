import { describe, expect, it } from 'vitest';
import {
  checkDeductions, checkDisputeReason, draftTotals, isEditable, isOpenWithTenant, settlementOutcome,
  staffStatusText, tenantStatusText,
} from './settlement';

// 2026-11-26T21:30Z is already 27 Nov in Nairobi (UTC+3).
const LATE = '2026-11-26T21:30:00.000Z';

describe('settlementOutcome', () => {
  it('shows the refund, or what is still owed when deductions exceed the deposit', () => {
    expect(settlementOutcome({ refundDue: 3_000_000, stillOwed: 0 })).toBe('Refund due: KES 30,000.00');
    expect(settlementOutcome({ refundDue: 0, stillOwed: 25_000 })).toBe('Still owed: KES 250.00');
    expect(settlementOutcome({ refundDue: 0, stillOwed: 0 })).toBe('Refund due: KES 0.00');
  });
});

describe('status texts', () => {
  it('describes each status for staff, using the Nairobi day', () => {
    expect(staffStatusText({ status: 'DRAFT', sentAt: null, respondedAt: null })).toMatch(/^Draft/);
    expect(staffStatusText({ status: 'SENT_TO_TENANT', sentAt: LATE, respondedAt: null })).toBe(
      'Sent to the tenant on 27 Nov 2026. Waiting for their answer.',
    );
    expect(staffStatusText({ status: 'AGREED', sentAt: LATE, respondedAt: LATE })).toBe(
      'Agreed by the tenant on 27 Nov 2026.',
    );
    expect(staffStatusText({ status: 'DISPUTED', sentAt: LATE, respondedAt: LATE })).toBe(
      'The tenant raised a concern on 27 Nov 2026.',
    );
  });

  it('asks the tenant to answer only while it is with them', () => {
    expect(tenantStatusText({ status: 'SENT_TO_TENANT', respondedAt: null }, 'Acme')).toBeNull();
    expect(tenantStatusText({ status: 'AGREED', respondedAt: LATE }, 'Acme')).toBe('You agreed on 27 Nov 2026.');
    expect(tenantStatusText({ status: 'DISPUTED', respondedAt: LATE }, 'Acme')).toBe(
      'You raised a concern on 27 Nov 2026. Acme will be in touch.',
    );
  });

  it('knows when the one-step settle waits and when it can still be edited', () => {
    expect(isOpenWithTenant(null)).toBe(false);
    expect(isOpenWithTenant({ status: 'DRAFT' })).toBe(false);
    expect(['SENT_TO_TENANT', 'AGREED', 'DISPUTED'].map((status) => isOpenWithTenant({ status } as never))).toEqual([
      true, true, true,
    ]);
    expect(isEditable(null)).toBe(true);
    expect(isEditable({ status: 'DISPUTED' })).toBe(true);
    expect(isEditable({ status: 'APPROVED' })).toBe(false);
  });
});

describe('checkDeductions', () => {
  it('parses good lines and keeps their links', () => {
    expect(
      checkDeductions([
        { kind: 'DAMAGE', reason: ' Tile ', amount: '5,000', inspectionArea: 'Kitchen', photoUploadId: 'up-1' },
        { kind: 'UNPAID_INVOICE', reason: 'Water', amount: '300.50', invoiceId: 'inv-1' },
      ]),
    ).toEqual({
      ok: true,
      deductions: [
        { kind: 'DAMAGE', reason: 'Tile', amount: 500_000, inspectionArea: 'Kitchen', photoUploadId: 'up-1' },
        { kind: 'UNPAID_INVOICE', reason: 'Water', amount: 30_050, invoiceId: 'inv-1' },
      ],
    });
  });

  it('flags a missing reason and a zero or unreadable amount, per line', () => {
    const r = checkDeductions([
      { kind: 'CLEANING', reason: '', amount: '100' },
      { kind: 'OTHER', reason: 'x', amount: '0' },
      { kind: 'OTHER', reason: 'y', amount: 'abc' },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors[0]).toEqual({ reason: 'Give a reason.' });
      expect(r.errors[1]?.amount).toBe('Enter an amount above zero.');
      expect(r.errors[2]?.amount).toBeTruthy();
    }
  });

  it('refuses more than 50 lines', () => {
    const many = Array.from({ length: 51 }, () => ({ kind: 'OTHER' as const, reason: 'x', amount: '1' }));
    expect(checkDeductions(many)).toEqual({ ok: false, errors: {}, general: 'At most 50 lines.' });
  });
});

describe('draftTotals and checkDisputeReason', () => {
  it('totals the lines being typed against the deposit', () => {
    expect(draftTotals([{ kind: 'OTHER', reason: 'x', amount: '1,000' }, { kind: 'OTHER', reason: 'y', amount: '' }], 400_000)).toEqual({
      deductionsTotal: 100_000, refundDue: 300_000, stillOwed: 0,
    });
    expect(draftTotals([{ kind: 'OTHER', reason: 'x', amount: '5,000' }], 400_000).stillOwed).toBe(100_000);
  });

  it('needs 10 to 1000 characters for a concern', () => {
    expect(checkDisputeReason('Too short')).toBeTruthy();
    expect(checkDisputeReason('The tile was cracked before.')).toBeNull();
    expect(checkDisputeReason('x'.repeat(1001))).toBeTruthy();
  });
});

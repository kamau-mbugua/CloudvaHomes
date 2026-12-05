import { describe, expect, it } from 'vitest';
import { previewWithholding, vendorBillPayoutUi } from './vendorPayoutRules';

describe('previewWithholding', () => {
  it('computes gross, withheld and net matching server half-up rounding', () => {
    expect(previewWithholding(10_000_000, 300)).toEqual({
      gross: 10_000_000,
      withheld: 300_000,
      net: 9_700_000,
    });
    // Rounding edge: KES 333.33 at 3% = 999.99 cents -> 1,000 cents (KES 10.00)
    expect(previewWithholding(33_333, 300)).toEqual({
      gross: 33_333,
      withheld: 1_000,
      net: 32_333,
    });
  });

  it('returns 0 withheld when exempt or rate is 0', () => {
    expect(previewWithholding(10_000_000, 300, true)).toEqual({
      gross: 10_000_000,
      withheld: 0,
      net: 10_000_000,
    });
    expect(previewWithholding(10_000_000, 0, false)).toEqual({
      gross: 10_000_000,
      withheld: 0,
      net: 10_000_000,
    });
  });
});

describe('vendorBillPayoutUi', () => {
  it('hides Record paid and Void while a payout is PENDING or UNCERTAIN', () => {
    const pending = vendorBillPayoutUi({
      status: 'UNPAID',
      payout: {
        state: 'PENDING',
        amount: 9_700_000,
        maskedPhone: 'M-Pesa •••• 1234',
        receipt: null,
        resultDesc: null,
        createdAt: '2026-12-05T09:00:00Z',
      },
      canSendPayout: false,
      canResolvePayout: false,
      canPay: false,
      canVoid: false,
    });
    expect(pending.hasOpenPayout).toBe(true);
    expect(pending.payoutDisplay).toEqual({ kind: 'SENDING', label: 'Sending…' });
    expect(pending.showRecordPaid).toBe(false);
    expect(pending.showVoid).toBe(false);
    expect(pending.showSendMpesa).toBe(false);

    const uncertain = vendorBillPayoutUi({
      status: 'UNPAID',
      payout: {
        state: 'UNCERTAIN',
        amount: 9_700_000,
        maskedPhone: 'M-Pesa •••• 1234',
        receipt: null,
        resultDesc: 'No answer from M-Pesa',
        createdAt: '2026-12-05T09:00:00Z',
      },
      canSendPayout: false,
      canResolvePayout: true,
      canPay: false,
      canVoid: false,
    });
    expect(uncertain.hasOpenPayout).toBe(true);
    expect(uncertain.payoutDisplay?.kind).toBe('UNCERTAIN');
    expect(uncertain.showResolvePayout).toBe(true);
    expect(uncertain.showRecordPaid).toBe(false);
    expect(uncertain.showVoid).toBe(false);
  });

  it('shows Failed reason and allows Pay by M-Pesa again when FAILED', () => {
    const failed = vendorBillPayoutUi({
      status: 'UNPAID',
      payout: {
        state: 'FAILED',
        amount: 9_700_000,
        maskedPhone: 'M-Pesa •••• 1234',
        receipt: null,
        resultDesc: 'Insufficient balance',
        createdAt: '2026-12-05T09:00:00Z',
      },
      canSendPayout: true,
      canResolvePayout: false,
      canPay: true,
      canVoid: true,
    });
    expect(failed.hasOpenPayout).toBe(false);
    expect(failed.payoutDisplay).toEqual({
      kind: 'FAILED',
      label: 'Failed',
      reason: 'Insufficient balance',
    });
    expect(failed.showSendMpesa).toBe(true);
    expect(failed.showRecordPaid).toBe(true);
    expect(failed.showVoid).toBe(true);
  });

  it('shows Paid receipt when SUCCESS', () => {
    const paid = vendorBillPayoutUi({
      status: 'PAID',
      payout: {
        state: 'SUCCESS',
        amount: 9_700_000,
        maskedPhone: 'M-Pesa •••• 1234',
        receipt: 'UA12345678',
        resultDesc: null,
        createdAt: '2026-12-05T09:00:00Z',
      },
      canSendPayout: false,
      canResolvePayout: false,
      canPay: false,
      canVoid: false,
    });
    expect(paid.payoutDisplay).toEqual({
      kind: 'PAID',
      label: 'Paid (UA12345678)',
      receipt: 'UA12345678',
    });
    expect(paid.showSendMpesa).toBe(false);
  });
});

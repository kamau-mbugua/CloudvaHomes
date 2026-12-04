import { describe, expect, it } from 'vitest';
import {
  computeQuoteLineMinor,
  computeQuoteTotals,
  evaluateQuoteDraft,
  formatWorkOrderKES,
  isDeclineFormValid,
  isNewWorkOrderFormValid,
  isVendorUpdateFormValid,
  workOrderDisplayAmount,
  workOrderStatusMeta,
} from './workOrderRules';
import type { WorkOrderStatus } from './types';

describe('workOrderRules', () => {
  it('maps every work order status to a label and badge tone', () => {
    const statuses: WorkOrderStatus[] = [
      'DRAFT',
      'SENT',
      'QUOTED',
      'APPROVED',
      'IN_PROGRESS',
      'DONE',
      'VERIFIED',
      'PAID',
      'CANCELLED',
    ];
    expect(statuses.map((s) => [s, workOrderStatusMeta(s).label, workOrderStatusMeta(s).tone])).toEqual([
      ['DRAFT', 'Draft', 'neutral'],
      ['SENT', 'Sent', 'warn'],
      ['QUOTED', 'Quoted', 'warn'],
      ['APPROVED', 'Approved', 'ok'],
      ['IN_PROGRESS', 'In progress', 'warn'],
      ['DONE', 'Done', 'ok'],
      ['VERIFIED', 'Verified', 'ok'],
      ['PAID', 'Paid', 'ok'],
      ['CANCELLED', 'Cancelled', 'neutral'],
    ]);
  });

  it('picks the displayed amount as approved, else quoted, else agreed', () => {
    expect(
      workOrderDisplayAmount({ approvedAmount: 300_000, quoteTotal: 250_000, agreedAmount: 200_000 }),
    ).toBe(300_000);
    expect(
      workOrderDisplayAmount({ approvedAmount: null, quoteTotal: 250_000, agreedAmount: 200_000 }),
    ).toBe(250_000);
    expect(
      workOrderDisplayAmount({ approvedAmount: null, quoteTotal: null, agreedAmount: 200_000 }),
    ).toBe(200_000);
    expect(
      workOrderDisplayAmount({ approvedAmount: null, quoteTotal: null, agreedAmount: null }),
    ).toBeNull();
  });

  it('formats amounts in compact KES 1,234 style', () => {
    expect(formatWorkOrderKES(123_400)).toBe('KES 1,234');
    expect(formatWorkOrderKES(123_450)).toBe('KES 1,234.50');
    expect(formatWorkOrderKES(0)).toBe('KES 0');
  });

  it('rounds line amounts and totals identically to the server (half up)', () => {
    expect(computeQuoteLineMinor(0.333, 100)).toBe(33);
    expect(computeQuoteLineMinor(0.335, 100)).toBe(34);
    expect(computeQuoteLineMinor('1.5', 1000)).toBe(1500);
    expect(computeQuoteLineMinor(2, 250)).toBe(500);

    const totals = computeQuoteTotals([
      { quantity: 1.5, unitAmount: 1000 },
      { quantity: 2, unitAmount: 250 },
      { quantity: '0.333', unitAmount: 100 },
      { quantity: '0.335', unitAmount: 100 },
    ]);
    expect(totals).toEqual({
      lineAmounts: [1500, 500, 33, 34],
      total: 2067,
      valid: true,
    });
  });

  it('rejects invalid quantities, negative unit prices, >30 lines, and lines over the cap', () => {
    expect(computeQuoteLineMinor(0, 100)).toBeNull();
    expect(computeQuoteLineMinor(-1, 100)).toBeNull();
    expect(computeQuoteLineMinor(1, -100)).toBeNull();

    expect(
      computeQuoteTotals([{ quantity: 2, unitAmount: 600_000_000 }]).valid,
    ).toBe(false);

    const thirtyOne = Array.from({ length: 31 }, () => ({ quantity: 1, unitAmount: 100 }));
    expect(computeQuoteTotals(thirtyOne).valid).toBe(false);
  });

  it('validates new work order, quote, update and decline forms', () => {
    expect(
      isNewWorkOrderFormValid({
        vendorId: '',
        quoteRequired: true,
        agreedAmountShillings: '',
        instructions: '',
      }).valid,
    ).toBe(false);

    expect(
      isNewWorkOrderFormValid({
        vendorId: 'v-1',
        quoteRequired: true,
        agreedAmountShillings: '',
        instructions: 'Check kitchen tap',
      }),
    ).toEqual({ valid: true });

    expect(
      isNewWorkOrderFormValid({
        vendorId: 'v-1',
        quoteRequired: false,
        agreedAmountShillings: '',
        instructions: '',
      }).valid,
    ).toBe(false);

    expect(
      isNewWorkOrderFormValid({
        vendorId: 'v-1',
        quoteRequired: false,
        agreedAmountShillings: '1,250',
        instructions: '',
      }),
    ).toEqual({ valid: true, agreedAmountMinor: 125_000 });

    const draftOk = evaluateQuoteDraft([
      { description: 'Pipe', quantity: '1.5', unitPriceShillings: '10' },
      { description: 'Tape', quantity: '2', unitPriceShillings: '2.50' },
    ]);
    expect(draftOk.valid).toBe(true);
    expect(draftOk.total).toBe(2000);

    const draftOverCap = evaluateQuoteDraft([
      { description: 'Tower', quantity: '2', unitPriceShillings: '6000000' },
    ]);
    expect(draftOverCap.valid).toBe(false);

    expect(isVendorUpdateFormValid({ note: '   ', photoUploadIds: [] })).toBe(false);
    expect(isVendorUpdateFormValid({ note: 'Parts bought', photoUploadIds: [] })).toBe(true);
    expect(isVendorUpdateFormValid({ note: '', photoUploadIds: ['u-1'] })).toBe(true);

    expect(isDeclineFormValid('   ')).toBe(false);
    expect(isDeclineFormValid('Out of town this week')).toBe(true);
    expect(isDeclineFormValid('x'.repeat(501))).toBe(false);
  });
});

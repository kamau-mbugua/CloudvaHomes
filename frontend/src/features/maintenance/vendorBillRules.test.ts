import { describe, expect, it } from 'vitest';
import {
  isTenantInvoiceCleared,
  validateKraPin,
  validateVerifyAmounts,
  vendorBillActions,
  verifyPayerOptions,
  verifySummaryLine,
} from './vendorBillRules';

describe('vendorBillRules', () => {
  it('picks payer options based on organisation kind, tenancy, and property mode', () => {
    expect(
      verifyPayerOptions({ orgKind: 'AGENCY', hasTenancy: true, propertyMode: 'ESTATE' }),
    ).toEqual([
      { value: 'OWNER', label: 'Landlord (deducted from their payout)' },
      { value: 'TENANT', label: 'Tenant' },
      { value: 'FUND', label: 'Estate fund' },
    ]);

    expect(
      verifyPayerOptions({ orgKind: 'LANDLORD', hasTenancy: false, propertyMode: 'RENTAL' }),
    ).toEqual([{ value: 'OWNER', label: 'Your organisation' }]);

    expect(
      verifyPayerOptions({ orgKind: 'LANDLORD', hasTenancy: true, propertyMode: 'SECTIONAL' }).map(
        (o) => o.value,
      ),
    ).toEqual(['OWNER', 'TENANT', 'FUND']);
  });

  it('builds accurate summary lines for 0-amount, OWNER, TENANT, and FUND', () => {
    expect(
      verifySummaryLine({ billAmountMinor: 0, payer: 'OWNER', vendorName: 'Kamau Plumbing' }),
    ).toContain('no expense and no vendor bill');

    expect(
      verifySummaryLine({
        billAmountMinor: 200_000,
        payer: 'OWNER',
        vendorName: 'Kamau Plumbing',
        orgKind: 'AGENCY',
      }),
    ).toContain('deducted from the landlord’s payout');

    expect(
      verifySummaryLine({
        billAmountMinor: 200_000,
        payer: 'TENANT',
        vendorName: 'Kamau Plumbing',
        tenantAmountMinor: 150_000,
      }),
    ).toContain('invoices the tenant KES 1,500.00');

    expect(
      verifySummaryLine({
        billAmountMinor: 200_000,
        payer: 'FUND',
        vendorName: 'Kamau Plumbing',
        fundName: 'Sinking Fund',
      }),
    ).toContain('from Sinking Fund');
  });

  it('validates billAmount and tenantAmount bounds', () => {
    expect(
      validateVerifyAmounts({
        billAmountShillings: '2500',
        approvedCapMinor: 200_000,
        payer: 'OWNER',
        fundId: '',
        tenantAmountShillings: '',
      }).valid,
    ).toBe(false);

    expect(
      validateVerifyAmounts({
        billAmountShillings: '0',
        approvedCapMinor: 200_000,
        payer: 'FUND',
        fundId: '',
        tenantAmountShillings: '',
      }),
    ).toEqual({ valid: true, billAmountMinor: 0 });

    expect(
      validateVerifyAmounts({
        billAmountShillings: '2000',
        approvedCapMinor: 200_000,
        payer: 'FUND',
        fundId: '',
        tenantAmountShillings: '',
      }).valid,
    ).toBe(false);

    expect(
      validateVerifyAmounts({
        billAmountShillings: '2000',
        approvedCapMinor: 200_000,
        payer: 'TENANT',
        fundId: '',
        tenantAmountShillings: '0',
      }).valid,
    ).toBe(false);

    expect(
      validateVerifyAmounts({
        billAmountShillings: '2000',
        approvedCapMinor: 200_000,
        payer: 'TENANT',
        fundId: '',
        tenantAmountShillings: '2500',
      }).valid,
    ).toBe(false);

    expect(
      validateVerifyAmounts({
        billAmountShillings: '2000',
        approvedCapMinor: 200_000,
        payer: 'TENANT',
        fundId: '',
        tenantAmountShillings: '1500',
      }),
    ).toEqual({ valid: true, billAmountMinor: 200_000, tenantAmountMinor: 150_000 });
  });

  it('validates and normalises KRA PINs', () => {
    expect(validateKraPin('')).toEqual({ valid: true, normalized: null });
    expect(validateKraPin('  a001234567z ')).toEqual({ valid: true, normalized: 'A001234567Z' });
    expect(validateKraPin('12345').valid).toBe(false);
    expect(validateKraPin('AA01234567Z').valid).toBe(false);
  });

  it('decides which vendor bill buttons show based on status, permission, and invoice clearance', () => {
    expect(isTenantInvoiceCleared({ status: 'ISSUED', total: 1000, creditedAmount: 0 })).toBe(false);
    expect(isTenantInvoiceCleared({ status: 'VOID', total: 1000, creditedAmount: 0 })).toBe(true);
    expect(isTenantInvoiceCleared({ status: 'PAID', total: 1000, creditedAmount: 1000 })).toBe(true);

    expect(
      vendorBillActions({
        status: 'UNPAID',
        canUpdateExpenses: true,
        tenantInvoice: { status: 'ISSUED', total: 1000, creditedAmount: 0 },
      }),
    ).toEqual({ showPay: true, showVoid: false, voidBlockedByInvoice: true });

    expect(
      vendorBillActions({
        status: 'UNPAID',
        canUpdateExpenses: true,
        tenantInvoice: { status: 'PAID', total: 1000, creditedAmount: 1000 },
      }),
    ).toEqual({ showPay: true, showVoid: true, voidBlockedByInvoice: false });

    expect(
      vendorBillActions({ status: 'PAID', canUpdateExpenses: true }),
    ).toEqual({ showPay: false, showVoid: false, voidBlockedByInvoice: false });

    expect(
      vendorBillActions({ status: 'UNPAID', canUpdateExpenses: false }),
    ).toEqual({ showPay: false, showVoid: false, voidBlockedByInvoice: false });
  });
});

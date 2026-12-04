import { formatKES, parseAmount } from '../../lib/money';
import { isEstatePropertyMode } from '../portfolio/estate';
import type { PropertyMode } from '../portfolio/types';
import type { VendorBillStatus, WorkOrderPayer } from './types';

export const KRA_PIN_PATTERN = /^[A-Za-z]\d{9}[A-Za-z]$/;

export interface PayerOption {
  value: WorkOrderPayer;
  label: string;
}

/** Which payer options show in the Verify dialog. */
export function verifyPayerOptions(input: {
  orgKind: 'LANDLORD' | 'AGENCY' | 'HOST' | string | undefined;
  hasTenancy: boolean;
  propertyMode?: PropertyMode | string | null;
}): PayerOption[] {
  const options: PayerOption[] = [
    {
      value: 'OWNER',
      label:
        input.orgKind === 'AGENCY'
          ? 'Landlord (deducted from their payout)'
          : 'Your organisation',
    },
  ];
  if (input.hasTenancy) {
    options.push({ value: 'TENANT', label: 'Tenant' });
  }
  if (isEstatePropertyMode(input.propertyMode)) {
    options.push({ value: 'FUND', label: 'Estate fund' });
  }
  return options;
}

/** Human-readable preview of what verifying the work order will record. */
export function verifySummaryLine(input: {
  billAmountMinor: number;
  payer: WorkOrderPayer;
  vendorName: string;
  tenantAmountMinor?: number | null;
  fundName?: string | null;
  orgKind?: string;
}): string {
  if (input.billAmountMinor <= 0) {
    return 'Verifies the work order with no expense and no vendor bill.';
  }
  const billText = formatKES(input.billAmountMinor);
  if (input.payer === 'TENANT') {
    const tenantText = formatKES(input.tenantAmountMinor ?? input.billAmountMinor);
    return `Records a ${billText} repair expense, a vendor bill to ${input.vendorName}, and invoices the tenant ${tenantText}.`;
  }
  if (input.payer === 'FUND') {
    const fromFund = input.fundName ? ` from ${input.fundName}` : ' from the selected fund';
    return `Records a ${billText} repair expense${fromFund} and a vendor bill to ${input.vendorName}.`;
  }
  const ownerNote =
    input.orgKind === 'AGENCY' ? ' (deducted from the landlord’s payout)' : '';
  return `Records a ${billText} repair expense${ownerNote} and a vendor bill to ${input.vendorName}.`;
}

/** Validates bill amount (0 … approvedCap) and optional tenant amount (1 … billAmount). */
export function validateVerifyAmounts(input: {
  billAmountShillings: string;
  approvedCapMinor: number;
  payer: WorkOrderPayer;
  fundId: string;
  tenantAmountShillings: string;
}): {
  valid: boolean;
  billAmountMinor?: number;
  tenantAmountMinor?: number;
  error?: string;
} {
  const parsedBill = parseAmount(input.billAmountShillings);
  if (!parsedBill.ok) {
    return { valid: false, error: parsedBill.error };
  }
  if (parsedBill.minor > input.approvedCapMinor) {
    return { valid: false, error: 'Bill amount cannot be more than the approved amount.' };
  }
  if (parsedBill.minor === 0) {
    return { valid: true, billAmountMinor: 0 };
  }
  if (input.payer === 'FUND' && !input.fundId.trim()) {
    return { valid: false, error: 'Choose an active fund.' };
  }
  if (input.payer === 'TENANT') {
    const parsedTenant = parseAmount(input.tenantAmountShillings);
    if (!parsedTenant.ok) {
      return { valid: false, error: parsedTenant.error };
    }
    if (parsedTenant.minor < 1 || parsedTenant.minor > parsedBill.minor) {
      return {
        valid: false,
        error: 'Tenant amount must be between KES 0.01 and the bill amount.',
      };
    }
    return {
      valid: true,
      billAmountMinor: parsedBill.minor,
      tenantAmountMinor: parsedTenant.minor,
    };
  }
  return { valid: true, billAmountMinor: parsedBill.minor };
}

/** Validates an optional KRA PIN (blank is valid and clears the stored PIN). */
export function validateKraPin(raw: string): { valid: boolean; normalized: string | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: null };
  if (!KRA_PIN_PATTERN.test(trimmed)) {
    return { valid: false, normalized: null, error: 'Enter a valid KRA PIN, e.g. A123456789Z.' };
  }
  return { valid: true, normalized: trimmed.toUpperCase() };
}

/** Whether a tenant invoice linked to a vendor bill is cleared (VOID or fully credited). */
export function isTenantInvoiceCleared(
  inv: { status: string; total: number; creditedAmount: number } | null | undefined,
): boolean {
  if (!inv) return true;
  return inv.status === 'VOID' || inv.creditedAmount >= inv.total;
}

/** Which action buttons show for a vendor bill. */
export function vendorBillActions(input: {
  status: VendorBillStatus;
  canUpdateExpenses: boolean;
  tenantInvoice?: { status: string; total: number; creditedAmount: number } | null;
}): { showPay: boolean; showVoid: boolean; voidBlockedByInvoice: boolean } {
  const isUnpaid = input.status === 'UNPAID';
  const invoiceCleared = isTenantInvoiceCleared(input.tenantInvoice);
  return {
    showPay: input.canUpdateExpenses && isUnpaid,
    showVoid: input.canUpdateExpenses && isUnpaid && invoiceCleared,
    voidBlockedByInvoice: input.canUpdateExpenses && isUnpaid && !invoiceCleared,
  };
}

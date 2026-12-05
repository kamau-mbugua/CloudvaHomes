import type { VendorBillPayoutSummary, VendorBillStatus } from './types';

export const MIN_WITHHOLDING_RATE_BPS = 1;
export const MAX_WITHHOLDING_RATE_BPS = 3000;

/**
 * Computes withholding tax in integer minor units (cents), rounded half up to the cent:
 * `Math.floor((gross * rateBps + 5000) / 10000)`. Matches the server's `withholdingFor`.
 */
export function previewWithholding(
  grossMinor: number,
  rateBps: number,
  exempt = false,
): { gross: number; withheld: number; net: number } {
  const gross = Math.max(0, Math.trunc(grossMinor));
  if (exempt || gross <= 0 || rateBps <= 0) {
    return { gross, withheld: 0, net: gross };
  }
  const withheld = Math.floor((gross * Math.trunc(rateBps) + 5000) / 10000);
  return { gross, withheld, net: gross - withheld };
}

export type VendorBillPayoutDisplay =
  | { kind: 'SENDING'; label: string }
  | { kind: 'PAID'; label: string; receipt: string | null }
  | { kind: 'FAILED'; label: string; reason: string | null }
  | { kind: 'UNCERTAIN'; label: string; guidance: string }
  | null;

export interface VendorBillPayoutUi {
  payoutDisplay: VendorBillPayoutDisplay;
  hasOpenPayout: boolean;
  showSendMpesa: boolean;
  showResolvePayout: boolean;
  showRecordPaid: boolean;
  showVoid: boolean;
}

/**
 * Pure UI helper deciding payout status labels and which actions show on a vendor bill
 * (Bill box on MaintenancePage and Vendors → Bills).
 */
export function vendorBillPayoutUi(bill: {
  status: VendorBillStatus;
  payout?: VendorBillPayoutSummary | null;
  canSendPayout?: boolean;
  canResolvePayout?: boolean;
  canPay?: boolean;
  canVoid?: boolean;
}): VendorBillPayoutUi {
  const p = bill.payout ?? null;
  const hasOpenPayout = p?.state === 'PENDING' || p?.state === 'UNCERTAIN';

  let payoutDisplay: VendorBillPayoutDisplay = null;
  if (p?.state === 'PENDING') {
    payoutDisplay = { kind: 'SENDING', label: 'Sending…' };
  } else if (p?.state === 'SUCCESS') {
    payoutDisplay = {
      kind: 'PAID',
      label: p.receipt ? `Paid (${p.receipt})` : 'Paid',
      receipt: p.receipt,
    };
  } else if (p?.state === 'FAILED') {
    payoutDisplay = {
      kind: 'FAILED',
      label: 'Failed',
      reason: p.resultDesc,
    };
  } else if (p?.state === 'UNCERTAIN') {
    payoutDisplay = {
      kind: 'UNCERTAIN',
      label: 'Unconfirmed',
      guidance: 'Check the M-Pesa statement before resolving.',
    };
  }

  return {
    payoutDisplay,
    hasOpenPayout,
    showSendMpesa: Boolean(bill.canSendPayout) && bill.status === 'UNPAID' && !hasOpenPayout,
    showResolvePayout: Boolean(bill.canResolvePayout) && p?.state === 'UNCERTAIN',
    showRecordPaid: bill.status === 'UNPAID' && !hasOpenPayout && bill.canPay !== false,
    showVoid: bill.status === 'UNPAID' && !hasOpenPayout && bill.canVoid !== false,
  };
}

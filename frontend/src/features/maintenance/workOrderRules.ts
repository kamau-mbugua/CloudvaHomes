import { minorToInput, parseAmount } from '../../lib/money';
import type { WorkOrderStatus } from './types';

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'neutral';

export const MAX_WORK_ORDER_LINE_MINOR = 1_000_000_000;
export const MAX_WORK_ORDER_QUOTE_LINES = 30;

const POSITIVE_QUANTITY = /^\d{1,11}(\.\d{1,3})?$/;

const STATUS_META: Record<WorkOrderStatus, { label: string; tone: BadgeTone; summary: string }> = {
  DRAFT: {
    label: 'Draft',
    tone: 'neutral',
    summary: 'Not sent to the vendor yet.',
  },
  SENT: {
    label: 'Sent',
    tone: 'warn',
    summary: 'Waiting for your response.',
  },
  QUOTED: {
    label: 'Quoted',
    tone: 'warn',
    summary: 'Quote sent — waiting for approval.',
  },
  APPROVED: {
    label: 'Approved',
    tone: 'ok',
    summary: 'Quote approved — ready to start work.',
  },
  IN_PROGRESS: {
    label: 'In progress',
    tone: 'warn',
    summary: 'Work is underway.',
  },
  DONE: {
    label: 'Done',
    tone: 'ok',
    summary: 'Marked done — waiting for the property manager to verify.',
  },
  VERIFIED: {
    label: 'Verified',
    tone: 'ok',
    summary: 'Work verified complete.',
  },
  PAID: {
    label: 'Paid',
    tone: 'ok',
    summary: 'Paid.',
  },
  CANCELLED: {
    label: 'Cancelled',
    tone: 'neutral',
    summary: 'This work order has been cancelled.',
  },
};

export function workOrderStatusMeta(status: WorkOrderStatus): {
  label: string;
  tone: BadgeTone;
  badgeClass: string;
  summary: string;
} {
  const meta = STATUS_META[status] ?? {
    label: status,
    tone: 'neutral' as const,
    summary: '',
  };
  return {
    ...meta,
    badgeClass: `ad__badge ad__badge--${meta.tone}`,
  };
}

/** Formats minor units in compact KES form: 123400 → "KES 1,234", 123450 → "KES 1,234.50". */
export function formatWorkOrderKES(minor: number): string {
  const negative = minor < 0;
  return `${negative ? '-' : ''}KES ${minorToInput(Math.abs(minor))}`;
}

/** Amount shown on a work order row: approved, else quoted, else agreed. */
export function workOrderDisplayAmount(wo: {
  approvedAmount: number | null;
  quoteTotal: number | null;
  agreedAmount: number | null;
}): number | null {
  if (wo.approvedAmount !== null && wo.approvedAmount !== undefined) return wo.approvedAmount;
  if (wo.quoteTotal !== null && wo.quoteTotal !== undefined) return wo.quoteTotal;
  if (wo.agreedAmount !== null && wo.agreedAmount !== undefined) return wo.agreedAmount;
  return null;
}

/** Parses a positive quantity (up to 3 decimal places) into exact thousandths ("milli"). */
export function parseQuantityMilli(raw: number | string): bigint | null {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw.trim();
  } else {
    return null;
  }
  if (!POSITIVE_QUANTITY.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const milli = BigInt(whole ?? '0') * 1000n + BigInt(frac.padEnd(3, '0'));
  return milli > 0n ? milli : null;
}

/**
 * Exact server-matching line calculation: round(quantity × unitAmount) half up to whole minor units.
 * Returns null if inputs are invalid.
 */
export function computeQuoteLineMinor(
  quantity: number | string,
  unitAmountMinor: number,
): number | null {
  const milli = parseQuantityMilli(quantity);
  if (
    milli === null ||
    !Number.isInteger(unitAmountMinor) ||
    !Number.isSafeInteger(unitAmountMinor) ||
    unitAmountMinor < 0
  ) {
    return null;
  }
  const amount = (milli * BigInt(unitAmountMinor) + 500n) / 1000n;
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(amount);
}

/** Computes line amounts and running total from minor-unit line inputs. */
export function computeQuoteTotals(
  lines: readonly { quantity: number | string; unitAmount: number }[],
): { lineAmounts: (number | null)[]; total: number; valid: boolean } {
  if (lines.length < 1 || lines.length > MAX_WORK_ORDER_QUOTE_LINES) {
    return { lineAmounts: [], total: 0, valid: false };
  }
  let total = 0;
  let valid = true;
  const lineAmounts = lines.map((l) => {
    const amt = computeQuoteLineMinor(l.quantity, l.unitAmount);
    if (amt === null || amt > MAX_WORK_ORDER_LINE_MINOR) {
      valid = false;
      return amt;
    }
    total += amt;
    return amt;
  });
  return { lineAmounts, total, valid };
}

export interface QuoteLineFormDraft {
  description: string;
  quantity: string;
  unitPriceShillings: string;
}

/** Validates the vendor's quote form (shilling unit prices) and builds the API payload lines. */
export function evaluateQuoteDraft(
  lines: readonly QuoteLineFormDraft[],
  note = '',
): {
  valid: boolean;
  lineAmounts: (number | null)[];
  total: number;
  payloadLines: { description: string; quantity: string; unitAmount: number }[];
  error: string | null;
} {
  if (lines.length < 1 || lines.length > MAX_WORK_ORDER_QUOTE_LINES) {
    return {
      valid: false,
      lineAmounts: [],
      total: 0,
      payloadLines: [],
      error: `Enter between 1 and ${MAX_WORK_ORDER_QUOTE_LINES} lines.`,
    };
  }
  if (note.trim().length > 2000) {
    return {
      valid: false,
      lineAmounts: [],
      total: 0,
      payloadLines: [],
      error: 'Keep the quote note to 2,000 characters or fewer.',
    };
  }

  let total = 0;
  let firstError: string | null = null;
  const lineAmounts: (number | null)[] = [];
  const payloadLines: { description: string; quantity: string; unitAmount: number }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const desc = l.description.trim();
    const milli = parseQuantityMilli(l.quantity);
    const parsedPrice = parseAmount(l.unitPriceShillings);

    if (!desc || desc.length > 200) {
      firstError ??= `Line ${i + 1}: enter a description (1–200 characters).`;
    }
    if (milli === null) {
      firstError ??= `Line ${i + 1}: enter a quantity greater than 0 (up to 3 decimals).`;
    }
    if (!parsedPrice.ok) {
      firstError ??= `Line ${i + 1}: ${parsedPrice.error}`;
    }

    if (milli !== null && parsedPrice.ok) {
      const amt = computeQuoteLineMinor(l.quantity.trim(), parsedPrice.minor);
      lineAmounts.push(amt);
      if (amt === null || amt > MAX_WORK_ORDER_LINE_MINOR) {
        firstError ??= `Line ${i + 1}: line total cannot exceed KES 10,000,000.`;
      } else {
        total += amt;
        if (desc && desc.length <= 200) {
          payloadLines.push({
            description: desc,
            quantity: l.quantity.trim(),
            unitAmount: parsedPrice.minor,
          });
        }
      }
    } else {
      lineAmounts.push(null);
    }
  }

  return {
    valid: firstError === null && payloadLines.length === lines.length,
    lineAmounts,
    total,
    payloadLines,
    error: firstError,
  };
}

export function isNewWorkOrderFormValid(input: {
  vendorId: string;
  quoteRequired: boolean;
  agreedAmountShillings: string;
  instructions: string;
}): { valid: boolean; agreedAmountMinor?: number; error?: string } {
  if (!input.vendorId.trim()) {
    return { valid: false, error: 'Choose a vendor.' };
  }
  if (input.instructions.trim().length > 2000) {
    return { valid: false, error: 'Keep instructions to 2,000 characters or fewer.' };
  }
  if (input.quoteRequired) {
    return { valid: true };
  }
  const parsed = parseAmount(input.agreedAmountShillings);
  if (!parsed.ok) {
    return { valid: false, error: parsed.error };
  }
  return { valid: true, agreedAmountMinor: parsed.minor };
}

export function isVendorUpdateFormValid(input: {
  note: string;
  photoUploadIds: readonly string[];
}): boolean {
  const trimmed = input.note.trim();
  if (trimmed.length > 2000) return false;
  return trimmed.length >= 1 || input.photoUploadIds.length > 0;
}

export function isDeclineFormValid(reason: string): boolean {
  const trimmed = reason.trim();
  return trimmed.length >= 1 && trimmed.length <= 500;
}

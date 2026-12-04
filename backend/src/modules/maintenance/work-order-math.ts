import { AppError, type ErrorDetail } from '../../common/errors/app-error.js';
import { fromMilli } from '../billing/billing-math.js';

/** Maximum minor units allowed on a single quote line (KES 10,000,000.00). */
export const MAX_WORK_ORDER_LINE_AMOUNT = 1_000_000_000n;
export const MAX_WORK_ORDER_QUOTE_LINES = 30;

const POSITIVE_QUANTITY = /^\d{1,11}(\.\d{1,3})?$/;

export interface RawQuoteLineInput {
  description: string;
  quantity: number | string;
  unitAmount: number;
}

export interface ComputedQuoteLine {
  position: number;
  description: string;
  /** Exact 3-decimal-place string stored in Decimal(14,3), e.g. "1.500". */
  quantity: string;
  quantityMilli: bigint;
  unitAmount: bigint;
  amount: bigint;
}

/**
 * Parses a positive quantity (up to 11 integer digits and 3 decimal places) into exact
 * thousandths ("milli"), returning null when zero, negative, non-finite, or malformed.
 */
export function parsePositiveQuantityMilli(raw: number | string): bigint | null {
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
  const milli = BigInt(whole!) * 1000n + BigInt(frac.padEnd(3, '0'));
  return milli > 0n ? milli : null;
}

/**
 * Computes round(quantity × unitAmount) to whole minor units using half-up rounding:
 * e.g. 0.333 × 100 = 33, and 0.335 × 100 = 34.
 */
export function quoteLineAmount(quantityMilli: bigint, unitAmount: bigint): bigint {
  return (quantityMilli * unitAmount + 500n) / 1000n;
}

/** Formats a Prisma Decimal (or 3-dp string) without trailing fractional zeros ("1.500" → "1.5"). */
export function formatQuoteQuantity(d: { toFixed(n: number): string } | string): string {
  const fixed = typeof d === 'string' ? d : d.toFixed(3);
  return fixed.replace(/\.?0+$/, '') || '0';
}

/**
 * Validates 1–30 quote lines and computes each line's exact rounded minor-unit amount and
 * the overall quoteTotal. Throws 422 VALIDATION_FAILED naming every offending field.
 */
export function computeWorkOrderQuote(rawLines: readonly RawQuoteLineInput[]): {
  lines: ComputedQuoteLine[];
  total: bigint;
} {
  if (
    !Array.isArray(rawLines) ||
    rawLines.length < 1 ||
    rawLines.length > MAX_WORK_ORDER_QUOTE_LINES
  ) {
    throw AppError.fieldInvalid(
      'lines',
      `Include between 1 and ${MAX_WORK_ORDER_QUOTE_LINES} quote lines`,
    );
  }

  const errors: ErrorDetail[] = [];
  const computed: ComputedQuoteLine[] = [];
  let total = 0n;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    const desc = typeof line.description === 'string' ? line.description.trim() : '';
    if (desc.length < 1 || desc.length > 200) {
      errors.push({
        field: `lines[${i}].description`,
        message: 'Description must be between 1 and 200 characters',
      });
    }

    const milli = parsePositiveQuantityMilli(line.quantity);
    if (milli === null) {
      errors.push({
        field: `lines[${i}].quantity`,
        message: 'Quantity must be greater than 0 (at most 3 decimal places)',
      });
    }

    const validUnit =
      typeof line.unitAmount === 'number' &&
      Number.isInteger(line.unitAmount) &&
      Number.isSafeInteger(line.unitAmount) &&
      line.unitAmount >= 0;
    if (!validUnit) {
      errors.push({
        field: `lines[${i}].unitAmount`,
        message: 'Unit amount must be a non-negative whole number of cents',
      });
    }

    if (milli !== null && validUnit) {
      const unitAmount = BigInt(line.unitAmount);
      const amount = quoteLineAmount(milli, unitAmount);
      if (amount > MAX_WORK_ORDER_LINE_AMOUNT) {
        errors.push({
          field: `lines[${i}].amount`,
          message: 'Each line must be at most 1,000,000,000 minor units (KES 10,000,000)',
        });
      } else {
        computed.push({
          position: i,
          description: desc,
          quantity: fromMilli(milli),
          quantityMilli: milli,
          unitAmount,
          amount,
        });
        total += amount;
      }
    }
  }

  if (errors.length > 0) {
    throw AppError.validation(errors);
  }

  return { lines: computed, total };
}

import { fromMinor, toMinorString } from './money';
import type { SpecialPrice } from './types';

export interface DraftSpecialPrice {
  fromDate: string;
  toDate: string;
  nightlyKes: string;
  label: string;
}

export interface SpecialPricePayloadItem {
  fromDate: string;
  toDate: string;
  nightlyPrice: string;
  label?: string;
}

export const SPECIAL_PRICES_HINT =
  'The last night is included: for 20–26 December, the guest checks out on the 27th.';

export function toDraftSpecialPrices(items: readonly SpecialPrice[]): DraftSpecialPrice[] {
  return items.map((sp) => ({
    fromDate: sp.fromDate,
    toDate: sp.toDate,
    nightlyKes: fromMinor(sp.nightlyPrice),
    label: sp.label ?? '',
  }));
}

export function buildSpecialPricesPayload(
  rows: readonly DraftSpecialPrice[],
): { ok: true; payload: { items: SpecialPricePayloadItem[] } } | { ok: false; error: string } {
  const items: SpecialPricePayloadItem[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!r.fromDate || !r.toDate) {
      return { ok: false, error: `Row ${i + 1}: select both First night and Last night dates.` };
    }
    if (r.toDate < r.fromDate) {
      return { ok: false, error: `Row ${i + 1}: last night must be on or after first night.` };
    }
    const minor = toMinorString(r.nightlyKes);
    if (!minor || BigInt(minor) <= 0n) {
      return {
        ok: false,
        error: `Row ${i + 1}: enter a whole-shilling price greater than 0.`,
      };
    }
    items.push({
      fromDate: r.fromDate,
      toDate: r.toDate,
      nightlyPrice: minor,
      ...(r.label.trim() ? { label: r.label.trim() } : {}),
    });
  }

  const sorted = [...items].sort((a, b) => a.fromDate.localeCompare(b.fromDate));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.fromDate <= sorted[i - 1]!.toDate) {
      return { ok: false, error: 'Special price date ranges cannot overlap.' };
    }
  }

  return { ok: true, payload: { items } };
}

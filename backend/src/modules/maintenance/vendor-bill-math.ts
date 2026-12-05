/**
 * Pure withholding-tax math and settings helpers (phase 18, slice 4).
 * Rates are in basis points (1–3000 = 0.01%–30.00%). Money is integer minor units (cents).
 */

export const MIN_WITHHOLDING_RATE_BPS = 1;
export const MAX_WITHHOLDING_RATE_BPS = 3000;
export const DEFAULT_WITHHOLDING_RATE_BPS = 300;

export interface WithholdingTaxSetting {
  enabled: boolean;
  rateBps: number;
}

/**
 * Computes withholding tax in minor units (cents), rounded half up to the cent:
 * `(gross * bps + 5000n) / 10000n`.
 */
export function withholdingFor(gross: bigint, rateBps: number): bigint {
  if (gross <= 0n || rateBps <= 0) return 0n;
  return (gross * BigInt(rateBps) + 5000n) / 10000n;
}

export function readWithholdingTax(settings: unknown): WithholdingTaxSetting {
  const raw =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings as Record<string, unknown>).withholdingTax
      : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, rateBps: DEFAULT_WITHHOLDING_RATE_BPS };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled === true;
  const rawRate = typeof obj.rateBps === 'number' ? Math.trunc(obj.rateBps) : NaN;
  const rateBps =
    Number.isInteger(rawRate) &&
    rawRate >= MIN_WITHHOLDING_RATE_BPS &&
    rawRate <= MAX_WITHHOLDING_RATE_BPS
      ? rawRate
      : DEFAULT_WITHHOLDING_RATE_BPS;
  return { enabled, rateBps };
}

export function storeWithholdingTax(setting: WithholdingTaxSetting) {
  return {
    enabled: Boolean(setting.enabled),
    rateBps: Math.trunc(setting.rateBps),
  };
}

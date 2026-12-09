import { fromMinor, toMinorString } from './money';
import type { PromoCode, PromoCodeKind } from './types';

export const MIN_PROMO_PERCENT_BPS = 100;
export const MAX_PROMO_PERCENT_BPS = 9000;
export const MIN_PROMO_MIN_NIGHTS = 2;
export const MAX_PROMO_MIN_NIGHTS = 365;
export const MIN_PROMO_MAX_USES = 1;
export const MAX_PROMO_MAX_USES = 100_000;
export const PROMO_CODE_RE = /^[A-Z0-9-]{3,20}$/;

export interface PromoCodePayload {
  code: string;
  kind: PromoCodeKind;
  percentBps: number | null;
  amountOff: string | null;
  listingId: string | null;
  validFrom: string | null;
  validTo: string | null;
  minNights: number | null;
  maxUses: number | null;
  active: boolean;
}

export interface PromoCodeDraft {
  code: string;
  kind: PromoCodeKind;
  percent: string;
  amountKes: string;
  listingId: string;
  validFrom: string;
  validTo: string;
  minNights: string;
  maxUses: string;
  active: boolean;
}

export interface PromoCodeError {
  field:
    | 'code'
    | 'kind'
    | 'percentBps'
    | 'amountOff'
    | 'validFrom'
    | 'validTo'
    | 'minNights'
    | 'maxUses';
  message: string;
}

export function normalizePromoCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function emptyPromoCodeDraft(): PromoCodeDraft {
  return {
    code: '',
    kind: 'PERCENT',
    percent: '',
    amountKes: '',
    listingId: '',
    validFrom: '',
    validTo: '',
    minNights: '',
    maxUses: '',
    active: true,
  };
}

export function promoCodeToDraft(promo: PromoCode): PromoCodeDraft {
  return {
    code: promo.code,
    kind: promo.kind,
    percent: promo.percentBps !== null ? String(promo.percentBps / 100) : '',
    amountKes: promo.amountOff !== null ? fromMinor(promo.amountOff) : '',
    listingId: promo.listingId ?? '',
    validFrom: promo.validFrom ?? '',
    validTo: promo.validTo ?? '',
    minNights: promo.minNights !== null ? String(promo.minNights) : '',
    maxUses: promo.maxUses !== null ? String(promo.maxUses) : '',
    active: promo.active,
  };
}

export function checkPromoCode(values: {
  code: string;
  kind: PromoCodeKind;
  percentBps: number | null;
  amountOff: bigint | null;
  validFrom: string | null;
  validTo: string | null;
  minNights: number | null;
  maxUses: number | null;
}): PromoCodeError[] {
  const errors: PromoCodeError[] = [];
  const normalized = normalizePromoCode(values.code);

  if (!PROMO_CODE_RE.test(normalized)) {
    errors.push({ field: 'code', message: 'Use 3 to 20 letters, digits or -' });
  }

  if (values.kind === 'PERCENT') {
    if (
      values.percentBps === null ||
      !Number.isInteger(values.percentBps) ||
      values.percentBps < MIN_PROMO_PERCENT_BPS ||
      values.percentBps > MAX_PROMO_PERCENT_BPS
    ) {
      errors.push({ field: 'percentBps', message: 'Set a percentage from 1% to 90%' });
    }
    if (values.amountOff !== null) {
      errors.push({ field: 'amountOff', message: 'Set a percentage from 1% to 90%' });
    }
  } else {
    if (values.amountOff === null || values.amountOff <= 0n) {
      errors.push({ field: 'amountOff', message: 'Set an amount above 0' });
    }
    if (values.percentBps !== null) {
      errors.push({ field: 'percentBps', message: 'Set an amount above 0' });
    }
  }

  if (values.validFrom !== null && values.validTo !== null && values.validTo < values.validFrom) {
    errors.push({ field: 'validTo', message: "The end date can't be before the start date" });
  }

  if (values.minNights !== null) {
    if (
      !Number.isInteger(values.minNights) ||
      values.minNights < MIN_PROMO_MIN_NIGHTS ||
      values.minNights > MAX_PROMO_MIN_NIGHTS
    ) {
      errors.push({ field: 'minNights', message: 'Minimum nights must be from 2 to 365' });
    }
  }

  if (values.maxUses !== null) {
    if (
      !Number.isInteger(values.maxUses) ||
      values.maxUses < MIN_PROMO_MAX_USES ||
      values.maxUses > MAX_PROMO_MAX_USES
    ) {
      errors.push({ field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' });
    }
  }

  return errors;
}

function parseOptionalInt(raw: string): { ok: true; value: number | null } | { ok: false } {
  const t = raw.trim();
  if (t === '') return { ok: true, value: null };
  const n = Number(t);
  if (!Number.isInteger(n)) return { ok: false };
  return { ok: true, value: n };
}

export function parsePromoCodeForm(
  draft: PromoCodeDraft,
): { ok: true; payload: PromoCodePayload } | { ok: false; errors: PromoCodeError[] } {
  const code = normalizePromoCode(draft.code);
  const parseErrors: PromoCodeError[] = [];

  let percentBps: number | null = null;
  let amountOffStr: string | null = null;
  let amountOffBig: bigint | null = null;

  if (draft.kind === 'PERCENT') {
    const t = draft.percent.trim();
    if (t !== '') {
      const n = Number(t);
      if (!Number.isFinite(n)) {
        parseErrors.push({ field: 'percentBps', message: 'Set a percentage from 1% to 90%' });
      } else {
        percentBps = Math.round(n * 100);
      }
    }
  } else {
    const t = draft.amountKes.trim();
    if (t !== '') {
      const minor = toMinorString(t);
      if (!minor) {
        parseErrors.push({ field: 'amountOff', message: 'Set an amount above 0' });
      } else {
        amountOffStr = minor;
        amountOffBig = BigInt(minor);
      }
    }
  }

  const minN = parseOptionalInt(draft.minNights);
  if (!minN.ok) {
    parseErrors.push({ field: 'minNights', message: 'Minimum nights must be from 2 to 365' });
  }
  const maxU = parseOptionalInt(draft.maxUses);
  if (!maxU.ok) {
    parseErrors.push({ field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' });
  }

  if (parseErrors.length > 0) {
    return { ok: false, errors: parseErrors };
  }

  const validFrom = draft.validFrom.trim() || null;
  const validTo = draft.validTo.trim() || null;
  const minNights = (minN as { ok: true; value: number | null }).value;
  const maxUses = (maxU as { ok: true; value: number | null }).value;

  const errors = checkPromoCode({
    code,
    kind: draft.kind,
    percentBps,
    amountOff: amountOffBig,
    validFrom,
    validTo,
    minNights,
    maxUses,
  });
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    payload: {
      code,
      kind: draft.kind,
      percentBps,
      amountOff: amountOffStr,
      listingId: draft.listingId.trim() || null,
      validFrom,
      validTo,
      minNights,
      maxUses,
      active: draft.active,
    },
  };
}

export function formatPromoDiscount(promo: Pick<PromoCode, 'kind' | 'percentBps' | 'amountOff'>): string {
  if (promo.kind === 'PERCENT' && promo.percentBps !== null) {
    return `${promo.percentBps / 100}% off`;
  }
  if (promo.amountOff !== null) {
    const shillings = Math.round(Number(promo.amountOff) / 100);
    return `KES ${shillings.toLocaleString('en-KE')} off`;
  }
  return '—';
}

export function formatPromoUses(promo: Pick<PromoCode, 'usesInHand' | 'maxUses'>): string {
  if (promo.maxUses !== null) {
    return `${promo.usesInHand} of ${promo.maxUses} used`;
  }
  return `${promo.usesInHand} used`;
}

export const MIN_LAST_MINUTE_DAYS = 0;
export const MAX_LAST_MINUTE_DAYS = 30;
export const MIN_EARLY_BIRD_DAYS = 1;
export const MAX_EARLY_BIRD_DAYS = 365;
export const MIN_BOOKING_TIME_BPS = -9000;
export const MAX_BOOKING_TIME_BPS = 30000;

export interface BookingTimeFields {
  lastMinuteDays: number | null;
  lastMinuteBps: number | null;
  earlyBirdDays: number | null;
  earlyBirdBps: number | null;
}

export interface BookingTimeDraft {
  lastMinuteDays: string;
  lastMinutePct: string;
  earlyBirdDays: string;
  earlyBirdPct: string;
}

export interface BookingTimeError {
  field: keyof BookingTimeFields;
  message: string;
}

export function bookingTimeToDraft(
  listing: Partial<BookingTimeFields> | null | undefined,
): BookingTimeDraft {
  return {
    lastMinuteDays:
      listing?.lastMinuteDays !== null && listing?.lastMinuteDays !== undefined
        ? String(listing.lastMinuteDays)
        : '',
    lastMinutePct:
      listing?.lastMinuteBps !== null && listing?.lastMinuteBps !== undefined
        ? String(listing.lastMinuteBps / 100)
        : '',
    earlyBirdDays:
      listing?.earlyBirdDays !== null && listing?.earlyBirdDays !== undefined
        ? String(listing.earlyBirdDays)
        : '',
    earlyBirdPct:
      listing?.earlyBirdBps !== null && listing?.earlyBirdBps !== undefined
        ? String(listing.earlyBirdBps / 100)
        : '',
  };
}

export function checkBookingTime(values: BookingTimeFields): BookingTimeError[] {
  const errors: BookingTimeError[] = [];

  const hasLmDays = values.lastMinuteDays !== null && values.lastMinuteDays !== undefined;
  const hasLmBps = values.lastMinuteBps !== null && values.lastMinuteBps !== undefined;
  if (hasLmDays !== hasLmBps) {
    errors.push({
      field: hasLmDays ? 'lastMinuteBps' : 'lastMinuteDays',
      message: 'Set both the days and the percentage',
    });
  }
  if (hasLmDays) {
    const days = values.lastMinuteDays!;
    if (!Number.isInteger(days) || days < MIN_LAST_MINUTE_DAYS || days > MAX_LAST_MINUTE_DAYS) {
      errors.push({
        field: 'lastMinuteDays',
        message: `Last-minute days must be between ${MIN_LAST_MINUTE_DAYS} and ${MAX_LAST_MINUTE_DAYS}`,
      });
    }
  }
  if (hasLmBps) {
    const bps = values.lastMinuteBps!;
    if (bps === 0) {
      errors.push({ field: 'lastMinuteBps', message: "The change can't be 0%" });
    } else if (
      !Number.isInteger(bps) ||
      bps < MIN_BOOKING_TIME_BPS ||
      bps > MAX_BOOKING_TIME_BPS
    ) {
      errors.push({
        field: 'lastMinuteBps',
        message: 'Price change must be between -90% and +300%',
      });
    }
  }

  const hasEbDays = values.earlyBirdDays !== null && values.earlyBirdDays !== undefined;
  const hasEbBps = values.earlyBirdBps !== null && values.earlyBirdBps !== undefined;
  if (hasEbDays !== hasEbBps) {
    errors.push({
      field: hasEbDays ? 'earlyBirdBps' : 'earlyBirdDays',
      message: 'Set both the days and the percentage',
    });
  }
  if (hasEbDays) {
    const days = values.earlyBirdDays!;
    if (!Number.isInteger(days) || days < MIN_EARLY_BIRD_DAYS || days > MAX_EARLY_BIRD_DAYS) {
      errors.push({
        field: 'earlyBirdDays',
        message: `Early-bird days must be between ${MIN_EARLY_BIRD_DAYS} and ${MAX_EARLY_BIRD_DAYS}`,
      });
    }
  }
  if (hasEbBps) {
    const bps = values.earlyBirdBps!;
    if (bps === 0) {
      errors.push({ field: 'earlyBirdBps', message: "The change can't be 0%" });
    } else if (
      !Number.isInteger(bps) ||
      bps < MIN_BOOKING_TIME_BPS ||
      bps > MAX_BOOKING_TIME_BPS
    ) {
      errors.push({
        field: 'earlyBirdBps',
        message: 'Price change must be between -90% and +300%',
      });
    }
  }

  if (
    hasLmDays &&
    hasEbDays &&
    Number.isInteger(values.lastMinuteDays) &&
    Number.isInteger(values.earlyBirdDays) &&
    values.earlyBirdDays! <= values.lastMinuteDays!
  ) {
    errors.push({
      field: 'earlyBirdDays',
      message: 'Early-bird must start after the last-minute days',
    });
  }

  return errors;
}

function parseOptionalInt(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isInteger(n)) return { ok: false };
  return { ok: true, value: n };
}

function parseOptionalBps(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return { ok: false };
  return { ok: true, value: Math.round(n * 100) };
}

export function parseBookingTimeForm(
  draft: BookingTimeDraft,
): { ok: true; values: BookingTimeFields } | { ok: false; errors: BookingTimeError[] } {
  const lmDays = parseOptionalInt(draft.lastMinuteDays);
  const lmBps = parseOptionalBps(draft.lastMinutePct);
  const ebDays = parseOptionalInt(draft.earlyBirdDays);
  const ebBps = parseOptionalBps(draft.earlyBirdPct);

  const parseErrors: BookingTimeError[] = [];
  if (!lmDays.ok) {
    parseErrors.push({
      field: 'lastMinuteDays',
      message: `Last-minute days must be between ${MIN_LAST_MINUTE_DAYS} and ${MAX_LAST_MINUTE_DAYS}`,
    });
  }
  if (!lmBps.ok) {
    parseErrors.push({
      field: 'lastMinuteBps',
      message: 'Price change must be between -90% and +300%',
    });
  }
  if (!ebDays.ok) {
    parseErrors.push({
      field: 'earlyBirdDays',
      message: `Early-bird days must be between ${MIN_EARLY_BIRD_DAYS} and ${MAX_EARLY_BIRD_DAYS}`,
    });
  }
  if (!ebBps.ok) {
    parseErrors.push({
      field: 'earlyBirdBps',
      message: 'Price change must be between -90% and +300%',
    });
  }
  if (parseErrors.length > 0) {
    return { ok: false, errors: parseErrors };
  }

  const values: BookingTimeFields = {
    lastMinuteDays: (lmDays as { ok: true; value: number | null }).value,
    lastMinuteBps: (lmBps as { ok: true; value: number | null }).value,
    earlyBirdDays: (ebDays as { ok: true; value: number | null }).value,
    earlyBirdBps: (ebBps as { ok: true; value: number | null }).value,
  };
  const errors = checkBookingTime(values);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, values };
}

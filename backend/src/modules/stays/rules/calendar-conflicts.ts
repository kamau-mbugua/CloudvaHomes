import type { CalendarChannel } from '../../../generated/prisma/client.js';
import { toGsm7Plain } from '../../applicants/viewing-times.js';
import { CALENDAR_CHANNEL_LABELS } from './ical.js';

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export const CONFLICT_STAY_STATUSES = ['REQUESTED', 'CONFIRMED', 'CHECKED_IN'] as const;

export type ConflictStep = 'clear' | 'keep' | 'flag';

/**
 * Decides what to do with an external event's conflict fields when it has no active block:
 * - No overlapping live stay -> clear.
 * - Same stay and unchanged event dates -> keep (preserves any dismissal, sends no new alert).
 * - Otherwise (first conflict, different stay, or changed dates) -> flag (clears dismissal, alerts).
 */
export function conflictStep(input: {
  previousBookingId: string | null;
  datesChanged: boolean;
  foundBookingId: string | null;
}): ConflictStep {
  if (input.foundBookingId === null) return 'clear';
  if (input.previousBookingId === input.foundBookingId && !input.datesChanged) return 'keep';
  return 'flag';
}

/**
 * True when the external event falls completely inside the stay's dates — likely an echo of the
 * same booking sent to the channel and imported back. In-app/push still fires; SMS is skipped.
 */
export function isEchoConflict(
  event: { checkIn: string; checkOut: string },
  stay: { checkIn: string; checkOut: string },
): boolean {
  return event.checkIn >= stay.checkIn && event.checkOut <= stay.checkOut;
}

/** Formats `YYYY-MM-DD` as `12 Jan`. */
export function formatShortDayMonth(iso: string): string {
  const [, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1] ?? ''}`;
}

/** Formats `12 Jan–15 Jan` for in-app notification copy. */
export function formatConflictRange(checkIn: string, checkOut: string): string {
  return `${formatShortDayMonth(checkIn)}–${formatShortDayMonth(checkOut)}`;
}

/** Formats the staff SMS alert for a possible double booking, passing names through GSM-7 cleaning. */
export function formatConflictSms(input: {
  orgName: string;
  listingTitle: string;
  channel: CalendarChannel;
  checkIn: string;
  checkOut: string;
  bookingCode: string;
}): string {
  const org = toGsm7Plain(input.orgName);
  const listing = toGsm7Plain(input.listingTitle);
  const channel = toGsm7Plain(CALENDAR_CHANNEL_LABELS[input.channel]);
  const code = toGsm7Plain(input.bookingCode);
  const range = `${formatShortDayMonth(input.checkIn)}-${formatShortDayMonth(input.checkOut)}`;
  return `${org}: possible double booking at ${listing}. ${channel} has ${range}, overlapping booking ${code}. Check it in KodiHQ.`;
}

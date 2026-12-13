import type { BookingStatus } from '../../../generated/prisma/client.js';

export type SelfCheckRefusalCode =
  'TOO_EARLY' | 'STAY_ENDED' | 'REGISTRATION_INCOMPLETE' | 'BALANCE_DUE' | 'INVALID_STATUS';

export interface SelfCheckInput {
  selfCheckIn: boolean;
  status: BookingStatus;
  /** Today in Africa/Nairobi as YYYY-MM-DD. */
  today: string;
  /** Booking check-in date as YYYY-MM-DD. */
  checkIn: string;
  /** Booking check-out date as YYYY-MM-DD. */
  checkOut: string;
  /** Amount still owed in minor units. */
  owed: bigint;
  registrationRequired: boolean;
  registrationComplete: boolean;
}

export interface SelfCheckState {
  canArrive: boolean;
  canLeave: boolean;
  note: string | null;
  arriveRefusal: SelfCheckRefusalCode | null;
  leaveRefusal: SelfCheckRefusalCode | null;
}

/**
 * Pure rule for guest self check-in and check-out (Phase 22, slice 2).
 * Returns null when the host has self check-in switched off.
 * Both the guest page and the check-in / check-out routes read this so they can never disagree.
 */
export function selfCheckState(input: SelfCheckInput): SelfCheckState | null {
  if (!input.selfCheckIn) return null;

  if (input.status === 'CONFIRMED') {
    if (input.today < input.checkIn) {
      return {
        canArrive: false,
        canLeave: false,
        note: `You can check in here from ${input.checkIn}.`,
        arriveRefusal: 'TOO_EARLY',
        leaveRefusal: 'INVALID_STATUS',
      };
    }
    if (input.today >= input.checkOut) {
      return {
        canArrive: false,
        canLeave: false,
        note: null,
        arriveRefusal: 'STAY_ENDED',
        leaveRefusal: 'INVALID_STATUS',
      };
    }
    if (input.registrationRequired && !input.registrationComplete) {
      return {
        canArrive: false,
        canLeave: false,
        note: 'Fill in your arrival details to check in.',
        arriveRefusal: 'REGISTRATION_INCOMPLETE',
        leaveRefusal: 'INVALID_STATUS',
      };
    }
    return {
      canArrive: true,
      canLeave: false,
      note: null,
      arriveRefusal: null,
      leaveRefusal: 'INVALID_STATUS',
    };
  }

  if (input.status === 'CHECKED_IN') {
    if (input.owed > 0n) {
      return {
        canArrive: false,
        canLeave: false,
        note: 'Pay the balance to check out.',
        arriveRefusal: 'INVALID_STATUS',
        leaveRefusal: 'BALANCE_DUE',
      };
    }
    return {
      canArrive: false,
      canLeave: true,
      note: null,
      arriveRefusal: 'INVALID_STATUS',
      leaveRefusal: null,
    };
  }

  return {
    canArrive: false,
    canLeave: false,
    note: null,
    arriveRefusal: 'INVALID_STATUS',
    leaveRefusal: 'INVALID_STATUS',
  };
}

/** Human-readable refusal message for a selfCheckState() refusal code. */
export function selfCheckRefusalMessage(code: SelfCheckRefusalCode, checkIn: string): string {
  switch (code) {
    case 'TOO_EARLY':
      return `You can check in here from ${checkIn}.`;
    case 'STAY_ENDED':
      return 'This stay has already ended.';
    case 'REGISTRATION_INCOMPLETE':
      return 'Fill in your arrival details to check in.';
    case 'BALANCE_DUE':
      return 'Pay the balance to check out.';
    case 'INVALID_STATUS':
      return 'This booking cannot be updated right now.';
  }
}

import { describe, expect, it } from 'vitest';
import { selfCheckRefusalMessage, selfCheckState, type SelfCheckInput } from './self-check.js';

const base: SelfCheckInput = {
  selfCheckIn: true,
  status: 'CONFIRMED',
  today: '2026-12-11',
  checkIn: '2026-12-11',
  checkOut: '2026-12-14',
  owed: 0n,
  registrationRequired: false,
  registrationComplete: false,
};

describe('selfCheckState (Phase 22, slice 2 — unit test 1)', () => {
  it('returns null when selfCheckIn is off', () => {
    expect(selfCheckState({ ...base, selfCheckIn: false })).toBeNull();
    expect(selfCheckState({ ...base, selfCheckIn: false, status: 'CHECKED_IN' })).toBeNull();
  });

  it('handles every CONFIRMED branch and refusal code', () => {
    // Before check-in day -> TOO_EARLY
    expect(selfCheckState({ ...base, today: '2026-12-10' })).toEqual({
      canArrive: false,
      canLeave: false,
      note: 'You can check in here from 2026-12-11.',
      arriveRefusal: 'TOO_EARLY',
      leaveRefusal: 'INVALID_STATUS',
    });

    // On or after check-out day -> STAY_ENDED (no note)
    expect(selfCheckState({ ...base, today: '2026-12-14' })).toEqual({
      canArrive: false,
      canLeave: false,
      note: null,
      arriveRefusal: 'STAY_ENDED',
      leaveRefusal: 'INVALID_STATUS',
    });
    expect(selfCheckState({ ...base, today: '2026-12-15' })).toEqual({
      canArrive: false,
      canLeave: false,
      note: null,
      arriveRefusal: 'STAY_ENDED',
      leaveRefusal: 'INVALID_STATUS',
    });

    // Registration required and incomplete -> REGISTRATION_INCOMPLETE
    expect(
      selfCheckState({ ...base, registrationRequired: true, registrationComplete: false }),
    ).toEqual({
      canArrive: false,
      canLeave: false,
      note: 'Fill in your arrival details to check in.',
      arriveRefusal: 'REGISTRATION_INCOMPLETE',
      leaveRefusal: 'INVALID_STATUS',
    });

    // On check-in day, registration complete (or not required), even with a balance -> canArrive
    expect(
      selfCheckState({
        ...base,
        owed: 800_000n,
        registrationRequired: true,
        registrationComplete: true,
      }),
    ).toEqual({
      canArrive: true,
      canLeave: false,
      note: null,
      arriveRefusal: null,
      leaveRefusal: 'INVALID_STATUS',
    });

    // Mid-stay (between check-in and check-out) -> canArrive
    expect(selfCheckState({ ...base, today: '2026-12-13' })).toEqual({
      canArrive: true,
      canLeave: false,
      note: null,
      arriveRefusal: null,
      leaveRefusal: 'INVALID_STATUS',
    });
  });

  it('handles every CHECKED_IN branch and refusal code', () => {
    // Balance still owed -> BALANCE_DUE
    expect(selfCheckState({ ...base, status: 'CHECKED_IN', owed: 100n })).toEqual({
      canArrive: false,
      canLeave: false,
      note: 'Pay the balance to check out.',
      arriveRefusal: 'INVALID_STATUS',
      leaveRefusal: 'BALANCE_DUE',
    });

    // Paid in full -> canLeave
    expect(selfCheckState({ ...base, status: 'CHECKED_IN', owed: 0n })).toEqual({
      canArrive: false,
      canLeave: true,
      note: null,
      arriveRefusal: 'INVALID_STATUS',
      leaveRefusal: null,
    });

    // Paid in full even after check-out day -> still canLeave
    expect(
      selfCheckState({ ...base, status: 'CHECKED_IN', today: '2026-12-16', owed: 0n }),
    ).toEqual({
      canArrive: false,
      canLeave: true,
      note: null,
      arriveRefusal: 'INVALID_STATUS',
      leaveRefusal: null,
    });
  });

  it('returns neither button and INVALID_STATUS for all other statuses', () => {
    for (const status of [
      'REQUESTED',
      'HELD',
      'COMPLETED',
      'CANCELLED',
      'EXPIRED',
      'NO_SHOW',
    ] as const) {
      expect(selfCheckState({ ...base, status })).toEqual({
        canArrive: false,
        canLeave: false,
        note: null,
        arriveRefusal: 'INVALID_STATUS',
        leaveRefusal: 'INVALID_STATUS',
      });
    }
  });

  it('formats refusal messages consistently with notes', () => {
    expect(selfCheckRefusalMessage('TOO_EARLY', '2026-12-11')).toBe(
      'You can check in here from 2026-12-11.',
    );
    expect(selfCheckRefusalMessage('STAY_ENDED', '2026-12-11')).toBe(
      'This stay has already ended.',
    );
    expect(selfCheckRefusalMessage('REGISTRATION_INCOMPLETE', '2026-12-11')).toBe(
      'Fill in your arrival details to check in.',
    );
    expect(selfCheckRefusalMessage('BALANCE_DUE', '2026-12-11')).toBe(
      'Pay the balance to check out.',
    );
    expect(selfCheckRefusalMessage('INVALID_STATUS', '2026-12-11')).toBe(
      'This booking cannot be updated right now.',
    );
  });
});

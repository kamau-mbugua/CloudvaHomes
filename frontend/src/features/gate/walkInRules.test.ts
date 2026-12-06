import { describe, expect, it } from 'vitest';
import {
  formatCountdown,
  isAtGateNow,
  walkInAnswerWording,
  walkInCardState,
} from './walkInRules';

describe('walk-in frontend helpers', () => {
  it('formats countdown seconds as M:SS', () => {
    expect(formatCountdown(180)).toBe('3:00');
    expect(formatCountdown(125)).toBe('2:05');
    expect(formatCountdown(9)).toBe('0:09');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(-5)).toBe('0:00');
  });

  it('builds gate card states for pending, empty unit, approved, rejected, and guard decisions', () => {
    const waiting = walkInCardState({
      status: 'PENDING',
      decidedBy: null,
      noticesSent: 2,
      secondsUntilGuardCanDecide: 75,
      entryEventId: null,
    });
    expect(waiting.tone).toBe('pending');
    expect(waiting.detail).toContain('1:15');

    const emptyUnit = walkInCardState({
      status: 'PENDING',
      decidedBy: null,
      noticesSent: 0,
      secondsUntilGuardCanDecide: 0,
      entryEventId: null,
    });
    expect(emptyUnit.tone).toBe('pending');
    expect(emptyUnit.heading).toContain('No resident');

    const approved = walkInCardState({
      status: 'APPROVED',
      decidedBy: 'Amina',
      noticesSent: 1,
      secondsUntilGuardCanDecide: 0,
      entryEventId: null,
    });
    expect(approved.tone).toBe('approved');
    expect(approved.heading).toBe('Let in');

    const rejected = walkInCardState({
      status: 'REJECTED',
      decidedBy: 'Amina',
      noticesSent: 1,
      secondsUntilGuardCanDecide: 0,
      entryEventId: null,
    });
    expect(rejected.tone).toBe('rejected');
    expect(rejected.heading).toBe('Turned away by the resident');
  });

  it('builds answer-page wording for open, closed, and decided walk-ins', () => {
    expect(
      walkInAnswerWording({
        status: 'PENDING',
        closed: false,
        statusLabel: 'Waiting for resident',
      }).canAnswer,
    ).toBe(true);

    const closed = walkInAnswerWording({
      status: 'PENDING',
      closed: true,
      statusLabel: 'Closed (no answer)',
    });
    expect(closed.canAnswer).toBe(false);
    expect(closed.message).toBe('This request has closed.');

    const guardLetIn = walkInAnswerWording({
      status: 'GUARD_ADMITTED',
      closed: false,
      statusLabel: 'Let in by guard',
    });
    expect(guardLetIn.canAnswer).toBe(false);
    expect(guardLetIn.message).toBe('Already let in by guard.');

    const residentLetIn = walkInAnswerWording({
      status: 'APPROVED',
      closed: false,
      statusLabel: 'Approved by Jane',
    });
    expect(residentLetIn.tone).toBe('approved');
    expect(residentLetIn.message).toBe('Already approved by Jane.');

    const residentTurnedAway = walkInAnswerWording({
      status: 'REJECTED',
      closed: false,
      statusLabel: 'Turned away by Jane',
    });
    expect(residentTurnedAway.tone).toBe('rejected');
    expect(residentTurnedAway.message).toBe('Already turned away by Jane.');
  });

  it("keeps only open or today's walk-ins under 'At the gate now'", () => {
    const today = '2026-12-06';
    // 08:00 Nairobi today (05:00 UTC)
    expect(isAtGateNow({ canAnswer: false, askedAt: '2026-12-06T05:00:00Z' }, today)).toBe(true);
    // 23:30 Nairobi yesterday (20:30 UTC), decided
    expect(isAtGateNow({ canAnswer: false, askedAt: '2026-12-05T20:30:00Z' }, today)).toBe(false);
    // 00:30 Nairobi today is 21:30 UTC the day before
    expect(isAtGateNow({ canAnswer: false, askedAt: '2026-12-05T21:30:00Z' }, today)).toBe(true);
    // Asked just before midnight, still open after it
    expect(isAtGateNow({ canAnswer: true, askedAt: '2026-12-05T20:55:00Z' }, today)).toBe(true);
    expect(isAtGateNow({ canAnswer: false, askedAt: '2026-11-20T09:00:00Z' }, today)).toBe(false);
  });
});

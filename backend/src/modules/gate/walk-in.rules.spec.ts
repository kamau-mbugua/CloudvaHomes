import { describe, expect, it } from 'vitest';
import {
  canGuardDecide,
  isResidentAnswerOpen,
  isWalkInClosed,
  secondsUntilGuardCanDecide,
  walkInDecisionChannel,
  walkInSmsText,
  walkInStatusLabel,
} from './walk-in.rules.js';

describe('walk-in state & timing rules', () => {
  const askedAt = new Date('2026-12-05T10:00:00Z');

  it('allows resident answers for 30 minutes, then marks closed', () => {
    expect(isResidentAnswerOpen('PENDING', askedAt, new Date('2026-12-05T10:30:00Z'))).toBe(true);
    expect(isWalkInClosed('PENDING', askedAt, new Date('2026-12-05T10:30:00Z'))).toBe(false);

    expect(isResidentAnswerOpen('PENDING', askedAt, new Date('2026-12-05T10:30:01Z'))).toBe(false);
    expect(isWalkInClosed('PENDING', askedAt, new Date('2026-12-05T10:30:01Z'))).toBe(true);
    expect(isResidentAnswerOpen('APPROVED', askedAt, new Date('2026-12-05T10:01:00Z'))).toBe(false);
  });

  it('allows guard to decide after 3 minutes, or immediately when no resident was asked', () => {
    const at2Min = new Date('2026-12-05T10:02:00Z');
    expect(secondsUntilGuardCanDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, at2Min)).toBe(
      60,
    );
    expect(canGuardDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, at2Min)).toBe(false);

    const at3Min = new Date('2026-12-05T10:03:00Z');
    expect(secondsUntilGuardCanDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, at3Min)).toBe(
      0,
    );
    expect(canGuardDecide({ status: 'PENDING', askedAt, noticeCount: 1 }, at3Min)).toBe(true);

    // Empty unit (0 notices): guard can decide straight away
    expect(
      secondsUntilGuardCanDecide({ status: 'PENDING', askedAt, noticeCount: 0 }, askedAt),
    ).toBe(0);
    expect(canGuardDecide({ status: 'PENDING', askedAt, noticeCount: 0 }, askedAt)).toBe(true);
  });

  it('derives decision channel and labels for every status', () => {
    expect(
      walkInDecisionChannel({
        status: 'APPROVED',
        decidedByTenantId: 't1',
        decidedByUserId: 'u1',
      }),
    ).toBe('PORTAL');
    expect(
      walkInDecisionChannel({
        status: 'REJECTED',
        decidedByTenantId: 't1',
        decidedByUserId: null,
      }),
    ).toBe('SMS_LINK');
    expect(
      walkInDecisionChannel({
        status: 'GUARD_ADMITTED',
        decidedByTenantId: null,
        decidedByUserId: 'g1',
      }),
    ).toBe('GUARD');

    expect(walkInStatusLabel({ status: 'PENDING', askedAt, now: askedAt })).toBe(
      'Waiting for resident',
    );
    expect(
      walkInStatusLabel({
        status: 'PENDING',
        askedAt,
        now: new Date('2026-12-05T10:35:00Z'),
      }),
    ).toBe('Closed (no answer)');
    expect(walkInStatusLabel({ status: 'APPROVED', askedAt, decidedByFirstName: 'Amina' })).toBe(
      'Approved by Amina',
    );
    expect(walkInStatusLabel({ status: 'REJECTED', askedAt, decidedByFirstName: 'Amina' })).toBe(
      'Turned away by Amina',
    );
    expect(walkInStatusLabel({ status: 'GUARD_ADMITTED', askedAt })).toBe('Let in by guard');
    expect(walkInStatusLabel({ status: 'GUARD_REFUSED', askedAt })).toBe('Turned away by guard');
  });
});

describe('walkInSmsText', () => {
  it('formats short and long property names with unit number and no undefined', () => {
    const shortMsg = walkInSmsText({
      organizationName: 'Kilimani Estates',
      visitorName: 'Peter Mwangi',
      propertyName: 'Sunrise Court',
      unitNumber: 'A4',
      link: 'https://go.kodihq.co.ke/AbCdEf123456',
    });
    expect(shortMsg).toContain(
      'Kilimani Estates: Peter Mwangi is at the gate of Sunrise Court for Unit A4.',
    );
    expect(shortMsg).toContain('Let them in? https://go.kodihq.co.ke/AbCdEf123456');
    expect(shortMsg).not.toContain('undefined');
    expect(shortMsg.length).toBeLessThanOrEqual(160);

    const longMsg = walkInSmsText({
      organizationName: 'Kilimani Executive Property Managers',
      visitorName: 'Peter Mwangi Kamau',
      propertyName: 'Kilimani Executive Gardens & Residences Phase Two Estate',
      unitNumber: 'B12',
      link: 'https://go.kodihq.co.ke/AbCdEf123456',
    });
    expect(longMsg).toContain('Unit B12');
    expect(longMsg).toContain('https://go.kodihq.co.ke/AbCdEf123456');
    expect(longMsg).not.toContain('undefined');
    expect(longMsg.length).toBeLessThanOrEqual(160);
  });
});

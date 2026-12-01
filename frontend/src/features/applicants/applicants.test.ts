import { describe, expect, it } from 'vitest';
import {
  applicantSourceLabel,
  applicantStatusLabel,
  groupViewingTimesByDay,
  hasViewingStarted,
  isApplicantClosed,
  nextViewingText,
} from './rules';

describe('applicants helpers (phase 15, slice 2)', () => {
  it('maps applicant status and source labels and closed states', () => {
    expect(applicantStatusLabel('ENQUIRY')).toBe('Enquiry');
    expect(applicantStatusLabel('VIEWING')).toBe('Viewing');
    expect(applicantStatusLabel('REJECTED')).toBe('Rejected');
    expect(applicantStatusLabel('WITHDRAWN')).toBe('Withdrawn');

    expect(applicantSourceLabel('WEBSITE')).toBe('Website');
    expect(applicantSourceLabel('WHATSAPP')).toBe('WhatsApp');
    expect(applicantSourceLabel('FACEBOOK')).toBe('Facebook');
    expect(applicantSourceLabel('WALK_IN')).toBe('Walk-in');
    expect(applicantSourceLabel('PHONE')).toBe('Phone call');

    expect(isApplicantClosed('ENQUIRY')).toBe(false);
    expect(isApplicantClosed('VIEWING')).toBe(false);
    expect(isApplicantClosed('REJECTED')).toBe(true);
    expect(isApplicantClosed('WITHDRAWN')).toBe(true);
    expect(isApplicantClosed('CONVERTED')).toBe(true);
  });

  it('formats next viewing text in Africa/Nairobi time', () => {
    expect(nextViewingText(null)).toBe('No viewing booked');
    // 2026-12-09T07:30:00.000Z = Wed 9 Dec, 10:30 Nairobi
    expect(
      nextViewingText({
        id: 'v1',
        startsAt: '2026-12-09T07:30:00.000Z',
        status: 'BOOKED',
      }),
    ).toBe('Wed 9 Dec, 10:30');
  });

  it('groups viewing times by Nairobi calendar day (including across the UTC date line)', () => {
    const grouped = groupViewingTimesByDay(
      [
        '2026-12-09T08:00:00.000Z', // Wed 9 Dec, 11:00 Nairobi
        '2026-12-07T22:00:00.000Z', // Tue 8 Dec, 01:00 Nairobi (previous UTC day!)
        '2026-12-09T07:30:00.000Z', // Wed 9 Dec, 10:30 Nairobi
      ],
      '2026-12-08',
    );

    expect(grouped).toEqual([
      {
        day: '2026-12-08',
        dayLabel: 'Today · Tue 8 Dec',
        times: [{ iso: '2026-12-07T22:00:00.000Z', timeLabel: '01:00' }],
      },
      {
        day: '2026-12-09',
        dayLabel: 'Wed 9 Dec',
        times: [
          { iso: '2026-12-09T07:30:00.000Z', timeLabel: '10:30' },
          { iso: '2026-12-09T08:00:00.000Z', timeLabel: '11:00' },
        ],
      },
    ]);

    const startMs = Date.parse('2026-12-09T07:30:00.000Z');
    expect(hasViewingStarted('2026-12-09T07:30:00.000Z', startMs - 1)).toBe(false);
    expect(hasViewingStarted('2026-12-09T07:30:00.000Z', startMs)).toBe(true);
  });
});

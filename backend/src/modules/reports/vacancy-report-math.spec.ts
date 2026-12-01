import { describe, expect, it } from 'vitest';
import {
  addApplicantToPurgedCounts,
  computeMedian,
  computeVacancyFunnelAndSources,
  countDaysVacant,
  vacancyDaysOpenInReport,
  vacancyDaysToLet,
} from './vacancy-report-math.js';

describe('vacancy-report-math', () => {
  it('counts daysVacant with inclusive tenancy edges, open-ended tenancies, and mid-period unit creation', () => {
    // 10-day period: Oct 1..Oct 10. Tenancy covers Oct 5..Oct 8 inclusive (4 days) -> 6 days vacant.
    expect(
      countDaysVacant({
        from: '2026-10-01',
        to: '2026-10-10',
        unitCreatedDay: '2026-01-01',
        tenancies: [{ startDate: '2026-10-05', endDate: '2026-10-08' }],
      }),
    ).toBe(6);

    // Open-ended tenancy starting Oct 5 covers Oct 5..Oct 10 (6 days) -> 4 days vacant (Oct 1..4).
    expect(
      countDaysVacant({
        from: '2026-10-01',
        to: '2026-10-10',
        unitCreatedDay: '2026-01-01',
        tenancies: [{ startDate: '2026-10-05', endDate: null }],
      }),
    ).toBe(4);

    // Unit created mid-period on Oct 6, no tenancies -> Oct 6..10 = 5 days vacant.
    expect(
      countDaysVacant({
        from: '2026-10-01',
        to: '2026-10-10',
        unitCreatedDay: '2026-10-06',
        tenancies: [],
      }),
    ).toBe(5);

    // Unit created after `to` -> 0 days vacant.
    expect(
      countDaysVacant({
        from: '2026-10-01',
        to: '2026-10-10',
        unitCreatedDay: '2026-10-15',
        tenancies: [],
      }),
    ).toBe(0);
  });

  it('computes median daysToLet and vacancy daysOpen/daysToLet', () => {
    expect(computeMedian([])).toBeNull();
    expect(computeMedian([14])).toBe(14);
    expect(computeMedian([20, 4, 10])).toBe(10);
    expect(computeMedian([3, 10, 6, 20])).toBe(8);
    expect(computeMedian([4, 7])).toBe(5.5);

    expect(vacancyDaysOpenInReport('2026-11-01', null, '2026-11-11')).toBe(10);
    expect(vacancyDaysOpenInReport('2026-11-01', '2026-11-08', '2026-11-30')).toBe(7);

    expect(vacancyDaysToLet('2026-11-01', 'TENANCY_STARTED', '2026-11-15')).toBe(14);
    expect(vacancyDaysToLet('2026-11-01', 'WITHDRAWN', '2026-11-15')).toBeNull();
  });

  it('accumulates purgedCounts with counts only and merges them into live funnel and sources', () => {
    let purged: unknown = {};
    purged = addApplicantToPurgedCounts(purged, {
      source: 'WHATSAPP',
      status: 'REJECTED',
      appliedAt: new Date('2026-05-02T10:00:00Z'),
      approvedAt: null,
      hasViewing: true,
      hasAttendedViewing: true,
    });
    purged = addApplicantToPurgedCounts(purged, {
      source: 'WEBSITE',
      status: 'WITHDRAWN',
      appliedAt: null,
      approvedAt: null,
      hasViewing: true,
      hasAttendedViewing: false,
    });

    expect(purged).toEqual({
      enquiries: 2,
      viewingsBooked: 2,
      viewingsAttended: 1,
      applied: 1,
      approved: 0,
      converted: 0,
      sources: { WHATSAPP: 1, WEBSITE: 1 },
    });

    const combined = computeVacancyFunnelAndSources(
      [
        {
          source: 'WAITLIST',
          status: 'CONVERTED',
          appliedAt: new Date('2026-11-03T10:00:00Z'),
          approvedAt: new Date('2026-11-04T10:00:00Z'),
          viewings: [{ status: 'ATTENDED' }],
        },
        {
          source: 'WHATSAPP',
          status: 'ENQUIRY',
          appliedAt: null,
          approvedAt: null,
          viewings: [],
        },
      ],
      purged,
    );

    expect(combined).toEqual({
      funnel: {
        enquiries: 4,
        viewingsBooked: 3,
        viewingsAttended: 2,
        applied: 2,
        approved: 1,
        converted: 1,
      },
      sources: {
        WHATSAPP: 2,
        WEBSITE: 1,
        WAITLIST: 1,
      },
    });
  });
});

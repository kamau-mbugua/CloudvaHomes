import { parseDateOnly } from '../../common/dates/date-only.js';
import { isGsm7 } from '../tenant-portal/broadcast-rules.js';
import {
  addCalendarMonthsClamped,
  applicantDeletionDay,
  applicationInviteSmsText,
  isNoticePastRetention,
  isPastApplicantRetention,
  shouldPurgeApplicant,
} from './application-rules.js';

describe('application-rules — 6-calendar-month cut-off, purge selection & SMS', () => {
  it('computes 6-calendar-month cut-offs accurately across month-ends and leap years', () => {
    // Brief example: closed 31 Aug -> deletable from 1 Mar (28 Feb is the end of month 6).
    expect(addCalendarMonthsClamped('2026-08-31', 6)).toBe('2027-02-28');
    expect(applicantDeletionDay('2026-08-31')).toBe('2027-03-01');
    expect(isPastApplicantRetention('2026-08-31', '2027-02-28')).toBe(false);
    expect(isPastApplicantRetention('2026-08-31', '2027-03-01')).toBe(true);

    // Leap year: closed 31 Aug 2027 -> Feb 2028 has 29 days -> deletable from 1 Mar 2028.
    expect(addCalendarMonthsClamped('2027-08-31', 6)).toBe('2028-02-29');
    expect(isPastApplicantRetention('2027-08-31', '2028-02-29')).toBe(false);
    expect(isPastApplicantRetention('2027-08-31', '2028-03-01')).toBe(true);

    // Mid-month: closed 15 Jun 2026 -> 6 months is 15 Dec 2026 -> deletable from 16 Dec 2026.
    expect(applicantDeletionDay('2026-06-15')).toBe('2026-12-16');
    expect(isPastApplicantRetention('2026-06-15', '2026-12-15')).toBe(false);
    expect(isPastApplicantRetention('2026-06-15', '2026-12-16')).toBe(true);

    // End of February to August: closed 28 Feb 2026 -> 28 Aug 2026 -> deletable from 29 Aug 2026,
    // while 1 Mar 2026 is NOT deletable on 31 Aug 2026.
    expect(isPastApplicantRetention('2026-02-28', '2026-08-29')).toBe(true);
    expect(isPastApplicantRetention('2026-03-01', '2026-08-31')).toBe(false);
    expect(isPastApplicantRetention('2026-03-01', '2026-09-02')).toBe(true);
  });

  it('selects REJECTED and WITHDRAWN applicants only once closedAt is more than 6 calendar months ago (Nairobi day)', () => {
    // 2026-08-31 23:30 EAT is 2026-08-31T20:30:00Z
    const closedAug31Nairobi = new Date('2026-08-31T20:30:00.000Z');

    expect(
      shouldPurgeApplicant(
        {
          status: 'REJECTED',
          closedAt: closedAug31Nairobi,
          convertedAt: null,
          tenancyId: null,
          tenancy: null,
        },
        new Date('2027-02-28T12:00:00.000Z'),
      ),
    ).toBe(false);

    expect(
      shouldPurgeApplicant(
        {
          status: 'REJECTED',
          closedAt: closedAug31Nairobi,
          convertedAt: null,
          tenancyId: null,
          tenancy: null,
        },
        new Date('2027-03-01T00:00:00.000+03:00'),
      ),
    ).toBe(true);

    expect(
      shouldPurgeApplicant(
        {
          status: 'WITHDRAWN',
          closedAt: new Date('2026-10-01T08:00:00.000Z'),
          convertedAt: null,
          tenancyId: null,
          tenancy: null,
        },
        new Date('2027-03-01T08:00:00.000Z'),
      ),
    ).toBe(false);
  });

  it('keeps open applicants and running tenancies, and purges CONVERTED once tenancy ENDED > 6 months ago', () => {
    const oldDate = new Date('2026-01-10T08:00:00.000Z');
    const now = new Date('2026-12-01T01:40:00.000+03:00');

    for (const status of ['ENQUIRY', 'VIEWING', 'APPLIED', 'APPROVED'] as const) {
      expect(
        shouldPurgeApplicant(
          { status, closedAt: oldDate, convertedAt: null, tenancyId: null, tenancy: null },
          now,
        ),
      ).toBe(false);
    }

    // Active or Notice tenancy -> kept even if converted a year ago
    for (const tenancyStatus of ['ACTIVE', 'NOTICE'] as const) {
      expect(
        shouldPurgeApplicant(
          {
            status: 'CONVERTED',
            closedAt: null,
            convertedAt: oldDate,
            tenancyId: '01930000-0000-7000-8000-000000000001',
            tenancy: { status: tenancyStatus, endDate: parseDateOnly('2026-02-01') },
          },
          now,
        ),
      ).toBe(false);
    }

    // Ended tenancy <= 6 months ago -> kept
    expect(
      shouldPurgeApplicant(
        {
          status: 'CONVERTED',
          closedAt: null,
          convertedAt: oldDate,
          tenancyId: '01930000-0000-7000-8000-000000000001',
          tenancy: { status: 'ENDED', endDate: parseDateOnly('2026-06-01') },
        },
        now, // 2026-12-01 is exactly 6 months, not more than 6 months
      ),
    ).toBe(false);

    // Ended tenancy > 6 months ago -> purged
    expect(
      shouldPurgeApplicant(
        {
          status: 'CONVERTED',
          closedAt: null,
          convertedAt: oldDate,
          tenancyId: '01930000-0000-7000-8000-000000000001',
          tenancy: { status: 'ENDED', endDate: parseDateOnly('2026-05-31') },
        },
        now,
      ),
    ).toBe(true);
  });

  it('purges CONVERTED applicants whose tenancy was deleted (tenancyId null) once convertedAt is > 6 months ago', () => {
    const convertedAt = new Date('2026-05-31T12:00:00.000+03:00');

    // At 6 months (2026-11-30) -> kept
    expect(
      shouldPurgeApplicant(
        {
          status: 'CONVERTED',
          closedAt: null,
          convertedAt,
          tenancyId: null,
          tenancy: null,
        },
        new Date('2026-11-30T12:00:00.000+03:00'),
      ),
    ).toBe(false);

    // At 6 months + 1 day (2026-12-01) -> purged
    expect(
      shouldPurgeApplicant(
        {
          status: 'CONVERTED',
          closedAt: null,
          convertedAt,
          tenancyId: null,
          tenancy: null,
        },
        new Date('2026-12-01T01:40:00.000+03:00'),
      ),
    ).toBe(true);
  });

  it('applies the same 6-calendar-month rule to staff notices and keeps application_invite SMS strictly GSM-7', () => {
    expect(
      isNoticePastRetention(
        new Date('2026-05-31T20:00:00.000+03:00'),
        new Date('2026-12-01T01:40:00.000+03:00'),
      ),
    ).toBe(true);
    expect(
      isNoticePastRetention(
        new Date('2026-06-01T01:00:00.000+03:00'),
        new Date('2026-12-01T01:40:00.000+03:00'),
      ),
    ).toBe(false);

    const sms = applicationInviteSmsText({
      businessName: 'Amani’s Homes — Westlands',
      vacancyTitle: 'Sunny 2BR · Kilimani…',
      shortLink: 'https://go.kodihq.co.ke/AbCdEfGh1234',
    });
    expect(isGsm7(sms)).toBe(true);
    expect(sms).toContain('please apply for');
    expect(sms).toContain('The link works for 14 days.');
  });
});

import { describe, expect, it } from 'vitest';
import { formatDay } from '../../lib/dates';
import {
  applicantDeletionDay,
  applicantRetentionText,
  applicantSourceLabel,
  applicantStatusLabel,
  documentKindLabel,
  groupViewingTimesByDay,
  hasViewingStarted,
  incomeRangeLabel,
  isApplicantClosed,
  makeTenantDefaults,
  nextViewingText,
} from './rules';

describe('applicants helpers (phase 15, slices 2 & 3)', () => {
  it('maps applicant status and source labels and closed states', () => {
    expect(applicantStatusLabel('ENQUIRY')).toBe('Enquiry');
    expect(applicantStatusLabel('VIEWING')).toBe('Viewing');
    expect(applicantStatusLabel('APPLIED')).toBe('Applied');
    expect(applicantStatusLabel('APPROVED')).toBe('Approved');
    expect(applicantStatusLabel('CONVERTED')).toBe('Converted');
    expect(applicantStatusLabel('REJECTED')).toBe('Rejected');
    expect(applicantStatusLabel('WITHDRAWN')).toBe('Withdrawn');

    expect(applicantSourceLabel('WEBSITE')).toBe('Website');
    expect(applicantSourceLabel('WHATSAPP')).toBe('WhatsApp');
    expect(applicantSourceLabel('FACEBOOK')).toBe('Facebook');
    expect(applicantSourceLabel('WALK_IN')).toBe('Walk-in');
    expect(applicantSourceLabel('PHONE')).toBe('Phone call');

    expect(isApplicantClosed('ENQUIRY')).toBe(false);
    expect(isApplicantClosed('VIEWING')).toBe(false);
    expect(isApplicantClosed('APPLIED')).toBe(false);
    expect(isApplicantClosed('APPROVED')).toBe(false);
    expect(isApplicantClosed('REJECTED')).toBe(true);
    expect(isApplicantClosed('WITHDRAWN')).toBe(true);
    expect(isApplicantClosed('CONVERTED')).toBe(true);
  });

  it('formats next viewing text in Africa/Nairobi time', () => {
    expect(nextViewingText(null)).toBe('No viewing booked');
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
        '2026-12-09T08:00:00.000Z',
        '2026-12-07T22:00:00.000Z',
        '2026-12-09T07:30:00.000Z',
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

  it('maps income range and document kind labels (slice 3)', () => {
    expect(incomeRangeLabel('UNDER_20K')).toBe('Under KES 20,000');
    expect(incomeRangeLabel('FROM_20K_TO_50K')).toBe('KES 20,000 – 50,000');
    expect(incomeRangeLabel('FROM_50K_TO_100K')).toBe('KES 50,000 – 100,000');
    expect(incomeRangeLabel('FROM_100K_TO_250K')).toBe('KES 100,000 – 250,000');
    expect(incomeRangeLabel('OVER_250K')).toBe('Over KES 250,000');

    expect(documentKindLabel('ID_DOCUMENT')).toBe('ID / Passport');
    expect(documentKindLabel('PAYSLIP')).toBe('Payslip');
    expect(documentKindLabel('BANK_STATEMENT')).toBe('Bank statement');
    expect(documentKindLabel('OTHER')).toBe('Other document');
  });

  it('computes Make tenant defaults using the later of today and availableFrom', () => {
    // Vacancy available in the future -> picks availableFrom, billingDay capped at 28
    expect(
      makeTenantDefaults({
        today: '2026-12-01',
        availableFrom: '2026-12-30',
        rentAmount: 4_500_000,
      }),
    ).toEqual({
      startDate: '2026-12-30',
      rentAmount: 4_500_000,
      billingDay: 28,
      issueMoveInInvoice: true,
    });

    // Vacancy already available -> picks today
    expect(
      makeTenantDefaults({
        today: '2026-12-15',
        availableFrom: '2026-12-01',
        rentAmount: 3_000_000,
      }),
    ).toEqual({
      startDate: '2026-12-15',
      rentAmount: 3_000_000,
      billingDay: 15,
      issueMoveInInvoice: true,
    });
  });

  it('formats "Deleted on {date}" retention text for closed applicants', () => {
    expect(applicantDeletionDay('2026-08-31')).toBe('2027-03-01');

    expect(
      applicantRetentionText({
        status: 'REJECTED',
        closedAt: '2026-08-31T14:00:00.000Z',
      }),
    ).toBe(`Deleted on ${formatDay('2027-03-01')}`);

    // Open applicant -> null
    expect(
      applicantRetentionText({
        status: 'APPROVED',
        closedAt: null,
      }),
    ).toBeNull();

    // Converted with running tenancy -> null
    expect(
      applicantRetentionText({
        status: 'CONVERTED',
        closedAt: null,
        tenancyId: 't-1',
        tenancyStatus: 'ACTIVE',
        tenancyEndDate: null,
      }),
    ).toBeNull();

    // Converted with ended tenancy -> 6 months + 1 day after endDate
    expect(
      applicantRetentionText({
        status: 'CONVERTED',
        closedAt: null,
        tenancyId: 't-1',
        tenancyStatus: 'ENDED',
        tenancyEndDate: '2026-06-15',
      }),
    ).toBe(`Deleted on ${formatDay('2026-12-16')}`);

    // Converted whose tenancy was deleted (tenancyId null) -> 6 months + 1 day after convertedAt
    expect(
      applicantRetentionText({
        status: 'CONVERTED',
        closedAt: null,
        tenancyId: null,
        convertedAt: '2026-06-01T10:00:00.000Z',
      }),
    ).toBe(`Deleted on ${formatDay('2026-12-02')}`);
  });
});

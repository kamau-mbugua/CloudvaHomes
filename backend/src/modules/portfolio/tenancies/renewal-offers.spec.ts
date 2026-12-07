import { describe, expect, it } from 'vitest';
import {
  checkRenewalWindow,
  chooseRenewalReminder,
  isRenewalWithinTwoYears,
  renewalOfferExpiresAt,
  renewalOfferSmsText,
  renewalSummaryParagraph,
} from './renewal-offers.rules.js';

describe('checkRenewalWindow (unit test 1)', () => {
  const end = '2026-12-31';

  it('is closed on day 61 before the end, open on day 60, open on the end day, and closed the day after', () => {
    // 2026-12-31 minus 60 days = 2026-11-01
    expect(checkRenewalWindow(end, '2026-10-31')).toEqual({
      open: false,
      reason: 'TOO_EARLY',
      opensOn: '2026-11-01',
    });
    expect(checkRenewalWindow(end, '2026-11-01')).toEqual({
      open: true,
      opensOn: '2026-11-01',
    });
    expect(checkRenewalWindow(end, '2026-12-31')).toEqual({
      open: true,
      opensOn: '2026-11-01',
    });
    expect(checkRenewalWindow(end, '2027-01-01')).toEqual({
      open: false,
      reason: 'PAST_END',
      opensOn: '2026-11-01',
    });
  });

  it('sets expiresAt to end of currentLeaseEndDate in Nairobi (UTC+3)', () => {
    const exp = renewalOfferExpiresAt('2026-12-31');
    expect(exp.toISOString()).toBe('2026-12-31T20:59:59.999Z');
  });
});

describe('chooseRenewalReminder (unit test 2)', () => {
  const end = '2026-12-31';

  it('picks none at 31 days, 30 at 30 days, 14 at 14 days (after 30), 14 at 10 days (neither sent), and none after end', () => {
    expect(
      chooseRenewalReminder({
        today: '2026-11-30', // 31 days left
        currentLeaseEndDate: end,
        reminded30At: null,
        reminded14At: null,
      }),
    ).toBe('none');

    expect(
      chooseRenewalReminder({
        today: '2026-12-01', // 30 days left
        currentLeaseEndDate: end,
        reminded30At: null,
        reminded14At: null,
      }),
    ).toBe('30');

    expect(
      chooseRenewalReminder({
        today: '2026-12-17', // 14 days left
        currentLeaseEndDate: end,
        reminded30At: new Date('2026-12-01T06:05:00Z'),
        reminded14At: null,
      }),
    ).toBe('14');

    expect(
      chooseRenewalReminder({
        today: '2026-12-21', // 10 days left, neither sent
        currentLeaseEndDate: end,
        reminded30At: null,
        reminded14At: null,
      }),
    ).toBe('14');

    expect(
      chooseRenewalReminder({
        today: '2027-01-01', // after end
        currentLeaseEndDate: end,
        reminded30At: null,
        reminded14At: null,
      }),
    ).toBe('none');
  });
});

describe('isRenewalWithinTwoYears (unit test 3)', () => {
  it('allows 24 months from the day after current end, and rejects one day more', () => {
    // Current end: 2026-08-31 -> renewal starts 2026-09-01 -> +24 months = 2028-09-01
    expect(isRenewalWithinTwoYears('2026-08-31', '2028-09-01')).toBe(true);
    expect(isRenewalWithinTwoYears('2026-08-31', '2028-09-02')).toBe(false);

    // Leap day edge: current end 2028-02-28 -> renewal starts 2028-02-29 -> +24 months = 2030-02-28
    expect(isRenewalWithinTwoYears('2028-02-28', '2030-02-28')).toBe(true);
    expect(isRenewalWithinTwoYears('2028-02-28', '2030-03-01')).toBe(false);
  });
});

describe('renewal formatters', () => {
  it('uses smsKes + shortPeriodLabel in SMS and KES money() in renewal paragraph', () => {
    const sms = renewalOfferSmsText({
      orgName: 'Kilimani Estates',
      unitNumber: 'A-101',
      currentLeaseEndDate: '2026-12-31',
      newLeaseEndDate: '2027-12-31',
      newRent: 48_000_00n,
      effectivePeriod: '2027-01',
      url: 'https://app.kodihq.co.ke/s/abc',
    });
    expect(sms).toContain('KES 48,000');
    expect(sms).toContain('Jan 2027');

    const para = renewalSummaryParagraph({
      currentLeaseEndDate: '2026-12-31',
      newLeaseEndDate: '2027-12-31',
      newRent: 48_000_00n,
      effectivePeriod: '2027-01',
    });
    expect(para).toBe(
      'This renews the lease that ends 2026-12-31. The lease now ends 2027-12-31. The rent is KES 48,000.00 from Jan 2027.',
    );
  });
});

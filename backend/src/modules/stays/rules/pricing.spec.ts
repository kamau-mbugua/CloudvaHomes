import { listingPriceInput, nightsOf, quoteStay } from './pricing.js';

const p = {
  nightly: 200000n,
  weekend: 300000n,
  weeklyDiscountBps: 1000,
  cleaningFee: 50000n,
  special: [],
};

describe('stays pricing rules', () => {
  it('lists each night in YYYY-MM-DD order', () => {
    expect(nightsOf('2026-12-03', '2026-12-06')).toEqual([
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ]);
  });

  it('charges weekend price on Friday and Saturday nights', () => {
    const q = quoteStay('2026-12-03', '2026-12-06', p); // Thu, Fri, Sat nights
    expect(q.nights).toBe(3);
    expect(q.total).toBe(200000n + 300000n + 300000n + 50000n);
  });

  it('special date price beats weekend price', () => {
    const q = quoteStay('2026-12-04', '2026-12-05', {
      ...p,
      special: [{ from: '2026-12-04', to: '2026-12-04', nightly: 450000n }],
    });
    expect(q.total).toBe(450000n + 50000n);
  });

  it('takes 10% off the nights for 7+ nights, rounded down to whole shillings', () => {
    const q = quoteStay('2026-12-07', '2026-12-14', {
      ...p,
      weekend: null,
      nightly: 333300n,
    }); // 7 nights
    // nights 2,333,100; 10% = 233,310 → 233,300 off
    expect(q.lines.find((l) => l.kind === 'DISCOUNT')!.amount).toBe('-233300');
    expect(q.total).toBe(2333100n - 233300n + 50000n);
  });

  it('rejects check-out on or before check-in', () => {
    expect(() => quoteStay('2026-12-05', '2026-12-05', p)).toThrow();
  });
});

describe('quoteStay — phase 21 rules', () => {
  const p = {
    nightly: 1_000_000n,
    weekend: null,
    weeklyDiscountBps: 1000,
    monthlyDiscountBps: 2500,
    cleaningFee: 0n,
    special: [],
  };

  it('uses the monthly discount instead of the weekly one from 28 nights', () => {
    const month = quoteStay('2027-02-01', '2027-03-01', p);
    expect(month.nights).toBe(28);
    expect(month.lines.find((l) => l.kind === 'DISCOUNT')).toMatchObject({
      label: '28+ nights discount',
      amount: '-7000000',
    });
    expect(month.total).toBe(21_000_000n);
    const week = quoteStay('2027-02-01', '2027-02-08', p);
    expect(week.lines.find((l) => l.kind === 'DISCOUNT')?.label).toBe('7+ nights discount');
  });

  it('charges extra guests per night above those included, outside the discount', () => {
    const q = quoteStay('2027-02-01', '2027-02-03', {
      ...p,
      extraGuestFee: 100_000n,
      guestsIncluded: 2,
      guests: 4,
    });
    expect(q.lines.find((l) => l.kind === 'EXTRA_GUESTS')).toMatchObject({
      label: '2 extra guests × 2 nights',
      amount: '400000',
    });
    expect(q.total).toBe(2_400_000n);
    // Within the included number, or no limit set: no fee.
    expect(
      quoteStay('2027-02-01', '2027-02-03', {
        ...p,
        extraGuestFee: 100_000n,
        guestsIncluded: 4,
        guests: 4,
      }).total,
    ).toBe(2_000_000n);
    expect(
      quoteStay('2027-02-01', '2027-02-03', { ...p, extraGuestFee: 100_000n, guests: 6 }).total,
    ).toBe(2_000_000n);
  });
});

describe('quoteStay — seasons & labels (phase 21, slice 1, unit tests 3 & 4)', () => {
  const base = {
    nightly: 200_000n, // KES 2,000
    weekend: 300_000n, // KES 3,000
    weeklyDiscountBps: 1000, // 10%
    cleaningFee: 50_000n,
    special: [],
  };

  it('produces identical quotes when seasons is missing or empty', () => {
    const withoutSeasons = quoteStay('2026-12-03', '2026-12-06', base);
    const withEmpty = quoteStay('2026-12-03', '2026-12-06', { ...base, seasons: [] });
    expect(withEmpty).toEqual(withoutSeasons);
    expect(withEmpty.lines[0]?.label).toBe('Night of 2026-12-03');
  });

  it('replaces both weekday and weekend rates for a fixed-price season', () => {
    // 2026-12-17 (Thu) + 2026-12-18 (Fri)
    const q = quoteStay('2026-12-17', '2026-12-19', {
      ...base,
      cleaningFee: 0n,
      seasons: [
        {
          name: 'High season',
          fromDay: '12-15',
          toDay: '01-05',
          nightlyPrice: 500_000n,
          adjustBps: null,
        },
      ],
    });
    expect(q.lines).toEqual([
      {
        kind: 'NIGHT',
        date: '2026-12-17',
        label: 'Night of 2026-12-17 (High season)',
        amount: '500000',
      },
      {
        kind: 'NIGHT',
        date: '2026-12-18',
        label: 'Night of 2026-12-18 (High season)',
        amount: '500000',
      },
    ]);
    expect(q.total).toBe(1_000_000n);
  });

  it('applies +20% and -15% seasons to weekday and weekend rates', () => {
    // 2026-07-02 (Thu, 200k) + 2026-07-03 (Fri, 300k) -> +20% = 240k, 360k
    const up = quoteStay('2026-07-02', '2026-07-04', {
      ...base,
      cleaningFee: 0n,
      seasons: [
        { name: 'Peak', fromDay: '07-01', toDay: '07-31', nightlyPrice: null, adjustBps: 2000 },
      ],
    });
    expect(up.lines.map((l) => l.amount)).toEqual(['240000', '360000']);
    expect(up.total).toBe(600_000n);

    // -15% -> 200k * 0.85 = 170k, 300k * 0.85 = 255k
    const down = quoteStay('2026-05-07', '2026-05-09', {
      ...base,
      cleaningFee: 0n,
      seasons: [
        {
          name: 'Low season',
          fromDay: '05-01',
          toDay: '05-31',
          nightlyPrice: null,
          adjustBps: -1500,
        },
      ],
    });
    expect(down.lines.map((l) => l.amount)).toEqual(['170000', '255000']);
    expect(down.total).toBe(425_000n);
  });

  it('rounds percentage-adjusted nights down to whole shillings (333,300 +15% = 383,200)', () => {
    const q = quoteStay('2026-07-06', '2026-07-07', {
      ...base,
      nightly: 333_300n,
      weekend: null,
      cleaningFee: 0n,
      seasons: [
        { name: 'Mid', fromDay: '07-01', toDay: '07-31', nightlyPrice: null, adjustBps: 1500 },
      ],
    });
    expect(q.lines[0]?.amount).toBe('383200');
    expect(q.total).toBe(383_200n);
  });

  it('lets a special price beat a season and follows decision 5 labels', () => {
    const q = quoteStay('2026-12-23', '2026-12-26', {
      ...base,
      cleaningFee: 0n,
      special: [
        { from: '2026-12-24', to: '2026-12-24', nightly: 900_000n, label: 'Christmas' },
        { from: '2026-12-25', to: '2026-12-25', nightly: 850_000n, label: null },
      ],
      seasons: [
        {
          name: 'High season',
          fromDay: '12-15',
          toDay: '01-05',
          nightlyPrice: 500_000n,
          adjustBps: null,
        },
      ],
    });
    expect(q.lines).toEqual([
      {
        kind: 'NIGHT',
        date: '2026-12-23',
        label: 'Night of 2026-12-23 (High season)',
        amount: '500000',
      },
      {
        kind: 'NIGHT',
        date: '2026-12-24',
        label: 'Night of 2026-12-24 (Christmas)',
        amount: '900000',
      },
      { kind: 'NIGHT', date: '2026-12-25', label: 'Night of 2026-12-25', amount: '850000' },
    ]);
    expect(q.total).toBe(2_250_000n);
  });

  it('computes the 7+ night discount on the nights after the season', () => {
    // 7 nights at 200k +20% = 240k each -> nightsSubtotal = 1,680,000; 10% discount = 168,000
    const q = quoteStay('2026-07-06', '2026-07-13', {
      ...base,
      weekend: null,
      cleaningFee: 0n,
      seasons: [
        { name: 'Peak', fromDay: '07-01', toDay: '07-31', nightlyPrice: null, adjustBps: 2000 },
      ],
    });
    expect(q.lines.find((l) => l.kind === 'DISCOUNT')).toMatchObject({
      label: '7+ nights discount',
      amount: '-168000',
    });
    expect(q.total).toBe(1_680_000n - 168_000n);
  });

  it('listingPriceInput maps a listing row with special prices and seasons (unit test 4)', () => {
    const input = listingPriceInput(
      {
        nightlyPrice: 400_000n,
        weekendPrice: 500_000n,
        weeklyDiscountBps: 1000,
        monthlyDiscountBps: 2000,
        cleaningFee: 50_000n,
        extraGuestFee: 100_000n,
        guestsIncluded: 2,
        specialPrices: [
          {
            fromDate: new Date('2026-12-24T00:00:00.000Z'),
            toDate: new Date('2026-12-25T00:00:00.000Z'),
            nightlyPrice: 900_000n,
            label: 'Christmas',
          },
        ],
        seasons: [
          {
            name: 'High season',
            fromDay: '12-15',
            toDay: '01-05',
            nightlyPrice: null,
            adjustBps: 2000,
          },
        ],
      },
      3,
    );

    expect(input).toEqual({
      nightly: 400_000n,
      weekend: 500_000n,
      weeklyDiscountBps: 1000,
      monthlyDiscountBps: 2000,
      cleaningFee: 50_000n,
      extraGuestFee: 100_000n,
      guestsIncluded: 2,
      guests: 3,
      special: [{ from: '2026-12-24', to: '2026-12-25', nightly: 900_000n, label: 'Christmas' }],
      seasons: [
        {
          name: 'High season',
          fromDay: '12-15',
          toDay: '01-05',
          nightlyPrice: null,
          adjustBps: 2000,
        },
      ],
    });
  });

  it('leaves price and night line labels unchanged for a rules-only season (slice 2 unit test 5)', () => {
    const q = quoteStay('2026-12-17', '2026-12-19', {
      ...base,
      cleaningFee: 0n,
      seasons: [
        {
          name: 'Rules only',
          fromDay: '12-15',
          toDay: '01-05',
          nightlyPrice: null,
          adjustBps: null,
        },
      ],
    });
    expect(q.lines).toEqual([
      { kind: 'NIGHT', date: '2026-12-17', label: 'Night of 2026-12-17', amount: '200000' },
      { kind: 'NIGHT', date: '2026-12-18', label: 'Night of 2026-12-18', amount: '300000' },
    ]);
    expect(q.total).toBe(500_000n);
  });
});

import { describe, expect, it } from 'vitest';
import { buildSpecialPricesPayload } from './specialPrices';

describe('stays special prices frontend rules (unit test 5b)', () => {
  it('builds an { items } payload and allows a one-night range (last night = first night)', () => {
    const res = buildSpecialPricesPayload([
      {
        fromDate: '2026-12-25',
        toDate: '2026-12-25',
        nightlyKes: '9500',
        label: '  Christmas Day  ',
      },
    ]);
    expect(res).toEqual({
      ok: true,
      payload: {
        items: [
          {
            fromDate: '2026-12-25',
            toDate: '2026-12-25',
            nightlyPrice: '950000',
            label: 'Christmas Day',
          },
        ],
      },
    });
  });

  it('refuses a last night before the first night', () => {
    const res = buildSpecialPricesPayload([
      { fromDate: '2026-12-26', toDate: '2026-12-25', nightlyKes: '9500', label: '' },
    ]);
    expect(res.ok).toBe(false);
  });

  it('treats ranges that share a night as overlapping, and allows consecutive nights', () => {
    const overlapping = buildSpecialPricesPayload([
      { fromDate: '2026-12-20', toDate: '2026-12-24', nightlyKes: '8000', label: '' },
      { fromDate: '2026-12-24', toDate: '2026-12-26', nightlyKes: '9000', label: '' },
    ]);
    expect(overlapping).toEqual({
      ok: false,
      error: 'Special price date ranges cannot overlap.',
    });

    const touching = buildSpecialPricesPayload([
      { fromDate: '2026-12-20', toDate: '2026-12-23', nightlyKes: '8000', label: '' },
      { fromDate: '2026-12-24', toDate: '2026-12-26', nightlyKes: '9000', label: '' },
    ]);
    expect(touching.ok).toBe(true);
  });
});

import { readWithholdingTax, storeWithholdingTax, withholdingFor } from './vendor-bill-math.js';

describe('withholdingFor', () => {
  it('calculates exact basis-point percentages in minor units', () => {
    // KES 100,000.00 at 3% (300 bps) = KES 3,000.00
    expect(withholdingFor(10_000_000n, 300)).toBe(300_000n);
    // KES 50,000.00 at 5% (500 bps) = KES 2,500.00
    expect(withholdingFor(5_000_000n, 500)).toBe(250_000n);
  });

  it('rounds half up to the nearest cent', () => {
    // KES 333.33 (33,333 cents) at 3% = 999.99 cents -> 1,000 cents (KES 10.00)
    expect(withholdingFor(33_333n, 300)).toBe(1_000n);
    // Exact half-cent: 100 cents at 50 bps = 0.50 cents -> 1 cent
    expect(withholdingFor(100n, 50)).toBe(1n);
    // Just below half-cent: 99 cents at 50 bps = 0.495 cents -> 0 cents
    expect(withholdingFor(99n, 50)).toBe(0n);
  });

  it('returns 0 for non-positive gross or rate', () => {
    expect(withholdingFor(0n, 300)).toBe(0n);
    expect(withholdingFor(-100n, 300)).toBe(0n);
    expect(withholdingFor(10_000n, 0)).toBe(0n);
  });
});

describe('readWithholdingTax & storeWithholdingTax', () => {
  it('defaults to off when missing or malformed', () => {
    expect(readWithholdingTax(null)).toEqual({ enabled: false, rateBps: 300 });
    expect(readWithholdingTax({})).toEqual({ enabled: false, rateBps: 300 });
    expect(readWithholdingTax({ withholdingTax: { enabled: true, rateBps: 500 } })).toEqual({
      enabled: true,
      rateBps: 500,
    });
    expect(storeWithholdingTax({ enabled: true, rateBps: 500 })).toEqual({
      enabled: true,
      rateBps: 500,
    });
  });
});

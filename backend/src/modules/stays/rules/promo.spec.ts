import { describe, expect, it } from 'vitest';
import {
  checkPromoCode,
  normalizePromoCode,
  promoDiscount,
  promoLabel,
  promoProblem,
  type PromoCodeFields,
  type PromoCodeForCheck,
} from './promo.js';

describe('normalizePromoCode & checkPromoCode (unit test 1)', () => {
  const validPercent: PromoCodeFields = {
    code: 'KARIBU10',
    kind: 'PERCENT',
    percentBps: 1000,
    amountOff: null,
    validFrom: null,
    validTo: null,
    minNights: null,
    maxUses: null,
  };

  const validAmount: PromoCodeFields = {
    code: 'SAVE-500',
    kind: 'AMOUNT',
    percentBps: null,
    amountOff: 50_000n,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    minNights: 2,
    maxUses: 100,
  };

  it('normalizes whitespace and case', () => {
    expect(normalizePromoCode('  karibu10  ')).toBe('KARIBU10');
    expect(normalizePromoCode('save-2026')).toBe('SAVE-2026');
  });

  it('accepts valid percent and amount codes at range edges', () => {
    expect(checkPromoCode(validPercent)).toEqual([]);
    expect(checkPromoCode(validAmount)).toEqual([]);
    expect(
      checkPromoCode({
        ...validPercent,
        code: 'ABC',
        percentBps: 100,
        minNights: 2,
        maxUses: 1,
        validFrom: '2026-12-10',
        validTo: '2026-12-10',
      }),
    ).toEqual([]);
    expect(
      checkPromoCode({
        ...validPercent,
        code: 'A1234567890123456789', // 20 chars
        percentBps: 9000,
        minNights: 365,
        maxUses: 100_000,
      }),
    ).toEqual([]);
  });

  it('validates code format on code', () => {
    for (const bad of ['AB', 'A12345678901234567890', 'KARIBU 10', 'KARIBU_10', '']) {
      expect(checkPromoCode({ ...validPercent, code: bad })).toEqual([
        { field: 'code', message: 'Use 3 to 20 letters, digits or -' },
      ]);
    }
  });

  it('validates percentBps and amountOff exclusivity and ranges', () => {
    expect(checkPromoCode({ ...validPercent, percentBps: 99 })).toEqual([
      { field: 'percentBps', message: 'Set a percentage from 1% to 90%' },
    ]);
    expect(checkPromoCode({ ...validPercent, percentBps: 0 })).toEqual([
      { field: 'percentBps', message: 'Set a percentage from 1% to 90%' },
    ]);
    expect(checkPromoCode({ ...validPercent, percentBps: 9001 })).toEqual([
      { field: 'percentBps', message: 'Set a percentage from 1% to 90%' },
    ]);
    expect(checkPromoCode({ ...validPercent, percentBps: null })).toEqual([
      { field: 'percentBps', message: 'Set a percentage from 1% to 90%' },
    ]);
    expect(checkPromoCode({ ...validPercent, amountOff: 10_000n })).toEqual([
      { field: 'amountOff', message: 'Set a percentage from 1% to 90%' },
    ]);

    expect(checkPromoCode({ ...validAmount, amountOff: 0n })).toEqual([
      { field: 'amountOff', message: 'Set an amount above 0' },
    ]);
    expect(checkPromoCode({ ...validAmount, amountOff: null })).toEqual([
      { field: 'amountOff', message: 'Set an amount above 0' },
    ]);
    expect(checkPromoCode({ ...validAmount, percentBps: 1000 })).toEqual([
      { field: 'percentBps', message: 'Set an amount above 0' },
    ]);
  });

  it('validates validTo >= validFrom, minNights, and maxUses', () => {
    expect(
      checkPromoCode({ ...validPercent, validFrom: '2026-12-10', validTo: '2026-12-09' }),
    ).toEqual([{ field: 'validTo', message: "The end date can't be before the start date" }]);

    expect(checkPromoCode({ ...validPercent, minNights: 1 })).toEqual([
      { field: 'minNights', message: 'Minimum nights must be from 2 to 365' },
    ]);
    expect(checkPromoCode({ ...validPercent, minNights: 366 })).toEqual([
      { field: 'minNights', message: 'Minimum nights must be from 2 to 365' },
    ]);

    expect(checkPromoCode({ ...validPercent, maxUses: 0 })).toEqual([
      { field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' },
    ]);
    expect(checkPromoCode({ ...validPercent, maxUses: 100_001 })).toEqual([
      { field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' },
    ]);
  });
});

describe('promoProblem (unit test 2)', () => {
  const basePromo: PromoCodeForCheck = {
    active: true,
    listingId: null,
    validFrom: '2026-12-01',
    validTo: '2026-12-31',
    minNights: 3,
    maxUses: 5,
  };
  const baseCtx = {
    today: '2026-12-15',
    nights: 3,
    listingId: 'list-1',
    usesInHand: 4,
  };

  it('returns null when every check passes including inclusive boundary dates and maxUses - 1', () => {
    expect(promoProblem(basePromo, baseCtx)).toBeNull();
    expect(promoProblem(basePromo, { ...baseCtx, today: '2026-12-01' })).toBeNull();
    expect(promoProblem(basePromo, { ...baseCtx, today: '2026-12-31' })).toBeNull();
    expect(
      promoProblem({ ...basePromo, maxUses: null }, { ...baseCtx, usesInHand: 9999 }),
    ).toBeNull();
  });

  it('returns each Decision 5 message word for word', () => {
    expect(promoProblem(null, baseCtx)).toBe("This code isn't valid");
    expect(promoProblem({ ...basePromo, active: false }, baseCtx)).toBe("This code isn't valid");
    expect(promoProblem({ ...basePromo, listingId: 'list-other' }, baseCtx)).toBe(
      "This code isn't valid",
    );
    expect(promoProblem(basePromo, { ...baseCtx, today: '2026-11-30' })).toBe(
      "This code isn't valid yet",
    );
    expect(promoProblem(basePromo, { ...baseCtx, today: '2027-01-01' })).toBe(
      'This code has expired',
    );
    expect(promoProblem(basePromo, { ...baseCtx, nights: 2 })).toBe(
      'This code needs a stay of at least 3 nights',
    );
    expect(promoProblem(basePromo, { ...baseCtx, usesInHand: 5 })).toBe(
      'This code has been used up',
    );
  });

  it('returns the first failing check in order (paused + expired says not valid)', () => {
    expect(
      promoProblem(
        { ...basePromo, active: false, validTo: '2026-12-01', minNights: 10, maxUses: 1 },
        { ...baseCtx, today: '2026-12-15', nights: 1, usesInHand: 5 },
      ),
    ).toBe("This code isn't valid");
  });
});

describe('promoDiscount & promoLabel', () => {
  it('computes rounded percentage, capped amount, and exact labels', () => {
    expect(
      promoDiscount(333_300n, {
        code: 'KARIBU10',
        kind: 'PERCENT',
        percentBps: 500,
        amountOff: null,
      }),
    ).toBe(16_600n);
    expect(
      promoDiscount(200_000n, {
        code: 'KARIBU',
        kind: 'AMOUNT',
        percentBps: null,
        amountOff: 500_000n,
      }),
    ).toBe(200_000n);
    expect(
      promoLabel({ code: 'KARIBU10', kind: 'PERCENT', percentBps: 1000, amountOff: null }),
    ).toBe('Promo code KARIBU10 (10%)');
    expect(promoLabel({ code: 'HALF', kind: 'PERCENT', percentBps: 1250, amountOff: null })).toBe(
      'Promo code HALF (12.5%)',
    );
    expect(
      promoLabel({ code: 'KARIBU', kind: 'AMOUNT', percentBps: null, amountOff: 100_000n }),
    ).toBe('Promo code KARIBU');
  });
});

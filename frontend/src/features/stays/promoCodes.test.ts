import { describe, expect, it } from 'vitest';
import {
  checkPromoCode,
  emptyPromoCodeDraft,
  formatPromoDiscount,
  formatPromoUses,
  parsePromoCodeForm,
  promoCodeToDraft,
} from './promoCodes';
import type { PromoCode } from './types';

describe('promoCodes helper (unit test 4)', () => {
  it('maps PERCENT form draft to API payload and back, clearing amountOff and uppercasing code', () => {
    const parsed = parsePromoCodeForm({
      ...emptyPromoCodeDraft(),
      code: '  karibu10  ',
      kind: 'PERCENT',
      percent: '12.5',
      amountKes: '500', // unused when kind is PERCENT; must become null
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      minNights: '3',
      maxUses: '25',
      active: true,
    });
    expect(parsed).toEqual({
      ok: true,
      payload: {
        code: 'KARIBU10',
        kind: 'PERCENT',
        percentBps: 1250,
        amountOff: null,
        listingId: null,
        validFrom: '2026-12-01',
        validTo: '2026-12-31',
        minNights: 3,
        maxUses: 25,
        active: true,
      },
    });

    const roundTrip = promoCodeToDraft({
      id: 'p1',
      ...(parsed.ok ? parsed.payload : ({} as never)),
      listingTitle: null,
      usesInHand: 3,
      createdAt: '',
      updatedAt: '',
    } as PromoCode);
    expect(roundTrip).toEqual({
      code: 'KARIBU10',
      kind: 'PERCENT',
      percent: '12.5',
      amountKes: '',
      listingId: '',
      validFrom: '2026-12-01',
      validTo: '2026-12-31',
      minNights: '3',
      maxUses: '25',
      active: true,
    });
  });

  it('maps AMOUNT form draft (shillings <-> minor units) and clears percentBps', () => {
    const parsed = parsePromoCodeForm({
      ...emptyPromoCodeDraft(),
      code: 'save-1000',
      kind: 'AMOUNT',
      percent: '15', // unused; must become null
      amountKes: '1000',
      listingId: 'list-1',
      active: false,
    });
    expect(parsed).toEqual({
      ok: true,
      payload: {
        code: 'SAVE-1000',
        kind: 'AMOUNT',
        percentBps: null,
        amountOff: '100000',
        listingId: 'list-1',
        validFrom: null,
        validTo: null,
        minNights: null,
        maxUses: null,
        active: false,
      },
    });

    const back = promoCodeToDraft({
      id: 'p2',
      ...(parsed.ok ? parsed.payload : ({} as never)),
      listingTitle: 'Coral Cottage',
      usesInHand: 0,
      createdAt: '',
      updatedAt: '',
    } as PromoCode);
    expect(back.amountKes).toBe('1000');
    expect(back.percent).toBe('');
    expect(back.active).toBe(false);
  });

  it('uses the same validation messages as the backend', () => {
    expect(
      checkPromoCode({
        code: 'AB',
        kind: 'PERCENT',
        percentBps: 1000,
        amountOff: null,
        validFrom: null,
        validTo: null,
        minNights: null,
        maxUses: null,
      }),
    ).toEqual([{ field: 'code', message: 'Use 3 to 20 letters, digits or -' }]);

    expect(
      checkPromoCode({
        code: 'KARIBU',
        kind: 'PERCENT',
        percentBps: 0,
        amountOff: null,
        validFrom: null,
        validTo: null,
        minNights: null,
        maxUses: null,
      }),
    ).toEqual([{ field: 'percentBps', message: 'Set a percentage from 1% to 90%' }]);

    expect(
      checkPromoCode({
        code: 'KARIBU',
        kind: 'AMOUNT',
        percentBps: null,
        amountOff: 0n,
        validFrom: null,
        validTo: null,
        minNights: null,
        maxUses: null,
      }),
    ).toEqual([{ field: 'amountOff', message: 'Set an amount above 0' }]);

    expect(
      checkPromoCode({
        code: 'KARIBU',
        kind: 'PERCENT',
        percentBps: 1000,
        amountOff: null,
        validFrom: '2026-12-10',
        validTo: '2026-12-09',
        minNights: null,
        maxUses: null,
      }),
    ).toEqual([{ field: 'validTo', message: "The end date can't be before the start date" }]);

    expect(
      checkPromoCode({
        code: 'KARIBU',
        kind: 'PERCENT',
        percentBps: 1000,
        amountOff: null,
        validFrom: null,
        validTo: null,
        minNights: 1,
        maxUses: null,
      }),
    ).toEqual([{ field: 'minNights', message: 'Minimum nights must be from 2 to 365' }]);

    expect(
      checkPromoCode({
        code: 'KARIBU',
        kind: 'PERCENT',
        percentBps: 1000,
        amountOff: null,
        validFrom: null,
        validTo: null,
        minNights: null,
        maxUses: 0,
      }),
    ).toEqual([{ field: 'maxUses', message: 'Maximum uses must be from 1 to 100,000' }]);
  });

  it('allows a code that starts and ends on the same day', () => {
    expect(
      checkPromoCode({
        code: 'ONEDAY',
        kind: 'PERCENT',
        percentBps: 1000,
        amountOff: null,
        validFrom: '2027-06-10',
        validTo: '2027-06-10',
        minNights: null,
        maxUses: null,
      }),
    ).toEqual([]);
  });

  it('formats discount and uses text', () => {
    expect(formatPromoDiscount({ kind: 'PERCENT', percentBps: 1000, amountOff: null })).toBe(
      '10% off',
    );
    expect(formatPromoDiscount({ kind: 'AMOUNT', percentBps: null, amountOff: '100000' })).toBe(
      'KES 1,000 off',
    );
    expect(formatPromoUses({ usesInHand: 3, maxUses: 10 })).toBe('3 of 10 used');
    expect(formatPromoUses({ usesInHand: 3, maxUses: null })).toBe('3 used');
  });
});

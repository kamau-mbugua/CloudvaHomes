import { AppError } from '../../common/errors/app-error.js';
import {
  computeWorkOrderQuote,
  formatQuoteQuantity,
  parsePositiveQuantityMilli,
  quoteLineAmount,
} from './work-order-math.js';

describe('work-order-math', () => {
  it('parses positive quantities up to 3 decimal places and rejects zero, negative or >3dp', () => {
    expect(parsePositiveQuantityMilli(1.5)).toBe(1500n);
    expect(parsePositiveQuantityMilli('0.333')).toBe(333n);
    expect(parsePositiveQuantityMilli('2')).toBe(2000n);
    expect(parsePositiveQuantityMilli(0)).toBeNull();
    expect(parsePositiveQuantityMilli('0.000')).toBeNull();
    expect(parsePositiveQuantityMilli(-1)).toBeNull();
    expect(parsePositiveQuantityMilli('-0.5')).toBeNull();
    expect(parsePositiveQuantityMilli('1.2345')).toBeNull();
    expect(parsePositiveQuantityMilli(Number.NaN)).toBeNull();
  });

  it('rounds quantity × unitAmount half up to whole minor units', () => {
    expect(quoteLineAmount(1500n, 1000n)).toBe(1500n);
    expect(quoteLineAmount(2000n, 250n)).toBe(500n);
    expect(quoteLineAmount(333n, 100n)).toBe(33n);
    expect(quoteLineAmount(335n, 100n)).toBe(34n);
  });

  it('computes quote lines and total', () => {
    const res = computeWorkOrderQuote([
      { description: '  Copper pipe ', quantity: 1.5, unitAmount: 1000 },
      { description: 'Sealant', quantity: '2', unitAmount: 250 },
      { description: 'Washer A', quantity: 0.333, unitAmount: 100 },
      { description: 'Washer B', quantity: 0.335, unitAmount: 100 },
    ]);
    expect(res.lines.map((l) => [l.description, l.quantity, l.amount])).toEqual([
      ['Copper pipe', '1.500', 1500n],
      ['Sealant', '2.000', 500n],
      ['Washer A', '0.333', 33n],
      ['Washer B', '0.335', 34n],
    ]);
    expect(res.total).toBe(2067n);
    expect(formatQuoteQuantity('1.500')).toBe('1.5');
    expect(formatQuoteQuantity('2.000')).toBe('2');
    expect(formatQuoteQuantity('0.335')).toBe('0.335');
  });

  it('rejects bad quantities, negative unit prices, >30 lines and lines above 1,000,000,000', () => {
    const fieldOf = (fn: () => unknown) => {
      try {
        fn();
        throw new Error('expected AppError');
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        const err = e as AppError;
        expect(err.status).toBe(422);
        return err.details?.map((d) => d.field);
      }
    };

    expect(
      fieldOf(() => computeWorkOrderQuote([{ description: 'x', quantity: 0, unitAmount: 100 }])),
    ).toEqual(['lines[0].quantity']);

    expect(
      fieldOf(() => computeWorkOrderQuote([{ description: 'x', quantity: -2, unitAmount: 100 }])),
    ).toEqual(['lines[0].quantity']);

    expect(
      fieldOf(() => computeWorkOrderQuote([{ description: 'x', quantity: 1, unitAmount: -5 }])),
    ).toEqual(['lines[0].unitAmount']);

    expect(fieldOf(() => computeWorkOrderQuote([]))).toEqual(['lines']);

    const thirtyOne = Array.from({ length: 31 }, (_, i) => ({
      description: `Line ${i}`,
      quantity: 1,
      unitAmount: 100,
    }));
    expect(fieldOf(() => computeWorkOrderQuote(thirtyOne))).toEqual(['lines']);

    expect(
      fieldOf(() =>
        computeWorkOrderQuote([{ description: 'Too big', quantity: 2, unitAmount: 600_000_000 }]),
      ),
    ).toEqual(['lines[0].amount']);
  });
});

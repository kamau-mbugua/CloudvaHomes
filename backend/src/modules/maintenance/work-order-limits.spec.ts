import { workOrderLimits } from './work-order-limits.js';

describe('workOrderLimits', () => {
  it('returns false for both when neither rule nor landlord limit is set', () => {
    expect(workOrderLimits({ amount: 5_000_000n, rule: null, landlordLimit: null })).toEqual({
      needsApprover: false,
      needsLandlord: false,
    });
  });

  it('applies the organisation rule at or above minAmount (including minAmount = 0)', () => {
    const rule = { minAmount: 5_000_000n };
    expect(workOrderLimits({ amount: 4_999_900n, rule, landlordLimit: null })).toEqual({
      needsApprover: false,
      needsLandlord: false,
    });
    expect(workOrderLimits({ amount: 5_000_000n, rule, landlordLimit: null })).toEqual({
      needsApprover: true,
      needsLandlord: false,
    });
    expect(workOrderLimits({ amount: 0n, rule: { minAmount: 0n }, landlordLimit: null })).toEqual({
      needsApprover: true,
      needsLandlord: false,
    });
  });

  it('applies the landlord limit at or above landlordLimit when set', () => {
    expect(workOrderLimits({ amount: 2_999_999n, rule: null, landlordLimit: 3_000_000n })).toEqual({
      needsApprover: false,
      needsLandlord: false,
    });
    expect(workOrderLimits({ amount: 3_000_000n, rule: null, landlordLimit: 3_000_000n })).toEqual({
      needsApprover: false,
      needsLandlord: true,
    });
    expect(workOrderLimits({ amount: null, rule: null, landlordLimit: 3_000_000n })).toEqual({
      needsApprover: false,
      needsLandlord: false,
    });
  });

  it('evaluates both limits independently when both are set', () => {
    const rule = { minAmount: 2_000_000n };
    const landlordLimit = 3_000_000n;
    expect(workOrderLimits({ amount: 1_500_000n, rule, landlordLimit })).toEqual({
      needsApprover: false,
      needsLandlord: false,
    });
    expect(workOrderLimits({ amount: 2_500_000n, rule, landlordLimit })).toEqual({
      needsApprover: true,
      needsLandlord: false,
    });
    expect(workOrderLimits({ amount: 4_000_000n, rule, landlordLimit })).toEqual({
      needsApprover: true,
      needsLandlord: true,
    });
  });
});

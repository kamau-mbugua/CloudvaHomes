import { describe, expect, it } from 'vitest';
import {
  TENANT_PROGRESS_STEPS,
  tenantRatingDisplay,
  tenantStageDisplay,
} from './requestProgress';

describe('tenantStageDisplay', () => {
  it('lists the five progress steps in order', () => {
    expect(TENANT_PROGRESS_STEPS.map((s) => s.label)).toEqual([
      'Reported',
      'Arranged',
      'Under way',
      'Being checked',
      'Resolved',
    ]);
  });

  it('maps each stage to its label and step index, with Cancelled standing alone', () => {
    expect(tenantStageDisplay('REPORTED')).toMatchObject({
      label: 'Reported',
      isCancelled: false,
      activeIndex: 0,
    });
    expect(tenantStageDisplay('ARRANGED')).toMatchObject({
      label: 'Arranged',
      isCancelled: false,
      activeIndex: 1,
    });
    expect(tenantStageDisplay('IN_PROGRESS')).toMatchObject({
      label: 'Under way',
      isCancelled: false,
      activeIndex: 2,
    });
    expect(tenantStageDisplay('CHECKING')).toMatchObject({
      label: 'Being checked',
      isCancelled: false,
      activeIndex: 3,
    });
    expect(tenantStageDisplay('RESOLVED')).toMatchObject({
      label: 'Resolved',
      isCancelled: false,
      activeIndex: 4,
    });
    expect(tenantStageDisplay('CANCELLED')).toMatchObject({
      label: 'Cancelled',
      isCancelled: true,
      activeIndex: -1,
    });
  });
});

describe('tenantRatingDisplay', () => {
  it('shows the rate button only when canRate is true and no rating exists yet', () => {
    expect(tenantRatingDisplay({ canRate: true, rating: null })).toEqual({
      showRateButton: true,
      showSavedRating: false,
    });
    expect(tenantRatingDisplay({ canRate: false, rating: null })).toEqual({
      showRateButton: false,
      showSavedRating: false,
    });
    expect(
      tenantRatingDisplay({
        canRate: false,
        rating: { stars: 5, comment: 'Great', ratedAt: '2026-12-05T10:00:00Z' },
      }),
    ).toEqual({
      showRateButton: false,
      showSavedRating: true,
    });
  });
});

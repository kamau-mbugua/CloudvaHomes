import { describe, expect, it } from 'vitest';
import {
  canTenantRate,
  roundRatingAvg,
  TENANT_RATING_WINDOW_DAYS,
  tenantStage,
  tenantVendorName,
} from './tenant-maintenance.rules.js';

describe('tenantStage', () => {
  const base = { status: 'OPEN', vendorId: null, vendorCompletedAt: null };

  it('returns CANCELLED and RESOLVED from the request status', () => {
    expect(tenantStage({ ...base, status: 'CANCELLED' }, [{ status: 'IN_PROGRESS' }])).toBe(
      'CANCELLED',
    );
    expect(tenantStage({ ...base, status: 'RESOLVED' }, [{ status: 'DONE' }])).toBe('RESOLVED');
  });

  it('returns CHECKING when a work order is DONE or later and none is IN_PROGRESS, or quick assign completed', () => {
    expect(tenantStage(base, [{ status: 'DONE' }])).toBe('CHECKING');
    expect(tenantStage(base, [{ status: 'VERIFIED' }])).toBe('CHECKING');
    expect(tenantStage(base, [{ status: 'PAID' }])).toBe('CHECKING');
    expect(tenantStage({ ...base, vendorCompletedAt: new Date() }, [])).toBe('CHECKING');
  });

  it('lets first match win: DONE beside IN_PROGRESS gives IN_PROGRESS, and SENT with IN_PROGRESS request stays ARRANGED', () => {
    expect(tenantStage(base, [{ status: 'DONE' }, { status: 'IN_PROGRESS' }])).toBe('IN_PROGRESS');
    expect(tenantStage({ ...base, status: 'IN_PROGRESS' }, [])).toBe('IN_PROGRESS');
    expect(tenantStage({ ...base, status: 'IN_PROGRESS' }, [{ status: 'SENT' }])).toBe('ARRANGED');
  });

  it('returns ARRANGED for quick assign or SENT/QUOTED/APPROVED work orders', () => {
    expect(tenantStage({ ...base, vendorId: 'v1' }, [])).toBe('ARRANGED');
    expect(tenantStage(base, [{ status: 'SENT' }])).toBe('ARRANGED');
    expect(tenantStage(base, [{ status: 'QUOTED' }])).toBe('ARRANGED');
    expect(tenantStage(base, [{ status: 'APPROVED' }])).toBe('ARRANGED');
  });

  it('ignores CANCELLED and DRAFT work orders and falls back to REPORTED', () => {
    expect(tenantStage(base, [])).toBe('REPORTED');
    expect(tenantStage(base, [{ status: 'DRAFT' }])).toBe('REPORTED');
    expect(tenantStage(base, [{ status: 'CANCELLED' }])).toBe('REPORTED');
  });
});

describe('tenantVendorName', () => {
  it('hides draft and cancelled work orders and shows sent work order or quick-assign vendor', () => {
    const t1 = new Date('2026-12-01T10:00:00Z');
    const t2 = new Date('2026-12-02T10:00:00Z');
    expect(
      tenantVendorName({ vendor: null }, [
        { status: 'DRAFT', createdAt: t1, vendor: { name: 'A' } },
      ]),
    ).toBeNull();
    expect(
      tenantVendorName({ vendor: null }, [
        { status: 'CANCELLED', createdAt: t1, vendor: { name: 'A' } },
      ]),
    ).toBeNull();
    expect(tenantVendorName({ vendor: { name: 'QuickFix' } }, [])).toBe('QuickFix');
    expect(
      tenantVendorName({ vendor: null }, [
        { status: 'SENT', createdAt: t1, vendor: { name: 'First' } },
        { status: 'DONE', createdAt: t2, vendor: { name: 'Latest' } },
      ]),
    ).toBe('Latest');
  });
});

describe('canTenantRate', () => {
  const now = new Date('2026-12-10T12:00:00Z');

  it('allows rating only when RESOLVED, unrated, and within 30 days', () => {
    expect(
      canTenantRate(
        { status: 'RESOLVED', resolvedAt: new Date(now.getTime() - 1000), tenantRating: null },
        now,
      ),
    ).toBe(true);
    expect(canTenantRate({ status: 'OPEN', resolvedAt: null, tenantRating: null }, now)).toBe(
      false,
    );
    expect(
      canTenantRate(
        { status: 'RESOLVED', resolvedAt: new Date(now.getTime() - 1000), tenantRating: 5 },
        now,
      ),
    ).toBe(false);
    expect(
      canTenantRate(
        {
          status: 'RESOLVED',
          resolvedAt: new Date(now.getTime() - (TENANT_RATING_WINDOW_DAYS + 1) * 86_400_000),
          tenantRating: null,
        },
        now,
      ),
    ).toBe(false);
  });
});

describe('roundRatingAvg', () => {
  it('rounds half up to one decimal and returns null for 0 count', () => {
    expect(roundRatingAvg(0, 0)).toBeNull();
    expect(roundRatingAvg(5, 1)).toBe(5);
    expect(roundRatingAvg(9, 2)).toBe(4.5);
    // 17 / 4 = 4.25 -> rounds half up to 4.3
    expect(roundRatingAvg(17, 4)).toBe(4.3);
    // 13 / 3 = 4.333... -> 4.3
    expect(roundRatingAvg(13, 3)).toBe(4.3);
    // 14 / 3 = 4.666... -> 4.7
    expect(roundRatingAvg(14, 3)).toBe(4.7);
  });
});

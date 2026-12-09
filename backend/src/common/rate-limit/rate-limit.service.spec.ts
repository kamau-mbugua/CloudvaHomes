import { describe, expect, it, vi } from 'vitest';
import { RateLimitService, windowStartFor } from './rate-limit.service.js';

describe('RateLimitService.isLimited & assertNotLimited', () => {
  it('returns false below limit and true at or above limit without writing', async () => {
    const findUnique = vi.fn();
    const queryRaw = vi.fn();
    const prisma = {
      rateLimitBucket: { findUnique },
      $queryRaw: queryRaw,
    } as any;
    const svc = new RateLimitService(prisma);
    const rule = { key: 'gate:miss:u1:p1', limit: 10, windowSeconds: 600 };
    const now = new Date('2026-12-05T12:05:00Z');

    findUnique.mockResolvedValueOnce(null);
    expect(await svc.isLimited(rule, now)).toBe(false);
    expect(findUnique).toHaveBeenCalledWith({
      where: {
        key_windowStart: {
          key: 'gate:miss:u1:p1',
          windowStart: windowStartFor(now, 600),
        },
      },
      select: { count: true },
    });

    findUnique.mockResolvedValueOnce({ count: 9 });
    expect(await svc.isLimited(rule, now)).toBe(false);

    findUnique.mockResolvedValueOnce({ count: 10 });
    expect(await svc.isLimited(rule, now)).toBe(true);

    findUnique.mockResolvedValueOnce({ count: 10 });
    await expect(svc.assertNotLimited(rule)).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });
});

describe('RateLimitService.take & refund', () => {
  it('take returns ok: true at limit, ok: false at limit + 1 without throwing, and windowStart for now', async () => {
    const queryRaw = vi.fn();
    const prisma = { $queryRaw: queryRaw } as any;
    const svc = new RateLimitService(prisma);
    const rule = { key: 'pub:promo:ip:1.2.3.4:org1', limit: 20, windowSeconds: 3600 };
    const now = new Date('2026-12-09T10:25:00Z');
    const expectedWindow = windowStartFor(now, 3600);

    queryRaw.mockResolvedValueOnce([{ count: 20 }]);
    expect(await svc.take(rule, now)).toEqual({ ok: true, windowStart: expectedWindow });

    queryRaw.mockResolvedValueOnce([{ count: 21 }]);
    expect(await svc.take(rule, now)).toEqual({ ok: false, windowStart: expectedWindow });
  });

  it('refund targets the exact windowStart passed in, not the current window', async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const prisma = { $executeRaw: executeRaw } as any;
    const svc = new RateLimitService(prisma);
    const rule = { key: 'pub:promo:ip:1.2.3.4:org1', limit: 20, windowSeconds: 3600 };
    const earlierWindow = new Date('2026-12-09T09:00:00Z');

    await svc.refund(rule, earlierWindow);

    expect(executeRaw).toHaveBeenCalledTimes(1);
    const [, passedKey, passedWindow] = executeRaw.mock.calls[0]!;
    expect(passedKey).toBe('pub:promo:ip:1.2.3.4:org1');
    expect(passedWindow).toEqual(earlierWindow);
  });
});

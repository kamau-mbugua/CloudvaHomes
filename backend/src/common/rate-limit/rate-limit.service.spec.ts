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

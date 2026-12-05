import {
  DEFAULT_RESPONSE_HOURS,
  isOverdue,
  readResponseTargets,
  storeResponseTargets,
  targetAt,
  validateResponseHours,
} from './sla.js';

describe('maintenance SLA', () => {
  const now = new Date('2026-11-24T12:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it('is late after the priority’s hours, only while open', () => {
    expect(
      isOverdue(
        { priority: 'URGENT', status: 'OPEN', createdAt: ago(25) },
        now,
        DEFAULT_RESPONSE_HOURS,
      ),
    ).toBe(true);
    expect(
      isOverdue(
        { priority: 'URGENT', status: 'OPEN', createdAt: ago(23) },
        now,
        DEFAULT_RESPONSE_HOURS,
      ),
    ).toBe(false);
    expect(
      isOverdue(
        { priority: 'LOW', status: 'IN_PROGRESS', createdAt: ago(200) },
        now,
        DEFAULT_RESPONSE_HOURS,
      ),
    ).toBe(false);
    expect(
      isOverdue(
        { priority: 'LOW', status: 'IN_PROGRESS', createdAt: ago(400) },
        now,
        DEFAULT_RESPONSE_HOURS,
      ),
    ).toBe(true);
    expect(
      isOverdue(
        { priority: 'HIGH', status: 'RESOLVED', createdAt: ago(400) },
        now,
        DEFAULT_RESPONSE_HOURS,
      ),
    ).toBe(false);
  });

  it('defaults match 24/72/168/336 and showToTenants is false', () => {
    expect(DEFAULT_RESPONSE_HOURS).toEqual({ URGENT: 24, HIGH: 72, MEDIUM: 168, LOW: 336 });
    expect(readResponseTargets(null)).toEqual({
      hours: { URGENT: 24, HIGH: 72, MEDIUM: 168, LOW: 336 },
      showToTenants: false,
    });
  });

  it('custom hours change isOverdue and targetAt', () => {
    const custom = { URGENT: 2, HIGH: 12, MEDIUM: 48, LOW: 96 };
    expect(isOverdue({ priority: 'URGENT', status: 'OPEN', createdAt: ago(3) }, now, custom)).toBe(
      true,
    );
    expect(isOverdue({ priority: 'URGENT', status: 'OPEN', createdAt: ago(1) }, now, custom)).toBe(
      false,
    );
    expect(targetAt({ priority: 'URGENT', createdAt: ago(3) }, custom).toISOString()).toBe(
      ago(1).toISOString(),
    );
  });

  it('readResponseTargets falls back on missing or invalid values and round-trips valid ones', () => {
    expect(readResponseTargets({ responseTargets: { hours: { URGENT: 0 } } })).toEqual({
      hours: DEFAULT_RESPONSE_HOURS,
      showToTenants: false,
    });
    expect(
      readResponseTargets({
        responseTargets: {
          hours: { URGENT: 20, HIGH: 10, MEDIUM: 40, LOW: 80 },
          showToTenants: true,
        },
      }),
    ).toEqual({
      hours: DEFAULT_RESPONSE_HOURS,
      showToTenants: true,
    });
    const stored = storeResponseTargets({
      hours: { URGENT: 4, HIGH: 24, MEDIUM: 72, LOW: 168 },
      showToTenants: true,
    });
    expect(readResponseTargets({ responseTargets: stored })).toEqual({
      hours: { URGENT: 4, HIGH: 24, MEDIUM: 72, LOW: 168 },
      showToTenants: true,
    });
  });

  it('validateResponseHours enforces integer bounds [1..2160] and non-decreasing order', () => {
    expect(validateResponseHours({ URGENT: 2, HIGH: 2, MEDIUM: 2, LOW: 2 })).toEqual([]);
    expect(validateResponseHours({ URGENT: 0, HIGH: 24, MEDIUM: 48, LOW: 72 })).toHaveLength(1);
    expect(validateResponseHours({ URGENT: 1, HIGH: 24, MEDIUM: 48, LOW: 2161 })).toHaveLength(1);
    expect(validateResponseHours({ URGENT: 1.5, HIGH: 24, MEDIUM: 48, LOW: 72 })).toHaveLength(1);
    const badOrder = validateResponseHours({ URGENT: 48, HIGH: 24, MEDIUM: 72, LOW: 168 });
    expect(badOrder).toHaveLength(1);
    expect(badOrder[0]!.field).toBe('responseTargets.hours.HIGH');
  });
});

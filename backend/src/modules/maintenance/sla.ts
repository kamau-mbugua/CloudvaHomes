import type { Prisma } from '../../generated/prisma/client.js';

export type ResponsePriority = 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';

export type ResponseHours = Record<ResponsePriority, number>;

export interface ResponseTargetsSetting {
  hours: ResponseHours;
  showToTenants: boolean;
}

export const MIN_RESPONSE_HOURS = 1;
export const MAX_RESPONSE_HOURS = 2160; // 90 days

/** Default hours to resolve a job by priority (phase 18): later than this, it's late. */
export const DEFAULT_RESPONSE_HOURS: Readonly<ResponseHours> = {
  URGENT: 24,
  HIGH: 72,
  MEDIUM: 168,
  LOW: 336,
};

export const RESPONSE_PRIORITIES: readonly ResponsePriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'];

export interface ResponseHoursValidationError {
  field: string;
  message: string;
}

/**
 * Validates that every priority has an integer hour count in [1, 2160] and that targets do not
 * decrease from URGENT → HIGH → MEDIUM → LOW.
 */
export function validateResponseHours(
  hours: Partial<ResponseHours>,
): ResponseHoursValidationError[] {
  const errors: ResponseHoursValidationError[] = [];
  for (const p of RESPONSE_PRIORITIES) {
    const v = hours[p];
    if (
      typeof v !== 'number' ||
      !Number.isInteger(v) ||
      v < MIN_RESPONSE_HOURS ||
      v > MAX_RESPONSE_HOURS
    ) {
      errors.push({
        field: `responseTargets.hours.${p}`,
        message: `${p} target must be a whole number of hours between ${MIN_RESPONSE_HOURS} and ${MAX_RESPONSE_HOURS}`,
      });
    }
  }
  if (errors.length > 0) return errors;

  const pairs: readonly [ResponsePriority, ResponsePriority][] = [
    ['URGENT', 'HIGH'],
    ['HIGH', 'MEDIUM'],
    ['MEDIUM', 'LOW'],
  ];
  for (const [faster, slower] of pairs) {
    if (hours[slower]! < hours[faster]!) {
      errors.push({
        field: `responseTargets.hours.${slower}`,
        message: `${slower} target must be at least ${faster} (${hours[faster]} hours)`,
      });
    }
  }
  return errors;
}

/**
 * Reads `Organization.settings.responseTargets`. Falls back to defaults on missing or invalid
 * values so older organisations behave identically to before slice 5.
 */
export function readResponseTargets(settings: unknown): ResponseTargetsSetting {
  const fallback: ResponseTargetsSetting = {
    hours: { ...DEFAULT_RESPONSE_HOURS },
    showToTenants: false,
  };
  if (!settings || typeof settings !== 'object') return fallback;
  const raw = (settings as Record<string, unknown>).responseTargets;
  if (!raw || typeof raw !== 'object') return fallback;
  const rec = raw as Record<string, unknown>;
  const showToTenants = typeof rec.showToTenants === 'boolean' ? rec.showToTenants : false;
  const rawHours = rec.hours;
  if (!rawHours || typeof rawHours !== 'object') {
    return { hours: { ...DEFAULT_RESPONSE_HOURS }, showToTenants };
  }
  const h = rawHours as Record<string, unknown>;
  const candidate: Partial<ResponseHours> = {
    URGENT: typeof h.URGENT === 'number' ? h.URGENT : undefined,
    HIGH: typeof h.HIGH === 'number' ? h.HIGH : undefined,
    MEDIUM: typeof h.MEDIUM === 'number' ? h.MEDIUM : undefined,
    LOW: typeof h.LOW === 'number' ? h.LOW : undefined,
  };
  if (validateResponseHours(candidate).length > 0) {
    return { hours: { ...DEFAULT_RESPONSE_HOURS }, showToTenants };
  }
  return {
    hours: {
      URGENT: candidate.URGENT!,
      HIGH: candidate.HIGH!,
      MEDIUM: candidate.MEDIUM!,
      LOW: candidate.LOW!,
    },
    showToTenants,
  };
}

export function storeResponseTargets(value: ResponseTargetsSetting): Prisma.JsonObject {
  return {
    hours: {
      URGENT: value.hours.URGENT,
      HIGH: value.hours.HIGH,
      MEDIUM: value.hours.MEDIUM,
      LOW: value.hours.LOW,
    },
    showToTenants: value.showToTenants,
  };
}

export function targetAt(
  p: { priority: ResponsePriority; createdAt: Date },
  hours: Readonly<ResponseHours>,
): Date {
  return new Date(p.createdAt.getTime() + hours[p.priority] * 3_600_000);
}

export function isOverdue(
  p: { priority: ResponsePriority; status: string; createdAt: Date },
  now: Date,
  hours: Readonly<ResponseHours>,
): boolean {
  if (p.status !== 'OPEN' && p.status !== 'IN_PROGRESS') return false;
  return now.getTime() - p.createdAt.getTime() > hours[p.priority] * 3_600_000;
}

/** The same rule as a query: open jobs older than their priority allows. */
export function overdueWhere(
  now: Date,
  hours: Readonly<ResponseHours>,
): Prisma.MaintenanceRequestWhereInput {
  return {
    status: { in: ['OPEN', 'IN_PROGRESS'] },
    OR: RESPONSE_PRIORITIES.map((priority) => ({
      priority,
      createdAt: { lt: new Date(now.getTime() - hours[priority] * 3_600_000) },
    })),
  };
}

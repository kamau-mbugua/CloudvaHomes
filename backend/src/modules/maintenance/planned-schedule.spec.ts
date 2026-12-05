import { describe, expect, it } from 'vitest';
import { parseDateOnly } from '../../common/dates/date-only.js';
import { decidePlannedAutoSend, planNextRun } from './planned-schedule.js';

describe('planNextRun', () => {
  it('returns null when nextDue is in the future', () => {
    expect(
      planNextRun(
        { nextDue: '2026-07-01', dayOfMonth: 1, everyMonths: 1, endDate: null },
        '2026-06-15',
      ),
    ).toEqual({
      plannedFor: null,
      nextDue: '2026-07-01',
      deactivate: false,
    });
  });

  it('creates one run when due today and advances nextDue by everyMonths', () => {
    expect(
      planNextRun(
        { nextDue: '2026-06-01', dayOfMonth: 1, everyMonths: 3, endDate: null },
        '2026-06-01',
      ),
    ).toEqual({
      plannedFor: '2026-06-01',
      nextDue: '2026-09-01',
      deactivate: false,
    });
  });

  it('never backfills missed months — only the latest due date is created', () => {
    expect(
      planNextRun(
        { nextDue: '2026-01-15', dayOfMonth: 15, everyMonths: 1, endDate: null },
        '2026-06-20',
      ),
    ).toEqual({
      plannedFor: '2026-06-15',
      nextDue: '2026-07-15',
      deactivate: false,
    });
  });

  it('deactivates once nextDue passes endDate', () => {
    expect(
      planNextRun(
        {
          nextDue: '2026-06-01',
          dayOfMonth: 1,
          everyMonths: 3,
          endDate: parseDateOnly('2026-08-31'),
        },
        '2026-06-01',
      ),
    ).toEqual({
      plannedFor: '2026-06-01',
      nextDue: '2026-09-01',
      deactivate: true,
    });
  });

  it('returns null and deactivates if nextDue is already past endDate', () => {
    expect(
      planNextRun(
        {
          nextDue: '2026-09-01',
          dayOfMonth: 1,
          everyMonths: 1,
          endDate: parseDateOnly('2026-08-01'),
        },
        '2026-09-05',
      ),
    ).toEqual({
      plannedFor: null,
      nextDue: '2026-09-01',
      deactivate: true,
    });
  });
});

describe('decidePlannedAutoSend', () => {
  it('drafts with READY_TO_SEND when autoSend is off', () => {
    expect(
      decidePlannedAutoSend({
        autoSend: false,
        quoteRequired: true,
        agreedAmount: null,
        rule: null,
        landlordLimit: null,
      }),
    ).toEqual({ send: false, reason: 'READY_TO_SEND' });
  });

  it('sends when autoSend is on and quoteRequired is true regardless of limits', () => {
    expect(
      decidePlannedAutoSend({
        autoSend: true,
        quoteRequired: true,
        agreedAmount: null,
        rule: { minAmount: 0n },
        landlordLimit: 0n,
      }),
    ).toEqual({ send: true, reason: 'AUTO_SEND' });
  });

  it('sends when autoSend is on, quoteRequired is false, and agreedAmount is below all limits', () => {
    expect(
      decidePlannedAutoSend({
        autoSend: true,
        quoteRequired: false,
        agreedAmount: 499_900n,
        rule: { minAmount: 500_000n },
        landlordLimit: 1_000_000n,
      }),
    ).toEqual({ send: true, reason: 'AUTO_SEND' });
  });

  it('drafts with NEEDS_APPROVAL when agreedAmount meets or exceeds the org rule', () => {
    expect(
      decidePlannedAutoSend({
        autoSend: true,
        quoteRequired: false,
        agreedAmount: 500_000n,
        rule: { minAmount: 500_000n },
        landlordLimit: null,
      }),
    ).toEqual({ send: false, reason: 'NEEDS_APPROVAL' });
  });

  it('drafts with NEEDS_APPROVAL when agreedAmount meets or exceeds the landlord limit', () => {
    expect(
      decidePlannedAutoSend({
        autoSend: true,
        quoteRequired: false,
        agreedAmount: 1_000_000n,
        rule: null,
        landlordLimit: 1_000_000n,
      }),
    ).toEqual({ send: false, reason: 'NEEDS_APPROVAL' });
  });
});

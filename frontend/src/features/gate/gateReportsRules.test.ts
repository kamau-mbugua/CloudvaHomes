import { describe, expect, it } from 'vitest';
import {
  buildNairobiIsoDateTime,
  gateDailyCsvFilename,
  gateInsideAtCsvFilename,
  gateLogCsvFilename,
  lastNDaysRange,
  validateGateReportRange,
  validateInsideAtInput,
} from './gateReportsRules';

describe('gateReportsRules (frontend unit test 4)', () => {
  it('builds explicit +03:00 ISO date-time strings from date and time', () => {
    expect(buildNairobiIsoDateTime('2026-12-06', '14:30')).toBe('2026-12-06T14:30:00+03:00');
    expect(buildNairobiIsoDateTime('2026-12-06', '00:00')).toBe('2026-12-06T00:00:00+03:00');
    expect(buildNairobiIsoDateTime('bad', '14:30')).toBeNull();
    expect(buildNairobiIsoDateTime('2026-12-06', '25:00')).toBeNull();
  });

  it('validates inside-at input (property required, not in future)', () => {
    const now = new Date('2026-12-06T15:00:00+03:00');
    expect(validateInsideAtInput('p1', '2026-12-06', '14:30', now)).toEqual({
      ok: true,
      at: '2026-12-06T14:30:00+03:00',
    });
    expect(validateInsideAtInput('', '2026-12-06', '14:30', now).ok).toBe(false);
    expect(validateInsideAtInput('p1', '2026-12-06', '15:01', now).ok).toBe(false);
  });

  it('validates 92-day inclusive range and computes default 7-day range', () => {
    expect(validateGateReportRange('2026-01-01', '2026-04-02')).toEqual({ ok: true });
    expect(validateGateReportRange('2026-01-01', '2026-04-03').ok).toBe(false);
    expect(validateGateReportRange('2026-03-10', '2026-03-09').ok).toBe(false);
    expect(lastNDaysRange('2026-12-06', 7)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
  });

  it('builds CSV filenames with and without property code', () => {
    expect(gateLogCsvFilename('2026-12-01', '2026-12-06')).toBe(
      'gate-log-2026-12-01-to-2026-12-06.csv',
    );
    expect(gateLogCsvFilename('2026-12-01', '2026-12-06', 'SUN')).toBe(
      'gate-log-sun-2026-12-01-to-2026-12-06.csv',
    );
    expect(gateDailyCsvFilename('2026-12-01', '2026-12-06', 'KIL')).toBe(
      'gate-daily-kil-2026-12-01-to-2026-12-06.csv',
    );
    expect(gateInsideAtCsvFilename('2026-12-06', 'SUN')).toBe('gate-inside-at-sun-2026-12-06.csv');
  });
});

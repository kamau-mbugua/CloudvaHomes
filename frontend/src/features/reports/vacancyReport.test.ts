import { describe, expect, it } from 'vitest';
import {
  buildSourceShareRows,
  checkVacancyDateRange,
  defaultVacancyReportRange,
  formatReportDays,
  readReportTab,
} from './rules';

describe('vacancy report formatting and date helpers', () => {
  it('computes source share percentages sorted by count', () => {
    expect(buildSourceShareRows({})).toEqual([]);
    expect(
      buildSourceShareRows({
        WEBSITE: 1,
        WHATSAPP: 2,
        WAITLIST: 1,
        EMBED: 0,
      }),
    ).toEqual([
      { source: 'WHATSAPP', label: 'WhatsApp', count: 2, sharePct: 50 },
      { source: 'WAITLIST', label: 'Waitlist', count: 1, sharePct: 25 },
      { source: 'WEBSITE', label: 'Website', count: 1, sharePct: 25 },
    ]);
  });

  it('formats days and validates the 366-day report window', () => {
    expect(formatReportDays(null)).toBe('—');
    expect(formatReportDays(0)).toBe('0 days');
    expect(formatReportDays(1)).toBe('1 day');
    expect(formatReportDays(12)).toBe('12 days');
    expect(formatReportDays(5.5)).toBe('5.5 days');

    expect(defaultVacancyReportRange('2026-12-01')).toEqual({
      from: '2026-09-03',
      to: '2026-12-01',
    });
    expect(checkVacancyDateRange('2026-01-01', '2026-12-31')).toBeNull();
    expect(checkVacancyDateRange('2026-01-01', '2027-01-05')).toContain('366 days');
    expect(checkVacancyDateRange('2026-12-10', '2026-12-01')).toContain('before');
    expect(readReportTab('vacancies')).toBe('vacancies');
  });
});

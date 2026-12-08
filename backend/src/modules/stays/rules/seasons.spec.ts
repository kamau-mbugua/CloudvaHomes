import { describe, expect, it } from 'vitest';
import { checkSeasons, seasonCovers } from './seasons.js';

describe('seasonCovers (unit test 1)', () => {
  it('covers first, middle, and last night of an ordinary season, and not outside', () => {
    const s = { fromDay: '06-01', toDay: '06-30' };
    expect(seasonCovers(s, '2026-05-31')).toBe(false);
    expect(seasonCovers(s, '2026-06-01')).toBe(true);
    expect(seasonCovers(s, '2026-06-15')).toBe(true);
    expect(seasonCovers(s, '2026-06-30')).toBe(true);
    expect(seasonCovers(s, '2026-07-01')).toBe(false);
  });

  it('handles seasons wrapping past the new year (12-15 to 01-05)', () => {
    const s = { fromDay: '12-15', toDay: '01-05' };
    expect(seasonCovers(s, '2026-12-14')).toBe(false);
    expect(seasonCovers(s, '2026-12-15')).toBe(true);
    expect(seasonCovers(s, '2026-12-31')).toBe(true);
    expect(seasonCovers(s, '2027-01-01')).toBe(true);
    expect(seasonCovers(s, '2027-01-05')).toBe(true);
    expect(seasonCovers(s, '2027-01-06')).toBe(false);
  });

  it('covers only that single night for a one-night season', () => {
    const s = { fromDay: '12-25', toDay: '12-25' };
    expect(seasonCovers(s, '2026-12-24')).toBe(false);
    expect(seasonCovers(s, '2026-12-25')).toBe(true);
    expect(seasonCovers(s, '2026-12-26')).toBe(false);
  });

  it('covers leap day 29 February when spanning across it', () => {
    const s = { fromDay: '02-20', toDay: '03-05' };
    expect(seasonCovers(s, '2028-02-29')).toBe(true);
  });
});

describe('checkSeasons (unit test 2)', () => {
  it('refuses invalid MM-DD boundaries including 13-01, 02-30, and 02-29 on their fields', () => {
    for (const bad of ['13-01', '02-30', '02-29']) {
      const fromErr = checkSeasons([
        { name: 'Test', fromDay: bad, toDay: '03-10', nightlyPrice: 500_000n },
      ]);
      expect(fromErr?.field).toBe('items[0].fromDay');

      const toErr = checkSeasons([
        { name: 'Test', fromDay: '01-10', toDay: bad, nightlyPrice: 500_000n },
      ]);
      expect(toErr?.field).toBe('items[0].toDay');
    }
  });

  it('says why 29 February is refused, and refuses a price in cents', () => {
    expect(
      checkSeasons([{ name: 'Leap', fromDay: '02-29', toDay: '03-05', adjustBps: 1000 }]),
    ).toEqual({
      field: 'items[0].fromDay',
      message: '29 February cannot be a season start or end date',
    });
    expect(
      checkSeasons([{ name: 'Cents', fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_050n }]),
    ).toEqual({ field: 'items[0].nightlyPrice', message: 'Use whole shillings' });
  });

  it('refuses empty and 61-character names', () => {
    expect(
      checkSeasons([{ name: '   ', fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_000n }])
        ?.field,
    ).toBe('items[0].name');

    expect(
      checkSeasons([
        { name: 'a'.repeat(61), fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_000n },
      ])?.field,
    ).toBe('items[0].name');
  });

  it('refuses both nightlyPrice and adjustBps, and neither', () => {
    expect(
      checkSeasons([
        {
          name: 'Both',
          fromDay: '06-01',
          toDay: '06-10',
          nightlyPrice: 500_000n,
          adjustBps: 1000,
        },
      ])?.field,
    ).toBe('items[0]');

    expect(
      checkSeasons([
        { name: 'Neither', fromDay: '06-01', toDay: '06-10', nightlyPrice: null, adjustBps: null },
      ])?.field,
    ).toBe('items[0]');
  });

  it('refuses adjustBps of 0, -9001, and 30001', () => {
    for (const bps of [0, -9001, 30001]) {
      expect(
        checkSeasons([{ name: 'Bad pct', fromDay: '06-01', toDay: '06-10', adjustBps: bps }])
          ?.field,
      ).toBe('items[0].adjustBps');
    }
  });

  it('refuses more than 20 seasons', () => {
    const twentyOne = Array.from({ length: 21 }, (_, i) => {
      const m = String((i % 12) + 1).padStart(2, '0');
      const d = String(Math.floor(i / 12) + 1).padStart(2, '0');
      return { name: `S${i + 1}`, fromDay: `${m}-${d}`, toDay: `${m}-${d}`, adjustBps: 1000 };
    });
    expect(checkSeasons(twentyOne)?.field).toBe('items');
  });

  it('refuses overlaps including same day, nested, two wrapping, and wrapping vs Jan 1-3', () => {
    // Same day
    const sameDay = checkSeasons([
      { name: 'A', fromDay: '06-01', toDay: '06-15', adjustBps: 1000 },
      { name: 'B', fromDay: '06-15', toDay: '06-30', adjustBps: 1500 },
    ]);
    expect(sameDay).toEqual({ field: 'items', message: 'A and B overlap' });

    // Nested
    const nested = checkSeasons([
      { name: 'Summer', fromDay: '06-01', toDay: '08-31', adjustBps: 1000 },
      { name: 'July Peak', fromDay: '07-10', toDay: '07-20', nightlyPrice: 800_000n },
    ]);
    expect(nested).toEqual({ field: 'items', message: 'Summer and July Peak overlap' });

    // Two wrapping seasons
    const twoWrap = checkSeasons([
      { name: 'High season', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
      { name: 'Christmas', fromDay: '12-20', toDay: '01-02', nightlyPrice: 900_000n },
    ]);
    expect(twoWrap).toEqual({ field: 'items', message: 'High season and Christmas overlap' });

    // Wrapping season vs 01-01 to 01-03
    const wrapVsJan = checkSeasons([
      { name: 'Festive', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
      { name: 'New Year', fromDay: '01-01', toDay: '01-03', nightlyPrice: 950_000n },
    ]);
    expect(wrapVsJan).toEqual({ field: 'items', message: 'Festive and New Year overlap' });
  });

  it('allows touching seasons (06-01..06-30 and 07-01..07-31)', () => {
    expect(
      checkSeasons([
        { name: 'June', fromDay: '06-01', toDay: '06-30', adjustBps: 1000 },
        { name: 'July', fromDay: '07-01', toDay: '07-31', adjustBps: 2000 },
      ]),
    ).toBeNull();
  });
});

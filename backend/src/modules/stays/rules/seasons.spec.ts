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

describe('checkSeasons (slice 1 unit test 2 + slice 2 unit test 4)', () => {
  it('refuses invalid MM-DD boundaries including 13-01, 02-30, and 02-29 on their fields', () => {
    for (const bad of ['13-01', '02-30', '02-29']) {
      const fromErr = checkSeasons(
        [{ name: 'Test', fromDay: bad, toDay: '03-10', nightlyPrice: 500_000n }],
        1,
      );
      expect(fromErr?.field).toBe('items[0].fromDay');

      const toErr = checkSeasons(
        [{ name: 'Test', fromDay: '01-10', toDay: bad, nightlyPrice: 500_000n }],
        1,
      );
      expect(toErr?.field).toBe('items[0].toDay');
    }
  });

  it('refuses empty and 61-character names', () => {
    expect(
      checkSeasons([{ name: '   ', fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_000n }], 1)
        ?.field,
    ).toBe('items[0].name');

    expect(
      checkSeasons(
        [{ name: 'a'.repeat(61), fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_000n }],
        1,
      )?.field,
    ).toBe('items[0].name');
  });

  it('refuses both nightlyPrice and adjustBps, and refuses a season with no price or stay rule', () => {
    expect(
      checkSeasons(
        [
          {
            name: 'Both',
            fromDay: '06-01',
            toDay: '06-10',
            nightlyPrice: 500_000n,
            adjustBps: 1000,
          },
        ],
        1,
      )?.field,
    ).toBe('items[0]');

    expect(
      checkSeasons(
        [
          {
            name: 'Nothing',
            fromDay: '06-01',
            toDay: '06-10',
            nightlyPrice: null,
            adjustBps: null,
          },
        ],
        1,
      ),
    ).toEqual({ field: 'items[0]', message: 'Set a price change or a stay rule' });
  });

  it('refuses adjustBps of 0, -9001, and 30001', () => {
    for (const bps of [0, -9001, 30001]) {
      expect(
        checkSeasons([{ name: 'Bad pct', fromDay: '06-01', toDay: '06-10', adjustBps: bps }], 1)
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
    expect(checkSeasons(twentyOne, 1)?.field).toBe('items');
  });

  it('refuses overlaps including same day, nested, two wrapping, and wrapping vs Jan 1-3', () => {
    expect(
      checkSeasons(
        [
          { name: 'A', fromDay: '06-01', toDay: '06-15', adjustBps: 1000 },
          { name: 'B', fromDay: '06-15', toDay: '06-30', adjustBps: 1500 },
        ],
        1,
      ),
    ).toEqual({ field: 'items', message: 'A and B overlap' });

    expect(
      checkSeasons(
        [
          { name: 'Summer', fromDay: '06-01', toDay: '08-31', adjustBps: 1000 },
          { name: 'July Peak', fromDay: '07-10', toDay: '07-20', nightlyPrice: 800_000n },
        ],
        1,
      ),
    ).toEqual({ field: 'items', message: 'Summer and July Peak overlap' });

    expect(
      checkSeasons(
        [
          { name: 'High season', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
          { name: 'Christmas', fromDay: '12-20', toDay: '01-02', nightlyPrice: 900_000n },
        ],
        1,
      ),
    ).toEqual({ field: 'items', message: 'High season and Christmas overlap' });

    expect(
      checkSeasons(
        [
          { name: 'Festive', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
          { name: 'New Year', fromDay: '01-01', toDay: '01-03', nightlyPrice: 950_000n },
        ],
        1,
      ),
    ).toEqual({ field: 'items', message: 'Festive and New Year overlap' });
  });

  it('allows touching seasons (06-01..06-30 and 07-01..07-31)', () => {
    expect(
      checkSeasons(
        [
          { name: 'June', fromDay: '06-01', toDay: '06-30', adjustBps: 1000 },
          { name: 'July', fromDay: '07-01', toDay: '07-31', adjustBps: 2000 },
        ],
        1,
      ),
    ).toBeNull();
  });

  it('validates minNights, maxNights (against season min and listing min), checkInDays, and allows checkInDays-only', () => {
    // minNights out of range
    expect(
      checkSeasons([{ name: 'Min0', fromDay: '06-01', toDay: '06-10', minNights: 0 }], 1)?.field,
    ).toBe('items[0].minNights');
    expect(
      checkSeasons([{ name: 'Min366', fromDay: '06-01', toDay: '06-10', minNights: 366 }], 1)
        ?.field,
    ).toBe('items[0].minNights');

    // maxNights out of range
    expect(
      checkSeasons([{ name: 'Max0', fromDay: '06-01', toDay: '06-10', maxNights: 0 }], 1)?.field,
    ).toBe('items[0].maxNights');
    expect(
      checkSeasons([{ name: 'Max366', fromDay: '06-01', toDay: '06-10', maxNights: 366 }], 1)
        ?.field,
    ).toBe('items[0].maxNights');

    // max below season's min
    expect(
      checkSeasons(
        [{ name: 'BadMax', fromDay: '06-01', toDay: '06-10', minNights: 5, maxNights: 4 }],
        1,
      )?.field,
    ).toBe('items[0].maxNights');

    // max below listing's min when season sets no min
    expect(
      checkSeasons([{ name: 'BadMaxListing', fromDay: '06-01', toDay: '06-10', maxNights: 2 }], 3)
        ?.field,
    ).toBe('items[0].maxNights');

    // checkInDays out of range or repeated
    expect(
      checkSeasons([{ name: 'BadDay', fromDay: '06-01', toDay: '06-10', checkInDays: [7] }], 1)
        ?.field,
    ).toBe('items[0].checkInDays');
    expect(
      checkSeasons([{ name: 'DupDay', fromDay: '06-01', toDay: '06-10', checkInDays: [6, 6] }], 1)
        ?.field,
    ).toBe('items[0].checkInDays');

    // A season with only checkInDays is allowed
    expect(
      checkSeasons([{ name: 'Sat Only', fromDay: '06-01', toDay: '06-10', checkInDays: [6] }], 1),
    ).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildSeasonsPayload,
  checkSeasons,
  formatSeasonSummary,
  seasonToDraft,
  toDraftSeasons,
  type DraftSeason,
} from './seasons';

describe('stays seasons frontend rules (slice 1 unit test 5a + slice 2 unit test 6a)', () => {
  it('converts percent adjustments, fixed prices, and stay rules to API shape and back', () => {
    const drafts: DraftSeason[] = [
      {
        name: '  High season  ',
        fromMonth: 12,
        fromDay: 15,
        toMonth: 1,
        toDay: 5,
        mode: 'INCREASE',
        value: '25',
        minNights: '5',
        maxNights: '14',
        checkInDays: [6, 5],
      },
      {
        name: 'Low season',
        fromMonth: 5,
        fromDay: 1,
        toMonth: 5,
        toDay: 31,
        mode: 'DECREASE',
        value: '15',
        minNights: '',
        maxNights: '',
        checkInDays: [],
      },
      {
        name: 'Easter',
        fromMonth: 4,
        fromDay: 1,
        toMonth: 4,
        toDay: 10,
        mode: 'FIXED',
        value: '8500',
        minNights: '',
        maxNights: '',
        checkInDays: [],
      },
      {
        name: 'Saturday only',
        fromMonth: 8,
        fromDay: 1,
        toMonth: 8,
        toDay: 31,
        mode: 'NONE',
        value: '',
        minNights: '3',
        maxNights: '',
        checkInDays: [6],
      },
    ];

    const built = buildSeasonsPayload(drafts, 2);
    expect(built).toEqual({
      ok: true,
      payload: {
        items: [
          {
            name: 'High season',
            fromDay: '12-15',
            toDay: '01-05',
            adjustBps: 2500,
            minNights: 5,
            maxNights: 14,
            checkInDays: [5, 6],
          },
          { name: 'Low season', fromDay: '05-01', toDay: '05-31', adjustBps: -1500 },
          { name: 'Easter', fromDay: '04-01', toDay: '04-10', nightlyPrice: '850000' },
          {
            name: 'Saturday only',
            fromDay: '08-01',
            toDay: '08-31',
            minNights: 3,
            checkInDays: [6],
          },
        ],
      },
    });

    const roundTrip = toDraftSeasons([
      {
        id: '1',
        name: 'High season',
        fromDay: '12-15',
        toDay: '01-05',
        nightlyPrice: null,
        adjustBps: 2500,
        minNights: 5,
        maxNights: 14,
        checkInDays: [5, 6],
      },
      {
        id: '2',
        name: 'Saturday only',
        fromDay: '08-01',
        toDay: '08-31',
        nightlyPrice: null,
        adjustBps: null,
        minNights: 3,
        maxNights: null,
        checkInDays: [6],
      },
    ]);
    expect(roundTrip).toEqual([
      {
        name: 'High season',
        fromMonth: 12,
        fromDay: 15,
        toMonth: 1,
        toDay: 5,
        mode: 'INCREASE',
        value: '25',
        minNights: '5',
        maxNights: '14',
        checkInDays: [5, 6],
      },
      {
        name: 'Saturday only',
        fromMonth: 8,
        fromDay: 1,
        toMonth: 8,
        toDay: 31,
        mode: 'NONE',
        value: '',
        minNights: '3',
        maxNights: '',
        checkInDays: [6],
      },
    ]);

    expect(
      seasonToDraft({
        id: '4',
        name: 'One',
        fromDay: '06-01',
        toDay: '06-01',
        nightlyPrice: '500000',
        adjustBps: null,
        minNights: null,
        maxNights: null,
        checkInDays: [],
      }).value,
    ).toBe('5000');

    expect(
      formatSeasonSummary(
        {
          id: '1',
          name: 'High season',
          fromDay: '12-15',
          toDay: '01-05',
          nightlyPrice: null,
          adjustBps: 2000,
          minNights: 5,
          maxNights: null,
          checkInDays: [6],
        },
        (m) => `KES ${m / 100}`,
      ),
    ).toBe('High season (15 Dec to 5 Jan): +20%, min 5 nights, check-in Sat');
  });

  it('rejects out-of-range percentages, stay rules, and seasons that change nothing', () => {
    const emptyStay = { minNights: '', maxNights: '', checkInDays: [] as number[] };
    expect(
      buildSeasonsPayload(
        [{ name: 'Too high', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'INCREASE', value: '301', ...emptyStay }],
        1,
      ).ok,
    ).toBe(false);
    expect(
      buildSeasonsPayload(
        [{ name: 'Zero', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'INCREASE', value: '0', ...emptyStay }],
        1,
      ).ok,
    ).toBe(false);
    expect(
      buildSeasonsPayload(
        [{ name: 'Too low', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'DECREASE', value: '91', ...emptyStay }],
        1,
      ).ok,
    ).toBe(false);

    // Neither price nor stay rule
    expect(
      buildSeasonsPayload(
        [{ name: 'Empty', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'NONE', value: '', ...emptyStay }],
        1,
      ),
    ).toEqual({ ok: false, error: 'Set a price change or a stay rule' });

    // Max below listing min
    expect(
      buildSeasonsPayload(
        [{ name: 'ShortMax', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'NONE', value: '', minNights: '', maxNights: '2', checkInDays: [] }],
        3,
      ).ok,
    ).toBe(false);
  });

  it('catches overlaps across the new year with the same message as the backend', () => {
    const emptyStay = { minNights: '', maxNights: '', checkInDays: [] as number[] };
    const res = buildSeasonsPayload(
      [
        { name: 'High season', fromMonth: 12, fromDay: 15, toMonth: 1, toDay: 5, mode: 'INCREASE', value: '20', ...emptyStay },
        { name: 'Christmas', fromMonth: 12, fromDay: 24, toMonth: 12, toDay: 26, mode: 'FIXED', value: '9000', ...emptyStay },
      ],
      1,
    );
    expect(res).toEqual({ ok: false, error: 'High season and Christmas overlap' });

    const wrapVsJan = checkSeasons(
      [
        { name: 'Festive', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
        { name: 'New Year', fromDay: '01-01', toDay: '01-03', adjustBps: 3000 },
      ],
      1,
    );
    expect(wrapVsJan).toEqual({ field: 'items', message: 'Festive and New Year overlap' });
  });

  it('refuses 02-29 boundaries and allows touching seasons', () => {
    expect(
      checkSeasons([{ name: 'Leap', fromDay: '02-29', toDay: '03-05', adjustBps: 1000 }], 1)
        ?.field,
    ).toBe('items[0].fromDay');
    expect(
      checkSeasons(
        [
          { name: 'June', fromDay: '06-01', toDay: '06-30', adjustBps: 1000 },
          { name: 'July', fromDay: '07-01', toDay: '07-31', adjustBps: 1500 },
        ],
        1,
      ),
    ).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildSeasonsPayload,
  checkSeasons,
  seasonToDraft,
  toDraftSeasons,
  type DraftSeason,
} from './seasons';

describe('stays seasons frontend rules (unit test 5a)', () => {
  it('converts percent adjustments to basis points and back', () => {
    const drafts: DraftSeason[] = [
      {
        name: '  High season  ',
        fromMonth: 12,
        fromDay: 15,
        toMonth: 1,
        toDay: 5,
        mode: 'INCREASE',
        value: '25',
      },
      {
        name: 'Low season',
        fromMonth: 5,
        fromDay: 1,
        toMonth: 5,
        toDay: 31,
        mode: 'DECREASE',
        value: '15',
      },
      {
        name: 'Easter',
        fromMonth: 4,
        fromDay: 1,
        toMonth: 4,
        toDay: 10,
        mode: 'FIXED',
        value: '8500',
      },
    ];

    const built = buildSeasonsPayload(drafts);
    expect(built).toEqual({
      ok: true,
      payload: {
        items: [
          { name: 'High season', fromDay: '12-15', toDay: '01-05', adjustBps: 2500 },
          { name: 'Low season', fromDay: '05-01', toDay: '05-31', adjustBps: -1500 },
          { name: 'Easter', fromDay: '04-01', toDay: '04-10', nightlyPrice: '850000' },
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
      },
      {
        id: '2',
        name: 'Low season',
        fromDay: '05-01',
        toDay: '05-31',
        nightlyPrice: null,
        adjustBps: -1500,
      },
      {
        id: '3',
        name: 'Easter',
        fromDay: '04-01',
        toDay: '04-10',
        nightlyPrice: '850000',
        adjustBps: null,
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
      },
      {
        name: 'Low season',
        fromMonth: 5,
        fromDay: 1,
        toMonth: 5,
        toDay: 31,
        mode: 'DECREASE',
        value: '15',
      },
      {
        name: 'Easter',
        fromMonth: 4,
        fromDay: 1,
        toMonth: 4,
        toDay: 10,
        mode: 'FIXED',
        value: '8500',
      },
    ]);
    expect(seasonToDraft({ id: '4', name: 'One', fromDay: '06-01', toDay: '06-01', nightlyPrice: '500000', adjustBps: null }).value).toBe('5000');
  });

  it('rejects out-of-range percentages and non-whole values', () => {
    expect(
      buildSeasonsPayload([
        { name: 'Too high', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'INCREASE', value: '301' },
      ]).ok,
    ).toBe(false);
    expect(
      buildSeasonsPayload([
        { name: 'Zero', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'INCREASE', value: '0' },
      ]).ok,
    ).toBe(false);
    expect(
      buildSeasonsPayload([
        { name: 'Too low', fromMonth: 6, fromDay: 1, toMonth: 6, toDay: 10, mode: 'DECREASE', value: '91' },
      ]).ok,
    ).toBe(false);
  });

  it('catches overlaps across the new year with the same message as the backend', () => {
    const res = buildSeasonsPayload([
      { name: 'High season', fromMonth: 12, fromDay: 15, toMonth: 1, toDay: 5, mode: 'INCREASE', value: '20' },
      { name: 'Christmas', fromMonth: 12, fromDay: 24, toMonth: 12, toDay: 26, mode: 'FIXED', value: '9000' },
    ]);
    expect(res).toEqual({ ok: false, error: 'High season and Christmas overlap' });

    const wrapVsJan = checkSeasons([
      { name: 'Festive', fromDay: '12-15', toDay: '01-05', adjustBps: 2000 },
      { name: 'New Year', fromDay: '01-01', toDay: '01-03', adjustBps: 3000 },
    ]);
    expect(wrapVsJan).toEqual({ field: 'items', message: 'Festive and New Year overlap' });
  });

  it('refuses 02-29 boundaries and allows touching seasons', () => {
    expect(
      checkSeasons([{ name: 'Leap', fromDay: '02-29', toDay: '03-05', adjustBps: 1000 }]),
    ).toEqual({
      field: 'items[0].fromDay',
      message: '29 February cannot be a season start or end date',
    });
    expect(
      checkSeasons([{ name: 'Cents', fromDay: '06-01', toDay: '06-10', nightlyPrice: 500_050n }]),
    ).toEqual({ field: 'items[0].nightlyPrice', message: 'Use whole shillings' });
    expect(
      checkSeasons([
        { name: 'June', fromDay: '06-01', toDay: '06-30', adjustBps: 1000 },
        { name: 'July', fromDay: '07-01', toDay: '07-31', adjustBps: 1500 },
      ]),
    ).toBeNull();
  });
});

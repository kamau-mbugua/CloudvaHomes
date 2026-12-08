import { describe, expect, it } from 'vitest';
import { isGapStay, stayProblems, stayRulesFor } from './stay-rules.js';

describe('stayRulesFor (unit test 1)', () => {
  const listing = { minNights: 2, maxNights: 14 };

  it('returns the listing rules with season: null when no season covers check-in', () => {
    const r = stayRulesFor('2026-06-10', listing, [
      { name: 'High season', fromDay: '12-15', toDay: '01-05', minNights: 5, checkInDays: [6] },
    ]);
    expect(r).toEqual({
      minNights: 2,
      maxNights: 14,
      checkInDays: [],
      minSeason: null,
      maxSeason: null,
      checkInSeason: null,
      season: null,
    });
  });

  it('replaces rules one at a time (min-only keeps listing max; max-only keeps listing min)', () => {
    const minOnly = stayRulesFor('2026-07-10', listing, [
      { name: 'July Peak', fromDay: '07-01', toDay: '07-31', minNights: 5 },
    ]);
    expect(minOnly).toMatchObject({
      minNights: 5,
      maxNights: 14,
      checkInDays: [],
      minSeason: 'July Peak',
      maxSeason: null,
      season: 'July Peak',
    });

    const maxOnly = stayRulesFor('2026-08-10', listing, [
      { name: 'Aug Cap', fromDay: '08-01', toDay: '08-31', maxNights: 7 },
    ]);
    expect(maxOnly).toMatchObject({
      minNights: 2,
      maxNights: 7,
      checkInDays: [],
      minSeason: null,
      maxSeason: 'Aug Cap',
      season: 'Aug Cap',
    });
  });

  it('uses check-in night to decide: starting the day before a season gets the listing rules', () => {
    const r = stayRulesFor('2026-12-14', listing, [
      { name: 'High season', fromDay: '12-15', toDay: '01-05', minNights: 5, checkInDays: [6] },
    ]);
    expect(r.minNights).toBe(2);
    expect(r.checkInDays).toEqual([]);
    expect(r.season).toBeNull();
  });

  it('applies a wrapping season on 01-02', () => {
    const r = stayRulesFor('2027-01-02', listing, [
      { name: 'High season', fromDay: '12-15', toDay: '01-05', minNights: 5, checkInDays: [6] },
    ]);
    expect(r).toMatchObject({
      minNights: 5,
      checkInDays: [6],
      season: 'High season',
    });
  });
});

describe('stayProblems (unit test 2)', () => {
  it('matches every Decision 6 message word for word (listing, season, and 1/2/3 check-in days)', () => {
    // Listing minimum & maximum (no season name)
    const listingRules = stayRulesFor('2026-06-10', { minNights: 3, maxNights: 14 }, []);
    expect(stayProblems('2026-06-10', '2026-06-12', listingRules, { gap: false })).toEqual([
      { field: 'checkOut', message: 'Minimum stay is 3 nights' },
    ]);
    expect(stayProblems('2026-06-10', '2026-06-26', listingRules, { gap: false })).toEqual([
      { field: 'checkOut', message: 'Maximum stay is 14 nights' },
    ]);

    // Season minimum, maximum, and 1 check-in day (Saturday = 6)
    // 2026-12-18 is Friday
    const oneDay = stayRulesFor('2026-12-18', { minNights: 2, maxNights: 30 }, [
      {
        name: 'High season',
        fromDay: '12-15',
        toDay: '01-05',
        minNights: 5,
        maxNights: 14,
        checkInDays: [6],
      },
    ]);
    expect(stayProblems('2026-12-18', '2026-12-21', oneDay, { gap: false })).toEqual([
      { field: 'checkIn', message: 'Check-in is on Saturday only (High season)' },
      { field: 'checkOut', message: 'Minimum stay is 5 nights (High season)' },
    ]);
    expect(stayProblems('2026-12-19', '2027-01-05', oneDay, { gap: false })).toEqual([
      { field: 'checkOut', message: 'Maximum stay is 14 nights (High season)' },
    ]);

    // 2 check-in days (Friday=5, Saturday=6), Monday-first order
    const twoDays = stayRulesFor('2026-12-17', { minNights: 1, maxNights: null }, [
      { name: 'High season', fromDay: '12-15', toDay: '01-05', checkInDays: [6, 5] },
    ]);
    expect(stayProblems('2026-12-17', '2026-12-19', twoDays, { gap: false })).toEqual([
      { field: 'checkIn', message: 'Check-in is on Friday or Saturday only (High season)' },
    ]);

    // 3 check-in days (Monday=1, Wednesday=3, Friday=5)
    const threeDays = stayRulesFor('2026-12-17', { minNights: 1, maxNights: null }, [
      { name: 'High season', fromDay: '12-15', toDay: '01-05', checkInDays: [5, 1, 3] },
    ]);
    expect(stayProblems('2026-12-17', '2026-12-19', threeDays, { gap: false })).toEqual([
      {
        field: 'checkIn',
        message: 'Check-in is on Monday, Wednesday or Friday only (High season)',
      },
    ]);
  });

  it('skips minimum and check-in day for a gap stay, but still enforces maximum', () => {
    const rules = stayRulesFor('2026-12-18', { minNights: 2, maxNights: 4 }, [
      {
        name: 'High season',
        fromDay: '12-15',
        toDay: '01-05',
        minNights: 5,
        maxNights: 4,
        checkInDays: [6],
      },
    ]);
    // 2-night gap starting on Friday -> allowed when gap: true
    expect(stayProblems('2026-12-18', '2026-12-20', rules, { gap: true })).toEqual([]);
    // 5-night gap -> still hits maximum
    expect(stayProblems('2026-12-18', '2026-12-23', rules, { gap: true })).toEqual([
      { field: 'checkOut', message: 'Maximum stay is 4 nights (High season)' },
    ]);
  });

  it('names the season only on the rules it set, and lists Sunday last', () => {
    const listing = { minNights: 2, maxNights: 14 };
    // The season sets only the minimum: the listing's maximum carries no season name.
    const minOnly = stayRulesFor('2026-07-10', listing, [
      { name: 'July Peak', fromDay: '07-01', toDay: '07-31', minNights: 5 },
    ]);
    expect(stayProblems('2026-07-10', '2026-07-30', minOnly, { gap: false })).toEqual([
      { field: 'checkOut', message: 'Maximum stay is 14 nights' },
    ]);
    // The season sets only the maximum: the listing's minimum carries no season name.
    const maxOnly = stayRulesFor('2026-08-10', listing, [
      { name: 'Aug Cap', fromDay: '08-01', toDay: '08-31', maxNights: 7 },
    ]);
    expect(stayProblems('2026-08-10', '2026-08-11', maxOnly, { gap: false })).toEqual([
      { field: 'checkOut', message: 'Minimum stay is 2 nights' },
    ]);
    // Saturday and Sunday, Monday first: Sunday comes last. 2026-08-10 is a Monday.
    const weekend = stayRulesFor('2026-08-10', listing, [
      { name: 'Weekends', fromDay: '08-01', toDay: '08-31', checkInDays: [0, 6] },
    ]);
    expect(stayProblems('2026-08-10', '2026-08-13', weekend, { gap: false })).toEqual([
      { field: 'checkIn', message: 'Check-in is on Saturday or Sunday only (Weekends)' },
    ]);
  });
});

describe('isGapStay (unit test 3)', () => {
  const bookings = [
    { checkIn: '2026-12-15', checkOut: '2026-12-18' },
    { checkIn: '2026-12-20', checkOut: '2026-12-25' },
  ];

  it('returns true for a stay that exactly fills a gap between two bookings', () => {
    expect(isGapStay('2026-12-18', '2026-12-20', bookings)).toBe(true);
  });

  it('returns false when only one side is booked or either side is a day off', () => {
    expect(isGapStay('2026-12-18', '2026-12-19', bookings)).toBe(false);
    expect(isGapStay('2026-12-19', '2026-12-20', bookings)).toBe(false);
    expect(isGapStay('2026-12-18', '2026-12-20', [bookings[0]!])).toBe(false);
    expect(isGapStay('2026-12-18', '2026-12-20', [bookings[1]!])).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { MAX_ICS_EVENTS, parseIcsEvents } from './ical.js';

const TODAY = '2026-12-13';

describe('parseIcsEvents (Phase 20, slice 1 — unit test 1)', () => {
  it('unfolds RFC 5545 folded lines and parses VALUE=DATE and UTC date-times in Nairobi time', () => {
    // 22:30 UTC on 2026-12-20 is 01:30 EAT on 2026-12-21 (next Nairobi day!)
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:folded-',
      ' uid-1@airbnb.com',
      'DTSTART;VALUE=DATE:20261215',
      'DTEND;VALUE=DATE:20261218',
      'SUMMARY:Reserved\\, John',
      '  Doe',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:utc-late-night',
      'DTSTART:20261220T223000Z',
      'DTEND:20261222T223000Z',
      'SUMMARY:Late UTC arrival',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const res = parseIcsEvents(ics, TODAY);
    expect(res.skipped).toBe(0);
    expect(res.events).toEqual([
      {
        uid: 'folded-uid-1@airbnb.com',
        checkIn: '2026-12-15',
        checkOut: '2026-12-18',
        summary: 'Reserved, John Doe',
      },
      {
        uid: 'utc-late-night',
        checkIn: '2026-12-21',
        checkOut: '2026-12-23',
        summary: 'Late UTC arrival',
      },
    ]);
  });

  it('treats a missing DTEND as one night', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:one-night',
      'DTSTART;VALUE=DATE:20261220',
      'SUMMARY:Airbnb (Not available)',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const res = parseIcsEvents(ics, TODAY);
    expect(res.events).toEqual([
      {
        uid: 'one-night',
        checkIn: '2026-12-20',
        checkOut: '2026-12-21',
        summary: 'Airbnb (Not available)',
      },
    ]);
  });

  it('skips past events (checkOut <= today), > 2 years ahead, RRULE, and missing UID; keeps first duplicate UID', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      // Past (checkOut < today)
      'BEGIN:VEVENT',
      'UID:past-1',
      'DTSTART;VALUE=DATE:20261201',
      'DTEND;VALUE=DATE:20261205',
      'END:VEVENT',
      // Ends today (checkOut === today -> no nights left -> skipped per plan review change 4)
      'BEGIN:VEVENT',
      'UID:ends-today',
      'DTSTART;VALUE=DATE:20261211',
      'DTEND;VALUE=DATE:20261213',
      'END:VEVENT',
      // > 2 years ahead
      'BEGIN:VEVENT',
      'UID:too-far',
      'DTSTART;VALUE=DATE:20290105',
      'DTEND;VALUE=DATE:20290108',
      'END:VEVENT',
      // RRULE
      'BEGIN:VEVENT',
      'UID:recurring',
      'DTSTART;VALUE=DATE:20261220',
      'DTEND;VALUE=DATE:20261221',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'END:VEVENT',
      // Missing UID
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20261220',
      'DTEND;VALUE=DATE:20261222',
      'END:VEVENT',
      // Duplicate UID -> keep first
      'BEGIN:VEVENT',
      'UID:dup-1',
      'DTSTART;VALUE=DATE:20261225',
      'DTEND;VALUE=DATE:20261227',
      'SUMMARY:First copy',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:dup-1',
      'DTSTART;VALUE=DATE:20261228',
      'DTEND;VALUE=DATE:20261230',
      'SUMMARY:Second copy',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n');

    const res = parseIcsEvents(ics, TODAY);
    expect(res.skipped).toBe(5);
    expect(res.events).toEqual([
      {
        uid: 'dup-1',
        checkIn: '2026-12-25',
        checkOut: '2026-12-27',
        summary: 'First copy',
      },
    ]);
  });

  it('parses Airbnb-style and Booking.com-style samples', () => {
    const airbnb = [
      'BEGIN:VCALENDAR',
      'PRODID;X-RICAL-TZSOURCE=TZINFO:-//Airbnb Inc//Hosting Calendar 0.8.8//EN',
      'CALSCALE:GREGORIAN',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'DTEND;VALUE=DATE:20261224',
      'DTSTART;VALUE=DATE:20261220',
      'UID:12345abcde-67890@airbnb.com',
      'SUMMARY:Reserved',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTEND;VALUE=DATE:20261229',
      'DTSTART;VALUE=DATE:20261227',
      'UID:99999@airbnb.com',
      'SUMMARY:Airbnb (Not available)',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    expect(parseIcsEvents(airbnb, TODAY).events).toEqual([
      {
        uid: '12345abcde-67890@airbnb.com',
        checkIn: '2026-12-20',
        checkOut: '2026-12-24',
        summary: 'Reserved',
      },
      {
        uid: '99999@airbnb.com',
        checkIn: '2026-12-27',
        checkOut: '2026-12-29',
        summary: 'Airbnb (Not available)',
      },
    ]);

    const bookingCom = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Booking.com//NONSGML v1.0//EN',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20270102',
      'DTEND;VALUE=DATE:20270105',
      'UID:bcom-8812@booking.com',
      'SUMMARY:CLOSED - Not available',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    expect(parseIcsEvents(bookingCom, TODAY).events).toEqual([
      {
        uid: 'bcom-8812@booking.com',
        checkIn: '2027-01-02',
        checkOut: '2027-01-05',
        summary: 'CLOSED - Not available',
      },
    ]);
  });

  it('throws for non-calendar text and for more than 2,000 events', () => {
    expect(() => parseIcsEvents('<html>Not a calendar</html>', TODAY)).toThrow(/BEGIN:VCALENDAR/);

    const parts = ['BEGIN:VCALENDAR'];
    for (let i = 0; i <= MAX_ICS_EVENTS; i++) {
      parts.push(
        'BEGIN:VEVENT',
        `UID:ev-${i}`,
        'DTSTART;VALUE=DATE:20261220',
        'DTEND;VALUE=DATE:20261221',
        'END:VEVENT',
      );
    }
    parts.push('END:VCALENDAR');
    expect(() => parseIcsEvents(parts.join('\n'), TODAY)).toThrow(/too many events/i);
  });

  // Fixed after review (Claude)
  it('skips an event that ends the day it starts', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:zero-nights',
      'DTSTART;VALUE=DATE:20261220',
      'DTEND;VALUE=DATE:20261220',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    expect(parseIcsEvents(ics, TODAY)).toEqual({ events: [], skipped: 1 });
  });
});

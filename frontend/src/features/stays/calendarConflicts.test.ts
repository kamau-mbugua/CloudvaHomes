import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BookingConflictsBanner } from './BookingDetailPage';
import { CalendarFeedsView } from './CalendarFeeds';
import { TodayNeedItem } from './TodayPage';
import { channelExportUrl } from './calendar';
import { needView, type DashNeed, type DashRow } from './dashboard';
import type { CalendarFeed } from './types';

function makeRow(over: Partial<DashRow> = {}): DashRow {
  return {
    id: 'b-1',
    code: 'B00012',
    status: 'CONFIRMED',
    stage: 'UPCOMING',
    guestName: 'Amina Hassan',
    guests: 2,
    unit: { id: 'u-1', number: 'A1', title: 'Kilimani Studio', propertyName: 'Kilimani House' },
    checkIn: '2027-01-10',
    checkOut: '2027-01-14',
    nights: 4,
    unitReady: null,
    requestExpiresAt: null,
    ...over,
  };
}

function makeFeed(over: Partial<CalendarFeed> = {}): CalendarFeed {
  return {
    id: 'feed-1111',
    listingId: 'listing-1',
    channel: 'AIRBNB',
    label: 'Main Airbnb',
    urlHost: 'www.airbnb.com',
    lastSyncAt: '2026-12-13T10:00:00.000Z',
    lastAttemptAt: '2026-12-13T10:00:00.000Z',
    lastError: null,
    failingSince: null,
    pausedAt: null,
    eventCount: 2,
    skippedCount: 0,
    createdAt: '2026-12-13T09:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
    ...over,
  };
}

describe('Phase 20 slice 2: calendar conflicts and per-channel export link', () => {
  it('12. needView and TodayNeedItem for DOUBLE_BOOKING: title, detail, and dismiss button only with bookings:update', () => {
    const need: DashNeed = {
      kind: 'DOUBLE_BOOKING',
      booking: makeRow(),
      conflict: {
        eventId: 'ev-1',
        channel: 'AIRBNB',
        checkIn: '2027-01-12',
        checkOut: '2027-01-15',
      },
    };

    const view = needView(need);
    expect(view).toEqual({
      tone: 'red',
      title: 'Possible double booking',
      detail:
        "Airbnb has Kilimani Studio booked 12 → 15 Jan, overlapping Amina Hassan's stay (B00012, 10 → 14 Jan).",
      action: { kind: 'open-booking', label: 'Open booking' },
    });

    const withPerm = renderToStaticMarkup(
      createElement(TodayNeedItem, { need, canUpdate: true }),
    );
    expect(withPerm).toContain('Possible double booking');
    expect(withPerm).toContain('Open booking');
    expect(withPerm).toContain('Not a double booking');

    const withoutPerm = renderToStaticMarkup(
      createElement(TodayNeedItem, { need, canUpdate: false }),
    );
    expect(withoutPerm).toContain('Possible double booking');
    expect(withoutPerm).toContain('Open booking');
    expect(withoutPerm).not.toContain('Not a double booking');
  });

  it('13. BookingConflictsBanner: exact notice wording and button only with bookings:update', () => {
    const conflicts = [
      { id: 'ev-1', channel: 'AIRBNB' as const, checkIn: '2027-01-12', checkOut: '2027-01-15' },
    ];

    const withPerm = renderToStaticMarkup(
      createElement(BookingConflictsBanner, { conflicts, canUpdate: true }),
    );
    expect(withPerm).toContain(
      'Possible double booking: Airbnb has this unit booked 12 → 15 Jan. Check both bookings and cancel one where it was made. If it&#x27;s this same stay, tap Not a double booking.',
    );
    expect(withPerm).toContain('>Not a double booking<');

    const withoutPerm = renderToStaticMarkup(
      createElement(BookingConflictsBanner, { conflicts, canUpdate: false }),
    );
    expect(withoutPerm).toContain('Possible double booking: Airbnb has this unit booked 12 → 15 Jan.');
    expect(withoutPerm).not.toContain('>Not a double booking<');
  });

  it('14. CalendarFeedsView: "Copy link for Airbnb" with ?skip=<id> and help text only with listings:update', () => {
    const baseUrl = 'https://api.kodihq.co.ke/api/v1/public/ical/listing-1/secret.ics';
    expect(channelExportUrl(baseUrl, 'feed-1111')).toBe(`${baseUrl}?skip=feed-1111`);

    const feed = makeFeed();

    const withPerm = renderToStaticMarkup(
      createElement(CalendarFeedsView, {
        feeds: [feed],
        canEdit: true,
        exportUrl: baseUrl,
      }),
    );
    expect(withPerm).toContain('Copy link for Airbnb');
    expect(withPerm).toContain(
      'Paste this into Airbnb instead of the plain link, so Airbnb doesn&#x27;t get its own bookings back.',
    );

    const withoutPerm = renderToStaticMarkup(
      createElement(CalendarFeedsView, {
        feeds: [feed],
        canEdit: false,
        exportUrl: baseUrl,
      }),
    );
    expect(withoutPerm).not.toContain('Copy link for Airbnb');
    expect(withoutPerm).not.toContain('Paste this into Airbnb instead of the plain link');
  });
});

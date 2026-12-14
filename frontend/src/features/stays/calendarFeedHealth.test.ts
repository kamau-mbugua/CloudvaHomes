import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../../lib/dates';
import { CalendarFeedsView } from './CalendarFeeds';
import { TodayNeedsCard } from './TodayPage';
import { failingFeedView, type DashFailingFeed, type DashNeed, type DashRow } from './dashboard';
import type { CalendarFeed } from './types';

function makeFeed(over: Partial<CalendarFeed> = {}): CalendarFeed {
  return {
    id: 'feed-1',
    listingId: 'listing-1',
    channel: 'AIRBNB',
    label: 'Main Airbnb',
    urlHost: 'www.airbnb.com',
    lastSyncAt: '2026-12-13T04:00:00.000Z',
    lastAttemptAt: '2026-12-13T12:00:00.000Z',
    lastError: 'The calendar link answered 404',
    failingSince: '2026-12-13T06:00:00.000Z',
    pausedAt: null,
    eventCount: 2,
    skippedCount: 0,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-13T12:00:00.000Z',
    ...over,
  };
}

function makeDashRow(over: Partial<DashRow> = {}): DashRow {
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

describe('Phase 20 slice 3: calendar feed health web UI', () => {
  it('6. Feed card shows "Failing since ..." while failing and the paused message when paused', () => {
    const failing = makeFeed();
    const failingHtml = renderToStaticMarkup(
      createElement(CalendarFeedsView, { feeds: [failing], canEdit: true }),
    );
    expect(failingHtml).toContain('The calendar link answered 404');
    expect(failingHtml).toContain(`Failing since ${formatDateTime(failing.failingSince!)}`);
    expect(failingHtml).not.toContain('KodiHQ stopped checking this calendar');

    const paused = makeFeed({ pausedAt: '2026-12-20T06:00:00.000Z' });
    const pausedHtml = renderToStaticMarkup(
      createElement(CalendarFeedsView, { feeds: [paused], canEdit: true }),
    );
    expect(pausedHtml).toContain(
      'KodiHQ stopped checking this calendar after 7 days of errors. Fix the link with Edit, or tap Sync now to try again.',
    );
  });

  it('7. "Needs you" shows failing (amber) and paused (red) feeds, includes them in the count, orders them after double bookings, and hides empty text', () => {
    const failingFeed: DashFailingFeed = {
      feedId: 'f-1',
      listingId: 'listing-1',
      listingTitle: 'Kilimani Studio',
      channel: 'AIRBNB',
      label: null,
      failingSince: '2026-12-13T06:00:00.000Z',
      lastError: 'The calendar link answered 404',
      paused: false,
    };
    const pausedFeed: DashFailingFeed = {
      feedId: 'f-2',
      listingId: 'listing-2',
      listingTitle: 'Westlands Loft',
      channel: 'BOOKING_COM',
      label: 'Booking main',
      failingSince: '2026-12-06T06:00:00.000Z',
      lastError: 'The calendar link answered 500',
      paused: true,
    };

    expect(failingFeedView(failingFeed)).toEqual({
      tone: 'amber',
      title: 'Calendar not syncing',
      detail: `Airbnb calendar for Kilimani Studio has failed since ${formatDateTime(failingFeed.failingSince)}: The calendar link answered 404`,
      action: { label: 'Open listing', to: '/app/listings/listing-1' },
    });
    expect(failingFeedView(pausedFeed)).toEqual({
      tone: 'red',
      title: 'Calendar paused',
      detail: `Booking.com calendar for Westlands Loft has failed since ${formatDateTime(pausedFeed.failingSince)}: The calendar link answered 500`,
      action: { label: 'Open listing', to: '/app/listings/listing-2' },
    });

    // Only a failing feed -> count is 1, "Nothing needs you right now." does not show.
    const onlyFeedHtml = renderToStaticMarkup(
      createElement(TodayNeedsCard, {
        needs: [],
        failingFeeds: [failingFeed],
        canUpdate: true,
      }),
    );
    expect(onlyFeedHtml).toContain('>1<');
    expect(onlyFeedHtml).toContain('Calendar not syncing');
    expect(onlyFeedHtml).toContain('Open listing');
    expect(onlyFeedHtml).not.toContain('Nothing needs you right now.');

    // Double booking -> failing feeds -> other needs; count sums both lists.
    const doubleBookingNeed: DashNeed = {
      kind: 'DOUBLE_BOOKING',
      booking: makeDashRow({ id: 'b-db' }),
      conflict: {
        eventId: 'ev-1',
        channel: 'AIRBNB',
        checkIn: '2027-01-12',
        checkOut: '2027-01-15',
      },
    };
    const overdueNeed: DashNeed = {
      kind: 'OVERDUE_CHECKOUT',
      booking: makeDashRow({
        id: 'b-ov',
        status: 'CHECKED_IN',
        stage: 'OVERDUE',
        checkOut: '2026-12-10',
      }),
    };
    const mixedHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(TodayNeedsCard, {
          needs: [doubleBookingNeed, overdueNeed],
          failingFeeds: [failingFeed, pausedFeed],
          canUpdate: true,
        }),
      ),
    );
    expect(mixedHtml).toContain('>4<');
    expect(mixedHtml).toContain('hd__need--amber');
    expect(mixedHtml).toContain('hd__need--red');
    const idxDouble = mixedHtml.indexOf('Possible double booking');
    const idxFailing = mixedHtml.indexOf('Calendar not syncing');
    const idxPaused = mixedHtml.indexOf('Calendar paused');
    const idxOverdue = mixedHtml.indexOf('Check-out overdue');
    expect(idxDouble).toBeGreaterThan(-1);
    expect(idxFailing).toBeGreaterThan(idxDouble);
    expect(idxPaused).toBeGreaterThan(idxFailing);
    expect(idxOverdue).toBeGreaterThan(idxPaused);
  });
});

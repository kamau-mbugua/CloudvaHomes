import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalendarFeedsView } from './CalendarFeeds';
import { CalendarBar } from './CalendarPage';
import type { CalendarFeed, CalendarItem } from './types';

describe('Phase 20, slice 1 — web tests 7 & 8', () => {
  // Web test 7: The feeds section
  it('7. CalendarFeedsView shows help text, synced details, failed error, and actions only with listings:update', () => {
    const feeds: CalendarFeed[] = [
      {
        id: 'f1',
        listingId: 'l1',
        channel: 'AIRBNB',
        label: 'Main listing',
        urlHost: 'www.airbnb.com',
        lastSyncAt: '2026-12-13T09:30:00.000Z',
        lastAttemptAt: '2026-12-13T09:30:00.000Z',
        lastError: null,
        failingSince: null,
        pausedAt: null,
        eventCount: 4,
        skippedCount: 1,
        createdAt: '2026-12-10T09:00:00.000Z',
        updatedAt: '2026-12-13T09:30:00.000Z',
      },
      {
        id: 'f2',
        listingId: 'l1',
        channel: 'BOOKING_COM',
        label: null,
        urlHost: 'admin.booking.com',
        lastSyncAt: null,
        lastAttemptAt: '2026-12-13T10:00:00.000Z',
        lastError: 'The calendar link answered 404',
        failingSince: '2026-12-13T10:00:00.000Z',
        pausedAt: null,
        eventCount: 0,
        skippedCount: 0,
        createdAt: '2026-12-13T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
      },
    ];

    const editableHtml = renderToStaticMarkup(
      createElement(CalendarFeedsView, { feeds, canEdit: true }),
    );
    expect(editableHtml).toContain('Calendars from other sites');
    expect(editableHtml).toContain(
      'Paste the calendar (iCal) link from Airbnb, Booking.com or another site. KodiHQ checks it every 15 minutes and blocks those dates here.',
    );
    expect(editableHtml).toContain('Airbnb — Main listing');
    expect(editableHtml).toContain('www.airbnb.com');
    expect(editableHtml).toContain('Last synced');
    expect(editableHtml).toContain('4 dates blocked');
    expect(editableHtml).toContain('Booking.com');
    expect(editableHtml).toContain('Not synced yet');
    expect(editableHtml).toContain('The calendar link answered 404');
    expect(editableHtml).toContain('Add a calendar');
    expect(editableHtml).toContain('Sync now');
    expect(editableHtml).toContain('>Edit<');
    expect(editableHtml).toContain('>Remove<');

    const readOnlyHtml = renderToStaticMarkup(
      createElement(CalendarFeedsView, { feeds, canEdit: false }),
    );
    expect(readOnlyHtml).toContain('Airbnb — Main listing');
    expect(readOnlyHtml).not.toContain('Add a calendar');
    expect(readOnlyHtml).not.toContain('Sync now');
    expect(readOnlyHtml).not.toContain('>Edit<');
    expect(readOnlyHtml).not.toContain('>Remove<');
  });

  // Web test 8: The calendar
  it('8. CalendarBar renders an external block with its channel name and summary and no remove button', () => {
    const extItem: CalendarItem = {
      id: 'b1',
      unitId: 'u1',
      listingId: 'l1',
      kind: 'EXTERNAL',
      status: 'CONFIRMED',
      checkIn: '2026-12-20',
      checkOut: '2026-12-23',
      guestName: null,
      hostNote: 'Airbnb: Reserved',
      channel: 'AIRBNB',
      code: 'B00009',
    };

    const html = renderToStaticMarkup(
      createElement(CalendarBar, { item: extItem, start: 0, span: 3 }),
    );
    expect(html).toContain('Airbnb: Reserved');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('Remove');
    expect(html).not.toContain('Unblock');

    // Fixed after review (Claude): with no summary, the bar names the channel.
    const bare = renderToStaticMarkup(
      createElement(CalendarBar, {
        item: { ...extItem, hostNote: null, channel: 'BOOKING_COM' },
        start: 0,
        span: 3,
      }),
    );
    expect(bare).toContain('Booking.com');
  });
});

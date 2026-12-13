import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { GuestRatingCardView } from './GuestRatingCard';
import { GuestRatingSummaryLine, GuestStayRatingCell } from './GuestDetailPage';
import { HostListingReviewsSection } from './ListingEditorPage';
import { GuestReviewSection } from '../../site/BookingPage';
import { AdminReviewsView, type PlatformReviewReportItem } from '../admin/AdminReviewsPage';

describe('Phase 22, slice 4 — web tests 8, 9, 10, 11, 12', () => {
  // Web test 8: The rating card
  it('8. Rating card renders nothing when !canRate, disabled Save for new rating, read-only with guests:view, earlier stays, and Do not accept offer', () => {
    // canRate false -> nothing
    expect(
      renderToStaticMarkup(
        createElement(GuestRatingCardView, {
          data: { canRate: false, rating: null, earlier: null },
          guestName: 'Amina Wanjiru',
          canUpdate: true,
        }),
      ),
    ).toBe('');

    // New rating: no star pressed, Save disabled, earlier stays shown
    const newHtml = renderToStaticMarkup(
      createElement(GuestRatingCardView, {
        data: {
          canRate: true,
          rating: null,
          earlier: { average: 2.5, count: 2 },
        },
        guestName: 'Amina Wanjiru',
        canUpdate: true,
      }),
    );
    expect(newHtml).toContain('Rate this guest');
    expect(newHtml).toContain('Only your team sees this. The guest never does.');
    expect(newHtml).toContain('Earlier stays: ★ 2.5 from 2 ratings');
    expect(newHtml).not.toContain('aria-pressed="true"');
    const saveBtn = newHtml.match(/<button[^>]*type="submit"[^>]*>Save<\/button>/)?.[0];
    expect(saveBtn).toBeDefined();
    expect(saveBtn).toContain('disabled');
    // The "Do not accept" offer only shows after a save that suggests it
    expect(newHtml).not.toContain('Mark Do not accept');

    // Read-only with only guests:view
    const readOnlyHtml = renderToStaticMarkup(
      createElement(GuestRatingCardView, {
        data: {
          canRate: true,
          rating: {
            stars: 4,
            note: 'Left the flat spotless.',
            ratedBy: { name: 'Grace Host' },
            updatedAt: '2026-12-13T09:00:00.000Z',
          },
          earlier: null,
        },
        guestName: 'Amina Wanjiru',
        canUpdate: false,
      }),
    );
    expect(readOnlyHtml).toContain('★ 4 / 5');
    expect(readOnlyHtml).toContain('Left the flat spotless.');
    expect(readOnlyHtml).toContain('Rated by Grace Host');
    expect(readOnlyHtml).not.toContain('>Save<');

    // Offer wording when suggestOffer is true
    const offerHtml = renderToStaticMarkup(
      createElement(GuestRatingCardView, {
        data: {
          canRate: true,
          rating: {
            stars: 2,
            note: 'Broke a glass.',
            ratedBy: { name: 'Grace Host' },
            updatedAt: '2026-12-13T09:00:00.000Z',
          },
          earlier: null,
        },
        guestName: 'Amina Wanjiru',
        canUpdate: true,
        suggestOffer: true,
      }),
    );
    expect(offerHtml).toContain('Mark Amina Wanjiru');
    expect(offerHtml).toContain('Do not accept');
    expect(offerHtml).toContain('Mark Do not accept');
    expect(offerHtml).toContain('Not now');
  });

  // Web test 9: The guest profile
  it('9. Guest profile renders the rating summary and each stay’s stars and note', () => {
    const summaryHtml = renderToStaticMarkup(
      createElement(GuestRatingSummaryLine, { rating: { average: 2.5, count: 2 } }),
    );
    expect(summaryHtml).toContain('Your rating: ★ 2.5 from 2 stays');

    const stayHtml = renderToStaticMarkup(
      createElement(GuestStayRatingCell, { rating: { stars: 5, note: 'Polite and tidy.' } }),
    );
    expect(stayHtml).toContain('★ 5/5');
    expect(stayHtml).toContain('Polite and tidy.');

    const emptyStayHtml = renderToStaticMarkup(
      createElement(GuestStayRatingCell, { rating: null }),
    );
    expect(emptyStayHtml).toContain('—');
  });

  // Web test 10: The host's reviews list
  it('10. Host reviews list shows Report to KodiHQ only with listings:update and no report, plus reported/kept/removed wording', () => {
    const baseItem = {
      bookingId: 'b1',
      bookingCode: 'B00001',
      guestFirstName: 'Amina',
      month: '2026-12',
      cleanliness: 5,
      accuracy: 5,
      location: 5,
      value: 5,
      overall: 5,
      comment: 'Great stay.',
      hostReply: null,
      hostRepliedAt: null,
      createdAt: '2026-12-12T10:00:00.000Z',
    };

    const items = [
      { ...baseItem, id: 'r1', moderationState: 'NONE' as const },
      {
        ...baseItem,
        id: 'r2',
        moderationState: 'REPORTED' as const,
        reportReason: 'OFFENSIVE' as const,
        reportedAt: '2026-12-12T22:30:00.000Z',
      },
      {
        ...baseItem,
        id: 'r3',
        moderationState: 'KEPT' as const,
        decision: 'KEPT' as const,
        decisionNote: 'Follows site guidelines.',
      },
      {
        ...baseItem,
        id: 'r4',
        moderationState: 'REMOVED' as const,
        decision: 'REMOVED' as const,
        decisionNote: 'Contains private phone number.',
      },
    ];

    const withPerm = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(HostListingReviewsSection, {
          reviews: { count: 3, average: 5, categories: null, items },
          canUpdate: true,
        }),
      ),
    );
    // Only r1 (NONE) gets Report to KodiHQ
    expect(withPerm.match(/Report to KodiHQ/g)).toHaveLength(1);
    expect(withPerm).toContain('Reported to KodiHQ on 13 Dec 2026: Abusive, hateful or threatening');
    expect(withPerm).toContain('KodiHQ kept this review: Follows site guidelines.');
    expect(withPerm).toContain('Removed by KodiHQ: Contains private phone number.');
    // Removed review has no Reply button (only r1, r2, r3 get Reply)
    expect(withPerm.match(/>Reply</g)).toHaveLength(3);

    const withoutPerm = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(HostListingReviewsSection, {
          reviews: { count: 3, average: 5, categories: null, items },
          canUpdate: false,
        }),
      ),
    );
    expect(withoutPerm).not.toContain('Report to KodiHQ');
  });

  // Web test 11: The guest page
  it('11. Guest page shows a removed review with KodiHQ’s removal note', () => {
    const html = renderToStaticMarkup(
      createElement(GuestReviewSection, {
        token: 'tok',
        businessName: 'Kilimani Stays',
        review: {
          canReview: false,
          given: {
            cleanliness: 2,
            accuracy: 2,
            location: 2,
            value: 2,
            overall: 2,
            comment: 'Some comment',
            guestFirstName: 'Amina',
            month: '2026-12',
            hostReply: null,
            hostRepliedAt: null,
            removed: true,
            removalReason: 'Shared private phone number.',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        },
      }),
    );
    expect(html).toContain('Your review');
    expect(html).toContain('KodiHQ removed this review from the site: Shared private phone number.');
    expect(html).toContain('Some comment');
  });

  // Web test 12: The admin page
  it('12. Admin reviews page renders To check and Decided tabs, report details, and Remove/Keep only on To check', () => {
    const row: PlatformReviewReportItem = {
      id: 'rev1',
      orgId: 'org1',
      organizationName: 'Kilimani Stays Ltd',
      listing: { id: 'l1', title: 'Sunny Kilimani 2BR' },
      cleanliness: 1,
      accuracy: 2,
      location: 3,
      value: 2,
      overall: 2,
      comment: 'Spam text here.',
      guestFirstName: 'Amina',
      month: '2026-12',
      hostReply: 'Sorry to hear that.',
      hostRepliedAt: '2026-12-12T12:00:00.000Z',
      moderationState: 'REPORTED',
      reportReason: 'UNRELATED',
      reportNote: 'This is spam advertising.',
      reportedAt: '2026-12-12T22:30:00.000Z',
      reporterName: 'Grace Host',
      decision: null,
      decisionNote: null,
      decidedAt: null,
      deciderName: null,
      createdAt: '2026-12-12T10:00:00.000Z',
    };

    const openHtml = renderToStaticMarkup(
      createElement(AdminReviewsView, {
        tab: 'OPEN',
        items: [row],
        total: 1,
        page: 1,
        pageCount: 1,
      }),
    );
    expect(openHtml).toContain('To check');
    expect(openHtml).toContain('Decided');
    expect(openHtml).toContain('Kilimani Stays Ltd');
    expect(openHtml).toContain('Sunny Kilimani 2BR');
    expect(openHtml).toContain('Not about the stay, or spam');
    expect(openHtml).toContain('This is spam advertising.');
    expect(openHtml).toContain('by Grace Host');
    // Days are Nairobi days: 22:30 UTC on the 12th is the 13th in Nairobi
    expect(openHtml).toContain(' · 13 Dec 2026');
    expect(openHtml).toContain('>Remove<');
    expect(openHtml).toContain('>Keep<');

    const decidedHtml = renderToStaticMarkup(
      createElement(AdminReviewsView, {
        tab: 'DECIDED',
        items: [
          {
            ...row,
            moderationState: 'REMOVED',
            decision: 'REMOVED',
            decisionNote: 'Confirmed spam.',
            decidedAt: '2026-12-12T23:00:00.000Z',
            deciderName: 'Super Admin',
          },
        ],
        total: 1,
        page: 1,
        pageCount: 1,
      }),
    );
    expect(decidedHtml).toContain('Decision: Removed');
    expect(decidedHtml).toContain(' on 13 Dec 2026');
    expect(decidedHtml).toContain('Confirmed spam.');
    expect(decidedHtml).not.toContain('>Remove<');
    expect(decidedHtml).not.toContain('>Keep<');
  });
});

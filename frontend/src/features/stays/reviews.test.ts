import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { GuestReviewsSettingField } from './SiteSettingsPage';
import { HostListingReviewsSection } from './ListingEditorPage';
import { GuestReviewSection } from '../../site/BookingPage';
import { PublicReviewsSection } from '../../site/UnitPage';

describe('Phase 22, slice 3 — web tests 9, 10, 11, 12', () => {
  // Web test 9: Site settings
  it('9. Site settings shows the guest reviews toggle wording and help text', () => {
    const html = renderToStaticMarkup(
      createElement(GuestReviewsSettingField, {
        guestReviews: false,
        disabled: false,
        onChange: () => {},
      }),
    );
    expect(html).toContain('Ask guests for reviews and show them on the site');
    expect(html).toContain(
      'The day after check-out, guests get a text asking how their stay was. Reviews show on your listings at once. You can reply, but not hide them.',
    );
  });

  // Web test 10: Guest page
  it('10. Guest page renders the review form when canReview, given review with host reply, and nothing when null', () => {
    expect(
      renderToStaticMarkup(
        createElement(GuestReviewSection, {
          token: 'tok',
          businessName: 'Kilimani Stays',
          review: null,
        }),
      ),
    ).toBe('');

    const formHtml = renderToStaticMarkup(
      createElement(GuestReviewSection, {
        token: 'tok',
        businessName: 'Kilimani Stays',
        review: { canReview: true },
      }),
    );
    expect(formHtml).toContain('Leave a review');
    expect(formHtml).toContain('Cleanliness');
    expect(formHtml).toContain('Accuracy');
    expect(formHtml).toContain('Location');
    expect(formHtml).toContain('Value');
    expect(formHtml).toContain('Send review');
    expect(formHtml).toContain(
      'Your review is shown on Kilimani Stays&#x27;s website with your first name.',
    );
    // Nothing is rated until the guest picks: no star starts pressed, and sending waits for all four
    expect(formHtml).not.toContain('aria-pressed="true"');
    expect(formHtml).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Send review<\/button>/);
    expect(formHtml).toContain('Rate all four to send your review.');

    const givenHtml = renderToStaticMarkup(
      createElement(GuestReviewSection, {
        token: 'tok',
        businessName: 'Kilimani Stays',
        review: {
          canReview: false,
          given: {
            cleanliness: 5,
            accuracy: 4,
            location: 5,
            value: 4,
            overall: 4.5,
            comment: 'Spotless apartment and friendly host.',
            guestFirstName: 'Amina',
            month: '2026-12',
            hostReply: 'Thank you for staying with us, Amina!',
            hostRepliedAt: '2026-12-13T10:00:00.000Z',
            createdAt: '2026-12-12T10:00:00.000Z',
          },
        },
      }),
    );
    expect(givenHtml).toContain('Your review');
    expect(givenHtml).toContain('4.5 / 5');
    expect(givenHtml).toContain('Spotless apartment and friendly host.');
    expect(givenHtml).toContain('Thank you for staying with us, Amina!');
    expect(givenHtml).not.toContain('Send review');
  });

  // Web test 11: Public listing page
  it('11. Listing page renders No reviews yet, count without average below 3, and averages + reply from 3', () => {
    expect(
      renderToStaticMarkup(createElement(PublicReviewsSection, { reviews: null })),
    ).toBe('');

    const emptyHtml = renderToStaticMarkup(
      createElement(PublicReviewsSection, {
        reviews: { count: 0, average: null, categories: null, items: [] },
      }),
    );
    expect(emptyHtml).toContain('Reviews');
    expect(emptyHtml).toContain('No reviews yet');

    const twoHtml = renderToStaticMarkup(
      createElement(PublicReviewsSection, {
        reviews: {
          count: 2,
          average: null,
          categories: null,
          items: [
            {
              id: 'r1',
              guestFirstName: 'Amina',
              month: '2026-12',
              overall: 4.5,
              comment: 'Lovely stay',
              hostReply: null,
              hostRepliedAt: null,
              createdAt: '2026-12-12T10:00:00.000Z',
            },
          ],
        },
      }),
    );
    expect(twoHtml).toContain('2 reviews');
    expect(twoHtml).not.toContain('Cleanliness:');

    const threeHtml = renderToStaticMarkup(
      createElement(PublicReviewsSection, {
        reviews: {
          count: 3,
          average: 4.6,
          categories: { cleanliness: 4.7, accuracy: 4.3, location: 4.7, value: 4.7 },
          items: [
            {
              id: 'r1',
              guestFirstName: 'Amina',
              month: '2026-12',
              overall: 4.8,
              comment: 'Great place.',
              hostReply: 'Karibu tena!',
              hostRepliedAt: '2026-12-13T10:00:00.000Z',
              createdAt: '2026-12-12T10:00:00.000Z',
            },
          ],
        },
      }),
    );
    expect(threeHtml).toContain('★ 4.6 · 3 reviews');
    expect(threeHtml).toContain('Cleanliness: 4.7');
    expect(threeHtml).toContain('Accuracy: 4.3');
    expect(threeHtml).toContain('Location: 4.7');
    expect(threeHtml).toContain('Value: 4.7');
    expect(threeHtml).toContain('Karibu tena!');
  });

  // Web test 12: App's listing page
  it('12. App listing page shows reviews and renders Reply / Edit reply only with listings:update', () => {
    const sample = {
      count: 3,
      average: 4.5,
      categories: { cleanliness: 4.7, accuracy: 4.3, location: 4.7, value: 4.3 },
      items: [
        {
          id: 'rev1',
          bookingId: 'b1',
          bookingCode: 'B00001',
          guestFirstName: 'Amina',
          month: '2026-12',
          cleanliness: 5,
          accuracy: 4,
          location: 5,
          value: 4,
          overall: 4.5,
          comment: 'Very clean.',
          hostReply: null,
          hostRepliedAt: null,
          moderationState: 'NONE' as const,
          createdAt: '2026-12-12T10:00:00.000Z',
        },
        {
          id: 'rev2',
          bookingId: 'b2',
          bookingCode: 'B00002',
          guestFirstName: 'Brian',
          month: '2026-12',
          cleanliness: 4,
          accuracy: 5,
          location: 4,
          value: 5,
          overall: 4.5,
          comment: 'Great location.',
          hostReply: 'Thanks Brian!',
          hostRepliedAt: '2026-12-13T08:00:00.000Z',
          moderationState: 'NONE' as const,
          createdAt: '2026-12-11T10:00:00.000Z',
        },
      ],
    };

    const readOnlyHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(HostListingReviewsSection, {
          reviews: sample,
          canUpdate: false,
        }),
      ),
    );
    expect(readOnlyHtml).toContain('★ 4.5 · 3 reviews');
    expect(readOnlyHtml).toContain('B00001');
    expect(readOnlyHtml).toContain('Very clean.');
    expect(readOnlyHtml).toContain('Thanks Brian!');
    expect(readOnlyHtml).not.toContain('>Reply<');
    expect(readOnlyHtml).not.toContain('>Edit reply<');

    const editableHtml = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(HostListingReviewsSection, {
          reviews: sample,
          canUpdate: true,
        }),
      ),
    );
    expect(editableHtml).toContain('>Reply<');
    expect(editableHtml).toContain('>Edit reply<');
  });
});

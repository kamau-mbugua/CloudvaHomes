import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SelfCheckInSettingField } from './SiteSettingsPage';
import { SelfCheckSection } from '../../site/BookingPage';

describe('Phase 22, slice 2 — web tests 9 & 10', () => {
  // Web test 9: Site settings
  it('9. Site settings shows the self check-in toggle wording and help text', () => {
    const html = renderToStaticMarkup(
      createElement(SelfCheckInSettingField, {
        selfCheckIn: false,
        disabled: false,
        onChange: () => {},
      }),
    );
    expect(html).toContain('Guests can check themselves in and out');
    expect(html).toContain('Guests tap');
    expect(html).toContain('You can still check them in and out yourself.');
  });

  // Web test 10: Guest booking page SelfCheckSection
  it('10. Guest page renders nothing when null, I’ve arrived, note, I’ve left, and inline confirmation', () => {
    // Null -> nothing
    expect(
      renderToStaticMarkup(
        createElement(SelfCheckSection, {
          token: 'tok',
          selfCheck: null,
        }),
      ),
    ).toBe('');

    // Neither button nor note -> nothing
    expect(
      renderToStaticMarkup(
        createElement(SelfCheckSection, {
          token: 'tok',
          selfCheck: { canArrive: false, canLeave: false, note: null },
        }),
      ),
    ).toBe('');

    // Can arrive -> "I've arrived" button
    const arriveHtml = renderToStaticMarkup(
      createElement(SelfCheckSection, {
        token: 'tok',
        selfCheck: { canArrive: true, canLeave: false, note: null },
      }),
    );
    expect(arriveHtml).toContain('Your stay');
    expect(arriveHtml).toContain('I&#x27;ve arrived');
    expect(arriveHtml).not.toContain('I&#x27;ve left');

    // Note only -> shows note, no buttons
    const noteHtml = renderToStaticMarkup(
      createElement(SelfCheckSection, {
        token: 'tok',
        selfCheck: {
          canArrive: false,
          canLeave: false,
          note: 'You can check in here from 2026-12-15.',
        },
      }),
    );
    expect(noteHtml).toContain('Your stay');
    expect(noteHtml).toContain('You can check in here from 2026-12-15.');
    expect(noteHtml).not.toContain('I&#x27;ve arrived');
    expect(noteHtml).not.toContain('I&#x27;ve left');

    // Can leave (initial) -> "I've left" button
    const leaveHtml = renderToStaticMarkup(
      createElement(SelfCheckSection, {
        token: 'tok',
        selfCheck: { canArrive: false, canLeave: true, note: null },
      }),
    );
    expect(leaveHtml).toContain('Your stay');
    expect(leaveHtml).toContain('I&#x27;ve left');
    expect(leaveHtml).not.toContain('Have you left and handed back the keys?');

    // Can leave (confirming) -> inline confirmation with "Yes, I've left" and "Not yet"
    const confirmHtml = renderToStaticMarkup(
      createElement(SelfCheckSection, {
        token: 'tok',
        selfCheck: { canArrive: false, canLeave: true, note: null },
        initialConfirming: true,
      }),
    );
    expect(confirmHtml).toContain('Have you left and handed back the keys?');
    expect(confirmHtml).toContain('Yes, I&#x27;ve left');
    expect(confirmHtml).toContain('Not yet');
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BookingRegistrationCardView } from './BookingRegistrationCard';
import { GuestRegistrationSettingsFields } from './SiteSettingsPage';
import { PreArrivalReadOnlyView, PreArrivalSection } from '../../site/PreArrivalForm';

describe('Phase 22, slice 1 — web tests 12, 13, 14', () => {
  // Web test 12: Site settings
  it('12. Site settings shows the two registration settings and hides ID photos when registration is off', () => {
    const offHtml = renderToStaticMarkup(
      createElement(GuestRegistrationSettingsFields, {
        guestRegistration: false,
        guestIdPhotos: false,
        disabled: false,
        onChangeRegistration: () => {},
        onChangeIdPhotos: () => {},
      }),
    );
    expect(offHtml).toContain('Guests register before arrival');
    expect(offHtml).toContain('The door code shows only once it');
    expect(offHtml).not.toContain('Ask for a photo of each ID');

    const onHtml = renderToStaticMarkup(
      createElement(GuestRegistrationSettingsFields, {
        guestRegistration: true,
        guestIdPhotos: false,
        disabled: false,
        onChangeRegistration: () => {},
        onChangeIdPhotos: () => {},
      }),
    );
    expect(onHtml).toContain('Guests register before arrival');
    expect(onHtml).toContain('Ask for a photo of each ID');
  });

  // Web test 13: Guest page (editable form, read-only view, privacy notice, house rules tick)
  it('13. Guest page renders editable form with privacy notice & house rules, and read-only view with masked IDs', () => {
    const baseReg = {
      required: true,
      editable: true,
      completedAt: null,
      guestIdPhotos: true,
      houseRules: 'No smoking indoors.\nQuiet hours after 10 PM.',
      privacyNotice:
        'Kilimani Stays asks for these details to keep a guest register. Only Kilimani Stays sees them. ID numbers and photos are deleted 90 days after you check out.',
      leadGuestName: 'Amina Wanjiru',
      arrivalTime: '15:00',
      carPlate: 'KDA 123A',
      rulesAcceptedAt: null,
      people: [
        {
          id: 'p1',
          position: 1,
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID' as const,
          nationality: 'KE',
          idNumber: '••••567',
          hasPhoto: true,
          photoUploadId: 'u1',
        },
      ],
    };

    const formHtml = renderToStaticMarkup(
      createElement(PreArrivalSection, {
        token: 'tok',
        guestCount: 2,
        registration: baseReg,
      }),
    );
    expect(formHtml).toContain('Kilimani Stays asks for these details to keep a guest register.');
    expect(formHtml).toContain('Guest 1 (lead guest)');
    expect(formHtml).toContain('Guest 2');
    expect(formHtml).toContain('ID photo');
    expect(formHtml).toContain('No smoking indoors.');
    expect(formHtml).toContain('I agree to the house rules');
    expect(formHtml).toContain('Save arrival details');
    // The lead's number is saved (shown masked), so it needn't be typed again
    const leadIdInput = formHtml.match(/<input[^>]*placeholder="••••567"[^>]*>/)?.[0];
    expect(leadIdInput).toBeDefined();
    expect(leadIdInput).not.toContain('required');
    const freshHtml = renderToStaticMarkup(
      createElement(PreArrivalSection, {
        token: 'tok',
        guestCount: 1,
        registration: { ...baseReg, people: [] },
      }),
    );
    expect(freshHtml.match(/<input[^>]*placeholder=""[^>]*>/)?.[0]).toContain('required');

    // Once it can't be changed, the section shows what was given instead of the form
    const closedHtml = renderToStaticMarkup(
      createElement(PreArrivalSection, {
        token: 'tok',
        guestCount: 2,
        registration: { ...baseReg, editable: false, completedAt: '2026-12-11T08:00:00.000Z' },
      }),
    );
    expect(closedHtml).toContain('Submitted.');
    expect(closedHtml).not.toContain('Save arrival details');

    const readOnlyHtml = renderToStaticMarkup(
      createElement(PreArrivalReadOnlyView, {
        registration: { ...baseReg, editable: false, completedAt: '2026-12-11T08:00:00.000Z' },
      }),
    );
    expect(readOnlyHtml).toContain('Submitted.');
    expect(readOnlyHtml).toContain('15:00');
    expect(readOnlyHtml).toContain('KDA 123A');
    expect(readOnlyHtml).toContain('••••567');
    expect(readOnlyHtml).not.toContain('Save arrival details');
  });

  // Web test 14: Booking detail (masked numbers; Show ID numbers & View photo only with guests:update)
  it('14. Booking detail shows masked arrival details and gates Show ID numbers / View photo on guests:update', () => {
    const reg = {
      completedAt: '2026-12-11T08:00:00.000Z',
      arrivalTime: '14:30',
      carPlate: 'KDB 456B',
      rulesAcceptedAt: '2026-12-11T08:00:00.000Z',
      people: [
        {
          id: 'p1',
          position: 1,
          name: 'Amina Wanjiru',
          document: 'NATIONAL_ID' as const,
          nationality: 'KE',
          idNumber: '••••567',
          hasPhoto: true,
        },
      ],
    };

    const viewOnlyHtml = renderToStaticMarkup(
      createElement(BookingRegistrationCardView, {
        registration: reg,
        canUpdateGuests: false,
        onShowFullIds: () => {},
        onViewPhoto: () => {},
      }),
    );
    expect(viewOnlyHtml).toContain('Arrival details');
    expect(viewOnlyHtml).toContain('Done');
    expect(viewOnlyHtml).toContain('14:30');
    expect(viewOnlyHtml).toContain('KDB 456B');
    expect(viewOnlyHtml).toContain('Amina Wanjiru');
    expect(viewOnlyHtml).toContain('••••567');
    expect(viewOnlyHtml).not.toContain('Show ID numbers');
    expect(viewOnlyHtml).not.toContain('View photo');

    const updateHtml = renderToStaticMarkup(
      createElement(BookingRegistrationCardView, {
        registration: reg,
        canUpdateGuests: true,
        onShowFullIds: () => {},
        onViewPhoto: () => {},
      }),
    );
    expect(updateHtml).toContain('Show ID numbers');
    expect(updateHtml).toContain('View photo');
  });
});

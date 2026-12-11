import {
  canEditRegistration,
  doorCodeState,
  isRegistrationComplete,
  isRegistrationPurgeDue,
  validateRegistrationInput,
} from './registration.js';

describe('stays pre-arrival registration rules (Phase 22, slice 1)', () => {
  // Unit test 1: When the form is complete
  it('1. isRegistrationComplete checks each required part, lead ID, optional companion ID, photos, and house rules', () => {
    const lead = {
      name: 'Amina Wanjiru',
      document: 'NATIONAL_ID' as const,
      nationality: 'KE',
      hasIdNumber: true,
      hasPhoto: true,
    };
    const child = {
      name: 'Baby Leo',
      document: null,
      nationality: null,
      hasIdNumber: false,
      hasPhoto: false,
    };
    const adultCompanion = {
      name: 'David Otieno',
      document: 'PASSPORT' as const,
      nationality: 'UG',
      hasIdNumber: true,
      hasPhoto: true,
    };

    const baseOpts = { expectedGuests: 2, requirePhotos: true, hasHouseRules: true };

    // Complete with lead + child (no ID needed for child)
    expect(
      isRegistrationComplete(
        { arrivalTime: '15:00', rulesAccepted: true, people: [lead, child] },
        baseOpts,
      ),
    ).toBe(true);

    // Complete with lead + adult companion (both have ID + photo)
    expect(
      isRegistrationComplete(
        { arrivalTime: '15:00', rulesAccepted: true, people: [lead, adultCompanion] },
        baseOpts,
      ),
    ).toBe(true);

    // Fewer people than expectedGuests -> incomplete
    expect(
      isRegistrationComplete(
        { arrivalTime: '15:00', rulesAccepted: true, people: [lead] },
        baseOpts,
      ),
    ).toBe(false);

    // Missing arrivalTime or invalid format -> incomplete
    expect(
      isRegistrationComplete(
        { arrivalTime: null, rulesAccepted: true, people: [lead, child] },
        baseOpts,
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        { arrivalTime: '25:00', rulesAccepted: true, people: [lead, child] },
        baseOpts,
      ),
    ).toBe(false);

    // Lead guest missing ID number, document, or nationality -> incomplete
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [{ ...lead, hasIdNumber: false }, child],
        },
        baseOpts,
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [{ ...lead, document: null }, child],
        },
        baseOpts,
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [{ ...lead, nationality: '' }, child],
        },
        baseOpts,
      ),
    ).toBe(false);

    // Companion with ID number but missing document or nationality -> incomplete
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [lead, { ...adultCompanion, document: null }],
        },
        baseOpts,
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [lead, { ...adultCompanion, nationality: null }],
        },
        baseOpts,
      ),
    ).toBe(false);

    // Photos required only when requirePhotos is true
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [{ ...lead, hasPhoto: false }, child],
        },
        { ...baseOpts, requirePhotos: true },
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [{ ...lead, hasPhoto: false }, child],
        },
        { ...baseOpts, requirePhotos: false },
      ),
    ).toBe(true);
    // Companion with ID needs a photo when requirePhotos is true
    expect(
      isRegistrationComplete(
        {
          arrivalTime: '15:00',
          rulesAccepted: true,
          people: [lead, { ...adultCompanion, hasPhoto: false }],
        },
        { ...baseOpts, requirePhotos: true },
      ),
    ).toBe(false);

    // House rules tick required only when hasHouseRules is true
    expect(
      isRegistrationComplete(
        { arrivalTime: '15:00', rulesAccepted: false, people: [lead, child] },
        { ...baseOpts, hasHouseRules: true },
      ),
    ).toBe(false);
    expect(
      isRegistrationComplete(
        { arrivalTime: '15:00', rulesAccepted: false, people: [lead, child] },
        { ...baseOpts, hasHouseRules: false },
      ),
    ).toBe(true);

    // Validation: fewer people allowed (no issues), more people refused (422)
    expect(
      validateRegistrationInput(
        {
          arrivalTime: '15:00',
          people: [
            { name: 'Amina', document: 'NATIONAL_ID', nationality: 'KE', idNumber: '12345678' },
          ],
        },
        { expectedGuests: 2 },
      ),
    ).toEqual([]);
    expect(
      validateRegistrationInput(
        {
          arrivalTime: '15:00',
          people: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
        },
        { expectedGuests: 2 },
      ).map((i) => i.field),
    ).toContain('people');

    // One photo can't be used for two people
    const id = { document: 'NATIONAL_ID' as const, nationality: 'KE', idNumber: '12345678' };
    expect(
      validateRegistrationInput(
        {
          people: [
            { name: 'A', ...id, photoUploadId: 'u1' },
            { name: 'B', ...id, photoUploadId: 'u1' },
          ],
        },
        { expectedGuests: 2 },
      ).map((i) => i.field),
    ).toEqual(['people.1.photoUploadId']);

    // A kept (saved) number counts as a number: its photo is allowed, and it still needs
    // its document and nationality
    expect(
      validateRegistrationInput(
        {
          people: [
            {
              name: 'A',
              document: 'PASSPORT',
              nationality: 'UG',
              keepIdNumber: true,
              photoUploadId: 'u1',
            },
          ],
        },
        { expectedGuests: 1 },
      ),
    ).toEqual([]);
    expect(
      validateRegistrationInput(
        { people: [{ name: 'A', keepIdNumber: true }] },
        { expectedGuests: 1 },
      ).map((i) => i.field),
    ).toEqual(['people.0.document', 'people.0.nationality']);
  });

  // Unit test 2: When the form can be changed
  it('2. canEditRegistration: CONFIRMED up to and including check-in day only', () => {
    expect(
      canEditRegistration({ status: 'CONFIRMED', checkIn: '2026-12-20' }, true, '2026-12-19'),
    ).toBe(true);
    expect(
      canEditRegistration({ status: 'CONFIRMED', checkIn: '2026-12-20' }, true, '2026-12-20'),
    ).toBe(true);
    expect(
      canEditRegistration({ status: 'CONFIRMED', checkIn: '2026-12-20' }, true, '2026-12-21'),
    ).toBe(false);
    expect(
      canEditRegistration({ status: 'CHECKED_IN', checkIn: '2026-12-20' }, true, '2026-12-20'),
    ).toBe(false);
    expect(
      canEditRegistration({ status: 'COMPLETED', checkIn: '2026-12-20' }, true, '2026-12-19'),
    ).toBe(false);
    expect(
      canEditRegistration({ status: 'CANCELLED', checkIn: '2026-12-20' }, true, '2026-12-19'),
    ).toBe(false);
    expect(canEditRegistration({ status: 'HELD', checkIn: '2026-12-20' }, true, '2026-12-19')).toBe(
      false,
    );
    expect(
      canEditRegistration({ status: 'CONFIRMED', checkIn: '2026-12-20' }, false, '2026-12-19'),
    ).toBe(false);
  });

  // Unit test 3: The door code note
  it('3. doorCodeState holds back door code while registration is on and incomplete; otherwise follows existing rules', () => {
    const base = {
      confirmed: true,
      hasAccessCode: true,
      today: '2026-12-20',
      checkIn: '2026-12-20',
      checkOut: '2026-12-23',
      owed: 0n,
      registrationRequired: true,
      registrationComplete: false,
    };

    // Registration on and incomplete -> held back
    expect(doorCodeState(base)).toEqual({
      show: false,
      note: 'Fill in your arrival details to see the door code.',
    });

    // Complete -> shown on check-in day with 0 owed
    expect(doorCodeState({ ...base, registrationComplete: true })).toEqual({
      show: true,
      note: null,
    });

    // Complete but balance owed -> existing balance note
    expect(doorCodeState({ ...base, registrationComplete: true, owed: 5000n })).toEqual({
      show: false,
      note: 'Pay the balance to see the door code.',
    });

    // Complete but before check-in day -> existing check-in day note
    expect(doorCodeState({ ...base, registrationComplete: true, today: '2026-12-19' })).toEqual({
      show: false,
      note: 'The door code shows here from check-in day (2026-12-20).',
    });

    // Registration off -> shown even if incomplete
    expect(
      doorCodeState({ ...base, registrationRequired: false, registrationComplete: false }),
    ).toEqual({
      show: true,
      note: null,
    });

    // After check-out -> never shown
    expect(doorCodeState({ ...base, registrationComplete: true, today: '2026-12-24' })).toEqual({
      show: false,
      note: null,
    });

    // Purge helper: 89 days false, 90 days true
    expect(isRegistrationPurgeDue('2026-09-13', '2026-12-11')).toBe(false);
    expect(isRegistrationPurgeDue('2026-09-12', '2026-12-11')).toBe(true);
  });
});

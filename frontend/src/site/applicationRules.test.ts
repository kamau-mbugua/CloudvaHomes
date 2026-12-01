import { describe, expect, it } from 'vitest';
import {
  consentCopyFor,
  type GuestApplicationFormInput,
  validateGuestApplicationForm,
} from './applicationRules';

function validInput(overrides: Partial<GuestApplicationFormInput> = {}): GuestApplicationFormInput {
  return {
    firstName: 'Faith',
    lastName: 'Njeri',
    email: '',
    idNumber: '29876543',
    employer: 'Safaricom PLC',
    occupation: 'Engineer',
    incomeRange: 'FROM_100K_TO_250K',
    currentLandlordName: '',
    currentLandlordPhone: '',
    occupants: 2,
    moveInDate: '2026-12-15',
    consent: true,
    documents: [{ kind: 'ID_DOCUMENT' }],
    ...overrides,
  };
}

describe('guest application form validation (phase 15, slice 3)', () => {
  it('accepts a complete form with consent, an ID document, valid occupants, and optional fields blank', () => {
    expect(validateGuestApplicationForm(validInput())).toEqual({});
  });

  it('requires consent and at least one ID_DOCUMENT', () => {
    const noConsent = validateGuestApplicationForm(validInput({ consent: false }));
    expect(noConsent.consent).toBeDefined();

    const onlyPayslip = validateGuestApplicationForm(
      validInput({ documents: [{ kind: 'PAYSLIP' }] }),
    );
    expect(onlyPayslip.documents).toBeDefined();

    const noDocs = validateGuestApplicationForm(validInput({ documents: [] }));
    expect(noDocs.documents).toBeDefined();
  });

  it('enforces occupants between 1 and 20', () => {
    expect(validateGuestApplicationForm(validInput({ occupants: 0 })).occupants).toBeDefined();
    expect(validateGuestApplicationForm(validInput({ occupants: 21 })).occupants).toBeDefined();
    expect(validateGuestApplicationForm(validInput({ occupants: '2.5' })).occupants).toBeDefined();
    expect(validateGuestApplicationForm(validInput({ occupants: '1' })).occupants).toBeUndefined();
    expect(validateGuestApplicationForm(validInput({ occupants: '20' })).occupants).toBeUndefined();
  });

  it('keeps current landlord phone optional, and validates it when given', () => {
    expect(
      validateGuestApplicationForm(validInput({ currentLandlordPhone: '' })).currentLandlordPhone,
    ).toBeUndefined();
    expect(
      validateGuestApplicationForm(validInput({ currentLandlordPhone: '0722 123 456' }))
        .currentLandlordPhone,
    ).toBeUndefined();
    expect(
      validateGuestApplicationForm(validInput({ currentLandlordPhone: '+254711222333' }))
        .currentLandlordPhone,
    ).toBeUndefined();
    expect(
      validateGuestApplicationForm(validInput({ currentLandlordPhone: 'not-a-phone' }))
        .currentLandlordPhone,
    ).toBeDefined();
    expect(
      validateGuestApplicationForm(validInput({ currentLandlordPhone: '1234' }))
        .currentLandlordPhone,
    ).toBeDefined();
  });

  it('renders the exact consent wording naming the business', () => {
    expect(consentCopyFor('Baraka Properties')).toBe(
      "I agree that Baraka Properties may use these details and documents to consider my application. They are deleted 6 months after a decision if I don't become a tenant.",
    );
  });
});

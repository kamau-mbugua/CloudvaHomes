import type { PublicApplicationDocumentKind, PublicIncomeRange } from './api';

export const PUBLIC_INCOME_RANGE_OPTIONS: { value: PublicIncomeRange; label: string }[] = [
  { value: 'UNDER_20K', label: 'Under KES 20,000' },
  { value: 'FROM_20K_TO_50K', label: 'KES 20,000 – 50,000' },
  { value: 'FROM_50K_TO_100K', label: 'KES 50,000 – 100,000' },
  { value: 'FROM_100K_TO_250K', label: 'KES 100,000 – 250,000' },
  { value: 'OVER_250K', label: 'Over KES 250,000' },
];

export const PUBLIC_DOCUMENT_KIND_OPTIONS: {
  value: PublicApplicationDocumentKind;
  label: string;
}[] = [
  { value: 'ID_DOCUMENT', label: 'ID / Passport' },
  { value: 'PAYSLIP', label: 'Payslip' },
  { value: 'BANK_STATEMENT', label: 'Bank statement' },
  { value: 'OTHER', label: 'Other document' },
];

const VALID_INCOME_RANGES = new Set<string>(PUBLIC_INCOME_RANGE_OPTIONS.map((o) => o.value));

export function isValidOptionalPhone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const cleaned = trimmed.replace(/[\s()-]/g, '');
  // Kenyan local (07..., 01...) or international E.164 (+254..., +...)
  if (/^0[17]\d{8}$/.test(cleaned)) return true;
  if (/^\+?254[17]\d{8}$/.test(cleaned)) return true;
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return true;
  return false;
}

export interface GuestApplicationFormInput {
  firstName: string;
  lastName: string;
  email: string;
  idNumber: string;
  employer: string;
  occupation: string;
  incomeRange: string;
  currentLandlordName: string;
  currentLandlordPhone: string;
  occupants: string | number;
  moveInDate: string;
  consent: boolean;
  documents: readonly { kind: PublicApplicationDocumentKind }[];
}

export type GuestApplicationField =
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'idNumber'
  | 'employer'
  | 'occupation'
  | 'incomeRange'
  | 'currentLandlordName'
  | 'currentLandlordPhone'
  | 'occupants'
  | 'moveInDate'
  | 'documents'
  | 'consent';

export function validateGuestApplicationForm(
  input: GuestApplicationFormInput,
): Partial<Record<GuestApplicationField, string>> {
  const errors: Partial<Record<GuestApplicationField, string>> = {};

  const firstName = input.firstName.trim();
  if (!firstName) errors.firstName = 'Enter your first name.';
  else if (firstName.length > 80) errors.firstName = 'First name must be 80 characters or fewer.';

  const lastName = input.lastName.trim();
  if (!lastName) errors.lastName = 'Enter your last name.';
  else if (lastName.length > 80) errors.lastName = 'Last name must be 80 characters or fewer.';

  const email = input.email.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Enter a valid email address, or leave blank.';
  }

  const idClean = input.idNumber.trim().replace(/[\s-]+/g, '');
  if (!idClean || idClean.length < 4 || idClean.length > 32) {
    errors.idNumber = 'Enter your national ID or passport number.';
  }

  if (input.employer.trim().length > 120) {
    errors.employer = 'Employer must be 120 characters or fewer.';
  }

  if (input.occupation.trim().length > 80) {
    errors.occupation = 'Occupation must be 80 characters or fewer.';
  }

  if (!VALID_INCOME_RANGES.has(input.incomeRange)) {
    errors.incomeRange = 'Choose your monthly income range.';
  }

  if (input.currentLandlordName.trim().length > 80) {
    errors.currentLandlordName = 'Landlord name must be 80 characters or fewer.';
  }

  if (!isValidOptionalPhone(input.currentLandlordPhone)) {
    errors.currentLandlordPhone = 'Enter a valid phone number (e.g. 0712 345 678), or leave blank.';
  }

  const occupantsNum =
    typeof input.occupants === 'number'
      ? input.occupants
      : input.occupants.trim() === ''
        ? NaN
        : Number(input.occupants);
  if (!Number.isInteger(occupantsNum) || occupantsNum < 1 || occupantsNum > 20) {
    errors.occupants = 'Enter a number of occupants between 1 and 20.';
  }

  const moveIn = input.moveInDate.trim();
  if (moveIn && !/^\d{4}-\d{2}-\d{2}$/.test(moveIn)) {
    errors.moveInDate = 'Choose a valid move-in date.';
  }

  if (!input.documents.some((d) => d.kind === 'ID_DOCUMENT')) {
    errors.documents = 'Attach at least one ID or passport document before submitting.';
  }

  if (input.consent !== true) {
    errors.consent = 'Confirm your consent before submitting your application.';
  }

  return errors;
}

export function consentCopyFor(businessName: string): string {
  return `I agree that ${businessName} may use these details and documents to consider my application. They are deleted 6 months after a decision if I don't become a tenant.`;
}

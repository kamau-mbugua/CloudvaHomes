import { parseDateOnly } from '../../../common/dates/date-only.js';
import type { BookingStatus, GuestIdDocument } from '../../../generated/prisma/client.js';

/** Days after check-out before guest ID numbers, ID photos and car plates are deleted (plan decision 5). */
export const GUEST_ID_RETENTION_DAYS = 90;

/** Max size for a guest ID photo upload (5 MB). */
export const GUEST_ID_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export const GUEST_ID_DOCUMENTS: readonly GuestIdDocument[] = ['NATIONAL_ID', 'PASSPORT', 'OTHER'];

export interface RegistrationPersonInput {
  name: string;
  document?: GuestIdDocument | null;
  nationality?: string | null;
  idNumber?: string | null;
  /** Keep the number saved for the guest in this position (the guest page only sees it masked). */
  keepIdNumber?: boolean;
  photoUploadId?: string | null;
}

export interface RegistrationFormInput {
  arrivalTime?: string | null;
  carPlate?: string | null;
  rulesAccepted?: boolean;
  people: RegistrationPersonInput[];
}

export interface RegistrationFieldIssue {
  field: string;
  message: string;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO2_RE = /^[A-Z]{2}$/;
const DAY_MS = 86_400_000;

export function isValidTimeHHMM(v: string | null | undefined): boolean {
  return typeof v === 'string' && TIME_RE.test(v.trim());
}

export function isValidIso2(v: string | null | undefined): boolean {
  return typeof v === 'string' && ISO2_RE.test(v.trim().toUpperCase());
}

/**
 * Whether the guest can still edit the pre-arrival form:
 * registration must be on, the booking CONFIRMED, and Nairobi today on or before check-in day.
 */
export function canEditRegistration(
  booking: { status: BookingStatus; checkIn: string },
  registrationEnabled: boolean,
  today: string,
): boolean {
  return registrationEnabled && booking.status === 'CONFIRMED' && today <= booking.checkIn;
}

/**
 * Validates structural and format rules on a guest registration save.
 * A save may have fewer people than `expectedGuests` (it is then incomplete), but never more.
 */
export function validateRegistrationInput(
  input: RegistrationFormInput,
  opts: { expectedGuests: number },
): RegistrationFieldIssue[] {
  const issues: RegistrationFieldIssue[] = [];

  if (!Array.isArray(input.people)) {
    issues.push({ field: 'people', message: 'Provide the list of guests' });
    return issues;
  }

  if (input.people.length > opts.expectedGuests) {
    issues.push({
      field: 'people',
      message: `At most ${opts.expectedGuests} ${opts.expectedGuests === 1 ? 'guest' : 'guests'} allowed for this booking`,
    });
  }

  if (
    input.arrivalTime !== undefined &&
    input.arrivalTime !== null &&
    input.arrivalTime.trim() !== ''
  ) {
    if (!isValidTimeHHMM(input.arrivalTime)) {
      issues.push({ field: 'arrivalTime', message: 'Use 24-hour time HH:MM, e.g. 15:00' });
    }
  }

  if (
    input.carPlate !== undefined &&
    input.carPlate !== null &&
    input.carPlate.trim().length > 12
  ) {
    issues.push({ field: 'carPlate', message: 'Car plate must be at most 12 characters' });
  }

  const seenPhotos = new Set<string>();
  input.people.forEach((p, idx) => {
    const prefix = `people.${idx}`;
    const name = (p.name ?? '').trim();
    if (name.length > 120) {
      issues.push({ field: `${prefix}.name`, message: 'Name must be at most 120 characters' });
    }

    const doc = p.document ?? null;
    if (doc !== null && !GUEST_ID_DOCUMENTS.includes(doc)) {
      issues.push({
        field: `${prefix}.document`,
        message: 'Choose National ID, Passport or Other',
      });
    }

    const natRaw = (p.nationality ?? '').trim();
    if (natRaw && !isValidIso2(natRaw)) {
      issues.push({
        field: `${prefix}.nationality`,
        message: 'Use a 2-letter country code, e.g. KE',
      });
    }

    const idNum = (p.idNumber ?? '').trim();
    if (idNum.length > 40) {
      issues.push({ field: `${prefix}.idNumber`, message: 'ID number is too long' });
    }
    const hasNumber = Boolean(idNum) || Boolean(p.keepIdNumber);
    if (hasNumber && !doc) {
      issues.push({ field: `${prefix}.document`, message: 'Choose the document type' });
    }
    if (hasNumber && !natRaw) {
      issues.push({ field: `${prefix}.nationality`, message: 'Choose the nationality' });
    }

    const photo = p.photoUploadId ?? null;
    if (photo) {
      if (!hasNumber) {
        issues.push({
          field: `${prefix}.photoUploadId`,
          message: 'Enter the ID number for this photo',
        });
      }
      if (seenPhotos.has(photo)) {
        issues.push({
          field: `${prefix}.photoUploadId`,
          message: 'Each ID photo can only be attached to one person',
        });
      }
      seenPhotos.add(photo);
    }
  });

  return issues;
}

/**
 * Decides whether a saved registration is complete (`completedAt` set vs cleared):
 * - exactly `expectedGuests` people, each with a non-empty name;
 * - lead guest (position 1) has document, valid ISO-2 nationality, and ID number;
 * - any other person with an ID number also has document and valid ISO-2 nationality;
 * - when `requirePhotos` is on, every person with an ID number has a photo;
 * - valid arrivalTime (HH:MM);
 * - when `hasHouseRules` is on, rulesAccepted is true.
 */
export function isRegistrationComplete(
  form: {
    arrivalTime: string | null;
    rulesAccepted: boolean;
    people: Array<{
      name: string;
      document: GuestIdDocument | null;
      nationality: string | null;
      hasIdNumber: boolean;
      hasPhoto: boolean;
    }>;
  },
  opts: { expectedGuests: number; requirePhotos: boolean; hasHouseRules: boolean },
): boolean {
  if (form.people.length !== opts.expectedGuests || opts.expectedGuests < 1) return false;
  if (!isValidTimeHHMM(form.arrivalTime)) return false;
  if (opts.hasHouseRules && !form.rulesAccepted) return false;

  for (let i = 0; i < form.people.length; i++) {
    const p = form.people[i]!;
    if (!p.name.trim()) return false;
    if (i === 0) {
      // Lead guest's ID is always required.
      if (!p.hasIdNumber || !p.document || !isValidIso2(p.nationality)) return false;
    } else if (p.hasIdNumber) {
      // Companions' IDs are optional, but a number needs its document and nationality.
      if (!p.document || !isValidIso2(p.nationality)) return false;
    }
    if (opts.requirePhotos && p.hasIdNumber && !p.hasPhoto) return false;
  }

  return true;
}

/**
 * Decides whether the door code shows on the guest page, or what note shows instead.
 * (Plan review change 7: no `hasGuestPage` parameter — always true on the guest page.)
 */
export function doorCodeState(opts: {
  confirmed: boolean;
  hasAccessCode: boolean;
  today: string;
  checkIn: string;
  checkOut: string;
  owed: bigint;
  registrationRequired: boolean;
  registrationComplete: boolean;
}): { show: boolean; note: string | null } {
  if (!opts.confirmed || !opts.hasAccessCode) {
    return { show: false, note: null };
  }
  if (opts.today > opts.checkOut) {
    return { show: false, note: null };
  }
  if (opts.registrationRequired && !opts.registrationComplete) {
    return { show: false, note: 'Fill in your arrival details to see the door code.' };
  }
  if (opts.owed > 0n) {
    return { show: false, note: 'Pay the balance to see the door code.' };
  }
  if (opts.today < opts.checkIn) {
    return {
      show: false,
      note: `The door code shows here from check-in day (${opts.checkIn}).`,
    };
  }
  return { show: true, note: null };
}

/** Legal/Compliance interim privacy wording for the pre-arrival form. */
export function registrationPrivacyNotice(businessName: string): string {
  return `${businessName} asks for these details to keep a guest register. Only ${businessName} sees them. ID numbers and photos are deleted ${GUEST_ID_RETENTION_DAYS} days after you check out.`;
}

/** True when check-out was `GUEST_ID_RETENTION_DAYS` (90) or more days before `todayIso`. */
export function isRegistrationPurgeDue(
  checkOutIso: string,
  todayIso: string,
  retentionDays = GUEST_ID_RETENTION_DAYS,
): boolean {
  const days = Math.round(
    (parseDateOnly(todayIso).getTime() - parseDateOnly(checkOutIso).getTime()) / DAY_MS,
  );
  return days >= retentionDays;
}

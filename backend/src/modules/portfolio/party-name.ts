import { AppError } from '../../common/errors/app-error.js';

export interface NamedParty {
  firstName: string;
  lastName: string;
  companyName?: string | null;
}

/**
 * Primary display name for a tenant or unit owner:
 * returns `companyName` when set, otherwise `"First Last"`.
 */
export function partyName(p: NamedParty): string {
  const company = p.companyName?.trim();
  if (company) return company;
  return `${p.firstName} ${p.lastName}`.trim();
}

/**
 * Full display name where space allows:
 * returns `"Company Ltd (First Last)"` when `companyName` is set, otherwise `"First Last"`.
 */
export function partyNameWithContact(p: NamedParty): string {
  const person = `${p.firstName} ${p.lastName}`.trim();
  const company = p.companyName?.trim();
  if (!company) return person;
  return person ? `${company} (${person})` : company;
}

/**
 * Normalises `companyName` on tenant create/update:
 * - empty string or null clears to `null` (or `undefined` when omitted on update);
 * - when set, trimmed length must be 2..120 characters (`422` on `companyName`).
 */
export function cleanCompanyName(raw: string | null): string | null;
export function cleanCompanyName(raw: string | null | undefined): string | null | undefined;
export function cleanCompanyName(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const v = raw.trim();
  if (!v) return null;
  if (v.length < 2 || v.length > 120) {
    throw AppError.fieldInvalid('companyName', 'Company name must be 2 to 120 characters');
  }
  return v;
}

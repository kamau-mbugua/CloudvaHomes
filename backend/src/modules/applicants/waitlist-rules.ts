import type { FieldCipher } from '../../common/crypto/field-cipher.js';
import { smsKes } from '../../common/money/money.js';
import { generateApplyToken, hashApplyToken } from './application-rules.js';
import { toGsm7Plain } from './viewing-times.js';

export const WAITLIST_TTL_DAYS = 90;
export const WAITLIST_TTL_MS = WAITLIST_TTL_DAYS * 86_400_000;
export const WAITLIST_COOLDOWN_DAYS = 3;
export const WAITLIST_COOLDOWN_MS = WAITLIST_COOLDOWN_DAYS * 86_400_000;
export const WAITLIST_PUBLISH_SMS_CAP = 300;

export interface WaitlistCriteria {
  status: 'ACTIVE' | 'REMOVED';
  expiresAt: Date;
  propertyId: string | null;
  minBedrooms: number | null;
  maxRent: bigint | null;
  lastNotifiedAt: Date | null;
}

export interface MatchableVacancy {
  propertyId: string;
  bedrooms: number | null;
  rentAmount: bigint;
}

export function generateWaitlistToken(): string {
  return generateApplyToken();
}

export function hashWaitlistToken(token: string): string {
  return hashApplyToken(token);
}

export function encryptWaitlistToken(
  cipher: FieldCipher,
  orgId: string,
  token: string,
): Uint8Array<ArrayBuffer> {
  return cipher.encrypt(token, `${orgId}:waitlist.removeToken`);
}

export function decryptWaitlistToken(cipher: FieldCipher, orgId: string, enc: Uint8Array): string {
  return cipher.decrypt(enc, `${orgId}:waitlist.removeToken`);
}

export function waitlistStopUrl(appUrl: string, token: string): string {
  return `${appUrl.replace(/\/$/, '')}/waitlist/stop/${token}`;
}

export function waitlistJoinedSmsText(p: { businessName: string; stopShortLink: string }): string {
  return `${toGsm7Plain(p.businessName)}: you're on our list. We'll text you when a matching home is free, for the next 90 days. To stop: ${p.stopShortLink}`;
}

export function waitlistMatchSmsText(p: {
  businessName: string;
  vacancyTitle: string;
  rentAmount: bigint;
  vacancyShortLink: string;
  stopShortLink: string;
}): string {
  return `${toGsm7Plain(p.businessName)}: a home you asked about is free. ${toGsm7Plain(p.vacancyTitle)}, ${smsKes(p.rentAmount)} a month. ${p.vacancyShortLink} To stop: ${p.stopShortLink}`;
}

/**
 * Pure waitlist criterion check:
 * - entry must be `ACTIVE` and unexpired (`expiresAt > now`);
 * - `propertyId` (when set) must equal `vacancy.propertyId`;
 * - `minBedrooms` (when set) requires `vacancy.bedrooms !== null && vacancy.bedrooms >= minBedrooms`;
 * - `maxRent` (when set) requires `vacancy.rentAmount <= maxRent`.
 */
export function doesWaitlistEntryMatch(
  entry: Pick<WaitlistCriteria, 'status' | 'expiresAt' | 'propertyId' | 'minBedrooms' | 'maxRent'>,
  vacancy: MatchableVacancy,
  now: Date,
): boolean {
  if (entry.status !== 'ACTIVE') return false;
  if (entry.expiresAt.getTime() <= now.getTime()) return false;
  if (entry.propertyId !== null && entry.propertyId !== vacancy.propertyId) return false;
  if (entry.minBedrooms !== null) {
    if (vacancy.bedrooms === null || vacancy.bedrooms < entry.minBedrooms) return false;
  }
  if (entry.maxRent !== null && vacancy.rentAmount > entry.maxRent) return false;
  return true;
}

/** True when `lastNotifiedAt` is strictly within the 3-day cooldown before `now`. */
export function isWithinWaitlistCooldown(
  lastNotifiedAt: Date | null,
  now: Date,
  cooldownMs: number = WAITLIST_COOLDOWN_MS,
): boolean {
  if (!lastNotifiedAt) return false;
  return now.getTime() - lastNotifiedAt.getTime() < cooldownMs;
}

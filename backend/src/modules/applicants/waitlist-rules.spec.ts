import { describe, expect, it } from 'vitest';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { isGsm7 } from '../tenant-portal/broadcast-rules.js';
import {
  decryptWaitlistToken,
  doesWaitlistEntryMatch,
  encryptWaitlistToken,
  generateWaitlistToken,
  hashWaitlistToken,
  isWithinWaitlistCooldown,
  WAITLIST_COOLDOWN_MS,
  waitlistJoinedSmsText,
  waitlistMatchSmsText,
  waitlistStopUrl,
} from './waitlist-rules.js';

const GSM7_FORBIDDEN = /[—–·‘’“”…]/;

describe('waitlist-rules', () => {
  const now = new Date('2026-12-01T10:00:00.000+03:00');
  const future = new Date('2027-02-28T10:00:00.000+03:00');

  it('matches active, unexpired entries against property, minBedrooms (including missing bedrooms) and maxRent', () => {
    const vacancy2Bed35k = {
      propertyId: 'prop-1',
      bedrooms: 2,
      rentAmount: 3_500_000n,
    };

    // No criteria -> matches any vacancy.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: null,
          minBedrooms: null,
          maxRent: null,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(true);

    // Matching property, low enough minBedrooms, high enough maxRent -> matches.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: 'prop-1',
          minBedrooms: 2,
          maxRent: 3_500_000n,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(true);

    // Different property -> false.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: 'prop-2',
          minBedrooms: null,
          maxRent: null,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(false);

    // Too many bedrooms required -> false.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: null,
          minBedrooms: 3,
          maxRent: null,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(false);

    // maxRent lower than vacancy rent -> false.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: null,
          minBedrooms: null,
          maxRent: 3_499_999n,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(false);

    // Vacancy with no bedrooms set (`bedrooms: null`) matches ONLY entries with no `minBedrooms`.
    const vacancyNoBedrooms = {
      propertyId: 'prop-1',
      bedrooms: null,
      rentAmount: 2_500_000n,
    };
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: 'prop-1',
          minBedrooms: null,
          maxRent: 3_000_000n,
        },
        vacancyNoBedrooms,
        now,
      ),
    ).toBe(true);
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: future,
          propertyId: 'prop-1',
          minBedrooms: 0,
          maxRent: 3_000_000n,
        },
        vacancyNoBedrooms,
        now,
      ),
    ).toBe(false);

    // REMOVED or expired -> false.
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'REMOVED',
          expiresAt: future,
          propertyId: null,
          minBedrooms: null,
          maxRent: null,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(false);
    expect(
      doesWaitlistEntryMatch(
        {
          status: 'ACTIVE',
          expiresAt: now,
          propertyId: null,
          minBedrooms: null,
          maxRent: null,
        },
        vacancy2Bed35k,
        now,
      ),
    ).toBe(false);
  });

  it('enforces the 3-day lastNotifiedAt cooldown cap', () => {
    expect(isWithinWaitlistCooldown(null, now)).toBe(false);
    // Yesterday -> within cooldown.
    expect(isWithinWaitlistCooldown(new Date(now.getTime() - 24 * 3_600_000), now)).toBe(true);
    // 1 ms short of 3 days -> still within cooldown.
    expect(isWithinWaitlistCooldown(new Date(now.getTime() - WAITLIST_COOLDOWN_MS + 1), now)).toBe(
      true,
    );
    // Exactly 3 days ago -> eligible again.
    expect(isWithinWaitlistCooldown(new Date(now.getTime() - WAITLIST_COOLDOWN_MS), now)).toBe(
      false,
    );
  });

  it('builds main-app stop URLs, encrypts/decrypts tokens per org, and keeps SMS texts strictly GSM-7', () => {
    const cipher = new FieldCipher([{ id: 'k1', key: Buffer.alloc(32, 7) }], Buffer.alloc(32, 9));
    const token = generateWaitlistToken();
    expect(hashWaitlistToken(token)).toMatch(/^[0-9a-f]{64}$/);
    const enc = encryptWaitlistToken(cipher, 'org-1', token);
    expect(decryptWaitlistToken(cipher, 'org-1', enc)).toBe(token);
    expect(() => decryptWaitlistToken(cipher, 'org-2', enc)).toThrow();

    expect(waitlistStopUrl('https://app.kodihq.co.ke/', token)).toBe(
      `https://app.kodihq.co.ke/waitlist/stop/${token}`,
    );

    const joined = waitlistJoinedSmsText({
      businessName: 'Amani’s — Homes',
      stopShortLink: 'https://go.kodihq.co.ke/Stop12345678',
    });
    expect(joined).toBe(
      "Amani's - Homes: you're on our list. We'll text you when a matching home is free, for the next 90 days. To stop: https://go.kodihq.co.ke/Stop12345678",
    );
    expect(joined).not.toMatch(GSM7_FORBIDDEN);
    expect(isGsm7(joined)).toBe(true);

    const matched = waitlistMatchSmsText({
      businessName: 'Amani’s — Homes',
      vacancyTitle: 'Sunny 2BR · Kilimani',
      rentAmount: 3_500_000n,
      vacancyShortLink: 'https://go.kodihq.co.ke/Vac12345',
      stopShortLink: 'https://go.kodihq.co.ke/Stop12345678',
    });
    expect(matched).toBe(
      "Amani's - Homes: a home you asked about is free. Sunny 2BR - Kilimani, KES 35,000 a month. https://go.kodihq.co.ke/Vac12345 To stop: https://go.kodihq.co.ke/Stop12345678",
    );
    expect(matched).not.toMatch(GSM7_FORBIDDEN);
    expect(isGsm7(matched)).toBe(true);
  });
});

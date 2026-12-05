import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import {
  gateCodeContext,
  gateVerdict,
  generateGateCode,
  maskVisitorPhone,
  normalizePlate,
  parseQrToken,
  passState,
  validateMaxEntries,
  validatePassDates,
  visitorPassSmsText,
} from './gate.rules.js';

describe('visitor pass state & verdict', () => {
  const base = {
    status: 'ACTIVE' as const,
    validFrom: '2026-12-10',
    validTo: '2026-12-12',
    entriesUsed: 0,
    maxEntries: 2,
  };

  it('classifies upcoming, valid on first and last day, used up, expired, and cancelled', () => {
    expect(passState(base, '2026-12-09')).toBe('UPCOMING');
    expect(gateVerdict(base, '2026-12-09')).toBe('NOT_YET');

    expect(passState(base, '2026-12-10')).toBe('VALID');
    expect(gateVerdict(base, '2026-12-10')).toBe('VALID');

    expect(passState(base, '2026-12-12')).toBe('VALID');
    expect(gateVerdict(base, '2026-12-12')).toBe('VALID');

    expect(passState({ ...base, entriesUsed: 2 }, '2026-12-11')).toBe('USED_UP');
    expect(gateVerdict({ ...base, entriesUsed: 2 }, '2026-12-11')).toBe('USED_UP');

    expect(passState(base, '2026-12-13')).toBe('EXPIRED');
    expect(gateVerdict(base, '2026-12-13')).toBe('EXPIRED');

    expect(passState({ ...base, status: 'CANCELLED' }, '2026-12-11')).toBe('CANCELLED');
    expect(gateVerdict({ ...base, status: 'CANCELLED' }, '2026-12-11')).toBe('CANCELLED');
  });
});

describe('visitor pass create rules', () => {
  const today = '2026-12-05';

  it('validates start date window (today..+30d) and span (0..7d)', () => {
    expect(validatePassDates('2026-12-05', '2026-12-05', today)).toBeNull();
    expect(validatePassDates('2026-12-05', '2026-12-12', today)).toBeNull();
    expect(validatePassDates('2027-01-04', '2027-01-11', today)).toBeNull();

    expect(validatePassDates('2026-12-04', '2026-12-05', today)?.field).toBe('validFrom');
    expect(validatePassDates('2027-01-05', '2027-01-05', today)?.field).toBe('validFrom');
    expect(validatePassDates('2026-12-10', '2026-12-09', today)?.field).toBe('validTo');
    expect(validatePassDates('2026-12-05', '2026-12-13', today)?.field).toBe('validTo');
  });

  it('validates maxEntries 1..10 and plate normalization', () => {
    expect(validateMaxEntries(1)).toBeNull();
    expect(validateMaxEntries(10)).toBeNull();
    expect(validateMaxEntries(0)?.field).toBe('maxEntries');
    expect(validateMaxEntries(11)?.field).toBe('maxEntries');
    expect(validateMaxEntries(2.5)?.field).toBe('maxEntries');

    expect(normalizePlate(undefined)).toEqual({ ok: true, plate: null });
    expect(normalizePlate('   ')).toEqual({ ok: true, plate: null });
    expect(normalizePlate(' kda 123a ')).toEqual({ ok: true, plate: 'KDA 123A' });
    expect(normalizePlate('1234567890123456').ok).toBe(false);
  });
});

describe('gate code generation and keyed hashing', () => {
  it('always produces 6 digits preserving leading zeros', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateGateCode()).toMatch(/^\d{6}$/);
    }
  });

  it('produces a keyed blindIndex that differs per property/org and is not plain SHA-256', () => {
    const cipher = new FieldCipher([{ id: 'k1', key: randomBytes(32) }], randomBytes(32));
    const code = '004219';
    const hA = cipher.blindIndex(code, gateCodeContext('org-1', 'prop-a'));
    const hB = cipher.blindIndex(code, gateCodeContext('org-1', 'prop-b'));
    const hOrg2 = cipher.blindIndex(code, gateCodeContext('org-2', 'prop-a'));
    const plainSha = createHash('sha256').update(code).digest('hex');
    const plainShaB64 = createHash('sha256').update(code).digest('base64url');

    expect(hA).not.toBe(hB);
    expect(hA).not.toBe(hOrg2);
    expect(hA).not.toBe(plainSha);
    expect(hA).not.toBe(plainShaB64);
    expect(cipher.blindIndex(code, gateCodeContext('org-1', 'prop-a'))).toBe(hA);
  });

  it('masks visitor phone to last 3 digits and strips KODIHQ-PASS prefix', () => {
    expect(maskVisitorPhone('+254712345678')).toBe('••••678');
    expect(parseQrToken('KODIHQ-PASS:abc123token')).toBe('abc123token');
    expect(parseQrToken('abc123token')).toBe('abc123token');
  });
});

describe('visitorPassSmsText', () => {
  it('formats single date, date range, and clips long property names without undefined', () => {
    const single = visitorPassSmsText({
      residentFirstName: 'Amina',
      propertyName: 'Sunrise Court',
      validFrom: '2026-12-10',
      validTo: '2026-12-10',
      code: '012345',
      link: 'https://go.kodihq.co.ke/AbCdEf123456',
      organizationName: 'KodiHQ Estates',
    });
    expect(single).toContain('Amina invited you to Sunrise Court, 10 Dec.');
    expect(single).toContain('Gate code 012345.');
    expect(single).toContain('Pass: https://go.kodihq.co.ke/AbCdEf123456.');
    expect(single).not.toContain('undefined');
    expect(single.length).toBeLessThanOrEqual(160);

    const range = visitorPassSmsText({
      residentFirstName: 'Amina',
      propertyName: 'Kilimani Executive Gardens & Residences Phase Two Estate',
      validFrom: '2026-12-10',
      validTo: '2026-12-14',
      code: '987654',
      link: 'https://go.kodihq.co.ke/XyZ123456789',
      organizationName: 'Sunrise Property Managers',
    });
    expect(range).toContain('10-14 Dec');
    expect(range).toContain('Gate code 987654.');
    expect(range).not.toContain('undefined');
    expect(range.length).toBeLessThanOrEqual(160);
  });
});

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkTotp,
  decodeBase32,
  encodeBase32,
  isValidNormalisedRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  normaliseRecoveryCode,
  otpauthUrl,
  totpCode,
  totpStep,
} from './totp.js';

// RFC 6238 Appendix B SHA-1 test seed: 20-byte ASCII "12345678901234567890"
const RFC_SHA1_SEED = encodeBase32(Buffer.from('12345678901234567890', 'ascii'));

describe('totp & recovery codes (RFC 6238 / RFC 4648)', () => {
  it('round-trips arbitrary byte buffers through RFC 4648 base32 without padding', () => {
    expect(RFC_SHA1_SEED).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(decodeBase32(RFC_SHA1_SEED).toString('ascii')).toBe('12345678901234567890');

    for (const len of [1, 5, 10, 16, 20, 31, 32]) {
      const buf = randomBytes(len);
      const b32 = encodeBase32(buf);
      expect(b32).not.toContain('=');
      expect(Buffer.compare(decodeBase32(b32), buf)).toBe(0);
      expect(Buffer.compare(decodeBase32(b32.toLowerCase()), buf)).toBe(0);
    }

    const generated = newTotpSecret();
    expect(generated).toMatch(/^[A-Z2-7]{32}$/);
    expect(decodeBase32(generated)).toHaveLength(20);
  });

  it('matches all RFC 6238 Appendix B SHA-1 test vectors (6-digit truncation)', () => {
    const vectors: [number, string][] = [
      [59, '287082'], // 8-digit: 94287082
      [1_111_111_109, '081804'], // 8-digit: 07081804
      [1_111_111_111, '050471'], // 8-digit: 14050471
      [1_234_567_890, '005924'], // 8-digit: 89005924
      [2_000_000_000, '279037'], // 8-digit: 69279037
      [20_000_000_000, '353130'], // 8-digit: 65353130
    ];

    for (const [sec, expected] of vectors) {
      const step = totpStep(sec * 1000);
      expect(totpCode(RFC_SHA1_SEED, step)).toBe(expected);
      expect(checkTotp(RFC_SHA1_SEED, expected, sec * 1000, null)).toBe(step);
    }
  });

  it('accepts the current step and ±1 step either side, but rejects ±2 steps', () => {
    const secret = newTotpSecret();
    const baseStep = 56_000_000;
    const nowMs = baseStep * 30_000 + 15_000;

    expect(checkTotp(secret, totpCode(secret, baseStep), nowMs, null)).toBe(baseStep);
    expect(checkTotp(secret, totpCode(secret, baseStep - 1), nowMs, null)).toBe(baseStep - 1);
    expect(checkTotp(secret, totpCode(secret, baseStep + 1), nowMs, null)).toBe(baseStep + 1);

    expect(checkTotp(secret, totpCode(secret, baseStep - 2), nowMs, null)).toBeNull();
    expect(checkTotp(secret, totpCode(secret, baseStep + 2), nowMs, null)).toBeNull();
    expect(checkTotp(secret, '12345', nowMs, null)).toBeNull();
    expect(checkTotp(secret, 'abcdef', nowMs, null)).toBeNull();
  });

  it('rejects any step at or before lastStep (replay protection) and accepts newer steps', () => {
    const secret = newTotpSecret();
    const baseStep = 56_000_100;
    const nowMs = baseStep * 30_000 + 5_000;

    // Exact same step as lastStep -> rejected:
    expect(checkTotp(secret, totpCode(secret, baseStep), nowMs, baseStep)).toBeNull();
    // Step - 1 when lastStep === baseStep -> rejected:
    expect(checkTotp(secret, totpCode(secret, baseStep - 1), nowMs, baseStep)).toBeNull();
    // Step + 1 > lastStep -> accepted:
    expect(checkTotp(secret, totpCode(secret, baseStep + 1), nowMs, baseStep)).toBe(baseStep + 1);
  });

  it('builds a standard KodiHQ otpauth URI', () => {
    const url = otpauthUrl('JBSWY3DPEHPK3PXP', 'staff@kodihq.co.ke');
    expect(url).toBe(
      'otpauth://totp/KodiHQ:staff%40kodihq.co.ke?secret=JBSWY3DPEHPK3PXP&issuer=KodiHQ&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('generates 10 unique recovery codes without look-alikes and normalises case, spaces and dashes', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);

    for (const c of codes) {
      expect(c).toMatch(/^[2-9A-HJ-KM-NP-Z]{4}-[2-9A-HJ-KM-NP-Z]{4}$/);
      expect(c).not.toMatch(/[0O1IL]/);
      const norm = normaliseRecoveryCode(c.toLowerCase().replace('-', ' - '));
      expect(norm).toHaveLength(8);
      expect(isValidNormalisedRecoveryCode(norm)).toBe(true);
    }

    expect(normaliseRecoveryCode('  7kq4-m2xd ')).toBe('7KQ4M2XD');
    expect(normaliseRecoveryCode('7kq4 m2xd')).toBe('7KQ4M2XD');
    expect(normaliseRecoveryCode('7kq4m2xd')).toBe('7KQ4M2XD');
    expect(isValidNormalisedRecoveryCode('7KQ4M2XD')).toBe(true);
    expect(isValidNormalisedRecoveryCode('0KQ4M2XD')).toBe(false); // 0 is excluded
  });
});

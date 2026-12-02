import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_SECRET_BYTES = 20;
export const RECOVERY_CODE_COUNT = 10;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // excludes 0, O, 1, I, L
const RECOVERY_NORMALISED_RE = /^[2-9A-HJ-KM-NP-Z]{8}$/;

/** RFC 4648 base32 encoding without `=` padding. */
export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 0x1f]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f]!;
  }
  return out;
}

/** RFC 4648 base32 decoding (case-insensitive, ignores spaces and optional `=` padding). */
export function decodeBase32(encoded: string): Buffer {
  const clean = encoded.replace(/[\s=]+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]!);
    if (idx === -1) {
      throw new Error('Invalid base32 character');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 20 random bytes encoded as 32-character RFC 4648 base32 without padding. */
export function newTotpSecret(): string {
  return encodeBase32(randomBytes(TOTP_SECRET_BYTES));
}

/** Current 30-second RFC 6238 counter step for a millisecond epoch timestamp. */
export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / (TOTP_STEP_SECONDS * 1000));
}

/** RFC 6238 / RFC 4226 TOTP code (HMAC-SHA1, 6 digits) for a specific step counter. */
export function totpCode(secretBase32: string, step: number): string {
  if (!Number.isInteger(step) || step < 0) {
    throw new Error('TOTP step must be a non-negative integer');
  }
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));

  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  return (binary % 10 ** TOTP_DIGITS).toString().padStart(TOTP_DIGITS, '0');
}

function safeEqualCode(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'ascii');
  const bb = Buffer.from(b, 'ascii');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Checks a 6-digit TOTP code against `[currentStep - 1, currentStep, currentStep + 1]`.
 * Compares every candidate in constant time and rejects any step `<= lastStep` (replay protection).
 * Returns the matched step, or `null` if invalid or replayed.
 */
export function checkTotp(
  secretBase32: string,
  code: string,
  nowMs: number,
  lastStep?: number | null,
): number | null {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return null;

  const center = totpStep(nowMs);
  const steps = [center - 1, center, center + 1].filter((s) => s >= 0);

  let matched: number | null = null;
  for (const s of steps) {
    const candidate = totpCode(secretBase32, s);
    if (safeEqualCode(candidate, trimmed)) {
      matched = s;
    }
  }

  if (matched === null) return null;
  if (lastStep !== null && lastStep !== undefined && matched <= lastStep) {
    return null;
  }
  return matched;
}

/** Builds an `otpauth://totp/...` URI for authenticator apps (`issuer` defaults to `'KodiHQ'`). */
export function otpauthUrl(secret: string, account: string, issuer = 'KodiHQ'): string {
  const cleanAccount = account.trim();
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(cleanAccount)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function oneRecoveryCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) {
    raw += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)]!;
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Generates 10 unique recovery codes formatted `XXXX-XXXX` without look-alike characters. */
export function newRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  while (codes.length < count) {
    const c = oneRecoveryCode();
    if (!seen.has(c)) {
      seen.add(c);
      codes.push(c);
    }
  }
  return codes;
}

/** Strips spaces and dashes and upper-cases a recovery code (`"7kq4 m2xd"` → `"7KQ4M2XD"`). */
export function normaliseRecoveryCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/** True when `normalised` is 8 characters from the recovery-code alphabet. */
export function isValidNormalisedRecoveryCode(normalised: string): boolean {
  return RECOVERY_NORMALISED_RE.test(normalised);
}

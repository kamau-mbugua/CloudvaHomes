import { AppError } from '../../common/errors/app-error.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** Encodes a UUID row id as an opaque base64url cursor. */
export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

/** Decodes a base64url cursor back into a lower-case UUID, or throws 422 on malformed input. */
export function decodeCursor(raw: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || !BASE64URL_RE.test(raw)) {
    throw AppError.fieldInvalid('cursor', 'cursor is not valid');
  }
  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  if (!UUID_RE.test(decoded) || Buffer.from(decoded, 'utf8').toString('base64url') !== raw) {
    throw AppError.fieldInvalid('cursor', 'cursor is not valid');
  }
  return decoded.toLowerCase();
}

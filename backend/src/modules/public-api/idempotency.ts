import { AppError } from '../../common/errors/app-error.js';

export const MAX_IDEMPOTENCY_KEY_LEN = 100;
const VISIBLE_ASCII_KEY_RE = /^[\x21-\x7E]{1,100}$/;

/**
 * Validates the required `Idempotency-Key` header on public `POST` endpoints.
 * Rejects missing, empty, >100-character, whitespace-containing, or non-ASCII values with 422.
 */
export function parsePublicIdempotencyKey(raw: string | undefined): string {
  if (typeof raw !== 'string' || !VISIBLE_ASCII_KEY_RE.test(raw)) {
    throw AppError.validation([
      {
        field: 'Idempotency-Key',
        message: 'Provide an Idempotency-Key header of 1–100 visible ASCII characters (no spaces)',
      },
    ]);
  }
  return raw;
}

/** Namespaces a validated client `Idempotency-Key` under the calling API key's ID. */
export function buildPublicIdempotencyKey(apiKeyId: string, raw: string | undefined): string {
  return `api:${apiKeyId}:${parsePublicIdempotencyKey(raw)}`;
}

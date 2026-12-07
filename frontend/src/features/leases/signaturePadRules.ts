// Matches the server limit, MAX_SIGNATURE_PNG_BYTES in inspection-rules.ts.
export const SIGNATURE_PAD_MAX_BYTES = 100 * 1024;
export const SIGNATURE_PAD_MIN_WIDTH = 40;
export const SIGNATURE_PAD_MAX_WIDTH = 1600;
export const SIGNATURE_PAD_MIN_HEIGHT = 20;
export const SIGNATURE_PAD_MAX_HEIGHT = 800;

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

/**
 * Checks the optional drawn signature payload from the canvas pad before sending:
 * - If the user has not drawn anything (`hasInk === false`), returns `{ ok: true, dataUrl: undefined }`
 *   so an empty pad sends nothing.
 * - Otherwise validates that `dataUrl` is a PNG data URL within size limits.
 */
export function prepareDrawnSignature(input: {
  hasInk: boolean;
  dataUrl: string | null;
  width: number;
  height: number;
}): { ok: true; dataUrl: string | undefined } | { ok: false; error: string } {
  if (!input.hasInk || !input.dataUrl) {
    return { ok: true, dataUrl: undefined };
  }
  if (!input.dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return { ok: false, error: 'Drawn signature must be a PNG image.' };
  }
  if (
    input.width < SIGNATURE_PAD_MIN_WIDTH ||
    input.width > SIGNATURE_PAD_MAX_WIDTH ||
    input.height < SIGNATURE_PAD_MIN_HEIGHT ||
    input.height > SIGNATURE_PAD_MAX_HEIGHT
  ) {
    return { ok: false, error: 'Signature pad dimensions are out of range.' };
  }
  const base64 = input.dataUrl.slice(PNG_DATA_URL_PREFIX.length);
  const estimatedBytes = Math.floor((base64.length * 3) / 4);
  if (estimatedBytes <= 0 || estimatedBytes > SIGNATURE_PAD_MAX_BYTES) {
    return { ok: false, error: 'Drawn signature is too large. Clear and draw a simpler signature.' };
  }
  return { ok: true, dataUrl: base64 };
}

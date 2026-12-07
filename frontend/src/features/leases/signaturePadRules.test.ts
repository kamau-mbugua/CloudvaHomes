import { describe, expect, it } from 'vitest';
import { prepareDrawnSignature, SIGNATURE_PAD_MAX_BYTES } from './signaturePadRules';

describe('signaturePadRules (phase 17 slice 2 frontend unit test 3b)', () => {
  const validPng = `data:image/png;base64,${'A'.repeat(120)}`;

  it('sends nothing when the pad is empty', () => {
    expect(
      prepareDrawnSignature({ hasInk: false, dataUrl: validPng, width: 320, height: 120 }),
    ).toEqual({ ok: true, dataUrl: undefined });

    expect(
      prepareDrawnSignature({ hasInk: true, dataUrl: null, width: 320, height: 120 }),
    ).toEqual({ ok: true, dataUrl: undefined });
  });

  it('accepts a valid PNG within limits and rejects non-PNG, oversized, or bad dimensions', () => {
    expect(
      prepareDrawnSignature({ hasInk: true, dataUrl: validPng, width: 320, height: 120 }),
    ).toEqual({ ok: true, dataUrl: 'A'.repeat(120) });

    expect(
      prepareDrawnSignature({
        hasInk: true,
        dataUrl: 'data:image/jpeg;base64,AAAA',
        width: 320,
        height: 120,
      }).ok,
    ).toBe(false);

    const tooBig = `data:image/png;base64,${'A'.repeat(Math.ceil((SIGNATURE_PAD_MAX_BYTES * 4) / 3) + 16)}`;
    expect(
      prepareDrawnSignature({ hasInk: true, dataUrl: tooBig, width: 320, height: 120 }).ok,
    ).toBe(false);

    expect(
      prepareDrawnSignature({ hasInk: true, dataUrl: validPng, width: 20, height: 120 }).ok,
    ).toBe(false);
  });

  it('refuses a drawing over the server limit of 100 KB (MAX_SIGNATURE_PNG_BYTES)', () => {
    const base64For = (bytes: number) => 'A'.repeat(Math.ceil(bytes / 3) * 4);
    const at = `data:image/png;base64,${base64For(100 * 1024 - 2)}`;
    const over = `data:image/png;base64,${base64For(110 * 1024)}`;
    expect(prepareDrawnSignature({ hasInk: true, dataUrl: at, width: 360, height: 120 }).ok).toBe(
      true,
    );
    expect(
      prepareDrawnSignature({ hasInk: true, dataUrl: over, width: 360, height: 120 }).ok,
    ).toBe(false);
  });
});

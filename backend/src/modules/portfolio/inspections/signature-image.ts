import { MAX_SIGNATURE_HEIGHT, MAX_SIGNATURE_WIDTH } from './inspection-rules.js';

/**
 * Re-encodes a drawn signature with sharp (libvips) before anything else reads it, or returns
 * null when it isn't an acceptable PNG.
 *
 * Why re-encode instead of checking the header: the PDF renderer (pdfkit → png-js) parses PNG
 * chunks its own way. It takes the size from the last IHDR it meets, skips some chunks without
 * consuming their data, and allocates per byte for whatever length a chunk claims, so any
 * hand-written check can disagree with it about the image's size. sharp refuses images whose
 * header declares more than the pixel limit before decoding them, and the renderer then only
 * ever sees sharp's own clean output, never the bytes sent from the phone.
 */
export async function normalizeSignaturePng(png: Buffer): Promise<Buffer | null> {
  try {
    // Loaded on first use, like the photo variants, so a missing native library only breaks
    // signing with a drawing, not the whole API.
    const { default: sharp } = await import('sharp');
    const image = sharp(png, {
      limitInputPixels: MAX_SIGNATURE_WIDTH * MAX_SIGNATURE_HEIGHT,
      failOn: 'error',
    });
    const meta = await image.metadata();
    if (meta.format !== 'png' || !fits(meta.width, meta.height)) return null;
    const out = await image.png().toBuffer({ resolveWithObject: true });
    return fits(out.info.width, out.info.height) ? out.data : null;
  } catch {
    return null;
  }
}

function fits(width: number | undefined, height: number | undefined): boolean {
  return !!width && !!height && width <= MAX_SIGNATURE_WIDTH && height <= MAX_SIGNATURE_HEIGHT;
}

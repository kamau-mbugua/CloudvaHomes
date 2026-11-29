import { deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { normalizeSignaturePng } from './signature-image.js';

/** A chunk: length, type, data, and a CRC (zeros: libvips is told to fail only on errors). */
function chunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

function ihdr(width: number, height: number): Buffer {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(width, 0);
  d.writeUInt32BE(height, 4);
  d[8] = 8; // bit depth
  d[9] = 6; // RGBA
  return chunk('IHDR', d);
}

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const blank = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .png()
    .toBuffer();

describe('normalizeSignaturePng', () => {
  it('re-encodes an ordinary signature PNG and keeps its size', async () => {
    const out = await normalizeSignaturePng(await blank(800, 200));
    expect(out).not.toBeNull();
    const meta = await sharp(out!).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 800, 200]);
  });

  it('refuses real images over 1600×800', async () => {
    expect(await normalizeSignaturePng(await blank(1601, 100))).toBeNull();
    expect(await normalizeSignaturePng(await blank(100, 801))).toBeNull();
  });

  it('refuses a tiny file whose header declares 20000×20000, without decoding it', async () => {
    const bomb = Buffer.concat([
      SIG,
      ihdr(20_000, 20_000),
      chunk('IDAT', deflateSync(Buffer.alloc(1000))),
      chunk('IEND'),
    ]);
    expect(await normalizeSignaturePng(bomb)).toBeNull();
  });

  it('never passes on a size the PDF renderer could read differently', async () => {
    // A huge IHDR hidden inside a tRNS chunk (png-js does not consume tRNS data for RGBA
    // images, so it would parse the hidden header), and a second IHDR after a small one.
    const hidden = Buffer.concat([
      SIG,
      ihdr(1, 1),
      chunk('tRNS', ihdr(20_000, 20_000)),
      chunk('IDAT', deflateSync(Buffer.alloc(5))),
      chunk('IEND'),
    ]);
    const doubled = Buffer.concat([SIG, ihdr(1, 1), ihdr(20_000, 20_000), chunk('IEND')]);
    for (const png of [hidden, doubled]) {
      const out = await normalizeSignaturePng(png);
      if (out) {
        // Whatever sharp accepted, the renderer only ever sees sharp's clean output.
        const meta = await sharp(out).metadata();
        expect(meta.width! <= 1600 && meta.height! <= 800).toBe(true);
        expect(out.equals(png)).toBe(false);
      }
    }
  });

  it('refuses things that are not PNGs', async () => {
    expect(await normalizeSignaturePng(Buffer.concat([SIG, Buffer.alloc(4)]))).toBeNull();
    const jpeg = await sharp(await blank(10, 10))
      .jpeg()
      .toBuffer();
    expect(await normalizeSignaturePng(jpeg)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AREAS,
  checkItems,
  decodeSignaturePng,
  inspectionContentHash,
  phoneSignableFrom,
  photoIdsOf,
} from './inspection-rules.js';

const item = (
  over: Partial<{ area: string; condition: string; note: string; photoUploadIds: string[] }> = {},
) => ({
  area: 'Kitchen',
  condition: 'GOOD',
  photoUploadIds: [],
  ...over,
});

describe('inspection rules', () => {
  it('has the standard checklist areas', () => {
    expect(DEFAULT_AREAS).toEqual([
      'Living room',
      'Kitchen',
      'Bedrooms',
      'Bathroom & toilet',
      'Doors & locks',
      'Windows & grilles',
      'Walls & paint',
      'Floors',
      'Electrical fittings',
      'Plumbing & taps',
    ]);
  });

  it('accepts up to 30 areas with up to 6 photos each', () => {
    expect(
      checkItems(Array.from({ length: 30 }, (_, i) => item({ area: `Area ${i}` }))),
    ).toBeNull();
    expect(checkItems(Array.from({ length: 31 }, (_, i) => item({ area: `Area ${i}` })))).toBe(
      'At most 30 areas.',
    );
    expect(checkItems([item({ photoUploadIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })])).toBe(
      'At most 6 photos for Kitchen.',
    );
  });

  it('needs each area named once', () => {
    expect(checkItems([item(), item()])).toBe('Kitchen is listed twice.');
    expect(checkItems([item({ area: '  ' })])).toBe('Every area needs a name.');
  });

  it('collects every photo id once', () => {
    expect(
      photoIdsOf([
        item({ photoUploadIds: ['a', 'b'] }),
        item({ area: 'Floors', photoUploadIds: ['b', 'c'] }),
      ]),
    ).toEqual(['a', 'b', 'c']);
  });

  it('hashes inspection content canonically regardless of object key order and changes on any edit', () => {
    const first = {
      tenancyId: '019a0000-0000-7000-8000-000000000001',
      kind: 'MOVE_IN' as const,
      inspectedOn: '2026-11-26',
      items: [
        {
          area: 'Kitchen',
          condition: 'GOOD',
          note: 'Clean counter',
          photoUploadIds: ['p1', 'p2'],
        },
        {
          area: 'Floors',
          condition: 'FAIR',
          photoUploadIds: [],
        },
      ],
      notes: 'Keys handed over',
      inspectorName: 'Joe Caretaker',
    };

    const reordered = {
      inspectorName: 'Joe Caretaker',
      notes: 'Keys handed over',
      kind: 'MOVE_IN' as const,
      inspectedOn: '2026-11-26',
      tenancyId: '019a0000-0000-7000-8000-000000000001',
      items: [
        {
          photoUploadIds: ['p1', 'p2'],
          note: 'Clean counter',
          condition: 'GOOD',
          area: 'Kitchen',
        },
        {
          photoUploadIds: [],
          condition: 'FAIR',
          area: 'Floors',
        },
      ],
    };

    const baseHash = inspectionContentHash(first);
    expect(baseHash).toMatch(/^[0-9a-f]{64}$/);
    expect(inspectionContentHash(reordered)).toBe(baseHash);

    // Changing one condition changes the hash.
    expect(
      inspectionContentHash({
        ...first,
        items: [{ ...first.items[0]!, condition: 'POOR' }, first.items[1]!],
      }),
    ).not.toBe(baseHash);

    // Changing one item note changes the hash.
    expect(
      inspectionContentHash({
        ...first,
        items: [{ ...first.items[0]!, note: 'Chipped tile' }, first.items[1]!],
      }),
    ).not.toBe(baseHash);

    // Changing a photo upload id changes the hash.
    expect(
      inspectionContentHash({
        ...first,
        items: [{ ...first.items[0]!, photoUploadIds: ['p1', 'p3'] }, first.items[1]!],
      }),
    ).not.toBe(baseHash);
  });
});

describe('decodeSignaturePng', () => {
  it('accepts a real small PNG', () => {
    const onePixel =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    expect(Buffer.isBuffer(decodeSignaturePng(onePixel))).toBe(true);
  });

  it('refuses non-base64, non-PNG and over-100 KB input', () => {
    expect(decodeSignaturePng('not base64!')).toHaveProperty('error');
    expect(decodeSignaturePng(Buffer.from('GIF89a....').toString('base64'))).toHaveProperty(
      'error',
    );
    const big = Buffer.alloc(101 * 1024);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(big, 0);
    expect(decodeSignaturePng(big.toString('base64'))).toHaveProperty('error');
  });
});

describe('phoneSignableFrom', () => {
  const now = new Date('2026-11-29T10:00:00Z');
  it('allows signing when the phone was never changed or changed over 7 days ago', () => {
    expect(phoneSignableFrom(null, now)).toBeNull();
    expect(phoneSignableFrom(new Date('2026-11-21T09:00:00Z'), now)).toBeNull();
  });
  it('returns when signing opens for a change in the last 7 days', () => {
    expect(phoneSignableFrom(new Date('2026-11-28T10:00:00Z'), now)).toEqual(
      new Date('2026-12-05T10:00:00Z'),
    );
  });
});

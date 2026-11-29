import { createHash } from 'node:crypto';

/**
 * Move-in / move-out inspections (phase 13): a checklist of areas, each with a condition,
 * an optional note and up to 6 photos. Pure rules shared by the service and its tests;
 * the web and mobile apps mirror DEFAULT_AREAS.
 */

export const DEFAULT_AREAS = [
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
] as const;

export const CONDITIONS = ['GOOD', 'FAIR', 'POOR', 'DAMAGED'] as const;
export type ItemCondition = (typeof CONDITIONS)[number];

const CONDITION_RANK: Record<string, number> = {
  GOOD: 0,
  FAIR: 1,
  POOR: 2,
  DAMAGED: 3,
};

export interface InspectionItem {
  area: string;
  condition: string;
  note?: string;
  photoUploadIds: string[];
}

export interface CompareRow {
  area: string;
  before?: string;
  after?: string;
  worse: boolean;
}

export interface HashableInspection {
  tenancyId: string;
  kind: 'MOVE_IN' | 'MOVE_OUT';
  inspectedOn: string;
  items: readonly InspectionItem[];
  notes: string | null;
  inspectorName: string | null;
}

export const MAX_AREAS = 30;
export const MAX_PHOTOS = 6;
export const MAX_SIGNATURE_PNG_BYTES = 100 * 1024;
/** The app exports at most 800 px wide; generous bounds, far below what could exhaust memory. */
export const MAX_SIGNATURE_WIDTH = 1600;
export const MAX_SIGNATURE_HEIGHT = 800;
/** Days after a staff change of the tenant's phone before they can sign on the phone. */
export const PHONE_COOLING_OFF_DAYS = 7;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Null when fine, else the first problem in words. */
export function checkItems(items: readonly InspectionItem[]): string | null {
  if (items.length > MAX_AREAS) return `At most ${MAX_AREAS} areas.`;
  const seen = new Set<string>();
  for (const i of items) {
    const area = i.area.trim();
    if (!area) return 'Every area needs a name.';
    const key = area.toLowerCase();
    if (seen.has(key)) return `${area} is listed twice.`;
    seen.add(key);
    if (i.photoUploadIds.length > MAX_PHOTOS) return `At most ${MAX_PHOTOS} photos for ${area}.`;
  }
  return null;
}

export function photoIdsOf(items: readonly InspectionItem[]): string[] {
  return [...new Set(items.flatMap((i) => i.photoUploadIds))];
}

/** Move-in against move-out, area by area (matched case-insensitively), in move-in order. */
export function compareItems(
  moveIn: readonly InspectionItem[],
  moveOut: readonly InspectionItem[],
): CompareRow[] {
  const key = (a: string) => a.trim().toLowerCase();
  const out = new Map(moveOut.map((i) => [key(i.area), i]));
  const rows: CompareRow[] = moveIn.map((i) => {
    const after = out.get(key(i.area));
    out.delete(key(i.area));
    const rBefore = CONDITION_RANK[i.condition] ?? 0;
    const rAfter = after ? (CONDITION_RANK[after.condition] ?? 0) : 0;
    return {
      area: i.area,
      before: i.condition,
      after: after?.condition,
      worse: Boolean(after && rAfter > rBefore),
    };
  });
  for (const i of out.values()) {
    rows.push({ area: i.area, before: undefined, after: i.condition, worse: false });
  }
  return rows;
}

/**
 * Deterministic SHA-256 over the exact inspection content shown to the tenant, with fixed
 * property order so input key ordering never affects the digest.
 */
export function inspectionContentHash(i: HashableInspection): string {
  const canonical = {
    tenancyId: i.tenancyId,
    kind: i.kind,
    inspectedOn: i.inspectedOn,
    items: i.items.map((item) => ({
      area: item.area.trim(),
      condition: item.condition,
      note: item.note?.trim() ? item.note.trim() : null,
      photoUploadIds: [...item.photoUploadIds],
    })),
    notes: i.notes?.trim() ? i.notes.trim() : null,
    inspectorName: i.inspectorName?.trim() ? i.inspectorName.trim() : null,
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/** Masks an E.164 phone as `+2547•••••123` (never returning the full number). */
export function maskPhoneForSignature(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length <= 7) {
    const tail = trimmed.slice(-3);
    return `•••••${tail}`;
  }
  const prefix = trimmed.slice(0, 5);
  const suffix = trimmed.slice(-3);
  return `${prefix}•••••${suffix}`;
}

/** Decodes and validates an optional base64 PNG drawn signature (at most 100 KB, PNG magic). */
export function decodeSignaturePng(raw: string): Buffer | { error: string } {
  const cleaned = raw.trim();
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    return { error: 'Must be a valid PNG image (base64).' };
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length > MAX_SIGNATURE_PNG_BYTES) {
    return { error: 'Signature image must be 100 KB or smaller.' };
  }
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return { error: 'Must be a PNG image.' };
  }
  // Check the declared size before anything decodes it: a small file can declare huge
  // dimensions, and the PDF renderer unpacks every pixel of an image with transparency, which
  // could exhaust the server's memory.
  const size = pngDimensions(buf);
  if (!size) return { error: 'Must be a PNG image.' };
  const { width, height } = size;
  if (width < 1 || height < 1 || width > MAX_SIGNATURE_WIDTH || height > MAX_SIGNATURE_HEIGHT) {
    return {
      error: `Signature image must be at most ${MAX_SIGNATURE_WIDTH}×${MAX_SIGNATURE_HEIGHT} pixels.`,
    };
  }
  return buf;
}

/**
 * Width and height of a PNG, read by walking every chunk the way the PDF renderer's parser
 * (png-js) does, or null when the structure is not one we accept. png-js takes the size from
 * the *last* IHDR it meets, so reading only the first one could be bypassed with a second,
 * huge IHDR later in the file. Accepted: exactly one IHDR, first, 13 bytes long; every chunk
 * inside the file; an IEND at the end.
 */
export function pngDimensions(buf: Buffer): { width: number; height: number } | null {
  let pos = PNG_MAGIC.length;
  let size: { width: number; height: number } | null = null;
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const dataStart = pos + 8;
    const next = dataStart + length + 4; // data + CRC
    if (next > buf.length) return null;
    if (type === 'IHDR') {
      if (size || pos !== PNG_MAGIC.length || length !== 13) return null;
      size = { width: buf.readUInt32BE(dataStart), height: buf.readUInt32BE(dataStart + 4) };
    } else if (!size) {
      return null; // IHDR must come first
    }
    if (type === 'IEND') return next === buf.length ? size : null;
    pos = next;
  }
  return null; // no IEND
}

/**
 * When a tenant whose phone staff changed at [changedAt] may sign on the phone, or null when
 * they may sign now. The wait stops a number swapped by staff from receiving the tenant's code.
 */
export function phoneSignableFrom(changedAt: Date | null, now = new Date()): Date | null {
  if (!changedAt) return null;
  const from = new Date(changedAt.getTime() + PHONE_COOLING_OFF_DAYS * 24 * 3_600_000);
  return from > now ? from : null;
}

import { randomInt } from 'node:crypto';
import { formatDateOnly } from '../../common/dates/date-only.js';

export type VisitorPassState = 'UPCOMING' | 'VALID' | 'USED_UP' | 'EXPIRED' | 'CANCELLED';
export type GateVerdict =
  'VALID' | 'NOT_YET' | 'EXPIRED' | 'USED_UP' | 'CANCELLED' | 'RESIDENT_LEFT' | 'NOT_FOUND';

export const MAX_PASS_ADVANCE_DAYS = 30;
export const MAX_PASS_SPAN_DAYS = 7;
export const MIN_PASS_ENTRIES = 1;
export const MAX_PASS_ENTRIES = 10;
export const MAX_RESIDENT_PASSES_PER_DAY = 10;
export const MAX_LIVE_PASSES_PER_UNIT = 30;
export const MAX_PASS_RESENDS = 3;
export const MAX_PLATE_LENGTH = 15;
export const QR_PREFIX = 'KODIHQ-PASS:';

export interface PassStateInput {
  status: 'ACTIVE' | 'CANCELLED';
  validFrom: Date | string;
  validTo: Date | string;
  entriesUsed: number;
  maxEntries: number;
}

function asDay(d: Date | string): string {
  return typeof d === 'string' ? d : formatDateOnly(d);
}

/** Whole-day difference between two YYYY-MM-DD strings (`b - a`). */
export function daysBetween(a: string, b: string): number {
  const msA = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)));
  const msB = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)));
  return Math.round((msB - msA) / 86_400_000);
}

/** Single source of truth for a visitor pass's current state (used by every view and the gate). */
export function passState(pass: PassStateInput, today: string): VisitorPassState {
  if (pass.status === 'CANCELLED') return 'CANCELLED';
  const from = asDay(pass.validFrom);
  const to = asDay(pass.validTo);
  if (today > to) return 'EXPIRED';
  if (pass.entriesUsed >= pass.maxEntries) return 'USED_UP';
  if (today < from) return 'UPCOMING';
  return 'VALID';
}

/** Gate verdict for a pass that exists. */
export function gateVerdict(
  pass: PassStateInput,
  today: string,
): Exclude<GateVerdict, 'NOT_FOUND'> {
  const s = passState(pass, today);
  return s === 'UPCOMING' ? 'NOT_YET' : s;
}

/** Validates create date window (today..+30d) and span (0..7d). */
export function validatePassDates(
  validFrom: string,
  validTo: string,
  today: string,
): { field: string; message: string } | null {
  const lead = daysBetween(today, validFrom);
  if (lead < 0 || lead > MAX_PASS_ADVANCE_DAYS) {
    return {
      field: 'validFrom',
      message: `Start date must be between today and ${MAX_PASS_ADVANCE_DAYS} days ahead`,
    };
  }
  const span = daysBetween(validFrom, validTo);
  if (span < 0) {
    return { field: 'validTo', message: 'End date must be on or after the start date' };
  }
  if (span > MAX_PASS_SPAN_DAYS) {
    return {
      field: 'validTo',
      message: `A pass can cover at most ${MAX_PASS_SPAN_DAYS} days`,
    };
  }
  return null;
}

export function validateMaxEntries(maxEntries: number): { field: string; message: string } | null {
  if (
    !Number.isInteger(maxEntries) ||
    maxEntries < MIN_PASS_ENTRIES ||
    maxEntries > MAX_PASS_ENTRIES
  ) {
    return {
      field: 'maxEntries',
      message: `Allowed entries must be between ${MIN_PASS_ENTRIES} and ${MAX_PASS_ENTRIES}`,
    };
  }
  return null;
}

/** Trims and upper-cases a vehicle plate; blank becomes null; >15 chars is invalid. */
export function normalizePlate(
  raw: string | null | undefined,
): { ok: true; plate: string | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined) return { ok: true, plate: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, plate: null };
  if (trimmed.length > MAX_PLATE_LENGTH) {
    return { ok: false, message: `Plate must be at most ${MAX_PLATE_LENGTH} characters` };
  }
  return { ok: true, plate: trimmed.toUpperCase() };
}

/** Cryptographically random 6-digit gate code, preserving leading zeros. */
export function generateGateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function gateCodeContext(orgId: string, propertyId: string): string {
  return `visitor-pass:code:${orgId}:${propertyId}`;
}

export function gateTokenContext(orgId: string): string {
  return `visitor-pass:token:${orgId}`;
}

/** Masks a phone number to its last 3 digits for the gate screen. */
export function maskVisitorPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 3) return clean;
  return `••••${clean.slice(-3)}`;
}

/** Strips optional `KODIHQ-PASS:` prefix from a scanned QR value. */
export function parseQrToken(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(QR_PREFIX) ? trimmed.slice(QR_PREFIX.length).trim() : trimmed;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatPassDateRange(validFrom: string, validTo: string): string {
  const d1 = Number(validFrom.slice(8, 10));
  const m1 = MONTHS[Number(validFrom.slice(5, 7)) - 1] ?? '';
  if (validFrom === validTo) return `${d1} ${m1}`;
  const d2 = Number(validTo.slice(8, 10));
  const m2 = MONTHS[Number(validTo.slice(5, 7)) - 1] ?? '';
  return m1 === m2 ? `${d1}-${d2} ${m1}` : `${d1} ${m1}-${d2} ${m2}`;
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * Builds the visitor SMS, staying within 160 characters for common lengths and never printing
 * `undefined`.
 */
export function visitorPassSmsText(input: {
  residentFirstName: string;
  propertyName: string;
  validFrom: string;
  validTo: string;
  code: string;
  link: string;
  organizationName: string;
}): string {
  const resident = clip(input.residentFirstName || 'Resident', 20);
  const dates = formatPassDateRange(input.validFrom, input.validTo);
  const org = clip(input.organizationName || 'KodiHQ', 24);
  const propRaw = (input.propertyName || 'Property').replace(/\s+/g, ' ').trim();

  const build = (prop: string) =>
    `${resident} invited you to ${prop}, ${dates}. Gate code ${input.code}. Pass: ${input.link}. ${org}`;

  const full = build(propRaw);
  if (full.length <= 160) return full;

  const overhead = full.length - propRaw.length;
  const maxProp = Math.max(12, 160 - overhead);
  return build(clip(propRaw, maxProp));
}

export type WalkInStatusValue =
  'PENDING' | 'APPROVED' | 'REJECTED' | 'GUARD_ADMITTED' | 'GUARD_REFUSED';

export const DEFAULT_WALK_IN_GUARD_WAIT_MINUTES = 3;
export const WALK_IN_ANSWER_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_PENDING_WALK_INS_PER_UNIT = 3;
export const MAX_WALK_IN_RESIDENTS = 5;
export const MAX_WALK_IN_REASON_LENGTH = 80;

export function walkInTokenContext(orgId: string): string {
  return `walk-in:notice-token:${orgId}`;
}

export function isResidentAnswerOpen(
  status: WalkInStatusValue,
  askedAt: Date,
  now = new Date(),
): boolean {
  if (status !== 'PENDING') return false;
  return now.getTime() - askedAt.getTime() <= WALK_IN_ANSWER_WINDOW_MS;
}

export function isWalkInClosed(
  status: WalkInStatusValue,
  askedAt: Date,
  now = new Date(),
): boolean {
  return status === 'PENDING' && now.getTime() - askedAt.getTime() > WALK_IN_ANSWER_WINDOW_MS;
}

/**
 * Seconds remaining until the guard may decide on a PENDING walk-in.
 * Returns 0 when nobody was asked (`noticeCount === 0`) or `waitMinutes` have passed.
 */
export function secondsUntilGuardCanDecide(
  input: { status: WalkInStatusValue; askedAt: Date; noticeCount: number },
  now = new Date(),
  waitMinutes = DEFAULT_WALK_IN_GUARD_WAIT_MINUTES,
): number {
  if (input.status !== 'PENDING') return 0;
  if (input.noticeCount === 0) return 0;
  const elapsed = now.getTime() - input.askedAt.getTime();
  const remaining = waitMinutes * 60 * 1000 - elapsed;
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

export function canGuardDecide(
  input: { status: WalkInStatusValue; askedAt: Date; noticeCount: number },
  now = new Date(),
  waitMinutes = DEFAULT_WALK_IN_GUARD_WAIT_MINUTES,
): boolean {
  if (input.status !== 'PENDING') return false;
  return secondsUntilGuardCanDecide(input, now, waitMinutes) === 0;
}

export type WalkInDecisionChannel = 'PORTAL' | 'SMS_LINK' | 'GUARD' | null;

export function walkInDecisionChannel(input: {
  status: WalkInStatusValue;
  decidedByTenantId: string | null;
  decidedByUserId: string | null;
}): WalkInDecisionChannel {
  if (input.status === 'PENDING') return null;
  if (input.status === 'GUARD_ADMITTED' || input.status === 'GUARD_REFUSED') return 'GUARD';
  if (input.decidedByTenantId && input.decidedByUserId) return 'PORTAL';
  if (input.decidedByTenantId) return 'SMS_LINK';
  return null;
}

/** Human-readable status + decider label for gate screen, answer page, and staff log. */
export function walkInStatusLabel(input: {
  status: WalkInStatusValue;
  askedAt: Date;
  decidedByFirstName?: string | null;
  now?: Date;
}): string {
  const who = input.decidedByFirstName?.trim();
  switch (input.status) {
    case 'PENDING':
      return isWalkInClosed(input.status, input.askedAt, input.now)
        ? 'Closed (no answer)'
        : 'Waiting for resident';
    case 'APPROVED':
      return who ? `Approved by ${who}` : 'Approved by resident';
    case 'REJECTED':
      return who ? `Turned away by ${who}` : 'Turned away by resident';
    case 'GUARD_ADMITTED':
      return 'Let in by guard';
    case 'GUARD_REFUSED':
      return 'Turned away by guard';
  }
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * Builds the resident walk-in SMS, staying within 160 characters for common lengths and never
 * printing `undefined`.
 */
export function walkInSmsText(input: {
  organizationName: string;
  visitorName: string;
  propertyName: string;
  unitNumber: string;
  link: string;
}): string {
  const org = clip(input.organizationName || 'KodiHQ', 24);
  const visitor = clip(input.visitorName || 'Visitor', 24);
  const unit = clip(input.unitNumber || 'your unit', 12);
  const propRaw = (input.propertyName || 'Property').replace(/\s+/g, ' ').trim();

  const build = (prop: string) =>
    `${org}: ${visitor} is at the gate of ${prop} for Unit ${unit}. Let them in? ${input.link}`;

  const full = build(propRaw);
  if (full.length <= 160) return full;

  const overhead = full.length - propRaw.length;
  const maxProp = Math.max(10, 160 - overhead);
  return build(clip(propRaw, maxProp));
}

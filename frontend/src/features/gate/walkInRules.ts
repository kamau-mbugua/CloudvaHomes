import { todayInNairobi } from '../../lib/dates';
import type { WalkInStatus } from './types';

/** Formats remaining seconds as "M:SS" (e.g. 125 -> "2:05", 0 -> "0:00"). */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export interface WalkInCardPresentation {
  tone: 'pending' | 'approved' | 'rejected' | 'neutral';
  heading: string;
  detail: string;
}

/** Card tone and wording for a walk-in on the guard's gate screen. */
export function walkInCardState(input: {
  status: WalkInStatus;
  decidedBy: string | null;
  noticesSent: number;
  secondsUntilGuardCanDecide: number;
  entryEventId: string | null;
}): WalkInCardPresentation {
  if (input.entryEventId) {
    return {
      tone: 'neutral',
      heading: 'Already inside',
      detail: input.decidedBy ? `Approved by ${input.decidedBy}.` : 'Checked in.',
    };
  }
  switch (input.status) {
    case 'APPROVED':
      return {
        tone: 'approved',
        heading: 'Let in',
        detail: input.decidedBy
          ? `Approved by ${input.decidedBy}. Tap "Let in" to record entry.`
          : 'Approved by the resident. Tap "Let in" to record entry.',
      };
    case 'GUARD_ADMITTED':
      return {
        tone: 'approved',
        heading: 'Let in (guard decision)',
        detail: 'Tap "Let in" to record entry.',
      };
    case 'REJECTED':
      return {
        tone: 'rejected',
        heading: 'Turned away by the resident',
        detail: input.decidedBy ? `${input.decidedBy} turned this visitor away.` : 'Do not let in.',
      };
    case 'GUARD_REFUSED':
      return {
        tone: 'rejected',
        heading: 'Turned away by the guard',
        detail: 'Do not let in.',
      };
    case 'PENDING':
      if (input.noticesSent === 0) {
        return {
          tone: 'pending',
          heading: 'No resident in this unit',
          detail: 'You can decide straight away.',
        };
      }
      if (input.secondsUntilGuardCanDecide > 0) {
        return {
          tone: 'pending',
          heading: 'Waiting for resident',
          detail: `Guard can decide in ${formatCountdown(input.secondsUntilGuardCanDecide)}.`,
        };
      }
      return {
        tone: 'pending',
        heading: 'No answer after 3 minutes',
        detail: 'You can decide now: let them in or turn them away.',
      };
  }
}

/** "Approved by Jane" -> "Already approved by Jane." (lower-cases only the first letter). */
function alreadyMessage(statusLabel: string): string {
  return `Already ${statusLabel.charAt(0).toLowerCase()}${statusLabel.slice(1)}.`;
}

/** Wording shown on the public `/a/:token` answer page and resident portal. */
export function walkInAnswerWording(input: {
  status: WalkInStatus;
  closed: boolean;
  statusLabel: string;
}): { canAnswer: boolean; tone: 'open' | 'approved' | 'rejected' | 'closed'; message: string } {
  if (input.status === 'PENDING' && !input.closed) {
    return {
      canAnswer: true,
      tone: 'open',
      message: 'This visitor is waiting at the gate. Let them in?',
    };
  }
  if (input.status === 'PENDING' && input.closed) {
    return {
      canAnswer: false,
      tone: 'closed',
      message: 'This request has closed.',
    };
  }
  if (input.status === 'APPROVED' || input.status === 'GUARD_ADMITTED') {
    return {
      canAnswer: false,
      tone: 'approved',
      message: alreadyMessage(input.statusLabel),
    };
  }
  return {
    canAnswer: false,
    tone: 'rejected',
    message: alreadyMessage(input.statusLabel),
  };
}

/**
 * Whether a resident's walk-in belongs under "At the gate now": still answerable, or asked on
 * `today` (a Nairobi YYYY-MM-DD). Older walk-ins drop off the list.
 */
export function isAtGateNow(
  walkIn: { canAnswer: boolean; askedAt: string },
  today: string,
): boolean {
  return walkIn.canAnswer || todayInNairobi(new Date(walkIn.askedAt)) === today;
}

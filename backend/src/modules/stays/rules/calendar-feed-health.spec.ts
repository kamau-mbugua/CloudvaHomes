import { describe, expect, it } from 'vitest';
import {
  FEED_ALERT_AFTER_MS,
  FEED_PAUSE_AFTER_MS,
  feedHealthStep,
  isFeedFailingForAlert,
} from './calendar-feed-health.js';

describe('calendar-feed-health rules', () => {
  const now = new Date('2026-12-14T12:00:00.000Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('1. feedHealthStep covers under 6h, exact 6h, already alerted, exact 7d, already paused, and null failingSince', () => {
    // Nothing with no failingSince.
    expect(
      feedHealthStep({ failingSince: null, failureAlertedAt: null, pausedAt: null, now }),
    ).toEqual({ alert: false, pause: false });
    expect(isFeedFailingForAlert(null, now)).toBe(false);

    // Neither under 6 hours.
    expect(
      feedHealthStep({
        failingSince: ago(FEED_ALERT_AFTER_MS - 1),
        failureAlertedAt: null,
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: false, pause: false });
    expect(isFeedFailingForAlert(ago(FEED_ALERT_AFTER_MS - 1), now)).toBe(false);

    // Alert at exactly 6 hours.
    expect(
      feedHealthStep({
        failingSince: ago(FEED_ALERT_AFTER_MS),
        failureAlertedAt: null,
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: true, pause: false });
    expect(isFeedFailingForAlert(ago(FEED_ALERT_AFTER_MS), now)).toBe(true);

    // Not alerted again once failureAlertedAt is set.
    expect(
      feedHealthStep({
        failingSince: ago(FEED_ALERT_AFTER_MS + 60_000),
        failureAlertedAt: ago(30_000),
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: false, pause: false });

    // Pause at exactly 7 days (and not before).
    expect(
      feedHealthStep({
        failingSince: ago(FEED_PAUSE_AFTER_MS - 1),
        failureAlertedAt: ago(FEED_PAUSE_AFTER_MS - FEED_ALERT_AFTER_MS),
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: false, pause: false });

    expect(
      feedHealthStep({
        failingSince: ago(FEED_PAUSE_AFTER_MS),
        failureAlertedAt: ago(FEED_PAUSE_AFTER_MS - FEED_ALERT_AFTER_MS),
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: false, pause: true });

    // Both alert and pause if neither has happened by 7 days.
    expect(
      feedHealthStep({
        failingSince: ago(FEED_PAUSE_AFTER_MS),
        failureAlertedAt: null,
        pausedAt: null,
        now,
      }),
    ).toEqual({ alert: true, pause: true });

    // Not paused again once pausedAt is set.
    expect(
      feedHealthStep({
        failingSince: ago(FEED_PAUSE_AFTER_MS + 60_000),
        failureAlertedAt: ago(FEED_PAUSE_AFTER_MS),
        pausedAt: ago(30_000),
        now,
      }),
    ).toEqual({ alert: false, pause: false });
  });
});

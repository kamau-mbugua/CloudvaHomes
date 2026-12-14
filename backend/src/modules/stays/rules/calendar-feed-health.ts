export const FEED_ALERT_AFTER_MS = 6 * 60 * 60 * 1000;
export const FEED_PAUSE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** True when a feed has been failing continuously for at least 6 hours. */
export function isFeedFailingForAlert(failingSince: Date | null, now: Date): boolean {
  if (!failingSince) return false;
  return now.getTime() - failingSince.getTime() >= FEED_ALERT_AFTER_MS;
}

/**
 * Decides after a failed sync whether to:
 * - `alert`: send the one-time 6-hour failure notice (failing >= 6h and not yet alerted);
 * - `pause`: stop the background job from checking this feed (failing >= 7d and not yet paused).
 */
export function feedHealthStep(input: {
  failingSince: Date | null;
  failureAlertedAt: Date | null;
  pausedAt: Date | null;
  now: Date;
}): { alert: boolean; pause: boolean } {
  if (!input.failingSince) return { alert: false, pause: false };
  const elapsedMs = input.now.getTime() - input.failingSince.getTime();
  return {
    alert: elapsedMs >= FEED_ALERT_AFTER_MS && input.failureAlertedAt === null,
    pause: elapsedMs >= FEED_PAUSE_AFTER_MS && input.pausedAt === null,
  };
}

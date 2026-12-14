import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import {
  assertCalendarUrl,
  CALENDAR_FETCH_TRANSPORT,
  type CalendarFetchTransport,
} from '../../../common/http/safe-fetch.js';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service.js';
import {
  type CalendarChannel,
  type CalendarFeed,
  type Prisma,
} from '../../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { nextCode } from '../../portfolio/codes.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { nairobiToday } from '../bookings/booking-view.js';
import { isOverlapConstraintError } from '../bookings/bookings.service.js';
import { assertHostOrg } from '../host-org.js';
import {
  CONFLICT_STAY_STATUSES,
  conflictStep,
  formatConflictRange,
  formatConflictSms,
  isEchoConflict,
} from '../rules/calendar-conflicts.js';
import { feedHealthStep } from '../rules/calendar-feed-health.js';
import {
  CALENDAR_CHANNEL_LABELS,
  formatExternalHostNote,
  parseIcsEvents,
  type ParsedIcsEvent,
} from '../rules/ical.js';
import { BLOCKING } from '../rules/status.js';
import type { CreateCalendarFeedDto, UpdateCalendarFeedDto } from './calendar-feeds.dto.js';

export const MAX_FEEDS_PER_LISTING = 5;
const SYNC_INTERVAL_MS = 15 * 60_000;
const JOB_BATCH_LIMIT = 50;
const APPLY_TX_TIMEOUT_MS = 60_000;

export interface CalendarFeedView {
  id: string;
  listingId: string;
  channel: CalendarChannel;
  label: string | null;
  urlHost: string;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  failingSince: string | null;
  pausedAt: string | null;
  eventCount: number;
  skippedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarSyncOutcome {
  ok: boolean;
  notModified: boolean;
  eventCount: number;
  skippedCount: number;
  error: string | null;
}

interface PendingConflictAlert {
  orgId: string;
  propertyId: string;
  listingTitle: string;
  channel: CalendarChannel;
  eventCheckIn: string;
  eventCheckOut: string;
  stayId: string;
  stayCode: string;
  stayCheckIn: string;
  stayCheckOut: string;
  guestName: string | null;
}

function feedUrlAad(orgId: string, listingId: string): string {
  return `calendar_feed:${orgId}:${listingId}`;
}

function clampError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.length > 500 ? raw.slice(0, 500) : raw;
}

function toView(f: CalendarFeed): CalendarFeedView {
  return {
    id: f.id,
    listingId: f.listingId,
    channel: f.channel,
    label: f.label,
    urlHost: f.urlHost,
    lastSyncAt: f.lastSyncAt ? f.lastSyncAt.toISOString() : null,
    lastAttemptAt: f.lastAttemptAt ? f.lastAttemptAt.toISOString() : null,
    lastError: f.lastError,
    failingSince: f.failingSince ? f.failingSince.toISOString() : null,
    pausedAt: f.pausedAt ? f.pausedAt.toISOString() : null,
    eventCount: f.eventCount,
    skippedCount: f.skippedCount,
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString(),
  };
}

@Injectable()
export class CalendarFeedsService {
  private readonly log = new Logger(CalendarFeedsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly notifications: NotificationsService,
    @Inject(CALENDAR_FETCH_TRANSPORT) private readonly transport: CalendarFetchTransport,
  ) {}

  private normalizeLabel(raw: string | null | undefined): string | null {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    if (trimmed.length > 60) {
      throw AppError.fieldInvalid('label', 'Label must be 60 characters or fewer');
    }
    return trimmed;
  }

  private async assertListingInScope(listingId: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    const listing = await this.db.listing.findFirst({
      where: { id: listingId, property: propertyScope() },
      select: { id: true, unitId: true, propertyId: true },
    });
    if (!listing) throw AppError.notFound('Listing');
    return { orgId, listing };
  }

  private async assertFeedInScope(feedId: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);
    const feed = await this.db.calendarFeed.findFirst({
      where: { id: feedId, listing: { property: propertyScope() } },
    });
    if (!feed) throw AppError.notFound('Calendar feed');
    return { orgId, feed };
  }

  private hasDuplicateUrl(
    orgId: string,
    listingId: string,
    existingFeeds: Array<{ id: string; urlEnc: Uint8Array }>,
    normalizedUrl: string,
    excludeFeedId?: string,
  ): boolean {
    const aad = feedUrlAad(orgId, listingId);
    for (const f of existingFeeds) {
      if (excludeFeedId && f.id === excludeFeedId) continue;
      try {
        const plain = this.cipher.decrypt(Buffer.from(f.urlEnc), aad);
        if (plain === normalizedUrl) return true;
      } catch {
        // Ignore undecryptable legacy rows if any.
      }
    }
    return false;
  }

  /** GET /host/listings/:id/calendar-feeds (listings:view). Never returns the link. */
  async listForListing(listingId: string): Promise<CalendarFeedView[]> {
    await this.assertListingInScope(listingId);
    const rows = await this.db.calendarFeed.findMany({
      where: { listingId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toView);
  }

  /** POST /host/listings/:id/calendar-feeds (listings:update). Saves, then syncs once. */
  async create(
    listingId: string,
    dto: CreateCalendarFeedDto,
  ): Promise<{ feed: CalendarFeedView; sync: CalendarSyncOutcome }> {
    const { orgId } = await this.assertListingInScope(listingId);
    const parsed = assertCalendarUrl(dto.url);
    const normalizedUrl = parsed.toString();
    const urlHost = parsed.hostname.toLowerCase();
    const label = this.normalizeLabel(dto.label);

    const existing = await this.db.calendarFeed.findMany({
      where: { listingId },
      select: { id: true, urlEnc: true },
    });
    if (existing.length >= MAX_FEEDS_PER_LISTING) {
      throw AppError.conflict(
        `A listing can have at most ${MAX_FEEDS_PER_LISTING} external calendars.`,
        'TOO_MANY_FEEDS',
      );
    }
    if (this.hasDuplicateUrl(orgId, listingId, existing, normalizedUrl)) {
      throw AppError.conflict(
        'This calendar link is already added to this listing.',
        'FEED_EXISTS',
      );
    }

    const urlEnc = this.cipher.encrypt(normalizedUrl, feedUrlAad(orgId, listingId));
    const now = new Date();
    const created = await this.db.$transaction(async (tx) => {
      const row = await tx.calendarFeed.create({
        data: {
          orgId,
          listingId,
          channel: dto.channel,
          label,
          urlEnc,
          urlHost,
          nextSyncAt: now,
        },
      });
      await this.audit.record(
        {
          action: 'calendar_feed.create',
          entity: 'calendar_feed',
          entityId: row.id,
          after: { listingId, channel: row.channel, label: row.label, urlHost: row.urlHost },
        },
        tx,
      );
      return row;
    });

    // Immediate first sync; a failed sync still leaves the feed saved with lastError set.
    const { feed, sync } = await this.syncFeedById(created.id, now);
    return { feed: toView(feed), sync };
  }

  /** PATCH /host/calendar-feeds/:id (listings:update). New link clears etag and syncs at once. */
  async update(
    feedId: string,
    dto: UpdateCalendarFeedDto,
  ): Promise<{ feed: CalendarFeedView; sync?: CalendarSyncOutcome }> {
    const { orgId, feed: before } = await this.assertFeedInScope(feedId);
    const nextChannel = dto.channel ?? before.channel;
    const nextLabel = dto.label !== undefined ? this.normalizeLabel(dto.label) : before.label;

    let nextUrlEnc: Uint8Array<ArrayBuffer> | undefined;
    let nextUrlHost = before.urlHost;
    let urlChanged = false;

    if (dto.url !== undefined) {
      const parsed = assertCalendarUrl(dto.url);
      const normalizedUrl = parsed.toString();
      const siblings = await this.db.calendarFeed.findMany({
        where: { listingId: before.listingId },
        select: { id: true, urlEnc: true },
      });
      if (this.hasDuplicateUrl(orgId, before.listingId, siblings, normalizedUrl, before.id)) {
        throw AppError.conflict(
          'This calendar link is already added to this listing.',
          'FEED_EXISTS',
        );
      }
      nextUrlEnc = this.cipher.encrypt(normalizedUrl, feedUrlAad(orgId, before.listingId));
      nextUrlHost = parsed.hostname.toLowerCase();
      urlChanged = true;
    }

    const now = new Date();
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.calendarFeed.update({
        where: { id: before.id },
        data: {
          channel: nextChannel,
          label: nextLabel,
          pausedAt: null,
          failingSince: null,
          failureAlertedAt: null,
          nextSyncAt: now,
          ...(urlChanged
            ? {
                urlEnc: nextUrlEnc,
                urlHost: nextUrlHost,
                etag: null,
              }
            : {}),
        },
      });
      await this.audit.record(
        {
          action: 'calendar_feed.update',
          entity: 'calendar_feed',
          entityId: row.id,
          before: { channel: before.channel, label: before.label, urlHost: before.urlHost },
          after: {
            channel: row.channel,
            label: row.label,
            urlHost: row.urlHost,
            ...(urlChanged ? { urlChanged: true } : {}),
          },
        },
        tx,
      );
      return row;
    });

    if (urlChanged) {
      const { feed, sync } = await this.syncFeedById(updated.id);
      return { feed: toView(feed), sync };
    }
    return { feed: toView(updated) };
  }

  /** DELETE /host/calendar-feeds/:id (listings:update). Cancels blocks and deletes feed/events. */
  async remove(feedId: string): Promise<void> {
    const { feed } = await this.assertFeedInScope(feedId);
    const now = new Date();
    const channelLabel = CALENDAR_CHANNEL_LABELS[feed.channel];

    await this.db.$transaction(async (tx) => {
      const events = await tx.externalEvent.findMany({
        where: { feedId: feed.id, bookingId: { not: null } },
        select: { bookingId: true },
      });
      const bookingIds = events
        .map((e) => e.bookingId)
        .filter((id): id is string => typeof id === 'string');

      if (bookingIds.length > 0) {
        // Blocks already over stay, as when an event leaves the feed, so past occupancy holds.
        await tx.booking.updateMany({
          where: {
            id: { in: bookingIds },
            kind: 'EXTERNAL',
            status: { in: [...BLOCKING] },
            checkOut: { gt: parseDateOnly(nairobiToday(now)) },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            cancelledBy: 'SYSTEM',
            cancelReason: `Removed from the ${channelLabel} calendar`,
          },
        });
      }

      await tx.calendarFeed.delete({ where: { id: feed.id } });

      await this.audit.record(
        {
          action: 'calendar_feed.delete',
          entity: 'calendar_feed',
          entityId: feed.id,
          before: {
            listingId: feed.listingId,
            channel: feed.channel,
            label: feed.label,
            urlHost: feed.urlHost,
          },
        },
        tx,
      );
    });
  }

  /** POST /host/calendar-feeds/:id/sync (listings:update). Rate-limited 1/min per feed. */
  async syncNow(feedId: string): Promise<{ feed: CalendarFeedView; sync: CalendarSyncOutcome }> {
    const { feed } = await this.assertFeedInScope(feedId);
    await this.rateLimit.hit({
      key: `calendar-sync:feed:${feed.id}`,
      limit: 1,
      windowSeconds: 60,
    });

    const { feed: after, sync } = await this.syncFeedById(feed.id);
    await this.audit.record({
      action: 'calendar_feed.sync',
      entity: 'calendar_feed',
      entityId: after.id,
      after: {
        channel: after.channel,
        urlHost: after.urlHost,
        ok: sync.ok,
        notModified: sync.notModified,
        eventCount: sync.eventCount,
        skippedCount: sync.skippedCount,
      },
    });
    return { feed: toView(after), sync };
  }

  /** POST /host/calendar-conflicts/:id/dismiss (bookings:update). */
  async dismissConflict(eventId: string): Promise<{ ok: true }> {
    const { orgId, userId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const event = await this.db.externalEvent.findFirst({
      where: { id: eventId, feed: { listing: { property: propertyScope() } } },
      include: { feed: { select: { channel: true } } },
    });
    if (!event) {
      throw AppError.notFound('Calendar conflict');
    }
    if (!event.conflictBookingId || event.conflictDismissedAt) {
      throw AppError.conflict('This event has no open double-booking conflict.', 'NO_CONFLICT');
    }

    const now = new Date();
    await this.db.$transaction(async (tx) => {
      await tx.externalEvent.update({
        where: { id: event.id },
        data: {
          conflictDismissedAt: now,
          conflictDismissedById: userId,
        },
      });
      await this.audit.record(
        {
          action: 'calendar_conflict.dismiss',
          entity: 'booking',
          entityId: event.conflictBookingId!,
          after: {
            eventId: event.id,
            channel: event.feed.channel,
            checkIn: formatDateOnly(event.checkIn),
            checkOut: formatDateOnly(event.checkOut),
          },
        },
        tx,
      );
    });

    return { ok: true };
  }

  /**
   * Every 5 min (`POST /internal/jobs/calendar-sync`): takes up to 50 due feeds (`nextSyncAt <= now`),
   * oldest first, claims each atomically with `updateMany`, and syncs one at a time.
   */
  async syncDue(now: Date = new Date()): Promise<{ synced: number; failed: number }> {
    const due = await withoutOrgScope(() =>
      this.db.calendarFeed.findMany({
        where: { nextSyncAt: { lte: now }, pausedAt: null },
        orderBy: [{ nextSyncAt: 'asc' }, { id: 'asc' }],
        take: JOB_BATCH_LIMIT,
        select: { id: true, orgId: true, nextSyncAt: true },
      }),
    );

    let synced = 0;
    let failed = 0;
    const nextClaimAt = new Date(now.getTime() + SYNC_INTERVAL_MS);

    for (const row of due) {
      await runWithContext(emptyContext({ orgId: row.orgId }), async () => {
        const claimed = await this.db.calendarFeed.updateMany({
          where: { id: row.id, nextSyncAt: row.nextSyncAt, pausedAt: null },
          data: { nextSyncAt: nextClaimAt },
        });
        if (claimed.count === 0) return;

        try {
          const { sync } = await this.syncFeedById(row.id, now);
          if (sync.ok) synced++;
          else failed++;
        } catch (err) {
          this.log.warn({ err, feedId: row.id, orgId: row.orgId }, 'Calendar feed sync failed');
          failed++;
        }
      });
    }

    return { synced, failed };
  }

  /**
   * Fetches a feed OUTSIDE the DB transaction (plan review change 1), then locks the feed row
   * (`SELECT ... FOR UPDATE`) inside an interactive transaction with a 60s timeout (plan review
   * change 2) and applies additions, date moves, and removals using savepoints (plan review
   * change 3) while preserving past blocks (plan review change 4).
   */
  async syncFeedById(
    feedId: string,
    now: Date = new Date(),
  ): Promise<{ feed: CalendarFeed; sync: CalendarSyncOutcome }> {
    const snapshot = await this.db.calendarFeed.findUnique({
      where: { id: feedId },
      include: { listing: { select: { id: true, unitId: true, propertyId: true } } },
    });
    if (!snapshot) {
      throw AppError.notFound('Calendar feed');
    }

    const today = nairobiToday(now);
    const nextSyncAt = new Date(now.getTime() + SYNC_INTERVAL_MS);

    // 1. Decrypt URL and fetch outside any DB transaction.
    let plainUrl: string;
    try {
      plainUrl = this.cipher.decrypt(
        Buffer.from(snapshot.urlEnc),
        feedUrlAad(snapshot.orgId, snapshot.listingId),
      );
    } catch {
      return this.recordFailure(snapshot.id, now, nextSyncAt, 'Could not read saved calendar link');
    }

    // An event still waiting for its dates is retried on every sync, so while one waits ask for
    // the whole calendar: a 304 would skip the retry.
    const waiting = await this.db.externalEvent.count({
      where: { feedId: snapshot.id, bookingId: null },
    });
    const fetched = await this.transport.fetch({
      url: plainUrl,
      etag: waiting > 0 ? null : snapshot.etag,
    });

    if (!fetched.ok) {
      return this.recordFailure(
        snapshot.id,
        now,
        nextSyncAt,
        fetched.error ?? 'Failed to fetch calendar link',
      );
    }

    if (fetched.notModified) {
      const updated = await this.db.calendarFeed.update({
        where: { id: snapshot.id },
        data: {
          lastSyncAt: now,
          lastAttemptAt: now,
          lastError: null,
          failingSince: null,
          failureAlertedAt: null,
          pausedAt: null,
          etag: fetched.etag ?? snapshot.etag,
          nextSyncAt,
        },
      });
      return {
        feed: updated,
        sync: {
          ok: true,
          notModified: true,
          eventCount: updated.eventCount,
          skippedCount: updated.skippedCount,
          error: null,
        },
      };
    }

    // 2. Parse outside the DB transaction so malformed feeds never acquire locks.
    let parsed: { events: ParsedIcsEvent[]; skipped: number };
    try {
      parsed = parseIcsEvents(fetched.body ?? '', today);
    } catch (err) {
      return this.recordFailure(snapshot.id, now, nextSyncAt, clampError(err));
    }

    // 3. Apply inside one locked transaction with 60s timeout (plan review changes 1, 2, 3, 4).
    const pendingAlerts: PendingConflictAlert[] = [];
    const updatedFeed = await this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM calendar_feeds WHERE id = ${snapshot.id}::uuid FOR UPDATE`;

        const feed = await tx.calendarFeed.findUnique({
          where: { id: snapshot.id },
          include: {
            listing: { select: { id: true, unitId: true, propertyId: true, title: true } },
          },
        });
        if (!feed) {
          throw AppError.notFound('Calendar feed');
        }

        const existingEvents = await tx.externalEvent.findMany({
          where: { feedId: feed.id },
          include: {
            booking: {
              select: { id: true, status: true, checkIn: true, checkOut: true, hostNote: true },
            },
          },
        });

        const incomingByUid = new Map(parsed.events.map((e) => [e.uid, e]));
        const existingByUid = new Map(existingEvents.map((e) => [e.uid, e]));
        const channelLabel = CALENDAR_CHANNEL_LABELS[feed.channel];

        // 3a. Gone UIDs first so freed dates are available for moved/new events.
        for (const ev of existingEvents) {
          if (incomingByUid.has(ev.uid)) continue;
          const evCheckOut = formatDateOnly(ev.checkOut);
          // Plan review change 4: only cancel blocks with nights still to come (checkOut > today).
          if (
            ev.booking &&
            evCheckOut > today &&
            (BLOCKING as readonly string[]).includes(ev.booking.status)
          ) {
            await tx.booking.update({
              where: { id: ev.booking.id },
              data: {
                status: 'CANCELLED',
                cancelledAt: now,
                cancelledBy: 'SYSTEM',
                cancelReason: `Removed from the ${channelLabel} calendar`,
              },
            });
          }
          await tx.externalEvent.delete({ where: { id: ev.id } });
        }

        // 3b. Known UIDs: update dates/summary or retry creating a missing block.
        for (const incoming of parsed.events) {
          const ev = existingByUid.get(incoming.uid);
          if (!ev) continue;

          const nextCheckIn = parseDateOnly(incoming.checkIn);
          const nextCheckOut = parseDateOnly(incoming.checkOut);
          const prevCheckIn = formatDateOnly(ev.checkIn);
          const prevCheckOut = formatDateOnly(ev.checkOut);
          const datesChanged =
            prevCheckIn !== incoming.checkIn || prevCheckOut !== incoming.checkOut;
          const nextNote = formatExternalHostNote(feed.channel, incoming.summary);
          const hasActiveBlock = Boolean(
            ev.booking && (BLOCKING as readonly string[]).includes(ev.booking.status),
          );

          let nextBookingId = hasActiveBlock ? ev.booking!.id : null;

          if (hasActiveBlock && datesChanged) {
            const moved = await this.tryWriteBlock(tx, () =>
              tx.booking.update({
                where: { id: ev.booking!.id },
                data: {
                  checkIn: nextCheckIn,
                  checkOut: nextCheckOut,
                  hostNote: nextNote,
                },
                select: { id: true },
              }),
            );
            if (!moved) {
              // New dates overlap: cancel the old block and keep the event without a block.
              await tx.booking.update({
                where: { id: ev.booking!.id },
                data: {
                  status: 'CANCELLED',
                  cancelledAt: now,
                  cancelledBy: 'SYSTEM',
                  cancelReason: `Moved on the ${channelLabel} calendar`,
                },
              });
              nextBookingId = null;
            }
          } else if (hasActiveBlock && ev.booking!.hostNote !== nextNote) {
            await tx.booking.update({
              where: { id: ev.booking!.id },
              data: { hostNote: nextNote },
            });
          } else if (!hasActiveBlock) {
            const createdBlock = await this.tryCreateExternalBlock(tx, {
              orgId: feed.orgId,
              unitId: feed.listing.unitId,
              propertyId: feed.listing.propertyId,
              listingId: feed.listing.id,
              checkIn: nextCheckIn,
              checkOut: nextCheckOut,
              hostNote: nextNote,
            });
            nextBookingId = createdBlock?.id ?? null;
          }

          let nextConflictBookingId: string | null = null;
          let nextConflictSince: Date | null = null;
          let nextConflictDismissedAt: Date | null = null;
          let nextConflictDismissedById: string | null = null;

          if (nextBookingId === null) {
            const stay = await this.findConflictingStay(
              tx,
              feed.listing.unitId,
              nextCheckIn,
              nextCheckOut,
            );
            const step = conflictStep({
              previousBookingId: ev.conflictBookingId,
              datesChanged,
              foundBookingId: stay?.id ?? null,
            });
            if (step === 'keep') {
              nextConflictBookingId = ev.conflictBookingId;
              nextConflictSince = ev.conflictSince;
              nextConflictDismissedAt = ev.conflictDismissedAt;
              nextConflictDismissedById = ev.conflictDismissedById;
            } else if (step === 'flag' && stay) {
              nextConflictBookingId = stay.id;
              nextConflictSince = now;
              nextConflictDismissedAt = null;
              nextConflictDismissedById = null;
              pendingAlerts.push({
                orgId: feed.orgId,
                propertyId: feed.listing.propertyId,
                listingTitle: feed.listing.title,
                channel: feed.channel,
                eventCheckIn: incoming.checkIn,
                eventCheckOut: incoming.checkOut,
                stayId: stay.id,
                stayCode: stay.code,
                stayCheckIn: formatDateOnly(stay.checkIn),
                stayCheckOut: formatDateOnly(stay.checkOut),
                guestName: stay.guest?.name ?? null,
              });
            }
          }

          const conflictChanged =
            ev.conflictBookingId !== nextConflictBookingId ||
            (ev.conflictSince?.getTime() ?? null) !== (nextConflictSince?.getTime() ?? null) ||
            (ev.conflictDismissedAt?.getTime() ?? null) !==
              (nextConflictDismissedAt?.getTime() ?? null) ||
            ev.conflictDismissedById !== nextConflictDismissedById;

          if (
            datesChanged ||
            ev.summary !== incoming.summary ||
            ev.bookingId !== nextBookingId ||
            conflictChanged
          ) {
            await tx.externalEvent.update({
              where: { id: ev.id },
              data: {
                checkIn: nextCheckIn,
                checkOut: nextCheckOut,
                summary: incoming.summary,
                bookingId: nextBookingId,
                conflictBookingId: nextConflictBookingId,
                conflictSince: nextConflictSince,
                conflictDismissedAt: nextConflictDismissedAt,
                conflictDismissedById: nextConflictDismissedById,
              },
            });
          }
        }

        // 3c. New UIDs: try to create an EXTERNAL block (savepoint protects outer tx on overlap).
        for (const incoming of parsed.events) {
          if (existingByUid.has(incoming.uid)) continue;

          const checkIn = parseDateOnly(incoming.checkIn);
          const checkOut = parseDateOnly(incoming.checkOut);
          const hostNote = formatExternalHostNote(feed.channel, incoming.summary);

          const createdBlock = await this.tryCreateExternalBlock(tx, {
            orgId: feed.orgId,
            unitId: feed.listing.unitId,
            propertyId: feed.listing.propertyId,
            listingId: feed.listing.id,
            checkIn,
            checkOut,
            hostNote,
          });

          let conflictBookingId: string | null = null;
          let conflictSince: Date | null = null;

          if (!createdBlock) {
            const stay = await this.findConflictingStay(tx, feed.listing.unitId, checkIn, checkOut);
            if (stay) {
              conflictBookingId = stay.id;
              conflictSince = now;
              pendingAlerts.push({
                orgId: feed.orgId,
                propertyId: feed.listing.propertyId,
                listingTitle: feed.listing.title,
                channel: feed.channel,
                eventCheckIn: incoming.checkIn,
                eventCheckOut: incoming.checkOut,
                stayId: stay.id,
                stayCode: stay.code,
                stayCheckIn: formatDateOnly(stay.checkIn),
                stayCheckOut: formatDateOnly(stay.checkOut),
                guestName: stay.guest?.name ?? null,
              });
            }
          }

          await tx.externalEvent.create({
            data: {
              orgId: feed.orgId,
              feedId: feed.id,
              uid: incoming.uid,
              checkIn,
              checkOut,
              summary: incoming.summary,
              bookingId: createdBlock?.id ?? null,
              conflictBookingId,
              conflictSince,
            },
          });
        }

        return tx.calendarFeed.update({
          where: { id: feed.id },
          data: {
            lastSyncAt: now,
            lastAttemptAt: now,
            etag: fetched.etag,
            lastError: null,
            failingSince: null,
            failureAlertedAt: null,
            pausedAt: null,
            eventCount: parsed.events.length,
            skippedCount: parsed.skipped,
            nextSyncAt,
          },
        });
      },
      { timeout: APPLY_TX_TIMEOUT_MS, maxWait: APPLY_TX_TIMEOUT_MS },
    );

    if (pendingAlerts.length > 0) {
      await this.sendConflictAlerts(pendingAlerts);
    }

    return {
      feed: updatedFeed,
      sync: {
        ok: true,
        notModified: false,
        eventCount: parsed.events.length,
        skippedCount: parsed.skipped,
        error: null,
      },
    };
  }

  private async findConflictingStay(tx: Tx, unitId: string, checkIn: Date, checkOut: Date) {
    return tx.booking.findFirst({
      where: {
        unitId,
        kind: 'STAY',
        status: { in: [...CONFLICT_STAY_STATUSES] },
        checkIn: { lt: checkOut },
        checkOut: { gt: checkIn },
      },
      orderBy: [{ checkIn: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        checkIn: true,
        checkOut: true,
        guest: { select: { name: true } },
      },
    });
  }

  private async sendConflictAlerts(alerts: readonly PendingConflictAlert[]): Promise<void> {
    if (alerts.length === 0) return;
    const first = alerts[0]!;
    try {
      const [org, staffIds] = await Promise.all([
        withoutOrgScope(() =>
          this.db.organization.findUnique({
            where: { id: first.orgId },
            select: { name: true },
          }),
        ),
        this.notifications.findStaffWithPermission(first.orgId, {
          permission: 'bookings:update',
          propertyId: first.propertyId,
        }),
      ]);
      if (staffIds.length === 0) return;

      const orgName = org?.name ?? 'KodiHQ';
      const needsSms = alerts.some(
        (a) =>
          !isEchoConflict(
            { checkIn: a.eventCheckIn, checkOut: a.eventCheckOut },
            { checkIn: a.stayCheckIn, checkOut: a.stayCheckOut },
          ),
      );
      const staffPhones = needsSms
        ? (
            await withoutOrgScope(() =>
              this.db.user.findMany({
                where: { id: { in: staffIds }, phone: { not: null } },
                select: { phone: true },
              }),
            )
          )
            .map((u) => u.phone)
            .filter((p): p is string => Boolean(p))
        : [];

      for (const a of alerts) {
        const channelLabel = CALENDAR_CHANNEL_LABELS[a.channel];
        const range = formatConflictRange(a.eventCheckIn, a.eventCheckOut);
        const guestSuffix = a.guestName ? ` (${a.guestName})` : '';

        await this.notifications.notifyUsers(staffIds, {
          orgId: a.orgId,
          kind: 'CALENDAR_CONFLICT',
          title: `Possible double booking · ${a.listingTitle}`,
          body: `${channelLabel} has ${range}, overlapping ${a.stayCode}${guestSuffix}`,
          actionUrl: `/app/bookings/${a.stayId}`,
        });

        if (
          !isEchoConflict(
            { checkIn: a.eventCheckIn, checkOut: a.eventCheckOut },
            { checkIn: a.stayCheckIn, checkOut: a.stayCheckOut },
          )
        ) {
          const smsText = formatConflictSms({
            orgName,
            listingTitle: a.listingTitle,
            channel: a.channel,
            checkIn: a.eventCheckIn,
            checkOut: a.eventCheckOut,
            bookingCode: a.stayCode,
          });
          for (const phone of staffPhones) {
            try {
              await this.notifications.sendSms(
                { kind: 'org', orgId: a.orgId, type: 'calendar_conflict' },
                phone,
                smsText,
              );
            } catch (err) {
              this.log.warn(
                { err, orgId: a.orgId, stayId: a.stayId },
                'Could not send calendar_conflict SMS',
              );
            }
          }
        }
      }
    } catch (err) {
      this.log.warn({ err, orgId: first.orgId }, 'Could not send calendar conflict alerts');
    }
  }

  private async recordFailure(
    feedId: string,
    now: Date,
    nextSyncAt: Date,
    message: string,
  ): Promise<{ feed: CalendarFeed; sync: CalendarSyncOutcome }> {
    const clean = message.slice(0, 500);
    const result = await this.db.$transaction(async (tx) => {
      const cur = await tx.calendarFeed.findUniqueOrThrow({
        where: { id: feedId },
        select: {
          orgId: true,
          listingId: true,
          channel: true,
          failingSince: true,
          failureAlertedAt: true,
          pausedAt: true,
          listing: { select: { propertyId: true, title: true } },
        },
      });
      const nextFailingSince = cur.failingSince ?? now;
      const step = feedHealthStep({
        failingSince: nextFailingSince,
        failureAlertedAt: cur.failureAlertedAt,
        pausedAt: cur.pausedAt,
        now,
      });

      const updated = await tx.calendarFeed.update({
        where: { id: feedId },
        data: {
          lastAttemptAt: now,
          lastError: clean,
          failingSince: nextFailingSince,
          nextSyncAt,
          ...(step.pause ? { pausedAt: now } : {}),
        },
      });

      let claimedAlert = false;
      if (step.alert) {
        const claim = await tx.calendarFeed.updateMany({
          where: { id: feedId, failureAlertedAt: null },
          data: { failureAlertedAt: now },
        });
        claimedAlert = claim.count === 1;
      }

      return {
        feed: claimedAlert ? { ...updated, failureAlertedAt: now } : updated,
        claimedAlert,
        orgId: cur.orgId,
        listingId: cur.listingId,
        propertyId: cur.listing.propertyId,
        listingTitle: cur.listing.title,
        channel: cur.channel,
      };
    });

    if (result.claimedAlert) {
      try {
        const staffIds = await this.notifications.findStaffWithPermission(result.orgId, {
          permission: 'listings:update',
          propertyId: result.propertyId,
        });
        if (staffIds.length > 0) {
          const channelLabel = CALENDAR_CHANNEL_LABELS[result.channel];
          await this.notifications.notifyUsers(staffIds, {
            orgId: result.orgId,
            kind: 'CALENDAR_FEED_FAILING',
            title: `Calendar not syncing · ${result.listingTitle}`,
            body: `KodiHQ couldn't read the ${channelLabel} calendar for 6 hours: ${clean}. New bookings there aren't blocking dates here.`,
            actionUrl: `/app/listings/${result.listingId}`,
          });
        }
      } catch (err) {
        this.log.warn(
          { err, orgId: result.orgId, feedId },
          'Could not send CALENDAR_FEED_FAILING notice',
        );
      }
    }

    return {
      feed: result.feed,
      sync: {
        ok: false,
        notModified: false,
        eventCount: result.feed.eventCount,
        skippedCount: result.feed.skippedCount,
        error: clean,
      },
    };
  }

  private async tryCreateExternalBlock(
    tx: Tx,
    input: {
      orgId: string;
      unitId: string;
      propertyId: string;
      listingId: string;
      checkIn: Date;
      checkOut: Date;
      hostNote: string;
    },
  ): Promise<{ id: string } | null> {
    return this.tryWriteBlock(tx, async () => {
      const code = await nextCode(tx, input.orgId, 'booking', 'B', 5);
      return tx.booking.create({
        data: {
          orgId: input.orgId,
          code,
          kind: 'EXTERNAL',
          unitId: input.unitId,
          propertyId: input.propertyId,
          listingId: input.listingId,
          guestId: null,
          checkIn: input.checkIn,
          checkOut: input.checkOut,
          guests: 0,
          status: 'CONFIRMED',
          source: 'CHANNEL',
          total: 0n,
          dueNow: 0n,
          lines: [] as unknown as Prisma.InputJsonValue,
          rules: {} as unknown as Prisma.InputJsonValue,
          hostNote: input.hostNote,
          createdById: null,
        },
        select: { id: true },
      });
    });
  }

  /**
   * Wraps a single block write in a PostgreSQL savepoint (`sp_cal_block`), matching
   * `sp_booking_reconfirm` in `stay-payments.service.ts`. An overlap constraint violation
   * rolls back only this savepoint and returns `null`, leaving the rest of the sync intact.
   */
  private async tryWriteBlock<T>(tx: Tx, fn: () => Promise<T>): Promise<T | null> {
    await tx.$executeRawUnsafe('SAVEPOINT sp_cal_block');
    try {
      const res = await fn();
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_cal_block');
      return res;
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_cal_block').catch(() => undefined);
      if (isOverlapConstraintError(e)) {
        return null;
      }
      throw e;
    }
  }
}

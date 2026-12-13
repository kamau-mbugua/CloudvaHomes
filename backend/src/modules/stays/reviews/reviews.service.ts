import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  currentContext,
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { formatDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { paginated } from '../../../common/http/response.js';
import type { BookingStatus, ReviewDecision } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { nairobiToday } from '../bookings/booking-view.js';
import { assertHostOrg } from '../host-org.js';
import {
  overallRating,
  reviewFirstName,
  reviewModerationState,
  reviewWindow,
  summarizeReviews,
} from '../rules/reviews.js';
import type {
  ListReviewReportsQueryDto,
  ReplyReviewDto,
  ReportReviewDto,
  SubmitReviewDto,
} from './reviews.dto.js';

const PUBLIC_REVIEWS_LIMIT = 20;

function userFullName(
  u: { firstName: string; lastName: string } | null | undefined,
): string | null {
  if (!u) return null;
  const n = `${u.firstName} ${u.lastName}`.trim();
  return n || null;
}

@Injectable()
export class ReviewsService {
  private readonly log = new Logger(ReviewsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Guest-page review state for GET /public/bookings/:token. */
  async publicBookingReview(
    booking: {
      id: string;
      status: BookingStatus;
      checkOut: Date;
    },
    guestReviews: boolean,
    today: string = nairobiToday(),
  ) {
    if (!guestReviews) return null;

    const existing = await withoutOrgScope(() =>
      this.prisma.review.findUnique({ where: { bookingId: booking.id } }),
    );
    if (existing) {
      const moderation = reviewModerationState(existing);
      const removed = moderation === 'REMOVED';
      return {
        canReview: false as const,
        given: {
          cleanliness: existing.cleanliness,
          accuracy: existing.accuracy,
          location: existing.location,
          value: existing.value,
          overall: overallRating(existing),
          comment: existing.comment,
          guestFirstName: existing.guestFirstName,
          month: existing.stayMonth,
          hostReply: existing.hostReply,
          hostRepliedAt: existing.hostRepliedAt ? existing.hostRepliedAt.toISOString() : null,
          removed,
          removalReason: removed ? existing.decisionNote : null,
          createdAt: existing.createdAt.toISOString(),
        },
      };
    }

    const canReview = reviewWindow({
      guestReviews,
      status: booking.status,
      today,
      checkOut: formatDateOnly(booking.checkOut),
      hasReview: false,
    });
    return canReview ? { canReview: true as const } : null;
  }

  /** Guest submits a review via POST /public/bookings/:token/review. */
  async submitForBooking(
    booking: {
      id: string;
      orgId: string;
      listingId: string;
      status: BookingStatus;
      checkOut: Date;
      guest: { name: string } | null;
      listing: { title: string };
    },
    dto: SubmitReviewDto,
    today: string = nairobiToday(),
  ) {
    const trimmedComment = dto.comment?.trim() ? dto.comment.trim() : null;
    if (trimmedComment && trimmedComment.length > 2000) {
      throw AppError.fieldInvalid('comment', 'Comment must be at most 2,000 characters');
    }

    const site = await withoutOrgScope(() =>
      this.prisma.hostSite.findUnique({
        where: { orgId: booking.orgId },
        select: { guestReviews: true },
      }),
    );
    const guestReviews = Boolean(site?.guestReviews);

    const existing = await withoutOrgScope(() =>
      this.prisma.review.findUnique({
        where: { bookingId: booking.id },
        select: { id: true },
      }),
    );
    if (existing) {
      throw AppError.conflict('You have already reviewed this stay.', 'ALREADY_REVIEWED');
    }

    const checkOutIso = formatDateOnly(booking.checkOut);
    if (
      !reviewWindow({
        guestReviews,
        status: booking.status,
        today,
        checkOut: checkOutIso,
        hasReview: false,
      })
    ) {
      throw AppError.conflict('Reviews are closed for this stay.', 'REVIEW_CLOSED');
    }

    const overall = overallRating(dto);
    const firstName = reviewFirstName(booking.guest?.name);
    const stayMonth = checkOutIso.slice(0, 7);

    let created;
    try {
      created = await runWithContext(emptyContext({ orgId: booking.orgId }), () =>
        this.db.$transaction(async (tx) => {
          const row = await tx.review.create({
            data: {
              orgId: booking.orgId,
              bookingId: booking.id,
              listingId: booking.listingId,
              cleanliness: dto.cleanliness,
              accuracy: dto.accuracy,
              location: dto.location,
              value: dto.value,
              comment: trimmedComment,
              guestFirstName: firstName,
              stayMonth,
            },
          });

          await this.audit.record(
            {
              action: 'review.create',
              entity: 'booking',
              entityId: booking.id,
              after: {
                reviewId: row.id,
                overall,
                cleanliness: row.cleanliness,
                accuracy: row.accuracy,
                location: row.location,
                value: row.value,
              },
            },
            tx,
          );

          return row;
        }),
      );
    } catch (err) {
      if (violatesUnique(err, 'bookingId')) {
        throw AppError.conflict('You have already reviewed this stay.', 'ALREADY_REVIEWED');
      }
      throw err;
    }

    const body = created.comment ? created.comment.slice(0, 100) : 'No comment.';
    await runWithContext(emptyContext({ orgId: booking.orgId }), () =>
      this.notifications
        .notifyOrgStaff(booking.orgId, {
          kind: 'STAY_REVIEW',
          title: `New review: ${overall}/5 for ${booking.listing.title}`,
          body,
          actionUrl: `/app/listings/${booking.listingId}`,
        })
        .catch((err) =>
          this.log.warn(
            { err, bookingId: booking.id, reviewId: created.id },
            'Review notice failed',
          ),
        ),
    );

    return {
      id: created.id,
      cleanliness: created.cleanliness,
      accuracy: created.accuracy,
      location: created.location,
      value: created.value,
      overall,
      comment: created.comment,
      guestFirstName: created.guestFirstName,
      month: created.stayMonth,
      hostReply: created.hostReply,
      hostRepliedAt: null,
      createdAt: created.createdAt.toISOString(),
    };
  }

  /** Public listing reviews for GET /public/sites/:slug/listings/:id. Null when setting is off. */
  async publicListingReviews(orgId: string, listingId: string, guestReviews: boolean) {
    if (!guestReviews) return null;

    // Removed reviews are excluded from items, count, and averages (NULL decision is visible!).
    // Report fields are never public.
    const visibleWhere = {
      orgId,
      listingId,
      OR: [{ decision: null }, { decision: { not: 'REMOVED' as const } }],
    };

    return withoutOrgScope(async () => {
      const [allRatings, newest] = await Promise.all([
        this.prisma.review.findMany({
          where: visibleWhere,
          select: { cleanliness: true, accuracy: true, location: true, value: true },
        }),
        this.prisma.review.findMany({
          where: visibleWhere,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: PUBLIC_REVIEWS_LIMIT,
          select: {
            id: true,
            guestFirstName: true,
            stayMonth: true,
            cleanliness: true,
            accuracy: true,
            location: true,
            value: true,
            comment: true,
            hostReply: true,
            hostRepliedAt: true,
            createdAt: true,
          },
        }),
      ]);

      const summary = summarizeReviews(allRatings);
      return {
        ...summary,
        items: newest.map((r) => ({
          id: r.id,
          guestFirstName: r.guestFirstName,
          month: r.stayMonth,
          overall: overallRating(r),
          comment: r.comment,
          hostReply: r.hostReply,
          hostRepliedAt: r.hostRepliedAt ? r.hostRepliedAt.toISOString() : null,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  /** Host view of all reviews for one listing (GET /host/listings/:id/reviews). */
  async listForListing(listingId: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const listing = await this.db.listing.findFirst({
      where: { id: listingId, property: propertyScope() },
      select: { id: true },
    });
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    const rows = await this.db.review.findMany({
      where: { listingId: listing.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        booking: { select: { id: true, code: true } },
      },
    });

    // Plan review change 3: removed reviews stay in items[], but are excluded from count & averages.
    const summary = summarizeReviews(rows.filter((r) => r.decision !== 'REMOVED'));
    return {
      ...summary,
      items: rows.map((r) => ({
        id: r.id,
        bookingId: r.booking.id,
        bookingCode: r.booking.code,
        guestFirstName: r.guestFirstName,
        month: r.stayMonth,
        cleanliness: r.cleanliness,
        accuracy: r.accuracy,
        location: r.location,
        value: r.value,
        overall: overallRating(r),
        comment: r.comment,
        hostReply: r.hostReply,
        hostRepliedAt: r.hostRepliedAt ? r.hostRepliedAt.toISOString() : null,
        moderationState: reviewModerationState(r),
        reportReason: r.reportReason,
        reportNote: r.reportNote,
        reportedAt: r.reportedAt ? r.reportedAt.toISOString() : null,
        decision: r.decision,
        decisionNote: r.decisionNote,
        decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  /** Host sets or edits a reply (PUT /host/reviews/:id/reply). */
  async reply(reviewId: string, dto: ReplyReviewDto) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const trimmed = dto.text.trim();
    if (trimmed.length < 1) {
      throw AppError.fieldInvalid('text', 'Reply cannot be empty');
    }
    if (trimmed.length > 1000) {
      throw AppError.fieldInvalid('text', 'Reply must be at most 1,000 characters');
    }

    const existing = await this.db.review.findFirst({
      where: { id: reviewId, listing: { property: propertyScope() } },
      select: { id: true, hostReply: true, decision: true },
    });
    if (!existing) {
      throw AppError.notFound('Review');
    }
    if (existing.decision === 'REMOVED') {
      throw AppError.conflict('Cannot reply to a review removed by KodiHQ.', 'REVIEW_REMOVED');
    }

    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.review.update({
        where: { id: existing.id },
        data: {
          hostReply: trimmed,
          hostRepliedAt: new Date(),
        },
      });

      await this.audit.record(
        {
          action: 'review.reply',
          entity: 'review',
          entityId: row.id,
          before: { replyLength: existing.hostReply?.length ?? 0 },
          after: { replyLength: trimmed.length },
        },
        tx,
      );

      return row;
    });

    return {
      id: updated.id,
      hostReply: updated.hostReply,
      hostRepliedAt: updated.hostRepliedAt ? updated.hostRepliedAt.toISOString() : null,
    };
  }

  /** Host reports a review to KodiHQ (POST /host/reviews/:id/report). One report per review, ever. */
  async report(reviewId: string, dto: ReportReviewDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const trimmedNote = dto.note?.trim() ? dto.note.trim() : null;
    if (trimmedNote && trimmedNote.length > 500) {
      throw AppError.fieldInvalid('note', 'Note must be at most 500 characters');
    }
    if (dto.reason === 'OTHER' && !trimmedNote) {
      throw AppError.fieldInvalid('note', 'Please explain why you are reporting this review');
    }

    const existing = await this.db.review.findFirst({
      where: { id: reviewId, listing: { property: propertyScope() } },
      select: { id: true },
    });
    if (!existing) {
      throw AppError.notFound('Review');
    }

    const now = new Date();
    const result = await this.db.$transaction(async (tx) => {
      const claimed = await tx.review.updateMany({
        where: { id: existing.id, reportedAt: null },
        data: {
          reportReason: dto.reason,
          reportNote: trimmedNote,
          reportedAt: now,
          reportedById: ctx.userId,
        },
      });
      if (claimed.count === 0) {
        throw AppError.conflict('This review has already been reported.', 'ALREADY_REPORTED');
      }

      await this.audit.record(
        {
          action: 'review.report',
          entity: 'review',
          entityId: existing.id,
          after: { reason: dto.reason, noteLength: trimmedNote?.length ?? 0 },
        },
        tx,
      );

      return {
        id: existing.id,
        moderationState: 'REPORTED' as const,
        reportReason: dto.reason,
        reportNote: trimmedNote,
        reportedAt: now.toISOString(),
      };
    });

    return result;
  }

  /** Superadmin list of reported reviews (GET /platform/review-reports?status=OPEN|DECIDED). */
  async listPlatformReports(q: ListReviewReportsQueryDto) {
    const status = q.status ?? 'OPEN';
    const where =
      status === 'DECIDED'
        ? { reportedAt: { not: null }, decision: { not: null } }
        : { reportedAt: { not: null }, decision: null };
    const orderBy =
      status === 'DECIDED'
        ? [{ decidedAt: 'desc' as const }, { id: 'desc' as const }]
        : [{ reportedAt: 'asc' as const }, { id: 'asc' as const }];

    return withoutOrgScope(async () => {
      const [rows, total] = await Promise.all([
        this.prisma.review.findMany({
          where,
          orderBy,
          ...toSkipTake(q),
          include: {
            listing: { select: { id: true, title: true } },
            reportedBy: { select: { firstName: true, lastName: true } },
            decidedBy: { select: { firstName: true, lastName: true } },
          },
        }),
        this.prisma.review.count({ where }),
      ]);

      const orgIds = [...new Set(rows.map((r) => r.orgId))];
      const orgs = orgIds.length
        ? await this.prisma.organization.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true },
          })
        : [];
      const orgNames = new Map(orgs.map((o) => [o.id, o.name]));

      const items = rows.map((r) => ({
        id: r.id,
        orgId: r.orgId,
        organizationName: orgNames.get(r.orgId) ?? 'Unknown organisation',
        listing: r.listing,
        cleanliness: r.cleanliness,
        accuracy: r.accuracy,
        location: r.location,
        value: r.value,
        overall: overallRating(r),
        comment: r.comment,
        guestFirstName: r.guestFirstName,
        month: r.stayMonth,
        hostReply: r.hostReply,
        hostRepliedAt: r.hostRepliedAt ? r.hostRepliedAt.toISOString() : null,
        moderationState: reviewModerationState(r),
        reportReason: r.reportReason,
        reportNote: r.reportNote,
        reportedAt: r.reportedAt ? r.reportedAt.toISOString() : null,
        reporterName: userFullName(r.reportedBy),
        decision: r.decision,
        decisionNote: r.decisionNote,
        decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
        deciderName: userFullName(r.decidedBy),
        createdAt: r.createdAt.toISOString(),
      }));

      return paginated(items, total, q);
    });
  }

  /** Superadmin removes a reported review (POST /platform/review-reports/:id/remove). */
  async removeReportedReview(reviewId: string, rawReason: string) {
    const reason = rawReason.trim();
    if (reason.length < 3 || reason.length > 500) {
      throw AppError.fieldInvalid('reason', 'Reason must be between 3 and 500 characters');
    }
    return this.decideReportedReview(reviewId, 'REMOVED', reason);
  }

  /** Superadmin keeps a reported review (POST /platform/review-reports/:id/keep). */
  async keepReportedReview(reviewId: string, rawNote?: string | null) {
    const note = rawNote?.trim() ? rawNote.trim() : null;
    if (note && note.length > 500) {
      throw AppError.fieldInvalid('note', 'Note must be at most 500 characters');
    }
    return this.decideReportedReview(reviewId, 'KEPT', note);
  }

  private async decideReportedReview(
    reviewId: string,
    decision: ReviewDecision,
    decisionNote: string | null,
  ) {
    const userId = currentContext()?.userId ?? null;
    const now = new Date();

    // Plan review change 4: claim + audit inside withoutOrgScope() transaction, then notify in org context.
    const decided = await withoutOrgScope(async () => {
      const review = await this.prisma.review.findUnique({
        where: { id: reviewId },
        select: {
          id: true,
          orgId: true,
          listingId: true,
          reportedAt: true,
          decision: true,
          listing: { select: { title: true } },
        },
      });
      if (!review) {
        throw AppError.notFound('Review');
      }
      if (!review.reportedAt) {
        throw AppError.conflict('This review has not been reported.', 'REVIEW_NOT_REPORTED');
      }
      if (review.decision !== null) {
        throw AppError.conflict('This review has already been decided.', 'REVIEW_ALREADY_DECIDED');
      }

      await this.db.$transaction(async (tx) => {
        const claimed = await tx.review.updateMany({
          where: { id: review.id, reportedAt: { not: null }, decision: null },
          data: {
            decision,
            decisionNote,
            decidedAt: now,
            decidedById: userId,
          },
        });
        if (claimed.count === 0) {
          throw AppError.conflict(
            'This review has already been decided.',
            'REVIEW_ALREADY_DECIDED',
          );
        }

        await this.audit.record(
          {
            orgId: review.orgId,
            action: decision === 'REMOVED' ? 'platform.review.remove' : 'platform.review.keep',
            entity: 'review',
            entityId: review.id,
            after: { decision, note: decisionNote },
          },
          tx,
        );
      });

      return review;
    });

    const title =
      decision === 'REMOVED'
        ? `KodiHQ removed a review on ${decided.listing.title}`
        : `KodiHQ kept a review on ${decided.listing.title}`;
    const body = decisionNote ?? 'No note.';

    await runWithContext(emptyContext({ orgId: decided.orgId }), () =>
      this.notifications
        .notifyOrgStaff(decided.orgId, {
          kind: 'STAY_REVIEW_DECISION',
          title,
          body,
          actionUrl: `/app/listings/${decided.listingId}`,
        })
        .catch((err) =>
          this.log.warn(
            { err, reviewId: decided.id, orgId: decided.orgId, decision },
            'Review decision staff notice failed',
          ),
        ),
    );

    return {
      id: decided.id,
      decision,
      decisionNote,
      decidedAt: now.toISOString(),
    };
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { formatDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { BookingStatus } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { nairobiToday } from '../bookings/booking-view.js';
import { assertHostOrg } from '../host-org.js';
import {
  overallRating,
  reviewFirstName,
  reviewWindow,
  summarizeReviews,
} from '../rules/reviews.js';
import type { ReplyReviewDto, SubmitReviewDto } from './reviews.dto.js';

const PUBLIC_REVIEWS_LIMIT = 20;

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

    return withoutOrgScope(async () => {
      const [allRatings, newest] = await Promise.all([
        this.prisma.review.findMany({
          where: { orgId, listingId },
          select: { cleanliness: true, accuracy: true, location: true, value: true },
        }),
        this.prisma.review.findMany({
          where: { orgId, listingId },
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

    const summary = summarizeReviews(rows);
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
      select: { id: true, hostReply: true },
    });
    if (!existing) {
      throw AppError.notFound('Review');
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
}

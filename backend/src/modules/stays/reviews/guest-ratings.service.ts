import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { assertHostOrg } from '../host-org.js';
import { canRateBooking, guestRatingSummary, shouldSuggestDoNotAccept } from '../rules/reviews.js';
import type { RateGuestDto } from './reviews.dto.js';

function fullName(u: { firstName: string; lastName: string } | null | undefined): string | null {
  if (!u) return null;
  const n = `${u.firstName} ${u.lastName}`.trim();
  return n || null;
}

@Injectable()
export class GuestRatingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  private async loadEarlier(guestId: string, excludeBookingId: string) {
    // Plan review change 1: only count ratings on bookings inside the caller's propertyScope().
    const rows = await this.db.guestRating.findMany({
      where: {
        guestId,
        bookingId: { not: excludeBookingId },
        booking: { property: propertyScope() },
      },
      select: { stars: true },
    });
    return guestRatingSummary(rows.map((r) => r.stars));
  }

  private formatRating(
    row: {
      stars: number;
      note: string | null;
      updatedAt: Date;
      ratedBy: { firstName: string; lastName: string } | null;
    } | null,
  ) {
    if (!row) return null;
    const name = fullName(row.ratedBy);
    return {
      stars: row.stars,
      note: row.note,
      ratedBy: name ? { name } : null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** GET /host/bookings/:id/guest-rating (guests:view). */
  async getForBooking(bookingId: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, kind: 'STAY', property: propertyScope() },
      select: {
        id: true,
        status: true,
        guestId: true,
        guestRating: {
          select: {
            stars: true,
            note: true,
            updatedAt: true,
            ratedBy: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!booking) {
      throw AppError.notFound('Booking');
    }

    const earlier = booking.guestId ? await this.loadEarlier(booking.guestId, booking.id) : null;
    return {
      canRate: canRateBooking(booking.status),
      rating: this.formatRating(booking.guestRating),
      earlier,
    };
  }

  /** PUT /host/bookings/:id/guest-rating (guests:update). */
  async rateBooking(bookingId: string, dto: RateGuestDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const trimmedNote = dto.note?.trim() ? dto.note.trim() : null;
    if (trimmedNote && trimmedNote.length > 1000) {
      throw AppError.fieldInvalid('note', 'Note must be at most 1,000 characters');
    }

    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, kind: 'STAY', property: propertyScope() },
      select: {
        id: true,
        status: true,
        guestId: true,
        guest: { select: { id: true, doNotAccept: true } },
      },
    });
    if (!booking || !booking.guestId || !booking.guest) {
      throw AppError.notFound('Booking');
    }

    if (!canRateBooking(booking.status)) {
      throw AppError.conflict(
        'You can only rate a guest after a completed stay or a no-show.',
        'CANNOT_RATE_YET',
      );
    }

    const guestId = booking.guestId;
    const saveOnce = async (forceUpdate: boolean) =>
      this.db.$transaction(async (tx) => {
        const before = await tx.guestRating.findUnique({
          where: { bookingId: booking.id },
          select: { id: true, stars: true, note: true },
        });

        const saved =
          before || forceUpdate
            ? await tx.guestRating.update({
                where: { bookingId: booking.id },
                data: {
                  stars: dto.stars,
                  note: trimmedNote,
                  ratedById: ctx.userId,
                },
                select: {
                  stars: true,
                  note: true,
                  updatedAt: true,
                  ratedBy: { select: { firstName: true, lastName: true } },
                },
              })
            : await tx.guestRating.create({
                data: {
                  orgId: ctx.orgId,
                  bookingId: booking.id,
                  guestId,
                  stars: dto.stars,
                  note: trimmedNote,
                  ratedById: ctx.userId,
                },
                select: {
                  stars: true,
                  note: true,
                  updatedAt: true,
                  ratedBy: { select: { firstName: true, lastName: true } },
                },
              });

        await this.audit.record(
          {
            action: 'guest.rate',
            entity: 'booking',
            entityId: booking.id,
            before: before ? { stars: before.stars, noteLength: before.note?.length ?? 0 } : null,
            after: { stars: saved.stars, noteLength: saved.note?.length ?? 0 },
          },
          tx,
        );

        return saved;
      });

    // Plan review change 2: two concurrent first saves both return 200 with one row.
    let saved;
    try {
      saved = await saveOnce(false);
    } catch (err) {
      if (violatesUnique(err, 'bookingId')) {
        saved = await saveOnce(true);
      } else {
        throw err;
      }
    }

    const earlier = await this.loadEarlier(guestId, booking.id);
    return {
      canRate: true,
      rating: this.formatRating(saved),
      earlier,
      suggestDoNotAccept: shouldSuggestDoNotAccept(dto.stars, booking.guest.doNotAccept),
    };
  }
}

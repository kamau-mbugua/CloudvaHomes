import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { addDays } from '../../billing/billing-math.js';
import { REVIEW_WINDOW_DAYS, reviewWindow } from '../rules/reviews.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { smsKes } from '../../../common/money/money.js';
import { paginated } from '../../../common/http/response.js';
import { type BookingStatus, type Guest, Prisma } from '../../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { GuestRegistrationService } from './guest-registration.service.js';
import { orgContext } from '../../auth/decorators.js';
import { normalizePhone } from '../../auth/identifiers.js';
import { GuestNoticesService } from '../notices/guest-notices.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { nextCode } from '../../portfolio/codes.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import { assertHostOrg } from '../host-org.js';
import { CONFLICT_STAY_STATUSES } from '../rules/calendar-conflicts.js';
import { parseWholeShillings } from '../listings/listings.service.js';
import { shouldSendCheckInInfoNow } from '../rules/messages.js';
import {
  LISTING_PRICE_INCLUDE,
  listingPriceInput,
  quoteStay,
  type Quote,
  type QuoteLine,
} from '../rules/pricing.js';
import type { PromoPriceInput } from '../rules/promo.js';
import { isGapStay, stayProblems, stayRulesFor } from '../rules/stay-rules.js';
import { owedOn } from '../rules/balance.js';
import { WebhookOutbox } from '../../webhooks/webhook-outbox.service.js';
import { BLOCKING, canMove } from '../rules/status.js';
import {
  balanceDueOn,
  DEFAULT_RULES,
  dueNow,
  effectiveRules,
  refundFor,
  type StayRules,
} from '../rules/terms.js';
import { nairobiToday, viewBooking, type RawBookingForView } from './booking-view.js';
import type {
  CalendarQueryDto,
  CancelBookingDto,
  CreateBlockDto,
  CreateHostBookingDto,
  ListBookingsQueryDto,
  WriteOffBalanceDto,
} from './bookings.dto.js';

const HOLD_TTL_MS = 12 * 3600_000;

/** Audit actions shown as a booking's history. */
const BOOKING_ACTIVITY = [
  'booking.create',
  'booking.confirmed',
  'booking.declined',
  'booking.checked_in',
  'booking.completed',
  'booking.cancelled',
  'booking.no_show',
  'booking.balance_written_off',
  'calendar_conflict.dismiss',
] as const;

export const BOOKING_INCLUDE = {
  unit: { select: { id: true, number: true } },
  property: { select: { id: true, code: true, name: true } },
  listing: { select: { id: true, title: true } },
  guest: { select: { id: true, name: true, phone: true, email: true } },
  payments: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.BookingInclude;

export function assertStay(booking: { kind: string }): void {
  if (booking.kind !== 'STAY') {
    throw AppError.conflict(
      "This isn't a guest stay. Blocks from other calendars change on that calendar's site, and your own blocks are removed with Unblock.",
      'NOT_A_STAY',
    );
  }
}

export function isOverlapConstraintError(e: unknown): boolean {
  if (!e) return false;
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  if (msg.includes('bookings_no_overlap') || msg.includes('23P01')) {
    return true;
  }
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    const raw = JSON.stringify(e.meta ?? {});
    if (raw.includes('bookings_no_overlap') || raw.includes('23P01')) {
      return true;
    }
  }
  return false;
}

@Injectable()
export class BookingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly notices: GuestNoticesService,
    private readonly registration: GuestRegistrationService,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  /** Tells the guest the booking is confirmed, and sends check-in details now if it is soon. */
  private async notifyConfirmedAfterCommit(booking: RawBookingForView): Promise<void> {
    if (!booking.guest) return;
    await this.notices.tell('CONFIRMED', booking.id);
    await this.sendCheckInInfoIfSoon(booking.id);
  }

  /**
   * Check-in details go out on confirmation when check-in is within 2 days (else the daily job
   * sends them the morning before). For bookings confirmed by a payment or on the site. Sends at
   * most once (`infoSentAt` is claimed first).
   */
  async sendCheckInInfoIfSoon(bookingId: string): Promise<void> {
    const b = await this.db.booking.findUnique({
      where: { id: bookingId },
      select: { id: true, status: true, infoSentAt: true, checkIn: true, guestId: true },
    });
    if (!b || b.status !== 'CONFIRMED' || b.infoSentAt || !b.guestId) return;
    if (!shouldSendCheckInInfoNow(formatDateOnly(b.checkIn), nairobiToday())) return;
    const claimed = await this.db.booking.updateMany({
      where: { id: b.id, infoSentAt: null },
      data: { infoSentAt: new Date() },
    });
    if (claimed.count === 0) return;
    await this.notices.tell('CHECKIN_INFO', b.id);
  }

  private callerPermissions(): ReadonlySet<string> {
    try {
      return orgContext().permissions;
    } catch {
      return new Set<string>(['stay-payments:view', 'guests:view']);
    }
  }

  private async loadSiteRules(client: Db | Tx, orgId: string): Promise<StayRules> {
    const site = await client.hostSite.findUnique({
      where: { orgId },
      select: { rules: true },
    });
    if (!site || !site.rules || typeof site.rules !== 'object') {
      return { ...DEFAULT_RULES };
    }
    return effectiveRules(DEFAULT_RULES, site.rules as unknown as Partial<StayRules>);
  }

  /**
   * Price and availability for a stay. `orgId` defaults to the signed-in staff member's
   * organisation; the public booking site passes the host's (guests are never signed in).
   */
  async quote(
    listingId: string,
    checkIn: string,
    checkOut: string,
    guests: number,
    orgId: string = orgContext().orgId,
    promo?: PromoPriceInput,
  ): Promise<{
    quote: Quote;
    rules: StayRules;
    dueNow: bigint;
    balanceDueOn: string | null;
    available: boolean;
    problems: string[];
  }> {
    await assertHostOrg(this.db, orgId);

    const checkInDate = parseDateOnly(checkIn);
    const checkOutDate = parseDateOnly(checkOut);
    if (checkOutDate.getTime() <= checkInDate.getTime()) {
      throw AppError.fieldInvalid('checkOut', 'Check-out must be after check-in');
    }

    const listing = await this.db.listing.findFirst({
      where: { id: listingId, orgId, property: propertyScope() },
      include: LISTING_PRICE_INCLUDE,
    });
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    const siteRules = await this.loadSiteRules(this.db, orgId);
    const rules = effectiveRules(
      siteRules,
      (listing.rulesOverride as unknown as Partial<StayRules> | null) ?? null,
    );

    const q = quoteStay(checkIn, checkOut, {
      ...listingPriceInput(listing, nairobiToday(), guests),
      ...(promo ? { promo } : {}),
    });

    // Load bookings that overlap OR touch the boundaries (end on checkIn or start on checkOut)
    const touchingBookings = await this.db.booking.findMany({
      where: {
        orgId,
        unitId: listing.unitId,
        status: { in: [...BLOCKING] },
        checkIn: { lte: checkOutDate },
        checkOut: { gte: checkInDate },
      },
      select: { checkIn: true, checkOut: true },
    });

    const stayRules = stayRulesFor(checkIn, listing, listing.seasons);
    const gap = listing.fillGapNights && isGapStay(checkIn, checkOut, touchingBookings);
    const problems: string[] = stayProblems(checkIn, checkOut, stayRules, { gap }).map(
      (p) => p.message,
    );

    if (guests > listing.maxGuests) {
      problems.push(`Maximum ${listing.maxGuests} guests`);
    }

    const hasOverlap = touchingBookings.some(
      (b) => b.checkIn < checkOutDate && b.checkOut > checkInDate,
    );
    if (hasOverlap) {
      problems.push('Those dates were just taken');
    }

    const due = dueNow(rules, q.total);
    const balOn = balanceDueOn(rules, checkIn);

    return {
      quote: q,
      rules,
      dueNow: due,
      balanceDueOn: balOn,
      available: problems.length === 0,
      problems,
    };
  }

  async quoteForApi(
    listingId: string,
    checkIn: string,
    checkOut: string,
    guests: number,
    orgId: string = orgContext().orgId,
    promo?: PromoPriceInput,
  ) {
    const res = await this.quote(listingId, checkIn, checkOut, guests, orgId, promo);
    return {
      quote: {
        nights: res.quote.nights,
        lines: res.quote.lines,
        total: res.quote.total.toString(),
      },
      rules: res.rules,
      dueNow: res.dueNow.toString(),
      balanceDueOn: res.balanceDueOn,
      available: res.available,
      problems: res.problems,
    };
  }

  async upsertGuest(
    tx: Tx,
    orgId: string,
    input: { name: string; phone: string; email?: string | null },
  ): Promise<Guest> {
    const phone = normalizePhone(input.phone);
    if (!phone) {
      throw AppError.fieldInvalid('guest.phone', 'Enter a valid Kenyan phone number');
    }
    const name = input.name.trim();
    const email = input.email?.trim() ? input.email.trim().toLowerCase() : undefined;

    return tx.guest.upsert({
      where: { orgId_phone: { orgId, phone } },
      create: {
        orgId,
        name,
        phone,
        email: email ?? null,
      },
      update: {
        name,
        ...(email !== undefined ? { email } : {}),
      },
    });
  }

  async insertBooking(
    tx: Tx,
    data: Prisma.BookingUncheckedCreateInput,
  ): Promise<RawBookingForView> {
    await tx.$executeRawUnsafe('SAVEPOINT sp_booking_insert');
    try {
      const created = await tx.booking.create({
        data,
        include: BOOKING_INCLUDE,
      });
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT sp_booking_insert');
      return created;
    } catch (e) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT sp_booking_insert').catch(() => undefined);
      if (isOverlapConstraintError(e)) {
        throw AppError.conflict('Those dates were just taken', 'DATES_TAKEN');
      }
      throw e;
    }
  }

  async createByHost(dto: CreateHostBookingDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const checkInDate = parseDateOnly(dto.checkIn);
    const checkOutDate = parseDateOnly(dto.checkOut);
    if (checkOutDate.getTime() <= checkInDate.getTime()) {
      throw AppError.fieldInvalid('checkOut', 'Check-out must be after check-in');
    }

    const listing = await this.db.listing.findFirst({
      where: { id: dto.listingId, orgId: ctx.orgId, property: propertyScope() },
      include: LISTING_PRICE_INCLUDE,
    });
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    if (dto.guests > listing.maxGuests) {
      throw AppError.fieldInvalid('guests', `Maximum ${listing.maxGuests} guests`);
    }

    const siteRules = await this.loadSiteRules(this.db, ctx.orgId);
    const rules = effectiveRules(
      siteRules,
      (listing.rulesOverride as unknown as Partial<StayRules> | null) ?? null,
    );

    const q = quoteStay(
      dto.checkIn,
      dto.checkOut,
      listingPriceInput(listing, nairobiToday(), dto.guests),
    );

    const lines: QuoteLine[] = [...q.lines];
    let total = q.total;

    if (dto.total !== undefined && dto.total !== null && dto.total !== '') {
      const overrideTotal = parseWholeShillings(dto.total, 'total', { allowZero: true });
      const diff = overrideTotal - q.total;
      if (diff !== 0n) {
        lines.push({
          kind: 'ADJUSTMENT',
          label: 'Host adjustment',
          amount: diff.toString(),
        });
      }
      total = overrideTotal;
    }

    const due = dueNow(rules, total);
    const balOn = balanceDueOn(rules, dto.checkIn);

    const created = await this.db.$transaction(async (tx) => {
      const code = await nextCode(tx, ctx.orgId, 'booking', 'B', 5);
      const guest = await this.upsertGuest(tx, ctx.orgId, dto.guest);
      if (guest.doNotAccept) {
        throw AppError.conflict('This guest is marked do-not-accept', 'GUEST_BLOCKED');
      }

      const row = await this.insertBooking(tx, {
        orgId: ctx.orgId,
        code,
        kind: 'STAY',
        unitId: listing.unitId,
        propertyId: listing.propertyId,
        listingId: listing.id,
        guestId: guest.id,
        checkIn: checkInDate,
        checkOut: checkOutDate,
        guests: dto.guests,
        status: 'CONFIRMED',
        source: 'HOST',
        total,
        dueNow: due,
        balanceDueOn: balOn ? parseDateOnly(balOn) : null,
        lines: lines as unknown as Prisma.InputJsonValue,
        rules: rules as unknown as Prisma.InputJsonValue,
        hostNote: dto.note?.trim() ? dto.note.trim() : null,
        createdById: ctx.userId,
      });

      await this.audit.record(
        {
          action: 'booking.create',
          entity: 'booking',
          entityId: row.id,
          after: {
            code: row.code,
            listingId: row.listingId,
            checkIn: dto.checkIn,
            checkOut: dto.checkOut,
            status: row.status,
            total: row.total.toString(),
          },
        },
        tx,
      );
      await this.outbox?.emit(tx, {
        orgId: ctx.orgId,
        type: 'booking.confirmed',
        entityId: row.id,
      });

      return row;
    });

    await this.notifyConfirmedAfterCommit(created);
    await this.notifications.notifyOrgStaff(ctx.orgId, {
      kind: 'STAY_NEW',
      title: `New booking ${created.code}`,
      body: `${created.guest?.name ?? 'Guest'} at ${created.listing.title} (${dto.checkIn}–${dto.checkOut})`,
      actionUrl: `/app/bookings/${created.id}`,
      excludeUserId: ctx.userId,
    });

    return viewBooking(created, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async block(dto: CreateBlockDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const fromDate = parseDateOnly(dto.from);
    const toDate = parseDateOnly(dto.to);
    if (toDate.getTime() <= fromDate.getTime()) {
      throw AppError.fieldInvalid('to', 'End date must be after start date');
    }

    const listing = await this.db.listing.findFirst({
      where: { unitId: dto.unitId, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    const created = await this.db.$transaction(async (tx) => {
      const code = await nextCode(tx, ctx.orgId, 'booking', 'B', 5);
      const row = await this.insertBooking(tx, {
        orgId: ctx.orgId,
        code,
        kind: 'BLOCK',
        unitId: listing.unitId,
        propertyId: listing.propertyId,
        listingId: listing.id,
        guestId: null,
        checkIn: fromDate,
        checkOut: toDate,
        guests: 1,
        status: 'CONFIRMED',
        source: 'HOST',
        total: 0n,
        dueNow: 0n,
        lines: [] as unknown as Prisma.InputJsonValue,
        rules: DEFAULT_RULES as unknown as Prisma.InputJsonValue,
        hostNote: dto.reason?.trim() ? dto.reason.trim() : null,
        createdById: ctx.userId,
      });

      await this.audit.record(
        {
          action: 'booking.block',
          entity: 'booking',
          entityId: row.id,
          after: { unitId: dto.unitId, from: dto.from, to: dto.to, reason: dto.reason ?? null },
        },
        tx,
      );

      return row;
    });

    return viewBooking(created, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async unblock(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, kind: 'BLOCK', property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Block');
    }

    const updated = await this.move(id, 'CANCELLED', {
      userId: ctx.userId,
      actor: 'HOST',
    });
    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async move(
    id: string,
    to: BookingStatus,
    by: {
      userId: string | null;
      actor: 'HOST' | 'GUEST' | 'SYSTEM';
      extra?: Prisma.BookingUncheckedUpdateInput;
    },
    txClient?: Tx,
  ): Promise<RawBookingForView> {
    const run = async (tx: Tx) => {
      const existing = await tx.booking.findFirst({
        where: { id },
        include: BOOKING_INCLUDE,
      });
      if (!existing) {
        throw AppError.notFound('Booking');
      }
      if (!canMove(existing.status, to)) {
        throw AppError.conflict(
          `Cannot move booking from ${existing.status} to ${to}`,
          'INVALID_STATUS',
        );
      }

      const now = new Date();
      const updated = await tx.booking.update({
        where: { id: existing.id },
        data: {
          status: to,
          ...(to === 'CHECKED_IN' ? { checkedInAt: now } : {}),
          ...(to === 'COMPLETED' ? { checkedOutAt: now } : {}),
          ...(to === 'CANCELLED' ? { cancelledAt: now, cancelledBy: by.actor } : {}),
          ...by.extra,
        },
        include: BOOKING_INCLUDE,
      });

      await this.audit.record(
        {
          action: `booking.${to.toLowerCase()}`,
          entity: 'booking',
          entityId: existing.id,
          before: { status: existing.status },
          after: { status: updated.status, actor: by.actor },
        },
        tx,
      );
      if (to === 'CONFIRMED') {
        await this.outbox?.emit(tx, {
          orgId: existing.orgId,
          type: 'booking.confirmed',
          entityId: updated.id,
        });
      }

      return updated;
    };

    if (txClient) {
      return run(txClient);
    }
    return this.db.$transaction(run);
  }

  async accept(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);

    const nextStatus: BookingStatus = existing.dueNow > 0n ? 'HELD' : 'CONFIRMED';
    const holdExpiresAt = nextStatus === 'HELD' ? new Date(Date.now() + HOLD_TTL_MS) : null;

    const updated = await this.move(id, nextStatus, {
      userId: ctx.userId,
      actor: 'HOST',
      extra: { holdExpiresAt, requestExpiresAt: null },
    });

    if (nextStatus === 'HELD') {
      await this.notices.tell('PAY_NOW', updated.id, { amount: updated.dueNow });
    } else {
      await this.notifyConfirmedAfterCommit(updated);
    }

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async decline(id: string, reason?: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);

    const updated = await this.move(id, 'DECLINED', {
      userId: ctx.userId,
      actor: 'HOST',
      extra: {
        cancelReason: reason?.trim() ? reason.trim() : null,
        requestExpiresAt: null,
      },
    });

    await this.notices.tell('DECLINED', updated.id);

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async checkIn(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);
    // A guest arrives on a night of their stay: not before the check-in day, not once it is over.
    if (existing.status === 'CONFIRMED') {
      const checkIn = formatDateOnly(existing.checkIn);
      const checkOut = formatDateOnly(existing.checkOut);
      const today = nairobiToday();
      if (checkIn > today) {
        throw AppError.conflict(
          `You can check the guest in from the check-in day (${checkIn}).`,
          'TOO_EARLY',
        );
      }
      if (checkOut <= today) {
        throw AppError.conflict(
          `This stay ended on ${checkOut}. Mark it as a no-show or cancel it instead.`,
          'STAY_ENDED',
        );
      }
    }

    const updated = await this.move(id, 'CHECKED_IN', {
      userId: ctx.userId,
      actor: 'HOST',
    });

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async checkOut(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);
    // A guest leaves only once the stay is paid in full (check-in with a balance is allowed).
    if (existing.status === 'CHECKED_IN') {
      const owed = owedOn(existing);
      if (owed > 0n) {
        const amount = this.callerPermissions().has('stay-payments:view')
          ? `${smsKes(owed)} is`
          : 'A balance is';
        throw AppError.conflict(
          `${amount} still owed on this stay. Record the payment, or write off the balance, before checking the guest out.`,
          'BALANCE_DUE',
        );
      }
    }

    const updated = await this.db.$transaction((tx) =>
      this.completeStayWithCleaning(id, ctx.orgId, { userId: ctx.userId, actor: 'HOST' }, tx),
    );

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  /**
   * Moves a stay to COMPLETED and ensures its OPEN cleaning task exists.
   * Shared between host check-out and guest self check-out (Phase 22, slice 2).
   */
  async completeStayWithCleaning(
    id: string,
    orgId: string,
    by: { userId: string | null; actor: 'HOST' | 'GUEST' },
    tx: Tx,
  ): Promise<RawBookingForView> {
    const moved = await this.move(id, 'COMPLETED', by, tx);

    await tx.cleaningTask.upsert({
      where: { bookingId: moved.id },
      create: {
        orgId,
        unitId: moved.unitId,
        bookingId: moved.id,
        status: 'OPEN',
      },
      update: {},
    });

    return moved;
  }

  /**
   * Gives up on what a checked-in guest still owes (e.g. they left without paying) so the stay can
   * be checked out. Payments stay as recorded; a later payment brings the write-off back down.
   */
  async writeOff(id: string, dto: WriteOffBalanceDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw AppError.fieldInvalid('reason', 'Say why the balance is written off');
    }

    const updated = await this.db.$transaction(async (tx) => {
      const existing = await tx.booking.findFirst({
        where: { id, orgId: ctx.orgId, property: propertyScope() },
      });
      if (!existing) {
        throw AppError.notFound('Booking');
      }
      assertStay(existing);
      if (existing.status !== 'CHECKED_IN') {
        throw AppError.conflict(
          'Only a checked-in stay can have its balance written off.',
          'INVALID_STATUS',
        );
      }
      const owed = owedOn(existing);
      if (owed <= 0n) {
        throw AppError.conflict('Nothing is owed on this stay.', 'NOTHING_OWED');
      }

      const row = await tx.booking.update({
        where: { id: existing.id },
        data: {
          amountWrittenOff: { increment: owed },
          writtenOffAt: new Date(),
          writeOffReason: reason,
          writtenOffById: ctx.userId ?? null,
        },
        include: BOOKING_INCLUDE,
      });
      await this.audit.record(
        {
          action: 'booking.balance_written_off',
          entity: 'booking',
          entityId: existing.id,
          before: { owed: owed.toString() },
          after: { amountWrittenOff: row.amountWrittenOff.toString(), reason },
        },
        tx,
      );
      return row;
    });

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async noShow(id: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);
    // A guest can only fail to arrive once their stay has started.
    const checkIn = formatDateOnly(existing.checkIn);
    if (existing.status === 'CONFIRMED' && checkIn > nairobiToday()) {
      throw AppError.conflict(
        `You can mark a no-show from the check-in day (${checkIn}).`,
        'TOO_EARLY',
      );
    }

    const updated = await this.move(id, 'NO_SHOW', {
      userId: ctx.userId,
      actor: 'HOST',
    });

    return viewBooking(updated, { permissions: this.callerPermissions() }, nairobiToday());
  }

  async cancel(id: string, dto: CancelBookingDto) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const existing = await this.db.booking.findFirst({
      where: { id, orgId: ctx.orgId, property: propertyScope() },
      include: BOOKING_INCLUDE,
    });
    if (!existing) {
      throw AppError.notFound('Booking');
    }
    assertStay(existing);

    const today = nairobiToday();
    const netPaid =
      existing.amountPaid > existing.amountRefunded
        ? existing.amountPaid - existing.amountRefunded
        : 0n;
    const rules = (existing.rules as unknown as StayRules) ?? DEFAULT_RULES;
    const suggested = refundFor(rules, netPaid, formatDateOnly(existing.checkIn), today);

    if (dto.dryRun) {
      return { suggestedRefund: suggested.toString() };
    }

    const updated = await this.move(id, 'CANCELLED', {
      userId: ctx.userId,
      actor: 'HOST',
      extra: {
        cancelReason: dto.reason?.trim() ? dto.reason.trim() : null,
        holdExpiresAt: null,
        requestExpiresAt: null,
      },
    });

    const refundAmount =
      dto.refund !== undefined && dto.refund !== null && dto.refund !== ''
        ? parseWholeShillings(dto.refund, 'refund', { allowZero: true })
        : suggested;

    await this.notices.tell('CANCELLED', updated.id, { refund: refundAmount });

    await this.notifications.notifyOrgStaff(ctx.orgId, {
      kind: 'STAY_CANCELLED',
      title: `Booking ${updated.code} cancelled`,
      body: `${updated.guest?.name ?? 'Guest'} at ${updated.listing.title} was cancelled`,
      actionUrl: `/app/bookings/${updated.id}`,
      excludeUserId: ctx.userId,
    });

    return {
      ...viewBooking(updated, { permissions: this.callerPermissions() }, today),
      suggestedRefund: suggested.toString(),
    };
  }

  async get(id: string) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const row = await this.db.booking.findFirst({
      where: { id, orgId, property: propertyScope() },
      include: BOOKING_INCLUDE,
    });
    if (!row) {
      throw AppError.notFound('Booking');
    }

    const isLiveStay =
      row.kind === 'STAY' && (CONFLICT_STAY_STATUSES as readonly string[]).includes(row.status);

    const [earlierStays, audits, regRow, conflictRows] = await Promise.all([
      row.guestId
        ? this.db.booking.count({
            where: {
              orgId,
              guestId: row.guestId,
              kind: 'STAY',
              status: { in: ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'] },
              checkIn: { lt: row.checkIn },
              property: propertyScope(),
            },
          })
        : Promise.resolve(0),
      this.db.auditLog.findMany({
        where: { orgId, entity: 'booking', entityId: id, action: { in: [...BOOKING_ACTIVITY] } },
        select: { action: true, actorId: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.db.guestRegistration.findUnique({
        where: { bookingId: id },
        include: { people: { orderBy: { position: 'asc' } } },
      }),
      isLiveStay
        ? this.db.externalEvent.findMany({
            where: { conflictBookingId: id, conflictDismissedAt: null },
            select: {
              id: true,
              checkIn: true,
              checkOut: true,
              feed: { select: { channel: true } },
            },
            orderBy: [{ checkIn: 'asc' }, { id: 'asc' }],
          })
        : Promise.resolve([]),
    ]);
    const actorIds = [...new Set(audits.map((a) => a.actorId).filter((x): x is string => !!x))];
    const actors = actorIds.length
      ? await this.db.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const nameOf = new Map(actors.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));

    const perms = this.callerPermissions();
    const today = nairobiToday();
    const checkInIso = formatDateOnly(row.checkIn);
    const checkOutIso = formatDateOnly(row.checkOut);
    // Plan review change 1: registration follows viewBooking()'s showGuestContact.
    const showGuestContact =
      perms.has('guests:view') || (checkInIso <= today && today <= checkOutIso);

    return {
      ...viewBooking(row, { permissions: perms }, today),
      ...(showGuestContact
        ? {
            registration: regRow ? this.registration.formatForStaff(regRow, false) : null,
          }
        : {}),
      /** 1 for the guest's first stay with this host, 2 for the second… Null with no guest. */
      guestStayNumber: row.guestId ? earlierStays + 1 : null,
      calendarConflicts: conflictRows.map((c) => ({
        id: c.id,
        channel: c.feed.channel,
        checkIn: formatDateOnly(c.checkIn),
        checkOut: formatDateOnly(c.checkOut),
      })),
      /** Who changed the booking and when (staff actions; guests and jobs have no actor). */
      activity: audits.map((a) => ({
        action: a.action.replace(/^booking\./, ''),
        at: a.createdAt.toISOString(),
        by: a.actorId ? (nameOf.get(a.actorId) ?? null) : null,
      })),
    };
  }

  async list(query: ListBookingsQueryDto) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const search = query.q?.trim();

    const where: Prisma.BookingWhereInput = {
      orgId,
      kind: 'STAY',
      property: propertyScope(),
      ...(query.propertyId ? { propertyId: query.propertyId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.unitId ? { unitId: query.unitId } : {}),
      ...(query.from ? { checkOut: { gt: parseDateOnly(query.from) } } : {}),
      ...(query.to ? { checkIn: { lt: parseDateOnly(query.to) } } : {}),
      ...(search
        ? {
            OR: [
              { code: { contains: search, mode: 'insensitive' } },
              { guest: { name: { contains: search, mode: 'insensitive' } } },
              { guest: { phone: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.db.booking.findMany({
        where,
        include: BOOKING_INCLUDE,
        orderBy: [{ checkIn: 'desc' }, { createdAt: 'desc' }],
        ...toSkipTake(query),
      }),
      this.db.booking.count({ where }),
    ]);

    const today = nairobiToday();
    const caller = { permissions: this.callerPermissions() };
    return paginated(
      rows.map((r) => viewBooking(r, caller, today)),
      total,
      query,
    );
  }

  async calendar(query: CalendarQueryDto) {
    const { orgId } = orgContext();
    await assertHostOrg(this.db, orgId);

    const fromDate = parseDateOnly(query.from);
    const toDate = parseDateOnly(query.to);
    if (toDate.getTime() <= fromDate.getTime()) {
      throw AppError.fieldInvalid('to', 'End date must be after start date');
    }

    const listings = await this.db.listing.findMany({
      where: {
        orgId,
        property: propertyScope(),
        ...(query.propertyId ? { propertyId: query.propertyId } : {}),
      },
      include: {
        unit: { select: { id: true, number: true } },
        property: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ property: { name: 'asc' } }, { unit: { number: 'asc' } }],
    });

    const bookings = await this.db.booking.findMany({
      where: {
        orgId,
        property: propertyScope(),
        ...(query.propertyId ? { propertyId: query.propertyId } : {}),
        OR: [
          {
            status: { in: [...BLOCKING, 'COMPLETED'] },
            checkIn: { lt: toDate },
            checkOut: { gt: fromDate },
          },
          // A guest still checked in after their check-out day is still in the unit: return the
          // stay even when its booked nights are all before the range.
          { status: 'CHECKED_IN', checkIn: { lt: toDate } },
        ],
      },
      include: {
        guest: { select: { name: true } },
        externalEvent: {
          select: {
            summary: true,
            feed: { select: { channel: true, label: true } },
          },
        },
      },
      orderBy: { checkIn: 'asc' },
    });

    const canSeeMoney = this.callerPermissions().has('stay-payments:view');

    return {
      units: listings.map((l) => ({
        unitId: l.unitId,
        listingId: l.id,
        unitNumber: l.unit.number,
        title: l.title,
        property: l.property,
        ...(canSeeMoney ? { nightlyPrice: l.nightlyPrice.toString() } : {}),
      })),
      items: bookings.map((b) => ({
        ...(canSeeMoney && b.kind === 'STAY'
          ? {
              total: b.total.toString(),
              paid: (b.amountPaid - b.amountRefunded).toString(),
              owed: owedOn(b).toString(),
            }
          : {}),
        id: b.id,
        unitId: b.unitId,
        listingId: b.listingId,
        kind: b.kind,
        status: b.status,
        checkIn: formatDateOnly(b.checkIn),
        checkOut: formatDateOnly(b.checkOut),
        guestName: b.guest?.name ?? null,
        hostNote: b.hostNote,
        channel: b.externalEvent?.feed.channel ?? null,
        code: b.code,
      })),
    };
  }

  /**
   * Every 5 min: expires HELD bookings past `holdExpiresAt` and REQUESTED bookings past `requestExpiresAt`,
   * and sends the guest `EXPIRED` SMS. Idempotent.
   */
  async expireAll(now: Date = new Date()): Promise<{ held: number; requests: number }> {
    const expiredBookings = await withoutOrgScope(async () => {
      return this.db.booking.findMany({
        where: {
          OR: [
            { status: 'HELD', holdExpiresAt: { lte: now } },
            { status: 'REQUESTED', requestExpiresAt: { lte: now } },
          ],
        },
        include: BOOKING_INCLUDE,
      });
    });

    let held = 0;
    let requests = 0;

    for (const b of expiredBookings) {
      await runWithContext(emptyContext({ orgId: b.orgId }), async () => {
        const updated = await this.db.booking.updateMany({
          where: { id: b.id, status: b.status },
          data: { status: 'EXPIRED' },
        });
        if (updated.count === 0) return;

        if (b.status === 'HELD') {
          held++;
        } else {
          requests++;
        }

        await this.notices.tell('EXPIRED', b.id);
      });
    }

    return { held, requests };
  }

  /**
   * 07:00 Nairobi daily:
   * - `BALANCE_DUE` SMS on `balanceDueOn` for CONFIRMED/CHECKED_IN bookings with unpaid balance
   * - `CHECKIN_INFO` SMS for tomorrow's check-ins whose `infoSentAt` is null (then sets `infoSentAt`)
   * - staff `STAY_REQUEST_EXPIRING` for requests with < 6h left
   */
  async dailyAll(today: string = nairobiToday()): Promise<{
    balanceDue: number;
    checkInInfo: number;
    expiringRequests: number;
    reviewRequests: number;
    purgedRegistrations: { registrations: number; people: number; photos: number };
  }> {
    const todayDate = parseDateOnly(today);
    const tomorrowDate = new Date(todayDate.getTime() + 86_400_000);
    const yesterdayDate = addDays(todayDate, -1);
    const reviewFromDate = addDays(todayDate, -REVIEW_WINDOW_DAYS);
    const now = new Date();
    const sixHoursFromNow = new Date(now.getTime() + 6 * 3600_000);

    const [dueRows, tomorrowRows, expiringRows, reviewRows] = await withoutOrgScope(async () =>
      Promise.all([
        this.db.booking.findMany({
          where: {
            status: { in: ['CONFIRMED', 'CHECKED_IN'] },
            balanceDueOn: todayDate,
          },
          include: BOOKING_INCLUDE,
        }),
        this.db.booking.findMany({
          where: {
            status: 'CONFIRMED',
            checkIn: tomorrowDate,
            infoSentAt: null,
          },
          include: {
            ...BOOKING_INCLUDE,
            listing: { select: { id: true, title: true, checkInInstructions: true } },
          },
        }),
        this.db.booking.findMany({
          where: {
            status: 'REQUESTED',
            requestExpiresAt: { gt: now, lte: sixHoursFromNow },
          },
          include: BOOKING_INCLUDE,
        }),
        this.db.booking.findMany({
          where: {
            status: 'COMPLETED',
            checkOut: { gte: reviewFromDate, lte: yesterdayDate },
            reviewRequestedAt: null,
            review: { is: null },
            guest: { phone: { not: '' } },
          },
          select: {
            id: true,
            orgId: true,
            status: true,
            checkOut: true,
            guest: { select: { phone: true } },
          },
        }),
      ]),
    );

    let balanceDueCount = 0;
    for (const b of dueRows) {
      const owed = owedOn(b);
      if (owed <= 0n || !b.guest?.phone) continue;

      await runWithContext(emptyContext({ orgId: b.orgId }), async () => {
        await this.notices.tell('BALANCE_DUE', b.id, { amount: owed });
        balanceDueCount++;
      });
    }

    let checkInInfoCount = 0;
    for (const b of tomorrowRows) {
      if (!b.guest?.phone) continue;
      await runWithContext(emptyContext({ orgId: b.orgId }), async () => {
        const claimed = await this.db.booking.updateMany({
          where: { id: b.id, infoSentAt: null },
          data: { infoSentAt: new Date() },
        });
        if (claimed.count === 0) return;
        await this.notices.tell('CHECKIN_INFO', b.id);
        checkInInfoCount++;
      });
    }

    let expiringRequestsCount = 0;
    for (const b of expiringRows) {
      await runWithContext(emptyContext({ orgId: b.orgId }), async () => {
        await this.notifications
          .notifyOrgStaff(b.orgId, {
            kind: 'STAY_REQUEST_EXPIRING',
            title: `Booking request ${b.code} expiring soon`,
            body: `${b.guest?.name ?? 'Guest'} at ${b.listing.title} expires in under 6 hours`,
            actionUrl: `/app/bookings/${b.id}`,
          })
          .catch(() => undefined);
        expiringRequestsCount++;
      });
    }

    let reviewRequestsCount = 0;
    if (reviewRows.length > 0) {
      const orgIds = [...new Set(reviewRows.map((b) => b.orgId))];
      const sites = await withoutOrgScope(() =>
        this.db.hostSite.findMany({
          where: { orgId: { in: orgIds }, guestReviews: true },
          select: { orgId: true },
        }),
      );
      const enabledOrgs = new Set(sites.map((s) => s.orgId));

      for (const b of reviewRows) {
        if (!b.guest?.phone || !enabledOrgs.has(b.orgId)) continue;
        if (
          !reviewWindow({
            guestReviews: true,
            status: b.status,
            today,
            checkOut: formatDateOnly(b.checkOut),
            hasReview: false,
          })
        ) {
          continue;
        }
        await runWithContext(emptyContext({ orgId: b.orgId }), async () => {
          // Unpublished site -> no guest link -> skip without claiming reviewRequestedAt.
          const link = await this.notices.guestLink(b);
          if (!link) return;

          const claimed = await this.db.booking.updateMany({
            where: { id: b.id, reviewRequestedAt: null },
            data: { reviewRequestedAt: new Date() },
          });
          if (claimed.count === 0) return;

          await this.notices.tell('REVIEW_REQUEST', b.id);
          reviewRequestsCount++;
        });
      }
    }

    const purgedRegistrations = await this.registration.purgeExpired(today);

    return {
      balanceDue: balanceDueCount,
      checkInInfo: checkInInfoCount,
      expiringRequests: expiringRequestsCount,
      reviewRequests: reviewRequestsCount,
      purgedRegistrations,
    };
  }
}

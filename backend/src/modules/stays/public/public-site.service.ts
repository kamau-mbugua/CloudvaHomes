import { forwardRef, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { timingSafeEqual } from 'node:crypto';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { buildIcs } from '../ical/ical.js';
import { openAccessCode } from '../listings/listings.service.js';
import { addDays, todayInNairobi } from '../../billing/billing-math.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { AppError } from '../../../common/errors/app-error.js';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../../config/config.module.js';
import type { Env } from '../../../config/env.js';
import { type BookingStatus, Prisma } from '../../../generated/prisma/client.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { normalizePhone } from '../../auth/identifiers.js';
import { OTP_TTL_MINUTES, OtpService } from '../../auth/otp.service.js';
import { DarajaConfigService } from '../../mpesa/daraja-config.service.js';
import { StkService } from '../../mpesa/stk.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { WebhookOutbox } from '../../webhooks/webhook-outbox.service.js';
import { nextCode } from '../../portfolio/codes.js';
import { BOOKING_INCLUDE, BookingsService } from '../bookings/bookings.service.js';
import { bookingLinkToken, bookingLinkUrl, hashAccessToken } from '../bookings/booking-link.js';
import { GuestRegistrationService } from '../bookings/guest-registration.service.js';
import { ReviewsService } from '../reviews/reviews.service.js';
import type { SubmitReviewDto } from '../reviews/reviews.dto.js';
import { nairobiToday } from '../bookings/booking-view.js';
import { GuestNoticesService } from '../notices/guest-notices.service.js';
import { owedOn } from '../rules/balance.js';
import { formatStayKes } from '../rules/messages.js';
import { locationView } from '../rules/location.js';
import { LISTING_PRICE_INCLUDE, listingPriceInput, quoteStay } from '../rules/pricing.js';
import {
  normalizePromoCode,
  promoProblem,
  RELEASED_BOOKING_STATUSES,
  type PromoPriceInput,
} from '../rules/promo.js';
import { isGapStay, stayProblems, stayRulesFor } from '../rules/stay-rules.js';
import { BLOCKING } from '../rules/status.js';
import {
  balanceDueOn,
  DEFAULT_RULES,
  describeCancellation,
  dueNow,
  effectiveRules,
  refundFor,
  type StayRules,
} from '../rules/terms.js';
import type {
  PublicAvailabilityQueryDto,
  PublicAvailableUnitsQueryDto,
  PublicBookingCancelDto,
  PublicBookingPayDto,
  PublicCreateBookingDto,
  PublicQuoteDto,
  PublicRentQueryDto,
  PublicSaveRegistrationDto,
  PublicVerifyPhoneDto,
} from './public-site.dto.js';
import { doorCodeState } from '../rules/registration.js';
import { selfCheckRefusalMessage, selfCheckState } from '../rules/self-check.js';
import { LEGAL_DOCS, legalTemplate } from '../rules/legal.js';
import { injectMeta, isEmbedPath, siteSlugFromHost } from './site-html.js';
import type { WrapperType } from '../../../common/di/wrapper-type.js';
import { computeMoveInCosts } from '../../vacancies/vacancy-rules.js';

const DAY_MS = 86_400_000;
const DEFAULT_INDEX_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>KodiHQ</title></head><body><div id="root"></div></body></html>';

export function describePayWhen(r: StayRules): string {
  if (r.payWhen === 'ON_ARRIVAL') {
    return 'Pay on arrival.';
  }
  if (r.payWhen === 'DEPOSIT') {
    const dep =
      r.depositFixed !== null && r.depositFixed !== undefined && r.depositFixed !== ''
        ? `${formatStayKes(r.depositFixed)} deposit now`
        : `${r.depositPercent ?? 50}% deposit now`;
    const bal =
      r.balanceDue === 'BEFORE_CHECKIN'
        ? `balance due ${r.balanceDaysBefore} day${r.balanceDaysBefore === 1 ? '' : 's'} before check-in.`
        : 'balance due on arrival.';
    return `${dep}; ${bal}`;
  }
  return 'Full payment upfront.';
}

@Injectable()
export class PublicSiteService {
  private readonly log = new Logger(PublicSiteService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    private readonly rateLimit: RateLimitService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
    @Inject(forwardRef(() => StkService))
    private readonly stk: WrapperType<StkService>,
    @Inject(forwardRef(() => DarajaConfigService))
    private readonly darajaConfig: WrapperType<DarajaConfigService>,
    private readonly cipher: FieldCipher,
    private readonly notices: GuestNoticesService,
    private readonly registration: GuestRegistrationService,
    private readonly reviews: ReviewsService,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  private siteRulesFromRow(raw: unknown): StayRules {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_RULES };
    return effectiveRules(DEFAULT_RULES, raw as Partial<StayRules>);
  }

  private async resolveSite(slug: string) {
    const normalized = slug.trim().toLowerCase();
    return withoutOrgScope(async () => {
      const site = await this.prisma.hostSite.findUnique({
        where: { slug: normalized },
        include: {
          organization: { select: { id: true, name: true, status: true, kind: true } },
        },
      });
      if (site) {
        if (
          !site.published ||
          site.organization.status === 'SUSPENDED' ||
          site.organization.status === 'CLOSED'
        ) {
          throw new AppError(404, 'SITE_NOT_FOUND', 'Site not found');
        }
        return { kind: 'site' as const, site };
      }

      const redirected = await this.prisma.hostSite.findFirst({
        where: {
          previousSlug: normalized,
          published: true,
          previousSlugUntil: { gt: new Date() },
        },
        select: { slug: true },
      });
      if (redirected?.slug) {
        return { kind: 'redirect' as const, redirectTo: redirected.slug };
      }

      throw new AppError(404, 'SITE_NOT_FOUND', 'Site not found');
    });
  }

  private async mapsKey(): Promise<string | null> {
    const s = await this.prisma.platformSettings.findUnique({
      where: { id: 1 },
      select: { googleMapsKey: true },
    });
    return s?.googleMapsKey ?? null;
  }

  private async requireSite(slug: string) {
    const res = await this.resolveSite(slug);
    if (res.kind === 'redirect') {
      throw new AppError(404, 'SITE_NOT_FOUND', 'Site not found');
    }
    return res.site;
  }

  private async requireHostSite(slug: string) {
    const site = await this.requireSite(slug);
    if (site.organization.kind !== 'HOST') {
      throw new AppError(404, 'SITE_NOT_FOUND', 'Site not found');
    }
    return site;
  }

  async getSite(slug: string) {
    const resolved = await this.resolveSite(slug);
    if (resolved.kind === 'redirect') {
      return { redirectTo: resolved.redirectTo };
    }
    const { site } = resolved;
    const orgKind = site.organization.kind;

    if (orgKind !== 'HOST') {
      const rentProperties = await withoutOrgScope(() =>
        this.prisma.property.findMany({
          where: {
            orgId: site.orgId,
            status: 'ACTIVE',
            vacancies: { some: { publishedAt: { not: null } } },
          },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        }),
      );
      return {
        kind: orgKind,
        slug: site.slug,
        businessName: site.businessName || site.organization.name,
        about: site.about,
        logoUrl: site.logoUploadId ? `/api/v1/public/photos/${site.logoUploadId}` : null,
        contactPhone: site.contactPhone,
        whatsappPhone: site.whatsappPhone,
        houseRules: null,
        checkInTime: site.checkInTime,
        checkOutTime: site.checkOutTime,
        theme: { preset: site.themePreset, brandColor: site.brandColor },
        legalPages: LEGAL_DOCS.filter((d) => d.key !== 'terms').map((d) => ({
          key: d.key,
          title: d.title,
        })),
        listings: [],
        embedEnabled: site.embedOrigins.length > 0,
        rentProperties,
      };
    }

    return withoutOrgScope(async () => {
      const listings = await this.prisma.listing.findMany({
        where: { orgId: site.orgId, published: true },
        orderBy: { createdAt: 'asc' },
        include: {
          photos: { orderBy: { position: 'asc' }, take: 1 },
        },
      });

      return {
        kind: orgKind,
        slug: site.slug,
        businessName: site.businessName || site.organization.name,
        about: site.about,
        logoUrl: site.logoUploadId ? `/api/v1/public/photos/${site.logoUploadId}` : null,
        contactPhone: site.contactPhone,
        whatsappPhone: site.whatsappPhone,
        houseRules: site.houseRules,
        checkInTime: site.checkInTime,
        checkOutTime: site.checkOutTime,
        theme: { preset: site.themePreset, brandColor: site.brandColor },
        legalPages: LEGAL_DOCS.map((d) => ({ key: d.key, title: d.title })),
        listings: listings.map((l) => ({
          id: l.id,
          title: l.title,
          area: l.area,
          coverUrl: l.photos[0] ? `/api/v1/public/photos/${l.photos[0].uploadId}` : null,
          fromPrice: l.nightlyPrice.toString(),
          maxGuests: l.maxGuests,
          bedrooms: l.bedrooms,
          bathrooms: l.bathrooms,
        })),
      };
    });
  }

  private async toPublicVacancies(
    site: { orgId: string; contactPhone: string | null; whatsappPhone: string | null },
    rows: {
      id: string;
      propertyId: string;
      title: string;
      description: string | null;
      rentAmount: bigint;
      availableFrom: Date;
      bedrooms: number | null;
      bathrooms: number | null;
      furnished: boolean;
      features: string[];
      photos: { uploadId: string; position: number; caption: string | null }[];
      property: { name: string; location: string | null };
    }[],
  ) {
    if (rows.length === 0) return [];
    const propertyIds = [...new Set(rows.map((r) => r.propertyId))];
    const charges = await this.prisma.moveInCharge.findMany({
      where: { orgId: site.orgId, propertyId: { in: propertyIds }, status: 'ACTIVE' },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    });
    const byProperty = new Map<string, typeof charges>();
    for (const c of charges) {
      const list = byProperty.get(c.propertyId) ?? [];
      list.push(c);
      byProperty.set(c.propertyId, list);
    }

    return rows.map((v) => ({
      id: v.id,
      title: v.title,
      description: v.description,
      rentAmount: v.rentAmount,
      moveInCosts: computeMoveInCosts(byProperty.get(v.propertyId) ?? [], v.rentAmount),
      availableFrom: formatDateOnly(v.availableFrom),
      bedrooms: v.bedrooms,
      bathrooms: v.bathrooms,
      furnished: v.furnished,
      features: v.features,
      coverUrl: v.photos[0] ? `/api/v1/public/photos/${v.photos[0].uploadId}` : null,
      photos: v.photos.map((p) => ({
        id: p.uploadId,
        url: `/api/v1/public/photos/${p.uploadId}`,
        caption: p.caption,
        position: p.position,
      })),
      property: {
        name: v.property.name,
        location: v.property.location,
      },
      contactPhone: site.contactPhone,
      whatsappPhone: site.whatsappPhone,
    }));
  }

  async listRent(slug: string, q: PublicRentQueryDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const site = await this.requireSite(slug);
    if (site.organization.kind === 'HOST') return { vacancies: [] };

    return withoutOrgScope(async () => {
      const rows = await this.prisma.vacancy.findMany({
        where: {
          orgId: site.orgId,
          status: 'PUBLISHED',
          ...(q.propertyId ? { propertyId: q.propertyId } : {}),
          ...(q.bedrooms !== undefined ? { bedrooms: q.bedrooms } : {}),
          ...(q.maxRent !== undefined ? { rentAmount: { lte: BigInt(q.maxRent) } } : {}),
        },
        orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          propertyId: true,
          title: true,
          description: true,
          rentAmount: true,
          availableFrom: true,
          bedrooms: true,
          bathrooms: true,
          furnished: true,
          features: true,
          photos: {
            orderBy: { position: 'asc' },
            select: { uploadId: true, position: true, caption: true },
          },
          property: {
            select: { name: true, location: true },
          },
        },
      });
      return { vacancies: await this.toPublicVacancies(site, rows) };
    });
  }

  async getRent(slug: string, vacancyId: string, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const site = await this.requireSite(slug);
    if (site.organization.kind === 'HOST') throw AppError.notFound('Vacancy');

    return withoutOrgScope(async () => {
      const row = await this.prisma.vacancy.findFirst({
        where: { id: vacancyId, orgId: site.orgId, status: 'PUBLISHED' },
        select: {
          id: true,
          propertyId: true,
          title: true,
          description: true,
          rentAmount: true,
          availableFrom: true,
          bedrooms: true,
          bathrooms: true,
          furnished: true,
          features: true,
          photos: {
            orderBy: { position: 'asc' },
            select: { uploadId: true, position: true, caption: true },
          },
          property: {
            select: { name: true, location: true },
          },
        },
      });
      if (!row) throw AppError.notFound('Vacancy');
      const [item] = await this.toPublicVacancies(site, [row]);
      return item!;
    });
  }

  async getListing(slug: string, listingId: string) {
    const site = await this.requireHostSite(slug);
    return withoutOrgScope(async () => {
      const listing = await this.prisma.listing.findFirst({
        where: { id: listingId, orgId: site.orgId, published: true },
        include: {
          photos: { orderBy: { position: 'asc' } },
        },
      });
      if (!listing) {
        throw AppError.notFound('Listing');
      }

      const siteRules = this.siteRulesFromRow(site.rules);
      const rules = effectiveRules(
        siteRules,
        (listing.rulesOverride as unknown as Partial<StayRules> | null) ?? null,
      );
      const reviews = await this.reviews.publicListingReviews(
        site.orgId,
        listing.id,
        site.guestReviews,
      );

      return {
        id: listing.id,
        title: listing.title,
        description: listing.description,
        area: listing.area,
        // The exact pin is public (the host chose to show it), with the Maps key for the embed.
        location: locationView(listing),
        mapsKey: await this.mapsKey(),
        bedrooms: listing.bedrooms,
        bathrooms: listing.bathrooms,
        maxGuests: listing.maxGuests,
        amenities: listing.amenities,
        nightlyPrice: listing.nightlyPrice.toString(),
        weekendPrice: listing.weekendPrice ? listing.weekendPrice.toString() : null,
        cleaningFee: listing.cleaningFee.toString(),
        weeklyDiscountBps: listing.weeklyDiscountBps,
        minNights: listing.minNights,
        maxNights: listing.maxNights,
        checkInFrom: listing.checkInFrom,
        checkOutBy: listing.checkOutBy,
        photoUrls: listing.photos.map((p) => `/api/v1/public/photos/${p.uploadId}`),
        photos: listing.photos.map((p) => ({
          id: p.id,
          url: `/api/v1/public/photos/${p.uploadId}`,
          caption: p.caption,
          position: p.position,
        })),
        cancellationText: describeCancellation(rules),
        payWhenText: describePayWhen(rules),
        bookingMode: rules.bookingMode,
        reviews,
      };
    });
  }

  async getAvailability(
    slug: string,
    listingId: string,
    q: PublicAvailabilityQueryDto,
    ip: string,
  ) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const site = await this.requireHostSite(slug);

    const fromDate = parseDateOnly(q.from);
    const toDate = parseDateOnly(q.to);
    if (toDate.getTime() <= fromDate.getTime()) {
      throw AppError.fieldInvalid('to', 'End date must be after start date');
    }
    const spanDays = Math.round((toDate.getTime() - fromDate.getTime()) / DAY_MS);
    if (spanDays > 366) {
      throw AppError.fieldInvalid('to', 'Availability window cannot exceed 366 days');
    }

    return withoutOrgScope(async () => {
      const listing = await this.prisma.listing.findFirst({
        where: { id: listingId, orgId: site.orgId, published: true },
        select: {
          id: true,
          unitId: true,
          minNights: true,
          maxNights: true,
          fillGapNights: true,
          seasons: {
            select: {
              name: true,
              fromDay: true,
              toDay: true,
              minNights: true,
              maxNights: true,
              checkInDays: true,
            },
            orderBy: { fromDay: 'asc' },
          },
        },
      });
      if (!listing) {
        throw AppError.notFound('Listing');
      }

      const bookings = await this.prisma.booking.findMany({
        where: {
          orgId: site.orgId,
          unitId: listing.unitId,
          status: { in: [...BLOCKING] },
          checkIn: { lt: toDate },
          checkOut: { gt: fromDate },
        },
        select: { checkIn: true, checkOut: true },
      });

      const unavailableSet = new Set<string>();
      for (const b of bookings) {
        const startMs = Math.max(b.checkIn.getTime(), fromDate.getTime());
        const endMs = Math.min(b.checkOut.getTime(), toDate.getTime());
        for (let t = startMs; t < endMs; t += DAY_MS) {
          unavailableSet.add(formatDateOnly(new Date(t)));
        }
      }

      const noCheckIn: string[] = [];
      const minNights: Record<string, number> = {};
      for (let t = fromDate.getTime(); t < toDate.getTime(); t += DAY_MS) {
        const dayStr = formatDateOnly(new Date(t));
        const r = stayRulesFor(dayStr, listing, listing.seasons);
        if (r.checkInDays.length > 0) {
          const dow = new Date(t).getUTCDay();
          if (!r.checkInDays.includes(dow)) {
            noCheckIn.push(dayStr);
          }
        }
        if (r.minNights !== listing.minNights) {
          minNights[dayStr] = r.minNights;
        }
      }

      return {
        unavailable: [...unavailableSet].sort(),
        noCheckIn,
        minNights,
        fillGapNights: listing.fillGapNights,
      };
    });
  }

  async getAvailableListings(slug: string, q: PublicAvailableUnitsQueryDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const site = await this.requireHostSite(slug);

    const checkInDate = parseDateOnly(q.checkIn);
    const checkOutDate = parseDateOnly(q.checkOut);
    if (checkOutDate.getTime() <= checkInDate.getTime()) {
      throw AppError.fieldInvalid('checkOut', 'Check-out must be after check-in');
    }

    return withoutOrgScope(async () => {
      const listings = await this.prisma.listing.findMany({
        where: {
          orgId: site.orgId,
          published: true,
          maxGuests: { gte: q.guests },
        },
        select: {
          id: true,
          unitId: true,
          minNights: true,
          maxNights: true,
          fillGapNights: true,
          seasons: {
            select: {
              name: true,
              fromDay: true,
              toDay: true,
              minNights: true,
              maxNights: true,
              checkInDays: true,
            },
            orderBy: { fromDay: 'asc' },
          },
        },
      });

      if (listings.length === 0) {
        return { listingIds: [] as string[] };
      }

      const touchingBookings = await this.prisma.booking.findMany({
        where: {
          orgId: site.orgId,
          unitId: { in: listings.map((l) => l.unitId) },
          status: { in: [...BLOCKING] },
          checkIn: { lte: checkOutDate },
          checkOut: { gte: checkInDate },
        },
        select: { unitId: true, checkIn: true, checkOut: true },
      });

      const byUnit = new Map<string, { checkIn: Date; checkOut: Date }[]>();
      for (const b of touchingBookings) {
        const list = byUnit.get(b.unitId);
        if (list) list.push(b);
        else byUnit.set(b.unitId, [b]);
      }

      const availableIds: string[] = [];
      for (const l of listings) {
        const unitBookings = byUnit.get(l.unitId) ?? [];
        const hasOverlap = unitBookings.some(
          (b) => b.checkIn < checkOutDate && b.checkOut > checkInDate,
        );
        if (hasOverlap) continue;

        const stayRules = stayRulesFor(q.checkIn, l, l.seasons);
        const gap = l.fillGapNights && isGapStay(q.checkIn, q.checkOut, unitBookings);
        if (stayProblems(q.checkIn, q.checkOut, stayRules, { gap }).length === 0) {
          availableIds.push(l.id);
        }
      }

      return { listingIds: availableIds };
    });
  }

  private async lookupPromo(
    orgId: string,
    rawCode: string,
    listingId: string,
    nights: number,
    today: string,
  ) {
    const code = normalizePromoCode(rawCode);
    const row = await withoutOrgScope(() =>
      this.prisma.promoCode.findUnique({
        where: { orgId_code: { orgId, code } },
      }),
    );
    const usesInHand = row
      ? await withoutOrgScope(() =>
          this.prisma.promoRedemption.count({
            where: {
              orgId,
              promoCodeId: row.id,
              booking: { status: { notIn: [...RELEASED_BOOKING_STATUSES] } },
            },
          }),
        )
      : 0;
    const problem = promoProblem(
      row
        ? {
            active: row.active,
            listingId: row.listingId,
            validFrom: row.validFrom !== null ? formatDateOnly(row.validFrom) : null,
            validTo: row.validTo !== null ? formatDateOnly(row.validTo) : null,
            minNights: row.minNights,
            maxUses: row.maxUses,
          }
        : null,
      { today, nights, listingId, usesInHand },
    );
    return { code, row, problem };
  }

  async quote(slug: string, listingId: string, dto: PublicQuoteDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const site = await this.requireHostSite(slug);

    const listing = await withoutOrgScope(() =>
      this.prisma.listing.findFirst({
        where: { id: listingId, orgId: site.orgId, published: true },
        select: { id: true },
      }),
    );
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    const rawPromo = dto.promoCode?.trim();
    let promoResult: { code: string; applied: boolean; problem: string | null } | null = null;
    let promoPrice: PromoPriceInput | undefined;
    if (rawPromo) {
      const checkInDate = parseDateOnly(dto.checkIn);
      const checkOutDate = parseDateOnly(dto.checkOut);
      if (checkOutDate.getTime() <= checkInDate.getTime()) {
        throw AppError.fieldInvalid('checkOut', 'Check-out must be after check-in');
      }
      const nights = Math.round((checkOutDate.getTime() - checkInDate.getTime()) / 86_400_000);
      const promoLimit = {
        key: `pub:promo:ip:${ip}:${site.orgId}`,
        limit: 20,
        windowSeconds: 3600,
      };
      const attempt = await this.rateLimit.take(promoLimit);
      if (!attempt.ok) {
        promoResult = {
          code: normalizePromoCode(rawPromo),
          applied: false,
          problem: 'Too many codes tried. Try again later.',
        };
      } else {
        const checked = await this.lookupPromo(
          site.orgId,
          rawPromo,
          listing.id,
          nights,
          todayInNairobi(),
        );
        if (checked.problem === null && checked.row) {
          await this.rateLimit.refund(promoLimit, attempt.windowStart);
          promoPrice = {
            code: checked.row.code,
            kind: checked.row.kind,
            percentBps: checked.row.percentBps,
            amountOff: checked.row.amountOff,
          };
          promoResult = { code: checked.code, applied: true, problem: null };
        } else {
          promoResult = { code: checked.code, applied: false, problem: checked.problem };
        }
      }
    }

    const canPayInApp = (await this.findDarajaChannel(site.orgId)) !== null;
    return runWithContext(emptyContext({ orgId: site.orgId }), async () => {
      const q = await this.bookings.quoteForApi(
        listing.id,
        dto.checkIn,
        dto.checkOut,
        dto.guests,
        site.orgId,
        promoPrice,
      );
      // The flat shape the guest site reads (frontend/src/site/api.ts PublicQuoteResponse).
      return {
        nights: q.quote.nights,
        lines: q.quote.lines,
        total: q.quote.total,
        dueNow: q.dueNow,
        balanceDueOn: q.balanceDueOn,
        payWhen: q.rules.payWhen,
        payWhenText: describePayWhen(q.rules),
        cancellationText: describeCancellation(q.rules),
        bookingMode: q.rules.bookingMode,
        canPayInApp,
        available: q.available,
        problems: q.problems,
        promo: promoResult,
      };
    });
  }

  /** One legal page of a published site: the host's own text, else the starter template. */
  async getLegalPage(slug: string, key: string, ip: string) {
    await this.rateLimit.hit({ key: `pub:avail:ip:${ip}`, limit: 120, windowSeconds: 60 });
    const doc = LEGAL_DOCS.find((d) => d.key === key);
    if (!doc) throw AppError.notFound('Page');
    const site = await this.requireSite(slug);
    if (site.organization.kind !== 'HOST' && doc.key === 'terms') {
      throw AppError.notFound('Page');
    }
    const own = site[doc.field];
    const text =
      own ||
      legalTemplate(doc.key, {
        businessName: site.businessName || site.organization.name,
        contactPhone: site.whatsappPhone ?? site.contactPhone,
        siteAddress: site.slug ? `https://${site.slug}.${this.env.SITE_DOMAIN}` : null,
        kind: site.organization.kind,
      });
    return {
      key: doc.key,
      title: doc.title,
      text,
      updatedAt: own ? site.updatedAt.toISOString() : null,
    };
  }

  async verifyPhone(slug: string, dto: PublicVerifyPhoneDto, ip: string) {
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }

    await this.rateLimit.hit(
      { key: `pub:verify:phone:${phone}`, limit: 5, windowSeconds: 10 * 60 },
      { key: `pub:verify:ip:${ip}`, limit: 20, windowSeconds: 3600 },
    );

    const site = await this.requireHostSite(slug);
    const biz = site.businessName || site.organization.name;
    const code = await this.otp.issue(phone, 'GUEST_BOOKING', null);
    await this.notifications.sendBookingCode(
      site.orgId,
      phone,
      code,
      OTP_TTL_MINUTES.GUEST_BOOKING,
      biz,
    );
    return { sent: true };
  }

  private async verifyGuestBookingOtp(phone: string, code: string): Promise<void> {
    try {
      await this.otp.verify(phone, 'GUEST_BOOKING', code.trim());
    } catch (e) {
      if (e instanceof AppError && e.code === 'INVALID_CODE') {
        throw new AppError(422, 'INVALID_CODE', 'That code is wrong or has expired');
      }
      throw e;
    }
  }

  private async findDarajaChannel(orgId: string) {
    return withoutOrgScope(async () => {
      const channels = await this.prisma.paymentChannel.findMany({
        where: {
          orgId,
          kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL'] },
          status: 'ACTIVE',
          darajaEnv: { not: null },
          secretsEnc: { not: null },
        },
        orderBy: { name: 'asc' },
      });
      return (
        channels.find((c) => {
          const creds = this.darajaConfig.credentials(c);
          return !!creds?.passkey && !!c.shortcode && !!c.callbackToken;
        }) ?? null
      );
    });
  }

  async createBooking(slug: string, dto: PublicCreateBookingDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:book:ip:${ip}`, limit: 10, windowSeconds: 3600 });
    const site = await this.requireHostSite(slug);

    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppError.fieldInvalid('phone', 'Enter a valid Kenyan phone number');
    }

    await this.verifyGuestBookingOtp(phone, dto.code);

    const checkInDate = parseDateOnly(dto.checkIn);
    const checkOutDate = parseDateOnly(dto.checkOut);
    if (checkOutDate.getTime() <= checkInDate.getTime()) {
      throw AppError.fieldInvalid('checkOut', 'Check-out must be after check-in');
    }

    const listing = await withoutOrgScope(() =>
      this.prisma.listing.findFirst({
        where: { id: dto.listingId, orgId: site.orgId, published: true },
        include: LISTING_PRICE_INCLUDE,
      }),
    );
    if (!listing) {
      throw AppError.notFound('Listing');
    }

    if (dto.guests > listing.maxGuests) {
      throw AppError.fieldInvalid('guests', `Maximum ${listing.maxGuests} guests`);
    }

    const today = todayInNairobi();
    const nights = Math.round((checkOutDate.getTime() - checkInDate.getTime()) / 86_400_000);
    const rawPromo = dto.promoCode?.trim();
    let promoRow: {
      id: string;
      code: string;
      kind: 'PERCENT' | 'AMOUNT';
      percentBps: number | null;
      amountOff: bigint | null;
    } | null = null;
    if (rawPromo) {
      const checked = await this.lookupPromo(site.orgId, rawPromo, listing.id, nights, today);
      if (checked.problem !== null || !checked.row) {
        throw AppError.fieldInvalid('promoCode', checked.problem ?? "This code isn't valid");
      }
      promoRow = {
        id: checked.row.id,
        code: checked.row.code,
        kind: checked.row.kind,
        percentBps: checked.row.percentBps,
        amountOff: checked.row.amountOff,
      };
    }

    const q = quoteStay(dto.checkIn, dto.checkOut, {
      ...listingPriceInput(listing, today, dto.guests),
      ...(promoRow
        ? {
            promo: {
              code: promoRow.code,
              kind: promoRow.kind,
              percentBps: promoRow.percentBps,
              amountOff: promoRow.amountOff,
            },
          }
        : {}),
    });
    const promoLine = q.lines.find((l) => l.kind === 'PROMO');
    const promoOff = promoLine ? -BigInt(promoLine.amount) : 0n;

    const touchingBookings = listing.fillGapNights
      ? await withoutOrgScope(() =>
          this.prisma.booking.findMany({
            where: {
              orgId: site.orgId,
              unitId: listing.unitId,
              status: { in: [...BLOCKING] },
              checkIn: { lte: checkOutDate },
              checkOut: { gte: checkInDate },
            },
            select: { checkIn: true, checkOut: true },
          }),
        )
      : [];
    const stayRules = stayRulesFor(dto.checkIn, listing, listing.seasons);
    const gap = listing.fillGapNights && isGapStay(dto.checkIn, dto.checkOut, touchingBookings);
    const firstProblem = stayProblems(dto.checkIn, dto.checkOut, stayRules, { gap })[0];
    if (firstProblem) {
      throw AppError.fieldInvalid(firstProblem.field, firstProblem.message);
    }

    const siteRules = this.siteRulesFromRow(site.rules);
    const rules = effectiveRules(
      siteRules,
      (listing.rulesOverride as unknown as Partial<StayRules> | null) ?? null,
    );
    const due = dueNow(rules, q.total);
    const balOn = balanceDueOn(rules, dto.checkIn);

    const darajaChannel = await this.findDarajaChannel(site.orgId);
    const hasDaraja = darajaChannel !== null;

    return runWithContext(emptyContext({ orgId: site.orgId }), async () => {
      const now = new Date();
      const created = await this.db.$transaction(async (tx) => {
        if (promoRow) {
          await tx.$queryRaw`SELECT id FROM "promo_codes" WHERE id = ${promoRow.id}::uuid FOR UPDATE`;
          const locked = await tx.promoCode.findFirst({ where: { id: promoRow.id } });
          const usesInHand = locked
            ? await tx.promoRedemption.count({
                where: {
                  promoCodeId: locked.id,
                  booking: { status: { notIn: [...RELEASED_BOOKING_STATUSES] } },
                },
              })
            : 0;
          const problem = promoProblem(
            locked
              ? {
                  active: locked.active,
                  listingId: locked.listingId,
                  validFrom: locked.validFrom !== null ? formatDateOnly(locked.validFrom) : null,
                  validTo: locked.validTo !== null ? formatDateOnly(locked.validTo) : null,
                  minNights: locked.minNights,
                  maxUses: locked.maxUses,
                }
              : null,
            { today, nights, listingId: listing.id, usesInHand },
          );
          if (problem !== null) {
            throw AppError.fieldInvalid('promoCode', problem);
          }
        }

        const code = await nextCode(tx, site.orgId, 'booking', 'B', 5);
        const guest = await this.bookings.upsertGuest(tx, site.orgId, {
          name: dto.name,
          phone,
          email: dto.email,
        });

        const mode = guest.doNotAccept ? 'REQUEST' : rules.bookingMode;
        let status: BookingStatus;
        let holdExpiresAt: Date | null = null;
        let requestExpiresAt: Date | null = null;

        if (mode === 'REQUEST') {
          status = 'REQUESTED';
          requestExpiresAt = new Date(now.getTime() + 24 * 3600_000);
        } else if (due > 0n) {
          status = 'HELD';
          const holdMs = hasDaraja ? 15 * 60_000 : 2 * 3600_000;
          holdExpiresAt = new Date(now.getTime() + holdMs);
        } else {
          status = 'CONFIRMED';
        }

        const row = await this.bookings.insertBooking(tx, {
          orgId: site.orgId,
          code,
          kind: 'STAY',
          unitId: listing.unitId,
          propertyId: listing.propertyId,
          listingId: listing.id,
          guestId: guest.id,
          checkIn: checkInDate,
          checkOut: checkOutDate,
          guests: dto.guests,
          status,
          source: 'SITE',
          total: q.total,
          dueNow: due,
          balanceDueOn: balOn ? parseDateOnly(balOn) : null,
          lines: q.lines as unknown as Prisma.InputJsonValue,
          rules: rules as unknown as Prisma.InputJsonValue,
          guestNote: dto.note?.trim() ? dto.note.trim() : null,
          holdExpiresAt,
          requestExpiresAt,
        });
        // The link token is derived from the booking id, so it can be rebuilt for later texts.
        await tx.booking.update({
          where: { id: row.id },
          data: { accessTokenHash: hashAccessToken(bookingLinkToken(this.cipher, row.id)) },
        });

        if (promoRow && promoOff > 0n) {
          await tx.promoRedemption.create({
            data: {
              orgId: site.orgId,
              promoCodeId: promoRow.id,
              bookingId: row.id,
              amount: promoOff,
            },
          });
        }

        await this.audit.record(
          {
            action: 'booking.site_create',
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
        if (row.status === 'CONFIRMED') {
          await this.outbox?.emit(tx, {
            orgId: site.orgId,
            type: 'booking.confirmed',
            entityId: row.id,
          });
        }

        return row;
      });
      const link = bookingLinkUrl(
        site.slug ?? slug.trim().toLowerCase(),
        this.env.SITE_DOMAIN,
        bookingLinkToken(this.cipher, created.id),
      );

      if (created.status === 'HELD') {
        if (hasDaraja && due > 0n) {
          await this.stk
            .pushForBooking({
              bookingId: created.id,
              amount: due,
              phone,
            })
            .catch(() => undefined);
        }
        await this.notices.tell('HELD', created.id, {
          amount: due,
          window: hasDaraja ? '15 minutes' : '2 hours',
        });
      } else if (created.status === 'CONFIRMED') {
        await this.notices.tell('CONFIRMED', created.id);
        await this.notifications
          .notifyOrgStaff(site.orgId, {
            kind: 'STAY_NEW',
            title: `New booking ${created.code}`,
            body: `${dto.name} at ${listing.title} (${dto.checkIn}–${dto.checkOut})`,
            actionUrl: `/app/bookings/${created.id}`,
          })
          .catch(() => undefined);
        await this.bookings.sendCheckInInfoIfSoon(created.id);
      } else if (created.status === 'REQUESTED') {
        await this.notices.tell('REQUESTED', created.id);
        await this.notifications
          .notifyOrgStaff(site.orgId, {
            kind: 'STAY_REQUEST',
            title: `Booking request ${created.code}`,
            body: `${dto.name} requested ${listing.title} (${dto.checkIn}–${dto.checkOut})`,
            actionUrl: `/app/bookings/${created.id}`,
          })
          .catch(() => undefined);
      }

      return {
        code: created.code,
        status: created.status,
        link,
      };
    });
  }

  private async findBookingByToken(token: string) {
    const clean = token.trim();
    if (!clean) {
      throw AppError.notFound('Booking');
    }
    const accessTokenHash = hashAccessToken(clean);
    const booking = await withoutOrgScope(() =>
      this.prisma.booking.findUnique({
        where: { accessTokenHash },
        include: {
          ...BOOKING_INCLUDE,
          property: {
            select: {
              id: true,
              code: true,
              name: true,
              location: true,
            },
          },
          listing: {
            select: {
              id: true,
              title: true,
              area: true,
              checkInInstructions: true,
              houseManual: true,
              accessCodeEnc: true,
              address: true,
              lat: true,
              lng: true,
              placeId: true,
            },
          },
        },
      }),
    );
    if (!booking) {
      throw AppError.notFound('Booking');
    }
    return booking;
  }

  async getBookingByToken(token: string, ip: string) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);

    return withoutOrgScope(async () => {
      const site = await this.prisma.hostSite.findUnique({
        where: { orgId: booking.orgId },
        include: { organization: { select: { name: true } } },
      });

      const channels = await this.prisma.paymentChannel.findMany({
        where: {
          orgId: booking.orgId,
          kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL'] },
          status: 'ACTIVE',
        },
        orderBy: { name: 'asc' },
      });
      const darajaChannel =
        channels.find((c) => {
          const creds = this.darajaConfig.credentials(c);
          return !!creds?.passkey && !!c.shortcode && !!c.callbackToken;
        }) ?? null;
      const paybillChannel = channels.find((c) => !!c.shortcode) ?? null;

      const rules = effectiveRules(
        DEFAULT_RULES,
        (booking.rules as unknown as Partial<StayRules> | null) ?? null,
      );

      const checkIn = formatDateOnly(booking.checkIn);
      const checkOut = formatDateOnly(booking.checkOut);
      const nights = Math.max(
        1,
        Math.round((booking.checkOut.getTime() - booking.checkIn.getTime()) / DAY_MS),
      );
      const owed = owedOn(booking);
      const showArrivalInfo = booking.status === 'CONFIRMED' || booking.status === 'CHECKED_IN';
      const location = locationView(booking.listing);
      const addressText =
        location?.address ?? booking.property.location ?? booking.listing.area ?? null;
      const registration = await this.registration.publicViewForBooking(booking, site);
      const review = await this.reviews.publicBookingReview(booking, Boolean(site?.guestReviews));
      const selfCheckRaw = selfCheckState({
        selfCheckIn: Boolean(site?.selfCheckIn),
        status: booking.status,
        today: nairobiToday(),
        checkIn,
        checkOut,
        owed,
        registrationRequired: Boolean(site?.guestRegistration),
        registrationComplete: Boolean(registration?.completedAt),
      });
      const selfCheck = selfCheckRaw
        ? {
            canArrive: selfCheckRaw.canArrive,
            canLeave: selfCheckRaw.canLeave,
            note: selfCheckRaw.note,
          }
        : null;

      return {
        code: booking.code,
        status: booking.status,
        listing: {
          id: booking.listing.id,
          title: booking.listing.title,
          area: booking.listing.area,
        },
        dates: {
          checkIn,
          checkOut,
          nights,
        },
        guests: booking.guests,
        lines: Array.isArray(booking.lines) ? booking.lines : [],
        total: booking.total.toString(),
        amountPaid: booking.amountPaid.toString(),
        amountRefunded: booking.amountRefunded.toString(),
        owed: owed.toString(),
        dueNow: booking.dueNow.toString(),
        balanceDueOn: booking.balanceDueOn ? formatDateOnly(booking.balanceDueOn) : null,
        payWhenText: describePayWhen(rules),
        cancellationText: describeCancellation(rules),
        holdExpiresAt: booking.holdExpiresAt ? booking.holdExpiresAt.toISOString() : null,
        checkInInstructions: showArrivalInfo ? (booking.listing.checkInInstructions ?? null) : null,
        ...this.arrivalExtras(
          booking,
          showArrivalInfo,
          checkIn,
          checkOut,
          owed,
          Boolean(site?.guestRegistration),
          Boolean(registration?.completedAt),
        ),
        registration,
        selfCheck,
        review,
        address: showArrivalInfo ? addressText : null,
        // The pin is public on the listing page too, so the booking always carries the map link.
        mapUrl: location?.mapUrl ?? null,
        paybill: paybillChannel?.shortcode
          ? { number: paybillChannel.shortcode, accountRef: booking.code }
          : null,
        canPayInApp: darajaChannel !== null,
        contact: {
          businessName: site?.businessName || site?.organization.name || 'Host',
          phone: site?.contactPhone ?? null,
          whatsappPhone: site?.whatsappPhone ?? null,
          checkInTime: site?.checkInTime ?? '14:00',
          checkOutTime: site?.checkOutTime ?? '10:00',
        },
      };
    });
  }

  async saveRegistrationByToken(token: string, dto: PublicSaveRegistrationDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);
    const site = await withoutOrgScope(() =>
      this.prisma.hostSite.findUnique({
        where: { orgId: booking.orgId },
        include: { organization: { select: { name: true } } },
      }),
    );
    return this.registration.saveByToken(booking, site, dto);
  }

  async uploadRegistrationPhotoByToken(
    token: string,
    file: { buffer: Buffer; size: number } | undefined,
    ip: string,
  ) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);
    // Released photos leave the unattached cap, so uploads per booking are also counted here.
    await this.rateLimit.hit({
      key: `pub:guest-id:${booking.id}`,
      limit: 4 * booking.guests,
      windowSeconds: 86_400,
    });
    const site = await withoutOrgScope(() =>
      this.prisma.hostSite.findUnique({
        where: { orgId: booking.orgId },
        select: { guestRegistration: true },
      }),
    );
    return this.registration.uploadPhotoByToken(booking, site, file);
  }

  async payBookingByToken(token: string, dto: PublicBookingPayDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);
    if (!['HELD', 'CONFIRMED', 'CHECKED_IN'].includes(booking.status)) {
      throw AppError.conflict('This booking can no longer be paid', 'BOOKING_NOT_PAYABLE');
    }

    const netPaid = booking.amountPaid - booking.amountRefunded;
    const amount =
      booking.status === 'HELD' && booking.dueNow > netPaid
        ? booking.dueNow - netPaid
        : owedOn(booking);

    if (amount <= 0n) {
      throw AppError.conflict('Nothing is owed on this booking', 'NOTHING_OWED');
    }

    const phone = dto.phone?.trim() || booking.guest?.phone || '';

    return runWithContext(emptyContext({ orgId: booking.orgId }), () =>
      this.stk.pushForBooking({
        bookingId: booking.id,
        amount,
        phone,
      }),
    );
  }

  async requestCancelCode(token: string, ip: string) {
    const booking = await this.findBookingByToken(token);
    const phone = booking.guest?.phone;
    if (!phone) {
      throw AppError.notFound('Booking');
    }

    await this.rateLimit.hit(
      { key: `pub:verify:phone:${phone}`, limit: 5, windowSeconds: 10 * 60 },
      { key: `pub:verify:ip:${ip}`, limit: 20, windowSeconds: 3600 },
    );

    const site = await withoutOrgScope(() =>
      this.prisma.hostSite.findUnique({
        where: { orgId: booking.orgId },
        include: { organization: { select: { name: true } } },
      }),
    );
    const biz = site?.businessName || site?.organization.name || 'KodiHQ';

    const code = await this.otp.issue(phone, 'GUEST_BOOKING', null);
    await this.notifications.sendBookingCode(
      booking.orgId,
      phone,
      code,
      OTP_TTL_MINUTES.GUEST_BOOKING,
      biz,
    );
    return { sent: true };
  }

  async cancelBookingByToken(token: string, dto: PublicBookingCancelDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);
    const phone = booking.guest?.phone;
    if (!phone) {
      throw AppError.notFound('Booking');
    }

    await this.verifyGuestBookingOtp(phone, dto.code);

    return runWithContext(emptyContext({ orgId: booking.orgId }), async () => {
      const rules = effectiveRules(
        DEFAULT_RULES,
        (booking.rules as unknown as Partial<StayRules> | null) ?? null,
      );
      const netPaid =
        booking.amountPaid > booking.amountRefunded
          ? booking.amountPaid - booking.amountRefunded
          : 0n;
      const checkInIso = formatDateOnly(booking.checkIn);
      const checkOutIso = formatDateOnly(booking.checkOut);
      const refund = refundFor(rules, netPaid, checkInIso, nairobiToday());

      const updated = await this.bookings.move(booking.id, 'CANCELLED', {
        userId: null,
        actor: 'GUEST',
      });

      await this.notices.tell('CANCELLED', updated.id, { refund });

      await this.notifications
        .notifyOrgStaff(booking.orgId, {
          kind: 'STAY_CANCELLED',
          title: `Guest cancelled ${updated.code}`,
          body: `${updated.guest?.name ?? 'Guest'} cancelled ${updated.listing.title} (${checkInIso}–${checkOutIso})`,
          actionUrl: `/app/bookings/${updated.id}`,
        })
        .catch(() => undefined);

      return { refund: refund.toString() };
    });
  }

  /** Phase 22, slice 2: guest taps "I've arrived" on their booking page. */
  async selfCheckInByToken(token: string, ip: string): Promise<{ status: BookingStatus }> {
    return this.runGuestSelfCheck(token, ip, 'in');
  }

  /** Phase 22, slice 2: guest taps "I've left" on their booking page. */
  async selfCheckOutByToken(token: string, ip: string): Promise<{ status: BookingStatus }> {
    return this.runGuestSelfCheck(token, ip, 'out');
  }

  /** Phase 22, slice 3: guest submits a review from their booking page. */
  async submitReviewByToken(token: string, dto: SubmitReviewDto, ip: string) {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);
    return this.reviews.submitForBooking(booking, dto);
  }

  private async runGuestSelfCheck(
    token: string,
    ip: string,
    direction: 'in' | 'out',
  ): Promise<{ status: BookingStatus }> {
    await this.rateLimit.hit({ key: `pub:booking:ip:${ip}`, limit: 60, windowSeconds: 60 });
    const booking = await this.findBookingByToken(token);

    return runWithContext(emptyContext({ orgId: booking.orgId }), async () => {
      const outcome = await this.db.$transaction(async (tx) => {
        // Lock the booking row so concurrent taps serialize and only one transitions/audits/notifies.
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${booking.id}::uuid FOR UPDATE`;

        const fresh = await tx.booking.findFirst({ where: { id: booking.id } });
        const site = await tx.hostSite.findUnique({
          where: { orgId: booking.orgId },
          select: { selfCheckIn: true, guestRegistration: true },
        });
        const reg =
          direction === 'in'
            ? await tx.guestRegistration.findUnique({
                where: { bookingId: booking.id },
                select: { completedAt: true },
              })
            : null;

        if (!fresh) {
          throw AppError.notFound('Booking');
        }

        if (!site?.selfCheckIn) {
          throw AppError.conflict(
            direction === 'in'
              ? 'Ask your host to check you in.'
              : 'Ask your host to check you out.',
            'SELF_CHECK_IN_OFF',
          );
        }

        if (direction === 'in' && fresh.status === 'CHECKED_IN') {
          return { moved: null, status: 'CHECKED_IN' as BookingStatus };
        }
        if (direction === 'out' && fresh.status === 'COMPLETED') {
          return { moved: null, status: 'COMPLETED' as BookingStatus };
        }

        const checkInIso = formatDateOnly(fresh.checkIn);
        const checkOutIso = formatDateOnly(fresh.checkOut);
        const state = selfCheckState({
          selfCheckIn: true,
          status: fresh.status,
          today: nairobiToday(),
          checkIn: checkInIso,
          checkOut: checkOutIso,
          owed: owedOn(fresh),
          registrationRequired: Boolean(site.guestRegistration),
          registrationComplete: Boolean(reg?.completedAt),
        })!;

        if (direction === 'in') {
          if (!state.canArrive) {
            const code = state.arriveRefusal!;
            throw AppError.conflict(selfCheckRefusalMessage(code, checkInIso), code);
          }
          const moved = await this.bookings.move(
            fresh.id,
            'CHECKED_IN',
            { userId: null, actor: 'GUEST' },
            tx,
          );
          return { moved, status: moved.status };
        }

        if (!state.canLeave) {
          const code = state.leaveRefusal!;
          throw AppError.conflict(selfCheckRefusalMessage(code, checkInIso), code);
        }
        const moved = await this.bookings.completeStayWithCleaning(
          fresh.id,
          booking.orgId,
          { userId: null, actor: 'GUEST' },
          tx,
        );
        return { moved, status: moved.status };
      });

      if (outcome.moved) {
        const guestName = outcome.moved.guest?.name ?? 'Guest';
        const listingTitle = outcome.moved.listing.title;
        const notice =
          direction === 'in'
            ? {
                kind: 'STAY_SELF_CHECK_IN',
                title: `Guest checked in: ${outcome.moved.code}`,
                body: `${guestName} checked in to ${listingTitle}.`,
                actionUrl: `/app/bookings/${outcome.moved.id}`,
              }
            : {
                kind: 'STAY_SELF_CHECK_OUT',
                title: `Guest checked out: ${outcome.moved.code}`,
                body: `${guestName} checked out of ${listingTitle}. The cleaning task is open.`,
                actionUrl: `/app/bookings/${outcome.moved.id}`,
              };
        await this.notifications
          .notifyOrgStaff(booking.orgId, notice)
          .catch((err) =>
            this.log.warn(
              { err, bookingId: outcome.moved!.id, direction },
              'Self check-in/out staff notice failed',
            ),
          );
      }

      return { status: outcome.status };
    });
  }

  private cachedIndex: { html: string; expiresAt: number } | null = null;

  private async loadIndexHtml(): Promise<string> {
    const now = Date.now();
    if (this.cachedIndex && this.cachedIndex.expiresAt > now) {
      return this.cachedIndex.html;
    }
    const url = this.env.WEB_INDEX_URL?.trim();
    if (!url) {
      return DEFAULT_INDEX_HTML;
    }
    try {
      const res = await fetch(url);
      if (!res.ok) return DEFAULT_INDEX_HTML;
      const html = await res.text();
      if (!html.trim()) return DEFAULT_INDEX_HTML;
      this.cachedIndex = { html, expiresAt: now + 60_000 };
      return html;
    } catch {
      return DEFAULT_INDEX_HTML;
    }
  }

  /**
   * Phase 22: the house manual once the stay is confirmed, and the door code only from
   * check-in day to check-out day with nothing left to pay. Otherwise a note says when.
   */
  private arrivalExtras(
    booking: {
      orgId: string;
      listing: { houseManual: string | null; accessCodeEnc: Uint8Array | null };
    },
    confirmed: boolean,
    checkIn: string,
    checkOut: string,
    owed: bigint,
    registrationRequired = false,
    registrationComplete = false,
  ): { houseManual: string | null; accessCode: string | null; accessCodeNote: string | null } {
    const houseManual = confirmed ? booking.listing.houseManual : null;
    const code = doorCodeState({
      confirmed,
      hasAccessCode: Boolean(booking.listing.accessCodeEnc),
      today: todayInNairobi(),
      checkIn,
      checkOut,
      owed,
      registrationRequired,
      registrationComplete,
    });
    if (!code.show) {
      return { houseManual, accessCode: null, accessCodeNote: code.note };
    }
    return {
      houseManual,
      accessCode: openAccessCode(this.cipher, booking.listing.accessCodeEnc!, booking.orgId),
      accessCodeNote: null,
    };
  }

  /**
   * A listing's calendar feed (phase 20): its unit's stays and blocks that hold the dates
   * (the same statuses as the no-overlap rule), from 30 days ago on. The token is compared in
   * constant time; a wrong one is "not found", like a missing listing.
   */
  async icalFeed(listingId: string, token: string, skip?: string): Promise<string> {
    return withoutOrgScope(async () => {
      const listing = await this.prisma.listing.findUnique({
        where: { id: listingId },
        select: { id: true, orgId: true, icalToken: true, title: true, unitId: true },
      });
      const expected = Buffer.from(listing?.icalToken ?? '');
      const given = Buffer.from(token);
      if (
        !listing?.icalToken ||
        expected.length !== given.length ||
        !timingSafeEqual(expected, given)
      ) {
        throw AppError.notFound('Calendar');
      }

      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      let skipFeedId: string | null = null;
      if (skip && uuidRe.test(skip)) {
        const feed = await this.prisma.calendarFeed.findFirst({
          where: { id: skip, orgId: listing.orgId, listingId: listing.id },
          select: { id: true },
        });
        skipFeedId = feed?.id ?? null;
      }

      const since = parseDateOnly(formatDateOnly(addDays(parseDateOnly(todayInNairobi()), -30)));
      const rows = await this.prisma.booking.findMany({
        where: {
          unitId: listing.unitId,
          status: { in: ['HELD', 'REQUESTED', 'CONFIRMED', 'CHECKED_IN'] },
          checkOut: { gte: since },
          ...(skipFeedId
            ? {
                NOT: {
                  kind: 'EXTERNAL',
                  externalEvent: { is: { feedId: skipFeedId } },
                },
              }
            : {}),
        },
        orderBy: { checkIn: 'asc' },
        select: { id: true, checkIn: true, checkOut: true, kind: true },
      });
      return buildIcs({
        calendarName: listing.title,
        now: new Date(),
        ranges: rows.map((b) => ({ id: b.id, from: b.checkIn, to: b.checkOut, kind: b.kind })),
      });
    });
  }

  async renderSiteHtml(host: string, rawPath: string): Promise<string> {
    return (await this.renderSitePage(host, rawPath)).html;
  }

  async renderSitePage(
    host: string,
    rawPath: string,
  ): Promise<{ html: string; embedFrameAncestors: string | null }> {
    const slug = siteSlugFromHost(host ?? '', this.env.SITE_DOMAIN);
    if (!slug) {
      throw AppError.notFound('Site');
    }

    const indexHtml = await this.loadIndexHtml();
    const cleanHost = host.trim().toLowerCase();
    const cleanPath = rawPath?.startsWith('/') ? rawPath : `/${rawPath ?? ''}`;
    const scheme = cleanHost.includes('localhost') ? 'http' : 'https';
    const fullUrl = `${scheme}://${cleanHost}${cleanPath}`;

    try {
      const resolved = await this.resolveSite(slug);
      if (resolved.kind === 'redirect') {
        return { html: indexHtml, embedFrameAncestors: null };
      }
      const { site } = resolved;
      const biz = site.businessName || site.organization.name;

      if (site.organization.kind !== 'HOST') {
        const embedFrameAncestors = isEmbedPath(rawPath)
          ? site.embedOrigins.length > 0
            ? site.embedOrigins.join(' ')
            : "'none'"
          : null;

        const rentMatch = /^\/rent\/([0-9a-f-]{36})(?:\/|$)/i.exec(cleanPath);
        if (rentMatch) {
          const vacancy = await withoutOrgScope(() =>
            this.prisma.vacancy.findFirst({
              where: {
                id: rentMatch[1],
                orgId: site.orgId,
                status: 'PUBLISHED',
              },
              include: {
                photos: {
                  orderBy: { position: 'asc' },
                  take: 1,
                  select: { uploadId: true },
                },
              },
            }),
          );
          if (vacancy) {
            const coverId = vacancy.photos[0]?.uploadId ?? null;
            const desc =
              vacancy.description?.trim() ||
              site.about?.trim() ||
              `${vacancy.title} for rent with ${biz}`;
            return {
              html: injectMeta(indexHtml, {
                title: `${vacancy.title} · ${biz}`,
                description: desc,
                image: coverId
                  ? `${scheme}://${cleanHost}/api/v1/public/photos/${coverId}?w=1024`
                  : null,
                url: fullUrl,
              }),
              embedFrameAncestors,
            };
          }
        }

        const firstVacancy = await withoutOrgScope(() =>
          this.prisma.vacancy.findFirst({
            where: {
              orgId: site.orgId,
              status: 'PUBLISHED',
            },
            orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
            include: {
              photos: {
                orderBy: { position: 'asc' },
                take: 1,
                select: { uploadId: true },
              },
            },
          }),
        );
        const coverId = firstVacancy?.photos[0]?.uploadId ?? site.logoUploadId ?? null;
        return {
          html: injectMeta(indexHtml, {
            title: biz,
            description: site.about?.trim() || `Homes for rent with ${biz}`,
            image: coverId
              ? `${scheme}://${cleanHost}/api/v1/public/photos/${coverId}?w=1024`
              : null,
            url: fullUrl,
          }),
          embedFrameAncestors,
        };
      }

      const unitMatch = /^\/u\/([0-9a-f-]{36})(?:\/|$)/i.exec(cleanPath);
      if (unitMatch) {
        const listing = await withoutOrgScope(() =>
          this.prisma.listing.findFirst({
            where: {
              id: unitMatch[1],
              orgId: site.orgId,
              published: true,
            },
            include: {
              photos: {
                orderBy: { position: 'asc' },
                take: 1,
                select: { uploadId: true },
              },
            },
          }),
        );
        if (listing) {
          const coverId = listing.photos[0]?.uploadId ?? null;
          const desc =
            listing.description?.trim() || site.about?.trim() || `Book ${listing.title} at ${biz}`;
          return {
            html: injectMeta(indexHtml, {
              title: `${listing.title} · ${biz}`,
              description: desc,
              image: coverId
                ? `${scheme}://${cleanHost}/api/v1/public/photos/${coverId}?w=1024`
                : null,
              url: fullUrl,
            }),
            embedFrameAncestors: null,
          };
        }
      }

      const firstListing = await withoutOrgScope(() =>
        this.prisma.listing.findFirst({
          where: {
            orgId: site.orgId,
            published: true,
          },
          orderBy: { createdAt: 'asc' },
          include: {
            photos: {
              orderBy: { position: 'asc' },
              take: 1,
              select: { uploadId: true },
            },
          },
        }),
      );
      const coverId = firstListing?.photos[0]?.uploadId ?? site.logoUploadId ?? null;
      return {
        html: injectMeta(indexHtml, {
          title: biz,
          description: site.about?.trim() || `Book directly with ${biz}`,
          image: coverId ? `${scheme}://${cleanHost}/api/v1/public/photos/${coverId}?w=1024` : null,
          url: fullUrl,
        }),
        embedFrameAncestors: null,
      };
    } catch {
      return { html: indexHtml, embedFrameAncestors: null };
    }
  }
}

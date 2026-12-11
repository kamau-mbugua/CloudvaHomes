import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  emptyContext,
  runWithContext,
  withoutOrgScope,
} from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { BookingStatus, GuestIdDocument } from '../../../generated/prisma/client.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { todayInNairobi } from '../../billing/billing-math.js';
import { UploadsService } from '../../files/uploads.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { IdNumbers } from '../../portfolio/id-numbers.js';
import { propertyScope } from '../../portfolio/property-scope.js';
import {
  GUEST_ID_RETENTION_DAYS,
  canEditRegistration,
  isRegistrationComplete,
  registrationPrivacyNotice,
  validateRegistrationInput,
  type RegistrationFormInput,
} from '../rules/registration.js';
import { assertHostOrg } from '../host-org.js';

const DAY_MS = 86_400_000;

export interface RegistrationPersonView {
  id: string;
  position: number;
  name: string;
  document: GuestIdDocument | null;
  nationality: string | null;
  idNumber: string | null;
  hasPhoto: boolean;
  photoUploadId?: string | null;
}

export interface StaffRegistrationView {
  completedAt: string | null;
  arrivalTime: string | null;
  carPlate: string | null;
  rulesAcceptedAt: string | null;
  people: RegistrationPersonView[];
}

export interface PublicRegistrationView {
  required: boolean;
  editable: boolean;
  completedAt: string | null;
  guestIdPhotos: boolean;
  houseRules: string | null;
  privacyNotice: string;
  leadGuestName: string;
  arrivalTime: string | null;
  carPlate: string | null;
  rulesAcceptedAt: string | null;
  people: RegistrationPersonView[];
}

@Injectable()
export class GuestRegistrationService {
  private readonly log = new Logger(GuestRegistrationService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly ids: IdNumbers,
    private readonly uploads: UploadsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private carPlateContext(orgId: string, bookingId: string) {
    return `${orgId}:guest_registration.${bookingId}.carPlate`;
  }

  private encryptCarPlate(raw: string | null | undefined, orgId: string, bookingId: string) {
    const clean = raw?.trim() || '';
    if (!clean) return null;
    return this.cipher.encrypt(clean.toUpperCase(), this.carPlateContext(orgId, bookingId));
  }

  decryptCarPlate(
    enc: Uint8Array | null | undefined,
    orgId: string,
    bookingId: string,
  ): string | null {
    if (!enc) return null;
    return this.cipher.decrypt(enc, this.carPlateContext(orgId, bookingId));
  }

  /** Builds the guest-page registration payload for `GET /public/bookings/:token`. */
  async publicViewForBooking(
    booking: {
      id: string;
      orgId: string;
      status: BookingStatus;
      checkIn: Date;
      guests: number;
      guest: { name: string } | null;
    },
    site: {
      businessName?: string | null;
      guestRegistration: boolean;
      guestIdPhotos: boolean;
      houseRules: string | null;
      organization?: { name: string } | null;
    } | null,
    today = todayInNairobi(),
  ): Promise<PublicRegistrationView | null> {
    const reg = await withoutOrgScope(() =>
      this.prisma.guestRegistration.findUnique({
        where: { bookingId: booking.id },
        include: { people: { orderBy: { position: 'asc' } } },
      }),
    );

    const required = Boolean(site?.guestRegistration);
    const checkInIso = formatDateOnly(booking.checkIn);
    const editable = canEditRegistration(
      { status: booking.status, checkIn: checkInIso },
      required,
      today,
    );

    // If registration is off and nothing was ever saved, don't show a form on the guest page.
    if (!required && !reg) return null;
    // Only show when CONFIRMED (editable or after check-in) or once checked-in/completed with saved data.
    if (!editable && !reg) return null;

    const biz = site?.businessName || site?.organization?.name || 'Host';
    return {
      required,
      editable,
      completedAt: reg?.completedAt ? reg.completedAt.toISOString() : null,
      guestIdPhotos: Boolean(site?.guestIdPhotos),
      houseRules: site?.houseRules ?? null,
      privacyNotice: registrationPrivacyNotice(biz),
      leadGuestName: booking.guest?.name ?? '',
      arrivalTime: reg?.arrivalTime ?? null,
      carPlate: reg ? this.decryptCarPlate(reg.carPlateEnc, booking.orgId, booking.id) : null,
      rulesAcceptedAt: reg?.rulesAcceptedAt ? reg.rulesAcceptedAt.toISOString() : null,
      people: (reg?.people ?? []).map((p) => ({
        id: p.id,
        position: p.position,
        name: p.name,
        document: p.document,
        nationality: p.nationality,
        idNumber: this.ids.masked(p.idNumberHint),
        hasPhoto: Boolean(p.photoUploadId),
        photoUploadId: editable ? p.photoUploadId : undefined,
      })),
    };
  }

  /** Uploads one GUEST_ID photo for a booking via its public link token. */
  async uploadPhotoByToken(
    booking: { id: string; orgId: string; status: BookingStatus; checkIn: Date; guests: number },
    site: { guestRegistration: boolean } | null,
    file: { buffer: Buffer; size: number } | undefined,
  ) {
    const today = todayInNairobi();
    const checkInIso = formatDateOnly(booking.checkIn);
    if (
      !canEditRegistration(
        { status: booking.status, checkIn: checkInIso },
        Boolean(site?.guestRegistration),
        today,
      )
    ) {
      throw AppError.conflict(
        'Arrival details can no longer be changed for this booking.',
        'REGISTRATION_CLOSED',
      );
    }

    // Plan review change 5: cap unattached GUEST_ID uploads per booking in the last 24h.
    const since = new Date(Date.now() - DAY_MS);
    const unattachedCount = await withoutOrgScope(() =>
      this.prisma.upload.count({
        where: {
          orgId: booking.orgId,
          purpose: 'GUEST_ID',
          uploadedById: booking.id,
          attachedAt: null,
          createdAt: { gte: since },
        },
      }),
    );
    if (unattachedCount >= 2 * booking.guests) {
      throw AppError.fieldInvalid('file', 'Save your details before adding more photos');
    }

    return this.uploads.createForGuestId(booking.orgId, booking.id, file);
  }

  /** Replaces the whole pre-arrival form for a booking via its public link token. */
  async saveByToken(
    booking: {
      id: string;
      orgId: string;
      code: string;
      status: BookingStatus;
      checkIn: Date;
      guests: number;
      guest: { name: string } | null;
      listing: { title: string };
    },
    site: {
      businessName?: string | null;
      guestRegistration: boolean;
      guestIdPhotos: boolean;
      houseRules: string | null;
      organization?: { name: string } | null;
    } | null,
    dto: RegistrationFormInput,
  ): Promise<PublicRegistrationView> {
    const today = todayInNairobi();
    const checkInIso = formatDateOnly(booking.checkIn);
    if (
      !canEditRegistration(
        { status: booking.status, checkIn: checkInIso },
        Boolean(site?.guestRegistration),
        today,
      )
    ) {
      throw AppError.conflict(
        'Arrival details can no longer be changed for this booking.',
        'REGISTRATION_CLOSED',
      );
    }

    const issues = validateRegistrationInput(dto, { expectedGuests: booking.guests });
    if (issues.length > 0) throw AppError.validation(issues);

    const hasHouseRules = Boolean(site?.houseRules?.trim());
    const requirePhotos = Boolean(site?.guestIdPhotos);
    const now = new Date();

    const saved = await withoutOrgScope(() =>
      this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          { id: string; status: BookingStatus; checkIn: Date; guests: number }[]
        >`SELECT "id", "status", "checkIn", "guests" FROM "bookings" WHERE "id" = ${booking.id}::uuid FOR UPDATE`;
        const row = locked[0];
        if (
          !row ||
          !canEditRegistration(
            { status: row.status, checkIn: formatDateOnly(row.checkIn) },
            Boolean(site?.guestRegistration),
            today,
          )
        ) {
          throw AppError.conflict(
            'Arrival details can no longer be changed for this booking.',
            'REGISTRATION_CLOSED',
          );
        }

        const existing = await tx.guestRegistration.findUnique({
          where: { bookingId: booking.id },
          include: {
            people: {
              select: {
                position: true,
                name: true,
                idNumberEnc: true,
                idNumberHint: true,
                photoUploadId: true,
              },
            },
          },
        });
        const prevPhotoIds = new Set(
          (existing?.people ?? [])
            .map((p) => p.photoUploadId)
            .filter((x): x is string => Boolean(x)),
        );

        const requestedPhotoIds = dto.people
          .map((p) => p.photoUploadId)
          .filter((x): x is string => Boolean(x));

        if (requestedPhotoIds.length > 0) {
          const uploads = await tx.upload.findMany({
            where: {
              id: { in: requestedPhotoIds },
              orgId: booking.orgId,
              purpose: 'GUEST_ID',
              uploadedById: booking.id,
            },
            select: { id: true, attachedAt: true },
          });
          const byId = new Map(uploads.map((u) => [u.id, u]));
          for (let i = 0; i < dto.people.length; i++) {
            const pid = dto.people[i]!.photoUploadId;
            if (!pid) continue;
            const found = byId.get(pid);
            if (!found) {
              throw AppError.fieldInvalid(`people.${i}.photoUploadId`, 'Photo not found');
            }
            // If already attached, it must belong to this registration's previous version.
            if (found.attachedAt && !prevPhotoIds.has(pid)) {
              throw AppError.fieldInvalid(
                `people.${i}.photoUploadId`,
                'Photo is already attached elsewhere',
              );
            }
          }
        }

        const normalizedPeople = dto.people.map((p, idx) => {
          const name = (p.name ?? '').trim();
          const idNorm = this.ids.normalize(p.idNumber);
          let sealed = this.ids.seal(idNorm, booking.orgId, 'guest');
          if (!idNorm && p.keepIdNumber) {
            // The guest page only shows saved numbers masked, so an unchanged one is kept, for
            // the same guest only.
            const prev = existing?.people.find((x) => x.position === idx + 1);
            if (!prev?.idNumberEnc || prev.name.toLowerCase() !== name.toLowerCase()) {
              throw AppError.fieldInvalid(`people.${idx}.idNumber`, 'Enter the ID number');
            }
            sealed = { ...sealed, idNumberEnc: prev.idNumberEnc, idNumberHint: prev.idNumberHint };
          }
          const nat = p.nationality?.trim().toUpperCase() || null;
          return {
            orgId: booking.orgId,
            position: idx + 1,
            name,
            document: p.document ?? null,
            nationality: nat,
            idNumberEnc: sealed.idNumberEnc,
            idNumberHint: sealed.idNumberHint,
            photoUploadId: p.photoUploadId ?? null,
            hasIdNumber: Boolean(sealed.idNumberEnc),
            hasPhoto: Boolean(p.photoUploadId),
          };
        });

        const arrivalTime = dto.arrivalTime?.trim() || null;
        const rulesAccepted = Boolean(dto.rulesAccepted);
        const complete = isRegistrationComplete(
          {
            arrivalTime,
            rulesAccepted,
            people: normalizedPeople.map((p) => ({
              name: p.name,
              document: p.document,
              nationality: p.nationality,
              hasIdNumber: p.hasIdNumber,
              hasPhoto: p.hasPhoto,
            })),
          },
          { expectedGuests: row.guests, requirePhotos, hasHouseRules },
        );

        const carPlateEnc = this.encryptCarPlate(dto.carPlate, booking.orgId, booking.id);
        const rulesAcceptedAt = rulesAccepted ? (existing?.rulesAcceptedAt ?? now) : null;

        const reg = existing
          ? await tx.guestRegistration.update({
              where: { id: existing.id },
              data: {
                arrivalTime,
                carPlateEnc,
                rulesAcceptedAt,
                completedAt: complete ? (existing.completedAt ?? now) : null,
              },
            })
          : await tx.guestRegistration.create({
              data: {
                orgId: booking.orgId,
                bookingId: booking.id,
                arrivalTime,
                carPlateEnc,
                rulesAcceptedAt,
                completedAt: complete ? now : null,
              },
            });

        // Clear old rows first so unique (photoUploadId) doesn't conflict when re-attaching.
        await tx.guestRegistrationPerson.deleteMany({ where: { registrationId: reg.id } });
        if (normalizedPeople.length > 0) {
          await tx.guestRegistrationPerson.createMany({
            data: normalizedPeople.map((p) => ({
              orgId: p.orgId,
              registrationId: reg.id,
              position: p.position,
              name: p.name,
              document: p.document,
              nationality: p.nationality,
              idNumberEnc: p.idNumberEnc,
              idNumberHint: p.idNumberHint,
              photoUploadId: p.photoUploadId,
            })),
          });
        }

        const nextPhotoIds = new Set(requestedPhotoIds);
        const toAttach = requestedPhotoIds.filter((id) => !prevPhotoIds.has(id));
        const toRelease = [...prevPhotoIds].filter((id) => !nextPhotoIds.has(id));

        if (toAttach.length > 0) {
          await tx.upload.updateMany({
            where: { id: { in: toAttach }, orgId: booking.orgId },
            data: { attachedAt: now },
          });
        }
        if (toRelease.length > 0) {
          await tx.upload.updateMany({
            where: { id: { in: toRelease }, orgId: booking.orgId },
            data: { attachedAt: null, createdAt: new Date(0) },
          });
        }

        return { id: reg.id, complete };
      }),
    );

    // Plan review change 6: claim firstCompletedNotifiedAt atomically so concurrent saves notify once.
    if (saved.complete) {
      const claimed = await withoutOrgScope(() =>
        this.prisma.guestRegistration.updateMany({
          where: { id: saved.id, firstCompletedNotifiedAt: null },
          data: { firstCompletedNotifiedAt: new Date() },
        }),
      );
      if (claimed.count > 0) {
        await runWithContext(emptyContext({ orgId: booking.orgId }), () =>
          this.notifications
            .notifyOrgStaff(booking.orgId, {
              kind: 'STAY_ARRIVAL_DETAILS',
              title: `Arrival details in for ${booking.code}`,
              body: `${booking.guest?.name ?? 'Guest'} completed pre-arrival details for ${booking.listing.title}.`,
              actionUrl: `/app/bookings/${booking.id}`,
            })
            .catch((err) =>
              this.log.warn({ err, bookingId: booking.id }, 'Arrival details staff notice failed'),
            ),
        );
      }
    }

    const view = await this.publicViewForBooking(booking, site, today);
    return view!;
  }

  /** Formats a registration record for staff views (masked or full). */
  formatForStaff(
    reg: {
      bookingId: string;
      orgId: string;
      completedAt: Date | null;
      arrivalTime: string | null;
      carPlateEnc: Uint8Array | null;
      rulesAcceptedAt: Date | null;
      people: Array<{
        id: string;
        position: number;
        name: string;
        document: GuestIdDocument | null;
        nationality: string | null;
        idNumberEnc: Uint8Array | null;
        idNumberHint: string | null;
        photoUploadId: string | null;
      }>;
    },
    fullIds: boolean,
  ): StaffRegistrationView {
    return {
      completedAt: reg.completedAt ? reg.completedAt.toISOString() : null,
      arrivalTime: reg.arrivalTime,
      carPlate: this.decryptCarPlate(reg.carPlateEnc, reg.orgId, reg.bookingId),
      rulesAcceptedAt: reg.rulesAcceptedAt ? reg.rulesAcceptedAt.toISOString() : null,
      people: reg.people.map((p) => ({
        id: p.id,
        position: p.position,
        name: p.name,
        document: p.document,
        nationality: p.nationality,
        idNumber: fullIds
          ? this.ids.reveal(p.idNumberEnc, reg.orgId, 'guest')
          : this.ids.masked(p.idNumberHint),
        hasPhoto: Boolean(p.photoUploadId),
      })),
    };
  }

  /** Staff endpoint: GET /host/bookings/:id/registration?ids=masked|full */
  async getForStaff(bookingId: string, idsMode: 'masked' | 'full' = 'masked') {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const full = idsMode === 'full';
    if (full && !ctx.permissions.has('guests:update')) {
      throw AppError.forbidden(
        'FULL_IDS_FORBIDDEN',
        'Only people who can edit guests can view full ID numbers',
      );
    }

    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, property: propertyScope() },
      select: {
        id: true,
        orgId: true,
        code: true,
        guestRegistration: {
          include: { people: { orderBy: { position: 'asc' } } },
        },
      },
    });
    if (!booking) throw AppError.notFound('Booking');

    if (full) {
      await this.audit.record({
        action: 'guest_registration.view_ids',
        entity: 'booking',
        entityId: booking.id,
        after: { code: booking.code },
      });
    }

    if (!booking.guestRegistration) return null;
    return this.formatForStaff(booking.guestRegistration, full);
  }

  /** Staff endpoint: GET /host/bookings/:id/registration/photos/:personId */
  async getPhotoForStaff(bookingId: string, personId: string) {
    const ctx = orgContext();
    await assertHostOrg(this.db, ctx.orgId);

    const booking = await this.db.booking.findFirst({
      where: { id: bookingId, property: propertyScope() },
      select: {
        id: true,
        orgId: true,
        code: true,
        guestRegistration: {
          select: {
            id: true,
            people: {
              where: { id: personId },
              select: { id: true, position: true, photoUploadId: true },
            },
          },
        },
      },
    });
    if (!booking) throw AppError.notFound('Booking');
    const person = booking.guestRegistration?.people[0];
    if (!person?.photoUploadId) throw AppError.notFound('Photo');

    const content = await this.uploads.guestIdPhotoContent(booking.orgId, person.photoUploadId);
    await this.audit.record({
      action: 'guest_registration.view_photo',
      entity: 'booking',
      entityId: booking.id,
      after: { code: booking.code, position: person.position },
    });
    return content;
  }

  /**
   * Daily 07:00 purge (§9 + Plan review change 4):
   * Clears ID numbers, ID photos (and releases their uploads), and car plates for all
   * registrations whose booking's check-out was 90+ days ago, regardless of booking status.
   * Keeps names and arrival time. Audited once per run with counts only.
   */
  async purgeExpired(
    today: string = todayInNairobi(),
  ): Promise<{ registrations: number; people: number; photos: number }> {
    const cutoffDate = new Date(parseDateOnly(today).getTime() - GUEST_ID_RETENTION_DAYS * DAY_MS);

    let registrationsCleared = 0;
    let peopleCleared = 0;
    let photosReleased = 0;

    await withoutOrgScope(async () => {
      const due = await this.prisma.guestRegistration.findMany({
        where: {
          booking: { checkOut: { lte: cutoffDate } },
          OR: [
            { carPlateEnc: { not: null } },
            {
              people: {
                some: {
                  OR: [
                    { idNumberEnc: { not: null } },
                    { idNumberHint: { not: null } },
                    { photoUploadId: { not: null } },
                  ],
                },
              },
            },
          ],
        },
        select: {
          id: true,
          carPlateEnc: true,
          people: {
            where: {
              OR: [
                { idNumberEnc: { not: null } },
                { idNumberHint: { not: null } },
                { photoUploadId: { not: null } },
              ],
            },
            select: { id: true, photoUploadId: true },
          },
        },
      });

      if (due.length === 0) return;

      const regIds = due.map((r) => r.id);
      const personIds = due.flatMap((r) => r.people.map((p) => p.id));
      const photoIds = due
        .flatMap((r) => r.people.map((p) => p.photoUploadId))
        .filter((x): x is string => Boolean(x));

      await this.prisma.$transaction(async (tx) => {
        await tx.guestRegistration.updateMany({
          where: { id: { in: regIds } },
          data: { carPlateEnc: null },
        });
        if (personIds.length > 0) {
          await tx.guestRegistrationPerson.updateMany({
            where: { id: { in: personIds } },
            data: { idNumberEnc: null, idNumberHint: null, photoUploadId: null },
          });
        }
        if (photoIds.length > 0) {
          await tx.upload.updateMany({
            where: { id: { in: photoIds } },
            data: { attachedAt: null, createdAt: new Date(0) },
          });
        }
      });

      registrationsCleared = regIds.length;
      peopleCleared = personIds.length;
      photosReleased = photoIds.length;
    });

    await this.audit.record({
      action: 'guest_registration.purge',
      entity: 'guest_registration',
      entityId: null,
      orgId: null,
      actorId: null,
      after: {
        registrations: registrationsCleared,
        people: peopleCleared,
        photos: photosReleased,
      },
    });

    return {
      registrations: registrationsCleared,
      people: peopleCleared,
      photos: photosReleased,
    };
  }
}

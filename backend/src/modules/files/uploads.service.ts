import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { withoutOrgScope } from '../../common/context/request-context.js';
import { AppError } from '../../common/errors/app-error.js';
import { ObjectStorage, sniffType } from '../../common/storage/object-storage.js';
import type { Upload, UploadPurpose } from '../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { orgContext } from '../auth/decorators.js';
import { readGateSettings } from '../gate/gate-settings.js';
import { propertyScope, unitScope } from '../portfolio/property-scope.js';
import { makePhotoVariant, type PhotoWidth, photoVariantKey } from './photo-variants.js';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTO_UPLOAD_BYTES = 5 * 1024 * 1024;
const IMAGE_ONLY_PURPOSES = new Set<UploadPurpose>([
  'LISTING_PHOTO',
  'SITE_LOGO',
  'VACANCY_PHOTO',
  'WALK_IN_PHOTO',
  'GUEST_ID',
]);

/** Who may upload / read each kind of file (any one of the permissions). */
const UPLOAD_PERMS: Record<UploadPurpose, string[]> = {
  EXPENSE_RECEIPT: ['expenses:create', 'expenses:update'],
  METER_PHOTO: ['meters:create', 'meters:update'],
  MAINTENANCE_PHOTO: ['maintenance:create', 'maintenance:update'],
  LEASE_DOCUMENT: ['tenancies:create', 'tenancies:update', 'tenants:create', 'tenants:update'],
  INSPECTION_PHOTO: ['tenancies:update'],
  INSPECTION_REPORT: ['tenancies:update'],
  LISTING_PHOTO: ['listings:create', 'listings:update'],
  SITE_LOGO: ['site:update'],
  VACANCY_PHOTO: ['vacancies:update'],
  APPLICANT_DOCUMENT: ['applicants:update'],
  ESTATE_DOCUMENT: ['properties:update'],
  WALK_IN_PHOTO: ['gate:record'],
  GUEST_ID: ['guests:update'],
};

export function toUpload(u: Upload) {
  return {
    id: u.id,
    purpose: u.purpose,
    contentType: u.contentType,
    size: u.size,
    createdAt: u.createdAt,
  };
}

/** Private files: stored once, attached once, served only after a permission check. */
@Injectable()
export class UploadsService {
  private readonly log = new Logger(UploadsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  async create(purpose: UploadPurpose, file: { buffer: Buffer; size: number } | undefined) {
    const ctx = orgContext();
    if (!UPLOAD_PERMS[purpose].some((p) => ctx.permissions.has(p))) throw AppError.forbidden();
    if (purpose === 'WALK_IN_PHOTO') {
      const org = await this.db.organization.findUnique({
        where: { id: ctx.orgId },
        select: { settings: true },
      });
      if (!readGateSettings(org?.settings).visitorPhotos) {
        throw AppError.conflict(
          'Visitor photos are switched off for this organisation.',
          'VISITOR_PHOTOS_OFF',
        );
      }
    }
    if (!file?.size) throw AppError.fieldInvalid('file', 'Choose a file');
    if (IMAGE_ONLY_PURPOSES.has(purpose) && file.size > MAX_PHOTO_UPLOAD_BYTES) {
      throw AppError.fieldInvalid('file', 'Photos must be 5 MB or smaller');
    }
    const contentType = sniffType(file.buffer);
    if (!contentType) {
      throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a photo (JPEG, PNG or WebP) or a PDF');
    }
    if (IMAGE_ONLY_PURPOSES.has(purpose) && contentType === 'application/pdf') {
      throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a photo (JPEG, PNG or WebP)');
    }
    const id = randomUUID();
    const key = `org/${ctx.orgId}/${purpose.toLowerCase()}/${id}`;
    await this.storage.put(key, file.buffer, contentType);
    const row = await this.db.upload.create({
      data: {
        orgId: ctx.orgId,
        purpose,
        key,
        contentType,
        size: file.size,
        sha256: createHash('sha256').update(file.buffer).digest('hex'),
        uploadedById: ctx.userId,
      },
    });
    return toUpload(row);
  }

  /**
   * Stores a server-generated document (such as a signed inspection PDF) unattached before the
   * owning transaction runs. If the transaction rolls back, daily clean-up deletes it.
   */
  async storeGenerated(
    purpose: UploadPurpose,
    contentType: string,
    buffer: Buffer,
  ): Promise<{ id: string; sha256: string }> {
    const ctx = orgContext();
    const id = randomUUID();
    const key = `org/${ctx.orgId}/${purpose.toLowerCase()}/${id}`;
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    await this.storage.put(key, buffer, contentType);
    const row = await this.db.upload.create({
      data: {
        orgId: ctx.orgId,
        purpose,
        key,
        contentType,
        size: buffer.length,
        sha256,
        uploadedById: ctx.userId,
      },
    });
    return { id: row.id, sha256 };
  }

  /** Unauthenticated upload for a vendor holding a valid job link token (phase 19). */
  async createForVendor(
    orgId: string,
    uploadedById: string,
    file: { buffer: Buffer; size: number } | undefined,
  ) {
    if (!file?.size) throw AppError.fieldInvalid('file', 'Choose a file');
    if (file.size > MAX_PHOTO_UPLOAD_BYTES) {
      throw AppError.fieldInvalid('file', 'Photos must be 5 MB or smaller');
    }
    const contentType = sniffType(file.buffer);
    if (!contentType || contentType === 'application/pdf') {
      throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a photo (JPEG, PNG or WebP)');
    }
    const id = randomUUID();
    const key = `org/${orgId}/maintenance_photo/${id}`;
    await this.storage.put(key, file.buffer, contentType);
    const row = await withoutOrgScope(() =>
      this.prisma.upload.create({
        data: {
          orgId,
          purpose: 'MAINTENANCE_PHOTO',
          key,
          contentType,
          size: file.size,
          sha256: createHash('sha256').update(file.buffer).digest('hex'),
          uploadedById,
        },
      }),
    );
    return toUpload(row);
  }

  /** Unauthenticated upload for an applicant holding a valid application link token (phase 15). */
  async createForApplicant(
    orgId: string,
    uploadedById: string,
    file: { buffer: Buffer; size: number } | undefined,
  ) {
    if (!file?.size) throw AppError.fieldInvalid('file', 'Choose a file');
    if (file.size > MAX_UPLOAD_BYTES) {
      throw AppError.fieldInvalid('file', 'Files must be 10 MB or smaller');
    }
    const contentType = sniffType(file.buffer);
    if (!contentType) {
      throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a photo (JPEG, PNG or WebP) or a PDF');
    }
    const id = randomUUID();
    const key = `org/${orgId}/applicant_document/${id}`;
    await this.storage.put(key, file.buffer, contentType);
    const row = await withoutOrgScope(() =>
      this.prisma.upload.create({
        data: {
          orgId,
          purpose: 'APPLICANT_DOCUMENT',
          key,
          contentType,
          size: file.size,
          sha256: createHash('sha256').update(file.buffer).digest('hex'),
          uploadedById,
        },
      }),
    );
    return toUpload(row);
  }

  /** Unauthenticated ID photo upload for a guest holding a valid booking link token (phase 22). */
  async createForGuestId(
    orgId: string,
    bookingId: string,
    file: { buffer: Buffer; size: number } | undefined,
  ) {
    if (!file?.size) throw AppError.fieldInvalid('file', 'Choose a photo');
    if (file.size > MAX_PHOTO_UPLOAD_BYTES) {
      throw AppError.fieldInvalid('file', 'Photos must be 5 MB or smaller');
    }
    const contentType = sniffType(file.buffer);
    if (!contentType || contentType === 'application/pdf') {
      throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a photo (JPEG, PNG or WebP)');
    }
    const id = randomUUID();
    const key = `org/${orgId}/guest_id/${id}`;
    await this.storage.put(key, file.buffer, contentType);
    const row = await withoutOrgScope(() =>
      this.prisma.upload.create({
        data: {
          orgId,
          purpose: 'GUEST_ID',
          key,
          contentType,
          size: file.size,
          sha256: createHash('sha256').update(file.buffer).digest('hex'),
          uploadedById: bookingId,
        },
      }),
    );
    return toUpload(row);
  }

  /** Serves an attached guest ID photo belonging to `orgId` after the caller verified booking access. */
  async guestIdPhotoContent(orgId: string, uploadId: string) {
    return withoutOrgScope(async () => {
      const u = await this.prisma.upload.findFirst({
        where: { id: uploadId, orgId, purpose: 'GUEST_ID', attachedAt: { not: null } },
      });
      if (!u) throw AppError.notFound('Photo');
      return { upload: u, data: await this.storage.get(u.key) };
    });
  }

  /** Serves a photo attached to a specific maintenance request (either problem or vendor photo). */
  async vendorJobPhotoContent(orgId: string, uploadId: string, allowedUploadIds: string[]) {
    if (!allowedUploadIds.includes(uploadId)) throw AppError.notFound('Photo');
    return withoutOrgScope(async () => {
      const u = await this.prisma.upload.findFirst({
        where: { id: uploadId, orgId, purpose: 'MAINTENANCE_PHOTO' },
      });
      if (!u) throw AppError.notFound('Photo');
      return { upload: u, data: await this.storage.get(u.key) };
    });
  }

  /** Serves an attached walk-in photo belonging to `orgId` after the caller verified walk-in access. */
  async walkInPhotoContent(orgId: string, uploadId: string) {
    return withoutOrgScope(async () => {
      const u = await this.prisma.upload.findFirst({
        where: { id: uploadId, orgId, purpose: 'WALK_IN_PHOTO', attachedAt: { not: null } },
      });
      if (!u) throw AppError.notFound('Photo');
      return { upload: u, data: await this.storage.get(u.key) };
    });
  }

  /** Serves an attached frozen lease PDF belonging to `orgId` after verifying request access. */
  async signatureRequestPdfContent(orgId: string, uploadId: string) {
    return withoutOrgScope(async () => {
      const u = await this.prisma.upload.findFirst({
        where: { id: uploadId, orgId, purpose: 'LEASE_DOCUMENT', attachedAt: { not: null } },
      });
      if (!u) throw AppError.notFound('Document');
      return { upload: u, data: await this.storage.get(u.key) };
    });
  }

  /**
   * Marks an upload as used by a record, in the record's transaction. It must be this
   * organisation's, of the right purpose, and not attached to anything yet.
   */
  async attach(tx: Tx, id: string, purpose: UploadPurpose, field: string): Promise<void> {
    const { count } = await tx.upload.updateMany({
      where: { id, purpose, attachedAt: null },
      data: { attachedAt: new Date() },
    });
    if (!count) {
      throw new AppError(
        422,
        'UPLOAD_INVALID',
        'That file can’t be attached here. Upload it again.',
        [{ field, message: 'That file can’t be attached here. Upload it again.' }],
      );
    }
  }

  /** The file, if the caller may see the record it belongs to (or uploaded it and it's unattached). */
  async content(id: string) {
    const ctx = orgContext();
    const u = await this.db.upload.findUnique({ where: { id } });
    if (!u) throw AppError.notFound('File');
    if (!(await this.canRead(u, ctx.userId, ctx.permissions))) throw AppError.notFound('File');
    return { upload: u, data: await this.storage.get(u.key) };
  }

  /** Serves an attached ESTATE_DOCUMENT after the caller's ownership has been verified. */
  async estateDocumentFile(id: string) {
    const u = await this.db.upload.findFirst({
      where: { id, purpose: 'ESTATE_DOCUMENT', attachedAt: { not: null } },
    });
    if (!u) throw AppError.notFound('Document');
    return { upload: u, data: await this.storage.get(u.key) };
  }

  /** Public site photo: published LISTING_PHOTO, published VACANCY_PHOTO, or published SITE_LOGO. */
  async publicPhotoContent(id: string) {
    return withoutOrgScope(async () => {
      const u = await this.prisma.upload.findUnique({ where: { id } });
      if (!u || !u.attachedAt) throw AppError.notFound('Photo');
      if (u.purpose === 'LISTING_PHOTO') {
        const count = await this.prisma.listingPhoto.count({
          where: { uploadId: u.id, listing: { published: true } },
        });
        if (!count) throw AppError.notFound('Photo');
      } else if (u.purpose === 'VACANCY_PHOTO') {
        const count = await this.prisma.vacancyPhoto.count({
          where: {
            uploadId: u.id,
            vacancy: {
              status: 'PUBLISHED',
              unit: {
                property: {
                  organization: {
                    status: { notIn: ['SUSPENDED', 'CLOSED'] },
                    hostSite: { is: { published: true } },
                  },
                },
              },
            },
          },
        });
        if (!count) throw AppError.notFound('Photo');
      } else if (u.purpose === 'SITE_LOGO') {
        const count = await this.prisma.hostSite.count({
          where: { logoUploadId: u.id, published: true },
        });
        if (!count) throw AppError.notFound('Photo');
      } else {
        throw AppError.notFound('Photo');
      }
      return { upload: u, data: await this.storage.get(u.key) };
    });
  }

  /**
   * A smaller WebP copy of a public photo (same access rules as publicPhotoContent). Made from
   * the original on first request and stored next to it; later requests read the stored copy.
   */
  async publicPhotoVariant(id: string, width: PhotoWidth) {
    const { upload, data } = await this.publicPhotoContent(id);
    return this.variantOf(upload, data, width);
  }

  /** A smaller WebP copy of a photo the caller may read (listing photos and logos only; never walk-in photos). */
  async contentVariant(id: string, width: PhotoWidth) {
    const { upload, data } = await this.content(id);
    if (!IMAGE_ONLY_PURPOSES.has(upload.purpose) || upload.purpose === 'WALK_IN_PHOTO') {
      return { data, contentType: upload.contentType, resized: false };
    }
    return this.variantOf(upload, data, width);
  }

  private async variantOf(upload: Upload, data: Buffer, width: PhotoWidth) {
    const key = photoVariantKey(upload.key, width);
    try {
      return { data: await this.storage.get(key), contentType: 'image/webp', resized: true };
    } catch {
      // Not made yet: make and store it. A photo sharp can't read is served as the original.
    }
    try {
      const variant = await makePhotoVariant(data, width);
      await this.storage.put(key, variant, 'image/webp');
      return { data: variant, contentType: 'image/webp', resized: true };
    } catch {
      return { data, contentType: upload.contentType, resized: false };
    }
  }

  private async canRead(u: Upload, userId: string, perms: ReadonlySet<string>): Promise<boolean> {
    if (!u.attachedAt) return u.uploadedById === userId;
    if (u.purpose === 'EXPENSE_RECEIPT') {
      if (!perms.has('expenses:view')) return false;
      return !!(await this.db.expense.count({
        where: { receiptUploadId: u.id, property: propertyScope() },
      }));
    }
    if (u.purpose === 'MAINTENANCE_PHOTO') {
      if (!perms.has('maintenance:view')) return false;
      return !!(await this.db.maintenanceRequest.count({
        where: {
          unit: unitScope(),
          OR: [
            { photoUploadIds: { has: u.id } },
            { vendorPhotoUploadIds: { has: u.id } },
            { workOrders: { some: { photoUploadIds: { has: u.id } } } },
          ],
        },
      }));
    }
    if (u.purpose === 'INSPECTION_PHOTO') {
      if (!perms.has('tenancies:view') && !perms.has('tenants:view')) return false;
      return !!(await this.db.inspection.count({
        where: { photoUploadIds: { has: u.id }, tenancy: { unit: unitScope() } },
      }));
    }
    if (u.purpose === 'INSPECTION_REPORT') {
      if (!perms.has('tenancies:view') && !perms.has('tenants:view')) return false;
      return !!(await this.db.signature.count({
        where: { documentUploadId: u.id, tenancy: { unit: unitScope() } },
      }));
    }
    if (u.purpose === 'LEASE_DOCUMENT') {
      if (!perms.has('tenancies:view') && !perms.has('tenants:view')) return false;
      return !!(await this.db.tenancy.count({
        where: { leaseUploadId: u.id, unit: unitScope() },
      }));
    }
    if (u.purpose === 'LISTING_PHOTO') {
      if (!perms.has('listings:view')) return false;
      return !!(await this.db.listingPhoto.count({
        where: { uploadId: u.id, listing: { property: propertyScope() } },
      }));
    }
    if (u.purpose === 'VACANCY_PHOTO') {
      if (!perms.has('vacancies:view')) return false;
      return !!(await this.db.vacancyPhoto.count({
        where: { uploadId: u.id, vacancy: { property: propertyScope() } },
      }));
    }
    if (u.purpose === 'APPLICANT_DOCUMENT') {
      if (!perms.has('applicants:view')) return false;
      return !!(await this.db.applicantDocument.count({
        where: { uploadId: u.id, applicant: { property: propertyScope() } },
      }));
    }
    if (u.purpose === 'ESTATE_DOCUMENT') {
      if (!perms.has('properties:view')) return false;
      return !!(await this.db.estateDocument.count({
        where: { uploadId: u.id, property: propertyScope() },
      }));
    }
    if (u.purpose === 'SITE_LOGO') {
      if (!perms.has('site:view')) return false;
      return !!(await this.db.hostSite.count({
        where: { logoUploadId: u.id },
      }));
    }
    if (u.purpose === 'WALK_IN_PHOTO') {
      if (!perms.has('gate:view') && !perms.has('gate:record')) return false;
      return !!(await this.db.walkIn.count({
        where: { photoUploadId: u.id, property: propertyScope() },
      }));
    }
    if (!perms.has('meters:view')) return false;
    return !!(await this.db.meterReading.count({
      where: { photoUploadId: u.id, meter: { unit: unitScope() } },
    }));
  }

  /** Scheduled: files uploaded more than a day ago and never attached are deleted. */
  async cleanup(now = Date.now()) {
    const stale = await this.prisma.upload.findMany({
      where: { attachedAt: null, createdAt: { lt: new Date(now - 86_400_000) } },
      take: 500,
    });
    for (const u of stale) {
      try {
        await this.storage.delete(u.key);
        await this.prisma.upload.delete({ where: { id: u.id } });
      } catch (e) {
        this.log.error({ err: e, uploadId: u.id }, 'Could not delete an unattached upload');
      }
    }
    return { deleted: stale.length };
  }
}

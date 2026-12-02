import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { UploadsService } from '../../files/uploads.service.js';
import { PropertiesService } from '../properties/properties.service.js';
import { assignedPropertyScope } from '../property-scope.js';
import { OWNING } from '../units/units.service.js';
import type {
  CreateEstateDocumentDto,
  ListEstateDocumentsQueryDto,
} from './estate-documents.dto.js';

const INCLUDE = {
  property: { select: { id: true, code: true, name: true } },
  upload: { select: { id: true, contentType: true, size: true } },
} satisfies Prisma.EstateDocumentInclude;

type DocRow = Prisma.EstateDocumentGetPayload<{ include: typeof INCLUDE }>;

function toEstateDocument(d: DocRow) {
  return {
    id: d.id,
    propertyId: d.propertyId,
    property: d.property,
    title: d.title,
    category: d.category,
    uploadId: d.uploadId,
    contentType: d.upload.contentType,
    size: d.upload.size,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

@Injectable()
export class EstateDocumentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly properties: PropertiesService,
    private readonly uploads: UploadsService,
  ) {}

  private async assertNotHost(): Promise<void> {
    const org = await this.db.organization.findUnique({
      where: { id: orgContext().orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict(
        "Short-stay hosts don't have estate documents",
        'HOST_ORG_NO_ESTATE_DOCUMENTS',
      );
    }
  }

  async list(q: ListEstateDocumentsQueryDto) {
    await this.assertNotHost();
    const rows = await this.db.estateDocument.findMany({
      where: {
        property: assignedPropertyScope(),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
      },
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toEstateDocument);
  }

  async create(dto: CreateEstateDocumentDto) {
    await this.assertNotHost();
    const ctx = orgContext();
    const title = dto.title.trim();
    if (title.length < 2 || title.length > 120) {
      throw AppError.fieldInvalid('title', 'Title must be between 2 and 120 characters');
    }
    const property = await this.properties.find(dto.propertyId);
    if (property.mode === 'RENTAL') {
      const msg = 'Shared documents can only be added to estate or sectional-title properties.';
      throw new AppError(422, 'VALIDATION_FAILED', msg, [{ field: 'propertyId', message: msg }]);
    }

    try {
      const created = await this.db.$transaction(async (tx) => {
        await this.uploads.attach(tx, dto.uploadId, 'ESTATE_DOCUMENT', 'uploadId');
        const row = await tx.estateDocument.create({
          data: {
            orgId: ctx.orgId,
            propertyId: property.id,
            title,
            category: dto.category,
            uploadId: dto.uploadId,
            createdById: ctx.userId,
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'estate_document.create',
            entity: 'estate_document',
            entityId: row.id,
            after: {
              propertyId: row.propertyId,
              title: row.title,
              category: row.category,
              uploadId: row.uploadId,
            },
          },
          tx,
        );
        return row;
      });
      return toEstateDocument(created);
    } catch (e) {
      if (violatesUnique(e, 'uploadId')) {
        throw new AppError(
          422,
          'UPLOAD_INVALID',
          'That file is already attached. Upload it again.',
          [{ field: 'uploadId', message: 'That file is already attached. Upload it again.' }],
        );
      }
      throw e;
    }
  }

  async remove(id: string): Promise<void> {
    await this.assertNotHost();
    const before = await this.db.estateDocument.findFirst({
      where: { id, property: assignedPropertyScope() },
    });
    if (!before) throw AppError.notFound('Document');

    await this.db.$transaction(async (tx) => {
      await tx.estateDocument.delete({ where: { id: before.id } });
      // Release the upload so daily cleanup deletes the stored object.
      await tx.upload.updateMany({
        where: { id: before.uploadId },
        data: { attachedAt: null, createdAt: new Date(0) },
      });
      await this.audit.record(
        {
          action: 'estate_document.delete',
          entity: 'estate_document',
          entityId: before.id,
          before: {
            propertyId: before.propertyId,
            title: before.title,
            category: before.category,
            uploadId: before.uploadId,
          },
        },
        tx,
      );
    });
  }

  /** Properties where `tenantId` currently owns a unit (`OWNING`). */
  private async ownedPropertyIds(tenantId: string): Promise<string[]> {
    const rows = await this.db.tenancy.findMany({
      where: { tenantId, ...OWNING },
      select: { unit: { select: { propertyId: true } } },
    });
    return [...new Set(rows.map((r) => r.unit.propertyId))];
  }

  /** Portal: shared documents across properties where `tenantId` currently owns a unit. */
  async listForOwner(tenantId: string) {
    const propertyIds = await this.ownedPropertyIds(tenantId);
    if (!propertyIds.length) return [];
    const rows = await this.db.estateDocument.findMany({
      where: { propertyId: { in: propertyIds } },
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((d) => ({
      id: d.id,
      title: d.title,
      category: d.category,
      property: d.property,
      contentType: d.upload.contentType,
      size: d.upload.size,
      createdAt: d.createdAt,
    }));
  }

  /** Portal: streams a shared document only if `tenantId` currently owns a unit on its property. */
  async fileForOwner(tenantId: string, documentId: string) {
    const propertyIds = await this.ownedPropertyIds(tenantId);
    if (!propertyIds.length) throw AppError.notFound('Document');
    const doc = await this.db.estateDocument.findFirst({
      where: { id: documentId, propertyId: { in: propertyIds } },
      select: { uploadId: true },
    });
    if (!doc) throw AppError.notFound('Document');
    return this.uploads.estateDocumentFile(doc.uploadId);
  }
}

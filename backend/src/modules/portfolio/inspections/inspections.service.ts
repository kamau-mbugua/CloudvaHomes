import { Inject, Injectable } from '@nestjs/common';
import { currentContext } from '../../../common/context/request-context.js';
import { FieldCipher } from '../../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service.js';
import { Prisma, type InspectionKind } from '../../../generated/prisma/client.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { OTP_TTL_MINUTES, OtpService } from '../../auth/otp.service.js';
import { UploadsService } from '../../files/uploads.service.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { tenancyScope } from '../property-scope.js';
import { ownershipTenancyError } from '../units/units.service.js';
import { renderInspectionPdf } from './inspection-pdf.js';
import { normalizeSignaturePng } from './signature-image.js';
import {
  checkItems,
  decodeSignaturePng,
  DEFAULT_AREAS,
  inspectionContentHash,
  type InspectionItem,
  maskPhoneForSignature,
  MAX_SIGNATURE_HEIGHT,
  MAX_SIGNATURE_WIDTH,
  PHONE_COOLING_OFF_DAYS,
  phoneSignableFrom,
  photoIdsOf,
} from './inspection-rules.js';
import type { SaveInspectionDto, SignInspectionDto } from './inspections.dto.js';

type Row = Prisma.InspectionGetPayload<object>;

export interface SignatureSummary {
  typedName: string;
  signedAt: Date;
  sentTo: string;
  hasDrawing: boolean;
  witnessedBy: string;
}

/** Bound to the organisation so a stored signature ciphertext cannot be copied across orgs. */
export const signatureDrawingContext = (orgId: string) => `signature:drawing:${orgId}`;

/**
 * The code is tied to one inspection as well as the tenant's phone, so a code texted to sign
 * one inspection (the SMS names its unit) can't sign another of the same tenant's.
 */
export const inspectionSignTarget = (phone: string, inspectionId: string) =>
  `${phone}#inspection:${inspectionId}`;

export function decryptSignatureDrawing(
  cipher: FieldCipher,
  stored: Uint8Array,
  orgId: string,
): Buffer {
  return Buffer.from(cipher.decrypt(stored, signatureDrawingContext(orgId)), 'base64');
}

function toInspection(i: Row, signature: SignatureSummary | null = null) {
  return {
    id: i.id,
    tenancyId: i.tenancyId,
    kind: i.kind,
    inspectedOn: formatDateOnly(i.inspectedOn),
    items: i.items as unknown as InspectionItem[],
    notes: i.notes,
    inspectorName: i.inspectorName,
    tenantAcknowledgedAt: i.tenantAcknowledgedAt,
    signature,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  };
}

/**
 * Move-in and move-out inspections (phase 13 & phase 19 signing). One of each per tenancy;
 * once the tenant has acknowledged or signed one, staff must reopen it (audited) to change it.
 */
@Injectable()
export class InspectionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
    private readonly otp: OtpService,
    private readonly notifications: NotificationsService,
    private readonly cipher: FieldCipher,
    private readonly rateLimit: RateLimitService,
  ) {}

  private async tenancy(tenancyId: string) {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            userId: true,
            phoneChangedAt: true,
            createdAt: true,
          },
        },
        unit: { select: { id: true, number: true, property: { select: { name: true } } } },
      },
    });
    if (!t) throw AppError.notFound('Tenancy');
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();
    return t;
  }

  private async currentSignatures(inspectionIds: string[]): Promise<Map<string, SignatureSummary>> {
    if (!inspectionIds.length) return new Map();
    const rows = await this.db.signature.findMany({
      where: {
        subjectType: 'INSPECTION',
        subjectId: { in: inspectionIds },
        supersededAt: null,
      },
      include: {
        witnessedBy: { select: { firstName: true, lastName: true } },
      },
    });
    const out = new Map<string, SignatureSummary>();
    for (const r of rows) {
      out.set(r.subjectId, {
        typedName: r.typedName,
        signedAt: r.signedAt,
        sentTo: r.sentTo,
        hasDrawing: r.drawnSignatureEnc !== null,
        witnessedBy: r.witnessedBy
          ? `${r.witnessedBy.firstName} ${r.witnessedBy.lastName}`.trim()
          : '',
      });
    }
    return out;
  }

  async list(tenancyId: string) {
    await this.tenancy(tenancyId);
    const rows = await this.db.inspection.findMany({
      where: { tenancyId },
      orderBy: { kind: 'asc' },
    });
    const sigs = await this.currentSignatures(rows.map((r) => r.id));
    return rows.map((r) => toInspection(r, sigs.get(r.id) ?? null));
  }

  async areas(tenancyId: string, _kind: InspectionKind) {
    const t = await this.tenancy(tenancyId);
    const last = await this.db.inspection.findFirst({
      where: { unitId: t.unit.id, tenancyId: { not: tenancyId } },
      orderBy: [{ inspectedOn: 'desc' }, { createdAt: 'desc' }],
      select: { items: true },
    });
    if (last && Array.isArray(last.items)) {
      const areas = (last.items as unknown as InspectionItem[])
        .map((it) => (typeof it.area === 'string' ? it.area.trim() : ''))
        .filter(Boolean);
      if (areas.length > 0) {
        return { areas, source: 'LAST_INSPECTION' as const };
      }
    }
    return { areas: [...DEFAULT_AREAS], source: 'DEFAULT' as const };
  }

  async save(tenancyId: string, kind: InspectionKind, dto: SaveInspectionDto) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    const items: InspectionItem[] = dto.items.map((i) => ({
      area: i.area.trim(),
      condition: i.condition,
      ...(i.note?.trim() ? { note: i.note.trim() } : {}),
      photoUploadIds: [...new Set(i.photoUploadIds)],
    }));
    const problem = checkItems(items);
    if (problem)
      throw new AppError(422, 'INSPECTION_INVALID', problem, [
        { field: 'items', message: problem },
      ]);
    const before = await this.db.inspection.findUnique({
      where: { tenancyId_kind: { tenancyId, kind } },
    });
    if (dto.baseVersion !== undefined) {
      const current = before ? before.updatedAt.getTime() : 'none';
      const base = dto.baseVersion === 'none' ? 'none' : Date.parse(dto.baseVersion);
      if (Number.isNaN(base)) {
        throw AppError.fieldInvalid('baseVersion', 'Must be a date and time, or "none"');
      }
      if (base !== current) {
        throw AppError.conflict(
          'This inspection was changed after it was opened on this phone. Open it again to review it.',
          'INSPECTION_CHANGED',
        );
      }
    }
    if (before?.tenantAcknowledgedAt && !dto.reopen) {
      throw AppError.conflict(
        'The tenant has acknowledged this inspection. Reopen it to make changes.',
        'INSPECTION_ACKNOWLEDGED',
      );
    }
    const photoIds = photoIdsOf(items);
    const already = new Set(before?.photoUploadIds ?? []);
    const row = await this.db.$transaction(async (tx) => {
      for (const id of photoIds) {
        if (!already.has(id)) await this.uploads.attach(tx, id, 'INSPECTION_PHOTO', 'items');
      }
      // Photos dropped from the checklist are released so the clean-up job deletes them.
      const dropped = [...already].filter((id) => !photoIds.includes(id));
      if (dropped.length) {
        await tx.upload.updateMany({
          where: { id: { in: dropped } },
          data: { attachedAt: null, createdAt: new Date(0) },
        });
      }
      if (before && dto.reopen) {
        await tx.signature.updateMany({
          where: {
            subjectType: 'INSPECTION',
            subjectId: before.id,
            supersededAt: null,
          },
          data: { supersededAt: new Date() },
        });
      }
      const data = {
        inspectedOn: parseDateOnly(dto.inspectedOn),
        items: items as unknown as Prisma.InputJsonValue,
        notes: dto.notes?.trim() || null,
        inspectorName: dto.inspectorName?.trim() || null,
        photoUploadIds: photoIds,
        tenantAcknowledgedAt: null,
      };
      const saved = await tx.inspection.upsert({
        where: { tenancyId_kind: { tenancyId, kind } },
        create: {
          ...data,
          orgId: ctx.orgId,
          tenancyId,
          unitId: t.unit.id,
          kind,
          createdById: ctx.userId,
        },
        update: data,
      });
      await this.audit.record(
        {
          action: before?.tenantAcknowledgedAt ? 'inspection.reopen' : 'inspection.save',
          entity: 'tenancy',
          entityId: tenancyId,
          before: before
            ? { kind, items: before.items, acknowledged: !!before.tenantAcknowledgedAt }
            : null,
          after: { kind, items: data.items },
        },
        tx,
      );
      return saved;
    });
    return toInspection(row, null);
  }

  private async find(tenancyId: string, kind: InspectionKind) {
    await this.tenancy(tenancyId);
    const i = await this.db.inspection.findUnique({
      where: { tenancyId_kind: { tenancyId, kind } },
    });
    if (!i) throw AppError.notFound('Inspection');
    return i;
  }

  /**
   * Refuses signing while the tenant's phone was changed by staff in the last 7 days: staff
   * control that number, so a recent change could route the tenant's code to someone else.
   */
  private assertPhoneSettled(tenant: { phoneChangedAt: Date | null }) {
    const from = phoneSignableFrom(tenant.phoneChangedAt);
    if (!from) return;
    const day = formatDateOnly(from);
    throw AppError.conflict(
      `The tenant's phone number was changed in the last ${PHONE_COOLING_OFF_DAYS} days. ` +
        `To protect them, they can sign on the phone from ${day}, or acknowledge the inspection ` +
        'in their portal.',
      'TENANT_PHONE_RECENTLY_CHANGED',
    );
  }

  async sendSignCode(tenancyId: string, kind: InspectionKind) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    const i = await this.find(tenancyId, kind);

    const existingSig = await this.db.signature.findFirst({
      where: { subjectType: 'INSPECTION', subjectId: i.id, supersededAt: null },
      select: { id: true },
    });
    if (existingSig) {
      throw AppError.conflict(
        'This inspection has already been signed by the tenant.',
        'INSPECTION_SIGNED',
      );
    }
    this.assertPhoneSettled(t.tenant);

    await this.rateLimit.hit(
      { key: `inspection-sign:insp:${i.id}`, limit: 5, windowSeconds: 600 },
      { key: `inspection-sign:user:${ctx.userId}`, limit: 30, windowSeconds: 3600 },
    );

    const expiresInMinutes = OTP_TTL_MINUTES.INSPECTION_SIGN;
    const code = await this.otp.issue(
      inspectionSignTarget(t.tenant.phone, i.id),
      'INSPECTION_SIGN',
      t.tenant.userId,
    );
    await this.notifications.sendCode(
      { phone: t.tenant.phone },
      'inspection-sign',
      code,
      expiresInMinutes,
      { kind, unitNumber: t.unit.number },
    );
    const sentTo = maskPhoneForSignature(t.tenant.phone);
    await this.audit.record({
      action: 'inspection.sign_code_sent',
      entity: 'tenancy',
      entityId: tenancyId,
      before: null,
      after: { inspectionId: i.id, kind, sentTo },
    });
    return { sentTo, expiresInMinutes };
  }

  async sign(tenancyId: string, kind: InspectionKind, dto: SignInspectionDto) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    const i = await this.find(tenancyId, kind);

    const existingSig = await this.db.signature.findFirst({
      where: { subjectType: 'INSPECTION', subjectId: i.id, supersededAt: null },
      select: { id: true },
    });
    if (existingSig) {
      throw AppError.conflict(
        'This inspection has already been signed by the tenant.',
        'INSPECTION_SIGNED',
      );
    }
    this.assertPhoneSettled(t.tenant);

    const base = Date.parse(dto.baseVersion);
    if (Number.isNaN(base)) {
      throw AppError.fieldInvalid('baseVersion', 'Must be a date and time.');
    }
    if (base !== i.updatedAt.getTime()) {
      throw AppError.conflict(
        'This inspection was changed after it was opened on this phone. Open it again to review it.',
        'INSPECTION_CHANGED',
      );
    }

    if (dto.consent !== true) {
      throw AppError.fieldInvalid('consent', 'Confirm the inspection before signing.');
    }
    const typedName = dto.typedName.trim();
    if (typedName.length < 2 || typedName.length > 100) {
      throw AppError.fieldInvalid('typedName', 'Enter the tenant’s full name (2–100 characters).');
    }

    let drawnPng: Buffer | null = null;
    if (dto.drawnSignature !== undefined && dto.drawnSignature !== '') {
      const decoded = decodeSignaturePng(dto.drawnSignature);
      if ('error' in decoded) {
        throw AppError.fieldInvalid('drawnSignature', decoded.error);
      }
      // Only sharp's re-encoded copy is stored or embedded in the PDF (see signature-image.ts).
      drawnPng = await normalizeSignaturePng(decoded);
      if (!drawnPng) {
        throw AppError.fieldInvalid(
          'drawnSignature',
          `Must be a PNG image of at most ${MAX_SIGNATURE_WIDTH}×${MAX_SIGNATURE_HEIGHT} pixels.`,
        );
      }
    }

    let verifiedOtp: { id: string; userId: string | null };
    try {
      verifiedOtp = await this.otp.verifyWithId(
        inspectionSignTarget(t.tenant.phone, i.id),
        'INSPECTION_SIGN',
        dto.code.trim(),
      );
    } catch (e) {
      // Never propagate 401 INVALID_CODE here: the mobile app signs the caretaker out on 401.
      if (e instanceof AppError && e.code === 'INVALID_CODE') {
        throw AppError.fieldInvalid('code', e.message);
      }
      throw e;
    }

    const [witness, org, moveIn] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { firstName: true, lastName: true },
      }),
      this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { name: true },
      }),
      kind === 'MOVE_OUT'
        ? this.db.inspection.findUnique({
            where: { tenancyId_kind: { tenancyId, kind: 'MOVE_IN' } },
            select: { items: true },
          })
        : Promise.resolve(null),
    ]);

    const witnessedBy = `${witness.firstName} ${witness.lastName}`.trim();
    const inspectedOn = formatDateOnly(i.inspectedOn);
    const items = i.items as unknown as InspectionItem[];
    const contentSha256 = inspectionContentHash({
      tenancyId,
      kind,
      inspectedOn,
      items,
      notes: i.notes,
      inspectorName: i.inspectorName,
    });
    const signedAt = new Date();
    const sentTo = maskPhoneForSignature(t.tenant.phone);
    // Evidence of the exact number the code went to (keyed hash, not the number itself) and
    // how long it had been on the tenant's record.
    const phoneHash = this.cipher.blindIndex(t.tenant.phone, `signature:phone:${ctx.orgId}`);
    const phoneOnFileSince = t.tenant.phoneChangedAt ?? t.tenant.createdAt;
    const reqCtx = currentContext();
    const ip = reqCtx?.ip ?? null;
    const userAgent = reqCtx?.userAgent ?? null;

    let pdfBytes: Buffer;
    try {
      pdfBytes = await renderInspectionPdf({
        organization: org.name,
        kind,
        inspectedOn,
        inspectorName: i.inspectorName,
        notes: i.notes,
        tenantName: `${t.tenant.firstName} ${t.tenant.lastName}`,
        unit: t.unit.number,
        property: t.unit.property.name,
        acknowledgedAt: signedAt,
        items,
        moveInItems: moveIn ? (moveIn.items as unknown as InspectionItem[]) : undefined,
        signature: {
          typedName,
          sentTo,
          signedAt,
          witnessedBy,
          ip,
          contentSha256,
          phoneOnFileSince,
          drawnSignaturePng: drawnPng,
        },
      });
    } catch (e) {
      if (drawnPng) {
        throw AppError.fieldInvalid('drawnSignature', 'Must be a valid PNG image.');
      }
      throw e;
    }

    // Stored unattached first: if the DB transaction fails, daily clean-up removes it.
    const uploadedPdf = await this.uploads.storeGenerated(
      'INSPECTION_REPORT',
      'application/pdf',
      pdfBytes,
    );
    const drawnSignatureEnc = drawnPng
      ? this.cipher.encrypt(drawnPng.toString('base64'), signatureDrawingContext(ctx.orgId))
      : null;

    let updated: Row;
    try {
      updated = await this.db.$transaction(async (tx) => {
        const fresh = await tx.inspection.findUnique({ where: { id: i.id } });
        if (!fresh || fresh.updatedAt.getTime() !== base) {
          throw AppError.conflict(
            'This inspection was changed after it was opened on this phone. Open it again to review it.',
            'INSPECTION_CHANGED',
          );
        }
        await this.uploads.attach(tx, uploadedPdf.id, 'INSPECTION_REPORT', 'signature');
        await tx.signature.create({
          data: {
            orgId: ctx.orgId,
            subjectType: 'INSPECTION',
            subjectId: i.id,
            tenancyId,
            signerTenantId: t.tenant.id,
            typedName,
            method: 'SMS_OTP',
            otpCodeId: verifiedOtp.id,
            sentTo,
            phoneHash,
            phoneOnFileSince,
            drawnSignatureEnc,
            contentSha256,
            documentUploadId: uploadedPdf.id,
            documentSha256: uploadedPdf.sha256,
            witnessedById: ctx.userId,
            ip,
            userAgent,
            signedAt,
          },
        });
        // Conditional on the version the tenant saw, so a save landing after the check above
        // can't end up with this signature attached to content the tenant never saw.
        const marked = await tx.inspection.updateMany({
          where: { id: i.id, updatedAt: fresh.updatedAt },
          data: { tenantAcknowledgedAt: signedAt },
        });
        if (marked.count === 0) {
          throw AppError.conflict(
            'This inspection was changed after it was opened on this phone. Open it again to review it.',
            'INSPECTION_CHANGED',
          );
        }
        const nextRow = await tx.inspection.findUniqueOrThrow({ where: { id: i.id } });
        await this.audit.record(
          {
            action: 'inspection.sign',
            entity: 'tenancy',
            entityId: tenancyId,
            before: null,
            after: {
              inspectionId: i.id,
              kind,
              typedName,
              sentTo,
              hasDrawing: Boolean(drawnPng),
              contentSha256,
              documentSha256: uploadedPdf.sha256,
            },
          },
          tx,
        );
        return nextRow;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict(
          'This inspection has already been signed by the tenant.',
          'INSPECTION_SIGNED',
        );
      }
      throw e;
    }

    return toInspection(updated, {
      typedName,
      signedAt,
      sentTo,
      hasDrawing: Boolean(drawnPng),
      witnessedBy,
    });
  }

  async pdf(tenancyId: string, kind: InspectionKind) {
    const t = await this.tenancy(tenancyId);
    const i = await this.find(tenancyId, kind);
    const currentSig = await this.db.signature.findFirst({
      where: { subjectType: 'INSPECTION', subjectId: i.id, supersededAt: null },
      select: { documentUploadId: true },
    });
    if (currentSig) {
      const { data } = await this.uploads.content(currentSig.documentUploadId);
      return data;
    }
    const [org, moveIn] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: orgContext().orgId },
        select: { name: true },
      }),
      kind === 'MOVE_OUT'
        ? this.db.inspection.findUnique({
            where: { tenancyId_kind: { tenancyId, kind: 'MOVE_IN' } },
            select: { items: true },
          })
        : Promise.resolve(null),
    ]);
    return renderInspectionPdf({
      organization: org.name,
      kind,
      inspectedOn: formatDateOnly(i.inspectedOn),
      inspectorName: i.inspectorName,
      notes: i.notes,
      tenantName: `${t.tenant.firstName} ${t.tenant.lastName}`,
      unit: t.unit.number,
      property: t.unit.property.name,
      acknowledgedAt: i.tenantAcknowledgedAt,
      items: i.items as unknown as InspectionItem[],
      moveInItems: moveIn ? (moveIn.items as unknown as InspectionItem[]) : undefined,
    });
  }

  async photo(tenancyId: string, kind: InspectionKind, uploadId: string) {
    const i = await this.find(tenancyId, kind);
    if (!i.photoUploadIds.includes(uploadId)) throw AppError.notFound('Photo');
    return this.uploads.content(uploadId);
  }

  /** Tenant portal: the tenant confirms they have seen it. */
  async acknowledge(tenancyId: string, kind: InspectionKind) {
    const i = await this.find(tenancyId, kind);
    const sigs = await this.currentSignatures([i.id]);
    const sig = sigs.get(i.id) ?? null;
    if (i.tenantAcknowledgedAt) return toInspection(i, sig);
    const row = await this.db.inspection.update({
      where: { id: i.id },
      data: { tenantAcknowledgedAt: new Date() },
    });
    await this.audit.record({
      action: 'inspection.acknowledge',
      entity: 'tenancy',
      entityId: tenancyId,
      before: null,
      after: { kind },
    });
    return toInspection(row, sig);
  }
}

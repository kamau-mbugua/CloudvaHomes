import { Inject, Injectable } from '@nestjs/common';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import type { Prisma, Vendor } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import type { PayoutDto } from '../agency/agency.dto.js';
import { payoutHint } from '../agency/landlord-admin.service.js';
import { AuditService } from '../audit/audit.service.js';
import { normalizeEmail, normalizePhone } from '../auth/identifiers.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { requiredPhone } from '../portfolio/fields.js';
import type { CreateVendorDto, ListVendorsQueryDto, UpdateVendorDto } from './maintenance.dto.js';

export function toVendor(v: Vendor & { _count?: { jobs: number } }) {
  return {
    id: v.id,
    name: v.name,
    phone: v.phone,
    email: v.email,
    trades: v.trades,
    notes: v.notes,
    kraPin: v.kraPin,
    payout: v.payoutMethod
      ? { method: v.payoutMethod, masked: v.payoutHint, updatedAt: v.payoutUpdatedAt }
      : null,
    active: v.active,
    openJobs: v._count?.jobs,
    createdAt: v.createdAt,
  };
}

/** The organisation's vendors (phase 18): who maintenance jobs can be sent to. */
@Injectable()
export class VendorsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly cipher: FieldCipher,
  ) {}

  async list(q: ListVendorsQueryDto) {
    const term = q.q?.trim();
    const where: Prisma.VendorWhereInput = {
      ...(q.active === 'all' ? {} : { active: q.active !== 'false' }),
      ...(q.trade ? { trades: { has: q.trade } } : {}),
      ...(term
        ? {
            OR: [{ name: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.vendor.findMany({
        where,
        orderBy: { name: 'asc' },
        include: {
          _count: { select: { jobs: { where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } } } },
        },
        ...toSkipTake(q),
      }),
      this.db.vendor.count({ where }),
    ]);
    return paginated(rows.map(toVendor), total, q);
  }

  async create(dto: CreateVendorDto) {
    const { orgId } = orgContext();
    const data = this.fields(dto);
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.vendor.create({
          data: {
            orgId,
            name: data.name!,
            phone: data.phone!,
            email: data.email ?? null,
            trades: data.trades ?? [],
            notes: data.notes ?? null,
            kraPin: data.kraPin ?? null,
          },
        });
        await this.audit.record(
          { action: 'vendor.create', entity: 'vendor', entityId: row.id, after: toVendor(row) },
          tx,
        );
        return toVendor(row);
      });
    } catch (e) {
      throw this.conflict(e);
    }
  }

  async update(id: string, dto: UpdateVendorDto) {
    const before = await this.find(id);
    const data = this.fields(dto);
    try {
      return await this.db.$transaction(async (tx) => {
        const row = await tx.vendor.update({
          where: { id },
          data: { ...data, ...(dto.active !== undefined ? { active: dto.active } : {}) },
        });
        await this.audit.record(
          {
            action: 'vendor.update',
            entity: 'vendor',
            entityId: id,
            before: toVendor(before),
            after: toVendor(row),
          },
          tx,
        );
        return toVendor(row);
      });
    } catch (e) {
      throw this.conflict(e);
    }
  }

  async find(id: string): Promise<Vendor> {
    const v = await this.db.vendor.findFirst({ where: { id } });
    if (!v) throw AppError.notFound('Vendor');
    return v;
  }

  /** Returns full decrypted payout details for someone about to pay the vendor. Audited. */
  async getPayout(id: string) {
    const v = await this.find(id);
    if (!v.payoutMethod || !v.payoutEnc) {
      return null;
    }
    const raw = this.cipher.decrypt(v.payoutEnc, `${v.orgId}:vendor.${v.id}.payout`);
    const details = JSON.parse(raw) as Record<string, string>;
    await this.audit.record({
      action: 'vendor.payout_view',
      entity: 'vendor',
      entityId: v.id,
      after: { method: v.payoutMethod, masked: v.payoutHint },
    });
    return {
      ...details,
      method: v.payoutMethod,
      masked: v.payoutHint,
      updatedAt: v.payoutUpdatedAt,
    };
  }

  async setPayout(id: string, dto: PayoutDto) {
    requireStepUp();
    const ctx = orgContext();
    const v = await this.find(id);
    const details: Record<string, string> = { method: dto.method };
    let phone: string | undefined;
    if (dto.method === 'BANK') {
      for (const f of ['bankName', 'accountName', 'accountNumber'] as const) {
        if (!dto[f]?.trim()) throw AppError.fieldInvalid(f, 'Required for bank payouts');
      }
      Object.assign(details, {
        bankName: dto.bankName!.trim(),
        branch: dto.branch?.trim() ?? '',
        accountName: dto.accountName!.trim(),
        accountNumber: dto.accountNumber!.replace(/\s/g, ''),
      });
    } else if (dto.method === 'MPESA') {
      phone = requiredPhone('phone', dto.phone ?? '');
      details.phone = phone;
    } else {
      if (!dto.payeeName?.trim()) {
        throw AppError.fieldInvalid('payeeName', 'Who should cheques be made out to?');
      }
      details.payeeName = dto.payeeName.trim();
    }
    const hint = payoutHint(dto, phone);
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.vendor.update({
        where: { id: v.id },
        data: {
          payoutMethod: dto.method,
          payoutEnc: this.cipher.encrypt(
            JSON.stringify(details),
            `${v.orgId}:vendor.${v.id}.payout`,
          ),
          payoutHint: hint,
          payoutUpdatedAt: new Date(),
          payoutUpdatedById: ctx.userId,
        },
      });
      await this.audit.record(
        {
          action: 'vendor.payout_set',
          entity: 'vendor',
          entityId: v.id,
          before: { method: v.payoutMethod, masked: v.payoutHint },
          after: { method: dto.method, masked: hint },
        },
        tx,
      );
      return row;
    });
    return toVendor(updated);
  }

  async removePayout(id: string) {
    requireStepUp();
    const ctx = orgContext();
    const v = await this.find(id);
    const updated = await this.db.$transaction(async (tx) => {
      const row = await tx.vendor.update({
        where: { id: v.id },
        data: {
          payoutMethod: null,
          payoutEnc: null,
          payoutHint: null,
          payoutUpdatedAt: new Date(),
          payoutUpdatedById: ctx.userId,
        },
      });
      await this.audit.record(
        {
          action: 'vendor.payout_remove',
          entity: 'vendor',
          entityId: v.id,
          before: { method: v.payoutMethod, masked: v.payoutHint },
        },
        tx,
      );
      return row;
    });
    return toVendor(updated);
  }

  private fields(dto: Partial<CreateVendorDto>) {
    const out: Partial<Pick<Vendor, 'name' | 'phone' | 'email' | 'trades' | 'notes' | 'kraPin'>> =
      {};
    if (dto.name !== undefined) out.name = dto.name.trim();
    if (dto.phone !== undefined) {
      const phone = normalizePhone(dto.phone);
      if (!phone)
        throw AppError.fieldInvalid('phone', 'Enter a valid phone number, e.g. 0712 345 678');
      out.phone = phone;
    }
    if (dto.email !== undefined) {
      const raw = dto.email?.trim() ?? '';
      out.email = raw ? normalizeEmail(raw) : null;
      if (raw && !out.email) throw AppError.fieldInvalid('email', 'Enter a valid email address');
    }
    if (dto.trades !== undefined) out.trades = [...new Set(dto.trades)];
    if (dto.notes !== undefined) out.notes = dto.notes?.trim() || null;
    if (dto.kraPin !== undefined) {
      const raw = dto.kraPin?.trim() ?? '';
      out.kraPin = raw ? raw.toUpperCase() : null;
    }
    return out;
  }

  private conflict(e: unknown) {
    return violatesUnique(e, 'phone')
      ? AppError.fieldInvalid('phone', 'You already have a vendor with this phone number')
      : e;
  }
}

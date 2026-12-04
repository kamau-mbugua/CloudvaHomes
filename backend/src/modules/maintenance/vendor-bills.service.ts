import { Inject, Injectable } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { optionalText } from '../portfolio/fields.js';
import { propertyScope } from '../portfolio/property-scope.js';
import type {
  ListVendorBillsQueryDto,
  PayVendorBillDto,
  VoidVendorBillDto,
} from './vendor-bills.dto.js';

const BILL_INCLUDE = {
  vendor: {
    select: {
      id: true,
      name: true,
      phone: true,
      payoutMethod: true,
      payoutHint: true,
      payoutUpdatedAt: true,
    },
  },
  property: { select: { id: true, code: true, name: true } },
  workOrder: {
    select: {
      id: true,
      number: true,
      status: true,
      maintenanceRequestId: true,
      verifiedAt: true,
    },
  },
  fund: { select: { id: true, name: true } },
  tenantInvoice: {
    select: { id: true, number: true, status: true, total: true, creditedAmount: true },
  },
} satisfies Prisma.VendorBillInclude;

type VendorBillRow = Prisma.VendorBillGetPayload<{ include: typeof BILL_INCLUDE }>;

export function isTenantInvoiceCleared(inv: {
  status: string;
  total: bigint;
  creditedAmount: bigint;
}): boolean {
  return inv.status === 'VOID' || inv.creditedAmount >= inv.total;
}

@Injectable()
export class VendorBillsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly expenses: ExpensesService,
  ) {}

  private toView(row: VendorBillRow) {
    const perms = currentContext()?.permissions ?? new Set<string>();
    const canUpdate = perms.has('expenses:update');
    const tenantInvoiceCleared = !row.tenantInvoice || isTenantInvoiceCleared(row.tenantInvoice);

    return {
      id: row.id,
      number: row.number,
      workOrderId: row.workOrderId,
      workOrder: {
        id: row.workOrder.id,
        number: row.workOrder.number,
        status: row.workOrder.status,
        maintenanceRequestId: row.workOrder.maintenanceRequestId,
        verifiedAt: row.workOrder.verifiedAt,
      },
      vendor: {
        id: row.vendor.id,
        name: row.vendor.name,
        phone: row.vendor.phone,
        payout: row.vendor.payoutMethod
          ? {
              method: row.vendor.payoutMethod,
              masked: row.vendor.payoutHint,
              updatedAt: row.vendor.payoutUpdatedAt,
            }
          : null,
      },
      property: row.property,
      amount: row.amount,
      payer: row.payer,
      expenseId: row.expenseId,
      fundId: row.fundId,
      fund: row.fund,
      tenantInvoiceId: row.tenantInvoiceId,
      tenantInvoice: row.tenantInvoice
        ? {
            id: row.tenantInvoice.id,
            number: row.tenantInvoice.number,
            status: row.tenantInvoice.status,
            total: row.tenantInvoice.total,
            creditedAmount: row.tenantInvoice.creditedAmount,
          }
        : null,
      tenantAmount: row.tenantAmount,
      status: row.status,
      paidOn: row.paidOn ? formatDateOnly(row.paidOn) : null,
      paidMethod: row.paidMethod,
      paidReference: row.paidReference,
      paidAt: row.paidAt,
      voidedAt: row.voidedAt,
      voidReason: row.voidReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      canPay: canUpdate && row.status === 'UNPAID',
      canVoid: canUpdate && row.status === 'UNPAID' && tenantInvoiceCleared,
    };
  }

  private async findForStaff(id: string): Promise<VendorBillRow> {
    const row = await this.db.vendorBill.findFirst({
      where: { id, property: propertyScope() },
      include: BILL_INCLUDE,
    });
    if (!row) throw AppError.notFound('Vendor bill');
    return row;
  }

  async list(q: ListVendorBillsQueryDto) {
    const where: Prisma.VendorBillWhereInput = {
      AND: [
        { property: propertyScope() },
        q.status ? { status: q.status } : {},
        q.vendorId ? { vendorId: q.vendorId } : {},
        q.propertyId ? { propertyId: q.propertyId } : {},
      ],
    };

    const [rows, total] = await Promise.all([
      this.db.vendorBill.findMany({
        where,
        include: BILL_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.vendorBill.count({ where }),
    ]);

    return paginated(
      rows.map((r) => this.toView(r)),
      total,
      q,
    );
  }

  async get(id: string) {
    return this.toView(await this.findForStaff(id));
  }

  async pay(id: string, dto: PayVendorBillDto) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);

    const today = todayInNairobi();
    if (dto.paidOn > today) {
      throw AppError.fieldInvalid('paidOn', 'The date can’t be in the future');
    }
    const verifiedDay = todayInNairobi(before.workOrder.verifiedAt ?? before.createdAt);
    if (dto.paidOn < verifiedDay) {
      throw AppError.fieldInvalid(
        'paidOn',
        'Paid date can’t be before the work order was verified',
      );
    }

    const reference = optionalText(dto.reference) ?? null;
    if ((dto.method === 'MPESA' || dto.method === 'BANK') && !reference) {
      throw AppError.fieldInvalid(
        'reference',
        'Enter a payment reference for M-Pesa or bank payments',
      );
    }

    const now = new Date();

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.vendorBill.updateMany({
        where: { id: before.id, status: 'UNPAID' },
        data: {
          status: 'PAID',
          paidOn: parseDateOnly(dto.paidOn),
          paidMethod: dto.method,
          paidReference: reference,
          paidAt: now,
          paidById: ctx.userId,
        },
      });
      if (!count) {
        const live = await tx.vendorBill.findUnique({
          where: { id: before.id },
          select: { status: true },
        });
        if (live?.status === 'PAID') {
          throw AppError.conflict('This vendor bill is already paid', 'VENDOR_BILL_PAID');
        }
        throw AppError.conflict('This vendor bill can’t be paid', 'VENDOR_BILL_VOID');
      }

      const woRes = await tx.workOrder.updateMany({
        where: { id: before.workOrderId, status: 'VERIFIED' },
        data: { status: 'PAID' },
      });
      if (!woRes.count) {
        throw AppError.conflict(
          'This work order has moved on. Refresh to see where it is.',
          'WORK_ORDER_STATE',
        );
      }

      const updateNote = reference
        ? `Bill ${before.number} paid via ${dto.method} (${reference})`
        : `Bill ${before.number} paid via ${dto.method}`;
      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.workOrderId,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'VERIFIED',
          toStatus: 'PAID',
          note: updateNote,
        },
      });

      const after = await tx.vendorBill.findUniqueOrThrow({
        where: { id: before.id },
        include: BILL_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'vendor_bill.pay',
          entity: 'vendor_bill',
          entityId: before.id,
          before: { status: before.status },
          after: {
            number: after.number,
            status: after.status,
            paidOn: dto.paidOn,
            paidMethod: dto.method,
            paidReference: reference,
          },
        },
        tx,
      );

      return after;
    });

    return this.toView(updated);
  }

  async void(id: string, dto: VoidVendorBillDto) {
    const ctx = orgContext();
    const reason = dto.reason?.trim() ?? '';
    if (!reason) {
      throw AppError.fieldInvalid('reason', 'Enter a reason');
    }

    const before = await this.findForStaff(id);
    const now = new Date();

    const updated = await this.db.$transaction(async (tx) => {
      const live = await tx.vendorBill.findUniqueOrThrow({
        where: { id: before.id },
        include: {
          expense: true,
          tenantInvoice: {
            select: { id: true, number: true, status: true, total: true, creditedAmount: true },
          },
        },
      });

      if (live.status === 'PAID') {
        throw AppError.conflict('Paid vendor bills cannot be voided', 'VENDOR_BILL_PAID');
      }
      if (live.status === 'VOID') {
        throw AppError.conflict('This vendor bill was already voided', 'VENDOR_BILL_VOID');
      }

      if (live.tenantInvoice && !isTenantInvoiceCleared(live.tenantInvoice)) {
        throw AppError.conflict(
          `Void or credit invoice ${live.tenantInvoice.number} first`,
          'TENANT_INVOICE_OPEN',
        );
      }

      const { count } = await tx.vendorBill.updateMany({
        where: { id: live.id, status: 'UNPAID' },
        data: {
          status: 'VOID',
          voidedAt: now,
          voidedById: ctx.userId,
          voidReason: reason,
        },
      });
      if (!count) {
        const current = await tx.vendorBill.findUnique({
          where: { id: live.id },
          select: { status: true },
        });
        if (current?.status === 'PAID') {
          throw AppError.conflict('Paid vendor bills cannot be voided', 'VENDOR_BILL_PAID');
        }
        throw AppError.conflict('This vendor bill was already voided', 'VENDOR_BILL_VOID');
      }

      await this.expenses.voidInTx(tx, live.expense, reason, ctx.userId);

      const woRes = await tx.workOrder.updateMany({
        where: { id: live.workOrderId, status: 'VERIFIED' },
        data: {
          status: 'DONE',
          verifiedAt: null,
          verifiedById: null,
        },
      });
      if (!woRes.count) {
        throw AppError.conflict(
          'This work order has moved on. Refresh to see where it is.',
          'WORK_ORDER_STATE',
        );
      }

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: live.workOrderId,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'VERIFIED',
          toStatus: 'DONE',
          note: `Bill ${live.number} voided: ${reason}`,
        },
      });

      const after = await tx.vendorBill.findUniqueOrThrow({
        where: { id: live.id },
        include: BILL_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'vendor_bill.void',
          entity: 'vendor_bill',
          entityId: live.id,
          before: { status: live.status, expenseId: live.expenseId },
          after: { number: after.number, status: after.status, voidReason: reason },
        },
        tx,
      );

      return after;
    });

    return this.toView(updated);
  }
}

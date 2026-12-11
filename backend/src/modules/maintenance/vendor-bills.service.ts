import { Inject, Injectable, Logger } from '@nestjs/common';
import { currentContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import type { Prisma, VendorBillPaidMethod } from '../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { lockVendorBillRow, type VendorBillPayoutResultEvent } from '../agency/payouts.service.js';
import { approvalRuleApplies } from '../approvals/approval-rules.math.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { maskMpesaPhone } from '../payments/deposit-settlement/deposit-settlement.service.js';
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
      kraPin: true,
      payoutMethod: true,
      payoutHint: true,
      payoutUpdatedAt: true,
      payoutUpdatedById: true,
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
  payouts: {
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: {
      id: true,
      state: true,
      amount: true,
      phone: true,
      receipt: true,
      resultDesc: true,
      createdAt: true,
    },
  },
} satisfies Prisma.VendorBillInclude;

type VendorBillRow = Prisma.VendorBillGetPayload<{ include: typeof BILL_INCLUDE }>;

interface BillViewContext {
  hasB2cAccount: boolean;
  workOrderRule: { minAmount: bigint } | null;
}

export function isTenantInvoiceCleared(inv: {
  status: string;
  total: bigint;
  creditedAmount: bigint;
}): boolean {
  return inv.status === 'VOID' || inv.creditedAmount >= inv.total;
}

@Injectable()
export class VendorBillsService {
  private readonly log = new Logger(VendorBillsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly expenses: ExpensesService,
    private readonly notifications: NotificationsService,
  ) {}

  private async loadViewContext(orgId: string): Promise<BillViewContext> {
    const [b2cCount, workOrderRule] = await Promise.all([
      this.db.payoutAccount.count({ where: { kind: 'MPESA_B2C' } }),
      this.db.approvalRule.findUnique({
        where: { orgId_kind: { orgId, kind: 'WORK_ORDER' } },
        select: { minAmount: true },
      }),
    ]);
    return { hasB2cAccount: b2cCount > 0, workOrderRule };
  }

  private toView(row: VendorBillRow, viewCtx: BillViewContext) {
    const ctx = currentContext();
    const perms = ctx?.permissions ?? new Set<string>();
    const userId = ctx?.userId ?? null;
    const isOwner = ctx?.isOwner ?? false;
    const canUpdate = perms.has('expenses:update');
    const canPayMpesa = perms.has('vendor-bills:pay');
    const tenantInvoiceCleared = !row.tenantInvoice || isTenantInvoiceCleared(row.tenantInvoice);
    const netAmount = row.amount - row.withholdingAmount;
    const latestPayout = row.payouts[0] ?? null;
    const hasOpenPayout = latestPayout?.state === 'PENDING' || latestPayout?.state === 'UNCERTAIN';
    const ruleApplies = approvalRuleApplies(viewCtx.workOrderRule, row.amount);
    const blockedByLastEditor =
      !isOwner && userId !== null && row.vendor.payoutUpdatedById === userId;
    const blockedByVerifier = ruleApplies && userId !== null && row.createdById === userId;
    const blockedBySecondPerson = blockedByLastEditor || blockedByVerifier;

    const hasWithholding = row.withholdingAmount > 0n || row.withholdingExemptReason !== null;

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
        kraPin: row.vendor.kraPin,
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
      netAmount,
      withholding: hasWithholding
        ? {
            rateBps: row.withholdingRateBps,
            amount: row.withholdingAmount,
            exemptReason: row.withholdingExemptReason,
          }
        : null,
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
      payout: latestPayout
        ? {
            state: latestPayout.state,
            amount: latestPayout.amount,
            maskedPhone:
              row.vendor.payoutHint ??
              (latestPayout.phone ? maskMpesaPhone(latestPayout.phone) : null),
            receipt: latestPayout.receipt,
            resultDesc: latestPayout.resultDesc,
            createdAt: latestPayout.createdAt,
          }
        : null,
      canPay: canUpdate && row.status === 'UNPAID' && !hasOpenPayout,
      canVoid: canUpdate && row.status === 'UNPAID' && !hasOpenPayout && tenantInvoiceCleared,
      canSendPayout:
        canPayMpesa &&
        row.status === 'UNPAID' &&
        !hasOpenPayout &&
        row.vendor.payoutMethod === 'MPESA' &&
        netAmount > 0n &&
        netAmount % 100n === 0n &&
        viewCtx.hasB2cAccount &&
        !blockedBySecondPerson,
      canResolvePayout:
        canPayMpesa && latestPayout?.state === 'UNCERTAIN' && !blockedBySecondPerson,
    };
  }

  private async renderView(row: VendorBillRow) {
    const viewCtx = await this.loadViewContext(row.orgId);
    return this.toView(row, viewCtx);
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

    const { orgId } = orgContext();
    const [rows, total, viewCtx] = await Promise.all([
      this.db.vendorBill.findMany({
        where,
        include: BILL_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.vendorBill.count({ where }),
      this.loadViewContext(orgId),
    ]);

    return paginated(
      rows.map((r) => this.toView(r, viewCtx)),
      total,
      q,
    );
  }

  async get(id: string) {
    return this.renderView(await this.findForStaff(id));
  }

  /**
   * Shared in-transaction mark-paid logic used by both manual `pay` and M-Pesa B2C payout success.
   * When `allowAlreadyMoved` is true (payout callback), a 0-row match logs and returns
   * `{ conflictStatus }` instead of throwing so the payout's SUCCESS is never rolled back.
   */
  async markPaidInTx(
    tx: Tx,
    bill: { id: string; orgId: string; number: string; workOrderId: string; status: string },
    opts: {
      method: VendorBillPaidMethod;
      reference: string | null;
      paidOn: string;
      paidById: string | null;
      actorId?: string | null;
      allowAlreadyMoved?: boolean;
    },
  ): Promise<{ conflictStatus?: string }> {
    const now = new Date();
    const { count } = await tx.vendorBill.updateMany({
      where: { id: bill.id, status: 'UNPAID' },
      data: {
        status: 'PAID',
        paidOn: parseDateOnly(opts.paidOn),
        paidMethod: opts.method,
        paidReference: opts.reference,
        paidAt: now,
        paidById: opts.paidById,
      },
    });
    if (!count) {
      const live = await tx.vendorBill.findUnique({
        where: { id: bill.id },
        select: { status: true },
      });
      if (opts.allowAlreadyMoved) {
        const status = live?.status ?? 'UNKNOWN';
        this.log.error(
          { billId: bill.id, billNumber: bill.number, status, reference: opts.reference },
          'M-Pesa paid vendor bill but bill was not UNPAID',
        );
        return { conflictStatus: status };
      }
      if (live?.status === 'PAID') {
        throw AppError.conflict('This vendor bill is already paid', 'VENDOR_BILL_PAID');
      }
      throw AppError.conflict('This vendor bill can’t be paid', 'VENDOR_BILL_VOID');
    }

    const woRes = await tx.workOrder.updateMany({
      where: { id: bill.workOrderId, status: 'VERIFIED' },
      data: { status: 'PAID' },
    });
    if (!woRes.count && !opts.allowAlreadyMoved) {
      throw AppError.conflict(
        'This work order has moved on. Refresh to see where it is.',
        'WORK_ORDER_STATE',
      );
    }

    const updateNote = opts.reference
      ? `Bill ${bill.number} paid via ${opts.method} (${opts.reference})`
      : `Bill ${bill.number} paid via ${opts.method}`;
    await tx.workOrderUpdate.create({
      data: {
        orgId: bill.orgId,
        workOrderId: bill.workOrderId,
        actor: 'STAFF',
        userId: opts.paidById,
        fromStatus: 'VERIFIED',
        toStatus: 'PAID',
        note: updateNote,
      },
    });

    await this.audit.record(
      {
        orgId: bill.orgId,
        actorId: opts.actorId !== undefined ? opts.actorId : opts.paidById,
        action: 'vendor_bill.pay',
        entity: 'vendor_bill',
        entityId: bill.id,
        before: { status: bill.status },
        after: {
          number: bill.number,
          status: 'PAID',
          paidOn: opts.paidOn,
          paidMethod: opts.method,
          paidReference: opts.reference,
        },
      },
      tx,
    );

    return {};
  }

  /** Hook registered with PayoutsService in MaintenanceModule.onModuleInit. */
  async handlePayoutResult(tx: Tx, event: VendorBillPayoutResultEvent): Promise<void> {
    const billId = event.payout.vendorBillId;
    if (!billId) return;

    const bill = await tx.vendorBill.findUnique({
      where: { id: billId },
      select: {
        id: true,
        orgId: true,
        number: true,
        workOrderId: true,
        status: true,
        vendor: { select: { payoutHint: true } },
      },
    });
    if (!bill) return;

    if (event.outcome === 'SUCCESS') {
      const res = await this.markPaidInTx(tx, bill, {
        method: 'MPESA',
        reference: event.receipt ?? null,
        paidOn: todayInNairobi(),
        paidById: event.userId,
        actorId: event.userId,
        allowAlreadyMoved: true,
      });
      if (res.conflictStatus) {
        await this.notifications.notifyOrgStaff(bill.orgId, {
          kind: 'MAINTENANCE_UPDATE',
          title: `Check vendor bill ${bill.number}`,
          body: `M-Pesa paid ${bill.number} but the bill was already ${res.conflictStatus}. Check it.`,
          actionUrl: '/app/vendors',
        });
      }
      return;
    }

    await this.audit.record(
      {
        orgId: event.payout.orgId,
        actorId: event.userId,
        action: 'vendor_bill.payout_failed',
        entity: 'vendor_bill',
        entityId: bill.id,
        after: {
          number: bill.number,
          payoutId: event.payout.id,
          to:
            bill.vendor.payoutHint ??
            (event.payout.phone ? maskMpesaPhone(event.payout.phone) : null),
          code: event.code ?? null,
          desc: event.desc ?? null,
        },
      },
      tx,
    );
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

    const updated = await this.db.$transaction(async (tx) => {
      await lockVendorBillRow(tx, before.id);
      const openPayouts = await tx.payout.count({
        where: { vendorBillId: before.id, state: { in: ['PENDING', 'UNCERTAIN'] } },
      });
      if (openPayouts > 0) {
        throw AppError.conflict(
          'An M-Pesa payout is already in progress or awaiting confirmation for this bill.',
          'VENDOR_BILL_PAYOUT_OPEN',
        );
      }

      await this.markPaidInTx(tx, before, {
        method: dto.method,
        reference,
        paidOn: dto.paidOn,
        paidById: ctx.userId,
        actorId: ctx.userId,
      });

      return tx.vendorBill.findUniqueOrThrow({
        where: { id: before.id },
        include: BILL_INCLUDE,
      });
    });

    return this.renderView(updated);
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
      await lockVendorBillRow(tx, before.id);
      const openPayouts = await tx.payout.count({
        where: { vendorBillId: before.id, state: { in: ['PENDING', 'UNCERTAIN'] } },
      });
      if (openPayouts > 0) {
        throw AppError.conflict(
          'An M-Pesa payout is already in progress or awaiting confirmation for this bill.',
          'VENDOR_BILL_PAYOUT_OPEN',
        );
      }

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

    return this.renderView(updated);
  }
}

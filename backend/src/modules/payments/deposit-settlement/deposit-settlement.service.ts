import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { parseDateOnly } from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { smsKes } from '../../../common/money/money.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { periodOf, todayInNairobi } from '../../billing/billing-math.js';
import { InvoiceIssuer } from '../../billing/invoices/invoice-issuer.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { compareItems, type InspectionItem } from '../../portfolio/inspections/inspection-rules.js';
import { tenancyScope } from '../../portfolio/property-scope.js';
import { LedgerService } from '../ledger.service.js';
import { PaymentsService, receiptNumber } from '../payments.service.js';
import type {
  ApproveDepositSettlementDto,
  RecordDepositRefundDto,
  SaveDepositSettlementDto,
} from './deposit-settlement.dto.js';
import {
  chargeLinesOf,
  MAX_DEDUCTIONS,
  planApproval,
  settlementAmounts,
} from './settlement-math.js';

type SettlementRow = Prisma.DepositSettlementGetPayload<{ include: { deductions: true } }>;

/** Statuses in which the statement is with the tenant. */
export const OPEN_WITH_TENANT = ['SENT_TO_TENANT', 'AGREED', 'DISPUTED'] as const;
/** Statuses that block the one-step `POST /tenancies/:id/deposit/settle` (including `APPROVED` so refunds can't be paid twice). */
export const BLOCKS_ONE_STEP_SETTLE = [...OPEN_WITH_TENANT, 'APPROVED'] as const;
const EDITABLE = ['DRAFT', ...OPEN_WITH_TENANT] as const;

export const REFUND_METHOD_LABEL: Record<RecordDepositRefundDto['method'], string> = {
  MPESA: 'M-Pesa',
  BANK: 'Bank',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
};

const invalid = (field: string, message: string) => AppError.fieldInvalid(field, message);

/**
 * Phase 14: the move-out deposit statement, approval, booking and manual refund recording.
 * Staff list what is kept from the deposit, send it for the tenant to agree or dispute, approve
 * it once the tenancy has ended (invoicing move-out charges and applying the deposit), and record
 * the refund payout with optional separation of duties.
 */
@Injectable()
export class DepositSettlementService {
  private readonly log = new Logger(DepositSettlementService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly issuer: InvoiceIssuer,
    @Optional() private readonly payments?: PaymentsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async tenancy(tenancyId: string) {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: {
          select: { id: true, firstName: true, lastName: true, phone: true, userId: true },
        },
        unit: {
          select: {
            id: true,
            number: true,
            propertyId: true,
            property: { select: { name: true } },
          },
        },
      },
    });
    if (!t) throw AppError.notFound('Tenancy');
    return t;
  }

  private load(tenancyId: string): Promise<SettlementRow | null> {
    return this.db.depositSettlement.findUnique({
      where: { tenancyId },
      include: { deductions: { orderBy: { position: 'asc' } } },
    });
  }

  private async invoiceNumbersOf(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.db.invoice.findMany({
      where: { id: { in: ids } },
      select: { id: true, number: true },
    });
    return new Map(rows.map((i) => [i.id, i.number]));
  }

  private baseView(s: SettlementRow, liveHeld: bigint, numbers: Map<string, string>) {
    return {
      id: s.id,
      tenancyId: s.tenancyId,
      status: s.status,
      note: s.note,
      sentAt: s.sentAt,
      respondedAt: s.respondedAt,
      disputeReason: s.disputeReason,
      updatedAt: s.updatedAt,
      deductions: s.deductions.map((d) => ({
        id: d.id,
        kind: d.kind,
        reason: d.reason,
        amount: d.amount,
        invoiceId: d.invoiceId,
        invoiceNumber: d.invoiceId ? (numbers.get(d.invoiceId) ?? null) : null,
        inspectionArea: d.inspectionArea,
        photoUploadId: d.photoUploadId,
      })),
      ...settlementAmounts(s, liveHeld, s.deductions),
    };
  }

  private async staffView(s: SettlementRow, liveHeld: bigint) {
    const invoiceIds = [
      ...s.deductions.map((d) => d.invoiceId).filter((x): x is string => !!x),
      ...(s.chargesInvoiceId ? [s.chargesInvoiceId] : []),
    ];
    const [numbers, approver, appliedPayment] = await Promise.all([
      this.invoiceNumbersOf(invoiceIds),
      s.approvedById
        ? this.db.user.findUnique({
            where: { id: s.approvedById },
            select: { firstName: true, lastName: true },
          })
        : Promise.resolve(null),
      s.appliedPaymentId
        ? this.db.payment.findUnique({
            where: { id: s.appliedPaymentId },
            select: { number: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      ...this.baseView(s, liveHeld, numbers),
      approvedById: s.approvedById,
      approvedByName: approver ? `${approver.firstName} ${approver.lastName}`.trim() : null,
      approvedAt: s.approvedAt,
      resolutionNote: s.resolutionNote,
      chargesInvoiceId: s.chargesInvoiceId,
      chargesInvoiceNumber: s.chargesInvoiceId ? (numbers.get(s.chargesInvoiceId) ?? null) : null,
      appliedPaymentId: s.appliedPaymentId,
      appliedPaymentNumber: appliedPayment?.number ?? null,
      refundAmount: s.refundAmount,
      refundPaidAt: s.refundPaidAt,
      refundPaidById: s.refundPaidById,
      refundMethod: s.refundMethod,
      refundReference: s.refundReference,
    };
  }

  private async tenantView(s: SettlementRow, liveHeld: bigint) {
    const invoiceIds = s.deductions.map((d) => d.invoiceId).filter((x): x is string => !!x);
    const numbers = await this.invoiceNumbersOf(invoiceIds);
    return {
      ...this.baseView(s, liveHeld, numbers),
      refundPaidAt: s.refundPaidAt,
      refundReference: s.refundReference,
    };
  }

  /** Move-out areas worse than at move-in, with their photos (the evidence for damage). */
  private async damageSuggestions(tenancyId: string) {
    const rows = await this.db.inspection.findMany({
      where: { tenancyId },
      select: { kind: true, items: true },
    });
    const moveIn = rows.find((r) => r.kind === 'MOVE_IN');
    const moveOut = rows.find((r) => r.kind === 'MOVE_OUT');
    if (!moveIn || !moveOut) return [];
    const outItems = moveOut.items as unknown as InspectionItem[];
    const byArea = new Map(outItems.map((i) => [i.area.trim().toLowerCase(), i]));
    return compareItems(moveIn.items as unknown as InspectionItem[], outItems)
      .filter((r) => r.worse)
      .map((r) => {
        const item = byArea.get(r.area.trim().toLowerCase());
        return {
          area: item?.area ?? r.area,
          moveInCondition: r.before ?? null,
          moveOutCondition: r.after ?? null,
          note: item?.note ?? null,
          photoUploadIds: item?.photoUploadIds ?? [],
        };
      });
  }

  private async moveOutPhotoIds(tenancyId: string): Promise<Set<string>> {
    const out = await this.db.inspection.findUnique({
      where: { tenancyId_kind: { tenancyId, kind: 'MOVE_OUT' } },
      select: { photoUploadIds: true },
    });
    return new Set(out?.photoUploadIds ?? []);
  }

  /** Staff: the statement (or null) and what to build it from. */
  async get(tenancyId: string) {
    const t = await this.tenancy(tenancyId);
    const [s, damage, open, org] = await Promise.all([
      this.load(tenancyId),
      this.damageSuggestions(tenancyId),
      this.ledger.openInvoices(this.db, t.tenantId),
      this.db.organization.findUniqueOrThrow({
        where: { id: t.orgId },
        select: { depositRefundSecondApprover: true },
      }),
    ]);
    return {
      settlement: s ? await this.staffView(s, t.depositHeld) : null,
      depositHeld: t.depositHeld,
      depositRefundSecondApprover: org.depositRefundSecondApprover,
      suggestions: {
        damage,
        unpaidInvoices: open.map((i) => ({
          id: i.id,
          number: i.number,
          dueDate: i.dueDate,
          balance: i.balance,
        })),
      },
    };
  }

  /** Staff: create the draft, or replace its lines. Editing a sent one takes it back to draft. */
  async save(tenancyId: string, dto: SaveDepositSettlementDto) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    if (t.status === 'ACTIVE') {
      throw AppError.conflict('Give notice or move the tenant out first', 'TENANCY_ACTIVE');
    }
    const existing = await this.load(tenancyId);
    if (existing && !(EDITABLE as readonly string[]).includes(existing.status)) {
      throw AppError.conflict(
        'This deposit settlement is approved and can no longer be changed.',
        'DEPOSIT_SETTLEMENT_LOCKED',
      );
    }
    if (dto.deductions.length > MAX_DEDUCTIONS) {
      throw invalid('deductions', `At most ${MAX_DEDUCTIONS} lines.`);
    }

    const open = new Map(
      (await this.ledger.openInvoices(this.db, t.tenantId)).map((i) => [i.id, i]),
    );
    const photos = await this.moveOutPhotoIds(tenancyId);
    const seenInvoices = new Set<string>();
    const lines = dto.deductions.map((d, i) => {
      const field = `deductions.${i}`;
      const reason = d.reason.trim();
      if (!reason) throw invalid(`${field}.reason`, 'Give a reason.');
      const amount = BigInt(d.amount);
      if (amount <= 0n) throw invalid(`${field}.amount`, 'Enter an amount above zero.');
      let invoiceId: string | null = null;
      if (d.kind === 'UNPAID_INVOICE') {
        const inv = d.invoiceId ? open.get(d.invoiceId) : undefined;
        if (!inv) throw invalid(`${field}.invoiceId`, 'Pick one of the tenant’s unpaid invoices.');
        if (seenInvoices.has(inv.id)) {
          throw invalid(`${field}.invoiceId`, `Invoice ${inv.number} is listed twice.`);
        }
        seenInvoices.add(inv.id);
        if (amount > inv.balance) {
          throw invalid(
            `${field}.amount`,
            `That is more than invoice ${inv.number}’s balance (${smsKes(inv.balance)}).`,
          );
        }
        invoiceId = inv.id;
      }
      if (d.photoUploadId && !photos.has(d.photoUploadId)) {
        throw invalid(`${field}.photoUploadId`, 'Pick a photo from the move-out inspection.');
      }
      return {
        position: i,
        kind: d.kind,
        reason,
        amount,
        invoiceId,
        inspectionArea: d.kind === 'DAMAGE' ? d.inspectionArea?.trim() || null : null,
        photoUploadId: d.photoUploadId ?? null,
      };
    });

    const reopening = !!existing && existing.status !== 'DRAFT';
    await this.db.$transaction(async (tx) => {
      const draft = {
        status: 'DRAFT' as const,
        note: dto.note?.trim() || null,
        depositHeldAtSend: null,
        sentAt: null,
        sentById: null,
        respondedAt: null,
        disputeReason: null,
        resolutionNote: null,
      };
      const s = existing
        ? await tx.depositSettlement.update({ where: { id: existing.id }, data: draft })
        : await tx.depositSettlement.create({
            data: { ...draft, orgId: ctx.orgId, tenancyId, createdById: ctx.userId },
          });
      await tx.depositDeduction.deleteMany({ where: { settlementId: s.id } });
      if (lines.length) {
        await tx.depositDeduction.createMany({
          data: lines.map((l) => ({ ...l, orgId: ctx.orgId, settlementId: s.id })),
        });
      }
      await this.audit.record(
        {
          action: reopening ? 'deposit_settlement.reopen' : 'deposit_settlement.save',
          entity: 'tenancy',
          entityId: tenancyId,
          before: existing
            ? { status: existing.status, deductions: existing.deductions.length }
            : null,
          after: {
            status: 'DRAFT',
            deductions: lines.length,
            total: lines.reduce((sum, l) => sum + l.amount, 0n),
          },
        },
        tx,
      );
    });
    return this.get(tenancyId);
  }

  /** Staff: freeze the deposit and send the statement to the tenant. */
  async send(tenancyId: string) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    if (t.status === 'ACTIVE') {
      throw AppError.conflict('Give notice or move the tenant out first', 'TENANCY_ACTIVE');
    }
    const s = await this.load(tenancyId);
    if (!s) throw AppError.notFound('Deposit settlement');
    if (s.status !== 'DRAFT') {
      throw AppError.conflict(
        'Only a draft can be sent. Edit it first to send a new version.',
        'DEPOSIT_SETTLEMENT_NOT_DRAFT',
      );
    }
    if (!s.deductions.length && t.depositHeld <= 0n) {
      throw invalid('deductions', 'There is no deposit to settle. Add a deduction first.');
    }
    // Unpaid invoices may have been paid since the draft: never send a debt that's gone.
    await this.assertUnpaidLinesStillOpen(this.db, t.tenantId, s.deductions, 'draft');

    const sentAt = new Date();
    const amounts = settlementAmounts({ depositHeldAtSend: t.depositHeld }, 0n, s.deductions);
    await this.db.$transaction(async (tx) => {
      // Conditional on the draft we checked, so a parallel edit or send can't slip through.
      const sent = await tx.depositSettlement.updateMany({
        where: { id: s.id, status: 'DRAFT', updatedAt: s.updatedAt },
        data: {
          status: 'SENT_TO_TENANT',
          depositHeldAtSend: t.depositHeld,
          sentAt,
          sentById: ctx.userId,
        },
      });
      if (sent.count === 0) {
        throw AppError.conflict(
          'This draft was changed while you were sending it. Check it and send again.',
          'DEPOSIT_SETTLEMENT_NOT_DRAFT',
        );
      }
      await this.audit.record(
        {
          action: 'deposit_settlement.send',
          entity: 'tenancy',
          entityId: tenancyId,
          before: { status: 'DRAFT' },
          after: {
            status: 'SENT_TO_TENANT',
            held: amounts.held,
            deductionsTotal: amounts.deductionsTotal,
            refundDue: amounts.refundDue,
            stillOwed: amounts.stillOwed,
          },
        },
        tx,
      );
    });
    await this.tellTenantSent(t, amounts);
    return this.get(tenancyId);
  }

  private async assertUnpaidLinesStillOpen(
    client: Db | Tx,
    tenantId: string,
    deductions: readonly SettlementRow['deductions'][number][],
    stage: 'draft' | 'statement',
  ) {
    const open = new Map((await this.ledger.openInvoices(client, tenantId)).map((i) => [i.id, i]));
    for (const d of deductions) {
      if (d.kind !== 'UNPAID_INVOICE' || !d.invoiceId) continue;
      const inv = open.get(d.invoiceId);
      if (!inv || d.amount > inv.balance) {
        const number =
          inv?.number ??
          (
            await client.invoice.findUnique({
              where: { id: d.invoiceId },
              select: { number: true },
            })
          )?.number ??
          'an invoice';
        throw AppError.conflict(
          stage === 'draft'
            ? `${number} has been paid since this draft. Update that line before sending.`
            : `${number} has been paid since this statement was sent. Edit and resend it.`,
          'DEPOSIT_SETTLEMENT_STALE',
        );
      }
    }
  }

  /** Staff: approve the statement on an ended tenancy, invoice move-out charges, and apply the deposit. */
  async approve(tenancyId: string, dto: ApproveDepositSettlementDto) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    if (t.status !== 'ENDED') {
      throw AppError.conflict(
        'Move the tenant out before approving the deposit settlement.',
        'TENANCY_NOT_ENDED',
      );
    }
    const s = await this.load(tenancyId);
    if (!s) throw AppError.notFound('Deposit settlement');
    if (s.status === 'DRAFT') {
      throw AppError.conflict(
        'Send the deposit statement to the tenant before approving it.',
        'DEPOSIT_SETTLEMENT_NOT_SENT',
      );
    }
    if (s.status === 'APPROVED' || s.status === 'PAID') {
      throw AppError.conflict(
        'This deposit settlement has already been approved.',
        'DEPOSIT_SETTLEMENT_LOCKED',
      );
    }
    if (Date.parse(dto.updatedAt) !== s.updatedAt.getTime()) {
      throw AppError.conflict(
        'This deposit settlement was updated. Review it again before approving.',
        'DEPOSIT_SETTLEMENT_CHANGED',
      );
    }

    const withoutAgreement = s.status !== 'AGREED';
    const resolutionNote = dto.resolutionNote?.trim() || null;
    if (withoutAgreement) {
      if (!resolutionNote || resolutionNote.length < 10 || resolutionNote.length > 1000) {
        throw invalid(
          'resolutionNote',
          'Explain why you are approving without the tenant’s agreement (10 to 1000 characters).',
        );
      }
    } else if (resolutionNote && resolutionNote.length > 1000) {
      throw invalid('resolutionNote', 'Keep the note to 1,000 characters.');
    }

    const result = await this.db.$transaction(async (tx) => {
      await this.ledger.lockTenant(tx, t.tenantId);
      const liveTenancy = await tx.tenancy.findUniqueOrThrow({
        where: { id: tenancyId },
        select: { status: true, depositHeld: true },
      });
      if (liveTenancy.status !== 'ENDED') {
        throw AppError.conflict(
          'Move the tenant out before approving the deposit settlement.',
          'TENANCY_NOT_ENDED',
        );
      }
      const fresh = await tx.depositSettlement.findUnique({
        where: { id: s.id },
        include: { deductions: { orderBy: { position: 'asc' } } },
      });
      if (!fresh) throw AppError.notFound('Deposit settlement');
      if (fresh.status === 'APPROVED' || fresh.status === 'PAID') {
        throw AppError.conflict(
          'This deposit settlement has already been approved.',
          'DEPOSIT_SETTLEMENT_LOCKED',
        );
      }
      if (fresh.updatedAt.getTime() !== s.updatedAt.getTime() || fresh.status !== s.status) {
        throw AppError.conflict(
          'This deposit settlement was updated. Review it again before approving.',
          'DEPOSIT_SETTLEMENT_CHANGED',
        );
      }
      if (fresh.depositHeldAtSend === null || liveTenancy.depositHeld !== fresh.depositHeldAtSend) {
        throw AppError.conflict(
          `The deposit held changed (${smsKes(fresh.depositHeldAtSend ?? 0n)} → ${smsKes(liveTenancy.depositHeld)}) since the statement was sent. Edit and resend it.`,
          'DEPOSIT_SETTLEMENT_STALE',
        );
      }
      await this.assertUnpaidLinesStillOpen(tx, t.tenantId, fresh.deductions, 'statement');

      const today = todayInNairobi();
      const todayDate = parseDateOnly(today);
      const chargeLines = chargeLinesOf(fresh.deductions);
      let chargesInvoiceId: string | null = null;
      if (chargeLines.length > 0) {
        chargesInvoiceId = await this.issuer.issue(tx, {
          orgId: ctx.orgId,
          tenancy: {
            id: tenancyId,
            tenantId: t.tenantId,
            unitId: t.unitId,
            unit: { propertyId: t.unit.propertyId },
          },
          kind: 'ADHOC',
          period: periodOf(today),
          issueDate: todayDate,
          dueDate: todayDate,
          lines: chargeLines.map((l) => ({
            kind: 'CHARGE' as const,
            description: l.description,
            quantity: '1.000',
            unitAmount: l.amount,
            amount: l.amount,
          })),
          createdById: ctx.userId,
        });
      }

      // Re-read live balances after `issuer.issue`, since `onIssued` -> `applyCredit` may have
      // spent existing tenant credit on the named unpaid invoices and/or the new charges invoice.
      const liveOpen = new Map(
        (await this.ledger.openInvoices(tx, t.tenantId)).map((i) => [i.id, i.balance]),
      );
      const plan = planApproval({
        held: liveTenancy.depositHeld,
        lines: fresh.deductions,
        openBalances: liveOpen,
        chargesInvoice: chargesInvoiceId
          ? { id: chargesInvoiceId, openBalance: liveOpen.get(chargesInvoiceId) ?? 0n }
          : null,
      });

      let appliedPaymentId: string | null = null;
      if (plan.toApply > 0n) {
        const number = await receiptNumber(tx, ctx.orgId, today);
        const payment = await tx.payment.create({
          data: {
            orgId: ctx.orgId,
            number,
            tenantId: t.tenantId,
            tenancyId,
            channelId: null,
            method: 'DEPOSIT',
            amount: plan.toApply,
            unallocated: 0n,
            receivedAt: parseDateOnly(today),
            note: 'Deposit settlement',
            recordedById: ctx.userId,
          },
        });
        appliedPaymentId = payment.id;
        for (const a of plan.allocations) {
          await this.ledger.allocate(tx, {
            orgId: ctx.orgId,
            paymentId: payment.id,
            invoiceId: a.invoiceId,
            amount: a.amount,
            userId: ctx.userId,
          });
        }
        await this.ledger.depositEntry(tx, {
          orgId: ctx.orgId,
          tenancyId,
          kind: 'APPLIED',
          amount: -plan.toApply,
          paymentId: payment.id,
          reference: number,
          note: 'Deposit settlement',
          userId: ctx.userId,
        });
        await this.ledger.refreshCredit(tx, t.tenantId);
      }

      const approvedAt = new Date();
      const nextStatus = plan.refundAmount === 0n ? ('PAID' as const) : ('APPROVED' as const);
      const updated = await tx.depositSettlement.updateMany({
        where: { id: fresh.id, updatedAt: fresh.updatedAt },
        data: {
          status: nextStatus,
          approvedById: ctx.userId,
          approvedAt,
          resolutionNote,
          chargesInvoiceId,
          appliedPaymentId,
          refundAmount: plan.refundAmount,
          stillOwedAmount: plan.stillOwed,
          ...(nextStatus === 'PAID' ? { refundPaidAt: approvedAt } : {}),
        },
      });
      if (updated.count === 0) {
        throw AppError.conflict(
          'This deposit settlement was updated. Review it again before approving.',
          'DEPOSIT_SETTLEMENT_CHANGED',
        );
      }

      await this.audit.record(
        {
          action: 'deposit_settlement.approve',
          entity: 'tenancy',
          entityId: tenancyId,
          before: { status: fresh.status },
          after: {
            status: nextStatus,
            held: liveTenancy.depositHeld,
            deductionsTotal: fresh.deductions.reduce((sum, d) => sum + d.amount, 0n),
            applied: plan.toApply,
            refundAmount: plan.refundAmount,
            stillOwed: plan.stillOwed,
            chargesInvoiceId,
            appliedPaymentId,
            withoutAgreement,
            ...(resolutionNote ? { resolutionNote } : {}),
          },
        },
        tx,
      );

      return {
        appliedPaymentId,
        refundAmount: plan.refundAmount,
        stillOwed: plan.stillOwed,
      };
    });

    await this.tellTenantApproved(t, {
      refundAmount: result.refundAmount,
      stillOwed: result.stillOwed,
    });
    if (result.appliedPaymentId && this.payments) {
      await this.payments.notifyReceipt(result.appliedPaymentId);
    }
    if (withoutAgreement) {
      const name = `${t.tenant.firstName} ${t.tenant.lastName}`.trim();
      const where = `${t.unit.number}, ${t.unit.property.name}`;
      await this.notifications
        ?.notifyOrgStaff(t.orgId, {
          kind: 'DEPOSIT_SETTLEMENT_APPROVED',
          title: `Deposit settlement approved without tenant agreement · ${where}`,
          body: `${name}: ${resolutionNote}`,
          actionUrl: `/app/tenants/${t.tenant.id}`,
        })
        .catch(() => undefined);
    }
    return this.get(tenancyId);
  }

  /** Staff: record that the approved refund was paid out by hand. */
  async recordRefund(tenancyId: string, dto: RecordDepositRefundDto) {
    const ctx = orgContext();
    const t = await this.tenancy(tenancyId);
    const s = await this.load(tenancyId);
    if (!s) throw AppError.notFound('Deposit settlement');
    if (s.status !== 'APPROVED') {
      throw AppError.conflict(
        'Only an approved deposit settlement has a refund waiting to be recorded.',
        'DEPOSIT_SETTLEMENT_NOT_APPROVED',
      );
    }

    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: ctx.orgId },
      select: { name: true, depositRefundSecondApprover: true },
    });
    if (org.depositRefundSecondApprover && s.approvedById === ctx.userId) {
      throw new AppError(
        403,
        'SAME_APPROVER',
        'Someone other than the approver must record this refund.',
      );
    }

    const reference = dto.reference.trim();
    if (reference.length < 1 || reference.length > 60) {
      throw invalid('reference', 'Enter a reference (1 to 60 characters).');
    }
    const today = todayInNairobi();
    if (dto.paidOn > today) {
      throw invalid('paidOn', 'The payment date can’t be in the future.');
    }
    const approvedDay = s.approvedAt ? todayInNairobi(s.approvedAt) : today;
    if (dto.paidOn < approvedDay) {
      throw invalid('paidOn', `The payment date can’t be before it was approved (${approvedDay}).`);
    }

    const refundAmount = await this.db.$transaction(async (tx) => {
      await this.ledger.lockTenant(tx, t.tenantId);
      const fresh = await tx.depositSettlement.findUniqueOrThrow({ where: { id: s.id } });
      if (fresh.status !== 'APPROVED') {
        throw AppError.conflict(
          'Only an approved deposit settlement has a refund waiting to be recorded.',
          'DEPOSIT_SETTLEMENT_NOT_APPROVED',
        );
      }
      const liveTenancy = await tx.tenancy.findUniqueOrThrow({
        where: { id: tenancyId },
        select: { depositHeld: true },
      });
      if (
        fresh.refundAmount === null ||
        fresh.refundAmount <= 0n ||
        liveTenancy.depositHeld !== fresh.refundAmount
      ) {
        throw AppError.conflict(
          `The deposit held (${smsKes(liveTenancy.depositHeld)}) no longer matches the approved refund (${smsKes(fresh.refundAmount ?? 0n)}).`,
          'DEPOSIT_SETTLEMENT_STALE',
        );
      }
      const amount = fresh.refundAmount;
      await this.ledger.depositEntry(tx, {
        orgId: ctx.orgId,
        tenancyId,
        kind: 'REFUNDED',
        amount: -amount,
        reference,
        note: 'Deposit settlement refund',
        userId: ctx.userId,
      });
      const updated = await tx.depositSettlement.updateMany({
        where: { id: fresh.id, status: 'APPROVED' },
        data: {
          status: 'PAID',
          refundPaidAt: parseDateOnly(dto.paidOn),
          refundPaidById: ctx.userId,
          refundMethod: dto.method,
          refundReference: reference,
        },
      });
      if (updated.count === 0) {
        throw AppError.conflict(
          'Only an approved deposit settlement has a refund waiting to be recorded.',
          'DEPOSIT_SETTLEMENT_NOT_APPROVED',
        );
      }
      await this.audit.record(
        {
          action: 'deposit_settlement.refund',
          entity: 'tenancy',
          entityId: tenancyId,
          before: { status: 'APPROVED', held: liveTenancy.depositHeld },
          after: {
            status: 'PAID',
            refundAmount: amount,
            method: dto.method,
            reference,
            paidOn: dto.paidOn,
          },
        },
        tx,
      );
      return amount;
    });

    await this.tellTenantRefundPaid(t, org.name, refundAmount, dto.method, reference);
    return this.get(tenancyId);
  }

  private async tellTenantSent(
    t: Awaited<ReturnType<DepositSettlementService['tenancy']>>,
    amounts: { refundDue: bigint; stillOwed: bigint },
  ) {
    if (!this.notifications) return;
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: t.orgId },
      select: { name: true },
    });
    const figure =
      amounts.stillOwed > 0n
        ? `Amount still owed: ${smsKes(amounts.stillOwed)}.`
        : `Refund due: ${smsKes(amounts.refundDue)}.`;
    const text =
      `${org.name}: your deposit statement for unit ${t.unit.number} is ready. ${figure} ` +
      'Open your KodiHQ portal to agree or raise a concern.';
    await this.sendTenantNotice(t, 'Your deposit statement is ready', text);
  }

  private async tellTenantApproved(
    t: Awaited<ReturnType<DepositSettlementService['tenancy']>>,
    amounts: { refundAmount: bigint; stillOwed: bigint },
  ) {
    if (!this.notifications) return;
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: t.orgId },
      select: { name: true },
    });
    const figure =
      amounts.stillOwed > 0n
        ? `Amount still owed: ${smsKes(amounts.stillOwed)}.`
        : `Refund due: ${smsKes(amounts.refundAmount)}.`;
    const text = `${org.name}: your deposit settlement for unit ${t.unit.number} is approved. ${figure}`;
    await this.sendTenantNotice(t, 'Your deposit settlement is approved', text);
  }

  private async tellTenantRefundPaid(
    t: Awaited<ReturnType<DepositSettlementService['tenancy']>>,
    orgName: string,
    refundAmount: bigint,
    method: RecordDepositRefundDto['method'],
    reference: string,
  ) {
    if (!this.notifications) return;
    const methodLabel = REFUND_METHOD_LABEL[method] ?? method;
    const text = `${orgName}: your deposit refund of ${smsKes(refundAmount)} was paid (${methodLabel} ${reference}).`;
    await this.sendTenantNotice(t, 'Your deposit refund was paid', text);
  }

  private async sendTenantNotice(
    t: Awaited<ReturnType<DepositSettlementService['tenancy']>>,
    title: string,
    text: string,
  ) {
    if (!this.notifications) return;
    try {
      await this.notifications.sendSms(
        { kind: 'org', orgId: t.orgId, type: 'deposit_settlement' },
        t.tenant.phone,
        text,
      );
    } catch (err) {
      // The settlement action committed; the tenant also gets an in-app notice.
      this.log.warn({ err, tenancyId: t.id }, 'Deposit settlement SMS failed');
    }
    if (t.tenant.userId) {
      await this.notifications
        .notifyUser({
          userId: t.tenant.userId,
          orgId: t.orgId,
          tenantId: t.tenant.id,
          kind: 'DEPOSIT_SETTLEMENT',
          title,
          body: text,
          actionUrl: '/tenant',
        })
        .catch(() => undefined);
    }
  }

  // ── Tenant portal (called inside the tenant's own organisation context) ──

  /** The tenant's view: nothing until a statement is sent (drafts are staff-only). */
  async forTenant(tenancyId: string) {
    const t = await this.tenancy(tenancyId);
    const s = await this.load(tenancyId);
    if (!s || s.status === 'DRAFT') return null;
    return this.tenantView(s, t.depositHeld);
  }

  /** The tenant agrees with, or disputes, the version they were shown (`sentAt`). */
  async respond(
    tenancyId: string,
    answer: { kind: 'agree' } | { kind: 'dispute'; reason: string },
    shownSentAt: string,
  ) {
    const t = await this.tenancy(tenancyId);
    const s = await this.load(tenancyId);
    if (!s || s.status === 'DRAFT') throw AppError.notFound('Deposit statement');
    if (s.status !== 'SENT_TO_TENANT') {
      throw AppError.conflict(
        'This deposit statement has already been answered.',
        'DEPOSIT_SETTLEMENT_NOT_OPEN',
      );
    }
    const changed = () =>
      AppError.conflict(
        'The statement was updated. Please review it again.',
        'DEPOSIT_SETTLEMENT_CHANGED',
      );
    if (!s.sentAt || Date.parse(shownSentAt) !== s.sentAt.getTime()) throw changed();
    let disputeReason: string | null = null;
    if (answer.kind === 'dispute') {
      disputeReason = answer.reason.trim();
      if (disputeReason.length < 10 || disputeReason.length > 1000) {
        throw invalid('reason', 'Tell us what you disagree with (10 to 1000 characters).');
      }
    }
    const status = answer.kind === 'agree' ? 'AGREED' : 'DISPUTED';
    await this.db.$transaction(async (tx) => {
      const done = await tx.depositSettlement.updateMany({
        where: { id: s.id, status: 'SENT_TO_TENANT', sentAt: s.sentAt },
        data: { status, respondedAt: new Date(), disputeReason },
      });
      if (done.count === 0) throw changed();
      await this.audit.record(
        {
          action:
            answer.kind === 'agree' ? 'deposit_settlement.agree' : 'deposit_settlement.dispute',
          entity: 'tenancy',
          entityId: tenancyId,
          before: { status: 'SENT_TO_TENANT' },
          after: { status, ...(disputeReason ? { reason: disputeReason } : {}) },
        },
        tx,
      );
    });

    const name = `${t.tenant.firstName} ${t.tenant.lastName}`.trim();
    const where = `${t.unit.number}, ${t.unit.property.name}`;
    await this.notifications
      ?.notifyOrgStaff(t.orgId, {
        kind: 'DEPOSIT_SETTLEMENT_RESPONSE',
        title:
          answer.kind === 'agree'
            ? `${name} agreed to the deposit statement · ${where}`
            : `${name} disputed the deposit statement · ${where}`,
        body:
          answer.kind === 'agree'
            ? 'The tenant agreed to the deductions and the refund.'
            : `The tenant's concern: ${disputeReason}`,
        actionUrl: `/app/tenants/${t.tenant.id}`,
      })
      .catch(() => undefined);
    return this.forTenant(tenancyId);
  }

  /** True while a statement is open with the tenant or approved (the one-step deposit settle must wait). */
  async isOpenWithTenant(tenancyId: string) {
    const s = await this.db.depositSettlement.findUnique({
      where: { tenancyId },
      select: { status: true },
    });
    return !!s && (BLOCKS_ONE_STEP_SETTLE as readonly string[]).includes(s.status);
  }
}

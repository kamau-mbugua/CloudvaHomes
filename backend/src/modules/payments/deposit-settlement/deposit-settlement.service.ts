import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { smsKes } from '../../../common/money/money.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { approvalRuleApplies } from '../../approvals/approval-rules.math.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { periodOf, todayInNairobi } from '../../billing/billing-math.js';
import { InvoiceIssuer } from '../../billing/invoices/invoice-issuer.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import {
  compareItems,
  PHONE_COOLING_OFF_DAYS,
  phoneSignableFrom,
  type InspectionItem,
} from '../../portfolio/inspections/inspection-rules.js';
import { tenancyScope } from '../../portfolio/property-scope.js';
import { ownershipTenancyError } from '../../portfolio/units/units.service.js';
import { LedgerService } from '../ledger.service.js';
import { PaymentsService, receiptNumber } from '../payments.service.js';
import { renderDepositSettlementPdf } from './deposit-settlement-pdf.js';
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

export type RefundDestinationKind = 'TENANT_PHONE' | 'FORWARDING_PHONE';

export interface RefundDestinationOption {
  to: RefundDestinationKind;
  phoneMasked: string | null;
  allowed: boolean;
  reason: string | null;
}

/** "+254712345678" → "07•••678", matching KodiHQ's payout status display. */
export function maskMpesaPhone(phone: string): string {
  if (/^\+254\d{9}$/.test(phone)) {
    return `0${phone[4]}•••${phone.slice(-3)}`;
  }
  return `•••• ${phone.slice(-4)}`;
}

export function isKenyanMpesaMobile(phone: string | null | undefined): phone is string {
  return Boolean(phone && /^\+254[17]\d{8}$/.test(phone));
}

const invalid = (field: string, message: string) => AppError.fieldInvalid(field, message);

/**
 * Phase 14: the move-out deposit statement, approval, booking, manual and M-Pesa B2C refund
 * payouts, and the move-out statement PDF.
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
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            phoneChangedAt: true,
            userId: true,
          },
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
    if (t.kind === 'OWNERSHIP') throw ownershipTenancyError();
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

  /** Allowed M-Pesa refund destinations for a tenancy, with masked numbers and block reasons. */
  refundDestinationsFor(
    t: {
      noticeSource: string | null;
      forwardingPhone: string | null;
      tenant: { phone: string; phoneChangedAt: Date | null };
    },
    settlement?: { approvedAt: Date | null } | null,
    now = new Date(),
  ): RefundDestinationOption[] {
    const signableFrom = phoneSignableFrom(t.tenant.phoneChangedAt, now);
    const changedAfterApproval = Boolean(
      settlement?.approvedAt &&
      t.tenant.phoneChangedAt &&
      t.tenant.phoneChangedAt > settlement.approvedAt,
    );
    let tenantAllowed = true;
    let tenantReason: string | null = null;
    if (changedAfterApproval) {
      tenantAllowed = false;
      tenantReason =
        "The tenant's phone was changed after this refund was approved. Record the refund by hand after confirming the number with the tenant.";
    } else if (signableFrom && t.tenant.phoneChangedAt) {
      tenantAllowed = false;
      tenantReason = `Changed by staff on ${todayInNairobi(t.tenant.phoneChangedAt)}; available from ${todayInNairobi(signableFrom)}`;
    } else if (!isKenyanMpesaMobile(t.tenant.phone)) {
      tenantAllowed = false;
      tenantReason = 'Not a Kenyan M-Pesa mobile number';
    }

    let forwardingAllowed = true;
    let forwardingReason: string | null = null;
    if (!t.forwardingPhone) {
      forwardingAllowed = false;
      forwardingReason = 'No forwarding phone on file';
    } else if (t.noticeSource !== 'TENANT') {
      forwardingAllowed = false;
      forwardingReason = 'Entered by staff, not by the tenant';
    } else if (!isKenyanMpesaMobile(t.forwardingPhone)) {
      forwardingAllowed = false;
      forwardingReason = 'Not a Kenyan M-Pesa mobile number';
    }

    return [
      {
        to: 'TENANT_PHONE',
        phoneMasked: t.tenant.phone ? maskMpesaPhone(t.tenant.phone) : null,
        allowed: tenantAllowed,
        reason: tenantReason,
      },
      {
        to: 'FORWARDING_PHONE',
        phoneMasked: t.forwardingPhone ? maskMpesaPhone(t.forwardingPhone) : null,
        allowed: forwardingAllowed,
        reason: forwardingReason,
      },
    ];
  }

  /** Resolves and validates the chosen M-Pesa refund destination phone, throwing on disallowed ones. */
  resolveRefundDestinationPhone(
    t: {
      noticeSource: string | null;
      forwardingPhone: string | null;
      tenant: { phone: string; phoneChangedAt: Date | null };
    },
    to: RefundDestinationKind,
    settlement?: { approvedAt: Date | null } | null,
    now = new Date(),
  ): string {
    if (to === 'TENANT_PHONE') {
      if (
        settlement?.approvedAt &&
        t.tenant.phoneChangedAt &&
        t.tenant.phoneChangedAt > settlement.approvedAt
      ) {
        throw AppError.conflict(
          "The tenant's phone was changed after this refund was approved. Record the refund by hand after confirming the number with the tenant.",
          'TENANT_PHONE_CHANGED_AFTER_APPROVAL',
        );
      }
      const from = phoneSignableFrom(t.tenant.phoneChangedAt, now);
      if (from) {
        const day = todayInNairobi(from);
        throw AppError.conflict(
          `The tenant's phone number was changed in the last ${PHONE_COOLING_OFF_DAYS} days. ` +
            `To protect them, M-Pesa refunds to this number are available from ${day}, or record the refund by hand.`,
          'TENANT_PHONE_RECENTLY_CHANGED',
        );
      }
      if (!isKenyanMpesaMobile(t.tenant.phone)) {
        throw invalid('to', 'The tenant’s phone is not a Kenyan M-Pesa mobile number.');
      }
      return t.tenant.phone;
    }

    if (!t.forwardingPhone) {
      throw AppError.conflict(
        'This tenancy has no forwarding phone number.',
        'NO_FORWARDING_PHONE',
      );
    }
    if (t.noticeSource !== 'TENANT') {
      throw AppError.conflict(
        'Only a forwarding number entered by the tenant in their portal can receive M-Pesa refunds.',
        'FORWARDING_PHONE_NOT_FROM_TENANT',
      );
    }
    if (!isKenyanMpesaMobile(t.forwardingPhone)) {
      throw invalid('to', 'The forwarding phone is not a Kenyan M-Pesa mobile number.');
    }
    return t.forwardingPhone;
  }

  /** Shared second-approver guard for manual `/refund`, M-Pesa `/payout`, and `/payout/resolve`. */
  assertNotSameApprover(
    rule: { minAmount: bigint } | null | undefined,
    settlement: { approvedById: string | null; refundAmount: bigint | null },
    callerUserId: string,
  ) {
    if (
      approvalRuleApplies(rule, settlement.refundAmount) &&
      settlement.approvedById === callerUserId
    ) {
      throw new AppError(
        403,
        'SAME_APPROVER',
        'Someone other than the approver must record this refund.',
      );
    }
  }

  /** Rejects when an M-Pesa B2C payout is already in flight (`PENDING`) or unconfirmed (`UNCERTAIN`). */
  async assertNoOpenRefundPayout(client: Db | Tx, settlementId: string) {
    const open = await client.payout.findFirst({
      where: { depositSettlementId: settlementId, state: { in: ['PENDING', 'UNCERTAIN'] } },
      select: { id: true },
    });
    if (open) {
      throw AppError.conflict(
        'An M-Pesa refund payout is already in progress or awaiting confirmation.',
        'DEPOSIT_REFUND_PAYOUT_OPEN',
      );
    }
  }

  /** Loads the scoped tenancy, its settlement (if any), the org, and its DEPOSIT_REFUND approval rule. */
  async loadForRefundPayout(tenancyId: string) {
    const t = await this.tenancy(tenancyId);
    const [s, org, depositRule] = await Promise.all([
      this.load(tenancyId),
      this.db.organization.findUniqueOrThrow({
        where: { id: t.orgId },
        select: { id: true, name: true },
      }),
      this.db.approvalRule.findUnique({
        where: { orgId_kind: { orgId: t.orgId, kind: 'DEPOSIT_REFUND' } },
      }),
    ]);
    return { tenancy: t, settlement: s, org, depositRule };
  }

  /** Staff: the statement (or null) and what to build it from. */
  async get(tenancyId: string) {
    const t = await this.tenancy(tenancyId);
    const [s, damage, open, depositRule, b2cAccount, meteredMeters] = await Promise.all([
      this.load(tenancyId),
      this.damageSuggestions(tenancyId),
      this.ledger.openInvoices(this.db, t.tenantId),
      this.db.approvalRule.findUnique({
        where: { orgId_kind: { orgId: t.orgId, kind: 'DEPOSIT_REFUND' } },
      }),
      this.db.payoutAccount.findFirst({
        where: { kind: 'MPESA_B2C' },
        select: { id: true, secretsEnc: true },
      }),
      this.db.meter.count({
        where: {
          unitId: t.unit.id,
          status: 'ACTIVE',
          chargeType: {
            status: 'ACTIVE',
            kind: 'METERED',
            billTo: { in: ['OCCUPANT', 'OCCUPANT_OR_OWNER'] },
            OR: [{ unitIds: { isEmpty: true } }, { unitIds: { has: t.unit.id } }],
          },
        },
      }),
    ]);
    const latestPayout = s
      ? await this.db.payout.findFirst({
          where: { depositSettlementId: s.id },
          orderBy: { createdAt: 'desc' },
        })
      : null;
    const settlement = s ? await this.staffView(s, t.depositHeld) : null;

    return {
      settlement,
      depositHeld: t.depositHeld,
      depositRefundSecondApprover: approvalRuleApplies(
        depositRule,
        settlement ? settlement.refundDue : t.depositHeld,
      ),
      payoutAccount: Boolean(b2cAccount && b2cAccount.secretsEnc.length > 0),
      needsFinalBill: meteredMeters > 0 && !t.finalBillInvoiceId && !t.finalBillSkippedReason,
      refundPayout: latestPayout
        ? {
            state: latestPayout.state,
            amount: latestPayout.amount,
            phoneMasked: latestPayout.phone ? maskMpesaPhone(latestPayout.phone) : null,
            receipt: latestPayout.receipt,
            resultDesc: latestPayout.resultDesc,
            createdAt: latestPayout.createdAt,
          }
        : null,
      refundDestinations: this.refundDestinationsFor(t, s),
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

      const statementAmounts = settlementAmounts(fresh, liveTenancy.depositHeld, fresh.deductions);
      const depositRule = await tx.approvalRule.findUnique({
        where: { orgId_kind: { orgId: ctx.orgId, kind: 'DEPOSIT_REFUND' } },
      });
      if (
        approvalRuleApplies(depositRule, statementAmounts.refundDue) &&
        fresh.sentById === ctx.userId
      ) {
        throw AppError.conflict(
          'Someone other than the person who sent the statement must approve it.',
          'SAME_PERSON',
        );
      }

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
    if (result.refundAmount > 0n && this.notifications) {
      try {
        const depositRule = await this.db.approvalRule.findUnique({
          where: { orgId_kind: { orgId: t.orgId, kind: 'DEPOSIT_REFUND' } },
        });
        if (approvalRuleApplies(depositRule, result.refundAmount)) {
          const name = `${t.tenant.firstName} ${t.tenant.lastName}`.trim();
          const where = `${t.unit.number}, ${t.unit.property.name}`;
          const recipients = await this.notifications.findStaffWithPermission(t.orgId, {
            permission: 'payments:refund',
            propertyId: t.unit.propertyId,
            excludeUserId: ctx.userId,
          });
          await this.notifications.notifyUsers(recipients, {
            orgId: t.orgId,
            kind: 'APPROVALS_PENDING',
            title: `Approved, waiting for someone else to pay: ${where}`,
            body: `${name} · ${smsKes(result.refundAmount)}`,
            actionUrl: '/app/approvals',
          });
        }
      } catch (err) {
        this.log.warn({ err, tenancyId }, 'Deposit approval notification failed');
      }
    }
    return this.get(tenancyId);
  }

  /**
   * Shared transactional booking for a paid deposit refund (called by hand `/refund`, B2C
   * callback `succeed`, and manual `payout/resolve`). Takes `orgId`, `paidById`, and `actorId`
   * explicitly so it works inside webhook contexts where there is no signed-in user.
   */
  async markRefundPaid(
    tx: Tx,
    p: {
      orgId: string;
      settlementId: string;
      method: RecordDepositRefundDto['method'];
      reference: string;
      paidById: string;
      paidOn: string;
      payoutId?: string | null;
      actorId: string | null;
    },
  ): Promise<{
    tenancyId: string;
    refundAmount: bigint;
    /** The deposit held just before booking, when it didn't equal the refund (payouts only). */
    heldMismatch: bigint | null;
  }> {
    const initial = await tx.depositSettlement.findFirst({
      where: { id: p.settlementId, orgId: p.orgId },
      select: { id: true, tenancyId: true, status: true },
    });
    if (!initial || initial.status !== 'APPROVED') {
      throw AppError.conflict(
        'Only an approved deposit settlement has a refund waiting to be recorded.',
        'DEPOSIT_SETTLEMENT_NOT_APPROVED',
      );
    }
    const tenancyMeta = await tx.tenancy.findFirstOrThrow({
      where: { id: initial.tenancyId, orgId: p.orgId },
      select: { id: true, tenantId: true },
    });
    await this.ledger.lockTenant(tx, tenancyMeta.tenantId);

    const fresh = await tx.depositSettlement.findFirstOrThrow({
      where: { id: p.settlementId, orgId: p.orgId },
    });
    if (fresh.status !== 'APPROVED') {
      throw AppError.conflict(
        'Only an approved deposit settlement has a refund waiting to be recorded.',
        'DEPOSIT_SETTLEMENT_NOT_APPROVED',
      );
    }
    if (!p.payoutId) {
      await this.assertNoOpenRefundPayout(tx, fresh.id);
    }
    const liveTenancy = await tx.tenancy.findFirstOrThrow({
      where: { id: tenancyMeta.id, orgId: p.orgId },
      select: { depositHeld: true },
    });
    // A hand-recorded refund must match the deposit held. An M-Pesa payout (`payoutId`) has
    // already sent the money: refusing would leave it paid but never booked, so it is booked for
    // the amount sent and staff are told the deposit had changed (`heldMismatch`).
    const mismatch = fresh.refundAmount !== null && liveTenancy.depositHeld !== fresh.refundAmount;
    if (fresh.refundAmount === null || fresh.refundAmount <= 0n || (mismatch && !p.payoutId)) {
      throw AppError.conflict(
        `The deposit held (${smsKes(liveTenancy.depositHeld)}) no longer matches the approved refund (${smsKes(fresh.refundAmount ?? 0n)}).`,
        'DEPOSIT_SETTLEMENT_STALE',
      );
    }

    const amount = fresh.refundAmount;
    await this.ledger.depositEntry(tx, {
      orgId: p.orgId,
      tenancyId: tenancyMeta.id,
      kind: 'REFUNDED',
      amount: -amount,
      reference: p.reference,
      note: 'Deposit settlement refund',
      userId: p.paidById,
    });
    const updated = await tx.depositSettlement.updateMany({
      where: { id: fresh.id, orgId: p.orgId, status: 'APPROVED' },
      data: {
        status: 'PAID',
        refundPaidAt: parseDateOnly(p.paidOn),
        refundPaidById: p.paidById,
        refundMethod: p.method,
        refundReference: p.reference,
        ...(p.payoutId ? { payoutId: p.payoutId } : {}),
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
        entityId: tenancyMeta.id,
        orgId: p.orgId,
        actorId: p.actorId,
        before: { status: 'APPROVED', held: liveTenancy.depositHeld },
        after: {
          status: 'PAID',
          refundAmount: amount,
          method: p.method,
          reference: p.reference,
          paidOn: p.paidOn,
          ...(p.payoutId ? { payoutId: p.payoutId } : {}),
          ...(mismatch ? { depositHeldMismatch: true } : {}),
        },
      },
      tx,
    );
    return {
      tenancyId: tenancyMeta.id,
      refundAmount: amount,
      heldMismatch: mismatch ? liveTenancy.depositHeld : null,
    };
  }

  /**
   * An M-Pesa refund was confirmed but the deposit held had changed while it was in flight (for
   * example a reversed deposit payment). The refund is booked; a person must check the deposit.
   * Runs from the B2C callback, so it takes ids explicitly (no signed-in user).
   */
  async notifyRefundHeldMismatch(p: {
    orgId: string;
    tenancyId: string;
    refundAmount: bigint;
    heldBefore: bigint;
  }) {
    if (!this.notifications) return;
    const t = await this.db.tenancy.findFirst({
      where: { id: p.tenancyId, orgId: p.orgId },
      include: {
        tenant: { select: { id: true, firstName: true, lastName: true } },
        unit: { select: { number: true, property: { select: { name: true } } } },
      },
    });
    if (!t) return;
    await this.notifications
      .notifyOrgStaff(p.orgId, {
        kind: 'DEPOSIT_REFUND_MISMATCH',
        title: `Check the deposit · ${t.unit.number}, ${t.unit.property.name}`,
        body:
          `A refund of ${smsKes(p.refundAmount)} to ${t.tenant.firstName} ${t.tenant.lastName} was paid by M-Pesa, ` +
          `but the deposit held had changed to ${smsKes(p.heldBefore)} while it was being sent. ` +
          'Check the tenancy’s deposit.',
        actionUrl: `/app/tenants/${t.tenant.id}`,
      })
      .catch(() => undefined);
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

    const depositRule = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId: ctx.orgId, kind: 'DEPOSIT_REFUND' } },
    });
    this.assertNotSameApprover(depositRule, s, ctx.userId);
    await this.assertNoOpenRefundPayout(this.db, s.id);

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

    const { refundAmount } = await this.db.$transaction((tx) =>
      this.markRefundPaid(tx, {
        orgId: ctx.orgId,
        settlementId: s.id,
        method: dto.method,
        reference,
        paidById: ctx.userId,
        paidOn: dto.paidOn,
        actorId: ctx.userId,
      }),
    );

    await this.notifyRefundPaid({
      orgId: ctx.orgId,
      tenancyId: t.id,
      refundAmount,
      method: dto.method,
      reference,
    });
    return this.get(tenancyId);
  }

  /**
   * Post-commit notice when a deposit refund is paid (hand-recorded or B2C callback/resolve).
   * Takes explicit `orgId` and `tenancyId` so it works inside webhook contexts without `orgContext()`.
   */
  async notifyRefundPaid(p: {
    orgId: string;
    tenancyId: string;
    refundAmount: bigint;
    method: RecordDepositRefundDto['method'];
    reference: string;
  }) {
    if (!this.notifications) return;
    const [t, org] = await Promise.all([
      this.db.tenancy.findFirst({
        where: { id: p.tenancyId, orgId: p.orgId },
        include: {
          tenant: { select: { id: true, phone: true, userId: true } },
          unit: { select: { number: true } },
        },
      }),
      this.db.organization.findUnique({
        where: { id: p.orgId },
        select: { name: true },
      }),
    ]);
    if (!t || !org) return;
    const methodLabel = REFUND_METHOD_LABEL[p.method] ?? p.method;
    const text =
      `${org.name}: your deposit refund of ${smsKes(p.refundAmount)} was paid (${methodLabel} ${p.reference}). ` +
      'Your move-out statement is in your KodiHQ portal.';
    try {
      await this.notifications.sendSms(
        { kind: 'org', orgId: p.orgId, type: 'deposit_settlement' },
        t.tenant.phone,
        text,
      );
    } catch (err) {
      this.log.warn({ err, tenancyId: t.id }, 'Deposit refund paid SMS failed');
    }
    if (t.tenant.userId) {
      await this.notifications
        .notifyUser({
          userId: t.tenant.userId,
          orgId: p.orgId,
          tenantId: t.tenant.id,
          kind: 'DEPOSIT_SETTLEMENT',
          title: 'Your deposit refund was paid',
          body: text,
          actionUrl: '/tenant',
        })
        .catch(() => undefined);
    }
  }

  /**
   * Alerts the tenant on their primary phone on file AND (if different) on the forwarding phone
   * that their M-Pesa refund is being sent.
   */
  async notifyRefundSending(p: {
    orgId: string;
    orgName: string;
    tenancyId: string;
    tenant: { id: string; phone: string; userId: string | null };
    amount: bigint;
    destinationPhone: string;
  }) {
    if (!this.notifications) return;
    const masked = maskMpesaPhone(p.destinationPhone);
    const text = `${p.orgName}: your deposit refund of ${smsKes(p.amount)} is being sent by M-Pesa to ${masked}.`;
    const recipients =
      p.destinationPhone === p.tenant.phone
        ? [p.tenant.phone]
        : [p.tenant.phone, p.destinationPhone];
    for (const phone of recipients) {
      try {
        await this.notifications.sendSms(
          { kind: 'org', orgId: p.orgId, type: 'deposit_settlement' },
          phone,
          text,
        );
      } catch (err) {
        this.log.warn({ err, tenancyId: p.tenancyId }, 'Deposit refund sending SMS failed');
      }
    }
    if (p.tenant.userId) {
      await this.notifications
        .notifyUser({
          userId: p.tenant.userId,
          orgId: p.orgId,
          tenantId: p.tenant.id,
          kind: 'DEPOSIT_SETTLEMENT',
          title: 'Your deposit refund is on its way',
          body: text,
          actionUrl: '/tenant',
        })
        .catch(() => undefined);
    }
  }

  /** Renders the move-out statement PDF on demand for `APPROVED` or `PAID` settlements. */
  async pdf(tenancyId: string): Promise<{ buffer: Buffer; filename: string }> {
    const t = await this.tenancy(tenancyId);
    const s = await this.load(tenancyId);
    if (!s || (s.status !== 'APPROVED' && s.status !== 'PAID')) {
      throw AppError.conflict(
        'The move-out statement PDF is available once the deposit settlement is approved.',
        'DEPOSIT_SETTLEMENT_NOT_APPROVED',
      );
    }

    const invoiceIds = s.deductions.map((d) => d.invoiceId).filter((x): x is string => !!x);
    const [org, numbers, approver, appliedPayment] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: t.orgId },
        select: { name: true },
      }),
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
            include: {
              allocations: {
                include: { invoice: { select: { number: true } } },
                orderBy: { createdAt: 'asc' },
              },
            },
          })
        : Promise.resolve(null),
    ]);

    const amounts = settlementAmounts(s, t.depositHeld, s.deductions);
    const withoutAgreement =
      Boolean(s.resolutionNote) || !s.respondedAt || Boolean(s.disputeReason);
    const buffer = await renderDepositSettlementPdf({
      organization: org.name,
      property: t.unit.property.name,
      unit: t.unit.number,
      tenantName: `${t.tenant.firstName} ${t.tenant.lastName}`.trim(),
      startDate: formatDateOnly(t.startDate),
      endDate: formatDateOnlyOrNull(t.endDate),
      status: s.status,
      heldAtSend: amounts.held,
      deductions: s.deductions.map((d) => ({
        kind: d.kind,
        reason: d.reason,
        amount: d.amount,
        invoiceNumber: d.invoiceId ? (numbers.get(d.invoiceId) ?? null) : null,
        inspectionArea: d.inspectionArea,
      })),
      deductionsTotal: amounts.deductionsTotal,
      note: s.note,
      appliedPaymentNumber: appliedPayment?.number ?? null,
      appliedAmount: appliedPayment?.amount ?? 0n,
      allocations: (appliedPayment?.allocations ?? []).map((a) => ({
        invoiceNumber: a.invoice.number,
        amount: a.amount,
      })),
      refundAmount: amounts.refundDue,
      stillOwed: amounts.stillOwed,
      refundPaidOn: s.refundPaidAt ? todayInNairobi(s.refundPaidAt) : null,
      refundMethod: s.refundMethod,
      refundReference: s.refundReference,
      approvedOn: s.approvedAt ? todayInNairobi(s.approvedAt) : null,
      approvedByName: approver ? `${approver.firstName} ${approver.lastName}`.trim() : null,
      withoutAgreement,
      resolutionNote: s.resolutionNote,
      respondedOn: s.respondedAt ? todayInNairobi(s.respondedAt) : null,
      disputeReason: s.disputeReason,
    });

    const safeUnit = t.unit.number.replace(/[^A-Za-z0-9_-]/g, '_');
    return { buffer, filename: `Move-out-statement-${safeUnit}.pdf` };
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

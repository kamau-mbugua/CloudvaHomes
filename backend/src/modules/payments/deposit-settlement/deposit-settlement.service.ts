import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import { smsKes } from '../../../common/money/money.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { DB, type Db } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { compareItems, type InspectionItem } from '../../portfolio/inspections/inspection-rules.js';
import { tenancyScope } from '../../portfolio/property-scope.js';
import { LedgerService } from '../ledger.service.js';
import type { SaveDepositSettlementDto } from './deposit-settlement.dto.js';
import { MAX_DEDUCTIONS, settlementAmounts } from './settlement-math.js';

type SettlementRow = Prisma.DepositSettlementGetPayload<{ include: { deductions: true } }>;

/** Statuses in which the statement is with the tenant (the one-step deposit settle waits). */
export const OPEN_WITH_TENANT = ['SENT_TO_TENANT', 'AGREED', 'DISPUTED'] as const;
const EDITABLE = ['DRAFT', ...OPEN_WITH_TENANT] as const;

const invalid = (field: string, message: string) => AppError.fieldInvalid(field, message);

/**
 * Phase 14, slice 1: the move-out deposit statement. Staff list what is kept from the deposit
 * (damage from the exit inspection, cleaning, unpaid invoices, other), send it, and the tenant
 * agrees or disputes it in the portal. No money moves here: approval, booking and the refund
 * payout are later slices.
 */
@Injectable()
export class DepositSettlementService {
  private readonly log = new Logger(DepositSettlementService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async tenancy(tenancyId: string) {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id: tenancyId }, tenancyScope()] },
      include: {
        tenant: {
          select: { id: true, firstName: true, lastName: true, phone: true, userId: true },
        },
        unit: { select: { number: true, property: { select: { name: true } } } },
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

  private async view(s: SettlementRow, liveHeld: bigint) {
    const invoiceIds = s.deductions.map((d) => d.invoiceId).filter((x): x is string => !!x);
    const invoices = invoiceIds.length
      ? await this.db.invoice.findMany({
          where: { id: { in: invoiceIds } },
          select: { id: true, number: true },
        })
      : [];
    const numbers = new Map(invoices.map((i) => [i.id, i.number]));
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
    const [s, damage, open] = await Promise.all([
      this.load(tenancyId),
      this.damageSuggestions(tenancyId),
      this.ledger.openInvoices(this.db, t.tenantId),
    ]);
    return {
      settlement: s ? await this.view(s, t.depositHeld) : null,
      depositHeld: t.depositHeld,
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
    const open = new Map(
      (await this.ledger.openInvoices(this.db, t.tenantId)).map((i) => [i.id, i]),
    );
    for (const d of s.deductions) {
      if (d.kind !== 'UNPAID_INVOICE' || !d.invoiceId) continue;
      const inv = open.get(d.invoiceId);
      if (!inv || d.amount > inv.balance) {
        const number =
          inv?.number ??
          (
            await this.db.invoice.findUnique({
              where: { id: d.invoiceId },
              select: { number: true },
            })
          )?.number ??
          'an invoice';
        throw AppError.conflict(
          `${number} has been paid since this draft. Update that line before sending.`,
          'DEPOSIT_SETTLEMENT_STALE',
        );
      }
    }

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
    await this.tellTenant(t, amounts);
    return this.get(tenancyId);
  }

  private async tellTenant(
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
    try {
      await this.notifications.sendSms(
        { kind: 'org', orgId: t.orgId, type: 'deposit_settlement' },
        t.tenant.phone,
        text,
      );
    } catch (err) {
      // The statement is sent either way; the tenant also gets an in-app notice.
      this.log.warn({ err, tenancyId: t.id }, 'Deposit statement SMS failed');
    }
    if (t.tenant.userId) {
      await this.notifications
        .notifyUser({
          userId: t.tenant.userId,
          orgId: t.orgId,
          tenantId: t.tenant.id,
          kind: 'DEPOSIT_SETTLEMENT',
          title: 'Your deposit statement is ready',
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
    return this.view(s, t.depositHeld);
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

  /** True while a statement is with the tenant (the one-step deposit settle must wait). */
  async isOpenWithTenant(tenancyId: string) {
    const s = await this.db.depositSettlement.findUnique({
      where: { tenancyId },
      select: { status: true },
    });
    return !!s && (OPEN_WITH_TENANT as readonly string[]).includes(s.status);
  }
}

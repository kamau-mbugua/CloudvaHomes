import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { emptyContext, runWithContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import { smsKes } from '../../common/money/money.js';
import type { Payout, PayoutMethod, Prisma, Remittance } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { remittanceRuleApplies } from '../approvals/approval-rules.math.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { periodOf, todayInNairobi } from '../billing/billing-math.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { computeLoanRepaymentDeduction } from '../partners/partners.rules.js';
import { nextCode } from '../portfolio/codes.js';
import { landlordScope } from '../portfolio/property-scope.js';
import { monthBounds } from '../reports/report-math.js';
import { covers, remittanceFor } from './agency-math.js';
import type {
  CancelRemittanceDto,
  ListRemittancesQueryDto,
  PayRemittanceDto,
} from './agency.dto.js';
import { LandlordLedgerService } from './landlord-ledger.service.js';
import { activeOrgId } from './org.js';
import { WebhookOutbox } from '../webhooks/webhook-outbox.service.js';

const LANDLORD = {
  landlord: {
    select: { id: true, code: true, name: true, payoutMethod: true, payoutHint: true },
  },
  repaymentPlan: {
    select: {
      partner: { select: { name: true, lenderName: true } },
    },
  },
} as const;
type Row = Remittance & {
  landlord: {
    id: string;
    code: string;
    name: string;
    payoutMethod: PayoutMethod | null;
    payoutHint: string | null;
  };
  repaymentPlan: {
    partner: { name: string; lenderName: string | null };
  } | null;
};

/** How a remittance was (or is being) paid, for `markPaid`. */
export interface PaidWith {
  method: PayoutMethod;
  reference: string;
  paidAt: string; // YYYY-MM-DD
  userId: string | null;
  masked: string | null;
}

const stateError = (message: string) => AppError.conflict(message, 'REMITTANCE_STATE');

/**
 * Payouts to landlords (design §5.3): draft → approve (a different person) → paid, or
 * cancelled. Paying writes the REMITTANCE ledger entry, bringing the balance covered to zero.
 */
export type LenderPaymentCreatedHook = (event: {
  orgId: string;
  lenderPaymentId: string;
  lenderName: string;
  amountMinor: bigint;
  actorUserId: string;
}) => Promise<void>;

@Injectable()
export class RemittancesService {
  private readonly log = new Logger(RemittancesService.name);
  private lenderPaymentCreatedHook?: LenderPaymentCreatedHook;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: LandlordLedgerService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly outbox?: WebhookOutbox,
  ) {}

  /** Registers a post-commit hook called when paying a remittance creates a LenderPayment (slice 8). */
  onLenderPaymentCreated(hook: LenderPaymentCreatedHook) {
    this.lenderPaymentCreatedHook = hook;
  }

  private async view(rows: Row[]) {
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [r.draftedById, r.approvedById, r.paidById])
          .filter((x): x is string => !!x),
      ),
    ];
    const users = ids.length
      ? await this.db.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const u = new Map(users.map((x) => [x.id, { id: x.id, name: `${x.firstName} ${x.lastName}` }]));
    const payouts = rows.length
      ? await this.db.payout.findMany({
          where: { remittanceId: { in: rows.map((r) => r.id) } },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    const latest = new Map<string, Payout>();
    for (const p of payouts) {
      if (p.remittanceId && !latest.has(p.remittanceId)) latest.set(p.remittanceId, p);
    }
    const who = (id: string | null) => (id ? (u.get(id) ?? { id, name: 'Unknown user' }) : null);
    return rows.map((r) => {
      const activity = r.collections - r.commission - r.expenses + r.adjustments;
      const signedNet = r.direction === 'TO_LANDLORD' ? r.net : -r.net;
      return {
        id: r.id,
        number: r.number,
        landlord: { id: r.landlord.id, code: r.landlord.code, name: r.landlord.name },
        /** Where it would be paid now (the landlord's current payout details, masked). */
        payoutTo: r.landlord.payoutMethod
          ? { method: r.landlord.payoutMethod, masked: r.landlord.payoutHint }
          : null,
        period: r.period,
        direction: r.direction,
        broughtForward: signedNet + r.loanRepayment - activity,
        collections: r.collections,
        commission: r.commission,
        expenses: r.expenses,
        adjustments: r.adjustments,
        loanRepayment: r.loanRepayment,
        repaymentPlanId: r.repaymentPlanId,
        lenderName: r.repaymentPlan
          ? r.repaymentPlan.partner.lenderName || r.repaymentPlan.partner.name
          : null,
        net: r.net,
        status: r.status,
        draftedBy: who(r.draftedById),
        approvedBy: who(r.approvedById),
        approvedAt: r.approvedAt,
        paidBy: who(r.paidById),
        paidAt: r.paidAt,
        method: r.method,
        reference: r.reference,
        payoutMasked: r.payoutMasked,
        cancelledReason: r.cancelledReason,
        payout: payoutView(latest.get(r.id)),
        createdAt: r.createdAt,
      };
    });
  }

  async list(q: ListRemittancesQueryDto) {
    const where: Prisma.RemittanceWhereInput = {
      landlord: landlordScope(),
      ...(q.landlordId ? { landlordId: q.landlordId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.period ? { period: q.period } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.remittance.findMany({
        where,
        include: LANDLORD,
        orderBy: [{ createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.remittance.count({ where }),
    ]);
    return paginated(await this.view(rows), total, q);
  }

  async get(id: string) {
    return (await this.view([await this.find(id)]))[0]!;
  }

  /** Drafts the month's remittance: everything payable up to now, with what changed since the last one. */
  async draft(landlordId: string, period: string, userId: string | null) {
    const l = await this.ledger.findLandlord(landlordId);
    const orgId = activeOrgId();
    let id: string;
    try {
      id = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "landlords" WHERE "id" = ${l.id}::uuid FOR UPDATE`;
        const open = await tx.remittance.findFirst({
          where: {
            landlordId: l.id,
            OR: [
              { status: { in: ['DRAFT', 'APPROVED'] } },
              { period, status: { not: 'CANCELLED' } },
            ],
          },
        });
        if (open) {
          throw AppError.conflict(
            open.period === period
              ? `There is already a remittance for ${period} (${open.number})`
              : `Finish or cancel ${open.number} before drafting another`,
            'REMITTANCE_EXISTS',
          );
        }
        const { start, end } = monthBounds(period);
        const agreements = (
          await tx.managementAgreement.findMany({ where: { landlordId: l.id } })
        ).filter(
          (a) =>
            covers(
              {
                startDate: formatDateOnly(a.startDate),
                endDate: a.endDate ? formatDateOnly(a.endDate) : null,
                propertyIds: [],
              },
              '',
              formatDateOnly(end),
            ) ||
            covers(
              {
                startDate: formatDateOnly(a.startDate),
                endDate: a.endDate ? formatDateOnly(a.endDate) : null,
                propertyIds: [],
              },
              '',
              formatDateOnly(start),
            ),
        );
        await this.ledger.bookFixedCommission(tx, l.id, period, agreements, userId);
        const cutoff = new Date();
        const previous = await tx.remittance.findFirst({
          where: { landlordId: l.id, status: { not: 'CANCELLED' } },
          orderBy: { cutoff: 'desc' },
          select: { cutoff: true },
        });
        const since = await tx.landlordLedgerEntry.groupBy({
          by: ['kind'],
          where: {
            landlordId: l.id,
            bucket: 'PAYABLE',
            createdAt: { lte: cutoff, ...(previous ? { gt: previous.cutoff } : {}) },
            kind: { notIn: ['REMITTANCE', 'LOAN_REPAYMENT'] },
          },
          _sum: { amount: true },
        });
        const sum = (k: string) => since.find((s) => s.kind === k)?._sum.amount ?? 0n;
        const balance = (await this.ledger.balances(tx, l.id, cutoff)).payable;
        const base = remittanceFor(balance);
        let net = base.net;
        let loanRepayment = 0n;
        let repaymentPlanId: string | null = null;
        if (base.direction === 'TO_LANDLORD' && balance > 0n) {
          const activePlan = await tx.repaymentPlan.findFirst({
            where: { landlordId: l.id, status: 'ACTIVE' },
            select: { id: true },
          });
          if (activePlan) {
            // Plan review change 1: lock plan row FOR UPDATE after landlord lock and subtract
            // pending deductions on DRAFT/APPROVED/SENDING remittances.
            await tx.$queryRaw`
              SELECT id FROM "repayment_plans" WHERE id = ${activePlan.id}::uuid FOR UPDATE
            `;
            const livePlan = await tx.repaymentPlan.findUnique({ where: { id: activePlan.id } });
            if (livePlan) {
              const pendingAgg = await tx.remittance.aggregate({
                where: {
                  repaymentPlanId: livePlan.id,
                  status: { in: ['DRAFT', 'APPROVED', 'SENDING'] },
                },
                _sum: { loanRepayment: true },
              });
              const pendingMinor = pendingAgg._sum.loanRepayment ?? 0n;
              loanRepayment = computeLoanRepaymentDeduction(
                livePlan,
                period,
                balance,
                pendingMinor,
              );
              if (loanRepayment > 0n) {
                net = balance - loanRepayment;
                repaymentPlanId = livePlan.id;
              }
            }
          }
        }
        const direction = base.direction;
        const year = period.slice(0, 4);
        const row = await tx.remittance.create({
          data: {
            orgId,
            number: await nextCode(tx, orgId, `remittance:${year}`, `REM-${year}-`, 6),
            landlordId: l.id,
            period,
            direction,
            collections: sum('COLLECTION'),
            commission: -sum('COMMISSION'),
            expenses: -sum('EXPENSE'),
            adjustments: sum('ADJUSTMENT') + sum('DEPOSIT'),
            loanRepayment,
            repaymentPlanId,
            net,
            cutoff,
            draftedById: userId,
          },
        });
        await this.audit.record(
          {
            action: 'remittance.draft',
            entity: 'remittance',
            entityId: row.id,
            after: { number: row.number, period, direction, net, loanRepayment },
          },
          tx,
        );
        return row.id;
      });
    } catch (e) {
      if (violatesUnique(e, 'remittances_one_live_per_period')) {
        throw AppError.conflict(`There is already a remittance for ${period}`, 'REMITTANCE_EXISTS');
      }
      throw e;
    }
    const draftedView = await this.get(id);
    if (userId !== null && this.notifications) {
      try {
        const recipients = await this.notifications.findStaffWithPermission(orgId, {
          permission: 'remittances:approve',
          requireAllProperties: true,
          excludeUserId: userId,
        });
        await this.notifications.notifyUsers(recipients, {
          orgId,
          kind: 'APPROVALS_PENDING',
          title: `Remittance to approve · ${draftedView.number}`,
          body: `${draftedView.landlord.name} · ${smsKes(draftedView.net)}`,
          actionUrl: '/app/approvals',
        });
      } catch (err) {
        this.log.warn({ err, remittanceId: id }, 'Remittance draft notification failed');
      }
    }
    return draftedView;
  }

  async approve(id: string) {
    const ctx = orgContext();
    const r = await this.find(id);
    if (r.status !== 'DRAFT') throw stateError('Only a draft can be approved');
    if (r.draftedById === ctx.userId) {
      throw AppError.conflict(
        'Someone other than the person who drafted it must approve it',
        'SAME_PERSON',
      );
    }
    requireStepUp();
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.remittance.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'APPROVED', approvedById: ctx.userId, approvedAt: new Date() },
      });
      if (!count) throw stateError('Someone else just changed this remittance');
      await this.audit.record(
        {
          action: 'remittance.approve',
          entity: 'remittance',
          entityId: id,
          after: { number: r.number, net: r.net },
        },
        tx,
      );
    });
    if (r.direction === 'TO_LANDLORD' && this.notifications) {
      try {
        const rule = await this.db.approvalRule.findUnique({
          where: { orgId_kind: { orgId: ctx.orgId, kind: 'REMITTANCE' } },
        });
        if (remittanceRuleApplies(rule, r)) {
          const recipients = await this.notifications.findStaffWithPermission(ctx.orgId, {
            permission: 'remittances:pay',
            requireAllProperties: true,
            excludeUserId: ctx.userId,
          });
          await this.notifications.notifyUsers(recipients, {
            orgId: ctx.orgId,
            kind: 'APPROVALS_PENDING',
            title: `Approved, waiting for someone else to pay: ${r.number}`,
            body: `${r.landlord.name} · ${smsKes(r.net)}`,
            actionUrl: '/app/approvals',
          });
        }
      } catch (err) {
        this.log.warn({ err, remittanceId: id }, 'Remittance approval notification failed');
      }
    }
    return this.get(id);
  }

  /**
   * When the organisation's REMITTANCE approval rule applies, the person who approved a remittance
   * can't release it: record it paid by hand, or settle an unconfirmed M-Pesa payout.
   */
  async assertNotApproverUnderRule(
    r: Pick<Remittance, 'direction' | 'net' | 'approvedById'>,
    userId: string,
    message: string,
  ) {
    if (r.direction !== 'TO_LANDLORD' || r.approvedById !== userId) return;
    const { orgId } = orgContext();
    const rule = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId, kind: 'REMITTANCE' } },
    });
    if (remittanceRuleApplies(rule, r)) throw AppError.conflict(message, 'SAME_PERSON');
  }

  async pay(id: string, dto: PayRemittanceDto) {
    const ctx = orgContext();
    const r = await this.find(id);
    if (r.status !== 'APPROVED') throw stateError('Only an approved remittance can be marked paid');
    const paidAt = dto.paidAt ?? todayInNairobi();
    if (paidAt > todayInNairobi())
      throw AppError.fieldInvalid('paidAt', 'The date can’t be in the future');
    await this.assertNotApproverUnderRule(
      r,
      ctx.userId,
      'Someone other than the person who approved it must record it paid.',
    );
    requireStepUp();
    const landlord = await this.db.landlord.findUniqueOrThrow({ where: { id: r.landlordId } });
    const masked = landlord.payoutMethod === dto.method ? landlord.payoutHint : null;
    const paidMeta = await this.db.$transaction((tx) =>
      this.markPaid(tx, r, 'APPROVED', {
        method: dto.method,
        reference: dto.reference.trim(),
        paidAt,
        userId: ctx.userId,
        masked,
      }),
    );
    if (paidMeta?.lenderPaymentId && paidMeta.lenderName && r.loanRepayment > 0n) {
      if (this.lenderPaymentCreatedHook) {
        await this.lenderPaymentCreatedHook({
          orgId: r.orgId,
          lenderPaymentId: paidMeta.lenderPaymentId,
          lenderName: paidMeta.lenderName,
          amountMinor: r.loanRepayment,
          actorUserId: ctx.userId,
        });
      } else {
        await this.notifyLenderPaymentDue(r.orgId, r.loanRepayment, paidMeta.lenderName);
      }
    }
    return this.get(id);
  }

  /** Notifies staff with remittances:pay when a remittance with a loan repayment deduction is paid (§6). */
  async notifyLenderPaymentDue(orgId: string, amountMinor: bigint, lenderName: string) {
    if (!this.notifications || amountMinor <= 0n) return;
    try {
      const recipients = await this.notifications.findStaffWithPermission(orgId, {
        permission: 'remittances:pay',
        requireAllProperties: true,
      });
      await this.notifications.notifyUsers(recipients, {
        orgId,
        kind: 'APPROVALS_PENDING',
        title: `Advance repayment of ${smsKes(amountMinor)} due to ${lenderName}`,
        body: `Record the payment to ${lenderName} once sent.`,
        actionUrl: '/app/remittances?tab=lender-payments',
      });
    } catch (err) {
      this.log.warn({ err, orgId }, 'Lender payment due notification failed');
    }
  }

  /**
   * PAID + the REMITTANCE ledger entry (and LOAN_REPAYMENT + LenderPayment if deducted), from
   * `from` (APPROVED for a manual payment, SENDING for an M-Pesa payout). Throws if someone else
   * changed it first.
   */
  async markPaid(
    tx: Tx,
    r: Pick<
      Remittance,
      | 'id'
      | 'orgId'
      | 'number'
      | 'period'
      | 'landlordId'
      | 'direction'
      | 'net'
      | 'loanRepayment'
      | 'repaymentPlanId'
    >,
    from: 'APPROVED' | 'SENDING',
    paid: PaidWith,
  ): Promise<{ lenderName: string | null; lenderPaymentId: string | null }> {
    const { count } = await tx.remittance.updateMany({
      where: { id: r.id, status: from },
      data: {
        status: 'PAID',
        paidById: paid.userId,
        paidAt: parseDateOnly(paid.paidAt),
        method: paid.method,
        reference: paid.reference,
        payoutMasked: paid.masked,
      },
    });
    if (!count) throw stateError('Someone else just changed this remittance');
    await this.ledger.write(tx, {
      orgId: r.orgId,
      landlordId: r.landlordId,
      bucket: 'PAYABLE',
      kind: 'REMITTANCE',
      amount: r.direction === 'TO_LANDLORD' ? -r.net : r.net,
      remittanceId: r.id,
      occurredAt: paid.paidAt,
      memo: `${r.number} ${r.direction === 'TO_LANDLORD' ? 'paid to the landlord' : 'received from the landlord'}, ref ${paid.reference}`,
      userId: paid.userId,
    });

    let lenderName: string | null = null;
    let lenderPaymentId: string | null = null;
    if (r.loanRepayment > 0n && r.repaymentPlanId) {
      await tx.$queryRaw`
        SELECT id FROM "repayment_plans" WHERE id = ${r.repaymentPlanId}::uuid FOR UPDATE
      `;
      const plan = await tx.repaymentPlan.findUniqueOrThrow({
        where: { id: r.repaymentPlanId },
        include: {
          partner: { select: { id: true, name: true, lenderName: true, connection: true } },
        },
      });
      lenderName = plan.partner.lenderName || plan.partner.name;

      await this.ledger.write(tx, {
        orgId: r.orgId,
        landlordId: r.landlordId,
        bucket: 'PAYABLE',
        kind: 'LOAN_REPAYMENT',
        amount: -r.loanRepayment,
        remittanceId: r.id,
        occurredAt: paid.paidAt,
        memo: `${r.number} advance repayment to ${lenderName}`,
        userId: paid.userId,
      });

      // Plan review change 1: add uncapped so collectedMinor <= totalMinor constraint fails loudly
      // if anything ever attempted to over-collect.
      const newCollected = plan.collectedMinor + r.loanRepayment;
      const reachedTotal = newCollected >= plan.totalMinor;
      const planUpdated = await tx.repaymentPlan.updateMany({
        where: { id: plan.id, collectedMinor: plan.collectedMinor },
        data: {
          collectedMinor: newCollected,
          ...(reachedTotal && plan.status === 'ACTIVE'
            ? { status: 'COMPLETED', endedAt: new Date(), endedReason: null }
            : {}),
        },
      });
      if (planUpdated.count === 0) {
        throw stateError('Someone else just updated the repayment plan');
      }

      const createdLp = await tx.lenderPayment.create({
        data: {
          orgId: r.orgId,
          repaymentPlanId: plan.id,
          remittanceId: r.id,
          landlordId: r.landlordId,
          partnerId: plan.partnerId,
          amountMinor: r.loanRepayment,
          status: 'DUE',
        },
        select: { id: true },
      });
      lenderPaymentId = createdLp.id;

      // Plan review change 2: only API partners get partner_webhook_deliveries rows.
      if (plan.partner.connection === 'API') {
        await tx.partnerWebhookDelivery.create({
          data: {
            partnerId: plan.partnerId,
            referralId: plan.referralId,
            eventType: 'referral.repayment_deducted',
            payload: {
              type: 'referral.repayment_deducted',
              id: plan.referralId,
              amountMinor: Number(r.loanRepayment),
              period: r.period,
              remittanceNumber: r.number,
              collectedMinor: Number(newCollected),
              remainingMinor: Number(plan.totalMinor - newCollected),
            },
          },
        });
      }
    }

    await this.audit.record(
      {
        action: 'remittance.pay',
        entity: 'remittance',
        entityId: r.id,
        actorId: paid.userId,
        after: {
          number: r.number,
          net: r.net,
          loanRepayment: r.loanRepayment,
          method: paid.method,
          reference: paid.reference,
        },
      },
      tx,
    );
    await this.outbox?.emit(tx, {
      orgId: r.orgId,
      type: 'remittance.paid',
      entityId: r.id,
    });
    return { lenderName, lenderPaymentId };
  }

  async cancel(id: string, dto: CancelRemittanceDto) {
    const r = await this.find(id);
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.remittance.updateMany({
        where: { id, status: { in: ['DRAFT', 'APPROVED'] } },
        data: { status: 'CANCELLED', cancelledReason: dto.reason.trim() },
      });
      if (!count) throw stateError('A paid or cancelled remittance can’t be cancelled');
      await this.audit.record(
        {
          action: 'remittance.cancel',
          entity: 'remittance',
          entityId: id,
          after: { number: r.number, reason: dto.reason.trim() },
        },
        tx,
      );
    });
    return this.get(id);
  }

  async find(id: string): Promise<Row> {
    const r = await this.db.remittance.findFirst({
      where: { id, landlord: landlordScope() },
      include: LANDLORD,
    });
    if (!r) throw AppError.notFound('Remittance');
    return r;
  }

  /** Nightly: draft this month's remittance for landlords whose remittance day has come. */
  async draftDueAll(today = todayInNairobi()) {
    const period = periodOf(today);
    const day = Number(today.slice(8, 10));
    const agreements = await this.prisma.managementAgreement.findMany({
      where: {
        remittanceDay: { lte: day },
        startDate: { lte: parseDateOnly(today) },
        OR: [{ endDate: null }, { endDate: { gte: parseDateOnly(today) } }],
        landlord: { organization: { kind: 'AGENCY', status: { not: 'CLOSED' } } },
      },
      select: { orgId: true, landlordId: true },
    });
    const pairs = [...new Map(agreements.map((a) => [a.landlordId, a])).values()];
    let drafted = 0;
    const draftedByOrg = new Map<string, number>();
    for (const a of pairs) {
      const exists = await this.prisma.remittance.count({
        where: {
          landlordId: a.landlordId,
          OR: [{ period, status: { not: 'CANCELLED' } }, { status: { in: ['DRAFT', 'APPROVED'] } }],
        },
      });
      if (exists) continue;
      try {
        await runWithContext(emptyContext({ orgId: a.orgId }), () =>
          this.draft(a.landlordId, period, null),
        );
        drafted++;
        draftedByOrg.set(a.orgId, (draftedByOrg.get(a.orgId) ?? 0) + 1);
      } catch (e) {
        this.log.error({ err: e, landlordId: a.landlordId }, 'Remittance draft failed');
      }
    }
    if (this.notifications && draftedByOrg.size > 0) {
      for (const [orgId, count] of draftedByOrg) {
        try {
          const recipients = await this.notifications.findStaffWithPermission(orgId, {
            permission: 'remittances:approve',
            requireAllProperties: true,
          });
          await this.notifications.notifyUsers(recipients, {
            orgId,
            kind: 'APPROVALS_PENDING',
            title: count === 1 ? '1 remittance to approve' : `${count} remittances to approve`,
            body:
              count === 1
                ? `1 remittance for ${period} is waiting for approval.`
                : `${count} remittances for ${period} are waiting for approval.`,
            actionUrl: '/app/approvals',
          });
        } catch (err) {
          this.log.warn({ err, orgId }, 'Nightly remittance summary notification failed');
        }
      }
    }
    return { period, drafted };
  }
}

function payoutView(p: Payout | undefined) {
  if (!p) return null;
  return {
    id: p.id,
    state: p.state,
    amount: p.amount,
    phone: p.phone ? `•••• ${p.phone.slice(-4)}` : null,
    receipt: p.receipt,
    resultDesc: p.resultDesc,
    resolvedNote: p.resolvedNote,
    createdAt: p.createdAt,
    completedAt: p.completedAt,
  };
}

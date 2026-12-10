import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import { type PaginationQueryDto, toSkipTake } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';
import type { ApprovalRule, ApprovalRuleKind } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { settlementAmounts } from '../payments/deposit-settlement/settlement-math.js';
import { allowedPropertyIds, propertyScope, tenancyScope } from '../portfolio/property-scope.js';
import { maintenancePlace } from '../maintenance/place.js';
import { workOrderLimits } from '../maintenance/work-order-limits.js';
import { formatMonthFull } from '../accounting/period-lock.js';
import {
  APPROVAL_RULE_KINDS,
  approvalRuleApplies,
  type PendingApprovalItem,
  remittanceRuleApplies,
  sortPendingApprovals,
} from './approval-rules.math.js';
import type { SetApprovalRuleDto } from './approvals.dto.js';

export interface ApprovalRuleSummary {
  kind: ApprovalRuleKind;
  rule: { minAmount: bigint; updatedAt: Date } | null;
  peopleWhoCanApprove: number;
  peopleWhoCanRelease: number;
}

@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async getRule(kind: ApprovalRuleKind): Promise<ApprovalRule | null> {
    const { orgId } = orgContext();
    return this.db.approvalRule.findUnique({ where: { orgId_kind: { orgId, kind } } });
  }

  async listRules(): Promise<ApprovalRuleSummary[]> {
    const { orgId } = orgContext();
    const [rows, remApprovers, remReleasers, depHandlers, woApprovers, bookManagers] =
      await Promise.all([
        this.db.approvalRule.findMany(),
        this.notifications.findStaffWithPermission(orgId, {
          permission: 'remittances:approve',
          requireAllProperties: true,
        }),
        this.notifications.findStaffWithPermission(orgId, {
          permission: 'remittances:pay',
          requireAllProperties: true,
        }),
        this.notifications.findStaffWithPermission(orgId, {
          permission: 'payments:refund',
        }),
        this.notifications.findStaffWithPermission(orgId, {
          permission: 'work-orders:approve',
        }),
        this.notifications.findStaffWithPermission(orgId, {
          permission: 'accounting:manage',
          requireAllProperties: true,
        }),
      ]);
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    return APPROVAL_RULE_KINDS.map((kind) => {
      const row = byKind.get(kind) ?? null;
      return {
        kind,
        rule: row ? { minAmount: row.minAmount, updatedAt: row.updatedAt } : null,
        peopleWhoCanApprove:
          kind === 'REMITTANCE'
            ? remApprovers.length
            : kind === 'WORK_ORDER'
              ? woApprovers.length
              : kind === 'BOOKS_UNLOCK'
                ? bookManagers.length
                : depHandlers.length,
        peopleWhoCanRelease:
          kind === 'REMITTANCE'
            ? remReleasers.length
            : kind === 'WORK_ORDER'
              ? woApprovers.length
              : kind === 'BOOKS_UNLOCK'
                ? bookManagers.length
                : depHandlers.length,
      };
    });
  }

  async setRule(kind: ApprovalRuleKind, dto: SetApprovalRuleDto): Promise<ApprovalRuleSummary> {
    const ctx = orgContext();
    if (kind === 'BOOKS_UNLOCK' && dto.minAmount !== 0) {
      throw AppError.fieldInvalid(
        'minAmount',
        'Unlocking the books applies to every unlock (minAmount must be 0).',
      );
    }
    if (kind === 'REMITTANCE' || kind === 'WORK_ORDER') {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { kind: true },
      });
      if (kind === 'REMITTANCE' && org.kind !== 'AGENCY') {
        throw AppError.forbidden('AGENCY_ONLY', 'Remittances are only used by agencies');
      }
      if (kind === 'WORK_ORDER' && org.kind === 'HOST') {
        throw AppError.forbidden(
          'RENT_ONLY',
          'Work-order approval limits are only used by landlords and agencies',
        );
      }
    }
    const minAmount = BigInt(dto.minAmount);
    const existing = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId: ctx.orgId, kind } },
    });
    if (!existing || existing.minAmount !== minAmount) {
      requireStepUp();
      await this.db.$transaction(async (tx) => {
        const before = await tx.approvalRule.findUnique({
          where: { orgId_kind: { orgId: ctx.orgId, kind } },
        });
        const saved = await tx.approvalRule.upsert({
          where: { orgId_kind: { orgId: ctx.orgId, kind } },
          update: { minAmount, updatedById: ctx.userId },
          create: { orgId: ctx.orgId, kind, minAmount, updatedById: ctx.userId },
        });
        await this.audit.record(
          {
            action: 'approval_rule.set',
            entity: 'approval_rule',
            entityId: saved.id,
            before: before ? { kind: before.kind, minAmount: before.minAmount } : null,
            after: { kind: saved.kind, minAmount: saved.minAmount },
          },
          tx,
        );
      });
    }
    return (await this.listRules()).find((r) => r.kind === kind)!;
  }

  async removeRule(kind: ApprovalRuleKind): Promise<void> {
    const ctx = orgContext();
    const existing = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId: ctx.orgId, kind } },
    });
    if (!existing) return;
    requireStepUp();
    await this.db.$transaction(async (tx) => {
      const before = await tx.approvalRule.findUnique({
        where: { orgId_kind: { orgId: ctx.orgId, kind } },
      });
      if (!before) return;
      await tx.approvalRule.delete({ where: { id: before.id } });
      await this.audit.record(
        {
          action: 'approval_rule.remove',
          entity: 'approval_rule',
          entityId: before.id,
          before: { kind: before.kind, minAmount: before.minAmount },
          after: null,
        },
        tx,
      );
    });
  }

  /**
   * Every item currently waiting on the signed-in caller (`orgContext()`), sorted oldest first.
   * Shared by `GET /approvals` and `ReportsService.actionItems` so the list and the dashboard
   * count/amount never disagree.
   */
  async collectPendingForCaller(
    opts: { propertyId?: string } = {},
  ): Promise<PendingApprovalItem[]> {
    const ctx = orgContext();
    const perms = ctx.permissions;
    const canApproveRem = perms.has('remittances:approve');
    const canPayRem = perms.has('remittances:pay');
    const canRefundDeposit = perms.has('payments:refund');
    const canApproveWorkOrders = perms.has('work-orders:approve');
    const canManageBooks = perms.has('accounting:manage');
    if (
      !canApproveRem &&
      !canPayRem &&
      !canRefundDeposit &&
      !canApproveWorkOrders &&
      !canManageBooks
    ) {
      return [];
    }

    const seesAllProperties = !allowedPropertyIds() && !opts.propertyId;
    const rules = await this.db.approvalRule.findMany();
    const remittanceRule = rules.find((r) => r.kind === 'REMITTANCE') ?? null;
    const depositRule = rules.find((r) => r.kind === 'DEPOSIT_REFUND') ?? null;
    const workOrderRule = rules.find((r) => r.kind === 'WORK_ORDER') ?? null;

    const inProperty = opts.propertyId ? { unit: { propertyId: opts.propertyId } } : {};

    const [
      draftRemittances,
      approvedRemittances,
      agreedSettlements,
      approvedSettlements,
      quotedWorkOrders,
      pendingUnlocks,
    ] = await Promise.all([
      canApproveRem && seesAllProperties
        ? this.db.remittance.findMany({
            where: {
              status: 'DRAFT',
              OR: [{ draftedById: null }, { draftedById: { not: ctx.userId } }],
            },
            include: { landlord: { select: { name: true } } },
          })
        : Promise.resolve([]),
      canPayRem && seesAllProperties && remittanceRule
        ? this.db.remittance.findMany({
            where: {
              status: 'APPROVED',
              direction: 'TO_LANDLORD',
              net: { gte: remittanceRule.minAmount },
              OR: [{ approvedById: null }, { approvedById: { not: ctx.userId } }],
            },
            include: { landlord: { select: { name: true } } },
          })
        : Promise.resolve([]),
      canRefundDeposit
        ? this.db.depositSettlement.findMany({
            where: {
              status: 'AGREED',
              tenancy: {
                AND: [tenancyScope(), inProperty, { kind: 'OCCUPANCY', status: 'ENDED' }],
              },
            },
            include: {
              deductions: true,
              tenancy: {
                select: {
                  tenantId: true,
                  depositHeld: true,
                  tenant: { select: { firstName: true, lastName: true } },
                  unit: { select: { number: true, property: { select: { name: true } } } },
                },
              },
            },
          })
        : Promise.resolve([]),
      canRefundDeposit && depositRule
        ? this.db.depositSettlement.findMany({
            where: {
              status: 'APPROVED',
              refundAmount: { gt: 0n, gte: depositRule.minAmount },
              OR: [{ approvedById: null }, { approvedById: { not: ctx.userId } }],
              tenancy: {
                AND: [tenancyScope(), inProperty, { kind: 'OCCUPANCY' }],
              },
            },
            include: {
              tenancy: {
                select: {
                  tenantId: true,
                  tenant: { select: { firstName: true, lastName: true } },
                  unit: { select: { number: true, property: { select: { name: true } } } },
                },
              },
            },
          })
        : Promise.resolve([]),
      canApproveWorkOrders && workOrderRule
        ? this.db.workOrder.findMany({
            where: {
              status: 'QUOTED',
              quoteTotal: { not: null },
              OR: [{ landlordApproval: null }, { landlordApproval: { not: 'PENDING' } }],
              maintenanceRequest: {
                property: {
                  AND: [propertyScope(), ...(opts.propertyId ? [{ id: opts.propertyId }] : [])],
                },
              },
            },
            include: {
              maintenanceRequest: {
                select: {
                  id: true,
                  number: true,
                  title: true,
                  property: { select: { name: true } },
                  unit: { select: { number: true } },
                },
              },
            },
          })
        : Promise.resolve([]),
      canManageBooks && seesAllProperties
        ? this.db.periodLockEvent.findMany({
            where: {
              kind: 'UNLOCK',
              status: 'PENDING',
              requestedById: { not: ctx.userId },
            },
          })
        : Promise.resolve([]),
    ]);

    const openPayoutSettlementIds =
      approvedSettlements.length > 0
        ? new Set(
            (
              await this.db.payout.findMany({
                where: {
                  depositSettlementId: { in: approvedSettlements.map((s) => s.id) },
                  state: { in: ['PENDING', 'UNCERTAIN'] },
                },
                select: { depositSettlementId: true },
              })
            )
              .map((p) => p.depositSettlementId)
              .filter((x): x is string => !!x),
          )
        : new Set<string>();

    const filteredAgreed = agreedSettlements.flatMap((s) => {
      const { refundDue } = settlementAmounts(s, s.tenancy.depositHeld, s.deductions);
      if (approvalRuleApplies(depositRule, refundDue) && s.sentById === ctx.userId) {
        return [];
      }
      return [{ row: s, refundDue }];
    });

    const filteredApproved = approvedSettlements.filter(
      (s) =>
        !openPayoutSettlementIds.has(s.id) &&
        s.refundAmount !== null &&
        s.refundAmount > 0n &&
        approvalRuleApplies(depositRule, s.refundAmount),
    );

    const actorIds = [
      ...new Set(
        [
          ...draftRemittances.map((r) => r.draftedById),
          ...approvedRemittances.map((r) => r.approvedById),
          ...filteredAgreed.map((x) => x.row.sentById),
          ...filteredApproved.map((s) => s.approvedById),
          ...pendingUnlocks.map((u) => u.requestedById),
        ].filter((id): id is string => !!id),
      ),
    ];
    const users = actorIds.length
      ? await this.db.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const userMap = new Map(
      users.map((u) => [u.id, { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }]),
    );
    const who = (id: string | null) =>
      id ? (userMap.get(id) ?? { id, name: 'Unknown user' }) : null;
    const depositTitle = (t: {
      tenant: { firstName: string; lastName: string };
      unit: { number: string; property: { name: string } };
    }) =>
      `${t.unit.number}, ${t.unit.property.name} · ${`${t.tenant.firstName} ${t.tenant.lastName}`.trim()}`;

    const raw: PendingApprovalItem[] = [
      ...draftRemittances.map((r) => ({
        kind: 'REMITTANCE_APPROVE' as const,
        id: r.id,
        title: `${r.number} · ${r.landlord.name}`,
        amount: r.net,
        requestedBy: who(r.draftedById),
        requestedAt: r.createdAt,
        link: `/app/remittances/${r.id}`,
      })),
      ...approvedRemittances
        .filter((r) => remittanceRuleApplies(remittanceRule, r))
        .map((r) => ({
          kind: 'REMITTANCE_RELEASE' as const,
          id: r.id,
          title: `${r.number} · ${r.landlord.name}`,
          amount: r.net,
          requestedBy: who(r.approvedById),
          requestedAt: r.approvedAt ?? r.createdAt,
          link: `/app/remittances/${r.id}`,
        })),
      ...filteredAgreed.map(({ row: s, refundDue }) => ({
        kind: 'DEPOSIT_APPROVE' as const,
        id: s.id,
        title: depositTitle(s.tenancy),
        amount: refundDue,
        requestedBy: who(s.sentById),
        requestedAt: s.respondedAt ?? s.sentAt ?? s.createdAt,
        link: `/app/tenants/${s.tenancy.tenantId}`,
      })),
      ...filteredApproved.map((s) => ({
        kind: 'DEPOSIT_RELEASE' as const,
        id: s.id,
        title: depositTitle(s.tenancy),
        amount: s.refundAmount!,
        requestedBy: who(s.approvedById),
        requestedAt: s.approvedAt ?? s.createdAt,
        link: `/app/tenants/${s.tenancy.tenantId}`,
      })),
      ...quotedWorkOrders
        .filter(
          (w) =>
            workOrderLimits({
              amount: w.quoteTotal,
              rule: workOrderRule,
              landlordLimit: null,
            }).needsApprover,
        )
        .map((w) => ({
          kind: 'WORK_ORDER_APPROVE' as const,
          id: w.id,
          title: `${w.number} · ${w.maintenanceRequest.title}, ${maintenancePlace(w.maintenanceRequest.property.name, w.maintenanceRequest.unit?.number)}`,
          amount: w.quoteTotal!,
          requestedBy: null,
          requestedAt: w.quotedAt ?? w.updatedAt,
          link: `/app/maintenance?q=${encodeURIComponent(w.maintenanceRequest.number)}`,
        })),
      ...pendingUnlocks.map((u) => ({
        kind: 'BOOKS_UNLOCK_APPROVE' as const,
        id: u.id,
        title: u.throughPeriod
          ? `Unlock books to ${formatMonthFull(u.throughPeriod)}`
          : 'Unlock all months',
        amount: 0n,
        requestedBy: who(u.requestedById),
        requestedAt: u.createdAt,
        link: '/app/accounting?tab=locks',
      })),
    ];

    return sortPendingApprovals(raw);
  }

  async listPending(q: PaginationQueryDto) {
    const all = await this.collectPendingForCaller();
    const { skip, take } = toSkipTake(q);
    return paginated(all.slice(skip, skip + take), all.length, q);
  }
}

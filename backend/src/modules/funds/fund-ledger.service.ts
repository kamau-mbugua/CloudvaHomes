import { Inject, Injectable } from '@nestjs/common';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import type { Expense, FundEntryKind } from '../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { waterfall } from '../agency/agency-math.js';
import type { AllocatedEvent } from '../payments/ledger.service.js';

export interface FundEntryInput {
  orgId: string;
  fundId: string;
  kind: FundEntryKind;
  amount: bigint;
  occurredAt: string; // YYYY-MM-DD
  paymentId?: string | null;
  allocationId?: string | null;
  invoiceId?: string | null;
  expenseId?: string | null;
  memo?: string | null;
  userId: string | null;
}

/**
 * Append-only cash ledger for estate and sectional funds.
 * Written inside the same transaction as payment allocations, reversals, expenses and adjustments.
 */
@Injectable()
export class FundLedgerService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async write(tx: Tx, e: FundEntryInput): Promise<void> {
    if (e.amount === 0n) return;
    await tx.fundLedgerEntry.create({
      data: {
        orgId: e.orgId,
        fundId: e.fundId,
        kind: e.kind,
        amount: e.amount,
        occurredAt: parseDateOnly(e.occurredAt),
        paymentId: e.paymentId ?? null,
        allocationId: e.allocationId ?? null,
        invoiceId: e.invoiceId ?? null,
        expenseId: e.expenseId ?? null,
        memo: e.memo ?? null,
        createdById: e.userId,
      },
    });
  }

  /** Money allocated to (or reversed from) an invoice: credit any fund-backed charge lines. */
  async onAllocated(tx: Tx, e: AllocatedEvent): Promise<void> {
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: e.invoiceId },
      include: {
        lines: {
          select: {
            kind: true,
            refundable: true,
            amount: true,
            position: true,
            chargeTypeId: true,
          },
        },
      },
    });

    const chargeTypeIds = [
      ...new Set(invoice.lines.map((l) => l.chargeTypeId).filter((id): id is string => !!id)),
    ];
    if (!chargeTypeIds.length) return;

    const charges = await tx.chargeType.findMany({
      where: { id: { in: chargeTypeIds }, fundId: { not: null } },
      select: { id: true, fundId: true },
    });
    if (!charges.length) return;

    const fundByCharge = new Map<string, string>();
    for (const c of charges) {
      if (c.fundId) fundByCharge.set(c.id, c.fundId);
    }

    const portions = waterfall(invoice.lines, e.paidBefore, e.paidAfter);
    const byFund = new Map<string, bigint>();
    for (const p of portions) {
      const fundId = p.chargeTypeId ? fundByCharge.get(p.chargeTypeId) : undefined;
      if (!fundId) continue;
      byFund.set(fundId, (byFund.get(fundId) ?? 0n) + p.amount);
    }
    if (!byFund.size) return;

    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: e.paymentId },
      select: { receivedAt: true },
    });
    const occurredAt = formatDateOnly(payment.receivedAt);

    for (const [fundId, amount] of byFund) {
      await this.write(tx, {
        orgId: e.orgId,
        fundId,
        kind: 'CONTRIBUTION',
        amount,
        occurredAt,
        paymentId: e.paymentId,
        allocationId: e.allocationId,
        invoiceId: e.invoiceId,
        userId: e.userId,
      });
    }
  }

  /** Expenses paid from a fund deduct from it; edits adjust or move; voiding restores. */
  async onExpenseChanged(
    tx: Tx,
    c: { before: Expense | null; after: Expense | null; userId: string | null },
  ): Promise<void> {
    if (!c.before?.fundId && !c.after?.fundId) return;

    const beforeDate = c.before ? formatDateOnly(c.before.incurredOn) : null;
    const afterDate = c.after ? formatDateOnly(c.after.incurredOn) : null;

    if (
      c.before &&
      c.after &&
      c.before.fundId === c.after.fundId &&
      c.before.amount === c.after.amount &&
      beforeDate === afterDate
    ) {
      return;
    }

    // Amount edited on the same fund and date: write the single signed difference.
    if (
      c.before &&
      c.after &&
      c.before.fundId &&
      c.before.fundId === c.after.fundId &&
      beforeDate === afterDate
    ) {
      const delta = -(c.after.amount - c.before.amount);
      await this.write(tx, {
        orgId: c.after.orgId,
        fundId: c.after.fundId,
        kind: 'EXPENSE',
        amount: delta,
        expenseId: c.after.id,
        occurredAt: afterDate!,
        memo: `${c.after.name} (adjusted)`,
        userId: c.userId,
      });
      return;
    }

    if (c.before?.fundId) {
      await this.write(tx, {
        orgId: c.before.orgId,
        fundId: c.before.fundId,
        kind: 'EXPENSE',
        amount: c.before.amount,
        expenseId: c.before.id,
        occurredAt: beforeDate!,
        memo: c.after ? `${c.before.name} (changed)` : `${c.before.name} (voided)`,
        userId: c.userId,
      });
    }

    if (c.after?.fundId) {
      await this.write(tx, {
        orgId: c.after.orgId,
        fundId: c.after.fundId,
        kind: 'EXPENSE',
        amount: -c.after.amount,
        expenseId: c.after.id,
        occurredAt: afterDate!,
        memo: c.after.name,
        userId: c.userId,
      });
    }
  }

  /** Balances for a list of funds in a single grouped query. */
  async balances(fundIds: string[], client: Db | Tx = this.db): Promise<Map<string, bigint>> {
    if (!fundIds.length) return new Map();
    const rows = await client.fundLedgerEntry.groupBy({
      by: ['fundId'],
      where: { fundId: { in: fundIds } },
      _sum: { amount: true },
    });
    return new Map(rows.map((r) => [r.fundId, r._sum.amount ?? 0n]));
  }
}

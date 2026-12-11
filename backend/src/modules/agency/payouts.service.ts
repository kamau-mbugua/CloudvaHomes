import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { emptyContext, runWithContext } from '../../common/context/request-context.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { smsKes } from '../../common/money/money.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { Payout, PayoutAccount } from '../../generated/prisma/client.js';
import { violatesUnique } from '../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { approvalRuleApplies } from '../approvals/approval-rules.math.js';
import { AuditService } from '../audit/audit.service.js';
import { orgContext, requireStepUp } from '../auth/decorators.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { payoutHookUrls } from '../banks/urls.js';
import { DarajaClient, type DarajaTarget } from '../mpesa/daraja.client.js';
import { parseB2cResult, toMsisdn } from '../mpesa/daraja.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { lenderPaymentSendBlocker } from '../partners/partners.rules.js';
import {
  DepositSettlementService,
  maskMpesaPhone,
} from '../payments/deposit-settlement/deposit-settlement.service.js';
import { LedgerService } from '../payments/ledger.service.js';
import { requireAgency } from '../portfolio/fields.js';
import { landlordScope, propertyScope } from '../portfolio/property-scope.js';
import type {
  BulkFileQueryDto,
  ResolvePayoutDto,
  SendDepositRefundDto,
  SetB2cAccountDto,
} from './payouts.dto.js';
import { RemittancesService } from './remittances.service.js';

interface B2cSecrets {
  consumerKey: string;
  consumerSecret: string;
  securityCredential: string;
}

/** A payout with no result after this long is UNCERTAIN: a person must check M-Pesa. */
export const PAYOUT_ANSWER_MS = 30 * 60_000;

const stateError = (message: string) => AppError.conflict(message, 'REMITTANCE_STATE');
const secretContext = (a: Pick<PayoutAccount, 'orgId' | 'id'>) =>
  `${a.orgId}:payout.${a.id}.secrets`;

export interface VendorBillPayoutResultEvent {
  payout: Payout;
  outcome: 'SUCCESS' | 'FAILED';
  receipt?: string;
  code?: string | null;
  desc?: string;
  userId: string | null;
}

export type VendorBillResultHook = (tx: Tx, event: VendorBillPayoutResultEvent) => Promise<void>;

/**
 * Locks a vendor_bills row (`SELECT … FOR UPDATE`) inside a transaction so M-Pesa payout send,
 * manual pay, and void cannot race each other.
 */
export async function lockVendorBillRow(
  tx: Tx,
  billId: string,
): Promise<{ id: string; status: string }> {
  const rows = await tx.$queryRaw<
    { id: string; status: string }[]
  >`SELECT "id", "status"::text AS "status" FROM "vendor_bills" WHERE "id" = ${billId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw AppError.notFound('Vendor bill');
  return row;
}

/**
 * Locks a vendors row (`SELECT … FOR UPDATE`) inside a payout transaction so a concurrent change
 * to the vendor's payout details either waits for the send or is seen by it.
 */
export async function lockVendorRow(
  tx: Tx,
  vendorId: string,
): Promise<{
  id: string;
  orgId: string;
  payoutMethod: string | null;
  payoutEnc: Uint8Array | null;
  payoutHint: string | null;
  payoutUpdatedById: string | null;
}> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      orgId: string;
      payoutMethod: string | null;
      payoutEnc: Uint8Array | null;
      payoutHint: string | null;
      payoutUpdatedById: string | null;
    }[]
  >`SELECT "id", "orgId", "payoutMethod"::text AS "payoutMethod", "payoutEnc", "payoutHint", "payoutUpdatedById" FROM "vendors" WHERE "id" = ${vendorId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw AppError.notFound('Vendor');
  return row;
}

/**
 * Money out (design §5.3, phase 10, phase 14 & phase 18): M-Pesa B2C remittance, deposit-refund,
 * and vendor-bill payouts, plus bank bulk files for remittances. A payout is never retried
 * automatically; anything unclear waits for a person.
 */
@Injectable()
export class PayoutsService {
  private readonly log = new Logger(PayoutsService.name);
  private vendorBillHooks: VendorBillResultHook[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly daraja: DarajaClient,
    private readonly remittances: RemittancesService,
    private readonly settlements: DepositSettlementService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Registers a hook called inside the payout result transaction for vendor-bill payouts. */
  onVendorBillResult(hook: VendorBillResultHook) {
    this.vendorBillHooks.push(hook);
  }

  // ── Payout accounts ──

  private viewAccount(a: PayoutAccount) {
    return {
      id: a.id,
      kind: a.kind,
      name: a.name,
      shortcode: a.shortcode,
      environment: a.darajaEnv,
      initiatorName: a.initiatorName,
      configured: true,
      callbackUrls: payoutHookUrls(this.env, a.callbackToken),
      updatedAt: a.updatedAt,
    };
  }

  async accounts() {
    const rows = await this.db.payoutAccount.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map((a) => this.viewAccount(a));
  }

  async setB2c(dto: SetB2cAccountDto) {
    requireStepUp();
    const { orgId } = orgContext();
    const existing = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    const previous = existing ? this.secrets(existing) : null;
    const secrets: B2cSecrets = {
      consumerKey: dto.consumerKey?.trim() || previous?.consumerKey || '',
      consumerSecret: dto.consumerSecret?.trim() || previous?.consumerSecret || '',
      securityCredential: dto.securityCredential?.trim() || previous?.securityCredential || '',
    };
    for (const [k, v] of Object.entries(secrets)) {
      if (!v) throw AppError.fieldInvalid(k, 'Required when setting up the account');
    }
    const row = await this.db.$transaction(async (tx) => {
      const id = existing?.id ?? randomUUID();
      const data = {
        name: dto.name.trim(),
        shortcode: dto.shortcode,
        darajaEnv: dto.environment,
        initiatorName: dto.initiatorName.trim(),
        secretsEnc: this.cipher.encrypt(JSON.stringify(secrets), secretContext({ orgId, id })),
      };
      const saved = existing
        ? await tx.payoutAccount.update({ where: { id }, data })
        : await tx.payoutAccount.create({
            data: {
              id,
              orgId,
              kind: 'MPESA_B2C',
              callbackToken: randomBytes(32).toString('base64url'),
              ...data,
            },
          });
      await this.audit.record(
        {
          action: existing ? 'payout_account.update' : 'payout_account.create',
          entity: 'payout_account',
          entityId: id,
          after: {
            name: data.name,
            shortcode: data.shortcode,
            environment: data.darajaEnv,
            keysChanged: !!(dto.consumerKey || dto.consumerSecret || dto.securityCredential),
          },
        },
        tx,
      );
      return saved;
    });
    return this.viewAccount(row);
  }

  async removeB2c() {
    requireStepUp();
    const a = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    if (!a) throw AppError.notFound('Payout account');
    if (await this.db.payout.count({ where: { accountId: a.id } })) {
      throw AppError.conflict(
        'Payouts were sent from this account, so it stays for the record. Change its keys instead.',
        'PAYOUT_ACCOUNT_IN_USE',
      );
    }
    await this.db.$transaction(async (tx) => {
      await tx.payoutAccount.delete({ where: { id: a.id } });
      await this.audit.record(
        { action: 'payout_account.remove', entity: 'payout_account', entityId: a.id },
        tx,
      );
    });
  }

  private secrets(a: PayoutAccount): B2cSecrets | null {
    if (!a.secretsEnc.length) return null;
    return JSON.parse(this.cipher.decrypt(a.secretsEnc, secretContext(a))) as B2cSecrets;
  }

  private target(a: PayoutAccount): { target: DarajaTarget; secrets: B2cSecrets } {
    const secrets = this.secrets(a);
    if (!secrets)
      throw AppError.conflict('Set up the M-Pesa payout account first', 'NO_PAYOUT_ACCOUNT');
    return {
      target: {
        key: `payout:${a.id}`,
        environment: a.darajaEnv,
        credentials: { consumerKey: secrets.consumerKey, consumerSecret: secrets.consumerSecret },
      },
      secrets,
    };
  }

  // ── Sending a remittance ──

  async send(remittanceId: string, idempotencyKey?: string) {
    requireStepUp();
    const ctx = orgContext();
    if (idempotencyKey) {
      const done = await this.db.payout.findFirst({ where: { idempotencyKey } });
      if (done) {
        if (done.remittanceId !== remittanceId) {
          throw AppError.conflict(
            'This Idempotency-Key was already used for another remittance',
            'IDEMPOTENCY_MISMATCH',
          );
        }
        return this.remittances.get(remittanceId);
      }
    }
    const r = await this.remittances.find(remittanceId);
    if (r.status !== 'APPROVED') throw stateError('Only an approved remittance can be sent');
    if (r.direction !== 'TO_LANDLORD')
      throw stateError('This remittance is owed by the landlord, not to them');
    if (r.approvedById === ctx.userId) {
      throw AppError.conflict(
        'Someone other than the person who approved it must send it',
        'SAME_PERSON',
      );
    }
    if (r.net <= 0n || r.net % 100n !== 0n) {
      throw new AppError(
        422,
        'WHOLE_SHILLINGS',
        'M-Pesa sends whole shillings only. Pay this one by bank or cheque.',
      );
    }
    const landlord = await this.db.landlord.findUniqueOrThrow({ where: { id: r.landlordId } });
    if (landlord.payoutMethod !== 'MPESA' || !landlord.payoutEnc) {
      throw AppError.conflict('The landlord’s payout method isn’t M-Pesa', 'PAYOUT_NOT_MPESA');
    }
    // The approver saw the payout destination at approval time; a later change needs a new approval.
    if (landlord.payoutUpdatedAt && r.approvedAt && landlord.payoutUpdatedAt > r.approvedAt) {
      throw AppError.conflict(
        'The landlord’s payout details changed after this was approved. Cancel it and draft a new one.',
        'PAYOUT_CHANGED',
      );
    }
    const details = JSON.parse(
      this.cipher.decrypt(landlord.payoutEnc, `${landlord.orgId}:landlord.${landlord.id}.payout`),
    ) as { phone?: string };
    if (!details.phone)
      throw AppError.conflict('The landlord’s payout method isn’t M-Pesa', 'PAYOUT_NOT_MPESA');
    const account = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    if (!account)
      throw AppError.conflict('Set up the M-Pesa payout account first', 'NO_PAYOUT_ACCOUNT');
    const { target, secrets } = this.target(account);

    // Claim the remittance (APPROVED → SENDING) and create the payout in one step.
    const ourRef = `HODI-${randomUUID()}`;
    let payoutId: string;
    try {
      payoutId = await this.db.$transaction(async (tx) => {
        const { count } = await tx.remittance.updateMany({
          where: { id: r.id, status: 'APPROVED' },
          data: { status: 'SENDING' },
        });
        if (!count) throw stateError('Someone else just changed this remittance');
        const p = await tx.payout.create({
          data: {
            orgId: ctx.orgId,
            remittanceId: r.id,
            accountId: account.id,
            amount: r.net,
            phone: details.phone!,
            originatorConversationId: ourRef,
            idempotencyKey: idempotencyKey ?? null,
            requestedById: ctx.userId,
          },
        });
        await this.audit.record(
          {
            action: 'payout.send',
            entity: 'remittance',
            entityId: r.id,
            after: { number: r.number, amount: r.net, to: landlord.payoutHint },
          },
          tx,
        );
        return p.id;
      });
    } catch (e) {
      if (idempotencyKey && violatesUnique(e, 'idempotencyKey'))
        return this.remittances.get(remittanceId);
      throw e;
    }

    await this.dispatchB2c({
      payoutId,
      account,
      target,
      secrets,
      phone: details.phone,
      amount: r.net,
      remarks: `${r.number} ${r.period}`.slice(0, 100),
      occasion: r.number,
    });
    return this.remittances.get(remittanceId);
  }

  // ── Sending a deposit refund (phase 14, slice 3) ──

  async sendDepositRefund(tenancyId: string, dto: SendDepositRefundDto, idempotencyKey?: string) {
    requireStepUp();
    const ctx = orgContext();
    const {
      tenancy: t,
      settlement: s,
      org,
      depositRule,
    } = await this.settlements.loadForRefundPayout(tenancyId);

    if (idempotencyKey) {
      const done = await this.db.payout.findFirst({ where: { idempotencyKey } });
      if (done) {
        if (!s || done.depositSettlementId !== s.id) {
          throw AppError.conflict(
            'This Idempotency-Key was already used for another payout',
            'IDEMPOTENCY_MISMATCH',
          );
        }
        return this.settlements.get(tenancyId);
      }
    }

    if (!s || s.status !== 'APPROVED' || s.refundAmount === null || s.refundAmount <= 0n) {
      throw AppError.conflict(
        'Only an approved deposit settlement with a refund due can be sent.',
        'DEPOSIT_SETTLEMENT_NOT_APPROVED',
      );
    }
    this.settlements.assertNotSameApprover(depositRule, s, ctx.userId);
    if (s.refundAmount % 100n !== 0n) {
      throw new AppError(
        422,
        'WHOLE_SHILLINGS',
        'M-Pesa sends whole shillings only. Record this refund by hand.',
      );
    }
    const account = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    if (!account) {
      throw AppError.conflict('Set up the M-Pesa payout account first', 'NO_PAYOUT_ACCOUNT');
    }
    const { target, secrets } = this.target(account);
    const phone = this.settlements.resolveRefundDestinationPhone(t, dto.to, s);
    await this.settlements.assertNoOpenRefundPayout(this.db, s.id);

    const amount = s.refundAmount;
    const ourRef = `HODI-${randomUUID()}`;
    let payoutId: string;
    try {
      payoutId = await this.db.$transaction(async (tx) => {
        await this.ledger.lockTenant(tx, t.tenantId);
        const fresh = await tx.depositSettlement.findUniqueOrThrow({ where: { id: s.id } });
        if (
          fresh.status !== 'APPROVED' ||
          fresh.refundAmount === null ||
          fresh.refundAmount <= 0n
        ) {
          throw AppError.conflict(
            'Only an approved deposit settlement with a refund due can be sent.',
            'DEPOSIT_SETTLEMENT_NOT_APPROVED',
          );
        }
        const liveTenancy = await tx.tenancy.findUniqueOrThrow({
          where: { id: tenancyId },
          select: {
            depositHeld: true,
            noticeSource: true,
            forwardingPhone: true,
            tenant: { select: { phone: true, phoneChangedAt: true } },
          },
        });
        if (liveTenancy.depositHeld !== fresh.refundAmount) {
          throw AppError.conflict(
            `The deposit held (${smsKes(liveTenancy.depositHeld)}) no longer matches the approved refund (${smsKes(fresh.refundAmount)}).`,
            'DEPOSIT_SETTLEMENT_STALE',
          );
        }
        const verifiedPhone = this.settlements.resolveRefundDestinationPhone(
          liveTenancy,
          dto.to,
          fresh,
        );
        await this.settlements.assertNoOpenRefundPayout(tx, fresh.id);
        const p = await tx.payout.create({
          data: {
            orgId: ctx.orgId,
            remittanceId: null,
            depositSettlementId: fresh.id,
            accountId: account.id,
            amount,
            phone: verifiedPhone,
            originatorConversationId: ourRef,
            idempotencyKey: idempotencyKey ?? null,
            requestedById: ctx.userId,
          },
        });
        await this.audit.record(
          {
            action: 'deposit_refund.payout_send',
            entity: 'tenancy',
            entityId: tenancyId,
            after: {
              settlementId: fresh.id,
              payoutId: p.id,
              amount,
              to: maskMpesaPhone(phone),
              destination: dto.to,
            },
          },
          tx,
        );
        return p.id;
      });
    } catch (e) {
      if (idempotencyKey && violatesUnique(e, 'idempotencyKey')) {
        return this.settlements.get(tenancyId);
      }
      if (
        violatesUnique(e, 'payouts_one_open_per_deposit_settlement') ||
        violatesUnique(e, 'depositSettlementId')
      ) {
        throw AppError.conflict(
          'An M-Pesa refund payout is already in progress or awaiting confirmation.',
          'DEPOSIT_REFUND_PAYOUT_OPEN',
        );
      }
      throw e;
    }

    await this.dispatchB2c({
      payoutId,
      account,
      target,
      secrets,
      phone,
      amount,
      remarks: `Deposit refund ${t.unit.number}`.slice(0, 100),
      occasion: s.id.slice(0, 8),
    });

    await this.settlements.notifyRefundSending({
      orgId: ctx.orgId,
      orgName: org.name,
      tenancyId,
      tenant: { id: t.tenant.id, phone: t.tenant.phone, userId: t.tenant.userId },
      amount,
      destinationPhone: phone,
    });
    return this.settlements.get(tenancyId);
  }

  // ── Sending a vendor bill payout (phase 18, slice 4) ──

  private assertNotLastVendorPayoutEditor(
    payoutUpdatedById: string | null,
    userId: string,
    isOwner: boolean,
  ) {
    if (!isOwner && payoutUpdatedById === userId) {
      throw AppError.conflict(
        'Someone other than the person who last changed the vendor’s payout details must send this payout.',
        'SAME_PERSON',
      );
    }
  }

  private async assertVendorBillSecondPerson(
    orgId: string,
    bill: {
      amount: bigint;
      createdById: string | null;
      vendor: { payoutUpdatedById: string | null };
    },
    userId: string,
    isOwner: boolean,
  ) {
    // Phase 18 slice 5 (E1): the last editor of the vendor's payout details can never send or
    // resolve that vendor's payout regardless of the WORK_ORDER approval rule; owner is exempt.
    this.assertNotLastVendorPayoutEditor(bill.vendor.payoutUpdatedById, userId, isOwner);

    const rule = await this.db.approvalRule.findUnique({
      where: { orgId_kind: { orgId, kind: 'WORK_ORDER' } },
      select: { minAmount: true },
    });
    if (!approvalRuleApplies(rule, bill.amount)) return;
    if (bill.createdById === userId) {
      throw AppError.conflict(
        'Someone other than the person who verified the work order must send this payout.',
        'SAME_PERSON',
      );
    }
  }

  async sendVendorBill(billId: string, idempotencyKey?: string) {
    requireStepUp();
    const ctx = orgContext();

    if (idempotencyKey) {
      const done = await this.db.payout.findFirst({ where: { idempotencyKey } });
      if (done) {
        if (done.vendorBillId !== billId) {
          throw AppError.conflict(
            'This Idempotency-Key was already used for another payout',
            'IDEMPOTENCY_MISMATCH',
          );
        }
        return;
      }
    }

    const bill = await this.db.vendorBill.findFirst({
      where: { id: billId, property: propertyScope() },
      include: {
        vendor: {
          select: {
            id: true,
            orgId: true,
            name: true,
            payoutMethod: true,
            payoutEnc: true,
            payoutHint: true,
            payoutUpdatedById: true,
          },
        },
        workOrder: { select: { number: true } },
      },
    });
    if (!bill) throw AppError.notFound('Vendor bill');
    if (bill.status !== 'UNPAID') {
      throw AppError.conflict('Only an unpaid vendor bill can be paid', 'VENDOR_BILL_STATE');
    }

    await this.assertVendorBillSecondPerson(ctx.orgId, bill, ctx.userId, ctx.isOwner);

    if (bill.vendor.payoutMethod !== 'MPESA' || !bill.vendor.payoutEnc) {
      throw AppError.conflict('The vendor’s payout method isn’t M-Pesa', 'PAYOUT_NOT_MPESA');
    }

    const netAmount = bill.amount - bill.withholdingAmount;
    if (netAmount <= 0n || netAmount % 100n !== 0n) {
      throw new AppError(
        422,
        'WHOLE_SHILLINGS',
        'M-Pesa sends whole shillings only. Record this payment by hand.',
      );
    }

    const account = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    if (!account) {
      throw AppError.conflict('Set up the M-Pesa payout account first', 'NO_PAYOUT_ACCOUNT');
    }
    const { target, secrets } = this.target(account);

    const ourRef = `HODI-${randomUUID()}`;
    let created: { payoutId: string; phone: string };
    try {
      created = await this.db.$transaction(async (tx) => {
        const locked = await lockVendorBillRow(tx, bill.id);
        if (locked.status !== 'UNPAID') {
          throw AppError.conflict('Only an unpaid vendor bill can be paid', 'VENDOR_BILL_STATE');
        }
        const lockedVendor = await lockVendorRow(tx, bill.vendor.id);
        this.assertNotLastVendorPayoutEditor(
          lockedVendor.payoutUpdatedById,
          ctx.userId,
          ctx.isOwner,
        );
        if (lockedVendor.payoutMethod !== 'MPESA' || !lockedVendor.payoutEnc) {
          throw AppError.conflict('The vendor’s payout method isn’t M-Pesa', 'PAYOUT_NOT_MPESA');
        }
        const details = JSON.parse(
          this.cipher.decrypt(
            lockedVendor.payoutEnc,
            `${lockedVendor.orgId}:vendor.${lockedVendor.id}.payout`,
          ),
        ) as { phone?: string };
        if (!details.phone) {
          throw AppError.conflict('The vendor’s payout method isn’t M-Pesa', 'PAYOUT_NOT_MPESA');
        }
        const openCount = await tx.payout.count({
          where: { vendorBillId: bill.id, state: { in: ['PENDING', 'UNCERTAIN'] } },
        });
        if (openCount > 0) {
          throw AppError.conflict(
            'An M-Pesa payout is already in progress or awaiting confirmation for this bill.',
            'VENDOR_BILL_PAYOUT_OPEN',
          );
        }
        const p = await tx.payout.create({
          data: {
            orgId: ctx.orgId,
            remittanceId: null,
            depositSettlementId: null,
            vendorBillId: bill.id,
            accountId: account.id,
            amount: netAmount,
            phone: details.phone,
            originatorConversationId: ourRef,
            idempotencyKey: idempotencyKey ?? null,
            requestedById: ctx.userId,
          },
        });
        await this.audit.record(
          {
            action: 'vendor_bill.payout_send',
            entity: 'vendor_bill',
            entityId: bill.id,
            after: {
              number: bill.number,
              payoutId: p.id,
              gross: bill.amount,
              withholding: bill.withholdingAmount,
              net: netAmount,
              to: lockedVendor.payoutHint ?? maskMpesaPhone(details.phone),
            },
          },
          tx,
        );
        return { payoutId: p.id, phone: details.phone };
      });
    } catch (e) {
      if (idempotencyKey && violatesUnique(e, 'idempotencyKey')) {
        return;
      }
      if (
        violatesUnique(e, 'payouts_one_open_per_vendor_bill') ||
        violatesUnique(e, 'vendorBillId')
      ) {
        throw AppError.conflict(
          'An M-Pesa payout is already in progress or awaiting confirmation for this bill.',
          'VENDOR_BILL_PAYOUT_OPEN',
        );
      }
      throw e;
    }

    await this.dispatchB2c({
      payoutId: created.payoutId,
      account,
      target,
      secrets,
      phone: created.phone,
      amount: netAmount,
      remarks: `${bill.number} ${bill.workOrder.number}`.slice(0, 100),
      occasion: bill.number,
      vendorBillNotice: { orgId: ctx.orgId, billNumber: bill.number },
    });
  }

  // ── Lender repayment M-Pesa B2B payouts (phase 23, slice 8) ──

  /**
   * Called after a remittance payment transaction commits when a LenderPayment was created.
   * Never throws into the remittance payment path (Plan review change 3).
   */
  async afterRemittancePaid(event: {
    orgId: string;
    lenderPaymentId: string;
    lenderName: string;
    amountMinor: bigint;
    actorUserId: string;
  }) {
    try {
      const [orgProduct, lp, account] = await Promise.all([
        this.db.orgFinancialProduct.findUnique({
          where: { orgId_product: { orgId: event.orgId, product: 'LANDLORD_FINANCING' } },
          select: { lenderPayments: true },
        }),
        this.db.lenderPayment.findUnique({
          where: { id: event.lenderPaymentId },
          include: {
            partner: {
              select: {
                id: true,
                name: true,
                lenderName: true,
                paybillShortcode: true,
                paybillAccount: true,
              },
            },
            remittance: { select: { number: true, period: true } },
          },
        }),
        this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } }),
      ]);
      if (!lp) return;

      const mode = orgProduct?.lenderPayments ?? 'RECORDED';
      if (mode !== 'MPESA') {
        // Plan review change 2: RECORDED sends slice 7's due notice only (don't touch B2C secrets).
        await this.remittances.notifyLenderPaymentDue(
          event.orgId,
          event.amountMinor,
          event.lenderName,
        );
        return;
      }

      const hasAccount = Boolean(account && this.secrets(account));
      const blocker = lenderPaymentSendBlocker({
        lenderPaymentsMode: mode,
        paybillShortcode: lp.partner.paybillShortcode,
        paybillAccount: lp.partner.paybillAccount,
        amountMinor: lp.amountMinor,
        hasPayoutAccount: hasAccount,
      });

      if (blocker) {
        // Plan review change 2: MPESA but blocked sends the "by hand" notice only.
        await this.notifyLenderPaymentByHand(
          event.orgId,
          event.lenderName,
          event.amountMinor,
          blocker.reason,
        );
        return;
      }

      // Plan review change 2: MPESA and sending — no upfront notice; outcome notices follow.
      await this.claimAndDispatchLenderPayment({
        lp,
        account: account!,
        actorUserId: event.actorUserId,
        idempotencyKey: undefined,
        throwOnDarajaRefusal: false,
      });
    } catch (err) {
      this.log.error(
        { err, orgId: event.orgId, lenderPaymentId: event.lenderPaymentId },
        'Automatic M-Pesa lender payment failed unexpectedly',
      );
      try {
        const still = await this.prisma.lenderPayment.findUnique({
          where: { id: event.lenderPaymentId },
          select: { status: true },
        });
        if (still?.status === 'DUE') {
          await this.notifyLenderPaymentByHand(
            event.orgId,
            event.lenderName,
            event.amountMinor,
            'Couldn’t start the M-Pesa payment',
          );
        }
      } catch (notifyErr) {
        this.log.warn(
          { err: notifyErr, orgId: event.orgId, lenderPaymentId: event.lenderPaymentId },
          'Fallback lender payment notice failed',
        );
      }
    }
  }

  /** Staff manual send of a DUE lender payment by M-Pesa B2B. */
  async sendLenderPayment(lenderPaymentId: string, idempotencyKey?: string) {
    requireStepUp();
    await requireAgency(this.db);
    const ctx = orgContext();

    if (idempotencyKey) {
      const done = await this.db.payout.findFirst({ where: { idempotencyKey } });
      if (done) {
        if (done.lenderPaymentId !== lenderPaymentId) {
          throw AppError.conflict(
            'This Idempotency-Key was already used for another payout',
            'IDEMPOTENCY_MISMATCH',
          );
        }
        return this.getLenderPaymentView(lenderPaymentId);
      }
    }

    const lp = await this.db.lenderPayment.findFirst({
      where: { id: lenderPaymentId, landlord: landlordScope() },
      include: {
        partner: {
          select: {
            id: true,
            name: true,
            lenderName: true,
            paybillShortcode: true,
            paybillAccount: true,
          },
        },
        remittance: { select: { number: true, period: true } },
      },
    });
    if (!lp) throw AppError.notFound('Lender payment');
    if (lp.status === 'SENDING') {
      throw AppError.conflict(
        'An M-Pesa payment is already in progress for this lender payment.',
        'LENDER_PAYMENT_SENDING',
      );
    }
    if (lp.status !== 'DUE') {
      throw AppError.conflict(
        'This lender payment has already been recorded as paid.',
        'LENDER_PAYMENT_NOT_DUE',
      );
    }

    const account = await this.db.payoutAccount.findFirst({ where: { kind: 'MPESA_B2C' } });
    const hasAccount = Boolean(account && this.secrets(account));
    const blocker = lenderPaymentSendBlocker({
      paybillShortcode: lp.partner.paybillShortcode,
      paybillAccount: lp.partner.paybillAccount,
      amountMinor: lp.amountMinor,
      hasPayoutAccount: hasAccount,
    });
    if (blocker) {
      throw new AppError(422, blocker.code, blocker.reason);
    }

    await this.claimAndDispatchLenderPayment({
      lp,
      account: account!,
      actorUserId: ctx.userId,
      idempotencyKey,
      throwOnDarajaRefusal: true,
    });

    return this.getLenderPaymentView(lenderPaymentId);
  }

  /** Staff resolution of an UNCERTAIN lender-payment B2B payout after checking M-Pesa. */
  async resolveLenderPayment(lenderPaymentId: string, dto: ResolvePayoutDto) {
    requireStepUp();
    await requireAgency(this.db);
    const ctx = orgContext();

    const lp = await this.db.lenderPayment.findFirst({
      where: { id: lenderPaymentId, landlord: landlordScope() },
      include: {
        partner: { select: { name: true, lenderName: true } },
        remittance: { select: { number: true } },
      },
    });
    if (!lp) throw AppError.notFound('Lender payment');

    const p = await this.db.payout.findFirst({
      where: { lenderPaymentId, state: 'UNCERTAIN' },
    });
    if (!p) {
      throw AppError.conflict(
        'There is no unconfirmed lender payout to resolve.',
        'NO_UNCERTAIN_PAYOUT',
      );
    }

    const note = dto.note.trim();
    if (dto.outcome === 'PAID') {
      await this.succeed(p.id, dto.receipt!.toUpperCase(), ctx.userId, note);
    } else {
      await this.db.payout.update({
        where: { id: p.id },
        data: { resolvedById: ctx.userId, resolvedNote: note },
      });
      await this.fail(p.id, null, `Not paid (checked by a person): ${note}`, ctx.userId, false);
    }

    await this.audit.record({
      action: 'lender_payment.payout_resolve',
      entity: 'lender_payment',
      entityId: lenderPaymentId,
      after: {
        remittanceNumber: lp.remittance.number,
        payoutId: p.id,
        paybill: p.paybill,
        accountReference: p.accountReference,
        outcome: dto.outcome,
        receipt: dto.receipt?.toUpperCase() ?? null,
        note,
      },
    });

    return this.getLenderPaymentView(lenderPaymentId);
  }

  private async getLenderPaymentView(lenderPaymentId: string) {
    const lp = await this.db.lenderPayment.findFirst({
      where: { id: lenderPaymentId, landlord: landlordScope() },
      include: {
        landlord: { select: { id: true, code: true, name: true } },
        remittance: { select: { id: true, number: true, period: true } },
        partner: {
          select: {
            id: true,
            name: true,
            lenderName: true,
            paybillShortcode: true,
            paybillAccount: true,
            bankName: true,
            bankAccountNumber: true,
            bankAccountName: true,
          },
        },
        repaymentPlan: {
          select: {
            referral: { select: { partnerReference: true } },
          },
        },
        payouts: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!lp) throw AppError.notFound('Lender payment');
    const latestPayout = lp.payouts[0];
    return {
      id: lp.id,
      status: lp.status,
      amountMinor: Number(lp.amountMinor),
      lenderName: lp.partner.lenderName || lp.partner.name,
      partnerReference: lp.repaymentPlan.referral.partnerReference,
      payTo: {
        paybillShortcode: lp.partner.paybillShortcode,
        paybillAccount: lp.partner.paybillAccount,
        bankName: lp.partner.bankName,
        bankAccountNumber: lp.partner.bankAccountNumber,
        bankAccountName: lp.partner.bankAccountName,
      },
      landlord: lp.landlord,
      remittance: lp.remittance,
      method: lp.method,
      reference: lp.reference,
      paidAt: lp.paidAt ? formatDateOnly(lp.paidAt) : null,
      payout: latestPayout
        ? {
            id: latestPayout.id,
            state: latestPayout.state,
            paybill: latestPayout.paybill,
            accountReference: latestPayout.accountReference,
            receipt: latestPayout.receipt,
            resultDesc: latestPayout.resultDesc,
            resolvedNote: latestPayout.resolvedNote,
            createdAt: latestPayout.createdAt.toISOString(),
            completedAt: latestPayout.completedAt ? latestPayout.completedAt.toISOString() : null,
          }
        : null,
      createdAt: lp.createdAt.toISOString(),
    };
  }

  private async claimAndDispatchLenderPayment(params: {
    lp: {
      id: string;
      orgId: string;
      amountMinor: bigint;
      partner: {
        name: string;
        lenderName: string | null;
        paybillShortcode: string | null;
        paybillAccount: string | null;
      };
      remittance: { number: string; period: string };
    };
    account: PayoutAccount;
    actorUserId: string;
    idempotencyKey?: string;
    throwOnDarajaRefusal: boolean;
  }) {
    const { lp, account, actorUserId, idempotencyKey, throwOnDarajaRefusal } = params;
    const paybill = lp.partner.paybillShortcode!.trim();
    const accountReference = lp.partner.paybillAccount!.trim();
    const lenderName = lp.partner.lenderName || lp.partner.name;
    const { target, secrets } = this.target(account);

    const ourRef = `HODI-${randomUUID()}`;
    let payoutId: string;
    try {
      payoutId = await this.db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string; status: string }[]>`
          SELECT "id", "status"::text AS "status"
          FROM "lender_payments"
          WHERE "id" = ${lp.id}::uuid
          FOR UPDATE
        `;
        const row = locked[0];
        if (!row) throw AppError.notFound('Lender payment');
        if (row.status === 'SENDING') {
          throw AppError.conflict(
            'An M-Pesa payment is already in progress for this lender payment.',
            'LENDER_PAYMENT_SENDING',
          );
        }
        if (row.status !== 'DUE') {
          throw AppError.conflict(
            'This lender payment has already been recorded as paid.',
            'LENDER_PAYMENT_NOT_DUE',
          );
        }

        const openCount = await tx.payout.count({
          where: { lenderPaymentId: lp.id, state: { in: ['PENDING', 'UNCERTAIN'] } },
        });
        if (openCount > 0) {
          throw AppError.conflict(
            'An M-Pesa payment is already in progress for this lender payment.',
            'LENDER_PAYMENT_SENDING',
          );
        }

        await tx.lenderPayment.update({
          where: { id: lp.id },
          data: { status: 'SENDING' },
        });

        const p = await tx.payout.create({
          data: {
            orgId: lp.orgId,
            remittanceId: null,
            depositSettlementId: null,
            vendorBillId: null,
            lenderPaymentId: lp.id,
            accountId: account.id,
            amount: lp.amountMinor,
            phone: null,
            paybill,
            accountReference,
            originatorConversationId: ourRef,
            idempotencyKey: idempotencyKey ?? null,
            requestedById: actorUserId,
          },
        });

        await this.audit.record(
          {
            action: 'lender_payment.payout_send',
            entity: 'lender_payment',
            entityId: lp.id,
            orgId: lp.orgId,
            actorId: actorUserId,
            after: {
              remittanceNumber: lp.remittance.number,
              payoutId: p.id,
              amountMinor: Number(lp.amountMinor),
              paybill,
              accountReference,
            },
          },
          tx,
        );

        return p.id;
      });
    } catch (e) {
      if (idempotencyKey && violatesUnique(e, 'idempotencyKey')) {
        return;
      }
      if (
        violatesUnique(e, 'payouts_one_open_per_lender_payment') ||
        violatesUnique(e, 'lenderPaymentId')
      ) {
        throw AppError.conflict(
          'An M-Pesa payment is already in progress for this lender payment.',
          'LENDER_PAYMENT_SENDING',
        );
      }
      throw e;
    }

    await this.dispatchB2b({
      payoutId,
      account,
      target,
      secrets,
      paybill,
      accountReference,
      amount: lp.amountMinor,
      remarks: `${lp.remittance.number} ${lp.remittance.period} ${lenderName}`.slice(0, 100),
      lenderNotice: { orgId: lp.orgId, lenderName, amountMinor: lp.amountMinor },
      throwOnDarajaRefusal,
    });
  }

  private async notifyLenderPaymentByHand(
    orgId: string,
    lenderName: string,
    amountMinor: bigint,
    reason: string,
  ) {
    try {
      const recipients = await this.notifications.findStaffWithPermission(orgId, {
        permission: 'remittances:pay',
        requireAllProperties: true,
      });
      await this.notifications.notifyUsers(recipients, {
        orgId,
        kind: 'APPROVALS_PENDING',
        title: `Pay ${lenderName} ${smsKes(amountMinor)} by hand`,
        body: `Pay ${lenderName} ${smsKes(amountMinor)} by hand: ${reason}`,
        actionUrl: '/app/remittances?tab=lender-payments',
      });
    } catch (err) {
      this.log.warn({ err, orgId }, 'Lender payment by-hand notification failed');
    }
  }

  private async notifyLenderPaymentIssue(
    orgId: string,
    lenderName: string,
    amountMinor: bigint,
    kind: 'FAILED' | 'UNCERTAIN',
    detail: string,
  ) {
    try {
      const recipients = await this.notifications.findStaffWithPermission(orgId, {
        permission: 'remittances:pay',
        requireAllProperties: true,
      });
      await this.notifications.notifyUsers(recipients, {
        orgId,
        kind: 'APPROVALS_PENDING',
        title:
          kind === 'FAILED'
            ? `M-Pesa payment to ${lenderName} (${smsKes(amountMinor)}) failed`
            : `M-Pesa payment to ${lenderName} (${smsKes(amountMinor)}) unconfirmed`,
        body: detail,
        actionUrl: '/app/remittances?tab=lender-payments',
      });
    } catch (err) {
      this.log.warn({ err, orgId }, 'Lender payment payout issue notification failed');
    }
  }

  private async dispatchB2b(p: {
    payoutId: string;
    account: PayoutAccount;
    target: DarajaTarget;
    secrets: B2cSecrets;
    paybill: string;
    accountReference: string;
    amount: bigint;
    remarks: string;
    lenderNotice: { orgId: string; lenderName: string; amountMinor: bigint };
    throwOnDarajaRefusal: boolean;
  }) {
    const urls = payoutHookUrls(this.env, p.account.callbackToken);
    try {
      const accepted = await this.daraja.b2b(p.target, {
        initiatorName: p.account.initiatorName,
        securityCredential: p.secrets.securityCredential,
        shortcode: p.account.shortcode,
        paybill: p.paybill,
        accountReference: p.accountReference,
        amountKes: Number(p.amount / 100n),
        remarks: p.remarks,
        resultUrl: urls.result,
        timeoutUrl: urls.timeout,
      });
      await this.db.payout.update({
        where: { id: p.payoutId },
        data: {
          originatorConversationId: accepted.originatorConversationId,
          conversationId: accepted.conversationId,
        },
      });
    } catch (e) {
      if (e instanceof AppError) {
        await this.fail(p.payoutId, null, e.message);
        if (p.throwOnDarajaRefusal) throw e;
        return;
      }
      this.log.error({ err: e, payoutId: p.payoutId }, 'B2B request without a clear answer');
      const { count } = await this.db.payout.updateMany({
        where: { id: p.payoutId, state: 'PENDING' },
        data: {
          state: 'UNCERTAIN',
          resultDesc:
            'Lost contact with M-Pesa while sending. Check the M-Pesa statement before doing anything.',
        },
      });
      if (count > 0) {
        await this.notifyLenderPaymentIssue(
          p.lenderNotice.orgId,
          p.lenderNotice.lenderName,
          p.lenderNotice.amountMinor,
          'UNCERTAIN',
          `Lost contact with M-Pesa while sending ${smsKes(p.lenderNotice.amountMinor)} to ${p.lenderNotice.lenderName}. Check the M-Pesa statement before trying again.`,
        );
      }
    }
  }

  private async notifyVendorBillPayoutIssue(
    orgId: string,
    billNumber: string,
    kind: 'FAILED' | 'UNCERTAIN',
    detail: string,
  ) {
    await this.notifications.notifyOrgStaff(orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title:
        kind === 'FAILED'
          ? `M-Pesa payout failed for ${billNumber}`
          : `M-Pesa payout unconfirmed for ${billNumber}`,
      body: detail,
      actionUrl: '/app/vendors',
    });
  }

  private async dispatchB2c(p: {
    payoutId: string;
    account: PayoutAccount;
    target: DarajaTarget;
    secrets: B2cSecrets;
    phone: string;
    amount: bigint;
    remarks: string;
    occasion: string;
    vendorBillNotice?: { orgId: string; billNumber: string };
  }) {
    const urls = payoutHookUrls(this.env, p.account.callbackToken);
    try {
      const accepted = await this.daraja.b2c(p.target, {
        initiatorName: p.account.initiatorName,
        securityCredential: p.secrets.securityCredential,
        shortcode: p.account.shortcode,
        phone: toMsisdn(p.phone),
        amountKes: Number(p.amount / 100n),
        remarks: p.remarks,
        occasion: p.occasion,
        resultUrl: urls.result,
        timeoutUrl: urls.timeout,
      });
      await this.db.payout.update({
        where: { id: p.payoutId },
        data: {
          originatorConversationId: accepted.originatorConversationId,
          conversationId: accepted.conversationId,
        },
      });
    } catch (e) {
      if (e instanceof AppError) {
        // Safaricom answered and refused it: nothing was sent, mark FAILED with the reason.
        await this.fail(p.payoutId, null, e.message);
        throw e;
      }
      // No clear answer (network, timeout): M-Pesa may have queued it. Never resend blindly.
      this.log.error({ err: e, payoutId: p.payoutId }, 'B2C request without a clear answer');
      const { count } = await this.db.payout.updateMany({
        where: { id: p.payoutId, state: 'PENDING' },
        data: {
          state: 'UNCERTAIN',
          resultDesc:
            'Lost contact with M-Pesa while sending. Check the B2C statement before doing anything.',
        },
      });
      if (count > 0 && p.vendorBillNotice) {
        await this.notifyVendorBillPayoutIssue(
          p.vendorBillNotice.orgId,
          p.vendorBillNotice.billNumber,
          'UNCERTAIN',
          `Lost contact with M-Pesa while sending payment for ${p.vendorBillNotice.billNumber}. Check the M-Pesa statement before trying again.`,
        );
      }
    }
  }

  private async fail(
    payoutId: string,
    code: string | null,
    desc: string,
    userId: string | null = null,
    notifyStaff = true,
  ) {
    const p = await this.db.payout.findUniqueOrThrow({ where: { id: payoutId } });
    let transitioned = false;
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.payout.updateMany({
        where: { id: payoutId, state: { in: ['PENDING', 'UNCERTAIN'] } },
        data: { state: 'FAILED', resultCode: code, resultDesc: desc, completedAt: new Date() },
      });
      if (!count) return;
      transitioned = true;
      if (p.remittanceId) {
        await tx.remittance.updateMany({
          where: { id: p.remittanceId, status: 'SENDING' },
          data: { status: 'APPROVED' },
        });
        await this.audit.record(
          {
            action: 'payout.failed',
            entity: 'remittance',
            entityId: p.remittanceId,
            orgId: p.orgId,
            actorId: null,
            after: { code, desc },
          },
          tx,
        );
      } else if (p.depositSettlementId) {
        const s = await tx.depositSettlement.findUnique({
          where: { id: p.depositSettlementId },
          select: { tenancyId: true },
        });
        await this.audit.record(
          {
            action: 'deposit_refund.payout_failed',
            entity: 'tenancy',
            entityId: s?.tenancyId ?? p.depositSettlementId,
            orgId: p.orgId,
            actorId: null,
            after: { settlementId: p.depositSettlementId, payoutId: p.id, code, desc },
          },
          tx,
        );
      } else if (p.vendorBillId) {
        for (const hook of this.vendorBillHooks) {
          await hook(tx, { payout: p, outcome: 'FAILED', code, desc, userId });
        }
      } else if (p.lenderPaymentId) {
        await tx.lenderPayment.updateMany({
          where: { id: p.lenderPaymentId, status: 'SENDING' },
          data: { status: 'DUE' },
        });
        await this.audit.record(
          {
            action: 'lender_payment.payout_failed',
            entity: 'lender_payment',
            entityId: p.lenderPaymentId,
            orgId: p.orgId,
            actorId: userId,
            after: { payoutId: p.id, code, desc },
          },
          tx,
        );
      }
    });
    if (transitioned && p.vendorBillId && notifyStaff) {
      const bill = await this.prisma.vendorBill.findUnique({
        where: { id: p.vendorBillId },
        select: { number: true },
      });
      await this.notifyVendorBillPayoutIssue(
        p.orgId,
        bill?.number ?? 'vendor bill',
        'FAILED',
        `M-Pesa payment for ${bill?.number ?? 'vendor bill'} failed: ${desc}`,
      );
    }
    if (transitioned && p.lenderPaymentId && notifyStaff) {
      const lp = await this.prisma.lenderPayment.findUnique({
        where: { id: p.lenderPaymentId },
        select: {
          amountMinor: true,
          partner: { select: { name: true, lenderName: true } },
        },
      });
      const lenderName = lp ? lp.partner.lenderName || lp.partner.name : 'the lender';
      await this.notifyLenderPaymentIssue(
        p.orgId,
        lenderName,
        lp?.amountMinor ?? p.amount,
        'FAILED',
        `M-Pesa payment to ${lenderName} failed: ${desc}`,
      );
    }
  }

  private async succeed(payoutId: string, receipt: string, userId: string | null, note?: string) {
    const p = await this.db.payout.findUniqueOrThrow({ where: { id: payoutId } });
    if (p.remittanceId) {
      const r = await this.db.remittance.findUniqueOrThrow({
        where: { id: p.remittanceId },
        include: { landlord: true },
      });
      let paidLenderName: string | null = null;
      let paidLenderPaymentId: string | null = null;
      await this.db.$transaction(async (tx) => {
        const { count } = await tx.payout.updateMany({
          where: { id: payoutId, state: { in: ['PENDING', 'UNCERTAIN'] } },
          data: {
            state: 'SUCCESS',
            receipt,
            completedAt: new Date(),
            ...(userId ? { resolvedById: userId, resolvedNote: note ?? null } : {}),
          },
        });
        if (!count) return; // a retried callback
        const paidMeta = await this.remittances.markPaid(tx, r, 'SENDING', {
          method: 'MPESA',
          reference: receipt,
          paidAt: todayInNairobi(),
          // Paid by whoever sent it (or confirmed it by hand), not "someone".
          userId: userId ?? p.requestedById,
          masked: r.landlord.payoutHint,
        });
        paidLenderName = paidMeta.lenderName;
        paidLenderPaymentId = paidMeta.lenderPaymentId;
      });
      if (paidLenderPaymentId && paidLenderName && r.loanRepayment > 0n) {
        await this.afterRemittancePaid({
          orgId: r.orgId,
          lenderPaymentId: paidLenderPaymentId,
          lenderName: paidLenderName,
          amountMinor: r.loanRepayment,
          actorUserId: userId ?? p.requestedById,
        });
      }
      return;
    }

    if (p.depositSettlementId) {
      let paid: { tenancyId: string; refundAmount: bigint; heldMismatch: bigint | null } | null =
        null;
      await this.db.$transaction(async (tx) => {
        const { count } = await tx.payout.updateMany({
          where: { id: payoutId, state: { in: ['PENDING', 'UNCERTAIN'] } },
          data: {
            state: 'SUCCESS',
            receipt,
            completedAt: new Date(),
            ...(userId ? { resolvedById: userId, resolvedNote: note ?? null } : {}),
          },
        });
        if (!count) return; // a retried callback
        paid = await this.settlements.markRefundPaid(tx, {
          orgId: p.orgId,
          settlementId: p.depositSettlementId!,
          method: 'MPESA',
          reference: receipt,
          paidById: userId ?? p.requestedById,
          paidOn: todayInNairobi(),
          payoutId: p.id,
          actorId: userId,
        });
      });
      if (paid) {
        const settled: { tenancyId: string; refundAmount: bigint; heldMismatch: bigint | null } =
          paid;
        await this.settlements.notifyRefundPaid({
          orgId: p.orgId,
          tenancyId: settled.tenancyId,
          refundAmount: settled.refundAmount,
          method: 'MPESA',
          reference: receipt,
        });
        if (settled.heldMismatch !== null) {
          await this.settlements.notifyRefundHeldMismatch({
            orgId: p.orgId,
            tenancyId: settled.tenancyId,
            refundAmount: settled.refundAmount,
            heldBefore: settled.heldMismatch,
          });
        }
      }
      return;
    }

    if (p.vendorBillId) {
      await this.db.$transaction(async (tx) => {
        const { count } = await tx.payout.updateMany({
          where: { id: payoutId, state: { in: ['PENDING', 'UNCERTAIN'] } },
          data: {
            state: 'SUCCESS',
            receipt,
            completedAt: new Date(),
            ...(userId ? { resolvedById: userId, resolvedNote: note ?? null } : {}),
          },
        });
        if (!count) return; // a retried callback
        for (const hook of this.vendorBillHooks) {
          await hook(tx, {
            payout: p,
            outcome: 'SUCCESS',
            receipt,
            userId: userId ?? p.requestedById,
          });
        }
      });
      return;
    }

    if (p.lenderPaymentId) {
      const paidAtStr = todayInNairobi();
      const paidById = userId ?? p.requestedById;
      await this.db.$transaction(async (tx) => {
        const { count } = await tx.payout.updateMany({
          where: { id: payoutId, state: { in: ['PENDING', 'UNCERTAIN'] } },
          data: {
            state: 'SUCCESS',
            receipt,
            completedAt: new Date(),
            ...(userId ? { resolvedById: userId, resolvedNote: note ?? null } : {}),
          },
        });
        if (!count) return; // a retried callback

        const lp = await tx.lenderPayment.findUniqueOrThrow({
          where: { id: p.lenderPaymentId! },
          include: {
            partner: { select: { id: true, connection: true } },
            repaymentPlan: { select: { referralId: true } },
            remittance: { select: { number: true } },
          },
        });

        await tx.lenderPayment.updateMany({
          where: { id: lp.id, status: { in: ['SENDING', 'DUE'] } },
          data: {
            status: 'PAID',
            method: 'MPESA',
            reference: receipt,
            paidAt: parseDateOnly(paidAtStr),
            paidById,
          },
        });

        await this.audit.record(
          {
            action: 'lender_payment.pay',
            entity: 'lender_payment',
            entityId: lp.id,
            orgId: p.orgId,
            actorId: paidById,
            after: {
              remittanceNumber: lp.remittance.number,
              amountMinor: Number(lp.amountMinor),
              method: 'MPESA',
              reference: receipt,
              paidAt: paidAtStr,
              payoutId: p.id,
            },
          },
          tx,
        );

        if (lp.partner.connection === 'API') {
          await tx.partnerWebhookDelivery.create({
            data: {
              partnerId: lp.partner.id,
              referralId: lp.repaymentPlan.referralId,
              eventType: 'referral.repayment_paid',
              payload: {
                type: 'referral.repayment_paid',
                id: lp.repaymentPlan.referralId,
                amountMinor: Number(lp.amountMinor),
                reference: receipt,
                paidAt: paidAtStr,
              },
            },
          });
        }
      });
    }
  }

  /** Safaricom's B2C result for a payout account (token + IP already checked by the controller). */
  async handleResult(token: string, body: unknown, timedOut = false) {
    const account = await this.prisma.payoutAccount.findUnique({ where: { callbackToken: token } });
    if (!account) throw AppError.notFound('Webhook');
    const res = parseB2cResult(body);
    if (!res) {
      this.log.warn({ accountId: account.id }, 'B2C callback that could not be parsed');
      return;
    }
    await runWithContext(emptyContext({ orgId: account.orgId }), async () => {
      const p = await this.db.payout.findFirst({
        where: { accountId: account.id, originatorConversationId: res.originatorConversationId },
      });
      // Both ids must match what Safaricom gave us when it accepted the request.
      if (
        !p ||
        (p.conversationId && res.conversationId && p.conversationId !== res.conversationId)
      ) {
        this.log.warn({ accountId: account.id }, 'B2C callback for an unknown payout');
        return;
      }
      if (p.state !== 'PENDING') return;
      if (timedOut) {
        const { count } = await this.db.payout.updateMany({
          where: { id: p.id, state: 'PENDING' },
          data: {
            state: 'UNCERTAIN',
            resultDesc: 'M-Pesa timed out before confirming. Check the B2C statement.',
          },
        });
        if (count > 0 && p.vendorBillId) {
          const bill = await this.prisma.vendorBill.findUnique({
            where: { id: p.vendorBillId },
            select: { number: true },
          });
          await this.notifyVendorBillPayoutIssue(
            p.orgId,
            bill?.number ?? 'vendor bill',
            'UNCERTAIN',
            `M-Pesa timed out before confirming payment for ${bill?.number ?? 'vendor bill'}. Check the M-Pesa statement.`,
          );
        } else if (count > 0 && p.lenderPaymentId) {
          const lp = await this.prisma.lenderPayment.findUnique({
            where: { id: p.lenderPaymentId },
            select: {
              amountMinor: true,
              partner: { select: { name: true, lenderName: true } },
            },
          });
          const lenderName = lp ? lp.partner.lenderName || lp.partner.name : 'the lender';
          await this.notifyLenderPaymentIssue(
            p.orgId,
            lenderName,
            lp?.amountMinor ?? p.amount,
            'UNCERTAIN',
            `M-Pesa timed out before confirming payment to ${lenderName}. Check the M-Pesa statement.`,
          );
        }
        return;
      }
      if (res.resultCode === '0' && res.receipt) {
        if (res.amount !== null && res.amount !== p.amount) {
          this.log.error({ payoutId: p.id }, 'B2C result amount differs from the payout');
          const { count } = await this.db.payout.updateMany({
            where: { id: p.id, state: 'PENDING' },
            data: {
              state: 'UNCERTAIN',
              resultDesc: 'M-Pesa reported a different amount. Check the B2C statement.',
            },
          });
          if (count > 0 && p.vendorBillId) {
            const bill = await this.prisma.vendorBill.findUnique({
              where: { id: p.vendorBillId },
              select: { number: true },
            });
            await this.notifyVendorBillPayoutIssue(
              p.orgId,
              bill?.number ?? 'vendor bill',
              'UNCERTAIN',
              `M-Pesa reported a different amount for ${bill?.number ?? 'vendor bill'}. Check the M-Pesa statement.`,
            );
          } else if (count > 0 && p.lenderPaymentId) {
            const lp = await this.prisma.lenderPayment.findUnique({
              where: { id: p.lenderPaymentId },
              select: {
                amountMinor: true,
                partner: { select: { name: true, lenderName: true } },
              },
            });
            const lenderName = lp ? lp.partner.lenderName || lp.partner.name : 'the lender';
            await this.notifyLenderPaymentIssue(
              p.orgId,
              lenderName,
              lp?.amountMinor ?? p.amount,
              'UNCERTAIN',
              `M-Pesa reported a different amount for payment to ${lenderName}. Check the M-Pesa statement.`,
            );
          }
          return;
        }
        await this.succeed(p.id, res.receipt, null);
      } else {
        await this.fail(p.id, res.resultCode, res.resultDesc || 'M-Pesa declined the payment');
      }
    });
  }

  /** A person's answer for an UNCERTAIN remittance payout, after checking the M-Pesa statement. */
  async resolve(remittanceId: string, dto: ResolvePayoutDto) {
    requireStepUp();
    const ctx = orgContext();
    const r = await this.remittances.find(remittanceId);
    const p = await this.db.payout.findFirst({ where: { remittanceId, state: 'UNCERTAIN' } });
    if (!p)
      throw AppError.conflict('There is no unconfirmed payout to resolve', 'REMITTANCE_STATE');
    // Settling an unconfirmed payout is releasing the money: "not paid" makes it sendable again.
    await this.remittances.assertNotApproverUnderRule(
      r,
      ctx.userId,
      'Someone other than the person who approved it must confirm this payout.',
    );
    if (dto.outcome === 'PAID') {
      await this.succeed(p.id, dto.receipt!.toUpperCase(), ctx.userId, dto.note.trim());
    } else {
      await this.db.payout.update({
        where: { id: p.id },
        data: { resolvedById: ctx.userId, resolvedNote: dto.note.trim() },
      });
      await this.fail(p.id, null, `Not paid (checked by a person): ${dto.note.trim()}`);
    }
    await this.audit.record({
      action: 'payout.resolve',
      entity: 'remittance',
      entityId: remittanceId,
      after: { outcome: dto.outcome, receipt: dto.receipt ?? null, note: dto.note.trim() },
    });
    return this.remittances.get(remittanceId);
  }

  /** A person's answer for an UNCERTAIN deposit-refund payout, after checking the M-Pesa statement. */
  async resolveDepositRefund(tenancyId: string, dto: ResolvePayoutDto) {
    requireStepUp();
    const ctx = orgContext();
    const { settlement: s, depositRule } = await this.settlements.loadForRefundPayout(tenancyId);
    if (!s) throw AppError.notFound('Deposit settlement');
    this.settlements.assertNotSameApprover(depositRule, s, ctx.userId);
    const p = await this.db.payout.findFirst({
      where: { depositSettlementId: s.id, state: 'UNCERTAIN' },
    });
    if (!p) {
      throw AppError.conflict(
        'There is no unconfirmed refund payout to resolve.',
        'NO_UNCERTAIN_PAYOUT',
      );
    }
    const note = dto.note.trim();
    if (dto.outcome === 'PAID') {
      await this.succeed(p.id, dto.receipt!.toUpperCase(), ctx.userId, note);
    } else {
      await this.db.payout.update({
        where: { id: p.id },
        data: { resolvedById: ctx.userId, resolvedNote: note },
      });
      await this.fail(p.id, null, `Not paid (checked by a person): ${note}`);
    }
    await this.audit.record({
      action: 'deposit_refund.payout_resolve',
      entity: 'tenancy',
      entityId: tenancyId,
      after: {
        settlementId: s.id,
        payoutId: p.id,
        outcome: dto.outcome,
        receipt: dto.receipt?.toUpperCase() ?? null,
        note,
      },
    });
    return this.settlements.get(tenancyId);
  }

  /** A person's answer for an UNCERTAIN vendor-bill payout, after checking the M-Pesa statement. */
  async resolveVendorBill(billId: string, dto: ResolvePayoutDto) {
    requireStepUp();
    const ctx = orgContext();
    const bill = await this.db.vendorBill.findFirst({
      where: { id: billId, property: propertyScope() },
      include: {
        vendor: { select: { payoutHint: true, payoutUpdatedById: true } },
      },
    });
    if (!bill) throw AppError.notFound('Vendor bill');

    await this.assertVendorBillSecondPerson(ctx.orgId, bill, ctx.userId, ctx.isOwner);

    const p = await this.db.payout.findFirst({
      where: { vendorBillId: bill.id, state: 'UNCERTAIN' },
    });
    if (!p) {
      throw AppError.conflict(
        'There is no unconfirmed vendor payout to resolve.',
        'NO_UNCERTAIN_PAYOUT',
      );
    }

    const note = dto.note.trim();
    if (dto.outcome === 'PAID') {
      await this.succeed(p.id, dto.receipt!.toUpperCase(), ctx.userId, note);
    } else {
      await this.db.payout.update({
        where: { id: p.id },
        data: { resolvedById: ctx.userId, resolvedNote: note },
      });
      await this.fail(p.id, null, `Not paid (checked by a person): ${note}`, ctx.userId, false);
    }

    await this.audit.record({
      action: 'vendor_bill.payout_resolve',
      entity: 'vendor_bill',
      entityId: bill.id,
      after: {
        number: bill.number,
        payoutId: p.id,
        to: bill.vendor.payoutHint ?? (p.phone ? maskMpesaPhone(p.phone) : null),
        outcome: dto.outcome,
        receipt: dto.receipt?.toUpperCase() ?? null,
        note,
      },
    });
  }

  /** Scheduled: PENDING payouts with no answer for 30 minutes become UNCERTAIN. Never resent. */
  async sweep(now = Date.now()) {
    const cutoff = new Date(now - PAYOUT_ANSWER_MS);
    // Read stale vendor-bill and lender-payment payouts first so we can notify staff after the single updateMany.
    const [staleVendorPayouts, staleLenderPayouts] = await Promise.all([
      this.prisma.payout.findMany({
        where: { state: 'PENDING', createdAt: { lt: cutoff }, vendorBillId: { not: null } },
        select: {
          id: true,
          orgId: true,
          vendorBill: { select: { number: true } },
        },
      }),
      this.prisma.payout.findMany({
        where: { state: 'PENDING', createdAt: { lt: cutoff }, lenderPaymentId: { not: null } },
        select: {
          id: true,
          orgId: true,
          amount: true,
          lenderPayment: {
            select: {
              amountMinor: true,
              partner: { select: { name: true, lenderName: true } },
            },
          },
        },
      }),
    ]);
    const { count } = await this.prisma.payout.updateMany({
      where: { state: 'PENDING', createdAt: { lt: cutoff } },
      data: { state: 'UNCERTAIN', resultDesc: 'No answer from M-Pesa. Check the B2C statement.' },
    });
    if (count > 0 && staleVendorPayouts.length > 0) {
      for (const vp of staleVendorPayouts) {
        const billNo = vp.vendorBill?.number ?? 'vendor bill';
        await this.notifyVendorBillPayoutIssue(
          vp.orgId,
          billNo,
          'UNCERTAIN',
          `No answer from M-Pesa for ${billNo} after 30 minutes. Check the M-Pesa statement.`,
        );
      }
    }
    if (count > 0 && staleLenderPayouts.length > 0) {
      for (const lpRow of staleLenderPayouts) {
        const lenderName = lpRow.lenderPayment
          ? lpRow.lenderPayment.partner.lenderName || lpRow.lenderPayment.partner.name
          : 'the lender';
        const amountMinor = lpRow.lenderPayment?.amountMinor ?? lpRow.amount;
        await this.notifyLenderPaymentIssue(
          lpRow.orgId,
          lenderName,
          amountMinor,
          'UNCERTAIN',
          `No answer from M-Pesa for payment to ${lenderName} after 30 minutes. Check the M-Pesa statement.`,
        );
      }
    }
    return { uncertain: count };
  }

  // ── Bank bulk-payment file ──

  async bulkFile(q: BulkFileQueryDto) {
    requireStepUp();
    const ids = [...new Set(q.ids.split(','))];
    const rows = await Promise.all(ids.map((id) => this.remittances.find(id)));
    const lines = [['Beneficiary', 'Bank', 'Branch', 'Account number', 'Amount', 'Reference']];
    let total = 0n;
    for (const r of rows) {
      if (r.status !== 'APPROVED' || r.direction !== 'TO_LANDLORD') {
        throw stateError(`${r.number} isn’t an approved payout to a landlord`);
      }
      const l = await this.db.landlord.findUniqueOrThrow({ where: { id: r.landlordId } });
      if (l.payoutMethod !== 'BANK' || !l.payoutEnc) {
        throw AppError.conflict(`${r.number}: the landlord isn’t paid by bank`, 'PAYOUT_NOT_BANK');
      }
      const d = JSON.parse(
        this.cipher.decrypt(l.payoutEnc, `${l.orgId}:landlord.${l.id}.payout`),
      ) as Record<string, string>;
      lines.push([
        d.accountName ?? l.name,
        d.bankName ?? '',
        d.branch ?? '',
        d.accountNumber ?? '',
        moneyPlain(r.net),
        r.number,
      ]);
      total += r.net;
    }
    await this.audit.record({
      action: 'remittance.bulk_file',
      entity: 'remittance',
      entityId: null,
      after: { numbers: rows.map((r) => r.number), total },
    });
    return lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
}

/** 123450n → "1234.50" (no grouping: bank upload files want plain numbers). */
function moneyPlain(cents: bigint) {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** Quotes when needed; a leading =,+,-,@ is neutralised so spreadsheets don't run it. */
function csvCell(v: string) {
  const safe = /^[=+\-@]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

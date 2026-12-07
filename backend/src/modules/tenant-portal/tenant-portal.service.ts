import type { InspectionKind } from '../../generated/prisma/client.js';
import { DepositSettlementService } from '../payments/deposit-settlement/deposit-settlement.service.js';
import { InspectionsService } from '../portfolio/inspections/inspections.service.js';
import { Inject, Injectable } from '@nestjs/common';
import {
  currentContext,
  emptyContext,
  runWithContext,
} from '../../common/context/request-context.js';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../common/dates/date-only.js';
import { todayInNairobi } from '../billing/billing-math.js';
import { homeStatus } from './home-status.js';
import { feedNotice, lastMonths, mergeActivity, monthlySeries } from './tenant-insights.js';
import { AppError } from '../../common/errors/app-error.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { authContext, sessionContext } from '../auth/decorators.js';
import { InvoicesService } from '../billing/invoices/invoices.service.js';
import { UploadsService } from '../files/uploads.service.js';
import { FundLedgerService } from '../funds/fund-ledger.service.js';
import { FundsService } from '../funds/funds.service.js';
import type { CreateVisitorPassDto } from '../gate/gate.dto.js';
import { GateService } from '../gate/gate.service.js';
import { WalkInsService } from '../gate/walk-ins.service.js';
import { assertFundStatementWindow, toOwnerFundStatement } from '../funds/owner-fund-statement.js';
import type {
  CreateTenantMaintenanceRequestDto,
  RateMaintenanceRequestDto,
} from '../maintenance/maintenance.dto.js';
import { MaintenanceService } from '../maintenance/maintenance.service.js';
import { StkService } from '../mpesa/stk.service.js';
import { AccountsService } from '../payments/accounts.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { EstateDocumentsService } from '../portfolio/estate-documents/estate-documents.service.js';
import { partyName } from '../portfolio/party-name.js';
import { LeaseAddendaService } from '../portfolio/tenancies/lease-addenda.service.js';
import { LeaseSigningService } from '../portfolio/tenancies/lease-signing.service.js';
import { RenewalOffersService } from '../portfolio/tenancies/renewal-offers.service.js';
import { TenanciesService } from '../portfolio/tenancies/tenancies.service.js';
import { TenantsService } from '../portfolio/tenants/tenants.service.js';
import { OWNING } from '../portfolio/units/units.service.js';
import { TenantAccountsService } from './tenant-accounts.service.js';
import { PaymentCertificatesService } from './payment-certificates.service.js';
import {
  hasVisiblePortalTenancy,
  isTenancyArchived,
  tenancyArchivedError,
  tenantAccountBalances,
} from './tenancy-visibility.js';
import type { TenantInvoicesQueryDto, TenantPayDto } from './tenant-portal.dto.js';
import { toSkipTake, type PaginationQueryDto } from '../../common/http/pagination.js';
import { paginated } from '../../common/http/response.js';

/**
 * The tenant portal (design §6.3). A signed-in user linked to a tenant record sees that
 * tenant's account only. Each call runs as the tenant's organisation, and every record read
 * is checked to belong to that tenant (another tenant's id → 404).
 */
@Injectable()
export class TenantPortalService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly prisma: PrismaService,
    private readonly tenants: TenantsService,
    private readonly tenancies: TenanciesService,
    private readonly leaseSigning: LeaseSigningService,
    private readonly leaseAddenda: LeaseAddendaService,
    private readonly renewalOffers: RenewalOffersService,
    private readonly invoices: InvoicesService,
    private readonly payments: PaymentsService,
    private readonly accounts: AccountsService,
    private readonly stk: StkService,
    private readonly tenantAccounts: TenantAccountsService,
    private readonly maintenance: MaintenanceService,
    private readonly gate: GateService,
    private readonly walkIns: WalkInsService,
    private readonly uploads: UploadsService,
    private readonly inspectionRecords: InspectionsService,
    private readonly certificates: PaymentCertificatesService,
    private readonly settlements: DepositSettlementService,
    private readonly funds: FundsService,
    private readonly fundLedger: FundLedgerService,
    private readonly estateDocs: EstateDocumentsService,
  ) {}

  async mine() {
    const { userId } = authContext();
    const rows = await this.prisma.tenant.findMany({
      where: { userId, organization: { status: { not: 'CLOSED' } } },
      select: {
        id: true,
        code: true,
        firstName: true,
        lastName: true,
        companyName: true,
        organization: { select: { id: true, name: true } },
        tenancies: { select: { status: true, endDate: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const today = todayInNairobi();
    const balances = await tenantAccountBalances(
      this.prisma,
      rows.map((r) => r.id),
    );
    return rows
      .filter((r) => hasVisiblePortalTenancy(r.tenancies, today, balances.get(r.id) ?? 0n))
      .map((r) => ({
        tenantId: r.id,
        code: r.code,
        name: partyName(r),
        firstName: r.firstName,
        lastName: r.lastName,
        companyName: r.companyName,
        organization: r.organization,
      }));
  }

  /** Runs `fn` as the tenant's organisation; 404 unless the tenant is linked to me. */
  async as<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    const { userId, sessionId } = sessionContext();
    const t = await this.prisma.tenant.findFirst({
      where: { id: tenantId, userId, organization: { status: { not: 'CLOSED' } } },
      select: { orgId: true },
    });
    if (!t) throw AppError.notFound('Account');
    const ctx = currentContext();
    return runWithContext(
      {
        ...emptyContext({ requestId: ctx?.requestId ?? null, ip: ctx?.ip ?? null }),
        userId,
        sessionId,
        orgId: t.orgId,
        permissions: new Set([
          'tenants:view',
          'tenancies:view',
          'invoices:view',
          'payments:view',
          'maintenance:view',
          'maintenance:create',
        ]),
      },
      fn,
    );
  }

  overview(tenantId: string) {
    return this.as(tenantId, async () => {
      const tenant = await this.tenants.get(tenantId);
      const tenancies = await this.db.tenancy.findMany({
        where: { tenantId },
        orderBy: { startDate: 'desc' },
        include: {
          unit: {
            select: {
              id: true,
              number: true,
              property: { select: { id: true, code: true, name: true } },
            },
          },
          rentChanges: {
            where: { appliedAt: null },
            orderBy: { effectivePeriod: 'asc' },
            select: { effectivePeriod: true, newRent: true },
          },
        },
      });
      const today = todayInNairobi();
      const visible = tenancies.filter((x) => !isTenancyArchived(x, today, tenant.balance));
      const archivedIds = new Set(
        tenancies.filter((x) => isTenancyArchived(x, today, tenant.balance)).map((x) => x.id),
      );
      const openInvoices = (await this.payments.openInvoices(tenantId)).filter(
        (i) => !i.tenancyId || !archivedIds.has(i.tenancyId),
      );
      const propertyIds = [...new Set(visible.map((x) => x.unit.property.id))];
      const channels = await this.tenantAccounts.channelsFor(propertyIds);
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: currentContext()!.orgId! },
        select: { name: true, phone: true, email: true },
      });
      return {
        tenant: {
          id: tenant.id,
          code: tenant.code,
          firstName: tenant.firstName,
          lastName: tenant.lastName,
          companyName: tenant.companyName,
          phone: tenant.phone,
        },
        organization: org,
        balance: tenant.balance,
        credit: tenant.creditBalance,
        depositHeld: visible
          .filter((x) => x.kind === 'OCCUPANCY')
          .reduce((s, x) => s + x.depositHeld, 0n),
        tenancies: visible.map((x) => ({
          id: x.id,
          kind: x.kind,
          quotaBps: x.quotaBps,
          unit: { id: x.unit.id, number: x.unit.number },
          property: x.unit.property,
          rentAmount: x.rentAmount,
          depositHeld: x.depositHeld,
          billingDay: x.billingDay,
          status: x.status,
          startDate: formatDateOnly(x.startDate),
          endDate: formatDateOnlyOrNull(x.endDate),
          leaseEndDate: formatDateOnlyOrNull(x.leaseEndDate),
          noticeSource: x.noticeSource,
          noticeEndsOn: formatDateOnlyOrNull(x.noticeEndsOn),
          upcomingRentChanges: x.rentChanges,
          hasSignedLease: Boolean(x.leaseUploadId),
          ...homeStatus(openInvoices, x.id, today),
        })),
        openInvoices,
        howToPay: this.tenantAccounts.howToPay(channels, tenant.code),
        canPayInApp: !!this.tenantAccounts.stkChannel(channels),
      };
    });
  }

  async consolidatedOverview() {
    const accounts = await this.mine();
    const overviews = await Promise.all(accounts.map((a) => this.overview(a.tenantId)));
    let balance = 0n;
    let credit = 0n;
    let depositHeld = 0n;
    for (const o of overviews) {
      balance += BigInt(o.balance);
      credit += BigInt(o.credit);
      depositHeld += BigInt(o.depositHeld);
    }
    const tenancies = overviews.flatMap((o) =>
      o.tenancies.map((t) => ({
        ...t,
        tenantId: o.tenant.id,
        tenantCode: o.tenant.code,
        orgName: o.organization.name,
      })),
    );
    const openInvoices = overviews.flatMap((o) =>
      o.openInvoices.map((i) => ({
        ...i,
        tenantId: o.tenant.id,
        orgName: o.organization.name,
      })),
    );
    return {
      balance,
      credit,
      depositHeld,
      homes: tenancies.filter(
        (t) => t.kind === 'OCCUPANCY' && (t.status === 'ACTIVE' || t.status === 'NOTICE'),
      ).length,
      tenancies,
      openInvoices,
      accounts: overviews,
    };
  }

  /**
   * My tenant accounts, or — with `tenancyId` — only the account that home belongs to.
   * 404 when the home isn't one of mine, or `404 TENANCY_ARCHIVED` when >12 months past move-out.
   */
  private async inScope(tenancyId?: string): Promise<{
    accounts: { tenantId: string; organization: { id: string; name: string } }[];
    archivedTenancyIds: string[];
  }> {
    const { userId } = authContext();
    const today = todayInNairobi();
    if (tenancyId) {
      const allAccounts = await this.prisma.tenant.findMany({
        where: { userId, organization: { status: { not: 'CLOSED' } } },
        select: { id: true, organization: { select: { id: true, name: true } } },
      });
      const t = await this.prisma.tenancy.findFirst({
        where: { id: tenancyId, tenantId: { in: allAccounts.map((a) => a.id) } },
        select: { tenantId: true, status: true, endDate: true },
      });
      if (!t) throw AppError.notFound('Home');
      const account = allAccounts.find((a) => a.id === t.tenantId)!;
      const balances = await tenantAccountBalances(this.prisma, [t.tenantId]);
      if (isTenancyArchived(t, today, balances.get(t.tenantId) ?? 0n)) {
        throw tenancyArchivedError(account.organization.name);
      }
      return {
        accounts: [{ tenantId: account.id, organization: account.organization }],
        archivedTenancyIds: [],
      };
    }

    const accounts = await this.mine();
    const ids = accounts.map((a) => a.tenantId);
    if (!ids.length) return { accounts: [], archivedTenancyIds: [] };
    const [tenancies, balances] = await Promise.all([
      this.prisma.tenancy.findMany({
        where: { tenantId: { in: ids }, status: 'ENDED' },
        select: { id: true, tenantId: true, status: true, endDate: true },
      }),
      tenantAccountBalances(this.prisma, ids),
    ]);
    const archivedTenancyIds = tenancies
      .filter((t) => isTenancyArchived(t, today, balances.get(t.tenantId) ?? 0n))
      .map((t) => t.id);
    return { accounts, archivedTenancyIds };
  }

  /** Billed vs paid per month for my homes (or one), oldest first. */
  async monthly(q: { months: number; tenancyId?: string }) {
    const { accounts, archivedTenancyIds } = await this.inScope(q.tenancyId);
    const ids = accounts.map((a) => a.tenantId);
    const months = lastMonths(todayInNairobi(), q.months);
    const home = q.tenancyId
      ? { tenancyId: q.tenancyId }
      : archivedTenancyIds.length
        ? { tenancyId: { notIn: archivedTenancyIds } }
        : {};
    const [invoices, allocations] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { tenantId: { in: ids }, status: { not: 'VOID' }, period: { in: months }, ...home },
        select: { period: true, total: true, creditedAmount: true },
      }),
      this.prisma.paymentAllocation.findMany({
        where: {
          invoice: { tenantId: { in: ids }, ...home },
          payment: { receivedAt: { gte: parseDateOnly(`${months[0]}-01`) } },
        },
        select: { amount: true, payment: { select: { receivedAt: true } } },
      }),
    ]);
    return monthlySeries(
      months,
      invoices.map((i) => ({ period: i.period, amount: i.total - i.creditedAmount })),
      allocations.map((a) => ({
        month: formatDateOnly(a.payment.receivedAt).slice(0, 7),
        amount: a.amount,
      })),
    );
  }

  /** The latest payments, invoices, rent changes and notices across my homes (or one). */
  async activity(q: { limit: number; tenancyId?: string }) {
    const { accounts, archivedTenancyIds } = await this.inScope(q.tenancyId);
    const ids = accounts.map((a) => a.tenantId);
    const orgOf = new Map(accounts.map((a) => [a.tenantId, a.organization.name]));
    const take = q.limit;
    const home = q.tenancyId;
    const notArchived = archivedTenancyIds.length ? { notIn: archivedTenancyIds } : undefined;
    const [payments, invoices, changes, notices] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          tenantId: { in: ids },
          ...(home
            ? { allocations: { some: { invoice: { tenancyId: home } } } }
            : notArchived
              ? {
                  OR: [{ tenancyId: null }, { tenancyId: notArchived }],
                }
              : {}),
        },
        orderBy: { createdAt: 'desc' },
        take,
        select: {
          id: true,
          tenantId: true,
          amount: true,
          method: true,
          reference: true,
          createdAt: true,
        },
      }),
      this.prisma.invoice.findMany({
        where: {
          tenantId: { in: ids },
          status: { not: 'VOID' },
          ...(home ? { tenancyId: home } : notArchived ? { tenancyId: notArchived } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take,
        select: { id: true, tenantId: true, number: true, total: true, createdAt: true },
      }),
      this.prisma.rentChange.findMany({
        where: {
          appliedAt: null,
          tenancy: {
            tenantId: { in: ids },
            ...(home ? { id: home } : notArchived ? { id: notArchived } : {}),
          },
        },
        orderBy: { createdAt: 'desc' },
        take,
        select: {
          effectivePeriod: true,
          newRent: true,
          createdAt: true,
          tenancy: { select: { tenantId: true } },
        },
      }),
      this.prisma.userNotification.findMany({
        where: { userId: authContext().userId, tenantId: { in: ids } },
        orderBy: { createdAt: 'desc' },
        take: take * 2,
        select: { kind: true, title: true, tenantId: true, createdAt: true },
      }),
    ]);
    type Item = {
      kind: 'PAYMENT' | 'INVOICE' | 'RENT_CHANGE' | 'NOTICE';
      at: string;
      title: string;
      amount: bigint | null;
      orgName: string;
      tenantId: string;
      link: string;
    };
    const org = (tenantId: string) => orgOf.get(tenantId) ?? '';
    return mergeActivity<Item>(
      [
        payments.map((p) => ({
          kind: 'PAYMENT' as const,
          at: p.createdAt.toISOString(),
          title:
            p.amount < 0n
              ? 'Payment reversed'
              : `Payment received${p.reference ? ` · ${p.reference}` : ''}`,
          amount: p.amount,
          orgName: org(p.tenantId),
          tenantId: p.tenantId,
          link: '/tenant/payments',
        })),
        invoices.map((i) => ({
          kind: 'INVOICE' as const,
          at: i.createdAt.toISOString(),
          title: `Invoice ${i.number}`,
          amount: i.total,
          orgName: org(i.tenantId),
          tenantId: i.tenantId,
          link: `/tenant/invoices/${i.id}`,
        })),
        changes.map((c) => ({
          kind: 'RENT_CHANGE' as const,
          at: c.createdAt.toISOString(),
          title: `Rent change from ${c.effectivePeriod}`,
          amount: c.newRent,
          orgName: org(c.tenancy.tenantId),
          tenantId: c.tenancy.tenantId,
          link: '/tenant',
        })),
        notices
          .filter((n) => feedNotice(n.kind))
          .map((n) => ({
            kind: 'NOTICE' as const,
            at: n.createdAt.toISOString(),
            title: n.title,
            amount: null,
            orgName: org(n.tenantId!),
            tenantId: n.tenantId!,
            link: '/tenant/notices',
          })),
      ],
      q.limit,
    );
  }

  /**
   * The tenant's notices: their notifications that belong to one of their tenant accounts
   * (`tenantId` set). Staff alerts for a person who is also staff somewhere never show here.
   */
  async notices(q: { page: number; pageSize: number; tenantId?: string }) {
    const accounts = await this.mine();
    const ids = accounts.map((a) => a.tenantId);
    if (q.tenantId && !ids.includes(q.tenantId)) throw AppError.notFound('Account');
    const where = {
      userId: authContext().userId,
      tenantId: { in: q.tenantId ? [q.tenantId] : ids },
    };
    const [rows, total] = await Promise.all([
      this.prisma.userNotification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...toSkipTake(q),
      }),
      this.prisma.userNotification.count({ where }),
    ]);
    const orgOf = new Map(accounts.map((a) => [a.tenantId, a.organization.name]));
    return paginated(
      rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        actionUrl: n.actionUrl,
        readAt: n.readAt,
        createdAt: n.createdAt,
        tenantId: n.tenantId!,
        orgName: orgOf.get(n.tenantId!) ?? null,
      })),
      total,
      q,
    );
  }

  invoicesList(tenantId: string, q: TenantInvoicesQueryDto) {
    return this.as(tenantId, async () => {
      if (q.tenancyId) {
        await this.ownTenancy(tenantId, q.tenancyId);
      }
      const [tenancies, balances] = await Promise.all([
        this.db.tenancy.findMany({
          where: { tenantId },
          select: { id: true, status: true, endDate: true },
        }),
        tenantAccountBalances(this.db, [tenantId]),
      ]);
      const today = todayInNairobi();
      const balance = balances.get(tenantId) ?? 0n;
      const archivedIds = tenancies
        .filter((t) => isTenancyArchived(t, today, balance))
        .map((t) => t.id);
      if (!q.tenancyId && tenancies.length > 0 && archivedIds.length === tenancies.length) {
        const org = await this.db.organization.findUniqueOrThrow({
          where: { id: currentContext()!.orgId! },
          select: { name: true },
        });
        throw tenancyArchivedError(org.name);
      }
      return this.invoices.list({
        page: q.page,
        pageSize: q.pageSize,
        status: q.status,
        tenantId,
        tenancyId: q.tenancyId,
        excludeTenancyIds: archivedIds,
      });
    });
  }

  private async ownInvoice(tenantId: string, invoiceId: string) {
    const i = await this.invoices.get(invoiceId);
    if (i.tenant.id !== tenantId) throw AppError.notFound('Invoice');
    if (i.tenancyId) await this.ownTenancy(tenantId, i.tenancyId);
    return i;
  }

  invoice(tenantId: string, invoiceId: string) {
    return this.as(tenantId, () => this.ownInvoice(tenantId, invoiceId));
  }

  invoicePdf(tenantId: string, invoiceId: string) {
    return this.as(tenantId, async () => {
      await this.ownInvoice(tenantId, invoiceId);
      return this.invoices.forPdf(invoiceId);
    });
  }

  private async assertAccountNotAllArchived(tenantId: string) {
    const [tenancies, balances] = await Promise.all([
      this.db.tenancy.findMany({
        where: { tenantId },
        select: { status: true, endDate: true },
      }),
      tenantAccountBalances(this.db, [tenantId]),
    ]);
    if (!hasVisiblePortalTenancy(tenancies, todayInNairobi(), balances.get(tenantId) ?? 0n)) {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: currentContext()!.orgId! },
        select: { name: true },
      });
      throw tenancyArchivedError(org.name);
    }
  }

  statement(tenantId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      await this.assertAccountNotAllArchived(tenantId);
      return this.accounts.statement(tenantId, q);
    });
  }

  statementPdf(tenantId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      await this.assertAccountNotAllArchived(tenantId);
      return this.accounts.forStatementPdf(tenantId, q);
    });
  }

  paymentsList(tenantId: string, q: PaginationQueryDto) {
    return this.as(tenantId, async () => {
      await this.assertAccountNotAllArchived(tenantId);
      return this.payments.list({ page: q.page, pageSize: q.pageSize, tenantId });
    });
  }

  receipt(tenantId: string, paymentId: string) {
    return this.as(tenantId, async () => {
      await this.assertAccountNotAllArchived(tenantId);
      const data = await this.payments.forReceipt(paymentId);
      if (data.payment.tenant.id !== tenantId) throw AppError.notFound('Payment');
      return data;
    });
  }

  pay(tenantId: string, dto: TenantPayDto, idempotencyKey?: string) {
    return this.as(tenantId, async () => {
      const channel = this.tenantAccounts.stkChannel(
        await this.tenantAccounts.channelsFor(await this.tenantAccounts.propertiesOf(tenantId)),
      );
      if (!channel)
        throw AppError.conflict(
          'Paying in the app isn’t set up yet. Use the paybill instead.',
          'NO_MPESA',
        );
      return this.stk.push(
        { tenantId, channelId: channel.id, amount: dto.amount, phone: dto.phone },
        idempotencyKey,
      );
    });
  }

  payStatus(tenantId: string, stkId: string) {
    return this.as(tenantId, async () => {
      const r = await this.stk.get(stkId);
      if (r.tenant?.id !== tenantId) throw AppError.notFound('Payment request');
      return r;
    });
  }

  requestsList(tenantId: string, q: PaginationQueryDto) {
    return this.as(tenantId, () => this.maintenance.listForTenant(tenantId, q));
  }

  createRequest(tenantId: string, dto: CreateTenantMaintenanceRequestDto) {
    return this.as(tenantId, () => this.maintenance.createForTenant(tenantId, dto));
  }

  rateRequest(tenantId: string, requestId: string, dto: RateMaintenanceRequestDto) {
    return this.as(tenantId, () => this.maintenance.rateForTenant(tenantId, requestId, dto));
  }

  visitorPassesList(tenantId: string, q: PaginationQueryDto) {
    return this.as(tenantId, () => this.gate.listForResident(tenantId, q));
  }

  createVisitorPass(tenantId: string, dto: CreateVisitorPassDto) {
    return this.as(tenantId, () => this.gate.createForResident(tenantId, dto));
  }

  cancelVisitorPass(tenantId: string, passId: string) {
    return this.as(tenantId, () => this.gate.cancelForResident(tenantId, passId));
  }

  resendVisitorPass(tenantId: string, passId: string) {
    return this.as(tenantId, () => this.gate.resendForResident(tenantId, passId));
  }

  walkInsList(tenantId: string, q: PaginationQueryDto) {
    return this.as(tenantId, () => this.walkIns.listForResident(tenantId, q));
  }

  approveWalkIn(tenantId: string, walkInId: string) {
    return this.as(tenantId, () => this.walkIns.answerForResident(tenantId, walkInId, true));
  }

  rejectWalkIn(tenantId: string, walkInId: string) {
    return this.as(tenantId, () => this.walkIns.answerForResident(tenantId, walkInId, false));
  }

  walkInPhoto(tenantId: string, walkInId: string) {
    return this.as(tenantId, () => this.walkIns.getResidentWalkInPhoto(tenantId, walkInId));
  }

  openSignatureRequests(tenantId: string) {
    return this.as(tenantId, () => this.leaseSigning.listOpenForTenant(tenantId));
  }

  uploadMaintenancePhoto(tenantId: string, file?: { buffer: Buffer; size: number }) {
    return this.as(tenantId, async () => {
      const active = await this.db.tenancy.count({
        where: { tenantId, kind: 'OCCUPANCY', status: { in: ['ACTIVE', 'NOTICE'] } },
      });
      if (!active) {
        throw AppError.conflict(
          'You need an active unit tenancy to submit a maintenance request.',
          'NO_ACTIVE_TENANCY',
        );
      }
      return this.uploads.create('MAINTENANCE_PHOTO', file);
    });
  }

  requestPhoto(tenantId: string, requestId: string, uploadId: string) {
    return this.as(tenantId, async () => {
      const req = await this.maintenance.get(requestId);
      if (req.tenant?.id !== tenantId) throw AppError.notFound('Maintenance request');
      return this.maintenance.photoContent(requestId, uploadId);
    });
  }

  /** The tenant's own non-archived tenancy, or 404 (`TENANCY_ARCHIVED` after 12 months with nothing owed). */
  private async ownTenancy(tenantId: string, tenancyId: string) {
    const t = await this.db.tenancy.findFirst({
      where: { id: tenancyId, tenantId },
      select: { id: true, orgId: true, status: true, endDate: true },
    });
    if (!t) throw AppError.notFound('Tenancy');
    const balances = await tenantAccountBalances(this.db, [tenantId]);
    if (isTenancyArchived(t, todayInNairobi(), balances.get(tenantId) ?? 0n)) {
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: t.orgId },
        select: { name: true },
      });
      throw tenancyArchivedError(org.name);
    }
    return t;
  }

  inspections(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.inspectionRecords.list(tenancyId);
    });
  }

  /** Phase 14: the tenant's deposit statement (null until it is sent). */
  depositSettlement(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.settlements.forTenant(tenancyId);
    });
  }

  depositSettlementPdf(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.settlements.pdf(tenancyId);
    });
  }

  respondToDepositSettlement(
    tenantId: string,
    tenancyId: string,
    answer: { kind: 'agree' } | { kind: 'dispute'; reason: string },
    sentAt: string,
  ) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.settlements.respond(tenancyId, answer, sentAt);
    });
  }

  acknowledgeInspection(tenantId: string, tenancyId: string, kind: InspectionKind) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.inspectionRecords.acknowledge(tenancyId, kind);
    });
  }

  inspectionPhoto(tenantId: string, tenancyId: string, kind: InspectionKind, uploadId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.inspectionRecords.photo(tenancyId, kind, uploadId);
    });
  }

  inspectionPdf(tenantId: string, tenancyId: string, kind: InspectionKind) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.inspectionRecords.pdf(tenancyId, kind);
    });
  }

  noticePreview(tenantId: string, tenancyId: string, moveOutDate: string) {
    return this.as(tenantId, async () => {
      const t = await this.ownTenancy(tenantId, tenancyId);
      if (t.status === 'ENDED') {
        throw AppError.conflict('This tenancy has ended and can no longer change', 'TENANCY_ENDED');
      }
      return this.tenancies.noticePreview(tenancyId, moveOutDate);
    });
  }

  giveNotice(
    tenantId: string,
    tenancyId: string,
    dto: { moveOutDate: string; reason?: string; forwardingPhone?: string },
  ) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.tenancies.tenantNotice(tenancyId, dto);
    });
  }

  /** Phase 23: the tenant's payment history certificate for the last `months`. */
  paymentCertificate(tenantId: string, months: number) {
    return this.as(tenantId, () => this.certificates.issue(tenantId, months));
  }

  leasePdf(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      const data = await this.tenancies.forLeasePdf(tenancyId);
      if (data.tenancy.tenant.id !== tenantId) throw AppError.notFound('Tenancy');
      return data;
    });
  }

  leaseDocument(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      const t = await this.tenancies.get(tenancyId);
      if (t.tenant.id !== tenantId) throw AppError.notFound('Tenancy');
      return this.tenancies.leaseDocument(tenancyId);
    });
  }

  /** Phase 16 slice 4: statement for one tenancy on this account. */
  unitStatement(tenantId: string, tenancyId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.accounts.unitStatement(tenancyId, q);
    });
  }

  unitStatementPdf(tenantId: string, tenancyId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.accounts.forUnitStatementPdf(tenancyId, q);
    });
  }

  /** Distinct properties where `tenantId` currently owns a unit (`OWNING`). */
  private async ownedPropertyIds(tenantId: string): Promise<string[]> {
    const rows = await this.db.tenancy.findMany({
      where: { tenantId, ...OWNING },
      select: { unit: { select: { propertyId: true } } },
    });
    return [...new Set(rows.map((r) => r.unit.propertyId))];
  }

  /** Phase 16 slice 4: funds on properties where this account currently owns a unit. */
  fundsList(tenantId: string) {
    return this.as(tenantId, async () => {
      const propertyIds = await this.ownedPropertyIds(tenantId);
      if (!propertyIds.length) return [];
      const rows = await this.db.fund.findMany({
        where: { propertyId: { in: propertyIds } },
        include: { property: { select: { id: true, code: true, name: true } } },
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
      });
      const balances = await this.fundLedger.balances(rows.map((r) => r.id));
      return rows.map((f) => ({
        id: f.id,
        propertyId: f.propertyId,
        property: f.property,
        name: f.name,
        kind: f.kind,
        status: f.status,
        balance: balances.get(f.id) ?? 0n,
      }));
    });
  }

  /** Phase 16 slice 4: owner-safe fund statement (monthly contributions, itemised spending). */
  fundStatement(tenantId: string, fundId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      const propertyIds = await this.ownedPropertyIds(tenantId);
      if (!propertyIds.length) throw AppError.notFound('Fund');
      const fund = await this.db.fund.findFirst({
        where: { id: fundId, propertyId: { in: propertyIds } },
        select: { id: true },
      });
      if (!fund) throw AppError.notFound('Fund');

      const today = todayInNairobi();
      const from = q.from ?? `${today.slice(0, 4)}-01-01`;
      const to = q.to ?? today;
      assertFundStatementWindow(from, to, 24);

      const staffStmt = await this.funds.statement(fund.id, { from, to });
      return toOwnerFundStatement(staffStmt);
    });
  }

  fundStatementPdf(tenantId: string, fundId: string, q: { from?: string; to?: string }) {
    return this.as(tenantId, async () => {
      const statement = await this.fundStatement(tenantId, fundId, q);
      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: currentContext()!.orgId! },
        select: { name: true, phone: true, email: true, kraPin: true },
      });
      return { statement, org };
    });
  }

  /** Phase 16 slice 4: shared estate documents for properties where this account currently owns a unit. */
  estateDocuments(tenantId: string) {
    return this.as(tenantId, () => this.estateDocs.listForOwner(tenantId));
  }

  estateDocumentFile(tenantId: string, documentId: string) {
    return this.as(tenantId, () => this.estateDocs.fileForOwner(tenantId, documentId));
  }

  /** Phase 17 slice 4: open renewal offers on this tenant's own active tenancies. */
  openRenewalOffers(tenantId: string) {
    return this.as(tenantId, () => this.renewalOffers.listOpenForTenant(tenantId));
  }

  /** Phase 17 slice 5: completed lease addenda for one tenancy on this account. */
  completedAddenda(tenantId: string, tenancyId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.leaseAddenda.listCompletedForTenancy(tenancyId);
    });
  }

  completedAddendumPdf(tenantId: string, tenancyId: string, addendumId: string) {
    return this.as(tenantId, async () => {
      await this.ownTenancy(tenantId, tenancyId);
      return this.leaseAddenda.completedFinalPdf(tenancyId, addendumId);
    });
  }
}

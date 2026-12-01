import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  formatDateOnly,
  formatDateOnlyOrNull,
  parseDateOnly,
} from '../../../common/dates/date-only.js';
import { AppError } from '../../../common/errors/app-error.js';
import { toSkipTake } from '../../../common/http/pagination.js';
import { paginated } from '../../../common/http/response.js';
import type { Prisma, TenancyStatus } from '../../../generated/prisma/client.js';
import { violatesUnique } from '../../../prisma/errors.js';
import { DB, type Db, type Tx } from '../../../prisma/prisma.module.js';
import { AuditService } from '../../audit/audit.service.js';
import { orgContext } from '../../auth/decorators.js';
import { UploadsService } from '../../files/uploads.service.js';
import { formatKesMinor, NotificationsService } from '../../notifications/notifications.service.js';
import { readOrgDocumentInstructions } from '../../../common/pdf/pdf.js';
// Pure date helpers only — no billing module dependency.
import { addDays, noticeTerms, todayInNairobi } from '../../billing/billing-math.js';
import { normalizePhone } from '../../auth/identifiers.js';
import { tenancyScope } from '../property-scope.js';
import { mapTenantConflict, TenantsService } from '../tenants/tenants.service.js';
import { CURRENT, lockUnit, UnitsService } from '../units/units.service.js';
import type { LeasePdfInput } from './lease-pdf.js';
import type {
  AttachLeaseDocumentDto,
  CreateTenancyDto,
  ListTenanciesQueryDto,
  MoveOutDto,
  NoticeDto,
  UpdateTenancyDto,
} from './tenancies.dto.js';

const INCLUDE = {
  tenant: {
    select: {
      id: true,
      code: true,
      firstName: true,
      lastName: true,
      phone: true,
      organization: { select: { noticeDays: true } },
    },
  },
  unit: {
    select: { id: true, number: true, property: { select: { id: true, code: true, name: true } } },
  },
  rentChanges: {
    where: { appliedAt: null },
    orderBy: { effectivePeriod: 'asc' },
    select: { id: true, effectivePeriod: true, newRent: true, note: true, createdAt: true },
  },
  finalBillInvoice: { select: { id: true, number: true } },
  applicant: { select: { id: true } },
} satisfies Prisma.TenancyInclude;

type TenancyRow = Prisma.TenancyGetPayload<{ include: typeof INCLUDE }>;

/** Rent is billed on the move-in day of the month, capped at 28 so every month has it. */
export function defaultBillingDay(start: Date): number {
  return Math.min(start.getUTCDate(), 28);
}

function toTenancy(t: TenancyRow) {
  const { organization, ...tenant } = t.tenant;
  return {
    id: t.id,
    status: t.status,
    rentAmount: t.rentAmount,
    billingDay: t.billingDay,
    startDate: formatDateOnly(t.startDate),
    endDate: formatDateOnlyOrNull(t.endDate),
    leaseEndDate: formatDateOnlyOrNull(t.leaseEndDate),
    /** Scheduled rent changes not applied yet, earliest first (phase 13). */
    rentChanges: t.rentChanges,
    noticeGivenAt: t.noticeGivenAt,
    /** Phase 14: who gave notice, this tenancy's own minimum, rent in lieu, forwarding number. */
    noticeSource: t.noticeSource,
    noticeDays: t.noticeDays,
    orgNoticeDays: organization.noticeDays,
    noticeEndsOn: formatDateOnlyOrNull(t.noticeEndsOn),
    forwardingPhone: t.forwardingPhone,
    depositHeld: t.depositHeld,
    moveOutReason: t.moveOutReason,
    hasSignedLease: Boolean(t.leaseUploadId),
    finalBillInvoiceId: t.finalBillInvoiceId,
    finalBillInvoiceNumber: t.finalBillInvoice?.number ?? null,
    finalBillSkippedReason: t.finalBillSkippedReason,
    applicantId: t.applicant?.id ?? null,
    tenant,
    unit: t.unit,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

function snapshot(t: TenancyRow) {
  return {
    tenantId: t.tenantId,
    tenantCode: t.tenant.code,
    unitId: t.unitId,
    unitNumber: t.unit.number,
    propertyCode: t.unit.property.code,
    status: t.status,
    rentAmount: t.rentAmount,
    billingDay: t.billingDay,
    startDate: formatDateOnly(t.startDate),
    endDate: formatDateOnlyOrNull(t.endDate),
    leaseEndDate: formatDateOnlyOrNull(t.leaseEndDate),
    depositHeld: t.depositHeld,
    moveOutReason: t.moveOutReason,
    noticeSource: t.noticeSource,
    noticeDays: t.noticeDays,
    noticeEndsOn: formatDateOnlyOrNull(t.noticeEndsOn),
  };
}

const unitOccupied = () => AppError.conflict('Someone already lives in this unit', 'UNIT_OCCUPIED');
const tenancyEnded = () =>
  AppError.conflict('This tenancy has ended and can no longer change', 'TENANCY_ENDED');

export interface MovedInTenancy {
  id: string;
  tenantId: string;
  unitId: string;
  rentAmount: bigint;
  startDate: Date;
  unit: { propertyId: string };
}

/**
 * Runs inside the move-in transaction (billing issues the move-in invoice here; vacancies
 * auto-close here and can return a post-commit callback for best-effort SMS notices).
 */
export type MoveInHook = (
  tx: Tx,
  tenancy: MovedInTenancy,
  wanted: boolean | undefined,
) => Promise<(() => Promise<void>) | void>;

/**
 * Who lives where, and when (design §5.1): move-in, notice, move-out. One current
 * (ACTIVE/NOTICE) tenancy per unit, enforced by a row lock here and a partial unique index.
 */
@Injectable()
export class TenanciesService {
  private readonly logger = new Logger(TenanciesService.name);
  private readonly moveInHooks: MoveInHook[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly units: UnitsService,
    private readonly tenants: TenantsService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly uploads?: UploadsService,
  ) {}

  /** Lets later modules join the move-in transaction without portfolio depending on them. */
  onMoveIn(hook: MoveInHook): void {
    this.moveInHooks.push(hook);
  }

  async list(q: ListTenanciesQueryDto) {
    const term = q.q?.trim();
    const where: Prisma.TenancyWhereInput = {
      AND: [
        tenancyScope(),
        q.status ? { status: q.status } : {},
        q.propertyId ? { unit: { propertyId: q.propertyId } } : {},
        q.unitId ? { unitId: q.unitId } : {},
        q.tenantId ? { tenantId: q.tenantId } : {},
        q.leaving !== undefined
          ? {
              status: 'NOTICE',
              endDate: { lte: addDays(parseDateOnly(todayInNairobi()), q.leaving) },
            }
          : {},
        q.depositHeld ? { status: 'ENDED', depositHeld: { gt: 0n } } : {},
        q.depositDispute ? { depositSettlement: { status: 'DISPUTED' } } : {},
        q.depositToApprove ? { status: 'ENDED', depositSettlement: { status: 'AGREED' } } : {},
        q.finalBill === 'pending'
          ? {
              status: 'ENDED',
              endDate: { gte: addDays(parseDateOnly(todayInNairobi()), -60) },
              finalBillInvoiceId: null,
              finalBillSkippedReason: null,
              unit: {
                meters: {
                  some: {
                    status: 'ACTIVE',
                    chargeType: { status: 'ACTIVE', kind: 'METERED' },
                  },
                },
              },
            }
          : {},
        q.expiring
          ? {
              status: { in: ['ACTIVE', 'NOTICE'] },
              leaseEndDate: { lte: addDays(parseDateOnly(todayInNairobi()), q.expiring) },
            }
          : {},
        term
          ? {
              OR: [
                { unit: { number: { contains: term, mode: 'insensitive' } } },
                {
                  tenant: {
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                      { code: { contains: term, mode: 'insensitive' } },
                      { phone: { contains: term.replace(/\s/g, '') } },
                    ],
                  },
                },
              ],
            }
          : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.db.tenancy.findMany({
        where,
        include: INCLUDE,
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        ...toSkipTake(q),
      }),
      this.db.tenancy.count({ where }),
    ]);
    return paginated(rows.map(toTenancy), total, q);
  }

  async get(id: string) {
    return toTenancy(await this.find(id));
  }

  async moveIn(
    dto: CreateTenancyDto,
    opts?: {
      /** Runs inside the move-in transaction before the move-in hooks (applicant conversion). */
      beforeHooks?: (tx: Tx, tenancy: MovedInTenancy) => Promise<void>;
    },
  ) {
    const ctx = orgContext();
    const org = await this.db.organization.findUnique({
      where: { id: ctx.orgId },
      select: { kind: true },
    });
    if (org?.kind === 'HOST') {
      throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
    }
    if (!!dto.tenantId === !!dto.tenant) {
      throw AppError.fieldInvalid('tenantId', 'Choose an existing tenant or add a new one');
    }
    if (dto.tenant && !ctx.permissions.has('tenants:create')) throw AppError.forbidden();
    const unit = await this.units.find(dto.unitId);
    if (unit.status !== 'ACTIVE') {
      throw AppError.conflict('This unit is marked unavailable', 'UNIT_INACTIVE');
    }
    if (dto.tenantId) await this.tenants.find(dto.tenantId);
    const start = parseDateOnly(dto.startDate);

    try {
      let wasBrandNewPerson = false;
      const afterCommit: (() => Promise<void>)[] = [];
      const id = await this.db.$transaction(async (tx) => {
        await lockUnit(tx, unit.id);
        const current = await tx.tenancy.count({
          where: { unitId: unit.id, status: { in: [...CURRENT] } },
        });
        if (current) throw unitOccupied();
        // History must not overlap: the new tenant can't move in before the last one left.
        const last = await tx.tenancy.findFirst({
          where: { unitId: unit.id, status: 'ENDED', endDate: { gt: start } },
          orderBy: { endDate: 'desc' },
          select: { endDate: true },
        });
        if (last?.endDate) {
          throw AppError.fieldInvalid(
            'startDate',
            `The previous tenant moved out on ${formatDateOnly(last.endDate)}; start on or after that day`,
          );
        }
        let tenantId: string;
        if (dto.tenantId) {
          tenantId = dto.tenantId;
          wasBrandNewPerson = false;
        } else {
          const resolved = await this.tenants.resolveOrCreateForMoveInInTx(tx, dto.tenant!);
          tenantId = resolved.tenantId;
          wasBrandNewPerson = resolved.wasBrandNewPerson;
        }
        const created = await tx.tenancy.create({
          data: {
            orgId: ctx.orgId,
            tenantId,
            unitId: unit.id,
            rentAmount: dto.rentAmount !== undefined ? BigInt(dto.rentAmount) : unit.rentAmount,
            billingDay: dto.billingDay ?? defaultBillingDay(start),
            startDate: start,
            leaseEndDate: dto.leaseEndDate ? leaseEnd(dto.leaseEndDate, start) : null,
            depositHeld: BigInt(dto.depositHeld ?? 0),
          },
          include: INCLUDE,
        });
        await this.audit.record(
          {
            action: 'tenancy.move_in',
            entity: 'tenancy',
            entityId: created.id,
            after: snapshot(created),
          },
          tx,
        );
        if (created.depositHeld > 0n) {
          // Opening entry of the deposit ledger (phase 4): held before KodiHQ.
          await tx.depositTransaction.create({
            data: {
              orgId: ctx.orgId,
              tenancyId: created.id,
              kind: 'OPENING',
              amount: created.depositHeld,
              note: 'Deposit held before KodiHQ',
              createdById: ctx.userId,
            },
          });
        }
        const moved = { ...created, unit: { propertyId: unit.propertyId } };
        if (opts?.beforeHooks) {
          await opts.beforeHooks(tx, moved);
        }
        for (const hook of this.moveInHooks) {
          const post = await hook(tx, moved, dto.issueMoveInInvoice);
          if (post) afterCommit.push(post);
        }
        return created.id;
      });
      for (const post of afterCommit) {
        await post();
      }
      const result = await this.get(id);
      await this.notifyTenantMoveIn(ctx.orgId, result, unit.propertyId, wasBrandNewPerson);
      return result;
    } catch (e) {
      if (violatesUnique(e, 'tenancies_one_current_per_unit')) throw unitOccupied();
      throw mapTenantConflict(e);
    }
  }

  private async notifyTenantMoveIn(
    orgId: string,
    tenancy: ReturnType<typeof toTenancy>,
    propertyId: string,
    wasBrandNewPerson: boolean,
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const [tenantRecord, org, activeTenancies, channels] = await Promise.all([
        this.db.tenant.findUnique({
          where: { id: tenancy.tenant.id },
          select: {
            userId: true,
            email: true,
            phone: true,
            firstName: true,
            lastName: true,
            code: true,
          },
        }),
        this.db.organization.findUnique({
          where: { id: orgId },
          select: { name: true },
        }),
        this.db.tenancy.findMany({
          where: { tenantId: tenancy.tenant.id, status: { in: [...CURRENT] } },
          select: {
            unit: {
              select: {
                number: true,
                property: { select: { name: true } },
              },
            },
          },
          orderBy: [{ startDate: 'asc' }],
        }),
        this.db.paymentChannel.findMany({
          where: {
            orgId,
            status: 'ACTIVE',
            kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT'] },
            OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: propertyId } }],
          },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

      if (!tenantRecord) return;
      const orgName = org?.name ?? 'KodiHQ';

      if (tenantRecord.userId) {
        await this.notifications.notifyUser({
          userId: tenantRecord.userId,
          orgId,
          tenantId: tenancy.tenant.id,
          kind: 'UNIT_ASSIGNED',
          title: `Assigned to ${tenancy.unit.property.name} · Unit ${tenancy.unit.number}`,
          body: `Your tenancy with ${orgName} starts ${tenancy.startDate} (Rent KES ${formatKesMinor(tenancy.rentAmount)}).`,
          actionUrl: '/tenant',
        });
      }

      if (!tenantRecord.email) return;

      // 1. Send Welcome Email ONLY if this tenant/user did not previously exist on KodiHQ
      if (wasBrandNewPerson) {
        await this.notifications.sendTenantWelcome(
          { email: tenantRecord.email, phone: tenantRecord.phone },
          {
            firstName: tenantRecord.firstName,
            lastName: tenantRecord.lastName,
            organizationName: orgName,
            tenantCode: tenantRecord.code,
          },
        );
      }

      // 2. Group all occupied units across properties for the summary
      const unitsByProp = new Map<string, string[]>();
      for (const t of activeTenancies) {
        const pName = t.unit.property.name;
        const list = unitsByProp.get(pName) ?? [];
        if (!list.includes(t.unit.number)) list.push(t.unit.number);
        unitsByProp.set(pName, list);
      }
      const occupiedUnitsSummary =
        unitsByProp.size > 0
          ? [...unitsByProp.entries()]
              .map(([pName, nums]) => `${pName} (${nums.join(', ')})`)
              .join('; ')
          : `${tenancy.unit.property.name} (${tenancy.unit.number})`;

      // 3. Build payment instructions for the unit's property
      const payLines: string[] = [];
      for (const c of channels) {
        if (c.kind === 'MPESA_PAYBILL' && c.shortcode) {
          payLines.push(`M-Pesa Paybill ${c.shortcode}, Account ${tenantRecord.code}`);
        } else if (c.kind === 'MPESA_TILL' && c.shortcode) {
          payLines.push(`M-Pesa Buy Goods Till ${c.shortcode}`);
        } else if (c.kind === 'BANK_ACCOUNT' && c.accountNumber) {
          payLines.push(
            `${c.bankName || c.name} Acc ${c.accountNumber}${c.accountName ? ` (${c.accountName})` : ''}, Ref ${tenantRecord.code}`,
          );
        }
      }
      const paymentInstructions =
        payLines.length > 0
          ? `Pay via ${payLines.join(' or ')}.`
          : `Use your tenant account code ${tenantRecord.code} when paying rent.`;

      // 4. Send House / Unit Assigned Email
      await this.notifications.sendTenantUnitAssigned(
        { email: tenantRecord.email, phone: tenantRecord.phone },
        {
          firstName: tenantRecord.firstName,
          lastName: tenantRecord.lastName,
          organizationName: orgName,
          tenantCode: tenantRecord.code,
          propertyName: tenancy.unit.property.name,
          propertyCode: tenancy.unit.property.code,
          unitNumber: tenancy.unit.number,
          rentKes: formatKesMinor(tenancy.rentAmount),
          startDate: tenancy.startDate,
          billingDay: tenancy.billingDay,
          depositHeldKes: formatKesMinor(tenancy.depositHeld),
          occupiedUnitsSummary,
          paymentInstructions,
        },
      );
    } catch (err) {
      this.logger.warn(
        { err, tenancyId: tenancy.id },
        'Could not send tenant unit assignment email',
      );
    }
  }

  async update(id: string, dto: UpdateTenancyDto) {
    return this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.update', (t) => ({
      ...(dto.rentAmount !== undefined ? { rentAmount: BigInt(dto.rentAmount) } : {}),
      ...(dto.billingDay !== undefined ? { billingDay: dto.billingDay } : {}),
      ...(dto.leaseEndDate !== undefined
        ? { leaseEndDate: dto.leaseEndDate ? leaseEnd(dto.leaseEndDate, t.startDate) : null }
        : {}),
      ...(dto.noticeDays !== undefined ? { noticeDays: dto.noticeDays } : {}),
    }));
  }

  /** Renewal: a later lease end (rent changes are scheduled separately, by the caller). */
  async setLeaseEnd(id: string, leaseEndDate: string) {
    return this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.renew', (t) => ({
      leaseEndDate: leaseEnd(leaseEndDate, t.startDate),
    }));
  }

  async giveNotice(id: string, dto: NoticeDto) {
    const end = parseDateOnly(dto.endDate);
    const updated = await this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.notice', (t) => {
      assertNotBefore(end, t.startDate);
      return {
        status: 'NOTICE',
        endDate: end,
        noticeGivenAt: t.noticeGivenAt ?? new Date(),
        noticeSource: t.noticeSource ?? 'STAFF',
      };
    });
    await this.notifyLandlordNotice(orgContext().orgId, updated, 'given');
    return updated;
  }

  async withdrawNotice(id: string) {
    const updated = await this.transition(id, ['NOTICE'], 'tenancy.notice_withdraw', () => ({
      status: 'ACTIVE',
      endDate: null,
      noticeGivenAt: null,
      noticeSource: null,
      noticeEndsOn: null,
      forwardingPhone: null,
    }));
    await this.notifyLandlordNotice(orgContext().orgId, updated, 'withdrawn');
    return updated;
  }

  /**
   * Phase 14: what giving notice now, to move out on `moveOutDate`, means — the minimum notice,
   * the earliest move-out it allows, and the rent in lieu for an earlier date.
   */
  async noticePreview(id: string, moveOutDate: string) {
    const t = await this.find(id);
    const days = await this.noticeDaysFor(t);
    const today = parseDateOnly(todayInNairobi());
    const terms = noticeTerms({
      givenOn: today,
      noticeDays: days,
      moveOut: parseDateOnly(moveOutDate),
      billingDay: t.billingDay,
      rent: t.rentAmount,
    });
    return {
      noticeDays: days,
      earliestMoveOut: formatDateOnly(terms.earliest),
      shortNotice: terms.shortNotice,
      noticeEndsOn: formatDateOnlyOrNull(terms.noticeEndsOn),
      rentInLieu: terms.rentInLieu,
    };
  }

  /**
   * The tenant gives notice in the portal (phase 14). Short notice is allowed: rent runs to the
   * end of the notice period (rent in lieu) unless staff waive it. Staff are told.
   */
  async tenantNotice(
    id: string,
    dto: { moveOutDate: string; reason?: string; forwardingPhone?: string },
  ) {
    const before = await this.find(id);
    if (before.status === 'NOTICE') {
      throw AppError.conflict(
        'You’ve already given notice. To change the date, contact your landlord or agent.',
        'NOTICE_ALREADY_GIVEN',
      );
    }
    if (before.status === 'ENDED') throw tenancyEnded();
    const today = parseDateOnly(todayInNairobi());
    const moveOut = parseDateOnly(dto.moveOutDate);
    if (moveOut < today) {
      throw AppError.fieldInvalid('moveOutDate', 'Choose today or a later date');
    }
    assertNotBefore(moveOut, before.startDate);
    let forwardingPhone: string | null = null;
    if (dto.forwardingPhone?.trim()) {
      forwardingPhone = normalizePhone(dto.forwardingPhone);
      if (!forwardingPhone) {
        throw AppError.fieldInvalid(
          'forwardingPhone',
          'Enter a valid phone number, e.g. 0712 345 678',
        );
      }
    }
    const days = await this.noticeDaysFor(before);
    const terms = noticeTerms({
      givenOn: today,
      noticeDays: days,
      moveOut,
      billingDay: before.billingDay,
      rent: before.rentAmount,
    });
    const updated = await this.transition(id, ['ACTIVE'], 'tenancy.notice', () => ({
      status: 'NOTICE',
      endDate: moveOut,
      noticeGivenAt: new Date(),
      noticeSource: 'TENANT',
      noticeEndsOn: terms.noticeEndsOn,
      forwardingPhone,
      moveOutReason: dto.reason?.trim() || null,
    }));
    const name = `${before.tenant.firstName} ${before.tenant.lastName}`.trim();
    const where = `${before.unit.number}, ${before.unit.property.name}`;
    await this.notifications
      ?.notifyOrgStaff(before.orgId, {
        kind: 'TENANCY_NOTICE',
        title: `Notice to vacate · ${where}`,
        body:
          `${name} plans to move out on ${formatDateOnly(moveOut)}.` +
          (terms.shortNotice
            ? ` That's short notice: rent is due until ${formatDateOnly(terms.earliest)} unless you waive it.`
            : ''),
        actionUrl: '/app/tenancies?status=NOTICE',
      })
      .catch(() => undefined);
    await this.notifyLandlordNotice(before.orgId, updated, 'given');
    return updated;
  }

  /**
   * Agency landlord notice (phase 14): when notice is given or withdrawn on a property with a
   * landlord in an `AGENCY` organisation, notify the landlord's owner-portal account (in-app +
   * push) and send an email if set. No SMS. Never fails the notice.
   */
  private async notifyLandlordNotice(
    orgId: string,
    tenancy: ReturnType<typeof toTenancy>,
    event: 'given' | 'withdrawn',
  ): Promise<void> {
    if (!this.notifications) return;
    try {
      const [org, property] = await Promise.all([
        this.db.organization.findUnique({
          where: { id: orgId },
          select: { name: true, kind: true },
        }),
        this.db.property.findFirst({
          where: { id: tenancy.unit.property.id },
          select: {
            name: true,
            landlord: { select: { id: true, userId: true, email: true } },
          },
        }),
      ]);
      if (!org || org.kind !== 'AGENCY' || !property?.landlord) return;
      const landlord = property.landlord;
      if (!landlord.userId && !landlord.email) return;

      const tenantName = `${tenancy.tenant.firstName} ${tenancy.tenant.lastName}`.trim();
      const title = `Notice to vacate · ${tenancy.unit.number}, ${tenancy.unit.property.name}`;
      const body =
        event === 'given'
          ? `${tenantName} plans to move out on ${tenancy.endDate ?? ''}.`
          : `${tenantName} withdrew their notice.`;

      if (landlord.userId) {
        await this.notifications
          .notifyUser({
            userId: landlord.userId,
            orgId,
            kind: 'TENANCY_NOTICE',
            title,
            body,
            actionUrl: '/owner',
          })
          .catch((err) =>
            this.logger.warn({ err, landlordId: landlord.id }, 'Landlord portal notice failed'),
          );
      }
      if (landlord.email) {
        await this.notifications
          .sendLandlordTenancyNotice(landlord.email, {
            organizationName: org.name,
            title,
            body,
          })
          .catch((err) =>
            this.logger.warn({ err, landlordId: landlord.id }, 'Landlord notice email failed'),
          );
      }
    } catch (err) {
      this.logger.warn({ err, tenancyId: tenancy.id }, 'Could not notify landlord of notice');
    }
  }

  /** Staff let a tenant off the rent in lieu of short notice (phase 14). Audited. */
  async waiveShortNotice(id: string) {
    const t = await this.find(id);
    if (!t.noticeEndsOn) {
      throw AppError.conflict('There’s no short-notice rent to waive', 'NO_SHORT_NOTICE');
    }
    return this.transition(id, ['NOTICE', 'ENDED'], 'tenancy.notice_waive', () => ({
      noticeEndsOn: null,
    }));
  }

  private async noticeDaysFor(t: { noticeDays: number | null; orgId: string }) {
    if (t.noticeDays !== null) return t.noticeDays;
    const org = await this.db.organization.findUnique({
      where: { id: t.orgId },
      select: { noticeDays: true },
    });
    return org?.noticeDays ?? 30;
  }

  async moveOut(id: string, dto: MoveOutDto) {
    const end = parseDateOnly(dto.endDate);
    return this.transition(id, ['ACTIVE', 'NOTICE'], 'tenancy.move_out', (t) => {
      assertNotBefore(end, t.startDate);
      return { status: 'ENDED', endDate: end, moveOutReason: dto.reason?.trim() || null };
    });
  }

  /** For records entered by mistake: only while nothing (still valid) has been invoiced. */
  async remove(id: string) {
    const t = await this.find(id);
    await this.db.$transaction(async (tx) => {
      if (await tx.invoice.count({ where: { tenancyId: id, status: { not: 'VOID' } } })) {
        throw AppError.conflict(
          'This tenancy has invoices. Void them first, or record a move-out instead.',
          'TENANCY_INVOICED',
        );
      }
      await tx.tenancy.delete({ where: { id } });
      await this.audit.record(
        { action: 'tenancy.delete', entity: 'tenancy', entityId: id, before: snapshot(t) },
        tx,
      );
    });
  }

  private async find(id: string): Promise<TenancyRow> {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id }, tenancyScope()] },
      include: INCLUDE,
    });
    if (!t) throw AppError.notFound('Tenancy');
    return t;
  }

  /**
   * Applies a change only if the tenancy is still in one of `from` when the write lands (a
   * conditional update), so two people ending the same tenancy can't both succeed.
   */
  private async transition(
    id: string,
    from: TenancyStatus[],
    action: string,
    change: (t: TenancyRow) => Prisma.TenancyUpdateManyMutationInput,
  ) {
    const before = await this.find(id);
    if (!from.includes(before.status)) {
      throw before.status === 'ENDED'
        ? tenancyEnded()
        : AppError.conflict('This tenancy is not under notice', 'NOT_UNDER_NOTICE');
    }
    const data = change(before);
    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.tenancy.updateMany({
        where: { id, status: { in: from } },
        data,
      });
      if (!count) throw AppError.conflict('Someone else just changed this tenancy', 'CONFLICT');
      const after = await tx.tenancy.findUniqueOrThrow({ where: { id }, include: INCLUDE });
      await this.audit.record(
        {
          action,
          entity: 'tenancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(after),
        },
        tx,
      );
      return after;
    });
    return toTenancy(updated);
  }

  async forLeasePdf(id: string): Promise<LeasePdfInput> {
    const t = await this.db.tenancy.findFirst({
      where: { AND: [{ id }, tenancyScope()] },
      include: {
        unit: {
          include: {
            unitType: { select: { name: true } },
            property: {
              include: {
                landlord: { select: { name: true } },
              },
            },
          },
        },
        tenant: true,
      },
    });
    if (!t) throw AppError.notFound('Tenancy');

    const [org, channels] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: orgContext().orgId },
        select: { name: true, phone: true, email: true, kraPin: true, settings: true },
      }),
      this.db.paymentChannel.findMany({
        where: {
          status: 'ACTIVE',
          kind: { in: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT'] },
          OR: [{ propertyIds: { isEmpty: true } }, { propertyIds: { has: t.unit.propertyId } }],
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const docInstructions = readOrgDocumentInstructions(org.settings);
    return {
      org: {
        name: org.name,
        phone: org.phone,
        email: org.email,
        kraPin: org.kraPin,
      },
      tenancy: {
        id: t.id,
        status: t.status,
        rentAmount: t.rentAmount,
        billingDay: t.billingDay,
        depositHeld: t.depositHeld,
        startDate: formatDateOnly(t.startDate),
        // The PDF's "Expiry / End": the move-out date if known, else the lease end (phase 13).
        endDate: formatDateOnlyOrNull(t.endDate ?? t.leaseEndDate),
        unit: {
          id: t.unit.id,
          number: t.unit.number,
          floor: t.unit.floor,
          unitType: t.unit.unitType?.name ?? null,
          property: {
            id: t.unit.property.id,
            code: t.unit.property.code,
            name: t.unit.property.name,
            county: t.unit.property.county,
            area: t.unit.property.location,
            landlordName: t.unit.property.landlord?.name ?? null,
          },
        },
        tenant: {
          id: t.tenant.id,
          code: t.tenant.code,
          firstName: t.tenant.firstName,
          lastName: t.tenant.lastName,
          phone: t.tenant.phone,
          email: t.tenant.email,
          kraPin: t.tenant.kraPin,
          idNumberHint: t.tenant.idNumberHint,
        },
      },
      channels: channels.map((c) => ({
        kind: c.kind,
        name: c.name,
        shortcode: c.shortcode,
        bankName: c.bankName,
        accountNumber: c.accountNumber,
        accountName: c.accountName,
      })),
      orgInstructions: docInstructions.invoiceInstructions,
    };
  }

  async attachLeaseDocument(id: string, dto: AttachLeaseDocumentDto) {
    if (!this.uploads) throw AppError.notFound('File storage');
    const before = await this.find(id);
    const uploads = this.uploads;
    return this.db.$transaction(async (tx) => {
      await uploads.attach(tx, dto.uploadId, 'LEASE_DOCUMENT', 'uploadId');
      if (before.leaseUploadId && before.leaseUploadId !== dto.uploadId) {
        await tx.upload.updateMany({
          where: { id: before.leaseUploadId },
          data: { attachedAt: null },
        });
      }
      const after = await tx.tenancy.update({
        where: { id },
        data: { leaseUploadId: dto.uploadId },
        include: INCLUDE,
      });
      await this.audit.record(
        {
          action: 'tenancy.attach_lease',
          entity: 'tenancy',
          entityId: id,
          before: snapshot(before),
          after: snapshot(after),
        },
        tx,
      );
      return toTenancy(after);
    });
  }

  async leaseDocument(id: string) {
    if (!this.uploads) throw AppError.notFound('File storage');
    const t = await this.find(id);
    if (!t.leaseUploadId) throw AppError.notFound('Signed lease document');
    return this.uploads.content(t.leaseUploadId);
  }
}

function leaseEnd(value: string, start: Date): Date {
  const end = parseDateOnly(value);
  if (end <= start) {
    throw AppError.fieldInvalid('leaseEndDate', 'The lease must end after the move-in date');
  }
  return end;
}

function assertNotBefore(end: Date, start: Date) {
  if (end < start) {
    throw AppError.fieldInvalid('endDate', 'The move-out date can’t be before the move-in date');
  }
}

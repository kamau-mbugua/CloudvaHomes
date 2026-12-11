import { Inject, Injectable } from '@nestjs/common';
import { currentContext, withoutOrgScope } from '../../common/context/request-context.js';
import { FieldCipher } from '../../common/crypto/field-cipher.js';
import { formatDateOnly, parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { smsKes } from '../../common/money/money.js';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { Prisma, WorkOrderPayer, WorkOrderStatus } from '../../generated/prisma/client.js';
import { DB, type Db, type Tx } from '../../prisma/prisma.module.js';
import { AgreementsService } from '../agency/agreements.service.js';
import { AuditService } from '../audit/audit.service.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { orgContext } from '../auth/decorators.js';
import { periodOf, todayInNairobi } from '../billing/billing-math.js';
import { InvoiceIssuer } from '../billing/invoices/invoice-issuer.js';
import { ExpensesService } from '../expenses/expenses.service.js';
import { UploadsService } from '../files/uploads.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { maskMpesaPhone } from '../payments/deposit-settlement/deposit-settlement.service.js';
import { nextCode } from '../portfolio/codes.js';
import { optionalText } from '../portfolio/fields.js';
import { propertyScope } from '../portfolio/property-scope.js';
import { maintenancePlace, maintenancePlaceLabel } from './place.js';
import { decidePlannedAutoSend, type PlannedAutoSendDecision } from './planned-schedule.js';
import { readWithholdingTax, withholdingFor } from './vendor-bill-math.js';
import { VendorsService } from './vendors.service.js';
import { workOrderLimits } from './work-order-limits.js';
import { computeWorkOrderQuote, formatQuoteQuantity } from './work-order-math.js';
import type {
  ApproveWorkOrderQuoteDto,
  CancelWorkOrderDto,
  CreateWorkOrderDto,
  RateWorkOrderDto,
  RecordLandlordApprovalDto,
  SendWorkOrderDto,
  UpdateWorkOrderDto,
  VendorDeclineWorkOrderDto,
  VendorDoneWorkOrderDto,
  VendorQuoteWorkOrderDto,
  VendorUpdateWorkOrderDto,
  VerifyWorkOrderDto,
  WorkOrderNoteRequiredDto,
  WorkOrderOptionalNoteDto,
} from './work-orders.dto.js';

export const MAX_WORK_ORDER_PHOTOS = 10;

export const WORK_ORDER_FINAL_STATUSES: readonly WorkOrderStatus[] = [
  'VERIFIED',
  'PAID',
  'CANCELLED',
];

export const WORK_ORDER_NON_FINAL_STATUSES: readonly WorkOrderStatus[] = [
  'DRAFT',
  'SENT',
  'QUOTED',
  'APPROVED',
  'IN_PROGRESS',
  'DONE',
];

export const WORK_ORDER_OPEN_SENT_STATUSES: readonly WorkOrderStatus[] = [
  'SENT',
  'QUOTED',
  'APPROVED',
  'IN_PROGRESS',
  'DONE',
];

const FINAL_SET = new Set<WorkOrderStatus>(WORK_ORDER_FINAL_STATUSES);

const CLEAR_LANDLORD_APPROVAL = {
  landlordApproval: null,
  landlordApprovalAmount: null,
  landlordRequestedAt: null,
  landlordRequestedById: null,
  landlordDecidedAt: null,
  landlordDecisionNote: null,
  landlordDecidedByUserId: null,
  landlordRecordedById: null,
} as const;

const NOT_LANDLORD_PENDING = {
  OR: [{ landlordApproval: null }, { landlordApproval: { not: 'PENDING' as const } }],
};

const USER_NAME_SELECT = { select: { id: true, firstName: true, lastName: true } } as const;

const STAFF_INCLUDE = {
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
  maintenanceRequest: {
    select: {
      id: true,
      number: true,
      title: true,
      priority: true,
      status: true,
      tenancyId: true,
      property: { select: { id: true, code: true, name: true, mode: true, landlordId: true } },
      unit: { select: { id: true, number: true, floor: true } },
    },
  },
  landlordRequestedBy: USER_NAME_SELECT,
  landlordDecidedBy: USER_NAME_SELECT,
  landlordRecordedBy: USER_NAME_SELECT,
  quoteLines: { orderBy: { position: 'asc' } },
  updates: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      user: USER_NAME_SELECT,
    },
  },
  bills: {
    where: { status: { not: 'VOID' } },
    take: 1,
    include: {
      fund: { select: { id: true, name: true } },
      tenantInvoice: {
        select: { id: true, number: true, status: true, total: true, creditedAmount: true },
      },
      payouts: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: {
          state: true,
          amount: true,
          phone: true,
          receipt: true,
          resultDesc: true,
          createdAt: true,
        },
      },
    },
  },
} satisfies Prisma.WorkOrderInclude;

type StaffWorkOrderRow = Prisma.WorkOrderGetPayload<{ include: typeof STAFF_INCLUDE }>;

const OWNER_WORK_ORDER_SELECT = {
  id: true,
  number: true,
  status: true,
  quoteRequired: true,
  agreedAmount: true,
  quoteTotal: true,
  quoteNote: true,
  quotedAt: true,
  landlordApproval: true,
  landlordApprovalAmount: true,
  landlordRequestedAt: true,
  landlordDecidedAt: true,
  landlordDecisionNote: true,
  vendor: { select: { name: true } },
  maintenanceRequest: {
    select: {
      id: true,
      number: true,
      title: true,
      description: true,
      property: { select: { id: true, name: true } },
      unit: { select: { id: true, number: true } },
    },
  },
  quoteLines: {
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      description: true,
      quantity: true,
      unitAmount: true,
      amount: true,
    },
  },
} satisfies Prisma.WorkOrderSelect;

type OwnerWorkOrderRow = Prisma.WorkOrderGetPayload<{ select: typeof OWNER_WORK_ORDER_SELECT }>;

interface ViewLimitContext {
  rule: { minAmount: bigint } | null;
  landlordLimits: Map<string, bigint | null>;
  hasB2cAccount: boolean;
}

const PUBLIC_INCLUDE = {
  vendor: { select: { name: true } },
  maintenanceRequest: {
    select: {
      number: true,
      title: true,
      description: true,
      category: true,
      priority: true,
      photoUploadIds: true,
      property: { select: { name: true, location: true } },
      unit: { select: { number: true, floor: true } },
    },
  },
  quoteLines: { orderBy: { position: 'asc' } },
  updates: {
    where: { actor: { not: 'LANDLORD' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      actor: true,
      fromStatus: true,
      toStatus: true,
      note: true,
      photoUploadIds: true,
      createdAt: true,
    },
  },
} satisfies Prisma.WorkOrderInclude;

type PublicWorkOrderRow = Prisma.WorkOrderGetPayload<{ include: typeof PUBLIC_INCLUDE }>;

/**
 * Locks the parent maintenance_requests row (`SELECT … FOR UPDATE`) inside a transaction so
 * work-order create/send, quick assign, resolve, and cancel cannot race each other.
 */
export async function lockMaintenanceRequestRow(
  tx: Tx,
  requestId: string,
): Promise<{ id: string; status: string; vendorId: string | null }> {
  const rows = await tx.$queryRaw<
    { id: string; status: string; vendorId: string | null }[]
  >`SELECT "id", "status"::text AS "status", "vendorId" FROM "maintenance_requests" WHERE "id" = ${requestId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw AppError.notFound('Maintenance request');
  return row;
}

function workOrderStateError(): AppError {
  return AppError.conflict(
    'This work order has moved on. Refresh to see where it is.',
    'WORK_ORDER_STATE',
  );
}

function invalidUploadError(): AppError {
  return new AppError(
    422,
    'UPLOAD_INVALID',
    'That photo can’t be attached here. Upload it again.',
    [
      {
        field: 'photoUploadIds',
        message: 'That photo can’t be attached here. Upload it again.',
      },
    ],
  );
}

function requireTrimmedText(raw: string | undefined | null, field: string, label: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) throw AppError.fieldInvalid(field, `Enter ${label}`);
  return trimmed;
}

function clipForSms(text: string, max = 80): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function auditSnapshot(w: {
  number: string;
  maintenanceRequestId: string;
  vendorId: string;
  status: WorkOrderStatus;
  quoteRequired: boolean;
  agreedAmount: bigint | null;
  quoteTotal: bigint | null;
  approvedAmount: bigint | null;
}) {
  return {
    number: w.number,
    maintenanceRequestId: w.maintenanceRequestId,
    vendorId: w.vendorId,
    status: w.status,
    quoteRequired: w.quoteRequired,
    agreedAmount: w.agreedAmount,
    quoteTotal: w.quoteTotal,
    approvedAmount: w.approvedAmount,
  };
}

function approverRequiredError(): AppError {
  return AppError.forbidden(
    'WORK_ORDER_APPROVER_REQUIRED',
    'This amount needs a manager or owner to approve.',
  );
}

function landlordApprovalRequiredError(): AppError {
  return AppError.conflict(
    'Ask the landlord to approve this repair before sending it to the vendor.',
    'LANDLORD_APPROVAL_REQUIRED',
  );
}

function userRef(u: { id: string; firstName: string; lastName: string } | null | undefined) {
  return u ? { id: u.id, name: `${u.firstName} ${u.lastName}`.trim() } : null;
}

@Injectable()
export class WorkOrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
    private readonly notifications: NotificationsService,
    private readonly vendors: VendorsService,
    private readonly expenses: ExpensesService,
    private readonly issuer: InvoiceIssuer,
    private readonly agreements: AgreementsService,
    private readonly cipher: FieldCipher,
    private readonly rateLimit: RateLimitService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private workOrderUrl(token: string): string {
    return `${this.env.APP_URL.replace(/\/$/, '')}/w/${token}`;
  }

  private newToken(orgId: string) {
    const token = randomToken();
    return {
      token,
      data: {
        tokenHash: sha256(token),
        tokenEnc: this.cipher.encrypt(token, `${orgId}:work_order.token`),
      },
    };
  }

  private openToken(row: { orgId: string; tokenEnc: Uint8Array | null }): string | null {
    return row.tokenEnc ? this.cipher.decrypt(row.tokenEnc, `${row.orgId}:work_order.token`) : null;
  }

  private async resolveLimits(
    client: Db | Tx,
    orgId: string,
    propertyId: string,
    amount: bigint | null,
  ) {
    const [org, rule, prop] = await Promise.all([
      client.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: { kind: true, name: true },
      }),
      client.approvalRule.findUnique({
        where: { orgId_kind: { orgId, kind: 'WORK_ORDER' } },
        select: { minAmount: true },
      }),
      client.property.findUnique({
        where: { id: propertyId },
        select: {
          landlordId: true,
          landlord: { select: { id: true, name: true, phone: true, email: true } },
        },
      }),
    ]);

    let landlordLimit: bigint | null = null;
    if (org.kind === 'AGENCY' && prop?.landlordId) {
      const agreement = await this.agreements.applicable(
        client,
        prop.landlordId,
        propertyId,
        todayInNairobi(),
      );
      landlordLimit = agreement?.repairApprovalLimit ?? null;
    }

    const limits = workOrderLimits({ amount, rule, landlordLimit });
    return {
      ...limits,
      rule,
      landlordLimit,
      landlord: prop?.landlord ?? null,
      organizationName: org.name,
    };
  }

  private async loadViewLimitContext(
    orgId: string,
    rows: readonly StaffWorkOrderRow[],
  ): Promise<ViewLimitContext> {
    const [org, rule, b2cCount] = await Promise.all([
      this.db.organization.findUnique({ where: { id: orgId }, select: { kind: true } }),
      this.db.approvalRule.findUnique({
        where: { orgId_kind: { orgId, kind: 'WORK_ORDER' } },
        select: { minAmount: true },
      }),
      this.db.payoutAccount.count({ where: { kind: 'MPESA_B2C' } }),
    ]);
    const landlordLimits = new Map<string, bigint | null>();
    if (org?.kind === 'AGENCY') {
      const today = todayInNairobi();
      const seen = new Map<string, string>();
      for (const r of rows) {
        const prop = r.maintenanceRequest.property;
        if (prop.landlordId && !seen.has(prop.id)) {
          seen.set(prop.id, prop.landlordId);
        }
      }
      await Promise.all(
        [...seen.entries()].map(async ([propertyId, landlordId]) => {
          const ag = await this.agreements.applicable(this.db, landlordId, propertyId, today);
          landlordLimits.set(propertyId, ag?.repairApprovalLimit ?? null);
        }),
      );
    }
    return { rule, landlordLimits, hasB2cAccount: b2cCount > 0 };
  }

  private async renderStaffView(row: StaffWorkOrderRow) {
    const limitCtx = await this.loadViewLimitContext(row.orgId, [row]);
    return this.toStaffView(row, limitCtx);
  }

  private toStaffView(row: StaffWorkOrderRow, limitCtx: ViewLimitContext) {
    const perms = currentContext()?.permissions ?? new Set<string>();
    const canUpdate = perms.has('maintenance:update');
    const canApproveWorkOrders = perms.has('work-orders:approve');
    const isFinal = FINAL_SET.has(row.status);
    const activeAmount =
      row.status === 'QUOTED'
        ? row.quoteTotal
        : row.status === 'DRAFT' && !row.quoteRequired
          ? row.agreedAmount
          : null;
    const limits = workOrderLimits({
      amount: activeAmount,
      rule: limitCtx.rule,
      landlordLimit: limitCtx.landlordLimits.get(row.maintenanceRequest.property.id) ?? null,
    });
    const needsApprover = activeAmount !== null && limits.needsApprover && !canApproveWorkOrders;
    const needsLandlordApproval =
      row.status === 'DRAFT' &&
      !row.quoteRequired &&
      limits.needsLandlord &&
      !(row.landlordApproval === 'APPROVED' && row.landlordApprovalAmount === row.agreedAmount);

    return {
      id: row.id,
      number: row.number,
      maintenanceRequestId: row.maintenanceRequestId,
      status: row.status,
      instructions: row.instructions,
      quoteRequired: row.quoteRequired,
      agreedAmount: row.agreedAmount,
      quoteTotal: row.quoteTotal,
      quoteNote: row.quoteNote,
      quotedAt: row.quotedAt,
      quotePhotoUploadIds: row.quotePhotoUploadIds,
      approvedAmount: row.approvedAmount,
      approvedAt: row.approvedAt,
      approvedById: row.approvedById,
      landlordApproval: row.landlordApproval
        ? {
            status: row.landlordApproval,
            amount: row.landlordApprovalAmount,
            requestedAt: row.landlordRequestedAt,
            requestedBy: userRef(row.landlordRequestedBy),
            decidedAt: row.landlordDecidedAt,
            decisionNote: row.landlordDecisionNote,
            decidedBy: userRef(row.landlordDecidedBy),
            recordedBy: userRef(row.landlordRecordedBy),
          }
        : null,
      photoUploadIds: row.photoUploadIds,
      sentAt: row.sentAt,
      acceptedAt: row.acceptedAt,
      startedAt: row.startedAt,
      doneAt: row.doneAt,
      doneNote: row.doneNote,
      verifiedAt: row.verifiedAt,
      verifiedById: row.verifiedById,
      cancelledAt: row.cancelledAt,
      cancelledById: row.cancelledById,
      cancelReason: row.cancelReason,
      declinedByVendor: row.declinedByVendor,
      createdById: row.createdById,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      tenancyId: row.maintenanceRequest.tenancyId,
      property: row.maintenanceRequest.property,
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
      bill: row.bills[0]
        ? (() => {
            const b = row.bills[0]!;
            const latestPayout = b.payouts[0] ?? null;
            const hasOpenPayout =
              latestPayout?.state === 'PENDING' || latestPayout?.state === 'UNCERTAIN';
            const netAmount = b.amount - b.withholdingAmount;
            const ctx = currentContext();
            const userId = ctx?.userId ?? null;
            const isOwner = ctx?.isOwner ?? false;
            const canPayMpesa = perms.has('vendor-bills:pay');
            const ruleApplies = workOrderLimits({
              amount: b.amount,
              rule: limitCtx.rule,
              landlordLimit: null,
            }).needsApprover;
            const blockedByLastEditor =
              !isOwner && userId !== null && row.vendor.payoutUpdatedById === userId;
            const blockedByVerifier = ruleApplies && userId !== null && b.createdById === userId;
            const blockedBySecondPerson = blockedByLastEditor || blockedByVerifier;
            const hasWht = b.withholdingAmount > 0n || b.withholdingExemptReason !== null;
            return {
              id: b.id,
              number: b.number,
              amount: b.amount,
              netAmount,
              withholding: hasWht
                ? {
                    rateBps: b.withholdingRateBps,
                    amount: b.withholdingAmount,
                    exemptReason: b.withholdingExemptReason,
                  }
                : null,
              payer: b.payer,
              status: b.status,
              expenseId: b.expenseId,
              fundId: b.fundId,
              fund: b.fund,
              tenantInvoiceId: b.tenantInvoiceId,
              tenantInvoice: b.tenantInvoice
                ? {
                    id: b.tenantInvoice.id,
                    number: b.tenantInvoice.number,
                    status: b.tenantInvoice.status,
                    total: b.tenantInvoice.total,
                    creditedAmount: b.tenantInvoice.creditedAmount,
                  }
                : null,
              tenantAmount: b.tenantAmount,
              paidOn: b.paidOn ? formatDateOnly(b.paidOn) : null,
              paidMethod: b.paidMethod,
              paidReference: b.paidReference,
              paidAt: b.paidAt,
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
              canSendPayout:
                canPayMpesa &&
                b.status === 'UNPAID' &&
                !hasOpenPayout &&
                row.vendor.payoutMethod === 'MPESA' &&
                netAmount > 0n &&
                netAmount % 100n === 0n &&
                limitCtx.hasB2cAccount &&
                !blockedBySecondPerson,
              canResolvePayout:
                canPayMpesa && latestPayout?.state === 'UNCERTAIN' && !blockedBySecondPerson,
            };
          })()
        : null,
      quoteLines: row.quoteLines.map((l) => ({
        id: l.id,
        position: l.position,
        description: l.description,
        quantity: formatQuoteQuantity(l.quantity),
        unitAmount: l.unitAmount,
        amount: l.amount,
      })),
      updates: row.updates.map((u) => ({
        id: u.id,
        actor: u.actor,
        user: userRef(u.user),
        fromStatus: u.fromStatus,
        toStatus: u.toStatus,
        note: u.note,
        photoUploadIds: u.photoUploadIds,
        createdAt: u.createdAt,
      })),
      hasLink: Boolean(row.tokenHash),
      vendorRating: row.vendorRating,
      vendorRatingNote: row.vendorRatingNote,
      canRateVendor: canUpdate && (row.status === 'VERIFIED' || row.status === 'PAID'),
      needsApprover,
      needsLandlordApproval,
      canRecordLandlordApproval:
        canApproveWorkOrders &&
        (row.landlordApproval === 'PENDING' || row.landlordApproval === 'DECLINED'),
      canEdit: canUpdate && row.status === 'DRAFT',
      canSend: canUpdate && row.status === 'DRAFT',
      canApproveQuote: canUpdate && row.status === 'QUOTED' && row.landlordApproval !== 'PENDING',
      canRejectQuote: canUpdate && row.status === 'QUOTED',
      canVerify: canUpdate && row.status === 'DONE',
      canSendBack: canUpdate && row.status === 'DONE',
      canCancel: canUpdate && !isFinal,
      canManageLink: canUpdate && row.sentAt !== null,
    };
  }

  private toOwnerView(row: OwnerWorkOrderRow, agencyName: string) {
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      jobTitle: row.maintenanceRequest.title,
      jobDescription: row.maintenanceRequest.description,
      property: row.maintenanceRequest.property,
      unit: row.maintenanceRequest.unit,
      vendor: { name: row.vendor.name },
      agency: { name: agencyName },
      quoteRequired: row.quoteRequired,
      agreedAmount: row.agreedAmount,
      quoteTotal: row.quoteTotal,
      quoteNote: row.quoteNote,
      quotedAt: row.quotedAt,
      quoteLines: row.quoteLines.map((l) => ({
        id: l.id,
        position: l.position,
        description: l.description,
        quantity: formatQuoteQuantity(l.quantity),
        unitAmount: l.unitAmount,
        amount: l.amount,
      })),
      amount: row.landlordApprovalAmount ?? row.quoteTotal ?? row.agreedAmount,
      decision: row.landlordApproval,
      requestedAt: row.landlordRequestedAt,
      decidedAt: row.landlordDecidedAt,
      decisionNote: row.landlordDecisionNote,
    };
  }

  private toPublicView(row: PublicWorkOrderRow, org: { name: string; phone: string }) {
    const isFinal = FINAL_SET.has(row.status);
    const req = row.maintenanceRequest;

    return {
      number: row.number,
      status: row.status,
      quoteRequired: row.quoteRequired,
      agreedAmount: row.agreedAmount,
      approvedAmount: row.approvedAmount,
      instructions: row.instructions,
      doneAt: row.doneAt,
      doneNote: row.doneNote,
      cancelledAt: row.cancelledAt,
      cancelReason: row.cancelReason,
      declinedByVendor: row.declinedByVendor,
      request: {
        number: req.number,
        title: req.title,
        description: req.description,
        category: req.category,
        priority: req.priority,
        photoUploadIds: req.photoUploadIds,
      },
      property: { name: req.property.name, location: req.property.location },
      unit: req.unit ? { number: req.unit.number, floor: req.unit.floor } : null,
      place: maintenancePlace(req.property.name, req.unit?.number),
      organization: { name: org.name, phone: org.phone },
      vendor: { name: row.vendor.name },
      quote:
        row.quoteTotal !== null
          ? {
              lines: row.quoteLines.map((l) => ({
                position: l.position,
                description: l.description,
                quantity: formatQuoteQuantity(l.quantity),
                unitAmount: l.unitAmount,
                amount: l.amount,
              })),
              total: row.quoteTotal,
              note: row.quoteNote,
              photoUploadIds: row.quotePhotoUploadIds,
              quotedAt: row.quotedAt,
            }
          : null,
      updates: row.updates
        .filter((u) => u.actor !== 'LANDLORD')
        .map((u) => ({
          id: u.id,
          actor: u.actor,
          fromStatus: u.fromStatus,
          toStatus: u.toStatus,
          note: u.note,
          photoUploadIds: u.photoUploadIds,
          createdAt: u.createdAt,
        })),
      photoUploadIds: row.photoUploadIds,
      canAccept: row.status === 'SENT' && !row.quoteRequired,
      canDecline: row.status === 'SENT' || row.status === 'QUOTED',
      canQuote: (row.status === 'SENT' || row.status === 'QUOTED') && row.quoteRequired,
      canStart: row.status === 'APPROVED',
      canUpdate: row.status === 'APPROVED' || row.status === 'IN_PROGRESS',
      canDone:
        row.status === 'IN_PROGRESS' ||
        row.status === 'APPROVED' ||
        (row.status === 'SENT' && !row.quoteRequired),
      canUploadPhoto: !isFinal && row.photoUploadIds.length < MAX_WORK_ORDER_PHOTOS,
    };
  }

  private async findScopedRequest(requestId: string) {
    const req = await this.db.maintenanceRequest.findFirst({
      where: { id: requestId, property: propertyScope() },
      include: {
        property: { select: { id: true, code: true, name: true } },
        unit: { select: { id: true, number: true, floor: true } },
        vendor: { select: { id: true, name: true } },
      },
    });
    if (!req) throw AppError.notFound('Maintenance request');
    return req;
  }

  private async findForStaff(id: string): Promise<StaffWorkOrderRow> {
    const row = await this.db.workOrder.findFirst({
      where: {
        id,
        maintenanceRequest: { property: propertyScope() },
      },
      include: STAFF_INCLUDE,
    });
    if (!row) throw AppError.notFound('Work order');
    return row;
  }

  private async sendVendorSmsSafely(orgId: string, phone: string, text: string): Promise<boolean> {
    try {
      await this.notifications.sendVendorJob(orgId, phone, text);
      return true;
    } catch {
      return false;
    }
  }

  private async orgContact(orgId: string): Promise<{ name: string; phone: string }> {
    return withoutOrgScope(() =>
      this.db.organization.findUniqueOrThrow({
        where: { id: orgId },
        select: { name: true, phone: true },
      }),
    );
  }

  // ── Staff operations ──

  async listForRequest(requestId: string) {
    const req = await this.findScopedRequest(requestId);
    const rows = await this.db.workOrder.findMany({
      where: { maintenanceRequestId: requestId },
      include: STAFF_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const limitCtx = await this.loadViewLimitContext(req.orgId, rows);
    return rows.map((r) => this.toStaffView(r, limitCtx));
  }

  async get(id: string) {
    return this.renderStaffView(await this.findForStaff(id));
  }

  async create(requestId: string, dto: CreateWorkOrderDto) {
    const ctx = orgContext();
    const req = await this.findScopedRequest(requestId);

    const vendor = await this.vendors.find(dto.vendorId);
    if (!vendor.active) {
      throw AppError.fieldInvalid('vendorId', 'This vendor is archived');
    }

    const quoteRequired = dto.quoteRequired ?? true;
    if (quoteRequired && dto.agreedAmount !== undefined && dto.agreedAmount !== null) {
      throw AppError.fieldInvalid('agreedAmount', 'Leave out agreedAmount when asking for a quote');
    }
    if (!quoteRequired && (dto.agreedAmount === undefined || dto.agreedAmount === null)) {
      throw AppError.fieldInvalid('agreedAmount', 'Enter the agreed amount, or ask for a quote');
    }

    const agreedAmount = quoteRequired ? null : BigInt(dto.agreedAmount!);
    const instructions = optionalText(dto.instructions ?? undefined) ?? null;
    const sendNow = Boolean(dto.send);
    const notify = dto.notify ?? true;
    const year = todayInNairobi().slice(0, 4);
    const now = new Date();
    const freshToken = sendNow ? this.newToken(ctx.orgId) : null;

    const created = await this.db.$transaction(async (tx) => {
      const locked = await lockMaintenanceRequestRow(tx, req.id);
      if (locked.status === 'RESOLVED' || locked.status === 'CANCELLED') {
        throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
      }
      if (locked.vendorId) {
        const assignedVendor = await tx.vendor.findUnique({
          where: { id: locked.vendorId },
          select: { name: true },
        });
        throw AppError.conflict(
          `Take the job off ${assignedVendor?.name ?? 'the vendor'} first`,
          'VENDOR_ASSIGNED',
        );
      }

      const existingOpen = await tx.workOrder.count({
        where: {
          maintenanceRequestId: req.id,
          vendorId: vendor.id,
          status: { in: [...WORK_ORDER_NON_FINAL_STATUSES] },
        },
      });
      if (existingOpen > 0) {
        throw AppError.conflict(
          'This vendor already has an open work order on this job',
          'WORK_ORDER_OPEN',
        );
      }

      if (sendNow && !quoteRequired) {
        const limits = await this.resolveLimits(tx, ctx.orgId, req.property.id, agreedAmount);
        if (limits.needsApprover && !ctx.permissions.has('work-orders:approve')) {
          throw approverRequiredError();
        }
        if (limits.needsLandlord) {
          throw landlordApprovalRequiredError();
        }
      }

      const number = await nextCode(tx, ctx.orgId, `work_order:${year}`, `WO-${year}-`, 6);
      const initialStatus: WorkOrderStatus = sendNow ? 'SENT' : 'DRAFT';

      const wo = await tx.workOrder.create({
        data: {
          orgId: ctx.orgId,
          maintenanceRequestId: req.id,
          vendorId: vendor.id,
          number,
          status: initialStatus,
          instructions,
          quoteRequired,
          agreedAmount,
          ...(freshToken ? { ...freshToken.data, sentAt: now } : {}),
          createdById: ctx.userId,
        },
      });

      if (sendNow) {
        await tx.maintenanceRequest.updateMany({
          where: { id: req.id, status: 'OPEN' },
          data: { status: 'IN_PROGRESS' },
        });
      }

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: wo.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: null,
          toStatus: initialStatus,
        },
      });

      await this.audit.record(
        {
          action: 'work_order.create',
          entity: 'work_order',
          entityId: wo.id,
          after: auditSnapshot(wo),
        },
        tx,
      );

      return tx.workOrder.findUniqueOrThrow({
        where: { id: wo.id },
        include: STAFF_INCLUDE,
      });
    });

    let vendorNotified = false;
    if (sendNow && freshToken && notify) {
      const org = await this.orgContact(ctx.orgId);
      const text =
        `${org.name}: work order ${created.number} — ${req.title} (${req.priority.toLowerCase()}) at ` +
        `${maintenancePlace(req.property.name, req.unit?.number)}. Details: ${this.workOrderUrl(freshToken.token)} ` +
        `Access: call ${org.phone}.`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, vendor.phone, text);
    }

    return { ...(await this.renderStaffView(created)), vendorNotified };
  }

  async edit(id: string, dto: UpdateWorkOrderDto) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);

    const nextQuoteRequired = dto.quoteRequired ?? before.quoteRequired;
    if (nextQuoteRequired && dto.agreedAmount !== undefined && dto.agreedAmount !== null) {
      throw AppError.fieldInvalid('agreedAmount', 'Leave out agreedAmount when asking for a quote');
    }

    let nextAgreedAmount: bigint | null;
    if (nextQuoteRequired) {
      nextAgreedAmount = null;
    } else {
      nextAgreedAmount =
        dto.agreedAmount !== undefined
          ? dto.agreedAmount === null
            ? null
            : BigInt(dto.agreedAmount)
          : before.agreedAmount;
      if (nextAgreedAmount === null) {
        throw AppError.fieldInvalid('agreedAmount', 'Enter the agreed amount, or ask for a quote');
      }
    }

    const nextInstructions =
      dto.instructions !== undefined
        ? (optionalText(dto.instructions ?? undefined) ?? null)
        : before.instructions;
    const amountOrModeChanged =
      nextAgreedAmount !== before.agreedAmount || nextQuoteRequired !== before.quoteRequired;

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.workOrder.updateMany({
        where: { id: before.id, status: 'DRAFT' },
        data: {
          instructions: nextInstructions,
          quoteRequired: nextQuoteRequired,
          agreedAmount: nextAgreedAmount,
          ...(amountOrModeChanged ? CLEAR_LANDLORD_APPROVAL : {}),
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'DRAFT',
          toStatus: 'DRAFT',
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.edit',
          entity: 'work_order',
          entityId: before.id,
          before: auditSnapshot(before),
          after: auditSnapshot(after),
        },
        tx,
      );

      return after;
    });

    return this.renderStaffView(updated);
  }

  async send(id: string, dto: SendWorkOrderDto) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);
    const freshToken = this.newToken(ctx.orgId);
    const now = new Date();
    const notify = dto.notify ?? true;

    const updated = await this.db.$transaction(async (tx) => {
      const locked = await lockMaintenanceRequestRow(tx, before.maintenanceRequestId);
      if (locked.status === 'RESOLVED' || locked.status === 'CANCELLED') {
        throw AppError.conflict('This job is closed', 'MAINTENANCE_CLOSED');
      }

      const live = await tx.workOrder.findUnique({
        where: { id: before.id },
        select: {
          status: true,
          quoteRequired: true,
          agreedAmount: true,
          landlordApproval: true,
          landlordApprovalAmount: true,
        },
      });
      if (!live || live.status !== 'DRAFT') throw workOrderStateError();

      if (!live.quoteRequired) {
        const limits = await this.resolveLimits(
          tx,
          ctx.orgId,
          before.maintenanceRequest.property.id,
          live.agreedAmount,
        );
        if (limits.needsApprover && !ctx.permissions.has('work-orders:approve')) {
          throw approverRequiredError();
        }
        if (
          limits.needsLandlord &&
          !(
            live.landlordApproval === 'APPROVED' &&
            live.landlordApprovalAmount !== null &&
            live.landlordApprovalAmount === live.agreedAmount
          )
        ) {
          throw landlordApprovalRequiredError();
        }
      }

      const { count } = await tx.workOrder.updateMany({
        where: {
          id: before.id,
          status: 'DRAFT',
          quoteRequired: live.quoteRequired,
          ...(!live.quoteRequired ? { agreedAmount: live.agreedAmount } : {}),
        },
        data: {
          status: 'SENT',
          sentAt: now,
          ...freshToken.data,
        },
      });
      if (!count) throw workOrderStateError();

      await tx.maintenanceRequest.updateMany({
        where: { id: before.maintenanceRequestId, status: 'OPEN' },
        data: { status: 'IN_PROGRESS' },
      });

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'DRAFT',
          toStatus: 'SENT',
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.send',
          entity: 'work_order',
          entityId: before.id,
          before: auditSnapshot(before),
          after: auditSnapshot(after),
        },
        tx,
      );

      return after;
    });

    let vendorNotified = false;
    if (notify) {
      const org = await this.orgContact(ctx.orgId);
      const req = updated.maintenanceRequest;
      const text =
        `${org.name}: work order ${updated.number} — ${req.title} (${req.priority.toLowerCase()}) at ` +
        `${maintenancePlace(req.property.name, req.unit?.number)}. Details: ${this.workOrderUrl(freshToken.token)} ` +
        `Access: call ${org.phone}.`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, updated.vendor.phone, text);
    }

    return { ...(await this.renderStaffView(updated)), vendorNotified };
  }

  async approveQuote(id: string, dto: ApproveWorkOrderQuoteDto) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);
    const expectedQuoteTotal = BigInt(dto.quoteTotal);
    const now = new Date();

    const result = await this.db.$transaction(async (tx) => {
      const limits = await this.resolveLimits(
        tx,
        ctx.orgId,
        before.maintenanceRequest.property.id,
        expectedQuoteTotal,
      );

      if (limits.needsApprover && !ctx.permissions.has('work-orders:approve')) {
        throw approverRequiredError();
      }

      if (limits.needsLandlord) {
        const { count } = await tx.workOrder.updateMany({
          where: {
            id: before.id,
            status: 'QUOTED',
            quoteTotal: expectedQuoteTotal,
            ...NOT_LANDLORD_PENDING,
          },
          data: {
            landlordApproval: 'PENDING',
            landlordApprovalAmount: expectedQuoteTotal,
            landlordRequestedAt: now,
            landlordRequestedById: ctx.userId,
            landlordDecidedAt: null,
            landlordDecisionNote: null,
            landlordDecidedByUserId: null,
            landlordRecordedById: null,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: ctx.orgId,
            workOrderId: before.id,
            actor: 'STAFF',
            userId: ctx.userId,
            fromStatus: 'QUOTED',
            toStatus: 'QUOTED',
            note: 'Sent to the landlord for approval',
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: before.id },
          include: STAFF_INCLUDE,
        });

        await this.audit.record(
          {
            action: 'work_order.landlord_requested',
            entity: 'work_order',
            entityId: before.id,
            before: auditSnapshot(before),
            after: {
              ...auditSnapshot(after),
              landlordApproval: 'PENDING',
              landlordApprovalAmount: expectedQuoteTotal,
            },
          },
          tx,
        );

        return {
          outcome: 'LANDLORD_PENDING' as const,
          updated: after,
          landlord: limits.landlord,
          organizationName: limits.organizationName,
        };
      }

      const { count } = await tx.workOrder.updateMany({
        where: {
          id: before.id,
          status: 'QUOTED',
          quoteTotal: expectedQuoteTotal,
          ...NOT_LANDLORD_PENDING,
        },
        data: {
          status: 'APPROVED',
          approvedAmount: expectedQuoteTotal,
          approvedAt: now,
          approvedById: ctx.userId,
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'QUOTED',
          toStatus: 'APPROVED',
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.approve_quote',
          entity: 'work_order',
          entityId: before.id,
          before: auditSnapshot(before),
          after: auditSnapshot(after),
        },
        tx,
      );

      return { outcome: 'APPROVED' as const, updated: after };
    });

    if (result.outcome === 'LANDLORD_PENDING') {
      if (result.landlord) {
        const req = result.updated.maintenanceRequest;
        await this.notifications.sendLandlordRepairApproval(
          ctx.orgId,
          { email: result.landlord.email, phone: result.landlord.phone },
          {
            organizationName: result.organizationName,
            propertyName: req.property.name,
            unitNumber: req.unit?.number ?? null,
            jobTitle: req.title,
            workOrderNumber: result.updated.number,
            amount: expectedQuoteTotal,
            mode: 'REQUESTED',
          },
        );
      }
      return { ...(await this.renderStaffView(result.updated)), vendorNotified: false };
    }

    const token = this.openToken(result.updated);
    let vendorNotified = false;
    if (token) {
      const org = await this.orgContact(ctx.orgId);
      const req = result.updated.maintenanceRequest;
      const text =
        `${org.name}: quote ${smsKes(expectedQuoteTotal)} approved for ${result.updated.number} ` +
        `(${req.title} at ${maintenancePlace(req.property.name, req.unit?.number)}). Details: ${this.workOrderUrl(token)}`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, result.updated.vendor.phone, text);
    }

    return { ...(await this.renderStaffView(result.updated)), vendorNotified };
  }

  async requestLandlordApproval(id: string) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);
    const now = new Date();

    const { updated, landlord, organizationName, amount } = await this.db.$transaction(
      async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: before.id },
          select: { status: true, quoteRequired: true, agreedAmount: true },
        });
        if (!live || live.status !== 'DRAFT' || live.quoteRequired || live.agreedAmount === null) {
          throw workOrderStateError();
        }

        const limits = await this.resolveLimits(
          tx,
          ctx.orgId,
          before.maintenanceRequest.property.id,
          live.agreedAmount,
        );
        if (limits.needsApprover && !ctx.permissions.has('work-orders:approve')) {
          throw approverRequiredError();
        }
        if (!limits.needsLandlord) {
          throw AppError.conflict(
            'This work order does not require landlord approval.',
            'WORK_ORDER_STATE',
          );
        }

        const { count } = await tx.workOrder.updateMany({
          where: {
            id: before.id,
            status: 'DRAFT',
            quoteRequired: false,
            agreedAmount: live.agreedAmount,
            ...NOT_LANDLORD_PENDING,
          },
          data: {
            landlordApproval: 'PENDING',
            landlordApprovalAmount: live.agreedAmount,
            landlordRequestedAt: now,
            landlordRequestedById: ctx.userId,
            landlordDecidedAt: null,
            landlordDecisionNote: null,
            landlordDecidedByUserId: null,
            landlordRecordedById: null,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: ctx.orgId,
            workOrderId: before.id,
            actor: 'STAFF',
            userId: ctx.userId,
            fromStatus: 'DRAFT',
            toStatus: 'DRAFT',
            note: 'Sent to the landlord for approval',
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: before.id },
          include: STAFF_INCLUDE,
        });

        await this.audit.record(
          {
            action: 'work_order.landlord_requested',
            entity: 'work_order',
            entityId: before.id,
            before: auditSnapshot(before),
            after: {
              ...auditSnapshot(after),
              landlordApproval: 'PENDING',
              landlordApprovalAmount: live.agreedAmount,
            },
          },
          tx,
        );

        return {
          updated: after,
          landlord: limits.landlord,
          organizationName: limits.organizationName,
          amount: live.agreedAmount,
        };
      },
    );

    if (landlord) {
      const req = updated.maintenanceRequest;
      await this.notifications.sendLandlordRepairApproval(
        ctx.orgId,
        { email: landlord.email, phone: landlord.phone },
        {
          organizationName,
          propertyName: req.property.name,
          unitNumber: req.unit?.number ?? null,
          jobTitle: req.title,
          workOrderNumber: updated.number,
          amount,
          mode: 'REQUESTED',
        },
      );
    }

    return this.renderStaffView(updated);
  }

  async recordLandlordApproval(id: string, dto: RecordLandlordApprovalDto) {
    const ctx = orgContext();
    const note = requireTrimmedText(dto.note, 'note', 'how the landlord answered');
    const before = await this.findForStaff(id);
    const now = new Date();

    const { updated, movedToApproved, amount, landlord, organizationName } =
      await this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: before.id },
          select: {
            status: true,
            quoteTotal: true,
            agreedAmount: true,
            landlordApproval: true,
            landlordApprovalAmount: true,
            landlordRequestedById: true,
          },
        });
        if (
          !live ||
          (live.landlordApproval !== 'PENDING' && live.landlordApproval !== 'DECLINED') ||
          (live.status !== 'QUOTED' && live.status !== 'DRAFT') ||
          live.landlordApprovalAmount === null
        ) {
          throw workOrderStateError();
        }

        const expectedAmount = live.status === 'QUOTED' ? live.quoteTotal : live.agreedAmount;
        if (expectedAmount === null || expectedAmount !== live.landlordApprovalAmount) {
          throw workOrderStateError();
        }

        const shouldApproveWorkOrder = dto.decision === 'APPROVED' && live.status === 'QUOTED';
        const nextStatus: WorkOrderStatus = shouldApproveWorkOrder ? 'APPROVED' : live.status;

        const { count } = await tx.workOrder.updateMany({
          where: {
            id: before.id,
            status: live.status,
            landlordApproval: live.landlordApproval,
            landlordApprovalAmount: expectedAmount,
            ...(live.status === 'QUOTED'
              ? { quoteTotal: expectedAmount }
              : { agreedAmount: expectedAmount }),
          },
          data: {
            landlordApproval: dto.decision,
            landlordDecidedAt: now,
            landlordDecisionNote: note,
            landlordDecidedByUserId: null,
            landlordRecordedById: ctx.userId,
            ...(shouldApproveWorkOrder
              ? {
                  status: 'APPROVED',
                  approvedAmount: expectedAmount,
                  approvedAt: now,
                  approvedById: live.landlordRequestedById ?? ctx.userId,
                }
              : {}),
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: ctx.orgId,
            workOrderId: before.id,
            // The landlord's answer, recorded by staff (userId): LANDLORD keeps it off the vendor's link.
            actor: 'LANDLORD',
            userId: ctx.userId,
            fromStatus: live.status,
            toStatus: nextStatus,
            note,
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: before.id },
          include: STAFF_INCLUDE,
        });

        await this.audit.record(
          {
            action:
              dto.decision === 'APPROVED'
                ? 'work_order.landlord_approve'
                : 'work_order.landlord_decline',
            entity: 'work_order',
            entityId: before.id,
            before: {
              ...auditSnapshot(before),
              landlordApproval: live.landlordApproval,
            },
            after: {
              ...auditSnapshot(after),
              landlordApproval: dto.decision,
              landlordRecordedById: ctx.userId,
              note,
            },
          },
          tx,
        );

        const [org, prop] = await Promise.all([
          tx.organization.findUniqueOrThrow({
            where: { id: ctx.orgId },
            select: { name: true },
          }),
          tx.property.findUnique({
            where: { id: before.maintenanceRequest.property.id },
            select: { landlord: { select: { id: true, name: true, phone: true, email: true } } },
          }),
        ]);

        return {
          updated: after,
          movedToApproved: shouldApproveWorkOrder,
          amount: expectedAmount,
          landlord: prop?.landlord ?? null,
          organizationName: org.name,
        };
      });

    if (landlord) {
      const req = updated.maintenanceRequest;
      await this.notifications.sendLandlordRepairApproval(
        ctx.orgId,
        { email: landlord.email, phone: landlord.phone },
        {
          organizationName,
          propertyName: req.property.name,
          unitNumber: req.unit?.number ?? null,
          jobTitle: req.title,
          workOrderNumber: updated.number,
          amount,
          mode: dto.decision === 'APPROVED' ? 'RECORDED_APPROVED' : 'RECORDED_DECLINED',
          note,
        },
      );
    }

    let vendorNotified = false;
    if (movedToApproved) {
      const token = this.openToken(updated);
      if (token) {
        const org = await this.orgContact(ctx.orgId);
        const req = updated.maintenanceRequest;
        const text =
          `${org.name}: quote ${smsKes(amount)} approved for ${updated.number} ` +
          `(${req.title} at ${maintenancePlace(req.property.name, req.unit?.number)}). Details: ${this.workOrderUrl(token)}`;
        vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, updated.vendor.phone, text);
      }
    }

    return { ...(await this.renderStaffView(updated)), vendorNotified };
  }

  // ── Owner portal operations (/api/v1/owner/landlords/:landlordId/work-orders*) ──

  async listForOwner(status?: 'PENDING' | 'DECIDED') {
    const ctx = orgContext();
    const [org, rows] = await Promise.all([
      this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { name: true },
      }),
      this.db.workOrder.findMany({
        where: {
          maintenanceRequest: { property: propertyScope() },
          landlordApproval:
            status === 'DECIDED'
              ? { in: ['APPROVED', 'DECLINED'] }
              : status === 'PENDING'
                ? 'PENDING'
                : { not: null },
        },
        select: OWNER_WORK_ORDER_SELECT,
        orderBy:
          status === 'DECIDED'
            ? [{ landlordDecidedAt: 'desc' }, { id: 'desc' }]
            : [{ landlordRequestedAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return rows.map((r) => this.toOwnerView(r, org.name));
  }

  async ownerApprove(id: string, dto: WorkOrderOptionalNoteDto) {
    const ctx = orgContext();
    const note = optionalText(dto.note ?? undefined) ?? null;
    const now = new Date();

    const scoped = await this.db.workOrder.findFirst({
      where: { id, maintenanceRequest: { property: propertyScope() } },
      select: { id: true },
    });
    if (!scoped) throw AppError.notFound('Work order');

    const { updated, agencyName, movedToApproved, amount, vendorPhone, tokenEnc } =
      await this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: scoped.id },
          select: {
            id: true,
            orgId: true,
            number: true,
            maintenanceRequestId: true,
            vendorId: true,
            status: true,
            quoteRequired: true,
            agreedAmount: true,
            quoteTotal: true,
            approvedAmount: true,
            landlordApproval: true,
            landlordApprovalAmount: true,
            landlordRequestedById: true,
            tokenEnc: true,
            vendor: { select: { phone: true } },
          },
        });
        if (
          !live ||
          live.landlordApproval !== 'PENDING' ||
          (live.status !== 'QUOTED' && live.status !== 'DRAFT') ||
          live.landlordApprovalAmount === null
        ) {
          throw workOrderStateError();
        }

        const expectedAmount = live.status === 'QUOTED' ? live.quoteTotal : live.agreedAmount;
        if (expectedAmount === null || expectedAmount !== live.landlordApprovalAmount) {
          throw workOrderStateError();
        }

        const shouldApproveWorkOrder = live.status === 'QUOTED';
        const nextStatus: WorkOrderStatus = shouldApproveWorkOrder ? 'APPROVED' : live.status;

        const { count } = await tx.workOrder.updateMany({
          where: {
            id: live.id,
            status: live.status,
            landlordApproval: 'PENDING',
            landlordApprovalAmount: expectedAmount,
            ...(live.status === 'QUOTED'
              ? { quoteTotal: expectedAmount }
              : { agreedAmount: expectedAmount }),
          },
          data: {
            landlordApproval: 'APPROVED',
            landlordDecidedAt: now,
            landlordDecisionNote: note,
            landlordDecidedByUserId: ctx.userId,
            landlordRecordedById: null,
            ...(shouldApproveWorkOrder
              ? {
                  status: 'APPROVED',
                  approvedAmount: expectedAmount,
                  approvedAt: now,
                  approvedById: live.landlordRequestedById,
                }
              : {}),
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: ctx.orgId,
            workOrderId: live.id,
            actor: 'LANDLORD',
            userId: ctx.userId,
            fromStatus: live.status,
            toStatus: nextStatus,
            note,
          },
        });

        const [org, after] = await Promise.all([
          tx.organization.findUniqueOrThrow({
            where: { id: ctx.orgId },
            select: { name: true },
          }),
          tx.workOrder.findUniqueOrThrow({
            where: { id: live.id },
            select: OWNER_WORK_ORDER_SELECT,
          }),
        ]);

        await this.audit.record(
          {
            action: 'work_order.landlord_approve',
            entity: 'work_order',
            entityId: live.id,
            before: { ...auditSnapshot(live), landlordApproval: 'PENDING' },
            after: {
              ...auditSnapshot({
                ...live,
                status: nextStatus,
                approvedAmount: shouldApproveWorkOrder ? expectedAmount : live.approvedAmount,
              }),
              landlordApproval: 'APPROVED',
              note,
            },
          },
          tx,
        );

        return {
          updated: after,
          agencyName: org.name,
          movedToApproved: shouldApproveWorkOrder,
          amount: expectedAmount,
          vendorPhone: live.vendor.phone,
          tokenEnc: live.tokenEnc,
        };
      });

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(ctx.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Landlord approved ${updated.number}`,
      body: `The landlord approved ${req.title} (${maintenancePlaceLabel(req.property.name, req.unit?.number)}) for ${smsKes(amount)}.`,
      actionUrl: `/app/maintenance?q=${encodeURIComponent(req.number)}`,
    });

    if (movedToApproved) {
      const token = this.openToken({ orgId: ctx.orgId, tokenEnc });
      if (token) {
        const org = await this.orgContact(ctx.orgId);
        const text =
          `${org.name}: quote ${smsKes(amount)} approved for ${updated.number} ` +
          `(${req.title} at ${maintenancePlace(req.property.name, req.unit?.number)}). Details: ${this.workOrderUrl(token)}`;
        await this.sendVendorSmsSafely(ctx.orgId, vendorPhone, text);
      }
    }

    return this.toOwnerView(updated, agencyName);
  }

  async ownerDecline(id: string, dto: WorkOrderNoteRequiredDto) {
    const ctx = orgContext();
    const note = requireTrimmedText(dto.note, 'note', 'a reason for declining');
    const now = new Date();

    const scoped = await this.db.workOrder.findFirst({
      where: { id, maintenanceRequest: { property: propertyScope() } },
      select: { id: true },
    });
    if (!scoped) throw AppError.notFound('Work order');

    const { updated, agencyName, amount } = await this.db.$transaction(async (tx) => {
      const live = await tx.workOrder.findUnique({
        where: { id: scoped.id },
        select: {
          id: true,
          orgId: true,
          number: true,
          maintenanceRequestId: true,
          vendorId: true,
          status: true,
          quoteRequired: true,
          agreedAmount: true,
          quoteTotal: true,
          approvedAmount: true,
          landlordApproval: true,
          landlordApprovalAmount: true,
        },
      });
      if (
        !live ||
        live.landlordApproval !== 'PENDING' ||
        (live.status !== 'QUOTED' && live.status !== 'DRAFT') ||
        live.landlordApprovalAmount === null
      ) {
        throw workOrderStateError();
      }

      const expectedAmount = live.status === 'QUOTED' ? live.quoteTotal : live.agreedAmount;
      if (expectedAmount === null || expectedAmount !== live.landlordApprovalAmount) {
        throw workOrderStateError();
      }

      const { count } = await tx.workOrder.updateMany({
        where: {
          id: live.id,
          status: live.status,
          landlordApproval: 'PENDING',
          landlordApprovalAmount: expectedAmount,
          ...(live.status === 'QUOTED'
            ? { quoteTotal: expectedAmount }
            : { agreedAmount: expectedAmount }),
        },
        data: {
          landlordApproval: 'DECLINED',
          landlordDecidedAt: now,
          landlordDecisionNote: note,
          landlordDecidedByUserId: ctx.userId,
          landlordRecordedById: null,
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: live.id,
          actor: 'LANDLORD',
          userId: ctx.userId,
          fromStatus: live.status,
          toStatus: live.status,
          note,
        },
      });

      const [org, after] = await Promise.all([
        tx.organization.findUniqueOrThrow({
          where: { id: ctx.orgId },
          select: { name: true },
        }),
        tx.workOrder.findUniqueOrThrow({
          where: { id: live.id },
          select: OWNER_WORK_ORDER_SELECT,
        }),
      ]);

      await this.audit.record(
        {
          action: 'work_order.landlord_decline',
          entity: 'work_order',
          entityId: live.id,
          before: { ...auditSnapshot(live), landlordApproval: 'PENDING' },
          after: { ...auditSnapshot(live), landlordApproval: 'DECLINED', note },
        },
        tx,
      );

      return { updated: after, agencyName: org.name, amount: expectedAmount };
    });

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(ctx.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Landlord declined ${updated.number}`,
      body: `The landlord declined ${req.title} (${maintenancePlaceLabel(req.property.name, req.unit?.number)}, ${smsKes(amount)}): ${note}`,
      actionUrl: `/app/maintenance?q=${encodeURIComponent(req.number)}`,
    });

    return this.toOwnerView(updated, agencyName);
  }

  async rejectQuote(id: string, dto: WorkOrderNoteRequiredDto) {
    const ctx = orgContext();
    const note = requireTrimmedText(dto.note, 'note', 'a note');
    const before = await this.findForStaff(id);

    const { updated, rejectedTotal } = await this.db.$transaction(async (tx) => {
      const current = await tx.workOrder.findUnique({
        where: { id: before.id },
        select: { quoteTotal: true },
      });
      const prevTotal = current?.quoteTotal ?? before.quoteTotal ?? 0n;

      const { count } = await tx.workOrder.updateMany({
        where: {
          id: before.id,
          status: 'QUOTED',
          ...(current?.quoteTotal !== undefined ? { quoteTotal: current.quoteTotal } : {}),
        },
        data: {
          status: 'SENT',
          quoteTotal: null,
          quoteNote: null,
          quotedAt: null,
          quotePhotoUploadIds: [],
          ...CLEAR_LANDLORD_APPROVAL,
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderQuoteLine.deleteMany({
        where: { workOrderId: before.id },
      });

      const updateNote = `Rejected quote (${smsKes(prevTotal)}): ${note}`;
      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'QUOTED',
          toStatus: 'SENT',
          note: updateNote,
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.reject_quote',
          entity: 'work_order',
          entityId: before.id,
          before: { ...auditSnapshot(before), quoteTotal: prevTotal },
          after: { ...auditSnapshot(after), rejectedQuoteTotal: prevTotal, note },
        },
        tx,
      );

      return { updated: after, rejectedTotal: prevTotal };
    });

    const token = this.openToken(updated);
    let vendorNotified = false;
    if (token) {
      const org = await this.orgContact(ctx.orgId);
      const req = updated.maintenanceRequest;
      const text =
        `${org.name}: quote ${smsKes(rejectedTotal)} for ${updated.number} (${req.title}) not approved — ` +
        `${clipForSms(note, 60)}. Quote again: ${this.workOrderUrl(token)}`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, updated.vendor.phone, text);
    }

    return { ...(await this.renderStaffView(updated)), vendorNotified };
  }

  async verify(id: string, dto: VerifyWorkOrderDto) {
    const ctx = orgContext();
    const before = await this.findForStaff(id);
    const note = optionalText(dto.note ?? undefined) ?? null;
    const now = new Date();
    const req = before.maintenanceRequest;

    const maxApproved = before.approvedAmount ?? before.agreedAmount ?? 0n;
    const billAmount = dto.billAmount !== undefined ? BigInt(dto.billAmount) : maxApproved;
    if (billAmount > maxApproved) {
      throw AppError.fieldInvalid('billAmount', 'More than the approved amount');
    }

    const payer: WorkOrderPayer = dto.payer ?? 'OWNER';
    let resolvedFundId: string | null = null;
    let tenantAmount: bigint | null = null;
    let withholdingRateBps: number | null = null;
    let withholdingAmount = 0n;
    let withholdingExemptReason: string | null = null;
    const incurredOn = todayInNairobi(before.doneAt ?? now);

    if (billAmount > 0n) {
      if (!ctx.permissions.has('expenses:create')) throw AppError.forbidden();
      if (payer === 'TENANT' && !ctx.permissions.has('invoices:create')) throw AppError.forbidden();

      const orgRow = await this.db.organization.findUniqueOrThrow({
        where: { id: ctx.orgId },
        select: { settings: true },
      });
      const whtSetting = readWithholdingTax(orgRow.settings);
      if (whtSetting.enabled) {
        if (dto.withholdingExempt) {
          const reason = dto.withholdingExemptReason?.trim() ?? '';
          if (!reason) {
            throw AppError.fieldInvalid(
              'withholdingExemptReason',
              'Enter a reason for exempting this bill from withholding tax',
            );
          }
          withholdingExemptReason = reason;
        } else {
          withholdingRateBps = whtSetting.rateBps;
          withholdingAmount = withholdingFor(billAmount, whtSetting.rateBps);
        }
        if (billAmount - withholdingAmount < 1n) {
          throw AppError.fieldInvalid(
            'billAmount',
            'Net amount after withholding must be at least KES 0.01',
          );
        }
      }

      if (payer === 'FUND') {
        if (!dto.fundId) throw AppError.fieldInvalid('fundId', 'Choose a fund');
        resolvedFundId =
          (await this.expenses.checkFundProperty(req.property.id, dto.fundId)) ?? null;
      } else if (payer === 'TENANT') {
        if (!req.tenancyId) {
          throw AppError.fieldInvalid('payer', 'This job has no tenancy to charge');
        }
        tenantAmount =
          dto.tenantAmount !== undefined && dto.tenantAmount !== null
            ? BigInt(dto.tenantAmount)
            : billAmount;
        if (tenantAmount < 1n || tenantAmount > billAmount) {
          throw AppError.fieldInvalid(
            'tenantAmount',
            'Tenant amount must be between KES 0.01 and the bill amount',
          );
        }
      }

      await this.expenses.validateCreate({
        propertyId: req.property.id,
        unitId: req.unit?.id ?? null,
        fundId: payer === 'FUND' ? resolvedFundId : null,
        incurredOn,
      });
    }

    const updated = await this.db.$transaction(async (tx) => {
      if (billAmount > 0n) {
        await lockMaintenanceRequestRow(tx, before.maintenanceRequestId);
        const liveReq = await tx.maintenanceRequest.findUniqueOrThrow({
          where: { id: before.maintenanceRequestId },
          select: { expenseId: true, expense: { select: { voidedAt: true } } },
        });
        if (liveReq.expense && !liveReq.expense.voidedAt) {
          throw AppError.conflict(
            'An expense has already been recorded for this maintenance request',
            'ALREADY_CONVERTED',
          );
        }
      }

      const vendorRating = dto.vendorRating ?? null;
      const vendorRatingNote =
        vendorRating !== null ? (optionalText(dto.vendorRatingNote ?? undefined) ?? null) : null;

      const { count } = await tx.workOrder.updateMany({
        where: { id: before.id, status: 'DONE' },
        data: {
          status: 'VERIFIED',
          verifiedAt: now,
          verifiedById: ctx.userId,
          ...(vendorRating !== null ? { vendorRating, vendorRatingNote } : {}),
        },
      });
      if (!count) throw workOrderStateError();

      if (billAmount > 0n) {
        const expense = await this.expenses.createInTx(tx, {
          orgId: ctx.orgId,
          propertyId: req.property.id,
          unitId: req.unit?.id ?? null,
          fundId: payer === 'FUND' ? resolvedFundId : null,
          category: 'REPAIRS',
          name: `${before.number} — ${req.title}`.slice(0, 200),
          payee: before.vendor.name,
          reference: before.number,
          amount: billAmount,
          incurredOn,
          createdById: ctx.userId,
        });

        let tenantInvoiceId: string | null = null;
        if (payer === 'TENANT') {
          const tenancy = await tx.tenancy.findUnique({
            where: { id: req.tenancyId! },
            select: {
              id: true,
              tenantId: true,
              unitId: true,
              unit: { select: { propertyId: true } },
            },
          });
          if (!tenancy || tenancy.unit.propertyId !== req.property.id) {
            throw AppError.conflict(
              'Tenancy does not belong to this maintenance request’s property',
              'TENANCY_MISMATCH',
            );
          }
          const today = todayInNairobi(now);
          tenantInvoiceId = await this.issuer.issue(tx, {
            orgId: ctx.orgId,
            tenancy,
            kind: 'ADHOC',
            period: periodOf(today),
            issueDate: parseDateOnly(today),
            lines: [
              {
                kind: 'CHARGE',
                description: `Repair: ${req.title} (${before.number})`.slice(0, 200),
                quantity: '1.000',
                unitAmount: tenantAmount!,
                amount: tenantAmount!,
              },
            ],
            createdById: ctx.userId,
          });
        }

        const year = todayInNairobi(now).slice(0, 4);
        const billNumber = await nextCode(tx, ctx.orgId, `vendor_bill:${year}`, `VB-${year}-`, 6);
        const bill = await tx.vendorBill.create({
          data: {
            orgId: ctx.orgId,
            number: billNumber,
            workOrderId: before.id,
            vendorId: before.vendorId,
            propertyId: req.property.id,
            amount: billAmount,
            withholdingRateBps,
            withholdingAmount,
            withholdingExemptReason,
            payer,
            expenseId: expense.id,
            fundId: payer === 'FUND' ? resolvedFundId : null,
            tenantInvoiceId,
            tenantAmount: payer === 'TENANT' ? tenantAmount : null,
            status: 'UNPAID',
            createdById: ctx.userId,
          },
        });

        await this.audit.record(
          {
            action: 'vendor_bill.create',
            entity: 'vendor_bill',
            entityId: bill.id,
            after: {
              number: bill.number,
              workOrderId: bill.workOrderId,
              vendorId: bill.vendorId,
              propertyId: bill.propertyId,
              amount: bill.amount,
              withholdingRateBps: bill.withholdingRateBps,
              withholdingAmount: bill.withholdingAmount,
              withholdingExemptReason: bill.withholdingExemptReason,
              payer: bill.payer,
              expenseId: bill.expenseId,
              fundId: bill.fundId,
              tenantInvoiceId: bill.tenantInvoiceId,
              tenantAmount: bill.tenantAmount,
            },
          },
          tx,
        );
      }

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'DONE',
          toStatus: 'VERIFIED',
          note,
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.verify',
          entity: 'work_order',
          entityId: before.id,
          before: auditSnapshot(before),
          after: auditSnapshot(after),
        },
        tx,
      );

      return after;
    });

    return this.renderStaffView(updated);
  }

  /** Sets or updates the staff rating of the vendor on a VERIFIED or PAID work order. */
  async rateVendor(id: string, dto: RateWorkOrderDto) {
    const before = await this.findForStaff(id);
    if (before.status !== 'VERIFIED' && before.status !== 'PAID') {
      throw workOrderStateError();
    }
    const note = optionalText(dto.note ?? undefined) ?? null;

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.workOrder.updateMany({
        where: { id: before.id, status: { in: ['VERIFIED', 'PAID'] } },
        data: { vendorRating: dto.stars, vendorRatingNote: note },
      });
      if (!count) throw workOrderStateError();

      await this.audit.record(
        {
          action: 'work_order.rate_vendor',
          entity: 'work_order',
          entityId: before.id,
          before: {
            number: before.number,
            vendorRating: before.vendorRating,
            vendorRatingNote: before.vendorRatingNote,
          },
          after: {
            number: before.number,
            vendorRating: dto.stars,
            vendorRatingNote: note,
          },
        },
        tx,
      );

      return tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });
    });

    return this.renderStaffView(updated);
  }

  async sendBack(id: string, dto: WorkOrderNoteRequiredDto) {
    const ctx = orgContext();
    const note = requireTrimmedText(dto.note, 'note', 'a note');
    const before = await this.findForStaff(id);

    const updated = await this.db.$transaction(async (tx) => {
      const { count } = await tx.workOrder.updateMany({
        where: { id: before.id, status: 'DONE' },
        data: {
          status: 'IN_PROGRESS',
          doneAt: null,
          doneNote: null,
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: 'DONE',
          toStatus: 'IN_PROGRESS',
          note,
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.send_back',
          entity: 'work_order',
          entityId: before.id,
          before: auditSnapshot(before),
          after: { ...auditSnapshot(after), note },
        },
        tx,
      );

      return after;
    });

    const token = this.openToken(updated);
    let vendorNotified = false;
    if (token) {
      const org = await this.orgContact(ctx.orgId);
      const req = updated.maintenanceRequest;
      const text =
        `${org.name}: ${updated.number} (${req.title} at ${maintenancePlace(req.property.name, req.unit?.number)}) sent back — ` +
        `${clipForSms(note, 60)}. Details: ${this.workOrderUrl(token)}`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, updated.vendor.phone, text);
    }

    return { ...(await this.renderStaffView(updated)), vendorNotified };
  }

  async cancel(id: string, dto: CancelWorkOrderDto) {
    const ctx = orgContext();
    const reason = requireTrimmedText(dto.reason, 'reason', 'a reason');
    const before = await this.findForStaff(id);
    const notify = dto.notify ?? true;
    const now = new Date();

    const { updated, fromStatus, hadBeenSent } = await this.db.$transaction(async (tx) => {
      const live = await tx.workOrder.findUnique({
        where: { id: before.id },
        select: { status: true, sentAt: true, landlordApproval: true },
      });
      if (!live || FINAL_SET.has(live.status)) throw workOrderStateError();

      const { count } = await tx.workOrder.updateMany({
        where: {
          id: before.id,
          status: live.status,
        },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelledById: ctx.userId,
          cancelReason: reason,
          ...(live.landlordApproval === 'PENDING' ? CLEAR_LANDLORD_APPROVAL : {}),
        },
      });
      if (!count) throw workOrderStateError();

      await tx.workOrderUpdate.create({
        data: {
          orgId: ctx.orgId,
          workOrderId: before.id,
          actor: 'STAFF',
          userId: ctx.userId,
          fromStatus: live.status,
          toStatus: 'CANCELLED',
          note: reason,
        },
      });

      const after = await tx.workOrder.findUniqueOrThrow({
        where: { id: before.id },
        include: STAFF_INCLUDE,
      });

      await this.audit.record(
        {
          action: 'work_order.cancel',
          entity: 'work_order',
          entityId: before.id,
          before: { ...auditSnapshot(before), status: live.status },
          after: { ...auditSnapshot(after), cancelReason: reason },
        },
        tx,
      );

      return { updated: after, fromStatus: live.status, hadBeenSent: Boolean(live.sentAt) };
    });

    let vendorNotified = false;
    if (hadBeenSent && fromStatus !== 'DRAFT' && notify) {
      const org = await this.orgContact(ctx.orgId);
      const req = updated.maintenanceRequest;
      const text =
        `${org.name}: work order ${updated.number} (${req.title} at ${maintenancePlace(req.property.name, req.unit?.number)}) ` +
        `cancelled — ${clipForSms(reason, 60)}.`;
      vendorNotified = await this.sendVendorSmsSafely(ctx.orgId, updated.vendor.phone, text);
    }

    return { ...(await this.renderStaffView(updated)), vendorNotified };
  }

  async getLink(id: string) {
    const row = await this.findForStaff(id);
    if (!row.sentAt) {
      throw AppError.conflict('Send the work order first', 'NOT_SENT');
    }
    const token = this.openToken(row) ?? (await this.setToken(row, 'work_order.link_create'));
    return { url: this.workOrderUrl(token) };
  }

  async rotateLink(id: string) {
    const row = await this.findForStaff(id);
    if (!row.sentAt) {
      throw AppError.conflict('Send the work order first', 'NOT_SENT');
    }
    const token = await this.setToken(row, 'work_order.link_rotate');
    return { url: this.workOrderUrl(token) };
  }

  private async setToken(row: { id: string; orgId: string }, action: string): Promise<string> {
    const { token, data } = this.newToken(row.orgId);
    await this.db.$transaction(async (tx) => {
      await tx.workOrder.update({ where: { id: row.id }, data });
      await this.audit.record({ action, entity: 'work_order', entityId: row.id }, tx);
    });
    return token;
  }

  async staffPhotoContent(id: string, uploadId: string) {
    const row = await this.findForStaff(id);
    if (!row.photoUploadIds.includes(uploadId)) {
      throw AppError.notFound('Photo');
    }
    return this.uploads.content(uploadId);
  }

  // ── Public vendor link operations (/api/v1/public/work-orders/:token) ──

  private async findByWorkOrderToken(token: string, use: 'view' | 'photo' | 'write' = 'view') {
    const clean = token?.trim() ?? '';
    const hash = sha256(clean);
    const ip = currentContext()?.ip ?? 'unknown';

    await this.rateLimit.hit(
      { key: `work-order:ip:${ip}`, limit: 300, windowSeconds: 3600 },
      ...(use === 'photo'
        ? [{ key: `work-order:photo:${hash}`, limit: 30, windowSeconds: 3600 }]
        : use === 'write'
          ? [{ key: `work-order:write:${hash}`, limit: 20, windowSeconds: 3600 }]
          : []),
    );

    if (clean.length < 16 || clean.length > 128) throw AppError.notFound('Work order');

    return withoutOrgScope(async () => {
      const row = await this.db.workOrder.findUnique({
        where: { tokenHash: hash },
        include: PUBLIC_INCLUDE,
      });
      if (!row || row.status === 'DRAFT') throw AppError.notFound('Work order');

      if (FINAL_SET.has(row.status)) {
        const finalAt =
          row.status === 'CANCELLED'
            ? (row.cancelledAt ?? row.updatedAt)
            : row.status === 'VERIFIED'
              ? (row.verifiedAt ?? row.updatedAt)
              : row.updatedAt;
        if (finalAt.getTime() < Date.now() - 7 * 24 * 3_600_000) {
          throw AppError.notFound('Work order');
        }
      }

      const org = await this.db.organization.findUniqueOrThrow({
        where: { id: row.orgId },
        select: { name: true, phone: true },
      });

      return { row, org };
    });
  }

  private assertOwnPhotos(row: { photoUploadIds: string[] }, incoming?: string[]): string[] {
    const ids = [...new Set(incoming ?? [])];
    if (ids.some((id) => !row.photoUploadIds.includes(id))) {
      throw invalidUploadError();
    }
    return ids;
  }

  async getPublicWorkOrder(token: string) {
    const { row, org } = await this.findByWorkOrderToken(token, 'view');
    return this.toPublicView(row, org);
  }

  async publicWorkOrderPhotoContent(token: string, uploadId: string) {
    const { row } = await this.findByWorkOrderToken(token, 'view');
    const allowed = [...row.maintenanceRequest.photoUploadIds, ...row.photoUploadIds];
    return this.uploads.vendorJobPhotoContent(row.orgId, uploadId, allowed);
  }

  async uploadPublicWorkOrderPhoto(
    token: string,
    file: { buffer: Buffer; size: number } | undefined,
  ) {
    const { row } = await this.findByWorkOrderToken(token, 'photo');
    if (FINAL_SET.has(row.status)) {
      throw workOrderStateError();
    }
    if (row.photoUploadIds.length >= MAX_WORK_ORDER_PHOTOS) {
      throw AppError.fieldInvalid('file', `At most ${MAX_WORK_ORDER_PHOTOS} photos`);
    }

    const upload = await this.uploads.createForVendor(row.orgId, row.vendorId, file);

    const outcome = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const count = await tx.$executeRaw`
          UPDATE "work_orders"
          SET "photoUploadIds" = array_append("photoUploadIds", ${upload.id}::uuid),
              "updatedAt" = now()
          WHERE "id" = ${row.id}::uuid
            AND "status" NOT IN ('VERIFIED', 'PAID', 'CANCELLED')
            AND cardinality("photoUploadIds") < ${MAX_WORK_ORDER_PHOTOS}`;
        if (count === 0) {
          const fresh = await tx.workOrder.findUnique({
            where: { id: row.id },
            select: { status: true },
          });
          if (!fresh || FINAL_SET.has(fresh.status)) return 'closed' as const;
          return 'capped' as const;
        }
        await tx.upload.update({ where: { id: upload.id }, data: { attachedAt: new Date() } });
        return 'added' as const;
      }),
    );

    if (outcome === 'closed') throw workOrderStateError();
    if (outcome === 'capped') {
      throw AppError.fieldInvalid('file', `At most ${MAX_WORK_ORDER_PHOTOS} photos`);
    }
    return upload;
  }

  async acceptPublic(token: string) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const { count } = await tx.workOrder.updateMany({
          where: { id: row.id, status: 'SENT', quoteRequired: false },
          data: {
            status: 'IN_PROGRESS',
            acceptedAt: now,
            startedAt: now,
            approvedAmount: row.agreedAmount,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: 'SENT',
            toStatus: 'IN_PROGRESS',
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.accept',
            entity: 'work_order',
            entityId: row.id,
            before: auditSnapshot(row),
            after: auditSnapshot(after),
          },
          tx,
        );

        return after;
      }),
    );

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(row.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Vendor accepted ${updated.number}`,
      body: `${updated.vendor.name} accepted ${req.title} (${maintenancePlaceLabel(req.property.name, req.unit?.number)}).`,
      actionUrl: '/maintenance',
    });

    return this.toPublicView(updated, org);
  }

  async declinePublic(token: string, dto: VendorDeclineWorkOrderDto) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const reason = requireTrimmedText(dto.reason, 'reason', 'a reason');
    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: row.id },
          select: { status: true },
        });
        if (!live || (live.status !== 'SENT' && live.status !== 'QUOTED')) {
          throw workOrderStateError();
        }

        const { count } = await tx.workOrder.updateMany({
          where: { id: row.id, status: live.status },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            declinedByVendor: true,
            cancelReason: reason,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: live.status,
            toStatus: 'CANCELLED',
            note: reason,
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.decline',
            entity: 'work_order',
            entityId: row.id,
            before: { ...auditSnapshot(row), status: live.status },
            after: { ...auditSnapshot(after), cancelReason: reason, declinedByVendor: true },
          },
          tx,
        );

        return after;
      }),
    );

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(row.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Vendor declined ${updated.number}`,
      body: `${updated.vendor.name} declined ${req.title} (${maintenancePlaceLabel(req.property.name, req.unit?.number)}): ${reason}`,
      actionUrl: '/maintenance',
    });

    return this.toPublicView(updated, org);
  }

  async quotePublic(token: string, dto: VendorQuoteWorkOrderDto) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const photoIds = this.assertOwnPhotos(row, dto.photoUploadIds);
    const { lines, total } = computeWorkOrderQuote(dto.lines);
    const quoteNote = optionalText(dto.note ?? undefined) ?? null;
    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: row.id },
          select: { status: true, quoteRequired: true, acceptedAt: true, landlordApproval: true },
        });
        if (!live || !live.quoteRequired || (live.status !== 'SENT' && live.status !== 'QUOTED')) {
          throw workOrderStateError();
        }

        const hadLandlordRequest =
          live.landlordApproval === 'PENDING' || live.landlordApproval === 'DECLINED';

        const { count } = await tx.workOrder.updateMany({
          where: {
            id: row.id,
            status: live.status,
            quoteRequired: true,
          },
          data: {
            status: 'QUOTED',
            quoteTotal: total,
            quoteNote,
            quotePhotoUploadIds: photoIds,
            quotedAt: now,
            ...(live.acceptedAt ? {} : { acceptedAt: now }),
            ...CLEAR_LANDLORD_APPROVAL,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderQuoteLine.deleteMany({ where: { workOrderId: row.id } });
        await tx.workOrderQuoteLine.createMany({
          data: lines.map((l) => ({
            orgId: row.orgId,
            workOrderId: row.id,
            position: l.position,
            description: l.description,
            quantity: l.quantity,
            unitAmount: l.unitAmount,
            amount: l.amount,
          })),
        });

        const withdrawnNote = 'Landlord approval request withdrawn because the quote changed.';
        const updateNote = hadLandlordRequest
          ? quoteNote
            ? `${quoteNote} (${withdrawnNote})`
            : withdrawnNote
          : quoteNote;

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: live.status,
            toStatus: 'QUOTED',
            note: updateNote,
            photoUploadIds: photoIds,
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.quote',
            entity: 'work_order',
            entityId: row.id,
            before: { ...auditSnapshot(row), status: live.status },
            after: { ...auditSnapshot(after), lineCount: lines.length },
          },
          tx,
        );

        return after;
      }),
    );

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(row.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Quote received on ${updated.number} (${smsKes(total)})`,
      body: `${updated.vendor.name} sent a quote of ${smsKes(total)} for ${req.title} (${maintenancePlaceLabel(req.property.name, req.unit?.number)}).`,
      actionUrl: '/maintenance',
    });

    return this.toPublicView(updated, org);
  }

  async startPublic(token: string) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const { count } = await tx.workOrder.updateMany({
          where: { id: row.id, status: 'APPROVED' },
          data: {
            status: 'IN_PROGRESS',
            startedAt: now,
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: 'APPROVED',
            toStatus: 'IN_PROGRESS',
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.start',
            entity: 'work_order',
            entityId: row.id,
            before: auditSnapshot(row),
            after: auditSnapshot(after),
          },
          tx,
        );

        return after;
      }),
    );

    return this.toPublicView(updated, org);
  }

  async addPublicUpdate(token: string, dto: VendorUpdateWorkOrderDto) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const photoIds = this.assertOwnPhotos(row, dto.photoUploadIds);
    const note = optionalText(dto.note ?? undefined) ?? null;

    if (!note && photoIds.length === 0) {
      throw AppError.fieldInvalid('note', 'Add a note or at least one photo');
    }

    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: row.id },
          select: { status: true, startedAt: true },
        });
        if (!live || (live.status !== 'APPROVED' && live.status !== 'IN_PROGRESS')) {
          throw workOrderStateError();
        }

        const { count } = await tx.workOrder.updateMany({
          where: { id: row.id, status: live.status },
          data: {
            status: 'IN_PROGRESS',
            ...(live.startedAt ? {} : { startedAt: now }),
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: live.status,
            toStatus: 'IN_PROGRESS',
            note,
            photoUploadIds: photoIds,
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.update',
            entity: 'work_order',
            entityId: row.id,
            before: { ...auditSnapshot(row), status: live.status },
            after: { ...auditSnapshot(after), note, photos: photoIds.length },
          },
          tx,
        );

        return after;
      }),
    );

    return this.toPublicView(updated, org);
  }

  async markDonePublic(token: string, dto: VendorDoneWorkOrderDto) {
    const { row, org } = await this.findByWorkOrderToken(token, 'write');
    const photoIds = this.assertOwnPhotos(row, dto.photoUploadIds);
    const doneNote = optionalText(dto.note ?? undefined) ?? null;
    const now = new Date();

    const updated = await withoutOrgScope(() =>
      this.db.$transaction(async (tx) => {
        const live = await tx.workOrder.findUnique({
          where: { id: row.id },
          select: {
            status: true,
            quoteRequired: true,
            agreedAmount: true,
            approvedAmount: true,
            acceptedAt: true,
            startedAt: true,
          },
        });
        const allowed =
          live &&
          (live.status === 'IN_PROGRESS' ||
            live.status === 'APPROVED' ||
            (live.status === 'SENT' && !live.quoteRequired));
        if (!allowed) throw workOrderStateError();

        const { count } = await tx.workOrder.updateMany({
          where: {
            id: row.id,
            status: live.status,
            ...(live.status === 'SENT' ? { quoteRequired: false } : {}),
          },
          data: {
            status: 'DONE',
            doneAt: now,
            doneNote,
            ...(live.acceptedAt ? {} : { acceptedAt: now }),
            ...(live.startedAt ? {} : { startedAt: now }),
            ...(!live.quoteRequired && live.approvedAmount === null
              ? { approvedAmount: live.agreedAmount }
              : {}),
          },
        });
        if (!count) throw workOrderStateError();

        await tx.workOrderUpdate.create({
          data: {
            orgId: row.orgId,
            workOrderId: row.id,
            actor: 'VENDOR',
            userId: null,
            fromStatus: live.status,
            toStatus: 'DONE',
            note: doneNote,
            photoUploadIds: photoIds,
          },
        });

        const after = await tx.workOrder.findUniqueOrThrow({
          where: { id: row.id },
          include: PUBLIC_INCLUDE,
        });

        await this.audit.record(
          {
            orgId: row.orgId,
            actorId: null,
            action: 'work_order.done',
            entity: 'work_order',
            entityId: row.id,
            before: { ...auditSnapshot(row), status: live.status },
            after: { ...auditSnapshot(after), doneNote, photos: photoIds.length },
          },
          tx,
        );

        return after;
      }),
    );

    const req = updated.maintenanceRequest;
    await this.notifications.notifyOrgStaff(row.orgId, {
      kind: 'MAINTENANCE_UPDATE',
      title: `Vendor marked ${updated.number} done`,
      body: `${updated.vendor.name} marked ${req.title} done (${maintenancePlaceLabel(req.property.name, req.unit?.number)}).`,
      actionUrl: '/maintenance',
    });

    return this.toPublicView(updated, org);
  }

  /**
   * Creates a work order inside a planned-maintenance run's transaction.
   * Caller has already verified that the vendor is active.
   */
  async createForPlannedRunInTx(
    tx: Tx,
    input: {
      orgId: string;
      maintenanceRequestId: string;
      propertyId: string;
      vendorId: string;
      instructions: string | null;
      quoteRequired: boolean;
      agreedAmount: bigint | null;
      autoSend: boolean;
      year: string;
      now: Date;
    },
  ): Promise<{
    id: string;
    number: string;
    status: WorkOrderStatus;
    decision: PlannedAutoSendDecision;
    token: string | null;
  }> {
    let rule: { minAmount: bigint } | null = null;
    let landlordLimit: bigint | null = null;
    if (input.autoSend && !input.quoteRequired) {
      const limits = await this.resolveLimits(
        tx,
        input.orgId,
        input.propertyId,
        input.agreedAmount,
      );
      rule = limits.rule;
      landlordLimit = limits.landlordLimit;
    }

    const decision = decidePlannedAutoSend({
      autoSend: input.autoSend,
      quoteRequired: input.quoteRequired,
      agreedAmount: input.agreedAmount,
      rule,
      landlordLimit,
    });

    const initialStatus: WorkOrderStatus = decision.send ? 'SENT' : 'DRAFT';
    const freshToken = decision.send ? this.newToken(input.orgId) : null;
    const number = await nextCode(
      tx,
      input.orgId,
      `work_order:${input.year}`,
      `WO-${input.year}-`,
      6,
    );

    const wo = await tx.workOrder.create({
      data: {
        orgId: input.orgId,
        maintenanceRequestId: input.maintenanceRequestId,
        vendorId: input.vendorId,
        number,
        status: initialStatus,
        instructions: input.instructions,
        quoteRequired: input.quoteRequired,
        agreedAmount: input.quoteRequired ? null : input.agreedAmount,
        ...(freshToken ? { ...freshToken.data, sentAt: input.now } : {}),
        createdById: null,
      },
    });

    if (decision.send) {
      await tx.maintenanceRequest.updateMany({
        where: { id: input.maintenanceRequestId, status: 'OPEN' },
        data: { status: 'IN_PROGRESS' },
      });
    }

    await tx.workOrderUpdate.create({
      data: {
        orgId: input.orgId,
        workOrderId: wo.id,
        actor: 'STAFF',
        userId: null,
        fromStatus: null,
        toStatus: initialStatus,
      },
    });

    await this.audit.record(
      {
        action: 'work_order.create',
        entity: 'work_order',
        entityId: wo.id,
        after: auditSnapshot(wo),
      },
      tx,
    );

    return {
      id: wo.id,
      number: wo.number,
      status: initialStatus,
      decision,
      token: freshToken?.token ?? null,
    };
  }

  /** Sends the initial work-order SMS after a planned run auto-sends a work order. */
  async sendPlannedWorkOrderSms(
    orgId: string,
    input: {
      number: string;
      title: string;
      priority: string;
      propertyName: string;
      unitNumber: string | null;
      vendorPhone: string;
      token: string;
    },
  ): Promise<boolean> {
    const org = await this.orgContact(orgId);
    const text =
      `${org.name}: work order ${input.number} — ${input.title} (${input.priority.toLowerCase()}) at ` +
      `${maintenancePlace(input.propertyName, input.unitNumber)}. Details: ${this.workOrderUrl(input.token)} ` +
      `Access: call ${org.phone}.`;
    return this.sendVendorSmsSafely(orgId, input.vendorPhone, text);
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { parseDateOnly } from '../../common/dates/date-only.js';
import { AppError } from '../../common/errors/app-error.js';
import { withoutOrgScope } from '../../common/context/request-context.js';
import type { Organization, Prisma } from '../../generated/prisma/client.js';
import { DB, type Db } from '../../prisma/prisma.module.js';
import { AuditService } from '../audit/audit.service.js';
import { authContext, orgContext, requireStepUp } from '../auth/decorators.js';
import { normalizeEmail, normalizePhone } from '../auth/identifiers.js';
import { addDays, todayInNairobi } from '../billing/billing-math.js';
import { readOrgDocumentInstructions } from '../../common/pdf/pdf.js';
import { RolesService } from '../roles/roles.service.js';
import { readReminders } from '../tenant-portal/reminders.js';
import { readLateFees, storeLateFees } from '../billing/late-fees/late-fees.js';
import { readWithholdingTax, storeWithholdingTax } from '../maintenance/vendor-bill-math.js';
import {
  readResponseTargets,
  storeResponseTargets,
  validateResponseHours,
} from '../maintenance/sla.js';
import {
  readGateSettings,
  storeGateSettings,
  validateGateSettings,
} from '../gate/gate-settings.js';
import {
  readLeaseSettings,
  storeLeaseSettings,
  validateLeaseSettings,
} from '../portfolio/tenancies/lease-settings.js';
import { DEFAULT_RULES } from '../stays/rules/terms.js';
import { InvitationsService } from '../users/invitations.service.js';
import type { CreateOrganizationDto, UpdateOrganizationDto } from './organizations.dto.js';
import { SmsAccountsService } from '../notifications/sms/sms-accounts.service.js';

function toOrg(o: Organization, depositRefundSecondApprover: boolean) {
  const docInstructions = readOrgDocumentInstructions(o.settings);
  return {
    id: o.id,
    name: o.name,
    kind: o.kind,
    phone: o.phone,
    email: o.email,
    kraPin: o.kraPin,
    status: o.status,
    billingRef: o.billingRef,
    planId: o.planId,
    onboardedById: o.onboardedById,
    settings: o.settings,
    invoiceDueDays: o.invoiceDueDays,
    noticeDays: o.noticeDays,
    depositRefundSecondApprover,
    staffTwoFactor: o.staffTwoFactor,
    reminders: readReminders(o.settings),
    lateFees: readLateFees(o.settings),
    withholdingTax: readWithholdingTax(o.settings),
    responseTargets: readResponseTargets(o.settings),
    gate: readGateSettings(o.settings),
    leases: readLeaseSettings(o.settings),
    invoiceInstructions: docInstructions.invoiceInstructions,
    receiptInstructions: docInstructions.receiptInstructions,
    createdAt: o.createdAt,
  };
}

function requirePhone(input: string, field: string): string {
  const phone = normalizePhone(input);
  if (!phone) throw AppError.fieldInvalid(field, 'Enter a valid phone number, e.g. 0712 345 678');
  return phone;
}

function requireEmail(input: string, field: string): string {
  const email = normalizeEmail(input);
  if (!email) throw AppError.fieldInvalid(field, 'Enter a valid email address');
  return email;
}

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly invitations: InvitationsService,
    private readonly audit: AuditService,
  ) {}

  async current() {
    const { orgId } = orgContext();
    const [org, depositRule] = await Promise.all([
      this.db.organization.findUniqueOrThrow({ where: { id: orgId } }),
      this.db.approvalRule.findUnique({
        where: { orgId_kind: { orgId, kind: 'DEPOSIT_REFUND' } },
        select: { id: true },
      }),
    ]);
    return this.withLateFeeGaps(toOrg(org, Boolean(depositRule)));
  }

  /**
   * Agencies: how many current agreements don't say who keeps late fees — their properties
   * get none (owner decision 2026-11-04), and the settings page says so.
   */
  private async withLateFeeGaps(org: ReturnType<typeof toOrg>) {
    if (org.kind !== 'AGENCY')
      return { ...org, lateFees: { ...org.lateFees, agreementsMissingRecipient: 0 } };
    const today = parseDateOnly(todayInNairobi());
    const agreementsMissingRecipient = await this.db.managementAgreement.count({
      where: {
        lateFeeRecipient: null,
        startDate: { lte: today },
        OR: [{ endDate: null }, { endDate: { gte: today } }],
      },
    });
    return { ...org, lateFees: { ...org.lateFees, agreementsMissingRecipient } };
  }

  async updateCurrent(dto: UpdateOrganizationDto) {
    const ctx = orgContext();
    const { orgId } = ctx;
    if (
      dto.staffTwoFactor !== undefined ||
      dto.depositRefundSecondApprover !== undefined ||
      dto.withholdingTax !== undefined
    ) {
      const [current, currentRule] = await Promise.all([
        this.db.organization.findUniqueOrThrow({
          where: { id: orgId },
          select: { kind: true, staffTwoFactor: true, settings: true },
        }),
        this.db.approvalRule.findUnique({
          where: { orgId_kind: { orgId, kind: 'DEPOSIT_REFUND' } },
          select: { id: true },
        }),
      ]);
      if (dto.withholdingTax !== undefined && current.kind === 'HOST') {
        throw AppError.forbidden(
          'RENT_ONLY',
          'Withholding tax is only used by landlords and agencies',
        );
      }
      const prevWht = readWithholdingTax(current.settings);
      const whtChanged =
        dto.withholdingTax !== undefined &&
        (prevWht.enabled !== dto.withholdingTax.enabled ||
          prevWht.rateBps !== dto.withholdingTax.rateBps);
      // Changing who needs a second code, a second approver, or withholding tax needs a step-up.
      if (
        (dto.staffTwoFactor !== undefined && current.staffTwoFactor !== dto.staffTwoFactor) ||
        (dto.depositRefundSecondApprover !== undefined &&
          Boolean(currentRule) !== dto.depositRefundSecondApprover) ||
        whtChanged
      ) {
        requireStepUp();
      }
    }
    if (dto.responseTargets) {
      const errs = validateResponseHours(dto.responseTargets.hours);
      if (errs.length > 0) throw AppError.validation(errs);
    }
    let validatedGate: ReturnType<typeof readGateSettings> | undefined;
    if (dto.gate !== undefined) {
      const gateCheck = validateGateSettings(dto.gate);
      if (!gateCheck.ok) throw AppError.validation(gateCheck.errors);
      validatedGate = gateCheck.value;
    }
    let validatedLeases: ReturnType<typeof readLeaseSettings> | undefined;
    if (dto.leases !== undefined) {
      const leaseCheck = validateLeaseSettings(dto.leases);
      if (!leaseCheck.ok) throw AppError.validation(leaseCheck.errors);
      validatedLeases = leaseCheck.value;
    }
    const data: Prisma.OrganizationUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.phone !== undefined ? { phone: requirePhone(dto.phone, 'phone') } : {}),
      ...(dto.email !== undefined ? { email: requireEmail(dto.email, 'email') } : {}),
      ...(dto.kraPin !== undefined ? { kraPin: dto.kraPin ? dto.kraPin.toUpperCase() : null } : {}),
      ...(dto.invoiceDueDays !== undefined ? { invoiceDueDays: dto.invoiceDueDays } : {}),
      ...(dto.noticeDays !== undefined ? { noticeDays: dto.noticeDays } : {}),
      ...(dto.staffTwoFactor !== undefined ? { staffTwoFactor: dto.staffTwoFactor } : {}),
    };
    return this.db
      .$transaction(async (tx) => {
        const [before, beforeRule] = await Promise.all([
          tx.organization.findUniqueOrThrow({ where: { id: orgId } }),
          tx.approvalRule.findUnique({
            where: { orgId_kind: { orgId, kind: 'DEPOSIT_REFUND' } },
          }),
        ]);
        if (validatedLeases && before.kind === 'HOST') {
          throw AppError.conflict("Short-stay hosts don't have tenancies", 'HOST_ORG_NO_TENANCIES');
        }
        const prevSettings = (before.settings as Prisma.JsonObject | null) ?? {};
        const prevDocInstructions = readOrgDocumentInstructions(before.settings);
        let nextSettings: Prisma.JsonObject | undefined;
        if (
          dto.reminders ||
          dto.lateFees ||
          dto.withholdingTax ||
          dto.responseTargets ||
          validatedGate ||
          validatedLeases ||
          dto.invoiceInstructions !== undefined ||
          dto.receiptInstructions !== undefined
        ) {
          nextSettings = { ...prevSettings };
          if (dto.reminders) {
            const overdueDays = [...new Set(dto.reminders.overdueDays)].sort((a, b) => a - b);
            nextSettings.reminders = {
              enabled: dto.reminders.enabled,
              daysBefore: dto.reminders.daysBefore,
              overdueDays,
            };
          }
          if (dto.lateFees) {
            nextSettings.lateFees = storeLateFees({
              enabled: dto.lateFees.enabled,
              mode: dto.lateFees.mode,
              amount: BigInt(dto.lateFees.amount),
              percentBps: dto.lateFees.percentBps,
              graceDays: dto.lateFees.graceDays,
            });
          }
          if (dto.withholdingTax) {
            nextSettings.withholdingTax = storeWithholdingTax(dto.withholdingTax);
          }
          if (dto.responseTargets) {
            nextSettings.responseTargets = storeResponseTargets({
              hours: dto.responseTargets.hours,
              showToTenants: dto.responseTargets.showToTenants,
            });
          }
          if (validatedGate) {
            nextSettings.gate = storeGateSettings(validatedGate);
          }
          if (validatedLeases) {
            nextSettings.leases = storeLeaseSettings(validatedLeases);
          }
          if (dto.invoiceInstructions !== undefined || dto.receiptInstructions !== undefined) {
            nextSettings.documentInstructions = {
              invoiceInstructions:
                dto.invoiceInstructions !== undefined
                  ? dto.invoiceInstructions?.trim() || null
                  : prevDocInstructions.invoiceInstructions,
              receiptInstructions:
                dto.receiptInstructions !== undefined
                  ? dto.receiptInstructions?.trim() || null
                  : prevDocInstructions.receiptInstructions,
            };
          }
          data.settings = nextSettings;
        }
        const after = await tx.organization.update({ where: { id: orgId }, data });
        let afterRuleExists = Boolean(beforeRule);
        if (dto.depositRefundSecondApprover === true && !beforeRule) {
          const created = await tx.approvalRule.create({
            data: { orgId, kind: 'DEPOSIT_REFUND', minAmount: 0n, updatedById: ctx.userId },
          });
          await this.audit.record(
            {
              action: 'approval_rule.set',
              entity: 'approval_rule',
              entityId: created.id,
              before: null,
              after: { kind: 'DEPOSIT_REFUND', minAmount: 0n },
            },
            tx,
          );
          afterRuleExists = true;
        } else if (dto.depositRefundSecondApprover === false && beforeRule) {
          await tx.approvalRule.delete({ where: { id: beforeRule.id } });
          await this.audit.record(
            {
              action: 'approval_rule.remove',
              entity: 'approval_rule',
              entityId: beforeRule.id,
              before: { kind: 'DEPOSIT_REFUND', minAmount: beforeRule.minAmount },
              after: null,
            },
            tx,
          );
          afterRuleExists = false;
        }
        await this.audit.record(
          {
            action: 'organization.update',
            entity: 'organization',
            entityId: orgId,
            before: toOrg(before, Boolean(beforeRule)),
            after: toOrg(after, afterRuleExists),
          },
          tx,
        );
        return toOrg(after, afterRuleExists);
      })
      .then((org) => this.withLateFeeGaps(org));
  }

  // ── Platform admin ──

  /** Creates an organisation with its system roles and invites its owner (design: KodiHQ onboards customers). */
  async create(dto: CreateOrganizationDto) {
    const ctx = authContext();
    const phone = requirePhone(dto.phone, 'phone');
    const email = requireEmail(dto.email, 'email');
    const ownerEmail = dto.owner.email ? requireEmail(dto.owner.email, 'owner.email') : null;
    const ownerPhone = dto.owner.phone ? requirePhone(dto.owner.phone, 'owner.phone') : null;

    // Platform work spans organisations: org scoping off, everything filtered explicitly.
    return withoutOrgScope(async () => {
      await this.checkOwnerContacts(ownerEmail, ownerPhone);
      const { org, membershipId, token } = await this.db.$transaction(async (tx) => {
        // KodiHQ billing (phase 8): account number, default plan and its free trial.
        const [{ n }] = await tx.$queryRaw<
          { n: bigint }[]
        >`SELECT nextval('"billing_ref_seq"') AS n`;
        const settings = await tx.platformSettings.findUnique({ where: { id: 1 } });
        let plan = null;
        if (dto.planId) {
          plan = await tx.plan.findFirst({ where: { id: dto.planId, active: true } });
          if (!plan) throw AppError.fieldInvalid('planId', 'Choose an active plan');
        } else {
          plan =
            (settings?.defaultPlanId
              ? await tx.plan.findFirst({ where: { id: settings.defaultPlanId, active: true } })
              : null) ?? (await tx.plan.findFirst({ where: { isDefault: true, active: true } }));
        }
        const onboardedById =
          ctx.platformRole === 'SALESPERSON' ? ctx.userId : (dto.onboardedById ?? null);
        if (onboardedById && onboardedById !== ctx.userId) {
          const op = await tx.user.findUnique({ where: { id: onboardedById } });
          if (!op || (!op.isPlatformAdmin && !op.platformRole)) {
            throw AppError.fieldInvalid('onboardedById', 'Choose a valid platform operator');
          }
        }
        const trialEndsAt = plan ? addDays(parseDateOnly(todayInNairobi()), plan.trialDays) : null;
        const org = await tx.organization.create({
          data: {
            name: dto.name.trim(),
            kind: dto.kind,
            phone,
            email,
            kraPin: dto.kraPin?.toUpperCase() ?? null,
            billingRef: `H${String(n).padStart(5, '0')}`,
            planId: plan?.id ?? null,
            trialEndsAt,
            onboardedById,
          },
        });
        const roles = await RolesService.seedSystemRoles(tx, org.id, org.kind);
        await SmsAccountsService.openAccount(tx, org.id);
        if (org.kind === 'HOST') {
          await tx.hostSite.create({
            data: {
              orgId: org.id,
              businessName: org.name,
              rules: DEFAULT_RULES as unknown as Prisma.InputJsonValue,
              slug: null,
              published: false,
            },
          });
        }
        const invite = await this.invitations.createInTx(tx, {
          orgId: org.id,
          roleId: roles.OWNER,
          propertyIds: [],
          invitee: {
            firstName: dto.owner.firstName.trim(),
            lastName: dto.owner.lastName.trim(),
            email: ownerEmail,
            phone: ownerPhone,
          },
          invitedById: ctx.userId,
        });
        await this.audit.record(
          {
            action: 'organization.create',
            entity: 'organization',
            entityId: org.id,
            orgId: org.id,
            after: toOrg(org, false),
          },
          tx,
        );
        return { org, membershipId: invite.membershipId, token: invite.token };
      });
      const invitationDelivered = await this.invitations.deliver(membershipId, token);
      return { ...toOrg(org, false), invitationDelivered };
    });
  }

  /**
   * The owner's email and phone pick an existing account when one has them, so a wrong detail
   * would hand the new organisation to someone else. Refuse when either belongs to a KodiHQ
   * staff account, or to an account whose other contact detail is different from the one given.
   */
  private async checkOwnerContacts(email: string | null, phone: string | null) {
    const [byEmail, byPhone] = await Promise.all([
      email ? this.db.user.findUnique({ where: { email } }) : null,
      phone ? this.db.user.findUnique({ where: { phone } }) : null,
    ]);
    const isStaff = (u: { isPlatformAdmin: boolean; platformRole: string | null }) =>
      u.isPlatformAdmin || u.platformRole !== null;
    const errors: { field: string; message: string }[] = [];
    if (byEmail && isStaff(byEmail)) {
      errors.push({
        field: 'owner.email',
        message: 'This email belongs to a KodiHQ staff account. Use the owner’s own email.',
      });
    } else if (byEmail && phone && byEmail.phone && byEmail.phone !== phone) {
      errors.push({
        field: 'owner.email',
        message: 'This email is already on an account with a different phone number.',
      });
    }
    if (byPhone && isStaff(byPhone)) {
      errors.push({
        field: 'owner.phone',
        message: 'This phone number belongs to a KodiHQ staff account. Use the owner’s own number.',
      });
    } else if (byPhone && email && byPhone.email && byPhone.email !== email) {
      errors.push({
        field: 'owner.phone',
        message: 'This phone number is already on an account with a different email.',
      });
    }
    if (errors.length) throw AppError.validation(errors);
  }
}

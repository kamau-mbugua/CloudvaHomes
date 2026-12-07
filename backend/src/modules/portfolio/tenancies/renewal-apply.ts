import { formatDateOnly } from '../../../common/dates/date-only.js';
import type { RenewalOfferStatus } from '../../../generated/prisma/client.js';
import { AppError } from '../../../common/errors/app-error.js';
import { violatesUnique } from '../../../prisma/errors.js';
import type { Tx } from '../../../prisma/prisma.module.js';
import type { AuditService } from '../../audit/audit.service.js';
import { periodOf, todayInNairobi } from '../../billing/billing-math.js';
import { earliestChangePeriod, shortPeriodLabel, validateRentChange } from './rent-changes.js';

export interface RenewalOfferForApply {
  id: string;
  orgId: string;
  tenancyId: string;
  status: RenewalOfferStatus;
  currentLeaseEndDate: Date;
  newLeaseEndDate: Date;
  newRent: bigint | null;
  effectivePeriod: string | null;
  leaseTemplateId: string | null;
  sentById: string;
}

/**
 * Applies an accepted/counter-signed renewal offer's terms inside the finalising transaction.
 * Re-checks Decision 2 against live database state; any failure throws 409 and rolls back.
 */
export async function applyRenewal(
  tx: Tx,
  offer: RenewalOfferForApply,
  audit: AuditService,
  now = new Date(),
): Promise<void> {
  // Claim the offer in the status the caller read it with: a withdraw that committed since
  // (counter-sign reads SIGNING outside the row lock) must stop the renewal, not be overwritten.
  const claimed = await tx.renewalOffer.updateMany({
    where: { id: offer.id, status: offer.status, appliedAt: null },
    data: {
      appliedAt: now,
      ...(offer.status === 'SIGNING' ? { status: 'ACCEPTED' as const } : {}),
    },
  });
  if (claimed.count === 0) {
    throw AppError.conflict('This renewal offer is no longer open.', 'RENEWAL_OFFER_CLOSED');
  }

  const tenancy = await tx.tenancy.findUnique({
    where: { id: offer.tenancyId },
    select: {
      id: true,
      kind: true,
      status: true,
      leaseEndDate: true,
      leaseTemplateId: true,
      rentAmount: true,
    },
  });
  if (!tenancy || tenancy.kind !== 'OCCUPANCY' || tenancy.status !== 'ACTIVE') {
    throw AppError.conflict(
      'This tenancy is no longer active and the renewal cannot be applied.',
      'TENANCY_NOT_ACTIVE',
    );
  }

  const newEndStr = formatDateOnly(offer.newLeaseEndDate);
  const currentEndStr = tenancy.leaseEndDate ? formatDateOnly(tenancy.leaseEndDate) : null;
  if (currentEndStr && newEndStr <= currentEndStr) {
    throw AppError.conflict(
      'The tenancy lease end date has already moved past this renewal offer.',
      'RENEWAL_TERMS_STALE',
    );
  }

  if (offer.newRent !== null && offer.effectivePeriod) {
    const lastInvoice = await tx.invoice.findFirst({
      where: { tenancyId: offer.tenancyId, kind: 'MONTHLY', status: { not: 'VOID' } },
      orderBy: { period: 'desc' },
      select: { period: true },
    });
    const earliest = earliestChangePeriod({
      lastBilledPeriod: lastInvoice?.period ?? null,
      currentPeriod: periodOf(todayInNairobi()),
    });
    if (validateRentChange(offer.effectivePeriod, earliest) === 'ALREADY_BILLED') {
      throw AppError.conflict(
        `Rent for ${shortPeriodLabel(offer.effectivePeriod)} has already been invoiced. Withdraw this offer and make a new one.`,
        'ALREADY_BILLED',
      );
    }

    const existingChange = await tx.rentChange.findFirst({
      where: { tenancyId: offer.tenancyId, effectivePeriod: offer.effectivePeriod },
      select: { id: true },
    });
    if (existingChange) {
      throw AppError.conflict(
        `A rent change already exists for ${shortPeriodLabel(offer.effectivePeriod)}. Withdraw this offer and make a new one.`,
        'RENT_CHANGE_EXISTS',
      );
    }

    try {
      await tx.rentChange.create({
        data: {
          orgId: offer.orgId,
          tenancyId: offer.tenancyId,
          effectivePeriod: offer.effectivePeriod,
          newRent: offer.newRent,
          note: 'Lease renewal',
          createdById: offer.sentById,
        },
      });
    } catch (e) {
      if (violatesUnique(e, 'effectivePeriod')) {
        throw AppError.conflict(
          `A rent change already exists for ${shortPeriodLabel(offer.effectivePeriod)}. Withdraw this offer and make a new one.`,
          'RENT_CHANGE_EXISTS',
        );
      }
      throw e;
    }
  }

  await tx.tenancy.update({
    where: { id: offer.tenancyId },
    data: {
      leaseEndDate: offer.newLeaseEndDate,
      ...(offer.leaseTemplateId ? { leaseTemplateId: offer.leaseTemplateId } : {}),
    },
  });

  await audit.record(
    {
      action: 'renewal.applied',
      entity: 'renewal_offer',
      entityId: offer.id,
      orgId: offer.orgId,
      before: {
        leaseEndDate: currentEndStr,
        leaseTemplateId: tenancy.leaseTemplateId,
      },
      after: {
        tenancyId: offer.tenancyId,
        leaseEndDate: newEndStr,
        leaseTemplateId: offer.leaseTemplateId ?? tenancy.leaseTemplateId,
        newRent: offer.newRent,
        effectivePeriod: offer.effectivePeriod,
        appliedAt: now,
      },
    },
    tx,
  );
}

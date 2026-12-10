import { createHash, randomBytes } from 'node:crypto';
import type {
  ChannelKind,
  CommissionSource,
  FinancialProduct,
  PartnerConnectionKind,
  PartnerLicenceAuthority,
  ReferralStatus,
} from '../../generated/prisma/client.js';
import type { CertFigures } from '../tenant-portal/payment-certificate.js';

export const RENT_ADVANCE_CONSENT_VERSION = 'RENT_ADVANCE_CONSENT_V2';
export const PARTNER_KEY_PREFIX = 'kpp_';
export const MAX_PARTNER_LINK_LENGTH = 2048;
export const MAX_PARTNER_MESSAGE_LENGTH = 280;
export const OPEN_REFERRAL_STATUSES: readonly ReferralStatus[] = [
  'PENDING',
  'SENT',
  'APPROVED',
  'PAID',
];
export const NOT_RECEIVED_THRESHOLD_DAYS = 3;
export const MAX_COMMISSION_REPORT_MONTHS = 24;

export type PartnerDecisionStatus = 'APPROVED' | 'DECLINED' | 'EXPIRED';

export type PayToOption =
  | { kind: 'MPESA_PAYBILL'; paybill: string; account: string }
  | {
      kind: 'BANK_ACCOUNT';
      bankName: string;
      accountNumber: string;
      accountName: string | null;
      reference: string;
    };

export interface PayToChannelInput {
  kind: ChannelKind;
  name: string;
  shortcode: string | null;
  bankName: string | null;
  accountNumber: string | null;
  accountName: string | null;
  propertyIds: string[];
  status?: string;
}

export interface RentAdvanceReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: number;
  dueDate: string; // YYYY-MM-DD
  monthlyRentMinor: number;
  paymentHistory12m: {
    invoices: number;
    paidOnTime: number;
    paidLate: number;
    unpaid: number;
  };
  payTo: PayToOption[];
}

export function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function consentTextForRentAdvance(lenderName: string): string {
  return (
    `I agree that KodiHQ may share my name, phone number, email address, landlord or agency name, ` +
    `property county, rent amount due and due date, monthly rent, 12-month payment history summary, ` +
    `and where ${lenderName} pays your rent (your landlord's paybill or bank account and your account number) ` +
    `with ${lenderName} so they can consider my rent-advance request. ` +
    `KodiHQ doesn't lend money. ${lenderName} decides and sets the terms, and handles your details ` +
    `under its own privacy policy from then on.`
  );
}

/**
 * Builds the `payTo` list from active channels serving `propertyId` (§1).
 * Only MPESA_PAYBILL (with shortcode) and BANK_ACCOUNT (with accountNumber) are included.
 * Never MPESA_TILL, CASH or CHEQUE.
 */
export function buildPayTo(
  channels: readonly PayToChannelInput[],
  propertyId: string,
  tenantCode: string,
): PayToOption[] {
  const out: PayToOption[] = [];
  for (const c of channels) {
    if (c.status !== undefined && c.status !== 'ACTIVE') continue;
    if (c.propertyIds.length > 0 && !c.propertyIds.includes(propertyId)) continue;
    if (c.kind === 'MPESA_PAYBILL' && c.shortcode?.trim()) {
      out.push({
        kind: 'MPESA_PAYBILL',
        paybill: c.shortcode.trim(),
        account: tenantCode,
      });
    } else if (c.kind === 'BANK_ACCOUNT' && c.accountNumber?.trim()) {
      out.push({
        kind: 'BANK_ACCOUNT',
        bankName: c.bankName?.trim() || c.name.trim(),
        accountNumber: c.accountNumber.trim(),
        accountName: c.accountName?.trim() || null,
        reference: tenantCode,
      });
    }
  }
  return out;
}

export function consentTextHash(text: string): string {
  return sha256Hex(text);
}

/**
 * Single builder for both the tenant consent preview and the encrypted referral payload (§5).
 * Deliberately includes ONLY the §5 fields — never ID numbers, other tenants, or staff data.
 */
export function buildRentAdvanceReferralData(input: {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: bigint;
  dueDate: string;
  monthlyRentMinor: bigint;
  figures: CertFigures;
  payTo: PayToOption[];
}): RentAdvanceReferralData {
  return {
    fullName: `${input.firstName} ${input.lastName}`.trim(),
    phone: input.phone,
    email: input.email ?? null,
    organizationName: input.organizationName,
    county: input.county ?? null,
    amountDueMinor: Number(input.amountDueMinor),
    dueDate: input.dueDate,
    monthlyRentMinor: Number(input.monthlyRentMinor),
    paymentHistory12m: {
      invoices: input.figures.invoices,
      paidOnTime: input.figures.onTime,
      paidLate: input.figures.late,
      unpaid: input.figures.unpaid,
    },
    payTo: input.payTo,
  };
}

/**
 * Eligibility check for showing "Need more time?" on an invoice (§5 of slice 1 + §1 of slice 2).
 */
export function isRentAdvanceEligible(params: {
  orgProductEnabled: boolean;
  partnerEnabled: boolean;
  invoiceStatus: string;
  balanceMinor: bigint;
  minAmount: bigint;
  maxAmount: bigint;
  tenancyStatus: string;
  hasOpenReferral: boolean;
  hasPayTo: boolean;
}): boolean {
  if (!params.orgProductEnabled) return false;
  if (!params.partnerEnabled) return false;
  if (params.invoiceStatus === 'VOID' || params.invoiceStatus === 'PAID') return false;
  if (params.balanceMinor <= 0n) return false;
  if (params.balanceMinor < params.minAmount || params.balanceMinor > params.maxAmount)
    return false;
  if (params.tenancyStatus !== 'ACTIVE') return false;
  if (params.hasOpenReferral) return false;
  if (!params.hasPayTo) return false;
  return true;
}

export type StatusTransitionCheck =
  { kind: 'ok' } | { kind: 'noop' } | { kind: 'withdrawn' } | { kind: 'invalid'; message: string };

/**
 * Validates partner or manual outcome transitions (§7 + Plan review change 3).
 * - Repeating the same status is a no-op (200).
 * - Withdrawn referrals are refused (409 REFERRAL_WITHDRAWN).
 * - SENT -> APPROVED | DECLINED | EXPIRED.
 * - PENDING -> APPROVED | DECLINED | EXPIRED when `allowFromPending` is true (API partners).
 * - APPROVED -> EXPIRED.
 */
export function checkStatusTransition(
  current: ReferralStatus,
  target: PartnerDecisionStatus,
  opts: { allowFromPending: boolean },
): StatusTransitionCheck {
  if (current === target) {
    return { kind: 'noop' };
  }
  if (current === 'WITHDRAWN') {
    return { kind: 'withdrawn' };
  }
  if (current === 'SENT') {
    return { kind: 'ok' };
  }
  if (current === 'PENDING' && opts.allowFromPending) {
    return { kind: 'ok' };
  }
  if (current === 'APPROVED' && target === 'EXPIRED') {
    return { kind: 'ok' };
  }
  return {
    kind: 'invalid',
    message: `Cannot change referral status from ${current} to ${target}`,
  };
}

export interface PartnerEnableIssue {
  field: string;
  message: string;
}

/**
 * Checks all requirements before a FinancialPartner can be switched on (§1).
 */
export function checkPartnerEnableRequirements(partner: {
  product: FinancialProduct;
  connection: PartnerConnectionKind;
  licenceAuthority: PartnerLicenceAuthority | null;
  licenceNumber: string | null;
  privacyPolicyUrl: string | null;
  lenderName: string | null;
  costSummary: string | null;
  repaymentTerms: string | null;
  minAmount: bigint;
  maxAmount: bigint;
  endpointUrl: string | null;
  hasSigningSecret: boolean;
}): PartnerEnableIssue[] {
  const issues: PartnerEnableIssue[] = [];

  if (!partner.licenceNumber?.trim()) {
    issues.push({ field: 'licenceNumber', message: 'Licence number is required before enabling' });
  }
  if (partner.product === 'RENT_ADVANCE' && partner.licenceAuthority !== 'CBK') {
    issues.push({
      field: 'licenceAuthority',
      message: 'Loan products require a CBK digital credit provider licence',
    });
  }
  if (!partner.lenderName?.trim()) {
    issues.push({ field: 'lenderName', message: 'Lender name is required before enabling' });
  }
  if (!partner.costSummary?.trim()) {
    issues.push({ field: 'costSummary', message: 'Cost summary is required before enabling' });
  }
  if (!partner.repaymentTerms?.trim()) {
    issues.push({
      field: 'repaymentTerms',
      message: 'Repayment terms are required before enabling',
    });
  }
  if (!partner.privacyPolicyUrl?.trim() || !isValidHttpsUrl(partner.privacyPolicyUrl)) {
    issues.push({
      field: 'privacyPolicyUrl',
      message: 'A valid HTTPS privacy policy URL is required before enabling',
    });
  }
  if (partner.minAmount <= 0n || partner.maxAmount < partner.minAmount) {
    issues.push({
      field: 'minAmount',
      message: 'Amount range must be positive with maxAmount >= minAmount',
    });
  }
  if (partner.connection === 'API') {
    if (!partner.endpointUrl?.trim()) {
      issues.push({
        field: 'endpointUrl',
        message: 'Endpoint URL is required for API partners',
      });
    }
    if (!partner.hasSigningSecret) {
      issues.push({
        field: 'signingSecret',
        message: 'A signing secret must be generated before enabling an API partner',
      });
    }
  }

  return issues;
}

export function isValidHttpsUrl(raw: string, maxLength = MAX_PARTNER_LINK_LENGTH): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLength) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function generatePartnerInboundKey(): { raw: string; hash: string; prefix: string } {
  const raw = `${PARTNER_KEY_PREFIX}${randomBytes(32).toString('hex')}`;
  return {
    raw,
    hash: sha256Hex(raw),
    prefix: raw.slice(0, 12),
  };
}

export function generatePartnerSigningSecret(): string {
  return `kps_${randomBytes(32).toString('hex')}`;
}

const PAYMENT_REF_RE = /^[A-Z0-9-]{6,40}$/;

/** Normalises a reported payment reference (upper-case, 6–40 chars letters/digits/`-`). */
export function normalizePaymentReference(raw: string): string | null {
  const normalized = raw.trim().toUpperCase();
  return PAYMENT_REF_RE.test(normalized) ? normalized : null;
}

export type PaymentReportCheck =
  { kind: 'ok' } | { kind: 'noop' } | { kind: 'already_reported' } | { kind: 'not_approved' };

/**
 * Validates reporting a payment against a referral's current state (§2).
 * - APPROVED -> ok
 * - PAID with identical amount and normalized reference -> noop (200)
 * - PAID with different amount or reference -> already_reported (409 PAYMENT_ALREADY_REPORTED)
 * - Any other status -> not_approved (409 REFERRAL_NOT_APPROVED)
 */
export function checkPaymentReportStatus(
  current: ReferralStatus,
  existing: { amount: bigint | null; reference: string | null },
  incoming: { amount: bigint; reference: string },
): PaymentReportCheck {
  if (current === 'APPROVED') return { kind: 'ok' };
  if (current === 'PAID') {
    if (existing.amount === incoming.amount && existing.reference === incoming.reference) {
      return { kind: 'noop' };
    }
    return { kind: 'already_reported' };
  }
  return { kind: 'not_approved' };
}

/**
 * Computes commission in minor units (§2):
 * - Reported commission if provided;
 * - Else amount * revenueShareBps / 10_000 rounded half up.
 */
export function computeCommission(
  amountMinor: bigint,
  revenueShareBps: number,
  reportedMinor?: bigint | null,
): { amount: bigint; source: CommissionSource } {
  if (reportedMinor !== undefined && reportedMinor !== null) {
    return { amount: reportedMinor, source: 'REPORTED' };
  }
  const amount = (amountMinor * BigInt(revenueShareBps) + 5_000n) / 10_000n;
  return { amount, source: 'REVENUE_SHARE' };
}

/**
 * Pure matching rule for linking a tenant Payment to a PAID referral (§3).
 */
export function isPaymentLinkable(
  referral: {
    orgId: string;
    tenantId: string;
    paymentReference: string | null;
    paymentAmount: bigint | null;
  },
  payment: {
    orgId: string;
    tenantId: string;
    reference: string | null;
    amount: bigint;
    reversesId: string | null;
    isReversed: boolean;
    linkedReferralId: string | null;
  },
): boolean {
  if (payment.orgId !== referral.orgId) return false;
  if (payment.tenantId !== referral.tenantId) return false;
  if (!referral.paymentReference || !payment.reference) return false;
  if (payment.reference.trim().toUpperCase() !== referral.paymentReference) return false;
  if (referral.paymentAmount === null || referral.paymentAmount <= 0n) return false;
  if (payment.amount !== referral.paymentAmount) return false;
  if (payment.reversesId !== null) return false;
  if (payment.isReversed) return false;
  if (payment.linkedReferralId !== null) return false;
  return true;
}

/** Deterministic simulated payment reference: SIM- + last 8 hex chars of referral UUID (Plan review change 5). */
export function simulatedPaymentReference(referralId: string): string {
  return `SIM-${referralId.replace(/-/g, '').slice(-8).toUpperCase()}`;
}

/** Inclusive count of YYYY-MM months between `from` and `to` (negative if `to < from`). */
export function countMonthsInclusive(fromYm: string, toYm: string): number {
  const [fy, fm] = fromYm.split('-').map(Number);
  const [ty, tm] = toYm.split('-').map(Number);
  return (ty! - fy!) * 12 + (tm! - fm!) + 1;
}

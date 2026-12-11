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
export const DEPOSIT_FINANCING_CONSENT_VERSION = 'DEPOSIT_FINANCING_CONSENT_V1';
export const CONTENTS_INSURANCE_CONSENT_VERSION = 'CONTENTS_INSURANCE_CONSENT_V1';
export const RENT_GUARANTEE_CONSENT_VERSION = 'RENT_GUARANTEE_CONSENT_V1';
export const LANDLORD_FINANCING_CONSENT_VERSION = 'LANDLORD_FINANCING_CONSENT_V1';
export const LANDLORD_FINANCING_REMITTANCE_CONSENT_VERSION =
  'LANDLORD_FINANCING_REMITTANCE_CONSENT_V1';
export const DEPOSIT_FINANCING_WINDOW_DAYS = 30;
export const CONTENTS_INSURANCE_RENEWAL_DAYS = 30;
export const CONSENT_REQUEST_DAYS = 14;
export const LOAN_PRODUCTS: readonly FinancialProduct[] = [
  'RENT_ADVANCE',
  'DEPOSIT_FINANCING',
  'LANDLORD_FINANCING',
];
export const INSURANCE_PRODUCTS: readonly FinancialProduct[] = [
  'CONTENTS_INSURANCE',
  'RENT_GUARANTEE_INSURANCE',
];
export const PARTNER_KEY_PREFIX = 'kpp_';
export const MAX_PARTNER_LINK_LENGTH = 2048;
export const MAX_PARTNER_MESSAGE_LENGTH = 280;
export const OPEN_REFERRAL_STATUSES: readonly ReferralStatus[] = [
  'PENDING',
  'SENT',
  'APPROVED',
  'PAID',
];
export const OPEN_INSURANCE_REFERRAL_STATUSES: readonly ReferralStatus[] = [
  'PENDING',
  'SENT',
  'APPROVED',
];
/** Plan review change 1 (slice 6): landlord referrals are open while PENDING, SENT or APPROVED (not PAID). */
export const OPEN_LANDLORD_REFERRAL_STATUSES: readonly ReferralStatus[] = [
  'PENDING',
  'SENT',
  'APPROVED',
];

export function isLoanProduct(product: FinancialProduct): boolean {
  return LOAN_PRODUCTS.includes(product);
}

export function isInsuranceProduct(product: FinancialProduct): boolean {
  return INSURANCE_PRODUCTS.includes(product);
}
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

export interface DepositFinancingReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: number;
  depositMinor: number;
  dueDate: string; // YYYY-MM-DD
  moveInDate: string; // YYYY-MM-DD
  monthlyRentMinor: number;
  leaseEndDate: string | null; // YYYY-MM-DD | null
  payTo: PayToOption[];
}

export interface ContentsInsuranceReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  propertyName: string;
  location: string | null;
  county: string | null;
  unitNumber: string;
  monthlyRentMinor: number;
  tenancyStartDate: string; // YYYY-MM-DD
}

export interface RentGuaranteeReferralData {
  fullName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  organizationPhone: string;
  organizationEmail: string;
  propertyName: string;
  location: string | null;
  county: string | null;
  unitNumber: string;
  monthlyRentMinor: number;
  tenancyStartDate: string; // YYYY-MM-DD
  leaseEndDate: string | null; // YYYY-MM-DD | null
  paymentHistory12m: {
    invoices: number;
    paidOnTime: number;
    paidLate: number;
    unpaid: number;
  };
}

export interface LandlordFinancingReferralData {
  fullName: string;
  landlordKind: 'INDIVIDUAL' | 'COMPANY';
  phone: string;
  email: string | null;
  agencyName: string;
  agencyPhone: string;
  agencyEmail: string;
  requestedAmountMinor: number;
  managedSince: string; // YYYY-MM-DD
  properties: number;
  units: number;
  occupiedUnits: number;
  remittances12m: { period: string; netMinor: number }[];
  repayment: 'DIRECT' | 'FROM_REMITTANCES';
}

export type ReferralPayloadData =
  | RentAdvanceReferralData
  | DepositFinancingReferralData
  | ContentsInsuranceReferralData
  | RentGuaranteeReferralData
  | LandlordFinancingReferralData;

export type InsurancePolicyStatus = 'ACTIVE' | 'EXPIRED' | 'CANCELLED';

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

export function consentTextForDepositFinancing(lenderName: string): string {
  return (
    `I agree that KodiHQ may share my name, phone number, email address, landlord or agency name, ` +
    `property county, the deposit amount and its due date, my move-in date, monthly rent and lease end date, ` +
    `and where ${lenderName} pays my deposit (my landlord's paybill or bank account and my account number) ` +
    `with ${lenderName} so they can consider my deposit-financing request. ` +
    `KodiHQ doesn't lend money. ${lenderName} decides and sets the terms, and handles my details ` +
    `under its own privacy policy from then on.`
  );
}

export function consentTextForContentsInsurance(insurerName: string): string {
  return (
    `I agree that KodiHQ may share my name, phone number, email address, landlord or agency name, ` +
    `my home's property name, location, county and unit number, my monthly rent and my tenancy start date ` +
    `with ${insurerName} so they can offer me contents insurance. If ${insurerName} issues me a policy, ` +
    `KodiHQ will show my landlord or agency the insurer, the policy number and the cover dates. ` +
    `KodiHQ doesn't sell insurance. ${insurerName} decides and sets the terms, and handles my details ` +
    `under its own privacy policy from then on.`
  );
}

export function consentTextForRentGuarantee(insurerName: string, organizationName: string): string {
  return (
    `${organizationName} has asked to insure the rent for my home with ${insurerName}. ` +
    `I agree that KodiHQ may share my name, phone number, email address, my home's property name, ` +
    `location, county and unit number, my monthly rent, my tenancy start and lease end dates, ` +
    `and a summary of my rent payments over the last 12 months with ${insurerName} so they can offer ` +
    `${organizationName} rent-guarantee insurance. ${organizationName} will see whether I agree or decline. ` +
    `KodiHQ doesn't sell insurance. ${insurerName} handles my details under its own privacy policy from then on.`
  );
}

export function consentTextForLandlordFinancing(lenderName: string, agencyName: string): string {
  return (
    `I agree that KodiHQ may share my name, phone number, email address, whether I'm an individual ` +
    `or a company, the amount I'm asking for, when ${agencyName} started managing my properties, ` +
    `how many properties and units ${agencyName} manages for me and how many are let, and the net amount ` +
    `of each rent remittance ${agencyName} paid me over the last 12 months with ${lenderName} so they ` +
    `can offer me an advance. KodiHQ doesn't lend money. ${lenderName} handles my details under its ` +
    `own privacy policy and sets its own terms.`
  );
}

export function consentTextForLandlordFinancingRemittance(
  lenderName: string,
  agencyName: string,
  withdrawalStopsDeductions: boolean,
): string {
  const withdrawalSentence = withdrawalStopsDeductions
    ? `If I withdraw this consent, the deductions stop from my next remittance and I repay ${lenderName} directly.`
    : `Withdrawing this consent stops further sharing of my details, but the deductions continue until ${lenderName} has been repaid.`;
  return (
    `${consentTextForLandlordFinancing(lenderName, agencyName)} ` +
    `I also agree that ${agencyName} may take the repayments ${lenderName} tells KodiHQ about out of my rent ` +
    `remittances, and pay them to ${lenderName}, until ${lenderName} has been repaid. ` +
    `${agencyName} will see the amount of each repayment and how much is left. ${withdrawalSentence}`
  );
}

export function consentVersionForProduct(product: FinancialProduct): string {
  if (product === 'DEPOSIT_FINANCING') return DEPOSIT_FINANCING_CONSENT_VERSION;
  if (product === 'CONTENTS_INSURANCE') return CONTENTS_INSURANCE_CONSENT_VERSION;
  if (product === 'RENT_GUARANTEE_INSURANCE') return RENT_GUARANTEE_CONSENT_VERSION;
  if (product === 'LANDLORD_FINANCING') return LANDLORD_FINANCING_CONSENT_VERSION;
  return RENT_ADVANCE_CONSENT_VERSION;
}

export function consentTextForProduct(
  product: FinancialProduct,
  lenderName: string,
  organizationName?: string,
): string {
  if (product === 'DEPOSIT_FINANCING') return consentTextForDepositFinancing(lenderName);
  if (product === 'CONTENTS_INSURANCE') return consentTextForContentsInsurance(lenderName);
  if (product === 'RENT_GUARANTEE_INSURANCE') {
    return consentTextForRentGuarantee(lenderName, organizationName ?? '');
  }
  if (product === 'LANDLORD_FINANCING') {
    return consentTextForLandlordFinancing(lenderName, organizationName ?? '');
  }
  return consentTextForRentAdvance(lenderName);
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

/**
 * Single builder for contents-insurance preview and encrypted referral payload (§4).
 * Deliberately includes ONLY the §4 fields — never ID numbers or payment history.
 */
export function buildContentsInsuranceReferralData(input: {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  propertyName: string;
  location: string | null;
  county: string | null;
  unitNumber: string;
  monthlyRentMinor: bigint;
  tenancyStartDate: string;
}): ContentsInsuranceReferralData {
  return {
    fullName: `${input.firstName} ${input.lastName}`.trim(),
    phone: input.phone,
    email: input.email ?? null,
    organizationName: input.organizationName,
    propertyName: input.propertyName,
    location: input.location ?? null,
    county: input.county ?? null,
    unitNumber: input.unitNumber,
    monthlyRentMinor: Number(input.monthlyRentMinor),
    tenancyStartDate: input.tenancyStartDate,
  };
}

export function policyStatusOf(
  policy: { coverEnd: string; cancelledOn: string | null },
  today: string,
): InsurancePolicyStatus {
  if (policy.cancelledOn !== null) return 'CANCELLED';
  if (policy.coverEnd < today) return 'EXPIRED';
  return 'ACTIVE';
}

/**
 * True if any non-cancelled policy (for `product`, when given) covers today + 30 days
 * (regardless of consent withdrawal).
 */
export function hasCoveringPolicy(
  policies: readonly { coverEnd: string; cancelledOn: string | null; product?: FinancialProduct }[],
  today: string,
  product?: FinancialProduct,
): boolean {
  const renewalCutoff = addDaysDateOnly(today, CONTENTS_INSURANCE_RENEWAL_DAYS);
  return policies.some(
    (p) =>
      p.cancelledOn === null &&
      p.coverEnd >= renewalCutoff &&
      (product === undefined || p.product === undefined || p.product === product),
  );
}

/**
 * Eligibility check for contents insurance on an occupancy tenancy (§3 + Plan review change 2).
 */
export function isContentsInsuranceEligible(params: {
  orgProductEnabled: boolean;
  partnerEnabled: boolean;
  tenancyStatus: string;
  tenancyKind: string;
  hasOpenReferral: boolean;
  policies: readonly { coverEnd: string; cancelledOn: string | null; product?: FinancialProduct }[];
  today: string; // YYYY-MM-DD (Nairobi)
}): boolean {
  if (!params.orgProductEnabled) return false;
  if (!params.partnerEnabled) return false;
  if (params.tenancyStatus !== 'ACTIVE') return false;
  if (params.tenancyKind !== 'OCCUPANCY') return false;
  if (params.hasOpenReferral) return false;
  if (hasCoveringPolicy(params.policies, params.today, 'CONTENTS_INSURANCE')) return false;
  return true;
}

/**
 * Availability check for staff requesting rent-guarantee insurance on a tenancy (§2).
 */
export function isRentGuaranteeAvailable(params: {
  orgProductEnabled: boolean;
  partnerEnabled: boolean;
  tenancyStatus: string;
  tenancyKind: string;
  hasOpenRequest: boolean;
  hasOpenReferral: boolean;
  policies: readonly { coverEnd: string; cancelledOn: string | null; product?: FinancialProduct }[];
  today: string; // YYYY-MM-DD (Nairobi)
}): boolean {
  if (!params.orgProductEnabled) return false;
  if (!params.partnerEnabled) return false;
  if (params.tenancyStatus !== 'ACTIVE') return false;
  if (params.tenancyKind !== 'OCCUPANCY') return false;
  if (params.hasOpenRequest) return false;
  if (params.hasOpenReferral) return false;
  if (hasCoveringPolicy(params.policies, params.today, 'RENT_GUARANTEE_INSURANCE')) return false;
  return true;
}

/**
 * Single builder for rent-guarantee preview and encrypted referral payload (§3).
 * Uses the organisation's business phone/email — never a staff member's details, never an ID number.
 */
export function buildRentGuaranteeReferralData(input: {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  organizationPhone: string;
  organizationEmail: string;
  propertyName: string;
  location: string | null;
  county: string | null;
  unitNumber: string;
  monthlyRentMinor: bigint;
  tenancyStartDate: string;
  leaseEndDate: string | null;
  figures: CertFigures;
}): RentGuaranteeReferralData {
  return {
    fullName: `${input.firstName} ${input.lastName}`.trim(),
    phone: input.phone,
    email: input.email ?? null,
    organizationName: input.organizationName,
    organizationPhone: input.organizationPhone,
    organizationEmail: input.organizationEmail,
    propertyName: input.propertyName,
    location: input.location ?? null,
    county: input.county ?? null,
    unitNumber: input.unitNumber,
    monthlyRentMinor: Number(input.monthlyRentMinor),
    tenancyStartDate: input.tenancyStartDate,
    leaseEndDate: input.leaseEndDate ?? null,
    paymentHistory12m: {
      invoices: input.figures.invoices,
      paidOnTime: input.figures.onTime,
      paidLate: input.figures.late,
      unpaid: input.figures.unpaid,
    },
  };
}

/**
 * Eligibility check for landlord financing (§3 + Plan review change 1).
 * `hasOpenRequest` only blocks staff requests (a landlord can still answer their own request or
 * start directly when `forStaffRequest` is false).
 */
export function isLandlordFinancingEligible(params: {
  orgKind: string;
  orgProductEnabled: boolean;
  partnerEnabled: boolean;
  landlordStatus: string;
  hasPortalAccess: boolean;
  hasPaidRemittance12m: boolean;
  hasOpenReferral: boolean;
  hasOpenRequest?: boolean;
  forStaffRequest?: boolean;
  landlordRepayment?: 'DIRECT' | 'FROM_REMITTANCES';
  remittanceDeductionsEnabled?: boolean;
  hasAgencyCollectsAgreement?: boolean;
}): boolean {
  if (params.orgKind !== 'AGENCY') return false;
  if (!params.orgProductEnabled) return false;
  if (!params.partnerEnabled) return false;
  if (params.landlordRepayment === 'FROM_REMITTANCES') {
    if (!params.remittanceDeductionsEnabled) return false;
    if (!params.hasAgencyCollectsAgreement) return false;
  }
  if (params.landlordStatus !== 'ACTIVE') return false;
  if (!params.hasPortalAccess) return false;
  if (!params.hasPaidRemittance12m) return false;
  if (params.hasOpenReferral) return false;
  if (params.forStaffRequest && params.hasOpenRequest) return false;
  return true;
}

/**
 * Plan review change 3: amount is in minor units, must be whole shillings (multiple of 100)
 * and within [minAmount, maxAmount].
 */
export function isValidLandlordFinancingAmount(
  amountMinor: bigint,
  minAmount: bigint,
  maxAmount: bigint,
): boolean {
  if (amountMinor <= 0n) return false;
  if (amountMinor % 100n !== 0n) return false;
  if (amountMinor < minAmount || amountMinor > maxAmount) return false;
  return true;
}

/**
 * Single builder for landlord-financing preview and encrypted referral payload (§5).
 * Never sends ID number, KRA PIN, payout details, tenant/staff data, or payTo.
 * `remittances12m` includes only PAID TO_LANDLORD remittances in `windowPeriods`, newest first.
 */
export function buildLandlordFinancingReferralData(input: {
  name: string;
  landlordKind: 'INDIVIDUAL' | 'COMPANY';
  phone: string;
  email: string | null;
  agencyName: string;
  agencyPhone: string;
  agencyEmail: string;
  requestedAmountMinor: bigint;
  managedSince: string; // YYYY-MM-DD
  properties: number;
  units: number;
  occupiedUnits: number;
  windowPeriods: readonly string[];
  remittances: readonly {
    period: string;
    direction: string;
    status: string;
    net: bigint;
  }[];
  repayment?: 'DIRECT' | 'FROM_REMITTANCES';
}): LandlordFinancingReferralData {
  const windowSet = new Set(input.windowPeriods);
  const remittances12m = input.remittances
    .filter((r) => r.status === 'PAID' && r.direction === 'TO_LANDLORD' && windowSet.has(r.period))
    .sort((a, b) => b.period.localeCompare(a.period))
    .map((r) => ({ period: r.period, netMinor: Number(r.net) }));

  return {
    fullName: input.name,
    landlordKind: input.landlordKind,
    phone: input.phone,
    email: input.email ?? null,
    agencyName: input.agencyName,
    agencyPhone: input.agencyPhone,
    agencyEmail: input.agencyEmail,
    requestedAmountMinor: Number(input.requestedAmountMinor),
    managedSince: input.managedSince,
    properties: input.properties,
    units: input.units,
    occupiedUnits: input.occupiedUnits,
    remittances12m,
    repayment: input.repayment ?? 'DIRECT',
  };
}

/**
 * Single builder for deposit-financing preview and encrypted referral payload (§3).
 * Deliberately includes ONLY the §3 fields — never ID numbers or payment history.
 */
export function buildDepositFinancingReferralData(input: {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  organizationName: string;
  county: string | null;
  amountDueMinor: bigint;
  depositMinor: bigint;
  dueDate: string;
  moveInDate: string;
  monthlyRentMinor: bigint;
  leaseEndDate: string | null;
  payTo: PayToOption[];
}): DepositFinancingReferralData {
  return {
    fullName: `${input.firstName} ${input.lastName}`.trim(),
    phone: input.phone,
    email: input.email ?? null,
    organizationName: input.organizationName,
    county: input.county ?? null,
    amountDueMinor: Number(input.amountDueMinor),
    depositMinor: Number(input.depositMinor),
    dueDate: input.dueDate,
    moveInDate: input.moveInDate,
    monthlyRentMinor: Number(input.monthlyRentMinor),
    leaseEndDate: input.leaseEndDate ?? null,
    payTo: input.payTo,
  };
}

/**
 * Computes the deposit still owed on a move-in invoice (§2):
 * - depositPaid = min(amountPaid, depositTotal) (refundable lines are paid first)
 * - amount = min(depositTotal - depositPaid, invoiceBalance), clamped to >= 0n.
 */
export function depositOwedMinor(
  depositTotal: bigint,
  amountPaid: bigint,
  invoiceBalance: bigint,
): bigint {
  if (depositTotal <= 0n || invoiceBalance <= 0n) return 0n;
  const depositPaid = amountPaid < depositTotal ? amountPaid : depositTotal;
  const depositLeft = depositTotal - depositPaid;
  if (depositLeft <= 0n) return 0n;
  return depositLeft < invoiceBalance ? depositLeft : invoiceBalance;
}

function addDaysDateOnly(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Eligibility check for deposit financing on a move-in invoice (§2 + Plan review changes 4 & 5).
 * Compares Nairobi date-only YYYY-MM-DD strings: day 30 after startDate is eligible, day 31 is not,
 * and a future startDate is eligible.
 */
export function isDepositFinancingEligible(params: {
  orgProductEnabled: boolean;
  partnerEnabled: boolean;
  invoiceKind: string;
  invoiceStatus: string;
  depositOwedMinor: bigint;
  minAmount: bigint;
  maxAmount: bigint;
  isFirstOpenInvoice: boolean;
  tenancyStatus: string;
  tenancyStartDate: string; // YYYY-MM-DD (Nairobi)
  today: string; // YYYY-MM-DD (Nairobi)
  hasOpenReferral: boolean;
  hasPayTo: boolean;
}): boolean {
  if (!params.orgProductEnabled) return false;
  if (!params.partnerEnabled) return false;
  if (params.invoiceKind !== 'MOVE_IN') return false;
  if (params.invoiceStatus === 'VOID' || params.invoiceStatus === 'PAID') return false;
  if (params.depositOwedMinor <= 0n) return false;
  if (params.depositOwedMinor < params.minAmount || params.depositOwedMinor > params.maxAmount) {
    return false;
  }
  if (!params.isFirstOpenInvoice) return false;
  if (params.tenancyStatus !== 'ACTIVE') return false;
  const lastEligibleDay = addDaysDateOnly(params.tenancyStartDate, DEPOSIT_FINANCING_WINDOW_DAYS);
  if (params.today > lastEligibleDay) return false;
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
  landlordRepayment?: 'DIRECT' | 'FROM_REMITTANCES';
  paybillShortcode?: string | null;
  paybillAccount?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
}): PartnerEnableIssue[] {
  const issues: PartnerEnableIssue[] = [];

  if (!partner.licenceNumber?.trim()) {
    issues.push({ field: 'licenceNumber', message: 'Licence number is required before enabling' });
  }
  if (LOAN_PRODUCTS.includes(partner.product) && partner.licenceAuthority !== 'CBK') {
    issues.push({
      field: 'licenceAuthority',
      message: 'Loan products require a CBK digital credit provider licence',
    });
  }
  if (INSURANCE_PRODUCTS.includes(partner.product) && partner.licenceAuthority !== 'IRA') {
    issues.push({
      field: 'licenceAuthority',
      message: 'Insurance products require an IRA licence',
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
  if (LOAN_PRODUCTS.includes(partner.product)) {
    if (partner.minAmount <= 0n || partner.maxAmount < partner.minAmount) {
      issues.push({
        field: 'minAmount',
        message: 'Amount range must be positive with maxAmount >= minAmount',
      });
    }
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
  if (
    partner.product === 'LANDLORD_FINANCING' &&
    partner.landlordRepayment === 'FROM_REMITTANCES'
  ) {
    if (partner.connection === 'MANUAL') {
      issues.push({
        field: 'landlordRepayment',
        message: 'Manual partners cannot use repayment from remittances',
      });
    }
    if (!hasLenderPayToAccount(partner)) {
      issues.push({
        field: 'paybillShortcode',
        message:
          'Provide an M-Pesa paybill and account, or a bank name, account number and account name',
      });
    }
  }

  return issues;
}

export function hasLenderPayToAccount(partner: {
  paybillShortcode?: string | null;
  paybillAccount?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
}): boolean {
  const hasPaybill = Boolean(partner.paybillShortcode?.trim() && partner.paybillAccount?.trim());
  const hasBank = Boolean(
    partner.bankName?.trim() &&
    partner.bankAccountNumber?.trim() &&
    partner.bankAccountName?.trim(),
  );
  return hasPaybill || hasBank;
}

/** Shifts a YYYY-MM period by `delta` months. */
export function addMonthsPeriod(period: string, delta: number): string {
  const [y, m] = period.split('-').map(Number);
  const totalMonths = y! * 12 + (m! - 1) + delta;
  const ny = Math.floor(totalMonths / 12);
  const nm = (totalMonths % 12) + 1;
  return `${String(ny).padStart(4, '0')}-${String(nm).padStart(2, '0')}`;
}

/**
 * Computes the loan repayment deduction for a remittance draft (§5 + Plan review change 1).
 * `pendingMinor` is the sum of `loanRepayment` on this plan's DRAFT/APPROVED/SENDING remittances.
 */
export function computeLoanRepaymentDeduction(
  plan: {
    status: string;
    startPeriod: string;
    installmentMinor: bigint;
    totalMinor: bigint;
    collectedMinor: bigint;
  } | null,
  period: string,
  balance: bigint,
  pendingMinor = 0n,
): bigint {
  if (!plan || plan.status !== 'ACTIVE') return 0n;
  if (period < plan.startPeriod) return 0n;
  if (balance <= 0n) return 0n;
  const remaining = plan.totalMinor - plan.collectedMinor - pendingMinor;
  if (remaining <= 0n) return 0n;
  let d = plan.installmentMinor;
  if (remaining < d) d = remaining;
  if (balance < d) d = balance;
  return d > 0n ? d : 0n;
}

export interface RepaymentPlanValidationIssue {
  field: string;
  message: string;
}

/**
 * Validates a lender-reported repayment plan (§4 + Plan review change 1).
 */
export function validateRepaymentPlan(input: {
  installmentMinor: bigint;
  totalMinor: bigint;
  startPeriod: string;
  paidAmountMinor: bigint;
  paidAtDate: string; // YYYY-MM-DD
  collectedMinor?: bigint;
  pendingMinor?: bigint;
}): RepaymentPlanValidationIssue[] {
  const issues: RepaymentPlanValidationIssue[] = [];
  if (input.installmentMinor <= 0n || input.installmentMinor % 100n !== 0n) {
    issues.push({
      field: 'installment',
      message:
        'installment must be a positive whole number of shillings (multiple of 100 minor units)',
    });
  }
  if (input.totalMinor <= 0n || input.totalMinor % 100n !== 0n) {
    issues.push({
      field: 'total',
      message: 'total must be a positive whole number of shillings (multiple of 100 minor units)',
    });
  }
  if (
    input.installmentMinor > 0n &&
    input.totalMinor > 0n &&
    input.installmentMinor > input.totalMinor
  ) {
    issues.push({
      field: 'installment',
      message: 'installment must not exceed total',
    });
  }
  if (input.totalMinor > input.paidAmountMinor * 3n) {
    issues.push({
      field: 'total',
      message: 'total must not exceed 3× the paid advance amount',
    });
  }
  const minCommitted = (input.collectedMinor ?? 0n) + (input.pendingMinor ?? 0n);
  if (input.totalMinor < minCommitted) {
    issues.push({
      field: 'total',
      message:
        'total cannot be less than what has already been collected or scheduled on open remittances',
    });
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.startPeriod)) {
    issues.push({
      field: 'startPeriod',
      message: 'startPeriod must be YYYY-MM',
    });
  } else {
    const paidMonth = input.paidAtDate.slice(0, 7);
    const earliest = addMonthsPeriod(paidMonth, 1);
    const latest = addMonthsPeriod(paidMonth, 3);
    if (input.startPeriod < earliest || input.startPeriod > latest) {
      issues.push({
        field: 'startPeriod',
        message: `startPeriod must be between ${earliest} and ${latest}`,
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
    tenantId: string | null;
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
  if (!referral.tenantId) return false;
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

const POLICY_NUM_RE = /^[A-Z0-9/-]{1,60}$/;

/** Normalises a reported policy number (1–60 chars letters, digits, `-`, `/`, upper-cased). */
export function normalizePolicyNumber(raw: string): string | null {
  const normalized = raw.trim().toUpperCase();
  return POLICY_NUM_RE.test(normalized) ? normalized : null;
}

function addYearsDateOnly(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y! + years, m! - 1, d!));
  return dt.toISOString().slice(0, 10);
}

/** Validates coverEnd > coverStart and coverEnd <= coverStart + 2 years (§5). */
export function isValidCoverRange(coverStart: string, coverEnd: string): boolean {
  if (coverEnd <= coverStart) return false;
  const maxEnd = addYearsDateOnly(coverStart, 2);
  return coverEnd <= maxEnd;
}

export type PolicyReportCheck =
  { kind: 'ok' } | { kind: 'noop' } | { kind: 'already_reported' } | { kind: 'not_approved' };

/**
 * Validates reporting an issued insurance policy against a referral's current state (§5).
 */
export function checkPolicyReportStatus(
  current: ReferralStatus,
  existing: {
    policyNumber: string;
    coverStart: string;
    coverEnd: string;
    premiumMinor: bigint;
    sumInsuredMinor: bigint | null;
  } | null,
  incoming: {
    policyNumber: string;
    coverStart: string;
    coverEnd: string;
    premiumMinor: bigint;
    sumInsuredMinor: bigint | null;
  },
): PolicyReportCheck {
  if (current === 'APPROVED') return { kind: 'ok' };
  if (current === 'ISSUED') {
    if (
      existing &&
      existing.policyNumber === incoming.policyNumber &&
      existing.coverStart === incoming.coverStart &&
      existing.coverEnd === incoming.coverEnd &&
      existing.premiumMinor === incoming.premiumMinor &&
      existing.sumInsuredMinor === incoming.sumInsuredMinor
    ) {
      return { kind: 'noop' };
    }
    return { kind: 'already_reported' };
  }
  return { kind: 'not_approved' };
}

/** Deterministic simulated policy number: SIM- + last 8 hex chars of referral UUID (§5). */
export function simulatedPolicyNumber(referralId: string): string {
  return `SIM-${referralId.replace(/-/g, '').slice(-8).toUpperCase()}`;
}

/** Cover end for simulated policy: 1 year less a day from coverStart (§5). */
export function simulatedPolicyCoverEnd(coverStart: string): string {
  return addDaysDateOnly(addYearsDateOnly(coverStart, 1), -1);
}

export interface LenderPaymentSendCheckInput {
  /** Required for automatic sends after remittance payment; omit for manual /send. */
  lenderPaymentsMode?: 'RECORDED' | 'MPESA';
  paybillShortcode: string | null;
  paybillAccount: string | null;
  amountMinor: bigint;
  hasPayoutAccount: boolean;
}

export interface LenderPaymentSendBlocker {
  code: 'LENDER_PAYMENTS_OFF' | 'LENDER_PAYBILL_MISSING' | 'WHOLE_SHILLINGS' | 'NO_PAYOUT_ACCOUNT';
  reason: string;
}

/**
 * Checks the §2 conditions for sending a lender payment by M-Pesa B2B.
 * Returns null when the payment can be sent, or the blocking code and plain-language reason.
 */
export function lenderPaymentSendBlocker(
  input: LenderPaymentSendCheckInput,
): LenderPaymentSendBlocker | null {
  if (input.lenderPaymentsMode !== undefined && input.lenderPaymentsMode !== 'MPESA') {
    return {
      code: 'LENDER_PAYMENTS_OFF',
      reason: 'Automatic M-Pesa lender payments are switched off.',
    };
  }
  if (!input.paybillShortcode?.trim() || !input.paybillAccount?.trim()) {
    return {
      code: 'LENDER_PAYBILL_MISSING',
      reason: 'The lender has no M-Pesa paybill configured.',
    };
  }
  if (input.amountMinor <= 0n || input.amountMinor % 100n !== 0n) {
    return {
      code: 'WHOLE_SHILLINGS',
      reason: 'M-Pesa sends whole shillings only.',
    };
  }
  if (!input.hasPayoutAccount) {
    return {
      code: 'NO_PAYOUT_ACCOUNT',
      reason: 'No M-Pesa payout account is set up.',
    };
  }
  return null;
}

/**
 * Portfolio shapes from the phase 2 API contract (docs/plans/2026-10-27-phase-2-portfolio.md).
 * Money fields are integer minor units (KES cents); `…Date` fields are `YYYY-MM-DD` days.
 */

export type RecordStatus = 'ACTIVE' | 'INACTIVE';
export type UnitReadiness = 'READY' | 'NEEDS_CLEANING' | 'UNDER_REPAIR';
export type LandlordKind = 'INDIVIDUAL' | 'COMPANY';
export type Occupancy = 'OCCUPIED' | 'NOTICE' | 'VACANT';
export type TenancyStatus = 'ACTIVE' | 'NOTICE' | 'ENDED';
export type TenancyKind = 'OCCUPANCY' | 'OWNERSHIP';
export type PropertyMode = 'RENTAL' | 'ESTATE' | 'SECTIONAL';
export type FundKind = 'OPERATING' | 'SINKING' | 'RESERVE' | 'LEVY';
export type ApportionBasis = 'QUOTA' | 'FLOOR_AREA' | 'EQUAL' | 'UNIT_TYPE';
export type LevyStatus = 'DRAFT' | 'ISSUED' | 'CANCELLED';
export type EstateDocumentCategory = 'AGM_MINUTES' | 'ACCOUNTS' | 'RULES' | 'NOTICE' | 'OTHER';
export type TenantStatus = 'CURRENT' | 'OWNER' | 'PAST' | 'PROSPECT';

export interface Ref {
  id: string;
  name: string;
}

export interface CodedRef extends Ref {
  code: string;
}

export interface Landlord {
  id: string;
  code: string;
  name: string;
  kind: LandlordKind;
  phone: string;
  email: string | null;
  kraPin: string | null;
  /** "•••••678", or null when no ID number is on file. */
  idNumberMasked: string | null;
  status: RecordStatus;
  propertyCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Property {
  id: string;
  code: string;
  name: string;
  location: string | null;
  county: string | null;
  floors: number | null;
  /** Phase 13: residential rent counts for rental income tax; commercial doesn't. */
  use?: 'RESIDENTIAL' | 'COMMERCIAL';
  /** Phase 16: RENTAL (default), ESTATE or SECTIONAL. */
  mode?: PropertyMode;
  /** Phase 16 slice 4: days past due before a unit is flagged in arrears (null = off). */
  restrictAmenitiesAfterDays?: number | null;
  visitorPassesEnabled?: boolean;
  status: RecordStatus;
  /** Always set in an agency, always null in a landlord organisation. */
  landlord: CodedRef | null;
  unitCount: number;
  occupiedCount: number;
  noticeCount: number;
  vacantCount: number;
  createdAt: string;
  updatedAt: string;
}

/** A unit type, category or feature — the three share one shape. */
export interface CatalogueItem {
  id: string;
  name: string;
  description: string | null;
  unitCount: number;
}

export interface TenantRef {
  id: string;
  code: string;
  firstName: string;
  lastName: string;
  companyName?: string | null;
  phone: string;
}

export interface Unit {
  id: string;
  number: string;
  floor: number | null;
  sizeSqft: number | null;
  rentAmount: number;
  description: string | null;
  status: RecordStatus;
  readiness?: UnitReadiness | null;
  property: CodedRef & { mode?: PropertyMode; restrictAmenitiesAfterDays?: number | null };
  unitType: Ref | null;
  category: Ref | null;
  features: Ref[];
  occupancy: Occupancy;
  currentTenancy: {
    id: string;
    status: TenancyStatus;
    startDate: string;
    endDate: string | null;
    hasSignedLease?: boolean;
    leaseESigned?: boolean;
    tenant: TenantRef;
  } | null;
  /** Phase 16: the unit's current owner on estate/sectional properties; never counts as occupancy. */
  currentOwner?: {
    id: string;
    status: TenancyStatus;
    startDate: string;
    endDate: string | null;
    billingDay: number;
    quotaBps: number | null;
    tenant: TenantRef;
  } | null;
  /** Phase 16 slice 4: present for staff with `invoices:view` on estate/sectional properties. */
  arrears?: {
    overdueAmount: number;
    oldestOverdueDays: number;
    restricted: boolean;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface Tenant {
  id: string;
  code: string;
  firstName: string;
  lastName: string;
  companyName?: string | null;
  phone: string;
  email: string | null;
  idNumberMasked: string | null;
  kraPin: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  notes: string | null;
  status: TenantStatus;
  currentUnits: { tenancyId: string; unitId: string; unitNumber: string; propertyName: string }[];
  ownedUnits?: {
    tenancyId: string;
    unitId: string;
    unitNumber: string;
    propertyName: string;
    quotaBps: number | null;
  }[];
  /** Phase 4: what they owe now (negative = in credit), and their unused credit. Optional for older servers. */
  balance?: number | null;
  creditBalance?: number | null;
  /** Phase 7: tenant-portal access. Optional for older servers. */
  portal?: { hasAccess: boolean; invitedAt: string | null } | null;
  /** Phase 7: true when the tenant asked not to get automatic reminders. */
  remindersOff?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Tenancy {
  id: string;
  kind?: TenancyKind;
  quotaBps?: number | null;
  status: TenancyStatus;
  rentAmount: number;
  billingDay: number;
  startDate: string;
  endDate: string | null;
  noticeGivenAt: string | null;
  /** Phase 14: who gave notice; a short notice's rent-in-lieu end; a forwarding number. */
  noticeSource?: 'TENANT' | 'STAFF' | null;
  noticeDays?: number | null;
  orgNoticeDays?: number;
  noticeEndsOn?: string | null;
  forwardingPhone?: string | null;
  depositHeld: number;
  moveOutReason: string | null;
  hasSignedLease?: boolean;
  leaseESigned?: boolean;
  leaseTemplate?: { id: string; name: string } | null;
  finalBillInvoiceId?: string | null;
  finalBillInvoiceNumber?: string | null;
  finalBillSkippedReason?: string | null;
  /** Phase 15: the application converted into this tenancy, when created via Make tenant. */
  applicantId?: string | null;
  /** Phase 13: when the lease runs out (not a move-out). */
  leaseEndDate?: string | null;
  /** Phase 13: scheduled rent changes not applied yet, earliest first. */
  rentChanges?: { id: string; effectivePeriod: string; newRent: number; note: string | null }[];
  tenant: TenantRef;
  unit: { id: string; number: string; property: CodedRef };
  createdAt: string;
  updatedAt: string;
}

export interface FundRef {
  id: string;
  name: string;
  kind: FundKind;
}

export interface FundBudget {
  id: string;
  fundId: string;
  year: number;
  amount: number;
  basis: ApportionBasis;
  everyMonths: 1 | 3;
  unitTypeAmounts: Record<string, number> | null;
  chargeTypeId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Fund {
  id: string;
  propertyId: string;
  name: string;
  kind: FundKind;
  status: RecordStatus;
  balance: number;
  budgets: FundBudget[];
  createdAt: string;
  updatedAt: string;
}

export interface FundStatementEntry {
  id: string;
  date: string;
  kind: 'CONTRIBUTION' | 'EXPENSE' | 'ADJUSTMENT';
  description: string;
  amount: number;
  balance: number;
  invoiceId: string | null;
  invoiceNumber: string | null;
  unitNumber: string | null;
  paymentId: string | null;
  paymentNumber: string | null;
  expenseId: string | null;
  expenseName: string | null;
  memo: string | null;
  createdAt: string;
}

export interface FundStatement {
  fund: { id: string; name: string; kind: FundKind; status: RecordStatus };
  property: CodedRef;
  from: string;
  to: string;
  openingBalance: number;
  entries: FundStatementEntry[];
  totals: { contributions: number; expenses: number; adjustments: number };
  closingBalance: number;
}

export interface LevySummary {
  id: string;
  propertyId: string;
  fundId: string;
  fund: FundRef;
  name: string;
  reason: string | null;
  total: number;
  basis: ApportionBasis;
  unitTypeAmounts: Record<string, number> | null;
  instalments: number;
  firstIssueOn: string;
  chargeTypeId: string | null;
  status: LevyStatus;
  issuedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  ownerCount: number;
  billedAmount: number;
  collectedAmount: number;
  billedChargesCount: number;
  totalChargesCount: number;
  waitingOwnerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LevyScheduleRow {
  id: string;
  number: number;
  issueOn: string;
  totalAmount: number;
  unitCount: number;
  billedCount: number;
  waitingOwnerCount: number;
}

export interface LevyUnitRow {
  unitId: string;
  unitNumber: string;
  /** True when the unit has a current owner, even if `owner` is hidden (no tenants:view). */
  hasOwner: boolean;
  owner: {
    tenancyId: string;
    tenantId: string;
    code: string;
    firstName: string;
    lastName: string;
    companyName?: string | null;
  } | null;
  share: number;
  billed: number;
  paid: number;
  outstanding: number;
  waitingOwnerCount: number;
  charges: {
    id: string;
    instalmentNumber: number;
    issueOn: string;
    amount: number;
    invoiceId: string | null;
    invoiceNumber: string | null;
    invoiceStatus: string | null;
    billedAt: string | null;
    waitingForOwner: boolean;
  }[];
}

export interface LevyDetail extends LevySummary {
  schedule: LevyScheduleRow[];
  units: LevyUnitRow[];
}

export interface LevyPreview {
  propertyId: string;
  fundId: string;
  name: string;
  basis: ApportionBasis;
  instalments: number;
  firstIssueOn: string;
  total: number;
  dates: string[];
  instalmentTotals: number[];
  rows: {
    unitId: string;
    unitNumber: string;
    weight: number | null;
    shareBps: number | null;
    share: number;
    instalments: number[];
  }[];
}

export interface EstateDocument {
  id: string;
  propertyId: string;
  property: CodedRef;
  title: string;
  category: EstateDocumentCategory;
  uploadId: string;
  contentType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
}

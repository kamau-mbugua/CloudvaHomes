/**
 * Report shapes from the phase 6 API contract (docs/plans/2026-10-27-phase-6-expenses-reports.md).
 * Every amount is integer cents; `rate` and `collectionRate` are 0–1, or null with
 * nothing to divide by. Periods are `YYYY-MM`, days `YYYY-MM-DD`.
 */

import type { CodedRef, TenantRef } from '../portfolio/types';

export interface OccupancyFigures {
  units: number;
  occupied: number;
  notice: number;
  vacant: number;
  unavailable: number;
  rate: number | null;
}

export interface TrendPoint {
  period: string;
  invoiced: number;
  collected: number;
  expenses: number;
}

export interface DashboardPropertyBreakdown extends OccupancyFigures {
  property: CodedRef;
  invoiced: number;
  collected: number;
  expenses: number;
  net: number;
}

export interface Dashboard {
  period: string;
  propertyId?: string | null;
  /** Today — arrears and occupancy are as of now, whatever the month. */
  asOf?: string;
  invoiced: number;
  collected: number;
  collectionRate: number | null;
  arrears: number;
  expenses: number;
  net: number;
  occupancy: OccupancyFigures;
  /** null for people who can't see reconciliation. */
  unmatchedMpesa: number | null;
  /** `overdue` is past-due only; not-yet-due balances are left out. */
  topOverdue: { tenant: TenantRef; overdue: number; oldestDueDate: string }[];
  /** The "Needs attention" list: only kinds with something to do, in display order. */
  actions: ActionItem[];
  /** 12 months, oldest first. */
  trend: TrendPoint[];
  /** Per-property breakdown when in consolidated portfolio mode. */
  byProperty?: DashboardPropertyBreakdown[];
}

export interface PnlFigures {
  invoiced: { rent: number; charges: number; moveIn: number; other: number; total: number };
  collected: number;
  /** Every category key, plus `total`. */
  expenses: Record<string, number> & { total: number };
  net: number;
}

export interface PnlReport {
  from: string;
  to: string;
  rows: (PnlFigures & { property: CodedRef })[];
  totals: PnlFigures;
}

export interface AgingFigures {
  current: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90plus: number;
  total: number;
  credit: number;
}

export interface ArrearsReport {
  asOf: string;
  rows: (AgingFigures & {
    tenant: TenantRef;
    isOwner?: boolean;
    units: string[];
    oldestDueDate?: string | null;
  })[];
  totals: AgingFigures;
}

export interface OccupancyReport {
  rows: (OccupancyFigures & {
    property: CodedRef;
    vacantUnits: { id: string; number: string; vacantSince: string | null }[];
  })[];
  totals: OccupancyFigures;
}

export type ActionKind =
  | 'INVOICE_RUN_PENDING'
  | 'UNMATCHED_PAYMENTS'
  | 'OVERDUE_TENANTS'
  | 'MOVE_OUTS_THIS_WEEK'
  | 'NOTICE_ENDING'
  | 'FINAL_BILLS_PENDING'
  | 'DEPOSIT_REFUNDS_PENDING'
  | 'APPROVALS_PENDING'
  | 'DEPOSIT_DISPUTES'
  | 'WORK_ORDERS_OVERDUE'
  | 'LEASES_EXPIRING'
  | 'FUND_BUDGET_MISSING';

export interface ActionItem {
  kind: ActionKind;
  count: number;
  /** Minor units; only on OVERDUE_TENANTS. */
  amount?: number;
  propertyId?: string;
  fundId?: string;
}

/** GET /reports/rental-income-tax (phase 13): residential rent received in a month. */
export interface MriReport {
  period: string;
  rateBps: number;
  dueDate: string;
  rows: {
    landlordId: string | null;
    landlordName: string;
    kraPin: string | null;
    grossRentReceived: number;
    rateBps: number;
    taxDue: number;
    dueDate: string;
  }[];
  totals: { grossRentReceived: number; taxDue: number };
}

export interface VacancyFunnelFigures {
  enquiries: number;
  viewingsBooked: number;
  viewingsAttended: number;
  applied: number;
  approved: number;
  converted: number;
}

export interface VacancyReportUnitRow {
  unit: { id: string; number: string };
  property: CodedRef;
  status: 'ACTIVE' | 'INACTIVE';
  daysVacant: number;
  vacantNow: boolean;
}

export interface VacancyReportItem {
  id: string;
  unit: { id: string; number: string };
  property: CodedRef;
  title: string;
  status: 'DRAFT' | 'PUBLISHED' | 'CLOSED';
  opened: string;
  closed: string | null;
  closeReason: 'TENANCY_STARTED' | 'WITHDRAWN' | null;
  daysOpen: number;
  daysToLet: number | null;
  funnel: VacancyFunnelFigures;
}

export interface VacancyReport {
  from: string;
  to: string;
  units: VacancyReportUnitRow[];
  vacancies: VacancyReportItem[];
  sources: Record<string, number>;
  totals: {
    units: number;
    averageDaysVacant: number;
    vacancies: number;
    medianDaysToLet: number | null;
    funnel: VacancyFunnelFigures;
    sources: Record<string, number>;
  };
}

export interface WithholdingTaxRow {
  id: string;
  number: string;
  paidOn: string | null;
  vendorId: string;
  vendorName: string;
  kraPin: string | null;
  propertyId: string;
  propertyName: string;
  gross: number;
  rateBps: number;
  withheld: number;
  net: number;
  paidMethod: string | null;
  paidReference: string | null;
}

export interface WithholdingTaxReport {
  period: string;
  rows: WithholdingTaxRow[];
  totals: {
    gross: number;
    withheld: number;
    net: number;
  };
}

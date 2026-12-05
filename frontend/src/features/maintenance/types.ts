export interface MaintenanceRequestItem {
  id: string;
  number: string;
  code: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';
  title: string;
  description: string;
  photoUploadIds: string[];
  resolutionNote: string | null;
  resolvedAt: string | null;
  tenantRating?: { stars: number; comment: string | null; ratedAt: string } | null;
  createdAt: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string; floor: number } | null;
  plannedJob?: { id: string; title: string } | null;
  plannedFor?: string | null;
  tenant: {
    id: string;
    code: string;
    name: string;
    phone: string;
    email: string | null;
  } | null;
  expense: {
    id: string;
    name: string;
    amount: number;
    incurredOn: string;
  } | null;
  /** Phase 18: who's doing it, since when, and whether it's past its response time. */
  vendor?: { id: string; name: string; phone: string } | null;
  assignedAt?: string | null;
  /** Phase 19: vendor repair link & vendor completion report. */
  hasVendorLink?: boolean;
  vendorNote?: string | null;
  vendorPhotoUploadIds?: string[];
  vendorCompletedAt?: string | null;
  workOrders?: { total: number; open: number };
  overdue?: boolean;
  canResolve: boolean;
  canCancel: boolean;
  canConvertToExpense: boolean;
}

export type WorkOrderStatus =
  | 'DRAFT'
  | 'SENT'
  | 'QUOTED'
  | 'APPROVED'
  | 'IN_PROGRESS'
  | 'DONE'
  | 'VERIFIED'
  | 'PAID'
  | 'CANCELLED';

export interface WorkOrderQuoteLineItem {
  id?: string;
  position: number;
  description: string;
  quantity: string;
  unitAmount: number;
  amount: number;
}

export interface WorkOrderUpdateItem {
  id: string;
  actor: 'STAFF' | 'VENDOR' | 'LANDLORD';
  user?: { id: string; name: string } | null;
  fromStatus: WorkOrderStatus | null;
  toStatus: WorkOrderStatus | null;
  note: string | null;
  photoUploadIds: string[];
  createdAt: string;
}

export type WorkOrderLandlordApprovalStatus = 'PENDING' | 'APPROVED' | 'DECLINED';

export interface WorkOrderLandlordApprovalInfo {
  status: WorkOrderLandlordApprovalStatus;
  amount: number | null;
  requestedAt: string | null;
  requestedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  decisionNote: string | null;
  decidedBy: { id: string; name: string } | null;
  recordedBy: { id: string; name: string } | null;
}

export type WorkOrderPayer = 'OWNER' | 'TENANT' | 'FUND';
export type VendorBillStatus = 'UNPAID' | 'PAID' | 'VOID';
export type VendorBillPaidMethod = 'MPESA' | 'BANK' | 'CASH' | 'CHEQUE';
export type VendorPayoutMethod = 'BANK' | 'MPESA' | 'CHEQUE';

export interface VendorPayoutSummary {
  method: VendorPayoutMethod;
  masked: string | null;
  updatedAt: string | null;
}

export interface VendorPayoutDetails {
  method: VendorPayoutMethod;
  bankName?: string;
  branch?: string;
  accountName?: string;
  accountNumber?: string;
  phone?: string;
  payeeName?: string;
  masked: string | null;
  updatedAt: string | null;
}

export interface VendorBillWithholding {
  rateBps: number | null;
  amount: number;
  exemptReason: string | null;
}

export type VendorBillPayoutState = 'PENDING' | 'SUCCESS' | 'FAILED' | 'UNCERTAIN';

export interface VendorBillPayoutSummary {
  state: VendorBillPayoutState;
  amount: number;
  maskedPhone: string;
  receipt: string | null;
  resultDesc: string | null;
  createdAt: string;
}

export interface WorkOrderBillSummary {
  id: string;
  number: string;
  amount: number;
  netAmount?: number;
  withholding?: VendorBillWithholding;
  payer: WorkOrderPayer;
  status: VendorBillStatus;
  expenseId: string;
  fundId: string | null;
  fund: { id: string; name: string } | null;
  tenantInvoiceId: string | null;
  tenantInvoice: {
    id: string;
    number: string;
    status: string;
    total: number;
    creditedAmount: number;
  } | null;
  tenantAmount: number | null;
  paidOn: string | null;
  paidMethod: VendorBillPaidMethod | null;
  paidReference: string | null;
  paidAt: string | null;
  payout?: VendorBillPayoutSummary | null;
  canSendPayout?: boolean;
  canResolvePayout?: boolean;
}

export interface VendorBillItem extends WorkOrderBillSummary {
  workOrderId: string;
  workOrder: {
    id: string;
    number: string;
    status: WorkOrderStatus;
    maintenanceRequestId: string;
    verifiedAt: string | null;
  };
  vendor: {
    id: string;
    name: string;
    phone: string;
    kraPin?: string | null;
    payout: VendorPayoutSummary | null;
  };
  property: { id: string; code: string; name: string };
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
  canPay: boolean;
  canVoid: boolean;
}

export interface WorkOrderItem {
  id: string;
  number: string;
  maintenanceRequestId: string;
  status: WorkOrderStatus;
  instructions: string | null;
  quoteRequired: boolean;
  agreedAmount: number | null;
  quoteTotal: number | null;
  quoteNote: string | null;
  quotedAt: string | null;
  quotePhotoUploadIds: string[];
  approvedAmount: number | null;
  approvedAt: string | null;
  approvedById: string | null;
  landlordApproval?: WorkOrderLandlordApprovalInfo | null;
  photoUploadIds: string[];
  sentAt: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  doneAt: string | null;
  doneNote: string | null;
  verifiedAt: string | null;
  verifiedById: string | null;
  cancelledAt: string | null;
  cancelledById: string | null;
  cancelReason: string | null;
  declinedByVendor: boolean;
  createdAt: string;
  updatedAt: string;
  tenancyId?: string | null;
  property?: { id: string; code: string; name: string; mode: 'RENTAL' | 'ESTATE' | 'SECTIONAL' };
  vendor: {
    id: string;
    name: string;
    phone: string;
    kraPin?: string | null;
    payout?: VendorPayoutSummary | null;
  };
  bill?: WorkOrderBillSummary | null;
  quoteLines: WorkOrderQuoteLineItem[];
  updates: WorkOrderUpdateItem[];
  hasLink: boolean;
  vendorRating?: number | null;
  vendorRatingNote?: string | null;
  canRateVendor?: boolean;
  needsApprover?: boolean;
  needsLandlordApproval?: boolean;
  canRecordLandlordApproval?: boolean;
  canEdit: boolean;
  canSend: boolean;
  canApproveQuote: boolean;
  canRejectQuote: boolean;
  canVerify: boolean;
  canSendBack: boolean;
  canCancel: boolean;
  canManageLink: boolean;
  vendorNotified?: boolean;
}

export interface PublicWorkOrder {
  number: string;
  status: WorkOrderStatus;
  quoteRequired: boolean;
  agreedAmount: number | null;
  approvedAmount: number | null;
  instructions: string | null;
  doneAt: string | null;
  doneNote: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  declinedByVendor: boolean;
  request: {
    number: string;
    title: string;
    description: string;
    category: string;
    priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
    photoUploadIds: string[];
  };
  property: { name: string; location: string | null };
  unit: { number: string; floor: number } | null;
  place?: string;
  organization: { name: string; phone: string };
  vendor: { name: string };
  quote: {
    lines: WorkOrderQuoteLineItem[];
    total: number;
    note: string | null;
    photoUploadIds: string[];
    quotedAt: string | null;
  } | null;
  updates: Omit<WorkOrderUpdateItem, 'user'>[];
  photoUploadIds: string[];
  canAccept: boolean;
  canDecline: boolean;
  canQuote: boolean;
  canStart: boolean;
  canUpdate: boolean;
  canDone: boolean;
  canUploadPhoto: boolean;
}

export interface PublicVendorJob {
  number: string;
  title: string;
  description: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';
  property: { name: string; location: string | null };
  unit: { number: string; floor: number } | null;
  organization: { name: string; phone: string };
  vendor: { name: string } | null;
  photoUploadIds: string[];
  vendorNote: string | null;
  vendorPhotoUploadIds: string[];
  vendorCompletedAt: string | null;
}

export const MAINTENANCE_CATEGORIES: Record<string, string> = {
  PLUMBING: 'Plumbing',
  ELECTRICAL: 'Electrical',
  APPLIANCE: 'Appliance',
  CARPENTRY: 'Carpentry',
  PAINTING: 'Painting',
  PEST_CONTROL: 'Pest control',
  STRUCTURAL: 'Structural',
  OTHER: 'Other',
};

export const MAINTENANCE_PRIORITIES: Record<string, string> = {
  LOW: 'Low',
  MEDIUM: 'Medium',
  HIGH: 'High',
  URGENT: 'Urgent',
};

export const MAINTENANCE_STATUSES: Record<string, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Resolved',
  CANCELLED: 'Cancelled',
};

export interface VendorRatingsSummary {
  staff: { average: number | null; count: number };
  tenant: { average: number | null; count: number };
}

/** Phase 18 (first step): someone maintenance jobs can be sent to. */
export interface Vendor {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  trades: string[];
  propertyIds?: string[];
  notes: string | null;
  kraPin?: string | null;
  payout?: VendorPayoutSummary | null;
  ratings?: VendorRatingsSummary;
  active: boolean;
  openJobs?: number;
  createdAt: string;
}

export interface PlannedJobItem {
  id: string;
  property: { id: string; code: string; name: string };
  unit: { id: string; number: string } | null;
  title: string;
  description: string;
  category: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  vendor: { id: string; name: string; phone: string; active: boolean } | null;
  instructions: string | null;
  quoteRequired: boolean;
  agreedAmount: number | null;
  autoSend: boolean;
  everyMonths: number;
  dayOfMonth: number;
  nextDue: string;
  endDate: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  requestsCount: number;
  lastRequest: {
    id: string;
    number: string;
    status: string;
    plannedFor: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlannedRunSummary {
  created: number;
  skipped: number;
  sent: number;
  drafted: number;
}

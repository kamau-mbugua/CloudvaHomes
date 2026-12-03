import { formatDateOnly, formatDateOnlyOrNull } from '../../common/dates/date-only.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { balanceOf } from '../billing/billing-math.js';
import type {
  PublicApplicantDto,
  PublicBookingDto,
  PublicInvoiceDto,
  PublicMaintenanceRequestDto,
  PublicPaymentChannelDto,
  PublicPaymentDto,
  PublicPropertyDto,
  PublicRemittanceDto,
  PublicTenancyDto,
  PublicTenantDto,
  PublicUnitDto,
  PublicVacancyDto,
} from './public-api.dto.js';

export const PROPERTY_PUBLIC_SELECT = {
  id: true,
  code: true,
  name: true,
  location: true,
  county: true,
  floors: true,
  use: true,
  mode: true,
  restrictAmenitiesAfterDays: true,
  landlordId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.PropertySelect;

export const UNIT_PUBLIC_SELECT = {
  id: true,
  propertyId: true,
  unitTypeId: true,
  categoryId: true,
  number: true,
  floor: true,
  sizeSqft: true,
  rentAmount: true,
  description: true,
  featureIds: true,
  status: true,
  readiness: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UnitSelect;

export const TENANT_PUBLIC_SELECT = {
  id: true,
  code: true,
  firstName: true,
  lastName: true,
  companyName: true,
  phone: true,
  email: true,
  creditBalance: true,
  remindersOff: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.TenantSelect;

export const TENANCY_PUBLIC_SELECT = {
  id: true,
  unitId: true,
  tenantId: true,
  kind: true,
  quotaBps: true,
  status: true,
  rentAmount: true,
  depositHeld: true,
  billingDay: true,
  startDate: true,
  endDate: true,
  leaseEndDate: true,
  noticeGivenAt: true,
  noticeSource: true,
  noticeDays: true,
  noticeEndsOn: true,
  moveOutReason: true,
  finalBillInvoiceId: true,
  createdAt: true,
  updatedAt: true,
  unit: { select: { propertyId: true } },
} satisfies Prisma.TenancySelect;

export const INVOICE_PUBLIC_SELECT = {
  id: true,
  number: true,
  propertyId: true,
  unitId: true,
  tenantId: true,
  tenancyId: true,
  kind: true,
  period: true,
  status: true,
  issueDate: true,
  dueDate: true,
  total: true,
  amountPaid: true,
  creditedAmount: true,
  lateFeeForId: true,
  voidedAt: true,
  voidReason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.InvoiceSelect;

export const PAYMENT_PUBLIC_SELECT = {
  id: true,
  number: true,
  tenantId: true,
  tenancyId: true,
  channelId: true,
  method: true,
  amount: true,
  unallocated: true,
  reference: true,
  paidBy: true,
  receivedAt: true,
  reversesId: true,
  reversalReason: true,
  createdAt: true,
  reversedBy: { select: { id: true } },
} satisfies Prisma.PaymentSelect;

export const PAYMENT_CHANNEL_PUBLIC_SELECT = {
  id: true,
  name: true,
  kind: true,
  status: true,
  propertyIds: true,
} satisfies Prisma.PaymentChannelSelect;

export const VACANCY_PUBLIC_SELECT = {
  id: true,
  propertyId: true,
  unitId: true,
  status: true,
  title: true,
  description: true,
  rentAmount: true,
  availableFrom: true,
  bedrooms: true,
  bathrooms: true,
  features: true,
  furnished: true,
  publishedAt: true,
  closedAt: true,
  closeReason: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.VacancySelect;

export const BOOKING_PUBLIC_SELECT = {
  id: true,
  code: true,
  propertyId: true,
  unitId: true,
  listingId: true,
  guestId: true,
  status: true,
  source: true,
  checkIn: true,
  checkOut: true,
  guests: true,
  total: true,
  dueNow: true,
  amountPaid: true,
  amountRefunded: true,
  amountWrittenOff: true,
  balanceDueOn: true,
  holdExpiresAt: true,
  requestExpiresAt: true,
  cancelledAt: true,
  cancelledBy: true,
  cancelReason: true,
  checkedInAt: true,
  checkedOutAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BookingSelect;

export const MAINTENANCE_PUBLIC_SELECT = {
  id: true,
  number: true,
  propertyId: true,
  unitId: true,
  tenancyId: true,
  tenantId: true,
  vendorId: true,
  expenseId: true,
  category: true,
  priority: true,
  status: true,
  title: true,
  description: true,
  resolutionNote: true,
  vendorNote: true,
  assignedAt: true,
  vendorCompletedAt: true,
  resolvedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.MaintenanceRequestSelect;

export const APPLICANT_PUBLIC_SELECT = {
  id: true,
  propertyId: true,
  unitId: true,
  vacancyId: true,
  name: true,
  phone: true,
  email: true,
  moveInDate: true,
  source: true,
  status: true,
  appliedAt: true,
  approvedAt: true,
  convertedAt: true,
  closedAt: true,
  tenancyId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ApplicantSelect;

export const REMITTANCE_PUBLIC_SELECT = {
  id: true,
  number: true,
  landlordId: true,
  period: true,
  direction: true,
  collections: true,
  commission: true,
  expenses: true,
  adjustments: true,
  net: true,
  cutoff: true,
  status: true,
  approvedAt: true,
  paidAt: true,
  method: true,
  reference: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.RemittanceSelect;

type PropertyPublicRow = Prisma.PropertyGetPayload<{ select: typeof PROPERTY_PUBLIC_SELECT }>;
type UnitPublicRow = Prisma.UnitGetPayload<{ select: typeof UNIT_PUBLIC_SELECT }>;
type TenantPublicRow = Prisma.TenantGetPayload<{ select: typeof TENANT_PUBLIC_SELECT }>;
type TenancyPublicRow = Prisma.TenancyGetPayload<{ select: typeof TENANCY_PUBLIC_SELECT }>;
type InvoicePublicRow = Prisma.InvoiceGetPayload<{ select: typeof INVOICE_PUBLIC_SELECT }>;
type PaymentPublicRow = Prisma.PaymentGetPayload<{ select: typeof PAYMENT_PUBLIC_SELECT }>;
type PaymentChannelPublicRow = Prisma.PaymentChannelGetPayload<{
  select: typeof PAYMENT_CHANNEL_PUBLIC_SELECT;
}>;
type VacancyPublicRow = Prisma.VacancyGetPayload<{ select: typeof VACANCY_PUBLIC_SELECT }>;
type BookingPublicRow = Prisma.BookingGetPayload<{ select: typeof BOOKING_PUBLIC_SELECT }>;
type MaintenancePublicRow = Prisma.MaintenanceRequestGetPayload<{
  select: typeof MAINTENANCE_PUBLIC_SELECT;
}>;
type ApplicantPublicRow = Prisma.ApplicantGetPayload<{ select: typeof APPLICANT_PUBLIC_SELECT }>;
type RemittancePublicRow = Prisma.RemittanceGetPayload<{ select: typeof REMITTANCE_PUBLIC_SELECT }>;

const isoOrNull = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toPublicProperty(r: PropertyPublicRow): PublicPropertyDto {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    location: r.location,
    county: r.county,
    floors: r.floors,
    use: r.use,
    mode: r.mode,
    restrictAmenitiesAfterDays: r.restrictAmenitiesAfterDays,
    landlordId: r.landlordId,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicUnit(r: UnitPublicRow): PublicUnitDto {
  return {
    id: r.id,
    propertyId: r.propertyId,
    unitTypeId: r.unitTypeId,
    categoryId: r.categoryId,
    number: r.number,
    floor: r.floor,
    sizeSqft: r.sizeSqft,
    rentAmount: r.rentAmount,
    currency: 'KES',
    description: r.description,
    featureIds: r.featureIds,
    status: r.status,
    readiness: r.readiness,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicTenant(r: TenantPublicRow): PublicTenantDto {
  return {
    id: r.id,
    code: r.code,
    firstName: r.firstName,
    lastName: r.lastName,
    companyName: r.companyName,
    phone: r.phone,
    email: r.email,
    creditBalance: r.creditBalance,
    currency: 'KES',
    remindersOff: r.remindersOff,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicTenancy(r: TenancyPublicRow): PublicTenancyDto {
  return {
    id: r.id,
    propertyId: r.unit.propertyId,
    unitId: r.unitId,
    tenantId: r.tenantId,
    kind: r.kind,
    quotaBps: r.quotaBps,
    status: r.status,
    rentAmount: r.rentAmount,
    depositHeld: r.depositHeld,
    currency: 'KES',
    billingDay: r.billingDay,
    startDate: formatDateOnly(r.startDate),
    endDate: formatDateOnlyOrNull(r.endDate),
    leaseEndDate: formatDateOnlyOrNull(r.leaseEndDate),
    noticeGivenAt: isoOrNull(r.noticeGivenAt),
    noticeSource: r.noticeSource,
    noticeDays: r.noticeDays,
    noticeEndsOn: formatDateOnlyOrNull(r.noticeEndsOn),
    moveOutReason: r.moveOutReason,
    finalBillInvoiceId: r.finalBillInvoiceId,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicInvoice(r: InvoicePublicRow): PublicInvoiceDto {
  return {
    id: r.id,
    number: r.number,
    propertyId: r.propertyId,
    unitId: r.unitId,
    tenantId: r.tenantId,
    tenancyId: r.tenancyId,
    kind: r.kind,
    period: r.period,
    status: r.status,
    issueDate: formatDateOnly(r.issueDate),
    dueDate: formatDateOnly(r.dueDate),
    total: r.total,
    amountPaid: r.amountPaid,
    creditedAmount: r.creditedAmount,
    balance: r.status === 'VOID' ? 0n : balanceOf(r),
    currency: 'KES',
    lateFeeForId: r.lateFeeForId,
    voidedAt: isoOrNull(r.voidedAt),
    voidReason: r.voidReason,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicPayment(r: PaymentPublicRow): PublicPaymentDto {
  return {
    id: r.id,
    number: r.number,
    tenantId: r.tenantId,
    tenancyId: r.tenancyId,
    channelId: r.channelId,
    method: r.method,
    amount: r.amount,
    unallocated: r.unallocated,
    currency: 'KES',
    reference: r.reference,
    paidBy: r.paidBy,
    receivedAt: formatDateOnly(r.receivedAt),
    reversesId: r.reversesId,
    reversedById: r.reversedBy?.id ?? null,
    reversalReason: r.reversalReason,
    createdAt: r.createdAt.toISOString(),
  };
}

export function toPublicPaymentChannel(r: PaymentChannelPublicRow): PublicPaymentChannelDto {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    status: r.status,
    propertyIds: r.propertyIds,
  };
}

export function toPublicVacancy(r: VacancyPublicRow): PublicVacancyDto {
  return {
    id: r.id,
    propertyId: r.propertyId,
    unitId: r.unitId,
    status: r.status,
    title: r.title,
    description: r.description,
    rentAmount: r.rentAmount,
    currency: 'KES',
    availableFrom: formatDateOnly(r.availableFrom),
    bedrooms: r.bedrooms,
    bathrooms: r.bathrooms,
    features: r.features,
    furnished: r.furnished,
    publishedAt: isoOrNull(r.publishedAt),
    closedAt: isoOrNull(r.closedAt),
    closeReason: r.closeReason,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicBooking(r: BookingPublicRow): PublicBookingDto {
  return {
    id: r.id,
    code: r.code,
    propertyId: r.propertyId,
    unitId: r.unitId,
    listingId: r.listingId,
    guestId: r.guestId,
    status: r.status,
    source: r.source,
    checkIn: formatDateOnly(r.checkIn),
    checkOut: formatDateOnly(r.checkOut),
    guests: r.guests,
    total: r.total,
    dueNow: r.dueNow,
    amountPaid: r.amountPaid,
    amountRefunded: r.amountRefunded,
    amountWrittenOff: r.amountWrittenOff,
    currency: 'KES',
    balanceDueOn: formatDateOnlyOrNull(r.balanceDueOn),
    holdExpiresAt: isoOrNull(r.holdExpiresAt),
    requestExpiresAt: isoOrNull(r.requestExpiresAt),
    cancelledAt: isoOrNull(r.cancelledAt),
    cancelledBy: r.cancelledBy,
    cancelReason: r.cancelReason,
    checkedInAt: isoOrNull(r.checkedInAt),
    checkedOutAt: isoOrNull(r.checkedOutAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicMaintenanceRequest(r: MaintenancePublicRow): PublicMaintenanceRequestDto {
  return {
    id: r.id,
    number: r.number,
    propertyId: r.propertyId,
    unitId: r.unitId,
    tenancyId: r.tenancyId,
    tenantId: r.tenantId,
    vendorId: r.vendorId,
    expenseId: r.expenseId,
    category: r.category,
    priority: r.priority,
    status: r.status,
    title: r.title,
    description: r.description,
    resolutionNote: r.resolutionNote,
    vendorNote: r.vendorNote,
    assignedAt: isoOrNull(r.assignedAt),
    vendorCompletedAt: isoOrNull(r.vendorCompletedAt),
    resolvedAt: isoOrNull(r.resolvedAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicApplicant(r: ApplicantPublicRow): PublicApplicantDto {
  return {
    id: r.id,
    propertyId: r.propertyId,
    unitId: r.unitId,
    vacancyId: r.vacancyId,
    name: r.name,
    phone: r.phone,
    email: r.email,
    moveInDate: formatDateOnlyOrNull(r.moveInDate),
    source: r.source,
    status: r.status,
    appliedAt: isoOrNull(r.appliedAt),
    approvedAt: isoOrNull(r.approvedAt),
    convertedAt: isoOrNull(r.convertedAt),
    closedAt: isoOrNull(r.closedAt),
    tenancyId: r.tenancyId,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toPublicRemittance(r: RemittancePublicRow): PublicRemittanceDto {
  return {
    id: r.id,
    number: r.number,
    landlordId: r.landlordId,
    period: r.period,
    direction: r.direction,
    collections: r.collections,
    commission: r.commission,
    expenses: r.expenses,
    adjustments: r.adjustments,
    net: r.net,
    cutoff: r.cutoff.toISOString(),
    status: r.status,
    approvedAt: isoOrNull(r.approvedAt),
    paidAt: formatDateOnlyOrNull(r.paidAt),
    method: r.method,
    reference: r.reference,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

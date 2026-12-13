import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import type {
  ApplicantSource,
  ApplicantStatus,
  PayoutMethod,
  RemittanceDirection,
  RemittanceStatus,
} from '../../generated/prisma/client.js';
import { IsPeriod } from '../billing/billing.dto.js';
import {
  MAINTENANCE_CATEGORIES,
  MAINTENANCE_PRIORITIES,
  type MaintenanceCategoryValue,
  type MaintenancePriorityValue,
} from '../maintenance/maintenance.dto.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';

export const PUBLIC_APPLICANT_SOURCES: readonly ApplicantSource[] = [
  'WEBSITE',
  'WHATSAPP',
  'FACEBOOK',
  'WAITLIST',
  'EMBED',
  'WALK_IN',
  'PHONE',
  'REFERRAL',
  'OTHER',
] as const;

export const PUBLIC_APPLICANT_STATUSES: readonly ApplicantStatus[] = [
  'ENQUIRY',
  'VIEWING',
  'APPLIED',
  'APPROVED',
  'CONVERTED',
  'REJECTED',
  'WITHDRAWN',
] as const;

export const PUBLIC_REMITTANCE_STATUSES: readonly RemittanceStatus[] = [
  'DRAFT',
  'APPROVED',
  'SENDING',
  'PAID',
  'CANCELLED',
] as const;

export const PUBLIC_DEFAULT_LIMIT = 50;
export const PUBLIC_MAX_LIMIT = 100;

// ───────────────────────────── Query DTOs ─────────────────────────────

export class PublicCursorQueryDto {
  @ApiPropertyOptional({
    description:
      'Opaque base64url cursor from a previous response (`nextCursor`). Returns items strictly after that cursor in ascending `id` order.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: PUBLIC_MAX_LIMIT,
    default: PUBLIC_DEFAULT_LIMIT,
    description: 'Maximum number of records to return (1–100, default 50).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PUBLIC_MAX_LIMIT)
  limit: number = PUBLIC_DEFAULT_LIMIT;
}

export class PublicUpdatedListQueryDto extends PublicCursorQueryDto {
  @ApiPropertyOptional({
    description: 'ISO-8601 timestamp; returns records with `updatedAt >= updatedSince`.',
    example: '2026-12-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  updatedSince?: string;
}

export class PublicUnitsQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Filter units belonging to this property.' })
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

export class PublicTenanciesQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Filter tenancies for this unit.' })
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter tenancies for this tenant.' })
  @IsOptional()
  @IsUUID()
  tenantId?: string;
}

export class PublicInvoicesQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Filter invoices for this tenancy.' })
  @IsOptional()
  @IsUUID()
  tenancyId?: string;
}

export class PublicPaymentsQueryDto extends PublicCursorQueryDto {
  @ApiPropertyOptional({
    description:
      'ISO-8601 timestamp; returns payments with `createdAt >= createdSince` (payments are immutable and have no `updatedAt`).',
    example: '2026-12-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  createdSince?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter payments for this tenant.' })
  @IsOptional()
  @IsUUID()
  tenantId?: string;
}

export class PublicMaintenanceQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Filter maintenance requests for this property.',
  })
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

export class PublicApplicantsQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({
    enum: PUBLIC_APPLICANT_STATUSES,
    description: 'Filter applicants by lifecycle status.',
  })
  @IsOptional()
  @IsIn(PUBLIC_APPLICANT_STATUSES)
  status?: ApplicantStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter applicants for this property.' })
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter applicants for this vacancy.' })
  @IsOptional()
  @IsUUID()
  vacancyId?: string;
}

export class PublicRemittancesQueryDto extends PublicUpdatedListQueryDto {
  @ApiPropertyOptional({
    enum: PUBLIC_REMITTANCE_STATUSES,
    description: 'Filter remittances by status.',
  })
  @IsOptional()
  @IsIn(PUBLIC_REMITTANCE_STATUSES)
  status?: RemittanceStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'Filter remittances for this landlord.' })
  @IsOptional()
  @IsUUID()
  landlordId?: string;

  @IsPeriod({ optional: true })
  @IsOptional()
  period?: string;
}

// ───────────────────────────── Error Envelope ─────────────────────────────

export class PublicErrorDetailDto {
  @ApiPropertyOptional({ example: 'limit' })
  field?: string;

  @ApiProperty({ example: 'limit must not be greater than 100' })
  message!: string;
}

export class PublicErrorBodyDto {
  @ApiProperty({ example: 'API_KEY_INVALID' })
  code!: string;

  @ApiProperty({ example: 'Invalid KodiHQ API key' })
  message!: string;

  @ApiPropertyOptional({ type: [PublicErrorDetailDto] })
  details?: PublicErrorDetailDto[];
}

export class PublicErrorEnvelopeDto {
  @ApiProperty({ type: PublicErrorBodyDto })
  error!: PublicErrorBodyDto;

  @ApiProperty({ type: String, nullable: true, example: 'req_01950f12' })
  requestId!: string | null;
}

// ───────────────────────────── Resource Shapes ─────────────────────────────

export class PublicPropertyDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'KIL' })
  code!: string;

  @ApiProperty({ example: 'Kilimani Heights' })
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  location!: string | null;

  @ApiProperty({ type: String, nullable: true })
  county!: string | null;

  @ApiProperty({ type: Number })
  floors!: number;

  @ApiProperty({ enum: ['RESIDENTIAL', 'COMMERCIAL'] })
  use!: 'RESIDENTIAL' | 'COMMERCIAL';

  @ApiProperty({ enum: ['RENTAL', 'ESTATE', 'SECTIONAL'] })
  mode!: 'RENTAL' | 'ESTATE' | 'SECTIONAL';

  @ApiProperty({ type: Number, nullable: true })
  restrictAmenitiesAfterDays!: number | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  landlordId!: string | null;

  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] })
  status!: 'ACTIVE' | 'INACTIVE';

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicUnitDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  unitTypeId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  categoryId!: string | null;

  @ApiProperty({ example: 'A4' })
  number!: string;

  @ApiProperty({ type: Number })
  floor!: number;

  @ApiProperty({ type: Number, nullable: true })
  sizeSqft!: number | null;

  @ApiProperty({
    type: Number,
    description: 'Default rent in integer minor units (cents).',
    example: 2500000,
  })
  rentAmount!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: [String], description: 'Unit feature UUIDs.' })
  featureIds!: string[];

  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] })
  status!: 'ACTIVE' | 'INACTIVE';

  @ApiProperty({ enum: ['READY', 'NEEDS_CLEANING', 'UNDER_REPAIR'], nullable: true })
  readiness!: 'READY' | 'NEEDS_CLEANING' | 'UNDER_REPAIR' | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicTenantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'T00042' })
  code!: string;

  @ApiProperty({ example: 'Grace' })
  firstName!: string;

  @ApiProperty({ example: 'Wanjiku' })
  lastName!: string;

  @ApiProperty({ type: String, nullable: true })
  companyName!: string | null;

  @ApiProperty({ example: '+254712345678' })
  phone!: string;

  @ApiProperty({ type: String, nullable: true })
  email!: string | null;

  @ApiProperty({
    type: Number,
    description: 'Unallocated credit held for this tenant in integer minor units (cents).',
    example: 0,
  })
  creditBalance!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty()
  remindersOff!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicTenancyDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ format: 'uuid' })
  unitId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ enum: ['OCCUPANCY', 'OWNERSHIP'] })
  kind!: 'OCCUPANCY' | 'OWNERSHIP';

  @ApiProperty({ type: Number, nullable: true })
  quotaBps!: number | null;

  @ApiProperty({ enum: ['ACTIVE', 'NOTICE', 'ENDED'] })
  status!: 'ACTIVE' | 'NOTICE' | 'ENDED';

  @ApiProperty({
    type: Number,
    description: 'Recurring rent in integer minor units (cents).',
    example: 2500000,
  })
  rentAmount!: bigint;

  @ApiProperty({
    type: Number,
    description: 'Deposit currently held in integer minor units (cents).',
    example: 2500000,
  })
  depositHeld!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ minimum: 1, maximum: 28 })
  billingDay!: number;

  @ApiProperty({ example: '2026-01-01', description: 'YYYY-MM-DD' })
  startDate!: string;

  @ApiProperty({ type: String, nullable: true, example: '2026-12-31', description: 'YYYY-MM-DD' })
  endDate!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '2026-12-31', description: 'YYYY-MM-DD' })
  leaseEndDate!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  noticeGivenAt!: string | null;

  @ApiProperty({ enum: ['TENANT', 'STAFF'], nullable: true })
  noticeSource!: 'TENANT' | 'STAFF' | null;

  @ApiProperty({ type: Number, nullable: true })
  noticeDays!: number | null;

  @ApiProperty({ type: String, nullable: true, description: 'YYYY-MM-DD' })
  noticeEndsOn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  moveOutReason!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  finalBillInvoiceId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicInvoiceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'INV-2026-000123' })
  number!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ format: 'uuid' })
  unitId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  tenancyId!: string;

  @ApiProperty({ enum: ['MONTHLY', 'MOVE_IN', 'ADHOC', 'LATE_FEE'] })
  kind!: 'MONTHLY' | 'MOVE_IN' | 'ADHOC' | 'LATE_FEE';

  @ApiProperty({ example: '2026-12' })
  period!: string;

  @ApiProperty({ enum: ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID'] })
  status!: 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';

  @ApiProperty({ example: '2026-12-01', description: 'YYYY-MM-DD' })
  issueDate!: string;

  @ApiProperty({ example: '2026-12-08', description: 'YYYY-MM-DD' })
  dueDate!: string;

  @ApiProperty({ type: Number, description: 'Invoice total in integer minor units (cents).' })
  total!: bigint;

  @ApiProperty({ type: Number, description: 'Amount paid in integer minor units (cents).' })
  amountPaid!: bigint;

  @ApiProperty({ type: Number, description: 'Credited amount in integer minor units (cents).' })
  creditedAmount!: bigint;

  @ApiProperty({
    type: Number,
    description: 'Remaining balance owing in integer minor units (cents); 0 when VOID.',
  })
  balance!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  lateFeeForId!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  voidedAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  voidReason!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicPaymentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'RCT-2026-000012' })
  number!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  tenancyId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  channelId!: string | null;

  @ApiProperty({
    enum: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT', 'CASH', 'CHEQUE', 'DEPOSIT'],
  })
  method!: 'MPESA_PAYBILL' | 'MPESA_TILL' | 'BANK_ACCOUNT' | 'CASH' | 'CHEQUE' | 'DEPOSIT';

  @ApiProperty({
    type: Number,
    description:
      'Payment amount in integer minor units (cents). Reversal entries (`reversesId` non-null) have a negative `amount`.',
    example: 2500000,
  })
  amount!: bigint;

  @ApiProperty({
    type: Number,
    description: 'Unallocated portion of this payment in integer minor units (cents).',
    example: 0,
  })
  unallocated!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ type: String, nullable: true })
  reference!: string | null;

  @ApiProperty({ type: String, nullable: true })
  paidBy!: string | null;

  @ApiProperty({ example: '2026-12-01', description: 'YYYY-MM-DD' })
  receivedAt!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  reversesId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  reversedById!: string | null;

  @ApiProperty({ type: String, nullable: true })
  reversalReason!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class PublicVacancyDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ format: 'uuid' })
  unitId!: string;

  @ApiProperty({ enum: ['DRAFT', 'PUBLISHED', 'CLOSED'] })
  status!: 'DRAFT' | 'PUBLISHED' | 'CLOSED';

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({
    type: Number,
    description: 'Advertised monthly rent in integer minor units (cents).',
  })
  rentAmount!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ example: '2026-12-15', description: 'YYYY-MM-DD' })
  availableFrom!: string;

  @ApiProperty({ type: Number, nullable: true })
  bedrooms!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bathrooms!: number | null;

  @ApiProperty({ type: [String] })
  features!: string[];

  @ApiProperty()
  furnished!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  publishedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  closedAt!: string | null;

  @ApiProperty({ enum: ['TENANCY_STARTED', 'WITHDRAWN'], nullable: true })
  closeReason!: 'TENANCY_STARTED' | 'WITHDRAWN' | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicBookingDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'B00012' })
  code!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ format: 'uuid' })
  unitId!: string;

  @ApiProperty({ format: 'uuid' })
  listingId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  guestId!: string | null;

  @ApiProperty({
    enum: [
      'HELD',
      'REQUESTED',
      'CONFIRMED',
      'CHECKED_IN',
      'COMPLETED',
      'EXPIRED',
      'DECLINED',
      'CANCELLED',
      'NO_SHOW',
    ],
  })
  status!:
    | 'HELD'
    | 'REQUESTED'
    | 'CONFIRMED'
    | 'CHECKED_IN'
    | 'COMPLETED'
    | 'EXPIRED'
    | 'DECLINED'
    | 'CANCELLED'
    | 'NO_SHOW';

  @ApiProperty({ enum: ['SITE', 'HOST'] })
  source!: 'SITE' | 'HOST' | 'CHANNEL';

  @ApiProperty({ example: '2026-12-10', description: 'YYYY-MM-DD' })
  checkIn!: string;

  @ApiProperty({ example: '2026-12-14', description: 'YYYY-MM-DD' })
  checkOut!: string;

  @ApiProperty({ type: Number })
  guests!: number;

  @ApiProperty({
    type: Number,
    description: 'Total booking amount in integer minor units (cents).',
  })
  total!: bigint;

  @ApiProperty({
    type: Number,
    description: 'Deposit/immediate amount due at booking in integer minor units (cents).',
  })
  dueNow!: bigint;

  @ApiProperty({ type: Number, description: 'Amount paid so far in integer minor units (cents).' })
  amountPaid!: bigint;

  @ApiProperty({ type: Number, description: 'Amount refunded in integer minor units (cents).' })
  amountRefunded!: bigint;

  @ApiProperty({ type: Number, description: 'Amount written off in integer minor units (cents).' })
  amountWrittenOff!: bigint;

  @ApiProperty({ enum: ['KES'], example: 'KES' })
  currency!: 'KES';

  @ApiProperty({ type: String, nullable: true, description: 'YYYY-MM-DD' })
  balanceDueOn!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  holdExpiresAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  requestExpiresAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelledAt!: string | null;

  @ApiProperty({ type: String, nullable: true })
  cancelledBy!: string | null;

  @ApiProperty({ type: String, nullable: true })
  cancelReason!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  checkedInAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  checkedOutAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicMaintenanceRequestDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'MNT-2026-000001' })
  number!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  unitId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  tenancyId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  tenantId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  vendorId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  expenseId!: string | null;

  @ApiProperty({
    enum: [
      'PLUMBING',
      'ELECTRICAL',
      'APPLIANCE',
      'CARPENTRY',
      'PAINTING',
      'PEST_CONTROL',
      'STRUCTURAL',
      'OTHER',
    ],
  })
  category!:
    | 'PLUMBING'
    | 'ELECTRICAL'
    | 'APPLIANCE'
    | 'CARPENTRY'
    | 'PAINTING'
    | 'PEST_CONTROL'
    | 'STRUCTURAL'
    | 'OTHER';

  @ApiProperty({ enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] })
  priority!: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

  @ApiProperty({ enum: ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'] })
  status!: 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CANCELLED';

  @ApiProperty()
  title!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: String, nullable: true })
  resolutionNote!: string | null;

  @ApiProperty({ type: String, nullable: true })
  vendorNote!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  assignedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  vendorCompletedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  resolvedAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

// ───────────────────────────── Response Envelopes ─────────────────────────────

export class PublicPropertyListResponseDto {
  @ApiProperty({ type: [PublicPropertyDto] })
  data!: PublicPropertyDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicPropertyDetailResponseDto {
  @ApiProperty({ type: PublicPropertyDto })
  data!: PublicPropertyDto;
}

export class PublicUnitListResponseDto {
  @ApiProperty({ type: [PublicUnitDto] })
  data!: PublicUnitDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicUnitDetailResponseDto {
  @ApiProperty({ type: PublicUnitDto })
  data!: PublicUnitDto;
}

export class PublicTenantListResponseDto {
  @ApiProperty({ type: [PublicTenantDto] })
  data!: PublicTenantDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicTenantDetailResponseDto {
  @ApiProperty({ type: PublicTenantDto })
  data!: PublicTenantDto;
}

export class PublicTenancyListResponseDto {
  @ApiProperty({ type: [PublicTenancyDto] })
  data!: PublicTenancyDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicTenancyDetailResponseDto {
  @ApiProperty({ type: PublicTenancyDto })
  data!: PublicTenancyDto;
}

export class PublicInvoiceListResponseDto {
  @ApiProperty({ type: [PublicInvoiceDto] })
  data!: PublicInvoiceDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicInvoiceDetailResponseDto {
  @ApiProperty({ type: PublicInvoiceDto })
  data!: PublicInvoiceDto;
}

export class PublicPaymentListResponseDto {
  @ApiProperty({ type: [PublicPaymentDto] })
  data!: PublicPaymentDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicPaymentDetailResponseDto {
  @ApiProperty({ type: PublicPaymentDto })
  data!: PublicPaymentDto;
}

export class PublicVacancyListResponseDto {
  @ApiProperty({ type: [PublicVacancyDto] })
  data!: PublicVacancyDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicVacancyDetailResponseDto {
  @ApiProperty({ type: PublicVacancyDto })
  data!: PublicVacancyDto;
}

export class PublicBookingListResponseDto {
  @ApiProperty({ type: [PublicBookingDto] })
  data!: PublicBookingDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicBookingDetailResponseDto {
  @ApiProperty({ type: PublicBookingDto })
  data!: PublicBookingDto;
}

export class PublicMaintenanceRequestListResponseDto {
  @ApiProperty({ type: [PublicMaintenanceRequestDto] })
  data!: PublicMaintenanceRequestDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicMaintenanceRequestDetailResponseDto {
  @ApiProperty({ type: PublicMaintenanceRequestDto })
  data!: PublicMaintenanceRequestDto;
}

// ───────────────────────────── Payment Channels & Write Inputs ─────────────────────────────

export class PublicPaymentChannelDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'Paybill 522522' })
  name!: string;

  @ApiProperty({
    enum: ['MPESA_PAYBILL', 'MPESA_TILL', 'BANK_ACCOUNT', 'CASH', 'CHEQUE'],
  })
  kind!: 'MPESA_PAYBILL' | 'MPESA_TILL' | 'BANK_ACCOUNT' | 'CASH' | 'CHEQUE';

  @ApiProperty({ enum: ['ACTIVE', 'INACTIVE'] })
  status!: 'ACTIVE' | 'INACTIVE';

  @ApiProperty({
    type: [String],
    description: 'Property UUIDs covered by this channel; empty means all properties.',
  })
  propertyIds!: string[];
}

export class PublicPaymentChannelListResponseDto {
  @ApiProperty({ type: [PublicPaymentChannelDto] })
  data!: PublicPaymentChannelDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicPaymentAllocationInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  invoiceId!: string;

  @IsMinorAmount({ description: 'Amount to allocate to this invoice in integer minor units (> 0)' })
  amount!: number;
}

export class PublicCreatePaymentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  channelId!: string;

  @IsMinorAmount({ description: 'Amount received in integer minor units (cents, > 0)' })
  amount!: number;

  @IsDateOnly({ description: 'Date the payment was received (YYYY-MM-DD, not in the future)' })
  receivedAt!: string;

  @ApiPropertyOptional({ example: 'QJK3X7YB2M', description: 'M-Pesa code, cheque or slip number' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  reference?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  paidBy?: string;

  @ApiPropertyOptional({
    type: [PublicPaymentAllocationInputDto],
    description: 'Optional explicit invoice allocations; omit to allocate oldest due first.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => PublicPaymentAllocationInputDto)
  allocations?: PublicPaymentAllocationInputDto[];

  @ApiPropertyOptional({
    default: true,
    description: 'Whether to send the tenant a payment receipt (default true).',
  })
  @IsOptional()
  @IsBoolean()
  notifyTenant?: boolean;
}

export class PublicCreateMaintenanceRequestDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  unitId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  tenantId?: string;

  @ApiPropertyOptional({ enum: MAINTENANCE_CATEGORIES })
  @IsOptional()
  @IsIn(MAINTENANCE_CATEGORIES)
  category?: MaintenanceCategoryValue;

  @ApiPropertyOptional({ enum: MAINTENANCE_PRIORITIES })
  @IsOptional()
  @IsIn(MAINTENANCE_PRIORITIES)
  priority?: MaintenancePriorityValue;

  @ApiProperty({ minLength: 3, maxLength: 160 })
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title!: string;

  @ApiProperty({ minLength: 3, maxLength: 2000 })
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  description!: string;
}

// ───────────────────────────── Applicants & Remittances (slice 4) ─────────────────────────────

export class PublicApplicantDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  propertyId!: string;

  @ApiProperty({ format: 'uuid' })
  unitId!: string;

  @ApiProperty({ format: 'uuid' })
  vacancyId!: string;

  @ApiProperty({ example: 'Amina Hassan' })
  name!: string;

  @ApiProperty({ example: '+254722000111' })
  phone!: string;

  @ApiProperty({ type: String, nullable: true, example: 'amina@example.com' })
  email!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '2026-12-15' })
  moveInDate!: string | null;

  @ApiProperty({ enum: PUBLIC_APPLICANT_SOURCES })
  source!: ApplicantSource;

  @ApiProperty({ enum: PUBLIC_APPLICANT_STATUSES })
  status!: ApplicantStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  appliedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  approvedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  convertedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  closedAt!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  tenancyId!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicApplicantListResponseDto {
  @ApiProperty({ type: [PublicApplicantDto] })
  data!: PublicApplicantDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicApplicantDetailResponseDto {
  @ApiProperty({ type: PublicApplicantDto })
  data!: PublicApplicantDto;
}

export class PublicRemittanceDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'REM-2026-000031' })
  number!: string;

  @ApiProperty({ format: 'uuid' })
  landlordId!: string;

  @ApiProperty({ example: '2026-12' })
  period!: string;

  @ApiProperty({ enum: ['TO_LANDLORD', 'FROM_LANDLORD'] })
  direction!: RemittanceDirection;

  @ApiProperty({ type: Number, description: 'Integer minor units (cents).' })
  collections!: bigint;

  @ApiProperty({ type: Number, description: 'Integer minor units (cents).' })
  commission!: bigint;

  @ApiProperty({ type: Number, description: 'Integer minor units (cents).' })
  expenses!: bigint;

  @ApiProperty({ type: Number, description: 'Integer minor units (cents).' })
  adjustments!: bigint;

  @ApiProperty({ type: Number, description: 'Integer minor units (cents).' })
  net!: bigint;

  @ApiProperty({ format: 'date-time' })
  cutoff!: string;

  @ApiProperty({ enum: PUBLIC_REMITTANCE_STATUSES })
  status!: RemittanceStatus;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  approvedAt!: string | null;

  @ApiProperty({ type: String, nullable: true, example: '2026-12-03' })
  paidAt!: string | null;

  @ApiProperty({ enum: ['BANK', 'MPESA', 'CHEQUE'], nullable: true })
  method!: PayoutMethod | null;

  @ApiProperty({ type: String, nullable: true, example: 'RCP1XYZ01' })
  reference!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class PublicRemittanceListResponseDto {
  @ApiProperty({ type: [PublicRemittanceDto] })
  data!: PublicRemittanceDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;
}

export class PublicRemittanceDetailResponseDto {
  @ApiProperty({ type: PublicRemittanceDto })
  data!: PublicRemittanceDto;
}

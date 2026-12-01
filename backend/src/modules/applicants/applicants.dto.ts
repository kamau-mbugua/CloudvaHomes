import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';
import { APPLICANT_DOCUMENT_KINDS, INCOME_RANGES } from './application-rules.js';

export const STAFF_APPLICANT_SOURCES = [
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

export const APPLICANT_STATUS_FILTERS = [
  'ENQUIRY',
  'VIEWING',
  'APPLIED',
  'APPROVED',
  'CONVERTED',
  'REJECTED',
  'WITHDRAWN',
  'CLOSED',
] as const;

export const VIEWING_STATUS_FILTERS = ['BOOKED', 'ATTENDED', 'NO_SHOW', 'CANCELLED'] as const;

export class ViewingSlotInputDto {
  @ApiProperty({ minimum: 0, maximum: 6, description: '0 = Sunday … 6 = Saturday' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(6)
  weekday!: number;

  @ApiProperty({ example: '10:00' })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, { message: 'startTime must be HH:mm' })
  startTime!: string;

  @ApiProperty({ example: '12:00' })
  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, { message: 'endTime must be HH:mm' })
  endTime!: string;

  @ApiProperty({ enum: [15, 30, 45, 60] })
  @Type(() => Number)
  @IsIn([15, 30, 45, 60])
  slotMinutes!: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  capacity?: number;
}

export class SaveViewingSlotsDto {
  @ApiProperty({ type: [ViewingSlotInputDto] })
  @IsArray()
  @ArrayMaxSize(14)
  @ValidateNested({ each: true })
  @Type(() => ViewingSlotInputDto)
  slots!: ViewingSlotInputDto[];
}

export class ListApplicantsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: APPLICANT_STATUS_FILTERS })
  @IsOptional()
  @IsIn(APPLICANT_STATUS_FILTERS)
  status?: (typeof APPLICANT_STATUS_FILTERS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  vacancyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ description: 'Matches name or phone' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class CreateApplicantDto {
  @ApiProperty()
  @IsUUID()
  vacancyId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiProperty()
  @IsString()
  @MinLength(7)
  @MaxLength(20)
  phone!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ enum: STAFF_APPLICANT_SOURCES })
  @IsIn(STAFF_APPLICANT_SOURCES)
  source!: (typeof STAFF_APPLICANT_SOURCES)[number];

  @IsDateOnly({ optional: true })
  @IsOptional()
  moveInDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;
}

export class CreateApplicantNoteDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  body!: string;
}

export class CloseApplicantDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class BookStaffViewingDto {
  @ApiProperty({ example: '2026-12-09T07:30:00.000Z' })
  @IsISO8601()
  startsAt!: string;
}

export class ListViewingsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'ISO timestamp or YYYY-MM-DD (Nairobi day start)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  from?: string;

  @ApiPropertyOptional({ description: 'ISO timestamp or YYYY-MM-DD (Nairobi day end)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: VIEWING_STATUS_FILTERS })
  @IsOptional()
  @IsIn(VIEWING_STATUS_FILTERS)
  status?: (typeof VIEWING_STATUS_FILTERS)[number];
}

export class CancelViewingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class UploadApplicantDocumentDto {
  @ApiPropertyOptional({ enum: APPLICANT_DOCUMENT_KINDS })
  @IsOptional()
  @IsString()
  kind?: string;
}

/**
 * Public application body. Fields are optional at the pipe layer so unknown/expired/used tokens
 * always answer 404 first and rate-limit accounting runs before field-level 422 validation.
 */
export class SubmitPublicApplicationDto {
  @ApiProperty()
  @IsOptional()
  @IsString()
  firstName?: string;

  @ApiProperty()
  @IsOptional()
  @IsString()
  lastName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  email?: string;

  @ApiProperty()
  @IsOptional()
  @IsString()
  idNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  employer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  occupation?: string;

  @ApiProperty({ enum: INCOME_RANGES })
  @IsOptional()
  @IsString()
  incomeRange?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  currentLandlordName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  currentLandlordPhone?: string;

  @ApiProperty({ minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  occupants?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  moveInDate?: string;

  @ApiProperty()
  @IsOptional()
  @IsBoolean()
  consent?: boolean;
}

export class ConvertApplicantDto {
  @IsDateOnly({ description: 'Move-in date (YYYY-MM-DD)' })
  startDate!: string;

  @IsMinorAmount({ optional: true, description: "Monthly rent; defaults to the vacancy's rent" })
  @IsOptional()
  rentAmount?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 28 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(28)
  billingDay?: number;

  @IsMinorAmount({ optional: true, description: 'Opening deposit already held' })
  @IsOptional()
  depositHeld?: number;

  @IsDateOnly({ optional: true, description: 'Optional lease end date (YYYY-MM-DD)' })
  @IsOptional()
  leaseEndDate?: string;

  @ApiPropertyOptional({ description: 'Issue the move-in invoice (default true when eligible)' })
  @IsOptional()
  @IsBoolean()
  issueMoveInInvoice?: boolean;
}

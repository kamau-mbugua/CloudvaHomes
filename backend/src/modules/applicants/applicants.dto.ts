import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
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

export const STAFF_APPLICANT_SOURCES = [
  'WEBSITE',
  'WHATSAPP',
  'FACEBOOK',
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

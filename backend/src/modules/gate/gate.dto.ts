import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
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
import { PaginationQueryDto } from '../../common/http/pagination.js';

export const VISITOR_PASS_STATUSES = ['ACTIVE', 'CANCELLED'] as const;
export type VisitorPassStatusValue = (typeof VISITOR_PASS_STATUSES)[number];

export class RepeatScheduleDto {
  @ApiProperty({ type: [Number], description: 'ISO weekdays 1 (Mon) to 7 (Sun)' })
  @IsArray()
  days!: number[];

  @ApiProperty({ description: 'Start time HH:MM (Nairobi, 00:00–23:59)' })
  @IsString()
  from!: string;

  @ApiProperty({ description: 'End time HH:MM (Nairobi, 00:00–24:00)' })
  @IsString()
  to!: string;
}

export class CreateVisitorPassDto {
  @ApiPropertyOptional({
    description: 'Required only when the resident has more than one eligible unit',
  })
  @IsOptional()
  @IsUUID()
  unitId?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  visitorName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(7)
  @MaxLength(24)
  visitorPhone!: string;

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateOnly()
  validFrom!: string;

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateOnly()
  validTo!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxEntries?: number;

  @ApiPropertyOptional({ type: RepeatScheduleDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RepeatScheduleDto)
  repeat?: RepeatScheduleDto;
}

export class CreateStaffRepeatingPassDto {
  @ApiProperty()
  @IsUUID()
  unitId!: string;

  @ApiProperty({ description: 'Current resident (Tenant) of the unit' })
  @IsUUID()
  tenantId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  visitorName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(7)
  @MaxLength(24)
  visitorPhone!: string;

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateOnly()
  validFrom!: string;

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateOnly()
  validTo!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  maxEntries?: number;

  @ApiProperty({ type: RepeatScheduleDto })
  @IsObject()
  @ValidateNested()
  @Type(() => RepeatScheduleDto)
  repeat!: RepeatScheduleDto;
}

export class GateCheckDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiPropertyOptional({ description: '6-digit gate code' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional({ description: 'Scanned QR content or raw token' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  qrToken?: string;
}

export class GateEntryDto {
  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional vehicle registration plate (max 15 chars)',
  })
  @IsOptional()
  @IsString()
  plate?: string | null;
}

export class GateInsideQueryDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;
}

export class ListVisitorPassesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: VISITOR_PASS_STATUSES })
  @IsOptional()
  @IsIn(VISITOR_PASS_STATUSES)
  status?: VisitorPassStatusValue;
}

export class ListGateEventsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsOptional()
  @IsDateOnly()
  date?: string;
}

export class CreateWalkInDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiProperty()
  @IsUUID()
  unitId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  visitorName!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  visitorPhone?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional vehicle plate (max 15 chars)' })
  @IsOptional()
  @IsString()
  plate?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'Optional reason (max 80 chars)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reason?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional WALK_IN_PHOTO upload id (when visitor photos are enabled)',
  })
  @IsOptional()
  @IsUUID()
  photoUploadId?: string | null;
}

export class DecideWalkInDto {
  @ApiProperty({ description: 'true to admit, false to refuse' })
  @IsBoolean()
  admit!: boolean;
}

export class GatePropertyQueryDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;
}

export class ListWalkInsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsOptional()
  @IsDateOnly()
  date?: string;
}

export class GateInsideAtQueryDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiProperty({ description: 'ISO-8601 date-time with timezone offset or Z (not in future)' })
  @IsString()
  at!: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';

  @ApiPropertyOptional({ maxLength: 200, description: 'Reason for CSV export (stored in audit)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class GateDailyReportQueryDto {
  @ApiProperty({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsDateOnly()
  from!: string;

  @ApiProperty({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsDateOnly()
  to!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';

  @ApiPropertyOptional({ maxLength: 200, description: 'Reason for CSV export (stored in audit)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class GateLogExportQueryDto {
  @ApiProperty({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsDateOnly()
  from!: string;

  @ApiProperty({ description: 'YYYY-MM-DD (Africa/Nairobi)' })
  @IsDateOnly()
  to!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ maxLength: 200, description: 'Reason for CSV export (stored in audit)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

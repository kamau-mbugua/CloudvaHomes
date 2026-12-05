import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';
import {
  MAINTENANCE_CATEGORIES,
  MAINTENANCE_PRIORITIES,
  type MaintenanceCategoryValue,
  type MaintenancePriorityValue,
} from './maintenance.dto.js';

export const PLANNED_JOB_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type PlannedJobStatusValue = (typeof PLANNED_JOB_STATUSES)[number];

export class ListPlannedJobsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: PLANNED_JOB_STATUSES })
  @IsOptional()
  @IsIn(PLANNED_JOB_STATUSES)
  status?: PlannedJobStatusValue;
}

export class CreatePlannedJobDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsUUID()
  unitId?: string | null;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title!: string;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(4000)
  description!: string;

  @ApiPropertyOptional({ enum: MAINTENANCE_CATEGORIES })
  @IsOptional()
  @IsIn(MAINTENANCE_CATEGORIES)
  category?: MaintenanceCategoryValue;

  @ApiPropertyOptional({ enum: MAINTENANCE_PRIORITIES })
  @IsOptional()
  @IsIn(MAINTENANCE_PRIORITIES)
  priority?: MaintenancePriorityValue;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsUUID()
  vendorId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  quoteRequired?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Minor units (KES × 100)' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsMinorAmount()
  agreedAmount?: number | string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  autoSend?: boolean;

  @ApiProperty({ minimum: 1, maximum: 12 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  everyMonths!: number;

  @ApiProperty({ description: 'YYYY-MM-DD' })
  @IsDateOnly()
  startDate!: string;

  @ApiPropertyOptional({ nullable: true, description: 'YYYY-MM-DD' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsDateOnly()
  endDate?: string | null;
}

export class UpdatePlannedJobDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsUUID()
  unitId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ enum: MAINTENANCE_CATEGORIES })
  @IsOptional()
  @IsIn(MAINTENANCE_CATEGORIES)
  category?: MaintenanceCategoryValue;

  @ApiPropertyOptional({ enum: MAINTENANCE_PRIORITIES })
  @IsOptional()
  @IsIn(MAINTENANCE_PRIORITIES)
  priority?: MaintenancePriorityValue;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsUUID()
  vendorId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  quoteRequired?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Minor units (KES × 100)' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsMinorAmount()
  agreedAmount?: number | string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  autoSend?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  everyMonths?: number;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD' })
  @IsOptional()
  @IsDateOnly()
  nextDue?: string;

  @ApiPropertyOptional({ nullable: true, description: 'YYYY-MM-DD' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsDateOnly()
  endDate?: string | null;

  @ApiPropertyOptional({ enum: PLANNED_JOB_STATUSES })
  @IsOptional()
  @IsIn(PLANNED_JOB_STATUSES)
  status?: PlannedJobStatusValue;
}

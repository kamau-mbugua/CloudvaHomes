import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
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
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';
import { APPORTION_BASES } from './funds.dto.js';

export const LEVY_STATUSES = ['DRAFT', 'ISSUED', 'CANCELLED'] as const;

export class ListLeviesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: LEVY_STATUSES })
  @IsOptional()
  @IsIn(LEVY_STATUSES)
  status?: (typeof LEVY_STATUSES)[number];
}

export class CreateLevyDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiProperty()
  @IsUUID()
  fundId!: string;

  @ApiProperty({ example: 'Borehole Rehabilitation Levy' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsMinorAmount({
    optional: true,
    description: 'Total levy amount in cents (required except for UNIT_TYPE)',
  })
  @IsOptional()
  total?: number;

  @ApiProperty({ enum: APPORTION_BASES })
  @IsIn(APPORTION_BASES)
  basis!: (typeof APPORTION_BASES)[number];

  @ApiPropertyOptional({
    description: 'UNIT_TYPE only: { [unitTypeId]: minorUnitsTotalPerUnit }',
  })
  @IsOptional()
  @IsObject()
  unitTypeAmounts?: Record<string, number>;

  @ApiProperty({ minimum: 1, maximum: 24 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  instalments!: number;

  @IsDateOnly()
  firstIssueOn!: string;
}

export class PreviewLevyDto extends CreateLevyDto {}

export class UpdateLevyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  fundId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;

  @IsMinorAmount({ optional: true })
  @IsOptional()
  total?: number;

  @ApiPropertyOptional({ enum: APPORTION_BASES })
  @IsOptional()
  @IsIn(APPORTION_BASES)
  basis?: (typeof APPORTION_BASES)[number];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsObject()
  unitTypeAmounts?: Record<string, number> | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 24 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  instalments?: number;

  @IsDateOnly({ optional: true })
  @IsOptional()
  firstIssueOn?: string;
}

export class CancelLevyDto {
  @ApiProperty({ example: 'Deferred to next AGM' })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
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
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { IsMinorAmount, MAX_MINOR } from '../portfolio/money.dto.js';

export const FUND_KINDS = ['OPERATING', 'SINKING', 'RESERVE', 'LEVY'] as const;
export const APPORTION_BASES = ['QUOTA', 'FLOOR_AREA', 'EQUAL', 'UNIT_TYPE'] as const;
export const BILL_TO_VALUES = ['OCCUPANT', 'OWNER', 'OCCUPANT_OR_OWNER'] as const;

export class ListFundsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';
}

export class CreateFundDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiProperty({ example: 'Operating Fund' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name!: string;

  @ApiProperty({ enum: FUND_KINDS })
  @IsIn(FUND_KINDS)
  kind!: (typeof FUND_KINDS)[number];
}

export class UpdateFundDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name?: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';

  @ApiPropertyOptional({ description: 'Convenience alias for status = INACTIVE' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  archive?: boolean;
}

export class SaveBudgetDto {
  @IsMinorAmount({
    optional: true,
    description: 'Yearly budget total in cents (required except for UNIT_TYPE)',
  })
  @IsOptional()
  amount?: number;

  @ApiProperty({ enum: APPORTION_BASES })
  @IsIn(APPORTION_BASES)
  basis!: (typeof APPORTION_BASES)[number];

  @ApiPropertyOptional({ enum: [1, 3], default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsIn([1, 3])
  everyMonths?: 1 | 3;

  @ApiPropertyOptional({
    description: 'UNIT_TYPE only: { [unitTypeId]: minorUnitsPerPeriod }',
  })
  @IsOptional()
  @IsObject()
  unitTypeAmounts?: Record<string, number>;

  @ApiPropertyOptional({ description: 'Name for the charge created on first save' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  chargeName?: string;

  @ApiPropertyOptional({ enum: BILL_TO_VALUES, default: 'OWNER' })
  @IsOptional()
  @IsIn(BILL_TO_VALUES)
  billTo?: (typeof BILL_TO_VALUES)[number];
}

export class PreviewBudgetDto extends SaveBudgetDto {
  @ApiPropertyOptional({ description: 'Optional budget year for preview context' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;
}

export class FundAdjustmentDto {
  @ApiProperty({ description: 'Signed cents: + money added to fund, − money deducted' })
  @Type(() => Number)
  @IsInt()
  @Min(-MAX_MINOR)
  @Max(MAX_MINOR)
  amount!: number;

  @IsDateOnly({ optional: true })
  @IsOptional()
  date?: string;

  @ApiProperty({ example: 'Opening balance brought forward' })
  @IsString()
  @MinLength(1)
  @MaxLength(280)
  memo!: string;
}

export class FundStatementQueryDto {
  @ApiPropertyOptional({ description: 'Start date (YYYY-MM-DD) or month (YYYY-MM)' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'End date (YYYY-MM-DD) or month (YYYY-MM)' })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'] })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

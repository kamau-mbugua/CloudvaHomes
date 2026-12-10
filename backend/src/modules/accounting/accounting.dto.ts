import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { AccountType } from '../../generated/prisma/client.js';
import type { ExportFormat, IifDateOrder } from './journal-export.js';

const ACCOUNT_TYPES: readonly AccountType[] = [
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'INCOME',
  'EXPENSE',
] as const;

const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'xlsx', 'pastel', 'iif'] as const;
const IIF_DATE_ORDERS: readonly IifDateOrder[] = ['DMY', 'MDY'] as const;

export class PeriodQueryDto {
  @ApiProperty({ example: '2026-11' })
  @IsString()
  @MaxLength(20)
  period!: string;
}

export class ExportJournalQueryDto {
  @ApiProperty({ example: '2026-11' })
  @IsString()
  @MaxLength(20)
  period!: string;

  @ApiProperty({ enum: EXPORT_FORMATS })
  @IsIn(EXPORT_FORMATS)
  format!: ExportFormat;

  @ApiPropertyOptional({ example: 11, minimum: 1, maximum: 13 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return Number.NaN;
    const s = value.trim();
    return /^-?\d+$/.test(s) ? Number(s) : Number.NaN;
  })
  @IsInt()
  @Min(1)
  @Max(13)
  pastelPeriod?: number;

  @ApiPropertyOptional({ enum: IIF_DATE_ORDERS })
  @IsOptional()
  @IsIn(IIF_DATE_ORDERS)
  dateOrder?: IifDateOrder;
}

export class ChartAccountInputDto {
  @ApiProperty({ example: '4110' })
  @IsString()
  @MaxLength(40)
  code!: string;

  @ApiProperty({ example: 'Water income' })
  @IsString()
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: ACCOUNT_TYPES })
  @IsIn(ACCOUNT_TYPES)
  type!: AccountType;
}

export class AccountMappingInputDto {
  @ApiProperty({ example: 'CHARGE:water' })
  @IsString()
  @MaxLength(120)
  key!: string;

  @ApiProperty({ example: '4110' })
  @IsString()
  @MaxLength(40)
  code!: string;
}

export class PutChartDto {
  @ApiProperty({ type: [ChartAccountInputDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ChartAccountInputDto)
  accounts!: ChartAccountInputDto[];

  @ApiProperty({ type: [AccountMappingInputDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => AccountMappingInputDto)
  mappings!: AccountMappingInputDto[];
}

export class LockPeriodDto {
  @ApiProperty({ example: '2026-10' })
  @IsString()
  @MaxLength(20)
  throughPeriod!: string;
}

export class UnlockPeriodDto {
  @ApiPropertyOptional({ nullable: true, example: '2026-09' })
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  throughPeriod!: string | null;

  @ApiProperty({ example: 'Correcting misclassified repairs expense' })
  @IsString()
  @MaxLength(600)
  reason!: string;
}

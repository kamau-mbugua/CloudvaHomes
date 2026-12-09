import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsString, MaxLength, ValidateNested } from 'class-validator';
import type { AccountType } from '../../generated/prisma/client.js';

const ACCOUNT_TYPES: readonly AccountType[] = [
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'INCOME',
  'EXPENSE',
] as const;

export class PeriodQueryDto {
  @ApiProperty({ example: '2026-11' })
  @IsString()
  @MaxLength(20)
  period!: string;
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

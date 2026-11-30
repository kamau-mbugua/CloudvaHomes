import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../common/dates/date-only.js';
import { IsMinorAmount } from '../../portfolio/money.dto.js';
import { MAX_DEDUCTIONS } from './settlement-math.js';

export const DEDUCTION_KINDS = ['DAMAGE', 'CLEANING', 'UNPAID_INVOICE', 'OTHER'] as const;
export const REFUND_METHODS = ['MPESA', 'BANK', 'CASH', 'CHEQUE'] as const;

export class DepositDeductionDto {
  @ApiProperty({ enum: DEDUCTION_KINDS })
  @IsIn(DEDUCTION_KINDS)
  kind!: (typeof DEDUCTION_KINDS)[number];

  @ApiProperty({ example: 'Broken kitchen tile' })
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  reason!: string;

  @IsMinorAmount({ description: 'Kept from the deposit; more than zero' })
  amount!: number;

  @ApiPropertyOptional({ description: 'UNPAID_INVOICE: the tenant’s open invoice' })
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @ApiPropertyOptional({ description: 'DAMAGE: the move-out inspection area' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  inspectionArea?: string;

  @ApiPropertyOptional({ description: 'One of the tenancy’s move-out inspection photos' })
  @IsOptional()
  @IsUUID()
  photoUploadId?: string;
}

export class SaveDepositSettlementDto {
  @ApiPropertyOptional({ description: 'A note to the tenant' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @ApiProperty({ type: [DepositDeductionDto] })
  @IsArray()
  @ArrayMaxSize(MAX_DEDUCTIONS + 50) // the limit itself is checked with a clear message
  @ValidateNested({ each: true })
  @Type(() => DepositDeductionDto)
  deductions!: DepositDeductionDto[];
}

export class AgreeDepositSettlementDto {
  @ApiProperty({ description: 'The `sentAt` of the statement the tenant was shown' })
  @IsISO8601()
  sentAt!: string;
}

export class DisputeDepositSettlementDto extends AgreeDepositSettlementDto {
  @ApiProperty({ description: 'What the tenant disagrees with (10–1000 characters)' })
  @IsString()
  @MaxLength(2000) // trimmed length is checked with a clear message
  reason!: string;
}

export class ApproveDepositSettlementDto {
  @ApiProperty({ description: 'The `updatedAt` of the statement the approver saw' })
  @IsISO8601()
  updatedAt!: string;

  @ApiPropertyOptional({
    description: 'Required when approving without the tenant’s agreement (10–1000 characters)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNote?: string;
}

export class RecordDepositRefundDto {
  @ApiProperty({ enum: REFUND_METHODS })
  @IsIn(REFUND_METHODS)
  method!: (typeof REFUND_METHODS)[number];

  @ApiProperty({ example: 'QWE1234567', description: 'Payment reference (1–60 characters)' })
  @IsString()
  @MinLength(1)
  @MaxLength(120) // trimmed length is checked with a clear message
  reference!: string;

  @IsDateOnly({ description: 'Date the refund was paid' })
  paidOn!: string;
}

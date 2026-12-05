import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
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
  ValidateNested,
} from 'class-validator';
import { IsMinorAmount, MAX_MINOR } from '../portfolio/money.dto.js';
import { MAX_WORK_ORDER_QUOTE_LINES } from './work-order-math.js';

export class CreateWorkOrderDto {
  @ApiProperty()
  @IsUUID()
  vendorId!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  quoteRequired?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'agreedAmount must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  agreedAmount?: number | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  send?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class UpdateWorkOrderDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  quoteRequired?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'agreedAmount must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  agreedAmount?: number | null;
}

export class SendWorkOrderDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class ApproveWorkOrderQuoteDto {
  @IsMinorAmount({ description: 'The quoteTotal minor units the approver saw' })
  quoteTotal!: number;
}

export class WorkOrderNoteRequiredDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
}

export class WorkOrderOptionalNoteDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export const WORK_ORDER_PAYERS = ['OWNER', 'TENANT', 'FUND'] as const;
export type WorkOrderPayerValue = (typeof WORK_ORDER_PAYERS)[number];

export class VerifyWorkOrderDto extends WorkOrderOptionalNoteDto {
  @ApiPropertyOptional({ enum: WORK_ORDER_PAYERS, default: 'OWNER' })
  @IsOptional()
  @IsIn(WORK_ORDER_PAYERS)
  payer?: WorkOrderPayerValue;

  @ApiPropertyOptional({ description: 'Defaults to approvedAmount; may be lower, never higher' })
  @IsOptional()
  @IsInt({ message: 'billAmount must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  billAmount?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Required when payer is FUND' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  fundId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'TENANT: 1 … billAmount (defaults to billAmount)',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'tenantAmount must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  tenantAmount?: number | null;

  @ApiPropertyOptional({
    description: 'When withholding tax is enabled, mark this bill exempt (requires a reason)',
  })
  @IsOptional()
  @IsBoolean()
  withholdingExempt?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'Required when withholdingExempt is true' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  withholdingExemptReason?: string | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 5,
    description: 'Optional staff rating of the vendor',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  vendorRating?: number;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  vendorRatingNote?: string | null;
}

export class RateWorkOrderDto {
  @ApiProperty({ minimum: 1, maximum: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  stars!: number;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class CancelWorkOrderDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class VendorDeclineWorkOrderDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

export class VendorQuoteLineDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  description!: string;

  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }], example: 1.5 })
  @IsDefined()
  quantity!: number | string;

  @ApiProperty({ example: 100000 })
  @IsInt({ message: 'unitAmount must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  unitAmount!: number;
}

export class VendorQuoteWorkOrderDto {
  @ApiProperty({ type: [VendorQuoteLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_WORK_ORDER_QUOTE_LINES)
  @ValidateNested({ each: true })
  @Type(() => VendorQuoteLineDto)
  lines!: VendorQuoteLineDto[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  photoUploadIds?: string[];
}

export class VendorUpdateWorkOrderDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  photoUploadIds?: string[];
}

export class VendorDoneWorkOrderDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  photoUploadIds?: string[];
}

export const LANDLORD_APPROVAL_DECISIONS = ['APPROVED', 'DECLINED'] as const;
export type LandlordApprovalDecision = (typeof LANDLORD_APPROVAL_DECISIONS)[number];

export class RecordLandlordApprovalDto {
  @ApiProperty({ enum: LANDLORD_APPROVAL_DECISIONS })
  @IsIn(LANDLORD_APPROVAL_DECISIONS)
  decision!: LandlordApprovalDecision;

  @ApiProperty({
    description: 'How the landlord answered (e.g. "Approved by phone with J. Kamau, 4 Dec")',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  note!: string;
}

export const OWNER_WORK_ORDER_STATUSES = ['PENDING', 'DECIDED'] as const;

export class OwnerWorkOrdersQueryDto {
  @ApiPropertyOptional({ enum: OWNER_WORK_ORDER_STATUSES })
  @IsOptional()
  @IsIn(OWNER_WORK_ORDER_STATUSES)
  status?: (typeof OWNER_WORK_ORDER_STATUSES)[number];
}

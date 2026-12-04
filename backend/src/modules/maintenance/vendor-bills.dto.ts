import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';

export const VENDOR_BILL_STATUSES = ['UNPAID', 'PAID', 'VOID'] as const;
export type VendorBillStatusValue = (typeof VENDOR_BILL_STATUSES)[number];

export const VENDOR_BILL_PAID_METHODS = ['MPESA', 'BANK', 'CASH', 'CHEQUE'] as const;
export type VendorBillPaidMethodValue = (typeof VENDOR_BILL_PAID_METHODS)[number];

export class ListVendorBillsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VENDOR_BILL_STATUSES })
  @IsOptional()
  @IsIn(VENDOR_BILL_STATUSES)
  status?: VendorBillStatusValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  vendorId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

export class PayVendorBillDto {
  @IsDateOnly()
  paidOn!: string;

  @ApiProperty({ enum: VENDOR_BILL_PAID_METHODS })
  @IsIn(VENDOR_BILL_PAID_METHODS)
  method!: VendorBillPaidMethodValue;

  @ApiPropertyOptional({ description: 'Required for MPESA and BANK' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  reference?: string;
}

export class VoidVendorBillDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string;
}

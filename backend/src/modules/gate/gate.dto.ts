import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';

export const VISITOR_PASS_STATUSES = ['ACTIVE', 'CANCELLED'] as const;
export type VisitorPassStatusValue = (typeof VISITOR_PASS_STATUSES)[number];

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

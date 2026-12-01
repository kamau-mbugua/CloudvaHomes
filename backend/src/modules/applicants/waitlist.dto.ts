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
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';

export const WAITLIST_SOURCES = [
  'WEBSITE',
  'WHATSAPP',
  'FACEBOOK',
  'WAITLIST',
  'EMBED',
  'WALK_IN',
  'PHONE',
  'REFERRAL',
  'OTHER',
] as const;
export type WaitlistSourceValue = (typeof WAITLIST_SOURCES)[number];

export const WAITLIST_STATUS_FILTERS = ['ACTIVE', 'REMOVED'] as const;
export type WaitlistStatusValue = (typeof WAITLIST_STATUS_FILTERS)[number];

export class PublicJoinWaitlistDto {
  @ApiProperty({ example: 'Jane Wanjiru' })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ example: '0712345678' })
  @IsString()
  @MaxLength(30)
  phone!: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @MaxLength(12)
  code!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(64)
  propertyId?: string | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 10 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  minBedrooms?: number | null;

  @IsMinorAmount({ optional: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  maxRent?: number | null;

  @ApiProperty({ example: true })
  @IsBoolean()
  consent!: boolean;
}

export class ListWaitlistQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: WAITLIST_STATUS_FILTERS })
  @IsOptional()
  @IsIn(WAITLIST_STATUS_FILTERS)
  status?: WaitlistStatusValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

export class CreateStaffWaitlistDto {
  @ApiProperty({ example: 'Jane Wanjiru' })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ example: '0712345678' })
  @IsString()
  @MaxLength(30)
  phone!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  propertyId?: string | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 10 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  minBedrooms?: number | null;

  @IsMinorAmount({ optional: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  maxRent?: number | null;

  @ApiProperty({ enum: WAITLIST_SOURCES })
  @IsIn(WAITLIST_SOURCES)
  source!: WaitlistSourceValue;

  @ApiProperty({ example: true })
  @IsBoolean()
  theyAsked!: boolean;
}

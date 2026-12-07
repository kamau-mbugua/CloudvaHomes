import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;

export class CreateRenewalOfferDto {
  @ApiProperty({ example: '2027-12-31', description: 'New lease end date (YYYY-MM-DD)' })
  @Matches(DATE_ONLY, { message: 'Enter a valid date (YYYY-MM-DD)' })
  newLeaseEndDate!: string;

  @ApiPropertyOptional({
    example: 4800000,
    description: 'Optional new monthly rent in minor units (cents)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  newRent?: number;

  @ApiPropertyOptional({
    example: '2027-01',
    description: 'First billing month for newRent (YYYY-MM); required when newRent is set',
  })
  @IsOptional()
  @Matches(PERIOD, { message: 'Enter a valid month (YYYY-MM)' })
  effectivePeriod?: string;

  @ApiPropertyOptional({ description: 'Optional active LeaseTemplate ID for the renewal' })
  @IsOptional()
  @IsUUID()
  leaseTemplateId?: string;

  @ApiPropertyOptional({ description: 'Optional note to the tenant (max 500 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  message?: string;
}

export class AcceptRenewalOfferDto {
  @ApiPropertyOptional({ description: 'Required (true) when e-signing is off' })
  @IsOptional()
  @IsBoolean()
  consent?: boolean;

  @ApiPropertyOptional({ description: '6-digit SMS code, required when e-signing is off' })
  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(12)
  code?: string;
}

export class DeclineRenewalOfferDto {
  @ApiPropertyOptional({ description: 'Optional reason for declining (max 500 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TalkRenewalOfferDto {
  @ApiPropertyOptional({ description: 'Optional note to staff (max 500 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RenewalRemindersJobDto {
  /** Tests only: the moment to run reminders/expiry as of (defaults to now). */
  @IsOptional()
  @IsISO8601()
  now?: string;
}

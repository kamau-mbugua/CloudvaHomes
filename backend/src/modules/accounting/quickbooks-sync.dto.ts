import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PERIOD } from '../billing/billing-math.js';

export class QuickBooksConnectDto {
  @IsOptional()
  @IsString()
  @Matches(PERIOD, { message: 'syncFrom must be YYYY-MM' })
  syncFrom?: string;
}

export class QuickBooksCallbackDto {
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  code!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  state!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  realmId!: string;
}

export class QuickBooksSettingsDto {
  @IsString()
  @Matches(PERIOD, { message: 'syncFrom must be YYYY-MM' })
  syncFrom!: string;
}

export class AccountLinkItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  code!: string;

  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  externalId!: string | null;
}

export class QuickBooksAccountsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => AccountLinkItemDto)
  links!: AccountLinkItemDto[];
}

export class QuickBooksSyncDto {
  @IsOptional()
  @IsString()
  @Matches(PERIOD, { message: 'period must be YYYY-MM' })
  period?: string;
}

import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import type { GuestIdDocument } from '../../../generated/prisma/client.js';
import { MAX_MINOR } from '../../portfolio/money.dto.js';
import { GUEST_ID_DOCUMENTS } from '../rules/registration.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class PublicAvailabilityQueryDto {
  @Matches(DATE_RE, { message: 'from must be YYYY-MM-DD' })
  from!: string;

  @Matches(DATE_RE, { message: 'to must be YYYY-MM-DD' })
  to!: string;
}

export class PublicAvailableUnitsQueryDto {
  @Matches(DATE_RE, { message: 'checkIn must be YYYY-MM-DD' })
  checkIn!: string;

  @Matches(DATE_RE, { message: 'checkOut must be YYYY-MM-DD' })
  checkOut!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  guests: number = 1;
}

export class PublicQuoteDto {
  @Matches(DATE_RE, { message: 'checkIn must be YYYY-MM-DD' })
  checkIn!: string;

  @Matches(DATE_RE, { message: 'checkOut must be YYYY-MM-DD' })
  checkOut!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  guests!: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;
}

export class PublicVerifyPhoneDto {
  @IsString()
  @MaxLength(30)
  phone!: string;
}

export class PublicCreateBookingDto {
  @IsUUID()
  listingId!: string;

  @Matches(DATE_RE, { message: 'checkIn must be YYYY-MM-DD' })
  checkIn!: string;

  @Matches(DATE_RE, { message: 'checkOut must be YYYY-MM-DD' })
  checkOut!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  guests!: number;

  @IsString()
  @MaxLength(160)
  name!: string;

  @IsString()
  @MaxLength(30)
  phone!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;

  @IsString()
  @MaxLength(12)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;
}

export class PublicBookingPayDto {
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;
}

export class PublicBookingCancelDto {
  @IsString()
  @MaxLength(12)
  code!: string;
}

export class PublicRentQueryDto {
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  bedrooms?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'maxRent must be a whole number of cents' })
  @Min(0)
  @Max(MAX_MINOR)
  maxRent?: number;
}

export class PublicCreateEnquiryDto {
  @IsString()
  @MaxLength(80)
  name!: string;

  @IsString()
  @MaxLength(30)
  phone!: string;

  @IsString()
  @MaxLength(12)
  code!: string;

  @IsOptional()
  @Matches(DATE_RE, { message: 'moveInDate must be YYYY-MM-DD' })
  moveInDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  viewingAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  source?: string;
}

export class PublicRegistrationPersonDto {
  @IsString()
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(GUEST_ID_DOCUMENTS)
  document?: GuestIdDocument | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(8)
  nationality?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  idNumber?: string | null;

  @IsOptional()
  @IsBoolean()
  keepIdNumber?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  photoUploadId?: string | null;
}

export class PublicSaveRegistrationDto {
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(10)
  arrivalTime?: string | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  carPlate?: string | null;

  @IsOptional()
  @IsBoolean()
  rulesAccepted?: boolean;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PublicRegistrationPersonDto)
  people!: PublicRegistrationPersonDto[];
}

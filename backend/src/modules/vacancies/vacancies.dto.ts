import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsDateOnly } from '../../common/dates/date-only.js';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { IsMinorAmount } from '../portfolio/money.dto.js';
import {
  MAX_VACANCY_FEATURE_LENGTH,
  MAX_VACANCY_FEATURES,
  MAX_VACANCY_PHOTOS,
} from './vacancy-rules.js';

export const VACANCY_STATUSES = ['DRAFT', 'PUBLISHED', 'CLOSED'] as const;
export type VacancyStatusValue = (typeof VACANCY_STATUSES)[number];

export class ListVacanciesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: VACANCY_STATUSES })
  @IsOptional()
  @IsIn(VACANCY_STATUSES)
  status?: VacancyStatusValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  unitId?: string;
}

export class CreateVacancyDto {
  @ApiProperty()
  @IsUUID()
  unitId!: string;

  @ApiProperty({ example: 'Spacious 2-bedroom apartment in Kilimani' })
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  title!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(3000)
  description?: string | null;

  @IsMinorAmount({ optional: true })
  @IsOptional()
  rentAmount?: number;

  @IsDateOnly({ optional: true })
  @IsOptional()
  availableFrom?: string;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 20 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(20)
  bedrooms?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 20 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(20)
  bathrooms?: number | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_VACANCY_FEATURES)
  @IsString({ each: true })
  @MaxLength(MAX_VACANCY_FEATURE_LENGTH, { each: true })
  features?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  furnished?: boolean;
}

export class UpdateVacancyDto {
  @ApiPropertyOptional({ example: 'Spacious 2-bedroom apartment in Kilimani' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  title?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(3000)
  description?: string | null;

  @IsMinorAmount({ optional: true })
  @IsOptional()
  rentAmount?: number;

  @IsDateOnly({ optional: true })
  @IsOptional()
  availableFrom?: string;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 20 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(20)
  bedrooms?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 20 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(20)
  bathrooms?: number | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_VACANCY_FEATURES)
  @IsString({ each: true })
  @MaxLength(MAX_VACANCY_FEATURE_LENGTH, { each: true })
  features?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  furnished?: boolean;
}

export class SaveVacancyPhotosDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(MAX_VACANCY_PHOTOS)
  @IsUUID('all', { each: true })
  uploadIds!: string[];

  @ApiPropertyOptional({
    description: 'Optional captions keyed by uploadId',
    type: 'object',
    additionalProperties: { type: 'string', nullable: true },
  })
  @IsOptional()
  @IsObject()
  captions?: Record<string, string | null>;
}

export class PublishVacancyDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  notifyWaitlist?: boolean;
}

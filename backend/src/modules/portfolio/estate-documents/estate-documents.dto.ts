import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export const ESTATE_DOCUMENT_CATEGORIES = [
  'AGM_MINUTES',
  'ACCOUNTS',
  'RULES',
  'NOTICE',
  'OTHER',
] as const;

export type EstateDocumentCategoryValue = (typeof ESTATE_DOCUMENT_CATEGORIES)[number];

export class ListEstateDocumentsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  propertyId?: string;
}

export class CreateEstateDocumentDto {
  @ApiProperty()
  @IsUUID()
  propertyId!: string;

  @ApiProperty({ minLength: 2, maxLength: 120, example: '2026 AGM Minutes' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title!: string;

  @ApiProperty({ enum: ESTATE_DOCUMENT_CATEGORIES })
  @IsIn(ESTATE_DOCUMENT_CATEGORIES)
  category!: EstateDocumentCategoryValue;

  @ApiProperty()
  @IsUUID()
  uploadId!: string;
}

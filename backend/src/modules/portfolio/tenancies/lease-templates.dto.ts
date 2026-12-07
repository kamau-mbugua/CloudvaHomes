import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsOptional, IsString, IsUUID, ValidateIf } from 'class-validator';

export class ListLeaseTemplatesQueryDto {
  @ApiPropertyOptional({ description: 'Include archived templates in the list' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  includeArchived?: boolean;
}

export class CreateLeaseTemplateDto {
  @ApiProperty({ example: 'Standard Residential Lease' })
  @IsString()
  name!: string;

  @ApiProperty({ type: [String], description: '1–30 numbered clauses (stored without numbers)' })
  @IsArray()
  @IsString({ each: true })
  clauses!: string[];
}

export class UpdateLeaseTemplateDto {
  @ApiProperty({ example: 'Standard Residential Lease' })
  @IsString()
  name!: string;

  @ApiProperty({ type: [String], description: '1–30 numbered clauses (stored without numbers)' })
  @IsArray()
  @IsString({ each: true })
  clauses!: string[];
}

export class SetTenancyLeaseTemplateDto {
  @ApiProperty({
    nullable: true,
    description: 'Lease template id, or null to fall back to the organisation default',
  })
  @ValidateIf((o: SetTenancyLeaseTemplateDto) => o.templateId !== null)
  @IsUUID()
  templateId!: string | null;
}

export class LeasePdfQueryDto {
  @ApiPropertyOptional({
    description: 'Preview the lease PDF using this template id without saving',
  })
  @IsOptional()
  @IsUUID()
  templateId?: string;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsOptional, IsString, IsUUID } from 'class-validator';

export class CreateLeaseAddendumDto {
  @ApiProperty({ example: 'Parking Bay Assignment', description: 'Addendum title (2–80 chars)' })
  @IsString()
  title!: string;

  @ApiProperty({
    type: [String],
    example: ['Parking bay P12 is assigned to {{tenant.name}} for Unit {{unit.number}}.'],
    description: '1–30 clause strings (unmerged, up to 2,000 chars each, 20,000 total)',
  })
  @IsArray()
  @IsString({ each: true })
  clauses!: string[];

  @ApiPropertyOptional({
    example: '2027-01-01',
    description: 'Optional effective date (YYYY-MM-DD, today or later in Nairobi, <= leaseEndDate)',
  })
  @IsOptional()
  @IsString()
  effectiveDate?: string | null;
}

export class AttachAddendumSignedCopyDto {
  @ApiProperty({ description: 'Upload ID of the signed paper addendum scan (LEASE_DOCUMENT)' })
  @IsUUID()
  uploadId!: string;
}

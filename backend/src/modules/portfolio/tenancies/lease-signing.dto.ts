import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateSignatureRequestDto {
  @ApiProperty({ enum: ['LEASE'] })
  @IsIn(['LEASE'])
  kind!: 'LEASE';
}

export class SignLeaseRequestDto {
  @ApiProperty({ description: 'SHA-256 hex hash of the frozen PDF shown to the tenant' })
  @IsString()
  @MinLength(64)
  @MaxLength(64)
  documentSha256!: string;

  @ApiProperty({ description: 'Must be true to confirm electronic signing consent' })
  @IsBoolean()
  consent!: boolean;

  @ApiProperty({ description: 'Tenant typed full name (2–100 characters)' })
  @IsString()
  typedName!: string;

  @ApiProperty({ description: '6-digit SMS code sent to the tenant phone on file' })
  @IsString()
  @MinLength(4)
  @MaxLength(12)
  code!: string;

  @ApiPropertyOptional({ description: 'Optional drawn signature as base64 PNG or data URL' })
  @IsOptional()
  @IsString()
  drawnSignature?: string;
}

export class DeclineLeaseRequestDto {
  @ApiPropertyOptional({ description: 'Optional reason for declining (max 500 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class CountersignLeaseRequestDto {
  @ApiProperty({ description: 'Must be true to confirm counter-signing consent' })
  @IsBoolean()
  consent!: boolean;

  @ApiProperty({ description: 'Staff typed full name (2–100 characters)' })
  @IsString()
  typedName!: string;

  @ApiPropertyOptional({ description: 'Optional drawn signature as base64 PNG or data URL' })
  @IsOptional()
  @IsString()
  drawnSignature?: string;
}

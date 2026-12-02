import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export const BROADCAST_AUDIENCES = ['OCCUPANTS', 'OWNERS', 'EVERYONE'] as const;
export type BroadcastAudienceValue = (typeof BROADCAST_AUDIENCES)[number];

/** Which properties' current tenants or owners get the notice. */
export class BroadcastTargetDto {
  @ApiProperty({ type: [String], description: 'Properties whose current tenants get the notice' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  propertyIds!: string[];

  @ApiPropertyOptional({
    enum: BROADCAST_AUDIENCES,
    default: 'OCCUPANTS',
    description: 'Who receives the notice: occupants, unit owners, or everyone',
  })
  @IsOptional()
  @IsIn(BROADCAST_AUDIENCES)
  audience?: BroadcastAudienceValue;
}

export class BroadcastPreviewDto extends BroadcastTargetDto {
  @ApiPropertyOptional({ description: 'The notice text, to work out the SMS units it needs' })
  @IsOptional()
  @IsString()
  @MaxLength(480)
  text?: string;
}

export class CreateBroadcastDto extends BroadcastTargetDto {
  @ApiProperty({ minLength: 1, maxLength: 480, example: 'Water off Saturday 9am to noon.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(480)
  text!: string;

  @ApiPropertyOptional({ description: 'Also email tenants who have an email address' })
  @IsOptional()
  @IsBoolean()
  alsoEmail?: boolean;
}

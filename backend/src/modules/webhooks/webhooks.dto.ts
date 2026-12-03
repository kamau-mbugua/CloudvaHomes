import {
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/http/pagination.js';
import { MAX_WEBHOOK_DESCRIPTION_LENGTH } from './webhooks.rules.js';

export class CreateWebhookEndpointDto {
  @IsString()
  url!: string;

  @IsArray()
  @IsString({ each: true })
  events!: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_WEBHOOK_DESCRIPTION_LENGTH)
  description?: string | null;
}

export class UpdateWebhookEndpointDto {
  @IsOptional()
  @IsString()
  url?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  events?: string[];

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(MAX_WEBHOOK_DESCRIPTION_LENGTH)
  description?: string | null;
}

export class ListWebhookDeliveriesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['PENDING', 'SUCCEEDED', 'FAILED'])
  status?: 'PENDING' | 'SUCCEEDED' | 'FAILED';
}

export class WebhookSweepJobDto {
  @IsOptional()
  @IsISO8601()
  now?: string;
}

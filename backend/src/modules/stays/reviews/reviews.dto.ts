import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { PaginationQueryDto } from '../../../common/http/pagination.js';
import { REVIEW_REPORT_REASONS, type ReviewReportReasonValue } from '../rules/reviews.js';

export class SubmitReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt({ message: 'Cleanliness must be a whole number from 1 to 5' })
  @Min(1, { message: 'Cleanliness must be from 1 to 5' })
  @Max(5, { message: 'Cleanliness must be from 1 to 5' })
  cleanliness!: number;

  @ApiProperty({ minimum: 1, maximum: 5, example: 4 })
  @IsInt({ message: 'Accuracy must be a whole number from 1 to 5' })
  @Min(1, { message: 'Accuracy must be from 1 to 5' })
  @Max(5, { message: 'Accuracy must be from 1 to 5' })
  accuracy!: number;

  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt({ message: 'Location must be a whole number from 1 to 5' })
  @Min(1, { message: 'Location must be from 1 to 5' })
  @Max(5, { message: 'Location must be from 1 to 5' })
  location!: number;

  @ApiProperty({ minimum: 1, maximum: 5, example: 4 })
  @IsInt({ message: 'Value must be a whole number from 1 to 5' })
  @Min(1, { message: 'Value must be from 1 to 5' })
  @Max(5, { message: 'Value must be from 1 to 5' })
  value!: number;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Comment must be at most 2,000 characters' })
  comment?: string | null;
}

export class ReplyReviewDto {
  @ApiProperty({ minLength: 1, maxLength: 1000 })
  @IsString({ message: 'Enter a reply' })
  text!: string;
}

export class RateGuestDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 4 })
  @IsInt({ message: 'Rating must be a whole number from 1 to 5' })
  @Min(1, { message: 'Rating must be from 1 to 5' })
  @Max(5, { message: 'Rating must be from 1 to 5' })
  stars!: number;

  @ApiPropertyOptional({ nullable: true, maxLength: 1000 })
  @IsOptional()
  @IsString()
  note?: string | null;
}

export class ReportReviewDto {
  @ApiProperty({ enum: REVIEW_REPORT_REASONS })
  @IsIn(REVIEW_REPORT_REASONS, { message: 'Choose a valid report reason' })
  reason!: ReviewReportReasonValue;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  note?: string | null;
}

export class ListReviewReportsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['OPEN', 'DECIDED'], default: 'OPEN' })
  @IsOptional()
  @IsIn(['OPEN', 'DECIDED'], { message: 'Status must be OPEN or DECIDED' })
  status?: 'OPEN' | 'DECIDED';
}

export class RemoveReviewDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString({ message: 'Enter a reason for removing this review' })
  reason!: string;
}

export class KeepReviewDto {
  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  note?: string | null;
}

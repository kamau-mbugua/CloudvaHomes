import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { MAX_APPROVAL_MIN_AMOUNT } from './approval-rules.math.js';

export class SetApprovalRuleDto {
  @ApiProperty({
    type: 'integer',
    minimum: 0,
    maximum: MAX_APPROVAL_MIN_AMOUNT,
    example: 5_000_000,
    description:
      'Minimum amount in minor units (KES cents) at which a second person is required; 0 = every one.',
  })
  @IsInt({ message: '$property must be a whole number of cents' })
  @Min(0)
  @Max(MAX_APPROVAL_MIN_AMOUNT)
  minAmount!: number;
}

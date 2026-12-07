import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  Max,
  Min,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { IsMinorAmount } from '../portfolio/money.dto.js';

// KRA PIN: letter, 9 digits, letter (e.g. A123456789Z).
export const KRA_PIN = /^[A-Za-z]\d{9}[A-Za-z]$/;

export class LateFeesDto {
  @ApiProperty({ description: 'Charge late fees on overdue monthly invoices (default off)' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ enum: ['FLAT', 'PERCENT'] })
  @IsIn(['FLAT', 'PERCENT'])
  mode!: 'FLAT' | 'PERCENT';

  @IsMinorAmount({ description: 'FLAT: the fee, in cents' })
  amount!: number;

  @ApiProperty({
    minimum: 1,
    maximum: 2500,
    description: 'PERCENT: basis points of the unpaid balance (500 = 5%)',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2500)
  percentBps!: number;

  @ApiProperty({ minimum: 0, maximum: 60, description: 'Days after the due date before the fee' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  graceDays!: number;
}

export class RemindersDto {
  @ApiProperty({ description: 'Send automatic SMS reminders to tenants (default off)' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    minimum: 0,
    maximum: 14,
    description: 'Days before the due date; 0 = no "due soon" message',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(14)
  daysBefore!: number;

  @ApiProperty({
    type: [Number],
    description: 'Days after the due date to send "overdue" (up to 5)',
  })
  @IsArray()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(90, { each: true })
  overdueDays!: number[];
}

export class WithholdingTaxDto {
  @ApiProperty({ description: 'Calculate withholding tax on new vendor bills (default off)' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    minimum: 1,
    maximum: 3000,
    description: 'Basis points of the gross bill amount (300 = 3%, max 30%)',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3000)
  rateBps!: number;
}

export class ResponseTargetHoursDto {
  @ApiProperty({ minimum: 1, maximum: 2160 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2160)
  URGENT!: number;

  @ApiProperty({ minimum: 1, maximum: 2160 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2160)
  HIGH!: number;

  @ApiProperty({ minimum: 1, maximum: 2160 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2160)
  MEDIUM!: number;

  @ApiProperty({ minimum: 1, maximum: 2160 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2160)
  LOW!: number;
}

export class ResponseTargetsDto {
  @ApiProperty({ type: ResponseTargetHoursDto })
  @ValidateNested()
  @Type(() => ResponseTargetHoursDto)
  hours!: ResponseTargetHoursDto;

  @ApiProperty({ description: 'Show the target date to tenants in the tenant portal' })
  @IsBoolean()
  showToTenants!: boolean;
}

export class GateSettingsDto {
  @ApiProperty({
    minimum: 1,
    maximum: 15,
    description: 'Whole minutes a guard waits for a resident before deciding a walk-in (1–15)',
  })
  @IsInt()
  @Min(1)
  @Max(15)
  walkInGuardWaitMinutes!: number;

  @ApiProperty({ description: 'Require a reason when downloading gate report CSVs' })
  @IsBoolean()
  exportReasonRequired!: boolean;

  @ApiProperty({
    nullable: true,
    description: 'Organisation privacy policy URL (https://..., max 300 chars) or null to clear',
  })
  @ValidateIf((o: GateSettingsDto) => o.privacyPolicyUrl !== null)
  @IsString()
  @MaxLength(300)
  privacyPolicyUrl!: string | null;

  @ApiProperty({
    nullable: true,
    enum: [6, 12, 18, 24, 36],
    description: 'Months to keep gate logs (6, 12, 18, 24, 36), or null to keep everything',
  })
  @ValidateIf((o: GateSettingsDto) => o.logRetentionMonths !== null)
  @IsIn([6, 12, 18, 24, 36])
  logRetentionMonths!: number | null;

  @ApiProperty({
    description: 'Pause new visitor passes for residents behind on payments (default false)',
  })
  @IsBoolean()
  arrearsPausesNewPasses!: boolean;

  @ApiProperty({
    nullable: true,
    description:
      'Optional message shown to residents when new visitor passes are paused (max 200 chars after trimming), or null for default',
  })
  @ValidateIf((o: GateSettingsDto) => o.pausedPassesMessage !== null)
  @IsString()
  pausedPassesMessage!: string | null;

  @ApiProperty({
    description: 'Let guards take a photo of walk-in visitors (default false)',
  })
  @IsBoolean()
  visitorPhotos!: boolean;

  @ApiProperty({
    enum: [7, 14, 30, 60, 90],
    description: 'Days to keep walk-in visitor photos (7, 14, 30, 60 or 90)',
  })
  @IsIn([7, 14, 30, 60, 90])
  visitorPhotoDays!: number;
}

export class LeaseSettingsDto {
  @ApiProperty({ description: 'Let tenants sign leases electronically (default false)' })
  @IsBoolean()
  eSignEnabled!: boolean;
}

export class UpdateOrganizationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: '0712345678' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: 'A123456789Z', description: 'Empty string clears it' })
  @IsOptional()
  @IsString()
  @Matches(new RegExp(`^$|${KRA_PIN.source}`), { message: 'kraPin must look like A123456789Z' })
  kraPin?: string;

  @ApiPropertyOptional({
    enum: ['OFF', 'MONEY_ROLES', 'ALL_STAFF'],
    description: 'Second code after a password sign-in: off, staff who handle money, or all staff',
  })
  @IsOptional()
  @IsIn(['OFF', 'MONEY_ROLES', 'ALL_STAFF'])
  staffTwoFactor?: 'OFF' | 'MONEY_ROLES' | 'ALL_STAFF';

  @ApiPropertyOptional({ minimum: 0, maximum: 365, description: 'Minimum notice to vacate, days' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  noticeDays?: number;

  @ApiPropertyOptional({
    description:
      'Phase 14: require someone other than the approver to record a deposit settlement refund',
  })
  @IsOptional()
  @IsBoolean()
  depositRefundSecondApprover?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 60,
    description: 'Invoice due date = issue + N days',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(60)
  invoiceDueDays?: number;

  @ApiPropertyOptional({ type: RemindersDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RemindersDto)
  reminders?: RemindersDto;

  @ApiPropertyOptional({ type: LateFeesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LateFeesDto)
  lateFees?: LateFeesDto;

  @ApiPropertyOptional({ type: WithholdingTaxDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => WithholdingTaxDto)
  withholdingTax?: WithholdingTaxDto;

  @ApiPropertyOptional({ type: ResponseTargetsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ResponseTargetsDto)
  responseTargets?: ResponseTargetsDto;

  @ApiPropertyOptional({ type: GateSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GateSettingsDto)
  gate?: GateSettingsDto;

  @ApiPropertyOptional({ type: LeaseSettingsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LeaseSettingsDto)
  leases?: LeaseSettingsDto;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Organisation-specific instructions printed on tenant Invoice PDFs',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  invoiceInstructions?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Organisation-specific instructions printed on tenant Receipt PDFs',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  receiptInstructions?: string | null;
}

export class OwnerDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  firstName!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  lastName!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

export class CreateOrganizationDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: ['LANDLORD', 'AGENCY', 'HOST'] })
  @IsIn(['LANDLORD', 'AGENCY', 'HOST'])
  kind!: 'LANDLORD' | 'AGENCY' | 'HOST';

  @ApiProperty()
  @IsString()
  @MaxLength(20)
  phone!: string;

  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(KRA_PIN, { message: 'kraPin must look like A123456789Z' })
  kraPin?: string;

  @ApiPropertyOptional({
    description: 'Initial billing plan; defaults to the platform default plan',
  })
  @IsOptional()
  @IsUUID()
  planId?: string;

  @ApiPropertyOptional({ description: 'Salesperson/operator assigned to this organisation' })
  @IsOptional()
  @IsUUID()
  onboardedById?: string;

  @ApiProperty({ type: OwnerDto })
  @ValidateNested()
  @Type(() => OwnerDto)
  owner!: OwnerDto;
}

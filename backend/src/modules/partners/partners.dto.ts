import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  FinancialProduct,
  LandlordRepaymentMode,
  PartnerConnectionKind,
  PartnerLicenceAuthority,
  PayoutMethod,
  ReferralStatus,
  RepaymentPlanEndReason,
} from '../../generated/prisma/client.js';
import { MAX_PARTNER_LINK_LENGTH, MAX_PARTNER_MESSAGE_LENGTH } from './partners.rules.js';

export class CreatePartnerDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsEnum(FinancialProduct)
  product!: FinancialProduct;

  @IsEnum(PartnerConnectionKind)
  connection!: PartnerConnectionKind;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  revenueShareBps?: number;

  @IsOptional()
  @IsEnum(PartnerLicenceAuthority)
  licenceAuthority?: PartnerLicenceAuthority | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  licenceNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  privacyPolicyUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  lenderName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  costSummary?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  repaymentTerms?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  endpointUrl?: string | null;

  @IsOptional()
  @IsEnum(LandlordRepaymentMode)
  landlordRepayment?: LandlordRepaymentMode;

  @IsOptional()
  @IsBoolean()
  withdrawalStopsDeductions?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  paybillShortcode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  paybillAccount?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  bankAccountNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  bankAccountName?: string | null;
}

export class UpdatePartnerDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsEnum(PartnerConnectionKind)
  connection?: PartnerConnectionKind;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  revenueShareBps?: number;

  @IsOptional()
  @IsEnum(PartnerLicenceAuthority)
  licenceAuthority?: PartnerLicenceAuthority | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  licenceNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  privacyPolicyUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  lenderName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  costSummary?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  repaymentTerms?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  endpointUrl?: string | null;

  @IsOptional()
  @IsEnum(LandlordRepaymentMode)
  landlordRepayment?: LandlordRepaymentMode;

  @IsOptional()
  @IsBoolean()
  withdrawalStopsDeductions?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  paybillShortcode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  paybillAccount?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  bankName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  bankAccountNumber?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  bankAccountName?: string | null;
}

export class ListReferralsQueryDto {
  @IsOptional()
  @IsUUID()
  partnerId?: string;

  @IsOptional()
  @IsEnum(FinancialProduct)
  product?: FinancialProduct;

  @IsOptional()
  @IsEnum(ReferralStatus)
  status?: ReferralStatus;
}

export class RecordReferralOutcomeDto {
  @IsEnum(['APPROVED', 'DECLINED', 'EXPIRED'] as const)
  status!: 'APPROVED' | 'DECLINED' | 'EXPIRED';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARTNER_LINK_LENGTH)
  link?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARTNER_MESSAGE_LENGTH)
  message?: string;
}

export class PutOrgFinancialProductDto {
  @IsEnum(FinancialProduct)
  product!: FinancialProduct;

  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsBoolean()
  remittanceDeductions?: boolean;

  @IsOptional()
  @IsIn(['RECORDED', 'MPESA'])
  lenderPayments?: 'RECORDED' | 'MPESA';
}

export class CreateTenantReferralDto {
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @IsOptional()
  @IsUUID()
  tenancyId?: string;

  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsEnum(FinancialProduct)
  product!: FinancialProduct;

  /** Amount due (minor units) shown on the consent screen; mismatch returns 409 OFFER_NO_LONGER_AVAILABLE. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedAmountDueMinor?: number;
}

export class PreviewPartnerOfferQueryDto {
  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @IsOptional()
  @IsUUID()
  tenancyId?: string;

  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsEnum(FinancialProduct)
  product!: FinancialProduct;
}

export class ReportReferralPaymentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount!: number;

  @IsString()
  @MinLength(6)
  @MaxLength(40)
  reference!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'paidAt must be a YYYY-MM-DD date' })
  paidAt!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  commission?: number;
}

export class CommissionReportQueryDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'from must be YYYY-MM' })
  from!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'to must be YYYY-MM' })
  to!: string;

  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}

export class ReportReferralPolicyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  policyNumber!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'coverStart must be a YYYY-MM-DD date' })
  coverStart!: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'coverEnd must be a YYYY-MM-DD date' })
  coverEnd!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  premium!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sumInsured?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  commission?: number;
}

export class CancelReferralPolicyDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'cancelledOn must be a YYYY-MM-DD date' })
  cancelledOn!: string;
}

export class PreviewOwnerPartnerOfferQueryDto {
  @IsEnum(FinancialProduct)
  product!: FinancialProduct;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount!: number;

  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export class CreateOwnerReferralDto {
  @IsEnum(FinancialProduct)
  product!: FinancialProduct;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  amount!: number;

  @IsOptional()
  @IsUUID()
  requestId?: string;
}

export class ReportRepaymentPlanDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  installment!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  total!: number;

  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'startPeriod must be YYYY-MM' })
  startPeriod!: string;
}

export class EndRepaymentPlanDto {
  @IsEnum(RepaymentPlanEndReason)
  reason!: RepaymentPlanEndReason;
}

export class ListLenderPaymentsQueryDto {
  @IsOptional()
  @IsIn(['DUE', 'SENDING', 'PAID'])
  status?: 'DUE' | 'SENDING' | 'PAID';

  @IsOptional()
  @IsUUID()
  landlordId?: string;
}

export class PayLenderPaymentDto {
  @IsEnum(PayoutMethod)
  method!: PayoutMethod;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  reference!: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'paidAt must be a YYYY-MM-DD date' })
  paidAt?: string;
}

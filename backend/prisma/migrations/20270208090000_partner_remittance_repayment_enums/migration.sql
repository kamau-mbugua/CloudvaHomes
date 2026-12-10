-- Phase 23, slice 7: landlord financing repaid from remittances (enums).
ALTER TYPE "LedgerKind" ADD VALUE 'LOAN_REPAYMENT';

CREATE TYPE "LandlordRepaymentMode" AS ENUM ('DIRECT', 'FROM_REMITTANCES');
CREATE TYPE "RepaymentPlanStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'ENDED', 'STOPPED');
CREATE TYPE "RepaymentPlanEndReason" AS ENUM ('REPAID', 'OTHER');
CREATE TYPE "LenderPaymentStatus" AS ENUM ('DUE', 'PAID');
CREATE TYPE "PartnerWebhookStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

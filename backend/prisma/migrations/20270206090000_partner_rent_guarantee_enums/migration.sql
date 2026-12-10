-- Phase 23, slice 5 (step 1): add RENT_GUARANTEE_INSURANCE enum value and PartnerConsentRequestStatus enum.
ALTER TYPE "FinancialProduct" ADD VALUE 'RENT_GUARANTEE_INSURANCE';

CREATE TYPE "PartnerConsentRequestStatus" AS ENUM (
  'REQUESTED',
  'AGREED',
  'DECLINED',
  'EXPIRED',
  'CANCELLED'
);

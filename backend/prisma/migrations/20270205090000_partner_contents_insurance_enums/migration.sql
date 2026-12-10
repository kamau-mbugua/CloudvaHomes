-- Phase 23, slice 4: add CONTENTS_INSURANCE and ISSUED enum values (own transaction)
ALTER TYPE "FinancialProduct" ADD VALUE 'CONTENTS_INSURANCE';
ALTER TYPE "ReferralStatus" ADD VALUE 'ISSUED';

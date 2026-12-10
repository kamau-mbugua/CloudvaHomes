-- Phase 23, slice 2: add PAID value to ReferralStatus enum (own transaction so the
-- follow-up migration can reference 'PAID' in the partial unique index predicate).
ALTER TYPE "ReferralStatus" ADD VALUE 'PAID';

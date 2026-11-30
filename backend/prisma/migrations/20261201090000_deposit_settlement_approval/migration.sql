-- Phase 14, slice 2: deposit settlement approval, booking and manual refund recording.

ALTER TABLE "organizations"
  ADD COLUMN "depositRefundSecondApprover" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "deposit_settlements"
  ADD COLUMN "resolutionNote" TEXT,
  ADD COLUMN "chargesInvoiceId" UUID,
  ADD COLUMN "appliedPaymentId" UUID,
  ADD COLUMN "refundAmount" BIGINT,
  ADD COLUMN "stillOwedAmount" BIGINT,
  ADD COLUMN "refundPaidAt" TIMESTAMP(3),
  ADD COLUMN "refundPaidById" UUID,
  ADD COLUMN "refundMethod" TEXT,
  ADD COLUMN "refundReference" TEXT;

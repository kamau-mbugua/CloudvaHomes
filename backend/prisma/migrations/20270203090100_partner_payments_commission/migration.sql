-- Phase 23, slice 2: partner payment reporting, payment linking & commission
CREATE TYPE "CommissionSource" AS ENUM ('REPORTED', 'REVENUE_SHARE');

ALTER TABLE "referrals"
  ADD COLUMN "paymentAmount" BIGINT,
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "paymentPaidAt" DATE,
  ADD COLUMN "paymentReportedAt" TIMESTAMP(3),
  ADD COLUMN "commissionAmount" BIGINT,
  ADD COLUMN "commissionSource" "CommissionSource",
  ADD COLUMN "paymentId" UUID,
  ADD COLUMN "paymentLinkedAt" TIMESTAMP(3),
  ADD COLUMN "paymentLinkLockedUntil" TIMESTAMP(3);

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_paymentId_fkey"
  FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "referrals_paymentId_key" ON "referrals"("paymentId");

DROP INDEX "referrals_tenant_invoice_open_uidx";
CREATE UNIQUE INDEX "referrals_tenant_invoice_open_uidx"
  ON "referrals"("tenantId", "invoiceId")
  WHERE "status" IN ('PENDING', 'SENT', 'APPROVED', 'PAID');

CREATE INDEX "referrals_status_paymentId_paymentLinkLockedUntil_idx"
  ON "referrals"("status", "paymentId", "paymentLinkLockedUntil");

CREATE INDEX "referrals_status_paymentPaidAt_partnerId_idx"
  ON "referrals"("status", "paymentPaidAt", "partnerId");

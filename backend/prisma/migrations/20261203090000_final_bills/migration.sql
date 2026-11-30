-- Phase 14, slice 4: final bill for move-out meter readings (or skip reason).

ALTER TABLE "tenancies"
  ADD COLUMN "finalBillInvoiceId" UUID,
  ADD COLUMN "finalBillSkippedReason" TEXT;

CREATE UNIQUE INDEX "tenancies_finalBillInvoiceId_key" ON "tenancies"("finalBillInvoiceId");

ALTER TABLE "tenancies"
  ADD CONSTRAINT "tenancies_finalBillInvoiceId_fkey"
  FOREIGN KEY ("finalBillInvoiceId") REFERENCES "invoices"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

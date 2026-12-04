-- Phase 18, slice 2: vendor bills, who pays, and vendor KRA PIN & payout details.

CREATE TYPE "WorkOrderPayer" AS ENUM ('OWNER', 'TENANT', 'FUND');
CREATE TYPE "VendorBillStatus" AS ENUM ('UNPAID', 'PAID', 'VOID');
CREATE TYPE "VendorBillPaidMethod" AS ENUM ('MPESA', 'BANK', 'CASH', 'CHEQUE');

ALTER TABLE "vendors"
  ADD COLUMN "kraPin" TEXT,
  ADD COLUMN "payoutMethod" "PayoutMethod",
  ADD COLUMN "payoutEnc" BYTEA,
  ADD COLUMN "payoutHint" TEXT,
  ADD COLUMN "payoutUpdatedAt" TIMESTAMP(3);

CREATE TABLE "vendor_bills" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "workOrderId" UUID NOT NULL,
  "vendorId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "amount" BIGINT NOT NULL,
  "payer" "WorkOrderPayer" NOT NULL,
  "expenseId" UUID NOT NULL,
  "fundId" UUID,
  "tenantInvoiceId" UUID,
  "tenantAmount" BIGINT,
  "status" "VendorBillStatus" NOT NULL DEFAULT 'UNPAID',
  "paidOn" DATE,
  "paidMethod" "VendorBillPaidMethod",
  "paidReference" TEXT,
  "paidAt" TIMESTAMP(3),
  "paidById" UUID,
  "voidedAt" TIMESTAMP(3),
  "voidedById" UUID,
  "voidReason" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "vendor_bills_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "vendor_bills_expenseId_key" ON "vendor_bills"("expenseId");
CREATE UNIQUE INDEX "vendor_bills_tenantInvoiceId_key" ON "vendor_bills"("tenantInvoiceId");
CREATE UNIQUE INDEX "vendor_bills_orgId_number_key" ON "vendor_bills"("orgId", "number");
CREATE INDEX "vendor_bills_orgId_status_createdAt_idx" ON "vendor_bills"("orgId", "status", "createdAt");
CREATE INDEX "vendor_bills_orgId_vendorId_status_idx" ON "vendor_bills"("orgId", "vendorId", "status");

-- At most one non-VOID bill per work order (voiding makes room for a new bill on re-verify).
CREATE UNIQUE INDEX "vendor_bills_workOrderId_active_key"
  ON "vendor_bills"("workOrderId")
  WHERE "status" <> 'VOID';

ALTER TABLE "vendor_bills"
  ADD CONSTRAINT "vendor_bills_workOrderId_fkey"
    FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_propertyId_fkey"
    FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_tenantInvoiceId_fkey"
    FOREIGN KEY ("tenantInvoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_paidById_fkey"
    FOREIGN KEY ("paidById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "vendor_bills_voidedById_fkey"
    FOREIGN KEY ("voidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

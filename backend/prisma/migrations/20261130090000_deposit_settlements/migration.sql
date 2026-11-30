-- Phase 14, slice 1: deposit settlement statements (deductions; tenant agrees or disputes).

-- CreateEnum
CREATE TYPE "DepositSettlementStatus" AS ENUM ('DRAFT', 'SENT_TO_TENANT', 'AGREED', 'DISPUTED', 'APPROVED', 'PAID');

-- CreateEnum
CREATE TYPE "DepositDeductionKind" AS ENUM ('DAMAGE', 'CLEANING', 'UNPAID_INVOICE', 'OTHER');

-- CreateTable
CREATE TABLE "deposit_settlements" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "tenancyId" UUID NOT NULL,
    "status" "DepositSettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "depositHeldAtSend" BIGINT,
    "sentAt" TIMESTAMP(3),
    "sentById" UUID,
    "respondedAt" TIMESTAMP(3),
    "disputeReason" TEXT,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "payoutId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deposit_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deposit_deductions" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "settlementId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "DepositDeductionKind" NOT NULL,
    "reason" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "invoiceId" UUID,
    "inspectionArea" TEXT,
    "photoUploadId" UUID,

    CONSTRAINT "deposit_deductions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "deposit_settlements_tenancyId_key" ON "deposit_settlements"("tenancyId");

-- CreateIndex
CREATE INDEX "deposit_settlements_orgId_status_idx" ON "deposit_settlements"("orgId", "status");

-- CreateIndex
CREATE INDEX "deposit_deductions_settlementId_idx" ON "deposit_deductions"("settlementId");

-- AddForeignKey
ALTER TABLE "deposit_settlements" ADD CONSTRAINT "deposit_settlements_tenancyId_fkey" FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_deductions" ADD CONSTRAINT "deposit_deductions_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "deposit_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

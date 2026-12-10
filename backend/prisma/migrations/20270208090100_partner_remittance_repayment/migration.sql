-- Phase 23, slice 7: landlord financing repaid from remittances.

-- 1. Lender settings & pay-to account on financial_partners
ALTER TABLE "financial_partners"
  ADD COLUMN "landlordRepayment" "LandlordRepaymentMode" NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN "withdrawalStopsDeductions" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "paybillShortcode" TEXT,
  ADD COLUMN "paybillAccount" TEXT,
  ADD COLUMN "bankName" TEXT,
  ADD COLUMN "bankAccountNumber" TEXT,
  ADD COLUMN "bankAccountName" TEXT;

-- 2. Agency opt-in on org_financial_products
ALTER TABLE "org_financial_products"
  ADD COLUMN "remittanceDeductions" BOOLEAN NOT NULL DEFAULT false;

-- 3. Snapshot of repayment terms on referrals
ALTER TABLE "referrals"
  ADD COLUMN "landlordRepayment" "LandlordRepaymentMode" NOT NULL DEFAULT 'DIRECT',
  ADD COLUMN "withdrawalStopsDeductions" BOOLEAN NOT NULL DEFAULT true;

-- 4. Repayment plans (org-scoped)
CREATE TABLE "repayment_plans" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "referralId" UUID NOT NULL,
  "landlordId" UUID NOT NULL,
  "partnerId" UUID NOT NULL,
  "installmentMinor" BIGINT NOT NULL,
  "totalMinor" BIGINT NOT NULL,
  "collectedMinor" BIGINT NOT NULL DEFAULT 0,
  "startPeriod" TEXT NOT NULL,
  "status" "RepaymentPlanStatus" NOT NULL DEFAULT 'ACTIVE',
  "endedAt" TIMESTAMP(3),
  "endedReason" "RepaymentPlanEndReason",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "repayment_plans_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repayment_plans_referralId_key" UNIQUE ("referralId"),
  CONSTRAINT "repayment_plans_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repayment_plans_landlordId_fkey" FOREIGN KEY ("landlordId") REFERENCES "landlords"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repayment_plans_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repayment_plans_amounts_chk" CHECK (
    "installmentMinor" > 0
    AND "totalMinor" >= "installmentMinor"
    AND "collectedMinor" >= 0
    AND "collectedMinor" <= "totalMinor"
  )
);

CREATE INDEX "repayment_plans_orgId_landlordId_status_idx" ON "repayment_plans"("orgId", "landlordId", "status");
CREATE UNIQUE INDEX "repayment_plans_landlord_active_uidx" ON "repayment_plans"("landlordId") WHERE "status" = 'ACTIVE';

-- 5. Deduction columns on remittances
ALTER TABLE "remittances"
  ADD COLUMN "loanRepayment" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "repaymentPlanId" UUID;

ALTER TABLE "remittances"
  ADD CONSTRAINT "remittances_repaymentPlanId_fkey"
    FOREIGN KEY ("repaymentPlanId") REFERENCES "repayment_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "remittances_repaymentPlanId_status_idx" ON "remittances"("repaymentPlanId", "status");

-- 6. Lender payments owed/paid by agency (org-scoped)
CREATE TABLE "lender_payments" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "repaymentPlanId" UUID NOT NULL,
  "remittanceId" UUID NOT NULL,
  "landlordId" UUID NOT NULL,
  "partnerId" UUID NOT NULL,
  "amountMinor" BIGINT NOT NULL,
  "status" "LenderPaymentStatus" NOT NULL DEFAULT 'DUE',
  "method" "PayoutMethod",
  "reference" TEXT,
  "paidAt" DATE,
  "paidById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "lender_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lender_payments_remittanceId_key" UNIQUE ("remittanceId"),
  CONSTRAINT "lender_payments_repaymentPlanId_fkey" FOREIGN KEY ("repaymentPlanId") REFERENCES "repayment_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lender_payments_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "remittances"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lender_payments_landlordId_fkey" FOREIGN KEY ("landlordId") REFERENCES "landlords"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lender_payments_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "lender_payments_amount_chk" CHECK ("amountMinor" > 0)
);

CREATE INDEX "lender_payments_orgId_status_createdAt_idx" ON "lender_payments"("orgId", "status", "createdAt");
CREATE INDEX "lender_payments_orgId_paidAt_idx" ON "lender_payments"("orgId", "paidAt");

-- 7. Partner event webhook deliveries (repayment_deducted, repayment_paid, repayment_stopped)
CREATE TABLE "partner_webhook_deliveries" (
  "id" UUID NOT NULL,
  "partnerId" UUID NOT NULL,
  "referralId" UUID NOT NULL,
  "eventType" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "PartnerWebhookStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "claimedUntil" TIMESTAMP(3),
  "lastError" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "partner_webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "partner_webhook_deliveries_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "partner_webhook_deliveries_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "partner_webhook_deliveries_due_idx" ON "partner_webhook_deliveries"("status", "nextAttemptAt", "claimedUntil");
CREATE INDEX "partner_webhook_deliveries_referralId_idx" ON "partner_webhook_deliveries"("referralId");

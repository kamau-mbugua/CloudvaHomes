-- Phase 23, slice 4: tenancy-linked insurance referrals & insurance_policies table
ALTER TABLE "referrals"
  ALTER COLUMN "invoiceId" DROP NOT NULL,
  ADD COLUMN "tenancyId" UUID;

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_tenancyId_fkey"
  FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_subject_xor_chk"
  CHECK (("invoiceId" IS NOT NULL) <> ("tenancyId" IS NOT NULL));

CREATE UNIQUE INDEX "referrals_tenant_tenancy_open_uidx"
  ON "referrals"("tenantId", "tenancyId", "product")
  WHERE "tenancyId" IS NOT NULL AND "status" IN ('PENDING', 'SENT', 'APPROVED');

CREATE INDEX "referrals_orgId_tenancyId_idx" ON "referrals"("orgId", "tenancyId");

CREATE TABLE "insurance_policies" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "tenancyId" UUID NOT NULL,
  "referralId" UUID NOT NULL,
  "partnerId" UUID NOT NULL,
  "insurerName" TEXT NOT NULL,
  "policyNumber" TEXT NOT NULL,
  "coverStart" DATE NOT NULL,
  "coverEnd" DATE NOT NULL,
  "premiumMinor" BIGINT NOT NULL,
  "sumInsuredMinor" BIGINT,
  "cancelledOn" DATE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "insurance_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "insurance_policies_tenancyId_fkey" FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "insurance_policies_referralId_fkey" FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "insurance_policies_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "insurance_policies_referralId_key" ON "insurance_policies"("referralId");
CREATE INDEX "insurance_policies_orgId_tenancyId_createdAt_idx" ON "insurance_policies"("orgId", "tenancyId", "createdAt");
CREATE INDEX "insurance_policies_orgId_tenantId_createdAt_idx" ON "insurance_policies"("orgId", "tenantId", "createdAt");
CREATE INDEX "insurance_policies_coverStart_partnerId_idx" ON "insurance_policies"("coverStart", "partnerId");

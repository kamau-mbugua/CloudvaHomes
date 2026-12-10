-- Phase 23, slice 5 (step 2): InsurancePolicy.product + partner_consent_requests table.

-- 1. Add product to insurance_policies, backfill slice 4 rows as CONTENTS_INSURANCE, make required.
ALTER TABLE "insurance_policies" ADD COLUMN "product" "FinancialProduct";

UPDATE "insurance_policies"
SET "product" = 'CONTENTS_INSURANCE'
WHERE "product" IS NULL;

ALTER TABLE "insurance_policies" ALTER COLUMN "product" SET NOT NULL;

CREATE INDEX "insurance_policies_orgId_tenancyId_product_createdAt_idx"
  ON "insurance_policies"("orgId", "tenancyId", "product", "createdAt");

-- 2. Create partner_consent_requests table (org-scoped; requestedById nullable with ON DELETE SET NULL).
CREATE TABLE "partner_consent_requests" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "tenancyId" UUID NOT NULL,
  "tenantId" UUID NOT NULL,
  "partnerId" UUID NOT NULL,
  "product" "FinancialProduct" NOT NULL,
  "requestedById" UUID,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" "PartnerConsentRequestStatus" NOT NULL DEFAULT 'REQUESTED',
  "answeredAt" TIMESTAMP(3),
  "referralId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "partner_consent_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "partner_consent_requests_referralId_key"
  ON "partner_consent_requests"("referralId");

CREATE UNIQUE INDEX "partner_consent_requests_tenancy_open_uidx"
  ON "partner_consent_requests"("tenancyId", "product")
  WHERE "status" = 'REQUESTED';

CREATE INDEX "partner_consent_requests_orgId_tenancyId_product_createdAt_idx"
  ON "partner_consent_requests"("orgId", "tenancyId", "product", "createdAt");

CREATE INDEX "partner_consent_requests_tenantId_status_idx"
  ON "partner_consent_requests"("tenantId", "status");

CREATE INDEX "partner_consent_requests_status_expiresAt_idx"
  ON "partner_consent_requests"("status", "expiresAt");

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_tenancyId_fkey"
  FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_partnerId_fkey"
  FOREIGN KEY ("partnerId") REFERENCES "financial_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_requestedById_fkey"
  FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_referralId_fkey"
  FOREIGN KEY ("referralId") REFERENCES "referrals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

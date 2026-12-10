-- Phase 23, slice 6 (step 2): landlordId on partner_consents, referrals, partner_consent_requests;
-- nullable tenantId / tenancyId; replaced check constraints; landlord open partial unique indexes.

-- 1. partner_consents
ALTER TABLE "partner_consents" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "partner_consents" ADD COLUMN "landlordId" UUID;

ALTER TABLE "partner_consents"
  ADD CONSTRAINT "partner_consents_landlordId_fkey"
  FOREIGN KEY ("landlordId") REFERENCES "landlords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "partner_consents"
  ADD CONSTRAINT "partner_consents_person_xor_chk"
  CHECK (("tenantId" IS NOT NULL) <> ("landlordId" IS NOT NULL));

CREATE INDEX "partner_consents_orgId_landlordId_givenAt_idx"
  ON "partner_consents"("orgId", "landlordId", "givenAt");
CREATE INDEX "partner_consents_userId_landlordId_idx"
  ON "partner_consents"("userId", "landlordId");

-- 2. referrals
ALTER TABLE "referrals" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "referrals" ADD COLUMN "landlordId" UUID;

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_landlordId_fkey"
  FOREIGN KEY ("landlordId") REFERENCES "landlords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_person_xor_chk"
  CHECK (("tenantId" IS NOT NULL) <> ("landlordId" IS NOT NULL));

ALTER TABLE "referrals" DROP CONSTRAINT "referrals_subject_xor_chk";
ALTER TABLE "referrals"
  ADD CONSTRAINT "referrals_subject_xor_chk"
  CHECK (
    ("tenantId" IS NOT NULL AND "landlordId" IS NULL AND (("invoiceId" IS NOT NULL) <> ("tenancyId" IS NOT NULL)))
    OR
    ("landlordId" IS NOT NULL AND "tenantId" IS NULL AND "invoiceId" IS NULL AND "tenancyId" IS NULL)
  );

-- Plan review change 1: a landlord's referral is open while PENDING, SENT or APPROVED (not PAID).
CREATE UNIQUE INDEX "referrals_landlord_product_open_uidx"
  ON "referrals"("landlordId", "product")
  WHERE "landlordId" IS NOT NULL AND "status" IN ('PENDING', 'SENT', 'APPROVED');

CREATE INDEX "referrals_orgId_landlordId_createdAt_idx"
  ON "referrals"("orgId", "landlordId", "createdAt");

-- 3. partner_consent_requests
ALTER TABLE "partner_consent_requests" ALTER COLUMN "tenantId" DROP NOT NULL;
ALTER TABLE "partner_consent_requests" ALTER COLUMN "tenancyId" DROP NOT NULL;
ALTER TABLE "partner_consent_requests" ADD COLUMN "landlordId" UUID;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_landlordId_fkey"
  FOREIGN KEY ("landlordId") REFERENCES "landlords"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "partner_consent_requests"
  ADD CONSTRAINT "partner_consent_requests_person_xor_chk"
  CHECK (
    ("tenantId" IS NOT NULL AND "tenancyId" IS NOT NULL AND "landlordId" IS NULL)
    OR
    ("landlordId" IS NOT NULL AND "tenantId" IS NULL AND "tenancyId" IS NULL)
  );

CREATE UNIQUE INDEX "partner_consent_requests_landlord_open_uidx"
  ON "partner_consent_requests"("landlordId", "product")
  WHERE "landlordId" IS NOT NULL AND "status" = 'REQUESTED';

CREATE INDEX "partner_consent_requests_orgId_landlordId_product_createdAt_idx"
  ON "partner_consent_requests"("orgId", "landlordId", "product", "createdAt");
CREATE INDEX "partner_consent_requests_landlordId_status_idx"
  ON "partner_consent_requests"("landlordId", "status");

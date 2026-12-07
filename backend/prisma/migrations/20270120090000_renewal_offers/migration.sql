-- Phase 17, slice 4: renewal offers and reminders

ALTER TYPE "SignatureRequestKind" ADD VALUE 'RENEWAL';
ALTER TYPE "OtpPurpose" ADD VALUE 'RENEWAL_ACCEPT';

CREATE TYPE "RenewalOfferStatus" AS ENUM (
  'SENT',
  'VIEWED',
  'SIGNING',
  'ACCEPTED',
  'DECLINED',
  'WITHDRAWN',
  'EXPIRED'
);

CREATE TABLE "renewal_offers" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "tenancyId" UUID NOT NULL,
  "status" "RenewalOfferStatus" NOT NULL DEFAULT 'SENT',
  "currentLeaseEndDate" DATE NOT NULL,
  "newLeaseEndDate" DATE NOT NULL,
  "newRent" BIGINT,
  "effectivePeriod" TEXT,
  "leaseTemplateId" UUID,
  "message" TEXT,
  "tokenHash" TEXT NOT NULL,
  "tokenEnc" BYTEA NOT NULL,
  "sentById" UUID NOT NULL,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "viewedAt" TIMESTAMP(3),
  "talkRequestedAt" TIMESTAMP(3),
  "talkNote" TEXT,
  "acceptedAt" TIMESTAMP(3),
  "acceptOtpCodeId" UUID,
  "acceptIp" TEXT,
  "acceptUserAgent" TEXT,
  "declinedAt" TIMESTAMP(3),
  "declineReason" TEXT,
  "withdrawnAt" TIMESTAMP(3),
  "withdrawnById" UUID,
  "appliedAt" TIMESTAMP(3),
  "reminded30At" TIMESTAMP(3),
  "reminded14At" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "renewal_offers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "renewal_offers_tokenHash_key" ON "renewal_offers"("tokenHash");
CREATE INDEX "renewal_offers_orgId_tenancyId_createdAt_idx" ON "renewal_offers"("orgId", "tenancyId", "createdAt");
CREATE INDEX "renewal_offers_orgId_status_expiresAt_idx" ON "renewal_offers"("orgId", "status", "expiresAt");

-- At most one open (SENT, VIEWED, or SIGNING) renewal offer per tenancy
CREATE UNIQUE INDEX "renewal_offers_tenancy_open_idx"
  ON "renewal_offers"("tenancyId")
  WHERE "status" IN ('SENT', 'VIEWED', 'SIGNING');

ALTER TABLE "renewal_offers"
  ADD CONSTRAINT "renewal_offers_tenancyId_fkey"
  FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "renewal_offers"
  ADD CONSTRAINT "renewal_offers_leaseTemplateId_fkey"
  FOREIGN KEY ("leaseTemplateId") REFERENCES "lease_templates"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "signature_requests"
  ADD COLUMN "renewalOfferId" UUID;

CREATE UNIQUE INDEX "signature_requests_renewalOfferId_key" ON "signature_requests"("renewalOfferId");

ALTER TABLE "signature_requests"
  ADD CONSTRAINT "signature_requests_renewalOfferId_fkey"
  FOREIGN KEY ("renewalOfferId") REFERENCES "renewal_offers"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

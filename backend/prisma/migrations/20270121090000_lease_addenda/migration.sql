-- Phase 17, slice 5: lease addenda

ALTER TYPE "SignatureRequestKind" ADD VALUE 'ADDENDUM';

CREATE TABLE "lease_addenda" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "tenancyId" UUID NOT NULL,
  "title" TEXT NOT NULL,
  "clauses" JSONB NOT NULL,
  "effectiveDate" DATE,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "lease_addenda_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "lease_addenda_orgId_tenancyId_createdAt_idx" ON "lease_addenda"("orgId", "tenancyId", "createdAt");

ALTER TABLE "lease_addenda"
  ADD CONSTRAINT "lease_addenda_tenancyId_fkey"
  FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "signature_requests"
  ADD COLUMN "addendumId" UUID;

CREATE UNIQUE INDEX "signature_requests_addendumId_key" ON "signature_requests"("addendumId");

ALTER TABLE "signature_requests"
  ADD CONSTRAINT "signature_requests_addendumId_fkey"
  FOREIGN KEY ("addendumId") REFERENCES "lease_addenda"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

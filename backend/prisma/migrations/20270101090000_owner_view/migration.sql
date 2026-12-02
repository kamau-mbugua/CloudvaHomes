-- Phase 16, slice 4: company owners, shared estate documents, broadcast audiences, and arrears threshold

ALTER TYPE "UploadPurpose" ADD VALUE 'ESTATE_DOCUMENT';

CREATE TYPE "EstateDocumentCategory" AS ENUM ('AGM_MINUTES', 'ACCOUNTS', 'RULES', 'NOTICE', 'OTHER');

CREATE TYPE "BroadcastAudience" AS ENUM ('OCCUPANTS', 'OWNERS', 'EVERYONE');

ALTER TABLE "tenants" ADD COLUMN "companyName" TEXT;

ALTER TABLE "properties" ADD COLUMN "restrictAmenitiesAfterDays" INTEGER;

ALTER TABLE "properties" ADD CONSTRAINT "properties_restrict_amenities_days_check"
  CHECK ("restrictAmenitiesAfterDays" IS NULL OR ("restrictAmenitiesAfterDays" >= 1 AND "restrictAmenitiesAfterDays" <= 365));

ALTER TABLE "broadcasts" ADD COLUMN "audience" "BroadcastAudience" NOT NULL DEFAULT 'OCCUPANTS';

CREATE TABLE "estate_documents" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" "EstateDocumentCategory" NOT NULL,
    "uploadId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "estate_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "estate_documents_uploadId_key" ON "estate_documents"("uploadId");

CREATE INDEX "estate_documents_orgId_propertyId_createdAt_idx" ON "estate_documents"("orgId", "propertyId", "createdAt");

ALTER TABLE "estate_documents" ADD CONSTRAINT "estate_documents_propertyId_fkey"
  FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "estate_documents" ADD CONSTRAINT "estate_documents_uploadId_fkey"
  FOREIGN KEY ("uploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Phase 15, slice 3: application link & form, documents, approval, conversion, and 6-month purge.

ALTER TYPE "UploadPurpose" ADD VALUE IF NOT EXISTS 'APPLICANT_DOCUMENT';

CREATE TYPE "IncomeRange" AS ENUM (
  'UNDER_20K',
  'FROM_20K_TO_50K',
  'FROM_50K_TO_100K',
  'FROM_100K_TO_250K',
  'OVER_250K'
);

CREATE TYPE "ApplicantDocumentKind" AS ENUM (
  'ID_DOCUMENT',
  'PAYSLIP',
  'BANK_STATEMENT',
  'OTHER'
);

ALTER TABLE "applicants"
  ADD COLUMN "applyTokenHash" TEXT,
  ADD COLUMN "applyTokenEnc" BYTEA,
  ADD COLUMN "applyTokenExpiresAt" TIMESTAMP(3),
  ADD COLUMN "invitedAt" TIMESTAMP(3),
  ADD COLUMN "firstName" TEXT,
  ADD COLUMN "lastName" TEXT,
  ADD COLUMN "idNumberEnc" BYTEA,
  ADD COLUMN "idNumberIndex" TEXT,
  ADD COLUMN "idNumberHint" TEXT,
  ADD COLUMN "employer" TEXT,
  ADD COLUMN "occupation" TEXT,
  ADD COLUMN "incomeRange" "IncomeRange",
  ADD COLUMN "currentLandlordName" TEXT,
  ADD COLUMN "currentLandlordPhone" TEXT,
  ADD COLUMN "occupants" INTEGER,
  ADD COLUMN "appliedAt" TIMESTAMP(3),
  ADD COLUMN "consentAt" TIMESTAMP(3),
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "approvedById" UUID,
  ADD COLUMN "tenancyId" UUID,
  ADD COLUMN "convertedAt" TIMESTAMP(3),
  ADD COLUMN "screening" JSONB;

CREATE UNIQUE INDEX "applicants_applyTokenHash_key" ON "applicants"("applyTokenHash");
CREATE UNIQUE INDEX "applicants_tenancyId_key" ON "applicants"("tenancyId");
CREATE INDEX "applicants_status_closedAt_idx" ON "applicants"("status", "closedAt");

ALTER TABLE "applicants"
  ADD CONSTRAINT "applicants_approvedById_fkey"
    FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "applicants_tenancyId_fkey"
    FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "applicant_documents" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "applicantId" UUID NOT NULL,
  "uploadId" UUID NOT NULL,
  "kind" "ApplicantDocumentKind" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "applicant_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "applicant_documents_applicantId_fkey"
    FOREIGN KEY ("applicantId") REFERENCES "applicants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "applicant_documents_uploadId_fkey"
    FOREIGN KEY ("uploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "applicant_documents_uploadId_key" ON "applicant_documents"("uploadId");
CREATE INDEX "applicant_documents_orgId_applicantId_idx" ON "applicant_documents"("orgId", "applicantId");

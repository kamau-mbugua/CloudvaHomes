-- Phase 19, slice 7: tenant inspection signing with OTP evidence and locked PDFs.

-- AlterEnum
ALTER TYPE "OtpPurpose" ADD VALUE 'INSPECTION_SIGN';

-- AlterEnum
ALTER TYPE "UploadPurpose" ADD VALUE 'INSPECTION_REPORT';

-- CreateEnum
CREATE TYPE "SignatureSubject" AS ENUM ('INSPECTION');

-- CreateEnum
CREATE TYPE "SignatureMethod" AS ENUM ('SMS_OTP');

-- CreateTable
CREATE TABLE "signatures" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "subjectType" "SignatureSubject" NOT NULL,
    "subjectId" UUID NOT NULL,
    "tenancyId" UUID NOT NULL,
    "signerTenantId" UUID NOT NULL,
    "typedName" TEXT NOT NULL,
    "method" "SignatureMethod" NOT NULL,
    "otpCodeId" UUID NOT NULL,
    "sentTo" TEXT NOT NULL,
    "drawnSignatureEnc" BYTEA,
    "contentSha256" TEXT NOT NULL,
    "documentUploadId" UUID NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "witnessedById" UUID NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "signatures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "signatures_documentUploadId_key" ON "signatures"("documentUploadId");

-- CreateIndex
CREATE INDEX "signatures_orgId_subjectType_subjectId_idx" ON "signatures"("orgId", "subjectType", "subjectId");

-- Partial unique index: at most one current signature per subject.
CREATE UNIQUE INDEX "signatures_current_subject_key" ON "signatures"("subjectType", "subjectId") WHERE "supersededAt" IS NULL;

-- AddForeignKey (otpCodeId intentionally has no FK so account purge can delete otp_codes rows)
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_tenancyId_fkey" FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_signerTenantId_fkey" FOREIGN KEY ("signerTenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_documentUploadId_fkey" FOREIGN KEY ("documentUploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signatures" ADD CONSTRAINT "signatures_witnessedById_fkey" FOREIGN KEY ("witnessedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

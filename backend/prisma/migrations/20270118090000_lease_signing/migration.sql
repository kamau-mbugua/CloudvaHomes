-- AlterEnum
ALTER TYPE "OtpPurpose" ADD VALUE 'LEASE_SIGN';

-- AlterEnum
ALTER TYPE "SignatureSubject" ADD VALUE 'LEASE';

-- CreateEnum
CREATE TYPE "SignatureRequestKind" AS ENUM ('LEASE');

-- CreateEnum
CREATE TYPE "SignatureRequestStatus" AS ENUM ('SENT', 'VIEWED', 'SIGNED', 'DECLINED', 'EXPIRED', 'CANCELLED');

-- AlterTable (remote lease signing has no staff witness)
ALTER TABLE "signatures" ALTER COLUMN "witnessedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "signature_requests" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "tenancyId" UUID NOT NULL,
    "kind" "SignatureRequestKind" NOT NULL,
    "status" "SignatureRequestStatus" NOT NULL DEFAULT 'SENT',
    "documentUploadId" UUID NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEnc" BYTEA NOT NULL,
    "sentById" UUID NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "viewedAt" TIMESTAMP(3),
    "signedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "declineReason" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signature_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "signature_requests_documentUploadId_key" ON "signature_requests"("documentUploadId");

-- CreateIndex
CREATE UNIQUE INDEX "signature_requests_tokenHash_key" ON "signature_requests"("tokenHash");

-- CreateIndex
CREATE INDEX "signature_requests_orgId_tenancyId_createdAt_idx" ON "signature_requests"("orgId", "tenancyId", "createdAt");

-- CreateIndex
CREATE INDEX "signature_requests_orgId_status_expiresAt_idx" ON "signature_requests"("orgId", "status", "expiresAt");

-- CreateIndex (at most one open request per tenancy & kind)
CREATE UNIQUE INDEX "signature_requests_tenancy_open_idx" ON "signature_requests"("tenancyId", "kind") WHERE "status" IN ('SENT', 'VIEWED');

-- AddForeignKey
ALTER TABLE "signature_requests" ADD CONSTRAINT "signature_requests_tenancyId_fkey" FOREIGN KEY ("tenancyId") REFERENCES "tenancies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signature_requests" ADD CONSTRAINT "signature_requests_documentUploadId_fkey" FOREIGN KEY ("documentUploadId") REFERENCES "uploads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

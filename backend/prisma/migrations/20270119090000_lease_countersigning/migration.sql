-- Phase 17, slice 3: counter-signing and final signed lease PDF

ALTER TYPE "SignatureRequestStatus" ADD VALUE 'COMPLETED';

ALTER TABLE "signature_requests"
  ADD COLUMN "countersignedAt" TIMESTAMP(3),
  ADD COLUMN "countersignedById" UUID,
  ADD COLUMN "countersignTypedName" TEXT,
  ADD COLUMN "countersignDrawingEnc" BYTEA,
  ADD COLUMN "countersignIp" TEXT,
  ADD COLUMN "countersignUserAgent" TEXT,
  ADD COLUMN "finalUploadId" UUID,
  ADD COLUMN "finalSha256" TEXT;

CREATE UNIQUE INDEX "signature_requests_finalUploadId_key" ON "signature_requests"("finalUploadId");

ALTER TABLE "signature_requests"
  ADD CONSTRAINT "signature_requests_finalUploadId_fkey"
  FOREIGN KEY ("finalUploadId") REFERENCES "uploads"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

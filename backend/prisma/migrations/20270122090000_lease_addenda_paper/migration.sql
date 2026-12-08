-- Phase 17, slice 6: paper addenda (stored frozen PDF, signed copy upload, withdrawal)
ALTER TABLE "lease_addenda"
  ADD COLUMN "documentUploadId" UUID,
  ADD COLUMN "signedUploadId" UUID,
  ADD COLUMN "signedUploadedAt" TIMESTAMP(3),
  ADD COLUMN "signedUploadedById" UUID,
  ADD COLUMN "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN "withdrawnById" UUID;

CREATE UNIQUE INDEX "lease_addenda_documentUploadId_key" ON "lease_addenda"("documentUploadId");
CREATE UNIQUE INDEX "lease_addenda_signedUploadId_key" ON "lease_addenda"("signedUploadId");

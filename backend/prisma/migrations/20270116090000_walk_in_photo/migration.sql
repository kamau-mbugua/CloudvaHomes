-- AlterEnum
ALTER TYPE "UploadPurpose" ADD VALUE 'WALK_IN_PHOTO';

-- AlterTable
ALTER TABLE "walk_ins" ADD COLUMN     "photoUploadId" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "walk_ins_photoUploadId_key" ON "walk_ins"("photoUploadId");

-- AddForeignKey
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_photoUploadId_fkey" FOREIGN KEY ("photoUploadId") REFERENCES "uploads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

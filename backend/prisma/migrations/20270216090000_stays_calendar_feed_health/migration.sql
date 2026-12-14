-- AlterTable
ALTER TABLE "calendar_feeds" ADD COLUMN     "failureAlertedAt" TIMESTAMP(3),
ADD COLUMN     "pausedAt" TIMESTAMP(3);

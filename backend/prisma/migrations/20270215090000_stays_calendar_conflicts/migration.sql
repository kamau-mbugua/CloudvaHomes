-- AlterTable
ALTER TABLE "external_events" ADD COLUMN     "conflictBookingId" UUID,
ADD COLUMN     "conflictDismissedAt" TIMESTAMP(3),
ADD COLUMN     "conflictDismissedById" UUID,
ADD COLUMN     "conflictSince" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "external_events_conflictBookingId_idx" ON "external_events"("conflictBookingId");

-- AddForeignKey
ALTER TABLE "external_events" ADD CONSTRAINT "external_events_conflictBookingId_fkey" FOREIGN KEY ("conflictBookingId") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "external_events" ADD CONSTRAINT "external_events_conflictDismissedById_fkey" FOREIGN KEY ("conflictDismissedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

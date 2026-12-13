-- Phase 22, slice 4: host guest ratings and review reports / moderation.
CREATE TYPE "ReviewReportReason" AS ENUM (
  'NOT_A_GUEST',
  'OFFENSIVE',
  'PERSONAL_INFO',
  'UNRELATED',
  'OTHER'
);

CREATE TYPE "ReviewDecision" AS ENUM ('KEPT', 'REMOVED');

ALTER TABLE "reviews"
  ADD COLUMN "reportReason" "ReviewReportReason",
  ADD COLUMN "reportNote" TEXT,
  ADD COLUMN "reportedAt" TIMESTAMP(3),
  ADD COLUMN "reportedById" UUID,
  ADD COLUMN "decision" "ReviewDecision",
  ADD COLUMN "decisionNote" TEXT,
  ADD COLUMN "decidedAt" TIMESTAMP(3),
  ADD COLUMN "decidedById" UUID,
  ADD CONSTRAINT "reviews_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "reviews_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "reviews_reportedAt_idx" ON "reviews"("reportedAt");

CREATE TABLE "guest_ratings" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "bookingId" UUID NOT NULL,
  "guestId" UUID NOT NULL,
  "stars" INTEGER NOT NULL,
  "note" TEXT,
  "ratedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "guest_ratings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "guest_ratings_bookingId_key" UNIQUE ("bookingId"),
  CONSTRAINT "guest_ratings_stars_chk" CHECK ("stars" BETWEEN 1 AND 5),
  CONSTRAINT "guest_ratings_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "guest_ratings_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "guests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "guest_ratings_ratedById_fkey" FOREIGN KEY ("ratedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "guest_ratings_orgId_guestId_idx" ON "guest_ratings"("orgId", "guestId");

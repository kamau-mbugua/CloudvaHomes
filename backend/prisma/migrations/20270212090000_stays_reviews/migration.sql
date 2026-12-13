-- Phase 22, slice 3: guest reviews, review request texts, and host replies.
ALTER TABLE "host_sites"
  ADD COLUMN "guestReviews" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "bookings"
  ADD COLUMN "reviewRequestedAt" TIMESTAMP(3);

CREATE TABLE "reviews" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "bookingId" UUID NOT NULL,
  "listingId" UUID NOT NULL,
  "cleanliness" INTEGER NOT NULL,
  "accuracy" INTEGER NOT NULL,
  "location" INTEGER NOT NULL,
  "value" INTEGER NOT NULL,
  "comment" TEXT,
  "guestFirstName" TEXT NOT NULL,
  "stayMonth" TEXT NOT NULL,
  "hostReply" TEXT,
  "hostRepliedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "reviews_bookingId_key" UNIQUE ("bookingId"),
  CONSTRAINT "reviews_cleanliness_chk" CHECK ("cleanliness" BETWEEN 1 AND 5),
  CONSTRAINT "reviews_accuracy_chk" CHECK ("accuracy" BETWEEN 1 AND 5),
  CONSTRAINT "reviews_location_chk" CHECK ("location" BETWEEN 1 AND 5),
  CONSTRAINT "reviews_value_chk" CHECK ("value" BETWEEN 1 AND 5),
  CONSTRAINT "reviews_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "reviews_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "reviews_orgId_listingId_createdAt_idx" ON "reviews"("orgId", "listingId", "createdAt");

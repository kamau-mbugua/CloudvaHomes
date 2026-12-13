-- Phase 20, slice 1: calendar_feeds and external_events tables.
CREATE TABLE "calendar_feeds" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "listingId" UUID NOT NULL,
  "channel" "CalendarChannel" NOT NULL,
  "label" TEXT,
  "urlEnc" BYTEA NOT NULL,
  "urlHost" TEXT NOT NULL,
  "etag" TEXT,
  "lastSyncAt" TIMESTAMP(3),
  "lastAttemptAt" TIMESTAMP(3),
  "lastError" TEXT,
  "failingSince" TIMESTAMP(3),
  "eventCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "nextSyncAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "calendar_feeds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "calendar_feeds_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "calendar_feeds_orgId_listingId_idx" ON "calendar_feeds"("orgId", "listingId");
CREATE INDEX "calendar_feeds_nextSyncAt_idx" ON "calendar_feeds"("nextSyncAt");

CREATE TABLE "external_events" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "feedId" UUID NOT NULL,
  "uid" TEXT NOT NULL,
  "checkIn" DATE NOT NULL,
  "checkOut" DATE NOT NULL,
  "summary" TEXT,
  "bookingId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "external_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_events_bookingId_key" UNIQUE ("bookingId"),
  CONSTRAINT "external_events_feedId_uid_key" UNIQUE ("feedId", "uid"),
  CONSTRAINT "external_events_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "calendar_feeds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "external_events_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "external_events_orgId_feedId_idx" ON "external_events"("orgId", "feedId");

-- Phase 21, slice 1: recurring yearly seasons on short-stay listings
CREATE TABLE "season_rules" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "toDay" TEXT NOT NULL,
    "nightlyPrice" BIGINT,
    "adjustBps" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "season_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "season_rules_price_or_adjust_chk"
      CHECK (("nightlyPrice" IS NOT NULL) <> ("adjustBps" IS NOT NULL))
);

CREATE INDEX "season_rules_listingId_idx" ON "season_rules"("listingId");

ALTER TABLE "season_rules" ADD CONSTRAINT "season_rules_listingId_fkey"
  FOREIGN KEY ("listingId") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

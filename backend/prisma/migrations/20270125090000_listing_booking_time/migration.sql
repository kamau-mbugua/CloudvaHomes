-- Phase 21, slice 3: last-minute and early-bird lead-time pricing on short-stay listings
ALTER TABLE "listings"
  ADD COLUMN "lastMinuteDays" INTEGER,
  ADD COLUMN "lastMinuteBps" INTEGER,
  ADD COLUMN "earlyBirdDays" INTEGER,
  ADD COLUMN "earlyBirdBps" INTEGER;

ALTER TABLE "listings"
  ADD CONSTRAINT "listings_booking_time_chk"
    CHECK (
      (("lastMinuteDays" IS NULL) = ("lastMinuteBps" IS NULL))
      AND (("earlyBirdDays" IS NULL) = ("earlyBirdBps" IS NULL))
      AND ("lastMinuteDays" IS NULL OR ("lastMinuteDays" BETWEEN 0 AND 30))
      AND ("lastMinuteBps" IS NULL OR ("lastMinuteBps" BETWEEN -9000 AND 30000 AND "lastMinuteBps" <> 0))
      AND ("earlyBirdDays" IS NULL OR ("earlyBirdDays" BETWEEN 1 AND 365))
      AND ("earlyBirdBps" IS NULL OR ("earlyBirdBps" BETWEEN -9000 AND 30000 AND "earlyBirdBps" <> 0))
      AND ("lastMinuteDays" IS NULL OR "earlyBirdDays" IS NULL OR "earlyBirdDays" > "lastMinuteDays")
    );

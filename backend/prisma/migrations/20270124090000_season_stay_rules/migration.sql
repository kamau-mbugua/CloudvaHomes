-- Phase 21, slice 2: stay rules per season and gap-night booking switch
ALTER TABLE "listings"
  ADD COLUMN "fillGapNights" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "season_rules"
  ADD COLUMN "minNights" INTEGER,
  ADD COLUMN "maxNights" INTEGER,
  ADD COLUMN "checkInDays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

ALTER TABLE "season_rules"
  DROP CONSTRAINT "season_rules_price_or_adjust_chk";

ALTER TABLE "season_rules"
  ADD CONSTRAINT "season_rules_effect_chk"
    CHECK (
      NOT ("nightlyPrice" IS NOT NULL AND "adjustBps" IS NOT NULL)
      AND (
        "nightlyPrice" IS NOT NULL
        OR "adjustBps" IS NOT NULL
        OR "minNights" IS NOT NULL
        OR "maxNights" IS NOT NULL
        OR cardinality("checkInDays") > 0
      )
    );

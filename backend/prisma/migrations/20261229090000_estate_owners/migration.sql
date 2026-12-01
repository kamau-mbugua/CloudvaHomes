-- Phase 16, slice 1: estate mode, unit owners and who pays.

CREATE TYPE "PropertyMode" AS ENUM ('RENTAL', 'ESTATE', 'SECTIONAL');

ALTER TABLE "properties"
  ADD COLUMN "mode" "PropertyMode" NOT NULL DEFAULT 'RENTAL';

CREATE TYPE "TenancyKind" AS ENUM ('OCCUPANCY', 'OWNERSHIP');

ALTER TABLE "tenancies"
  ADD COLUMN "kind" "TenancyKind" NOT NULL DEFAULT 'OCCUPANCY',
  ADD COLUMN "quotaBps" INTEGER;

ALTER TABLE "tenancies"
  ADD CONSTRAINT "tenancies_quota_bps_check"
    CHECK ("quotaBps" IS NULL OR ("kind" = 'OWNERSHIP' AND "quotaBps" BETWEEN 1 AND 10000));

CREATE TYPE "ChargeBillTo" AS ENUM ('OCCUPANT', 'OWNER', 'OCCUPANT_OR_OWNER');

ALTER TABLE "charge_types"
  ADD COLUMN "billTo" "ChargeBillTo" NOT NULL DEFAULT 'OCCUPANT';

-- Recreate `tenancies_one_current_per_unit` for occupancy tenancies only, and add a separate
-- partial unique index so each unit has at most one current owner.
DROP INDEX "tenancies_one_current_per_unit";

CREATE UNIQUE INDEX "tenancies_one_current_per_unit" ON "tenancies"("unitId")
  WHERE "status" IN ('ACTIVE', 'NOTICE') AND "kind" = 'OCCUPANCY';

CREATE UNIQUE INDEX "tenancies_one_owner_per_unit" ON "tenancies"("unitId")
  WHERE "status" IN ('ACTIVE', 'NOTICE') AND "kind" = 'OWNERSHIP';

-- Phase 18, slice 5: tenant ratings, vendor ratings, and vendor service area.

ALTER TABLE "vendors"
  ADD COLUMN "propertyIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

ALTER TABLE "maintenance_requests"
  ADD COLUMN "tenantRating" INTEGER,
  ADD COLUMN "tenantRatingComment" TEXT,
  ADD COLUMN "tenantRatedAt" TIMESTAMP(3);

ALTER TABLE "maintenance_requests"
  ADD CONSTRAINT "maintenance_requests_tenant_rating_chk"
  CHECK ("tenantRating" IS NULL OR ("tenantRating" >= 1 AND "tenantRating" <= 5));

ALTER TABLE "work_orders"
  ADD COLUMN "vendorRating" INTEGER,
  ADD COLUMN "vendorRatingNote" TEXT;

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_vendor_rating_chk"
  CHECK ("vendorRating" IS NULL OR ("vendorRating" >= 1 AND "vendorRating" <= 5));

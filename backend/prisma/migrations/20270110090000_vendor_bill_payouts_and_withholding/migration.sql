-- Phase 18, slice 4: vendor withholding tax and M-Pesa B2C vendor bill payouts

ALTER TABLE "vendors"
  ADD COLUMN "payoutUpdatedById" UUID;

ALTER TABLE "vendors"
  ADD CONSTRAINT "vendors_payoutUpdatedById_fkey"
  FOREIGN KEY ("payoutUpdatedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "vendor_bills"
  ADD COLUMN "withholdingRateBps" INTEGER,
  ADD COLUMN "withholdingAmount" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "withholdingExemptReason" TEXT;

ALTER TABLE "payouts"
  ADD COLUMN "vendorBillId" UUID;

ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_vendorBillId_fkey"
  FOREIGN KEY ("vendorBillId") REFERENCES "vendor_bills"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one target (remittance, deposit settlement, OR vendor bill) per payout.
ALTER TABLE "payouts"
  DROP CONSTRAINT "payouts_exactly_one_target_chk";

ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_exactly_one_target_chk"
  CHECK (
    (CASE WHEN "remittanceId" IS NOT NULL THEN 1 ELSE 0 END)
    + (CASE WHEN "depositSettlementId" IS NOT NULL THEN 1 ELSE 0 END)
    + (CASE WHEN "vendorBillId" IS NOT NULL THEN 1 ELSE 0 END)
    = 1
  );

CREATE INDEX "payouts_orgId_vendorBillId_idx"
  ON "payouts" ("orgId", "vendorBillId");

-- At most one payout in flight (or awaiting a person's check) per vendor bill.
CREATE UNIQUE INDEX "payouts_one_open_per_vendor_bill"
  ON "payouts" ("vendorBillId")
  WHERE "state" IN ('PENDING', 'UNCERTAIN');

-- Grant vendor-bills:pay to existing built-in ACCOUNTANT roles of LANDLORD and AGENCY
-- organisations. OWNER already has all permissions; MANAGER, CARETAKER, HOST roles and
-- custom roles remain untouched. Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['vendor-bills:pay']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" = 'ACCOUNTANT'
   AND NOT (ARRAY['vendor-bills:pay'] <@ r."permissions");

-- Phase 18, slice 3: work-order approval limits (organisation limit + agency landlord limit)

ALTER TYPE "ApprovalRuleKind" ADD VALUE 'WORK_ORDER';
ALTER TYPE "WorkOrderActor" ADD VALUE 'LANDLORD';

CREATE TYPE "WorkOrderLandlordApproval" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

ALTER TABLE "management_agreements"
  ADD COLUMN "repairApprovalLimit" BIGINT;

ALTER TABLE "work_orders"
  ADD COLUMN "landlordApproval" "WorkOrderLandlordApproval",
  ADD COLUMN "landlordApprovalAmount" BIGINT,
  ADD COLUMN "landlordRequestedAt" TIMESTAMP(3),
  ADD COLUMN "landlordRequestedById" UUID,
  ADD COLUMN "landlordDecidedAt" TIMESTAMP(3),
  ADD COLUMN "landlordDecisionNote" TEXT,
  ADD COLUMN "landlordDecidedByUserId" UUID,
  ADD COLUMN "landlordRecordedById" UUID;

CREATE INDEX "work_orders_orgId_landlordApproval_idx"
  ON "work_orders"("orgId", "landlordApproval");

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_landlordRequestedById_fkey"
  FOREIGN KEY ("landlordRequestedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_landlordDecidedByUserId_fkey"
  FOREIGN KEY ("landlordDecidedByUserId") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_landlordRecordedById_fkey"
  FOREIGN KEY ("landlordRecordedById") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Grant work-orders:approve to existing built-in MANAGER roles of LANDLORD and AGENCY
-- organisations. OWNER already has all permissions; CARETAKER, ACCOUNTANT, HOST roles and
-- custom roles remain untouched. Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['work-orders:approve']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" = 'MANAGER'
   AND NOT (ARRAY['work-orders:approve'] <@ r."permissions");

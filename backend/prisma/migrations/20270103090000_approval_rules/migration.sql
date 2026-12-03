-- Phase 26, slice 3: approval rules for outgoing money (remittances and deposit refunds)

CREATE TYPE "ApprovalRuleKind" AS ENUM ('REMITTANCE', 'DEPOSIT_REFUND');

CREATE TABLE "approval_rules" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "kind" "ApprovalRuleKind" NOT NULL,
  "minAmount" BIGINT NOT NULL,
  "updatedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "approval_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "approval_rules_orgId_kind_key" ON "approval_rules"("orgId", "kind");

ALTER TABLE "approval_rules"
  ADD CONSTRAINT "approval_rules_orgId_fkey"
  FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "approval_rules"
  ADD CONSTRAINT "approval_rules_updatedById_fkey"
  FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Preserve existing "second approver for deposit refunds" opt-in as a DEPOSIT_REFUND rule for every amount.
INSERT INTO "approval_rules" ("id", "orgId", "kind", "minAmount", "createdAt", "updatedAt")
SELECT gen_random_uuid(), "id", 'DEPOSIT_REFUND'::"ApprovalRuleKind", 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "organizations"
WHERE "depositRefundSecondApprover" = true;

ALTER TABLE "organizations"
  DROP COLUMN "depositRefundSecondApprover";

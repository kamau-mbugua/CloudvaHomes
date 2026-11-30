-- Phase 14, slice 3: deposit refund payouts via M-Pesa B2C.

ALTER TABLE "payouts"
  ALTER COLUMN "remittanceId" DROP NOT NULL,
  ADD COLUMN "depositSettlementId" UUID;

-- Exactly one target (remittance OR deposit settlement) per payout.
ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_exactly_one_target_chk"
  CHECK (
    ("remittanceId" IS NOT NULL AND "depositSettlementId" IS NULL)
    OR ("remittanceId" IS NULL AND "depositSettlementId" IS NOT NULL)
  );

CREATE INDEX "payouts_orgId_depositSettlementId_idx"
  ON "payouts" ("orgId", "depositSettlementId");

-- At most one payout in flight (or awaiting a person's check) per deposit settlement.
CREATE UNIQUE INDEX "payouts_one_open_per_deposit_settlement"
  ON "payouts" ("depositSettlementId")
  WHERE "state" IN ('PENDING', 'UNCERTAIN');

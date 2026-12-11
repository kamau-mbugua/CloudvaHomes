-- Phase 23, slice 8: automatic M-Pesa B2B lender payments

ALTER TABLE "org_financial_products"
  ADD COLUMN "lenderPayments" "LenderPaymentMode" NOT NULL DEFAULT 'RECORDED';

ALTER TABLE "payouts"
  ADD COLUMN "lenderPaymentId" UUID,
  ALTER COLUMN "phone" DROP NOT NULL,
  ADD COLUMN "paybill" TEXT,
  ADD COLUMN "accountReference" TEXT;

ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_lenderPaymentId_fkey"
  FOREIGN KEY ("lenderPaymentId") REFERENCES "lender_payments"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one target (remittance, deposit settlement, vendor bill, OR lender payment) per payout.
ALTER TABLE "payouts"
  DROP CONSTRAINT "payouts_exactly_one_target_chk";

ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_exactly_one_target_chk"
  CHECK (
    (CASE WHEN "remittanceId" IS NOT NULL THEN 1 ELSE 0 END)
    + (CASE WHEN "depositSettlementId" IS NOT NULL THEN 1 ELSE 0 END)
    + (CASE WHEN "vendorBillId" IS NOT NULL THEN 1 ELSE 0 END)
    + (CASE WHEN "lenderPaymentId" IS NOT NULL THEN 1 ELSE 0 END)
    = 1
  );

-- A payout has either a phone (B2C) or a paybill + accountReference (B2B), never neither and never both.
ALTER TABLE "payouts"
  ADD CONSTRAINT "payouts_destination_chk"
  CHECK (
    ("phone" IS NOT NULL AND "paybill" IS NULL)
    OR ("phone" IS NULL AND "paybill" IS NOT NULL AND "accountReference" IS NOT NULL)
  );

CREATE INDEX "payouts_orgId_lenderPaymentId_idx"
  ON "payouts" ("orgId", "lenderPaymentId");

-- At most one payout in flight (or awaiting a person's check) per lender payment.
CREATE UNIQUE INDEX "payouts_one_open_per_lender_payment"
  ON "payouts" ("lenderPaymentId")
  WHERE "lenderPaymentId" IS NOT NULL AND "state" IN ('PENDING', 'UNCERTAIN');

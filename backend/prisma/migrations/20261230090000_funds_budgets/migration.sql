-- Phase 16, slice 2: estate funds, budgets, apportionment and fund ledger.

CREATE TYPE "FundKind" AS ENUM ('OPERATING', 'SINKING', 'RESERVE', 'LEVY');

CREATE TYPE "ApportionBasis" AS ENUM ('QUOTA', 'FLOOR_AREA', 'EQUAL', 'UNIT_TYPE');

CREATE TYPE "FundEntryKind" AS ENUM ('CONTRIBUTION', 'EXPENSE', 'ADJUSTMENT');

CREATE TABLE "funds" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "kind" "FundKind" NOT NULL,
  "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "funds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "funds_propertyId_fkey"
    FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "funds_propertyId_name_key" ON "funds"("propertyId", "name");
CREATE INDEX "funds_orgId_propertyId_idx" ON "funds"("orgId", "propertyId");

ALTER TABLE "charge_types"
  ADD COLUMN "fundId" UUID,
  ADD COLUMN "everyMonths" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "charge_types"
  ADD CONSTRAINT "charge_types_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "charge_types_every_months_check"
    CHECK ("everyMonths" IN (1, 3));

ALTER TABLE "recurring_expenses"
  ADD COLUMN "fundId" UUID;

ALTER TABLE "recurring_expenses"
  ADD CONSTRAINT "recurring_expenses_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "expenses"
  ADD COLUMN "fundId" UUID;

ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "fund_budgets" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "fundId" UUID NOT NULL,
  "year" INTEGER NOT NULL,
  "amount" BIGINT NOT NULL,
  "basis" "ApportionBasis" NOT NULL,
  "everyMonths" INTEGER NOT NULL DEFAULT 1,
  "unitTypeAmounts" JSONB,
  "chargeTypeId" UUID NOT NULL,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "fund_budgets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fund_budgets_every_months_check"
    CHECK ("everyMonths" IN (1, 3)),
  CONSTRAINT "fund_budgets_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fund_budgets_chargeTypeId_fkey"
    FOREIGN KEY ("chargeTypeId") REFERENCES "charge_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "fund_budgets_fundId_year_key" ON "fund_budgets"("fundId", "year");
CREATE INDEX "fund_budgets_chargeTypeId_idx" ON "fund_budgets"("chargeTypeId");

CREATE TABLE "charge_unit_amounts" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "chargeTypeId" UUID NOT NULL,
  "unitId" UUID NOT NULL,
  "fromPeriod" TEXT NOT NULL,
  "amount" BIGINT NOT NULL,
  "budgetId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "charge_unit_amounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "charge_unit_amounts_chargeTypeId_fkey"
    FOREIGN KEY ("chargeTypeId") REFERENCES "charge_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "charge_unit_amounts_unitId_fkey"
    FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "charge_unit_amounts_budgetId_fkey"
    FOREIGN KEY ("budgetId") REFERENCES "fund_budgets"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "charge_unit_amounts_chargeTypeId_unitId_fromPeriod_key"
  ON "charge_unit_amounts"("chargeTypeId", "unitId", "fromPeriod");
CREATE INDEX "charge_unit_amounts_chargeTypeId_fromPeriod_idx"
  ON "charge_unit_amounts"("chargeTypeId", "fromPeriod");

CREATE TABLE "fund_ledger_entries" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "fundId" UUID NOT NULL,
  "kind" "FundEntryKind" NOT NULL,
  "amount" BIGINT NOT NULL,
  "occurredAt" DATE NOT NULL,
  "paymentId" UUID,
  "allocationId" UUID,
  "invoiceId" UUID,
  "expenseId" UUID,
  "memo" TEXT,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "fund_ledger_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fund_ledger_entries_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fund_ledger_entries_paymentId_fkey"
    FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fund_ledger_entries_allocationId_fkey"
    FOREIGN KEY ("allocationId") REFERENCES "payment_allocations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fund_ledger_entries_invoiceId_fkey"
    FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fund_ledger_entries_expenseId_fkey"
    FOREIGN KEY ("expenseId") REFERENCES "expenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "fund_ledger_entries_fundId_occurredAt_idx"
  ON "fund_ledger_entries"("fundId", "occurredAt");
CREATE INDEX "fund_ledger_entries_expenseId_idx"
  ON "fund_ledger_entries"("expenseId");
CREATE INDEX "fund_ledger_entries_allocationId_idx"
  ON "fund_ledger_entries"("allocationId");

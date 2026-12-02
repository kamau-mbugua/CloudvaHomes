-- Phase 16, slice 3: special levies and monthly instalments.

CREATE TYPE "LevyStatus" AS ENUM ('DRAFT', 'ISSUED', 'CANCELLED');

CREATE TABLE "levies" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "propertyId" UUID NOT NULL,
  "fundId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "reason" TEXT,
  "total" BIGINT NOT NULL,
  "basis" "ApportionBasis" NOT NULL,
  "unitTypeAmounts" JSONB,
  "instalments" INTEGER NOT NULL,
  "firstIssueOn" DATE NOT NULL,
  "chargeTypeId" UUID,
  "status" "LevyStatus" NOT NULL DEFAULT 'DRAFT',
  "issuedAt" TIMESTAMP(3),
  "issuedById" UUID,
  "cancelledAt" TIMESTAMP(3),
  "cancelledById" UUID,
  "cancelReason" TEXT,
  "createdById" UUID NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "levies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "levies_instalments_check"
    CHECK ("instalments" BETWEEN 1 AND 24),
  CONSTRAINT "levies_propertyId_fkey"
    FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "levies_fundId_fkey"
    FOREIGN KEY ("fundId") REFERENCES "funds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "levies_chargeTypeId_fkey"
    FOREIGN KEY ("chargeTypeId") REFERENCES "charge_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "levies_chargeTypeId_key" ON "levies"("chargeTypeId");
CREATE INDEX "levies_orgId_propertyId_status_idx" ON "levies"("orgId", "propertyId", "status");
CREATE INDEX "levies_fundId_status_idx" ON "levies"("fundId", "status");

CREATE TABLE "levy_instalments" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "levyId" UUID NOT NULL,
  "number" INTEGER NOT NULL,
  "issueOn" DATE NOT NULL,

  CONSTRAINT "levy_instalments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "levy_instalments_levyId_fkey"
    FOREIGN KEY ("levyId") REFERENCES "levies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "levy_instalments_levyId_number_key" ON "levy_instalments"("levyId", "number");
CREATE INDEX "levy_instalments_issueOn_idx" ON "levy_instalments"("issueOn");

CREATE TABLE "levy_charges" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "levyId" UUID NOT NULL,
  "instalmentId" UUID NOT NULL,
  "unitId" UUID NOT NULL,
  "amount" BIGINT NOT NULL,
  "invoiceId" UUID,
  "billedAt" TIMESTAMP(3),

  CONSTRAINT "levy_charges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "levy_charges_levyId_fkey"
    FOREIGN KEY ("levyId") REFERENCES "levies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "levy_charges_instalmentId_fkey"
    FOREIGN KEY ("instalmentId") REFERENCES "levy_instalments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "levy_charges_unitId_fkey"
    FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "levy_charges_invoiceId_fkey"
    FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "levy_charges_instalmentId_unitId_key"
  ON "levy_charges"("instalmentId", "unitId");
CREATE INDEX "levy_charges_levyId_idx" ON "levy_charges"("levyId");
CREATE INDEX "levy_charges_invoiceId_idx" ON "levy_charges"("invoiceId");

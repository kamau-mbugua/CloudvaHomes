-- Phase 24, slice 1: chart of accounts, account mappings, and accounting permissions

CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');

CREATE TABLE "chart_accounts" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chart_accounts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "account_mappings" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_mappings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chart_accounts_orgId_code_key" ON "chart_accounts"("orgId", "code");

CREATE UNIQUE INDEX "account_mappings_orgId_key_key" ON "account_mappings"("orgId", "key");

-- Grant accounting:view and accounting:manage to existing built-in ACCOUNTANT roles
-- of LANDLORD and AGENCY organisations. Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['accounting:view', 'accounting:manage']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" = 'ACCOUNTANT'
   AND NOT (ARRAY['accounting:view', 'accounting:manage'] <@ r."permissions");

-- Grant accounting:view to existing built-in MANAGER roles of LANDLORD and AGENCY organisations.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['accounting:view']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" = 'MANAGER'
   AND NOT (ARRAY['accounting:view'] <@ r."permissions");

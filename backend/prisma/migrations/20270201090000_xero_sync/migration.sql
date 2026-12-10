-- AlterEnum
ALTER TYPE "AccountingProvider" ADD VALUE 'XERO';

-- AlterTable
ALTER TABLE "accounting_account_links" ADD COLUMN "externalCode" TEXT;

-- AlterTable
ALTER TABLE "accounting_sync_days" ALTER COLUMN "syncToken" DROP NOT NULL;

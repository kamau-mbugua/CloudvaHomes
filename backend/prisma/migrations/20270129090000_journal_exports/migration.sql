-- CreateEnum
CREATE TYPE "JournalExportFormat" AS ENUM ('CSV', 'XLSX', 'PASTEL', 'IIF');

-- CreateTable
CREATE TABLE "journal_exports" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "format" "JournalExportFormat" NOT NULL,
    "actorId" UUID NOT NULL,
    "journalHash" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "entryCount" INTEGER NOT NULL,
    "totalDebit" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "journal_exports_orgId_period_createdAt_idx" ON "journal_exports"("orgId", "period", "createdAt");

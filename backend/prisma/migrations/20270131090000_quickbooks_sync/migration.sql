-- CreateEnum
CREATE TYPE "AccountingProvider" AS ENUM ('QUICKBOOKS');

-- CreateEnum
CREATE TYPE "AccountingConnectionStatus" AS ENUM ('CONNECTED', 'NEEDS_RECONNECT', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "AccountingSyncTrigger" AS ENUM ('SCHEDULED', 'MANUAL');

-- CreateEnum
CREATE TYPE "AccountingSyncAction" AS ENUM ('CREATED', 'UPDATED', 'DELETED', 'FAILED');

-- CreateTable
CREATE TABLE "accounting_connections" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "provider" "AccountingProvider" NOT NULL,
    "externalTenantId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "status" "AccountingConnectionStatus" NOT NULL,
    "tokensEnc" BYTEA,
    "accessExpiresAt" TIMESTAMP(3),
    "refreshExpiresAt" TIMESTAMP(3),
    "syncFrom" TEXT NOT NULL,
    "syncRequestedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastError" TEXT,
    "connectedById" UUID NOT NULL,
    "disconnectedById" UUID,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_account_links" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "externalName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_account_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_sync_days" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "syncToken" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_sync_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_sync_months" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accounting_sync_months_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_sync_runs" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "trigger" "AccountingSyncTrigger" NOT NULL,
    "startedById" UUID,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "created" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "deleted" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "accounting_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_sync_events" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "day" TEXT NOT NULL,
    "action" "AccountingSyncAction" NOT NULL,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_sync_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_connect_attempts" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "stateHash" TEXT NOT NULL,
    "syncFrom" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounting_connect_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "accounting_connections_status_leaseUntil_idx" ON "accounting_connections"("status", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_connections_orgId_provider_externalTenantId_key" ON "accounting_connections"("orgId", "provider", "externalTenantId");

-- Partial unique index: at most one non-DISCONNECTED connection per organisation
CREATE UNIQUE INDEX "accounting_connections_org_active_uidx" ON "accounting_connections"("orgId") WHERE "status" <> 'DISCONNECTED';

-- CreateIndex
CREATE INDEX "accounting_account_links_orgId_connectionId_idx" ON "accounting_account_links"("orgId", "connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_account_links_connectionId_code_key" ON "accounting_account_links"("connectionId", "code");

-- CreateIndex
CREATE INDEX "accounting_sync_days_orgId_connectionId_day_idx" ON "accounting_sync_days"("orgId", "connectionId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_sync_days_connectionId_day_key" ON "accounting_sync_days"("connectionId", "day");

-- CreateIndex
CREATE INDEX "accounting_sync_months_orgId_connectionId_idx" ON "accounting_sync_months"("orgId", "connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_sync_months_connectionId_period_key" ON "accounting_sync_months"("connectionId", "period");

-- CreateIndex
CREATE INDEX "accounting_sync_runs_orgId_connectionId_startedAt_idx" ON "accounting_sync_runs"("orgId", "connectionId", "startedAt");

-- CreateIndex
CREATE INDEX "accounting_sync_events_orgId_runId_idx" ON "accounting_sync_events"("orgId", "runId");

-- CreateIndex
CREATE UNIQUE INDEX "accounting_connect_attempts_stateHash_key" ON "accounting_connect_attempts"("stateHash");

-- CreateIndex
CREATE INDEX "accounting_connect_attempts_orgId_idx" ON "accounting_connect_attempts"("orgId");

-- AddForeignKey
ALTER TABLE "accounting_account_links" ADD CONSTRAINT "accounting_account_links_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "accounting_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_sync_days" ADD CONSTRAINT "accounting_sync_days_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "accounting_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_sync_months" ADD CONSTRAINT "accounting_sync_months_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "accounting_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_sync_runs" ADD CONSTRAINT "accounting_sync_runs_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "accounting_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_sync_events" ADD CONSTRAINT "accounting_sync_events_runId_fkey" FOREIGN KEY ("runId") REFERENCES "accounting_sync_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

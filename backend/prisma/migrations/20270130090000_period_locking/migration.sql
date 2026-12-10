-- AlterEnum
ALTER TYPE "ApprovalRuleKind" ADD VALUE 'BOOKS_UNLOCK';

-- CreateEnum
CREATE TYPE "PeriodLockEventKind" AS ENUM ('LOCK', 'UNLOCK');

-- CreateEnum
CREATE TYPE "PeriodLockEventStatus" AS ENUM ('APPLIED', 'PENDING', 'REJECTED');

-- CreateTable
CREATE TABLE "period_lock_events" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "kind" "PeriodLockEventKind" NOT NULL,
    "throughPeriod" TEXT,
    "status" "PeriodLockEventStatus" NOT NULL,
    "reason" TEXT,
    "requestedById" UUID NOT NULL,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "period_lock_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "period_lock_months" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "journalHash" TEXT NOT NULL,
    "entryCount" INTEGER NOT NULL,
    "totalDebit" BIGINT NOT NULL,

    CONSTRAINT "period_lock_months_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "period_lock_events_orgId_appliedAt_idx" ON "period_lock_events"("orgId", "appliedAt");

-- CreateIndex
CREATE INDEX "period_lock_events_orgId_status_idx" ON "period_lock_events"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "period_lock_months_eventId_period_key" ON "period_lock_months"("eventId", "period");

-- CreateIndex
CREATE INDEX "period_lock_months_orgId_period_idx" ON "period_lock_months"("orgId", "period");

-- AddForeignKey
ALTER TABLE "period_lock_months" ADD CONSTRAINT "period_lock_months_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "period_lock_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

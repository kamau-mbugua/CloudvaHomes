-- Phase 18, slice 6: whole-property maintenance requests and planned maintenance schedules.

-- CreateTable
CREATE TABLE "planned_jobs" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "unitId" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" "MaintenanceCategory" NOT NULL DEFAULT 'OTHER',
    "priority" "MaintenancePriority" NOT NULL DEFAULT 'MEDIUM',
    "vendorId" UUID,
    "instructions" TEXT,
    "quoteRequired" BOOLEAN NOT NULL DEFAULT true,
    "agreedAmount" BIGINT,
    "autoSend" BOOLEAN NOT NULL DEFAULT false,
    "everyMonths" INTEGER NOT NULL,
    "dayOfMonth" INTEGER NOT NULL,
    "nextDue" DATE NOT NULL,
    "endDate" DATE,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "planned_jobs_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "maintenance_requests"
    ALTER COLUMN "unitId" DROP NOT NULL,
    ADD COLUMN "plannedJobId" UUID,
    ADD COLUMN "plannedFor" DATE;

-- CreateIndex
CREATE INDEX "planned_jobs_orgId_status_nextDue_idx" ON "planned_jobs"("orgId", "status", "nextDue");
CREATE INDEX "planned_jobs_orgId_propertyId_idx" ON "planned_jobs"("orgId", "propertyId");
CREATE UNIQUE INDEX "maintenance_requests_plannedJobId_plannedFor_key" ON "maintenance_requests"("plannedJobId", "plannedFor");
CREATE INDEX "maintenance_requests_orgId_plannedJobId_idx" ON "maintenance_requests"("orgId", "plannedJobId");

-- AddForeignKey
ALTER TABLE "planned_jobs" ADD CONSTRAINT "planned_jobs_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "planned_jobs" ADD CONSTRAINT "planned_jobs_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "planned_jobs" ADD CONSTRAINT "planned_jobs_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "planned_jobs" ADD CONSTRAINT "planned_jobs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_plannedJobId_fkey" FOREIGN KEY ("plannedJobId") REFERENCES "planned_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

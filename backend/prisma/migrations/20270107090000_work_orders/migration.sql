-- Phase 18, slice 1: work orders and the vendor's link.

CREATE TYPE "WorkOrderStatus" AS ENUM (
  'DRAFT',
  'SENT',
  'QUOTED',
  'APPROVED',
  'IN_PROGRESS',
  'DONE',
  'VERIFIED',
  'PAID',
  'CANCELLED'
);

CREATE TYPE "WorkOrderActor" AS ENUM ('STAFF', 'VENDOR');

CREATE TABLE "work_orders" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "maintenanceRequestId" UUID NOT NULL,
  "vendorId" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "status" "WorkOrderStatus" NOT NULL DEFAULT 'DRAFT',
  "instructions" TEXT,
  "quoteRequired" BOOLEAN NOT NULL DEFAULT true,
  "agreedAmount" BIGINT,
  "quoteTotal" BIGINT,
  "quoteNote" TEXT,
  "quotedAt" TIMESTAMP(3),
  "quotePhotoUploadIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "approvedAmount" BIGINT,
  "approvedAt" TIMESTAMP(3),
  "approvedById" UUID,
  "tokenHash" TEXT,
  "tokenEnc" BYTEA,
  "photoUploadIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "sentAt" TIMESTAMP(3),
  "acceptedAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3),
  "doneAt" TIMESTAMP(3),
  "verifiedAt" TIMESTAMP(3),
  "doneNote" TEXT,
  "verifiedById" UUID,
  "cancelledAt" TIMESTAMP(3),
  "cancelledById" UUID,
  "cancelReason" TEXT,
  "declinedByVendor" BOOLEAN NOT NULL DEFAULT false,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "work_orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "work_order_quote_lines" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "workOrderId" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "description" TEXT NOT NULL,
  "quantity" DECIMAL(14, 3) NOT NULL,
  "unitAmount" BIGINT NOT NULL,
  "amount" BIGINT NOT NULL,

  CONSTRAINT "work_order_quote_lines_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "work_order_updates" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "workOrderId" UUID NOT NULL,
  "actor" "WorkOrderActor" NOT NULL,
  "userId" UUID,
  "fromStatus" "WorkOrderStatus",
  "toStatus" "WorkOrderStatus",
  "note" TEXT,
  "photoUploadIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "work_order_updates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "work_orders_tokenHash_key" ON "work_orders"("tokenHash");
CREATE UNIQUE INDEX "work_orders_orgId_number_key" ON "work_orders"("orgId", "number");
CREATE INDEX "work_orders_orgId_maintenanceRequestId_idx" ON "work_orders"("orgId", "maintenanceRequestId");
CREATE INDEX "work_orders_orgId_vendorId_status_idx" ON "work_orders"("orgId", "vendorId", "status");

CREATE INDEX "work_order_quote_lines_workOrderId_idx" ON "work_order_quote_lines"("workOrderId");

CREATE INDEX "work_order_updates_workOrderId_createdAt_idx" ON "work_order_updates"("workOrderId", "createdAt");

ALTER TABLE "work_orders"
  ADD CONSTRAINT "work_orders_maintenanceRequestId_fkey"
    FOREIGN KEY ("maintenanceRequestId") REFERENCES "maintenance_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "work_orders_vendorId_fkey"
    FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "work_orders_approvedById_fkey"
    FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "work_orders_verifiedById_fkey"
    FOREIGN KEY ("verifiedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "work_orders_cancelledById_fkey"
    FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "work_orders_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "work_order_quote_lines"
  ADD CONSTRAINT "work_order_quote_lines_workOrderId_fkey"
    FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "work_order_updates"
  ADD CONSTRAINT "work_order_updates_workOrderId_fkey"
    FOREIGN KEY ("workOrderId") REFERENCES "work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "work_order_updates_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

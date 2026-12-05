-- Phase 27, slice 1 (part 1): schema for visitor passes, gate events, property toggle, and GUARD enum value.

ALTER TYPE "SystemRoleKey" ADD VALUE IF NOT EXISTS 'GUARD';

CREATE TYPE "VisitorPassStatus" AS ENUM ('ACTIVE', 'CANCELLED');
CREATE TYPE "GateEventKind" AS ENUM ('ENTRY', 'EXIT');

ALTER TABLE "properties"
    ADD COLUMN "visitorPassesEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "visitor_passes" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "createdById" UUID,
    "visitorName" TEXT NOT NULL,
    "visitorPhone" TEXT NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE NOT NULL,
    "maxEntries" INTEGER NOT NULL DEFAULT 1,
    "entriesUsed" INTEGER NOT NULL DEFAULT 0,
    "resendCount" INTEGER NOT NULL DEFAULT 0,
    "codeHash" TEXT NOT NULL,
    "codeEnc" BYTEA NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEnc" BYTEA NOT NULL,
    "status" "VisitorPassStatus" NOT NULL DEFAULT 'ACTIVE',
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "visitor_passes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gate_events" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "visitorPassId" UUID NOT NULL,
    "kind" "GateEventKind" NOT NULL,
    "entryEventId" UUID,
    "plate" TEXT,
    "recordedById" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gate_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "visitor_passes_propertyId_codeHash_key" ON "visitor_passes"("propertyId", "codeHash");
CREATE UNIQUE INDEX "visitor_passes_tokenHash_key" ON "visitor_passes"("tokenHash");
CREATE INDEX "visitor_passes_orgId_propertyId_createdAt_idx" ON "visitor_passes"("orgId", "propertyId", "createdAt");
CREATE INDEX "visitor_passes_orgId_tenantId_createdAt_idx" ON "visitor_passes"("orgId", "tenantId", "createdAt");
CREATE INDEX "visitor_passes_orgId_unitId_status_idx" ON "visitor_passes"("orgId", "unitId", "status");

CREATE UNIQUE INDEX "gate_events_entryEventId_key" ON "gate_events"("entryEventId");
CREATE INDEX "gate_events_orgId_propertyId_at_idx" ON "gate_events"("orgId", "propertyId", "at");
CREATE INDEX "gate_events_orgId_visitorPassId_at_idx" ON "gate_events"("orgId", "visitorPassId", "at");

ALTER TABLE "visitor_passes" ADD CONSTRAINT "visitor_passes_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visitor_passes" ADD CONSTRAINT "visitor_passes_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visitor_passes" ADD CONSTRAINT "visitor_passes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visitor_passes" ADD CONSTRAINT "visitor_passes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "visitor_passes" ADD CONSTRAINT "visitor_passes_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "gate_events" ADD CONSTRAINT "gate_events_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "gate_events" ADD CONSTRAINT "gate_events_visitorPassId_fkey" FOREIGN KEY ("visitorPassId") REFERENCES "visitor_passes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "gate_events" ADD CONSTRAINT "gate_events_entryEventId_fkey" FOREIGN KEY ("entryEventId") REFERENCES "gate_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "gate_events" ADD CONSTRAINT "gate_events_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

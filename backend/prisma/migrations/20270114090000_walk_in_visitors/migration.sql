-- Phase 27, slice 2: walk-in visitors, resident notices, and optional GateEvent.visitorPassId / walkInId.

CREATE TYPE "WalkInStatus" AS ENUM (
    'PENDING',
    'APPROVED',
    'REJECTED',
    'GUARD_ADMITTED',
    'GUARD_REFUSED'
);

CREATE TABLE "walk_ins" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "propertyId" UUID NOT NULL,
    "unitId" UUID NOT NULL,
    "recordedById" UUID NOT NULL,
    "visitorName" TEXT NOT NULL,
    "visitorPhone" TEXT,
    "plate" TEXT,
    "reason" TEXT,
    "status" "WalkInStatus" NOT NULL DEFAULT 'PENDING',
    "decidedByTenantId" UUID,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "entryEventId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "walk_ins_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "walk_in_notices" (
    "id" UUID NOT NULL,
    "orgId" UUID NOT NULL,
    "walkInId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEnc" BYTEA NOT NULL,
    "smsSent" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "walk_in_notices_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "gate_events"
    ALTER COLUMN "visitorPassId" DROP NOT NULL,
    ADD COLUMN "walkInId" UUID;

-- Existing rows all have a non-null visitorPassId and NULL walkInId, so every existing row stays valid.
ALTER TABLE "gate_events"
    ADD CONSTRAINT "gate_events_source_xor_chk"
    CHECK (("visitorPassId" IS NOT NULL) <> ("walkInId" IS NOT NULL));

CREATE UNIQUE INDEX "walk_ins_entryEventId_key" ON "walk_ins"("entryEventId");
CREATE INDEX "walk_ins_orgId_propertyId_createdAt_idx" ON "walk_ins"("orgId", "propertyId", "createdAt");
CREATE INDEX "walk_ins_orgId_unitId_status_idx" ON "walk_ins"("orgId", "unitId", "status");

CREATE UNIQUE INDEX "walk_in_notices_tokenHash_key" ON "walk_in_notices"("tokenHash");
CREATE UNIQUE INDEX "walk_in_notices_walkInId_tenantId_key" ON "walk_in_notices"("walkInId", "tenantId");
CREATE INDEX "walk_in_notices_walkInId_idx" ON "walk_in_notices"("walkInId");

CREATE INDEX "gate_events_orgId_walkInId_at_idx" ON "gate_events"("orgId", "walkInId", "at");

ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_decidedByTenantId_fkey" FOREIGN KEY ("decidedByTenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "walk_ins" ADD CONSTRAINT "walk_ins_entryEventId_fkey" FOREIGN KEY ("entryEventId") REFERENCES "gate_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "walk_in_notices" ADD CONSTRAINT "walk_in_notices_walkInId_fkey" FOREIGN KEY ("walkInId") REFERENCES "walk_ins"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "walk_in_notices" ADD CONSTRAINT "walk_in_notices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "gate_events" ADD CONSTRAINT "gate_events_walkInId_fkey" FOREIGN KEY ("walkInId") REFERENCES "walk_ins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

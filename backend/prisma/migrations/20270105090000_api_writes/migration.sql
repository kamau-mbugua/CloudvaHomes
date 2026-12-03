-- Phase 25, slice 2: public API writes (maintenance idempotency key + audit apiKeyId)

ALTER TABLE "maintenance_requests"
  ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "maintenance_requests_orgId_idempotencyKey_key"
  ON "maintenance_requests"("orgId", "idempotencyKey");

ALTER TABLE "audit_logs"
  ADD COLUMN "apiKeyId" UUID;

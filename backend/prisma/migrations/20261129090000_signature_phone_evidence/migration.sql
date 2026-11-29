-- Signing evidence: when the tenant's phone last changed, and which number the code went to.

ALTER TABLE "tenants" ADD COLUMN "phoneChangedAt" TIMESTAMP(3);

ALTER TABLE "signatures" ADD COLUMN "phoneHash" TEXT,
ADD COLUMN "phoneOnFileSince" TIMESTAMP(3);

-- Backfill from the audit log: the latest staff edit that changed each tenant's phone, so the
-- 7-day wait also covers numbers changed shortly before this release.
UPDATE "tenants" AS t
SET "phoneChangedAt" = changes."changedAt"
FROM (
  SELECT "entityId", MAX("createdAt") AS "changedAt"
  FROM "audit_logs"
  WHERE "action" = 'tenant.update'
    AND "entity" = 'tenant'
    AND "before"->>'phone' IS DISTINCT FROM "after"->>'phone'
  GROUP BY "entityId"
) AS changes
WHERE t."id"::text = changes."entityId";

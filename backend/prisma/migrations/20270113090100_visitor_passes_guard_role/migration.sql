-- Phase 27, slice 1 (part 2): create built-in GUARD role and grant gate permissions
-- to existing LANDLORD and AGENCY built-in MANAGER and CARETAKER roles.
-- Safe to run more than once.

INSERT INTO "roles" ("id", "orgId", "name", "description", "systemKey", "permissions", "createdAt", "updatedAt")
SELECT
  gen_random_uuid(),
  o."id",
  'Guard',
  'Checks visitors in and out at the gate. Nothing else.',
  'GUARD'::"SystemRoleKey",
  ARRAY['gate:record', 'gate:view', 'properties:view'],
  NOW(),
  NOW()
FROM "organizations" AS o
WHERE o."kind" IN ('LANDLORD', 'AGENCY')
  AND NOT EXISTS (
    SELECT 1 FROM "roles" AS r
    WHERE r."orgId" = o."id"
      AND (r."systemKey" = 'GUARD' OR LOWER(r."name") = 'guard')
  );

UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['gate:view', 'gate:record']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" IN ('MANAGER', 'CARETAKER')
   AND NOT (ARRAY['gate:view', 'gate:record'] <@ r."permissions");

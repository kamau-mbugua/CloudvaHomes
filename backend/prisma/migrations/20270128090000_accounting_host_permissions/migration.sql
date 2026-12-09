-- Phase 24, slice 2: grant accounting permissions to existing HOST Accountant and Manager roles.
-- Safe to run more than once.

UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['accounting:view', 'accounting:manage']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" = 'HOST'
   AND r."systemKey" = 'ACCOUNTANT'
   AND NOT (ARRAY['accounting:view', 'accounting:manage'] <@ r."permissions");

UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['accounting:view']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" = 'HOST'
   AND r."systemKey" = 'MANAGER'
   AND NOT (ARRAY['accounting:view'] <@ r."permissions");

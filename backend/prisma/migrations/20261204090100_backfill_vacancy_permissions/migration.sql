-- Phase 15, slice 1: grant public-site and vacancy permissions to existing built-in roles
-- of LANDLORD and AGENCY organisations, leaving HOST roles, OWNER and custom roles untouched.
-- Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['site:view', 'site:update', 'vacancies:view', 'vacancies:update']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" = 'MANAGER'
   AND NOT (ARRAY['site:view', 'site:update', 'vacancies:view', 'vacancies:update'] <@ r."permissions");

UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['vacancies:view']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" IN ('CARETAKER', 'ACCOUNTANT')
   AND NOT ('vacancies:view' = ANY(r."permissions"));

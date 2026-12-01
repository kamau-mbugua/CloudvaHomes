-- Phase 15, slice 2: grant applicant and viewing permissions to existing built-in MANAGER
-- and CARETAKER roles of LANDLORD and AGENCY organisations. ACCOUNTANT, HOST roles, OWNER,
-- and custom roles remain untouched. Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['applicants:view', 'applicants:update']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" IN ('MANAGER', 'CARETAKER')
   AND NOT (ARRAY['applicants:view', 'applicants:update'] <@ r."permissions");

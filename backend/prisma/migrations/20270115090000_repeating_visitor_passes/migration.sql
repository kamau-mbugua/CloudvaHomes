-- Phase 27, slice 3: repeating visitor passes and gate:manage permission backfill

CREATE TYPE "VisitorPassKind" AS ENUM ('ONE_OFF', 'REPEATING');

ALTER TABLE "visitor_passes"
  ADD COLUMN "kind" "VisitorPassKind" NOT NULL DEFAULT 'ONE_OFF',
  ADD COLUMN "repeatDays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  ADD COLUMN "windowStartMinute" INTEGER,
  ADD COLUMN "windowEndMinute" INTEGER;

ALTER TABLE "visitor_passes"
  ADD CONSTRAINT "visitor_passes_kind_schedule_check"
  CHECK (
    (
      "kind" = 'ONE_OFF'
      AND cardinality("repeatDays") = 0
      AND "windowStartMinute" IS NULL
      AND "windowEndMinute" IS NULL
    )
    OR (
      "kind" = 'REPEATING'
      AND cardinality("repeatDays") >= 1
      AND "repeatDays" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]
      AND "windowStartMinute" IS NOT NULL
      AND "windowEndMinute" IS NOT NULL
      AND "windowStartMinute" >= 0
      AND "windowEndMinute" <= 1440
      AND "windowEndMinute" - "windowStartMinute" >= 30
    )
  );

-- Grant gate:manage to existing built-in OWNER and MANAGER roles of LANDLORD and AGENCY
-- organisations only. ACCOUNTANT, CARETAKER, GUARD, custom roles and HOST organisations
-- remain untouched. Safe to run more than once.
UPDATE "roles" AS r
   SET "permissions" = ARRAY(
         SELECT DISTINCT p
           FROM unnest(r."permissions" || ARRAY['gate:manage']) AS p
          ORDER BY p)
  FROM "organizations" AS o
 WHERE r."orgId" = o."id"
   AND o."kind" IN ('LANDLORD', 'AGENCY')
   AND r."systemKey" IN ('OWNER', 'MANAGER')
   AND NOT (ARRAY['gate:manage'] <@ r."permissions");

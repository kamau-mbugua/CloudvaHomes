-- Phase 15, slice 4: waitlist, embeddable vacancy list, and vacancy reports.

ALTER TYPE "ApplicantSource" ADD VALUE IF NOT EXISTS 'WAITLIST';
ALTER TYPE "ApplicantSource" ADD VALUE IF NOT EXISTS 'EMBED';

CREATE TYPE "WaitlistStatus" AS ENUM ('ACTIVE', 'REMOVED');

ALTER TABLE "host_sites"
  ADD COLUMN "embedOrigins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "vacancies"
  ADD COLUMN "purgedCounts" JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE "waitlist_entries" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "propertyId" UUID,
  "minBedrooms" INTEGER,
  "maxRent" BIGINT,
  "status" "WaitlistStatus" NOT NULL DEFAULT 'ACTIVE',
  "source" "ApplicantSource" NOT NULL,
  "consentAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "removeTokenHash" TEXT NOT NULL,
  "removeTokenEnc" BYTEA NOT NULL,
  "lastNotifiedAt" TIMESTAMP(3),
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "waitlist_entries_orgId_fkey"
    FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "waitlist_entries_propertyId_fkey"
    FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "waitlist_entries_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "waitlist_entries_removeTokenHash_key"
  ON "waitlist_entries"("removeTokenHash");

CREATE UNIQUE INDEX "waitlist_entries_one_active_per_phone_org"
  ON "waitlist_entries"("orgId", "phone")
  WHERE "status" = 'ACTIVE';

CREATE INDEX "waitlist_entries_orgId_status_idx"
  ON "waitlist_entries"("orgId", "status");

CREATE INDEX "waitlist_entries_orgId_propertyId_idx"
  ON "waitlist_entries"("orgId", "propertyId");

CREATE INDEX "waitlist_entries_status_expiresAt_idx"
  ON "waitlist_entries"("status", "expiresAt");

CREATE TABLE "waitlist_notices" (
  "id" UUID NOT NULL,
  "orgId" UUID NOT NULL,
  "entryId" UUID NOT NULL,
  "vacancyId" UUID NOT NULL,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "waitlist_notices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "waitlist_notices_entryId_fkey"
    FOREIGN KEY ("entryId") REFERENCES "waitlist_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "waitlist_notices_vacancyId_fkey"
    FOREIGN KEY ("vacancyId") REFERENCES "vacancies"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "waitlist_notices_entryId_vacancyId_key"
  ON "waitlist_notices"("entryId", "vacancyId");

CREATE INDEX "waitlist_notices_vacancyId_idx"
  ON "waitlist_notices"("vacancyId");
